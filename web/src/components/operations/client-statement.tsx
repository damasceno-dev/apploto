'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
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
  formatDate,
  parseCalendarDate,
  evaluateMoneyExpression,
  wireFromCents,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterBar } from '@/components/ui/filter-bar';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/ui/pagination';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { FormField, formMeasure } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { SummaryStrip, SummaryStripItem } from '@/components/ui/summary-strip';
import { Table, TableBody, TableHead, TableRegion, Td, Th, Tr } from '@/components/ui/table';
import { useCompact } from '@/components/ui/use-media-query';
import { cn } from '@/lib/cn';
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
        actions={
          <Button variant="secondary" onClick={() => void clients.refetch()}>
            Tentar novamente
          </Button>
        }
      />
    );
  if (!clients.data)
    return (
      <LoadingRegion
        loading
        label="Carregando clientes…"
        skeleton={
          <div className="flex flex-col gap-stack-xs">
            <Skeleton className="h-size-control-height w-full" />
            <Skeleton className="h-size-control-height w-full" />
          </div>
        }
      />
    );
  return (
    <div className="flex flex-col gap-stack-md">
      <ScreenHeader context={`${clients.data.data.clients.length} clientes cadastrados`} />
      <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
        {clients.data.data.clients.map((row) => (
          <li key={row.id} className="py-2">
            <ButtonLink
              variant="text"
              href={`/f/${snapshot.branch!.id}/clientes/${row.id}/extrato` as never}
            >
              {row.name} · Extrato de fiado
            </ButtonLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ClientStatement({ id }: { id: string }) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const compact = useCompact();
  const initialSearch = useSearchParams();
  const base = `/f/${snapshot.branch!.id}`;
  const [page, setPage] = useState(Math.max(1, Number(initialSearch.get('pagina')) || 1));
  const [dateFrom, setDateFrom] = useState(initialSearch.get('de') ?? '');
  const [dateTo, setDateTo] = useState(initialSearch.get('ate') ?? '');
  const [draftFrom, setDraftFrom] = useState(dateFrom);
  const [draftTo, setDraftTo] = useState(dateTo);

  function retain(next: { de?: string; ate?: string; pagina?: number }) {
    const de = next.de ?? dateFrom;
    const ate = next.ate ?? dateTo;
    const pagina = next.pagina ?? page;
    const params = new URLSearchParams();
    if (de) params.set('de', de);
    if (ate) params.set('ate', ate);
    if (pagina > 1) params.set('pagina', String(pagina));
    const url = `${base}/clientes/${id}/extrato${params.size ? `?${params}` : ''}`;
    window.history.replaceState(window.history.state, '', url);
  }

  const statement = useGetClientClientIdFiadoStatement(
    id,
    {
      DateFrom: dateFrom || undefined,
      DateTo: dateTo || undefined,
      Page: page,
      PageSize: 25,
    },
    { request: { client } },
  );

  // Permission refusal (403) must hide any previously cached balances or movements immediately.
  if (statement.isError && statement.error.status === 403) {
    return (
      <Notice
        kind="danger"
        title="Não foi possível consultar este extrato com seu acesso atual."
        messages={statement.error.errorMessages}
        actions={
          <Button variant="secondary" onClick={() => void statement.refetch()}>
            Verificar acesso ao extrato
          </Button>
        }
      />
    );
  }

  const value = statement.data?.data;
  const formatDay = (raw: string) => {
    const parsed = parseCalendarDate(raw.slice(0, 10));
    return parsed ? formatDate(parsed) : raw.slice(0, 10);
  };
  const oldestUnpaidText = value?.oldestUnpaidDate
    ? formatDay(value.oldestUnpaidDate)
    : 'Nenhuma venda em aberto';
  const activeCount = [!!dateFrom, !!dateTo].filter(Boolean).length;
  const dirty = draftFrom !== dateFrom || draftTo !== dateTo;
  const periodScope =
    !dateFrom && !dateTo
      ? 'todo o período (padrão)'
      : `${dateFrom || 'início'} a ${dateTo || 'hoje'}`;

  const clearPeriod = () => {
    setDraftFrom('');
    setDraftTo('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
    retain({ de: '', ate: '', pagina: 1 });
  };

  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          value
            ? `${value.clientName} · ${presentFiadoBalanceWire(value.outstandingTotal).text} · ${periodScope}`
            : `Período: ${periodScope}`
        }
        actions={
          <ButtonLink variant="primary" href={`${base}/clientes/${id}/receber` as never}>
            Receber pagamento
          </ButtonLink>
        }
      />
      {value && (
        <SummaryStrip label="Saldo do cliente">
          <SummaryStripItem
            label="Saldo atual"
            value={presentFiadoBalanceWire(value.outstandingTotal).text}
          />
          <SummaryStripItem label="Venda mais antiga em aberto" value={oldestUnpaidText} />
          <SummaryStripItem
            label="Saldo inicial"
            value={presentFiadoBalanceWire(value.openingBalance).text}
          />
          <SummaryStripItem
            label="Saldo final"
            value={presentFiadoBalanceWire(value.closingBalance).text}
          />
        </SummaryStrip>
      )}
      <FilterBar
        label="Filtros do extrato"
        scopeTestId="statement-scope"
        scopeSummary={`Período: ${periodScope}`}
        activeCount={activeCount}
        dirty={dirty}
        applying={statement.isFetching}
        resultsAnnouncement={value ? `${value.totalCount} lançamentos no extrato` : undefined}
        onApply={() => {
          setDateFrom(draftFrom);
          setDateTo(draftTo);
          setPage(1);
          retain({ de: draftFrom, ate: draftTo, pagina: 1 });
        }}
        onClear={activeCount > 0 ? clearPeriod : undefined}
        fields={
          <div className="grid grid-cols-1 gap-stack-sm gap-inline-md medium:grid-cols-2">
            <FormField label="De (AAAA-MM-DD)">
              <Input
                value={draftFrom}
                placeholder="AAAA-MM-DD"
                onChange={(e) => setDraftFrom(e.target.value)}
              />
            </FormField>
            <FormField label="Até (AAAA-MM-DD)">
              <Input
                value={draftTo}
                placeholder="AAAA-MM-DD"
                onChange={(e) => setDraftTo(e.target.value)}
              />
            </FormField>
          </div>
        }
      />
      {statement.isError ? (
        <Notice
          kind="danger"
          title="Não foi possível consultar este extrato com seu acesso atual."
          messages={statement.error.errorMessages}
          actions={
            <div className="flex flex-wrap gap-inline-sm">
              <Button variant="secondary" onClick={() => void statement.refetch()}>
                Verificar acesso ao extrato
              </Button>
              {activeCount > 0 && (
                <Button variant="text" onClick={clearPeriod}>
                  Limpar filtros
                </Button>
              )}
            </div>
          }
        />
      ) : !value ? (
        <LoadingRegion
          loading
          label="Carregando extrato…"
          skeleton={
            <div className="flex flex-col gap-stack-md">
              <Skeleton className="h-size-touch-target-comfortable w-full" />
              <Skeleton className="h-size-control-height w-full" />
            </div>
          }
        />
      ) : value.items.length === 0 ? (
        <EmptyState
          kind="no-matches"
          statement="Nenhum lançamento neste período."
          explanation="Ajuste ou limpe o período para consultar outros movimentos."
          primaryAction={
            activeCount > 0 ? (
              <Button variant="secondary" onClick={clearPeriod}>
                Limpar filtros
              </Button>
            ) : undefined
          }
        />
      ) : !compact ? (
        <TableRegion
          caption={`Movimentos de fiado (${value.totalCount})`}
          scrollLabel="Tabela de movimentos do extrato, role horizontalmente"
          updating={statement.isFetching}
        >
          <Table caption={`Movimentos de fiado (${value.totalCount})`}>
            <TableHead>
              <tr>
                <Th sticky="start">Data</Th>
                <Th>Conta fiado</Th>
                <Th>Tipo</Th>
                <Th>Descrição</Th>
                <Th>Direção</Th>
                <Th align="end">Valor</Th>
                <Th align="end">Saldo após</Th>
                <Th align="end" action>
                  Ação
                </Th>
              </tr>
            </TableHead>
            <TableBody>
              {value.items.map((row) => (
                <Tr key={row.transactionId}>
                  <Td sticky="start" className="tabular-nums">
                    {formatDay(row.date)}
                  </Td>
                  <Td>{row.accountName}</Td>
                  <Td>{row.transactionTypeName}</Td>
                  <Td>{row.description || '—'}</Td>
                  <Td>{row.direction === 'In' ? 'Entrada' : 'Saída'}</Td>
                  <Td align="end">
                    {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
                  </Td>
                  <Td align="end">{presentFiadoBalanceWire(row.runningBalance).text}</Td>
                  <Td align="end" action>
                    <ButtonLink
                      id={`statement-tx-${row.transactionId}`}
                      variant="text"
                      href={`${base}/transacoes/${row.transactionId}` as never}
                    >
                      Abrir
                    </ButtonLink>
                  </Td>
                </Tr>
              ))}
            </TableBody>
          </Table>
        </TableRegion>
      ) : (
        <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
          {value.items.map((row) => (
            <li
              key={row.transactionId}
              className="flex flex-wrap items-center justify-between gap-inline-md py-3"
            >
              <div className="flex flex-col gap-stack-xs">
                <ButtonLink
                  id={`statement-tx-${row.transactionId}`}
                  variant="text"
                  href={`${base}/transacoes/${row.transactionId}` as never}
                >
                  {formatDay(row.date)} · {row.transactionTypeName} ·{' '}
                  {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
                </ButtonLink>
                <p className="type-helper text-text-secondary">
                  {row.accountName} · {row.direction === 'In' ? 'Entrada' : 'Saída'}
                  {row.description ? ` · ${row.description}` : ''}
                </p>
              </div>
              <p className="type-helper text-text-secondary">
                Saldo após o lançamento: {presentFiadoBalanceWire(row.runningBalance).text}
              </p>
            </li>
          ))}
        </ul>
      )}
      {value && (
        <Pagination
          envelope={value}
          listName="extrato de fiado"
          updating={statement.isFetching}
          onPageChange={(nextPage) => {
            setPage(nextPage);
            retain({ pagina: nextPage });
          }}
        />
      )}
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
    <div className={cn('flex flex-col gap-stack-md', formMeasure)}>
      <ScreenHeader
        context={
          safe
            ? `Transferência para cofre · ${today}`
            : `${access.data?.data.clientName ?? 'Recebimento de fiado'} · ${today}`
        }
      />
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
        <div className="flex flex-wrap gap-inline-md">
          <ButtonLink
            variant="text"
            href={`/f/${snapshot.branch!.id}/transacoes/${operation.receipt.id}` as never}
          >
            Abrir operação confirmada
          </ButtonLink>
          <Button
            variant="secondary"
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
        </div>
      )}
      <div>
        <Button
          variant="primary"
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
    </div>
  );
}
