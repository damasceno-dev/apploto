'use client';

import { decimalTextOf } from '@/lib/exact-decimals';
import { useState, type ReactNode } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import type { OverviewSectionStatus } from '@loto/api';
import { useGetReportManagementOverview } from '@loto/api/queries';
import {
  accountTypeLabels,
  dailyCloseStatusLabels,
  formatWallDateTime,
  settlementInstrumentLabels,
} from '@loto/core';
import { cn } from '@/lib/cn';
import { ScreenHeader } from '@/components/shell/screen-header';
import { DetailList } from '@/components/ui/detail-list';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { AuditInstant } from '@/client/format/audit-instant';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import {
  closeHref,
  day,
  Figure,
  Figures,
  hours,
  Loading,
  ManagementOnly,
  monthLabel,
  ReadFailure,
  ScrollTable,
  meanMoney,
  SourceLink,
  Td,
  Th,
  useAddressState,
  useBase,
  MonthInput,
  typeConfigurationLimit,
  moneyOf,
  signedMoneyOf,
  ReportFilters,
} from './report-kit';

export function Overview({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <OverviewContent today={today} />
    </ManagementOnly>
  );
}

function Region({
  id,
  title,
  status,
  scope,
  children,
  link,
  full = false,
}: {
  readonly id: string;
  readonly title: string;
  readonly status: OverviewSectionStatus;
  readonly scope: ReactNode;
  readonly children: ReactNode;
  readonly link?: ReactNode;
  /** Both columns on wide layouts, for a table of figures that half the width cannot hold. */
  readonly full?: boolean;
}) {
  return (
    <section
      aria-labelledby={`${id}-heading`}
      data-section={id}
      className={cn(
        'flex min-w-0 flex-col gap-stack-sm border-t border-border-subtle pt-4',
        full && 'wide:col-span-2',
      )}
    >
      <div className="flex flex-wrap items-center gap-inline-md">
        <h2 id={`${id}-heading`} tabIndex={-1} className="type-section-title">
          {title}
        </h2>
        <StatusBadge domain="overview-section-status" value={status} />
      </div>
      <p className="type-helper text-text-secondary">{scope}</p>
      {children}
      {link}
    </section>
  );
}
const two = (value: number) => String(value).padStart(2, '0');

function OverviewContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const [applied, apply] = useAddressState({ ano: '', mes: '' });
  const [draft, setDraft] = useState(
    applied.ano && applied.mes ? `${applied.ano}-${two(Number(applied.mes))}` : today.slice(0, 7),
  );
  const params =
    /^\d{4}$/.test(applied.ano) && /^\d{1,2}$/.test(applied.mes)
      ? { Year: Number(applied.ano), Month: Number(applied.mes) }
      : undefined;
  const read = useGetReportManagementOverview(params, {
    query: { placeholderData: keepPreviousData, refetchOnWindowFocus: false },
    request: { client },
  });
  const data = read.data?.data;
  const stale = read.isError && !!data;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          data
            ? `${monthLabel(data.year, data.month)} · ${day(data.monthDateFrom)} a ${day(data.monthDateTo)}${data.isPartialMonth ? ` · Mês parcial até ${day(data.asOfDate)}` : ''}`
            : params
              ? monthLabel(params.Year, params.Month)
              : 'Mês atual da filial'
        }
        actions={
          <Button
            variant="secondary"
            disabled={read.isFetching}
            onClick={() => void read.refetch()}
          >
            Atualizar
          </Button>
        }
      />
      <ReportFilters
        label="Mês do Dashboard"
        values={[
          params
            ? [monthLabel(params.Year, params.Month), 'set']
            : ['mês atual da filial', 'default'],
        ]}
        onClear={() => {
          setDraft(today.slice(0, 7));
          apply({ ano: '', mes: '' });
        }}
        busy={read.isFetching}
        dirty={draft !== (params ? `${params.Year}-${two(params.Month)}` : today.slice(0, 7))}
        onApply={() => {
          if (/^\d{4}-\d{2}$/.test(draft))
            apply({ ano: draft.slice(0, 4), mes: String(Number(draft.slice(5, 7))) });
        }}
      >
        <MonthInput value={draft} onChange={setDraft} />
      </ReportFilters>
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o Dashboard."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando Dashboard…" />
      ) : (
        <>
          {stale ? (
            <ReadFailure
              title="Dados anteriores — desatualizados. A atualização falhou."
              error={read.error}
              retry={() => void read.refetch()}
            />
          ) : null}
          <p role="status" aria-live="polite" className="type-helper text-text-secondary">
            {read.isFetching
              ? 'Atualizando…'
              : `Dashboard atualizado — ${monthLabel(data.year, data.month)}; posição em ${day(data.asOfDate)}`}
          </p>
          <div data-testid="overview-clock">
            <DetailList
              rows={[
                {
                  label: 'Mês',
                  value: `${monthLabel(data.year, data.month)} · ${day(data.monthDateFrom)} a ${day(data.monthDateTo)}${data.isPartialMonth ? ` · Mês parcial até ${day(data.asOfDate)}` : ''}`,
                },
                { label: 'Posição em', value: day(data.asOfDate) },
                {
                  label: 'Atualizado às',
                  value: `${formatWallDateTime(data.branchLocalNow)} (horário da lotérica)`,
                },
              ]}
            />
          </div>
          <details>
            <summary className="cursor-pointer text-text-link">Sobre esta atualização</summary>
            <p>
              Gerado em <AuditInstant value={data.generatedAtUtc} /> (fuso do dispositivo). Todos os
              blocos usam a mesma atualização. Atualize para ver novos lançamentos.
            </p>
            <p>
              Posição bancária{' '}
              {data.postedReports.bankPositionComplete
                ? 'completa'
                : 'não comprovada (o relatório não fecha a posição bancária)'}{' '}
              para os relatórios por data de lançamento.
            </p>
          </details>
          <div className="grid gap-stack-lg wide:grid-cols-2">
            <Region
              id="queue"
              title="Pendências de hoje"
              status={data.queue.status}
              scope={day(data.queue.date)}
              link={
                <SourceLink href={`${base}/gestao/fila?data=${data.queue.date.slice(0, 10)}`}>
                  Abrir fila de trabalho
                </SourceLink>
              }
            >
              <Figures label="Pendências de hoje">
                <Figure label="Para conferir" value={String(data.queue.pendingApprovalCount)} />
                <Figure label="Rejeitados" value={String(data.queue.rejectedCount)} />
                <Figure label="Não enviados" value={String(data.queue.notSubmittedCount)} />
                <Figure
                  label="Dias anteriores (enviados / rejeitados / rascunhos)"
                  value={`${data.queue.backlogSubmittedCount} / ${data.queue.backlogRejectedCount} / ${data.queue.backlogDraftCount}`}
                  caption={
                    data.queue.oldestPendingDate
                      ? `Mais antigo: ${day(data.queue.oldestPendingDate)}`
                      : 'Sem pendência anterior'
                  }
                />
                <Figure
                  label="Rascunhos em dias desbloqueados"
                  value={String(data.queue.unlockedDraftTransactionCount)}
                />
                <Figure
                  label="Pedidos de vínculo"
                  value={String(data.queue.pendingOperatorLinkRequestCount)}
                />
              </Figures>
            </Region>
            <Region
              id="recent"
              title="Fechamentos recentes"
              status={data.recentCloses.status}
              scope={`${day(data.recentCloses.dateFrom)} a ${day(data.recentCloses.dateTo)} · Mostrando ${data.recentCloses.items.length} de ${data.recentCloses.totalCount}; limite ${data.recentCloses.previewLimit}`}
              link={
                <div className="flex flex-wrap gap-inline-md">
                  {Array.from(
                    new Set([
                      data.recentCloses.dateFrom.slice(0, 7),
                      data.recentCloses.dateTo.slice(0, 7),
                    ]),
                  ).map((ym) => (
                    <SourceLink
                      key={ym}
                      href={`${base}/relatorios/fechamento-mensal/${ym.slice(0, 4)}/${Number(ym.slice(5, 7))}`}
                    >
                      Ver fechamento mensal de{' '}
                      {monthLabel(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)))}
                    </SourceLink>
                  ))}
                </div>
              }
            >
              {data.recentCloses.status === 'Empty' ? (
                <p>Nenhum fechamento neste período.</p>
              ) : (
                <>
                  <p>
                    {data.recentCloses.totalCount} fechamentos · Rascunho{' '}
                    {data.recentCloses.draftCount} · Enviado {data.recentCloses.submittedCount} ·
                    Aprovado {data.recentCloses.approvedCount} · Rejeitado{' '}
                    {data.recentCloses.rejectedCount}
                  </p>
                  <ul className="flex flex-col gap-stack-xs">
                    {data.recentCloses.items.map((close) => (
                      <li
                        key={close.dailyCloseId}
                        className="flex flex-wrap items-center gap-inline-sm"
                      >
                        <span>
                          {day(close.date)} · {close.accountName}
                          {close.accountActive ? '' : ' (conta inativa)'}
                        </span>
                        <StatusBadge domain="daily-close-status" value={close.status} />
                        <span>
                          {close.officialVariance === null || close.officialVariance === undefined
                            ? 'Sem diferença oficial'
                            : signedMoneyOf(close, 'officialVariance')}
                        </span>
                        <span className="type-helper">
                          Registrado por {close.recordedByUserName ?? '—'}
                          {close.recordedByOperatorName
                            ? ` (${close.recordedByOperatorName})`
                            : ''}{' '}
                          ·{' '}
                          {close.submittedByUserName
                            ? `Enviado por ${close.submittedByUserName}${close.submittedByOperatorName ? ` (${close.submittedByOperatorName})` : ''}`
                            : 'Não enviado'}
                        </span>
                        <SourceLink
                          href={closeHref(base, close.dailyCloseId, close.status)}
                          label={`Ver fechamento de ${close.accountName}, ${day(close.date)}, ${dailyCloseStatusLabels[close.status]}`}
                        >
                          Ver fechamento
                        </SourceLink>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Region>
            <Region
              id="variance"
              title="Diferença de caixa do mês"
              status={data.cashVariance.status}
              scope={`${day(data.cashVariance.dateFrom)} a ${day(data.cashVariance.dateTo)} · ${data.cashVariance.totalCount} fechamentos oficiais`}
              link={
                <SourceLink
                  href={`${base}/relatorios/diferencas?de=${data.cashVariance.dateFrom.slice(0, 10)}&ate=${data.cashVariance.dateTo.slice(0, 10)}`}
                >
                  Ver diferenças de caixa
                </SourceLink>
              }
            >
              {data.cashVariance.status === 'Empty' ? (
                <p>Nenhuma diferença oficial neste período.</p>
              ) : (
                <>
                  <Figures label="Diferença de caixa do mês">
                    <Figure
                      label="Total"
                      value={signedMoneyOf(data.cashVariance, 'totalVariance')}
                    />
                    <Figure
                      label="Média"
                      value={meanMoney(
                        data.cashVariance.meanVariance,
                        data.cashVariance.totalVariance,
                        data.cashVariance.submittedCount +
                          data.cashVariance.approvedCount +
                          data.cashVariance.rejectedCount,
                        decimalTextOf(data.cashVariance, 'meanVariance'),
                      )}
                    />
                    <Figure label="Maior" value={signedMoneyOf(data.cashVariance, 'maxVariance')} />
                    <Figure label="Menor" value={signedMoneyOf(data.cashVariance, 'minVariance')} />
                    <Figure
                      label="Enviados / Aprovados / Rejeitados"
                      value={`${data.cashVariance.submittedCount} / ${data.cashVariance.approvedCount} / ${data.cashVariance.rejectedCount}`}
                    />
                  </Figures>
                  <p className="type-helper">
                    Maiores diferenças: mostrando {data.cashVariance.largestVariances.length} de{' '}
                    {data.cashVariance.totalCount}; limite {data.cashVariance.previewLimit}
                  </p>
                  <ul>
                    {data.cashVariance.largestVariances.map((row) => (
                      <li key={row.dailyCloseId}>
                        <SourceLink href={closeHref(base, row.dailyCloseId, row.dailyCloseStatus)}>
                          {day(row.date)} · {row.accountName} ·{' '}
                          {signedMoneyOf(row, 'varianceValue')} ·{' '}
                          {dailyCloseStatusLabels[row.dailyCloseStatus]}
                        </SourceLink>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Region>
            <Region
              id="reconciliation"
              title="Fechamento do mês"
              status={data.reconciliation.status}
              scope={`${day(data.reconciliation.dateFrom)} a ${day(data.reconciliation.dateTo)}`}
              link={
                <SourceLink
                  href={`${base}/relatorios/fechamento-mensal/${data.reconciliation.year}/${data.reconciliation.month}`}
                >
                  Ver fechamento mensal
                </SourceLink>
              }
            >
              <p>
                {data.reconciliation.lockDate
                  ? `Data de bloqueio ${day(data.reconciliation.lockDate)}`
                  : 'Nunca bloqueado'}
              </p>
              <p data-testid="overview-lock-state">
                {data.reconciliation.isMonthLocked
                  ? 'Bloqueado'
                  : !data.reconciliation.isMonthElapsed
                    ? 'Mês em andamento'
                    : `Encerrado, não bloqueado · ${
                        data.reconciliation.lockReady
                          ? 'Pronto para bloquear'
                          : `${data.reconciliation.unapprovedCloseBlockerCount + data.reconciliation.draftTransactionBlockerCount + data.reconciliation.missingExpectedCloseBlockerCount} bloqueios`
                      }`}
              </p>
              <p className="type-helper">
                Fechamentos não aprovados {data.reconciliation.unapprovedCloseBlockerCount} ·
                Rascunhos {data.reconciliation.draftTransactionBlockerCount} · Fechamentos faltando{' '}
                {data.reconciliation.missingExpectedCloseBlockerCount}. A verificação final é feita
                no bloqueio.
              </p>
            </Region>
            <Region
              id="fiado"
              title="Fiado — posição de hoje"
              status={data.fiado.status}
              scope={`Posição em ${day(data.fiado.asOfDate)} · ${data.fiado.totalCount} clientes com saldo`}
              link={
                <div className="flex flex-wrap gap-inline-md">
                  <SourceLink
                    href={`${base}/relatorios/saldo-fiado?posicao=${data.fiado.asOfDate.slice(0, 10)}&aba=dividas`}
                  >
                    Ver saldo fiado
                  </SourceLink>
                  <SourceLink
                    href={`${base}/relatorios/fiado-por-idade?posicao=${data.fiado.asOfDate.slice(0, 10)}`}
                  >
                    Ver fiado por idade
                  </SourceLink>
                </div>
              }
            >
              <Figures label="Fiado">
                <Figure
                  label="Dívidas em aberto"
                  value={moneyOf(data.fiado, 'totalDebt')}
                  caption={`${data.fiado.debtorCount} clientes`}
                />
                <Figure
                  label="Crédito dos clientes"
                  value={moneyOf(data.fiado, 'totalCredit')}
                  caption={`${data.fiado.creditorCount} clientes`}
                />
                <Figure
                  label="Total em aberto por idade"
                  value={moneyOf(data.fiado, 'agingOutstandingTotal')}
                />
                {data.fiado.agingByBucket.map((bucket) => (
                  <Figure
                    key={bucket.bucket}
                    label={<StatusBadge domain="aging-bucket" value={bucket.bucket} />}
                    value={moneyOf(bucket, 'value')}
                    caption={`${bucket.rowCount} lançamentos`}
                  />
                ))}
                <Figure
                  label="Venda mais antiga em aberto"
                  value={
                    data.fiado.oldestUnpaidDate
                      ? day(data.fiado.oldestUnpaidDate)
                      : 'Sem venda em aberto'
                  }
                />
              </Figures>
              <p className="type-helper">
                Maiores devedores: mostrando {data.fiado.topDebtors.length} de{' '}
                {data.fiado.debtorCount}; limite {data.fiado.previewLimit}
              </p>
              <ul>
                {data.fiado.topDebtors.map((row) => (
                  <li key={row.clientId} className="flex flex-wrap gap-inline-sm">
                    <SourceLink
                      href={`${base}/relatorios/saldo-fiado?posicao=${data.fiado.asOfDate.slice(0, 10)}&cliente=${row.clientId}&aba=dividas`}
                    >
                      Ver saldo de {row.clientName} · {moneyOf(row, 'outstandingTotal')}
                    </SourceLink>
                    <SourceLink
                      href={`${base}/relatorios/fiado-por-idade?posicao=${data.fiado.asOfDate.slice(0, 10)}&cliente=${row.clientId}`}
                      label={`Ver por idade, ${row.clientName}`}
                    >
                      Ver por idade
                    </SourceLink>
                  </li>
                ))}
              </ul>
            </Region>
            <Region
              id="cheques"
              title="Cheques em aberto"
              status={data.openCheques.status}
              scope={`Posição em ${day(data.openCheques.asOfDate)}`}
              link={
                <SourceLink
                  href={`${base}/relatorios/cheques?posicao=${data.openCheques.asOfDate.slice(0, 10)}`}
                >
                  Ver cheques em aberto
                </SourceLink>
              }
            >
              <Figures label="Cheques em aberto">
                <Figure label="Grupos em aberto" value={String(data.openCheques.totalCount)} />
                <Figure
                  label="Lançamentos em aberto"
                  value={String(data.openCheques.openRowCount)}
                />
                <Figure
                  label="Total em aberto"
                  value={moneyOf(data.openCheques, 'outstandingTotal')}
                />
                <Figure
                  label="Vencimento mais antigo"
                  value={
                    data.openCheques.oldestOpenDueDate
                      ? day(data.openCheques.oldestOpenDueDate)
                      : 'Sem vencimento em aberto'
                  }
                />
                {data.openCheques.byBucket.map((bucket) => (
                  <Figure
                    key={bucket.bucket}
                    label={<StatusBadge domain="aging-bucket" value={bucket.bucket} />}
                    value={moneyOf(bucket, 'value')}
                    caption={`${bucket.rowCount} lançamentos`}
                  />
                ))}
              </Figures>
              <ul>
                {data.openCheques.items.map((group) => (
                  <li key={group.oldestOpenTransactionId}>
                    <SourceLink
                      href={
                        group.originTransactionId
                          ? `${base}/transacoes/cheque-pre-datado/${group.originTransactionId}`
                          : `${base}/transacoes/${group.oldestOpenTransactionId}`
                      }
                    >
                      {group.originTransactionId ? 'Plano' : 'Cheque avulso'} ·{' '}
                      {group.clientName ?? 'Sem cliente'} · {group.accountName} ·{' '}
                      {moneyOf(group, 'outstandingTotal')} · {group.openRowCount}/
                      {group.totalRowCount} · {day(group.oldestOpenDueDate)}
                    </SourceLink>
                  </li>
                ))}
              </ul>
            </Region>
            <Region
              id="upcoming"
              full
              title="A receber"
              status={data.upcomingSettlements.status}
              scope={`Vencimentos de ${day(data.upcomingSettlements.dueDateFrom)} a ${day(data.upcomingSettlements.dueDateTo)}`}
              link={
                <SourceLink
                  href={`${base}/relatorios/a-receber?de=${data.upcomingSettlements.dueDateFrom.slice(0, 10)}&ate=${data.upcomingSettlements.dueDateTo.slice(0, 10)}`}
                >
                  Ver a receber de {day(data.upcomingSettlements.dueDateFrom)} a{' '}
                  {day(data.upcomingSettlements.dueDateTo)}
                </SourceLink>
              }
            >
              {data.upcomingSettlements.status === 'NotConfigured' ? (
                <Notice
                  kind="info"
                  title="Nenhum tipo de transação está classificado como cartão ou cheque."
                >
                  <p>{typeConfigurationLimit}</p>
                </Notice>
              ) : (
                <>
                  <Figures label="A receber">
                    <Figure
                      label="A receber no intervalo"
                      value={moneyOf(data.upcomingSettlements, 'totalValue')}
                      caption={`${data.upcomingSettlements.totalCount} lançamentos`}
                    />
                    {data.upcomingSettlements.byInstrument.map((row) => (
                      <Figure
                        key={row.instrument}
                        label={settlementInstrumentLabels[row.instrument]}
                        value={moneyOf(row, 'value')}
                        caption={`${row.count} lançamentos`}
                      />
                    ))}
                  </Figures>
                  {data.upcomingSettlements.totalCount === 0 ? (
                    <p>Nenhum vencimento neste intervalo.</p>
                  ) : null}
                  <p>
                    Vencidos antes de hoje: {data.upcomingSettlements.overdueCount} ·{' '}
                    {moneyOf(data.upcomingSettlements, 'overdueValue')} (não somados ao intervalo)
                  </p>
                  <ul>
                    {data.upcomingSettlements.items.map((row) => (
                      <li key={row.transactionId}>
                        <SourceLink href={`${base}/transacoes/${row.transactionId}`}>
                          {day(row.dueDate)} · {moneyOf(row, 'outstandingValue')} ·{' '}
                          {settlementInstrumentLabels[row.instrument]} · {row.accountName}
                        </SourceLink>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Region>
            <Region
              id="accounts"
              full
              title="Movimento das contas hoje"
              status={data.accountActivity.status}
              scope={`${day(data.accountActivity.date)} · Mostrando ${data.accountActivity.items.length} de ${data.accountActivity.totalCount}; limite ${data.accountActivity.previewLimit}`}
            >
              <p className="type-helper">Valores por conta; não somam entre contas.</p>
              <ScrollTable caption="Movimento das contas hoje">
                <thead>
                  <tr>
                    <Th>Conta</Th>
                    <Th end>Entradas</Th>
                    <Th end>Saídas</Th>
                    <Th end>Líquido</Th>
                    <Th end>Ativas / Rascunhos</Th>
                    <Th>Último lançamento</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.accountActivity.items.map((row) => (
                    <tr key={row.accountId}>
                      <Td>
                        <SourceLink
                          href={`${base}/relatorios/movimento?conta=${row.accountId}&de=${data.accountActivity.date.slice(0, 10)}&ate=${data.accountActivity.date.slice(0, 10)}`}
                        >
                          {row.accountName}
                        </SourceLink>{' '}
                        · {accountTypeLabels[row.accountType]}
                        {row.isActive ? '' : ' · Inativa'}
                      </Td>
                      <Td end>{moneyOf(row, 'totalIn')}</Td>
                      <Td end>{moneyOf(row, 'totalOut')}</Td>
                      <Td end>{signedMoneyOf(row, 'net')}</Td>
                      <Td end>
                        {row.activeCount} / {row.draftCount}
                      </Td>
                      <Td>
                        {row.lastActivityDate
                          ? day(row.lastActivityDate)
                          : 'Sem lançamento ativo anterior'}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            </Region>
            <Region
              id="operators"
              title="Registros por operador hoje"
              status={data.operatorActivity.status}
              scope={`${day(data.operatorActivity.date)} · Mostrando ${data.operatorActivity.items.length} de ${data.operatorActivity.totalCount}; limite ${data.operatorActivity.previewLimit}`}
            >
              <p className="type-helper">
                Volume registrado, não receita própria nem responsabilidade pelo fechamento.
              </p>
              <ul className="flex flex-col gap-stack-xs">
                {data.operatorActivity.items.map((row) => (
                  <li key={row.operatorId}>
                    <SourceLink
                      id={`operator-${row.operatorId}`}
                      href={`${base}/gestao/operadores/${row.operatorId}/transacoes?de=${data.operatorActivity.date.slice(0, 10)}&ate=${data.operatorActivity.date.slice(0, 10)}`}
                    >
                      {row.operatorName}
                    </SourceLink>
                    {row.isActive ? '' : ' (inativo)'} · {row.transactionCount} registros · entradas{' '}
                    {moneyOf(row, 'totalIn')} · saídas {moneyOf(row, 'totalOut')} · Dos quais,
                    automáticos: {row.generatedCount} ({moneyOf(row, 'generatedIn')} /{' '}
                    {moneyOf(row, 'generatedOut')})
                  </li>
                ))}
              </ul>
            </Region>
            <Region
              id="hours"
              title="Horas do mês"
              status={data.hours.status}
              scope={`${day(data.hours.dateFrom)} a ${day(data.hours.dateTo)} · ${data.hours.totalCount} operadores${data.hours.containsInProgress ? ' · Provisório' : ''}`}
              link={
                <SourceLink
                  id="hours-team-link"
                  href={`${base}/gestao/ponto/banco-de-horas?de=${data.hours.dateFrom.slice(0, 10)}&ate=${data.hours.dateTo.slice(0, 10)}`}
                >
                  Banco de horas da equipe
                </SourceLink>
              }
            >
              <Figures label="Horas do mês">
                <Figure label="Em turno agora" value={String(data.hours.liveNowCount)} />
                <Figure
                  label="Dias com saída não registrada"
                  value={String(data.hours.unresolvedOpenCount)}
                />
                <Figure
                  label="Saldos positivos"
                  value={hours(data.hours.positiveBalanceHours, true)}
                  caption={`${data.hours.positiveBalanceCount} operadores`}
                />
                <Figure
                  label="Saldos negativos"
                  value={hours(data.hours.negativeBalanceHours, true)}
                  caption={`${data.hours.negativeBalanceCount} operadores`}
                />
              </Figures>
              <p className="type-helper">
                Menores saldos: mostrando {data.hours.mostBehind.length}; limite{' '}
                {data.hours.previewLimit}
              </p>
              <ul>
                {data.hours.mostBehind.map((row) => (
                  <li key={row.operatorId}>
                    <SourceLink
                      href={`${base}/relatorios/funcionarios/${row.operatorId}/banco-de-horas?ano=${data.year}&mes=${data.month}`}
                    >
                      {row.operatorName}
                    </SourceLink>
                    {row.isActive ? '' : ' (inativo)'} · {hours(row.totalHours)} · saldo{' '}
                    {hours(row.totalBalanceHours, true)}
                    {row.containsInProgress ? ' · Provisório' : ''}
                  </li>
                ))}
              </ul>
            </Region>
            <Region
              id="financial"
              title="Financeiro do mês"
              status={data.monthlyFinancial.status}
              scope={`${day(data.monthlyFinancial.dateFrom)} a ${day(data.monthlyFinancial.dateTo)}${data.monthlyFinancial.isPartialMonth ? ' · mês parcial' : ''}`}
              link={
                <SourceLink
                  href={`${base}/relatorios/financeiro-mensal/${data.monthlyFinancial.year}/${data.monthlyFinancial.month}`}
                >
                  Ver relatório financeiro mensal
                </SourceLink>
              }
            >
              <Figures label="Financeiro do mês">
                <Figure
                  label="Diferença oficial"
                  value={signedMoneyOf(data.monthlyFinancial, 'officialVarianceTotal')}
                  caption={`${data.monthlyFinancial.officialCloseCount} fechamentos oficiais`}
                />
                <Figure
                  label="Tarifa de bolão"
                  value={
                    data.monthlyFinancial.isBolaoServiceFeeConfigured &&
                    data.monthlyFinancial.bolaoServiceFeeTotal != null
                      ? signedMoneyOf(data.monthlyFinancial, 'bolaoServiceFeeTotal')
                      : 'Tarifa de bolão não configurada'
                  }
                />
                <Figure
                  label="Tarifa especial"
                  value={
                    data.monthlyFinancial.isSpecialDrawServiceFeeConfigured &&
                    data.monthlyFinancial.specialDrawServiceFeeTotal != null
                      ? signedMoneyOf(data.monthlyFinancial, 'specialDrawServiceFeeTotal')
                      : 'Tarifa especial não configurada'
                  }
                />
                <Figure
                  label="Sobras"
                  value={
                    data.monthlyFinancial.isCommercialLeftoverConfigured &&
                    data.monthlyFinancial.commercialLeftoverTotal != null
                      ? signedMoneyOf(data.monthlyFinancial, 'commercialLeftoverTotal')
                      : 'Sobras não configuradas'
                  }
                />
                <Figure
                  label="Horas apuradas"
                  value={hours(data.monthlyFinancial.hoursTotal)}
                  caption={
                    data.monthlyFinancial.containsInProgress
                      ? 'Inclui horas provisórias'
                      : undefined
                  }
                />
              </Figures>
              <p className="type-helper">Valores distintos; não somam entre si.</p>
              {!data.monthlyFinancial.isBolaoServiceFeeConfigured ||
              !data.monthlyFinancial.isCommercialLeftoverConfigured ||
              !data.monthlyFinancial.isSpecialDrawServiceFeeConfigured ? (
                <Notice kind="info" title="Tipos ainda não classificados">
                  <ul>
                    {!data.monthlyFinancial.isBolaoServiceFeeConfigured ? (
                      <li>Nenhum tipo marcado como tarifa de serviço de bolão.</li>
                    ) : null}
                    {!data.monthlyFinancial.isCommercialLeftoverConfigured ? (
                      <li>Nenhum tipo marcado como sobra comercial.</li>
                    ) : null}
                    {!data.monthlyFinancial.isSpecialDrawServiceFeeConfigured ? (
                      <li>Nenhum tipo marcado como tarifa de sorteio especial.</li>
                    ) : null}
                  </ul>
                  <p>{typeConfigurationLimit}</p>
                </Notice>
              ) : null}
            </Region>
          </div>
          <FeedbackBadge kind="neutral">
            Somente leitura — a fila de trabalho continua sendo o início da gestão.
          </FeedbackBadge>
        </>
      )}
    </div>
  );
}
