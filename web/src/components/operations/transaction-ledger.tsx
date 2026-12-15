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
  transactionStatusLabels,
  financialClassLabels,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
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
  const [date, setDate] = useState(initial.get('de') || initial.get('data') || today);
  const [until, setUntil] = useState(initial.get('ate') || initial.get('data') || today);
  const [size, setSize] = useState(
    [20, 50, 100].includes(Number(initial.get('tamanho'))) ? Number(initial.get('tamanho')) : 20,
  );
  const [operator, setOperator] = useState(initial.get('operador') ?? '');
  const [clientFilter, setClientFilter] = useState(initial.get('cliente') ?? '');
  const [status, setStatus] = useState(initial.get('status') ?? '');
  const [mine, setMine] = useState(
    initial.get('mine') ? initial.get('mine') === 'true' : mode === 'shift',
  );
  const [page, setPage] = useState(Math.max(1, Number(initial.get('pagina')) || 1));
  const [account, setAccount] = useState(initial.get('conta') ?? '');
  const [type, setType] = useState(initial.get('tipo') ?? '');
  const accounts = useOperationalAccounts();
  const types = useGetTransactionType({ request: { client } });
  const operators = useGetOperator({
    query: { enabled: snapshot.branch?.role !== 'Member' },
    request: { client },
  });
  const clients = useGetClient({ request: { client } });
  const params = {
    DateFrom: date,
    DateTo: until,
    OperatorId: snapshot.branch?.role !== 'Member' ? operator || undefined : undefined,
    ClientId: clientFilter || undefined,
    Status: ['Draft', 'Active', 'Cancelled'].includes(status)
      ? (status as TransactionStatus)
      : undefined,
    Mine: mine,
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
  return (
    <div className="flex flex-col gap-stack-md">
      <div className="grid medium:grid-cols-2 gap-stack-md">
        <FormField label="De (AAAA-MM-DD)">
          <Input
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setPage(1);
              retain({ date: e.target.value });
            }}
          />
        </FormField>
        <FormField label="Situação">
          <NativeSelect
            value={status}
            options={[
              { value: '', label: 'Todas' },
              ...Object.entries(transactionStatusLabels).map(([value, label]) => ({
                value,
                label,
              })),
            ]}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
              retain({ status: e.target.value });
            }}
          />
        </FormField>
        <FormField label="Conta">
          <NativeSelect
            value={account}
            options={[{ value: '', label: 'Todas as contas permitidas' }, ...accounts.options]}
            onChange={(e) => {
              setAccount(e.target.value);
              setPage(1);
              retain({ account: e.target.value });
            }}
          />
        </FormField>
        <FormField label="Tipo">
          <NativeSelect
            value={type}
            options={[
              { value: '', label: 'Todos os tipos' },
              ...(types.data?.data.items ?? []).map((x) => ({ value: x.id, label: x.name })),
            ]}
            onChange={(e) => {
              setType(e.target.value);
              setPage(1);
              retain({ type: e.target.value });
            }}
          />
        </FormField>
      </div>
      <TextField
        label="Até (AAAA-MM-DD)"
        value={until}
        onChange={(value) => {
          setUntil(value);
          setPage(1);
          retain({ until: value });
        }}
      />
      <ChoiceField
        label="Tamanho da página"
        value={String(size)}
        options={[20, 50, 100].map((value) => ({
          value: String(value),
          label: `${value} transações`,
        }))}
        onChange={(value) => {
          setSize(Number(value));
          setPage(1);
          retain({ size: Number(value) });
        }}
      />
      {snapshot.branch?.role !== 'Member' && (
        <ChoiceField
          label="Operador"
          value={operator}
          options={(operators.data?.data.operators ?? []).map((row) => ({
            value: row.id,
            label: row.name,
          }))}
          onChange={(value) => {
            setOperator(value);
            setPage(1);
            retain({ operator: value });
          }}
        />
      )}
      <ChoiceField
        label="Cliente"
        value={clientFilter}
        options={(clients.data?.data.clients ?? []).map((row) => ({
          value: row.id,
          label: row.name,
        }))}
        onChange={(value) => {
          setClientFilter(value);
          setPage(1);
          retain({ client: value });
        }}
      />
      <label>
        <input
          type="checkbox"
          checked={mine}
          onChange={(e) => {
            setMine(e.target.checked);
            setPage(1);
            retain({ mine: e.target.checked });
          }}
        />
        Somente minhas transações
      </label>
      <ButtonLink href={`${base}/transacoes/cheque-pre-datado/novo` as never}>
        Novo cheque pré-datado
      </ButtonLink>
      <ButtonLink href={`${base}/transacoes/deposito-cofre` as never}>Depósito Dinheiro</ButtonLink>
      <ButtonLink href={`${base}/transacoes/nova${account ? `?conta=${account}` : ''}` as never}>
        Nova transação
      </ButtonLink>
      {rows.isError ? (
        <Notice
          kind="danger"
          title="Não foi possível ler as transações."
          messages={rows.error.errorMessages}
          actions={<Button onClick={() => void rows.refetch()}>Tentar novamente</Button>}
        />
      ) : !rows.data || rows.isFetching ? (
        <p role="status">Carregando transações…</p>
      ) : (
        <>
          <p>
            {rows.data.data.totalCount} transações · página {rows.data.data.page} de{' '}
            {rows.data.data.totalPages || 1}
          </p>
          {rows.data.data.items.length === 0 && <p>Nenhuma transação corresponde aos filtros.</p>}
          <ul className="flex flex-col gap-stack-sm">
            {rows.data.data.items.map((row) => (
              <li key={row.id} className="rounded-panel border border-border-default p-4">
                <ButtonLink
                  id={`transaction-${row.id}`}
                  href={
                    `${base}/transacoes/${row.status === 'Draft' && row.originTransactionId ? `cheque-pre-datado/${row.originTransactionId}` : row.id}` as never
                  }
                >
                  {row.transactionTypeName} ·{' '}
                  {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
                </ButtonLink>
                <p>
                  {row.accountName} · {row.date.slice(0, 10)} ·{' '}
                  {transactionStatusLabels[row.status]} {row.generationKind ? '· Automática' : ''}
                </p>
                <p>
                  {row.classification
                    ? financialClassLabels[row.classification.financialClass]
                    : 'Classificação indisponível'}
                </p>
              </li>
            ))}
          </ul>
          <div className="flex gap-inline-md">
            <Button
              disabled={!rows.data.data.hasPrevious}
              onClick={() => {
                setPage(page - 1);
                retain({ page: page - 1 });
              }}
            >
              Página anterior
            </Button>
            <Button
              disabled={!rows.data.data.hasNext}
              onClick={() => {
                setPage(page + 1);
                retain({ page: page + 1 });
              }}
            >
              Próxima página
            </Button>
          </div>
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
          <Button onClick={() => setDate(today)}>Usar o dia atual da filial</Button>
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
                <Button onClick={() => void past.refetch()}>Verificar turnos anteriores</Button>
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
              disabled={past.isFetching || !past.data?.data.hasPrevious}
              onClick={() => setHistoricalPage(historicalPage - 1)}
            >
              Página anterior de turnos
            </Button>
            <Button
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
          actions={<Button onClick={() => void active.refetch()}>Verificar turno</Button>}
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
        <>
          <ButtonLink href={`${base}/transacoes/${command.receipt.id}` as never}>
            Abrir transação confirmada
          </ButtonLink>
          <Button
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
        </>
      )}
      <div className="flex flex-wrap gap-inline-md">
        <Button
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
        actions={<Button onClick={() => void transaction.refetch()}>Tentar novamente</Button>}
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
          actions={<Button onClick={() => void transaction.refetch()}>Atualizar transação</Button>}
        />
      )}
    </>
  ) : (
    <p role="status">Carregando transação…</p>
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
      <p>
        {formatSignedBrlWire(value.direction === 'Out' ? -value.value : value.value)} ·{' '}
        {transactionStatusLabels[value.status]} {value.generationKind ? '· Automática' : ''}
      </p>
      <p>
        Registrada em {value.createdAt}
        {value.updatedAt ? ` · Atualizada em ${value.updatedAt}` : ''}
      </p>
      <p>
        {value.classification
          ? financialClassLabels[value.classification.financialClass]
          : 'Classificação indisponível'}
      </p>
      {value.generatedFromTransactionId && (
        <ButtonLink href={`${base}/transacoes/${value.generatedFromTransactionId}` as never}>
          Abrir operação de origem
        </ButtonLink>
      )}
      {value.originTransactionId && (
        <ButtonLink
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
      <Button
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
        disabled={
          blocked || protectedRow || value.status !== 'Draft' || !!value.originTransactionId
        }
        onClick={async () => {
          await decide('finalize');
        }}
      >
        Finalizar transação
      </Button>
      <FormField label="Motivo do cancelamento">
        <Textarea
          value={reason}
          maxLength={1000}
          disabled={blocked || protectedRow}
          onChange={(e) => setReason(e.target.value)}
        />
      </FormField>
      <Button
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
