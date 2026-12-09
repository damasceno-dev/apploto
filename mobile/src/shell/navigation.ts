import { SessionGateError } from '../session/types';
import type { Role } from '@loto/api';
import { ADDRESS_PARAMETERS, safeDestination } from '../data/navigation';
import type { DeviceStore } from '../storage/ports';
import { inOrder } from '../storage/in-order';
import { canEnter, matchDestination, type WorkMode } from './policy';

export interface ShellNavigation {
  readonly v: 1;
  readonly path: string;
  readonly mode: WorkMode;
  readonly origins: readonly string[];
}
const fields = ['v', 'path', 'mode', 'origins'];
export function permittedPath(value: unknown, role: Role): value is string {
  if (typeof value !== 'string' || safeDestination(value) !== value) return false;
  const destination = matchDestination(value.split('?')[0]!);
  return destination !== null && canEnter(destination, role);
}
export async function validateShellNavigation(
  value: unknown,
  role: Role,
  linked: boolean,
  resourceReady: (path: string) => Promise<boolean> = async () => false,
): Promise<ShellNavigation | null> {
  if (!value || typeof value !== 'object' || Object.keys(value).some((k) => !fields.includes(k)))
    return null;
  const entry = value as ShellNavigation;
  if (
    entry.v !== 1 ||
    !['management', 'shift'].includes(entry.mode) ||
    (entry.mode === 'management' && role === 'Member') ||
    (entry.mode === 'shift' && role !== 'Member' && !linked) ||
    !Array.isArray(entry.origins) ||
    entry.origins.length > 8
  )
    return null;
  for (const path of [entry.path, ...entry.origins]) {
    if (!permittedPath(path, role)) return null;
    const route = matchDestination(path.split('?')[0]!)!;
    if (
      (path === entry.path && route.owner !== 'shared' && route.owner !== entry.mode) ||
      (route.path.includes(':id') && !(await resourceReady(path)))
    )
      return null;
  }
  return { v: 1, path: entry.path, mode: entry.mode, origins: [...entry.origins] };
}
/** Non-secret presentation candidates, isolated by verified identity, canonical-email hash and branch. */
export class ShellNavigationStore {
  constructor(
    private readonly storage: DeviceStore,
    private readonly hash: (email: string) => Promise<string>,
  ) {}
  private async key(user: { userId: string; email: string }, branchId: string) {
    return `loto.shell.navigation.v1:${user.userId}:${await this.hash(user.email)}:${branchId}`;
  }
  /**
   * Reads, writes and clears of a place run in the order asked: a place written earlier never lands
   * after a later one (or after the clear that followed it).
   */
  private inOrder<T>(job: () => Promise<T>) {
    return inOrder(this.storage, 'loto.shell.navigation', job);
  }
  read(user: { userId: string; email: string }, branchId: string): Promise<unknown> {
    return this.inOrder(async () => {
      const raw = await this.storage.getItem(await this.key(user, branchId));
      try {
        return raw === null ? null : JSON.parse(raw);
      } catch {
        return null;
      }
    });
  }
  async write(user: { userId: string; email: string }, branchId: string, entry: ShellNavigation) {
    if (
      safeDestination(entry.path) !== entry.path ||
      !matchDestination(entry.path.split('?')[0]!) ||
      !['management', 'shift'].includes(entry.mode) ||
      entry.origins.length > 8 ||
      entry.origins.some(
        (origin) => safeDestination(origin) !== origin || !matchDestination(origin.split('?')[0]!),
      )
    )
      throw new SessionGateError('A navegação não pôde ser guardada com segurança.');
    // Rebuild the envelope; never serialize an arbitrary form object or credentials.
    const value = JSON.stringify({
      v: 1,
      path: entry.path,
      mode: entry.mode,
      origins: entry.origins,
    });
    await this.inOrder(async () => this.storage.setItem(await this.key(user, branchId), value));
  }
  clear(user: { userId: string; email: string }, branchId: string): Promise<void> {
    return this.inOrder(async () => this.storage.removeItem(await this.key(user, branchId)));
  }
}

/** Two navigation addresses name the same screen state: the same path and query, in any order. */
export function sameAddress(a: string, b: string): boolean {
  const canonical = (value: string) => {
    const url = new URL(value, 'https://navigation.invalid');
    const query = [...url.searchParams.entries()].sort(([ka, va], [kb, vb]) =>
      ka === kb ? va.localeCompare(vb) : ka.localeCompare(kb),
    );
    return url.pathname + '?' + new URLSearchParams(query).toString();
  };
  return canonical(a) === canonical(b);
}

/**
 * The visit an address shows: its screen and the records it shows there. A parameter that names a
 * record by its id (`…Id`: an import, a receipt, an account, a client, an operator, a type) or the
 * record a form copies (`copyOf`) is part of it, also where the screen narrows a list to that record,
 * so another record on the same screen is another visit. Every other parameter (the period, the
 * status, the page, the tab, the row, the focus) is how those records are shown: the same visit.
 */
export function visitOf(address: string): string {
  const url = new URL(address, 'https://navigation.invalid');
  const record = [...url.searchParams.entries()]
    .filter(([key, value]) => (key.endsWith('Id') || key === 'copyOf') && value !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return url.pathname + (record.length ? '?' + new URLSearchParams(record).toString() : '');
}

/**
 * The address of the screen shown: its path and the `ADDRESS_PARAMETERS` it has (filters, positions,
 * records). Incoming mode and origin claims are never authority.
 */
export function navigationAddress(
  pathname: string,
  params: Readonly<Record<string, unknown>>,
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (ADDRESS_PARAMETERS.has(key) && typeof value === 'string') query.set(key, value);
  const path = pathname + (query.size ? '?' + query.toString() : '');
  return safeDestination(path) === path ? path : pathname;
}
