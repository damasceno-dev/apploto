'use client';

import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import type { SettlementInstrument } from '@loto/api';
import {
  useGetAccount,
  useGetReportMonthlyFinancialYearMonth,
  useGetReportUpcomingSettlements,
} from '@loto/api/queries';
import {
  addDays,
  dailyCloseStatusLabels,
  formatWallDateTime,
  parseCalendarDate,
  settlementInstrumentLabels,
} from '@loto/core';
import { ScreenHeader } from '@/components/shell/screen-header';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { StatusBadge } from '@/components/ui/badge';
import {
  closeHref,
  DateInput,
  day,
  Figure,
  Figures,
  hours,
  isUuid,
  Loading,
  ManagementOnly,
  monthLabel,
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
  typeConfigurationLimit,
  moneyOf,
  signedMoneyOf,
  ReportFilters,
  isDirty,
  filterKind,
  pageSizeValue,
} from './report-kit';

const instruments: SettlementInstrument[] = [
  'Cheque',
  'CreditCard',
  'DebitCard',
  'Pix',
  'MarketPlace',
];

// ---------------------------------------------------------------- Upcoming settlements
export function Upcoming({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <UpcomingContent today={today} />
    </ManagementOnly>
  );
}
function UpcomingContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const end: string = addDays(parseCalendarDate(today)!, 13);
  const defaults = { de: today, ate: end, conta: '', instrumento: '', pagina: '1', tamanho: '50' };
  const [applied, apply] = useAddressState(defaults);
  const [draft, setDraft] = useState(applied);
  const accounts = useGetAccount({ request: { client } });
  const page = positiveInt(applied.pagina, 1, 100000);
  const instrument = instruments.includes(applied.instrumento as SettlementInstrument)
    ? (applied.instrumento as SettlementInstrument)
    : undefined;
  const read = useGetReportUpcomingSettlements(
    {
      DueDateFrom: applied.de,
      DueDateTo: applied.ate,
      AccountId: isUuid(applied.conta) ? applied.conta : undefined,
      Instrument: instrument,
      Page: page,
      PageSize: positiveInt(applied.tamanho, 50),
    },
    {
      query: {
        enabled: validDate(applied.de) && validDate(applied.ate),
        placeholderData: keepPreviousData,
      },
      request: { client },
    },
  );
  const data = read.data?.data;
  const accountOptions = [
    { value: '', label: 'Todas as contas' },
    ...(accounts.data?.data.accounts ?? []).map((row) => ({ value: row.id, label: row.name })),
  ];
  if (draft.conta && !accountOptions.some((row) => row.value === draft.conta))
    accountOptions.push({ value: draft.conta, label: 'Conta fora das opções atuais' });
  const dayChanged = !!data && data.asOfDate.slice(0, 10) !== today;
  const scope = data
    ? `Vencimentos de ${day(data.dueDateFrom)} a ${day(data.dueDateTo)} · posição em ${day(data.asOfDate)}`
    : `Vencimentos de ${day(applied.de)} a ${day(applied.ate)}`;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={scope} />
      <ReportFilters
        label="Filtros de a receber"
        values={[
          applied.de === today && applied.ate === end
            ? [`próximos 14 dias (${day(applied.de)} a ${day(applied.ate)})`, 'default']
            : [`vencimentos de ${day(applied.de)} a ${day(applied.ate)}`, 'set'],
          [
            isUuid(applied.conta)
              ? (accounts.data?.data.accounts.find((row) => row.id === applied.conta)?.name ??
                (accounts.data ? 'conta fora das opções atuais' : 'conta selecionada'))
              : 'todas as contas',
            filterKind(!isUuid(applied.conta)),
          ],
          [
            instrument ? settlementInstrumentLabels[instrument] : 'todos os recebíveis',
            filterKind(!instrument),
          ],
          pageSizeValue(positiveInt(applied.tamanho, 50)),
        ]}
        onApply={() => apply({ ...draft, pagina: '1' })}
        busy={read.isFetching}
        dirty={isDirty(draft, applied)}
        onClear={() => {
          setDraft(defaults);
          apply(defaults);
        }}
      >
        <DateInput
          label="De"
          today={today}
          value={draft.de}
          onChange={(de) => setDraft({ ...draft, de })}
        />
        <DateInput
          label="Até"
          today={today}
          value={draft.ate}
          onChange={(ate) => setDraft({ ...draft, ate })}
        />
        <FormField label="Conta">
          <NativeSelect
            value={draft.conta}
            options={accountOptions}
            onChange={(e) => setDraft({ ...draft, conta: e.target.value })}
          />
        </FormField>
        <FormField label="Recebível">
          <NativeSelect
            value={draft.instrumento}
            options={[
              { value: '', label: 'Todos' },
              ...instruments.map((value) => ({ value, label: settlementInstrumentLabels[value] })),
            ]}
            onChange={(e) => setDraft({ ...draft, instrumento: e.target.value })}
          />
        </FormField>
        <FormField label="Tamanho da página">
          <NativeSelect
            value={draft.tamanho}
            options={['25', '50', '100', '200'].map((value) => ({ value, label: value }))}
            onChange={(e) => setDraft({ ...draft, tamanho: e.target.value })}
          />
        </FormField>
      </ReportFilters>
      {dayChanged ? (
        <Notice
          kind="info"
          title="A data da filial mudou. Confira o período antes de continuar."
          actions={
            <Button
              variant="secondary"
              onClick={() => {
                const from = data!.asOfDate.slice(0, 10);
                setDraft({ ...draft, de: from, ate: addDays(parseCalendarDate(from)!, 13) });
              }}
            >
              Usar período de hoje
            </Button>
          }
        />
      ) : null}
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar a receber."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando a receber…" />
      ) : !data.isConfigured ? (
        <Notice
          kind="info"
          title="Nenhum tipo de transação está classificado como cartão ou cheque."
        >
          <p>{typeConfigurationLimit}</p>
        </Notice>
      ) : (
        <>
          <UpdatingNote read={read} />
          <p role="status" className="sr-only">
            {data.totalCount} lançamentos no intervalo; {data.overdueCount} vencidos antes de hoje
          </p>
          <Figures label="Totais de a receber">
            <Figure label="Lançamentos no intervalo" value={String(data.totalCount)} />
            <Figure
              label="A receber no intervalo"
              value={moneyOf(data, 'totalValue')}
              testId="upcoming-total"
            />
            {data.byInstrument.map((row) => (
              <Figure
                key={row.instrument}
                label={<StatusBadge domain="settlement-instrument" value={row.instrument} />}
                value={moneyOf(row, 'value')}
                caption={`${row.count} lançamentos`}
              />
            ))}
          </Figures>
          <p data-testid="overdue-line">
            Vencidos antes de {day(data.asOfDate)}: {data.overdueCount} ·{' '}
            {moneyOf(data, 'overdueValue')} — não somados ao intervalo.
          </p>
          {data.totalCount === 0 && data.overdueCount === 0 ? (
            <Notice
              kind="neutral"
              title="Nada a receber neste intervalo e nenhum vencido antes de hoje."
            />
          ) : data.items.length === 0 ? (
            <Notice
              kind="neutral"
              title={
                data.totalCount > 0 ? 'Esta página está vazia.' : 'Nenhum lançamento neste filtro'
              }
              actions={
                data.totalCount > 0 ? (
                  <Button variant="secondary" onClick={() => apply({ pagina: '1' })}>
                    Voltar à primeira página
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <ScrollTable caption="A receber por vencimento">
              <thead>
                <tr>
                  <Th>Vencimento</Th>
                  <Th end>Valor</Th>
                  <Th end>A receber</Th>
                  <Th>Recebível</Th>
                  <Th>Conta</Th>
                  <Th>Tipo de transação</Th>
                  <Th>Cliente</Th>
                  <Th>Data da transação</Th>
                  <Th action>Abrir</Th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.transactionId}>
                    <Td>
                      {day(row.dueDate)}
                      {row.dueDate.slice(0, 10) < data.asOfDate.slice(0, 10) ? ' · Vencido' : ''}
                    </Td>
                    <Td end>{moneyOf(row, 'value')}</Td>
                    <Td end>{moneyOf(row, 'outstandingValue')}</Td>
                    <Td>
                      <StatusBadge domain="settlement-instrument" value={row.instrument} />
                    </Td>
                    <Td>{row.accountName}</Td>
                    <Td>{row.transactionTypeName}</Td>
                    <Td>{row.clientName ?? 'Sem cliente'}</Td>
                    <Td>{day(row.date)}</Td>
                    <Td action>
                      <div className="flex flex-col gap-stack-xs">
                        <SourceLink
                          id={`upcoming-row-${row.transactionId}`}
                          href={`${base}/transacoes/${row.transactionId}`}
                          label={`Abrir transação, ${row.transactionTypeName}, ${row.accountName}, vencimento ${day(row.dueDate)}, ${moneyOf(row, 'outstandingValue')}`}
                        >
                          Abrir transação
                        </SourceLink>
                        {row.originTransactionId ? (
                          <SourceLink
                            href={`${base}/transacoes/cheque-pre-datado/${row.originTransactionId}`}
                          >
                            Abrir plano completo
                          </SourceLink>
                        ) : null}
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </ScrollTable>
          )}
          <Pager
            page={page}
            pageSize={positiveInt(applied.tamanho, 50)}
            totalPages={data.totalPages}
            totalCount={data.totalCount}
            busy={read.isFetching}
            label="a receber"
            onPage={(next) => apply({ pagina: String(next) })}
          />
          <p className="type-helper text-text-secondary">
            Cartões a receber até o repasse. Cheques considerados pagos no depósito; isso não
            comprova compensação ou conciliação bancária.
          </p>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Monthly financial
/** A fee with the number of rows behind it on its own line, so the column stays a figure wide. */
function FeeFigure({ value, rows }: { readonly value: string; readonly rows: number }) {
  return (
    <span className="flex flex-col">
      {value}{' '}
      <span className="type-helper text-text-secondary">
        {rows === 0 ? 'nenhum lançamento' : `${rows} lançamentos`}
      </span>
    </span>
  );
}
export function MonthlyFinancial({
  year,
  month,
  today,
}: {
  readonly year: number;
  readonly month: number;
  readonly today: string;
}) {
  return (
    <ManagementOnly>
      <MonthlyFinancialContent key={`${year}-${month}`} year={year} month={month} today={today} />
    </ManagementOnly>
  );
}
function MonthlyFinancialContent({
  year,
  month,
  today,
}: {
  readonly year: number;
  readonly month: number;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const read = useGetReportMonthlyFinancialYearMonth(year, month, {
    query: { placeholderData: keepPreviousData },
    request: { client },
  });
  const data = read.data?.data;
  const index = year * 12 + month - 1;
  const at = (offset: number) => {
    const value = index + offset;
    return `${base}/relatorios/financeiro-mensal/${Math.floor(value / 12)}/${(value % 12) + 1}`;
  };
  const notConfigured = (label: string) => `${label} não configurada`;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          <span data-testid="report-scope">
            {data ? (
              <>
                {day(data.dateFrom)} a {day(data.dateTo)}
                {data.isPartialMonth ? ` · Mês parcial até ${day(data.dateTo)}` : ''} · posição em{' '}
                {day(data.asOfDate)} · horário da filial {formatWallDateTime(data.branchLocalNow)}
              </>
            ) : (
              monthLabel(year, month)
            )}
          </span>
        }
        actions={
          <nav
            aria-label="Navegação entre meses"
            className="flex flex-wrap items-center gap-inline-md"
          >
            <SourceLink href={at(-1)}>Mês anterior</SourceLink>
            <strong>{monthLabel(year, month)}</strong>
            {index + 1 <= Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 ? (
              <SourceLink href={at(1)}>Próximo mês</SourceLink>
            ) : null}
            <Button
              variant="secondary"
              disabled={read.isFetching}
              onClick={() => void read.refetch()}
            >
              Atualizar
            </Button>
          </nav>
        }
      />
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o relatório financeiro mensal."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando relatório financeiro mensal…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          {data.asOfDate.slice(0, 10) !== today ? (
            <Notice kind="info" title="A data da filial mudou. Confira o mês selecionado." />
          ) : null}
          <Section id="summary" title="Resumo do mês">
            <Figures label="Resumo do mês">
              <Figure
                label="Diferença oficial"
                value={signedMoneyOf(data, 'officialVarianceTotal')}
                caption={`${data.officialCloseCount} fechamentos oficiais`}
                testId="official-variance"
              />
              <Figure
                label="Tarifa de bolão"
                value={
                  data.isBolaoServiceFeeConfigured && data.bolaoServiceFeeTotal != null
                    ? signedMoneyOf(data, 'bolaoServiceFeeTotal')
                    : notConfigured('Tarifa de bolão')
                }
              />
              <Figure
                label="Tarifa especial"
                value={
                  data.isSpecialDrawServiceFeeConfigured && data.specialDrawServiceFeeTotal != null
                    ? signedMoneyOf(data, 'specialDrawServiceFeeTotal')
                    : notConfigured('Tarifa especial')
                }
              />
              <Figure
                label="Sobras (perda comercial)"
                value={
                  data.isCommercialLeftoverConfigured && data.commercialLeftoverTotal != null
                    ? signedMoneyOf(data, 'commercialLeftoverTotal')
                    : 'Sobras não configuradas'
                }
              />
              <Figure
                label="Horas apuradas"
                value={hours(data.hoursTotal)}
                caption={data.containsInProgress ? 'Inclui horas provisórias' : undefined}
              />
            </Figures>
            <p className="type-helper text-text-secondary">
              Valores distintos; não somam entre si. Comparação com o borderô da CEF feita
              manualmente. Tarifa do dia somada no mês; sobras são perdas comerciais.
            </p>
            <p className="type-helper text-text-secondary">
              Classificação: {data.classificationProvenance.postingCount} no lançamento ·{' '}
              {data.classificationProvenance.migratedCount} migradas ·{' '}
              {data.classificationProvenance.reclassifiedCount} reclassificadas.
            </p>
            <details>
              <summary className="cursor-pointer text-text-link">Sobre as classificações</summary>
              <p>
                A classificação fica registrada em cada lançamento. Alterar o tipo afeta novos
                lançamentos; uma reclassificação de período aberto exige motivo. Meses bloqueados
                preservam os valores e a classificação registrados.
              </p>
              <p>{typeConfigurationLimit}</p>
            </details>
          </Section>
          {data.terminalDays.length === 0 &&
          data.leftovers.length === 0 &&
          data.hours.length === 0 ? (
            <Notice kind="neutral" title="Nenhum registro neste mês" />
          ) : null}
          <Section id="terminal-days" title="Por terminal e dia">
            <ScrollTable caption={`Por terminal e dia, ${monthLabel(year, month)}`}>
              <thead>
                <tr>
                  <Th>Data</Th>
                  <Th>Terminal</Th>
                  <Th>Fechamento</Th>
                  <Th end>Diferença oficial</Th>
                  <Th end>Tarifa de bolão</Th>
                  <Th end>Tarifa especial</Th>
                  <Th>Registrado por</Th>
                  <Th>Enviado por</Th>
                  <Th action>Abrir</Th>
                </tr>
              </thead>
              <tbody>
                {data.terminalDays.map((row) => (
                  <tr key={`${row.date}-${row.accountId}`}>
                    <Td>{day(row.date)}</Td>
                    <Td>
                      {row.accountName}
                      {row.accountActive ? '' : ' · Conta inativa'}
                    </Td>
                    <Td>
                      {row.closeStatus ? (
                        <StatusBadge domain="daily-close-status" value={row.closeStatus} />
                      ) : (
                        'Sem fechamento'
                      )}
                    </Td>
                    <Td end>
                      {row.officialVariance == null
                        ? 'Sem diferença oficial'
                        : signedMoneyOf(row, 'officialVariance')}
                    </Td>
                    <Td end>
                      {row.bolaoServiceFee == null ? (
                        notConfigured('Tarifa de bolão')
                      ) : (
                        <FeeFigure
                          value={signedMoneyOf(row, 'bolaoServiceFee')}
                          rows={row.bolaoServiceFeeRowCount}
                        />
                      )}
                    </Td>
                    <Td end>
                      {row.specialDrawServiceFee == null ? (
                        notConfigured('Tarifa especial')
                      ) : (
                        <FeeFigure
                          value={signedMoneyOf(row, 'specialDrawServiceFee')}
                          rows={row.specialDrawServiceFeeRowCount}
                        />
                      )}
                    </Td>
                    <Td>
                      {row.dailyCloseId
                        ? `${row.recordedByUserName ?? '—'} · ${row.recordedByOperatorName ?? 'Sem operador vinculado'}`
                        : 'Não se aplica — sem fechamento'}
                    </Td>
                    <Td>
                      {row.dailyCloseId
                        ? row.submittedByUserName
                          ? `${row.submittedByUserName} · ${row.submittedByOperatorName ?? 'Sem operador vinculado'}`
                          : 'Não enviado'
                        : 'Não se aplica — sem fechamento'}
                    </Td>
                    <Td action>
                      <div className="flex flex-col gap-stack-xs">
                        {row.dailyCloseId && row.closeStatus ? (
                          <SourceLink
                            href={closeHref(base, row.dailyCloseId, row.closeStatus)}
                            label={`Ver fechamento de ${row.accountName}, ${day(row.date)}, ${dailyCloseStatusLabels[row.closeStatus]}`}
                          >
                            Ver fechamento
                          </SourceLink>
                        ) : null}
                        <SourceLink
                          href={`${base}/relatorios/movimento?conta=${row.accountId}&de=${row.date.slice(0, 10)}&ate=${row.date.slice(0, 10)}`}
                        >
                          Ver movimento da conta neste dia
                        </SourceLink>
                      </div>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </ScrollTable>
          </Section>
          <Section id="leftovers" title="Sobras por tipo">
            {data.leftoversByType.length === 0 ? (
              <p>Nenhuma sobra registrada neste mês.</p>
            ) : (
              <ul>
                {data.leftoversByType.map((row) => (
                  <li key={row.transactionTypeId}>
                    {row.transactionTypeName}
                    {row.transactionTypeActive ? '' : ' · Tipo desativado'} · Valor líquido de
                    sobras {signedMoneyOf(row, 'total')} · {row.rowCount} lançamentos
                  </li>
                ))}
              </ul>
            )}
            {data.leftovers.length ? (
              <ScrollTable caption="Sobras — registros">
                <thead>
                  <tr>
                    <Th>Data</Th>
                    <Th>Conta</Th>
                    <Th>Operador</Th>
                    <Th>Tipo</Th>
                    <Th end>Valor</Th>
                    <Th end>Lançamentos</Th>
                    <Th action>Abrir</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.leftovers.map((row) => (
                    <tr
                      key={`${row.date}-${row.accountId}-${row.recordedByOperatorId}-${row.transactionTypeId}`}
                    >
                      <Td>{day(row.date)}</Td>
                      <Td>
                        {row.accountName}
                        {row.accountActive ? '' : ' · Conta inativa'}
                      </Td>
                      <Td>
                        {row.recordedByOperatorName}
                        {row.recordedByOperatorActive ? '' : ' · Operador inativo'}
                      </Td>
                      <Td>{row.transactionTypeName}</Td>
                      <Td end>{signedMoneyOf(row, 'value')}</Td>
                      <Td end>{row.rowCount}</Td>
                      <Td action>
                        <SourceLink
                          href={`${base}/relatorios/movimento?conta=${row.accountId}&de=${row.date.slice(0, 10)}&ate=${row.date.slice(0, 10)}`}
                        >
                          Ver movimento da conta neste dia
                        </SourceLink>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            ) : null}
          </Section>
          <Section id="hours" title="Horas por operador e dia">
            {data.hours.length === 0 ? (
              <p>Nenhuma hora registrada neste mês.</p>
            ) : (
              <ScrollTable caption="Horas por operador e dia">
                <thead>
                  <tr>
                    <Th>Data</Th>
                    <Th>Operador</Th>
                    <Th>Situação</Th>
                    <Th end>Horas</Th>
                    <Th end>Saldo</Th>
                    <Th action>Abrir</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.hours.map((row) => (
                    <tr key={`${row.date}-${row.operatorId}`}>
                      <Td>{day(row.date)}</Td>
                      <Td>
                        {row.operatorName}
                        {row.operatorActive ? '' : ' · Operador inativo'}
                      </Td>
                      <Td>
                        <StatusBadge domain="time-entry-status" value={row.status} />
                        {row.isInProgress
                          ? row.date.slice(0, 10) === data.asOfDate.slice(0, 10)
                            ? ` · Em andamento — provisório até ${formatWallDateTime(data.branchLocalNow)}`
                            : ' · Saída não registrada — 0 h até correção'
                          : ''}
                      </Td>
                      <Td end>{hours(row.totalHours)}</Td>
                      <Td end>{hours(row.balanceHours, true)}</Td>
                      <Td action>
                        <div className="flex flex-col gap-stack-xs">
                          <SourceLink
                            id={`month-hours-${row.date.slice(0, 10)}-${row.operatorId}`}
                            href={`${base}/gestao/ponto/banco-de-horas?operador=${row.operatorId}&de=${data.dateFrom.slice(0, 10)}&ate=${data.dateTo.slice(0, 10)}`}
                          >
                            Ver horas de {row.operatorName} no mês
                          </SourceLink>
                          <SourceLink
                            href={`${base}/relatorios/funcionarios/${row.operatorId}?ano=${year}&mes=${month}`}
                          >
                            Ver demonstrativo de {row.operatorName} neste mês
                          </SourceLink>
                        </div>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            )}
          </Section>
          <p className="type-helper text-text-secondary">
            Conteúdo e sinal do relatório do terminal ainda não confirmados.
          </p>
        </>
      )}
    </div>
  );
}
