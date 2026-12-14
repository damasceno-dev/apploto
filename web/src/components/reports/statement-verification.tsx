'use client';

import { forwardRef, useMemo, useRef, useState, type InputHTMLAttributes } from 'react';
import {
  isApiError,
  postBankStatementAccountBinding,
  postBankStatementConfirm,
  postBankStatementImport,
  postBankStatementPropose,
  type RequestBankMatchConfirmJson,
  type RequestBankStatementAccountBindingJson,
  type RequestBankStatementImportJson,
  type RequestBankMatchProposeJson,
  type ResponseBankMatchConfirmationJson,
  type ResponseBankMatchProposalJson,
  type ResponseBankMatchProposalsJson,
  type ResponseBankStatementAccountBindingJson,
  type ResponseBankStatementJson,
} from '@loto/api';
import {
  useGetAccount,
  useGetBankReceiptReceiptId,
  useGetBankStatementAccountBinding,
  useGetBankStatementId,
} from '@loto/api/queries';
import { bankReceiptSourceKindLabels, bankReceiptStatusLabels } from '@loto/core';
import { ScreenHeader } from '@/components/shell/screen-header';
import { cn } from '@/lib/cn';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { FormField, useField, formMeasure } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { useFinancialCommand } from '@/components/operations/operation-feedback';
import {
  DateInput,
  day,
  isUuid,
  Loading,
  ManagementOnly,
  ReadFailure,
  StaleFailure,
  ScrollTable,
  Section,
  SourceLink,
  Td,
  Th,
  useAddressState,
  useBase,
  validDate,
  moneyOf,
  signedMoneyOf,
} from './report-kit';

/** The server's OFX limit (2 MiB). Larger files are refused here, before any upload. */
export const maxStatementBytes = 2 * 1024 * 1024;

/** A native file picker wired to its FormField label, helper and error. */
const FileInput = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>>(
  function FileInput(props, ref) {
    const field = useField();
    return (
      <input
        {...props}
        ref={ref}
        type="file"
        id={field?.id}
        aria-describedby={field?.describedBy}
        aria-invalid={field?.invalid || undefined}
        className="type-body"
      />
    );
  },
);

/** Base64 of the file's bytes, without the data-URL prefix. */
export async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/**
 * One statement line ↔ one receipt. A receipt chosen for one line cannot be chosen for another;
 * the server would refuse the whole confirmation.
 */
export function selectionItems(
  proposals: readonly ResponseBankMatchProposalJson[],
  chosen: Readonly<Record<string, string>>,
) {
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const items = Object.values(chosen)
    .map((id) => byId.get(id))
    .filter((proposal): proposal is ResponseBankMatchProposalJson => !!proposal);
  const receipts = new Set(items.map((item) => item.receiptId));
  return { items, valid: items.length > 0 && receipts.size === items.length };
}

export function StatementVerification({ today }: { readonly today: string }) {
  return (
    <ManagementOnly>
      <StatementContent today={today} />
    </ManagementOnly>
  );
}

function StatementContent({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const [applied, apply] = useAddressState({ conta: '', extrato: '' });
  const accounts = useGetAccount({ request: { client } });
  const banks = (accounts.data?.data.accounts ?? []).filter((row) => row.type === 'BankAccount');
  const accountId = isUuid(applied.conta) ? applied.conta : '';
  const options = [
    { value: '', label: 'Escolha a conta bancária' },
    ...banks.map((row) => ({ value: row.id, label: row.name })),
  ];
  if (accountId && !banks.some((row) => row.id === accountId) && accounts.data)
    options.push({ value: accountId, label: 'Conta fora das opções atuais' });
  const selected = banks.find((row) => row.id === accountId);
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          accountId
            ? `${selected?.name ?? 'Conta fora das opções atuais'} · extrato OFX importado não cria movimentações`
            : 'Escolha a conta bancária · extrato OFX importado não cria movimentações'
        }
      />
      <p>
        Importar o extrato não cria movimentações. A conferência só confirma comprovantes que já
        existem, um comprovante para cada linha.
      </p>
      <StaleFailure read={accounts} />
      {accounts.isError && !accounts.data ? (
        <ReadFailure
          title="Não foi possível carregar as contas."
          error={accounts.error}
          retry={() => void accounts.refetch()}
        />
      ) : (
        <FormField label="Conta bancária">
          <NativeSelect
            value={accountId}
            options={options}
            onChange={(event) => apply({ conta: event.target.value, extrato: '' })}
          />
        </FormField>
      )}
      {accounts.data && banks.length === 0 ? (
        <Notice kind="neutral" title="Nenhuma conta bancária ativa nesta filial." />
      ) : null}
      {accountId ? (
        <BankAccountStatement
          key={accountId}
          accountId={accountId}
          importId={isUuid(applied.extrato) ? applied.extrato : ''}
          onImport={(id) => apply({ extrato: id })}
          today={today}
        />
      ) : null}
    </div>
  );
}

function BankAccountStatement({
  accountId,
  importId,
  onImport,
  today,
}: {
  readonly accountId: string;
  readonly importId: string;
  readonly onImport: (id: string) => void;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const bindings = useGetBankStatementAccountBinding(
    { BankAccountId: accountId },
    { request: { client } },
  );
  const list: readonly ResponseBankStatementAccountBindingJson[] = bindings.data?.data ?? [];
  const [bindingId, setBindingId] = useState('');
  const binding =
    list.find((row) => row.id === bindingId) ?? (list.length === 1 ? list[0] : undefined);
  return (
    <>
      <Section id="binding" title="Identificação do extrato">
        <StaleFailure read={bindings} />
        {bindings.isError && !bindings.data ? (
          <ReadFailure
            title="Não foi possível consultar a identificação desta conta."
            error={bindings.error}
            retry={() => void bindings.refetch()}
          />
        ) : !bindings.data ? (
          <Loading label="Consultando identificação…" />
        ) : (
          <>
            {list.length === 0 ? (
              <p>
                Esta conta ainda não tem identificação de extrato. Informe o código do banco e o
                número da conta exatamente como aparecem no arquivo OFX (BANKID e ACCTID).
              </p>
            ) : list.length === 1 ? (
              <p data-testid="binding">
                Banco {list[0]!.bankIdentity} · conta {list[0]!.accountIdentity} ·{' '}
                {list[0]!.currency}
              </p>
            ) : (
              <FormField label="Identificação usada na importação">
                <NativeSelect
                  value={binding?.id ?? ''}
                  options={[
                    { value: '', label: 'Escolha a identificação' },
                    ...list.map((row) => ({
                      value: row.id,
                      label: `Banco ${row.bankIdentity} · conta ${row.accountIdentity}`,
                    })),
                  ]}
                  onChange={(event) => setBindingId(event.target.value)}
                />
              </FormField>
            )}
            <BindingForm accountId={accountId} first={list.length === 0} />
          </>
        )}
      </Section>
      {binding ? (
        <ImportForm accountId={accountId} binding={binding} onImported={onImport} />
      ) : null}
      {importId ? (
        <StatementReview
          key={importId}
          importId={importId}
          accountId={accountId}
          bindingIds={bindings.data ? list.map((row) => row.id) : null}
          bindingsFailed={bindings.isError}
          retryBindings={() => void bindings.refetch()}
          today={today}
        />
      ) : null}
    </>
  );
}

function BindingForm({
  accountId,
  first,
}: {
  readonly accountId: string;
  readonly first: boolean;
}) {
  const [open, setOpen] = useState(first);
  const [bank, setBank] = useState('');
  const [account, setAccount] = useState('');
  const command = useFinancialCommand<
    RequestBankStatementAccountBindingJson,
    ResponseBankStatementAccountBindingJson
  >(
    `statement-binding:${accountId}`,
    async (body, key, options) =>
      (await postBankStatementAccountBinding(body, { 'Idempotency-Key': key }, options)).data,
  );
  if (!open)
    return (
      <Button variant="text" onClick={() => setOpen(true)}>
        Adicionar outra identificação
      </Button>
    );
  const valid = bank.trim() !== '' && account.trim() !== '';
  return (
    <form
      aria-label="Identificação do extrato"
      className={cn('flex flex-col gap-stack-md', formMeasure)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || command.blocked) return;
        if (command.receipt && !command.newIntent()) return;
        void command.run({
          bankAccountId: accountId,
          bankIdentity: bank.trim(),
          accountIdentity: account.trim(),
        });
      }}
    >
      <FormField label="Código do banco no arquivo (BANKID)">
        <Input value={bank} maxLength={64} onChange={(event) => setBank(event.target.value)} />
      </FormField>
      <FormField label="Conta no arquivo (ACCTID)">
        <Input
          value={account}
          maxLength={64}
          onChange={(event) => setAccount(event.target.value)}
        />
      </FormField>
      <div>
        <Button type="submit" variant="primary" disabled={!valid} loading={command.inFlight}>
          Salvar identificação
        </Button>
      </div>
      {command.feedback}
    </form>
  );
}

function ImportForm({
  accountId,
  binding,
  onImported,
}: {
  readonly accountId: string;
  readonly binding: ResponseBankStatementAccountBindingJson;
  readonly onImported: (id: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState('');
  const [duplicate, setDuplicate] = useState(false);
  const command = useFinancialCommand<RequestBankStatementImportJson, ResponseBankStatementJson>(
    `statement-import:${accountId}`,
    async (body, key, options) =>
      (await postBankStatementImport(body, { 'Idempotency-Key': key }, options)).data,
    (result) => {
      setDuplicate(result.duplicateImport);
      onImported(result.id);
    },
  );
  return (
    <Section id="import" title="Importar extrato OFX">
      <form
        aria-label="Importar extrato OFX"
        className={cn('flex flex-col gap-stack-md', formMeasure)}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!file || command.blocked) return;
          if (file.size > maxStatementBytes) {
            setProblem('O arquivo tem mais de 2 MB. Exporte um período menor.');
            return;
          }
          if (command.receipt && !command.newIntent()) return;
          setDuplicate(false);
          await command.run({
            accountBindingId: binding.id,
            bankAccountId: accountId,
            bankIdentity: binding.bankIdentity,
            accountIdentity: binding.accountIdentity,
            contentBase64: await fileToBase64(file),
          });
        }}
      >
        <FormField
          label="Arquivo OFX"
          helper="Até 2 MB e 5.000 lançamentos, em reais. O banco e a conta do arquivo precisam coincidir com a identificação."
          error={problem || undefined}
        >
          <FileInput
            ref={input}
            accept=".ofx,.OFX,application/x-ofx"
            onChange={(event) => {
              const next = event.target.files?.[0] ?? null;
              setFile(next);
              setProblem(
                next && next.size > maxStatementBytes
                  ? 'O arquivo tem mais de 2 MB. Exporte um período menor.'
                  : '',
              );
            }}
          />
        </FormField>
        <div>
          <Button
            type="submit"
            variant="primary"
            disabled={!file || !!problem}
            loading={command.inFlight}
          >
            Importar extrato
          </Button>
        </div>
        {command.feedback}
        {duplicate ? (
          <Notice
            kind="info"
            title="Este arquivo já tinha sido importado. Mostrando a importação existente."
          />
        ) : null}
      </form>
    </Section>
  );
}

/**
 * The import belongs to the selected bank account and, when it records one, to a binding of that
 * account. Anything else (for example a deep link that pairs another bank's import) is shown as a
 * mismatch: no candidates and no commands.
 */
export function importMatchesAccount(
  statement: Pick<ResponseBankStatementJson, 'bankAccountId' | 'accountBindingId'>,
  accountId: string,
  bindingIds: readonly string[],
): boolean {
  return (
    statement.bankAccountId === accountId &&
    (!statement.accountBindingId || bindingIds.includes(statement.accountBindingId))
  );
}

function StatementReview({
  importId,
  accountId,
  bindingIds,
  bindingsFailed,
  retryBindings,
  today,
}: {
  readonly importId: string;
  readonly accountId: string;
  readonly bindingIds: readonly string[] | null;
  readonly bindingsFailed: boolean;
  readonly retryBindings: () => void;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const { writesPaused } = useSession();
  const read = useGetBankStatementId(importId, { request: { client } });
  const statement = read.data?.data;
  const [proposals, setProposals] = useState<ResponseBankMatchProposalsJson | null>(null);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [postedOn, setPostedOn] = useState(today);
  const [conflict, setConflict] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const propose = useFinancialCommand<RequestBankMatchProposeJson, ResponseBankMatchProposalsJson>(
    `statement-propose:${importId}`,
    async (body, key, options) =>
      (await postBankStatementPropose(body, { 'Idempotency-Key': key }, options)).data,
    (result) => {
      setProposals(result);
      setChosen({});
      setConflict(false);
      setReviewing(false);
    },
  );
  const confirm = useFinancialCommand<
    RequestBankMatchConfirmJson,
    ResponseBankMatchConfirmationJson
  >(
    `statement-confirm:${importId}`,
    async (body, key, options) => {
      try {
        return (await postBankStatementConfirm(body, { 'Idempotency-Key': key }, options)).data;
      } catch (error) {
        // A definite refusal of this exact selection is final: it stays readable, and confirming
        // again requires an explicit new proposal.
        if (isApiError(error) && (error.status === 409 || error.status === 422)) {
          setConflict(true);
          setReviewing(false);
        }
        throw error;
      }
    },
    () => {
      setConflict(false);
      setReviewing(false);
      void read.refetch();
    },
  );
  const byLine = useMemo(() => {
    const map = new Map<string, ResponseBankMatchProposalJson[]>();
    for (const proposal of proposals?.proposals ?? [])
      map.set(proposal.lineId, [...(map.get(proposal.lineId) ?? []), proposal]);
    return map;
  }, [proposals]);
  const selection = selectionItems(proposals?.proposals ?? [], chosen);
  const takenReceipts = new Map<string, string>();
  for (const [lineId, proposalId] of Object.entries(chosen)) {
    const proposal = proposals?.proposals.find((row) => row.id === proposalId);
    if (proposal) takenReceipts.set(proposal.receiptId, lineId);
  }
  const latestLine = selection.items
    .map(
      (item) =>
        statement?.lines.find((line) => line.id === item.lineId)?.postedOn.slice(0, 10) ?? '',
    )
    .sort()
    .at(-1);
  // Confirmation relies on the import and the account bindings as last read: a failed refresh of
  // either leaves the selection readable but not confirmable until both read again.
  const readsFailed = read.isError || bindingsFailed;
  const dateProblem = !validDate(postedOn)
    ? 'Informe a data do lançamento.'
    : postedOn > today
      ? 'A data não pode ser futura.'
      : latestLine && postedOn < latestLine
        ? `A data não pode ser anterior a ${day(latestLine)}, a linha mais recente escolhida.`
        : '';
  if (read.isError && !statement)
    return (
      <ReadFailure
        title="Não foi possível carregar o extrato importado."
        error={read.error}
        retry={() => void read.refetch()}
      />
    );
  if (!statement) return <Loading label="Carregando extrato importado…" />;
  if (!bindingIds) return <Loading label="Conferindo a conta do extrato…" />;
  if (!importMatchesAccount(statement, accountId, bindingIds))
    return (
      <Notice
        kind="warning"
        title="Este extrato foi importado para outra conta bancária ou identificação."
      >
        <p>
          Escolha a conta do extrato ou importe o arquivo desta conta. Nada pode ser conferido
          daqui.
        </p>
      </Notice>
    );
  const pending = statement.lines.filter((line) => !line.matched);
  return (
    <Section id="statement" title="Linhas do extrato">
      <p className="type-helper text-text-secondary" data-testid="statement-summary">
        {statement.lines.length} linhas · {statement.lines.length - pending.length} já conferidas ·{' '}
        {pending.filter((line) => line.ambiguousIdentity).length} sem identificador (FITID)
      </p>
      <div className="flex flex-wrap gap-inline-md">
        <Button
          variant={proposals ? 'secondary' : 'primary'}
          disabled={writesPaused || pending.length === 0}
          loading={propose.inFlight}
          onClick={() => {
            if (propose.receipt && !propose.newIntent()) return;
            void propose.run({ importId });
          }}
        >
          {proposals ? 'Buscar correspondências novamente' : 'Buscar correspondências'}
        </Button>
        <Button variant="text" disabled={read.isFetching} onClick={() => void read.refetch()}>
          Atualizar extrato
        </Button>
      </div>
      {propose.feedback}
      {readsFailed ? (
        <ReadFailure
          title="Não foi possível atualizar o extrato ou a identificação da conta. Nada pode ser conferido até uma nova leitura."
          error={read.error ?? undefined}
          retry={() => {
            void read.refetch();
            retryBindings();
          }}
        />
      ) : null}
      {conflict ? (
        <Notice
          kind="warning"
          title="Nenhuma linha foi conferida. Um comprovante ou linha mudou desde a busca."
        >
          <p>
            A seleção abaixo foi mantida apenas para leitura. Busque as correspondências novamente e
            escolha de novo.
          </p>
        </Notice>
      ) : null}
      <ScrollTable caption="Linhas do extrato importado">
        <thead>
          <tr>
            <Th>Data</Th>
            <Th end>Valor</Th>
            <Th>Descrição</Th>
            <Th>Situação</Th>
            <Th>Comprovante</Th>
          </tr>
        </thead>
        <tbody>
          {statement.lines.map((line) => {
            const candidates = byLine.get(line.id) ?? [];
            const name = `line-${line.id}`;
            return (
              <tr key={line.id} data-testid={`statement-line-${line.id}`}>
                <Td>{day(line.postedOn)}</Td>
                <Td end>{signedMoneyOf(line, 'amount')}</Td>
                <Td>{[line.name, line.memo].filter(Boolean).join(' · ') || 'Sem descrição'}</Td>
                <Td>
                  {line.matched
                    ? 'Conferida'
                    : line.ambiguousIdentity
                      ? 'Sem identificador — confira manualmente'
                      : !proposals
                        ? 'Pendente'
                        : candidates.length === 0
                          ? 'Nenhum comprovante compatível'
                          : `${candidates.length} comprovante(s) compatível(is)`}
                </Td>
                <Td>
                  {line.matched || candidates.length === 0 ? (
                    '—'
                  ) : (
                    <fieldset disabled={conflict || confirm.inFlight}>
                      <legend className="sr-only">
                        Comprovante para a linha de {day(line.postedOn)},{' '}
                        {signedMoneyOf(line, 'amount')}
                      </legend>
                      <label className="flex items-center gap-inline-sm">
                        <input
                          type="radio"
                          name={name}
                          checked={!chosen[line.id]}
                          onChange={() => {
                            const next = { ...chosen };
                            delete next[line.id];
                            setChosen(next);
                            setReviewing(false);
                          }}
                        />
                        Não conferir agora
                      </label>
                      {candidates.map((candidate) => {
                        const owner = takenReceipts.get(candidate.receiptId);
                        const taken = owner !== undefined && owner !== line.id;
                        return (
                          <label key={candidate.id} className="flex items-start gap-inline-sm">
                            <input
                              type="radio"
                              name={name}
                              disabled={taken}
                              checked={chosen[line.id] === candidate.id}
                              onChange={() => {
                                setChosen({ ...chosen, [line.id]: candidate.id });
                                setReviewing(false);
                              }}
                            />
                            <span>
                              <ReceiptCandidate receiptId={candidate.receiptId} />
                              {taken ? ' · já escolhido para outra linha' : ''}
                            </span>
                          </label>
                        );
                      })}
                    </fieldset>
                  )}
                </Td>
              </tr>
            );
          })}
        </tbody>
      </ScrollTable>
      {proposals ? (
        <div className="flex flex-col gap-stack-md">
          <DateInput
            label="Data do lançamento da conferência"
            value={postedOn}
            today={today}
            onChange={(value) => {
              setPostedOn(value);
              setReviewing(false);
            }}
          />
          {dateProblem && selection.items.length ? (
            <Notice kind="warning" title={dateProblem} />
          ) : null}
          {!reviewing ? (
            <div>
              <Button
                variant="primary"
                disabled={
                  !selection.valid || !!dateProblem || conflict || readsFailed || confirm.blocked
                }
                onClick={() => setReviewing(true)}
              >
                Revisar {selection.items.length} conferência(s)
              </Button>
            </div>
          ) : (
            <Notice kind="info" title={`Confirmar ${selection.items.length} conferência(s)?`}>
              <ul>
                {selection.items.map((item) => {
                  const line = statement.lines.find((row) => row.id === item.lineId);
                  return (
                    <li key={item.id}>
                      Linha de {day(line?.postedOn)} · {signedMoneyOf(item, 'amount')} ↔ comprovante{' '}
                      <SourceLink href={`${base}/liquidacoes/comprovantes/${item.receiptId}`}>
                        abrir
                      </SourceLink>
                    </li>
                  );
                })}
              </ul>
              <p>
                Data do lançamento: {day(postedOn)}. Se algum comprovante ou linha tiver mudado,
                nenhuma conferência será registrada.
              </p>
              <div className="flex flex-wrap gap-inline-md">
                <Button
                  variant="primary"
                  loading={confirm.inFlight}
                  disabled={conflict || readsFailed || (confirm.blocked && !confirm.inFlight)}
                  onClick={() => {
                    if (conflict || readsFailed) return;
                    if (confirm.receipt && !confirm.newIntent()) return;
                    void confirm.run({
                      postedOn,
                      items: selection.items.map((item) => ({
                        proposalId: item.id,
                        lineId: item.lineId,
                        lineVersion: item.lineVersion,
                        receiptId: item.receiptId,
                        receiptVersion: item.receiptVersion,
                        amount: item.amount,
                        expectationFingerprint: item.expectationFingerprint,
                      })),
                    });
                  }}
                >
                  Confirmar conferência
                </Button>
                <Button variant="text" onClick={() => setReviewing(false)}>
                  Voltar
                </Button>
              </div>
            </Notice>
          )}
          {confirm.feedback}
          {confirm.receipt ? (
            <p role="status">{confirm.receipt.matchIds.length} conferência(s) registrada(s).</p>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}

function ReceiptCandidate({ receiptId }: { readonly receiptId: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const read = useGetBankReceiptReceiptId(receiptId, { request: { client } });
  const receipt = read.data?.data;
  if (read.isError && !receipt)
    return (
      <span>
        Comprovante indisponível ({read.error.errorMessages.join(' ') || 'falha na leitura'})
      </span>
    );
  if (!receipt) return <span>Carregando comprovante…</span>;
  return (
    <span>
      {bankReceiptSourceKindLabels[receipt.sourceKind]} · esperado{' '}
      {moneyOf(receipt, 'expectedAmount')} · ocorrido em {day(receipt.occurredOn)} ·{' '}
      {bankReceiptStatusLabels[receipt.status]}
      {receipt.description ? ` · ${receipt.description}` : ''} ·{' '}
      <SourceLink href={`${base}/liquidacoes/comprovantes/${receipt.id}`}>
        Abrir comprovante
      </SourceLink>
    </span>
  );
}
