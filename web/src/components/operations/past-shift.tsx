'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getBranchCurrent,
  getSessionSessionId,
  postSessionDeclare,
  postSessionSessionIdRearrange,
  toIfMatch,
  type ResponseDailyCloseJson,
  type ResponseListDailyCloseItemJson,
  type ResponseSessionChainChangeJson,
} from '@loto/api';
import { useGetAccount, useGetOperator, useGetSession, useGetSetting } from '@loto/api/queries';
import {
  dailyCloseStatusLabels,
  formatDate,
  parseCalendarDate,
  sessionCustodyStateLabels,
  type CalendarDate,
} from '@loto/core';
import { failureCode, type MutationFailure } from '@/client/mutations/classify';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Section, useBase } from '@/components/reports/report-kit';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DateField, TimeField } from '@/components/ui/date-picker';
import { DetailList } from '@/components/ui/detail-list';
import { FormField } from '@/components/ui/form-field';
import { isWallClockTime } from '@/components/ui/calendar';
import { Textarea } from '@/components/ui/input';
import { ErrorSummary, Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { keptOrTypedInstant, offsetMinutesAt, utcToWall, wallToUtcIso } from '@/lib/branch-offset';
import { lockDateText } from '@/lib/lock-date';
import { OperationLink as ButtonLink } from './operational-navigation';
import { useFinancialCommand, useSingleDispatch } from './operation-feedback';

/**
 * The IANA zone the server computes branch dates in (`GET /branch/current` → `timeZone`, v70; see
 * `branch-offset.ts`): the past-shift commands take UTC instants, the person types branch wall times, and
 * the conversion uses that zone's rules on the chosen date. Fails closed: without a zone this runtime can
 * apply, nothing is converted or sent.
 */
function useBranchZone() {
  const client = useScopedApiClient();
  return useQuery({
    queryKey: ['branch-zone'],
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const zone = (await getBranchCurrent({ client, signal })).data.timeZone;
      if (!zone || offsetMinutesAt(Date.now(), zone) === null)
        throw new Error('The branch time zone could not be read.');
      return zone;
    },
  });
}

const gapMessage = 'Este horário não existe nesta data na filial (mudança de horário de verão).';

type IntervalField = 'caixa' | 'data' | 'inicio' | 'fim' | 'responsavel' | 'motivo';
type FieldProblems = Partial<Record<IntervalField, string>>;

/** The wall interval's own checks; the same rules on both screens. */
function intervalProblems(
  day: CalendarDate | null,
  start: string,
  end: string,
  reason: string,
  zone: string,
  dayMessage: string,
): FieldProblems {
  const found: FieldProblems = {};
  if (day === null) found.data = dayMessage;
  if (!isWallClockTime(start)) found.inicio = 'Informe o início no formato hh:mm.';
  if (!isWallClockTime(end)) found.fim = 'Informe o fim no formato hh:mm.';
  // No ordering by `hh:mm` text: around a repeated wall hour a later clock string can be an earlier instant (and
  // the reverse). Each screen checks the order on the resolved instants (`orderProblem`).
  if (day !== null && !found.inicio && wallToUtcIso(day, start, zone) === null)
    found.inicio = gapMessage;
  if (day !== null && !found.fim && wallToUtcIso(day, end, zone) === null) found.fim = gapMessage;
  if (!reason.trim()) found.motivo = 'Informe o motivo.';
  return found;
}

/** An API instant as a number: `Z` assumed when the API wrote no offset. */
const asInstant = (value: string) =>
  Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value}Z`);

const orderMessage = 'O fim precisa ser depois do início, no mesmo dia.';

/** The interval's order, checked on resolved instants (never on wall clock strings). */
const orderProblem = (startedAt: string, endedAt: string): FieldProblems =>
  asInstant(endedAt) <= asInstant(startedAt) ? { fim: orderMessage } : {};

const fieldOrder: readonly IntervalField[] = [
  'caixa',
  'data',
  'inicio',
  'fim',
  'responsavel',
  'motivo',
];

function summaryItems(prefix: string, problems: FieldProblems) {
  return fieldOrder
    .filter((field) => problems[field])
    .map((field) => ({ message: problems[field]!, fieldId: `${prefix}-${field}` }));
}

/**
 * Field grids sized in rem, not by a px breakpoint, so enlarged text drops columns: two (record) or three
 * (move) at 100% text from `breakpoint.medium`, one at 200% text at every width (blueprint past-shift.md).
 */
const declareGrid =
  'grid max-w-[48rem] gap-stack-md grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))]';
const rearrangeGrid =
  'grid max-w-[48rem] gap-stack-md grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))]';

/** Actions stack full width on compact (blueprint past-shift.md: responsive). */
const actionRow =
  'flex flex-col gap-stack-sm medium:flex-row medium:flex-wrap medium:gap-inline-md [&>*]:max-medium:w-full';

const isLocked = (lockDate: string | undefined, day: string) =>
  !!lockDate && !lockDate.startsWith('0001-01-01') && day <= lockDate.slice(0, 10);

function wallInterval(row: { readonly custody: ResponseDailyCloseJson['custody'] }, zone: string) {
  const start = row.custody.startedAt ? utcToWall(row.custody.startedAt, zone) : null;
  const end = row.custody.endedAt ? utcToWall(row.custody.endedAt, zone) : null;
  return `${start?.time ?? '—'} – ${end?.time ?? 'em aberto'}`;
}

/** The shifts this cashbox already has on that day: a declared interval may not overlap any of them. */
function DayShifts({
  accountId,
  day,
  zone,
  exceptId,
}: {
  readonly accountId: string;
  readonly day: string;
  readonly zone: string;
  readonly exceptId?: string;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const sessions = useGetSession(
    { AccountId: accountId, DateFrom: day, DateTo: day, PageSize: 50 },
    { request: { client } },
  );
  const rows = (sessions.data?.data.items ?? []).filter(
    (row: ResponseListDailyCloseItemJson) => row.id !== exceptId,
  );
  return (
    <section aria-labelledby="turnos-do-dia" className="flex flex-col gap-stack-sm">
      <h3 id="turnos-do-dia" className="type-body-strong">
        Turnos deste caixa em {formatDate(parseCalendarDate(day)!)}
      </h3>
      {sessions.isError ? (
        <Notice kind="warning" title="Não foi possível ler os turnos deste dia.">
          <Button variant="secondary" onClick={() => void sessions.refetch()}>
            Tentar ler de novo
          </Button>
        </Notice>
      ) : !sessions.data ? (
        <p role="status">Carregando turnos…</p>
      ) : rows.length === 0 ? (
        <p className="type-body">Nenhum outro turno neste caixa neste dia.</p>
      ) : (
        <ul className="flex flex-col gap-stack-xs type-body">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-inline-sm">
              <span className="tabular-nums">{wallInterval(row, zone)}</span>
              <span>· {row.custody.custodianOperatorName ?? 'sem responsável'}</span>
              <StatusBadge domain="daily-close-status" value={row.status} />
              <ButtonLink variant="text" href={`${base}/fechamentos/${row.id}` as never}>
                Abrir fechamento
              </ButtonLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What the command changed in the chain: every later shift whose opening now comes from another source. */
function ChainResult({ result }: { readonly result: ResponseSessionChainChangeJson }) {
  const base = useBase();
  const affected = result.affectedSessions;
  return (
    <Notice kind="success" title="Turno registrado no servidor.">
      <p>
        {result.session.accountName} ·{' '}
        {formatDate(parseCalendarDate(result.session.date.slice(0, 10))!)} · turno{' '}
        {result.session.custody.sequence ?? '—'} · {dailyCloseStatusLabels[result.session.status]}
      </p>
      {result.movedTransactionIds.length > 0 ? (
        <p>{result.movedTransactionIds.length} lançamento(s) do turno passaram para a nova data.</p>
      ) : null}
      {affected.length === 0 ? (
        <p>Nenhum turno seguinte teve a abertura alterada.</p>
      ) : (
        <>
          <p>
            A abertura destes turnos seguintes mudou; eles voltam para conferência conforme as
            regras de correção:
          </p>
          <ul>
            {affected.map((row) => (
              <li key={row.sessionId}>
                <ButtonLink variant="text" href={`${base}/fechamentos/${row.sessionId}` as never}>
                  Turno {row.sequence ?? '—'} · {dailyCloseStatusLabels[row.status]}
                  {row.openingRecheckRequired ? ' · abertura a reconferir' : ''}
                  {row.discrepancyRevised ? ' · diferença de abertura revista' : ''}
                </ButtonLink>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={actionRow}>
        <ButtonLink variant="primary" href={`${base}/fechamentos/${result.session.id}` as never}>
          Contar o turno
        </ButtonLink>
        <ButtonLink
          variant="secondary"
          href={`${base}/gestao/fila?data=${result.session.date.slice(0, 10)}` as never}
        >
          Voltar para a fila
        </ButtonLink>
      </div>
    </Notice>
  );
}

/**
 * A lost rearrange answer read back with the requested interval: the move is confirmed, but the read
 * carries no chain result — which later shifts changed opening and which movements moved are not known
 * here. They are checked on the Fila of both dates, never invented.
 */
function RecoveredResult({
  session,
  previousDate,
}: {
  readonly session: ResponseDailyCloseJson;
  readonly previousDate: string;
}) {
  const base = useBase();
  const newDate = session.date.slice(0, 10);
  return (
    <Notice kind="warning" title="O turno foi reposicionado, mas os efeitos não foram confirmados.">
      <p>
        A leitura do turno mostra o novo horário ({session.accountName} ·{' '}
        {formatDate(parseCalendarDate(newDate)!)} · {dailyCloseStatusLabels[session.status]}). A
        resposta original não chegou, então não se sabe aqui quais turnos seguintes tiveram a
        abertura alterada nem quantos lançamentos mudaram de data. Confira a fila das duas datas.
      </p>
      <div className={actionRow}>
        <ButtonLink variant="primary" href={`${base}/fechamentos/${session.id}` as never}>
          Abrir fechamento
        </ButtonLink>
        <ButtonLink variant="secondary" href={`${base}/gestao/fila?data=${previousDate}` as never}>
          Fila de {formatDate(parseCalendarDate(previousDate)!)}
        </ButtonLink>
        {newDate !== previousDate ? (
          <ButtonLink variant="secondary" href={`${base}/gestao/fila?data=${newDate}` as never}>
            Fila de {formatDate(parseCalendarDate(newDate)!)}
          </ButtonLink>
        ) : null}
      </div>
    </Notice>
  );
}

const reasonMax = 500;

/**
 * **Registrar turno esquecido** (`POST /session/declare`, Idempotency-Key; Manager/Admin, spec §6.20 F2).
 * A past interval of one cashbox, inside one branch day, with its custodian and a reason. The server
 * creates it Finished and Draft, with an inherited opening; the counts are then entered on its close.
 * A lost answer is settled by the same key — the server replays its first result, so nothing is
 * created twice.
 */
export function PastShiftDeclare({
  today,
  initialDate,
  initialAccountId,
}: {
  readonly today: string;
  readonly initialDate: string | null;
  readonly initialAccountId: string | null;
}) {
  const client = useScopedApiClient();
  const { writesPaused } = useSession();
  const zone = useBranchZone();
  const accounts = useGetAccount({ request: { client } });
  const operators = useGetOperator({ request: { client } });
  const settings = useGetSetting({ request: { client } });
  const cashboxes = (accounts.data?.data.accounts ?? []).filter((row) => row.type === 'Terminal');
  const [accountId, setAccountId] = useState(initialAccountId ?? '');
  const [day, setDay] = useState<CalendarDate | null>(
    initialDate && initialDate <= today
      ? (parseCalendarDate(initialDate) as CalendarDate | null)
      : null,
  );
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [custodian, setCustodian] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<FieldProblems>({});
  // Each submit with problems remounts the summary, so focus moves to it every time.
  const [attempt, setAttempt] = useState(0);
  const declare = useFinancialCommand<
    {
      accountId: string;
      custodianOperatorId: string;
      startedAt: string;
      endedAt: string;
      reason: string;
    },
    ResponseSessionChainChangeJson
  >(
    'session-declare',
    async (request, key, options) =>
      (await postSessionDeclare(request, { 'Idempotency-Key': key }, options)).data,
  );
  const lockDate = settings.data?.data.lockDate;
  const locked = day !== null && isLocked(lockDate, day);
  const result = declare.receipt;

  function submit() {
    if (zone.data === undefined) return;
    const found: FieldProblems = {
      ...(accountId ? {} : { caixa: 'Escolha o caixa.' }),
      ...(custodian ? {} : { responsavel: 'Escolha o responsável pelo caixa.' }),
      ...intervalProblems(day, start, end, reason, zone.data, 'Informe a data do turno.'),
    };
    setProblems(found);
    setAttempt((value) => value + 1);
    if (Object.keys(found).length || day === null) return;
    const startedAt = wallToUtcIso(day, start, zone.data);
    // An end typed in a repeated hour is its first occurrence after the start.
    const endedAt = startedAt
      ? keptOrTypedInstant(
          { day, time: end },
          { day: null, time: '', instant: null },
          zone.data,
          startedAt,
        )
      : null;
    if (!startedAt || !endedAt) return;
    const order = orderProblem(startedAt, endedAt);
    if (order.fim) {
      setProblems(order);
      return;
    }
    void declare.run({
      accountId,
      custodianOperatorId: custodian,
      startedAt,
      endedAt,
      reason: reason.trim(),
    });
  }

  const formLocked = declare.blocked || result !== null;
  const items = summaryItems('declarar', problems);
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          <>
            Turno passado de um caixa ·{' '}
            {settings.data
              ? lockDateText(lockDate)
              : settings.isError
                ? 'data de bloqueio não verificada'
                : 'verificando bloqueio…'}
          </>
        }
      />
      <p className="type-body max-w-prose">
        Use quando um turno aconteceu e não foi aberto no sistema. O turno é registrado já
        encerrado, em rascunho, e a abertura vem do turno anterior deste caixa. Depois, conte os
        valores no fechamento do turno. Turnos seguintes deste caixa podem ter a abertura alterada.
      </p>
      {zone.isError ? (
        <Notice kind="danger" title="Não foi possível ler o fuso horário da filial.">
          <p>Sem ele, os horários não são convertidos e nada é enviado.</p>
          <Button variant="secondary" onClick={() => void zone.refetch()}>
            Tentar ler de novo
          </Button>
        </Notice>
      ) : null}
      {result ? (
        <>
          <ChainResult result={result} />
          <div className={actionRow}>
            <Button
              variant="secondary"
              onClick={() => {
                // An explicit new operation: the confirmed one stays recorded; a fresh key is minted.
                if (!declare.newIntent()) return;
                setStart('');
                setEnd('');
                setReason('');
                setProblems({});
              }}
            >
              Registrar outro turno
            </Button>
          </div>
        </>
      ) : null}
      {items.length > 0 ? (
        <ErrorSummary key={attempt} title="Confira os campos do turno." items={items} />
      ) : null}
      <Section title="Turno" id="turno">
        <div className={declareGrid}>
          <FormField label="Caixa" required id="declarar-caixa" error={problems.caixa}>
            <NativeSelect
              value={accountId}
              disabled={formLocked}
              onChange={(event) => setAccountId(event.target.value)}
              options={[
                { value: '', label: accounts.data ? 'Escolha o caixa' : 'Carregando caixas…' },
                ...cashboxes.map((row) => ({ value: row.id, label: row.name })),
              ]}
            />
          </FormField>
          <FormField
            label="Data do turno"
            required
            id="declarar-data"
            error={
              problems.data ??
              (locked ? `${lockDateText(lockDate)}: esta data está em mês bloqueado.` : undefined)
            }
          >
            <DateField
              value={day}
              max={parseCalendarDate(today) as CalendarDate}
              today={parseCalendarDate(today) as CalendarDate}
              disabled={formLocked}
              onValueChange={setDay}
            />
          </FormField>
          <FormField
            label="Início"
            required
            id="declarar-inicio"
            helper="Horário da filial, 24 horas."
            error={problems.inicio}
          >
            <TimeField value={start} disabled={formLocked} onValueChange={setStart} />
          </FormField>
          <FormField
            label="Fim"
            required
            id="declarar-fim"
            helper="No mesmo dia do início; o turno precisa ter terminado."
            error={problems.fim}
          >
            <TimeField value={end} disabled={formLocked} onValueChange={setEnd} />
          </FormField>
          <FormField
            label="Responsável pelo caixa"
            required
            id="declarar-responsavel"
            helper="O operador que ficou com o caixa."
            error={problems.responsavel}
          >
            <NativeSelect
              value={custodian}
              disabled={formLocked}
              onChange={(event) => setCustodian(event.target.value)}
              options={[
                {
                  value: '',
                  label: operators.data ? 'Escolha o operador' : 'Carregando operadores…',
                },
                ...(operators.data?.data.operators ?? []).map((row) => ({
                  value: row.id,
                  label: row.name,
                })),
              ]}
            />
          </FormField>
        </div>
        <FormField
          label="Motivo"
          required
          id="declarar-motivo"
          helper="Fica no histórico do turno."
          error={problems.motivo}
        >
          <Textarea
            value={reason}
            maxLength={reasonMax}
            disabled={formLocked}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
        {accountId && day && zone.data !== undefined ? (
          <DayShifts accountId={accountId} day={day} zone={zone.data} />
        ) : null}
        {declare.feedback}
        <div className={actionRow}>
          <Button
            variant="primary"
            loading={declare.inFlight}
            loadingLabel="Registrando…"
            disabled={formLocked || writesPaused || locked || zone.data === undefined}
            onClick={submit}
          >
            Registrar turno
          </Button>
        </div>
      </Section>
    </div>
  );
}

type RearrangeState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'done'; readonly result: ResponseSessionChainChangeJson }
  /** A lost answer was read back with the interval sent: confirmed, but its chain effects are unknown. */
  | {
      readonly kind: 'recovered';
      readonly session: ResponseDailyCloseJson;
      readonly previousDate: string;
    }
  /** A lost answer was read back: the shift changed, but not to the interval sent. */
  | { readonly kind: 'changed' }
  | { readonly kind: 'unread' };

/** The form is a snapshot of one read: its version is what the command's If-Match carries. */
interface RearrangeForm {
  readonly version: number;
  readonly date: string;
  readonly day: CalendarDate | null;
  readonly start: string;
  readonly end: string;
  /**
   * What the form was filled from: the wall day/times shown and the exact stored instants. An endpoint whose day and
   * time the person left as shown is sent back as its stored instant — never rebuilt from `hh:mm`, which would drop
   * its seconds or move a repeated wall time to its first occurrence (review round 2).
   */
  readonly origin: {
    readonly day: string | null;
    readonly start: string;
    readonly end: string;
    readonly startedAt: string | null;
    readonly endedAt: string | null;
  };
}

/** The instant to send for one endpoint: the stored one when untouched, otherwise the typed wall time. */
const endpointInstant = (
  form: RearrangeForm,
  which: 'start' | 'end',
  zone: string,
  after?: string | null,
) =>
  keptOrTypedInstant(
    { day: form.day, time: form[which] },
    {
      day: form.origin.day,
      time: form.origin[which],
      instant: which === 'start' ? form.origin.startedAt : form.origin.endedAt,
    },
    zone,
    after,
  );

/**
 * **Reposicionar turno** (`POST /session/{id}/rearrange`, If-Match; Manager/Admin, spec §6.20 F2). Moves
 * a finished Draft shift's declared interval — and so its business date — with a reason. The server
 * refuses active custody, an acknowledged start, locked dates and a stale version. The form keeps the
 * version it was filled from, so a background re-read never re-targets what the person typed. Nothing is
 * resent on its own: a lost answer is settled by reading the shift again.
 */
export function PastShiftRearrange({ id, today }: { readonly id: string; readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const { writesPaused } = useSession();
  const zone = useBranchZone();
  const settings = useGetSetting({ request: { client } });
  const session = useQuery({
    queryKey: ['past-shift', id],
    queryFn: async ({ signal }) => (await getSessionSessionId(id, { client, signal })).data,
  });
  const dispatch = useSingleDispatch();
  const [state, setState] = useState<RearrangeState>({ kind: 'idle' });
  const [form, setForm] = useState<RearrangeForm | null>(null);
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState<{
    version: number;
    date: string;
    startedAt: string;
    endedAt: string;
  } | null>(null);
  const [problems, setProblems] = useState<FieldProblems>({});
  const [attempt, setAttempt] = useState(0);
  const current = session.data;
  if (form === null && current && zone.data !== undefined) {
    const startWall = current.custody.startedAt
      ? utcToWall(current.custody.startedAt, zone.data)
      : null;
    const endWall = current.custody.endedAt ? utcToWall(current.custody.endedAt, zone.data) : null;
    const day =
      (parseCalendarDate(startWall?.date ?? current.date.slice(0, 10)) as CalendarDate | null) ??
      null;
    setForm({
      version: current.version,
      date: current.date.slice(0, 10),
      day,
      start: startWall?.time ?? '',
      end: endWall?.time ?? '',
      origin: {
        day,
        start: startWall?.time ?? '',
        end: endWall?.time ?? '',
        startedAt: current.custody.startedAt ?? null,
        endedAt: current.custody.endedAt ?? null,
      },
    });
  }
  /** A re-read brought a newer version than the one the form was filled from. */
  const drifted = !!form && !!current && current.version !== form.version && state.kind === 'idle';
  const lockDate = settings.data?.data.lockDate;
  const lockedNow = !!current && isLocked(lockDate, current.date.slice(0, 10));
  const lockedTarget = !!form?.day && isLocked(lockDate, form.day);
  const movable =
    !!current &&
    current.status === 'Draft' &&
    (current.custody.custodyState === 'Finished' ||
      current.custody.custodyState === 'HandedOver') &&
    !current.custody.openingAcknowledged;
  const settled = state.kind === 'done' || state.kind === 'recovered';
  const fieldsLocked = !movable || dispatch.blocked || settled;

  const reload = () => {
    setState({ kind: 'idle' });
    setForm(null);
    setProblems({});
    void Promise.all([session.refetch(), settings.refetch()]);
  };

  async function submit() {
    if (!form || zone.data === undefined) return;
    const found = intervalProblems(
      form.day,
      form.start,
      form.end,
      reason,
      zone.data,
      'Informe a nova data.',
    );
    setProblems(found);
    setAttempt((value) => value + 1);
    if (Object.keys(found).length || form.day === null) return;
    const startedAt = endpointInstant(form, 'start', zone.data);
    const endedAt = startedAt ? endpointInstant(form, 'end', zone.data, startedAt) : null;
    if (!startedAt || !endedAt) return;
    const order = orderProblem(startedAt, endedAt);
    if (order.fim) {
      setProblems(order);
      return;
    }
    // The version the form was filled from — never a later background read the person has not seen.
    const target = { version: form.version, date: form.date, startedAt, endedAt };
    setSent(target);
    setState({ kind: 'idle' });
    const answer = await dispatch.run((options) =>
      postSessionSessionIdRearrange(
        id,
        { startedAt, endedAt, reason: reason.trim() },
        { 'If-Match': toIfMatch(target.version) },
        options,
      ),
    );
    if (answer) {
      setState({ kind: 'done', result: answer.data });
      void Promise.all([session.refetch(), settings.refetch()]);
    }
  }

  // A lost answer: read the shift. A new version with the requested interval is the move (its chain
  // effects stay unverified); the old version means nothing changed. Nothing is sent again by this reading.
  async function settle() {
    if (!sent) return;
    let outcome: RearrangeState = { kind: 'unread' };
    await dispatch.reconcile(async () => {
      const fresh = (await getSessionSessionId(id, { client })).data;
      const moved =
        fresh.version !== sent.version &&
        !!fresh.custody.startedAt &&
        !!fresh.custody.endedAt &&
        asInstant(fresh.custody.startedAt) === Date.parse(sent.startedAt) &&
        asInstant(fresh.custody.endedAt) === Date.parse(sent.endedAt);
      outcome = moved
        ? { kind: 'recovered', session: fresh, previousDate: sent.date }
        : fresh.version === sent.version
          ? { kind: 'idle' }
          : { kind: 'changed' };
      return true;
    });
    setState(outcome);
    void Promise.all([session.refetch(), settings.refetch()]);
  }

  const failure: MutationFailure | null = settled ? null : dispatch.failure;
  const code = failure ? failureCode(failure as { code?: string | null }) : null;
  const stale = code === 'SESSION_STALE_WRITE';
  const items = summaryItems('reposicionar', problems);
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          current ? (
            <>
              {current.accountName} · {formatDate(parseCalendarDate(current.date.slice(0, 10))!)} ·{' '}
              {settings.data ? lockDateText(lockDate) : 'verificando bloqueio…'}
            </>
          ) : (
            'Carregando turno…'
          )
        }
        status={
          current ? <StatusBadge domain="daily-close-status" value={current.status} /> : undefined
        }
      />
      {session.isError ? (
        <Notice
          kind="danger"
          title="Não foi possível ler o turno."
          messages={
            session.error instanceof Error && 'errorMessages' in session.error
              ? (session.error as { errorMessages: readonly string[] }).errorMessages
              : []
          }
        >
          <Button
            variant="secondary"
            onClick={() => void Promise.all([session.refetch(), settings.refetch()])}
          >
            Tentar ler de novo
          </Button>
        </Notice>
      ) : null}
      {zone.isError ? (
        <Notice kind="danger" title="Não foi possível ler o fuso horário da filial.">
          <p>Sem ele, os horários não são convertidos e nada é enviado.</p>
          <Button variant="secondary" onClick={() => void zone.refetch()}>
            Tentar ler de novo
          </Button>
        </Notice>
      ) : null}
      {current ? (
        <DetailList
          rows={[
            {
              label: 'Responsável pelo caixa',
              value: current.custody.custodianOperatorName ?? 'Sem responsável identificado',
            },
            {
              label: 'Horário atual',
              value: zone.data !== undefined ? wallInterval(current, zone.data) : 'carregando…',
            },
            {
              label: 'Situação do turno',
              value: current.custody.custodyState
                ? sessionCustodyStateLabels[current.custody.custodyState]
                : '—',
            },
            { label: 'Turno no caixa', value: String(current.custody.sequence ?? '—') },
          ]}
        />
      ) : null}
      {current && !movable && !settled ? (
        <Notice kind="info" title="Este turno não pode ser reposicionado agora.">
          Só um turno encerrado, em rascunho e sem início conferido pelo operador muda de horário.
          Para um turno enviado ou aprovado, desfaça o envio ou reabra antes.
        </Notice>
      ) : null}
      {lockedNow && !settled ? (
        <Notice kind="warning" title="A data atual deste turno está em mês bloqueado." />
      ) : null}
      {state.kind === 'done' ? <ChainResult result={state.result} /> : null}
      {state.kind === 'recovered' ? (
        <RecoveredResult session={state.session} previousDate={state.previousDate} />
      ) : null}
      {drifted ? (
        <Notice kind="warning" title="O turno mudou desde que o formulário foi preenchido.">
          <p>
            O envio usa a versão que você leu e será recusado. Leia o horário atual antes de decidir
            reposicionar.
          </p>
          <Button variant="secondary" onClick={reload}>
            Usar o horário atual
          </Button>
        </Notice>
      ) : null}
      {state.kind === 'changed' ? (
        <Notice kind="warning" title="O turno mudou, mas não para o horário enviado.">
          <p>Confira os horários atuais abaixo antes de decidir enviar de novo.</p>
          <Button variant="secondary" onClick={reload}>
            Usar o horário atual
          </Button>
        </Notice>
      ) : null}
      {dispatch.uncertain ? (
        <Notice kind="warning" title="Resultado não confirmado">
          <p>
            A resposta não chegou. Leia o turno para saber se ele mudou; nada é enviado de novo.
          </p>
          <Button variant="secondary" disabled={dispatch.inFlight} onClick={() => void settle()}>
            Ler o turno atual
          </Button>
        </Notice>
      ) : null}
      {state.kind === 'unread' ? (
        <Notice kind="warning" title="Não foi possível ler o turno agora.">
          <Button variant="secondary" onClick={() => void settle()}>
            Tentar ler de novo
          </Button>
        </Notice>
      ) : null}
      {failure && failure.kind !== 'uncertain' ? (
        <Notice
          kind="danger"
          title={
            stale ? 'O turno mudou desde a sua leitura.' : 'Não foi possível reposicionar o turno.'
          }
          messages={'messages' in failure ? failure.messages : []}
        >
          {stale ? (
            <Button
              variant="secondary"
              onClick={() => {
                void dispatch
                  .reconcile(async () => {
                    await Promise.all([session.refetch(), settings.refetch()]);
                    return true;
                  })
                  .then(() => {
                    setState({ kind: 'idle' });
                    setForm(null);
                    setProblems({});
                  });
              }}
            >
              Ler o turno atual
            </Button>
          ) : null}
        </Notice>
      ) : null}
      {items.length > 0 ? (
        <ErrorSummary key={attempt} title="Confira os campos." items={items} />
      ) : null}
      {form && current ? (
        <Section title="Novo horário" id="novo-horario">
          <div className={rearrangeGrid}>
            <FormField
              label="Nova data"
              required
              id="reposicionar-data"
              error={
                problems.data ??
                (lockedTarget
                  ? `${lockDateText(lockDate)}: esta data está em mês bloqueado.`
                  : undefined)
              }
            >
              <DateField
                value={form.day}
                max={parseCalendarDate(today) as CalendarDate}
                today={parseCalendarDate(today) as CalendarDate}
                disabled={fieldsLocked}
                onValueChange={(day) => setForm({ ...form, day })}
              />
            </FormField>
            <FormField
              label="Início"
              required
              id="reposicionar-inicio"
              helper="Horário da filial."
              error={problems.inicio}
            >
              <TimeField
                value={form.start}
                disabled={fieldsLocked}
                onValueChange={(start) => setForm({ ...form, start })}
              />
            </FormField>
            <FormField label="Fim" required id="reposicionar-fim" error={problems.fim}>
              <TimeField
                value={form.end}
                disabled={fieldsLocked}
                onValueChange={(end) => setForm({ ...form, end })}
              />
            </FormField>
          </div>
          <FormField
            label="Motivo"
            required
            id="reposicionar-motivo"
            helper="Fica no histórico do turno."
            error={problems.motivo}
          >
            <Textarea
              value={reason}
              maxLength={reasonMax}
              disabled={fieldsLocked}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
          {form.day && zone.data !== undefined ? (
            <DayShifts
              accountId={current.accountId}
              day={form.day}
              zone={zone.data}
              exceptId={current.id}
            />
          ) : null}
          <p className="type-helper text-text-secondary max-w-prose">
            Os lançamentos do turno vão para a nova data junto com ele. Os valores contados não
            mudam aqui: corrija a contagem no fechamento do turno. Turnos seguintes, na posição
            antiga e na nova, podem ter a abertura alterada.
          </p>
          <div className={actionRow}>
            <Button
              variant="primary"
              loading={dispatch.inFlight}
              loadingLabel="Enviando…"
              disabled={
                fieldsLocked || writesPaused || lockedTarget || lockedNow || zone.data === undefined
              }
              onClick={() => void submit()}
            >
              Reposicionar turno
            </Button>
            <ButtonLink variant="secondary" href={`${base}/fechamentos/${id}` as never}>
              Abrir fechamento
            </ButtonLink>
          </div>
        </Section>
      ) : null}
    </div>
  );
}
