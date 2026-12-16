import { useLocalSearchParams } from 'expo-router';
import {
  getReportFinancialResult,
  getReportPersonalDifferences,
  type FinancialClass,
  type ResponseFinancialResultJson,
  type ResponsePersonalDifferencesJson,
} from '@loto/api';
import {
  classificationProvenanceLabels,
  enumLabel,
  financialClassLabels,
  financialResultSourceKindLabels,
  personalDifferenceSourceKindLabels,
  type CalendarDate,
} from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import {
  AppText,
  Badge,
  DateField,
  EmptyState,
  FilterBar,
  FormField,
  MonthField,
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
  signedMoney,
  useApplyFilters,
  useOpenFromReport,
  useOperatorOptions,
  useReport,
  useStaged,
  varianceText,
  withAll,
} from './common';
import {
  FINANCIAL_CLASSES,
  classParam,
  cutoffParam,
  dateOf,
  dayText,
  employeeStatementPath,
  idParam,
  monthParam,
  monthText,
  pageParam,
  pageSizeParam,
  personalDifferencesPath,
  receiptPath,
  sameMonth,
  sessionReviewPath,
  transactionPath,
  type MonthRef,
} from './contracts';
import { BankPositionNotice } from './upcoming';

/** The server's page envelope for the posted reports (count, page and size are returned; the rest is the range). */
const envelope = (totalCount: number, page: number, pageSize: number) => {
  const totalPages = pageSize > 0 ? Math.ceil(totalCount / pageSize) : 0;
  return { totalCount, totalPages, hasNext: page < totalPages, hasPrevious: page > 1 };
};
const classHeading: Record<FinancialClass, string> = {
  ShopFeesAndIncome: 'Tarifas e receitas da lotérica',
  OperatingExpenseAndLoss: 'Despesas operacionais e perdas',
  CaixaAndClientMoney: 'Movimento de clientes e CAIXA',
  InternalTransfer: 'Transferências internas',
  CashDifference: 'Diferenças de caixa',
  Unclassified: 'Classificação pendente',
};

/**
 * Resultado por classe: the month's posted result by frozen financial class. The lotérica's own
 * known result stays apart from client/CAIXA money, internal transfers and cash differences; an
 * unknown fee or a pending classification is said in words and never shown as zero.
 */
export function FinancialResultReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    year?: string;
    month?: string;
    asOf?: string;
    class?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const ref = monthParam(today, params.year, params.month);
  const cutoff = cutoffParam(params.asOf);
  const financialClass = classParam(params.class);
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const valid = ref !== null && cutoff !== 'invalid' && financialClass !== 'invalid';
  const selectedCutoff = cutoff === 'invalid' ? null : cutoff;
  const selectedClass = financialClass === 'invalid' ? null : financialClass;
  const [staged, setStaged] = useStaged<{
    month: MonthRef | null;
    cutoff: CalendarDate | null;
    financialClass: FinancialClass | null;
  }>(`${ref?.year}-${ref?.month}|${cutoff}|${financialClass}`, {
    month: ref,
    cutoff: selectedCutoff,
    financialClass: selectedClass,
  });
  const read = useReport<ResponseFinancialResultJson>(
    'financial-result',
    [ref?.year, ref?.month, cutoff, financialClass, page, pageSize],
    async (signal) =>
      (
        await getReportFinancialResult(
          {
            Year: ref!.year,
            Month: ref!.month,
            ...(selectedCutoff ? { AsOfDate: selectedCutoff } : {}),
            ...(selectedClass ? { FinancialClass: selectedClass } : {}),
            Page: page,
            PageSize: pageSize,
          },
          { client, signal },
        )
      ).data,
    valid,
  );
  const retained = {
    year: params.year,
    month: params.month,
    asOf: params.asOf,
    class: params.class,
  };
  return (
    <>
      <FilterBar
        title="Filtros do resultado por classe"
        testID="result-filters"
        {...appliedFilters([
          {
            chosen: params.year || params.month ? (ref ? monthText(ref) : 'Mês inválido') : null,
            standard: ref ? `mês atual (${monthText(ref)})` : 'mês atual',
          },
          {
            chosen: selectedCutoff ? `Corte em ${dayText(selectedCutoff)}` : null,
            standard: 'corte do servidor',
          },
          {
            chosen: selectedClass ? financialClassLabels[selectedClass] : null,
            standard: 'todas as classes',
          },
        ])}
        dirty={
          !!staged.month &&
          !!ref &&
          (!sameMonth(staged.month, ref) ||
            staged.cutoff !== selectedCutoff ||
            staged.financialClass !== selectedClass)
        }
        applying={read.phase === 'updating'}
        onApply={() => {
          if (staged.month)
            apply({
              year: staged.month.year,
              month: staged.month.month,
              asOf: staged.cutoff,
              class: staged.financialClass,
            });
        }}
        onClear={() => apply({ year: null, month: null, asOf: null, class: null })}
        resultAnnouncement={
          read.fresh && read.data
            ? plural(read.data.totalCount, 'lançamento no resultado', 'lançamentos no resultado')
            : undefined
        }
      >
        <FormField label="Mês" required>
          <MonthField
            testID="result-month"
            value={staged.month}
            onValueChange={(value) => setStaged((s) => ({ ...s, month: value }))}
          />
        </FormField>
        <FormField
          label="Corte de lançamento"
          optional
          helper="Considera o que foi lançado até esta data. Vazio usa o corte padrão do servidor."
        >
          <DateField
            testID="result-cutoff"
            value={staged.cutoff}
            today={today}
            onValueChange={(value) => setStaged((s) => ({ ...s, cutoff: value }))}
          />
        </FormField>
        <FormField label="Classe financeira" optional>
          <Select
            testID="result-class"
            options={withAll(
              FINANCIAL_CLASSES.map((value) => ({ value, label: financialClassLabels[value] })),
              'Todas as classes',
            )}
            value={staged.financialClass ?? ALL}
            onValueChange={(value) =>
              setStaged((s) => ({
                ...s,
                financialClass: fromAll(value) as FinancialClass | null,
              }))
            }
          />
        </FormField>
      </FilterBar>
      {!valid ? (
        <Notice
          kind="danger"
          testID="result-invalid"
          title="Filtro inválido. Confira o mês, o corte e a classe."
        />
      ) : (
        <ReportState
          read={read}
          testID="result"
          loadingLabel="Carregando o resultado por classe…"
          errorTitle="Não foi possível carregar o resultado por classe."
        >
          {(result) => {
            const migrated = result.classes.some((c) => c.migratedCount > 0);
            return (
              <>
                <PageScope
                  testID="result-scope"
                  text={`${dayText(result.dateFrom)} a ${dayText(result.dateTo)} · lançado até ${dayText(result.asOfDate)}${result.isPartialMonth ? ' · mês parcial' : ''}`}
                />
                {!result.classificationComplete ? (
                  <Notice
                    kind="warning"
                    blocking={false}
                    testID="result-classification-pending"
                    title="Classificação pendente"
                    body="Há lançamentos deste mês sem classe financeira. Eles ficam fora do resultado próprio conhecido até serem classificados; o aviso vale para o mês inteiro, mesmo com filtro de classe."
                  />
                ) : null}
                {!result.feeAmountsComplete ? (
                  <Notice
                    kind="warning"
                    blocking={false}
                    testID="result-fee-unknown"
                    title="Tarifa ainda não informada"
                    body="Há lotes de cartão ou PIX com a taxa não informada. O valor desconhecido não entra como zero."
                  />
                ) : null}
                {migrated ? (
                  <Notice
                    kind="info"
                    blocking={false}
                    testID="result-migrated"
                    title="Histórico reconstruído"
                    body="Parte dos lançamentos teve a classe copiada do tipo na atualização do sistema; a classificação original não está comprovada."
                  />
                ) : null}
                <BankPositionNotice
                  complete={result.bankPositionComplete}
                  testID="result-bank-position"
                />
                <SummaryStrip
                  testID="result-summary"
                  items={[
                    {
                      label: 'Resultado próprio conhecido',
                      value: signedMoney(result.knownOwnResult),
                      caption: 'Tarifas e receitas menos despesas e perdas, só valores conhecidos',
                    },
                    ...result.classes.map((c) => ({
                      label:
                        classHeading[c.financialClass] ?? financialClassLabels[c.financialClass],
                      value: signedMoney(c.knownSignedTotal),
                      caption: `${plural(c.count, 'lançamento', 'lançamentos')} · volume ${money(c.knownVolume)}${c.unknownAmountCount ? ` · ${plural(c.unknownAmountCount, 'valor não informado', 'valores não informados')}` : ''}${c.migratedCount ? ` · ${plural(c.migratedCount, 'reconstruído', 'reconstruídos')}` : ''}`,
                    })),
                  ]}
                />
                <Explanation testID="result-meaning">
                  {`Dinheiro de clientes e da CAIXA, transferências internas e diferenças de caixa não são receita da lotérica. ${WHOLE_FILTER}`}
                </Explanation>
                {result.totalCount === 0 ? (
                  <EmptyState
                    kind="no-records"
                    testID="result-empty"
                    statement="Nenhum lançamento neste filtro."
                  />
                ) : (
                  <ReportRows focusId={params.focus} loaded testID="result-rows">
                    {result.entries.map((entry) => {
                      const id = `${entry.sourceKind}-${entry.sourceId}-${entry.postedOn.slice(0, 10)}`;
                      const kind = enumLabel(
                        financialResultSourceKindLabels as Readonly<Record<string, string>>,
                        entry.sourceKind,
                      );
                      const late =
                        entry.sourceDate.slice(0, 7) !== entry.postedOn.slice(0, 7)
                          ? 'Lançamento em mês diferente da origem.'
                          : null;
                      return (
                        <ReportRow
                          key={id}
                          id={id}
                          testID={`result-row-${entry.sourceId}`}
                          highlight={params.focus === id}
                          title={`${kind.known ? kind.label : 'Origem não reconhecida'} · ${
                            entry.signedAmount === null || entry.signedAmount === undefined
                              ? 'valor não informado'
                              : signedMoney(entry.signedAmount)
                          }`}
                          badges={
                            <>
                              <Badge
                                kind="feedback"
                                tone="neutral"
                                label={financialClassLabels[entry.financialClass]}
                                context="Classe"
                              />
                              {entry.classificationConflict ? (
                                <Badge
                                  kind="feedback"
                                  tone="warning"
                                  label="Classificação incompatível com a origem"
                                />
                              ) : null}
                              {entry.accountActive === false ? (
                                <Badge kind="feedback" tone="neutral" label="Conta inativa" />
                              ) : null}
                            </>
                          }
                          lines={[
                            `Origem em ${dayText(entry.sourceDate)} · lançado em ${dayText(entry.postedOn)}`,
                            late,
                            entry.accountName ?? null,
                            entry.classificationConflict && entry.snapshotFinancialClass
                              ? `Classe registrada no lançamento: ${financialClassLabels[entry.snapshotFinancialClass]}`
                              : null,
                            !entry.sourceHistoryComplete ? 'Histórico da origem incompleto.' : null,
                          ]}
                          facts={[
                            {
                              label: 'Origem',
                              value: kind.known ? kind.label : 'Origem não reconhecida',
                            },
                            { label: 'Data de origem', value: dayText(entry.sourceDate) },
                            { label: 'Lançado em', value: dayText(entry.postedOn) },
                            {
                              label: 'Valor',
                              value:
                                entry.signedAmount === null || entry.signedAmount === undefined
                                  ? 'Valor não informado'
                                  : signedMoney(entry.signedAmount),
                            },
                            { label: 'Classe', value: financialClassLabels[entry.financialClass] },
                            {
                              label: 'Classe registrada no lançamento',
                              value: entry.snapshotFinancialClass
                                ? financialClassLabels[entry.snapshotFinancialClass]
                                : null,
                            },
                            {
                              label: 'Como foi classificado',
                              value: entry.provenance
                                ? classificationProvenanceLabels[entry.provenance]
                                : null,
                            },
                            { label: 'Conta', value: entry.accountName ?? null },
                            {
                              label: 'Histórico da origem',
                              value: entry.sourceHistoryComplete ? 'Completo' : 'Incompleto',
                            },
                            {
                              label: 'Tentativa oficial',
                              value: entry.officialAttemptId
                                ? 'Registrada no envio do turno'
                                : null,
                            },
                          ]}
                          links={[
                            ...(entry.transactionId
                              ? [
                                  {
                                    label: 'Abrir transação',
                                    testID: `result-transaction-${entry.sourceId}`,
                                    onPress: () => open(transactionPath(entry.transactionId!), id),
                                  },
                                ]
                              : []),
                            ...(entry.bankReceiptId
                              ? [
                                  {
                                    label: 'Abrir recebimento bancário',
                                    testID: `result-receipt-${entry.sourceId}`,
                                    onPress: () => open(receiptPath(entry.bankReceiptId!), id),
                                  },
                                ]
                              : []),
                            ...(entry.sessionId
                              ? [
                                  {
                                    label: 'Abrir conferência do turno',
                                    testID: `result-session-${entry.sourceId}`,
                                    onPress: () => open(sessionReviewPath(entry.sessionId!), id),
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
                  testID="result-pager"
                  page={page}
                  pageSize={pageSize}
                  envelope={envelope(result.totalCount, result.page, result.pageSize)}
                  listName="Lançamentos do resultado"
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
            );
          }}
        </ReportState>
      )}
    </>
  );
}

/**
 * Diferenças por pessoa: gross shortages and overages per person, with unattributed evidence kept
 * apart. Informational only — no payroll deduction, no netting of a shortage with an overage, and
 * the alert is the server's own flag (no number is compared on the device).
 */
export function PersonalDifferencesReport() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const params = useLocalSearchParams<{
    year?: string;
    month?: string;
    asOf?: string;
    operatorId?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const operators = useOperatorOptions();
  const ref = monthParam(today, params.year, params.month);
  const cutoff = cutoffParam(params.asOf);
  const operatorId = idParam(params.operatorId);
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const valid = ref !== null && cutoff !== 'invalid' && operatorId !== 'invalid';
  const selectedCutoff = cutoff === 'invalid' ? null : cutoff;
  const selectedOperator = operatorId === 'invalid' ? null : operatorId;
  const [staged, setStaged] = useStaged<{
    month: MonthRef | null;
    cutoff: CalendarDate | null;
    operatorId: string | null;
  }>(`${ref?.year}-${ref?.month}|${cutoff}|${operatorId}`, {
    month: ref,
    cutoff: selectedCutoff,
    operatorId: selectedOperator,
  });
  const read = useReport<ResponsePersonalDifferencesJson>(
    'personal-differences',
    [ref?.year, ref?.month, cutoff, operatorId, page, pageSize],
    async (signal) =>
      (
        await getReportPersonalDifferences(
          {
            Year: ref!.year,
            Month: ref!.month,
            ...(selectedCutoff ? { AsOfDate: selectedCutoff } : {}),
            ...(selectedOperator ? { OperatorId: selectedOperator } : {}),
            Page: page,
            PageSize: pageSize,
          },
          { client, signal },
        )
      ).data,
    valid,
  );
  const operatorName =
    operators.nameOf(selectedOperator) ??
    read.data?.people.find((p) => p.operatorId === selectedOperator)?.operatorName ??
    null;
  const retained = {
    year: params.year,
    month: params.month,
    asOf: params.asOf,
    operatorId: params.operatorId,
  };
  return (
    <>
      <FilterBar
        title="Filtros das diferenças por pessoa"
        testID="personal-filters"
        {...appliedFilters([
          {
            chosen: params.year || params.month ? (ref ? monthText(ref) : 'Mês inválido') : null,
            standard: ref ? `mês atual (${monthText(ref)})` : 'mês atual',
          },
          {
            chosen: selectedCutoff ? `Corte em ${dayText(selectedCutoff)}` : null,
            standard: 'corte do servidor',
          },
          {
            chosen: selectedOperator ? (operatorName ?? 'Pessoa selecionada') : null,
            standard: 'todas as pessoas',
          },
        ])}
        dirty={
          !!staged.month &&
          !!ref &&
          (!sameMonth(staged.month, ref) ||
            staged.cutoff !== selectedCutoff ||
            staged.operatorId !== selectedOperator)
        }
        applying={read.phase === 'updating'}
        onApply={() => {
          if (staged.month)
            apply({
              year: staged.month.year,
              month: staged.month.month,
              asOf: staged.cutoff,
              operatorId: staged.operatorId,
            });
        }}
        onClear={() => apply({ year: null, month: null, asOf: null, operatorId: null })}
        resultAnnouncement={
          read.fresh && read.data
            ? plural(read.data.totalCount, 'origem de diferença', 'origens de diferença')
            : undefined
        }
      >
        <FormField label="Mês" required>
          <MonthField
            testID="personal-month"
            value={staged.month}
            onValueChange={(value) => setStaged((s) => ({ ...s, month: value }))}
          />
        </FormField>
        <FormField
          label="Corte de lançamento"
          optional
          helper="Considera o que foi lançado até esta data. Vazio usa o corte padrão do servidor."
        >
          <DateField
            testID="personal-cutoff"
            value={staged.cutoff}
            today={today}
            onValueChange={(value) => setStaged((s) => ({ ...s, cutoff: value }))}
          />
        </FormField>
        <FormField label="Pessoa" optional>
          <Select
            testID="personal-operator"
            options={withAll(operators.options, 'Todas as pessoas')}
            value={staged.operatorId ?? ALL}
            onValueChange={(value) => setStaged((s) => ({ ...s, operatorId: fromAll(value) }))}
            state={operators.state}
            onRetry={operators.retry}
            missingLabel={operatorName ?? 'Pessoa fora das opções atuais'}
            searchable
            resultNoun="pessoas"
          />
        </FormField>
      </FilterBar>
      {!valid ? (
        <Notice
          kind="danger"
          testID="personal-invalid"
          title="Filtro inválido. Confira o mês, o corte e a pessoa."
        />
      ) : (
        <ReportState
          read={read}
          testID="personal"
          loadingLabel="Carregando as diferenças por pessoa…"
          errorTitle="Não foi possível carregar as diferenças por pessoa."
        >
          {(report) => {
            const named = new Map(
              report.people
                .filter((p) => p.operatorId)
                .map((p) => [p.operatorId!, p.operatorName ?? 'Pessoa sem nome']),
            );
            const month: MonthRef | null = ref;
            return (
              <>
                <PageScope
                  testID="personal-scope"
                  text={`${dayText(report.dateFrom)} a ${dayText(report.dateTo)} · lançado até ${dayText(report.asOfDate)}`}
                />
                <AppText testID="personal-threshold">
                  {report.currentShortageThreshold === null ||
                  report.currentShortageThreshold === undefined
                    ? 'Alerta não configurado.'
                    : `Limite de faltas atual: ${money(report.currentShortageThreshold)}.`}
                </AppText>
                <AppText variant="helper" testID="personal-informative">
                  {report.automaticPayrollDeduction
                    ? 'O servidor informa desconto automático em folha.'
                    : 'Informativo. Não há desconto automático em folha.'}
                </AppText>
                <AppText testID="personal-unassigned">
                  {`Sem atribuição pessoal: ${plural(report.unassignedSourceCount, 'origem', 'origens')}.`}
                </AppText>
                <Explanation testID="personal-meaning">
                  {`Faltas e sobras não se compensam. Uma origem sem atribuição é informação da filial, não responsabilidade de uma pessoa. ${WHOLE_FILTER}`}
                </Explanation>
                <ReportRows focusId={params.focus} loaded testID="personal-rows">
                  <AppText variant="section-title">{`Pessoas (${count(report.people.length)})`}</AppText>
                  {report.people.length === 0 ? (
                    <EmptyState
                      kind="no-records"
                      testID="personal-empty-people"
                      statement="Nenhuma diferença atribuída neste filtro."
                    />
                  ) : null}
                  {report.people.map((person, index) => {
                    const id = `person-${person.operatorId ?? 'none'}`;
                    const offset = person.shortage < 0 || person.overage < 0;
                    return (
                      <ReportRow
                        key={`${id}-${index}`}
                        id={id}
                        testID={`personal-${id}`}
                        highlight={params.focus === id}
                        title={
                          person.operatorId
                            ? (person.operatorName ?? 'Pessoa sem nome')
                            : 'Sem atribuição pessoal'
                        }
                        badges={
                          <>
                            {person.currentThresholdAlert ? (
                              <Badge
                                kind="feedback"
                                tone="warning"
                                label="Limite de faltas atingido"
                              />
                            ) : null}
                            {person.operatorActive === false ? (
                              <Badge kind="feedback" tone="neutral" label="Inativo" />
                            ) : null}
                          </>
                        }
                        lines={[
                          `Faltas: ${signedOrPlain(person.shortage)} · Sobras: ${signedOrPlain(person.overage)}`,
                          `Saldo das diferenças: ${signedMoney(person.signedNet)}`,
                          `Faltas consideradas no limite: ${signedOrPlain(person.thresholdShortageBasis)} · ${plural(person.sourceCount, 'origem', 'origens')}`,
                          offset ? 'Compensação de atribuição anterior.' : null,
                        ]}
                        links={
                          person.operatorId && month
                            ? [
                                {
                                  label: 'Ver diferenças da pessoa',
                                  accessibilityLabel: `Ver diferenças de ${person.operatorName ?? 'pessoa'}`,
                                  testID: `personal-filter-${person.operatorId}`,
                                  onPress: () =>
                                    open(
                                      personalDifferencesPath(
                                        month,
                                        params.asOf ?? null,
                                        person.operatorId,
                                      ),
                                      id,
                                    ),
                                },
                                {
                                  label: 'Ver demonstrativo',
                                  accessibilityLabel: `Ver demonstrativo de ${person.operatorName ?? 'pessoa'}`,
                                  testID: `personal-statement-${person.operatorId}`,
                                  onPress: () =>
                                    open(employeeStatementPath(person.operatorId!, month), id),
                                },
                              ]
                            : []
                        }
                      />
                    );
                  })}
                  <AppText variant="section-title">{`Origens (${count(report.totalCount)})`}</AppText>
                  {report.totalCount === 0 ? (
                    <EmptyState
                      kind="no-records"
                      testID="personal-empty"
                      statement="Nenhuma origem de diferença neste filtro."
                    />
                  ) : null}
                  {report.entries.map((entry) => {
                    // An attribution change yields an adjustment and an offset with one source id:
                    // the effect's kind is part of the row's identity (key, focus and return).
                    const effect = `${entry.sourceKind}-${entry.sourceId}`;
                    const id = `source-${effect}`;
                    const kind = enumLabel(
                      personalDifferenceSourceKindLabels as Readonly<Record<string, string>>,
                      entry.sourceKind,
                    );
                    const opening = entry.sourceKind !== 'OfficialSessionVariance';
                    const offset = entry.shortageContribution < 0 || entry.overageContribution < 0;
                    return (
                      <ReportRow
                        key={id}
                        id={id}
                        testID={`personal-${id}`}
                        highlight={params.focus === id}
                        title={`${kind.known ? kind.label : 'Origem não reconhecida'} · ${varianceText(entry.sourceSignedAmount)}`}
                        lines={[
                          `Origem em ${dayText(entry.sourceDate)} · lançado em ${dayText(entry.postedOn)}`,
                          entry.operatorId
                            ? `Pessoa: ${named.get(entry.operatorId) ?? operators.nameOf(entry.operatorId) ?? 'Pessoa fora das opções atuais'}`
                            : 'Sem atribuição pessoal — a diferença da origem não é cobrança de ninguém.',
                          `Falta: ${signedOrPlain(entry.shortageContribution)} · Sobra: ${signedOrPlain(entry.overageContribution)} · No limite: ${signedOrPlain(entry.thresholdShortageContribution)}`,
                          offset ? 'Compensação de atribuição anterior.' : null,
                        ]}
                        facts={[
                          {
                            label: 'Origem',
                            value: kind.known ? kind.label : 'Origem não reconhecida',
                          },
                          { label: 'Data de origem', value: dayText(entry.sourceDate) },
                          { label: 'Lançado em', value: dayText(entry.postedOn) },
                          {
                            label: 'Diferença da origem',
                            value: varianceText(entry.sourceSignedAmount),
                          },
                          { label: 'Falta', value: signedOrPlain(entry.shortageContribution) },
                          { label: 'Sobra', value: signedOrPlain(entry.overageContribution) },
                          {
                            label: 'Faltas consideradas no limite',
                            value: signedOrPlain(entry.thresholdShortageContribution),
                          },
                          {
                            label: 'Revisão da comparação',
                            value:
                              entry.comparisonRevision === null ||
                              entry.comparisonRevision === undefined
                                ? null
                                : count(entry.comparisonRevision),
                          },
                        ]}
                        links={[
                          {
                            label: opening
                              ? 'Conferir responsabilidade'
                              : 'Abrir conferência do turno',
                            testID: `personal-open-${effect}`,
                            // The session's review leads with its opening discrepancy and
                            // responsibility; the source id is not a discrepancy id.
                            onPress: () => open(sessionReviewPath(entry.sessionId), id),
                          },
                        ]}
                      />
                    );
                  })}
                </ReportRows>
                <ReportPager
                  testID="personal-pager"
                  page={page}
                  pageSize={pageSize}
                  envelope={envelope(report.totalCount, report.page, report.pageSize)}
                  listName="Origens de diferença"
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
            );
          }}
        </ReportState>
      )}
    </>
  );
}
/** A returned total that may legitimately be negative (an offset): never clamped to zero. */
const signedOrPlain = (value: number) => (value < 0 ? signedMoney(value) : money(value));
