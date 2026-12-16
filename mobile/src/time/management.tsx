import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  ApiError,
  TimeEntryStatus,
  getTimeentry,
  getTimeentryTimeEntryId,
  type ResponseTimeEntryJson,
} from '@loto/api';
import {
  useGetOperator,
  useGetSetting,
  useGetTimeentry,
  useGetTimeentryTimeEntryId,
  usePutTimeentry,
  usePutTimeentrySegmentSegmentId,
  useDeleteTimeentrySegmentSegmentId,
  useDeleteTimeentryTimeEntryId,
} from '@loto/api/queries';
import {
  formatDate,
  formatInstant,
  formatDuration,
  formatSignedDuration,
  formatWallDateTime,
  parseCalendarDate,
  timeEntryStatusLabels,
  type CalendarDate,
} from '@loto/core';
import { useSession, useScopedApiClient } from '@/session/provider';
import { SessionSupersededError } from '@/session/types';
import { useShell } from '@/shell/provider';
import { useLeaveSource } from '@/shell/leave';
import {
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DateField,
  FormField,
  Notice,
  Pagination,
  ReadOnlyValue,
  Select,
  RESTORE_LOCKED,
  SentTextNotice,
  TextField,
  UncertainNotice,
  useToast,
  moveFocusTo,
  RuledSection,
  GroupedRow,
  PageScope,
} from '@/ui';
import type { View } from 'react-native';
import {
  flight,
  readableReceipt,
  UnreadableReceiptError,
  useLandings,
  useOnTheWay,
  type SentText,
} from '@/data/sent-text';
import { lineOf, settled } from '@/data/draft-slot';
import { outcomeUnknown } from '@/data/failures';
import { REREAD_MS, TAKEN, UNREADABLE } from '@/admin/common';
import { secureUuid } from '@/storage/native';
import type { DeviceDraft, StorageScope } from '@/storage/scoped';
import {
  datePart,
  dayInput,
  isDayInput,
  periodFor,
  resourceStamp,
  snapshotPayload,
  validWall,
  wallInput,
  wallFromInput,
  type DayInput,
  type SegmentInput,
} from './contracts';
import { errorMessages, ReadState, useTimeCommand, useTimeReadsAllowed } from './common';
import { PeriodControls } from './reports';

export function ManagementScreen() {
  const params = useLocalSearchParams<{
    id?: string;
    section?: string;
    date?: string;
    operatorId?: string;
    from?: string;
    to?: string;
    page?: string;
    status?: string;
    mine?: string;
    inProgress?: string;
    inProgressFirst?: string;
  }>();
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const router = useRouter();
  const period = periodFor(datePart(snapshot.clock!.branchLocalDate)!, params.from, params.to);
  if (params.id) return <ExistingDay id={params.id} />;
  if (params.section === 'new')
    return <NewDay initialOperator={params.operatorId} initialDate={params.date} />;
  if (!period)
    return <Notice kind="danger" title="Período inválido. Escolha um período de até 366 dias." />;
  return (
    <TimeList
      period={period}
      params={params}
      apply={(values) => router.setParams(values)}
      open={(path, row) => void shell.navigate(path, true, false, row)}
      client={client}
    />
  );
}
function TimeList({
  period,
  params,
  apply,
  open,
  client,
}: {
  period: NonNullable<ReturnType<typeof periodFor>>;
  params: Record<string, string | undefined>;
  apply: (values: Record<string, string>) => void;
  open: (path: string, row?: string) => void;
  client: ReturnType<typeof useScopedApiClient>;
}) {
  const { snapshot } = useSession();
  const readEnabled = useTimeReadsAllowed();
  const operators = useGetOperator({ request: { client }, query: { enabled: readEnabled } });
  const [operator, setOperator] = useState(params.operatorId ?? '');
  const [mine, setMine] = useState(params.mine === 'true');
  const [status, setStatus] = useState(params.status ?? '');
  const [progress, setProgress] = useState(params.inProgress === 'true');
  const [first, setFirst] = useState(params.inProgressFirst !== 'false');
  const page = /^\d+$/.test(params.page ?? '') && Number(params.page) > 0 ? Number(params.page) : 1;
  const validStatus = Object.values(TimeEntryStatus).includes(params.status as TimeEntryStatus);
  const list = useGetTimeentry(
    {
      DateFrom: period.from,
      DateTo: period.to,
      ...(params.operatorId && params.mine !== 'true' ? { OperatorId: params.operatorId } : {}),
      Mine: params.mine === 'true',
      ...(validStatus ? { Status: params.status as TimeEntryStatus } : {}),
      IsInProgress: params.inProgress === 'true' ? true : undefined,
      InProgressFirst: params.inProgressFirst !== 'false',
      Page: page,
      PageSize: 20,
    },
    { request: { client }, query: { staleTime: 0, enabled: readEnabled } },
  );
  // A filter not applied yet: only then does applying it lead the panel.
  const dirty =
    operator !== (params.operatorId ?? '') ||
    mine !== (params.mine === 'true') ||
    status !== (params.status ?? '') ||
    progress !== (params.inProgress === 'true') ||
    first !== (params.inProgressFirst !== 'false');
  const rowRefs = useRef(new Map<string, View>());
  useFocusEffect(
    useCallback(() => {
      if (params.focus && list.data) moveFocusTo(rowRefs.current.get(params.focus));
    }, [params.focus, list.data]),
  );
  return (
    <>
      <PageScope text={`${formatDate(period.from)} a ${formatDate(period.to)}`} />
      <Button
        label="Banco de horas da equipe"
        variant="link"
        onPress={() =>
          open(
            '/gestao/ponto/banco-de-horas?' +
              new URLSearchParams({ from: period.from, to: period.to }),
          )
        }
      />
      <Button
        label="Novo registro do dia"
        testID="time-new"
        onPress={() =>
          open(
            '/gestao/ponto?' +
              new URLSearchParams({
                section: 'new',
                ...(params.operatorId ? { operatorId: params.operatorId } : {}),
                ...(params.date ? { date: params.date } : {}),
              }),
          )
        }
      />
      {snapshot.selfContext?.operatorId ? (
        <Button
          label="Registrar minhas horas"
          variant="secondary"
          onPress={() =>
            open(
              '/gestao/ponto?' +
                new URLSearchParams({
                  section: 'new',
                  operatorId: snapshot.selfContext!.operatorId!,
                }),
            )
          }
        />
      ) : null}
      <PeriodControls period={period} apply={(p) => apply({ from: p.from, to: p.to, page: '1' })} />
      <RuledSection title="Filtros de ponto">
        <FormField label="Operador">
          <Select
            searchable
            options={[
              { value: '', label: 'Todos os operadores' },
              ...(operators.data?.data.operators ?? []).map((o) => ({
                value: o.id,
                label: o.name,
              })),
            ]}
            value={operator}
            onValueChange={(value) => {
              setOperator(value);
              if (value) setMine(false);
            }}
          />
        </FormField>
        <Checkbox
          label="Somente minhas"
          checked={mine}
          onCheckedChange={(value) => {
            setMine(value);
            if (value) setOperator('');
          }}
        />
        <FormField label="Situação">
          <Select
            value={status}
            onValueChange={setStatus}
            options={[{ value: '', label: 'Todas' }, ...statusOptions]}
          />
        </FormField>
        <Checkbox label="Somente em andamento" checked={progress} onCheckedChange={setProgress} />
        <Checkbox label="Em andamento primeiro" checked={first} onCheckedChange={setFirst} />
        <Button
          label="Aplicar filtros"
          variant={dirty ? 'primary' : 'secondary'}
          onPress={() =>
            apply({
              operatorId: operator,
              mine: String(mine),
              status,
              inProgress: String(progress),
              inProgressFirst: String(first),
              page: '1',
            })
          }
        />
      </RuledSection>
      <ReadState
        pending={operators.isPending}
        error={operators.error}
        retry={() => void operators.refetch()}
      />
      <ReadState pending={list.isPending} error={list.error} retry={() => void list.refetch()} />
      {list.data && !list.error ? (
        <>
          {list.data.data.items.length === 0 ? (
            <AppText>Nenhum registro neste filtro.</AppText>
          ) : null}
          {list.data.data.items.map((entry) => (
            <GroupedRow
              key={entry.id}
              title={`${formatDate(datePart(entry.date)!)} · ${entry.operatorName}`}
              testID={`time-row-${entry.id}`}

              action={
                <Button
                  variant="link"
                  label="Abrir registro"
                  accessibilityLabel={`Abrir registro de ${entry.operatorName} em ${formatDate(datePart(entry.date)!)}`}
                  testID={`time-open-${entry.id}`}
                  ref={(node) => {
                    if (node) rowRefs.current.set(entry.id, node);
                    else rowRefs.current.delete(entry.id);
                  }}
                  onPress={() => open(`/gestao/ponto/${entry.id}`, entry.id)}
                />
              }
            >
              <Badge kind="status" domain="time-entry-status" value={entry.status} />
              {entry.isInProgress ? <AppText>Em andamento</AppText> : null}
              <AppText>{`Horas: ${formatDuration(entry.totalHours)} · Saldo: ${formatSignedDuration(entry.balanceHours)}`}</AppText>
            </GroupedRow>
          ))}
          <Pagination
            envelope={list.data.data}
            listName="registros de ponto"
            loading={list.isFetching}
            onPageChange={(next) => apply({ page: String(next) })}
          />
        </>
      ) : null}
    </>
  );
}
const statusOptions = Object.values(TimeEntryStatus).map((value) => ({
  value,
  label: timeEntryStatusLabels[value],
}));
function ExistingDay({ id }: { id: string }) {
  const readEnabled = useTimeReadsAllowed();
  const client = useScopedApiClient();
  const detail = useGetTimeentryTimeEntryId(id, {
    request: { client },
    query: { staleTime: 0, refetchOnMount: 'always', enabled: readEnabled },
  });
  const [initial, setInitial] = useState<ResponseTimeEntryJson | null>(null);
  // Seed once from this mount's successful read. Later read failures must block, not destroy, typed work.
  if (!initial && detail.isFetchedAfterMount && detail.isSuccess) setInitial(detail.data.data);
  return (
    <>
      <ReadState
        pending={!initial && !detail.error}
        error={detail.error}
        retry={() => void detail.refetch()}
      />
      {initial ? (
        <>
          <AppText testID="time-resource-ready">Registro atual carregado.</AppText>
          <DayEditor initial={initial} key={id} readUnavailable={!!detail.error} />
        </>
      ) : null}
    </>
  );
}
/**
 * The key prefix of a day's write under way or whose outcome is unknown (`ShellState.handoff`):
 * `pending:<attempt>`, then `unknown:<attempt>` until the day is read again after that and reviewed,
 * or gone. The attempt binds a review to the outcome it was read after.
 */
const DAY_WRITE = 'time/write/';
/** The key of a new day saved on the server and not opened yet (`ShellState.handoff`). */
const NEW_DAY_HANDOFF = 'time/new-day';
/** A new day saved by an earlier visit of this form and not opened yet: it opens from here. */
function ConfirmedDay({ id }: { id: string }) {
  const shell = useShell();
  return (
    <Notice
      kind="warning"
      testID="time-confirmed-day"
      title="Registro salvo no servidor."
      body="O registro confirmado não foi aberto. Abra-o para conferir. Nenhuma gravação será repetida."
      actions={
        <Button
          label="Abrir registro confirmado"
          testID="time-open-confirmed"
          onPress={() => {
            void shell.replacePreservingOrigin('/gestao/ponto/' + id).then((opened) => {
              if (opened) shell.setHandoff(NEW_DAY_HANDOFF, null);
            });
          }}
        />
      }
    />
  );
}
function NewDay({
  initialOperator,
  initialDate,
}: {
  initialOperator?: string;
  initialDate?: string;
}) {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const readEnabled = useTimeReadsAllowed();
  const operators = useGetOperator({ request: { client }, query: { enabled: readEnabled } });
  const [operatorId, setOperator] = useState(initialOperator ?? '');
  const [date, setDate] = useState<CalendarDate | null>(
    initialDate ? parseCalendarDate(initialDate) : datePart(snapshot.clock!.branchLocalDate),
  );
  const [ready, setReady] = useState(false);
  const confirmed = useShell().handoff(NEW_DAY_HANDOFF);
  return ready && date && operatorId ? (
    <DayEditor initial={null} newInput={{ operatorId, date, status: 'Present', segments: [] }} />
  ) : (
    <>
      {confirmed ? <ConfirmedDay id={confirmed} /> : null}
      <ReadState
        pending={operators.isPending}
        error={operators.error}
        retry={() => void operators.refetch()}
      />
      <FormField label="Operador">
        <Select
          searchable
          value={operatorId}
          onValueChange={setOperator}
          options={(operators.data?.data.operators ?? []).map((operator) => ({
            value: operator.id,
            label: operator.name,
          }))}
        />
      </FormField>
      <FormField label="Data">
        <DateField
          today={datePart(snapshot.clock!.branchLocalDate)!}
          value={date}
          onValueChange={setDate}
        />
      </FormField>
      <Button
        testID="time-prepare"
        label="Preparar registro"
        disabled={!date || !operators.data?.data.operators.some((o) => o.id === operatorId)}
        onPress={() => setReady(true)}
      />
    </>
  );
}
function SegmentFields({
  segment,
  change,
  locked,
  existing,
  prefix = 'segment',
}: {
  segment: SegmentInput;
  change: (segment: SegmentInput) => void;
  locked: boolean;
  existing: boolean;
  prefix?: string;
}) {
  // Full branch wall date allows overnight ClockOut without timezone conversion.
  return (
    <>
      <FormField
        label="Entrada (data e hora da filial)"
        helper="dd/mm/aaaa hh:mm"
        readOnly={existing}
        disabled={locked}
      >
        <TextField
          maxLength={40}
          testID={`${prefix}-in`}
          value={wallInput(segment.clockIn)}
          onChangeText={(clockIn) => change({ ...segment, clockIn: wallFromInput(clockIn) })}
        />
      </FormField>
      <FormField
        label="Saída (data e hora da filial)"
        helper="Deixe vazio enquanto estiver em andamento. dd/mm/aaaa hh:mm"
        disabled={locked}
      >
        <TextField
          maxLength={40}
          testID={`${prefix}-out`}
          value={segment.clockOut ? wallInput(segment.clockOut) : ''}
          onChangeText={(clockOut) =>
            change({ ...segment, clockOut: clockOut ? wallFromInput(clockOut) : null })
          }
        />
      </FormField>
    </>
  );
}
function DayEditor({
  initial,
  newInput,
  readUnavailable = false,
}: {
  initial: ResponseTimeEntryJson | null;
  newInput?: DayInput;
  readUnavailable?: boolean;
}) {
  const { engine, store, drafts } = useSession();
  const toast = useToast();
  const [auditZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const auditAt = (value: string) => formatInstant(value, auditZone);
  const client = useScopedApiClient();
  const shell = useShell();
  const [base, setBase] = useState(initial);
  const [input, setInput] = useState<DayInput>(() => (initial ? dayInput(initial) : newInput!));
  const inputRef = useRef(input);
  useLayoutEffect(() => {
    inputRef.current = input;
  }, [input]);
  const command = useTimeCommand();
  const readEnabled = useTimeReadsAllowed();
  const settings = useGetSetting({
    request: { client },
    query: { staleTime: 0, enabled: readEnabled },
  });
  const lockDate = settings.data?.data.lockDate.slice(0, 10);
  const locked = !!lockDate && input.date <= lockDate;
  const [reviewRequired, setReviewRequired] = useState(false);
  const handoffRef = useRef<string | null>(null);
  /**
   * The new day this editor saved, not opened yet. It is also kept for the session scope until it
   * opens (`NEW_DAY_HANDOFF`): the new-day form offers it once another screen covered this editor.
   */
  const [handoffId, setHandoffId] = useState<string | null>(null);
  /** The confirmed record did not open from here (the person went elsewhere, or the router refused). */
  const [handoffShut, setHandoffShut] = useState(false);
  /**
   * A write of this day (operator and date) asked from any visit of this form, until its outcome is
   * known and, when it is unknown, until the person checked the day again (`DAY_WRITE`): kept for the
   * session scope, so a visit of the form after another screen covered it sends nothing over it.
   */
  const dayWrite = `${DAY_WRITE}${input.operatorId}/${input.date}`;
  const dayWriting = shell.handoff(dayWrite);
  /** That write was asked by another visit (this one's own is `command.pending` or `uncertain`). */
  const writingElsewhere = dayWriting !== null && !command.pending && !command.uncertain;
  /** The lock as it was when the record under review was read (`fresh`). */
  const [freshLock, setFreshLock] = useState<string | null>(null);
  /**
   * The day was reviewed: an unknown write ends only when the record reviewed was read after that
   * write became unknown (a read begun while it was on its way says nothing of its outcome).
   */
  const dayChecked = () => {
    const now = shell.handoff(dayWrite);
    if (now !== null && now.startsWith('unknown:') && now === freshLock)
      shell.setHandoff(dayWrite, null);
  };
  const closed =
    !!handoffId ||
    readUnavailable ||
    reviewRequired ||
    command.locked ||
    locked ||
    settings.isPending ||
    !!settings.error;
  const blocked = closed || command.blocked;
  // Typing stays open while another visit's write of this day is under way or unknown: what is typed
  // is kept on the device as usual; only sending waits (`writingElsewhere`).
  const sendBlocked = blocked || writingElsewhere;
  const put = usePutTimeentry({ request: { client } });
  const edit = usePutTimeentrySegmentSegmentId({ request: { client } });
  const removeSegment = useDeleteTimeentrySegmentSegmentId({ request: { client } });
  const removeDay = useDeleteTimeentryTimeEntryId({ request: { client } });
  const [segmentEdit, setSegmentEdit] = useState<SegmentInput | null>(null);
  const [confirmation, setConfirmation] = useState<SegmentInput | 'day' | null>(null);
  const [fresh, setFresh] = useState<ResponseTimeEntryJson | null | undefined>();
  const [localError, setLocalError] = useState<unknown>(null);
  /** What a failed write of the day's text reported (`localError`): a give-up takes it back. */
  const keepFailure = useRef<unknown>(null);
  const keepFailed = (error: unknown) => {
    keepFailure.current = error;
    setLocalError(error);
  };
  const [saved, setSaved] = useState(false);
  const [retained, setRetained] = useState<DeviceDraft<DayInput> | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  /** The revision this visit wrote last (or took back): the only text of this day it writes over. */
  const mine = useRef<string | null>(null);
  /**
   * What was typed waits on the screen: another visit's text, or one that cannot be read, is in its
   * place on the device. What is kept then is the latest text typed (`inputRef`), never an older copy.
   */
  const waiting = useRef(false);
  const [taken, setTaken] = useState(false);
  /**
   * What was sent while another visit's text was in its place (it could not be marked there), until its
   * outcome is known: kept later with the values sent, it is kept as a text that was sent.
   */
  const sentOnScreen = useRef<{ readonly json: string; readonly id: string } | null>(null);
  /** Keeps the latest text if it waits, once nothing of another visit is in its place. */
  const flushing = useRef<() => void>(() => undefined);
  /** The device holds a copy of this day's text that could not be read or validated: it stays. */
  const [unreadable, setUnreadable] = useState(false);
  const resource = `time/${input.operatorId}/${input.date}`;
  /**
   * The writes of this day's text, in the order asked: after every job a visit of this day asked before
   * them (one that closed while removing what the person gave up, too), and reads of the device wait
   * for them (`settled`).
   */
  const writing = useMemo(() => lineOf(store, resource), [store, resource]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const readCurrent = async () => {
    if (base) {
      try {
        return (await getTimeentryTimeEntryId(base.id, { client })).data;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    }
    const list = (
      await getTimeentry(
        {
          OperatorId: input.operatorId,
          DateFrom: input.date,
          DateTo: input.date,
          Page: 1,
          PageSize: 1,
        },
        { client },
      )
    ).data;
    return list.items[0]
      ? (await getTimeentryTimeEntryId(list.items[0].id, { client })).data
      : null;
  };
  // Reads of the device run in order: the last one's result is what stays, never an older one's.
  const reading = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * What a read of the day failed with (`localError`): the opening read or a reconcile. A later
   * reconcile that succeeds read the record and the device after it, as the person's own reread does:
   * it takes that failure back.
   */
  const readFailure = useRef<unknown>(null);
  useEffect(() => {
    let active = true;
    const asked = engine.getSnapshot().scope;
    reading.current = (async () => {
      // What a visit before this one is still writing or removing is done first (it closed while the
      // person's discard was on its way, say): nothing it removes is offered here.
      await settled(store, resource);
      const scope = await store.scope(asked);
      const found = await drafts.restore(scope, resource, isDayInput, async () => {
        await engine.verifyEntry();
        await readCurrent();
        return engine.getSnapshot().branch?.role !== 'Member';
      });
      if (active && found.status === 'found' && found.value.revision !== mine.current)
        setRetained(found.value);
      // One that cannot be read or validated stays, protected, until it is read again or discarded.
      if (active && found.status === 'corrupt') setUnreadable(true);
      if (active && found.status === 'none') flushing.current();
    })().catch((error) => {
      if (!active) return;
      readFailure.current = error;
      setLocalError(error);
    });
    return () => {
      active = false;
    };
    // A fresh ownership check precedes any offered restoration; it never submits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource]);
  /** How many changes were asked for, and the last of them that is on the device. */
  const asked = useRef(0);
  const landed = useRef(0);
  const landedJson = useRef<string | null>(null);
  /** The changes whose writes are not done yet, the last one that could not be written, and what the
   * person gave up when leaving (changes up to that count). */
  const inFlight = useRef(new Set<number>());
  const unkeptAt = useRef(0);
  const gaveUp = useRef(0);
  /**
   * What was typed and not given up is only on this screen: its write is not done, it waits behind
   * another visit's text, or it could not be written (and nothing typed after it was).
   */
  const onlyHere = () =>
    [...inFlight.current].some((at) => at > gaveUp.current) ||
    waiting.current ||
    unkeptAt.current > Math.max(landed.current, gaveUp.current);
  const [leaving, setLeaving] = useState(false);
  const settleLeaving = () => {
    if (alive.current) setLeaving(onlyHere());
  };
  const flying = useOnTheWay(engine, resource);
  const landings = useLandings(engine, resource);
  /** Tries again to read the device after a read that failed. */
  const [retry, setRetry] = useState(0);
  /** The count of landings after which what is offered here was last read from the device. */
  const [readAt, setReadAt] = useState(landings);
  // A request of this day came back: what is offered here is read again from the device, where the
  // request left it (registered and gone, refused and unsent, or unknown and marked as sent), and it
  // stays held until that read is in.
  useEffect(() => {
    if (flying || readAt === landings) return;
    const at = landings;
    const asked = engine.getSnapshot().scope;
    let active = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    reading.current = reading.current.then(async () => {
      let found: DeviceDraft<DayInput> | null = null;
      let corrupt = false;
      try {
        await settled(store, resource);
        const scope = await store.scope(asked);
        const read = await drafts.restore(scope, resource, isDayInput, async () => true);
        found = read.status === 'found' ? read.value : null;
        corrupt = read.status === 'corrupt';
      } catch {
        // Not read again: what is offered stays held, and the device is read again shortly.
        if (active && alive.current) again = setTimeout(() => setRetry((n) => n + 1), REREAD_MS);
        return;
      }
      if (!active || !alive.current) return;
      if (corrupt) {
        // What is there could not be read or validated: it is not offered, and it stays until it is read
        // again or discarded.
        setRetained(null);
        setUnreadable(true);
        setReadAt(at);
        return;
      }
      setUnreadable(false);
      // This visit's own text is not offered back to it; nothing of another visit left: what waits is kept.
      const left = found && found.revision !== mine.current ? found : null;
      setRetained((now) => (now === null ? now : left));
      if (!left) flushing.current();
      setReadAt(at);
    });
    return () => {
      active = false;
      clearTimeout(again);
    };
  }, [flying, landings, readAt, retry, store, drafts, resource, engine]);
  /** Nothing of this day can be taken back now: a request is on the way, or its outcome is unread. */
  const held = flying || readAt !== landings;
  /** The device scope of the session a job was asked in; null once the session moved on. */
  const scopeOf = (generation: number) =>
    store.scope(generation).catch((error: unknown) => {
      if (error instanceof SessionSupersededError) return null;
      throw error;
    });
  /** This visit's revision on the device, on the screen too. */
  const own = (next: string | null) => {
    mine.current = next;
    if (alive.current) setRevision(next);
  };
  /**
   * Another visit's text was found where this visit writes: it is offered once the access is checked
   * again, as on opening. Nothing of another visit there any more: what waits is kept.
   */
  const offerFound = () => {
    const asked = engine.getSnapshot().scope;
    reading.current = reading.current.then(async () => {
      try {
        await settled(store, resource);
        const scope = await store.scope(asked);
        const found = await drafts.restore(scope, resource, isDayInput, async () => {
          await engine.verifyEntry();
          await readCurrent();
          return engine.getSnapshot().branch?.role !== 'Member';
        });
        if (!alive.current) return;
        if (found.status === 'corrupt') {
          // It cannot be read or validated: it stays until it is read again or discarded.
          setUnreadable(true);
          return;
        }
        setUnreadable(false);
        if (found.status === 'found' && found.value.revision !== mine.current)
          setRetained(found.value);
        else {
          // Nothing of another visit is there now: an offer read before goes, and what waits is kept.
          setRetained(null);
          flushing.current();
        }
      } catch {
        // Not offered: what was typed waits on the screen.
      }
    });
  };
  /** Writes the day's text, in the order asked, only over nothing or over this visit's own text. */
  const keep = (candidate = inputRef.current) => {
    if (!isDayInput(candidate))
      return Promise.reject(
        new Error('O texto precisa respeitar o formato deste formulário para ser guardado.'),
      );
    const generation = engine.getSnapshot().scope;
    const at = ++asked.current;
    inFlight.current.add(at);
    settleLeaving();
    const next = writing.queue(async () => {
      // What was typed in another session is not written into this one.
      const scope = await scopeOf(generation);
      if (!scope) return;
      const sent = sentOnScreen.current;
      const done = await drafts.keepOver(
        scope,
        resource,
        candidate,
        base ? dayInput(base) : null,
        mine.current,
        sent?.json === JSON.stringify(candidate) ? sent.id : undefined,
      );
      if (done.status === 'taken') {
        // Another visit's text is in its place and stays. A change the person gave up when leaving
        // (while this was on its way) is not waited on, nor kept later.
        if (at <= gaveUp.current) return;
        // This waits on the screen, and that text is offered.
        waiting.current = true;
        if (alive.current) {
          setTaken(true);
          offerFound();
        }
        return;
      }
      waiting.current = false;
      landed.current = Math.max(landed.current, at);
      landedJson.current = JSON.stringify(candidate);
      own(done.draft.revision);
      if (alive.current) setTaken(false);
    });
    return next.then(
      () => {
        inFlight.current.delete(at);
        settleLeaving();
      },
      (error: unknown) => {
        inFlight.current.delete(at);
        // What the person gave up when leaving is not missing from the device: nothing is said of it.
        const given = at <= gaveUp.current;
        if (!given) unkeptAt.current = at;
        settleLeaving();
        if (!given) throw error;
      },
    );
  };
  // Leaving the screen waits for what is typed to be kept, or asks the person (`useLeaveSource`).
  useLeaveSource(
    {
      onlyHere,
      settle: async () => {
        for (let turns = 0; inFlight.current.size > 0 && turns < 1000; turns++)
          await writing.ended();
      },
      // Given up when leaving: nothing of what this visit typed stays kept, after the writes asked
      // before it.
      giveUp: () => {
        gaveUp.current = asked.current;
        waiting.current = false;
        settleLeaving();
        // Nothing given up is missing from the device: a failed write of it is not said any more.
        const failed = keepFailure.current;
        if (failed !== null && alive.current)
          setLocalError((now: unknown) => (now === failed ? null : now));
        const generation = engine.getSnapshot().scope;
        void writing
          .queue(async () => {
            const scope = await scopeOf(generation);
            const own = mine.current;
            if (scope && own) await drafts.acknowledge(scope, resource, own);
          })
          .catch(() => undefined);
      },
    },
    leaving,
  );
  useEffect(() => {
    flushing.current = () => {
      const was = waiting.current;
      waiting.current = false;
      // What is kept now is the latest text typed, never an older copy of it. (Only a change typed
      // after the person gave up what was typed sets `waiting`: the latest text is never one given up.)
      if (was) void keep().catch(keepFailed);
      // Nothing waits, and no other visit's text is in its place any more: its notice goes.
      else if (alive.current) setTaken(false);
    };
  });
  const update = (candidate: DayInput) => {
    setInput(candidate);
    inputRef.current = candidate;
    setSaved(false);
    void keep(candidate).catch(keepFailed);
  };
  type Held = { readonly scope: StorageScope; readonly draft: DeviceDraft<DayInput> | null };
  /**
   * The day's text around one write: marked as sent right before it leaves (or nothing of it stays
   * on the device), unsent again when it is refused or never left, kept marked when the outcome is
   * unknown. What a confirmed write leaves is decided by `accept`. Taken when called, in the session
   * of that moment: one that moved on since sends nothing, and a later change is never written over.
   */
  const sending = (candidate: DayInput) => {
    let held: Held | null = null;
    const generation = engine.getSnapshot().scope;
    const at = asked.current;
    const flown = flight(engine, resource);
    /** The device work its outcome asked for; it lands after it. */
    let pending: Promise<unknown> = Promise.resolve();
    const id = secureUuid();
    const text: SentText = {
      id,
      seal: () => {
        const next = writing.queue(async () => {
          try {
            const scope = await scopeOf(generation);
            if (!scope) return false;
            // A change made after the text was taken is newer and stays, unless it has the values
            // sent.
            if (landed.current > at && landedJson.current !== JSON.stringify(candidate)) {
              held = { scope, draft: null };
              return true;
            }
            const kept = base ? dayInput(base) : null;
            const done = await drafts.sealOver(scope, resource, candidate, kept, mine.current, id);
            if (done.status === 'taken') {
              // Another visit's text is in its place and stays: what is sent is on the screen only,
              // and so is what was typed last. It waits, and is kept once that text is gone, unless it
              // is what registers (`accept`).
              held = { scope, draft: null };
              sentOnScreen.current = { json: JSON.stringify(candidate), id };
              // Unless the person gave what was typed last up when leaving.
              if (asked.current > gaveUp.current) {
                waiting.current = true;
                settleLeaving();
                if (alive.current) {
                  setTaken(true);
                  offerFound();
                }
              }
              return true;
            }
            held = { scope, draft: done.draft };
            own(done.draft?.revision ?? null);
            return true;
          } catch {
            return false;
          }
        });
        return next;
      },
      depart: flown.depart,
      // It lands once what it left on the device is settled: an open visit reads that.
      land: () => void pending.finally(flown.land),
      unseal: () => {
        if (sentOnScreen.current?.id === id) sentOnScreen.current = null;
        const was = held;
        // On the day's line: a visit opened meanwhile reads the day after it.
        if (was?.draft)
          pending = writing
            .queue(() => drafts.unseal(was.scope, resource, was.draft!.revision))
            .catch((error) => {
              if (alive.current) setLocalError(error);
            });
      },
      forget: () => undefined,
    };
    return { text, held: () => held };
  };
  const accept = async (
    result: { data: ResponseTimeEntryJson },
    held: Held,
    candidate: DayInput,
    acknowledge: boolean,
  ) => {
    const here = () => engine.getSnapshot().scope === held.scope.generation && alive.current;
    // Registered, whole or in part: what waits of it is not a text whose outcome is unknown.
    if (sentOnScreen.current?.json === JSON.stringify(candidate)) sentOnScreen.current = null;
    // A successful response is a receipt even if local acknowledgement/reread fails.
    // Publish its identity first so recovery reads this resource, never a second create.
    if (here()) {
      setBase(result.data);
      setSaved(true);
      setConfirmation(null);
    }
    // The device, whatever the screen does next: the whole day registered, its text goes; one
    // segment registered, the rest of the text is unsent again and offered.
    // What waits with the values registered is not kept later as a text never sent.
    if (
      acknowledge &&
      waiting.current &&
      JSON.stringify(inputRef.current) === JSON.stringify(candidate)
    ) {
      waiting.current = false;
      settleLeaving();
    }
    // On the day's line: a visit opened meanwhile reads the day after it, never the text it removes or
    // unmarks.
    const draft = held.draft;
    if (acknowledge)
      await writing.queue(() =>
        drafts.forgetSent(held.scope, resource, {
          revision: draft?.revision ?? null,
          input: JSON.stringify(candidate),
        }),
      );
    else if (draft) await writing.queue(() => drafts.unseal(held.scope, resource, draft.revision));
    if (!here()) return;
    const current = result.data.active
      ? (await getTimeentryTimeEntryId(result.data.id, { client })).data
      : result.data;
    if (!here()) return;
    setBase(current);
    setSegmentEdit(null);
    // A text that waits on this screen only (another visit's text is in its place) and did not register
    // whole stays on it, and is kept once that text is gone.
    if (JSON.stringify(inputRef.current) === JSON.stringify(candidate) && !waiting.current) {
      setInput(dayInput(current));
      inputRef.current = dayInput(current);
    }
    if (acknowledge && held.draft && mine.current === held.draft.revision) own(null);
    else if (held.draft)
      setRetained({
        revision: held.draft.revision,
        input: held.draft.input,
        base: held.draft.base,
      });
  };
  const execute = (operation: 'snapshot' | 'segment' | 'deleteSegment' | 'deleteDay') => {
    if (handoffRef.current) return;
    const candidate = inputRef.current;
    const edited = segmentEdit;
    const confirmed = confirmation;
    setSaved(false);
    setLocalError(null);
    const sent = sending(candidate);
    // The visit this save began in: the record it creates opens only from there.
    const shown = shell.here();
    // One write of a day at a time, across this form's visits (`dayWrite`).
    const lock = dayWrite;
    const attempt = secureUuid();
    void command
      .run(
        async () => {
          if (shell.handoff(lock) !== null)
            throw new Error('Outro envio deste dia ainda não terminou. Nada foi enviado.');
          shell.setHandoff(lock, `pending:${attempt}`);
          try {
            const answer = await send();
            // A 2xx without the record it registers says nothing of the outcome: unknown.
            if (!readableReceipt(answer.result)) throw new UnreadableReceiptError();
            return answer;
          } catch (failure) {
            // Refused or never sent: another write of the day may go. Unknown: it waits for a check.
            shell.setHandoff(lock, outcomeUnknown(failure) ? `unknown:${attempt}` : null);
            throw failure;
          }
        },
        async ({ result }) => {
          shell.setHandoff(lock, null);
          await accepted({ result });
        },
        sent.text,
      )
      .then(() => {
        if (alive.current) {
          setConfirmation(null);
          void settings.refetch();
        }
      });
    async function send() {
      const current = await readCurrent();
      if (resourceStamp(current) !== resourceStamp(base)) {
        setFreshLock(shell.handoff(lock));
        setFresh(current);
        setReviewRequired(true);
        throw new Error('O registro mudou. Confira a versão atual e seu texto antes de continuar.');
      }
      if (operation === 'snapshot')
        return { result: await put.mutateAsync({ data: snapshotPayload(candidate, base) }) };
      if (operation === 'segment' && edited?.id) {
        if (!validWall(edited.clockIn) || (edited.clockOut !== null && !validWall(edited.clockOut)))
          throw new Error('Confira a data e os horários do segmento.');
        return {
          result: await edit.mutateAsync({
            segmentId: edited.id,
            data: { clockIn: edited.clockIn, clockOut: edited.clockOut },
          }),
        };
      }
      if (operation === 'deleteSegment' && confirmed && confirmed !== 'day' && confirmed.id)
        return { result: await removeSegment.mutateAsync({ segmentId: confirmed.id }) };
      if (operation === 'deleteDay' && confirmed === 'day' && base)
        return { result: await removeDay.mutateAsync({ timeEntryId: base.id }) };
      throw new Error('Selecione um registro atual antes de continuar.');
    }
    async function accepted({ result }: Awaited<ReturnType<typeof send>>) {
      if (!base && operation === 'snapshot') {
        // Router.replace dispatches navigation; its promise does not mean the old screen unmounted.
        // Retire this editor before any asynchronous after-success work or route transition.
        handoffRef.current = result.data.id;
        setHandoffId(result.data.id);
        shell.setHandoff(NEW_DAY_HANDOFF, result.data.id);
      }
      const sameAsResponse = JSON.stringify(dayInput(result.data)) === JSON.stringify(candidate);
      const unchangedRemoval =
        (operation === 'deleteSegment' || operation === 'deleteDay') &&
        base !== null &&
        JSON.stringify(dayInput(base)) === JSON.stringify(candidate);
      await accept(
        result,
        sent.held()!,
        candidate,
        operation === 'snapshot' || sameAsResponse || unchangedRemoval,
      );
      if (!base && operation === 'snapshot') {
        toast.show('Registro salvo no servidor.');
        // An answer that arrives after this screen was left takes no other screen's place: the
        // record opens only while the visit this save began in shows, and says so when it did not.
        if (alive.current) {
          const opened =
            shown() && (await shell.replacePreservingOrigin('/gestao/ponto/' + result.data.id));
          if (opened) shell.setHandoff(NEW_DAY_HANDOFF, null);
          else if (alive.current) setHandoffShut(true);
        }
      }
    }
  };
  const reconcile = () => {
    setLocalError(null);
    const asked = engine.getSnapshot().scope;
    // In order with the other reads here, the server's included: an older one never ends after a
    // newer one, so the record, the kept text and the error shown are the ones of the read last.
    reading.current = reading.current.then(async () => {
      // The day's write as it is when this read begins: a review of it ends only that outcome.
      const lockAtRead = shell.handoff(dayWrite);
      try {
        const result = await readCurrent();
        await settled(store, resource);
        const scope = await store.scope(asked);
        const found = await drafts.restore(scope, resource, isDayInput, async () => true);
        if (!alive.current) return;
        // It read the day after any read that failed to: that failure goes.
        const failed = readFailure.current;
        readFailure.current = null;
        if (failed !== null) setLocalError((now: unknown) => (now === failed ? null : now));
        setFreshLock(lockAtRead);
        setFresh(result);
        // What is on the device now decides what is offered, as when a text found is offered.
        if (found.status === 'corrupt') {
          // It cannot be read or validated: it stays until it is read again or discarded (no offer
          // shows meanwhile).
          setUnreadable(true);
          return;
        }
        setUnreadable(false);
        if (found.status === 'found' && found.value.revision !== mine.current)
          setRetained(found.value);
        else {
          // Nothing of another visit is there now: an offer read before goes, and what waits is kept.
          setRetained(null);
          flushing.current();
        }
      } catch (error) {
        if (!alive.current) return;
        readFailure.current = error;
        setLocalError(error);
      }
    });
  };
  /**
   * Takes a kept text back for review against a fresh read; nothing is sent. One that was sent, the
   * person checked was not registered: it is an unsent text again.
   */
  const restoreRetained = (kept: DeviceDraft<DayInput>) => {
    setReviewRequired(true);
    setInput(kept.input);
    inputRef.current = kept.input;
    own(kept.revision);
    waiting.current = false;
    settleLeaving();
    setTaken(false);
    setRetained(null);
    const generation = engine.getSnapshot().scope;
    void writing
      .queue(async () => {
        const scope = await scopeOf(generation);
        if (scope && kept.sent) await drafts.unseal(scope, resource, kept.revision);
      })
      .catch((error) => {
        if (alive.current) setLocalError(error);
      })
      .finally(reconcile);
  };
  /** The person gave the kept text up: it goes from the device. */
  const discardRetained = (kept: DeviceDraft<DayInput>) => {
    setRetained(null);
    const generation = engine.getSnapshot().scope;
    void writing
      .queue(async () => {
        const scope = await scopeOf(generation);
        if (!scope) return;
        await drafts.acknowledge(scope, resource, kept.revision);
        if (mine.current === kept.revision) own(null);
        // Given up: what was typed meanwhile is kept in its place.
        flushing.current();
      })
      .catch((error) => {
        if (alive.current) setLocalError(error);
      });
  };
  /**
   * The person gave up the copy that could not be read or validated: it goes, unless what is there now
   * reads as a text of this day, which is offered instead. Then what waits is kept.
   */
  const discardUnreadable = () => {
    const generation = engine.getSnapshot().scope;
    const next = writing.queue(async () => {
      const scope = await scopeOf(generation);
      if (!scope) return;
      const left = await drafts.discardUnreadable(scope, resource, isDayInput);
      if (!alive.current) return;
      if (left === 'readable') return offerFound();
      setRetained(null);
      setUnreadable(false);
      flushing.current();
    });
    next.catch((error) => {
      if (alive.current) setLocalError(error);
    });
  };
  const handoffFailure = command.postWriteError ?? localError;
  if (handoffId)
    return (
      <Notice
        kind={handoffFailure || handoffShut ? 'warning' : 'success'}
        title="Registro salvo no servidor."
        body={
          handoffFailure
            ? 'A abertura ou conferência local não foi concluída. Abra o registro confirmado para conferir. Nenhuma gravação será repetida.'
            : handoffShut
              ? 'O registro confirmado não foi aberto. Abra-o para conferir. Nenhuma gravação será repetida.'
              : 'Abrindo o registro confirmado…'
        }
        messages={errorMessages(handoffFailure)}
        actions={
          <Button
            label="Abrir registro confirmado"
            testID="time-open-confirmed"
            disabled={command.pending}
            onPress={() => {
              void shell.replacePreservingOrigin('/gestao/ponto/' + handoffId).then((opened) => {
                if (opened) shell.setHandoff(NEW_DAY_HANDOFF, null);
                else if (alive.current) setHandoffShut(true);
              }, setLocalError);
            }}
          />
        }
      />
    );
  return (
    <>
      <PageScope
        testID="time-day-scope"
        text={`${formatDate(parseCalendarDate(input.date)!)} · ${base?.operatorName ?? 'Novo registro'}`}
      />
      <ReadState
        pending={settings.isPending}
        error={settings.error}
        retry={() => void settings.refetch()}
      />
      {locked ? (
        <Notice
          kind="warning"
          title="Dia bloqueado para alterações"
          // A copy that cannot be read is not offered: then only its own notice speaks of it.
          body={`A filial está bloqueada até ${formatDate(datePart(lockDate!)!)}.${(revision || retained) && !unreadable ? ' O texto guardado está disponível para revisão.' : ''}`}
        />
      ) : null}
      {/* While what is there cannot be read, nothing read earlier is offered: only its notice shows. */}
      {retained && !unreadable && (held || retained.sent) ? (
        <SentTextNotice
          testID="time-retained-sent"
          waiting={held}
          // Restoring changes the day's content: closed while its command is on the way or its outcome
          // is unknown, as typing is (a locked day is still restored for review).
          locked={command.locked}
          onRestore={() => restoreRetained(retained)}
          onDiscard={() => discardRetained(retained)}
        />
      ) : retained && !unreadable ? (
        <Notice
          kind="warning"
          title="Há texto guardado neste dispositivo."
          body="Confira os dados atuais antes de restaurar. Restaurar não salva no servidor."
          actions={
            <>
              <Button
                label="Restaurar para revisão"
                testID="time-retained-restore"
                disabled={command.locked}
                disabledReason={RESTORE_LOCKED}
                onPress={() => restoreRetained(retained)}
              />
              <Button
                label="Descartar texto guardado"
                variant="secondary"
                onPress={() => discardRetained(retained)}
              />
            </>
          }
        />
      ) : null}
      {unreadable ? (
        <Notice
          kind="warning"
          testID="time-unreadable"
          title={UNREADABLE}
          actions={
            <>
              <Button label="Ler de novo" testID="time-unreadable-reread" onPress={offerFound} />
              <Button
                label="Descartar texto guardado"
                variant="secondary"
                testID="time-unreadable-discard"
                onPress={discardUnreadable}
              />
            </>
          }
        />
      ) : taken ? (
        <Notice kind="warning" testID="time-taken" title={TAKEN} />
      ) : null}
      {writingElsewhere ? (
        dayWriting!.startsWith('pending:') ? (
          <Notice
            kind="warning"
            testID="time-day-writing"
            title="Um envio deste dia ainda não terminou."
            body="Aguarde a resposta antes de preparar outra alteração deste dia."
          />
        ) : (
          <Notice
            kind="warning"
            testID="time-day-unknown"
            title="Um envio deste dia ficou sem resposta."
            body="Releia o registro e confira-o antes de preparar outra alteração deste dia."
            actions={<Button label="Reler registro para reconciliar" onPress={reconcile} />}
          />
        )
      ) : null}
      {command.postWriteError ? (
        <Notice
          kind="warning"
          title="Registro salvo no servidor. A conferência local não foi concluída."
          messages={errorMessages(command.postWriteError)}
          actions={<Button label="Reler registro para reconciliar" onPress={reconcile} />}
        />
      ) : null}
      {command.uncertain ? (
        <UncertainNotice
          messages={errorMessages(command.error)}
          recovery={<Button label="Reler registro para reconciliar" onPress={reconcile} />}
        />
      ) : command.error ? (
        <Notice
          kind="danger"
          title="Não foi possível salvar."
          messages={errorMessages(command.error)}
        />
      ) : null}
      {localError ? (
        <Notice
          kind="danger"
          title="Confira os dados antes de continuar."
          messages={errorMessages(localError)}
          actions={<Button label="Reler registro atual" onPress={reconcile} />}
        />
      ) : null}
      {fresh !== undefined ? (
        <RuledSection title="Registro atual para revisão">
          <AppText>
            {fresh
              ? `${fresh.operatorName} · ${timeEntryStatusLabels[fresh.status]} · ${formatDuration(fresh.totalHours)}`
              : 'Sem registro'}
          </AppText>
          {fresh?.segments
            .filter((s) => s.active)
            .map((s) => (
              <AppText
                key={s.id}
              >{`${formatWallDateTime(s.clockIn)} → ${s.clockOut ? formatWallDateTime(s.clockOut) : 'Em andamento'}`}</AppText>
            ))}
          <AppText>
            Seu texto continua guardado. Não há reenvio automático. Confira o que foi persistido
            antes de preparar outra alteração.
          </AppText>
          <Button
            label="Revisei o texto; preparar alteração"
            onPress={() => {
              setBase(fresh);
              setFresh(undefined);
              setReviewRequired(false);
              setConfirmation(null);
              command.clear();
              dayChecked();
            }}
          />
          <Button
            label="Usar registro atual e manter texto guardado"
            onPress={() => {
              setReviewRequired(false);
              setBase(fresh);
              const next = fresh ? dayInput(fresh) : { ...input, segments: [] };
              setInput(next);
              inputRef.current = next;
              setFresh(undefined);
              setSegmentEdit(null);
              setConfirmation(null);
              command.clear();
              dayChecked();
            }}
          />
        </RuledSection>
      ) : null}
      {saved ? <Notice kind="success" title="Registro salvo no servidor." /> : null}
      {revision ? (
        <AppText>Texto guardado neste dispositivo; ainda não confirmado no servidor.</AppText>
      ) : null}
      {base && !base.active ? (
        <Notice kind="info" title="Registro removido. O dia passa a contar como sem registro." />
      ) : (
        <>
          {base ? (
            <>
              <Badge kind="status" domain="time-entry-status" value={base.status} />
              <AppText>{`Horas: ${formatDuration(base.totalHours)} · Saldo: ${formatSignedDuration(base.balanceHours)}`}</AppText>
              <ReadOnlyValue
                label="Atualizado em / por"
                value={`${auditAt(base.updatedAt ?? base.createdAt)} / ${base.updatedByUserId ?? '—'}`}
              />
            </>
          ) : null}
          <FormField label="Situação" disabled={closed}>
            <Select
              testID="time-status"
              value={input.status}
              options={statusOptions}
              onValueChange={(status) => update({ ...input, status: status as TimeEntryStatus })}
            />
          </FormField>
          <AppText>
            A situação mantém o dia no banco de horas. Remover um registro incorreto retira o dia
            inteiro, que passa a contar como Sem registro.
          </AppText>
          {input.segments.map((segment, index) => (
            <RuledSection key={segment.id ?? `new-${index}`} title={`Segmento ${index + 1}`}>
              <SegmentFields
                segment={segment}
                prefix={index === 0 ? 'segment' : `segment-${index + 1}`}
                locked={closed}
                existing={!!segment.id}
                change={(next) =>
                  update({
                    ...input,
                    segments: input.segments.map((s, i) => (i === index ? next : s)),
                  })
                }
              />
              {segment.id ? (
                <>
                  <ReadOnlyValue
                    label="Atualizado em / por"
                    value={`${auditAt(base?.segments.find((s) => s.id === segment.id)?.updatedAt ?? base?.segments.find((s) => s.id === segment.id)?.createdAt ?? base!.createdAt)} / ${base?.segments.find((s) => s.id === segment.id)?.updatedByUserId ?? '—'}`}
                  />
                  <Button
                    testID={`time-edit-segment-${index + 1}`}
                    label={`Editar segmento ${index + 1}`}
                    variant="secondary"
                    disabled={blocked}
                    onPress={() => setSegmentEdit({ ...segment })}
                  />
                  <Button
                    testID={`time-remove-segment-${index + 1}`}
                    label={`Remover segmento ${index + 1}`}
                    variant="danger"
                    disabled={blocked}
                    onPress={() => {
                      const persisted =
                        base && dayInput(base).segments.find((s) => s.id === segment.id);
                      if (persisted) setConfirmation(persisted);
                    }}
                  />
                </>
              ) : (
                <Button
                  label="Descartar novo segmento"
                  variant="secondary"
                  disabled={blocked}
                  onPress={() =>
                    update({ ...input, segments: input.segments.filter((_, i) => i !== index) })
                  }
                />
              )}
            </RuledSection>
          ))}
          <Button
            testID="time-add"
            label="Adicionar segmento"
            variant="secondary"
            disabled={blocked}
            onPress={() =>
              update({
                ...input,
                segments: [
                  ...input.segments,
                  {
                    id: null,
                    clockIn: formatDate(parseCalendarDate(input.date)!) + ' ',
                    clockOut: null,
                  },
                ],
              })
            }
          />
          <Button
            label="Salvar dia"
            testID="time-save-day"
            disabled={sendBlocked}
            loading={command.pending}
            loadingLabel="Salvando…"
            onPress={() => execute('snapshot')}
          />
          {base ? (
            <Button
              label="Remover registro do dia"
              variant="danger"
              disabled={sendBlocked}
              onPress={() => setConfirmation('day')}
            />
          ) : null}
        </>
      )}
      {segmentEdit ? (
        <Card title="Editar segmento">
          <SegmentFields
            segment={segmentEdit}
            existing={false}
            prefix="segment-edit"
            locked={closed}
            change={(next) => {
              setSegmentEdit(next);
              update({
                ...input,
                segments: input.segments.map((s) => (s.id === next.id ? next : s)),
              });
            }}
          />
          <Button
            testID="time-save-segment"
            label="Salvar segmento"
            disabled={sendBlocked}
            loading={command.pending}
            onPress={() => execute('segment')}
          />
          <Button
            label="Cancelar edição do segmento"
            variant="secondary"
            disabled={command.pending}
            onPress={() => {
              setSegmentEdit(null);
              setReviewRequired(true);
              reconcile();
            }}
          />
        </Card>
      ) : null}
      <Button
        label="Banco de horas deste operador"
        variant="link"
        onPress={() =>
          void shell.navigate(
            '/gestao/ponto/banco-de-horas?' +
              new URLSearchParams({
                operatorId: input.operatorId,
                from: input.date,
                to: input.date,
              }),
            true,
          )
        }
      />
      <ConfirmDialog
        visible={confirmation !== null}
        title={confirmation === 'day' ? 'Remover registro do dia' : 'Remover segmento'}
        destructive
        busy={command.pending}
        confirmLabel="Remover"
        consequence={
          confirmation === 'day'
            ? `O registro de ${formatDate(parseCalendarDate(input.date)!)} de ${base?.operatorName ?? ''} será removido. O dia passa a contar como sem registro e sai do banco de horas. Essa ação não pode ser desfeita.`
            : confirmation
              ? `O segmento de ${formatWallDateTime(confirmation.clockIn)} a ${confirmation.clockOut ? formatWallDateTime(confirmation.clockOut) : 'Em andamento'} será removido. Essa ação não pode ser desfeita.`
              : ''
        }
        onDismiss={() => setConfirmation(null)}
        onConfirm={() => {
          if (!sendBlocked) execute(confirmation === 'day' ? 'deleteDay' : 'deleteSegment');
        }}
      />
    </>
  );
}
