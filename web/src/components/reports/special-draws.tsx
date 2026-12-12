'use client';

import { useState } from 'react';
import {
  postPeopleSpecialDraw,
  postPeopleSpecialDrawAllocation,
  postPeopleSpecialDrawAllocationIdRevision,
  postPeopleSpecialDrawIdRevision,
  toIfMatch,
  type RequestSpecialDrawAllocationJson,
  type RequestSpecialDrawJson,
  type ResponseSpecialDrawAllocationJson,
  type ResponseSpecialDrawJson,
} from '@loto/api';
import { useGetPeopleSpecialDraw, useGetPeopleSpecialDrawAllocation } from '@loto/api/queries';
import { formatDecimal } from '@loto/core';
import { ScreenHeader } from '@/components/shell/screen-header';
import { cn } from '@/lib/cn';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { FormField, formMeasure } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { useFinancialCommand } from '@/components/operations/operation-feedback';
import {
  DateInput,
  day,
  Loading,
  ManagementOnly,
  ReadFailure,
  StaleFailure,
  ScrollTable,
  Section,
  SourceLink,
  Td,
  Th,
  useBase,
  validDate,
  moneyOf,
  signedMoneyOf,
} from './report-kit';
import {
  AuditFields,
  auditValid,
  DecimalField,
  emptyAudit,
  heads,
  parseDecimalInput,
  receiptText,
  TextInput,
  useConfirmedReceipt,
  type AuditDraft,
} from './people-kit';

export function SpecialDraws({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <SpecialDrawsContent today={today} />
    </ManagementOnly>
  );
}

/** The official fee an allocation distributes, as published (revision and value). */
export interface AllocationSource {
  readonly sessionId: string;
  readonly sessionFieldEffectId: string;
  readonly sourceRevision: number;
  readonly sourceDate: string;
  readonly sourceValue: number;
}
export type AllocationEdit =
  | { mode: 'revise'; prior: ResponseSpecialDrawAllocationJson }
  | { mode: 'from-source'; source: AllocationSource };

function SpecialDrawsContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const draws = useGetPeopleSpecialDraw({ request: { client } });
  const allocations = useGetPeopleSpecialDrawAllocation({ request: { client } });
  const drawHeads = heads(draws.data?.data ?? []);
  const allocationHeads = heads(allocations.data?.data ?? []);
  const [drawEdit, setDrawEdit] = useState<ResponseSpecialDrawJson | 'new' | null>(null);
  const drawConfirmed = useConfirmedReceipt();
  const [allocationEdit, setAllocationEdit] = useState<AllocationEdit | null>(null);
  const allocationConfirmed = useConfirmedReceipt();
  const drawName = new Map<string, string>();
  for (const row of draws.data?.data ?? []) drawName.set(row.id, row.name);
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={`${drawHeads.length} sorteio(s) · ${allocationHeads.length} distribuição(ões) atuais · histórico preservado`}
      />
      <p>
        Sorteios especiais distribuem a Tarifa Especial oficial de cada sessão entre os sorteios.
        Registros nunca são apagados: revisões e cancelamentos ficam no histórico.
      </p>
      <Section id="draws" title="Sorteios">
        <StaleFailure read={draws} />
        {draws.isError && !draws.data ? (
          <ReadFailure
            title="Não foi possível carregar os sorteios."
            error={draws.error}
            retry={() => void draws.refetch()}
          />
        ) : !draws.data ? (
          <Loading label="Carregando sorteios…" />
        ) : drawHeads.length === 0 ? (
          <p>Nenhum sorteio especial cadastrado.</p>
        ) : (
          <ScrollTable caption="Sorteios especiais">
            <thead>
              <tr>
                <Th>Nome</Th>
                <Th>Modalidade · concurso</Th>
                <Th>Período</Th>
                <Th end>Prêmio</Th>
                <Th>Situação</Th>
                <Th action>Ações</Th>
              </tr>
            </thead>
            <tbody>
              {drawHeads.map((row) => (
                <tr key={row.id} data-testid={`draw-${row.id}`}>
                  <Td>{row.name}</Td>
                  <Td>
                    {row.modality} · {row.contest}
                  </Td>
                  <Td>
                    {day(row.periodFrom)} a {day(row.periodTo)}
                  </Td>
                  <Td end>{moneyOf(row, 'prize')}</Td>
                  <Td>{row.enabled ? 'Ativo' : 'Encerrado'}</Td>
                  <Td action>
                    {row.enabled ? (
                      <Button variant="text" onClick={() => setDrawEdit(row)}>
                        Revisar ou encerrar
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
        {drawConfirmed.notice}
        {drawEdit === null ? (
          <div>
            <Button variant="secondary" onClick={() => setDrawEdit('new')}>
              Cadastrar sorteio
            </Button>
          </div>
        ) : (
          <DrawForm
            key={drawEdit === 'new' ? 'new' : drawEdit.id}
            prior={drawEdit === 'new' ? null : drawEdit}
            today={today}
            onClose={(receipt) => {
              setDrawEdit(null);
              drawConfirmed.set(receipt);
            }}
          />
        )}
      </Section>
      <Section id="allocations" title="Distribuição da Tarifa Especial">
        <Notice kind="info" title="A primeira distribuição de uma tarifa">
          <p>
            As Tarifas Especiais oficiais de cada sessão aparecem no demonstrativo do funcionário
            responsável pela sessão, que permite a primeira distribuição. Aqui ficam as
            distribuições já registradas e as novas distribuições da mesma tarifa.
          </p>
        </Notice>
        <StaleFailure read={allocations} />
        {allocations.isError && !allocations.data ? (
          <ReadFailure
            title="Não foi possível carregar as distribuições."
            error={allocations.error}
            retry={() => void allocations.refetch()}
          />
        ) : !allocations.data ? (
          <Loading label="Carregando distribuições…" />
        ) : allocationHeads.length === 0 ? (
          <p>Nenhuma distribuição registrada.</p>
        ) : (
          <ScrollTable caption="Distribuições">
            <thead>
              <tr>
                <Th>Data</Th>
                <Th>Sorteio</Th>
                <Th end>Tarifa da sessão</Th>
                <Th end>Distribuído</Th>
                <Th>Sessão</Th>
                <Th action>Ações</Th>
              </tr>
            </thead>
            <tbody>
              {allocationHeads.map((row) => (
                <tr key={row.id} data-testid={`allocation-${row.id}`}>
                  <Td>{day(row.sourceDate)}</Td>
                  <Td>{drawName.get(row.drawId) ?? 'Sorteio fora das opções atuais'}</Td>
                  <Td end>
                    {moneyOf(row, 'sourceValue')} · revisão {row.sourceRevision}
                  </Td>
                  <Td end>{row.cancelled ? 'Cancelada' : signedMoneyOf(row, 'amount')}</Td>
                  <Td>
                    <SourceLink href={`${base}/gestao/conferencia/${row.sessionId}`}>
                      Ver sessão
                    </SourceLink>
                  </Td>
                  <Td action>
                    <div className="flex flex-col gap-stack-xs">
                      {row.cancelled ? null : (
                        <Button
                          variant="text"
                          onClick={() => setAllocationEdit({ mode: 'revise', prior: row })}
                        >
                          Corrigir ou cancelar
                        </Button>
                      )}
                      <Button
                        variant="text"
                        onClick={() => setAllocationEdit({ mode: 'from-source', source: row })}
                      >
                        Distribuir tarifa
                      </Button>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
        )}
        {allocationConfirmed.notice}
        {allocationEdit ? (
          <AllocationForm
            key={`${allocationEdit.mode}:${allocationEdit.mode === 'revise' ? allocationEdit.prior.id : allocationEdit.source.sessionFieldEffectId}`}
            edit={allocationEdit}
            draws={drawHeads.filter((row) => row.enabled)}
            today={today}
            onClose={(receipt) => {
              setAllocationEdit(null);
              allocationConfirmed.set(receipt);
            }}
          />
        ) : null}
      </Section>
    </div>
  );
}

function DrawForm({
  prior,
  today,
  onClose,
}: {
  readonly prior: ResponseSpecialDrawJson | null;
  readonly today: string;
  readonly onClose: (receipt?: string) => void;
}) {
  const [name, setName] = useState(prior?.name ?? '');
  const [modality, setModality] = useState(prior?.modality ?? '');
  const [contest, setContest] = useState(prior?.contest ?? '');
  const [from, setFrom] = useState(prior?.periodFrom.slice(0, 10) ?? '');
  const [to, setTo] = useState(prior?.periodTo.slice(0, 10) ?? '');
  const [prize, setPrize] = useState(prior ? formatDecimal(prior.prize) : '');
  const [retire, setRetire] = useState(false);
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<RequestSpecialDrawJson, ResponseSpecialDrawJson>(
    prior ? `special-draw-revision:${prior.id}` : 'special-draw',
    async (body, key, options) =>
      prior
        ? (
            await postPeopleSpecialDrawIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
              options,
            )
          ).data
        : (await postPeopleSpecialDraw(body, { 'Idempotency-Key': key }, options)).data,
    (result) => onClose(receiptText('Sorteio', result)),
  );
  const wire = parseDecimalInput(prize, 2);
  const valid =
    name.trim() !== '' &&
    modality.trim() !== '' &&
    contest.trim() !== '' &&
    validDate(from) &&
    validDate(to) &&
    from <= to &&
    wire !== null &&
    Number(wire) >= 0 &&
    auditValid(audit);
  return (
    <form
      aria-label={prior ? 'Revisar sorteio' : 'Cadastrar sorteio'}
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked) return;
        void command.run({
          name: name.trim(),
          modality: modality.trim(),
          contest: contest.trim(),
          periodFrom: from,
          periodTo: to,
          prize: wire!,
          enabled: !retire,
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior?.id ?? null,
        });
      }}
    >
      <TextInput label="Nome" value={name} onChange={setName} />
      <TextInput label="Modalidade" value={modality} onChange={setModality} />
      <TextInput label="Concurso" value={contest} onChange={setContest} />
      <DateInput label="Período de" value={from} today={today} onChange={setFrom} />
      <DateInput label="Período até" value={to} today={today} onChange={setTo} />
      <DecimalField label="Prêmio (R$)" value={prize} onChange={setPrize} digits={2} />
      {prior ? (
        <label className="flex items-center gap-inline-sm">
          <input
            type="checkbox"
            checked={retire}
            onChange={(event) => setRetire(event.target.checked)}
          />
          Encerrar este sorteio (os dados acima precisam ficar iguais)
        </label>
      ) : null}
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div className="flex flex-wrap gap-inline-md">
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          {retire ? 'Encerrar sorteio' : prior ? 'Salvar sorteio' : 'Cadastrar sorteio'}
        </Button>
        <Button variant="text" onClick={() => onClose()}>
          Fechar
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}

export function AllocationForm({
  edit,
  draws,
  today,
  onClose,
}: {
  readonly edit: AllocationEdit;
  readonly draws: readonly ResponseSpecialDrawJson[];
  readonly today: string;
  readonly onClose: (receipt?: string) => void;
}) {
  const prior = edit.mode === 'revise' ? edit.prior : null;
  const source = edit.mode === 'revise' ? edit.prior : edit.source;
  const [drawId, setDrawId] = useState(prior?.drawId ?? '');
  const [amount, setAmount] = useState(prior ? formatDecimal(prior.amount) : '');
  const [cancel, setCancel] = useState(false);
  const [audit, setAudit] = useState<AuditDraft>(emptyAudit(today));
  const command = useFinancialCommand<
    RequestSpecialDrawAllocationJson,
    ResponseSpecialDrawAllocationJson
  >(
    prior ? `allocation-revision:${prior.id}` : `allocation:${source.sessionFieldEffectId}`,
    async (body, key, options) =>
      prior
        ? (
            await postPeopleSpecialDrawAllocationIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
              options,
            )
          ).data
        : (await postPeopleSpecialDrawAllocation(body, { 'Idempotency-Key': key }, options)).data,
    (result) => onClose(receiptText('Distribuição', result, 'confirmada')),
  );
  const wire = parseDecimalInput(amount, 2);
  const valid =
    (prior || drawId) && (cancel || (wire !== null && Number(wire) > 0)) && auditValid(audit);
  return (
    <form
      aria-label={prior ? 'Corrigir distribuição' : 'Distribuir tarifa'}
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked) return;
        void command.run({
          drawId: prior?.drawId ?? drawId,
          sessionId: source.sessionId,
          sessionFieldEffectId: source.sessionFieldEffectId,
          sourceRevision: source.sourceRevision,
          sourceDate: source.sourceDate.slice(0, 10),
          amount: cancel ? (prior?.amount ?? 0) : wire!,
          cancelled: cancel,
          postedOn: audit.postedOn,
          reason: audit.reason.trim(),
          evidence: audit.evidence.trim(),
          previousId: prior?.id ?? null,
        });
      }}
    >
      <p>
        Tarifa da sessão de {day(source.sourceDate)}: {moneyOf(source, 'sourceValue')} (revisão{' '}
        {source.sourceRevision}). A soma das distribuições não pode passar desse valor.
      </p>
      {prior ? null : (
        <FormField label="Sorteio">
          <NativeSelect
            value={drawId}
            options={[
              { value: '', label: draws.length ? 'Escolha o sorteio' : 'Nenhum sorteio ativo' },
              ...draws.map((row) => ({ value: row.id, label: `${row.name} · ${row.contest}` })),
            ]}
            onChange={(event) => setDrawId(event.target.value)}
          />
        </FormField>
      )}
      {prior ? (
        <label className="flex items-center gap-inline-sm">
          <input
            type="checkbox"
            checked={cancel}
            onChange={(event) => setCancel(event.target.checked)}
          />
          Cancelar esta distribuição
        </label>
      ) : null}
      {!cancel ? (
        <DecimalField
          label="Valor distribuído (R$)"
          value={amount}
          onChange={setAmount}
          digits={2}
        />
      ) : null}
      <AuditFields value={audit} onChange={setAudit} today={today} />
      <div className="flex flex-wrap gap-inline-md">
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          {cancel ? 'Cancelar distribuição' : prior ? 'Corrigir distribuição' : 'Distribuir tarifa'}
        </Button>
        <Button variant="text" onClick={() => onClose()}>
          Fechar
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}
