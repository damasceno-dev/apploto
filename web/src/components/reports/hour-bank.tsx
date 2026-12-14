'use client';

import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import {
  postPeopleHourBankEntry,
  postPeopleHourBankEntryIdRevision,
  toIfMatch,
  type HourBankEntryKind,
  type RequestHourBankEntryJson,
  type ResponseHourBankEntryJson,
} from '@loto/api';
import {
  useGetOperatorOperatorId,
  useGetPeopleHourBankEntry,
  useGetReportEmployeeStatement,
  useGetReportHourBank,
} from '@loto/api/queries';
import { formatDecimal, hourBankEntryKindLabels, peopleSourceCompletenessLabels } from '@loto/core';
import { ScreenHeader, useScreenOrigin } from '@/components/shell/screen-header';
import { cn } from '@/lib/cn';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { FormField, formMeasure } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { StatusBadge } from '@/components/ui/badge';
import { useFinancialCommand } from '@/components/operations/operation-feedback';
import {
  useOperationalOrigin,
  useOperationalNavigate,
} from '@/components/operations/operational-navigation';
import {
  DateInput,
  day,
  Figure,
  Figures,
  hours,
  Loading,
  ManagementOnly,
  MonthInput,
  ReadFailure,
  StaleFailure,
  ScrollTable,
  Section,
  Td,
  Th,
  UpdatingNote,
  useAddressState,
  useBase,
  validDate,
  ReportFilters,
  monthFilterValues,
  isDirty,
  monthLabel,
} from './report-kit';
import {
  AuditFields,
  auditValid,
  chain,
  DecimalField,
  emptyAudit,
  heads,
  parseDecimalInput,
  TextInput,
  useConfirmedReceipt,
  type AuditDraft,
} from './people-kit';

const two = (value: number | string) => String(value).padStart(2, '0');

/** Kind-specific sign rules, as the server enforces them. */
export function hourEntryProblem(kind: HourBankEntryKind, wire: string | null): string {
  if (wire === null) return 'Informe as horas com até 4 casas decimais.';
  const value = Number(wire);
  if (kind === 'Payment' && value >= 0)
    return 'Pagamento de horas é sempre negativo (horas que saem do banco).';
  if (kind !== 'Opening' && value === 0) return 'Informe um número de horas diferente de zero.';
  return '';
}

export function EmployeeHourBank({ id, today }: { readonly id: string; readonly today: string }) {
  return (
    <ManagementOnly>
      <HourBankContent key={id} id={id} today={today} />
    </ManagementOnly>
  );
}

function HourBankContent({ id, today }: { readonly id: string; readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const origin = useOperationalOrigin();
  const [applied, apply] = useAddressState({
    ano: today.slice(0, 4),
    mes: String(Number(today.slice(5, 7))),
    corte: '',
    // The statement page this hour bank was opened from, so the explicit return lands on it.
    pagina: '1',
  });
  const [draft, setDraft] = useState(applied);
  const year = /^\d{4}$/.test(applied.ano) ? Number(applied.ano) : Number(today.slice(0, 4));
  const month =
    /^\d{1,2}$/.test(applied.mes) && Number(applied.mes) >= 1 && Number(applied.mes) <= 12
      ? Number(applied.mes)
      : Number(today.slice(5, 7));
  const read = useGetReportHourBank(
    {
      OperatorId: id,
      Year: year,
      Month: month,
      AsOfDate: validDate(applied.corte) ? applied.corte : undefined,
      PageSize: 200,
    },
    { query: { placeholderData: keepPreviousData }, request: { client } },
  );
  // Whose hours these are, independent of the period and of the full statement. The employee read
  // answers only for active employees; when it fails, the statement names inactive ones. The last
  // known identity stays through a failed refetch, so an open draft is never discarded.
  const active = useGetOperatorOperatorId(id, { request: { client } });
  const fallback = useGetReportEmployeeStatement(
    {
      OperatorId: id,
      Year: Number(today.slice(0, 4)),
      Month: Number(today.slice(5, 7)),
      Page: 1,
      PageSize: 1,
    },
    { query: { enabled: active.isError }, request: { client } },
  );
  const named = active.isError ? fallback.data?.data : undefined;
  const employee = named
    ? `${named.operatorName}${named.operatorActive ? '' : ' · Inativo'}`
    : active.data?.data.name;
  // Stays until somebody is identified, so a retry does not remove its own button and its focus.
  const unidentified = !employee && fallback.errorUpdateCount > 0;
  const identity = employee ? `${employee} · ` : '';
  const entries = useGetPeopleHourBankEntry({ request: { client } });
  const all = (entries.data?.data ?? []).filter((row) => row.operatorId === id);
  const current = heads(all);
  const hasOpening = current.some((row) => row.kind === 'Opening');
  const [editing, setEditing] = useState<ResponseHourBankEntryJson | 'new' | null>(null);
  const entryConfirmed = useConfirmedReceipt();
  const data = read.data?.data;
  // One return to the statement: the recorded origin when this page was opened from it (cutoff,
  // page and focus kept); otherwise the header's origin is built from this month and cutoff.
  const statement = `${base}/relatorios/funcionarios/${id}`;
  const navigate = useOperationalNavigate();
  useScreenOrigin(
    origin
      ? null
      : [
          { label: 'Funcionários', href: `${base}/relatorios/funcionarios` },
          {
            label: 'Demonstrativo do funcionário',
            href: `${statement}?ano=${year}&mes=${month}${validDate(applied.corte) ? `&corte=${applied.corte}` : ''}${/^[2-9]\d*$|^1\d+$/.test(applied.pagina) ? `&pagina=${applied.pagina}` : ''}`,
          },
        ],
    (target) => (navigate ? void navigate(target) : window.location.assign(target)),
  );
  const scope = data
    ? `${identity}${day(data.dateFrom)} a ${day(data.dateTo)} · posição em ${day(data.asOfDate)} · ${peopleSourceCompletenessLabels[data.completeness]}`
    : `${identity}${monthLabel(year, month)}`;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={scope} />
      <ReportFilters
        label="Período do banco de horas"
        values={monthFilterValues(year, month, applied.corte, today)}
        onClear={() => {
          const cleared = {
            ano: today.slice(0, 4),
            mes: String(Number(today.slice(5, 7))),
            corte: '',
          };
          setDraft({ ...draft, ...cleared });
          apply(cleared);
        }}
        onApply={() => apply(draft)}
        busy={read.isFetching}
        dirty={isDirty(draft, applied)}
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
      {unidentified ? (
        <ReadFailure
          title="Não foi possível identificar o funcionário. Lançamentos ficam bloqueados até a identificação."
          error={fallback.error}
          retry={() => void active.refetch()}
        />
      ) : null}
      <p>
        Horas não viram dinheiro automaticamente. Pagamentos de horas só registram a saída do banco.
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
          {data.missingInput ? <Notice kind="warning" title={data.missingInput} /> : null}
          <Figures label="Banco de horas">
            <Figure
              label="Saldo anterior"
              value={
                data.carryOverHours == null ? 'Desconhecido' : hours(data.carryOverHours, true)
              }
            />
            <Figure label="Abertura no período" value={hours(data.periodOpeningHours, true)} />
            <Figure label="Ponto" value={hours(data.attendanceContributionHours, true)} />
            <Figure label="Pagamentos" value={hours(data.paymentHours, true)} />
            <Figure label="Ajustes" value={hours(data.adjustmentHours, true)} />
            <Figure
              label="Saldo final"
              value={
                data.closingBalanceHours == null
                  ? 'Desconhecido'
                  : hours(data.closingBalanceHours, true)
              }
              caption={data.containsInProgress ? 'Inclui dia em andamento' : undefined}
              testId="closing-balance"
            />
          </Figures>
          {data.attendanceDays.length ? (
            <ScrollTable caption="Ponto no período">
              <thead>
                <tr>
                  <Th>Data</Th>
                  <Th>Situação</Th>
                  <Th end>Horas</Th>
                  <Th end>Saldo</Th>
                </tr>
              </thead>
              <tbody>
                {data.attendanceDays.map((row) => (
                  <tr key={row.date}>
                    <Td>{day(row.date)}</Td>
                    <Td>
                      <StatusBadge domain="time-entry-status" value={row.status} />
                      {row.isInProgress ? ' · em andamento' : ''}
                    </Td>
                    <Td end>{hours(row.totalHours)}</Td>
                    <Td end>{hours(row.balanceHours, true)}</Td>
                  </tr>
                ))}
              </tbody>
            </ScrollTable>
          ) : null}
        </>
      )}
      <Section id="entries" title="Lançamentos do banco de horas">
        <StaleFailure read={entries} />
        {entries.isError && !entries.data ? (
          <ReadFailure
            title="Não foi possível carregar os lançamentos."
            error={entries.error}
            retry={() => void entries.refetch()}
          />
        ) : !entries.data ? (
          <Loading label="Carregando lançamentos…" />
        ) : current.length === 0 ? (
          <p>
            Nenhum lançamento. O saldo inicial precisa de um lançamento de abertura com evidência.
          </p>
        ) : (
          <ScrollTable caption="Lançamentos atuais">
            <thead>
              <tr>
                <Th>Data</Th>
                <Th>Tipo</Th>
                <Th end>Horas</Th>
                <Th>Identificação</Th>
                <Th>Motivo · evidência</Th>
                <Th action>Ações</Th>
              </tr>
            </thead>
            <tbody>
              {current.map((row) => (
                <tr key={row.id} data-testid={`hour-entry-${row.id}`}>
                  <Td>{day(row.sourceDate)}</Td>
                  <Td>{hourBankEntryKindLabels[row.kind]}</Td>
                  <Td end>
                    {row.cancelled ? 'Cancelado' : hours(row.signedHours, true)}
                    {chain(all, row.id).length > 1
                      ? ` · ${chain(all, row.id).length - 1} revisão(ões)`
                      : ''}
                  </Td>
                  <Td>{row.externalIdentity || '—'}</Td>
                  <Td>
                    {row.reason} · {row.evidence}
                  </Td>
                  <Td action>
                    {row.cancelled ? (
                      '—'
                    ) : (
                      <Button variant="text" disabled={!employee} onClick={() => setEditing(row)}>
                        {row.kind === 'Opening' ? 'Revisar' : 'Revisar ou cancelar'}
                      </Button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        )}
        {entryConfirmed.notice}
        {editing === null ? (
          <div>
            <Button variant="secondary" disabled={!employee} onClick={() => setEditing('new')}>
              Registrar lançamento
            </Button>
          </div>
        ) : (
          <HourEntryForm
            key={editing === 'new' ? 'new' : editing.id}
            operatorId={id}
            prior={editing === 'new' ? null : editing}
            hasOpening={hasOpening}
            today={today}
            onClose={(receipt) => {
              setEditing(null);
              entryConfirmed.set(receipt);
            }}
          />
        )}
      </Section>
    </div>
  );
}

function HourEntryForm({
  operatorId,
  prior,
  hasOpening,
  today,
  onClose,
}: {
  readonly operatorId: string;
  readonly prior: ResponseHourBankEntryJson | null;
  readonly hasOpening: boolean;
  readonly today: string;
  readonly onClose: (receipt?: string) => void;
}) {
  const [kind, setKind] = useState<HourBankEntryKind>(
    prior?.kind ?? (hasOpening ? 'Adjustment' : 'Opening'),
  );
  const [date, setDate] = useState(prior?.sourceDate.slice(0, 10) ?? '');
  const [amount, setAmount] = useState(prior ? formatDecimal(prior.signedHours) : '');
  const [identity, setIdentity] = useState(prior?.externalIdentity ?? '');
  const [cancel, setCancel] = useState(false);
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestHourBankEntryJson, ResponseHourBankEntryJson>(
    prior ? `hour-entry-revision:${prior.id}` : `hour-entry:${operatorId}`,
    async (body, key, options) =>
      prior
        ? (
            await postPeopleHourBankEntryIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
              options,
            )
          ).data
        : (await postPeopleHourBankEntry(body, { 'Idempotency-Key': key }, options)).data,
    (result) =>
      onClose(
        `${result.cancelled ? 'Cancelamento de ' : ''}${hourBankEntryKindLabels[result.kind]} de ${hours(result.signedHours, true)} em ${day(result.sourceDate)} confirmado pelo servidor · registro ${result.id.slice(0, 8)}`,
      ),
  );
  const wire = parseDecimalInput(amount, 4);
  const problem = cancel ? '' : hourEntryProblem(kind, wire);
  const valid =
    validDate(date) &&
    date <= audit.postedOn &&
    !problem &&
    (kind !== 'Opening' || identity.trim() !== '') &&
    auditValid(audit);
  const kinds: HourBankEntryKind[] =
    hasOpening && !prior ? ['Payment', 'Adjustment'] : ['Opening', 'Payment', 'Adjustment'];
  return (
    <form
      aria-label={prior ? 'Revisar lançamento de horas' : 'Registrar lançamento de horas'}
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked) return;
        void command.run({
          operatorId,
          kind,
          sourceDate: date,
          signedHours: cancel ? (prior?.signedHours ?? 0) : wire!,
          cancelled: cancel,
          externalIdentity: identity.trim(),
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior?.id ?? null,
        });
      }}
    >
      {prior ? (
        <p>
          {hourBankEntryKindLabels[prior.kind]} · {day(prior.sourceDate)}
          {prior.externalIdentity ? ` · ${prior.externalIdentity}` : ''}
        </p>
      ) : (
        <>
          <FormField label="Tipo">
            <NativeSelect
              value={kind}
              options={kinds.map((value) => ({ value, label: hourBankEntryKindLabels[value] }))}
              onChange={(event) => setKind(event.target.value as HourBankEntryKind)}
            />
          </FormField>
          <DateInput label="Data de origem" value={date} today={today} onChange={setDate} />
          <TextInput
            label={
              kind === 'Opening'
                ? 'Identificação do saldo inicial'
                : 'Identificação externa (opcional)'
            }
            value={identity}
            onChange={setIdentity}
          />
        </>
      )}
      {prior && prior.kind !== 'Opening' ? (
        <label className="flex items-center gap-inline-sm">
          <input
            type="checkbox"
            checked={cancel}
            onChange={(event) => setCancel(event.target.checked)}
          />
          Cancelar este lançamento
        </label>
      ) : null}
      {!cancel ? (
        <DecimalField
          label="Horas (com sinal)"
          value={amount}
          onChange={setAmount}
          digits={4}
          helper={kind === 'Payment' ? 'Ex.: -8 para 8 horas pagas.' : 'Ex.: 2,5 ou -1,25.'}
        />
      ) : null}
      {problem && amount ? <Notice kind="warning" title={problem} /> : null}
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div className="flex flex-wrap gap-inline-md">
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          {cancel ? 'Cancelar lançamento' : prior ? 'Salvar revisão' : 'Registrar lançamento'}
        </Button>
        <Button variant="text" onClick={() => onClose()}>
          Fechar
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}
