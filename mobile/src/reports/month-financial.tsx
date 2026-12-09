import { useMemo } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  getReportMonthlyFinancialYearMonth,
  type ResponseMonthlyFinancialReportJson,
  type ResponseMonthlyFinancialTerminalDayJson,
} from '@loto/api';
import {
  dailyCloseStatusLabels,
  formatDecimal,
  formatSignedDuration,
  formatWallDateTime,
  timeEntryStatusLabels,
} from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import { useShell } from '@/shell/provider';
import { spacing } from '@/theme/style';
import { AppText, Badge, Button, Disclosure, EmptyState, Notice, SummaryStrip } from '@/ui';
import {
  Explanation,
  ReportRow,
  ReportRows,
  ReportState,
  count,
  money,
  plural,
  signedMoney,
  useOpenFromReport,
  useReport,
  varianceText,
  varianceTone,
} from './common';
import {
  categoriesPath,
  closeLinkLabel,
  closePath,
  dateOf,
  dayText,
  hoursPath,
  ledgerPath,
  monthFieldText,
  monthFinancialPath,
  monthOf,
  monthText,
  sameMonth,
  shiftMonth,
  type MonthRef,
} from './contracts';
import { BankPositionNotice } from './upcoming';

/** Decimal hours exactly as returned (the server owns hour arithmetic; no local ticking). */
const hours = (value: number) => `${formatDecimal(value)} h`;

const recorder = (row: ResponseMonthlyFinancialTerminalDayJson) =>
  row.dailyCloseId
    ? row.recordedByUserName
      ? `${row.recordedByUserName} · ${row.recordedByOperatorName ?? 'Sem operador vinculado'}`
      : (row.recordedByOperatorName ?? '—')
    : 'Não se aplica — sem fechamento';
const submitter = (row: ResponseMonthlyFinancialTerminalDayJson) =>
  row.dailyCloseId
    ? row.submittedByUserName
      ? `${row.submittedByUserName} · ${row.submittedByOperatorName ?? 'Sem operador vinculado'}`
      : (row.submittedByOperatorName ?? 'Não enviado')
    : 'Não se aplica — sem fechamento';
/** A configured zero is a real figure; an unset marker is never zero. */
const fee = (value: number | null | undefined, rows: number, missing: string) =>
  value === null || value === undefined
    ? missing
    : `${signedOrPlain(value)} · ${rows === 0 ? 'nenhum lançamento' : plural(rows, 'lançamento', 'lançamentos')}`;
const signedOrPlain = (value: number) => (value < 0 ? signedMoney(value) : money(value));

/**
 * Monthly financial report: official variance, the bolão and special-draw fees, commercial
 * leftovers and hours — separate figures side by side, never added together and never a profit.
 */
export function MonthFinancialReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const open = useOpenFromReport();
  const params = useLocalSearchParams<{ year?: string; month?: string; focus?: string }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const current = monthOf(today);
  const year = Number(params.year);
  const month = Number(params.month);
  const ref: MonthRef = useMemo(() => ({ year, month }), [year, month]);
  const read = useReport<ResponseMonthlyFinancialReportJson>(
    'monthly-financial',
    [year, month],
    async (signal) =>
      (await getReportMonthlyFinancialYearMonth(year, month, { client, signal })).data,
    Number.isInteger(year) && Number.isInteger(month),
  );
  const goMonth = (next: MonthRef) => void shell.replacePreservingOrigin(monthFinancialPath(next));
  return (
    <>
      <View
        testID="month-financial-nav"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}
      >
        <Button
          label="Mês anterior"
          variant="secondary"
          testID="month-financial-previous"
          onPress={() => goMonth(shiftMonth(ref, -1))}
        />
        <Button
          label="Próximo mês"
          variant="secondary"
          testID="month-financial-next"
          onPress={() => goMonth(shiftMonth(ref, 1))}
        />
        {!sameMonth(ref, current) ? (
          <Button
            label={`Ver mês atual (${monthFieldText(current)})`}
            variant="link"
            testID="month-financial-current"
            onPress={() => goMonth(current)}
          />
        ) : null}
        <Button
          label="Atualizar"
          variant="link"
          testID="month-financial-refresh"
          disabled={read.phase === 'loading' || read.phase === 'updating'}
          onPress={read.refetch}
        />
      </View>
      <AppText variant="section-title" testID="month-financial-title">
        {`Financeiro de ${monthText(ref)}`}
      </AppText>
      <ReportState
        read={read}
        testID="month-financial"
        loadingLabel="Carregando o relatório financeiro do mês…"
        errorTitle="Não foi possível carregar o relatório financeiro do mês."
      >
        {(report) => {
          const asOf = dateOf(report.asOfDate);
          const empty =
            report.terminalDays.length === 0 &&
            report.leftovers.length === 0 &&
            report.hours.length === 0;
          const window = { from: dateOf(report.dateFrom)!, to: dateOf(report.dateTo)! };
          return (
            <>
              <AppText variant="helper" testID="month-financial-scope">
                {`${dayText(report.dateFrom)} a ${dayText(report.dateTo)}${report.isPartialMonth ? ` · mês parcial até ${dayText(report.dateTo)}` : ''} · posição em ${dayText(report.asOfDate)} · horário da filial ${formatWallDateTime(report.branchLocalNow)}`}
              </AppText>
              {asOf && asOf !== today ? (
                <Notice
                  kind="warning"
                  testID="month-financial-day-changed"
                  title="A data da filial mudou. Confira o mês selecionado."
                />
              ) : null}
              <BankPositionNotice
                complete={report.postedReports.bankPositionComplete}
                testID="month-financial-bank-position"
              />
              <SummaryStrip
                testID="month-financial-summary"
                items={[
                  {
                    label: 'Diferença oficial',
                    value: varianceText(report.officialVarianceTotal),
                    caption: plural(
                      report.officialCloseCount,
                      'fechamento oficial',
                      'fechamentos oficiais',
                    ),
                    tone: varianceTone(report.officialVarianceTotal),
                  },
                  {
                    label: 'Tarifa de bolão',
                    value:
                      report.bolaoServiceFeeTotal === null ||
                      report.bolaoServiceFeeTotal === undefined
                        ? null
                        : signedOrPlain(report.bolaoServiceFeeTotal),
                    caption: report.isBolaoServiceFeeConfigured
                      ? undefined
                      : 'Tarifa de bolão não configurada',
                  },
                  {
                    label: 'Tarifa especial',
                    value:
                      report.specialDrawServiceFeeTotal === null ||
                      report.specialDrawServiceFeeTotal === undefined
                        ? null
                        : signedOrPlain(report.specialDrawServiceFeeTotal),
                    caption: report.isSpecialDrawServiceFeeConfigured
                      ? undefined
                      : 'Tarifa especial não configurada',
                  },
                  {
                    label: 'Sobras (perda comercial)',
                    value:
                      report.commercialLeftoverTotal === null ||
                      report.commercialLeftoverTotal === undefined
                        ? null
                        : signedOrPlain(report.commercialLeftoverTotal),
                    caption: report.isCommercialLeftoverConfigured
                      ? undefined
                      : 'Sobras não configuradas',
                  },
                  {
                    label: 'Horas apuradas',
                    value: hours(report.hoursTotal),
                    caption: report.containsInProgress ? 'Inclui horas provisórias' : undefined,
                  },
                ]}
              />
              <Explanation testID="month-financial-meaning">
                Valores distintos; não somam entre si. Comparação com o borderô da CEF feita
                manualmente. Tarifa do dia somada no mês; sobras são perdas comerciais.
              </Explanation>
              {!report.isBolaoServiceFeeConfigured ||
              !report.isSpecialDrawServiceFeeConfigured ||
              !report.isCommercialLeftoverConfigured ? (
                <Button
                  label="Configurar tipos"
                  role="link"
                  variant="secondary"
                  testID="month-financial-configure"
                  onPress={() => open(categoriesPath())}
                />
              ) : null}
              <Disclosure label="Sobre as classificações" testID="month-financial-classification">
                <AppText variant="helper">
                  A classificação fica registrada em cada lançamento. Alterar o tipo afeta novos
                  lançamentos; uma reclassificação de período aberto exige motivo. Meses bloqueados
                  preservam os valores e a classificação registrados.
                </AppText>
                <AppText variant="helper" testID="month-financial-provenance" selectable>
                  {`Lançamentos classificados no registro: ${count(report.classificationProvenance.postingCount)} · copiados do tipo na atualização: ${count(report.classificationProvenance.migratedCount)} · reclassificados em período aberto: ${count(report.classificationProvenance.reclassifiedCount)}.`}
                </AppText>
              </Disclosure>
              {empty ? (
                <EmptyState
                  kind="no-records"
                  testID="month-financial-empty"
                  statement="Nenhum registro neste mês."
                  explanation="Sem fechamento, tarifa, sobra ou hora no período selecionado."
                />
              ) : (
                <ReportRows focusId={params.focus} loaded testID="month-financial-rows">
                  <AppText variant="section-title">{`Por terminal e dia (${count(report.terminalDays.length)})`}</AppText>
                  {report.terminalDays.map((row) => {
                    const id = `terminal-${row.accountId}-${row.date.slice(0, 10)}-${row.dailyCloseId ?? 'none'}`;
                    return (
                      <ReportRow
                        key={id}
                        id={id}
                        testID={`month-financial-${id}`}
                        highlight={params.focus === id}
                        title={`${dayText(row.date)} · ${row.accountName}`}
                        badges={
                          <>
                            {row.closeStatus ? (
                              <Badge
                                kind="status"
                                domain="daily-close-status"
                                value={row.closeStatus}
                                context="Situação"
                              />
                            ) : (
                              <Badge kind="feedback" tone="neutral" label="Sem fechamento" />
                            )}
                            {!row.accountActive ? (
                              <Badge kind="feedback" tone="neutral" label="Conta inativa" />
                            ) : null}
                          </>
                        }
                        lines={[
                          row.officialVariance === null || row.officialVariance === undefined
                            ? 'Sem diferença oficial'
                            : `Diferença oficial: ${varianceText(row.officialVariance)}`,
                          `Tarifa de bolão: ${fee(row.bolaoServiceFee, row.bolaoServiceFeeRowCount, 'Tarifa de bolão não configurada')}`,
                          `Tarifa especial: ${fee(row.specialDrawServiceFee, row.specialDrawServiceFeeRowCount, 'Tarifa especial não configurada')}`,
                        ]}
                        facts={[
                          { label: 'Data', value: dayText(row.date) },
                          { label: 'Conta', value: row.accountName },
                          {
                            label: 'Fechamento',
                            value: row.closeStatus
                              ? dailyCloseStatusLabels[row.closeStatus]
                              : 'Sem fechamento',
                          },
                          {
                            label: 'Diferença oficial',
                            value:
                              row.officialVariance === null || row.officialVariance === undefined
                                ? 'Sem diferença oficial'
                                : varianceText(row.officialVariance),
                          },
                          {
                            label: 'Tarifa de bolão',
                            value: fee(
                              row.bolaoServiceFee,
                              row.bolaoServiceFeeRowCount,
                              'Tarifa de bolão não configurada',
                            ),
                          },
                          {
                            label: 'Tarifa especial',
                            value: fee(
                              row.specialDrawServiceFee,
                              row.specialDrawServiceFeeRowCount,
                              'Tarifa especial não configurada',
                            ),
                          },
                          { label: 'Registrado por', value: recorder(row) },
                          { label: 'Enviado por', value: submitter(row) },
                        ]}
                        links={[
                          ...(row.dailyCloseId && row.closeStatus
                            ? [
                                {
                                  label: closeLinkLabel(row.closeStatus),
                                  accessibilityLabel: `${closeLinkLabel(row.closeStatus)} — ${row.accountName}, ${dayText(row.date)}, ${dailyCloseStatusLabels[row.closeStatus]}`,
                                  testID: `month-financial-close-${id}`,
                                  onPress: () =>
                                    open(closePath(row.dailyCloseId!, row.closeStatus!), id),
                                },
                              ]
                            : []),
                          {
                            label: 'Ver movimento da conta neste dia',
                            accessibilityLabel: `Ver movimento de ${row.accountName} em ${dayText(row.date)}`,
                            testID: `month-financial-ledger-${id}`,
                            onPress: () => {
                              const date = dateOf(row.date)!;
                              open(ledgerPath(row.accountId, { from: date, to: date }), id);
                            },
                          },
                        ]}
                      />
                    );
                  })}
                  <AppText variant="section-title">{`Sobras por tipo (${count(report.leftoversByType.length)})`}</AppText>
                  {!report.isCommercialLeftoverConfigured ? (
                    <AppText variant="helper">Sobras não configuradas.</AppText>
                  ) : report.leftoversByType.length === 0 ? (
                    <AppText variant="helper">Nenhuma sobra registrada neste mês.</AppText>
                  ) : null}
                  {report.leftoversByType.map((row) => (
                    <View
                      key={row.transactionTypeId}
                      testID={`month-financial-leftover-type-${row.transactionTypeId}`}
                      style={{ gap: spacing.stack.xs }}
                    >
                      <AppText variant="body-strong">{row.transactionTypeName}</AppText>
                      {!row.transactionTypeActive ? (
                        <Badge kind="feedback" tone="neutral" label="Tipo desativado" />
                      ) : null}
                      <AppText variant="helper" selectable>
                        {`Valor líquido de sobras: ${signedOrPlain(row.total)} · ${plural(row.rowCount, 'lançamento', 'lançamentos')}`}
                      </AppText>
                    </View>
                  ))}
                  <AppText variant="section-title">{`Sobras — registros (${count(report.leftovers.length)})`}</AppText>
                  {report.leftovers.map((row) => {
                    const id = `leftover-${row.date.slice(0, 10)}-${row.accountId}-${row.recordedByOperatorId}-${row.transactionTypeId}`;
                    return (
                      <ReportRow
                        key={id}
                        id={id}
                        testID={`month-financial-${id}`}
                        highlight={params.focus === id}
                        title={`${dayText(row.date)} · ${row.transactionTypeName}`}
                        badges={
                          <>
                            {!row.accountActive ? (
                              <Badge kind="feedback" tone="neutral" label="Conta inativa" />
                            ) : null}
                            {!row.recordedByOperatorActive ? (
                              <Badge kind="feedback" tone="neutral" label="Operador inativo" />
                            ) : null}
                          </>
                        }
                        lines={[
                          `Valor líquido de sobras: ${signedOrPlain(row.value)} · ${plural(row.rowCount, 'lançamento', 'lançamentos')}`,
                          `${row.accountName} · registrado por ${row.recordedByOperatorName}`,
                        ]}
                        links={[
                          {
                            label: 'Ver movimento da conta neste dia',
                            accessibilityLabel: `Ver movimento de ${row.accountName} em ${dayText(row.date)}`,
                            testID: `month-financial-ledger-${id}`,
                            onPress: () => {
                              const date = dateOf(row.date)!;
                              open(ledgerPath(row.accountId, { from: date, to: date }), id);
                            },
                          },
                        ]}
                      />
                    );
                  })}
                  <AppText variant="section-title">{`Horas por operador e dia (${count(report.hours.length)})`}</AppText>
                  {report.hours.map((row) => {
                    const id = `hours-${row.operatorId}-${row.date.slice(0, 10)}`;
                    const open_ = row.isInProgress;
                    const todayRow = dateOf(row.date) === asOf;
                    return (
                      <ReportRow
                        key={id}
                        id={id}
                        testID={`month-financial-${id}`}
                        highlight={params.focus === id}
                        title={`${dayText(row.date)} · ${row.operatorName}`}
                        badges={
                          <>
                            <Badge
                              kind="status"
                              domain="time-entry-status"
                              value={row.status}
                              context="Situação"
                            />
                            {!row.operatorActive ? (
                              <Badge kind="feedback" tone="neutral" label="Operador inativo" />
                            ) : null}
                          </>
                        }
                        lines={[
                          `Horas: ${hours(row.totalHours)} · saldo ${formatSignedDuration(row.balanceHours)}`,
                          open_
                            ? todayRow
                              ? `Em andamento — provisório até ${formatWallDateTime(report.branchLocalNow)}`
                              : 'Saída não registrada — 0 h até correção'
                            : null,
                        ]}
                        facts={[
                          { label: 'Data', value: dayText(row.date) },
                          { label: 'Operador', value: row.operatorName },
                          { label: 'Situação', value: timeEntryStatusLabels[row.status] },
                          { label: 'Horas', value: hours(row.totalHours) },
                          { label: 'Saldo', value: formatSignedDuration(row.balanceHours) },
                          { label: 'Em andamento', value: row.isInProgress ? 'Sim' : 'Não' },
                        ]}
                        links={[
                          {
                            label: `Ver banco de horas de ${row.operatorName} neste mês`,
                            testID: `month-financial-hours-${id}`,
                            onPress: () => open(hoursPath(window, row.operatorId), id),
                          },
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
    </>
  );
}
