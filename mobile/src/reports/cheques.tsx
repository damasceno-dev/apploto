import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { getReportChequesOpenAging, type ResponseOpenChequeAgingJson } from '@loto/api';
import { agingBucketLabels, receivableCutoffBasisLabels, type CalendarDate } from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  DateField,
  Disclosure,
  EmptyState,
  FilterBar,
  FormField,
  Notice,
  Select,
  SummaryStrip,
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
  CUTOFF_BASES,
  basisParam,
  dateOf,
  dayText,
  idParam,
  pageParam,
  pageSizeParam,
  planPath,
  transactionPath,
} from './contracts';

/**
 * Open-cheque aging: pre-dated plans grouped by plan and standalone cheques as their own groups.
 * A cheque counts as paid when deposited — never as cleared or bank-confirmed.
 */
export function ChequesReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    asOf?: string;
    accountId?: string;
    clientId?: string;
    basis?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const accounts = useAccountOptions();
  const clients = useClientOptions();
  const asOf = params.asOf === undefined ? null : dateOf(params.asOf);
  const accountId = idParam(params.accountId);
  const clientId = idParam(params.clientId);
  const basis = basisParam(params.basis);
  const valid =
    !(params.asOf !== undefined && !asOf) && accountId !== 'invalid' && clientId !== 'invalid';
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const selectedAccount = accountId === 'invalid' ? null : accountId;
  const selectedClient = clientId === 'invalid' ? null : clientId;
  const [staged, setStaged] = useStaged(`${asOf}|${accountId}|${clientId}|${basis}`, {
    asOf: (asOf ?? today) as CalendarDate | null,
    accountId: selectedAccount,
    clientId: selectedClient,
    basis,
  });
  const read = useReport<ResponseOpenChequeAgingJson>(
    'open-cheques',
    [asOf, accountId, clientId, basis, page, pageSize],
    async (signal) =>
      (
        await getReportChequesOpenAging(
          {
            ...(asOf ? { AsOfDate: asOf } : {}),
            ...(selectedAccount ? { AccountId: selectedAccount } : {}),
            ...(selectedClient ? { ClientId: selectedClient } : {}),
            CutoffBasis: basis,
            Page: page,
            PageSize: pageSize,
          },
          { client, signal },
        )
      ).data,
    valid,
  );
  const accountName =
    accounts.nameOf(selectedAccount) ??
    read.data?.items.find((g) => g.accountId === selectedAccount)?.accountName ??
    null;
  const clientName =
    clients.nameOf(selectedClient) ??
    read.data?.items.find((g) => g.clientId === selectedClient)?.clientName ??
    null;
  const retained = {
    asOf: params.asOf,
    accountId: params.accountId,
    clientId: params.clientId,
    basis: params.basis,
  };
  return (
    <>
      <FilterBar
        title="Filtros dos cheques em aberto"
        testID="cheques-filters"
        {...appliedFilters([
          {
            chosen: asOf ? `Posição em ${dayText(asOf)}` : null,
            standard: `posição de hoje (${dayText(read.fresh && read.data ? read.data.asOfDate : today)})`,
          },
          {
            chosen:
              basis === 'Occurred' ? `Base de corte: ${receivableCutoffBasisLabels[basis]}` : null,
            standard: `base de corte ${receivableCutoffBasisLabels[basis]}`,
          },
          {
            chosen: selectedAccount ? (accountName ?? 'Conta selecionada') : null,
            standard: 'todas as contas',
          },
          {
            chosen: selectedClient ? (clientName ?? 'Cliente selecionado') : null,
            standard: 'todos os clientes',
          },
        ])}
        dirty={
          staged.asOf !== (asOf ?? today) ||
          staged.accountId !== selectedAccount ||
          staged.clientId !== selectedClient ||
          staged.basis !== basis
        }
        applying={read.phase === 'updating'}
        onApply={() => {
          if (staged.asOf)
            apply({
              asOf: staged.asOf,
              accountId: staged.accountId,
              clientId: staged.clientId,
              basis: staged.basis === 'Occurred' ? 'Occurred' : null,
            });
        }}
        onClear={() => apply({ asOf: null, accountId: null, clientId: null, basis: null })}
        resultAnnouncement={
          read.fresh && read.data
            ? `${plural(read.data.totalCount, 'grupo em aberto', 'grupos em aberto')}`
            : undefined
        }
      >
        <FormField label="Posição em" required>
          <DateField
            testID="cheques-as-of"
            value={staged.asOf}
            today={today}
            onValueChange={(value) => setStaged((s) => ({ ...s, asOf: value }))}
          />
        </FormField>
        <FormField
          label="Base de corte"
          helper="Por data de lançamento reproduz uma posição já fechada; por data do evento mostra o histórico operacional."
        >
          <Select
            testID="cheques-basis"
            options={CUTOFF_BASES.map((value) => ({
              value,
              label: receivableCutoffBasisLabels[value],
            }))}
            value={staged.basis}
            onValueChange={(value) =>
              setStaged((s) => ({ ...s, basis: value === 'Occurred' ? 'Occurred' : 'Posted' }))
            }
          />
        </FormField>
        <FormField label="Conta" optional>
          <Select
            testID="cheques-account"
            options={withAll(accounts.options, 'Todas as contas')}
            value={staged.accountId ?? ALL}
            onValueChange={(value) => setStaged((s) => ({ ...s, accountId: fromAll(value) }))}
            state={accounts.state}
            onRetry={accounts.retry}
            missingLabel={accountName ?? 'Conta fora das opções atuais'}
            searchable
            resultNoun="contas"
          />
        </FormField>
        <FormField label="Cliente" optional>
          <Select
            testID="cheques-client"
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
          testID="cheques-invalid"
          title="Filtro inválido. Confira os campos."
        />
      ) : (
        <ReportState
          read={read}
          testID="cheques"
          loadingLabel="Carregando os cheques em aberto…"
          errorTitle="Não foi possível carregar os cheques em aberto."
        >
          {(report) => (
            <>
              <PageScope
                testID="cheques-scope"
                text={`Posição em ${dayText(report.asOfDate)} · ${receivableCutoffBasisLabels[report.cutoffBasis]}`}
              />
              <SummaryStrip
                testID="cheques-summary"
                items={[
                  { label: 'Total em aberto', value: money(report.outstandingTotal) },
                  { label: 'Lançamentos em aberto', value: count(report.openRowCount) },
                  { label: 'Grupos em aberto', value: count(report.totalCount) },
                  ...report.byBucket.map((bucket) => ({
                    label: agingBucketLabels[bucket.bucket],
                    value: money(bucket.value),
                    caption: plural(bucket.rowCount, 'lançamento', 'lançamentos'),
                  })),
                ]}
              />
              <Explanation testID="cheques-meaning">
                {`Planos e cheques avulsos ainda não depositados. Um cheque conta como pago no depósito; isso não comprova compensação nem conciliação bancária. ${WHOLE_FILTER}`}
              </Explanation>
              {report.totalCount === 0 ? (
                <EmptyState
                  kind="all-clear"
                  testID="cheques-empty"
                  statement="Nenhum cheque em aberto neste filtro."
                />
              ) : (
                <ReportRows focusId={params.focus} loaded testID="cheques-rows">
                  {report.items.map((group) => {
                    const first = group.rows[0];
                    const id = group.originTransactionId ?? first?.transactionId ?? 'group';
                    const standalone = !group.originTransactionId;
                    return (
                      <ReportRow
                        key={id}
                        id={id}
                        testID={`cheques-group-${id}`}
                        highlight={params.focus === id}
                        title={`${group.clientName ?? 'Sem cliente'} · ${money(group.outstandingTotal)}`}
                        badges={
                          <>
                            <Badge
                              kind="status"
                              domain="aging-bucket"
                              value={group.oldestOpenBucket}
                            />
                            {standalone ? (
                              <Badge kind="feedback" tone="neutral" label="Cheque avulso" />
                            ) : null}
                          </>
                        }
                        lines={[
                          standalone
                            ? `Vencimento ${dayText(group.oldestOpenDueDate)}`
                            : `${count(group.openRowCount)}/${count(group.totalRowCount)} parcelas em aberto · vencimento mais antigo ${dayText(group.oldestOpenDueDate)}`,
                          group.accountName,
                          group.description ?? null,
                        ]}
                        facts={[
                          { label: 'Cliente', value: group.clientName ?? null },
                          { label: 'Conta', value: group.accountName },
                          { label: 'Descrição', value: group.description ?? null },
                          {
                            label: 'Parcelas em aberto',
                            value: `${count(group.openRowCount)}/${count(group.totalRowCount)}`,
                          },
                          {
                            label: 'Vencimento mais antigo',
                            value: dayText(group.oldestOpenDueDate),
                          },
                          { label: 'Faixa', value: agingBucketLabels[group.oldestOpenBucket] },
                          { label: 'Total em aberto', value: money(group.outstandingTotal) },
                        ]}
                        links={
                          standalone
                            ? first
                              ? [
                                  {
                                    label: 'Abrir transação',
                                    accessibilityLabel: `Abrir cheque avulso de ${group.clientName ?? 'cliente não informado'}, vencimento ${dayText(group.oldestOpenDueDate)}, ${money(group.outstandingTotal)}`,
                                    testID: `cheques-open-${id}`,
                                    onPress: () => open(transactionPath(first.transactionId), id),
                                  },
                                ]
                              : []
                            : [
                                {
                                  label: 'Abrir plano completo',
                                  accessibilityLabel: `Abrir plano de ${group.clientName ?? 'cliente não informado'}, ${money(group.outstandingTotal)} em aberto`,
                                  testID: `cheques-plan-${id}`,
                                  onPress: () => open(planPath(group.originTransactionId!), id),
                                },
                              ]
                        }
                      >
                        {!standalone ? (
                          <Disclosure
                            label="Ver parcelas"
                            summary={plural(
                              group.rows.length,
                              'parcela em aberto',
                              'parcelas em aberto',
                            )}
                            testID={`cheques-installments-${id}`}
                          >
                            <View style={{ gap: spacing.stack.sm }}>
                              {group.rows.map((row) => (
                                <View
                                  key={row.transactionId}
                                  testID={`cheques-installment-${row.transactionId}`}
                                  style={{ gap: spacing.stack.xs }}
                                >
                                  <AppText variant="helper" selectable>
                                    {`Vencimento ${dayText(row.dueDate)} · valor ${money(row.value)} · restante ${money(row.outstandingValue)} · ${plural(row.daysOutstanding, 'dia', 'dias')} · ${agingBucketLabels[row.bucket]}`}
                                  </AppText>
                                  <Button
                                    label="Abrir parcela"
                                    role="link"
                                    variant="link"
                                    accessibilityLabel={`Abrir parcela com vencimento ${dayText(row.dueDate)}, ${money(row.outstandingValue)} em aberto`}
                                    testID={`cheques-open-${row.transactionId}`}
                                    onPress={() => open(transactionPath(row.transactionId), id)}
                                  />
                                </View>
                              ))}
                            </View>
                          </Disclosure>
                        ) : null}
                      </ReportRow>
                    );
                  })}
                </ReportRows>
              )}
              <ReportPager
                testID="cheques-pager"
                page={page}
                pageSize={pageSize}
                envelope={report}
                listName="Cheques em aberto"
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
