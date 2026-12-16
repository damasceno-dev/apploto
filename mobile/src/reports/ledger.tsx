import { useEffect } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { getReportDailyLedger, type ResponseDailyLedgerJson } from '@loto/api';
import { directionLabels, type CalendarDate } from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import {
  AppText,
  Badge,
  DateRangeField,
  EmptyState,
  FilterBar,
  FormField,
  Notice,
  Select,
  Skeleton,
  SummaryStrip,
  appliedFilters,
  PageScope,
} from '@/ui';
import {
  Explanation,
  ReportPager,
  ReportRow,
  ReportRows,
  ReportState,
  WHOLE_FILTER,
  count,
  money,
  useAccountOptions,
  useApplyFilters,
  useOpenFromReport,
  useRememberedAccount,
  useReport,
  useStaged,
} from './common';
import {
  dateOf,
  dayText,
  idParam,
  pageParam,
  pageSizeParam,
  transactionPath,
  windowAllowed,
  windowParam,
  windowText,
} from './contracts';

/** Daily ledger: one account's movements in a window, between its opening and closing balances. */
export function LedgerReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    accountId?: string;
    from?: string;
    to?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const accounts = useAccountOptions();
  const remembered = useRememberedAccount();
  const requested = idParam(params.accountId);
  // The endpoint needs an account: a retained one, else the last one viewed on this device.
  const accountId =
    requested === 'invalid'
      ? null
      : (requested ?? (remembered.ready ? remembered.accountId : null));
  const window = windowParam(today, params.from, params.to, 'today');
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const [staged, setStaged] = useStaged<{
    accountId: string | null;
    from: CalendarDate | null;
    to: CalendarDate | null;
  }>(`${accountId}|${window?.from}|${window?.to}`, {
    accountId,
    from: window?.from ?? null,
    to: window?.to ?? null,
  });
  const read = useReport<ResponseDailyLedgerJson>(
    'daily-ledger',
    [accountId, window?.from, window?.to, page, pageSize],
    async (signal) =>
      (
        await getReportDailyLedger(
          {
            AccountId: accountId!,
            DateFrom: window!.from,
            DateTo: window!.to,
            Page: page,
            PageSize: pageSize,
          },
          { client, signal },
        )
      ).data,
    !!accountId && !!window,
  );
  const { remember } = remembered;
  const shownAccount = read.fresh ? read.data?.accountId : undefined;
  useEffect(() => {
    if (shownAccount) remember(shownAccount);
  }, [shownAccount, remember]);
  const stagedValid = !!staged.accountId && !!staged.from && !!staged.to;
  const stagedInRange = stagedValid && windowAllowed(staged.from!, staged.to!);
  const dirty =
    staged.accountId !== accountId || staged.from !== window?.from || staged.to !== window?.to;
  const data = read.data;
  const accountName =
    (data && data.accountId === accountId ? data.accountName : null) ?? accounts.nameOf(accountId);
  return (
    <>
      <FilterBar
        title="Filtros do movimento da conta"
        testID="ledger-filters"
        {...appliedFilters([
          {
            chosen: requested ? (accountName ?? 'Conta selecionada') : null,
            standard: accountName ?? 'nenhuma conta escolhida',
          },
          {
            chosen:
              params.from || params.to ? (window ? windowText(window) : 'Período inválido') : null,
            standard: window ? `hoje (${windowText(window)})` : 'hoje',
          },
        ])}
        dirty={dirty}
        applying={read.phase === 'updating'}
        onApply={() => {
          if (stagedInRange)
            apply({ accountId: staged.accountId, from: staged.from, to: staged.to });
        }}
        onClear={
          params.from || params.to ? () => apply({ accountId, from: null, to: null }) : undefined
        }
        resultAnnouncement={
          read.fresh && data ? `${count(data.totalCount)} movimentos no período` : undefined
        }
      >
        <FormField label="Conta" required>
          <Select
            testID="ledger-account"
            options={accounts.options}
            value={staged.accountId}
            onValueChange={(value) => setStaged((s) => ({ ...s, accountId: value }))}
            state={accounts.state}
            onRetry={accounts.retry}
            missingLabel={accountName ?? 'Conta fora das opções atuais'}
            searchable
            resultNoun="contas"
          />
        </FormField>
        <DateRangeField
          testID="ledger-window"
          from={staged.from}
          to={staged.to}
          today={today}
          onChange={(range) => setStaged((s) => ({ ...s, ...range }))}
        />
        {stagedValid && !stagedInRange ? (
          <AppText variant="helper">Escolha um período em ordem, de até 366 dias.</AppText>
        ) : null}
      </FilterBar>
      {requested === 'invalid' ? (
        <Notice
          kind="danger"
          testID="ledger-invalid-account"
          title="A conta indicada não é válida."
        />
      ) : !window ? (
        <Notice
          kind="danger"
          testID="ledger-invalid-window"
          title="Período inválido. Escolha datas válidas, em ordem, com até 366 dias."
        />
      ) : !accountId ? (
        !remembered.ready ? (
          <Skeleton label="Conferindo a última conta vista neste dispositivo…" />
        ) : (
          <EmptyState
            kind="setup-needed"
            testID="ledger-choose-account"
            statement="Escolha uma conta para ver o movimento."
            explanation="O movimento é conferido conta por conta. Abra os filtros e escolha a conta e o período."
          />
        )
      ) : (
        <ReportState
          read={read}
          testID="ledger"
          loadingLabel="Carregando o movimento da conta…"
          errorTitle="Não foi possível carregar o movimento da conta."
        >
          {(ledger) => (
            <>
              <PageScope
                testID="ledger-scope"
                text={`${ledger.accountName} · ${dayText(ledger.dateFrom)} a ${dayText(ledger.dateTo)}`}
              />
              {!ledger.accountActive ? (
                <Badge kind="feedback" tone="neutral" label="Inativa" context="Conta" />
              ) : null}
              <SummaryStrip
                testID="ledger-summary"
                items={[
                  { label: 'Saldo inicial', value: money(ledger.openingBalance) },
                  { label: 'Entradas', value: money(ledger.totalIn) },
                  { label: 'Saídas', value: money(ledger.totalOut) },
                  { label: 'Líquido', value: money(ledger.netTotal) },
                  { label: 'Saldo final', value: money(ledger.closingBalance) },
                  { label: 'Movimentos no período', value: count(ledger.totalCount) },
                ]}
              />
              <Explanation testID="ledger-meaning">
                {`${WHOLE_FILTER} O saldo é o da conta no sistema, não o dinheiro contado no caixa.`}
              </Explanation>
              {ledger.totalCount === 0 ? (
                <EmptyState
                  kind="no-records"
                  testID="ledger-empty"
                  statement="Nenhum movimento nesta conta no período."
                />
              ) : (
                <ReportRows focusId={params.focus} loaded testID="ledger-rows">
                  {ledger.items.map((row) => (
                    <ReportRow
                      key={row.id}
                      id={row.id}
                      testID={`ledger-row-${row.id}`}
                      highlight={params.focus === row.id}
                      title={`${row.transactionTypeName} · ${money(row.value)}`}
                      lines={[
                        `${dayText(row.date)} · ${directionLabels[row.direction]} · ${row.categoryName}`,
                        row.clientName ? `Cliente: ${row.clientName}` : null,
                        `Registrado por ${row.recordedByOperatorName}`,
                      ]}
                      facts={[
                        { label: 'Data da transação', value: dayText(row.date) },
                        { label: 'Tipo', value: row.transactionTypeName },
                        { label: 'Categoria', value: row.categoryName },
                        { label: 'Cliente', value: row.clientName ?? null },
                        { label: 'Registrado por', value: row.recordedByOperatorName },
                        { label: 'Descrição', value: row.description ?? null },
                        { label: 'Direção', value: directionLabels[row.direction] },
                        { label: 'Valor', value: money(row.value) },
                        { label: 'Vencimento', value: dayText(row.dueDate) },
                      ]}
                      links={[
                        {
                          label: 'Abrir transação',
                          accessibilityLabel: `Abrir transação, ${row.transactionTypeName}, ${dayText(row.date)}, ${money(row.value)}`,
                          testID: `ledger-open-${row.id}`,
                          onPress: () => open(transactionPath(row.id), row.id),
                        },
                      ]}
                    />
                  ))}
                </ReportRows>
              )}
              <ReportPager
                testID="ledger-pager"
                page={page}
                pageSize={pageSize}
                envelope={ledger}
                listName="Movimentos da conta"
                loading={read.phase !== 'ready'}
                onChange={(next) =>
                  apply({
                    accountId,
                    from: window.from,
                    to: window.to,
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
