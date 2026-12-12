'use client';

import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { useGetReportOperatorSummary } from '@loto/api/queries';
import { ScreenHeader } from '@/components/shell/screen-header';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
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

/** One operator's registered volume for a period: the Dashboard's operator-activity drill-down. */
export function OperatorSummary({ id, today }: { readonly id: string; readonly today: string }) {
  return (
    <ManagementOnly>
      <OperatorSummaryContent key={id} id={id} today={today} />
    </ManagementOnly>
  );
}

function OperatorSummaryContent({ id, today }: { readonly id: string; readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const [applied, apply] = useAddressState({ de: today, ate: today });
  const [draft, setDraft] = useState(applied);
  const from = validDate(applied.de) ? applied.de : today;
  const to = validDate(applied.ate) && applied.ate >= from ? applied.ate : from;
  const read = useGetReportOperatorSummary(
    { OperatorId: id, DateFrom: from, DateTo: to },
    { query: { placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  const scope = data
    ? `${data.operatorName}${data.operatorActive ? '' : ' (inativo)'} · ${day(data.dateFrom)} a ${day(data.dateTo)} · volume registrado, não receita própria nem responsabilidade pelo fechamento`
    : `${day(from)} a ${day(to)}`;
  const problem =
    !validDate(draft.de) || !validDate(draft.ate)
      ? 'Informe as duas datas.'
      : draft.ate < draft.de
        ? 'A data final não pode ser anterior à inicial.'
        : '';
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={scope} />
      <ReportFilters
        label="Período do operador"
        values={[
          from === today && to === today
            ? [`hoje (${day(today)})`, 'default']
            : [`${day(from)} a ${day(to)}`, 'set'],
        ]}
        onClear={() => {
          const cleared = { de: today, ate: today };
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
          <Figures label="Registros do operador">
            <Figure
              label="Registros"
              value={String(data.totalTransactionCount)}
              testId="operator-count"
            />
            <Figure label="Entradas" value={moneyOf(data, 'totalInValue')} />
            <Figure label="Saídas" value={moneyOf(data, 'totalOutValue')} />
            <Figure label="Líquido" value={signedMoneyOf(data, 'netValue')} />
            <Figure
              label="Dos quais, automáticos"
              value={String(data.generatedTransactionCount)}
              caption={`${moneyOf(data, 'generatedInValue')} / ${moneyOf(data, 'generatedOutValue')}`}
            />
          </Figures>
          <SourceLink
            id="operator-ledger"
            href={`${base}/transacoes?operador=${id}&de=${from}&ate=${to}`}
          >
            Ver os lançamentos no razão
          </SourceLink>
          <Section id="categories" title="Por categoria">
            {data.byCategory.length === 0 ? (
              <p>Nenhum registro no período.</p>
            ) : (
              <ScrollTable caption="Registros por categoria">
                <thead>
                  <tr>
                    <Th>Categoria</Th>
                    <Th end>Registros</Th>
                    <Th end>Entradas</Th>
                    <Th end>Saídas</Th>
                    <Th end>Automáticos</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.byCategory.map((row) => (
                    <tr key={row.categoryId}>
                      <Td>{row.categoryName}</Td>
                      <Td end>{row.count}</Td>
                      <Td end>{moneyOf(row, 'totalIn')}</Td>
                      <Td end>{moneyOf(row, 'totalOut')}</Td>
                      <Td end>
                        {row.generatedCount} ({moneyOf(row, 'generatedIn')} /{' '}
                        {moneyOf(row, 'generatedOut')})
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
