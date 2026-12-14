'use client';

import { decimalTextOf } from '@/lib/exact-decimals';
import { useEffect, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import type { ReceivableCutoffBasis } from '@loto/api';
import {
  useGetAccount,
  useGetClient,
  useGetReportCashVariance,
  useGetReportChequesOpenAging,
  useGetReportDailyLedger,
  useGetReportFiadoAging,
  useGetReportFiadoBalance,
} from '@loto/api/queries';
import {
  agingBucketLabels,
  dailyCloseStatusLabels,
  directionLabels,
  presentFiadoBalanceWire,
  receivableCutoffBasisLabels,
} from '@loto/core';
import { Tabs } from '@/components/ui/tabs';
import { ScreenHeader } from '@/components/shell/screen-header';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { FormField } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { StatusBadge, FeedbackBadge } from '@/components/ui/badge';
import {
  closeHref,
  day,
  Figure,
  Figures,
  isUuid,
  Loading,
  ManagementOnly,
  Pager,
  positiveInt,
  ReadFailure,
  Section,
  ScrollTable,
  meanMoney,
  SourceLink,
  Td,
  Th,
  UpdatingNote,
  useAddressState,
  useBase,
  validDate,
  DateInput,
  moneyOf,
  signedMoneyOf,
  ReportFilters,
  isDirty,
  filterKind,
  pageSizeValue,
} from './report-kit';

const sizes = ['25', '50', '100', '200'].map((value) => ({ value, label: `${value} por página` }));

function AccountFilter({
  value,
  onChange,
  required = false,
  types,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly required?: boolean;
  readonly types?: readonly string[];
}) {
  const client = useScopedApiClient();
  const accounts = useGetAccount({ request: { client } });
  const rows = (accounts.data?.data.accounts ?? []).filter(
    (row) => !types || types.includes(row.type),
  );
  const options = [
    ...(required ? [] : [{ value: '', label: 'Todas as contas' }]),
    ...rows.map((row) => ({ value: row.id, label: row.name })),
  ];
  // An explicit (possibly deactivated) account from a returned origin is kept, never discarded.
  if (value && !rows.some((row) => row.id === value))
    options.push({ value, label: 'Conta fora das opções atuais' });
  return (
    <FormField
      label="Conta"
      error={accounts.isError ? 'Não foi possível listar as contas.' : undefined}
    >
      <NativeSelect
        value={value}
        options={required && !value ? [{ value: '', label: 'Escolha…' }, ...options] : options}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}
function ClientFilter({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const client = useScopedApiClient();
  const clients = useGetClient({ request: { client } });
  const rows = clients.data?.data.clients ?? [];
  const options = [
    { value: '', label: 'Todos os clientes' },
    ...rows.map((row) => ({ value: row.id, label: row.name })),
  ];
  if (value && !rows.some((row) => row.id === value))
    options.push({ value, label: 'Cliente fora das opções atuais' });
  return (
    <FormField label="Cliente">
      <NativeSelect
        value={value}
        options={options}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}
/** The applied account in words; the same cached list the filter offers. */
function useAccountText(id: string, reported?: string): string {
  const client = useScopedApiClient();
  const accounts = useGetAccount({ request: { client } });
  if (!isUuid(id)) return 'todas as contas';
  if (!accounts.data) return 'conta selecionada';
  return (
    accounts.data.data.accounts.find((row) => row.id === id)?.name ??
    (reported ? `${reported} (fora das opções atuais)` : 'conta fora das opções atuais')
  );
}
function useClientText(id: string): string {
  const client = useScopedApiClient();
  const clients = useGetClient({ request: { client } });
  if (!isUuid(id)) return 'todos os clientes';
  if (!clients.data) return 'cliente selecionado';
  return (
    clients.data.data.clients.find((row) => row.id === id)?.name ?? 'cliente fora das opções atuais'
  );
}
const positionText = (date: string, today: string) =>
  validDate(date) && date !== today ? `posição em ${day(date)}` : `hoje (${day(today)})`;

// ---------------------------------------------------------------- Daily ledger
const lastAccountKey = (user: string, branch: string) => `loto-report-account:${user}:${branch}`;

export function DailyLedger({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <DailyLedgerContent today={today} />
    </ManagementOnly>
  );
}
function DailyLedgerContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const base = useBase();
  const memory = lastAccountKey(snapshot.user!.userId, snapshot.branch!.id);
  const defaults = { conta: '', de: today, ate: today, pagina: '1', tamanho: '50' };
  const [applied, apply] = useAddressState(defaults);
  const [draft, setDraft] = useState(applied);
  useEffect(() => {
    if (applied.conta) return;
    try {
      const remembered = localStorage.getItem(memory);
      if (isUuid(remembered)) {
        const frame = requestAnimationFrame(() => {
          setDraft((value) => ({ ...value, conta: remembered }));
          apply({ conta: remembered });
        });
        return () => cancelAnimationFrame(frame);
      }
    } catch {
      /* Device memory is optional. */
    }
    // Preselect once from device memory.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const ready = isUuid(applied.conta) && validDate(applied.de) && validDate(applied.ate);
  const page = positiveInt(applied.pagina, 1, 100000);
  const pageSize = positiveInt(applied.tamanho, 50);
  const read = useGetReportDailyLedger(
    {
      AccountId: applied.conta,
      DateFrom: applied.de,
      DateTo: applied.ate,
      Page: page,
      PageSize: pageSize,
    },
    { query: { enabled: ready, placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  const accountText = useAccountText(
    applied.conta,
    read.isPlaceholderData ? undefined : data?.accountName,
  );
  function submit() {
    try {
      if (isUuid(draft.conta)) localStorage.setItem(memory, draft.conta);
    } catch {
      /* optional */
    }
    apply({ ...draft, pagina: '1' });
  }
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          data
            ? `${data.accountName} · ${day(data.dateFrom)} a ${day(data.dateTo)}`
            : 'Escolha uma conta para ver o movimento.'
        }
      />
      <ReportFilters
        label="Filtros do movimento da conta"
        values={[
          [isUuid(applied.conta) ? accountText : 'nenhuma conta escolhida', 'required'],
          applied.de === today && applied.ate === today
            ? [`hoje (${day(today)})`, 'default']
            : [`${day(applied.de)} a ${day(applied.ate)}`, 'set'],
          pageSizeValue(pageSize),
        ]}
        onClear={() => {
          // The account is required and has no default: it stays.
          const cleared = { ...defaults, conta: applied.conta };
          setDraft(cleared);
          apply(cleared);
        }}
        onApply={submit}
        busy={read.isFetching}
        disabled={!isUuid(draft.conta)}
        dirty={isDirty(draft, applied)}
      >
        <AccountFilter
          required
          value={draft.conta}
          onChange={(conta) => setDraft({ ...draft, conta })}
        />
        <DateInput
          today={today}
          label="De"
          value={draft.de}
          onChange={(de) => setDraft({ ...draft, de })}
        />
        <DateInput
          today={today}
          label="Até"
          value={draft.ate}
          onChange={(ate) => setDraft({ ...draft, ate })}
        />
        <FormField label="Tamanho da página">
          <NativeSelect
            value={draft.tamanho}
            options={sizes}
            onChange={(event) => setDraft({ ...draft, tamanho: event.target.value })}
          />
        </FormField>
      </ReportFilters>
      {!ready ? (
        <Notice kind="info" title="Escolha a conta e o período e selecione Ver." />
      ) : read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o movimento da conta."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando movimento da conta…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Section
            id="ledger-summary"
            title={
              <>
                {data.accountName}{' '}
                {!data.accountActive ? <FeedbackBadge kind="neutral">Inativa</FeedbackBadge> : null}
              </>
            }
          >
            <Figures label="Totais do período">
              <Figure
                label="Saldo inicial"
                value={signedMoneyOf(data, 'openingBalance')}
                testId="opening"
              />
              <Figure label="Entradas" value={moneyOf(data, 'totalIn')} testId="total-in" />
              <Figure label="Saídas" value={moneyOf(data, 'totalOut')} testId="total-out" />
              <Figure label="Líquido" value={signedMoneyOf(data, 'netTotal')} testId="net" />
              <Figure
                label="Saldo final"
                value={signedMoneyOf(data, 'closingBalance')}
                testId="closing"
              />
              <Figure
                label="Lançamentos"
                value={String(data.totalCount)}
                caption="Todas as páginas"
              />
            </Figures>
            <p className="type-helper text-text-secondary">
              O saldo é do movimento registrado nesta conta, não o dinheiro em caixa.
            </p>
          </Section>
          {data.items.length === 0 ? (
            <Notice kind="neutral" title="Nenhum movimento nesta conta no período." />
          ) : (
            <ScrollTable caption={`Movimento de ${data.accountName}`}>
              <thead>
                <tr>
                  <Th>Data da transação</Th>
                  <Th>Tipo</Th>
                  <Th>Categoria</Th>
                  <Th>Cliente</Th>
                  <Th>Registrado por</Th>
                  <Th>Descrição</Th>
                  <Th>Direção</Th>
                  <Th end>Valor</Th>
                  <Th>Vencimento</Th>
                  <Th action>Abrir</Th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id} data-row={row.id}>
                    <Td>{day(row.date)}</Td>
                    <Td>{row.transactionTypeName}</Td>
                    <Td>{row.categoryName}</Td>
                    <Td>{row.clientName ?? 'Sem cliente'}</Td>
                    <Td>{row.recordedByOperatorName}</Td>
                    <Td>{row.description ?? '—'}</Td>
                    <Td>{directionLabels[row.direction]}</Td>
                    <Td end>{moneyOf(row, 'value')}</Td>
                    <Td>{day(row.dueDate)}</Td>
                    <Td action>
                      <SourceLink
                        id={`ledger-row-${row.id}`}
                        href={`${base}/transacoes/${row.id}`}
                        label={`Abrir transação ${row.transactionTypeName}, ${day(row.date)}, ${moneyOf(row, 'value')}`}
                      >
                        Abrir transação
                      </SourceLink>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </ScrollTable>
          )}
          <Pager
            page={page}
            pageSize={pageSize}
            totalPages={data.totalPages}
            totalCount={data.totalCount}
            busy={read.isFetching}
            label="movimento da conta"
            onPage={(next) => apply({ pagina: String(next) })}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Fiado balance
export function FiadoBalance({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <FiadoBalanceContent today={today} />
    </ManagementOnly>
  );
}
function FiadoBalanceContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const [applied, apply] = useAddressState({ posicao: today, cliente: '', aba: 'dividas' });
  const [draft, setDraft] = useState(applied);
  const read = useGetReportFiadoBalance(
    {
      AsOfDate: validDate(applied.posicao) ? applied.posicao : undefined,
      ClientId: isUuid(applied.cliente) ? applied.cliente : undefined,
    },
    { query: { placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  const clientText = useClientText(applied.cliente);
  const tab = applied.aba === 'credito' ? 'credito' : 'dividas';
  const rows = (data?.items ?? []).filter((row) =>
    tab === 'dividas' ? row.outstandingTotal > 0 : row.outstandingTotal < 0,
  );
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={data ? `Posição em ${day(data.asOfDate)}` : `Posição em ${day(applied.posicao)}`}
      />
      <ReportFilters
        label="Filtros do saldo fiado"
        values={[
          [positionText(applied.posicao, today), filterKind(applied.posicao === today)],
          [clientText, filterKind(!isUuid(applied.cliente))],
        ]}
        onClear={() => {
          const cleared = { posicao: today, cliente: '' };
          setDraft({ ...draft, ...cleared });
          apply(cleared);
        }}
        onApply={() => apply({ posicao: draft.posicao, cliente: draft.cliente })}
        busy={read.isFetching}
        dirty={isDirty(draft, applied)}
      >
        <DateInput
          today={today}
          label="Posição em"
          value={draft.posicao}
          onChange={(posicao) => setDraft({ ...draft, posicao })}
        />
        <ClientFilter
          value={draft.cliente}
          onChange={(cliente) => setDraft({ ...draft, cliente })}
        />
      </ReportFilters>
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o saldo fiado."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando saldo fiado…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Tabs
            label="Dívidas e créditos"
            selected={tab}
            onSelect={(key) => apply({ aba: key })}
            items={[
              { id: 'dividas', label: `Dívidas em aberto (${data.debtorCount})` },
              { id: 'credito', label: `Saldo crédito (${data.creditorCount})` },
            ]}
            panel={
              <div className="flex flex-col gap-stack-md">
                <Figures label="Totais do saldo fiado">
                  {tab === 'dividas' ? (
                    <Figure
                      label="Total em aberto"
                      value={moneyOf(data, 'totalDebt')}
                      caption={`${data.debtorCount} clientes com dívida`}
                      testId="total-debt"
                    />
                  ) : (
                    <Figure
                      label="Crédito dos clientes"
                      value={moneyOf(data, 'totalCredit')}
                      caption={`${data.creditorCount} clientes com crédito`}
                      testId="total-credit"
                    />
                  )}
                </Figures>
                <p className="type-helper text-text-secondary">
                  Dívidas e créditos ficam separados: o crédito de um cliente não quita a dívida de
                  outro.
                </p>
                {rows.length === 0 ? (
                  <Notice
                    kind="neutral"
                    title={
                      tab === 'dividas'
                        ? 'Nenhum cliente com dívida em aberto.'
                        : 'Nenhum cliente com crédito.'
                    }
                  />
                ) : (
                  <ScrollTable caption={tab === 'dividas' ? 'Dívidas em aberto' : 'Saldo crédito'}>
                    <thead>
                      <tr>
                        <Th>Cliente</Th>
                        <Th end>Saldo</Th>
                        <Th action>Ações</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => {
                        const shown = presentFiadoBalanceWire(row.outstandingTotal);
                        return (
                          <tr key={row.clientId}>
                            <Td>{row.clientName}</Td>
                            <Td end>
                              {shown.amount} · {shown.label}
                            </Td>
                            <Td action>
                              <div className="flex flex-wrap gap-inline-sm">
                                <SourceLink
                                  id={`fiado-statement-${row.clientId}`}
                                  href={`${base}/clientes/${row.clientId}/extrato`}
                                  label={`Ver extrato de ${row.clientName}`}
                                >
                                  Ver extrato
                                </SourceLink>
                                {tab === 'dividas' ? (
                                  <SourceLink
                                    href={`${base}/relatorios/fiado-por-idade?posicao=${data.asOfDate.slice(0, 10)}&cliente=${row.clientId}`}
                                    label={`Ver por idade, ${row.clientName}`}
                                  >
                                    Ver por idade
                                  </SourceLink>
                                ) : null}
                                <SourceLink
                                  href={`${base}/clientes/${row.clientId}/receber`}
                                  label={`Receber pagamento de ${row.clientName}`}
                                >
                                  Receber pagamento
                                </SourceLink>
                              </div>
                            </Td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ScrollTable>
                )}
              </div>
            }
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Fiado aging
export function FiadoAging({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <FiadoAgingContent today={today} />
    </ManagementOnly>
  );
}
function FiadoAgingContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const defaults = { posicao: today, cliente: '', conta: '', pagina: '1', tamanho: '50' };
  const [applied, apply] = useAddressState(defaults);
  const clientText = useClientText(applied.cliente);
  const accountText = useAccountText(applied.conta);
  const [draft, setDraft] = useState(applied);
  const page = positiveInt(applied.pagina, 1, 100000);
  const read = useGetReportFiadoAging(
    {
      AsOfDate: validDate(applied.posicao) ? applied.posicao : undefined,
      ClientId: isUuid(applied.cliente) ? applied.cliente : undefined,
      AccountId: isUuid(applied.conta) ? applied.conta : undefined,
      Page: page,
      PageSize: positiveInt(applied.tamanho, 50),
    },
    { query: { placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={`Posição em ${day(data?.asOfDate ?? applied.posicao)}`} />
      <ReportFilters
        label="Filtros do fiado por idade"
        values={[
          [positionText(applied.posicao, today), filterKind(applied.posicao === today)],
          [clientText, filterKind(!isUuid(applied.cliente))],
          [accountText, filterKind(!isUuid(applied.conta))],
          pageSizeValue(positiveInt(applied.tamanho, 50)),
        ]}
        onClear={() => {
          setDraft(defaults);
          apply(defaults);
        }}
        onApply={() => apply({ ...draft, pagina: '1' })}
        busy={read.isFetching}
        dirty={isDirty(draft, applied)}
      >
        <DateInput
          today={today}
          label="Posição em"
          value={draft.posicao}
          onChange={(posicao) => setDraft({ ...draft, posicao })}
        />
        <ClientFilter
          value={draft.cliente}
          onChange={(cliente) => setDraft({ ...draft, cliente })}
        />
        <AccountFilter
          types={['Tab']}
          value={draft.conta}
          onChange={(conta) => setDraft({ ...draft, conta })}
        />
        <FormField label="Tamanho da página">
          <NativeSelect
            value={draft.tamanho}
            options={sizes}
            onChange={(event) => setDraft({ ...draft, tamanho: event.target.value })}
          />
        </FormField>
      </ReportFilters>
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o fiado por idade."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando fiado por idade…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Figures label="Totais do fiado por idade">
            <Figure
              label="Total em aberto"
              value={moneyOf(data, 'outstandingTotal')}
              testId="aging-total"
            />
            {data.byBucket.map((bucket) => (
              <Figure
                key={bucket.bucket}
                label={<StatusBadge domain="aging-bucket" value={bucket.bucket} />}
                value={moneyOf(bucket, 'value')}
                caption={`${bucket.rowCount} lançamentos`}
              />
            ))}
            <Figure
              label="Venda mais antiga em aberto"
              value={data.oldestUnpaidDate ? day(data.oldestUnpaidDate) : 'Sem venda em aberto'}
            />
          </Figures>
          <p className="type-helper text-text-secondary">
            Os recebimentos de cada cliente quitam primeiro as vendas mais antigas, em todas as
            contas fiado. Só o saldo restante de cada venda aparece aqui.
          </p>
          {data.items.length === 0 ? (
            <Notice kind="neutral" title="Nenhum fiado em aberto." />
          ) : (
            <ScrollTable caption="Fiado por idade">
              <thead>
                <tr>
                  <Th>Data da transação</Th>
                  <Th>Vencimento</Th>
                  <Th end>Dias em aberto</Th>
                  <Th>Faixa</Th>
                  <Th>Cliente</Th>
                  <Th>Conta</Th>
                  <Th>Descrição</Th>
                  <Th end>Valor restante</Th>
                  <Th action>Abrir</Th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.transactionId}>
                    <Td>{day(row.date)}</Td>
                    <Td>{day(row.dueDate)}</Td>
                    <Td end>{row.daysOutstanding}</Td>
                    <Td>
                      <StatusBadge domain="aging-bucket" value={row.bucket} />
                    </Td>
                    <Td>
                      {row.clientId ? (
                        <SourceLink href={`${base}/clientes/${row.clientId}/extrato`}>
                          {row.clientName}
                        </SourceLink>
                      ) : (
                        'Sem cliente'
                      )}
                    </Td>
                    <Td>{row.accountName}</Td>
                    <Td>{row.description ?? '—'}</Td>
                    <Td end>{moneyOf(row, 'value')}</Td>
                    <Td action>
                      <SourceLink
                        id={`aging-row-${row.transactionId}`}
                        href={`${base}/transacoes/${row.transactionId}`}
                        label={`Abrir transação de ${row.clientName ?? 'sem cliente'}, vencimento ${day(row.dueDate)}, ${moneyOf(row, 'value')}`}
                      >
                        Abrir transação
                      </SourceLink>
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
            label="fiado por idade"
            onPage={(next) => apply({ pagina: String(next) })}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Open cheques
export function OpenCheques({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <OpenChequesContent today={today} />
    </ManagementOnly>
  );
}
function OpenChequesContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const defaults = {
    posicao: today,
    conta: '',
    cliente: '',
    base: 'Posted',
    pagina: '1',
    tamanho: '50',
  };
  const [applied, apply] = useAddressState(defaults);
  const clientText = useClientText(applied.cliente);
  const accountText = useAccountText(applied.conta);
  const [draft, setDraft] = useState(applied);
  const page = positiveInt(applied.pagina, 1, 100000);
  const cutoff: ReceivableCutoffBasis = applied.base === 'Occurred' ? 'Occurred' : 'Posted';
  const read = useGetReportChequesOpenAging(
    {
      AsOfDate: validDate(applied.posicao) ? applied.posicao : undefined,
      AccountId: isUuid(applied.conta) ? applied.conta : undefined,
      ClientId: isUuid(applied.cliente) ? applied.cliente : undefined,
      CutoffBasis: cutoff,
      Page: page,
      PageSize: positiveInt(applied.tamanho, 50),
    },
    { query: { placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={`Posição em ${day(data?.asOfDate ?? applied.posicao)} · ${receivableCutoffBasisLabels[data?.cutoffBasis ?? cutoff]}`}
      />
      <ReportFilters
        label="Filtros dos cheques em aberto"
        values={[
          [positionText(applied.posicao, today), filterKind(applied.posicao === today)],
          [accountText, filterKind(!isUuid(applied.conta))],
          [clientText, filterKind(!isUuid(applied.cliente))],
          [receivableCutoffBasisLabels[cutoff].toLowerCase(), filterKind(cutoff === 'Posted')],
        ]}
        onClear={() => {
          setDraft(defaults);
          apply(defaults);
        }}
        onApply={() => apply({ ...draft, pagina: '1' })}
        busy={read.isFetching}
        dirty={isDirty(draft, applied)}
      >
        <DateInput
          today={today}
          label="Posição em"
          value={draft.posicao}
          onChange={(posicao) => setDraft({ ...draft, posicao })}
        />
        <AccountFilter value={draft.conta} onChange={(conta) => setDraft({ ...draft, conta })} />
        <ClientFilter
          value={draft.cliente}
          onChange={(cliente) => setDraft({ ...draft, cliente })}
        />
        <FormField label="Base de corte">
          <NativeSelect
            value={draft.base}
            options={[
              { value: 'Posted', label: `${receivableCutoffBasisLabels.Posted} (reprodutível)` },
              { value: 'Occurred', label: receivableCutoffBasisLabels.Occurred },
            ]}
            onChange={(event) => setDraft({ ...draft, base: event.target.value })}
          />
        </FormField>
      </ReportFilters>
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar os cheques em aberto."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando cheques em aberto…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Figures label="Totais dos cheques em aberto">
            <Figure
              label="Total em aberto"
              value={moneyOf(data, 'outstandingTotal')}
              testId="cheque-total"
            />
            <Figure label="Lançamentos em aberto" value={String(data.openRowCount)} />
            <Figure label="Grupos em aberto" value={String(data.totalCount)} />
            {data.byBucket.map((bucket) => (
              <Figure
                key={bucket.bucket}
                label={<StatusBadge domain="aging-bucket" value={bucket.bucket} />}
                value={moneyOf(bucket, 'value')}
                caption={`${bucket.rowCount} lançamentos`}
              />
            ))}
          </Figures>
          <p className="type-helper text-text-secondary">
            Um depósito registrado não comprova compensação nem conciliação bancária. Lançamentos
            pagos, rascunhos e cancelados ficam fora.
          </p>
          {data.items.length === 0 ? (
            <Notice kind="neutral" title="Nenhum cheque em aberto." />
          ) : (
            <ul className="flex flex-col gap-stack-md" aria-label="Grupos de cheques">
              {data.items.map((group) => {
                const key = group.originTransactionId ?? group.rows[0]?.transactionId ?? '';
                return (
                  <li
                    key={key}
                    className="rounded-panel border border-border-default bg-surface-default p-4 flex flex-col gap-stack-sm"
                  >
                    <p className="type-body-strong">
                      {group.originTransactionId ? 'Plano de cheques' : 'Cheque avulso'} ·{' '}
                      {group.clientName ?? 'Sem cliente'} · {group.accountName}
                    </p>
                    <p>
                      {group.description ?? 'Sem descrição'} · {group.openRowCount}/
                      {group.totalRowCount} parcelas em aberto · vencimento mais antigo{' '}
                      {day(group.oldestOpenDueDate)} ·{' '}
                      <StatusBadge domain="aging-bucket" value={group.oldestOpenBucket} /> · Total
                      em aberto {moneyOf(group, 'outstandingTotal')}
                    </p>
                    {group.originTransactionId ? (
                      <SourceLink
                        href={`${base}/transacoes/cheque-pre-datado/${group.originTransactionId}`}
                      >
                        Abrir plano
                      </SourceLink>
                    ) : null}
                    <details>
                      <summary className="cursor-pointer text-text-link">Ver parcelas</summary>
                      <ul className="flex flex-col gap-stack-xs pt-2">
                        {group.rows.map((row) => (
                          <li key={row.transactionId} className="flex flex-wrap gap-inline-md">
                            <span>
                              Vencimento {day(row.dueDate)} · Valor {moneyOf(row, 'value')} · Valor
                              restante {moneyOf(row, 'outstandingValue')} · {row.daysOutstanding}{' '}
                              dias · {agingBucketLabels[row.bucket]}
                            </span>
                            <SourceLink
                              id={`cheque-row-${row.transactionId}`}
                              href={`${base}/transacoes/${row.transactionId}`}
                              label={`${group.originTransactionId ? 'Abrir parcela' : 'Abrir transação'}, vencimento ${day(row.dueDate)}, ${moneyOf(row, 'outstandingValue')}`}
                            >
                              {group.originTransactionId ? 'Abrir parcela' : 'Abrir transação'}
                            </SourceLink>
                          </li>
                        ))}
                      </ul>
                    </details>
                  </li>
                );
              })}
            </ul>
          )}
          <Pager
            page={page}
            pageSize={positiveInt(applied.tamanho, 50)}
            totalPages={data.totalPages}
            totalCount={data.totalCount}
            busy={read.isFetching}
            label="cheques em aberto"
            onPage={(next) => apply({ pagina: String(next) })}
          />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Cash variance
export function CashVariance({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <CashVarianceContent today={today} />
    </ManagementOnly>
  );
}
function CashVarianceContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const defaults = {
    de: `${today.slice(0, 8)}01`,
    ate: today,
    conta: '',
    pagina: '1',
    tamanho: '50',
  };
  const [applied, apply] = useAddressState(defaults);
  const accountText = useAccountText(applied.conta);
  const [draft, setDraft] = useState(applied);
  const page = positiveInt(applied.pagina, 1, 100000);
  const ready = validDate(applied.de) && validDate(applied.ate);
  const read = useGetReportCashVariance(
    {
      DateFrom: applied.de,
      DateTo: applied.ate,
      AccountId: isUuid(applied.conta) ? applied.conta : undefined,
      Page: page,
      PageSize: positiveInt(applied.tamanho, 50),
    },
    { query: { enabled: ready, placeholderData: keepPreviousData }, request: { client } },
  );
  const data = read.data?.data;
  const sign = (value: number) => (value < 0 ? 'falta' : value > 0 ? 'sobra' : 'sem diferença');
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={`${day(applied.de)} a ${day(applied.ate)}`} />
      <ReportFilters
        label="Filtros das diferenças de caixa"
        values={[
          applied.de === defaults.de && applied.ate === defaults.ate
            ? [`mês atual até hoje (${day(applied.de)} a ${day(applied.ate)})`, 'default']
            : [`${day(applied.de)} a ${day(applied.ate)}`, 'set'],
          [accountText, filterKind(!isUuid(applied.conta))],
        ]}
        onClear={() => {
          setDraft(defaults);
          apply(defaults);
        }}
        onApply={() => apply({ ...draft, pagina: '1' })}
        busy={read.isFetching}
        dirty={isDirty(draft, applied)}
      >
        <DateInput
          today={today}
          label="De"
          value={draft.de}
          onChange={(de) => setDraft({ ...draft, de })}
        />
        <DateInput
          today={today}
          label="Até"
          value={draft.ate}
          onChange={(ate) => setDraft({ ...draft, ate })}
        />
        <AccountFilter
          types={['Terminal']}
          value={draft.conta}
          onChange={(conta) => setDraft({ ...draft, conta })}
        />
      </ReportFilters>
      {read.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar as diferenças de caixa."
          error={read.error}
          retry={() => void read.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando diferenças de caixa…" />
      ) : (
        <>
          <UpdatingNote read={read} />
          <Figures label="Totais das diferenças oficiais">
            <Figure
              label="Total"
              value={signedMoneyOf(data, 'totalVariance')}
              caption={sign(data.totalVariance)}
              testId="variance-total"
            />
            <Figure
              label="Média"
              value={meanMoney(
                data.meanVariance,
                data.totalVariance,
                data.submittedCount + data.approvedCount + data.rejectedCount,
                decimalTextOf(data, 'meanVariance'),
              )}
              caption={sign(data.meanVariance)}
              testId="variance-mean"
            />
            <Figure
              label="Maior"
              value={signedMoneyOf(data, 'maxVariance')}
              caption={sign(data.maxVariance)}
            />
            <Figure
              label="Menor"
              value={signedMoneyOf(data, 'minVariance')}
              caption={sign(data.minVariance)}
            />
            <Figure
              label="Enviados / Aprovados / Rejeitados"
              value={`${data.submittedCount} / ${data.approvedCount} / ${data.rejectedCount}`}
              testId="variance-counts"
            />
          </Figures>
          <p className="type-helper text-text-secondary">
            Rascunhos (inclusive desfeitos, reabertos e em correção) ficam fora.
          </p>
          {data.items.length === 0 ? (
            <Notice kind="neutral" title="Nenhuma diferença oficial neste período.">
              Um fechamento em rascunho ainda não tem diferença registrada.
            </Notice>
          ) : (
            <ScrollTable caption="Diferenças de caixa oficiais">
              <thead>
                <tr>
                  <Th>Data</Th>
                  <Th>Conta</Th>
                  <Th>Situação</Th>
                  <Th end>Diferença</Th>
                  <Th action>Abrir</Th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.dailyCloseId}>
                    <Td>{day(row.date)}</Td>
                    <Td>{row.accountName}</Td>
                    <Td>
                      <StatusBadge domain="daily-close-status" value={row.dailyCloseStatus} />
                    </Td>
                    <Td end>
                      {signedMoneyOf(row, 'varianceValue')} ({sign(row.varianceValue)})
                    </Td>
                    <Td action>
                      <SourceLink
                        id={`variance-row-${row.dailyCloseId}`}
                        href={closeHref(base, row.dailyCloseId, row.dailyCloseStatus)}
                        label={`${row.dailyCloseStatus === 'Submitted' ? 'Conferir' : 'Ver'} fechamento de ${row.accountName}, ${day(row.date)}, ${dailyCloseStatusLabels[row.dailyCloseStatus]}`}
                      >
                        {row.dailyCloseStatus === 'Submitted' ? 'Conferir' : 'Ver'}
                      </SourceLink>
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
            label="diferenças de caixa"
            onPage={(next) => apply({ pagina: String(next) })}
          />
        </>
      )}
    </div>
  );
}
