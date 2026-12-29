import { displayBrl } from '@/data/money';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, getAccount, getClient, getOperator } from '@loto/api';
import {
  formatBrlWire,
  formatCount,
  formatInstant,
  formatSignedBrlWire,
  isWireMoney,
  MINUS_SIGN,
  NO_BREAK_SPACE,
} from '@loto/core';
import { deviceZone } from '@/day/contracts';
import { managerRole } from '@/manager/contracts';
import type { FormDraft } from '@/data/use-form-draft';
import { useSession, useScopedApiClient } from '@/session/provider';
import { inOrder } from '@/storage/in-order';
import { useShell } from '@/shell/provider';
import { errorMessages } from '@/time/common';
import { spacing } from '@/theme/style';
import { useTheme } from '@/theme/provider';
import {
  AppText,
  Button,
  DetailList,
  Notice,
  Overlay,
  Pagination,
  RESTORE_LOCKED,
  SentTextNotice,
  Skeleton,
  moveFocusTo,
  type DetailRow,
  type SelectOption,
  GroupedRow,
} from '@/ui';
import { useScrollIntoView } from '@/ui/screen';
import { PAGE_SIZES } from './contracts';

export { errorMessages };

/* Authority ----------------------------------------------------------------------------------- */

/** Manager/Admin read gate: a Member (or a reduced role) is refused before a single report read. */
export function useReportReads(): boolean {
  const { snapshot } = useSession();
  return (
    snapshot.status === 'branch' &&
    snapshot.online &&
    snapshot.foreground &&
    managerRole(snapshot.branch?.role)
  );
}
/**
 * Role only: a credential renewal or a foreground change pauses the reads but never unmounts the
 * report, so staged filters, an open detail sheet or a typed confirmation survive it.
 */
export function useReportAccess(): boolean {
  const { snapshot } = useSession();
  return managerRole(snapshot.branch?.role);
}
/** Query key root of every M8 read; a lost role, branch or scope cancels exactly this tree. */
export const reportsKey = (scope: unknown, ...rest: readonly unknown[]) =>
  ['reports', scope, ...rest] as const;
/**
 * Brings a receipt into view when it appears: it may render below a long form or claim list. Put
 * the returned ref on an empty anchor right above the receipt.
 */
export function useRevealOnShow(shown: boolean) {
  const anchor = useRef<View>(null);
  const scrollIntoView = useScrollIntoView();
  useEffect(() => {
    if (shown) scrollIntoView(anchor.current);
  }, [shown, scrollIntoView]);
  return anchor;
}
export function useReportsScopeTeardown() {
  const { snapshot } = useSession();
  const queries = useQueryClient();
  const allowed = managerRole(snapshot.branch?.role);
  useEffect(() => {
    if (!allowed) void queries.cancelQueries({ queryKey: ['reports'] });
    return () => void queries.cancelQueries({ queryKey: ['reports', snapshot.scope] });
  }, [allowed, queries, snapshot.scope]);
  return allowed;
}
export function ReportsGate({ children }: { children: ReactNode }) {
  const { snapshot } = useSession();
  if (!snapshot.branch || !snapshot.clock) return <Skeleton />;
  if (!managerRole(snapshot.branch.role))
    return <Notice kind="danger" title="Seu perfil não tem acesso a este destino." />;
  return <>{children}</>;
}

/* Formatting of returned figures --------------------------------------------------------------- */

/** A figure with more than two decimals (a server mean) as BRL, rounded to cents for display. */
const exact = (value: number, signed = false) => {
  try {
    return displayBrl(value, signed);
  } catch {
    return `${value < 0 ? MINUS_SIGN : ''}R$${NO_BREAK_SPACE}${String(Math.abs(value)).replace('.', ',')}`;
  }
};
/**
 * A returned amount: unsigned when non-negative, signed (U+2212) when negative. A figure with more
 * than two decimals (a server mean) is shown as BRL, rounded to cents. Absent is **—**, never zero.
 */
export const money = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return '—';
  if (!isWireMoney(value)) return exact(value);
  return value < 0 ? formatSignedBrlWire(value) : formatBrlWire(value);
};
/** A signed figure (`+R$`, `−R$`, unsigned zero). */
export const signedMoney = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return '—';
  return isWireMoney(value) ? formatSignedBrlWire(value) : exact(value, true);
};
/** A cash difference with its meaning in words: the sign is never the only signal. */
export const varianceText = (value: number | null | undefined): string => {
  if (value === null || value === undefined) return '—';
  return `${signedMoney(value)}${value < 0 ? ' · falta' : value > 0 ? ' · sobra' : ''}`;
};
export const varianceTone = (value: number | null | undefined) =>
  value === null || value === undefined
    ? undefined
    : ({
        group: 'cash-variance',
        value: value < 0 ? 'shortage' : value > 0 ? 'surplus' : 'zero',
      } as const);
export const count = (value: number) => formatCount(value);
export const plural = (n: number, one: string, many: string) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;
export const instantText = (value: string | null | undefined) =>
  value ? formatInstant(value, deviceZone()) : null;
export const httpStatus = (error: unknown) => (error instanceof ApiError ? error.status : null);

/* One report read ------------------------------------------------------------------------------ */

export interface ReportRead<T> {
  /** The snapshot to render: the requested scope's, or the previous one while it loads. */
  readonly data: T | undefined;
  /** False while `data` still belongs to the previously applied scope. */
  readonly fresh: boolean;
  readonly phase: 'loading' | 'updating' | 'ready' | 'error';
  readonly error: unknown;
  /** A complete earlier snapshot exists after a failed read; shown only on explicit request. */
  readonly previousAvailable: boolean;
  readonly showingPrevious: boolean;
  readonly showPrevious: () => void;
  readonly refetch: () => void;
}
/**
 * One whole report response per applied scope. While a new scope loads, the last complete snapshot
 * stays on screen labelled as the earlier scope; after a failure nothing is shown as current — the
 * earlier snapshot can be opened explicitly, in its entirety and marked outdated, never mixed.
 */
export function useReport<T>(
  name: string,
  key: readonly unknown[],
  read: (signal: AbortSignal) => Promise<T>,
  enabled = true,
): ReportRead<T> {
  const { snapshot } = useSession();
  const reads = useReportReads();
  const scopeKey = JSON.stringify(key);
  const query = useQuery({
    queryKey: reportsKey(snapshot.scope, name, ...key),
    queryFn: ({ signal }) => read(signal),
    enabled: reads && enabled,
    retry: false,
    staleTime: 0,
  });
  const [kept, setKept] = useState<{ readonly key: string; readonly data: T } | null>(null);
  const [previousFor, setPreviousFor] = useState<string | null>(null);
  // Derived during render (never in an effect): the last complete, settled snapshot.
  if (
    query.isSuccess &&
    !query.isFetching &&
    query.data !== undefined &&
    (kept?.key !== scopeKey || kept.data !== query.data)
  )
    setKept({ key: scopeKey, data: query.data });
  const { refetch } = query;
  const reread = useCallback(() => {
    setPreviousFor(null);
    void refetch();
  }, [refetch]);
  const showPrevious = useCallback(() => setPreviousFor(scopeKey), [scopeKey]);
  if (query.isError) {
    const showing = previousFor === scopeKey && kept !== null;
    return {
      data: showing ? kept.data : undefined,
      fresh: false,
      phase: 'error',
      error: query.error,
      previousAvailable: kept !== null,
      showingPrevious: showing,
      showPrevious,
      refetch: reread,
    };
  }
  if (query.isSuccess)
    return {
      data: query.data,
      fresh: true,
      phase: query.isFetching ? 'updating' : 'ready',
      error: null,
      previousAvailable: false,
      showingPrevious: false,
      showPrevious,
      refetch: reread,
    };
  return {
    data: kept?.data,
    fresh: false,
    phase: kept ? 'updating' : 'loading',
    error: null,
    previousAvailable: false,
    showingPrevious: false,
    showPrevious,
    refetch: reread,
  };
}

/**
 * Loading, updating, failed and outdated presentation of one report read. Filters stay outside
 * (always kept); the results region is replaced as a whole.
 */
export function ReportState<T>({
  read,
  loadingLabel,
  errorTitle,
  testID,
  children,
}: {
  read: ReportRead<T>;
  loadingLabel: string;
  errorTitle: string;
  testID: string;
  children: (data: T) => ReactNode;
}) {
  return (
    <View testID={`${testID}-results`} style={{ gap: spacing.stack.md }}>
      {read.phase === 'loading' ? <Skeleton label={loadingLabel} /> : null}
      {read.phase === 'updating' ? (
        <Notice
          kind="info"
          blocking={false}
          testID={`${testID}-updating`}
          title="Atualizando…"
          body={
            read.fresh
              ? 'Os números abaixo são da última leitura deste mesmo filtro.'
              : 'Os números abaixo ainda são do filtro anterior, até a nova leitura terminar.'
          }
        />
      ) : null}
      {read.phase === 'error' ? (
        <Notice
          kind="danger"
          testID={`${testID}-error`}
          title={errorTitle}
          messages={errorMessages(read.error)}
          actions={
            <>
              <Button label="Tentar novamente" testID={`${testID}-retry`} onPress={read.refetch} />
              {read.previousAvailable && !read.showingPrevious ? (
                <Button
                  label="Ver dados anteriores (desatualizados)"
                  variant="secondary"
                  testID={`${testID}-show-previous`}
                  onPress={read.showPrevious}
                />
              ) : null}
            </>
          }
        />
      ) : null}
      {read.showingPrevious ? (
        <Notice
          kind="warning"
          testID={`${testID}-outdated`}
          title="Dados anteriores — desatualizados"
          body="Esta é a última leitura completa, com o filtro e a data que ela informa. Ela não reflete a leitura que falhou."
        />
      ) : null}
      {read.data !== undefined ? children(read.data) : null}
    </View>
  );
}

/* Retained filters ----------------------------------------------------------------------------- */

/**
 * Staged filter fields: edited freely, and reset to the APPLIED values whenever the applied scope
 * itself changes (a deep link, a cleared filter, a return). Derived during render, never an effect.
 */
export function useStaged<T>(
  appliedKey: string,
  applied: T,
): readonly [T, (update: T | ((previous: T) => T)) => void] {
  const [state, setState] = useState({ key: appliedKey, value: applied });
  if (state.key !== appliedKey) setState({ key: appliedKey, value: applied });
  const value = state.key === appliedKey ? state.value : applied;
  const set = useCallback(
    (update: T | ((previous: T) => T)) =>
      setState((previous) => ({
        key: previous.key,
        value: typeof update === 'function' ? (update as (p: T) => T)(previous.value) : update,
      })),
    [],
  );
  return [value, set] as const;
}

/**
 * Applies filters to the route (the retained report address): the shell keeps them for reload,
 * return and deep links. A new filter always clears the row to focus and, unless given, the page.
 */
export function useApplyFilters() {
  const router = useRouter();
  // The router changes the address of whatever screen is shown: an answer that arrives after this
  // one was left changes no address.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return useCallback(
    (next: Readonly<Record<string, string | number | null | undefined>>) => {
      if (!shown.current) return;
      const params: Record<string, string | undefined> = { row: undefined, focus: undefined };
      if (!('page' in next)) params.page = undefined;
      for (const [key, value] of Object.entries(next))
        params[key] =
          value === null || value === undefined || value === '' ? undefined : String(value);
      router.setParams(params);
    },
    [router],
  );
}
/** Opens a record from a report row, recording this report (filters, page, row) as the origin. */
export function useOpenFromReport() {
  const shell = useShell();
  return useCallback(
    (path: string, row?: string) => void shell.navigate(path, true, false, row),
    [shell],
  );
}

/** The device's last ledger account per verified identity and branch: presentation only. */
export function useRememberedAccount() {
  const { store, snapshot } = useSession();
  const [state, setState] = useState<{ scope: number; ready: boolean; accountId: string | null }>({
    scope: snapshot.scope,
    ready: false,
    accountId: null,
  });
  useEffect(() => {
    let active = true;
    // Reads and writes of the account run in the order asked: one viewed earlier never lands after a
    // later one, and a read sees the last one asked. Each acts only in the session scope it was asked
    // in (`store.scope`): one that waited while the branch changed touches nothing of the new branch.
    const asked = snapshot.scope;
    void inOrder(store.storage, 'loto.report.ledger-account', async () => {
      const scope = await store.scope(asked);
      const raw = await store.storage.getItem(
        `loto.report.ledger-account.v1:${scope.userId}:${scope.emailKey}:${scope.branchId}`,
      );
      store.assert(scope);
      if (active)
        setState({
          scope: scope.generation,
          ready: true,
          accountId: raw && /^[0-9a-f-]{36}$/i.test(raw) ? raw : null,
        });
    }).catch(() => {
      if (active) setState({ scope: snapshot.scope, ready: true, accountId: null });
    });
    return () => {
      active = false;
    };
  }, [store, snapshot.scope]);
  const remember = useCallback(
    (accountId: string) => {
      const asked = snapshot.scope;
      void inOrder(store.storage, 'loto.report.ledger-account', async () => {
        const scope = await store.scope(asked);
        await store.storage.setItem(
          `loto.report.ledger-account.v1:${scope.userId}:${scope.emailKey}:${scope.branchId}`,
          accountId,
        );
      }).catch(() => undefined);
    },
    [store, snapshot.scope],
  );
  const current = state.scope === snapshot.scope;
  return {
    ready: current && state.ready,
    accountId: current ? state.accountId : null,
    remember,
  };
}

/* Filter option lookups ------------------------------------------------------------------------ */

export interface OptionLookup {
  readonly options: readonly SelectOption[];
  readonly state: 'ready' | 'loading' | 'failed';
  readonly retry: () => void;
  readonly nameOf: (id: string | null) => string | null;
}
function useLookup(
  name: string,
  read: (signal: AbortSignal) => Promise<readonly SelectOption[]>,
  enabled: boolean,
): OptionLookup {
  const { snapshot } = useSession();
  const reads = useReportReads();
  const query = useQuery({
    queryKey: reportsKey(snapshot.scope, 'lookup', name),
    queryFn: ({ signal }) => read(signal),
    enabled: reads && enabled,
    retry: false,
    staleTime: 0,
  });
  const options = useMemo(() => query.data ?? [], [query.data]);
  const { refetch } = query;
  return {
    options,
    state: query.isError ? 'failed' : query.isSuccess ? 'ready' : 'loading',
    retry: () => void refetch(),
    nameOf: (id) => options.find((o) => o.value === id)?.label ?? null,
  };
}
/** Branch accounts as the server lists them (active). A retained inactive id stays a valid filter. */
export function useAccountOptions(types?: readonly string[], enabled = true): OptionLookup {
  const client = useScopedApiClient();
  return useLookup(
    `accounts:${types?.join(',') ?? 'all'}`,
    async (signal) =>
      (await getAccount({ client, signal })).data.accounts
        .filter((a) => !types || types.includes(a.type))
        .map((a) => ({ value: a.id, label: a.name })),
    enabled,
  );
}
export function useClientOptions(enabled = true): OptionLookup {
  const client = useScopedApiClient();
  return useLookup(
    'clients',
    async (signal) =>
      (await getClient({ client, signal })).data.clients.map((c) => ({
        value: c.id,
        label: c.name,
      })),
    enabled,
  );
}
export function useOperatorOptions(enabled = true): OptionLookup {
  const client = useScopedApiClient();
  return useLookup(
    'operators',
    async (signal) =>
      (await getOperator({ client, signal })).data.operators.map((o) => ({
        value: o.id,
        label: o.name,
      })),
    enabled,
  );
}
/** `Todos` first: the endpoint's optional filter is omitted for it. */
export const ALL = '__all__';
export const withAll = (options: readonly SelectOption[], label: string): SelectOption[] => [
  { value: ALL, label },
  ...options,
];
export const fromAll = (value: string | null) => (value === ALL || value === null ? null : value);

/* Rows ----------------------------------------------------------------------------------------- */

const RowRegistry = createContext<(id: string, view: View | null) => void>(() => undefined);
/**
 * Row registry of one report: a return from a drill-down scrolls the opener row back into view and
 * moves screen-reader focus to it; when a fresh read removed the row, focus goes to the heading.
 */
export function ReportRows({
  focusId,
  loaded,
  testID,
  children,
}: {
  focusId: string | undefined;
  loaded: boolean;
  testID?: string;
  children: ReactNode;
}) {
  const rows = useRef(new Map<string, View | null>());
  const root = useRef<View>(null);
  // The focused row when it was not on screen as the focus was applied: the earlier page or filter
  // stays shown while the requested one loads, so the row renders only afterwards.
  const pending = useRef<string | null>(null);
  const scrollIntoView = useScrollIntoView();
  const register = useCallback(
    (id: string, view: View | null) => {
      if (!view) {
        rows.current.delete(id);
        return;
      }
      rows.current.set(id, view);
      if (pending.current !== id) return;
      pending.current = null;
      setTimeout(() => {
        scrollIntoView(view);
        moveFocusTo(view);
      }, 0);
    },
    [scrollIntoView],
  );
  useEffect(() => {
    if (!focusId || !loaded) return;
    const timer = setTimeout(() => {
      const row = rows.current.get(focusId);
      pending.current = row ? null : focusId;
      const target = row ?? root.current;
      scrollIntoView(target);
      moveFocusTo(target);
    }, 0);
    return () => clearTimeout(timer);
  }, [focusId, loaded, scrollIntoView]);
  return (
    <RowRegistry.Provider value={register}>
      <View ref={root} testID={testID} style={{ gap: spacing.stack.sm }}>
        {children}
      </View>
    </RowRegistry.Provider>
  );
}
/** Registers a view as a place a drill-down returns to. */
export const useReturnTarget = () => useContext(RowRegistry);
/**
 * A place a drill-down returns to that is not a report row (a card, a claim, a line of a disclosure):
 * it is scrolled back into view and takes the reader's focus like a row does.
 */
export function ReturnTarget({
  id,
  testID,
  children,
}: {
  id: string;
  testID?: string;
  children: ReactNode;
}) {
  const register = useReturnTarget();
  return (
    <View
      ref={(view) => register(id, view)}
      testID={testID}
      accessible={false}
      style={{ gap: spacing.stack.xs }}
    >
      {children}
    </View>
  );
}
export interface RowLinkSpec {
  readonly label: string;
  /** Names the record (type, account, date, value) for assistive tech. */
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  readonly testID?: string;
}
/**
 * One record of a report on a narrow screen (grouped list row, table.md): the identity with its one
 * trailing link, then state and figures, then any further links. **Detalhes** opens every returned
 * field in a sheet — nothing is dropped and the row itself is never a press target.
 */
export function ReportRow({
  id,
  title,
  badges,
  lines,
  facts,
  links = [],
  highlight = false,
  testID,
  children,
}: {
  id: string;
  title: string;
  badges?: ReactNode;
  lines: readonly (string | null | false | undefined)[];
  /** Every returned field of the row, for the detail sheet. */
  facts?: readonly DetailRow[];
  /** The first link is the row's trailing action; the others follow its figures. */
  links?: readonly RowLinkSpec[];
  /** The row a drill-down returned to. */
  highlight?: boolean;
  testID: string;
  children?: ReactNode;
}) {
  const { colors } = useTheme();
  const register = useContext(RowRegistry);
  const [open, setOpen] = useState(false);
  const trigger = useRef<View>(null);
  const link = (spec: RowLinkSpec) => (
    <Button
      key={spec.label}
      label={spec.label}
      role="link"
      variant="link"
      accessibilityLabel={spec.accessibilityLabel ?? `${spec.label} — ${title}`}
      testID={spec.testID}
      onPress={spec.onPress}
    />
  );
  const details = facts?.length ? (
    <Button
      ref={trigger}
      label="Detalhes"
      variant="link"
      accessibilityLabel={`Detalhes — ${title}`}
      testID={`${testID}-details`}
      onPress={() => setOpen(true)}
    />
  ) : null;
  const [first, ...others] = links;
  return (
    <View
      ref={(view) => register(id, view)}
      testID={testID}
      accessible={false}
      style={highlight ? { backgroundColor: colors.sem.surface.selected } : undefined}
    >
      <GroupedRow title={title} action={first ? link(first) : details}>
        {badges ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
            {badges}
          </View>
        ) : null}
        {lines.map((line, index) =>
          line ? (
            <AppText key={index} variant="helper" selectable>
              {line}
            </AppText>
          ) : null,
        )}
        {children}
        {others.length || (first && details) ? (
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              columnGap: spacing.inline.lg,
            }}
          >
            {others.map(link)}
            {first ? details : null}
          </View>
        ) : null}
      </GroupedRow>
      {facts?.length ? (
        <Overlay
          visible={open}
          variant="bottom-sheet"
          title={title}
          returnFocus={trigger}
          onDismiss={() => setOpen(false)}
          testID={`${testID}-sheet`}
        >
          <DetailList rows={facts} testID={`${testID}-facts`} />
        </Overlay>
      ) : null}
    </View>
  );
}

/* Paging --------------------------------------------------------------------------------------- */

/** The endpoint's own page envelope with the applied request context (never a client total). */
export function ReportPager({
  page,
  pageSize,
  envelope,
  listName,
  loading,
  onChange,
  testID,
}: {
  page: number;
  pageSize: number;
  envelope: {
    readonly totalCount: number;
    readonly totalPages: number;
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
  };
  listName: string;
  loading: boolean;
  onChange: (next: { page: number; pageSize: number }) => void;
  testID: string;
}) {
  // A zero-page result keeps its count and hides the pager; a page beyond the last one is offered
  // an explicit way back instead of an "empty branch".
  if (envelope.totalPages <= 0) return null;
  // While another page or filter is being read, the envelope on screen is the earlier one's.
  if (page > envelope.totalPages && loading) return null;
  if (page > envelope.totalPages)
    return (
      <Notice
        kind="info"
        testID={`${testID}-out-of-range`}
        title="Esta página não existe mais para o filtro atual."
        actions={
          <Button
            label="Voltar à primeira página"
            testID={`${testID}-first`}
            onPress={() => onChange({ page: 1, pageSize })}
          />
        }
      />
    );
  return (
    <Pagination
      envelope={{ page, pageSize, ...envelope }}
      listName={listName}
      loading={loading}
      pageSizes={PAGE_SIZES}
      onPageChange={(next) => {
        if (next !== page) onChange({ page: next, pageSize });
      }}
      onPageSizeChange={(size) => onChange({ page: 1, pageSize: size })}
      testID={testID}
    />
  );
}

/** A quiet explanatory paragraph (the catalog's "Explanation" region). */
export function Explanation({ children, testID }: { children: string; testID?: string }) {
  return (
    <AppText variant="helper" tone="secondary" testID={testID}>
      {children}
    </AppText>
  );
}
/** Whole-filter totals are labelled as such wherever a pager is present. */
export const WHOLE_FILTER = 'Totais do filtro inteiro, em todas as páginas.';

/* Typed input kept on the device -------------------------------------------------------------- */

/**
 * What an earlier visit typed in this form and left: taken back for review or given up, always by the
 * person. A text that was sent is never offered as unsent: it is taken back only once the person
 * checked it was not registered. It also says when what is being typed could not be kept.
 */
export function KeptNotice<T>({
  draft,
  locked,
  onRestore,
  details,
  testID,
}: {
  draft: FormDraft<T>;
  /**
   * What closes the form's fields (its command on the way or its outcome unknown): restoring changes
   * the form's content, so it is closed then too.
   */
  locked: boolean;
  onRestore: (kept: T) => void;
  /** What the kept text is about, when the form that would take it is not open. */
  details?: string;
  testID: string;
}) {
  const { offered, problem } = draft;
  if (draft.reading) return <Skeleton label="Conferindo o texto guardado neste dispositivo…" />;
  return (
    <>
      {/* Sent, or kept while a request of the form is on the way: taken back only after the answer. */}
      {offered !== null && (draft.held || draft.sent) ? (
        <SentTextNotice
          testID={`${testID}-sent`}
          details={details}
          waiting={draft.held}
          locked={locked}
          onRestore={() => {
            draft.taken();
            onRestore(offered);
          }}
          onDiscard={draft.forget}
        />
      ) : offered !== null ? (
        <Notice
          kind="warning"
          testID={testID}
          title="Há texto guardado neste dispositivo."
          body={`${details ? `${details} ` : ''}Ainda não foi salvo no servidor. Confira os dados atuais antes de restaurar; restaurar não envia nada.`}
          actions={
            <>
              <Button
                label="Restaurar para revisão"
                testID={`${testID}-restore`}
                disabled={locked}
                disabledReason={RESTORE_LOCKED}
                onPress={() => {
                  draft.taken();
                  onRestore(offered);
                }}
              />
              <Button
                label="Descartar texto guardado"
                variant="secondary"
                testID={`${testID}-discard`}
                onPress={draft.forget}
              />
            </>
          }
        />
      ) : null}
      {problem ? (
        <Notice
          kind="warning"
          testID={`${testID}-problem`}
          title={problem}
          actions={
            draft.reread || draft.invalid ? (
              <>
                {draft.reread ? (
                  <Button
                    label="Ler de novo"
                    variant="secondary"
                    testID={`${testID}-reread`}
                    onPress={draft.reread}
                  />
                ) : null}
                {draft.invalid ? (
                  <Button
                    label="Descartar texto guardado"
                    variant="secondary"
                    testID={`${testID}-discard`}
                    onPress={draft.discardUnreadable}
                  />
                ) : null}
              </>
            ) : undefined
          }
        />
      ) : null}
    </>
  );
}
/**
 * A kept text that its form does not take any more: it is shown whole, so nothing typed is lost. One
 * that was sent (`sent`) is said to be so: whether it was registered is known on the server.
 */
export function KeptLeft({
  text,
  reason,
  sent = false,
  onDiscard,
  testID,
}: {
  text: readonly string[];
  reason: string;
  sent?: boolean;
  onDiscard: () => void;
  testID: string;
}) {
  return (
    <Notice
      kind="warning"
      testID={testID}
      title="O texto guardado neste dispositivo não pode mais ser usado aqui."
      body={`${reason} O que você digitou está abaixo; ${sent ? 'ele já foi enviado ao servidor, e pode ter sido registrado' : 'nada foi enviado'}.`}
      messages={text}
      actions={
        <Button
          label="Descartar texto guardado"
          variant="secondary"
          testID={`${testID}-discard`}
          onPress={onDiscard}
        />
      }
    />
  );
}
