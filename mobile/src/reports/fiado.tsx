import { useLocalSearchParams } from 'expo-router';
import {
  getReportFiadoAging,
  getReportFiadoBalance,
  type ResponseFiadoAgingJson,
  type ResponseFiadoBalanceJson,
} from '@loto/api';
import { agingBucketLabels, presentFiadoBalanceWire, type CalendarDate } from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import {
  Badge,
  DateField,
  EmptyState,
  FilterBar,
  FormField,
  Notice,
  Select,
  SummaryStrip,
  Tabs,
  appliedFilters,
  PageScope,
} from '@/ui';
import {
  ALL,
  Explanation,
  ReportPager,
  ReportRow,
  ReportRows,
  ReportState,
  WHOLE_FILTER,
  count,
  fromAll,
  money,
  plural,
  useAccountOptions,
  useApplyFilters,
  useClientOptions,
  useOpenFromReport,
  useReport,
  useStaged,
  withAll,
} from './common';
import {
  agingPath,
  dateOf,
  dayText,
  idParam,
  pageParam,
  pageSizeParam,
  paymentPath,
  statementPath,
  transactionPath,
} from './contracts';

type BalanceTab = 'debt' | 'credit';

/**
 * Fiado balance: who owes and who holds credit, as of a date. Debt and credit are two totals the
 * server returns separately — one client's credit never settles another's debt, so the net is not
 * shown as an amount to collect.
 */
export function FiadoBalanceReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    asOf?: string;
    clientId?: string;
    tab?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const clients = useClientOptions();
  const asOf = params.asOf === undefined ? null : dateOf(params.asOf);
  const invalidDate = params.asOf !== undefined && !asOf;
  const clientId = idParam(params.clientId);
  const tab: BalanceTab = params.tab === 'credit' ? 'credit' : 'debt';
  const [staged, setStaged] = useStaged<{ asOf: CalendarDate | null; clientId: string | null }>(
    `${asOf}|${clientId}`,
    { asOf: asOf ?? today, clientId: clientId === 'invalid' ? null : clientId },
  );
  const valid = !invalidDate && clientId !== 'invalid';
  const read = useReport<ResponseFiadoBalanceJson>(
    'fiado-balance',
    [asOf, clientId],
    async (signal) =>
      (
        await getReportFiadoBalance(
          {
            ...(asOf ? { AsOfDate: asOf } : {}),
            ...(clientId && clientId !== 'invalid' ? { ClientId: clientId } : {}),
          },
          { client, signal },
        )
      ).data,
    valid,
  );
  const selectedClient = clientId && clientId !== 'invalid' ? clientId : null;
  const clientName =
    clients.nameOf(selectedClient) ??
    read.data?.items.find((i) => i.clientId === selectedClient)?.clientName ??
    null;
  return (
    <>
      <FilterBar
        title="Filtros do saldo fiado"
        testID="fiado-filters"
        {...appliedFilters([
          {
            chosen: asOf ? `Posição em ${dayText(asOf)}` : null,
            standard: `posição de hoje (${dayText(read.fresh && read.data ? read.data.asOfDate : today)})`,
          },
          {
            chosen: selectedClient ? (clientName ?? 'Cliente selecionado') : null,
            standard: 'todos os clientes',
          },
        ])}
        dirty={staged.asOf !== (asOf ?? today) || staged.clientId !== selectedClient}
        applying={read.phase === 'updating'}
        onApply={() => {
          if (staged.asOf) apply({ asOf: staged.asOf, clientId: staged.clientId, tab: params.tab });
        }}
        onClear={() => apply({ asOf: null, clientId: null, tab: params.tab })}
        resultAnnouncement={
          read.fresh && read.data
            ? `${plural(read.data.debtorCount, 'cliente com dívida', 'clientes com dívida')}; ${plural(read.data.creditorCount, 'cliente com crédito', 'clientes com crédito')}`
            : undefined
        }
      >
        <FormField label="Posição em" required>
          <DateField
            testID="fiado-as-of"
            value={staged.asOf}
            today={today}
            onValueChange={(value) => setStaged((s) => ({ ...s, asOf: value }))}
          />
        </FormField>
        <FormField label="Cliente" optional>
          <Select
            testID="fiado-client"
            options={withAll(clients.options, 'Todos os clientes')}
            value={staged.clientId ?? ALL}
            onValueChange={(value) => setStaged((s) => ({ ...s, clientId: fromAll(value) }))}
            state={clients.state}
            onRetry={clients.retry}
            missingLabel={clientName ?? 'Cliente fora das opções atuais'}
            searchable
            resultNoun="clientes"
          />
        </FormField>
      </FilterBar>
      {!valid ? (
        <Notice
          kind="danger"
          testID="fiado-invalid"
          title="Filtro inválido. Confira a data e o cliente."
        />
      ) : (
        <ReportState
          read={read}
          testID="fiado"
          loadingLabel="Carregando o saldo fiado…"
          errorTitle="Não foi possível carregar o saldo fiado."
        >
          {(balance) => {
            const rows = balance.items.filter((item) =>
              tab === 'debt' ? item.outstandingTotal > 0 : item.outstandingTotal < 0,
            );
            return (
              <>
                <PageScope testID="fiado-scope" text={`Posição em ${dayText(balance.asOfDate)}`} />
                <SummaryStrip
                  testID="fiado-summary"
                  items={[
                    {
                      label: 'Total em aberto',
                      value: money(balance.totalDebt),
                      caption: plural(balance.debtorCount, 'cliente', 'clientes'),
                      tone: { group: 'fiado-balance', value: 'debt' },
                    },
                    {
                      label: 'Crédito dos clientes',
                      value: money(balance.totalCredit),
                      caption: plural(balance.creditorCount, 'cliente', 'clientes'),
                      tone: { group: 'fiado-balance', value: 'credit' },
                    },
                  ]}
                />
                <Explanation testID="fiado-meaning">
                  O crédito de um cliente não quita a dívida de outro: os dois totais não se
                  compensam.
                </Explanation>
                <Tabs<BalanceTab>
                  testID="fiado-tabs"
                  accessibilityLabel="Dívidas e créditos"
                  value={tab}
                  onValueChange={(next) =>
                    apply({
                      asOf: params.asOf,
                      clientId: params.clientId,
                      tab: next === 'credit' ? 'credit' : null,
                    })
                  }
                  tabs={[
                    { key: 'debt', label: 'Dívidas em aberto', count: balance.debtorCount },
                    { key: 'credit', label: 'Saldo crédito', count: balance.creditorCount },
                  ]}
                />
                {rows.length === 0 ? (
                  <EmptyState
                    kind="all-clear"
                    testID={`fiado-empty-${tab}`}
                    statement={
                      selectedClient
                        ? tab === 'debt'
                          ? 'O cliente escolhido não tem dívida em aberto.'
                          : 'O cliente escolhido não tem crédito.'
                        : tab === 'debt'
                          ? 'Nenhum cliente com dívida em aberto.'
                          : 'Nenhum cliente com crédito.'
                    }
                  />
                ) : (
                  <ReportRows focusId={params.focus} loaded testID="fiado-rows">
                    {rows.map((item) => {
                      const shown = presentFiadoBalanceWire(item.outstandingTotal);
                      return (
                        <ReportRow
                          key={item.clientId}
                          id={item.clientId}
                          testID={`fiado-row-${item.clientId}`}
                          highlight={params.focus === item.clientId}
                          title={item.clientName}
                          lines={[shown.text]}
                          links={[
                            {
                              label: 'Ver extrato',
                              accessibilityLabel: `Ver extrato de ${item.clientName}, ${shown.text}`,
                              testID: `fiado-statement-${item.clientId}`,
                              onPress: () =>
                                open(
                                  statementPath(item.clientId, balance.asOfDate.slice(0, 10)),
                                  item.clientId,
                                ),
                            },
                            {
                              label: 'Ver por idade',
                              accessibilityLabel: `Ver fiado por idade de ${item.clientName}`,
                              testID: `fiado-aging-${item.clientId}`,
                              onPress: () =>
                                open(
                                  agingPath(balance.asOfDate.slice(0, 10), item.clientId),
                                  item.clientId,
                                ),
                            },
                            ...(tab === 'debt'
                              ? [
                                  {
                                    label: 'Receber pagamento',
                                    accessibilityLabel: `Receber pagamento de ${item.clientName}`,
                                    testID: `fiado-pay-${item.clientId}`,
                                    onPress: () => open(paymentPath(item.clientId), item.clientId),
                                  },
                                ]
                              : []),
                          ]}
                        />
                      );
                    })}
                  </ReportRows>
                )}
              </>
            );
          }}
        </ReportState>
      )}
    </>
  );
}

/**
 * Fiado aging: every unpaid remainder aged by the server's FIFO netting. Bucket totals are
 * whole-filter figures from the response; nothing is netted or summed here.
 */
export function FiadoAgingReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    asOf?: string;
    clientId?: string;
    accountId?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const clients = useClientOptions();
  const tabs = useAccountOptions(['Tab']);
  const asOf = params.asOf === undefined ? null : dateOf(params.asOf);
  const clientId = idParam(params.clientId);
  const accountId = idParam(params.accountId);
  const valid =
    !(params.asOf !== undefined && !asOf) && clientId !== 'invalid' && accountId !== 'invalid';
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const selectedClient = clientId === 'invalid' ? null : clientId;
  const selectedAccount = accountId === 'invalid' ? null : accountId;
  const [staged, setStaged] = useStaged(`${asOf}|${clientId}|${accountId}`, {
    asOf: (asOf ?? today) as CalendarDate | null,
    clientId: selectedClient,
    accountId: selectedAccount,
  });
  const read = useReport<ResponseFiadoAgingJson>(
    'fiado-aging',
    [asOf, clientId, accountId, page, pageSize],
    async (signal) =>
      (
        await getReportFiadoAging(
          {
            ...(asOf ? { AsOfDate: asOf } : {}),
            ...(selectedClient ? { ClientId: selectedClient } : {}),
            ...(selectedAccount ? { AccountId: selectedAccount } : {}),
            Page: page,
            PageSize: pageSize,
          },
          { client, signal },
        )
      ).data,
    valid,
  );
  const clientName =
    clients.nameOf(selectedClient) ??
    read.data?.items.find((i) => i.clientId === selectedClient)?.clientName ??
    null;
  const accountName =
    tabs.nameOf(selectedAccount) ??
    read.data?.items.find((i) => i.accountId === selectedAccount)?.accountName ??
    null;
  const retained = { asOf: params.asOf, clientId: params.clientId, accountId: params.accountId };
  return (
    <>
      <FilterBar
        title="Filtros do fiado por idade"
        testID="aging-filters"
        {...appliedFilters([
          {
            chosen: asOf ? `Posição em ${dayText(asOf)}` : null,
            standard: `posição de hoje (${dayText(read.fresh && read.data ? read.data.asOfDate : today)})`,
          },
          {
            chosen: selectedClient ? (clientName ?? 'Cliente selecionado') : null,
            standard: 'todos os clientes',
          },
          {
            chosen: selectedAccount ? (accountName ?? 'Conta selecionada') : null,
            standard: 'todas as contas fiado',
          },
        ])}
        dirty={
          staged.asOf !== (asOf ?? today) ||
          staged.clientId !== selectedClient ||
          staged.accountId !== selectedAccount
        }
        applying={read.phase === 'updating'}
        onApply={() => {
          if (staged.asOf)
            apply({ asOf: staged.asOf, clientId: staged.clientId, accountId: staged.accountId });
        }}
        onClear={() => apply({ asOf: null, clientId: null, accountId: null })}
        resultAnnouncement={
          read.fresh && read.data
            ? `${plural(read.data.totalCount, 'venda em aberto', 'vendas em aberto')}`
            : undefined
        }
      >
        <FormField label="Posição em" required>
          <DateField
            testID="aging-as-of"
            value={staged.asOf}
            today={today}
            onValueChange={(value) => setStaged((s) => ({ ...s, asOf: value }))}
          />
        </FormField>
        <FormField label="Cliente" optional>
          <Select
            testID="aging-client"
            options={withAll(clients.options, 'Todos os clientes')}
            value={staged.clientId ?? ALL}
            onValueChange={(value) => setStaged((s) => ({ ...s, clientId: fromAll(value) }))}
            state={clients.state}
            onRetry={clients.retry}
            missingLabel={clientName ?? 'Cliente fora das opções atuais'}
            searchable
            resultNoun="clientes"
          />
        </FormField>
        <FormField label="Conta fiado" optional>
          <Select
            testID="aging-account"
            options={withAll(tabs.options, 'Todas as contas fiado')}
            value={staged.accountId ?? ALL}
            onValueChange={(value) => setStaged((s) => ({ ...s, accountId: fromAll(value) }))}
            state={tabs.state}
            onRetry={tabs.retry}
            missingLabel={accountName ?? 'Conta fora das opções atuais'}
          />
        </FormField>
      </FilterBar>
      {!valid ? (
        <Notice kind="danger" testID="aging-invalid" title="Filtro inválido. Confira os campos." />
      ) : (
        <ReportState
          read={read}
          testID="aging"
          loadingLabel="Carregando o fiado por idade…"
          errorTitle="Não foi possível carregar o fiado por idade."
        >
          {(aging) => (
            <>
              <PageScope testID="aging-scope" text={`Posição em ${dayText(aging.asOfDate)}`} />
              <SummaryStrip
                testID="aging-summary"
                items={[
                  { label: 'Total em aberto', value: money(aging.outstandingTotal) },
                  {
                    label: 'Venda mais antiga em aberto',
                    value: aging.oldestUnpaidDate ? dayText(aging.oldestUnpaidDate) : null,
                    caption: aging.oldestUnpaidDate ? undefined : 'Sem venda em aberto',
                  },
                  ...aging.byBucket.map((bucket) => ({
                    label: agingBucketLabels[bucket.bucket],
                    value: money(bucket.value),
                    caption: plural(bucket.rowCount, 'venda', 'vendas'),
                  })),
                ]}
              />
              <Explanation testID="aging-fifo">
                {`Os recebimentos de cada cliente quitam primeiro as vendas mais antigas, em todas as contas fiado. Só o saldo restante de cada venda aparece aqui. ${WHOLE_FILTER}`}
              </Explanation>
              {aging.totalCount === 0 ? (
                <EmptyState
                  kind="all-clear"
                  testID="aging-empty"
                  statement="Nenhum fiado em aberto neste filtro."
                />
              ) : (
                <ReportRows focusId={params.focus} loaded testID="aging-rows">
                  {aging.items.map((row) => (
                    <ReportRow
                      key={row.transactionId}
                      id={row.transactionId}
                      testID={`aging-row-${row.transactionId}`}
                      highlight={params.focus === row.transactionId}
                      title={`${row.clientName ?? 'Sem cliente'} · ${money(row.value)}`}
                      badges={<Badge kind="status" domain="aging-bucket" value={row.bucket} />}
                      lines={[
                        `Vencimento ${dayText(row.dueDate)} · ${plural(row.daysOutstanding, 'dia em aberto', 'dias em aberto')}`,
                        `Venda de ${dayText(row.date)} · ${row.accountName}`,
                      ]}
                      facts={[
                        { label: 'Data da transação', value: dayText(row.date) },
                        { label: 'Vencimento', value: dayText(row.dueDate) },
                        { label: 'Dias em aberto', value: count(row.daysOutstanding) },
                        { label: 'Faixa', value: agingBucketLabels[row.bucket] },
                        { label: 'Cliente', value: row.clientName ?? null },
                        { label: 'Conta', value: row.accountName },
                        { label: 'Descrição', value: row.description ?? null },
                        { label: 'Valor restante', value: money(row.value) },
                      ]}
                      links={[
                        {
                          label: 'Abrir transação',
                          accessibilityLabel: `Abrir transação de ${row.clientName ?? 'cliente não informado'}, vencimento ${dayText(row.dueDate)}, ${money(row.value)}`,
                          testID: `aging-open-${row.transactionId}`,
                          onPress: () =>
                            open(transactionPath(row.transactionId), row.transactionId),
                        },
                        ...(row.clientId
                          ? [
                              {
                                label: 'Ver extrato',
                                accessibilityLabel: `Ver extrato de ${row.clientName ?? 'cliente'}`,
                                testID: `aging-statement-${row.transactionId}`,
                                onPress: () =>
                                  open(
                                    statementPath(row.clientId!, aging.asOfDate.slice(0, 10)),
                                    row.transactionId,
                                  ),
                              },
                            ]
                          : []),
                      ]}
                    />
                  ))}
                </ReportRows>
              )}
              <ReportPager
                testID="aging-pager"
                page={page}
                pageSize={pageSize}
                envelope={aging}
                listName="Fiado por idade"
                loading={read.phase !== 'ready'}
                onChange={(next) =>
                  apply({
                    ...retained,
                    page: next.page > 1 ? next.page : null,
                    pageSize: next.pageSize === 50 ? null : next.pageSize,
                  })
                }
              />
            </>
          )}
        </ReportState>
      )}
    </>
  );
}
