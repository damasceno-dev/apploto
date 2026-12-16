'use client';

import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { useGetReportOperatorSummary } from '@loto/api/queries';
import { formatCount } from '@loto/core';
import { ScreenHeader } from '@/components/shell/screen-header';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { FeedbackBadge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { monthPeriod } from '@/components/time/time-contracts';
import {
  DateInput,
  day,
  Figure,
  Figures,
  Loading,
  ManagementOnly,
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
  isDirty,
} from './report-kit';

/**
 * One operator's registered volume for a period:
 * - Own context (`/turno/minhas-transacoes`, `own: true`): current month default, `Mine=true`.
 * - Manager context (`/gestao/operadores/:id/transacoes`, `id`): Dashboard/operator drill-down, `OperatorId=id`.
 */
export function OperatorSummary({
  id = '',
  today,
  own = false,
}: {
  readonly id?: string;
  readonly today: string;
  readonly own?: boolean;
}) {
  if (own) return <OperatorSummaryContent key="own" id="" today={today} own />;
  return (
    <ManagementOnly>
      <OperatorSummaryContent key={id} id={id} today={today} own={false} />
    </ManagementOnly>
  );
}

function OperatorSummaryContent({
  id,
  today,
  own,
}: {
  readonly id: string;
  readonly today: string;
  readonly own: boolean;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const defaultRange = own ? monthPeriod(today) : { from: today, to: today };
  const [applied, apply] = useAddressState({ de: defaultRange.from, ate: defaultRange.to });
  const [draft, setDraft] = useState(applied);
  const from = validDate(applied.de) ? applied.de : defaultRange.from;
  const to = validDate(applied.ate) && applied.ate >= from ? applied.ate : from;
  const read = useGetReportOperatorSummary(
    own
      ? { Mine: true, DateFrom: from, DateTo: to }
      : { OperatorId: id, DateFrom: from, DateTo: to },
    { query: { placeholderData: keepPreviousData, staleTime: 0 }, request: { client } },
  );
  const data = read.data?.data;
  const scope = data
    ? own
      ? `${day(data.dateFrom)} a ${day(data.dateTo)} · volume registrado, não receita própria nem responsabilidade pelo fechamento`
      : `${data.operatorName}${data.operatorActive ? '' : ' (inativo)'} · ${day(data.dateFrom)} a ${day(data.dateTo)} · volume registrado, não receita própria nem responsabilidade pelo fechamento`
    : `${day(from)} a ${day(to)}`;
  const problem =
    !validDate(draft.de) || !validDate(draft.ate)
      ? 'Informe as duas datas.'
      : draft.ate < draft.de
        ? 'A data final não pode ser anterior à inicial.'
        : '';
  const isDefault = from === defaultRange.from && to === defaultRange.to;
  const ledgerHref = own
    ? `${base}/transacoes?mine=true&de=${from}&ate=${to}`
    : `${base}/transacoes?operador=${id}&de=${from}&ate=${to}`;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={scope}
        status={
          !own && data && !data.operatorActive ? (
            <FeedbackBadge kind="neutral">Inativo</FeedbackBadge>
          ) : undefined
        }
      />
      <ReportFilters
        label={own ? 'Período das transações' : 'Período do operador'}
        values={[
          isDefault
            ? [
                own
                  ? `mês atual (${day(defaultRange.from)} a ${day(defaultRange.to)})`
                  : `hoje (${day(today)})`,
                'default',
              ]
            : [`${day(from)} a ${day(to)}`, 'set'],
        ]}
        onClear={() => {
          const cleared = { de: defaultRange.from, ate: defaultRange.to };
          setDraft(cleared);
          apply(cleared);
        }}
        onApply={() => {
          if (!problem) apply(draft);
        }}
        busy={read.isFetching}
        disabled={!!problem}
        dirty={isDirty(draft, applied)}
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
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar os registros do operador."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando registros do operador…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Figures label={own ? 'Minhas transações' : 'Registros do operador'}>
            <Figure
              label="Transações"
              value={formatCount(data.totalTransactionCount)}
              caption={`${formatCount(data.totalTransactionCount)} transações, ${formatCount(data.generatedTransactionCount)} delas automáticas`}
              testId="operator-count"
            />
            <Figure
              label="Entradas"
              value={moneyOf(data, 'totalInValue')}
              caption={`${moneyOf(data, 'generatedInValue')} automáticas`}
            />
            <Figure
              label="Saídas"
              value={moneyOf(data, 'totalOutValue')}
              caption={`${moneyOf(data, 'generatedOutValue')} automáticas`}
            />
            <Figure
              label="Líquido"
              value={signedMoneyOf(data, 'netValue')}
              caption={`${moneyOf(data, 'generatedInValue')} entradas / ${moneyOf(data, 'generatedOutValue')} saídas automáticas`}
            />
          </Figures>
          <div>
            <SourceLink id="operator-ledger" href={ledgerHref}>
              Ver transações
            </SourceLink>
          </div>
          <Section id="categories" title="Por categoria">
            {data.byCategory.length === 0 ? (
              <EmptyState
                kind="no-records"
                statement="Nenhuma transação no período."
                explanation="As transações registradas no período selecionado aparecem aqui agrupadas por categoria."
              />
            ) : (
              <ScrollTable caption="Registros por categoria">
                <thead>
                  <tr>
                    <Th>Categoria</Th>
                    <Th end>Quantidade</Th>
                    <Th end>Entradas</Th>
                    <Th end>Saídas</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.byCategory.map((row) => (
                    <tr key={row.categoryId}>
                      <Td>{row.categoryName}</Td>
                      <Td end>
                        {formatCount(row.count)} ({formatCount(row.generatedCount)} automáticas)
                      </Td>
                      <Td end>
                        {moneyOf(row, 'totalIn')} ({moneyOf(row, 'generatedIn')} automáticas)
                      </Td>
                      <Td end>
                        {moneyOf(row, 'totalOut')} ({moneyOf(row, 'generatedOut')} automáticas)
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            )}
          </Section>
        </>
      )}
    </div>
  );
}
