import type { SessionEngine } from '../session/engine';
import { isServerId } from '../session/credentials';
import { SessionGateError } from '../session/types';
import type { DeviceStore } from '../storage/ports';
import { inOrder } from '../storage/in-order';

const families = [
  '/conta',
  '/filiais',
  '/plataforma',
  '/gestao',
  '/turno',
  '/fechamentos',
  '/transacoes',
  '/clientes',
  '/relatorios',
];
/**
 * What an address says besides its path, on every screen: non-secret filters and positions, the records
 * a screen shows and the record a form copies (`copyOf`). The shell keeps these for the screen shown
 * (`navigationAddress`); a destination (a link, a place kept, a way back, a screen opening another)
 * may say these and `mode`, nothing else.
 */
/**
 * A client created in Clientes and taken back to the form that opened it (`client-return`), kept for
 * the session scope (`ShellState.scoped`) until that form shows: the one return that may restore the
 * form's text on its own. `origin` is the form's destination key.
 */
export const CLIENT_DELIVERY = 'ledger/client-delivered';
export interface ClientDelivery {
  readonly clientId: string;
  readonly origin: string;
}
export const ADDRESS_PARAMETERS: ReadonlySet<string> = new Set([
  'mine',
  'inProgress',
  'inProgressFirst',
  'date',
  'from',
  'to',
  'page',
  'pageSize',
  'status',
  'accountId',
  'operatorId',
  'clientId',
  'typeId',
  'copyOf',
  'tab',
  'section',
  'year',
  'month',
  'asOf',
  'class',
  'instrument',
  'basis',
  'importId',
  'receiptId',
  'feeId',
  'kind',
  'row',
  'focus',
]);
const parameters = new Set([...ADDRESS_PARAMETERS, 'mode']);
const hasControl = (value: string) =>
  Array.from(value).some((character) => {
    const point = character.codePointAt(0)!;
    return point < 32 || point === 127;
  });
export function safeDestination(value: unknown): string | null {
  if (
    typeof value !== 'string' ||
    value.length > 1024 ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    hasControl(value)
  )
    return null;
  try {
    const url = new URL(value, 'https://navigation.invalid');
    let decoded = url.pathname;
    for (let i = 0; i < 3; i++) decoded = decodeURIComponent(decoded);
    if (
      url.origin !== 'https://navigation.invalid' ||
      url.hash ||
      decoded.includes('\\') ||
      decoded.startsWith('//') ||
      /eyJ[\w-]+\.[\w-]+\.|(?:^|\/)(?:password|senha|recovery|reset|convite|invitation|invite|assertion|challenge|token|oauth|auth)(?:\/|$)/i.test(
        decoded,
      ) ||
      hasControl(decoded) ||
      !families.some((path) => decoded === path || decoded.startsWith(path + '/'))
    )
      return null;
    for (const [key, content] of url.searchParams)
      if (
        !parameters.has(key) ||
        hasControl(content) ||
        /eyJ[\w-]+\.[\w-]+\.|[?#&].*(?:token|password|secret|code|auth)=/i.test(content)
      )
        return null;
    return url.pathname + url.search;
  } catch {
    return null;
  }
}
export interface NavigationIntent {
  readonly v: 1;
  /** This capture's own: the same place captured again is another link, never taken for this one. */
  readonly id: string;
  readonly userId: string | null;
  readonly branchId: string | null;
  readonly destination: string;
  readonly origin: readonly string[];
  readonly serverCapturedAt: number | null;
}
const key = 'loto.navigation.intent.v1';
/** Tells captures apart on this device: never the same twice in a process, nor across its restarts. */
let captures = 0;
const captureId = () =>
  `${Date.now().toString(36)}.${(captures += 1).toString(36)}.${Math.random().toString(36).slice(2, 10)}`;
/** The capture's id in a record as it is on the device; null when it has none or cannot be read. */
const captureOf = (raw: string) => {
  try {
    const id = (JSON.parse(raw) as { id?: unknown }).id;
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
};
/** A link held without authoritative time: this process's own, never on the device. */
interface Pending {
  readonly record: NavigationIntent;
  readonly capturedAt: number;
}
/** Non-secret intent only. Capability links are handled in memory by their future M11 journey. */
export class NavigationIntentStore {
  private pending: Pending | null = null;
  /**
   * Counts the links held, and the clearings of every link (`acknowledge()`, a link of another branch
   * discarded): a check that spans one of them resumes nothing. What it already wrote back goes with
   * that clearing's removal, which waits behind it.
   */
  private changes = 0;
  constructor(
    private readonly storage: DeviceStore,
    private readonly engine: SessionEngine,
    private readonly monotonicNow: () => number = () => performance.now(),
  ) {}
  /**
   * Every read, write and removal of the link's device record runs after the ones asked before it
   * (`inOrder`): a write asked earlier never lands after a later one, and a read sees what was asked
   * before it.
   */
  private onRecord<T>(job: () => Promise<T>) {
    return inOrder(this.storage, key, job);
  }
  async hold(destination: unknown, branchId: string | null = null, origin: readonly string[] = []) {
    if (!this.engine.canCaptureNavigation() || this.engine.getSnapshot().status === 'closing')
      return;
    const safe = safeDestination(destination);
    if (
      !safe ||
      (branchId !== null && !isServerId(branchId)) ||
      origin.length > 8 ||
      origin.some((path) => safeDestination(path) === null)
    )
      throw new SessionGateError('O destino solicitado não é válido.');
    const record: NavigationIntent = {
      v: 1,
      id: captureId(),
      userId: this.engine.navigationOwner(),
      branchId: branchId ?? this.engine.navigationBranch(),
      destination: safe,
      origin,
      serverCapturedAt: this.engine.serverNow(),
    };
    this.changes += 1;
    // Without authoritative time, retain only this process's short-lived incoming journey.
    // A restart must never attach an indefinitely old anonymous link to a later shop user.
    if (record.serverCapturedAt === null) {
      // Held from now, before the device's older link is removed: an acknowledgement asked from now on
      // takes it, and a removal that ends late never brings it back.
      const held: Pending = { record, capturedAt: this.monotonicNow() };
      this.pending = held;
      try {
        await this.onRecord(() => this.storage.removeItem(key));
      } catch (error) {
        if (this.pending === held) this.pending = null;
        throw error;
      }
    } else {
      this.pending = null;
      await this.onRecord(() => this.storage.setItem(key, JSON.stringify(record)));
    }
  }
  /**
   * The link held last, checked again for the person and branch in session. What it returns is the
   * link as it is on the device then: `acknowledge` it to remove that link, and only it.
   */
  async resolve(
    recheck: (destination: string) => Promise<boolean>,
  ): Promise<NavigationIntent | null> {
    const snapshot = this.engine.getSnapshot();
    if (!snapshot.user || !snapshot.branch || snapshot.status !== 'branch') return null;
    const changes = this.changes;
    /**
     * This check writes back, removes or resumes only while it is current: the session still in the
     * scope it began in (another branch, role or person checks the link for itself), and no link held
     * or cleared since.
     */
    const current = () =>
      this.engine.getSnapshot().scope === snapshot.scope && this.changes === changes;
    const pending = this.pending;
    const expired = (held: Pending) =>
      this.monotonicNow() < held.capturedAt || this.monotonicNow() - held.capturedAt >= 1800000;
    if (pending && expired(pending)) {
      this.pending = null;
      return null;
    }
    const raw = pending
      ? JSON.stringify(pending.record)
      : await this.onRecord(() => this.storage.getItem(key));
    if (raw === null) return null;
    let intent: NavigationIntent;
    try {
      const candidate = JSON.parse(raw) as NavigationIntent;
      const now = this.engine.serverNow();
      if (
        candidate.v !== 1 ||
        typeof candidate.id !== 'string' ||
        candidate.id.length === 0 ||
        candidate.id.length > 64 ||
        safeDestination(candidate.destination) === null ||
        (candidate.userId !== null && candidate.userId !== snapshot.user.userId) ||
        (candidate.branchId !== null && !isServerId(candidate.branchId)) ||
        !Array.isArray(candidate.origin) ||
        candidate.origin.length > 8 ||
        candidate.origin.some((path) => safeDestination(path) === null) ||
        (candidate.serverCapturedAt === null
          ? !pending
          : typeof candidate.serverCapturedAt !== 'number' ||
            !Number.isFinite(candidate.serverCapturedAt) ||
            now === null ||
            now < candidate.serverCapturedAt ||
            now - candidate.serverCapturedAt >= 1800000)
      )
        throw new Error('Invalid retained intent');
      intent = candidate;
    } catch {
      await this.drop(pending, raw, current);
      return null;
    }
    if (intent.branchId !== null && intent.branchId !== snapshot.branch.id) return null;
    for (const destination of [...intent.origin, intent.destination]) {
      if (!(await recheck(destination))) {
        await this.drop(pending, raw, current);
        return null;
      }
      if (this.engine.getSnapshot().scope !== snapshot.scope) return null;
    }
    // Bind an anonymous incoming link to the identity that actually passed its fresh gates.
    const verified = {
      ...intent,
      userId: snapshot.user.userId,
      branchId: snapshot.branch.id,
      serverCapturedAt: intent.serverCapturedAt ?? this.engine.serverNow(),
    };
    if (verified.serverCapturedAt === null) return null;
    if (pending && expired(pending)) return null;
    // Another link was held, or the links were cleared, or the session moved on, while this one was
    // checked: nothing is written back, and this one is not resumed (a link held meanwhile stays for
    // the next check).
    if (!current()) return null;
    // Written back over the link it read only: one held, or this one acknowledged, since it was read
    // stays as it is.
    const written = await this.onRecord(async () => {
      if (!(await this.still(pending, raw)) || !current()) return false;
      await this.storage.setItem(key, JSON.stringify(verified));
      if (pending && this.pending === pending) this.pending = null;
      return true;
    });
    // Nor resumed when that happened while it was written back.
    return written && current() ? verified : null;
  }
  async discardForeignBranch(branchId: string) {
    // Asked now: a check under way resumes nothing, whichever link this removes.
    this.changes += 1;
    const pending = this.pending;
    const raw = pending ? null : await this.onRecord(() => this.storage.getItem(key));
    try {
      const record = pending?.record ?? JSON.parse(raw ?? 'null');
      if (record && record.branchId !== null && record.branchId !== branchId)
        await this.drop(pending, raw);
    } catch {
      await this.drop(pending, raw);
    }
  }
  /**
   * Whether the link read (`pending`, or `raw` on the device) is still the one held: the same capture,
   * also once another check of it wrote it back (a record that cannot be read: the same text).
   */
  private async still(pending: Pending | null, raw: string | null) {
    if (pending && this.pending === pending) return true;
    if (this.pending !== null) return false;
    const now = await this.storage.getItem(key);
    if (now === null) return false;
    if (!pending && now === raw) return true;
    const read = pending ? pending.record.id : raw === null ? null : captureOf(raw);
    return read !== null && captureOf(now) === read;
  }
  /**
   * Removes the link read (`pending`, or `raw` on the device), and only it: one held since stays. A
   * check removes it only while it is `current`: what one session scope refused says nothing of the
   * next one, which checks the link for itself.
   */
  private drop(pending: Pending | null, raw: string | null, current: () => boolean = () => true) {
    return this.onRecord(async () => {
      if (!(await this.still(pending, raw)) || !current()) return;
      if (pending && this.pending === pending) this.pending = null;
      else await this.storage.removeItem(key);
    });
  }
  /**
   * The shell resumes `intent`, as `resolve` returned it in session scope `scope`: that capture goes,
   * and only it (another one held since, of the same place too, stays), and only while the session is
   * still in that scope. True when that capture was still the link held, also once another check of
   * it wrote it back: only then is it opened. Without one, the links held until now go, and a check
   * under way resumes nothing; one held after it is asked stays.
   */
  acknowledge(): Promise<boolean>;
  acknowledge(intent: NavigationIntent, scope: number): Promise<boolean>;
  async acknowledge(intent?: NavigationIntent, scope?: number): Promise<boolean> {
    if (intent)
      return this.onRecord(async () => {
        if (this.pending !== null) return false;
        const now = await this.storage.getItem(key);
        if (now === null || captureOf(now) !== intent.id) return false;
        if (this.engine.getSnapshot().scope !== scope) return false;
        await this.storage.removeItem(key);
        return true;
      });
    this.changes += 1;
    this.pending = null;
    await this.onRecord(() => this.storage.removeItem(key));
    return true;
  }
}
