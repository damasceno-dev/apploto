'use client';

import { useRef, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import {
  getReportEmployeeStatementPrint,
  postPeopleCommissionRule,
  postPeopleCommissionRuleIdRevision,
  postPeopleCommissionSource,
  postPeopleCommissionSourceIdRevision,
  postPeoplePayCategory,
  postPeoplePayCategoryIdRevision,
  postPeoplePayItem,
  postPeoplePayItemIdRevision,
  toIfMatch,
  type PayItemKind,
  type RequestCommissionRuleJson,
  type RequestCommissionSourceJson,
  type RequestPayCategoryJson,
  type RequestPayItemJson,
  type ResponseCommissionRuleJson,
  type ResponseCommissionSourceJson,
  type ResponseEmployeeStatementJson,
  type ResponsePayCategoryJson,
  type ResponsePayItemJson,
} from '@loto/api';
import {
  useGetOperator,
  useGetPeopleCommissionRule,
  useGetPeopleCommissionSource,
  useGetPeoplePayCategory,
  useGetPeoplePayItemId,
  useGetReportEmployeeStatement,
  useGetPeopleSpecialDraw,
  useGetSessionSessionIdReview,
} from '@loto/api/queries';
import {
  classificationProvenanceLabels,
  commissionBasisComponentLabels,
  formatDecimal,
  payItemKindLabels,
  peopleSourceCompletenessLabels,
} from '@loto/core';
import { ScreenHeader } from '@/components/shell/screen-header';
import { GroupedList, GroupedListItem } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { FormField, formMeasure } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { StatusBadge } from '@/components/ui/badge';
import { useFinancialCommand } from '@/components/operations/operation-feedback';
import {
  closeHref,
  DateInput,
  day,
  Figure,
  Figures,
  hours,
  Loading,
  ManagementOnly,
  money,
  MonthInput,
  Pager,
  ReadFailure,
  StaleFailure,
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
  isDirty,
  monthLabel,
} from './report-kit';
import {
  AuditFields,
  auditValid,
  DecimalField,
  emptyAudit,
  heads,
  monthStart,
  parseDecimalInput,
  receiptText,
  TextInput,
  useConfirmedReceipt,
  type AuditDraft,
} from './people-kit';
import { AllocationForm, type AllocationSource } from './special-draws';

const two = (value: number | string) => String(value).padStart(2, '0');

// ---------------------------------------------------------------- Employee picker
export function Employees({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <EmployeesContent today={today} />
    </ManagementOnly>
  );
}
function EmployeesContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const operators = useGetOperator({ request: { client } });
  const rows = operators.data?.data.operators ?? [];
  const query = `ano=${today.slice(0, 4)}&mes=${Number(today.slice(5, 7))}`;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context="Funcionários ativos · demonstrativo informativo, não representa pagamento"
        actions={
          <SourceLink href={`${base}/gestao/sorteios-especiais`}>Sorteios especiais</SourceLink>
        }
      />
      <p>
        Demonstrativo informativo por funcionário: itens registrados, comissão proposta, banco de
        horas e sorteios especiais. Não representa pagamento.
      </p>
      <StaleFailure read={operators} />
      {operators.isError && !operators.data ? (
        <ReadFailure
          title="Não foi possível carregar os funcionários."
          error={operators.error}
          retry={() => void operators.refetch()}
        />
      ) : !operators.data ? (
        <Loading label="Carregando funcionários…" />
      ) : rows.length === 0 ? (
        <Notice kind="neutral" title="Nenhum funcionário ativo nesta filial." />
      ) : (
        <GroupedList label="Funcionários ativos">
          {rows.map((row) => (
            <GroupedListItem
              key={row.id}
              primary={
                <SourceLink
                  href={`${base}/relatorios/funcionarios/${row.id}?${query}`}
                  label={`Demonstrativo de ${row.name}`}
                >
                  {row.name}
                </SourceLink>
              }
              trailing={
                <SourceLink
                  href={`${base}/relatorios/funcionarios/${row.id}/banco-de-horas?${query}`}
                  label={`Banco de horas de ${row.name}`}
                >
                  Banco de horas
                </SourceLink>
              }
            />
          ))}
        </GroupedList>
      )}
      <p className="type-helper text-text-secondary">
        Funcionários inativos aparecem pelos links dos relatórios mensais e de diferenças.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- Statement
export function EmployeeStatement({ id, today }: { readonly id: string; readonly today: string }) {
  return (
    <ManagementOnly>
      <StatementContent key={id} id={id} today={today} />
    </ManagementOnly>
  );
}

function StatementContent({ id, today }: { readonly id: string; readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const [applied, apply] = useAddressState({
    ano: today.slice(0, 4),
    mes: String(Number(today.slice(5, 7))),
    corte: '',
    pagina: '1',
  });
  const [draft, setDraft] = useState({ ano: applied.ano, mes: applied.mes, corte: applied.corte });
  const year = /^\d{4}$/.test(applied.ano) ? Number(applied.ano) : Number(today.slice(0, 4));
  const month =
    /^\d{1,2}$/.test(applied.mes) && Number(applied.mes) >= 1 && Number(applied.mes) <= 12
      ? Number(applied.mes)
      : Number(today.slice(5, 7));
  const page =
    /^\d+$/.test(applied.pagina) && Number(applied.pagina) > 0 ? Number(applied.pagina) : 1;
  const params = {
    OperatorId: id,
    Year: year,
    Month: month,
    AsOfDate: validDate(applied.corte) ? applied.corte : undefined,
    Page: page,
    PageSize: 50,
  };
  const read = useGetReportEmployeeStatement(params, {
    query: { placeholderData: keepPreviousData },
    request: { client },
  });
  const data = read.data?.data;
  const scope = data
    ? `${data.operatorName}${data.operatorActive ? '' : ' · Inativo'} · ${day(data.dateFrom)} a ${day(data.dateTo)} · posição em ${day(data.asOfDate)}${data.isLockedPeriod ? ' · mês bloqueado' : ''}`
    : monthLabel(year, month);
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={scope} />
      <ReportFilters
        label="Período do demonstrativo"
        values={monthFilterValues(year, month, applied.corte, today)}
        onClear={() => {
          const cleared = {
            ano: today.slice(0, 4),
            mes: String(Number(today.slice(5, 7))),
            corte: '',
          };
          setDraft(cleared);
          apply({ ...cleared, pagina: '1' });
        }}
        onApply={() => apply({ ...draft, pagina: '1' })}
        busy={read.isFetching}
        dirty={isDirty(draft, { ano: applied.ano, mes: applied.mes, corte: applied.corte })}
      >
        <MonthInput
          value={`${draft.ano}-${two(draft.mes)}`}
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
      </ReportFilters>
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o demonstrativo."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando demonstrativo…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <h2 className="type-section-title" data-testid="employee-name">
            {data.operatorName}
            {data.operatorActive ? '' : ' · Inativo'}
          </h2>
          <Notice kind="info" title="Informativo. Não representa pagamento.">
            <p>
              {data.automaticPayrollDeduction
                ? 'Há desconto automático configurado.'
                : 'Não há desconto automático em folha.'}
            </p>
          </Notice>
          {data.limitations.length ? (
            <Notice kind="warning" title="Limitações deste demonstrativo">
              <ul data-testid="limitations">
                {data.limitations.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </Notice>
          ) : null}
          {!data.custodyHistoryComplete ? (
            <Notice
              kind="warning"
              title={`${data.unresolvedCustodySessionIds.length} sessão(ões) com custódia não resolvida.`}
            />
          ) : null}
          <Figures label="Itens registrados">
            <Figure
              label="Total registrado"
              value={signedMoneyOf(data, 'recordedPaySignedTotal')}
              testId="recorded-total"
            />
            <Figure label="Adicionais" value={moneyOf(data, 'recordedAdditions')} />
            <Figure label="Descontos" value={moneyOf(data, 'recordedDeductions')} />
            <Figure label="Itens" value={String(data.payItemCount)} />
            <Figure label="Sessões" value={String(data.sessionCount)} />
          </Figures>
          <PayItems data={data} today={today} year={year} month={month} />
          <Commission data={data} today={today} year={year} month={month} />
          <Configuration operatorId={id} today={today} />
          <Section id="sessions" title="Sessões">
            {data.sessions.length === 0 ? (
              <p>Nenhuma sessão neste mês.</p>
            ) : (
              <ScrollTable caption="Sessões do funcionário">
                <thead>
                  <tr>
                    <Th>Data</Th>
                    <Th>Situação</Th>
                    <Th>Papel</Th>
                    <Th action>Abrir</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.map((row) => (
                    <tr key={row.sessionId}>
                      <Td>{day(row.sourceDate)}</Td>
                      <Td>
                        <StatusBadge domain="daily-close-status" value={row.status} />
                        {row.historyComplete ? '' : ' · histórico incompleto'}
                      </Td>
                      <Td>
                        {[
                          row.custodianOperatorId === id ? 'custódia' : '',
                          row.recorderOperatorId === id ? 'registro' : '',
                          row.submitterOperatorId === id ? 'envio' : '',
                        ]
                          .filter(Boolean)
                          .join(', ') || '—'}
                      </Td>
                      <Td action>
                        <SourceLink href={closeHref(base, row.sessionId, row.status)}>
                          Ver fechamento
                        </SourceLink>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            )}
            <Pager
              page={page}
              pageSize={data.pageSize}
              totalPages={Math.max(1, Math.ceil(data.sessionCount / data.pageSize))}
              totalCount={data.sessionCount}
              busy={read.isFetching}
              label="sessões"
              onPage={(next) => apply({ pagina: String(next) })}
            />
          </Section>
          <Section id="differences" title="Diferenças de caixa (informativo)">
            {data.differences.people.length === 0 ? (
              <p>Nenhuma diferença neste mês.</p>
            ) : (
              <ul>
                {data.differences.people.map((row) => (
                  <li key={row.operatorId ?? 'none'}>
                    {row.operatorName ?? 'Sem pessoa definida'}: faltas {moneyOf(row, 'shortage')} ·
                    sobras {moneyOf(row, 'overage')} · líquido {signedMoneyOf(row, 'signedNet')}
                  </li>
                ))}
              </ul>
            )}
            <SourceLink
              href={`${base}/relatorios/diferencas-por-pessoa?ano=${year}&mes=${month}&operador=${id}`}
            >
              Ver diferenças por pessoa
            </SourceLink>
          </Section>
          <Section id="attendance" title="Ponto">
            <p data-testid="attendance">
              {hours(data.attendance.totalHours)} trabalhadas · saldo{' '}
              {hours(data.attendance.totalBalanceHours, true)} · {data.attendance.presentDays}{' '}
              presentes · {data.attendance.absentDays} faltas · {data.attendance.abonadoDays}{' '}
              abonados
              {data.attendance.containsInProgress ? ' · inclui dia em andamento' : ''}
            </p>
          </Section>
          <Section id="hour-bank" title="Banco de horas">
            <p data-testid="hour-bank-summary">
              {peopleSourceCompletenessLabels[data.hourBank.completeness]} · saldo final{' '}
              {data.hourBank.closingBalanceHours == null
                ? 'desconhecido'
                : hours(data.hourBank.closingBalanceHours, true)}
            </p>
            {data.hourBank.missingInput ? <p>{data.hourBank.missingInput}</p> : null}
            <SourceLink
              id="open-hour-bank"
              href={`${base}/relatorios/funcionarios/${id}/banco-de-horas?ano=${year}&mes=${month}${validDate(applied.corte) ? `&corte=${applied.corte}` : ''}${page > 1 ? `&pagina=${page}` : ''}`}
            >
              Abrir banco de horas
            </SourceLink>
          </Section>
          <Section id="special-draws" title="Sorteios especiais">
            <p data-testid="special-draw-summary">
              Tarifa Especial oficial {signedMoneyOf(data.specialDraws, 'sourceFeeTotal')} ·
              distribuída {signedMoneyOf(data.specialDraws, 'allocatedFeeTotal')} · saldo sem
              distribuição no período {signedMoneyOf(data.specialDraws, 'unallocatedFeeTotal')} ·
              origem sem mapeamento {signedMoneyOf(data.specialDraws, 'unmappedSourceFeeTotal')}
              {data.specialDraws.sourceMappingComplete ? '' : ' · mapeamento incompleto'}
            </p>
            {data.specialDraws.draws.length ? (
              <ul>
                {data.specialDraws.draws.map((row) => (
                  <li key={row.drawId}>
                    {row.name}: {signedMoneyOf(row, 'allocatedFee')}
                  </li>
                ))}
              </ul>
            ) : null}
            <SpecialFees data={data} today={today} />
            <SourceLink
              href={`${base}/gestao/sorteios-especiais?operador=${id}&ano=${year}&mes=${month}`}
            >
              Abrir sorteios especiais
            </SourceLink>
          </Section>
          <PrintPreview params={params} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Special fees
function SpecialFees({
  data,
  today,
}: {
  readonly data: ResponseEmployeeStatementJson;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const draws = useGetPeopleSpecialDraw({ request: { client } });
  const active = heads(draws.data?.data ?? []).filter((row) => row.enabled);
  const [source, setSource] = useState<AllocationSource | null>(null);
  const confirmed = useConfirmedReceipt();
  const totals = data.specialDraws;
  const from = data.dateFrom.slice(0, 10);
  // Allocations posted in this period that distribute a fee published in an earlier period.
  const earlier = totals.allocations.filter((row) => row.sourceDate.slice(0, 10) < from);
  return (
    <>
      {totals.unallocatedFeeTotal < 0 ? (
        <Notice
          kind="info"
          title="Saldo sem distribuição negativo: há alocações publicadas neste período para tarifas publicadas em outro mês. O valor representa movimentos do período."
        >
          <ul>
            {earlier.map((row) => (
              <li key={row.id}>
                Distribuição de {moneyOf(row, 'amount')}
                {row.cancelled ? ' (cancelamento)' : ''} lançada em {day(row.postedOn)} sobre a
                tarifa de {day(row.sourceDate)}, publicada com {moneyOf(row, 'sourceValue')}{' '}
                (revisão {row.sourceRevision}) ·{' '}
                <SourceLink href={`${base}/gestao/conferencia/${row.sessionId}`}>
                  Ver sessão
                </SourceLink>
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {totals.fees.length ? (
        <ScrollTable caption="Tarifas Especiais das sessões">
          <thead>
            <tr>
              <Th>Data</Th>
              <Th end>Tarifa publicada</Th>
              <Th end>Distribuído</Th>
              <Th end>Sem distribuição</Th>
              <Th>Situação</Th>
              <Th action>Ações</Th>
            </tr>
          </thead>
          <tbody>
            {totals.fees.map((fee) => {
              // The row shows the fee as of this statement; a new allocation always targets its present source.
              const available = fee.currentValue - fee.currentAllocatedAmount;
              const moved = fee.currentRevision !== fee.revision || fee.currentValue !== fee.value;
              return (
                <tr
                  key={fee.sessionFieldEffectId}
                  data-testid={`special-fee-${fee.sessionFieldEffectId}`}
                >
                  <Td>{day(fee.sourceDate)}</Td>
                  <Td end>
                    {moneyOf(fee, 'value')} · revisão {fee.revision}
                    {moved ? (
                      <>
                        <br />
                        Atual: {moneyOf(fee, 'currentValue')} · revisão {fee.currentRevision}
                      </>
                    ) : null}
                  </Td>
                  <Td end>{moneyOf(fee, 'allocatedAmount')}</Td>
                  <Td end>{money(fee.value - fee.allocatedAmount)}</Td>
                  <Td>{fee.official ? 'Oficial' : 'Ainda não oficial'}</Td>
                  <Td action>
                    {fee.currentOfficial && available > 0 && active.length ? (
                      <Button
                        variant="text"
                        onClick={() =>
                          setSource({
                            sessionId: fee.sessionId,
                            sessionFieldEffectId: fee.sessionFieldEffectId,
                            sourceRevision: fee.currentRevision,
                            sourceDate: fee.sourceDate,
                            sourceValue: fee.currentValue,
                          })
                        }
                      >
                        Distribuir tarifa
                      </Button>
                    ) : (
                      <SourceLink href={`${base}/gestao/conferencia/${fee.sessionId}`}>
                        Ver sessão
                      </SourceLink>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </ScrollTable>
      ) : (
        <p>Nenhuma Tarifa Especial de sessão neste período.</p>
      )}
      {draws.data && active.length === 0 && totals.fees.length ? (
        <p>Cadastre um sorteio ativo em Sorteios especiais para distribuir a tarifa.</p>
      ) : null}
      {confirmed.notice}
      {source ? (
        <AllocationForm
          key={source.sessionFieldEffectId}
          edit={{ mode: 'from-source', source }}
          draws={active}
          today={today}
          onClose={(receipt) => {
            setSource(null);
            confirmed.set(receipt);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * The session view that can republish it: a submitted close is withdrawn (Desfazer envio) and resent
 * from its close page; an approved one is reopened from its review; a rejected one is corrected.
 */
function ResubmitLink({ sessionId }: { readonly sessionId: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const read = useGetSessionSessionIdReview(sessionId, { request: { client } });
  const review = read.data?.data;
  if (read.isError && !review)
    return (
      <span className="type-helper text-text-secondary">
        Não foi possível ler o estado da sessão para indicar como reenviá-la.
      </span>
    );
  if (!review) return <span className="type-helper text-text-secondary">Lendo a sessão…</span>;
  const target =
    review.status === 'Approved'
      ? { href: `${base}/gestao/conferencia/${sessionId}`, label: 'Reabrir a sessão' }
      : review.status === 'Rejected'
        ? {
            href: `${base}/fechamentos/${sessionId}/correcao`,
            label: 'Corrigir e reenviar a sessão',
          }
        : review.status === 'Submitted' && !review.allowedActions.canRecall
          ? null
          : {
              href: `${base}/fechamentos/${sessionId}`,
              label: 'Desfazer envio, conferir e reenviar',
            };
  if (!target)
    return (
      <span className="type-helper text-text-secondary">
        Esta sessão está enviada e não pode ser recolhida por você; peça a quem pode recolhê-la.
      </span>
    );
  return (
    <SourceLink href={target.href} label={`${target.label}: sessão da transação reclassificada`}>
      {target.label}
    </SourceLink>
  );
}

// ---------------------------------------------------------------- Pay items
function PayItems({
  data,
  today,
  year,
  month,
}: {
  readonly data: ResponseEmployeeStatementJson;
  readonly today: string;
  readonly year: number;
  readonly month: number;
}) {
  const [editing, setEditing] = useState<ResponsePayItemJson | 'new' | null>(null);
  const payConfirmed = useConfirmedReceipt();
  return (
    <Section id="pay-items" title="Itens de pagamento registrados">
      {data.payItems.length === 0 ? (
        <p>Nenhum item registrado neste mês.</p>
      ) : (
        <ScrollTable caption="Itens de pagamento">
          <thead>
            <tr>
              <Th>Data</Th>
              <Th>Categoria</Th>
              <Th>Natureza</Th>
              <Th end>Valor</Th>
              <Th>Motivo · evidência</Th>
              <Th action>Ações</Th>
            </tr>
          </thead>
          <tbody>
            {data.payItems.map((row) => (
              <tr key={row.id} data-testid={`pay-item-${row.id}`}>
                <Td>{day(row.sourceDate)}</Td>
                <Td>
                  {row.categoryName}
                  {row.commissionCalculationId ? ' · comissão' : ''}
                </Td>
                <Td>{payItemKindLabels[row.kind]}</Td>
                <Td end>
                  {row.cancelled ? 'Cancelado' : moneyOf(row, 'amount')}
                  {row.previousId ? ' · revisado' : ''}
                </Td>
                <Td>
                  {row.reason} · {row.evidence}
                  {row.deductionPolicy ? ` · política: ${row.deductionPolicy}` : ''}
                </Td>
                <Td action>
                  {row.cancelled ? (
                    '—'
                  ) : (
                    <Button variant="text" onClick={() => setEditing(row)}>
                      {data.isLockedPeriod ? 'Corrigir no período aberto' : 'Revisar ou cancelar'}
                    </Button>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      )}
      {payConfirmed.notice}
      {!data.isLockedPeriod && editing === null ? (
        <div>
          <Button variant="secondary" onClick={() => setEditing('new')}>
            Registrar item
          </Button>
        </div>
      ) : null}
      {editing !== null ? (
        <PayItemForm
          key={editing === 'new' ? 'new' : editing.id}
          operatorId={data.operatorId}
          prior={editing === 'new' ? null : editing}
          lockedOrigin={data.isLockedPeriod}
          today={today}
          year={year}
          month={month}
          onClose={(receipt) => {
            setEditing(null);
            payConfirmed.set(receipt);
          }}
        />
      ) : null}
    </Section>
  );
}

function PayItemForm({
  operatorId,
  prior,
  lockedOrigin,
  today,
  year,
  month,
  onClose,
}: {
  readonly operatorId: string;
  readonly prior: ResponsePayItemJson | null;
  readonly lockedOrigin?: boolean;
  readonly today: string;
  readonly year: number;
  readonly month: number;
  readonly onClose: (receipt?: string) => void;
}) {
  const client = useScopedApiClient();
  const categories = useGetPeoplePayCategory({ request: { client } });
  const active = heads(categories.data?.data ?? []).filter((row) => row.enabled);
  const [categoryId, setCategoryId] = useState(prior?.categoryId ?? '');
  const category = active.find((row) => row.id === categoryId);
  const kind: PayItemKind | undefined = prior?.kind ?? category?.kind;
  const [amount, setAmount] = useState(prior ? formatDecimal(prior.amount) : '');
  const [sourceDate, setSourceDate] = useState(
    prior?.sourceDate.slice(0, 10) ?? monthStart(year, month),
  );
  const [policy, setPolicy] = useState(prior?.deductionPolicy ?? '');
  const [cancel, setCancel] = useState(false);
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestPayItemJson, ResponsePayItemJson>(
    prior ? `pay-item-revision:${prior.id}` : `pay-item:${operatorId}:${year}-${month}`,
    async (body, key, options) =>
      prior
        ? (
            await postPeoplePayItemIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
              options,
            )
          ).data
        : (await postPeoplePayItem(body, { 'Idempotency-Key': key }, options)).data,
    (result) =>
      onClose(receiptText(prior ? 'Revisão do item de pagamento' : 'Item de pagamento', result)),
  );
  const wire = parseDecimalInput(amount, 2);
  const commission = !!prior?.commissionCalculationId;
  const valid =
    auditValid(audit) &&
    (prior ? true : !!category) &&
    (prior !== null ||
      (validDate(sourceDate) && sourceDate.slice(0, 7) === `${year}-${two(month)}`)) &&
    (cancel || (wire !== null && Number(wire) > 0)) &&
    (kind !== 'Deduction' || cancel || policy.trim() !== '');
  return (
    <form
      aria-label={prior ? 'Revisar item de pagamento' : 'Registrar item de pagamento'}
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked || !kind) return;
        void command.run({
          operatorId,
          categoryId: prior?.categoryId ?? categoryId,
          sourceMonth: prior?.sourceMonth.slice(0, 10) ?? monthStart(year, month),
          sourceDate: prior?.sourceDate.slice(0, 10) ?? sourceDate,
          amount: commission || cancel ? (prior?.amount ?? 0) : wire!,
          kind,
          deductionPolicy: kind === 'Deduction' ? policy.trim() : null,
          cancelled: cancel,
          commissionCalculationId: prior?.commissionCalculationId ?? null,
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior?.id ?? null,
        });
      }}
    >
      {prior ? (
        <>
          <p>
            {prior.categoryName} · {payItemKindLabels[prior.kind]} · origem {day(prior.sourceDate)}
          </p>
          {lockedOrigin ? (
            <Notice
              kind="info"
              title="O mês de origem está bloqueado. A correção é lançada na data de lançamento informada, em um mês aberto, e registra só a diferença; o original continua no histórico."
            />
          ) : null}
        </>
      ) : (
        <>
          <FormField label="Categoria">
            <NativeSelect
              value={categoryId}
              options={[
                {
                  value: '',
                  label: active.length ? 'Escolha a categoria' : 'Nenhuma categoria ativa',
                },
                ...active.map((row) => ({
                  value: row.id,
                  label: `${row.name} · ${payItemKindLabels[row.kind]}`,
                })),
              ]}
              onChange={(event) => setCategoryId(event.target.value)}
            />
          </FormField>
          <DateInput
            label="Data de origem"
            value={sourceDate}
            today={today}
            onChange={setSourceDate}
          />
        </>
      )}
      {prior ? (
        <label className="flex items-center gap-inline-sm">
          <input
            type="checkbox"
            checked={cancel}
            onChange={(event) => setCancel(event.target.checked)}
          />
          Cancelar este item
        </label>
      ) : null}
      {!cancel && !commission ? (
        <DecimalField label="Valor (R$)" value={amount} onChange={setAmount} digits={2} />
      ) : null}
      {commission && !cancel ? (
        <p>O valor de uma comissão registrada só muda por nova proposta conferida.</p>
      ) : null}
      {kind === 'Deduction' && !cancel ? (
        <TextInput
          label="Política do desconto"
          value={policy}
          onChange={setPolicy}
          maxLength={1000}
        />
      ) : null}
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div className="flex flex-wrap gap-inline-md">
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          {cancel ? 'Cancelar item' : prior ? 'Salvar revisão' : 'Registrar item'}
        </Button>
        <Button variant="text" onClick={() => onClose()}>
          Fechar
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}

// ---------------------------------------------------------------- Commission
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const divergencePattern = new RegExp(
  `transação (${uuid}) diverge da base publicada\\. Ressubmeter a sessão (${uuid})`,
  'i',
);

/**
 * The statement reports a publication divergence only as text that names the reclassified
 * transaction and the session whose official resubmission publishes the new basis.
 */
export function publicationDivergence(text: string) {
  const match = divergencePattern.exec(text);
  return match
    ? { transactionId: match[1]!.toLowerCase(), sessionId: match[2]!.toLowerCase() }
    : null;
}

function Commission({
  data,
  today,
  year,
  month,
}: {
  readonly data: ResponseEmployeeStatementJson;
  readonly today: string;
  readonly year: number;
  readonly month: number;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const c = data.commission;
  const categories = useGetPeoplePayCategory({ request: { client } });
  const additions = heads(categories.data?.data ?? []).filter(
    (row) => row.enabled && row.kind === 'Addition',
  );
  const [categoryId, setCategoryId] = useState('');
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestPayItemJson, ResponsePayItemJson>(
    `commission:${data.operatorId}:${year}-${month}`,
    async (body, key, options) =>
      (await postPeoplePayItem(body, { 'Idempotency-Key': key }, options)).data,
  );
  const canRecord =
    !data.isLockedPeriod &&
    c.completeness === 'Complete' &&
    !!c.calculationId &&
    c.proposedAmount != null &&
    c.proposedAmount > 0 &&
    !c.requiresReconciliation &&
    !c.recordedPayItemId;
  return (
    <Section id="commission" title="Comissão proposta">
      <p data-testid="commission-state">
        {peopleSourceCompletenessLabels[c.completeness]} · base conhecida{' '}
        {signedMoneyOf(c, 'knownBasis')} · {c.basisSourceCount} origens · proposta{' '}
        {c.proposedAmount == null ? 'indisponível' : moneyOf(c, 'proposedAmount')}
      </p>
      <p>
        Já registrado neste mês: {moneyOf(c, 'recordedSourceMonthAmount')}
        {c.differenceFromRecorded != null && c.differenceFromRecorded !== 0
          ? ` · diferença da proposta ${signedMoneyOf(c, 'differenceFromRecorded')}`
          : ''}
      </p>
      {c.requiresReconciliation ? (
        <Notice
          kind="warning"
          title="A proposta mudou depois do registro desta comissão. Confira a base e reconcilie explicitamente o valor registrado."
        />
      ) : null}
      {c.missingInputs.length ? (
        <Notice kind="warning" title="Faltam informações para a comissão">
          <ul>
            {c.missingInputs.map((text) => {
              const divergence = publicationDivergence(text);
              return (
                <li key={text} className="flex flex-col gap-stack-xs">
                  <span>{text}</span>
                  {divergence ? (
                    <span className="flex flex-wrap gap-inline-md">
                      <SourceLink
                        href={`${base}/transacoes/${divergence.transactionId}`}
                        label="Abrir a transação reclassificada"
                      >
                        Abrir transação
                      </SourceLink>
                      <ResubmitLink sessionId={divergence.sessionId} />
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Notice>
      ) : null}
      {c.basis.length ? (
        <ScrollTable caption="Base da comissão">
          <thead>
            <tr>
              <Th>Data</Th>
              <Th>Componente</Th>
              <Th end>Valor</Th>
              <Th end>Taxa</Th>
              <Th end>Comissão (sem arredondar)</Th>
              <Th>Classificação</Th>
              <Th action>Abrir</Th>
            </tr>
          </thead>
          <tbody>
            {c.basis.map((row) => (
              <tr key={`${row.component}-${row.sourceId}`}>
                <Td>{day(row.sourceDate)}</Td>
                <Td>
                  {commissionBasisComponentLabels[row.component]}
                  {row.postingHistoryComplete ? '' : ' · histórico incompleto'}
                </Td>
                <Td end>{signedMoneyOf(row, 'signedAmount')}</Td>
                <Td end>{row.ratePercent == null ? '—' : `${formatDecimal(row.ratePercent)}%`}</Td>
                <Td end>
                  {row.unroundedCommission == null ? '—' : formatDecimal(row.unroundedCommission)}
                </Td>
                <Td>
                  {row.classificationProvenance
                    ? classificationProvenanceLabels[row.classificationProvenance]
                    : '—'}
                </Td>
                <Td action>
                  {row.transactionId ? (
                    <SourceLink href={`${base}/transacoes/${row.transactionId}`}>
                      Abrir transação
                    </SourceLink>
                  ) : row.sessionId ? (
                    <SourceLink href={`${base}/gestao/conferencia/${row.sessionId}`}>
                      Ver sessão
                    </SourceLink>
                  ) : (
                    row.evidence
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      ) : null}
      {c.recordedPayItemId &&
      c.requiresReconciliation &&
      !data.isLockedPeriod &&
      c.completeness === 'Complete' &&
      c.calculationId &&
      c.proposedAmount != null &&
      c.proposedAmount > 0 ? (
        <ReconcileCommission
          key={`${c.recordedPayItemId}:${c.calculationId}`}
          recordedId={c.recordedPayItemId}
          calculationId={c.calculationId}
          proposed={c.proposedAmount}
          today={today}
        />
      ) : c.recordedPayItemId ? (
        <p>Comissão deste mês já registrada como item de pagamento.</p>
      ) : canRecord ? (
        <form
          aria-label="Registrar comissão proposta"
          className={cn('flex flex-col gap-stack-md', formMeasure)}
          onSubmit={(event) => {
            event.preventDefault();
            if (!categoryId || !auditValid(audit) || command.blocked) return;
            void command.run({
              operatorId: data.operatorId,
              categoryId,
              sourceMonth: monthStart(year, month),
              sourceDate:
                data.dateTo.slice(0, 10) <= audit.postedOn
                  ? data.dateTo.slice(0, 10)
                  : audit.postedOn,
              amount: c.proposedAmount!,
              kind: 'Addition',
              cancelled: false,
              commissionCalculationId: c.calculationId!,
              postedOn: audit.postedOn,
              reason: audit.reason.trim(),
              evidence: audit.evidence.trim(),
            });
          }}
        >
          <FormField label="Categoria do adicional">
            <NativeSelect
              value={categoryId}
              options={[
                {
                  value: '',
                  label: additions.length
                    ? 'Escolha a categoria'
                    : 'Nenhuma categoria de adicional ativa',
                },
                ...additions.map((row) => ({ value: row.id, label: row.name })),
              ]}
              onChange={(event) => setCategoryId(event.target.value)}
            />
          </FormField>
          <AuditFields value={audit} onChange={setAudit} today={today} />
          <div>
            <Button
              type="submit"
              variant="primary"
              disabled={!categoryId || !auditValid(audit)}
              loading={command.inFlight}
            >
              Registrar comissão de {moneyOf(c, 'proposedAmount')}
            </Button>
          </div>
          {command.feedback}
        </form>
      ) : null}
    </Section>
  );
}

/** An explicit revision of the recorded commission item to the current proposal; never automatic. */
function ReconcileCommission({
  recordedId,
  calculationId,
  proposed,
  today,
}: {
  readonly recordedId: string;
  readonly calculationId: string;
  readonly proposed: number;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const read = useGetPeoplePayItemId(recordedId, { request: { client } });
  const prior = read.data?.data;
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestPayItemJson, ResponsePayItemJson>(
    `commission-reconcile:${recordedId}:${calculationId}`,
    async (body, key, options) =>
      (
        await postPeoplePayItemIdRevision(
          recordedId,
          body,
          { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior!.version) },
          options,
        )
      ).data,
  );
  if (read.isError && !prior)
    return (
      <ReadFailure
        title="Não foi possível ler a comissão registrada."
        error={read.error}
        retry={() => void read.refetch()}
      />
    );
  if (!prior) return <Loading label="Carregando comissão registrada…" />;
  return (
    <form
      aria-label="Reconciliar comissão registrada"
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!auditValid(audit) || command.blocked) return;
        void command.run({
          operatorId: prior.operatorId,
          categoryId: prior.categoryId,
          sourceMonth: prior.sourceMonth.slice(0, 10),
          sourceDate: prior.sourceDate.slice(0, 10),
          amount: proposed,
          kind: prior.kind,
          cancelled: false,
          commissionCalculationId: calculationId,
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior.id,
        });
      }}
    >
      <p>
        Registrado: {moneyOf(prior, 'amount')} · proposta atual: {money(proposed)}. A revisão
        substitui o valor registrado deste mês; o registro anterior permanece no histórico.
      </p>
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div>
        <Button
          type="submit"
          variant="primary"
          disabled={!auditValid(audit)}
          loading={command.inFlight}
        >
          Reconciliar para {money(proposed)}
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}

/** The explicit source roles the server accepts (spec §3.34); names never determine the basis. */
const commissionSourceRoles = ['BolaoLeftover', 'EnteredPrize'] as const;
function commissionSourceRoleLabel(value: string): string {
  return value === 'BolaoLeftover'
    ? 'Sobra de bolão'
    : value === 'EnteredPrize'
      ? 'Prêmio informado'
      : value;
}

// ---------------------------------------------------------------- Configuration
function Configuration({
  operatorId,
  today,
}: {
  readonly operatorId: string;
  readonly today: string;
}) {
  return (
    <Section id="configuration" title="Configuração de pagamento e comissão">
      <PayCategories today={today} />
      <CommissionRules operatorId={operatorId} today={today} />
      <CommissionSources operatorId={operatorId} today={today} />
    </Section>
  );
}

function PayCategories({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const read = useGetPeoplePayCategory({ request: { client } });
  const [editing, setEditing] = useState<ResponsePayCategoryJson | 'new' | null>(null);
  const categoryConfirmed = useConfirmedReceipt();
  const rows = heads(read.data?.data ?? []);
  return (
    <div className="flex flex-col gap-stack-sm">
      <h3 className="type-body-strong">Categorias de pagamento</h3>
      <StaleFailure read={read} />
      {read.isError && !read.data ? (
        <ReadFailure
          title="Não foi possível carregar as categorias."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              {row.name} · {payItemKindLabels[row.kind]}
              {row.enabled ? '' : ' · desativada'}{' '}
              <Button variant="text" onClick={() => setEditing(row)}>
                Revisar
              </Button>
            </li>
          ))}
        </ul>
      )}
      {categoryConfirmed.notice}
      {editing === null ? (
        <div>
          <Button variant="text" onClick={() => setEditing('new')}>
            Nova categoria
          </Button>
        </div>
      ) : (
        <PayCategoryForm
          key={editing === 'new' ? 'new' : editing.id}
          prior={editing === 'new' ? null : editing}
          today={today}
          onClose={(receipt) => {
            setEditing(null);
            categoryConfirmed.set(receipt);
          }}
        />
      )}
    </div>
  );
}

function PayCategoryForm({
  prior,
  today,
  onClose,
}: {
  readonly prior: ResponsePayCategoryJson | null;
  readonly today: string;
  readonly onClose: (receipt?: string) => void;
}) {
  const [name, setName] = useState(prior?.name ?? '');
  const [kind, setKind] = useState<PayItemKind>(prior?.kind ?? 'Addition');
  const [enabled, setEnabled] = useState(prior?.enabled ?? true);
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestPayCategoryJson, ResponsePayCategoryJson>(
    prior ? `pay-category-revision:${prior.id}` : 'pay-category',
    async (body, key, options) =>
      prior
        ? (
            await postPeoplePayCategoryIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
              options,
            )
          ).data
        : (await postPeoplePayCategory(body, { 'Idempotency-Key': key }, options)).data,
    (result) => onClose(receiptText('Categoria', result)),
  );
  const valid = name.trim() !== '' && auditValid(audit);
  return (
    <form
      aria-label={prior ? 'Revisar categoria' : 'Nova categoria'}
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked) return;
        void command.run({
          name: name.trim(),
          kind,
          enabled,
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior?.id ?? null,
        });
      }}
    >
      <TextInput label="Nome da categoria" value={name} onChange={setName} />
      {prior ? (
        <p>Natureza: {payItemKindLabels[prior.kind]}</p>
      ) : (
        <FormField label="Natureza">
          <NativeSelect
            value={kind}
            options={(['Addition', 'Deduction'] as const).map((value) => ({
              value,
              label: payItemKindLabels[value],
            }))}
            onChange={(event) => setKind(event.target.value as PayItemKind)}
          />
        </FormField>
      )}
      <label className="flex items-center gap-inline-sm">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        Categoria ativa
      </label>
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div className="flex flex-wrap gap-inline-md">
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          Salvar categoria
        </Button>
        <Button variant="text" onClick={() => onClose()}>
          Fechar
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}

function CommissionRules({
  operatorId,
  today,
}: {
  readonly operatorId: string;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const read = useGetPeopleCommissionRule({ request: { client } });
  const [editing, setEditing] = useState<ResponseCommissionRuleJson | 'new' | null>(null);
  const ruleConfirmed = useConfirmedReceipt();
  const rows = heads(read.data?.data ?? []).filter((row) => row.operatorId === operatorId);
  return (
    <div className="flex flex-col gap-stack-sm">
      <h3 className="type-body-strong">Regras de comissão</h3>
      <StaleFailure read={read} />
      {read.isError && !read.data ? (
        <ReadFailure
          title="Não foi possível carregar as regras."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !read.data ? (
        <Loading label="Carregando regras…" />
      ) : rows.length === 0 ? (
        <p>Nenhuma regra de comissão para este funcionário.</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              {day(row.effectiveFrom)} a {day(row.effectiveTo)} · {formatDecimal(row.ratePercent)}%
              ·{' '}
              {[
                row.includeBolaoFee ? 'tarifa de bolão' : '',
                row.includeSpecialFee ? 'tarifa especial' : '',
                row.includeExplicitSources ? 'origens explícitas' : '',
              ]
                .filter(Boolean)
                .join(', ') || 'sem componentes'}
              {row.enabled ? '' : ' · desativada'}{' '}
              <Button variant="text" onClick={() => setEditing(row)}>
                Revisar
              </Button>
            </li>
          ))}
        </ul>
      )}
      {ruleConfirmed.notice}
      {editing === null ? (
        <div>
          <Button variant="text" onClick={() => setEditing('new')}>
            Nova regra
          </Button>
        </div>
      ) : (
        <CommissionRuleForm
          key={editing === 'new' ? 'new' : editing.id}
          operatorId={operatorId}
          prior={editing === 'new' ? null : editing}
          today={today}
          onClose={(receipt) => {
            setEditing(null);
            ruleConfirmed.set(receipt);
          }}
        />
      )}
    </div>
  );
}

function CommissionRuleForm({
  operatorId,
  prior,
  today,
  onClose,
}: {
  readonly operatorId: string;
  readonly prior: ResponseCommissionRuleJson | null;
  readonly today: string;
  readonly onClose: (receipt?: string) => void;
}) {
  const [from, setFrom] = useState(prior?.effectiveFrom.slice(0, 10) ?? '');
  const [to, setTo] = useState(prior?.effectiveTo.slice(0, 10) ?? '');
  const [rate, setRate] = useState(prior ? formatDecimal(prior.ratePercent) : '');
  const [bolao, setBolao] = useState(prior?.includeBolaoFee ?? false);
  const [special, setSpecial] = useState(prior?.includeSpecialFee ?? false);
  const [explicit, setExplicit] = useState(prior?.includeExplicitSources ?? false);
  const [enabled, setEnabled] = useState(prior?.enabled ?? true);
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestCommissionRuleJson, ResponseCommissionRuleJson>(
    prior ? `commission-rule-revision:${prior.id}` : `commission-rule:${operatorId}`,
    async (body, key, options) =>
      prior
        ? (
            await postPeopleCommissionRuleIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
              options,
            )
          ).data
        : (await postPeopleCommissionRule(body, { 'Idempotency-Key': key }, options)).data,
    (result) => onClose(receiptText('Regra de comissão', result)),
  );
  const wire = parseDecimalInput(rate, 4);
  const valid =
    validDate(from) &&
    validDate(to) &&
    from <= to &&
    wire !== null &&
    Number(wire) >= 0 &&
    auditValid(audit);
  return (
    <form
      aria-label={prior ? 'Revisar regra de comissão' : 'Nova regra de comissão'}
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked) return;
        void command.run({
          operatorId,
          effectiveFrom: from,
          effectiveTo: to,
          ratePercent: wire!,
          includeBolaoFee: bolao,
          includeSpecialFee: special,
          includeExplicitSources: explicit,
          enabled,
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior?.id ?? null,
        });
      }}
    >
      <DateInput label="Vigência de" value={from} today={today} onChange={setFrom} />
      <DateInput label="Vigência até" value={to} today={today} onChange={setTo} />
      <DecimalField label="Taxa (%)" value={rate} onChange={setRate} digits={4} />
      <fieldset className="flex flex-col gap-stack-xs">
        <legend>Componentes da base</legend>
        <label className="flex items-center gap-inline-sm">
          <input
            type="checkbox"
            checked={bolao}
            onChange={(event) => setBolao(event.target.checked)}
          />
          Tarifa de bolão
        </label>
        <label className="flex items-center gap-inline-sm">
          <input
            type="checkbox"
            checked={special}
            onChange={(event) => setSpecial(event.target.checked)}
          />
          Tarifa especial
        </label>
        <label className="flex items-center gap-inline-sm">
          <input
            type="checkbox"
            checked={explicit}
            onChange={(event) => setExplicit(event.target.checked)}
          />
          Origens explícitas
        </label>
      </fieldset>
      <label className="flex items-center gap-inline-sm">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        Regra ativa
      </label>
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div className="flex flex-wrap gap-inline-md">
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          Salvar regra
        </Button>
        <Button variant="text" onClick={() => onClose()}>
          Fechar
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}

function CommissionSources({
  operatorId,
  today,
}: {
  readonly operatorId: string;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const read = useGetPeopleCommissionSource({ request: { client } });
  const [editing, setEditing] = useState<ResponseCommissionSourceJson | 'new' | null>(null);
  const sourceConfirmed = useConfirmedReceipt();
  const rows = heads(read.data?.data ?? []).filter((row) => row.operatorId === operatorId);
  return (
    <div className="flex flex-col gap-stack-sm">
      <h3 className="type-body-strong">Origens explícitas de comissão</h3>
      <StaleFailure read={read} />
      {read.isError && !read.data ? (
        <ReadFailure
          title="Não foi possível carregar as origens."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !read.data ? (
        <Loading label="Carregando origens…" />
      ) : rows.length === 0 ? (
        <p>Nenhuma origem explícita para este funcionário.</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.id}>
              {day(row.sourceDate)} · {commissionSourceRoleLabel(row.sourceRole)} ·{' '}
              {signedMoneyOf(row, 'signedAmount')} · {row.externalIdentity}{' '}
              <Button variant="text" onClick={() => setEditing(row)}>
                Revisar
              </Button>
            </li>
          ))}
        </ul>
      )}
      {sourceConfirmed.notice}
      {editing === null ? (
        <div>
          <Button variant="text" onClick={() => setEditing('new')}>
            Nova origem
          </Button>
        </div>
      ) : (
        <CommissionSourceForm
          key={editing === 'new' ? 'new' : editing.id}
          operatorId={operatorId}
          prior={editing === 'new' ? null : editing}
          today={today}
          onClose={(receipt) => {
            setEditing(null);
            sourceConfirmed.set(receipt);
          }}
        />
      )}
    </div>
  );
}

function CommissionSourceForm({
  operatorId,
  prior,
  today,
  onClose,
}: {
  readonly operatorId: string;
  readonly prior: ResponseCommissionSourceJson | null;
  readonly today: string;
  readonly onClose: (receipt?: string) => void;
}) {
  const [date, setDate] = useState(prior?.sourceDate.slice(0, 10) ?? '');
  const [amount, setAmount] = useState(prior ? formatDecimal(prior.signedAmount) : '');
  const [identity, setIdentity] = useState(prior?.externalIdentity ?? '');
  const [role, setRole] = useState(prior?.sourceRole ?? '');
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestCommissionSourceJson, ResponseCommissionSourceJson>(
    prior ? `commission-source-revision:${prior.id}` : `commission-source:${operatorId}`,
    async (body, key, options) =>
      prior
        ? (
            await postPeopleCommissionSourceIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
              options,
            )
          ).data
        : (await postPeopleCommissionSource(body, { 'Idempotency-Key': key }, options)).data,
    (result) => onClose(receiptText('Origem de comissão', result)),
  );
  const wire = parseDecimalInput(amount, 2);
  const valid =
    validDate(date) &&
    wire !== null &&
    identity.trim() !== '' &&
    role.trim() !== '' &&
    auditValid(audit);
  return (
    <form
      aria-label={prior ? 'Revisar origem de comissão' : 'Nova origem de comissão'}
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked) return;
        void command.run({
          operatorId,
          sourceDate: date,
          signedAmount: wire!,
          externalIdentity: identity.trim(),
          sourceRole: role.trim(),
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior?.id ?? null,
        });
      }}
    >
      <DateInput label="Data de origem" value={date} today={today} onChange={setDate} />
      <DecimalField
        label="Valor (R$, negativo para estorno)"
        value={amount}
        onChange={setAmount}
        digits={2}
      />
      <TextInput label="Identificação externa" value={identity} onChange={setIdentity} />
      {prior ? (
        <p>Papel da origem: {commissionSourceRoleLabel(prior.sourceRole)}</p>
      ) : (
        <FormField label="Papel da origem">
          <NativeSelect
            value={role}
            options={[
              { value: '', label: 'Escolha o papel' },
              ...commissionSourceRoles.map((value) => ({
                value,
                label: commissionSourceRoleLabel(value),
              })),
            ]}
            onChange={(event) => setRole(event.target.value)}
          />
        </FormField>
      )}
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div className="flex flex-wrap gap-inline-md">
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          Salvar origem
        </Button>
        <Button variant="text" onClick={() => onClose()}>
          Fechar
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}

// ---------------------------------------------------------------- Print
/**
 * The server's HTML print, in a sandbox that runs no scripts, forms or navigation. Same-origin is
 * kept only so this page can ask the frame to print.
 */
function PrintPreview({
  params,
}: {
  readonly params: Parameters<typeof getReportEmployeeStatementPrint>[0];
}) {
  const client = useScopedApiClient();
  const [html, setHtml] = useState<string | null>(null);
  const [failure, setFailure] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <Section id="print" title="Impressão">
      <div className="flex flex-wrap gap-inline-md">
        <Button
          variant="secondary"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setFailure(null);
            try {
              setHtml((await getReportEmployeeStatementPrint(params, { client })).data);
            } catch (error) {
              setFailure(
                error && typeof error === 'object' && 'errorMessages' in error
                  ? (error as { errorMessages: readonly string[] }).errorMessages
                  : [],
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          Visualizar impressão
        </Button>
        {html !== null ? (
          <Button variant="primary" onClick={() => frame.current?.contentWindow?.print()}>
            Imprimir
          </Button>
        ) : null}
      </div>
      {failure ? (
        <Notice kind="danger" title="Não foi possível gerar a impressão." messages={failure} />
      ) : null}
      {html !== null ? (
        <iframe
          ref={frame}
          title="Demonstrativo para impressão"
          sandbox="allow-same-origin allow-modals"
          srcDoc={html}
          className="h-[600px] w-full border border-border-default"
          data-testid="print-preview"
        />
      ) : null}
    </Section>
  );
}
