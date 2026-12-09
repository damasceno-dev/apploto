import { type ReactNode } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  getReportManagementOverview,
  type OverviewSectionStatus,
  type ResponseManagementOverviewJson,
} from '@loto/api';
import {
  accountTypeLabels,
  agingBucketLabels,
  dailyCloseStatusLabels,
  formatDecimal,
  formatSignedDuration,
  formatWallDateTime,
  settlementInstrumentLabels,
} from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import { useTheme } from '@/theme/provider';
import { AppText, Badge, Button, Disclosure, FilterBar, FormField, MonthField, Notice } from '@/ui';
import {
  Explanation,
  ReportRow,
  ReportRows,
  ReportState,
  count,
  instantText,
  money,
  plural,
  signedMoney,
  useApplyFilters,
  useOpenFromReport,
  useReport,
  useReturnTarget,
  useStaged,
  varianceText,
} from './common';
import {
  agingPath,
  categoriesPath,
  chequesPath,
  closeLinkLabel,
  closePath,
  compareMonth,
  dateOf,
  dayText,
  fiadoPath,
  hoursPath,
  instrumentOrder,
  ledgerPath,
  monthClosePath,
  monthFieldText,
  monthFinancialPath,
  monthOf,
  monthParam,
  monthText,
  neverLocked,
  operatorTransactionsPath,
  planPath,
  queuePath,
  receivablesPath,
  sameMonth,
  transactionPath,
  variancePath,
  type MonthRef,
} from './contracts';
import { BankPositionNotice } from './upcoming';

const hours = (value: number) => `${formatDecimal(value)} h`;
const preview = (shown: number, total: number, limit: number) =>
  `Mostrando ${count(shown)} de ${count(total)}; limite ${count(limit)}.`;
const window = (from: string, to: string) =>
  from.slice(0, 10) === to.slice(0, 10) ? dayText(from) : `${dayText(from)} a ${dayText(to)}`;
const person = (user?: string | null, operator?: string | null, missing = '—') =>
  user ? `${user}${operator ? ` · ${operator}` : ''}` : (operator ?? missing);

/** One ruled Dashboard region: heading, the section's own response status, its window and content. */
function Section({
  id,
  title,
  status,
  scope,
  emptyText,
  children,
  links,
}: {
  id: string;
  title: string;
  status: OverviewSectionStatus;
  scope: string;
  /** Shown instead of the figures for an Empty section; context and links stay. */
  emptyText: string;
  children: ReactNode;
  links?: ReactNode;
}) {
  const { colors } = useTheme();
  // A section's own links return to the section they were opened from.
  const register = useReturnTarget();
  return (
    <View
      ref={(view) => register(id, view)}
      testID={`dashboard-${id}`}
      style={{
        gap: spacing.stack.sm,
        paddingTop: spacing.stack.md,
        borderTopWidth: spacing.size['border-width'],
        borderTopColor: colors.sem.border.subtle,
      }}
    >
      <AppText variant="section-title" accessibilityRole="header">
        {title}
      </AppText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
        <Badge kind="status" domain="overview-section-status" value={status} context="Situação" />
      </View>
      <AppText variant="helper" tone="secondary" testID={`dashboard-${id}-scope`}>
        {scope}
      </AppText>
      {status === 'Empty' ? <AppText testID={`dashboard-${id}-empty`}>{emptyText}</AppText> : null}
      {children}
      {links}
    </View>
  );
}
const Line = ({ children, testID }: { children: string; testID?: string }) => (
  <AppText variant="body" selectable testID={testID}>
    {children}
  </AppText>
);

/**
 * Dashboard: one whole read-only snapshot of every manager report, each region linking to its full
 * report with the region's own window and ids. It never approves, locks, pays or edits, and the
 * Work Queue stays the management home.
 */
export function DashboardReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{ year?: string; month?: string; focus?: string }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const current = monthOf(today);
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const explicit = params.year !== undefined || params.month !== undefined;
  const ref = monthParam(today, params.year, params.month);
  const [staged, setStaged] = useStaged<MonthRef | null>(`${ref?.year}-${ref?.month}`, ref);
  const read = useReport<ResponseManagementOverviewJson>(
    'management-overview',
    [explicit ? ref?.year : null, explicit ? ref?.month : null],
    async (signal) =>
      (
        await getReportManagementOverview(
          explicit && ref ? { Year: ref.year, Month: ref.month } : undefined,
          { client, signal },
        )
      ).data,
    ref !== null,
  );
  return (
    <>
      <FilterBar
        title="Mês do Dashboard"
        testID="dashboard-filters"
        appliedSummary={[ref ? monthText(ref) : 'Mês inválido']}
        activeCount={explicit ? 1 : 0}
        dirty={!!staged && !!ref && !sameMonth(staged, ref)}
        applying={read.phase === 'updating'}
        onApply={() => {
          if (staged) apply({ year: staged.year, month: staged.month });
        }}
        onClear={() => apply({ year: null, month: null })}
        resultAnnouncement={
          read.fresh && read.data
            ? `Dashboard atualizado — ${monthText({ year: read.data.year, month: read.data.month })}; posição em ${dayText(read.data.asOfDate)}`
            : undefined
        }
      >
        <FormField
          label="Mês"
          helper="O mês muda só as seções mensais; hoje é sempre a data da filial."
        >
          <MonthField
            testID="dashboard-month"
            value={staged}
            reference={current}
            onValueChange={setStaged}
          />
        </FormField>
      </FilterBar>
      <Button
        label="Atualizar"
        variant="secondary"
        testID="dashboard-refresh"
        disabled={read.phase === 'loading' || read.phase === 'updating'}
        onPress={read.refetch}
      />
      {!ref ? (
        <Notice
          kind="danger"
          testID="dashboard-invalid"
          title="Mês inválido. Informe ano e mês juntos, ou nenhum dos dois."
        />
      ) : (
        <ReportState
          read={read}
          testID="dashboard"
          loadingLabel="Carregando o Dashboard…"
          errorTitle="Não foi possível carregar o Dashboard."
        >
          {(o) => {
            const month: MonthRef = { year: o.year, month: o.month };
            const reconciliation = o.reconciliation;
            const lockLabel = reconciliation.isMonthLocked
              ? 'Bloqueado'
              : !reconciliation.isMonthElapsed
                ? 'Mês em andamento'
                : 'Encerrado, não bloqueado';
            const blockers =
              reconciliation.unapprovedCloseBlockerCount +
              reconciliation.draftTransactionBlockerCount +
              reconciliation.missingExpectedCloseBlockerCount;
            const recentMonths = [monthOf(dateOf(o.recentCloses.dateFrom)!)];
            const recentEnd = monthOf(dateOf(o.recentCloses.dateTo)!);
            if (compareMonth(recentMonths[0]!, recentEnd) !== 0) recentMonths.push(recentEnd);
            const asOf = o.asOfDate.slice(0, 10);
            const monthWindowOf = (from: string, to: string) => ({
              from: dateOf(from)!,
              to: dateOf(to)!,
            });
            return (
              <ReportRows focusId={params.focus} loaded testID="dashboard-rows">
                <AppText variant="section-title" testID="dashboard-scope">
                  {`${monthText(month)} · ${dayText(o.monthDateFrom)} a ${dayText(o.monthDateTo)}${o.isPartialMonth ? ` · mês parcial até ${dayText(o.monthDateTo)}` : ''}`}
                </AppText>
                <Line testID="dashboard-clock">
                  {`Posição em ${dayText(o.asOfDate)} · atualizado às ${formatWallDateTime(o.branchLocalNow)} (horário da lotérica)`}
                </Line>
                <Disclosure label="Sobre esta atualização" testID="dashboard-about">
                  <AppText variant="helper" selectable>
                    {`Gerado em ${instantText(o.generatedAtUtc) ?? '—'} (horário deste aparelho).`}
                  </AppText>
                  <AppText variant="helper">
                    Todos os blocos usam a mesma atualização. Atualize para ver novos lançamentos.
                  </AppText>
                </Disclosure>
                <BankPositionNotice
                  complete={o.postedReports.bankPositionComplete}
                  testID="dashboard-bank-position"
                />

                <Section
                  id="queue"
                  title="Pendências de hoje"
                  status={o.queue.status}
                  scope={dayText(o.queue.date)}
                  emptyText="Nada pendente na fila de hoje."
                  links={
                    <Button
                      label="Abrir a fila de trabalho"
                      role="link"
                      variant="secondary"
                      testID="dashboard-open-queue"
                      onPress={() => open(queuePath(o.queue.date.slice(0, 10)), 'queue')}
                    />
                  }
                >
                  <Line>{`Para conferir: ${count(o.queue.pendingApprovalCount)} · Rejeitados: ${count(o.queue.rejectedCount)} · Não enviados: ${count(o.queue.notSubmittedCount)}`}</Line>
                  <Line>{`Dias anteriores — enviados: ${count(o.queue.backlogSubmittedCount)} · rejeitados: ${count(o.queue.backlogRejectedCount)} · rascunhos: ${count(o.queue.backlogDraftCount)} · ${o.queue.oldestPendingDate ? `mais antigo em ${dayText(o.queue.oldestPendingDate)}` : 'Sem pendência anterior'}`}</Line>
                  <Line>{`Rascunhos em dias desbloqueados: ${count(o.queue.unlockedDraftTransactionCount)} · Pedidos de vínculo: ${count(o.queue.pendingOperatorLinkRequestCount)}`}</Line>
                </Section>

                <Section
                  id="recent"
                  title="Fechamentos recentes"
                  status={o.recentCloses.status}
                  scope={window(o.recentCloses.dateFrom, o.recentCloses.dateTo)}
                  emptyText="Nenhum fechamento nos últimos sete dias."
                  links={
                    <>
                      {recentMonths.map((m) => (
                        <Button
                          key={`${m.year}-${m.month}`}
                          label={`Ver fechamento mensal de ${monthText(m)}`}
                          role="link"
                          variant="secondary"
                          testID={`dashboard-recent-month-${m.year}-${m.month}`}
                          onPress={() => open(monthClosePath(m), 'recent')}
                        />
                      ))}
                    </>
                  }
                >
                  <Line>{`Fechamentos: ${count(o.recentCloses.totalCount)} · rascunho ${count(o.recentCloses.draftCount)} · enviados ${count(o.recentCloses.submittedCount)} · aprovados ${count(o.recentCloses.approvedCount)} · rejeitados ${count(o.recentCloses.rejectedCount)}`}</Line>
                  {o.recentCloses.items.length ? (
                    <Explanation>
                      {preview(
                        o.recentCloses.items.length,
                        o.recentCloses.totalCount,
                        o.recentCloses.previewLimit,
                      )}
                    </Explanation>
                  ) : null}
                  {o.recentCloses.items.map((row) => (
                    <ReportRow
                      key={row.dailyCloseId}
                      id={`recent-${row.dailyCloseId}`}
                      testID={`dashboard-recent-${row.dailyCloseId}`}
                      highlight={params.focus === `recent-${row.dailyCloseId}`}
                      title={`${dayText(row.date)} · ${row.accountName}`}
                      badges={
                        <>
                          <Badge
                            kind="status"
                            domain="daily-close-status"
                            value={row.status}
                            context="Situação"
                          />
                          {!row.accountActive ? (
                            <Badge kind="feedback" tone="neutral" label="Conta inativa" />
                          ) : null}
                        </>
                      }
                      lines={[
                        row.officialVariance === null || row.officialVariance === undefined
                          ? 'Sem diferença oficial'
                          : `Diferença oficial: ${varianceText(row.officialVariance)}`,
                        `Registrado por ${person(row.recordedByUserName, row.recordedByOperatorName)}`,
                        `Enviado por ${person(row.submittedByUserName, row.submittedByOperatorName, 'Não enviado')}`,
                      ]}
                      links={[
                        {
                          label: closeLinkLabel(row.status),
                          accessibilityLabel: `${closeLinkLabel(row.status)} — ${row.accountName}, ${dayText(row.date)}, ${dailyCloseStatusLabels[row.status]}`,
                          testID: `dashboard-recent-open-${row.dailyCloseId}`,
                          onPress: () =>
                            open(
                              closePath(row.dailyCloseId, row.status),
                              `recent-${row.dailyCloseId}`,
                            ),
                        },
                      ]}
                    />
                  ))}
                </Section>

                <Section
                  id="variance"
                  title="Diferença de caixa do mês"
                  status={o.cashVariance.status}
                  scope={window(o.cashVariance.dateFrom, o.cashVariance.dateTo)}
                  emptyText="Nenhuma diferença oficial neste período."
                  links={
                    <Button
                      label="Ver diferenças de caixa do período"
                      role="link"
                      variant="secondary"
                      testID="dashboard-open-variance"
                      onPress={() =>
                        open(
                          variancePath(
                            monthWindowOf(o.cashVariance.dateFrom, o.cashVariance.dateTo),
                          ),
                          'variance',
                        )
                      }
                    />
                  }
                >
                  {o.cashVariance.status !== 'Empty' ? (
                    <>
                      <Line>{`Total: ${varianceText(o.cashVariance.totalVariance)} · Média: ${varianceText(o.cashVariance.meanVariance)}`}</Line>
                      <Line>{`Maior: ${varianceText(o.cashVariance.maxVariance)} · Menor: ${varianceText(o.cashVariance.minVariance)}`}</Line>
                    </>
                  ) : null}
                  <Line>{`Diferenças oficiais: ${count(o.cashVariance.totalCount)} · enviados ${count(o.cashVariance.submittedCount)} · aprovados ${count(o.cashVariance.approvedCount)} · rejeitados ${count(o.cashVariance.rejectedCount)}`}</Line>
                  {o.cashVariance.largestVariances.length ? (
                    <Explanation>
                      {`Maiores diferenças. ${preview(o.cashVariance.largestVariances.length, o.cashVariance.totalCount, o.cashVariance.previewLimit)}`}
                    </Explanation>
                  ) : null}
                  {o.cashVariance.largestVariances.map((row) => (
                    <ReportRow
                      key={row.dailyCloseId}
                      id={`variance-${row.dailyCloseId}`}
                      testID={`dashboard-variance-${row.dailyCloseId}`}
                      highlight={params.focus === `variance-${row.dailyCloseId}`}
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
                      links={[
                        {
                          label: closeLinkLabel(row.dailyCloseStatus),
                          accessibilityLabel: `${closeLinkLabel(row.dailyCloseStatus)} — ${row.accountName}, ${dayText(row.date)}`,
                          testID: `dashboard-variance-open-${row.dailyCloseId}`,
                          onPress: () =>
                            open(
                              closePath(row.dailyCloseId, row.dailyCloseStatus),
                              `variance-${row.dailyCloseId}`,
                            ),
                        },
                      ]}
                    />
                  ))}
                </Section>

                <Section
                  id="reconciliation"
                  title="Fechamento do mês"
                  status={reconciliation.status}
                  scope={`${monthFieldText({ year: reconciliation.year, month: reconciliation.month })} · ${window(reconciliation.dateFrom, reconciliation.dateTo)}`}
                  emptyText="Nenhum fechamento ou transação neste mês."
                  links={
                    <Button
                      label="Abrir o fechamento mensal"
                      role="link"
                      variant="secondary"
                      testID="dashboard-open-month-close"
                      onPress={() =>
                        open(
                          monthClosePath({
                            year: reconciliation.year,
                            month: reconciliation.month,
                          }),
                          'reconciliation',
                        )
                      }
                    />
                  }
                >
                  <Line testID="dashboard-reconciliation-state">
                    {`${lockLabel}${reconciliation.isMonthLocked || !reconciliation.isMonthElapsed ? '' : reconciliation.lockReady ? ' · Pronto para bloquear' : ` · ${plural(blockers, 'bloqueio', 'bloqueios')}`}`}
                  </Line>
                  <Line>
                    {neverLocked(reconciliation.lockDate)
                      ? 'Nunca bloqueado.'
                      : `Data de bloqueio ${dayText(reconciliation.lockDate)}.`}
                  </Line>
                  <Line>{`Fechamentos não aprovados: ${count(reconciliation.unapprovedCloseBlockerCount)} · Dias com rascunhos: ${count(reconciliation.draftTransactionBlockerCount)} · Movimento sem fechamento: ${count(reconciliation.missingExpectedCloseBlockerCount)}`}</Line>
                  <Explanation>A verificação final é feita no bloqueio.</Explanation>
                </Section>

                <Section
                  id="fiado"
                  title="Fiado — posição de hoje"
                  status={o.fiado.status}
                  scope={`Posição em ${dayText(o.fiado.asOfDate)}`}
                  emptyText="Nenhum cliente com saldo fiado hoje."
                  links={
                    <>
                      <Button
                        label="Ver saldo fiado"
                        role="link"
                        variant="secondary"
                        testID="dashboard-open-fiado"
                        onPress={() => open(fiadoPath(o.fiado.asOfDate.slice(0, 10)), 'fiado')}
                      />
                      <Button
                        label="Ver fiado por idade"
                        role="link"
                        variant="secondary"
                        testID="dashboard-open-aging"
                        onPress={() => open(agingPath(o.fiado.asOfDate.slice(0, 10)), 'fiado')}
                      />
                    </>
                  }
                >
                  {o.fiado.status !== 'Empty' ? (
                    <>
                      <Line>{`Clientes com saldo: ${count(o.fiado.totalCount)}`}</Line>
                      <Line>{`Dívidas em aberto: ${money(o.fiado.totalDebt)} · ${plural(o.fiado.debtorCount, 'cliente', 'clientes')}`}</Line>
                      <Line>{`Crédito dos clientes: ${money(o.fiado.totalCredit)} · ${plural(o.fiado.creditorCount, 'cliente', 'clientes')}`}</Line>
                      <Line>{`Em aberto por idade: ${money(o.fiado.agingOutstandingTotal)} · ${o.fiado.oldestUnpaidDate ? `venda mais antiga em aberto em ${dayText(o.fiado.oldestUnpaidDate)}` : 'Sem venda em aberto'}`}</Line>
                      {o.fiado.agingByBucket.map((bucket) => (
                        <Line key={bucket.bucket}>
                          {`${agingBucketLabels[bucket.bucket]}: ${money(bucket.value)} · ${plural(bucket.rowCount, 'venda', 'vendas')}`}
                        </Line>
                      ))}
                    </>
                  ) : null}
                  {o.fiado.topDebtors.length ? (
                    <Explanation>
                      {`Maiores dívidas. ${preview(o.fiado.topDebtors.length, o.fiado.debtorCount, o.fiado.previewLimit)}`}
                    </Explanation>
                  ) : null}
                  {o.fiado.topDebtors.map((row) => (
                    <ReportRow
                      key={row.clientId}
                      id={`fiado-${row.clientId}`}
                      testID={`dashboard-fiado-${row.clientId}`}
                      highlight={params.focus === `fiado-${row.clientId}`}
                      title={row.clientName}
                      lines={[`${money(row.outstandingTotal)} · em aberto`]}
                      links={[
                        {
                          label: `Ver saldo de ${row.clientName}`,
                          testID: `dashboard-fiado-balance-${row.clientId}`,
                          onPress: () =>
                            open(fiadoPath(asOf, row.clientId, 'debt'), `fiado-${row.clientId}`),
                        },
                        {
                          label: 'Ver por idade',
                          accessibilityLabel: `Ver fiado por idade de ${row.clientName}`,
                          testID: `dashboard-fiado-aging-${row.clientId}`,
                          onPress: () =>
                            open(agingPath(asOf, row.clientId), `fiado-${row.clientId}`),
                        },
                      ]}
                    />
                  ))}
                </Section>

                <Section
                  id="cheques"
                  title="Cheques em aberto"
                  status={o.openCheques.status}
                  scope={`Posição em ${dayText(o.openCheques.asOfDate)}`}
                  emptyText="Nenhum cheque em aberto hoje."
                  links={
                    <Button
                      label="Ver cheques em aberto"
                      role="link"
                      variant="secondary"
                      testID="dashboard-open-cheques"
                      onPress={() =>
                        open(chequesPath(o.openCheques.asOfDate.slice(0, 10)), 'cheques')
                      }
                    />
                  }
                >
                  {o.openCheques.status !== 'Empty' ? (
                    <>
                      <Line>{`Grupos em aberto: ${count(o.openCheques.totalCount)} · lançamentos em aberto: ${count(o.openCheques.openRowCount)} · total ${money(o.openCheques.outstandingTotal)}`}</Line>
                      <Line>
                        {o.openCheques.oldestOpenDueDate
                          ? `Vencimento em aberto mais antigo: ${dayText(o.openCheques.oldestOpenDueDate)}`
                          : 'Sem vencimento em aberto'}
                      </Line>
                      {o.openCheques.byBucket.map((bucket) => (
                        <Line key={bucket.bucket}>
                          {`${agingBucketLabels[bucket.bucket]}: ${money(bucket.value)} · ${plural(bucket.rowCount, 'lançamento', 'lançamentos')}`}
                        </Line>
                      ))}
                    </>
                  ) : null}
                  {o.openCheques.items.length ? (
                    <Explanation>
                      {`Grupos mais antigos. ${preview(o.openCheques.items.length, o.openCheques.totalCount, o.openCheques.previewLimit)}`}
                    </Explanation>
                  ) : null}
                  {o.openCheques.items.map((row) => {
                    const id = `cheque-${row.originTransactionId ?? row.oldestOpenTransactionId}`;
                    return (
                      <ReportRow
                        key={id}
                        id={id}
                        testID={`dashboard-${id}`}
                        highlight={params.focus === id}
                        title={`${row.clientName ?? 'Sem cliente'} · ${money(row.outstandingTotal)}`}
                        badges={
                          <>
                            <Badge
                              kind="status"
                              domain="aging-bucket"
                              value={row.oldestOpenBucket}
                            />
                            {!row.originTransactionId ? (
                              <Badge kind="feedback" tone="neutral" label="Cheque avulso" />
                            ) : null}
                          </>
                        }
                        lines={[
                          `${count(row.openRowCount)}/${count(row.totalRowCount)} em aberto · vencimento mais antigo ${dayText(row.oldestOpenDueDate)}`,
                          row.accountName,
                        ]}
                        links={[
                          row.originTransactionId
                            ? {
                                label: 'Abrir plano completo',
                                testID: `dashboard-cheque-open-${id}`,
                                onPress: () => open(planPath(row.originTransactionId!), id),
                              }
                            : {
                                label: 'Abrir transação',
                                testID: `dashboard-cheque-open-${id}`,
                                onPress: () =>
                                  open(transactionPath(row.oldestOpenTransactionId), id),
                              },
                        ]}
                      />
                    );
                  })}
                </Section>

                <Section
                  id="upcoming"
                  title="A receber"
                  status={o.upcomingSettlements.status}
                  scope={`Vencimentos de ${window(o.upcomingSettlements.dueDateFrom, o.upcomingSettlements.dueDateTo)} · posição em ${dayText(o.upcomingSettlements.asOfDate)}`}
                  emptyText="Nenhum vencimento neste intervalo."
                  links={
                    <>
                      <Button
                        label={`Ver a receber de ${window(o.upcomingSettlements.dueDateFrom, o.upcomingSettlements.dueDateTo)}`}
                        role="link"
                        variant="secondary"
                        testID="dashboard-open-upcoming"
                        onPress={() =>
                          open(
                            receivablesPath(
                              monthWindowOf(
                                o.upcomingSettlements.dueDateFrom,
                                o.upcomingSettlements.dueDateTo,
                              ),
                            ),
                            'upcoming',
                          )
                        }
                      />
                      {o.upcomingSettlements.status === 'NotConfigured' ? (
                        <Button
                          label="Configurar tipos"
                          role="link"
                          variant="secondary"
                          testID="dashboard-upcoming-configure"
                          onPress={() => open(categoriesPath(), 'upcoming')}
                        />
                      ) : null}
                    </>
                  }
                >
                  {o.upcomingSettlements.status === 'NotConfigured' ? (
                    <Line testID="dashboard-upcoming-not-configured">
                      Nenhum tipo de transação está classificado como cartão ou cheque.
                    </Line>
                  ) : (
                    <>
                      {o.upcomingSettlements.status !== 'Empty' ? (
                        <>
                          <Line>{`No intervalo: ${count(o.upcomingSettlements.totalCount)} · ${money(o.upcomingSettlements.totalValue)}`}</Line>
                          {[...o.upcomingSettlements.byInstrument]
                            .sort(
                              (a, b) =>
                                instrumentOrder(a.instrument) - instrumentOrder(b.instrument),
                            )
                            .map((item) => (
                              <Line key={item.instrument}>
                                {`${settlementInstrumentLabels[item.instrument]}: ${count(item.count)} · ${money(item.value)}`}
                              </Line>
                            ))}
                        </>
                      ) : null}
                      <Line testID="dashboard-upcoming-overdue">
                        {`Vencidos antes de hoje: ${count(o.upcomingSettlements.overdueCount)} · ${money(o.upcomingSettlements.overdueValue)}`}
                      </Line>
                      <Explanation>
                        Os vencidos não se somam ao intervalo nem aos cheques em aberto.
                      </Explanation>
                    </>
                  )}
                  {o.upcomingSettlements.items.length ? (
                    <Explanation>
                      {preview(
                        o.upcomingSettlements.items.length,
                        o.upcomingSettlements.totalCount,
                        o.upcomingSettlements.previewLimit,
                      )}
                    </Explanation>
                  ) : null}
                  {o.upcomingSettlements.items.map((row) => (
                    <ReportRow
                      key={row.transactionId}
                      id={`upcoming-${row.transactionId}`}
                      testID={`dashboard-upcoming-${row.transactionId}`}
                      highlight={params.focus === `upcoming-${row.transactionId}`}
                      title={`Vencimento ${dayText(row.dueDate)} · ${money(row.outstandingValue)}`}
                      badges={
                        <Badge
                          kind="status"
                          domain="settlement-instrument"
                          value={row.instrument}
                          context="Recebível"
                        />
                      }
                      lines={[
                        `${row.accountName} · ${row.transactionTypeName}`,
                        `${row.clientName ?? 'Sem cliente'} · registrado em ${dayText(row.date)}`,
                      ]}
                      links={[
                        {
                          label: 'Abrir transação',
                          accessibilityLabel: `Abrir transação, ${row.transactionTypeName}, vencimento ${dayText(row.dueDate)}, ${money(row.outstandingValue)}`,
                          testID: `dashboard-upcoming-open-${row.transactionId}`,
                          onPress: () =>
                            open(
                              transactionPath(row.transactionId),
                              `upcoming-${row.transactionId}`,
                            ),
                        },
                        ...(row.originTransactionId
                          ? [
                              {
                                label: 'Abrir plano completo',
                                testID: `dashboard-upcoming-plan-${row.transactionId}`,
                                onPress: () =>
                                  open(
                                    planPath(row.originTransactionId!),
                                    `upcoming-${row.transactionId}`,
                                  ),
                              },
                            ]
                          : []),
                      ]}
                    />
                  ))}
                </Section>

                <Section
                  id="accounts"
                  title="Movimento das contas hoje"
                  status={o.accountActivity.status}
                  scope={dayText(o.accountActivity.date)}
                  emptyText="Nenhuma conta com movimento hoje."
                >
                  <Explanation>Valores por conta; não somam entre contas.</Explanation>
                  {o.accountActivity.items.length ? (
                    <Explanation>
                      {preview(
                        o.accountActivity.items.length,
                        o.accountActivity.totalCount,
                        o.accountActivity.previewLimit,
                      )}
                    </Explanation>
                  ) : null}
                  {o.accountActivity.items.map((row) => (
                    <ReportRow
                      key={row.accountId}
                      id={`account-${row.accountId}`}
                      testID={`dashboard-account-${row.accountId}`}
                      highlight={params.focus === `account-${row.accountId}`}
                      title={row.accountName}
                      badges={
                        <>
                          <Badge
                            kind="feedback"
                            tone="neutral"
                            label={accountTypeLabels[row.accountType]}
                            context="Tipo de conta"
                          />
                          {!row.isActive ? (
                            <Badge kind="feedback" tone="neutral" label="Inativa" />
                          ) : null}
                        </>
                      }
                      lines={[
                        `Entradas ${money(row.totalIn)} · Saídas ${money(row.totalOut)} · Líquido ${signedMoney(row.net)}`,
                        `Ativos: ${count(row.activeCount)} · Rascunhos (fora dos valores): ${count(row.draftCount)}`,
                        row.lastActivityDate
                          ? `Último lançamento ativo em ${dayText(row.lastActivityDate)}`
                          : 'Sem lançamento ativo anterior',
                      ]}
                      links={[
                        {
                          label: 'Ver movimento de hoje',
                          accessibilityLabel: `Ver movimento de ${row.accountName} em ${dayText(o.accountActivity.date)}`,
                          testID: `dashboard-account-open-${row.accountId}`,
                          onPress: () => {
                            const date = dateOf(o.accountActivity.date)!;
                            open(
                              ledgerPath(row.accountId, { from: date, to: date }),
                              `account-${row.accountId}`,
                            );
                          },
                        },
                      ]}
                    />
                  ))}
                </Section>

                <Section
                  id="operators"
                  title="Registros por operador hoje"
                  status={o.operatorActivity.status}
                  scope={dayText(o.operatorActivity.date)}
                  emptyText="Nenhum registro por operador hoje."
                >
                  <Explanation>
                    Volume registrado, não receita nem responsabilidade pelo fechamento.
                  </Explanation>
                  {o.operatorActivity.items.length ? (
                    <Explanation>
                      {preview(
                        o.operatorActivity.items.length,
                        o.operatorActivity.totalCount,
                        o.operatorActivity.previewLimit,
                      )}
                    </Explanation>
                  ) : null}
                  {o.operatorActivity.items.map((row) => (
                    <ReportRow
                      key={row.operatorId}
                      id={`operator-${row.operatorId}`}
                      testID={`dashboard-operator-${row.operatorId}`}
                      highlight={params.focus === `operator-${row.operatorId}`}
                      title={row.operatorName}
                      badges={
                        !row.isActive ? (
                          <Badge kind="feedback" tone="neutral" label="Inativo" />
                        ) : undefined
                      }
                      lines={[
                        `${plural(row.transactionCount, 'transação', 'transações')} · entradas ${money(row.totalIn)} · saídas ${money(row.totalOut)}`,
                        `Dos quais, automáticos: ${count(row.generatedCount)} · entradas ${money(row.generatedIn)} · saídas ${money(row.generatedOut)}`,
                      ]}
                      links={[
                        {
                          label: 'Ver transações de hoje',
                          accessibilityLabel: `Ver transações de ${row.operatorName} em ${dayText(o.operatorActivity.date)}`,
                          testID: `dashboard-operator-open-${row.operatorId}`,
                          onPress: () =>
                            open(
                              operatorTransactionsPath(
                                row.operatorId,
                                o.operatorActivity.date.slice(0, 10),
                              ),
                              `operator-${row.operatorId}`,
                            ),
                        },
                      ]}
                    />
                  ))}
                </Section>

                <Section
                  id="hours"
                  title="Horas do mês"
                  status={o.hours.status}
                  scope={window(o.hours.dateFrom, o.hours.dateTo)}
                  emptyText="Nenhum registro de horas neste período."
                  links={
                    <Button
                      label="Ver banco de horas da equipe"
                      role="link"
                      variant="secondary"
                      testID="dashboard-open-hours"
                      onPress={() =>
                        open(hoursPath(monthWindowOf(o.hours.dateFrom, o.hours.dateTo)), 'hours')
                      }
                    />
                  }
                >
                  {o.hours.status !== 'Empty' ? (
                    <>
                      <Line>{`Operadores: ${count(o.hours.totalCount)} · Em turno agora: ${count(o.hours.liveNowCount)} · Dias com saída não registrada: ${count(o.hours.unresolvedOpenCount)}${o.hours.containsInProgress ? ' · Provisório' : ''}`}</Line>
                      <Line>{`Saldos positivos: ${count(o.hours.positiveBalanceCount)} · ${formatSignedDuration(o.hours.positiveBalanceHours)}`}</Line>
                      <Line>{`Saldos negativos: ${count(o.hours.negativeBalanceCount)} · ${formatSignedDuration(o.hours.negativeBalanceHours)}`}</Line>
                    </>
                  ) : null}
                  {o.hours.mostBehind.length ? (
                    <Explanation>
                      {`Menores saldos. ${preview(o.hours.mostBehind.length, o.hours.totalCount, o.hours.previewLimit)}`}
                    </Explanation>
                  ) : null}
                  {o.hours.mostBehind.map((row) => (
                    <ReportRow
                      key={row.operatorId}
                      id={`hours-${row.operatorId}`}
                      testID={`dashboard-hours-${row.operatorId}`}
                      highlight={params.focus === `hours-${row.operatorId}`}
                      title={row.operatorName}
                      badges={
                        !row.isActive ? (
                          <Badge kind="feedback" tone="neutral" label="Inativo" />
                        ) : undefined
                      }
                      lines={[
                        `Horas ${hours(row.totalHours)} · saldo ${formatSignedDuration(row.totalBalanceHours)}${row.containsInProgress ? ' · provisório' : ''}`,
                      ]}
                      links={[
                        {
                          label: 'Ver banco de horas',
                          accessibilityLabel: `Ver banco de horas de ${row.operatorName}`,
                          testID: `dashboard-hours-open-${row.operatorId}`,
                          onPress: () =>
                            open(
                              hoursPath(
                                monthWindowOf(o.hours.dateFrom, o.hours.dateTo),
                                row.operatorId,
                              ),
                              `hours-${row.operatorId}`,
                            ),
                        },
                      ]}
                    />
                  ))}
                </Section>

                <Section
                  id="financial"
                  title="Financeiro do mês"
                  status={o.monthlyFinancial.status}
                  scope={`${window(o.monthlyFinancial.dateFrom, o.monthlyFinancial.dateTo)}${o.monthlyFinancial.isPartialMonth ? ' · mês parcial' : ''}`}
                  emptyText="Nenhum registro financeiro neste mês."
                  links={
                    <>
                      <Button
                        label="Abrir o relatório financeiro mensal"
                        role="link"
                        variant="secondary"
                        testID="dashboard-open-financial"
                        onPress={() =>
                          open(
                            monthFinancialPath({
                              year: o.monthlyFinancial.year,
                              month: o.monthlyFinancial.month,
                            }),
                            'financial',
                          )
                        }
                      />
                      {!o.monthlyFinancial.isBolaoServiceFeeConfigured ||
                      !o.monthlyFinancial.isSpecialDrawServiceFeeConfigured ||
                      !o.monthlyFinancial.isCommercialLeftoverConfigured ? (
                        <Button
                          label="Configurar tipos"
                          role="link"
                          variant="secondary"
                          testID="dashboard-financial-configure"
                          onPress={() => open(categoriesPath(), 'financial')}
                        />
                      ) : null}
                    </>
                  }
                >
                  <Line>{`Diferença oficial: ${varianceText(o.monthlyFinancial.officialVarianceTotal)} · ${plural(o.monthlyFinancial.officialCloseCount, 'fechamento oficial', 'fechamentos oficiais')}`}</Line>
                  <Line>
                    {o.monthlyFinancial.bolaoServiceFeeTotal === null ||
                    o.monthlyFinancial.bolaoServiceFeeTotal === undefined
                      ? 'Tarifa de bolão não configurada'
                      : `Tarifa de bolão: ${signedMoney(o.monthlyFinancial.bolaoServiceFeeTotal)}`}
                  </Line>
                  <Line>
                    {o.monthlyFinancial.specialDrawServiceFeeTotal === null ||
                    o.monthlyFinancial.specialDrawServiceFeeTotal === undefined
                      ? 'Tarifa especial não configurada'
                      : `Tarifa especial: ${signedMoney(o.monthlyFinancial.specialDrawServiceFeeTotal)}`}
                  </Line>
                  <Line>
                    {o.monthlyFinancial.commercialLeftoverTotal === null ||
                    o.monthlyFinancial.commercialLeftoverTotal === undefined
                      ? 'Sobras não configuradas'
                      : `Sobras (perda comercial): ${signedMoney(o.monthlyFinancial.commercialLeftoverTotal)}`}
                  </Line>
                  <Line>{`Horas apuradas: ${hours(o.monthlyFinancial.hoursTotal)}${o.monthlyFinancial.containsInProgress ? ' · inclui horas provisórias' : ''}`}</Line>
                  <Explanation>Valores distintos; não somam entre si.</Explanation>
                </Section>
              </ReportRows>
            );
          }}
        </ReportState>
      )}
    </>
  );
}
