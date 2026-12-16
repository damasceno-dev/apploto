import { useLocalSearchParams } from 'expo-router';
import { getReportUpcomingSettlements, type ResponseUpcomingSettlementsJson } from '@loto/api';
import { addDays, settlementInstrumentLabels, type CalendarDate } from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import {
  AppText,
  Badge,
  Button,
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
  money,
  plural,
  useAccountOptions,
  useApplyFilters,
  useOpenFromReport,
  useReport,
  useStaged,
  withAll,
} from './common';
import {
  INSTRUMENTS,
  categoriesPath,
  dateOf,
  dayText,
  idParam,
  instrumentOrder,
  instrumentParam,
  pageParam,
  pageSizeParam,
  planPath,
  transactionPath,
  windowAllowed,
  windowParam,
  windowText,
  type InstrumentFilter,
} from './contracts';

/** The notice every posted report shows while the bank position is not verified end to end. */
export function BankPositionNotice({ complete, testID }: { complete: boolean; testID: string }) {
  if (complete) return null;
  return (
    <Notice
      kind="info"
      blocking={false}
      testID={testID}
      title="Posição bancária incompleta"
      body="Recebimentos de cartão, PIX e cheque seguem em um controle separado do extrato do banco. Uma conciliação confirmada não completa, sozinha, a posição bancária."
    />
  );
}

/**
 * Upcoming settlements: outstanding card, cheque, PIX and MarketPlace claims by due date. Overdue
 * is its own line under the same filters and is never added to the window; nothing here marks a
 * claim paid or infers a bank reconciliation.
 */
export function UpcomingReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    from?: string;
    to?: string;
    accountId?: string;
    instrument?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const accounts = useAccountOptions();
  const window = windowParam(today, params.from, params.to, 'next-14');
  const accountId = idParam(params.accountId);
  const instrument = instrumentParam(params.instrument);
  const selectedAccount = accountId === 'invalid' ? null : accountId;
  const selectedInstrument = instrument === 'invalid' ? null : instrument;
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const valid = !!window && accountId !== 'invalid' && instrument !== 'invalid';
  const [staged, setStaged] = useStaged<{
    from: CalendarDate | null;
    to: CalendarDate | null;
    accountId: string | null;
    instrument: InstrumentFilter | null;
  }>(`${window?.from}|${window?.to}|${accountId}|${instrument}`, {
    from: window?.from ?? null,
    to: window?.to ?? null,
    accountId: selectedAccount,
    instrument: selectedInstrument,
  });
  const read = useReport<ResponseUpcomingSettlementsJson>(
    'upcoming-settlements',
    [window?.from, window?.to, accountId, instrument, page, pageSize],
    async (signal) =>
      (
        await getReportUpcomingSettlements(
          {
            DueDateFrom: window!.from,
            DueDateTo: window!.to,
            ...(selectedAccount ? { AccountId: selectedAccount } : {}),
            ...(selectedInstrument ? { Instrument: selectedInstrument } : {}),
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
  const retained = {
    from: params.from,
    to: params.to,
    accountId: params.accountId,
    instrument: params.instrument,
  };
  const filtered = !!selectedAccount || !!selectedInstrument;
  return (
    <>
      <FilterBar
        title="Filtros de a receber"
        testID="upcoming-filters"
        {...appliedFilters([
          {
            chosen:
              params.from || params.to
                ? window
                  ? `Vencimentos de ${windowText(window)}`
                  : 'Período inválido'
                : null,
            standard: window
              ? `vencimentos dos próximos 14 dias (${windowText(window)})`
              : 'próximos 14 dias',
          },
          {
            chosen: selectedAccount ? (accountName ?? 'Conta selecionada') : null,
            standard: 'todas as contas',
          },
          {
            chosen: selectedInstrument ? settlementInstrumentLabels[selectedInstrument] : null,
            standard: 'todos os recebíveis',
          },
        ])}
        dirty={
          staged.from !== window?.from ||
          staged.to !== window?.to ||
          staged.accountId !== selectedAccount ||
          staged.instrument !== selectedInstrument
        }
        applying={read.phase === 'updating'}
        onApply={() => {
          if (stagedOk)
            apply({
              from: staged.from,
              to: staged.to,
              accountId: staged.accountId,
              instrument: staged.instrument,
            });
        }}
        onClear={() => apply({ from: null, to: null, accountId: null, instrument: null })}
        resultAnnouncement={
          read.fresh && read.data
            ? `${plural(read.data.totalCount, 'lançamento no intervalo', 'lançamentos no intervalo')}; ${plural(read.data.overdueCount, 'vencido antes de hoje', 'vencidos antes de hoje')}`
            : undefined
        }
      >
        <DateRangeField
          testID="upcoming-window"
          from={staged.from}
          to={staged.to}
          today={today}
          onChange={(range) => setStaged((s) => ({ ...s, ...range }))}
        />
        {staged.from && staged.to && !stagedOk ? (
          <AppText variant="helper">Escolha um período em ordem, de até 366 dias.</AppText>
        ) : null}
        <FormField label="Conta" optional>
          <Select
            testID="upcoming-account"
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
        <FormField label="Recebível" optional>
          <Select
            testID="upcoming-instrument"
            options={withAll(
              INSTRUMENTS.map((value) => ({ value, label: settlementInstrumentLabels[value] })),
              'Todos',
            )}
            value={staged.instrument ?? ALL}
            onValueChange={(value) =>
              setStaged((s) => ({ ...s, instrument: fromAll(value) as InstrumentFilter | null }))
            }
          />
        </FormField>
      </FilterBar>
      {!valid ? (
        <Notice
          kind="danger"
          testID="upcoming-invalid"
          title="Filtro inválido. Escolha datas válidas, em ordem, com até 366 dias."
        />
      ) : (
        <ReportState
          read={read}
          testID="upcoming"
          loadingLabel="Carregando os valores a receber…"
          errorTitle="Não foi possível carregar os valores a receber."
        >
          {(report) => {
            const asOf = dateOf(report.asOfDate);
            const moved = asOf !== null && asOf !== today;
            return (
              <>
                <PageScope
                  testID="upcoming-scope"
                  text={`Vencimentos de ${dayText(report.dueDateFrom)} a ${dayText(report.dueDateTo)} · posição em ${dayText(report.asOfDate)}`}
                />
                {moved ? (
                  <Notice
                    kind="warning"
                    testID="upcoming-day-changed"
                    title="A data da filial mudou. Confira o período antes de continuar."
                    actions={
                      <Button
                        label="Usar período de hoje"
                        variant="secondary"
                        onPress={() =>
                          setStaged((s) => ({ ...s, from: asOf, to: addDays(asOf, 13) }))
                        }
                      />
                    }
                  />
                ) : null}
                <BankPositionNotice
                  complete={report.postedReports.bankPositionComplete}
                  testID="upcoming-bank-position"
                />
                {!report.isConfigured ? (
                  <EmptyState
                    kind="setup-needed"
                    testID="upcoming-not-configured"
                    statement="Nenhum tipo de transação está classificado como cartão ou cheque."
                    explanation="Classifique os tipos em Categorias e tipos. Isto não significa que não haja nada a receber."
                    primary={
                      <Button
                        label="Configurar tipos"
                        role="link"
                        testID="upcoming-configure"
                        onPress={() => open(categoriesPath())}
                      />
                    }
                  />
                ) : (
                  <>
                    <SummaryStrip
                      testID="upcoming-summary"
                      items={[
                        { label: 'Lançamentos no intervalo', value: count(report.totalCount) },
                        { label: 'A receber no intervalo', value: money(report.totalValue) },
                        ...[...report.byInstrument]
                          .sort(
                            (a, b) => instrumentOrder(a.instrument) - instrumentOrder(b.instrument),
                          )
                          .map((item) => ({
                            label: settlementInstrumentLabels[item.instrument],
                            value: money(item.value),
                            caption: plural(item.count, 'lançamento', 'lançamentos'),
                          })),
                      ]}
                    />
                    <AppText variant="body-strong" testID="upcoming-overdue" selectable>
                      {`Vencidos antes de ${dayText(report.asOfDate)}: ${count(report.overdueCount)} · ${money(report.overdueValue)}`}
                    </AppText>
                    <Explanation testID="upcoming-meaning">
                      {`Os vencidos usam os mesmos filtros, em qualquer data anterior a hoje, e não se somam ao intervalo. ${WHOLE_FILTER} Cartões a receber até o repasse. Cheques considerados pagos no depósito; isso não comprova compensação ou conciliação bancária.`}
                    </Explanation>
                    {report.totalCount === 0 ? (
                      <EmptyState
                        kind={filtered ? 'no-matches' : 'all-clear'}
                        testID="upcoming-empty"
                        statement={
                          filtered
                            ? 'Nenhum lançamento neste filtro.'
                            : report.overdueCount === 0
                              ? 'Nada a receber neste intervalo e nenhum vencido antes de hoje.'
                              : 'Nenhum vencimento neste intervalo.'
                        }
                        primary={
                          filtered ? (
                            <Button
                              label="Limpar filtros"
                              variant="secondary"
                              onPress={() =>
                                apply({
                                  from: params.from,
                                  to: params.to,
                                  accountId: null,
                                  instrument: null,
                                })
                              }
                            />
                          ) : undefined
                        }
                      />
                    ) : (
                      <ReportRows focusId={params.focus} loaded testID="upcoming-rows">
                        {report.items.map((row) => {
                          const due = dateOf(row.dueDate);
                          const overdue = due !== null && asOf !== null && due < asOf;
                          return (
                            <ReportRow
                              key={row.transactionId}
                              id={row.transactionId}
                              testID={`upcoming-row-${row.transactionId}`}
                              highlight={params.focus === row.transactionId}
                              title={`Vencimento ${dayText(row.dueDate)} · ${money(row.outstandingValue)}`}
                              badges={
                                <>
                                  <Badge
                                    kind="status"
                                    domain="settlement-instrument"
                                    value={row.instrument}
                                    context="Recebível"
                                  />
                                  <Badge
                                    kind="feedback"
                                    tone={overdue ? 'warning' : 'neutral'}
                                    label={overdue ? 'Vencido' : 'A receber'}
                                  />
                                </>
                              }
                              lines={[
                                `${row.accountName} · ${row.transactionTypeName}`,
                                `${row.clientName ?? 'Sem cliente'} · registrado em ${dayText(row.date)}`,
                              ]}
                              facts={[
                                { label: 'Vencimento', value: dayText(row.dueDate) },
                                { label: 'A receber', value: money(row.outstandingValue) },
                                { label: 'Valor original', value: money(row.value) },
                                {
                                  label: 'Recebível',
                                  value: settlementInstrumentLabels[row.instrument],
                                },
                                { label: 'Conta', value: row.accountName },
                                { label: 'Tipo de transação', value: row.transactionTypeName },
                                { label: 'Cliente', value: row.clientName ?? 'Sem cliente' },
                                { label: 'Data da transação', value: dayText(row.date) },
                                {
                                  label: 'Plano',
                                  value: row.originTransactionId
                                    ? 'Parcela de um plano'
                                    : 'Sem plano',
                                },
                              ]}
                              links={[
                                {
                                  label: 'Abrir transação',
                                  accessibilityLabel: `Abrir transação, ${row.transactionTypeName}, ${row.accountName}, vencimento ${dayText(row.dueDate)}, ${money(row.outstandingValue)}`,
                                  testID: `upcoming-open-${row.transactionId}`,
                                  onPress: () =>
                                    open(transactionPath(row.transactionId), row.transactionId),
                                },
                                ...(row.originTransactionId
                                  ? [
                                      {
                                        label: 'Abrir plano completo',
                                        accessibilityLabel: `Abrir plano completo da parcela com vencimento ${dayText(row.dueDate)}`,
                                        testID: `upcoming-plan-${row.transactionId}`,
                                        onPress: () =>
                                          open(
                                            planPath(row.originTransactionId!),
                                            row.transactionId,
                                          ),
                                      },
                                    ]
                                  : []),
                              ]}
                            />
                          );
                        })}
                      </ReportRows>
                    )}
                    <ReportPager
                      testID="upcoming-pager"
                      page={page}
                      pageSize={pageSize}
                      envelope={report}
                      listName="Valores a receber"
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
              </>
            );
          }}
        </ReportState>
      )}
    </>
  );
}
