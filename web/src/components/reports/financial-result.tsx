'use client';

import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { FinancialClass, type ResponseFinancialResultEntryJson } from '@loto/api';
import {
  useGetOperator,
  useGetReportFinancialResult,
  useGetReportPersonalDifferences,
} from '@loto/api/queries';
import {
  classificationProvenanceLabels,
  financialClassLabels,
  financialResultSourceKindLabels,
  personalDifferenceSourceKindLabels,
} from '@loto/core';
import { ScreenHeader } from '@/components/shell/screen-header';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { OpeningResponsibility } from '@/components/operations/opening-responsibility';
import {
  DateInput,
  day,
  Figure,
  Figures,
  isUuid,
  Loading,
  ManagementOnly,
  MonthInput,
  Pager,
  positiveInt,
  ReadFailure,
  ScrollTable,
  Section,
  SourceLink,
  Td,
  Th,
  UpdatingNote,
  useAddressState,
  useBase,
  validDate,
  moneyOf,
  signedMoneyOf,
  ReportFilters,
  monthFilterValues,
  filterKind,
  type FilterValue,
  isDirty,
  monthLabel,
} from './report-kit';

const classes = Object.values(FinancialClass);
const two = (value: string) => value.padStart(2, '0');

function period(applied: { ano: string; mes: string }, today: string) {
  const year = /^\d{4}$/.test(applied.ano) ? Number(applied.ano) : Number(today.slice(0, 4));
  const month =
    /^\d{1,2}$/.test(applied.mes) && Number(applied.mes) >= 1 && Number(applied.mes) <= 12
      ? Number(applied.mes)
      : Number(today.slice(5, 7));
  return { year, month };
}

/** Where a financial-result source opens: the record that carries the amount. */
export function financialSourceHref(
  base: string,
  entry: ResponseFinancialResultEntryJson,
): string | null {
  if (entry.bankReceiptId) return `${base}/liquidacoes/comprovantes/${entry.bankReceiptId}`;
  if (entry.transactionId) return `${base}/transacoes/${entry.transactionId}`;
  if (entry.sessionId) return `${base}/gestao/conferencia/${entry.sessionId}`;
  return null;
}

function PeriodForm({
  today,
  draft,
  setDraft,
  onApply,
  busy,
  scope,
  values,
  onClear,
  dirty,
  children,
}: {
  readonly today: string;
  readonly draft: { ano: string; mes: string; corte: string };
  readonly setDraft: (next: { ano: string; mes: string; corte: string }) => void;
  readonly onApply: () => void;
  readonly busy: boolean;
  readonly scope: React.ReactNode;
  readonly values: readonly FilterValue[];
  /** Clears the applied report; the staged month and position are cleared here. */
  readonly onClear: (period: { ano: string; mes: string; corte: string }) => void;
  readonly dirty: boolean;
  readonly children?: React.ReactNode;
}) {
  const monthValue = `${draft.ano}-${two(draft.mes)}`;
  return (
    <>
      <ScreenHeader context={scope} />
      <ReportFilters
        label="Período do relatório"
        values={values}
        onClear={() => {
          const cleared = {
            ano: today.slice(0, 4),
            mes: String(Number(today.slice(5, 7))),
            corte: '',
          };
          setDraft(cleared);
          onClear(cleared);
        }}
        onApply={onApply}
        busy={busy}
        dirty={dirty}
      >
        <MonthInput
          value={monthValue}
          onChange={(value) =>
            setDraft({
              ...draft,
              ano: value.slice(0, 4),
              mes: String(Number(value.slice(5, 7)) || ''),
            })
          }
        />
        <DateInput
          label="Posição em (opcional)"
          value={draft.corte}
          today={today}
          onChange={(corte) => setDraft({ ...draft, corte })}
        />
        {children}
      </ReportFilters>
    </>
  );
}

// ---------------------------------------------------------------- Financial result by class
/**
 * The API reports the bank position as incomplete by design (bank transactions alone do not close
 * the card/cheque subledger), even for an empty branch or after every known receipt is matched.
 */
export const bankPositionIncomplete =
  'não comprovada — o relatório não fecha a posição bancária; isto não indica comprovantes pendentes';

export function FinancialResult({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <FinancialResultContent today={today} />
    </ManagementOnly>
  );
}
function FinancialResultContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const [applied, apply] = useAddressState({
    ano: today.slice(0, 4),
    mes: String(Number(today.slice(5, 7))),
    corte: '',
    classe: '',
    pagina: '1',
    tamanho: '50',
  });
  const [draft, setDraft] = useState({ ano: applied.ano, mes: applied.mes, corte: applied.corte });
  const { year, month } = period(applied, today);
  const page = positiveInt(applied.pagina, 1, 100000);
  const financialClass = classes.includes(applied.classe as FinancialClass)
    ? (applied.classe as FinancialClass)
    : undefined;
  const read = useGetReportFinancialResult(
    {
      Year: year,
      Month: month,
      AsOfDate: validDate(applied.corte) ? applied.corte : undefined,
      FinancialClass: financialClass,
      Page: page,
      PageSize: positiveInt(applied.tamanho, 50),
    },
    { query: { placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  return (
    <div className="flex flex-col gap-stack-lg">
      <PeriodForm
        today={today}
        draft={draft}
        setDraft={setDraft}
        busy={read.isFetching}
        onApply={() => apply({ ...draft, pagina: '1' })}
        dirty={isDirty(draft, { ano: applied.ano, mes: applied.mes, corte: applied.corte })}
        values={[
          ...monthFilterValues(year, month, applied.corte, today),
          [
            financialClass ? financialClassLabels[financialClass] : 'todas as classes',
            filterKind(!financialClass),
          ],
        ]}
        onClear={(cleared) => apply({ ...cleared, classe: '', pagina: '1' })}
        scope={
          data
            ? `${day(data.dateFrom)} a ${day(data.dateTo)}${data.isPartialMonth ? ' · mês parcial' : ''} · posição em ${day(data.asOfDate)}`
            : monthLabel(year, month)
        }
      />
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o resultado por classe."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando resultado por classe…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Figures label="Resultado próprio">
            <Figure
              label="Resultado próprio conhecido"
              value={signedMoneyOf(data, 'knownOwnResult')}
              testId="known-own-result"
            />
          </Figures>
          <ul className="flex flex-col gap-stack-xs" data-testid="completeness">
            <li>
              Classificação:{' '}
              {data.classificationComplete
                ? 'completa'
                : 'incompleta — há lançamentos sem classe financeira'}
            </li>
            <li>
              Tarifas de cartão:{' '}
              {data.feeAmountsComplete ? 'completas' : 'incompletas — há taxa ainda desconhecida'}
            </li>
            <li>
              Posição bancária: {data.bankPositionComplete ? 'completa' : bankPositionIncomplete}
            </li>
          </ul>
          <p className="type-helper text-text-secondary">
            O resultado próprio soma apenas valores conhecidos; as indicações acima não são somadas
            a ele.
          </p>
          <Section id="classes" title="Por classe financeira">
            <ScrollTable caption="Totais por classe financeira">
              <thead>
                <tr>
                  <Th>Classe</Th>
                  <Th end>Total conhecido</Th>
                  <Th end>Volume conhecido</Th>
                  <Th end>Lançamentos</Th>
                  <Th end>Sem valor conhecido</Th>
                  <Th end>Migrados</Th>
                  <Th action>Filtrar</Th>
                </tr>
              </thead>
              <tbody>
                {data.classes.map((row) => (
                  <tr key={row.financialClass}>
                    <Td>{financialClassLabels[row.financialClass]}</Td>
                    <Td end>{signedMoneyOf(row, 'knownSignedTotal')}</Td>
                    <Td end>{moneyOf(row, 'knownVolume')}</Td>
                    <Td end>{row.count}</Td>
                    <Td end>{row.unknownAmountCount}</Td>
                    <Td end>{row.migratedCount}</Td>
                    <Td action>
                      <Button
                        variant="text"
                        aria-label={`Ver lançamentos de ${financialClassLabels[row.financialClass]}`}
                        onClick={() => apply({ classe: row.financialClass, pagina: '1' })}
                      >
                        Ver lançamentos
                      </Button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </ScrollTable>
          </Section>
          <Section id="entries" title="Lançamentos">
            <FormField label="Classe">
              <NativeSelect
                value={financialClass ?? ''}
                options={[
                  { value: '', label: 'Todas as classes' },
                  ...classes.map((value) => ({ value, label: financialClassLabels[value] })),
                ]}
                onChange={(event) => apply({ classe: event.target.value, pagina: '1' })}
              />
            </FormField>
            {data.entries.length === 0 ? (
              <Notice
                kind="neutral"
                title={
                  data.totalCount > 0 ? 'Esta página está vazia.' : 'Nenhum lançamento neste filtro'
                }
              />
            ) : (
              <ScrollTable caption="Lançamentos do resultado">
                <thead>
                  <tr>
                    <Th>Data</Th>
                    <Th>Lançado em</Th>
                    <Th>Origem</Th>
                    <Th>Conta</Th>
                    <Th>Classe</Th>
                    <Th end>Valor</Th>
                    <Th action>Abrir</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((row) => {
                    const href = financialSourceHref(base, row);
                    return (
                      <tr key={`${row.sourceKind}-${row.sourceId}`}>
                        <Td>{day(row.sourceDate)}</Td>
                        <Td>{day(row.postedOn)}</Td>
                        <Td>
                          {financialResultSourceKindLabels[row.sourceKind]}
                          {row.sourceHistoryComplete ? '' : ' · histórico incompleto'}
                        </Td>
                        <Td>
                          {row.accountName ?? '—'}
                          {row.accountActive === false ? ' · Conta inativa' : ''}
                        </Td>
                        <Td>
                          {financialClassLabels[row.financialClass]}
                          {row.provenance
                            ? ` · ${classificationProvenanceLabels[row.provenance]}`
                            : ''}
                          {row.classificationConflict && row.snapshotFinancialClass ? (
                            <span data-testid="classification-conflict">
                              {' '}
                              · Conflito: registrado como{' '}
                              {financialClassLabels[row.snapshotFinancialClass]}
                            </span>
                          ) : null}
                        </Td>
                        <Td end>
                          {row.signedAmount == null
                            ? 'Valor ainda desconhecido'
                            : signedMoneyOf(row, 'signedAmount')}
                        </Td>
                        <Td action>
                          {href ? (
                            <SourceLink
                              href={href}
                              label={`Abrir origem, ${financialResultSourceKindLabels[row.sourceKind]}, ${day(row.sourceDate)}`}
                            >
                              Abrir origem
                            </SourceLink>
                          ) : (
                            '—'
                          )}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </ScrollTable>
            )}
            <Pager
              page={page}
              pageSize={data.pageSize}
              totalPages={Math.max(1, Math.ceil(data.totalCount / data.pageSize))}
              totalCount={data.totalCount}
              busy={read.isFetching}
              label="lançamentos"
              onPage={(next) => apply({ pagina: String(next) })}
            />
          </Section>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Personal differences
export function PersonalDifferences({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <PersonalDifferencesContent today={today} />
    </ManagementOnly>
  );
}
function PersonalDifferencesContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const [applied, apply] = useAddressState({
    ano: today.slice(0, 4),
    mes: String(Number(today.slice(5, 7))),
    corte: '',
    operador: '',
    pagina: '1',
    tamanho: '50',
  });
  const [draft, setDraft] = useState({ ano: applied.ano, mes: applied.mes, corte: applied.corte });
  const [opened, setOpened] = useState('');
  const { year, month } = period(applied, today);
  const page = positiveInt(applied.pagina, 1, 100000);
  const operators = useGetOperator({ request: { client } });
  const operatorId = isUuid(applied.operador) ? applied.operador : undefined;
  const read = useGetReportPersonalDifferences(
    {
      Year: year,
      Month: month,
      AsOfDate: validDate(applied.corte) ? applied.corte : undefined,
      OperatorId: operatorId,
      Page: page,
      PageSize: positiveInt(applied.tamanho, 50),
    },
    { query: { placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  const names = new Map(
    (data?.people ?? [])
      .filter((row) => row.operatorId)
      .map((row) => [row.operatorId!, row.operatorName]),
  );
  const operatorOptions = [
    { value: '', label: 'Todas as pessoas' },
    ...(operators.data?.data.operators ?? []).map((row) => ({ value: row.id, label: row.name })),
  ];
  if (operatorId && !operatorOptions.some((row) => row.value === operatorId))
    operatorOptions.push({ value: operatorId, label: 'Pessoa fora das opções atuais' });
  return (
    <div className="flex flex-col gap-stack-lg">
      <PeriodForm
        today={today}
        draft={draft}
        setDraft={setDraft}
        busy={read.isFetching}
        onApply={() => apply({ ...draft, pagina: '1' })}
        dirty={isDirty(draft, { ano: applied.ano, mes: applied.mes, corte: applied.corte })}
        values={[
          ...monthFilterValues(year, month, applied.corte, today),
          [
            operatorId
              ? (operators.data?.data.operators.find((row) => row.id === operatorId)?.name ??
                (operators.data ? 'pessoa fora das opções atuais' : 'pessoa selecionada'))
              : 'todas as pessoas',
            filterKind(!operatorId),
          ],
        ]}
        onClear={(cleared) => apply({ ...cleared, operador: '', pagina: '1' })}
        scope={
          data
            ? `${day(data.dateFrom)} a ${day(data.dateTo)} · posição em ${day(data.asOfDate)}`
            : monthLabel(year, month)
        }
      >
        <FormField label="Pessoa">
          <NativeSelect
            value={operatorId ?? ''}
            options={operatorOptions}
            onChange={(event) => apply({ operador: event.target.value, pagina: '1' })}
          />
        </FormField>
      </PeriodForm>
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar as diferenças por pessoa."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando diferenças por pessoa…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Notice kind="info" title="Informativo. Não há desconto automático em folha.">
            <p data-testid="threshold">
              {data.currentShortageThreshold == null
                ? 'Alerta não configurado.'
                : `Alerta atual: faltas acima de ${moneyOf(data, 'currentShortageThreshold')} no mês.`}
            </p>
          </Notice>
          {data.unassignedSourceCount > 0 ? (
            <Notice
              kind="warning"
              title={`${data.unassignedSourceCount} diferença(s) sem pessoa responsável definida.`}
            />
          ) : null}
          <Section id="people" title="Por pessoa">
            {data.people.length === 0 ? (
              <p>Nenhuma diferença neste período.</p>
            ) : (
              <ScrollTable caption="Diferenças por pessoa">
                <thead>
                  <tr>
                    <Th>Pessoa</Th>
                    <Th end>Faltas</Th>
                    <Th end>Sobras</Th>
                    <Th end>Líquido</Th>
                    <Th end>Base do alerta</Th>
                    <Th end>Origens</Th>
                    <Th>Alerta</Th>
                    <Th action>Filtrar</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.people.map((row) => (
                    <tr key={row.operatorId ?? 'unassigned'}>
                      <Td>
                        {row.operatorName ?? 'Sem pessoa definida'}
                        {row.operatorActive === false ? ' · Inativo' : ''}
                      </Td>
                      <Td end>{moneyOf(row, 'shortage')}</Td>
                      <Td end>{moneyOf(row, 'overage')}</Td>
                      <Td end>{signedMoneyOf(row, 'signedNet')}</Td>
                      <Td end>{moneyOf(row, 'thresholdShortageBasis')}</Td>
                      <Td end>{row.sourceCount}</Td>
                      <Td>{row.currentThresholdAlert ? 'Acima do alerta' : '—'}</Td>
                      <Td action>
                        {row.operatorId ? (
                          <Button
                            variant="text"
                            onClick={() => apply({ operador: row.operatorId!, pagina: '1' })}
                          >
                            Ver origens
                          </Button>
                        ) : (
                          '—'
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            )}
          </Section>
          <Section id="entries" title="Origens">
            {data.entries.length === 0 ? (
              <Notice
                kind="neutral"
                title={
                  data.totalCount > 0 ? 'Esta página está vazia.' : 'Nenhuma origem neste filtro'
                }
              />
            ) : (
              <ScrollTable caption="Origens das diferenças">
                <thead>
                  <tr>
                    <Th>Data</Th>
                    <Th>Lançado em</Th>
                    <Th>Origem</Th>
                    <Th>Pessoa</Th>
                    <Th end>Valor da origem</Th>
                    <Th end>Falta</Th>
                    <Th end>Sobra</Th>
                    <Th end>Base do alerta</Th>
                    <Th action>Abrir</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((row) => {
                    const opening = row.sourceKind === 'OpeningDiscrepancy';
                    return (
                      <tr key={`${row.sourceKind}-${row.sourceId}`}>
                        <Td>{day(row.sourceDate)}</Td>
                        <Td>{day(row.postedOn)}</Td>
                        <Td>
                          {personalDifferenceSourceKindLabels[row.sourceKind]}
                          {row.comparisonRevision != null
                            ? ` · revisão ${row.comparisonRevision}`
                            : ''}
                        </Td>
                        <Td>
                          {row.operatorId
                            ? (names.get(row.operatorId) ?? 'Pessoa fora das opções atuais')
                            : 'Sem pessoa definida'}
                        </Td>
                        <Td end>{signedMoneyOf(row, 'sourceSignedAmount')}</Td>
                        <Td end>{moneyOf(row, 'shortageContribution')}</Td>
                        <Td end>{moneyOf(row, 'overageContribution')}</Td>
                        <Td end>{moneyOf(row, 'thresholdShortageContribution')}</Td>
                        <Td action>
                          <div className="flex flex-col gap-stack-xs">
                            <SourceLink href={`${base}/gestao/conferencia/${row.sessionId}`}>
                              Ver sessão
                            </SourceLink>
                            {opening ? (
                              <Button
                                variant="text"
                                aria-expanded={opened === row.sourceId}
                                onClick={() =>
                                  setOpened(opened === row.sourceId ? '' : row.sourceId)
                                }
                              >
                                Responsabilidade da abertura
                              </Button>
                            ) : null}
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </ScrollTable>
            )}
            {opened ? (
              <Section
                id="opening-responsibility"
                title="Responsabilidade da diferença de abertura"
              >
                <OpeningResponsibility
                  id={opened}
                  today={today}
                  onConfirmed={() => void read.refetch()}
                />
              </Section>
            ) : null}
            <Pager
              page={page}
              pageSize={data.pageSize}
              totalPages={Math.max(1, Math.ceil(data.totalCount / data.pageSize))}
              totalCount={data.totalCount}
              busy={read.isFetching}
              label="origens"
              onPage={(next) => apply({ pagina: String(next) })}
            />
          </Section>
        </>
      )}
    </div>
  );
}
