'use client';

import { useScreenOrigin } from '@/components/shell/screen-header';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getSessionSessionIdReview,
  getTransactionTransactionId,
  getTransactionInstallmentOriginTransactionId,
  getClientClientIdFiadoStatement,
  getBankReceiptReceiptId,
  getOperatorOperatorId,
  getReportHourBank,
  getReportOperatorSummary,
  type ApiClient,
  type Role,
} from '@loto/api';
import { ButtonLink } from '@/components/ui/button';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { beforeGateEvent, scopeExitEvent, useSession } from '@/client/session/session-provider';
import { canEnter, scopedDestination, type WorkMode } from '@/lib/destinations';
import { parseBranchPath } from '@/lib/branch-route';
import { validateIntentPath } from '@/lib/route-policy';

const key = 'loto-operation-navigation-v1';
const allowedQueries = new Set([
  'data',
  'de',
  'ate',
  'conta',
  'ano',
  'mes',
  'instrumento',
  'pagina',
  'tamanho',
  'tipo',
  'status',
  'operador',
  'pessoa',
  'mine',
  'cliente',
  'categoria',
  'posicao',
  'aba',
  'base',
  'corte',
  'classe',
  'extrato',
  'registro',
  'andamento',
  'primeiro',
]);
interface Position {
  href: string;
  mode: WorkMode;
  origins: string[];
  scroll: number;
  focus: string | null;
}
function address(value: unknown, branch: string, role: Role): value is string {
  if (typeof value !== 'string' || validateIntentPath(value) !== value) return false;
  const entry = scopedDestination(value, branch);
  if (!entry || !canEnter(entry, role)) return false;
  return [...new URL(value, 'https://navigation.invalid').searchParams.keys()].every((name) =>
    allowedQueries.has(name),
  );
}
/** Resource origins require the owning API read, including statement access and management role. */
export async function verifyOperationalAddress(
  href: string,
  branch: string,
  role: Role,
  client: ApiClient,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!address(href, branch, role)) return false;
  const entry = scopedDestination(href, branch)!;
  if (!entry.path.includes(':id')) return true;
  const parts = parseBranchPath(href.split('?')[0]!)!.rest.split('/');
  const id = parts.find((part) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part));
  if (!id) return false;
  const options = { client, signal };
  try {
    switch (entry.key) {
      case 'close':
      case 'correction':
      case 'approval':
        await getSessionSessionIdReview(id, options);
        return true;
      case 'edit':
        await getTransactionTransactionId(id, options);
        return true;
      case 'plan':
        await getTransactionInstallmentOriginTransactionId(id, options);
        return true;
      case 'statement':
      case 'payment':
        await getClientClientIdFiadoStatement(id, { PageSize: 1 }, options);
        return true;
      case 'bank-receipt':
        await getBankReceiptReceiptId(id, options);
        return true;
      case 'operator-transactions': {
        const query = new URL(href, 'https://navigation.invalid').searchParams;
        const from = query.get('de') ?? '';
        const to = query.get('ate') ?? from;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return false;
        await getReportOperatorSummary({ OperatorId: id, DateFrom: from, DateTo: to }, options);
        return true;
      }
      case 'employee-statement':
      case 'employee-hours': {
        // Historical (inactive) employees remain readable through the report's own 404 boundary.
        const query = new URL(href, 'https://navigation.invalid').searchParams;
        const year = Number(query.get('ano'));
        const month = Number(query.get('mes'));
        try {
          await getOperatorOperatorId(id, options);
        } catch (error) {
          if (!(year >= 2000 && month >= 1 && month <= 12)) throw error;
          await getReportHourBank(
            { OperatorId: id, Year: year, Month: month, PageSize: 1 },
            options,
          );
        }
        return true;
      }
      default:
        return false;
    }
  } catch {
    return false;
  }
}
function load(identity: string): Record<string, Position> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(`${key}:${identity}`) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, Position>)
      : {};
  } catch {
    return {};
  }
}
function validPosition(value: Position | undefined, branch: string, role: Role): value is Position {
  return (
    !!value &&
    address(value.href, branch, role) &&
    (value.mode === 'shift' || (value.mode === 'management' && role !== 'Member')) &&
    Array.isArray(value.origins) &&
    value.origins.length <= 8 &&
    value.origins.every((href) => address(href, branch, role)) &&
    typeof value.scroll === 'number' &&
    Number.isFinite(value.scroll) &&
    value.scroll >= 0 &&
    value.scroll <= 1e6 &&
    (value.focus === null ||
      (typeof value.focus === 'string' && /^[a-zA-Z][\w-]{0,100}$/.test(value.focus)))
  );
}
const Navigation = createContext<((target: string) => Promise<void>) | null>(null);
const Origin = createContext<string | null>(null);
/** The validated origin of this address (filters, page and focus included), or null. */
/** The recorded navigation (positions and focus kept), or null outside operational screens. */
export function useOperationalNavigate(): ((target: string) => Promise<void>) | null {
  return useContext(Navigation);
}
export function useOperationalOrigin(): string | null {
  return useContext(Origin);
}

export function OperationalNavigation({ mode, children }: { mode: WorkMode; children: ReactNode }) {
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const { snapshot } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const href = pathname + (params.size ? `?${params}` : '');
  const branch = snapshot.branch!.id;
  const role = snapshot.branch!.role;
  const identity = `${snapshot.user!.userId}:${branch}`;
  const previousAddress = useRef(href);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    const exit = () => {
      active.current = false;
    };
    window.addEventListener(scopeExitEvent, exit);
    return () => {
      active.current = false;
      window.removeEventListener(scopeExitEvent, exit);
    };
  }, []);
  const saved = useQuery({
    queryKey: ['operational-return', identity, href, role],
    queryFn: async ({ signal }) => {
      const records = load(identity);
      let position = records[href];
      // A list's filter/page changes keep the same resource origin. Stored candidates
      // still undergo the same owning-API checks before becoming a return link.
      if (!position && previousAddress.current.split('?')[0] === href.split('?')[0]) {
        const previous = records[previousAddress.current];
        if (validPosition(previous, branch, role)) {
          position = { ...previous, href, scroll: 0, focus: null };
        }
      }
      if (!validPosition(position, branch, role)) return null;
      if (!(await verifyOperationalAddress(href, branch, role, client, signal))) return null;
      for (const origin of position.origins)
        if (!(await verifyOperationalAddress(origin, branch, role, client, signal))) return null;
      try {
        records[href] = position;
        sessionStorage.setItem(`${key}:${identity}`, JSON.stringify(records));
      } catch {
        // Navigation remains usable without durable positions.
      }
      return position;
    },
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (saved.isFetched) previousAddress.current = href;
  }, [href, saved.isFetched]);
  useEffect(() => {
    if (!saved.data) return;
    const position = saved.data;
    let observer: MutationObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The source row may render only after its report read completes: wait for it (bounded).
    const restore = () => {
      window.scrollTo(0, position.scroll);
      if (!position.focus) return true;
      const target = document.getElementById(position.focus);
      if (!target) return false;
      target.focus();
      return true;
    };
    const frame = requestAnimationFrame(() => {
      if (restore()) return;
      observer = new MutationObserver(() => {
        if (restore()) observer?.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      timer = setTimeout(() => observer?.disconnect(), 10_000);
    });
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [saved.data]);
  const persist = (target: string, position: Position) => {
    try {
      const records = load(identity);
      records[target] = position;
      sessionStorage.setItem(`${key}:${identity}`, JSON.stringify(records));
    } catch {
      /* Safe role home remains available without navigation storage. */
    }
  };
  async function navigate(target: string) {
    if (!address(target, branch, role) || !active.current) return;
    const current = window.location.pathname + window.location.search;
    const stored = load(identity)[current];
    const origins = validPosition(stored, branch, role) ? stored.origins : [];
    const sourceVerified = await verifyOperationalAddress(current, branch, role, client);
    if (!active.current) return;
    window.dispatchEvent(new Event(beforeGateEvent));
    if (sourceVerified) {
      persist(current, {
        href: current,
        origins,
        mode,
        scroll: window.scrollY,
        focus: document.activeElement?.id || null,
      });
      const returning = origins.includes(target);
      if (!returning)
        persist(target, {
          href: target,
          mode,
          origins: [...origins.filter((origin) => origin !== current), current].slice(-8),
          scroll: 0,
          focus: null,
        });
    }
    // Positions are cached per address for the life of the page; drop the others so a return
    // reads the position (focus, scroll) persisted when that address was left, not its first visit.
    queries.removeQueries({
      predicate: (query) =>
        query.queryKey[0] === 'operational-return' && query.queryKey[2] !== href,
    });
    router.push(target as never);
  }
  const origin = saved.data?.origins.at(-1);
  // The validated origin chain is the header's origin line (breadcrumb on wide layouts, one
  // **Voltar para {origem}** on compact), followed through `navigate` so positions are kept.
  const crumbs = saved.data?.origins.length
    ? saved.data.origins.map((href) => ({
        href,
        label: scopedDestination(href, branch)?.title ?? 'Origem',
      }))
    : null;
  useScreenOrigin(crumbs, (target) => void navigate(target));
  return (
    <Navigation.Provider value={navigate}>
      <Origin.Provider value={origin ?? null}>
        <div className="flex flex-col gap-stack-md">{children}</div>
      </Origin.Provider>
    </Navigation.Provider>
  );
}
export function OperationLink({ onClick, ...props }: ComponentProps<typeof ButtonLink>) {
  const navigate = useContext(Navigation);
  return (
    <ButtonLink
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (
          !navigate ||
          event.defaultPrevented ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          event.button !== 0
        )
          return;
        event.preventDefault();
        event.currentTarget.focus();
        void navigate(String(props.href));
      }}
    />
  );
}
