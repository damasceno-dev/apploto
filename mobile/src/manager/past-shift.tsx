import { useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  getAccount,
  getOperator,
  getSession,
  getSessionSessionId,
  getSetting,
  hasApiErrorCode,
  parseETag,
  postSessionDeclare,
  postSessionSessionIdRearrange,
  toIfMatch,
  type RequestDeclarePastSessionJson,
  type ResponseDailyCloseJson,
  type ResponseSessionChainChangeJson,
} from '@loto/api';
import {
  dailyCloseStatusLabels,
  formatDate,
  parseCalendarDate,
  sessionCustodyStateLabels,
  type CalendarDate,
} from '@loto/core';
import { lockDateText, neverLocked } from '@/data/lock-date';
import { UnreadableReceiptError, readableReceipt } from '@/data/sent-text';
import { useScopedApiClient, useSession } from '@/session/provider';
import { useShell } from '@/shell/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  DateField,
  DetailList,
  ErrorSummary,
  FieldsLocked,
  FormField,
  INVALID_DATE,
  INVALID_TIME,
  Notice,
  RowActions,
  RuledSection,
  Select,
  Skeleton,
  TextField,
  TimeField,
  UncertainNotice,
  dateEntryValue,
  timeEntryValue,
  type FieldEntry,
  type SummaryMessage,
} from '@/ui';
import { usePageScope } from '@/ui/page-scope';
import type { CommandSend, DurableCommand } from '@/day/common';
import {
  CommandState,
  errorMessages,
  managerKey,
  useDecisionCommand,
  useManagerReads,
  useOnceCommand,
} from './common';
import {
  endsAfter,
  instantMs,
  keptOrTypedInstant,
  usableZone,
  utcToWall,
  wallToUtcCandidates,
} from './branch-offset';

/*
 * Registrar turno esquecido (`POST /session/declare`, Idempotency-Key) and Reposicionar turno
 * (`POST /session/{id}/rearrange`, If-Match), Manager/Admin, spec §6.20 F2 and blueprint
 * past-shift.md. Wall times are converted under the zone `GET /branch/current` publishes
 * (`snapshot.clock.timeZone`), on the chosen date; without a usable zone nothing is sent. The order of
 * an interval is checked on the resolved instants, never on the `hh:mm` text.
 */

export const GAP_MESSAGE =
  'Este horário não existe nesta data na filial (mudança de horário de verão).';
export const ORDER_MESSAGE = 'O fim precisa ser depois do início, no mesmo dia.';
export const ZONE_MISSING = 'Não foi possível ler o fuso horário da filial.';
const REASON_MAX = 500;
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

type Field = 'caixa' | 'data' | 'inicio' | 'fim' | 'responsavel' | 'motivo';
type Problems = Partial<Record<Field, string>>;
const fieldOrder: readonly Field[] = ['caixa', 'data', 'inicio', 'fim', 'responsavel', 'motivo'];
const fieldLabels: Record<Field, string> = {
  caixa: 'Caixa',
  data: 'Data',
  inicio: 'Início',
  fim: 'Fim',
  responsavel: 'Responsável pelo caixa',
  motivo: 'Motivo',
};

/** The interval's own checks (both screens): formats, skipped wall times and the reason. */
export function intervalProblems(
  day: string | null,
  start: string,
  end: string,
  reason: string,
  zone: string,
  dayMessage: string,
): Problems {
  const found: Problems = {};
  if (day === null) found.data = dayMessage;
  if (!timePattern.test(start)) found.inicio = 'Informe o início no formato hh:mm.';
  if (!timePattern.test(end)) found.fim = 'Informe o fim no formato hh:mm.';
  if (day !== null && !found.inicio && wallToUtcCandidates(day, start, zone).length === 0)
    found.inicio = GAP_MESSAGE;
  if (day !== null && !found.fim && wallToUtcCandidates(day, end, zone).length === 0)
    found.fim = GAP_MESSAGE;
  if (!reason.trim()) found.motivo = 'Informe o motivo.';
  return found;
}

type Entries = Partial<Record<'data' | 'inicio' | 'fim', FieldEntry>>;

/**
 * The date and times as the fields show them at submit time. A field whose text is not its
 * committed value (an edit not committed yet, or one that did not parse) is read from its text:
 * the form sends what is on screen or nothing, never an earlier valid value.
 */
export function shownInterval(
  entries: Entries,
  committed: { readonly day: string | null; readonly start: string; readonly end: string },
): { day: string | null; start: string; end: string; problems: Problems } {
  const problems: Problems = {};
  let { day, start, end } = committed;
  const date = entries.data;
  if (date && date.state !== 'valid') {
    const value = dateEntryValue(date.text);
    if (value === undefined) problems.data = INVALID_DATE;
    else day = value === null ? null : String(value);
  }
  const time = (key: 'inicio' | 'fim', current: string) => {
    const entry = entries[key];
    if (!entry || entry.state === 'valid') return current;
    const value = timeEntryValue(entry.text);
    if (value === undefined) {
      problems[key] = INVALID_TIME;
      return current;
    }
    return value ?? '';
  };
  start = time('inicio', start);
  end = time('fim', end);
  return { day, start, end, problems };
}

const summary = (problems: Problems): SummaryMessage[] =>
  fieldOrder
    .filter((field) => problems[field])
    .map((field) => ({ text: `${fieldLabels[field]}: ${problems[field]!}` }));

const isLocked = (lockDate: string | null | undefined, day: string | null) =>
  !!day && !neverLocked(lockDate) && day <= lockDate!.slice(0, 10);

const dateText = (day: string) => {
  const parsed = parseCalendarDate(day.slice(0, 10));
  return parsed ? formatDate(parsed) : day;
};

function wallInterval(
  custody: Pick<ResponseDailyCloseJson['custody'], 'startedAt' | 'endedAt'>,
  zone: string | null,
) {
  if (!zone) return '—';
  const start = custody.startedAt ? utcToWall(custody.startedAt, zone) : null;
  const end = custody.endedAt ? utcToWall(custody.endedAt, zone) : null;
  return `${start?.time ?? '—'} – ${end?.time ?? 'em aberto'}`;
}

function useZone(): string | null {
  const { snapshot } = useSession();
  const zone = snapshot.clock?.timeZone ?? null;
  return usableZone(zone) ? zone : null;
}

function ZoneNotice({ zone }: { zone: string | null }) {
  return zone ? null : (
    <Notice
      kind="danger"
      testID="past-shift-zone"
      title={ZONE_MISSING}
      body="Sem ele, os horários não são convertidos e nada é enviado."
    />
  );
}

/** The other shifts of one cashbox on one day: an overlap is visible before sending. */
function DayShifts({
  accountId,
  day,
  zone,
  exceptId,
}: {
  accountId: string;
  day: string;
  zone: string | null;
  exceptId?: string;
}) {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const reads = useManagerReads();
  const sessions = useQuery({
    queryKey: managerKey(snapshot.scope, 'past-shift-day', accountId, day),
    queryFn: async ({ signal }) =>
      (
        await getSession(
          { AccountId: accountId, DateFrom: day, DateTo: day, PageSize: 50 },
          { client, signal },
        )
      ).data,
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
  const rows = (sessions.data?.items ?? []).filter((row) => row.id !== exceptId);
  return (
    <View style={{ gap: spacing.stack.xs }} testID="past-shift-day">
      <AppText variant="body-strong">{`Turnos deste caixa em ${dateText(day)}`}</AppText>
      {sessions.isError ? (
        <Notice
          kind="warning"
          title="Não foi possível ler os turnos deste dia."
          messages={errorMessages(sessions.error)}
          actions={<Button label="Tentar ler de novo" onPress={() => void sessions.refetch()} />}
        />
      ) : !sessions.data ? (
        <AppText>Carregando turnos…</AppText>
      ) : rows.length === 0 ? (
        <AppText>Nenhum outro turno neste caixa neste dia.</AppText>
      ) : (
        rows.map((row) => (
          <View key={row.id} style={{ gap: spacing.stack.xs }} testID={`past-shift-day-${row.id}`}>
            <AppText>{`${wallInterval(row.custody, zone)} · ${row.custody.custodianOperatorName ?? 'sem responsável'}`}</AppText>
            <RowActions>
              <Badge
                kind="status"
                domain="daily-close-status"
                value={row.status}
                context="Situação:"
              />
              <Button
                variant="link"
                label="Abrir fechamento"
                accessibilityLabel={`Abrir fechamento do turno ${wallInterval(row.custody, zone)}`}
                onPress={() => void shell.navigate(`/fechamentos/${row.id}`, true)}
              />
            </RowActions>
          </View>
        ))
      )}
    </View>
  );
}

/** What the command changed in the chain (only a command's own answer carries it). */
function ChainResult({
  result,
  testID,
}: {
  result: ResponseSessionChainChangeJson;
  testID: string;
}) {
  const shell = useShell();
  const s = result.session;
  const affected = result.affectedSessions;
  return (
    <Notice
      kind="success"
      testID={testID}
      title="Turno registrado no servidor."
      body={`${s.accountName} · ${dateText(s.date)} · turno ${s.custody.sequence ?? '—'} · ${dailyCloseStatusLabels[s.status]}`}
      messages={[
        ...(result.movedTransactionIds.length > 0
          ? [
              `${result.movedTransactionIds.length} lançamento(s) do turno passaram para a nova data.`,
            ]
          : []),
        ...(affected.length === 0
          ? ['Nenhum turno seguinte teve a abertura alterada.']
          : affected.map(
              (row) =>
                `Turno ${row.sequence ?? '—'} · ${dailyCloseStatusLabels[row.status]}${row.openingRecheckRequired ? ' · abertura a reconferir' : ''}${row.discrepancyRevised ? ' · diferença de abertura revista' : ''}`,
            )),
      ]}
      actions={
        <View style={{ gap: spacing.stack.sm }}>
          <Button
            label="Contar o turno"
            testID={`${testID}-count`}
            fullWidth
            onPress={() => void shell.navigate(`/fechamentos/${s.id}`, true)}
          />
          {affected.map((row) => (
            <Button
              key={row.sessionId}
              variant="link"
              label={`Abrir turno ${row.sequence ?? '—'}`}
              onPress={() => void shell.navigate(`/fechamentos/${row.sessionId}`, true)}
            />
          ))}
          <Button
            variant="secondary"
            label="Voltar para a fila"
            testID={`${testID}-queue`}
            fullWidth
            onPress={() => void shell.navigate(`/gestao/fila?date=${s.date.slice(0, 10)}`, false)}
          />
        </View>
      }
    />
  );
}

/* Record ---------------------------------------------------------------------------------------- */

const DECLARE_RESOURCE = 'manager/past-shift/declare';
const declareFingerprint = (body: RequestDeclarePastSessionJson) =>
  JSON.stringify(['session-declare', body]);
const declareSend =
  (body: RequestDeclarePastSessionJson): CommandSend<ResponseSessionChainChangeJson> =>
  async (key, client) => {
    const response = await postSessionDeclare(body, { 'Idempotency-Key': key }, { client });
    if (!readableReceipt(response) || !response.data?.session) throw new UnreadableReceiptError();
    return response.data;
  };
function declareResend(fingerprint: string): CommandSend | null {
  try {
    const parts: unknown = JSON.parse(fingerprint);
    if (!Array.isArray(parts) || parts.length !== 2 || parts[0] !== 'session-declare') return null;
    const body = parts[1] as RequestDeclarePastSessionJson;
    if (
      typeof body?.accountId !== 'string' ||
      typeof body.custodianOperatorId !== 'string' ||
      typeof body.startedAt !== 'string' ||
      typeof body.endedAt !== 'string'
    )
      return null;
    return declareSend(body) as CommandSend;
  } catch {
    return null;
  }
}

export function PastShiftDeclare() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const reads = useManagerReads();
  const params = useLocalSearchParams<{ date?: string; accountId?: string }>();
  const today = snapshot.clock!.branchLocalDate;
  const zone = useZone();
  const scope = snapshot.scope;
  const [result, setResult] = useState<ResponseSessionChainChangeJson | null>(null);
  const durable = useMemo<DurableCommand>(
    () => ({
      resource: DECLARE_RESOURCE,
      resend: declareResend,
      recovered: (value) => setResult(value as ResponseSessionChainChangeJson),
    }),
    [],
  );
  const declare = useDecisionCommand(durable);
  const accounts = useQuery({
    queryKey: managerKey(scope, 'past-shift-accounts'),
    queryFn: async ({ signal }) => (await getAccount({ client, signal })).data.accounts,
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
  const operators = useQuery({
    queryKey: managerKey(scope, 'past-shift-operators'),
    queryFn: async ({ signal }) => (await getOperator({ client, signal })).data.operators,
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
  const setting = useQuery({
    queryKey: managerKey(scope, 'setting'),
    queryFn: ({ signal }) => getSetting({ client, signal }),
    select: (r) => r.data,
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
  const initialDay =
    params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) && params.date <= today
      ? params.date
      : null;
  const [accountId, setAccountId] = useState(params.accountId ?? '');
  const [day, setDay] = useState<string | null>(initialDay);
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [custodian, setCustodian] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [attempt, setAttempt] = useState(0);
  const [entries, setEntries] = useState<Entries>({});
  const entry = (key: keyof Entries) => (next: FieldEntry) =>
    setEntries((current) => ({ ...current, [key]: next }));
  const lockDate = setting.data?.lockDate;
  const locked = isLocked(lockDate, day);
  usePageScope(
    `Turno passado de um caixa · ${setting.data ? lockDateText(lockDate) : setting.isError ? 'data de bloqueio não verificada' : 'verificando bloqueio…'}`,
    'past-shift-new-context',
  );
  const cashboxes = (accounts.data ?? []).filter((row) => row.type === 'Terminal');
  const submit = () => {
    if (!zone) return;
    const shown = shownInterval(entries, { day, start, end });
    const found: Problems = {
      ...(accountId ? {} : { caixa: 'Escolha o caixa.' }),
      ...(custodian ? {} : { responsavel: 'Escolha o responsável pelo caixa.' }),
      ...intervalProblems(
        shown.day,
        shown.start,
        shown.end,
        reason,
        zone,
        'Informe a data do turno.',
      ),
      ...shown.problems,
    };
    setAttempt((n) => n + 1);
    setProblems(found);
    if (Object.keys(found).length || shown.day === null) return;
    if (isLocked(lockDate, shown.day))
      return setProblems({ data: `${lockDateText(lockDate)}: esta data está em mês bloqueado.` });
    const startedAt = wallToUtcCandidates(shown.day, shown.start, zone)[0] ?? null;
    // An end typed in a repeated hour is its first occurrence after the start.
    const endedAt = startedAt
      ? keptOrTypedInstant(
          { day: shown.day, time: shown.end },
          { day: null, time: '', instant: null },
          zone,
          startedAt,
        )
      : null;
    if (!startedAt || !endedAt) return;
    if (!endsAfter(startedAt, endedAt)) return setProblems({ fim: ORDER_MESSAGE });
    const body: RequestDeclarePastSessionJson = {
      accountId,
      custodianOperatorId: custodian,
      startedAt,
      endedAt,
      reason: reason.trim(),
    };
    void declare.run(declareFingerprint(body), declareSend(body), (value) => setResult(value));
  };
  const formLocked = declare.locked || result !== null;
  if (!reads && !accounts.data) return <Skeleton />;
  return (
    <View style={{ gap: spacing.stack.md }} testID="past-shift-new">
      <AppText>
        Use quando um turno aconteceu e não foi aberto no sistema. O turno é registrado já
        encerrado, em rascunho, e a abertura vem do turno anterior deste caixa. Depois, conte os
        valores no fechamento do turno. Turnos seguintes deste caixa podem ter a abertura alterada.
      </AppText>
      <ZoneNotice zone={zone} />
      {result ? (
        <>
          <ChainResult result={result} testID="past-shift-new-result" />
          <Button
            variant="secondary"
            label="Registrar outro turno"
            testID="past-shift-new-another"
            fullWidth
            onPress={() => {
              declare.clear();
              setResult(null);
              setStart('');
              setEnd('');
              setReason('');
              setProblems({});
            }}
          />
        </>
      ) : null}
      {Object.keys(problems).length ? (
        <ErrorSummary
          key={attempt}
          title="Confira os campos do turno."
          messages={summary(problems)}
          testID="past-shift-new-errors"
        />
      ) : null}
      {[accounts, operators, setting].some((q) => q.isError) ? (
        <Notice
          kind="danger"
          title="Não foi possível ler os dados do formulário."
          messages={errorMessages(accounts.error ?? operators.error ?? setting.error ?? null)}
          actions={
            <Button
              label="Tentar ler de novo"
              onPress={() => {
                void accounts.refetch();
                void operators.refetch();
                void setting.refetch();
              }}
            />
          }
        />
      ) : null}
      <RuledSection title="Turno" testID="past-shift-new-form">
        <FieldsLocked locked={formLocked}>
          <FormField label="Caixa" required error={problems.caixa}>
            <Select
              testID="past-shift-new-account"
              value={accountId || null}
              onValueChange={setAccountId}
              searchable
              resultNoun="caixas"
              state={accounts.isError ? 'failed' : accounts.data ? 'ready' : 'loading'}
              onRetry={() => void accounts.refetch()}
              options={cashboxes.map((row) => ({ value: row.id, label: row.name }))}
            />
          </FormField>
          <FormField
            label="Data do turno"
            required
            error={
              problems.data ??
              (locked ? `${lockDateText(lockDate)}: esta data está em mês bloqueado.` : undefined)
            }
          >
            <DateField
              testID="past-shift-new-date"
              value={day ? (parseCalendarDate(day) as CalendarDate) : null}
              max={parseCalendarDate(today) as CalendarDate}
              today={parseCalendarDate(today) as CalendarDate}
              onValueChange={(next) => setDay(next ? String(next) : null)}
              onEntryChange={entry('data')}
            />
          </FormField>
          <FormField
            label="Início"
            required
            helper="Horário da filial, 24 horas."
            error={problems.inicio}
          >
            <TimeField
              testID="past-shift-new-start"
              value={start || null}
              onValueChange={(next) => setStart(next ?? '')}
              onEntryChange={entry('inicio')}
            />
          </FormField>
          <FormField
            label="Fim"
            required
            helper="No mesmo dia do início; o turno precisa ter terminado."
            error={problems.fim}
          >
            <TimeField
              testID="past-shift-new-end"
              value={end || null}
              onValueChange={(next) => setEnd(next ?? '')}
              onEntryChange={entry('fim')}
            />
          </FormField>
          <FormField
            label="Responsável pelo caixa"
            required
            helper="O operador que ficou com o caixa."
            error={problems.responsavel}
          >
            <Select
              testID="past-shift-new-custodian"
              value={custodian || null}
              onValueChange={setCustodian}
              searchable
              resultNoun="operadores"
              state={operators.isError ? 'failed' : operators.data ? 'ready' : 'loading'}
              onRetry={() => void operators.refetch()}
              options={(operators.data ?? []).map((row) => ({ value: row.id, label: row.name }))}
            />
          </FormField>
          <FormField
            label="Motivo"
            required
            helper="Fica no histórico do turno."
            error={problems.motivo}
          >
            <TextField
              testID="past-shift-new-reason"
              kind="textarea"
              maxLength={REASON_MAX}
              value={reason}
              onChangeText={setReason}
            />
          </FormField>
        </FieldsLocked>
        {accountId && day ? <DayShifts accountId={accountId} day={day} zone={zone} /> : null}
        <CommandState
          command={declare}
          receipt="Turno registrado no servidor."
          testID="past-shift-new-command"
        />
        <Button
          label="Registrar turno"
          testID="past-shift-new-submit"
          loading={declare.pending}
          loadingLabel="Registrando…"
          fullWidth
          disabled={formLocked || declare.blocked || locked || !zone}
          onPress={submit}
        />
      </RuledSection>
    </View>
  );
}

/* Rearrange ------------------------------------------------------------------------------------- */

interface Loaded {
  readonly session: ResponseDailyCloseJson;
  readonly version: number;
}
/** The form is a snapshot of one read: its version is what the command's If-Match carries. */
interface MoveForm {
  readonly version: number;
  readonly date: string;
  readonly day: string | null;
  readonly start: string;
  readonly end: string;
  readonly origin: {
    readonly day: string | null;
    readonly start: string;
    readonly end: string;
    readonly startedAt: string | null;
    readonly endedAt: string | null;
  };
}
type MoveState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'done'; readonly result: ResponseSessionChainChangeJson }
  | { readonly kind: 'recovered'; readonly session: ResponseDailyCloseJson; readonly from: string }
  | { readonly kind: 'changed' }
  | { readonly kind: 'unread'; readonly error: unknown };

function formOf(session: ResponseDailyCloseJson, version: number, zone: string): MoveForm {
  const startWall = session.custody.startedAt ? utcToWall(session.custody.startedAt, zone) : null;
  const endWall = session.custody.endedAt ? utcToWall(session.custody.endedAt, zone) : null;
  const day = startWall?.date ?? session.date.slice(0, 10);
  return {
    version,
    date: session.date.slice(0, 10),
    day,
    start: startWall?.time ?? '',
    end: endWall?.time ?? '',
    origin: {
      day,
      start: startWall?.time ?? '',
      end: endWall?.time ?? '',
      startedAt: session.custody.startedAt ?? null,
      endedAt: session.custody.endedAt ?? null,
    },
  };
}

/** The instant to send for one endpoint: the stored one when left as shown, else the typed one. */
export function endpointInstant(
  form: MoveForm,
  which: 'start' | 'end',
  zone: string,
  after?: string | null,
) {
  return keptOrTypedInstant(
    { day: form.day, time: form[which] },
    {
      day: form.origin.day,
      time: form.origin[which],
      instant: which === 'start' ? form.origin.startedAt : form.origin.endedAt,
    },
    zone,
    after,
  );
}

/** A finished Draft shift whose start the operator did not acknowledge (blueprint eligibility). */
export function movable(session: Pick<ResponseDailyCloseJson, 'status' | 'custody'>) {
  return (
    session.status === 'Draft' &&
    (session.custody.custodyState === 'Finished' ||
      session.custody.custodyState === 'HandedOver') &&
    !session.custody.openingAcknowledged
  );
}

export function PastShiftRearrange() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const reads = useManagerReads();
  const params = useLocalSearchParams<{ id: string }>();
  const id = params.id;
  const today = snapshot.clock!.branchLocalDate;
  const zone = useZone();
  const scope = snapshot.scope;
  const session = useQuery({
    queryKey: managerKey(scope, 'past-shift', id),
    queryFn: async ({ signal }): Promise<Loaded> => {
      const response = await getSessionSessionId(id, { client, signal });
      const version = parseETag(response.headers.get('etag')) ?? response.data.version;
      return { session: response.data, version };
    },
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
  const setting = useQuery({
    queryKey: managerKey(scope, 'setting'),
    queryFn: ({ signal }) => getSetting({ client, signal }),
    select: (r) => r.data,
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
  const command = useOnceCommand();
  const [state, setState] = useState<MoveState>({ kind: 'idle' });
  const [form, setForm] = useState<MoveForm | null>(null);
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [entries, setEntries] = useState<Entries>({});
  const entry = (key: keyof Entries) => (next: FieldEntry) =>
    setEntries((current) => ({ ...current, [key]: next }));
  const [attempt, setAttempt] = useState(0);
  const [settling, setSettling] = useState(false);
  const sent = useRef<{
    version: number;
    date: string;
    startedAt: string;
    endedAt: string;
  } | null>(null);
  const current = session.data?.session ?? null;
  if (form === null && session.data && zone)
    setForm(formOf(session.data.session, session.data.version, zone));
  const lockDate = setting.data?.lockDate;
  usePageScope(
    current
      ? `${current.accountName} · ${dateText(current.date)} · ${setting.data ? lockDateText(lockDate) : 'verificando bloqueio…'}`
      : 'Carregando turno…',
    'past-shift-move-context',
    undefined,
    current?.status,
  );
  const settled = state.kind === 'done' || state.kind === 'recovered';
  const drifted =
    !!form && !!session.data && session.data.version !== form.version && state.kind === 'idle';
  const lockedNow = !!current && isLocked(lockDate, current.date.slice(0, 10));
  const lockedTarget = !!form && isLocked(lockDate, form.day);
  const canMove = !!current && movable(current);
  const fieldsLocked = !canMove || command.locked || settled || settling;
  const stale = hasApiErrorCode(command.error, 'SESSION_STALE_WRITE');

  const reload = async () => {
    setState({ kind: 'idle' });
    setProblems({});
    command.clear();
    const [fresh] = await Promise.all([session.refetch(), setting.refetch()]);
    setForm(fresh.data && zone ? formOf(fresh.data.session, fresh.data.version, zone) : null);
  };

  const submit = () => {
    if (!form || !zone) return;
    const shown = shownInterval(entries, form);
    const found = {
      ...intervalProblems(shown.day, shown.start, shown.end, reason, zone, 'Informe a nova data.'),
      ...shown.problems,
    };
    setAttempt((n) => n + 1);
    setProblems(found);
    if (Object.keys(found).length || shown.day === null) return;
    if (isLocked(lockDate, shown.day))
      return setProblems({ data: `${lockDateText(lockDate)}: esta data está em mês bloqueado.` });
    const typed = { ...form, day: shown.day, start: shown.start, end: shown.end };
    const startedAt = endpointInstant(typed, 'start', zone);
    const endedAt = startedAt ? endpointInstant(typed, 'end', zone, startedAt) : null;
    if (!startedAt || !endedAt) return;
    if (!endsAfter(startedAt, endedAt)) return setProblems({ fim: ORDER_MESSAGE });
    // The version the form was filled from: never a later background read the person has not seen.
    const target = { version: form.version, date: form.date, startedAt, endedAt };
    sent.current = target;
    setState({ kind: 'idle' });
    void command.run(
      async () => {
        const response = await postSessionSessionIdRearrange(
          id,
          { startedAt, endedAt, reason: reason.trim() },
          { 'If-Match': toIfMatch(target.version) },
          { client },
        );
        if (!readableReceipt(response) || !response.data?.session)
          throw new UnreadableReceiptError();
        return response.data;
      },
      async (result) => {
        setState({ kind: 'done', result });
        await Promise.all([session.refetch(), setting.refetch()]);
      },
    );
  };

  /**
   * A lost answer: read the shift. A new version with exactly the interval sent is the move (its
   * chain effects stay unverified); the old version means nothing changed. Nothing is resent here.
   */
  const settle = async () => {
    const target = sent.current;
    if (!target) return;
    setSettling(true);
    try {
      const fresh = await getSessionSessionId(id, { client });
      const version = parseETag(fresh.headers.get('etag')) ?? fresh.data.version;
      const c = fresh.data.custody;
      const moved =
        version !== target.version &&
        !!c.startedAt &&
        !!c.endedAt &&
        instantMs(c.startedAt) === instantMs(target.startedAt) &&
        instantMs(c.endedAt) === instantMs(target.endedAt);
      command.clear();
      setState(
        moved
          ? { kind: 'recovered', session: fresh.data, from: target.date }
          : version === target.version
            ? { kind: 'idle' }
            : { kind: 'changed' },
      );
      void session.refetch();
    } catch (error) {
      setState({ kind: 'unread', error });
    } finally {
      setSettling(false);
    }
  };

  if (session.isError)
    return (
      <Notice
        kind="danger"
        testID="past-shift-move-read"
        title="Não foi possível ler o turno."
        messages={errorMessages(session.error)}
        actions={<Button label="Tentar ler de novo" onPress={() => void session.refetch()} />}
      />
    );
  if (!current) return <Skeleton />;
  const recovered = state.kind === 'recovered' ? state : null;
  return (
    <View style={{ gap: spacing.stack.md }} testID="past-shift-move">
      <DetailList
        rows={[
          {
            label: 'Responsável pelo caixa',
            value: current.custody.custodianOperatorName ?? 'Sem responsável identificado',
          },
          { label: 'Horário atual', value: wallInterval(current.custody, zone) },
          {
            label: 'Situação do turno',
            value: current.custody.custodyState
              ? sessionCustodyStateLabels[current.custody.custodyState]
              : '—',
          },
          { label: 'Turno no caixa', value: String(current.custody.sequence ?? '—') },
        ]}
      />
      <ZoneNotice zone={zone} />
      {!canMove && !settled ? (
        <Notice
          kind="info"
          testID="past-shift-move-ineligible"
          title="Este turno não pode ser reposicionado agora."
          body="Só um turno encerrado, em rascunho e sem início conferido pelo operador muda de horário. Para um turno enviado ou aprovado, desfaça o envio ou reabra antes."
        />
      ) : null}
      {lockedNow && !settled ? (
        <Notice
          kind="warning"
          testID="past-shift-move-locked"
          title="A data atual deste turno está em mês bloqueado."
        />
      ) : null}
      {state.kind === 'done' ? (
        <ChainResult result={state.result} testID="past-shift-move-result" />
      ) : null}
      {recovered ? (
        <Notice
          kind="warning"
          testID="past-shift-move-recovered"
          title="O turno foi reposicionado, mas os efeitos não foram confirmados."
          body={`A leitura do turno mostra o novo horário (${recovered.session.accountName} · ${dateText(recovered.session.date)} · ${dailyCloseStatusLabels[recovered.session.status]}). A resposta original não chegou, então não se sabe aqui quais turnos seguintes tiveram a abertura alterada nem quantos lançamentos mudaram de data. Confira a fila das duas datas.`}
          actions={
            <View style={{ gap: spacing.stack.sm }}>
              <Button
                label="Abrir fechamento"
                fullWidth
                onPress={() => void shell.navigate(`/fechamentos/${id}`, true)}
              />
              <Button
                variant="secondary"
                fullWidth
                label={`Fila de ${dateText(recovered.from)}`}
                onPress={() => void shell.navigate(`/gestao/fila?date=${recovered.from}`, false)}
              />
              {recovered.session.date.slice(0, 10) !== recovered.from ? (
                <Button
                  variant="secondary"
                  fullWidth
                  label={`Fila de ${dateText(recovered.session.date)}`}
                  onPress={() =>
                    void shell.navigate(
                      `/gestao/fila?date=${recovered.session.date.slice(0, 10)}`,
                      false,
                    )
                  }
                />
              ) : null}
            </View>
          }
        />
      ) : null}
      {drifted ? (
        <Notice
          kind="warning"
          testID="past-shift-move-drifted"
          title="O turno mudou desde que o formulário foi preenchido."
          body="O envio usa a versão que você leu e será recusado. Leia o horário atual antes de decidir reposicionar."
          actions={<Button label="Usar o horário atual" onPress={() => void reload()} />}
        />
      ) : null}
      {state.kind === 'changed' ? (
        <Notice
          kind="warning"
          testID="past-shift-move-changed"
          title="O turno mudou, mas não para o horário enviado."
          body="Confira os horários atuais abaixo antes de decidir enviar de novo."
          actions={<Button label="Usar o horário atual" onPress={() => void reload()} />}
        />
      ) : null}
      {command.uncertain && !settled ? (
        <UncertainNotice
          testID="past-shift-move-uncertain"
          messages={errorMessages(command.error)}
          recovery={
            <Button
              label="Ler o turno atual"
              testID="past-shift-move-settle"
              loading={settling}
              onPress={() => void settle()}
            />
          }
        />
      ) : null}
      {state.kind === 'unread' ? (
        <Notice
          kind="warning"
          title="Não foi possível ler o turno agora."
          messages={errorMessages(state.error)}
          actions={<Button label="Tentar ler de novo" onPress={() => void settle()} />}
        />
      ) : null}
      {command.postWriteError ? (
        <Notice
          kind="warning"
          title="Turno registrado no servidor. A releitura não foi concluída."
          body="Nada será enviado de novo."
          messages={errorMessages(command.postWriteError)}
          actions={<Button label="Ler o turno atual" onPress={() => void reload()} />}
        />
      ) : null}
      {command.error && !command.uncertain ? (
        <Notice
          kind="danger"
          testID="past-shift-move-refused"
          title={
            stale ? 'O turno mudou desde a sua leitura.' : 'Não foi possível reposicionar o turno.'
          }
          messages={errorMessages(command.error)}
          actions={
            stale ? (
              <Button
                label="Ler o turno atual"
                testID="past-shift-move-reread"
                onPress={() => void reload()}
              />
            ) : undefined
          }
        />
      ) : null}
      {Object.keys(problems).length ? (
        <ErrorSummary
          key={attempt}
          title="Confira os campos."
          messages={summary(problems)}
          testID="past-shift-move-errors"
        />
      ) : null}
      {form ? (
        <RuledSection title="Novo horário" testID="past-shift-move-form">
          <FieldsLocked locked={fieldsLocked}>
            <FormField
              label="Nova data"
              required
              error={
                problems.data ??
                (lockedTarget
                  ? `${lockDateText(lockDate)}: esta data está em mês bloqueado.`
                  : undefined)
              }
            >
              <DateField
                testID="past-shift-move-date"
                value={form.day ? (parseCalendarDate(form.day) as CalendarDate) : null}
                max={parseCalendarDate(today) as CalendarDate}
                today={parseCalendarDate(today) as CalendarDate}
                onValueChange={(next) => setForm({ ...form, day: next ? String(next) : null })}
                onEntryChange={entry('data')}
              />
            </FormField>
            <FormField label="Início" required helper="Horário da filial." error={problems.inicio}>
              <TimeField
                testID="past-shift-move-start"
                value={form.start || null}
                onValueChange={(next) => setForm({ ...form, start: next ?? '' })}
                onEntryChange={entry('inicio')}
              />
            </FormField>
            <FormField label="Fim" required error={problems.fim}>
              <TimeField
                testID="past-shift-move-end"
                value={form.end || null}
                onValueChange={(next) => setForm({ ...form, end: next ?? '' })}
                onEntryChange={entry('fim')}
              />
            </FormField>
            <FormField
              label="Motivo"
              required
              helper="Fica no histórico do turno."
              error={problems.motivo}
            >
              <TextField
                testID="past-shift-move-reason"
                kind="textarea"
                maxLength={REASON_MAX}
                value={reason}
                onChangeText={setReason}
              />
            </FormField>
          </FieldsLocked>
          {form.day ? (
            <DayShifts
              accountId={current.accountId}
              day={form.day}
              zone={zone}
              exceptId={current.id}
            />
          ) : null}
          <AppText variant="helper" tone="secondary">
            Os lançamentos do turno vão para a nova data junto com ele. Os valores contados não
            mudam aqui: corrija a contagem no fechamento do turno. Turnos seguintes, na posição
            antiga e na nova, podem ter a abertura alterada.
          </AppText>
          <Button
            label="Reposicionar turno"
            testID="past-shift-move-submit"
            loading={command.pending}
            loadingLabel="Enviando…"
            fullWidth
            disabled={fieldsLocked || command.blocked || lockedTarget || lockedNow || !zone}
            onPress={submit}
          />
          <Button
            variant="secondary"
            label="Abrir fechamento"
            testID="past-shift-move-close"
            fullWidth
            onPress={() => void shell.navigate(`/fechamentos/${id}`, true)}
          />
        </RuledSection>
      ) : null}
    </View>
  );
}
