'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { keepPreviousData } from '@tanstack/react-query';
import { useGetReportTimeentryBalance } from '@loto/api/queries';
import { formatCount, formatDate, formatDuration, formatSignedDuration } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { ScreenHeader } from '@/components/shell/screen-header';
import { OperationLink } from '@/components/operations/operational-navigation';
import { DomainText, FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/notice';
import {
  DateInput,
  day,
  Figure,
  Figures,
  isDirty,
  isUuid,
  Loading,
  ManagementOnly,
  ReadFailure,
  ReportFilters,
  ScrollTable,
  Section,
  SourceLink,
  Td,
  Th,
  UpdatingNote,
  useAddressState,
  useBase,
} from '@/components/reports/report-kit';
import { dailyTargetHours, datePart, dayTrail, monthPeriod, validPeriod } from './time-contracts';

function balanceTone(value: number): 'positive' | 'negative' | 'zero' {
  if (value > 0) return 'positive';
  if (value < 0) return 'negative';
  return 'zero';
}

/**
 * Attendance-period time-entry balance (`/turno/banco-de-horas` and `/gestao/ponto/banco-de-horas`).
 * Kept strictly separate from M8's lifetime hour bank (`/relatorios/funcionarios/:id/banco-de-horas`),
 * with explicit links between the two where the blueprint specifies.
 */
export function TimeBalanceScreen({
  today,
  own,
}: {
  readonly today: string;
  readonly own: boolean;
}) {
  const search = useSearchParams();
  const contentKey = `${own ? 'own' : 'mgr'}:${search.get('operador') ?? ''}:${search.get('mine') ?? ''}`;
  if (own) return <TimeBalanceContent key={contentKey} today={today} own />;
  return (
    <ManagementOnly>
      <TimeBalanceContent key={contentKey} today={today} own={false} />
    </ManagementOnly>
  );
}

function TimeBalanceContent({ today, own }: { readonly today: string; readonly own: boolean }) {
  const client = useScopedApiClient();
  const base = useBase();
  const { snapshot } = useSession();
  const role = snapshot.branch?.role;
  const defaults = monthPeriod(today);
  const [applied, apply] = useAddressState({
    de: String(defaults.from),
    ate: String(defaults.to),
    operador: '',
    mine: own ? 'true' : '',
  });
  const [draft, setDraft] = useState({ de: applied.de, ate: applied.ate });

  const mutualExclusion = !own && applied.mine === 'true' && applied.operador !== '';
  const invalidOperator = !own && applied.operador !== '' && !isUuid(applied.operador);
  const isOwnRequest = own || role === 'Member' || applied.mine === 'true';
  const selectedOperatorId = !isOwnRequest && isUuid(applied.operador) ? applied.operador : '';
  const isSingleOperator = isOwnRequest || selectedOperatorId !== '';

  const period = validPeriod(applied.de, applied.ate);
  const draftPeriod = validPeriod(draft.de, draft.ate);
  const draftProblem = !draftPeriod ? 'Informe um período válido de até 366 dias.' : '';

  const queryParams = {
    DateFrom: applied.de || defaults.from,
    DateTo: applied.ate || defaults.to,
    ...(isOwnRequest
      ? { Mine: true }
      : selectedOperatorId
        ? { OperatorId: selectedOperatorId }
        : {}),
  };

  const canRead = !mutualExclusion && !invalidOperator;
  const read = useGetReportTimeentryBalance(queryParams, {
    query: {
      enabled: canRead,
      placeholderData: keepPreviousData,
      staleTime: 0,
    },
    request: { client },
  });

  const data = read.data?.data;
  const operators = data?.operators ?? [];
  const single = isSingleOperator ? (operators[0] ?? null) : null;
  const anyInProgress = operators.some((item) => item.containsInProgress);

  const isDefaultPeriod = applied.de === defaults.from && applied.ate === defaults.to;
  const scope = single
    ? `${single.operatorName}${single.operatorActive ? '' : ' · Inativo'} · ${day(data?.dateFrom ?? applied.de)} a ${day(data?.dateTo ?? applied.ate)} · saldo do período`
    : isOwnRequest
      ? `${day(data?.dateFrom ?? applied.de)} a ${day(data?.dateTo ?? applied.ate)} · saldo do período`
      : `Equipe · ${day(data?.dateFrom ?? applied.de)} a ${day(data?.dateTo ?? applied.ate)} · saldo do período`;

  const year = (data?.dateFrom ?? applied.de ?? today).slice(0, 4);
  const month = String(Number((data?.dateFrom ?? applied.de ?? today).slice(5, 7)) || 1);

  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={scope}
        status={
          single && !single.operatorActive ? (
            <FeedbackBadge kind="neutral">Inativo</FeedbackBadge>
          ) : undefined
        }
        actions={
          !own && single && role !== 'Member' ? (
            <OperationLink
              id="balance-lifetime-hour-bank"
              variant="secondary"
              href={
                `${base}/relatorios/funcionarios/${single.operatorId}/banco-de-horas?ano=${year}&mes=${month}` as never
              }
            >
              Banco de horas acumulado
            </OperationLink>
          ) : undefined
        }
      />

      {mutualExclusion ? (
        <Notice
          kind="danger"
          title="Escolha suas horas ou um operador específico, sem combinar os dois filtros."
        />
      ) : invalidOperator ? (
        <Notice kind="danger" title="Operador inválido no endereço." />
      ) : (
        <>
          <ReportFilters
            label="Período do banco de horas"
            values={[
              isDefaultPeriod
                ? [`mês atual (${day(defaults.from)} a ${day(defaults.to)})`, 'default']
                : [`${day(applied.de)} a ${day(applied.ate)}`, 'set'],
            ]}
            onClear={() => {
              const cleared = { de: defaults.from, ate: defaults.to };
              setDraft(cleared);
              apply(cleared);
            }}
            onApply={() => {
              if (!draftProblem) apply(draft);
            }}
            busy={read.isFetching}
            disabled={Boolean(draftProblem)}
            dirty={isDirty(draft, { de: applied.de, ate: applied.ate })}
          >
            <DateInput
              label="De"
              value={draft.de}
              today={today}
              onChange={(de) => setDraft({ ...draft, de })}
            />
            <DateInput
              label="Até"
              value={draft.ate}
              today={today}
              onChange={(ate) => setDraft({ ...draft, ate })}
            />
          </ReportFilters>

          {draftProblem ? <Notice kind="warning" title={draftProblem} /> : null}

          <p className="type-helper text-text-secondary">
            Saldo de frequência calculado para o período selecionado. Não substitui o banco de horas
            acumulado.
          </p>

          {read.isError && !data ? (
            <ReadFailure
              title="Não foi possível carregar o banco de horas."
              error={read.error}
              retry={() => void read.refetch()}
            />
          ) : !data ? (
            <Loading label="Carregando banco de horas…" />
          ) : (
            <>
              <UpdatingNote read={read} />

              {anyInProgress ? (
                <Notice kind="info" title="Há registros em andamento">
                  Os totais de dias em andamento são provisórios até o registro da saída.
                </Notice>
              ) : null}

              {operators.length === 0 ? (
                <EmptyState
                  kind="no-records"
                  statement="Nenhum registro no período."
                  explanation="Não há lançamentos de ponto para este filtro."
                />
              ) : isSingleOperator && single ? (
                <>
                  <Figures label="Totais do período">
                    <Figure
                      label="Horas"
                      value={formatDuration(single.totalHours)}
                      testId="balance-total-hours"
                    />
                    <Figure
                      label="Saldo do banco de horas"
                      value={
                        <DomainText
                          domain="hour-balance"
                          value={balanceTone(single.totalBalanceHours)}
                        >
                          {formatSignedDuration(single.totalBalanceHours)}
                        </DomainText>
                      }
                      testId="balance-total-saldo"
                    />
                    <Figure label="Presentes" value={formatCount(single.presentDays)} />
                    <Figure label="Ausências" value={formatCount(single.absentDays)} />
                    <Figure label="Devendo" value={formatCount(single.owingDays)} />
                    <Figure label="Abonados" value={formatCount(single.abonadoDays)} />
                  </Figures>

                  <Section id="dias" title="Dia a dia">
                    {(() => {
                      const fromCal = datePart(data.dateFrom) ?? period?.from ?? defaults.from;
                      const toCal = datePart(data.dateTo) ?? period?.to ?? defaults.to;
                      const trail = dayTrail(fromCal, toCal, single.days);
                      return (
                        <ScrollTable caption="Frequência por dia">
                          <thead>
                            <tr>
                              <Th>Dia</Th>
                              <Th>Situação</Th>
                              <Th end>Horas</Th>
                              <Th end>Meta do dia</Th>
                              <Th end>Saldo</Th>
                              <Th action>Abrir</Th>
                            </tr>
                          </thead>
                          <tbody>
                            {trail.map(({ date, entry }) => (
                              <tr key={date} data-testid={`balance-day-${date}`}>
                                <Td>{formatDate(date)}</Td>
                                <Td>
                                  {entry ? (
                                    <span className="inline-flex flex-wrap items-center gap-inline-xs">
                                      <StatusBadge
                                        domain="time-entry-status"
                                        value={entry.status}
                                      />
                                      {entry.isInProgress ? (
                                        <FeedbackBadge kind="info">Em andamento</FeedbackBadge>
                                      ) : null}
                                    </span>
                                  ) : (
                                    <span className="text-text-muted">Sem registro</span>
                                  )}
                                </Td>
                                <Td end>{entry ? formatDuration(entry.totalHours) : '—'}</Td>
                                <Td end>{entry ? formatDuration(dailyTargetHours(entry)) : '—'}</Td>
                                <Td end>
                                  {entry ? (
                                    <DomainText
                                      domain="hour-balance"
                                      value={balanceTone(entry.balanceHours)}
                                    >
                                      {formatSignedDuration(entry.balanceHours)}
                                    </DomainText>
                                  ) : (
                                    '—'
                                  )}
                                </Td>
                                <Td action>
                                  {own && role === 'Member' ? (
                                    date === today ? (
                                      <SourceLink
                                        id={`balance-day-link-${date}`}
                                        href={`${base}/turno/ponto`}
                                      >
                                        Abrir ponto
                                      </SourceLink>
                                    ) : (
                                      '—'
                                    )
                                  ) : role !== 'Member' ? (
                                    <SourceLink
                                      id={`balance-day-link-${date}`}
                                      href={`${base}/gestao/ponto?operador=${single.operatorId}&de=${date}&ate=${date}&data=${date}`}
                                      label={`Abrir registro de ${formatDate(date)}`}
                                    >
                                      Abrir dia
                                    </SourceLink>
                                  ) : (
                                    '—'
                                  )}
                                </Td>
                              </tr>
                            ))}
                          </tbody>
                        </ScrollTable>
                      );
                    })()}
                  </Section>
                </>
              ) : (
                <Section id="equipe" title="Banco de horas da equipe">
                  <ScrollTable caption="Totais por operador no período">
                    <thead>
                      <tr>
                        <Th>Operador</Th>
                        <Th end>Horas</Th>
                        <Th end>Saldo</Th>
                        <Th end>Presentes</Th>
                        <Th end>Ausências</Th>
                        <Th end>Devendo</Th>
                        <Th end>Abonados</Th>
                        <Th action>Ações</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {operators.map((op) => (
                        <tr key={op.operatorId} data-testid={`balance-operator-${op.operatorId}`}>
                          <Td>
                            <span className="inline-flex flex-wrap items-center gap-inline-xs">
                              <span>{op.operatorName}</span>
                              {!op.operatorActive ? (
                                <FeedbackBadge kind="neutral">Inativo</FeedbackBadge>
                              ) : null}
                              {op.containsInProgress ? (
                                <FeedbackBadge kind="info">Em andamento</FeedbackBadge>
                              ) : null}
                            </span>
                          </Td>
                          <Td end>{formatDuration(op.totalHours)}</Td>
                          <Td end>
                            <DomainText
                              domain="hour-balance"
                              value={balanceTone(op.totalBalanceHours)}
                            >
                              {formatSignedDuration(op.totalBalanceHours)}
                            </DomainText>
                          </Td>
                          <Td end>{formatCount(op.presentDays)}</Td>
                          <Td end>{formatCount(op.absentDays)}</Td>
                          <Td end>{formatCount(op.owingDays)}</Td>
                          <Td end>{formatCount(op.abonadoDays)}</Td>
                          <Td action>
                            <SourceLink
                              id={`balance-op-${op.operatorId}`}
                              href={`${base}/gestao/ponto/banco-de-horas?operador=${op.operatorId}&de=${data.dateFrom.slice(0, 10)}&ate=${data.dateTo.slice(0, 10)}`}
                              label={`Ver detalhes de ${op.operatorName}`}
                            >
                              Ver detalhes
                            </SourceLink>
                          </Td>
                        </tr>
                      ))}
                    </tbody>
                  </ScrollTable>
                </Section>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
