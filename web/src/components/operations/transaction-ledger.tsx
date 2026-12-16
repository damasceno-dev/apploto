'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getTransactionTransactionId,
  postTransaction,
  postTransactionPreview,
  postTransactionTransactionIdEditPreview,
  postTransactionTransactionIdFinalize,
  postTransactionTransactionIdCancel,
  putTransactionTransactionId,
  toIfMatch,
  type RequestCreateTransactionJson,
  type RequestUpdateTransactionJson,
  type ResponseCreateTransactionJson,
  type ResponseClientJson,
  type ResponseTransactionJson,
  type TransactionStatus,
  type RequestSessionOpeningAcknowledgmentJson,
} from '@loto/api';
import {
  useGetTransaction,
  useGetTransactionTransactionId,
  useGetTransactionType,
  useGetClient,
  useGetSession,
  useGetSetting,
  useGetOperatorSelfContext,
  useGetOperator,
} from '@loto/api/queries';
import {
  evaluateMoneyExpression,
  wireFromCents,
  formatSignedBrlWire,
  formatDate,
  parseCalendarDate,
  transactionStatusLabels,
  financialClassLabels,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { ScreenHeader } from '@/components/shell/screen-header';
import { GeneratedMarker, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/choice';
import { DetailList } from '@/components/ui/detail-list';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterBar } from '@/components/ui/filter-bar';
import { Pagination } from '@/components/ui/pagination';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableHead, TableRegion, Td, Th, Tr } from '@/components/ui/table';
import { useCompact } from '@/components/ui/use-media-query';
import { OperationLink as ButtonLink } from './operational-navigation';
import { FormField } from '@/components/ui/form-field';
import { Input, Textarea } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { MoneyExpression, type CountInput } from './money-expression';
import { useFinancialCommand, useSingleDispatch } from './operation-feedback';
import { useOperationalAccounts } from './use-operational-accounts';
import { useRetainedCandidate } from './use-retained-candidate';
import type { WorkMode } from '@/lib/destinations';
import { NewClientForTransaction } from '@/components/admin/clients';
import { ChoiceField, TextField } from './command-fields';
import { ReceivableDetail } from './receivable-detail';
import { OpeningAcknowledgment } from './operator-day';

export function TransactionLedger({
  today,
  initial,
  mode = 'shift',
}: {
  today: string;
  initial: URLSearchParams;
  mode?: WorkMode;
}) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const base = `/f/${snapshot.branch!.id}`;
  const isManager = snapshot.branch?.role !== 'Member';
  const defaultMine = mode === 'shift';
  const compact = useCompact();

  const [date, setDate] = useState(initial.get('de') || initial.get('data') || today);
  const [until, setUntil] = useState(initial.get('ate') || initial.get('data') || today);
  const [size, setSize] = useState(
    [20, 50, 100].includes(Number(initial.get('tamanho'))) ? Number(initial.get('tamanho')) : 20,
  );
  const [operator, setOperator] = useState(initial.get('operador') ?? '');
  const [clientFilter, setClientFilter] = useState(initial.get('cliente') ?? '');
  const [status, setStatus] = useState(initial.get('status') ?? '');
  const [mine, setMine] = useState(
    initial.get('mine')
      ? initial.get('mine') === 'true'
      : initial.get('operador')
        ? false
        : defaultMine,
  );
  const [page, setPage] = useState(Math.max(1, Number(initial.get('pagina')) || 1));
  const [account, setAccount] = useState(initial.get('conta') ?? '');
  const [type, setType] = useState(initial.get('tipo') ?? '');

  const [draftDate, setDraftDate] = useState(date);
  const [draftUntil, setDraftUntil] = useState(until);
  const [draftSize, setDraftSize] = useState(size);
  const [draftOperator, setDraftOperator] = useState(operator);
  const [draftClient, setDraftClient] = useState(clientFilter);
  const [draftStatus, setDraftStatus] = useState(status);
  const [draftMine, setDraftMine] = useState(mine);
  const [draftAccount, setDraftAccount] = useState(account);
  const [draftType, setDraftType] = useState(type);

  const accounts = useOperationalAccounts();
  const types = useGetTransactionType({ request: { client } });
  const operators = useGetOperator({
    query: { enabled: isManager },
    request: { client },
  });
  const clients = useGetClient({ request: { client } });
  const params = {
    DateFrom: date,
    DateTo: until,
    OperatorId: isManager && !mine ? operator || undefined : undefined,
    ClientId: clientFilter || undefined,
    Status: ['Draft', 'Active', 'Cancelled'].includes(status)
      ? (status as TransactionStatus)
      : undefined,
    Mine: mine ? true : undefined,
    AccountId: account || undefined,
    TransactionTypeId: type || undefined,
    Page: page,
    PageSize: size,
  };
  const rows = useGetTransaction(params, { request: { client } });
  function retain(values: {
    date?: string;
    status?: string;
    mine?: boolean;
    page?: number;
    account?: string;
    type?: string;
    until?: string;
    size?: number;
    operator?: string;
    client?: string;
  }) {
    const search = new URLSearchParams({
      de: values.date ?? date,
      ate: values.until ?? until,
      tamanho: String(values.size ?? size),
      operador: values.operator ?? operator,
      cliente: values.client ?? clientFilter,
      status: values.status ?? status,
      mine: String(values.mine ?? mine),
      pagina: String(values.page ?? 1),
      conta: values.account ?? account,
      tipo: values.type ?? type,
    });
    window.history.replaceState(window.history.state, '', `${base}/transacoes?${search}`);
  }

  const accountName = accounts.options.find((x) => x.value === account)?.label;
  const typeName = (types.data?.data.items ?? []).find((x) => x.id === type)?.name;
  const operatorName = (operators.data?.data.operators ?? []).find((x) => x.id === operator)?.name;
  const clientName = (clients.data?.data.clients ?? []).find((x) => x.id === clientFilter)?.name;

  const filterScope = [
    date === today && until === today ? `hoje (${today}, padrão)` : `${date} a ${until}`,
    account ? (accountName ?? 'conta selecionada') : 'todas as contas (padrão)',
    type ? (typeName ?? 'tipo selecionado') : 'todos os tipos (padrão)',
    status ? transactionStatusLabels[status as TransactionStatus] : 'todas as situações (padrão)',
    ...(isManager && !mine && operator ? [`operador: ${operatorName ?? 'selecionado'}`] : []),
    ...(clientFilter ? [`cliente: ${clientName ?? 'selecionado'}`] : []),
    mine
      ? defaultMine
        ? 'somente minhas (padrão)'
        : 'somente minhas'
      : !defaultMine
        ? 'todos os operadores (padrão)'
        : 'todos os operadores',
    ...(size !== 20 ? [`${size} por página`] : []),
  ].join(' · ');

  const activeCount = [
    date !== today || until !== today,
    !!account,
    !!type,
    !!status,
    isManager && !mine && !!operator,
    !!clientFilter,
    mine !== defaultMine,
    size !== 20,
  ].filter(Boolean).length;

  const dirty =
    draftDate !== date ||
    draftUntil !== until ||
    draftSize !== size ||
    draftOperator !== operator ||
    draftClient !== clientFilter ||
    draftStatus !== status ||
    draftMine !== mine ||
    draftAccount !== account ||
    draftType !== type;

  function applyFilters() {
    setDate(draftDate);
    setUntil(draftUntil);
    setSize(draftSize);
    setOperator(draftOperator);
    setClientFilter(draftClient);
    setStatus(draftStatus);
    setMine(draftMine);
    setAccount(draftAccount);
    setType(draftType);
    setPage(1);
    retain({
      date: draftDate,
      until: draftUntil,
      size: draftSize,
      operator: draftOperator,
      client: draftClient,
      status: draftStatus,
      mine: draftMine,
      account: draftAccount,
      type: draftType,
      page: 1,
    });
  }

  function clearFilters() {
    setDraftDate(today);
    setDraftUntil(today);
    setDraftSize(20);
    setDraftOperator('');
    setDraftClient('');
    setDraftStatus('');
    setDraftMine(defaultMine);
    setDraftAccount('');
    setDraftType('');
    setDate(today);
    setUntil(today);
    setSize(20);
    setOperator('');
    setClientFilter('');
    setStatus('');
    setMine(defaultMine);
    setAccount('');
    setType('');
    setPage(1);
    retain({
      date: today,
      until: today,
      size: 20,
      operator: '',
      client: '',
      status: '',
      mine: defaultMine,
      account: '',
      type: '',
      page: 1,
    });
  }

  const envelope = rows.data?.data;
  const formatDay = (raw: string) => {
    const parsed = parseCalendarDate(raw.slice(0, 10));
    return parsed ? formatDate(parsed) : raw.slice(0, 10);
  };

  return (
    <div className="flex flex-col gap-stack-md">
      <ScreenHeader
        context={`${isManager && mode !== 'shift' ? 'Toda a filial · Gestão' : 'Suas contas · Meu turno'} · ${filterScope}`}
        actions={
          <div className="flex flex-wrap gap-inline-sm">
            <ButtonLink
              variant="secondary"
              href={`${base}/transacoes/cheque-pre-datado/novo` as never}
            >
              Novo cheque pré-datado
            </ButtonLink>
            <ButtonLink variant="secondary" href={`${base}/transacoes/deposito-cofre` as never}>
              Depósito Dinheiro
            </ButtonLink>
            <ButtonLink
              variant="primary"
              href={`${base}/transacoes/nova${account ? `?conta=${account}` : ''}` as never}
            >
              Nova transação
            </ButtonLink>
          </div>
        }
      />
      <FilterBar
        label="Filtros de transações"
        scopeTestId="ledger-scope"
        scopeSummary={`Filtro ativo: ${filterScope}`}
        activeCount={activeCount}
        dirty={dirty}
        applying={rows.isFetching}
        resultsAnnouncement={envelope ? `${envelope.totalCount} transações encontradas` : undefined}
        onApply={applyFilters}
        onClear={activeCount > 0 ? clearFilters : undefined}
        fields={
          <div className="flex flex-col gap-stack-sm">
            <div className="grid grid-cols-1 gap-stack-sm gap-inline-md medium:grid-cols-2 wide:grid-cols-4">
              <FormField label="De (AAAA-MM-DD)">
                <Input value={draftDate} onChange={(e) => setDraftDate(e.target.value)} />
              </FormField>
              <FormField label="Até (AAAA-MM-DD)">
                <Input value={draftUntil} onChange={(e) => setDraftUntil(e.target.value)} />
              </FormField>
              <FormField label="Situação">
                <NativeSelect
                  value={draftStatus}
                  options={[
                    { value: '', label: 'Todas' },
                    ...Object.entries(transactionStatusLabels).map(([value, label]) => ({
                      value,
                      label,
                    })),
                  ]}
                  onChange={(e) => setDraftStatus(e.target.value)}
                />
              </FormField>
              <FormField label="Conta">
                <NativeSelect
                  value={draftAccount}
                  options={[
                    { value: '', label: 'Todas as contas permitidas' },
                    ...accounts.options,
                  ]}
                  onChange={(e) => setDraftAccount(e.target.value)}
                />
              </FormField>
              <FormField label="Tipo">
                <NativeSelect
                  value={draftType}
                  options={[
                    { value: '', label: 'Todos os tipos' },
                    ...(types.data?.data.items ?? []).map((x) => ({ value: x.id, label: x.name })),
                  ]}
                  onChange={(e) => setDraftType(e.target.value)}
                />
              </FormField>
              {isManager && (
                <FormField label="Operador">
                  <NativeSelect
                    value={draftOperator}
                    options={[
                      { value: '', label: 'Todos os operadores' },
                      ...(operators.data?.data.operators ?? []).map((row) => ({
                        value: row.id,
                        label: row.name,
                      })),
                    ]}
                    onChange={(e) => setDraftOperator(e.target.value)}
                  />
                </FormField>
              )}
              <FormField label="Cliente">
                <NativeSelect
                  value={draftClient}
                  options={[
                    { value: '', label: 'Todos os clientes' },
                    ...(clients.data?.data.clients ?? []).map((row) => ({
                      value: row.id,
                      label: row.name,
                    })),
                  ]}
                  onChange={(e) => setDraftClient(e.target.value)}
                />
              </FormField>
              <FormField label="Tamanho da página">
                <NativeSelect
                  value={String(draftSize)}
                  options={[20, 50, 100].map((value) => ({
                    value: String(value),
                    label: `${value} transações`,
                  }))}
                  onChange={(e) => setDraftSize(Number(e.target.value))}
                />
              </FormField>
            </div>
            <Checkbox
              label="Somente minhas transações"
              checked={draftMine}
              onChange={(e) => setDraftMine(e.target.checked)}
            />
          </div>
        }
      />
      {rows.isError ? (
        <Notice
          kind="danger"
          title="Não foi possível ler as transações."
          messages={rows.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void rows.refetch()}>
              Tentar novamente
            </Button>
          }
        />
      ) : !envelope ? (
        <LoadingRegion
          loading
          label="Carregando transações…"
          skeleton={
            <div className="flex flex-col gap-stack-xs">
              <Skeleton className="h-size-control-height w-full" />
              <Skeleton className="h-size-control-height w-full" />
              <Skeleton className="h-size-control-height w-full" />
            </div>
          }
        />
      ) : envelope.items.length === 0 ? (
        <EmptyState
          kind="no-matches"
          statement="Nenhuma transação corresponde aos filtros."
          explanation="Ajuste o período ou limpe os filtros para ver outros lançamentos."
          primaryAction={
            activeCount > 0 ? (
              <Button variant="secondary" onClick={clearFilters}>
                Limpar filtros
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {!compact ? (
            <TableRegion
              caption={`Transações (${envelope.totalCount})`}
              scrollLabel="Tabela de transações, role horizontalmente"
              updating={rows.isFetching}
            >
              <Table caption={`Transações (${envelope.totalCount})`}>
                <TableHead>
                  <tr>
                    <Th sticky="start">Data</Th>
                    <Th>Tipo</Th>
                    <Th>Conta</Th>
                    <Th>Cliente</Th>
                    <Th>Direção</Th>
                    <Th align="end">Valor</Th>
                    <Th>Vencimento</Th>
                    <Th>Pagamento</Th>
                    <Th>Situação</Th>
                    <Th align="end" action>
                      Ação
                    </Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {envelope.items.map((row) => {
                    const href = `${base}/transacoes/${row.status === 'Draft' && row.originTransactionId ? `cheque-pre-datado/${row.originTransactionId}` : row.id}`;
                    return (
                      <Tr key={row.id} muted={row.status === 'Cancelled'}>
                        <Td sticky="start" className="tabular-nums">
                          {formatDay(row.date)}
                        </Td>
                        <Td>
                          <div className="flex flex-wrap items-center gap-inline-xs">
                            <span className="type-body-strong text-text-primary">
                              {row.transactionTypeName}
                            </span>
                            {row.generationKind ? <GeneratedMarker /> : null}
                          </div>
                        </Td>
                        <Td>{row.accountName}</Td>
                        <Td>{row.clientName ?? '—'}</Td>
                        <Td>{row.direction === 'In' ? 'Entrada' : 'Saída'}</Td>
                        <Td align="end">
                          {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
                        </Td>
                        <Td className="tabular-nums">
                          {row.dueDate ? formatDay(row.dueDate) : '—'}
                        </Td>
                        <Td>
                          {row.status === 'Cancelled'
                            ? 'Cancelada'
                            : row.status === 'Draft'
                              ? 'Rascunho'
                              : '—'}
                        </Td>
                        <Td>
                          <StatusBadge domain="transaction-status" value={row.status} />
                        </Td>
                        <Td align="end" action>
                          <ButtonLink
                            id={`transaction-${row.id}`}
                            variant="text"
                            href={href as never}
                          >
                            Abrir transação
                          </ButtonLink>
                        </Td>
                      </Tr>
                    );
                  })}
                </TableBody>
              </Table>
            </TableRegion>
          ) : (
            <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
              {envelope.items.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-inline-md py-3"
                >
                  <div className="flex flex-col gap-stack-xs">
                    <ButtonLink
                      id={`transaction-${row.id}`}
                      variant="text"
                      href={
                        `${base}/transacoes/${row.status === 'Draft' && row.originTransactionId ? `cheque-pre-datado/${row.originTransactionId}` : row.id}` as never
                      }
                    >
                      {row.transactionTypeName} ·{' '}
                      {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
                    </ButtonLink>
                    <p className="type-helper text-text-secondary">
                      {row.accountName} · {formatDay(row.date)} ·{' '}
                      {row.classification
                        ? financialClassLabels[row.classification.financialClass]
                        : 'Classificação indisponível'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-inline-xs">
                    <StatusBadge domain="transaction-status" value={row.status} />
                    {row.generationKind ? <GeneratedMarker /> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Pagination
            envelope={envelope}
            listName="transações"
            updating={rows.isFetching}
            onPageChange={(next) => {
              setPage(next);
              retain({ page: next });
            }}
          />
        </>
      )}
    </div>
  );
}

export function TransactionCreate({ today, accountId }: { today: string; accountId: string }) {
  const queries = useQueryClient();
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const base = `/f/${snapshot.branch!.id}`;
  const accounts = useOperationalAccounts();
  const types = useGetTransactionType({ request: { client } });
  const clients = useGetClient({ request: { client } });
  const manager = snapshot.branch?.role !== 'Member';
  const self = useGetOperatorSelfContext({ request: { client } });
  const operators = useGetOperator({ query: { enabled: manager }, request: { client } });
  const [operator, setOperator] = useState('');
  const [dueDate, setDueDate] = useState(today);
  const [time, setTime] = useState('');
  const [account, setAccount] = useState(accountId);
  const [type, setType] = useState('');
  const [clientId, setClientId] = useState('');
  const [newClient, setNewClient] = useState<ResponseClientJson | null>(null);
  const [amount, setAmount] = useState<CountInput>({ text: '', accepted: false });
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(today);
  const [historicalSession, setHistoricalSession] = useState('');
  const [historicalReason, setHistoricalReason] = useState('');
  const [historicalPage, setHistoricalPage] = useState(1);
  const [opening, setOpening] = useState<{
    account: string;
    acknowledgment: RequestSessionOpeningAcknowledgmentJson;
  } | null>(null);
  const selectedAccount = accounts.options.find((x) => x.value === account);
  const cashboxId = selectedAccount?.cashboxId ?? null;
  const historical = cashboxId !== null && date !== today;
  const past = useGetSession(
    {
      AccountId: cashboxId ?? '',
      DateFrom: date,
      DateTo: date,
      Status: 'Draft',
      Page: historicalPage,
      PageSize: 100,
    },
    { query: { enabled: manager && historical && date < today }, request: { client } },
  );
  const namedPast =
    !past.isError && !past.isFetching
      ? past.data?.data.items.find(
          (row) =>
            row.id === historicalSession &&
            row.accountId === cashboxId &&
            row.date.slice(0, 10) === date &&
            row.status === 'Draft',
        )
      : undefined;
  const active = useGetSession(
    { AccountId: cashboxId ?? '', CustodyState: 'Active', PageSize: 100 },
    { query: { enabled: cashboxId !== null && !historical }, request: { client } },
  );
  const session =
    !active.isError && !active.isFetching
      ? active.data?.data.items.find((x) => x.date.slice(0, 10) === date)
      : undefined;
  const result = evaluateMoneyExpression(amount.text);
  const valid =
    result.status === 'ok' &&
    (!result.expression || amount.accepted) &&
    !!selectedAccount &&
    (manager || date === today) &&
    (!historical || (manager && date < today && !!namedPast && !!historicalReason.trim())) &&
    !!type;
  const body: RequestCreateTransactionJson | null =
    valid && result.status === 'ok'
      ? {
          accountId: account,
          transactionTypeId: type,
          clientId: clientId || null,
          date,
          value: wireFromCents(result.cents),
          description,
          dueDate,
          transactionTime: time || null,
          recordedByOperatorId: manager
            ? operator || self.data?.data.operatorId || null
            : undefined,
          ...(historical
            ? { sessionId: namedPast!.id, historicalReason }
            : {
                openingAcknowledgment:
                  !session && opening?.account === account ? opening.acknowledgment : undefined,
              }),
        }
      : null;
  const preview = useQuery({
    queryKey: ['transaction-entry-preview', body],
    enabled: body !== null,
    queryFn: async ({ signal }) =>
      (await postTransactionPreview(body!, undefined, { client, signal })).data,
    retry: false,
  });
  const command = useFinancialCommand<RequestCreateTransactionJson, ResponseCreateTransactionJson>(
    'transaction-create',
    async (request, key, options) =>
      (await postTransaction(request, { 'Idempotency-Key': key }, options)).data,
  );
  const retainedValue = {
    account,
    type,
    clientId,
    amount,
    description,
    date,
    dueDate,
    time,
    operator,
    historicalSession,
    historicalReason,
  };
  const initialInput = JSON.stringify({
    account: accountId,
    type: '',
    clientId: '',
    amount: { text: '', accepted: false },
    description: '',
    date: today,
    dueDate: today,
    time: '',
    operator: '',
    historicalSession: '',
    historicalReason: '',
  });
  const retained = useRetainedCandidate(
    'transaction-create-input',
    retainedValue,
    JSON.stringify(retainedValue) !== initialInput && !command.receipt,
    !accounts.isError && !accounts.isPending && !types.isError && !!types.data,
    (value) => {
      setAccount(value.account);
      setType(value.type);
      setClientId(value.clientId);
      setAmount(value.amount);
      setDescription(value.description);
      setDate(value.date);
      setDueDate(value.dueDate);
      setTime(value.time);
      setOperator(value.operator);
      setHistoricalSession(value.historicalSession);
      setHistoricalReason(value.historicalReason);
    },
    (value): value is typeof retainedValue => {
      if (!value || typeof value !== 'object') return false;
      const input = value as typeof retainedValue;
      return (
        [
          'account',
          'type',
          'clientId',
          'description',
          'date',
          'dueDate',
          'time',
          'operator',
          'historicalSession',
          'historicalReason',
        ].every((key) => typeof input[key as keyof typeof input] === 'string') &&
        typeof input.amount?.text === 'string' &&
        typeof input.amount?.accepted === 'boolean'
      );
    },
  );
  const clearRetained = retained.clear;
  useEffect(() => {
    if (command.receipt) {
      clearRetained();
      void queries.invalidateQueries();
    }
  }, [command.receipt, clearRetained, queries]);
  const blocked =
    writesPaused ||
    command.blocked ||
    command.receipt !== null ||
    accounts.isError ||
    types.isError ||
    accounts.isPending ||
    types.isPending;
  return (
    <div className="flex flex-col gap-stack-md">
      <ScreenHeader context={`${manager ? 'Gestão' : 'Meu turno'} · ${date}`} />
      {retained.feedback}
      {(accounts.isError || types.isError) && (
        <Notice kind="danger" title="Não foi possível verificar as contas e os tipos permitidos." />
      )}
      <FormField label="Conta">
        <NativeSelect
          value={account}
          disabled={blocked}
          options={[{ value: '', label: 'Escolha…' }, ...accounts.options]}
          onChange={(e) => setAccount(e.target.value)}
        />
      </FormField>
      <FormField label="Tipo de transação">
        <NativeSelect
          value={type}
          disabled={blocked}
          options={[
            { value: '', label: 'Escolha…' },
            ...(types.data?.data.items ?? [])
              .filter((x) => x.active && !x.systemRole && !x.fiadoPaymentKind)
              .map((x) => ({ value: x.id, label: `${x.categoryName} · ${x.name}` })),
          ]}
          onChange={(e) => setType(e.target.value)}
        />
      </FormField>
      {manager && (
        <ChoiceField
          label="Registrado por"
          value={operator || self.data?.data.operatorId || ''}
          onChange={setOperator}
          options={(operators.data?.data.operators ?? []).map((row) => ({
            value: row.id,
            label: row.name,
          }))}
          disabled={blocked || operators.isError}
        />
      )}
      <TextField
        label="Vencimento (AAAA-MM-DD)"
        value={dueDate}
        onChange={setDueDate}
        disabled={blocked}
      />
      <TextField
        label="Hora da transação (HH:mm:ss)"
        value={time}
        onChange={setTime}
        disabled={blocked}
      />
      <FormField label="Cliente">
        <NativeSelect
          value={clientId}
          disabled={blocked || clients.isError}
          options={[
            { value: '', label: 'Sem cliente selecionado' },
            ...(clients.data?.data.clients ?? []).map((x) => ({ value: x.id, label: x.name })),
            // Confirmed by the server even if the list could not be read again.
            ...(newClient && !clients.data?.data.clients.some((x) => x.id === newClient.id)
              ? [{ value: newClient.id, label: newClient.name }]
              : []),
          ]}
          onChange={(e) => setClientId(e.target.value)}
        />
      </FormField>
      <NewClientForTransaction
        clients={clients.data?.data.clients ?? []}
        disabled={blocked || !clients.data}
        onCreated={(row) => {
          setNewClient(row);
          setClientId(row.id);
        }}
      />
      <FormField label="Data (AAAA-MM-DD)">
        <Input
          value={date}
          disabled={blocked || !manager}
          onChange={(e) => {
            setDate(e.target.value);
            setHistoricalSession('');
            setHistoricalPage(1);
          }}
        />
      </FormField>
      {date !== today && !manager && (
        <Notice
          kind="warning"
          title="Este formulário foi guardado em outro dia. Confira os valores para o dia atual."
        >
          <Button variant="secondary" onClick={() => setDate(today)}>
            Usar o dia atual da filial
          </Button>
        </Notice>
      )}
      {historical && manager && (
        <section className="flex flex-col gap-stack-sm">
          <Notice
            kind="info"
            title="A correção histórica exige um turno existente e um motivo. Nenhum turno anterior será aberto."
          />
          {past.isError && (
            <Notice
              kind="warning"
              title="Não foi possível verificar os turnos desta data."
              messages={past.error.errorMessages}
              actions={
                <Button variant="secondary" onClick={() => void past.refetch()}>
                  Verificar turnos anteriores
                </Button>
              }
            />
          )}
          <ChoiceField
            label="Turno anterior que recebe a correção"
            value={historicalSession}
            onChange={setHistoricalSession}
            disabled={blocked || past.isError || past.isFetching}
            options={(past.data?.data.items ?? []).map((row) => ({
              value: row.id,
              label: `${row.accountName} · ${row.custody.custodianOperatorName ?? row.recordedByUserName ?? 'responsável não informado'} · ${row.id.slice(0, 8)}`,
            }))}
          />
          <TextField
            label="Motivo da correção histórica"
            value={historicalReason}
            onChange={setHistoricalReason}
            disabled={blocked}
          />
          <div className="flex gap-inline-md">
            <Button
              variant="secondary"
              disabled={past.isFetching || !past.data?.data.hasPrevious}
              onClick={() => setHistoricalPage(historicalPage - 1)}
            >
              Página anterior de turnos
            </Button>
            <Button
              variant="secondary"
              disabled={past.isFetching || !past.data?.data.hasNext}
              onClick={() => setHistoricalPage(historicalPage + 1)}
            >
              Próxima página de turnos
            </Button>
          </div>
        </section>
      )}
      <MoneyExpression label="Valor" value={amount} onChange={setAmount} disabled={blocked} />
      {cashboxId && !historical && active.isError && (
        <Notice
          kind="warning"
          title="Não foi possível verificar o turno do caixa."
          messages={active.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void active.refetch()}>
              Verificar turno
            </Button>
          }
        />
      )}
      {cashboxId &&
        !historical &&
        !session &&
        !active.isError &&
        !active.isFetching &&
        active.data && (
          <OpeningAcknowledgment
            key={cashboxId}
            accountId={cashboxId}
            disabled={blocked}
            prepare={(acknowledgment) => setOpening({ account, acknowledgment })}
          />
        )}
      <FormField label="Descrição">
        <Textarea
          value={description}
          maxLength={1000}
          onChange={(e) => setDescription(e.target.value)}
          disabled={blocked}
        />
      </FormField>
      {preview.isError && (
        <Notice
          kind="warning"
          title="Prévia indisponível. A operação será validada ao salvar."
          messages={
            'errorMessages' in preview.error ? (preview.error.errorMessages as string[]) : []
          }
        />
      )}
      {preview.data && !preview.isFetching && (
        <section>
          <h2 className="type-section-title">Prévia do servidor</h2>
          <p>
            {preview.data.impact.receivableImpact.rowAppearsInOpenReceivables
              ? 'Gera valor a receber.'
              : 'Não acrescenta valor à lista de recebíveis.'}
          </p>
          {preview.data.warnings.map((message, index) => (
            <p key={index}>{message}</p>
          ))}
        </section>
      )}
      {command.feedback}
      {command.receipt && (
        <div className="flex flex-wrap gap-inline-md">
          <ButtonLink variant="text" href={`${base}/transacoes/${command.receipt.id}` as never}>
            Abrir transação confirmada
          </ButtonLink>
          <Button
            variant="secondary"
            disabled={command.blocked || writesPaused || active.isFetching || active.isError}
            onClick={() => {
              if (!command.newIntent()) return;
              setAmount({ text: '', accepted: false });
              setDescription('');
              setOpening(null);
              retained.clear();
            }}
          >
            Registrar outra transação
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-inline-md">
        <Button
          variant="secondary"
          disabled={
            blocked ||
            !body ||
            (!!cashboxId &&
              !historical &&
              (active.isError ||
                active.isFetching ||
                !active.data ||
                (!session && opening?.account !== account)))
          }
          onClick={() => {
            if (body) void command.run({ ...body, saveAsDraft: true });
          }}
        >
          Salvar rascunho
        </Button>
        <Button
          variant="primary"
          disabled={
            blocked ||
            !body ||
            (!!cashboxId &&
              !historical &&
              (active.isError ||
                active.isFetching ||
                !active.data ||
                (!session && opening?.account !== account)))
          }
          onClick={() => {
            if (body) void command.run({ ...body, saveAsDraft: false });
          }}
        >
          Registrar transação
        </Button>
      </div>
    </div>
  );
}

export function TransactionDetail({ id, today }: { id: string; today: string }) {
  const client = useScopedApiClient();
  const transaction = useGetTransactionTransactionId(id, { request: { client } });
  if (transaction.isError && !transaction.data)
    return (
      <Notice
        kind="danger"
        title="Não foi possível ler esta transação."
        messages={transaction.error.errorMessages}
        actions={
          <Button variant="secondary" onClick={() => void transaction.refetch()}>
            Tentar novamente
          </Button>
        }
      />
    );
  return transaction.data ? (
    <>
      <TransactionEditor
        key={id}
        value={transaction.data.data}
        today={today}
        fresh={!transaction.isError && !transaction.isFetching}
      />
      <ReceivableDetail
        transactionId={id}
        today={today}
        enabled={
          transaction.data.data.status === 'Active' &&
          !!transaction.data.data.classification &&
          transaction.data.data.classification.settlementInstrument !== 'None'
        }
      />
      {transaction.isError && (
        <Notice
          kind="warning"
          title="A transação não pôde ser atualizada. O comprovante anterior permanece disponível."
          messages={transaction.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void transaction.refetch()}>
              Atualizar transação
            </Button>
          }
        />
      )}
    </>
  ) : (
    <LoadingRegion
      loading
      label="Carregando transação…"
      skeleton={
        <div className="flex flex-col gap-stack-md">
          <Skeleton className="h-size-touch-target-comfortable w-full" />
          <Skeleton className="h-size-control-height w-full" />
        </div>
      }
    />
  );
}

function TransactionEditor({
  value,
  fresh,
  today,
}: {
  value: ResponseTransactionJson;
  fresh: boolean;
  today: string;
}) {
  const queries = useQueryClient();
  const { snapshot, writesPaused } = useSession();
  const base = `/f/${snapshot.branch!.id}`;
  const client = useScopedApiClient();
  const manager = snapshot.branch?.role !== 'Member';
  const self = useGetOperatorSelfContext({ request: { client } });
  const settings = useGetSetting({ request: { client } });
  const clients = useGetClient({ request: { client } });
  const canEdit =
    manager ||
    (!self.isError &&
      !self.isFetching &&
      self.data?.data.operatorId === value.recordedByOperatorId &&
      !!self.data?.data.availableAccounts.some(
        (account) => account.accountId === value.accountId,
      ) &&
      value.date.slice(0, 10) === today);

  const [description, setDescription] = useState(value.description ?? '');
  const [dueDate, setDueDate] = useState(value.dueDate.slice(0, 10));
  const [reason, setReason] = useState('');
  const [cancelConfirmed, setCancelConfirmed] = useState<string | null>(null);
  const [clientId, setClientId] = useState(value.clientId ?? '');
  const [time, setTime] = useState(value.transactionTime ?? '');
  const [editVersion, setEditVersion] = useState(value.version);
  const edit = useSingleDispatch();
  const command = useSingleDispatch();
  const [decisionReceipt, setDecisionReceipt] = useState<ResponseTransactionJson | null>(null);
  async function decide(kind: 'finalize' | 'cancel') {
    const result = await command.run((options) =>
      kind === 'finalize'
        ? postTransactionTransactionIdFinalize(
            value.id,
            { 'If-Match': toIfMatch(value.version) },
            options,
          )
        : postTransactionTransactionIdCancel(
            value.id,
            { cancellationReason: reason },
            { 'If-Match': toIfMatch(value.version) },
            options,
          ),
    );
    if (result) {
      setDecisionReceipt(result.data);
      await queries.invalidateQueries();
    }
  }
  const protectedRow =
    !!value.generationKind ||
    !!value.goLiveOpeningId ||
    value.status === 'Cancelled' ||
    !canEdit ||
    !settings.data ||
    settings.isError ||
    settings.isFetching ||
    value.date.slice(0, 10) <= settings.data.data.lockDate.slice(0, 10);
  const blocked =
    !fresh ||
    writesPaused ||
    edit.blocked ||
    command.blocked ||
    (decisionReceipt !== null && decisionReceipt.version !== value.version);
  const editCandidate = { description, dueDate, clientId, time, reason };
  const [editBaseline, setEditBaseline] = useState(JSON.stringify(editCandidate));
  const retained = useRetainedCandidate(
    `transaction-edit:${value.id}`,
    editCandidate,
    JSON.stringify(editCandidate) !== editBaseline,
    fresh && !protectedRow,
    (input) => {
      setDescription(input.description);
      setDueDate(input.dueDate);
      setClientId(input.clientId);
      setTime(input.time);
      setReason(input.reason);
    },
    (candidate): candidate is typeof editCandidate =>
      !!candidate &&
      typeof candidate === 'object' &&
      ['description', 'dueDate', 'clientId', 'time', 'reason'].every(
        (key) => typeof (candidate as Record<string, unknown>)[key] === 'string',
      ),
  );
  const previewBody: RequestUpdateTransactionJson = {
    description,
    dueDate,
    clientId: clientId || null,
    transactionTime: time || null,
  };
  const [previewRequested, setPreviewRequested] = useState<string | null>(null);
  const previewSignature = JSON.stringify(previewBody);
  const preview = useQuery({
    queryKey: ['transaction-edit-preview', value.id, previewSignature],
    enabled: manager && previewRequested === previewSignature,
    queryFn: async ({ signal }) =>
      (
        await postTransactionTransactionIdEditPreview(value.id, previewBody, undefined, {
          client,
          signal,
        })
      ).data,
    retry: false,
  });
  return (
    <div className="flex flex-col gap-stack-md">
      <ScreenHeader
        context={`${formatSignedBrlWire(value.direction === 'Out' ? -value.value : value.value)} · ${value.date.slice(0, 10)}`}
        status={
          <span className="inline-flex flex-wrap items-center gap-inline-xs">
            <StatusBadge domain="transaction-status" value={value.status} />
            {value.generationKind ? <GeneratedMarker /> : null}
          </span>
        }
      />
      <DetailList
        rows={[
          {
            label: 'Valor',
            value: formatSignedBrlWire(value.direction === 'Out' ? -value.value : value.value),
          },
          {
            label: 'Classificação',
            value: value.classification
              ? financialClassLabels[value.classification.financialClass]
              : 'Classificação indisponível',
          },
          { label: 'Registrada em', value: value.createdAt },
          ...(value.updatedAt ? [{ label: 'Atualizada em', value: value.updatedAt }] : []),
        ]}
      />
      {value.generatedFromTransactionId && (
        <ButtonLink
          variant="text"
          href={`${base}/transacoes/${value.generatedFromTransactionId}` as never}
        >
          Abrir operação de origem
        </ButtonLink>
      )}
      {value.originTransactionId && (
        <ButtonLink
          variant="text"
          href={`${base}/transacoes/cheque-pre-datado/${value.originTransactionId}` as never}
        >
          Abrir plano completo
        </ButtonLink>
      )}
      {retained.feedback}
      {(edit.failure?.kind === 'conflict' || edit.uncertain) && (
        <Notice kind="warning" title="Recarregar e conferir a correção">
          <p>
            Servidor: {value.description ?? 'sem descrição'} · {value.dueDate.slice(0, 10)}
          </p>
          <p>
            Seus valores: {description || 'sem descrição'} · {dueDate}
          </p>
          <Button
            variant="secondary"
            disabled={!fresh || writesPaused}
            onClick={() =>
              void edit.reconcile(async () => {
                const current = await getTransactionTransactionId(value.id, { client });
                setEditVersion(current.data.version);
                await queries.invalidateQueries();
                return true;
              })
            }
          >
            Conferi os valores atuais; preparar novo salvamento
          </Button>
        </Notice>
      )}
      {protectedRow && (
        <Notice kind="info" title="Esta movimentação é protegida. Consulte a operação de origem." />
      )}
      <FormField label="Descrição">
        <Textarea
          value={description}
          maxLength={1000}
          disabled={blocked || protectedRow}
          onChange={(e) => setDescription(e.target.value)}
        />
      </FormField>
      <FormField label="Vencimento (AAAA-MM-DD)">
        <Input
          value={dueDate}
          disabled={blocked || protectedRow}
          onChange={(e) => setDueDate(e.target.value)}
        />
      </FormField>
      <ChoiceField
        label="Cliente da transação"
        value={clientId}
        onChange={setClientId}
        options={(clients.data?.data.clients ?? []).map((row) => ({
          value: row.id,
          label: row.name,
        }))}
        disabled={blocked || protectedRow || clients.isError}
      />
      <TextField
        label="Hora da transação (HH:mm:ss)"
        value={time}
        onChange={setTime}
        disabled={blocked || protectedRow}
      />
      {manager && (
        <>
          <Button
            variant="secondary"
            disabled={blocked || protectedRow}
            onClick={() => setPreviewRequested(previewSignature)}
          >
            Ver impacto da correção
          </Button>
          {preview.isError && previewRequested === previewSignature && (
            <Notice
              kind="warning"
              title="Prévia da correção indisponível."
              messages={
                'errorMessages' in preview.error ? (preview.error.errorMessages as string[]) : []
              }
            />
          )}
          {preview.data && previewRequested === previewSignature && (
            <section>
              <p>
                {preview.data.impact.receivableImpact.rowDisappearsFromOpenReceivables
                  ? 'O recebível deixa a lista em aberto.'
                  : 'Consulte o recebível para conferir seu estado atual.'}
              </p>
              {preview.data.warnings.map((message, index) => (
                <p key={index}>{message}</p>
              ))}
            </section>
          )}
        </>
      )}
      {edit.feedback}
      {command.feedback}
      {decisionReceipt && (
        <Notice
          kind="success"
          title={`Situação confirmada: ${transactionStatusLabels[decisionReceipt.status]}`}
        >
          {decisionReceipt.id} · {formatSignedBrlWire(decisionReceipt.value)}
        </Notice>
      )}
      {command.uncertain && (
        <Button
          variant="secondary"
          disabled={!fresh || writesPaused}
          onClick={() =>
            void command.reconcile(async () => {
              const current = await getTransactionTransactionId(value.id, { client });
              setDecisionReceipt(current.data);
              setCancelConfirmed(null);
              await queries.invalidateQueries();
              return true;
            })
          }
        >
          Conferir a situação atual sem repetir o comando
        </Button>
      )}
      <div className="flex flex-wrap gap-inline-md">
        <Button
          variant="primary"
          disabled={blocked || protectedRow}
          onClick={async () => {
            const body: RequestUpdateTransactionJson = {
              description,
              dueDate,
              clientId: clientId || null,
              transactionTime: time || null,
            };
            const saved = await edit.run((options) =>
              putTransactionTransactionId(
                value.id,
                body,
                { 'If-Match': toIfMatch(editVersion) },
                options,
              ),
            );
            if (saved) {
              setEditVersion(saved.data.version);
              setEditBaseline(JSON.stringify(editCandidate));
              retained.clear();
              await queries.invalidateQueries();
            }
          }}
        >
          Salvar correção
        </Button>
        <Button
          variant="secondary"
          disabled={
            blocked || protectedRow || value.status !== 'Draft' || !!value.originTransactionId
          }
          onClick={async () => {
            await decide('finalize');
          }}
        >
          Finalizar transação
        </Button>
      </div>
      <FormField label="Motivo do cancelamento">
        <Textarea
          value={reason}
          maxLength={1000}
          disabled={blocked || protectedRow}
          onChange={(e) => setReason(e.target.value)}
        />
      </FormField>
      <div>
        <Button
          variant="danger"
          disabled={
            blocked ||
            protectedRow ||
            !reason.trim() ||
            (!!value.originTransactionId &&
              cancelConfirmed !== JSON.stringify([value.id, value.version, reason]))
          }
          onClick={async () => {
            await decide('cancel');
          }}
        >
          Cancelar transação
        </Button>
      </div>
      {value.originTransactionId && (
        <label>
          <input
            type="checkbox"
            checked={cancelConfirmed === JSON.stringify([value.id, value.version, reason])}
            disabled={blocked || protectedRow || !reason.trim()}
            onChange={(event) =>
              setCancelConfirmed(
                event.target.checked ? JSON.stringify([value.id, value.version, reason]) : null,
              )
            }
          />
          Confirmo cancelar apenas esta parcela. As demais parcelas permanecem como estão.
        </label>
      )}
    </div>
  );
}
