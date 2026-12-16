'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import {
  deleteTimeentrySegmentSegmentId,
  deleteTimeentryTimeEntryId,
  getTimeentry,
  getTimeentryTimeEntryId,
  isApiError,
  postTimeentryTimeEntryIdSegment,
  putTimeentry,
  putTimeentrySegmentSegmentId,
  TimeEntryStatus,
  toIfMatch,
  type ResponseTimeEntryJson,
  type ResponseTimeEntrySegmentJson,
} from '@loto/api';
import {
  useGetBranchUsers,
  useGetOperator,
  useGetSetting,
  useGetTimeentry,
  useGetTimeentryTimeEntryId,
} from '@loto/api/queries';
import {
  formatDate,
  formatDuration,
  formatSignedDuration,
  formatWallDateTime,
  timeEntryStatusLabels,
} from '@loto/core';
import { AuditInstant } from '@/client/format/audit-instant';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import { ScreenHeader } from '@/components/shell/screen-header';
import { DomainText, FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/choice';
import { DetailList } from '@/components/ui/detail-list';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField, formMeasure } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ErrorSummary, Notice } from '@/components/ui/notice';
import { Pagination } from '@/components/ui/pagination';
import { NativeSelect } from '@/components/ui/select';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { useMediaQuery } from '@/components/ui/use-media-query';
import {
  DateInput,
  day,
  isDirty,
  isUuid,
  Loading,
  ManagementOnly,
  positiveInt,
  ReadFailure,
  ReportFilters,
  ScrollTable,
  Section,
  Td,
  Th,
  UpdatingNote,
  useBase,
  validDate,
} from '@/components/reports/report-kit';
import { cn } from '@/lib/cn';
import { lockDateText } from '@/lib/lock-date';
import { useTimeCommand } from './time-command';
import {
  buildAdminSnapshot,
  datePart,
  draftsFromEntry,
  entryResourceStamp,
  formatWallInput,
  isLockedDate,
  monthPeriod,
  parseWallInput,
  timeEntryRemovalConfirmation,
  type SegmentDraft,
} from './time-contracts';

type LockState = 'loading' | 'error' | 'ready';

const PAGE_SIZE = 20;

const statusOptions = [
  { value: '', label: 'Todas as situações' },
  ...Object.values(TimeEntryStatus).map((value) => ({
    value,
    label: timeEntryStatusLabels[value],
  })),
];

const dayStatusOptions = Object.values(TimeEntryStatus).map((value) => ({
  value,
  label: timeEntryStatusLabels[value],
}));

function balanceTone(value: number): 'positive' | 'negative' | 'zero' {
  if (value > 0) return 'positive';
  if (value < 0) return 'negative';
  return 'zero';
}

export function TimeManagementScreen({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <TimeManagementContent today={today} />
    </ManagementOnly>
  );
}

function TimeManagementContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const queries = useQueryClient();
  const wide = useMediaQuery('(min-width: 75em)');
  const defaults = monthPeriod(today);
  const initialSearch = useSearchParams();

  const defaultApplied = useCallback(
    () => ({
      operador: '',
      de: String(defaults.from),
      ate: String(defaults.to),
      status: '',
      andamento: '',
      primeiro: 'true',
      mine: '',
      pagina: '1',
      registro: '',
      data: '',
    }),
    [defaults.from, defaults.to],
  );

  const readFromSearch = useCallback(
    (search: URLSearchParams) => {
      const baseState = defaultApplied();
      const next: Record<string, string> = { ...baseState };
      for (const key of Object.keys(baseState)) {
        const value = search.get(key);
        if (value !== null) next[key] = value;
      }
      return next as ReturnType<typeof defaultApplied>;
    },
    [defaultApplied],
  );

  const [applied, setApplied] = useState(() =>
    readFromSearch(new URLSearchParams(initialSearch.toString())),
  );
  const [creating, setCreating] = useState(false);
  const [dismissedAutoDay, setDismissedAutoDay] = useState(false);
  const appliedRef = useRef(applied);
  const pushedDetailRef = useRef(false);
  const lastOpenedIdRef = useRef<string | null>(null);
  const returnFocusId = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const pathnameRef = useRef(typeof window !== 'undefined' ? window.location.pathname : '');

  useEffect(() => {
    mountedRef.current = true;
    if (typeof window !== 'undefined') pathnameRef.current = window.location.pathname;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    appliedRef.current = applied;
  }, [applied]);

  const apply = useCallback(
    (next: Partial<ReturnType<typeof defaultApplied>>, mode: 'replace' | 'push' = 'replace') => {
      if (
        !mountedRef.current ||
        (typeof window !== 'undefined' && window.location.pathname !== pathnameRef.current)
      ) {
        return;
      }
      const merged = { ...appliedRef.current, ...next };
      appliedRef.current = merged;
      setApplied(merged);
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(merged)) {
        if (value !== '') params.set(key, value);
      }
      const nextUrl = `${pathnameRef.current}${params.size ? `?${params}` : ''}`;
      if (mode === 'push') {
        window.history.pushState(window.history.state, '', nextUrl);
      } else {
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    },
    [],
  );

  // Browser Back/Forward restores list filters, page, selected row, and focus.
  useEffect(() => {
    const onPopState = () => {
      if (!mountedRef.current || window.location.pathname !== pathnameRef.current) return;
      const prevRegistro = appliedRef.current.registro;
      const next = readFromSearch(new URLSearchParams(window.location.search));
      appliedRef.current = next;
      setApplied(next);
      setCreating(false);
      pushedDetailRef.current = false;
      if (prevRegistro && !next.registro) {
        const targetId = `time-row-${prevRegistro}`;
        requestAnimationFrame(() => document.getElementById(targetId)?.focus());
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [readFromSearch]);

  const [draft, setDraft] = useState({
    operador: applied.operador,
    de: applied.de,
    ate: applied.ate,
    status: applied.status,
    andamento: applied.andamento,
    primeiro: applied.primeiro,
    mine: applied.mine,
  });

  const page = positiveInt(applied.pagina, 1, 1000);
  const from = validDate(applied.de) ? applied.de : defaults.from;
  const to = validDate(applied.ate) && applied.ate >= from ? applied.ate : defaults.to;
  const isMine = applied.mine === 'true';
  const isInProgress = applied.andamento === 'true';
  const inProgressFirst = applied.primeiro !== 'false';
  const statusFilter = Object.values(TimeEntryStatus).includes(applied.status as TimeEntryStatus)
    ? (applied.status as TimeEntryStatus)
    : undefined;
  const operatorFilter = !isMine && isUuid(applied.operador) ? applied.operador : undefined;

  const operators = useGetOperator({ request: { client } });
  const setting = useGetSetting({ request: { client } });
  const users = useGetBranchUsers({ request: { client } });

  const list = useGetTimeentry(
    {
      OperatorId: operatorFilter,
      DateFrom: from,
      DateTo: to,
      Status: statusFilter,
      Mine: isMine || undefined,
      IsInProgress: isInProgress || undefined,
      InProgressFirst: inProgressFirst,
      Page: page,
      PageSize: PAGE_SIZE,
    },
    {
      query: { placeholderData: keepPreviousData, staleTime: 0 },
      request: { client },
    },
  );

  const data = list.data?.data;
  const items = data?.items ?? [];
  const autoMatch =
    !dismissedAutoDay && !applied.registro && applied.data && data
      ? (data.items.find(
          (item) =>
            item.date.slice(0, 10) === applied.data &&
            (!operatorFilter || item.operatorId === operatorFilter),
        ) ?? null)
      : null;
  const selectedId = isUuid(applied.registro) ? applied.registro : (autoMatch?.id ?? '');
  const lockDate = setting.data?.data.lockDate ?? null;
  const lockState: LockState = setting.isError ? 'error' : setting.data ? 'ready' : 'loading';

  const operatorOptions = [
    { value: '', label: 'Todos os operadores' },
    ...(operators.data?.data.operators ?? []).map((op) => ({
      value: op.id,
      label: op.name,
    })),
  ];

  const userNames = new Map(
    (users.data?.data.branchUsers ?? []).map((user) => [user.userId, user.name]),
  );

  const filterProblem =
    !validDate(draft.de) || !validDate(draft.ate)
      ? 'Informe as duas datas.'
      : draft.ate < draft.de
        ? 'A data final não pode ser anterior à inicial.'
        : '';

  const filterValues: [string, 'default' | 'set'][] = [];
  if (from === defaults.from && to === defaults.to) {
    filterValues.push([`mês atual (${day(from)} a ${day(to)})`, 'default']);
  } else {
    filterValues.push([`${day(from)} a ${day(to)}`, 'set']);
  }
  if (isMine) filterValues.push(['somente minhas', 'set']);
  else if (operatorFilter) {
    const found = operators.data?.data.operators.find((op) => op.id === operatorFilter);
    filterValues.push([`operador: ${found?.name ?? 'selecionado'}`, 'set']);
  }
  if (statusFilter) filterValues.push([timeEntryStatusLabels[statusFilter], 'set']);
  if (isInProgress) filterValues.push(['somente em andamento', 'set']);
  if (inProgressFirst) filterValues.push(['em andamento primeiro', 'default']);
  else filterValues.push(['ordem cronológica', 'set']);

  function openEntry(id: string) {
    returnFocusId.current = `time-row-${id}`;
    lastOpenedIdRef.current = id;
    setCreating(false);
    pushedDetailRef.current = true;
    apply({ registro: id }, 'push');
  }

  function closeDetail() {
    const focusTarget =
      returnFocusId.current ??
      (lastOpenedIdRef.current ? `time-row-${lastOpenedIdRef.current}` : null);
    setCreating(false);
    setDismissedAutoDay(true);
    if (pushedDetailRef.current && appliedRef.current.registro) {
      pushedDetailRef.current = false;
      window.history.back();
      return;
    }
    apply({ registro: '' }, 'replace');
    if (focusTarget) {
      requestAnimationFrame(() => document.getElementById(focusTarget)?.focus());
    }
  }

  async function refreshAfterWrite(deletedId?: string) {
    await queries.invalidateQueries({ queryKey: ['/timeentry'] });
    await list.refetch();
    await setting.refetch();
    if (deletedId && deletedId === selectedId) {
      closeDetail();
    }
  }

  const hasDetailOpen = Boolean(selectedId) || creating;
  const showList = wide || !hasDetailOpen;
  const showDetail = hasDetailOpen;

  const lockSummary =
    lockState === 'error'
      ? 'Data de bloqueio indisponível'
      : lockState === 'loading'
        ? 'Verificando bloqueio…'
        : lockDateText(lockDate);
  const scope = `${day(from)} a ${day(to)} · ${data ? `${data.totalCount} registros` : 'carregando'} · ${lockSummary}`;

  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={scope}
        actions={
          <div className="flex flex-wrap items-center gap-inline-sm">
            <OperationLink
              id="time-team-balance-link"
              variant="secondary"
              href={`${base}/gestao/ponto/banco-de-horas?de=${from}&ate=${to}` as never}
            >
              Banco de horas da equipe
            </OperationLink>
            <Button
              variant="primary"
              data-testid="time-new-day-button"
              onClick={() => {
                returnFocusId.current = null;
                apply({ registro: '' });
                setCreating(true);
              }}
            >
              Registrar dia
            </Button>
          </div>
        }
      />

      {showList ? (
        <>
          <ReportFilters
            label="Filtros de ponto"
            values={filterValues}
            onClear={() => {
              const cleared = {
                operador: '',
                de: defaults.from,
                ate: defaults.to,
                status: '',
                andamento: '',
                primeiro: 'true',
                mine: '',
              };
              setDraft(cleared);
              apply({ ...cleared, pagina: '1', registro: '', data: '' });
            }}
            onApply={() => {
              if (!filterProblem) {
                apply({ ...draft, pagina: '1' });
              }
            }}
            busy={list.isFetching}
            disabled={Boolean(filterProblem)}
            dirty={isDirty(draft, {
              operador: applied.operador,
              de: applied.de,
              ate: applied.ate,
              status: applied.status,
              andamento: applied.andamento,
              primeiro: applied.primeiro,
              mine: applied.mine,
            })}
          >
            <FormField label="Operador">
              <NativeSelect
                value={draft.mine === 'true' ? '' : draft.operador}
                disabled={draft.mine === 'true'}
                options={operatorOptions}
                onChange={(event) => setDraft({ ...draft, operador: event.target.value })}
              />
            </FormField>
            <DateInput
              label="De"
              value={draft.de}
              today={today}
              onChange={(de) => setDraft({ ...draft, de })}
            />
            <DateInput
              label="Até"
              value={draft.ate}
              today={today}
              onChange={(ate) => setDraft({ ...draft, ate })}
            />
            <FormField label="Situação">
              <NativeSelect
                value={draft.status}
                options={statusOptions}
                onChange={(event) => setDraft({ ...draft, status: event.target.value })}
              />
            </FormField>
            <div className="flex flex-col gap-stack-xs pt-2">
              <Checkbox
                label="Somente em andamento"
                checked={draft.andamento === 'true'}
                onChange={(checked) => setDraft({ ...draft, andamento: checked ? 'true' : '' })}
              />
              <Checkbox
                label="Em andamento primeiro"
                checked={draft.primeiro !== 'false'}
                onChange={(checked) => setDraft({ ...draft, primeiro: checked ? 'true' : 'false' })}
              />
              <Checkbox
                label="Somente minhas"
                checked={draft.mine === 'true'}
                onChange={(checked) =>
                  setDraft({
                    ...draft,
                    mine: checked ? 'true' : '',
                    operador: checked ? '' : draft.operador,
                  })
                }
              />
            </div>
          </ReportFilters>
          {filterProblem ? <Notice kind="warning" title={filterProblem} /> : null}
        </>
      ) : null}

      <div
        className={cn(
          wide && showDetail
            ? 'grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] items-start gap-stack-lg'
            : 'flex flex-col gap-stack-lg',
        )}
      >
        {showList ? (
          <div className="flex min-w-0 flex-col gap-stack-md">
            {list.isError && !data ? (
              <ReadFailure
                title="Não foi possível carregar os registros de ponto."
                error={list.error}
                retry={() => void list.refetch()}
              />
            ) : !data ? (
              <Loading label="Carregando registros de ponto…" />
            ) : (
              <>
                <UpdatingNote read={list} />
                {items.length === 0 ? (
                  <EmptyState
                    kind="no-matches"
                    statement="Nenhum registro neste filtro."
                    explanation="Ajuste o período ou os filtros para consultar outros registros de ponto."
                  />
                ) : (
                  <>
                    <ScrollTable caption="Registros de ponto">
                      <thead>
                        <tr>
                          <Th>Data</Th>
                          <Th>Operador</Th>
                          <Th>Situação</Th>
                          <Th end>Horas</Th>
                          <Th end>Saldo</Th>
                          <Th action>Abrir</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((row) => {
                          const isSelected = row.id === selectedId;
                          return (
                            <tr
                              key={row.id}
                              data-testid={`time-entry-row-${row.id}`}
                              data-in-progress={row.isInProgress ? 'true' : 'false'}
                              className={isSelected ? 'bg-surface-subtle' : undefined}
                            >
                              <Td>{day(row.date)}</Td>
                              <Td>{row.operatorName}</Td>
                              <Td>
                                <span className="inline-flex flex-wrap items-center gap-inline-xs">
                                  <StatusBadge domain="time-entry-status" value={row.status} />
                                  {row.isInProgress ? (
                                    <FeedbackBadge kind="info">Em andamento</FeedbackBadge>
                                  ) : null}
                                </span>
                              </Td>
                              <Td end>{formatDuration(row.totalHours)}</Td>
                              <Td end>
                                <DomainText
                                  domain="hour-balance"
                                  value={balanceTone(row.balanceHours)}
                                >
                                  {formatSignedDuration(row.balanceHours)}
                                </DomainText>
                              </Td>
                              <Td action>
                                <Button
                                  id={`time-row-${row.id}`}
                                  variant="text"
                                  aria-pressed={isSelected}
                                  onClick={() => openEntry(row.id)}
                                >
                                  Abrir registro
                                </Button>
                              </Td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </ScrollTable>
                    <Pagination
                      envelope={data}
                      listName="registros de ponto"
                      updating={list.isFetching}
                      onPageChange={(nextPage) => apply({ pagina: String(nextPage) })}
                    />
                  </>
                )}
              </>
            )}
          </div>
        ) : null}

        {showDetail ? (
          <div
            className="flex min-w-0 flex-col gap-stack-md border-t border-border-default pt-4 wide:border-s wide:border-t-0 wide:ps-6 wide:pt-0"
            data-testid="time-detail-panel"
          >
            <div className="flex items-center justify-between gap-inline-sm">
              <Button variant="text" onClick={closeDetail}>
                {wide ? 'Fechar detalhe' : 'Voltar para a lista'}
              </Button>
            </div>

            {creating ? (
              <NewTimeEntryForm
                today={applied.data && validDate(applied.data) ? applied.data : today}
                defaultOperatorId={operatorFilter ?? ''}
                operators={operators.data?.data.operators ?? []}
                lockDate={lockDate}
                lockState={lockState}
                onRetrySettings={() => void setting.refetch()}
                onRereadList={async () => {
                  await refreshAfterWrite();
                }}
                onCreated={async (entry) => {
                  if (
                    !mountedRef.current ||
                    (typeof window !== 'undefined' &&
                      window.location.pathname !== pathnameRef.current)
                  ) {
                    return;
                  }
                  setCreating(false);
                  await refreshAfterWrite();
                  if (
                    !mountedRef.current ||
                    (typeof window !== 'undefined' &&
                      window.location.pathname !== pathnameRef.current)
                  ) {
                    return;
                  }
                  pushedDetailRef.current = true;
                  apply({ registro: entry.id }, 'push');
                }}
                onCancel={closeDetail}
              />
            ) : selectedId ? (
              <TimeEntryDetailPanel
                key={selectedId}
                id={selectedId}
                lockDate={lockDate}
                lockState={lockState}
                onRetrySettings={() => void setting.refetch()}
                userNames={userNames}
                onChanged={async (deletedId) => {
                  await refreshAfterWrite(deletedId);
                }}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function NewTimeEntryForm({
  today,
  defaultOperatorId,
  operators,
  lockDate,
  lockState,
  onRetrySettings,
  onRereadList,
  onCreated,
  onCancel,
}: {
  readonly today: string;
  readonly defaultOperatorId: string;
  readonly operators: readonly { readonly id: string; readonly name: string }[];
  readonly lockDate: string | null;
  readonly lockState: LockState;
  readonly onRetrySettings: () => void;
  readonly onRereadList: () => Promise<void>;
  readonly onCreated: (entry: ResponseTimeEntryJson) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const client = useScopedApiClient();
  const command = useTimeCommand();
  const [operatorId, setOperatorId] = useState(defaultOperatorId || operators[0]?.id || '');
  const [date, setDate] = useState(today);
  const [status, setStatus] = useState<TimeEntryStatus>(TimeEntryStatus.Present);
  const [segments, setSegments] = useState<SegmentDraft[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pendingTarget, setPendingTarget] = useState<{ operatorId: string; date: string } | null>(
    null,
  );
  const nextKey = useRef(1);

  const locked = lockState === 'ready' && isLockedDate(date, lockDate);
  const writeBlocked = command.blocked || locked || lockState !== 'ready';

  function addSegmentRow() {
    const parsedDate = datePart(date);
    const prefix = parsedDate ? `${formatDate(parsedDate)} ` : '';
    setSegments((prev) => [
      ...prev,
      { key: `new-${nextKey.current++}`, id: null, clockIn: prefix, clockOut: '' },
    ]);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (writeBlocked) return;
    setLocalError(null);
    const parsedDate = datePart(date);
    if (!operatorId || !parsedDate) {
      setLocalError('Escolha o operador e uma data válida.');
      return;
    }
    const built = buildAdminSnapshot(operatorId, parsedDate, status, segments, null);
    if ('error' in built) {
      setLocalError(built.error);
      return;
    }
    // Pin the exact submitted operator/date so lost-response recovery never queries an edited form date.
    setPendingTarget({ operatorId, date: parsedDate });
    const saved = await command.run(
      (options) => putTimeentry(built.payload, undefined, options),
      () => 'Registro do dia salvo.',
    );
    if (saved) {
      setPendingTarget(null);
      await onCreated(saved.data);
    }
  }

  async function reconcileCreatedDay() {
    await command.reconcile(async () => {
      const target = pendingTarget;
      if (!target) {
        await onRereadList();
        return true;
      }
      const foundList = await getTimeentry(
        {
          OperatorId: target.operatorId,
          DateFrom: target.date,
          DateTo: target.date,
          Page: 1,
          PageSize: 10,
        },
        { client },
      );
      const match = foundList.data.items.find(
        (item) => item.operatorId === target.operatorId && item.date.slice(0, 10) === target.date,
      );
      if (match) {
        const full = await getTimeentryTimeEntryId(match.id, { client });
        setPendingTarget(null);
        await onCreated(full.data);
        return true;
      }
      await onRereadList();
      setPendingTarget(null);
      return true;
    });
  }

  return (
    <Section id="novo-registro" title="Registrar dia">
      {lockState === 'error' ? (
        <Notice
          kind="warning"
          title="Não foi possível verificar a data de bloqueio."
          data-testid="time-lock-unknown-notice"
          actions={
            <Button variant="secondary" onClick={onRetrySettings}>
              Tentar novamente
            </Button>
          }
        >
          Não é possível gravar registros enquanto a data de bloqueio não for confirmada.
        </Notice>
      ) : locked ? (
        <Notice kind="warning" title="Data bloqueada">
          {lockDateText(lockDate)}. Não é possível gravar registros nesta data.
        </Notice>
      ) : null}

      {command.uncertain ? (
        <Notice
          kind="warning"
          title="Resultado não confirmado"
          actions={
            <Button
              variant="secondary"
              loading={command.reconciling}
              onClick={() => void reconcileCreatedDay()}
            >
              Reler lista e conferir
            </Button>
          }
        >
          <p>
            Não recebemos a confirmação do servidor. A operação não será reenviada automaticamente.
            Releia os registros para verificar se o dia foi gravado.
          </p>
          {command.rereadError ? (
            <ErrorSummary
              title="Não foi possível reler os registros."
              items={command.rereadError.map((message) => ({ message }))}
            />
          ) : null}
        </Notice>
      ) : null}

      {localError ? (
        <ErrorSummary title="Confira os dados informados." items={[{ message: localError }]} />
      ) : null}

      {!command.uncertain && command.failureMessages.length > 0 ? (
        <ErrorSummary
          key={command.failureCount}
          title="Não foi possível salvar o registro do dia."
          items={command.failureMessages.map((message) => ({ message }))}
        />
      ) : null}

      <form
        className={cn('flex flex-col gap-stack-md', formMeasure)}
        onSubmit={(event) => void handleSubmit(event)}
      >
        <FormField label="Operador" required>
          <NativeSelect
            value={operatorId}
            disabled={command.blocked}
            options={operators.map((op) => ({ value: op.id, label: op.name }))}
            onChange={(event) => setOperatorId(event.target.value)}
          />
        </FormField>

        <DateInput label="Data" value={date} today={today} onChange={setDate} />

        <FormField label="Situação" required>
          <NativeSelect
            value={status}
            disabled={command.blocked || locked}
            options={dayStatusOptions}
            onChange={(event) => setStatus(event.target.value as TimeEntryStatus)}
          />
        </FormField>

        {status === TimeEntryStatus.Present ? (
          <div className="flex flex-col gap-stack-sm">
            <div className="flex items-center justify-between gap-inline-sm">
              <h3 className="type-body-strong text-text-primary">Segmentos</h3>
              <Button
                type="button"
                variant="secondary"
                disabled={command.blocked || locked}
                onClick={addSegmentRow}
              >
                Adicionar segmento
              </Button>
            </div>
            {segments.map((segment, index) => (
              <div
                key={segment.key}
                className="flex flex-col gap-stack-xs border-b border-border-subtle pb-3"
              >
                <FormField
                  label={`Entrada do segmento ${index + 1}`}
                  helper="dd/mm/aaaa HH:mm ou HH:mm"
                >
                  <Input
                    value={segment.clockIn}
                    disabled={command.blocked || locked}
                    onChange={(event) =>
                      setSegments((prev) =>
                        prev.map((item) =>
                          item.key === segment.key
                            ? { ...item, clockIn: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </FormField>
                <FormField
                  label={`Saída do segmento ${index + 1} (opcional)`}
                  helper="dd/mm/aaaa HH:mm ou HH:mm"
                >
                  <Input
                    value={segment.clockOut}
                    disabled={command.blocked || locked}
                    onChange={(event) =>
                      setSegments((prev) =>
                        prev.map((item) =>
                          item.key === segment.key
                            ? { ...item, clockOut: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </FormField>
                <div>
                  <Button
                    type="button"
                    variant="text"
                    disabled={command.blocked}
                    onClick={() =>
                      setSegments((prev) => prev.filter((item) => item.key !== segment.key))
                    }
                  >
                    Descartar linha
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap gap-inline-md">
          <Button
            type="submit"
            variant="primary"
            disabled={writeBlocked}
            loading={command.inFlight}
          >
            Salvar dia
          </Button>
          <Button type="button" variant="text" onClick={onCancel}>
            Cancelar
          </Button>
        </div>
      </form>
    </Section>
  );
}

function TimeEntryDetailPanel({
  id,
  lockDate,
  lockState,
  onRetrySettings,
  userNames,
  onChanged,
}: {
  readonly id: string;
  readonly lockDate: string | null;
  readonly lockState: LockState;
  readonly onRetrySettings: () => void;
  readonly userNames: ReadonlyMap<string, string>;
  readonly onChanged: (deletedId?: string) => Promise<void>;
}) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const scope = snapshot.scope;
  const role = snapshot.branch?.role;
  const command = useTimeCommand();

  const detail = useGetTimeentryTimeEntryId(id, {
    query: { staleTime: 0 },
    request: { client },
  });

  const entry = detail.data?.data ?? null;

  const [status, setStatus] = useState<TimeEntryStatus>(TimeEntryStatus.Present);
  const [drafts, setDrafts] = useState<SegmentDraft[]>([]);
  const [initializedFor, setInitializedFor] = useState<string>('');
  const [loadedEntry, setLoadedEntry] = useState<ResponseTimeEntryJson | null>(null);
  const [staleServerEntry, setStaleServerEntry] = useState<ResponseTimeEntryJson | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [editingSegment, setEditingSegment] = useState<ResponseTimeEntrySegmentJson | null>(null);
  const [editingSegmentVersion, setEditingSegmentVersion] = useState<number>(0);
  const [editingSegmentStamp, setEditingSegmentStamp] = useState<string>('');
  const [editClockIn, setEditClockIn] = useState('');
  const [editClockOut, setEditClockOut] = useState('');
  const [editSegmentError, setEditSegmentError] = useState<string | null>(null);
  const [removingSegment, setRemovingSegment] = useState<ResponseTimeEntrySegmentJson | null>(null);
  const [removingDay, setRemovingDay] = useState(false);
  const nextNewKey = useRef(1);

  const serverStamp = entryResourceStamp(entry);
  const hasFormEdits =
    loadedEntry !== null &&
    (status !== loadedEntry.status ||
      drafts.some(
        (draft) =>
          draft.id === null || draft.clockOut.trim() !== (draft.originalClockOutText ?? '').trim(),
      ));

  // Sync draft with server on initial load / day switch, or on background refresh ONLY when no
  // dialog is open, no stale banner is held, and no unsaved form edits exist. This prevents a
  // window-focus refetch from silently advancing loadedEntry.version behind an open edit.
  if (
    entry &&
    serverStamp !== initializedFor &&
    (loadedEntry === null ||
      loadedEntry.id !== entry.id ||
      (!staleServerEntry && !editingSegment && !hasFormEdits))
  ) {
    setInitializedFor(serverStamp);
    setLoadedEntry(entry);
    setStatus(entry.status);
    setDrafts(draftsFromEntry(entry));
  }

  // Close any open dialogs immediately when role or branch scope changes (Area 6 & T13).
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setEditingSegment(null);
      setRemovingSegment(null);
      setRemovingDay(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [scope, role]);

  if (detail.isError && !entry) {
    return (
      <ReadFailure
        title="Não foi possível carregar o registro do dia."
        error={detail.error}
        retry={() => void detail.refetch()}
      />
    );
  }

  if (!entry) {
    return (
      <LoadingRegion
        loading
        label="Carregando detalhe do ponto…"
        skeleton={
          <div className="flex flex-col gap-stack-sm">
            <Skeleton className="h-size-control-height w-full" />
            <Skeleton className="h-size-control-height w-full" />
          </div>
        }
      />
    );
  }

  const entryDate = datePart(entry.date)!;
  const locked = lockState === 'ready' && isLockedDate(entry.date, lockDate);
  const editDisabled =
    locked || lockState !== 'ready' || command.blocked || Boolean(staleServerEntry);
  const activeSegments = entry.segments.filter((segment) => segment.active);

  function addNewSegmentDraft() {
    setDrafts((prev) => [
      ...prev,
      {
        key: `new-${nextNewKey.current++}`,
        id: null,
        clockIn: `${formatDate(entryDate)} `,
        clockOut: '',
      },
    ]);
  }

  async function saveDay(event: React.FormEvent) {
    event.preventDefault();
    if (editDisabled) return;
    setLocalError(null);
    const baseEntry = loadedEntry ?? entry!;
    const built = buildAdminSnapshot(baseEntry.operatorId, entryDate, status, drafts, baseEntry);
    if ('error' in built) {
      setLocalError(built.error);
      return;
    }

    const modifiedExisting = drafts.filter(
      (d) => d.id !== null && d.clockOut.trim() !== (d.originalClockOutText ?? '').trim(),
    );
    const newDrafts = drafts.filter((d) => d.id === null);
    const statusChanged = status !== baseEntry.status;
    const mutationCount = modifiedExisting.length + newDrafts.length + (statusChanged ? 1 : 0);

    // Every Salvar dia on an existing day executes at most ONE atomic server write:
    // - 1 new segment -> POST /timeentry/{id}/segment (never touches existing segments)
    // - 1 edited existing exit -> PUT /timeentry/segment/{segmentId} (never touches other segments)
    // - day status change only -> PUT /timeentry (server enforces no active segments for non-Present)
    if (mutationCount > 1) {
      setLocalError(
        'Salve uma alteração de segmento ou situação por vez para evitar conflitos simultâneos.',
      );
      return;
    }

    if (mutationCount === 0) {
      return;
    }

    // Advisory preflight check so a stale form notifies before mutating if server already diverged.
    try {
      const fresh = await getTimeentryTimeEntryId(entry!.id, { client });
      if (entryResourceStamp(fresh.data) !== initializedFor) {
        setStaleServerEntry(fresh.data);
        await detail.refetch();
        return;
      }
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        setLocalError(
          'Este registro foi removido em outra sessão. Volte para a lista para atualizar.',
        );
        await onChanged(entry!.id);
        return;
      }
      setLocalError(
        'Não foi possível conferir o estado atual do registro antes de salvar. Tente novamente.',
      );
      return;
    }

    if (newDrafts.length === 1) {
      const draft = newDrafts[0]!;
      const clockIn = parseWallInput(draft.clockIn, entryDate);
      if (!clockIn) {
        setLocalError('Informe a entrada em formato válido (dd/mm/aaaa HH:mm ou HH:mm).');
        return;
      }
      let clockOut: string | null = null;
      if (draft.clockOut.trim() !== '') {
        clockOut = parseWallInput(draft.clockOut, entryDate);
        if (!clockOut) {
          setLocalError('Informe a saída em formato válido (dd/mm/aaaa HH:mm ou HH:mm).');
          return;
        }
      }
      const saved = await command.run(
        (options) => postTimeentryTimeEntryIdSegment(entry!.id, { clockIn, clockOut }, options),
        () => 'Registro do dia atualizado.',
      );
      if (saved) {
        setInitializedFor(entryResourceStamp(saved.data));
        setLoadedEntry(saved.data);
        setStatus(saved.data.status);
        setDrafts(draftsFromEntry(saved.data));
        await detail.refetch();
        await onChanged();
      } else {
        await onChanged();
      }
      return;
    }

    // Day-form exit edits and status changes send If-Match with the pinned loadedEntry version so
    // the server rejects any concurrent edit to this day (even after a background focus refresh).
    const ifMatch =
      baseEntry.version > 0 ? { 'If-Match': toIfMatch(baseEntry.version) } : undefined;
    const saved = await command.run(
      (options) => putTimeentry(built.payload, ifMatch, options),
      () => 'Registro do dia atualizado.',
    );
    if (saved) {
      setInitializedFor(entryResourceStamp(saved.data));
      setLoadedEntry(saved.data);
      setStatus(saved.data.status);
      setDrafts(draftsFromEntry(saved.data));
      await detail.refetch();
      await onChanged();
    } else {
      // Refresh settings in case a lock landed after the page opened.
      await onChanged();
    }
  }

  async function saveEditedSegment(event: React.FormEvent) {
    event.preventDefault();
    if (!editingSegment) return;
    setEditSegmentError(null);
    // Preserve exact server timestamp (including seconds) when clockIn was not edited.
    const unchangedIn = editClockIn.trim() === formatWallInput(editingSegment.clockIn).trim();
    const parsedIn = unchangedIn ? editingSegment.clockIn : parseWallInput(editClockIn, entryDate);
    if (!parsedIn) {
      setEditSegmentError('Informe a entrada em formato válido (dd/mm/aaaa HH:mm ou HH:mm).');
      return;
    }
    let parsedOut: string | null = null;
    if (editClockOut.trim() !== '') {
      const unchangedOut =
        editingSegment.clockOut != null &&
        editClockOut.trim() === formatWallInput(editingSegment.clockOut).trim();
      parsedOut = unchangedOut ? editingSegment.clockOut! : parseWallInput(editClockOut, entryDate);
      if (!parsedOut) {
        setEditSegmentError('Informe a saída em formato válido (dd/mm/aaaa HH:mm ou HH:mm).');
        return;
      }
    }

    // Advisory preflight check against the pinned stamp captured when the dialog opened.
    try {
      const fresh = await getTimeentryTimeEntryId(entry!.id, { client });
      if (entryResourceStamp(fresh.data) !== editingSegmentStamp) {
        setStaleServerEntry(fresh.data);
        setEditSegmentError(
          'Este registro foi alterado em outra sessão. Feche e recarregue o registro atual antes de salvar.',
        );
        return;
      }
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        setEditingSegment(null);
        setLocalError(
          'Este registro foi removido em outra sessão. Volte para a lista para atualizar.',
        );
        await onChanged(entry!.id);
        return;
      }
      setEditSegmentError(
        'Não foi possível conferir o estado atual do registro antes de salvar. Tente novamente.',
      );
      return;
    }

    // Send If-Match with the pinned version captured when the dialog opened, never a live
    // background-refetched version.
    const ifMatch =
      editingSegmentVersion > 0 ? { 'If-Match': toIfMatch(editingSegmentVersion) } : undefined;
    const saved = await command.run(
      (options) =>
        putTimeentrySegmentSegmentId(
          editingSegment.id,
          { clockIn: parsedIn, clockOut: parsedOut },
          ifMatch,
          options,
        ),
      () => 'Segmento atualizado.',
    );
    if (saved) {
      setEditingSegment(null);
      setInitializedFor(entryResourceStamp(saved.data));
      setLoadedEntry(saved.data);
      setStatus(saved.data.status);
      setDrafts(draftsFromEntry(saved.data));
      await detail.refetch();
      await onChanged();
    } else {
      await onChanged();
    }
  }

  async function confirmRemoveSegment() {
    if (!removingSegment) return;
    const saved = await command.run(
      (options) => deleteTimeentrySegmentSegmentId(removingSegment.id, options),
      () => 'Segmento removido.',
    );
    setRemovingSegment(null);
    if (saved) {
      setInitializedFor(entryResourceStamp(saved.data));
      setLoadedEntry(saved.data);
      setStatus(saved.data.status);
      setDrafts(draftsFromEntry(saved.data));
      await detail.refetch();
      await onChanged();
    } else {
      await onChanged();
    }
  }

  async function confirmRemoveDay() {
    const saved = await command.run(
      (options) => deleteTimeentryTimeEntryId(entry!.id, options),
      () => 'Registro do dia removido.',
    );
    setRemovingDay(false);
    if (saved) {
      await onChanged(entry!.id);
    } else {
      await onChanged();
    }
  }

  async function rereadAfterUncertain() {
    await command.reconcile(async () => {
      try {
        const fresh = (await getTimeentryTimeEntryId(id, { client })).data;
        const freshStamp = entryResourceStamp(fresh);
        if (freshStamp !== initializedFor) {
          const freshDate = datePart(fresh.date) ?? entryDate;
          const freshActive = fresh.segments.filter((segment) => segment.active);
          const freshDrafts = draftsFromEntry(fresh);

          // Keep any unsaved new segment draft that did NOT commit on the server, even if another
          // manager concurrently edited a different segment and bumped entry.version.
          const remainingNewDrafts = drafts.filter((draft) => {
            if (draft.id !== null) return false;
            const parsedIn = parseWallInput(draft.clockIn, freshDate);
            const parsedOut = draft.clockOut.trim()
              ? parseWallInput(draft.clockOut, freshDate)
              : null;
            if (!parsedIn) return true;
            const normWall = (value: string) => {
              const base = value.length === 16 ? `${value}:00` : value;
              const dot = base.indexOf('.');
              if (dot === -1) return base;
              const frac = base.slice(dot + 1).replace(/0+$/, '');
              return frac ? `${base.slice(0, dot)}.${frac}` : base.slice(0, dot);
            };
            const committed = freshActive.some(
              (segment) =>
                normWall(segment.clockIn) === normWall(parsedIn) &&
                (parsedOut === null
                  ? segment.clockOut == null
                  : segment.clockOut != null && normWall(segment.clockOut) === normWall(parsedOut)),
            );
            return !committed;
          });

          // Preserve an uncommitted local exit edit on a segment whose server exit did not change.
          const mergedPersisted = freshDrafts.map((freshDraft) => {
            const localDraft = drafts.find((draft) => draft.id === freshDraft.id);
            if (
              localDraft &&
              localDraft.clockOut.trim() !== (localDraft.originalClockOutText ?? '').trim() &&
              freshDraft.originalClockOutText === localDraft.originalClockOutText
            ) {
              return { ...freshDraft, clockOut: localDraft.clockOut };
            }
            return freshDraft;
          });

          setStaleServerEntry(null);
          setInitializedFor(freshStamp);
          setLoadedEntry(fresh);
          setStatus(fresh.status);
          setDrafts([...mergedPersisted, ...remainingNewDrafts]);
        }
        // If freshStamp === initializedFor, the write never committed: keep the user's draft intact.
        await detail.refetch();
        await onChanged();
        return true;
      } catch (error) {
        if (isApiError(error) && error.status === 404) {
          // Authoritative 404 confirms whole-day deletion succeeded on the server.
          setRemovingDay(false);
          await onChanged(id);
          return true;
        }
        return false;
      }
    });
  }

  const updatedByLabel = entry.updatedByUserId
    ? (userNames.get(entry.updatedByUserId) ?? entry.updatedByUserId.slice(0, 8))
    : '—';

  const pendingModifiedIds = new Set(
    drafts
      .filter((d) => d.id !== null && d.clockOut.trim() !== (d.originalClockOutText ?? '').trim())
      .map((d) => d.id!),
  );
  const hasPendingNew = drafts.some((d) => d.id === null);
  const hasPendingExistingEdit = pendingModifiedIds.size > 0;
  const statusChanged = status !== entry.status;

  return (
    <div className="flex flex-col gap-stack-md">
      <Section id="detalhe-ponto" title={`${entry.operatorName} · ${formatDate(entryDate)}`}>
        <DetailList
          rows={[
            {
              label: 'Situação',
              value: (
                <span className="inline-flex flex-wrap items-center gap-inline-xs">
                  <StatusBadge domain="time-entry-status" value={entry.status} />
                  {entry.isInProgress ? (
                    <FeedbackBadge kind="info">Em andamento</FeedbackBadge>
                  ) : null}
                </span>
              ),
            },
            { label: 'Horas', value: formatDuration(entry.totalHours) },
            {
              label: 'Saldo',
              value: (
                <DomainText domain="hour-balance" value={balanceTone(entry.balanceHours)}>
                  {formatSignedDuration(entry.balanceHours)}
                </DomainText>
              ),
            },
            {
              label: 'Atualizado em',
              value: entry.updatedAt ? <AuditInstant value={entry.updatedAt} /> : '—',
            },
            { label: 'Atualizado por', value: updatedByLabel },
          ]}
        />

        {lockState === 'error' ? (
          <Notice
            kind="warning"
            title="Não foi possível verificar a data de bloqueio."
            data-testid="time-lock-unknown-notice"
            actions={
              <Button variant="secondary" onClick={onRetrySettings}>
                Tentar novamente
              </Button>
            }
          >
            As ações de edição e remoção permanecem bloqueadas até a confirmação da data de
            bloqueio.
          </Notice>
        ) : locked ? (
          <Notice
            kind="warning"
            title="Dia bloqueado — somente leitura"
            data-testid="time-locked-notice"
          >
            {lockDateText(lockDate)}. Registros até a data de bloqueio não podem ser alterados ou
            removidos.
          </Notice>
        ) : null}

        {staleServerEntry ? (
          <Notice
            kind="warning"
            title="Este registro foi alterado em outra sessão."
            data-testid="time-stale-notice"
            actions={
              <Button
                variant="secondary"
                onClick={() => {
                  const fresh = staleServerEntry;
                  setStaleServerEntry(null);
                  setInitializedFor(entryResourceStamp(fresh));
                  setLoadedEntry(fresh);
                  setStatus(fresh.status);
                  setDrafts(draftsFromEntry(fresh));
                  void detail.refetch();
                }}
              >
                Recarregar registro atual
              </Button>
            }
          >
            <p>
              Os dados no servidor mudaram desde que você abriu este dia. O salvamento foi bloqueado
              para não sobrescrever alterações recentes. Recarregue o registro atual para continuar.
            </p>
          </Notice>
        ) : null}

        {command.uncertain ? (
          <Notice
            kind="warning"
            title="Resultado não confirmado"
            actions={
              <Button
                variant="secondary"
                loading={command.reconciling}
                onClick={() => void rereadAfterUncertain()}
              >
                Reler registro
              </Button>
            }
          >
            <p>
              Não recebemos a confirmação do servidor. A alteração não será reenviada
              automaticamente. Releia o registro para conferir o estado persistido.
            </p>
            {command.rereadError ? (
              <ErrorSummary
                title="Não foi possível reler o registro."
                items={command.rereadError.map((message) => ({ message }))}
              />
            ) : null}
          </Notice>
        ) : null}

        {!command.uncertain && command.confirmedMessage ? (
          <Notice kind="success" title={command.confirmedMessage} />
        ) : null}

        {localError ? (
          <ErrorSummary title="Confira os dados informados." items={[{ message: localError }]} />
        ) : null}

        {!command.uncertain && command.failureMessages.length > 0 ? (
          <ErrorSummary
            key={command.failureCount}
            title="Não foi possível concluir a operação."
            items={command.failureMessages.map((message) => ({ message }))}
          />
        ) : !command.uncertain && command.failure ? (
          <ErrorSummary
            key={command.failureCount}
            title="Não foi possível concluir a operação. Verifique a conexão e tente novamente."
            items={[]}
          />
        ) : null}

        <form className="flex flex-col gap-stack-md" onSubmit={(event) => void saveDay(event)}>
          <FormField label="Situação do dia">
            <NativeSelect
              value={status}
              disabled={editDisabled || hasPendingNew || hasPendingExistingEdit}
              options={dayStatusOptions}
              onChange={(event) => setStatus(event.target.value as TimeEntryStatus)}
            />
          </FormField>

          <div className="flex flex-col gap-stack-sm">
            <div className="flex flex-wrap items-center justify-between gap-inline-sm">
              <h3 className="type-body-strong text-text-primary">Segmentos do dia</h3>
              <Button
                type="button"
                variant="secondary"
                disabled={editDisabled || hasPendingNew || hasPendingExistingEdit || statusChanged}
                onClick={addNewSegmentDraft}
              >
                Adicionar segmento
              </Button>
            </div>
            {hasPendingNew || hasPendingExistingEdit ? (
              <p className="type-helper text-text-secondary">
                Salve ou descarte a alteração em andamento antes de editar ou adicionar outro
                segmento.
              </p>
            ) : null}

            {drafts.length === 0 ? (
              <p className="type-body text-text-secondary">Nenhum segmento registrado neste dia.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
                {drafts.map((segment, index) => {
                  const persisted = segment.id
                    ? (activeSegments.find((item) => item.id === segment.id) ?? null)
                    : null;
                  return (
                    <li
                      key={segment.key}
                      data-testid={
                        segment.id ? `segment-item-${segment.id}` : `segment-new-${index}`
                      }
                      className="flex flex-col gap-stack-sm py-3"
                    >
                      <div className="grid grid-cols-1 gap-stack-sm medium:grid-cols-2">
                        <FormField
                          label={
                            persisted
                              ? `Entrada ${index + 1} (somente leitura no dia)`
                              : `Entrada ${index + 1}`
                          }
                          helper={
                            persisted
                              ? 'Para alterar a entrada, use Editar segmento.'
                              : 'dd/mm/aaaa HH:mm ou HH:mm'
                          }
                        >
                          <Input
                            value={persisted ? formatWallInput(persisted.clockIn) : segment.clockIn}
                            readOnly={Boolean(persisted)}
                            disabled={locked || command.blocked}
                            onChange={(event) => {
                              if (persisted) return;
                              setDrafts((prev) =>
                                prev.map((item) =>
                                  item.key === segment.key
                                    ? { ...item, clockIn: event.target.value }
                                    : item,
                                ),
                              );
                            }}
                          />
                        </FormField>
                        <FormField
                          label={`Saída ${index + 1} (opcional)`}
                          helper="dd/mm/aaaa HH:mm ou HH:mm"
                        >
                          <Input
                            value={segment.clockOut}
                            readOnly={
                              Boolean(persisted) &&
                              (hasPendingNew ||
                                statusChanged ||
                                (hasPendingExistingEdit && !pendingModifiedIds.has(segment.id!)))
                            }
                            disabled={locked || command.blocked}
                            onChange={(event) => {
                              if (
                                persisted &&
                                (hasPendingNew ||
                                  statusChanged ||
                                  (hasPendingExistingEdit && !pendingModifiedIds.has(segment.id!)))
                              ) {
                                return;
                              }
                              setDrafts((prev) =>
                                prev.map((item) =>
                                  item.key === segment.key
                                    ? { ...item, clockOut: event.target.value }
                                    : item,
                                ),
                              );
                            }}
                          />
                        </FormField>
                      </div>

                      {persisted ? (
                        <div className="flex flex-wrap items-center justify-between gap-inline-sm">
                          <span className="type-helper text-text-muted">
                            {persisted.updatedAt ? (
                              <>
                                Atualizado em <AuditInstant value={persisted.updatedAt} />
                              </>
                            ) : (
                              'Segmento registrado'
                            )}
                          </span>
                          <div className="flex flex-wrap gap-inline-sm">
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={
                                editDisabled ||
                                hasPendingNew ||
                                hasPendingExistingEdit ||
                                statusChanged
                              }
                              onClick={() => {
                                setEditSegmentError(null);
                                setEditClockIn(formatWallInput(persisted.clockIn));
                                setEditClockOut(formatWallInput(persisted.clockOut));
                                setEditingSegmentVersion(loadedEntry?.version ?? entry.version);
                                setEditingSegmentStamp(initializedFor);
                                setEditingSegment(persisted);
                              }}
                            >
                              Editar segmento
                            </Button>
                            <Button
                              type="button"
                              variant="danger"
                              disabled={
                                editDisabled ||
                                hasPendingNew ||
                                hasPendingExistingEdit ||
                                statusChanged
                              }
                              onClick={() => setRemovingSegment(persisted)}
                            >
                              Remover segmento
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <Button
                            type="button"
                            variant="text"
                            disabled={command.blocked}
                            onClick={() =>
                              setDrafts((prev) => prev.filter((item) => item.key !== segment.key))
                            }
                          >
                            Descartar linha
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-inline-md pt-2">
            <Button
              type="submit"
              variant="primary"
              disabled={editDisabled}
              loading={command.inFlight}
            >
              Salvar dia
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={editDisabled || hasPendingNew || hasPendingExistingEdit || statusChanged}
              onClick={() => setRemovingDay(true)}
            >
              Remover registro do dia
            </Button>
          </div>
        </form>
      </Section>

      <Dialog
        open={Boolean(editingSegment)}
        onDismiss={() => setEditingSegment(null)}
        title="Editar segmento"
      >
        <form
          className="flex flex-col gap-stack-md"
          onSubmit={(event) => void saveEditedSegment(event)}
        >
          {editSegmentError ? (
            <ErrorSummary
              title="Confira os horários do segmento."
              items={[{ message: editSegmentError }]}
            />
          ) : null}
          {!command.uncertain && command.failureMessages.length > 0 ? (
            <ErrorSummary
              key={command.failureCount}
              title="Não foi possível editar o segmento."
              items={command.failureMessages.map((message) => ({ message }))}
            />
          ) : null}
          <FormField label="Entrada" required helper="dd/mm/aaaa HH:mm ou HH:mm">
            <Input
              value={editClockIn}
              disabled={command.blocked}
              onChange={(event) => setEditClockIn(event.target.value)}
            />
          </FormField>
          <FormField label="Saída (opcional)" helper="dd/mm/aaaa HH:mm ou HH:mm">
            <Input
              value={editClockOut}
              disabled={command.blocked}
              onChange={(event) => setEditClockOut(event.target.value)}
            />
          </FormField>
          <div className="flex flex-wrap gap-inline-md">
            <Button
              type="submit"
              variant="primary"
              disabled={command.blocked}
              loading={command.inFlight}
            >
              Salvar segmento
            </Button>
            <Button type="button" variant="text" onClick={() => setEditingSegment(null)}>
              Cancelar
            </Button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={Boolean(removingSegment)}
        onDismiss={() => setRemovingSegment(null)}
        title="Remover segmento"
        footer={
          <>
            <Button variant="text" onClick={() => setRemovingSegment(null)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              disabled={command.blocked}
              loading={command.inFlight}
              onClick={() => void confirmRemoveSegment()}
            >
              Confirmar remoção
            </Button>
          </>
        }
      >
        {removingSegment ? (
          <p className="type-body text-text-primary">
            Deseja remover o segmento de{' '}
            <strong>
              {formatWallDateTime(removingSegment.clockIn)} →{' '}
              {removingSegment.clockOut
                ? formatWallDateTime(removingSegment.clockOut)
                : 'Em andamento'}
            </strong>
            ?
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={removingDay}
        onDismiss={() => setRemovingDay(false)}
        title="Remover registro do dia"
        footer={
          <>
            <Button variant="text" onClick={() => setRemovingDay(false)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              disabled={command.blocked}
              loading={command.inFlight}
              onClick={() => void confirmRemoveDay()}
            >
              Confirmar remoção do dia
            </Button>
          </>
        }
      >
        <p className="type-body text-text-primary">
          {timeEntryRemovalConfirmation(entry.date, entry.operatorName)}
        </p>
      </Dialog>
    </div>
  );
}
