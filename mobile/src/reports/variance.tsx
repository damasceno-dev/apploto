import { useLocalSearchParams } from 'expo-router';
import { getReportCashVariance, type ResponseCashVarianceSummaryJson } from '@loto/api';
import { dailyCloseStatusLabels, type CalendarDate } from '@loto/core';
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
  plural,
  useAccountOptions,
  useApplyFilters,
  useOpenFromReport,
  useReport,
  useStaged,
  varianceText,
  varianceTone,
  withAll,
} from './common';
import {
  closeLinkLabel,
  closePath,
  dateOf,
  dayText,
  idParam,
  pageParam,
  pageSizeParam,
  windowAllowed,
  windowParam,
  windowText,
} from './contracts';

/**
 * Cash-variance summary: the official, persisted difference of every non-Draft close in a window.
 * Rows open the exact session by its id and route by status; nothing is recalculated here.
 */
export function VarianceReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    from?: string;
    to?: string;
    accountId?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const accounts = useAccountOptions(['Terminal']);
  const window = windowParam(today, params.from, params.to, 'month-to-date');
  const accountId = idParam(params.accountId);
  const selectedAccount = accountId === 'invalid' ? null : accountId;
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const [staged, setStaged] = useStaged<{
    from: CalendarDate | null;
    to: CalendarDate | null;
    accountId: string | null;
  }>(`${window?.from}|${window?.to}|${accountId}`, {
    from: window?.from ?? null,
    to: window?.to ?? null,
    accountId: selectedAccount,
  });
  const valid = !!window && accountId !== 'invalid';
  const read = useReport<ResponseCashVarianceSummaryJson>(
    'cash-variance',
    [window?.from, window?.to, accountId, page, pageSize],
    async (signal) =>
      (
        await getReportCashVariance(
          {
            DateFrom: window!.from,
            DateTo: window!.to,
            ...(selectedAccount ? { AccountId: selectedAccount } : {}),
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
    read.data?.items.find((i) => i.accountId === selectedAccount)?.accountName ??
    null;
  const stagedOk = !!staged.from && !!staged.to && windowAllowed(staged.from, staged.to);
  return (
    <>
      <FilterBar
        title="Filtros das diferenças de caixa"
        testID="variance-filters"
        {...appliedFilters([
          {
            chosen:
              params.from || params.to ? (window ? windowText(window) : 'Período inválido') : null,
            standard: window ? `mês até hoje (${windowText(window)})` : 'mês até hoje',
          },
          {
            chosen: selectedAccount ? (accountName ?? 'Caixa selecionado') : null,
            standard: 'todos os caixas',
          },
        ])}
        dirty={
          staged.from !== window?.from ||
          staged.to !== window?.to ||
          staged.accountId !== selectedAccount
        }
        applying={read.phase === 'updating'}
        onApply={() => {
          if (stagedOk) apply({ from: staged.from, to: staged.to, accountId: staged.accountId });
        }}
        onClear={() => apply({ from: null, to: null, accountId: null })}
        resultAnnouncement={
          read.fresh && read.data
            ? plural(read.data.totalCount, 'diferença oficial', 'diferenças oficiais')
            : undefined
        }
      >
        <DateRangeField
          testID="variance-window"
          from={staged.from}
          to={staged.to}
          today={today}
          onChange={(range) => setStaged((s) => ({ ...s, ...range }))}
        />
        {staged.from && staged.to && !stagedOk ? (
          <AppText variant="helper">Escolha um período em ordem, de até 366 dias.</AppText>
        ) : null}
        <FormField label="Caixa" optional>
          <Select
            testID="variance-account"
            options={withAll(accounts.options, 'Todos os caixas')}
            value={staged.accountId ?? ALL}
            onValueChange={(value) => setStaged((s) => ({ ...s, accountId: fromAll(value) }))}
            state={accounts.state}
            onRetry={accounts.retry}
            missingLabel={accountName ?? 'Caixa fora das opções atuais'}
          />
        </FormField>
      </FilterBar>
      {!valid ? (
        <Notice
          kind="danger"
          testID="variance-invalid"
          title="Filtro inválido. Escolha datas válidas, em ordem, com até 366 dias."
        />
      ) : (
        <ReportState
          read={read}
          testID="variance"
          loadingLabel="Carregando as diferenças de caixa…"
          errorTitle="Não foi possível carregar as diferenças de caixa."
        >
          {(report) => (
            <>
              <PageScope testID="variance-scope" text={windowText(window)} />
              <SummaryStrip
                testID="variance-summary"
                variant="signed"
                items={[
                  {
                    label: 'Total',
                    value: varianceText(report.totalVariance),
                    tone: varianceTone(report.totalVariance),
                  },
                  {
                    label: 'Média',
                    value: varianceText(report.meanVariance),
                    tone: varianceTone(report.meanVariance),
                  },
                  {
                    label: 'Maior',
                    value: varianceText(report.maxVariance),
                    tone: varianceTone(report.maxVariance),
                  },
                  {
                    label: 'Menor',
                    value: varianceText(report.minVariance),
                    tone: varianceTone(report.minVariance),
                  },
                  { label: 'Enviados', value: count(report.submittedCount) },
                  { label: 'Aprovados', value: count(report.approvedCount) },
                  { label: 'Rejeitados', value: count(report.rejectedCount) },
                ]}
              />
              <Explanation testID="variance-meaning">
                {`Diferença oficial registrada no envio de cada turno (enviados, aprovados e rejeitados). Rascunhos (inclusive desfeitos, reabertos e em correção) ficam fora. ${WHOLE_FILTER}`}
              </Explanation>
              {report.totalCount === 0 ? (
                <EmptyState
                  kind="no-records"
                  testID="variance-empty"
                  statement="Nenhuma diferença oficial neste período."
                  explanation="Um fechamento em rascunho ainda não tem diferença oficial; vazio não significa que não existam fechamentos."
                />
              ) : (
                <ReportRows focusId={params.focus} loaded testID="variance-rows">
                  {report.items.map((row) => (
                    <ReportRow
                      key={row.dailyCloseId}
                      id={row.dailyCloseId}
                      testID={`variance-row-${row.dailyCloseId}`}
                      highlight={params.focus === row.dailyCloseId}
                      title={`${dayText(row.date)} · ${row.accountName}`}
                      badges={
                        <Badge
                          kind="status"
                          domain="daily-close-status"
                          value={row.dailyCloseStatus}
                          context="Situação"
                        />
                      }
                      lines={[`Diferença oficial: ${varianceText(row.varianceValue)}`]}
                      facts={[
                        { label: 'Data', value: dayText(row.date) },
                        { label: 'Conta', value: row.accountName },
                        { label: 'Situação', value: dailyCloseStatusLabels[row.dailyCloseStatus] },
                        {
                          label: 'Diferença oficial',
                          value: varianceText(row.varianceValue),
                          provenance: 'informed',
                        },
                      ]}
                      links={[
                        {
                          label: closeLinkLabel(row.dailyCloseStatus),
                          accessibilityLabel: `${closeLinkLabel(row.dailyCloseStatus)} — ${row.accountName}, ${dayText(row.date)}, ${dailyCloseStatusLabels[row.dailyCloseStatus]}`,
                          testID: `variance-open-${row.dailyCloseId}`,
                          onPress: () =>
                            open(
                              closePath(row.dailyCloseId, row.dailyCloseStatus),
                              row.dailyCloseId,
                            ),
                        },
                      ]}
                    />
                  ))}
                </ReportRows>
              )}
              <ReportPager
                testID="variance-pager"
                page={page}
                pageSize={pageSize}
                envelope={report}
                listName="Diferenças de caixa"
                loading={read.phase !== 'ready'}
                onChange={(next) =>
                  apply({
                    from: params.from,
                    to: params.to,
                    accountId: params.accountId,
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
