'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  postTransactionFiadoPayment,
  postTransactionSafeDeposit,
  type RequestReceiveFiadoPaymentJson,
  type RequestSafeDepositJson,
  type ResponseCreateTransactionJson,
  type RequestSessionOpeningAcknowledgmentJson,
} from '@loto/api';
import {
  useGetClient,
  useGetClientClientIdFiadoStatement,
  useGetTransactionType,
  useGetSession,
  useGetOperator,
  useGetOperatorSelfContext,
} from '@loto/api/queries';
import {
  presentFiadoBalanceWire,
  formatSignedBrlWire,
  evaluateMoneyExpression,
  wireFromCents,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { FormField } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { useOperationalAccounts } from './use-operational-accounts';
import { useFinancialCommand } from './operation-feedback';
import { MoneyExpression, type CountInput } from './money-expression';
import { useRetainedCandidate } from './use-retained-candidate';
import { OpeningAcknowledgment } from './operator-day';

export function ClientStatements() {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const clients = useGetClient({ request: { client } });
  if (clients.isError)
    return (
      <Notice
        kind="danger"
        title="Não foi possível ler os clientes."
        messages={clients.error.errorMessages}
        actions={<Button onClick={() => void clients.refetch()}>Tentar novamente</Button>}
      />
    );
  if (!clients.data) return <p role="status">Carregando clientes…</p>;
  return (
    <ul className="flex flex-col gap-stack-sm">
      {clients.data.data.clients.map((row) => (
        <li key={row.id}>
          <ButtonLink href={`/f/${snapshot.branch!.id}/clientes/${row.id}/extrato` as never}>
            {row.name} · Extrato de fiado
          </ButtonLink>
        </li>
      ))}
    </ul>
  );
}

export function ClientStatement({ id }: { id: string }) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const [page, setPage] = useState(1);
  const statement = useGetClientClientIdFiadoStatement(
    id,
    { Page: page, PageSize: 25 },
    { request: { client } },
  );
  if (statement.isError)
    return (
      <Notice
        kind="danger"
        title="Não foi possível consultar este extrato com seu acesso atual."
        messages={statement.error.errorMessages}
        actions={
          <Button onClick={() => void statement.refetch()}>Verificar acesso ao extrato</Button>
        }
      />
    );
  if (!statement.data || statement.isFetching) return <p role="status">Carregando extrato…</p>;
  const value = statement.data.data;
  return (
    <div className="flex flex-col gap-stack-md">
      <h2 className="type-section-title">{value.clientName}</h2>
      <p>{presentFiadoBalanceWire(value.outstandingTotal).text}</p>
      <p>
        Saldo inicial: {presentFiadoBalanceWire(value.openingBalance).text} · Saldo final:{' '}
        {presentFiadoBalanceWire(value.closingBalance).text}
      </p>
      <ButtonLink href={`/f/${snapshot.branch!.id}/clientes/${id}/receber` as never}>
        Receber pagamento
      </ButtonLink>
      <ul>
        {value.items.map((row) => (
          <li key={row.transactionId}>
            <ButtonLink href={`/f/${snapshot.branch!.id}/transacoes/${row.transactionId}` as never}>
              {row.date.slice(0, 10)} · {row.transactionTypeName} ·{' '}
              {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
            </ButtonLink>
            <p>Saldo após o lançamento: {presentFiadoBalanceWire(row.runningBalance).text}</p>
          </li>
        ))}
      </ul>
      <div className="flex gap-inline-md">
        <Button disabled={!value.hasPrevious} onClick={() => setPage(page - 1)}>
          Página anterior
        </Button>
        <Button disabled={!value.hasNext} onClick={() => setPage(page + 1)}>
          Próxima página
        </Button>
      </div>
    </div>
  );
}

/** Both protected operations preserve their original request and let the API create every leg. */
export function CounterTransfer({
  today,
  clientId,
  safe = false,
}: {
  today: string;
  clientId?: string;
  safe?: boolean;
}) {
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const accounts = useOperationalAccounts();
  const types = useGetTransactionType({ request: { client } });
  const access = useGetClientClientIdFiadoStatement(
    clientId ?? '',
    { PageSize: 1 },
    { query: { enabled: !safe && !!clientId }, request: { client } },
  );
  const self = useGetOperatorSelfContext({ request: { client } });
  const operators = useGetOperator({
    query: { enabled: snapshot.branch?.role !== 'Member' },
    request: { client },
  });
  const [operator, setOperator] = useState('');
  const [account, setAccount] = useState('');
  const [destination, setDestination] = useState('');
  const [method, setMethod] = useState('');
  const [amount, setAmount] = useState<CountInput>({ text: '', accepted: false });
  const [opening, setOpening] = useState<{
    account: string;
    acknowledgment: RequestSessionOpeningAcknowledgmentJson;
  } | null>(null);
  const cashbox = accounts.options.find((x) => x.value === account)?.cashboxId;
  const paymentType = types.data?.data.items.find((x) => x.id === method && !!x.fiadoPaymentKind);
  const needsCashbox = safe || paymentType?.fiadoPaymentKind === 'CountedCash';
  const sessions = useGetSession(
    { AccountId: cashbox ?? '', CustodyState: 'Active', PageSize: 100 },
    { query: { enabled: needsCashbox && !!cashbox }, request: { client } },
  );
  const session =
    !sessions.isError && !sessions.isFetching
      ? sessions.data?.data.items.find((x) => x.date.slice(0, 10) === today)
      : undefined;
  const operation = useFinancialCommand<
    RequestReceiveFiadoPaymentJson | RequestSafeDepositJson,
    ResponseCreateTransactionJson
  >(safe ? 'safe-deposit' : `fiado-payment:${clientId}`, async (body, key, options) => {
    return 'safeAccountId' in body
      ? (await postTransactionSafeDeposit(body, { 'Idempotency-Key': key }, options)).data
      : (await postTransactionFiadoPayment(body, { 'Idempotency-Key': key }, options)).data;
  });
  const candidate = { account, destination, amount, operator };
  const retained = useRetainedCandidate(
    safe ? 'safe-deposit-input' : `fiado-payment-input:${clientId}`,
    candidate,
    (!!account || !!destination || !!amount.text || !!operator) && !operation.receipt,
    !accounts.isPending && !accounts.isError && (safe || (!!access.data && !access.isError)),
    (value) => {
      setAccount(value.account);
      setDestination(value.destination);
      setAmount(value.amount);
      setOperator(value.operator);
    },
    (value): value is typeof candidate => {
      if (!value || typeof value !== 'object') return false;
      const input = value as typeof candidate;
      return (
        typeof input.account === 'string' &&
        typeof input.destination === 'string' &&
        typeof input.operator === 'string' &&
        typeof input.amount?.text === 'string' &&
        typeof input.amount?.accepted === 'boolean'
      );
    },
  );
  const clearRetained = retained.clear;
  useEffect(() => {
    if (operation.receipt) clearRetained();
  }, [operation.receipt, clearRetained]);
  const queries = useQueryClient();
  useEffect(() => {
    if (operation.receipt) void queries.invalidateQueries();
  }, [operation.receipt, queries]);
  const result = evaluateMoneyExpression(amount.text);
  const validAmount = result.status === 'ok' && (!result.expression || amount.accepted);
  const blocked =
    writesPaused ||
    operation.blocked ||
    operation.receipt !== null ||
    accounts.isPending ||
    accounts.isError ||
    (!safe && (access.isError || access.isFetching || !access.data || !paymentType)) ||
    !account ||
    !validAmount ||
    (safe && !destination) ||
    (needsCashbox &&
      (!cashbox ||
        sessions.isError ||
        sessions.isFetching ||
        !sessions.data ||
        (!session && opening?.account !== account)));
  return (
    <div className="flex flex-col gap-stack-md">
      {retained.feedback}
      {snapshot.branch?.role !== 'Member' && (
        <FormField label="Registrado por">
          <NativeSelect
            value={operator || self.data?.data.operatorId || ''}
            options={[
              { value: '', label: 'Escolha…' },
              ...(operators.data?.data.operators ?? []).map((row) => ({
                value: row.id,
                label: row.name,
              })),
            ]}
            onChange={(event) => setOperator(event.target.value)}
          />
        </FormField>
      )}

      {!safe && access.isError && (
        <Notice
          kind="danger"
          title="Seu acesso ao extrato não pôde ser confirmado."
          messages={access.error.errorMessages}
        />
      )}
      {!safe && access.data && (
        <p>
          {access.data.data.clientName} ·{' '}
          {presentFiadoBalanceWire(access.data.data.outstandingTotal).text}
        </p>
      )}
      {accounts.isError && (
        <Notice kind="warning" title="Não foi possível ler as contas permitidas." />
      )}
      <FormField label={safe ? 'Caixa de origem' : 'Conta de fiado'}>
        <NativeSelect
          value={account}
          options={[
            { value: '', label: 'Escolha…' },
            ...accounts.options.filter((x) => x.type === (safe ? 'Terminal' : 'Tab')),
          ]}
          onChange={(e) => setAccount(e.target.value)}
        />
      </FormField>
      {safe ? (
        <FormField label="Cofre de destino">
          <NativeSelect
            value={destination}
            options={[
              { value: '', label: 'Escolha…' },
              ...accounts.options.filter((x) => x.type === 'Safe'),
            ]}
            onChange={(e) => setDestination(e.target.value)}
          />
        </FormField>
      ) : (
        <FormField label="Como o cliente pagou?">
          <NativeSelect
            value={method}
            options={[
              { value: '', label: 'Escolha a forma de pagamento' },
              ...(types.data?.data.items ?? [])
                .filter((x) => x.active && !!x.fiadoPaymentKind)
                .map((x) => ({ value: x.id, label: x.name })),
            ]}
            onChange={(e) => setMethod(e.target.value)}
          />
        </FormField>
      )}
      <MoneyExpression
        label="Valor"
        value={amount}
        onChange={setAmount}
        disabled={operation.blocked}
      />
      {needsCashbox && cashbox && sessions.data && !session && (
        <OpeningAcknowledgment
          key={cashbox}
          accountId={cashbox}
          disabled={operation.blocked || writesPaused}
          prepare={(acknowledgment) => setOpening({ account, acknowledgment })}
        />
      )}
      {needsCashbox && sessions.isError && (
        <Notice
          kind="warning"
          title="Não foi possível verificar o turno do caixa."
          messages={sessions.error.errorMessages}
        />
      )}
      {operation.feedback}
      {operation.receipt && (
        <>
          <ButtonLink
            href={`/f/${snapshot.branch!.id}/transacoes/${operation.receipt.id}` as never}
          >
            Abrir operação confirmada
          </ButtonLink>
          <Button
            disabled={operation.blocked || writesPaused || sessions.isFetching}
            onClick={() => {
              if (!operation.newIntent()) return;
              setAmount({ text: '', accepted: false });
              setMethod('');
              setOpening(null);
              retained.clear();
            }}
          >
            Preparar outra operação
          </Button>
        </>
      )}
      <Button
        disabled={blocked}
        onClick={() => {
          if (result.status !== 'ok') return;
          const common = {
            accountId: account,
            recordedByOperatorId:
              snapshot.branch?.role === 'Member'
                ? undefined
                : operator || self.data?.data.operatorId || null,
            date: today,
            value: wireFromCents(result.cents),
            openingAcknowledgment:
              needsCashbox && !session && opening?.account === account
                ? opening.acknowledgment
                : undefined,
          };
          if (safe) void operation.run({ ...common, safeAccountId: destination });
          else if (clientId && paymentType)
            void operation.run({ ...common, clientId, transactionTypeId: paymentType.id });
        }}
      >
        {safe ? 'Confirmar depósito no cofre' : 'Confirmar recebimento'}
      </Button>
    </div>
  );
}
