'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  postCardProvider,
  postCardSettlement,
  postBankMovement,
  postChequeCustody,
  postChequeDeposit,
  type RequestCardProviderJson,
  type RequestCardSettlementJson,
  type RequestBankMovementJson,
  type ResponseCardProviderJson,
  type ResponseCardSettlementJson,
  type ResponseBankMovementJson,
  type ResponseChequeOperationJson,
  type BankMovementKind,
  type SettlementInstrument,
} from '@loto/api';
import { useGetCardProvider, useGetTransactionType, useGetOperator } from '@loto/api/queries';
import {
  settlementInstrumentLabels,
  financialClassLabels,
  bankMovementKindLabels,
  formatBrlWire,
} from '@loto/core';
import { useSession } from '@/client/session/session-provider';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { OperationLink as ButtonLink } from './operational-navigation';
import { cn } from '@/lib/cn';
import { formMeasure } from '@/components/ui/form-field';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Notice } from '@/components/ui/notice';
import { ChoiceField, TextField, PostingDates, enteredAmount, emptyAmount } from './command-fields';
import { MoneyExpression } from './money-expression';
import { useOperationalAccounts } from './use-operational-accounts';
import { useFinancialCommand } from './operation-feedback';
import { ClaimPicker, chequeItems, type SelectedClaim } from './claim-picker';

type BankCommand =
  | { kind: 'provider'; body: RequestCardProviderJson }
  | { kind: 'settlement'; body: RequestCardSettlementJson }
  | { kind: 'movement'; body: RequestBankMovementJson }
  | {
      kind: 'cheque';
      operation: 'custody' | 'deposit';
      selected: SelectedClaim[];
      destination: string;
      occurredOn: string;
      postedOn: string;
    };
type BankResult =
  | ResponseCardProviderJson
  | ResponseCardSettlementJson
  | ResponseBankMovementJson
  | ResponseChequeOperationJson;

const operationLabels = {
  settlement: 'Liquidar cartão, PIX ou MarketPlace',
  provider: 'Configurar provedor',
  cheques: 'Lote de cheques inteiros',
  movement: 'Movimentação bancária observada / recolhimento',
} as const;

export function BankingWorkspace({ today }: { today: string }) {
  const { snapshot } = useSession();
  if (snapshot.branch?.role !== 'Manager' && snapshot.branch?.role !== 'Admin')
    return <Notice kind="neutral" title="Seu perfil não permite acessar esta página." />;
  return <BankingContent today={today} />;
}
function BankingContent({ today }: { today: string }) {
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const queries = useQueryClient();
  const base = `/f/${snapshot.branch!.id}`;
  const accounts = useOperationalAccounts();
  const providers = useGetCardProvider({ request: { client } });
  const types = useGetTransactionType({ request: { client } });
  const operators = useGetOperator({ request: { client } });
  const [mode, setMode] = useState('settlement');
  const [name, setName] = useState('');
  const [identity, setIdentity] = useState('');
  const [brand, setBrand] = useState('');
  const [instrument, setInstrument] = useState<SettlementInstrument>('CreditCard');
  const [delay, setDelay] = useState('');
  const [businessDays, setBusinessDays] = useState(false);
  const [providerId, setProviderId] = useState('');
  const [bank, setBank] = useState('');
  const [safe, setSafe] = useState('');
  const [kind, setKind] = useState<BankMovementKind>('SafeCollection');
  const [bankType, setBankType] = useState('');
  const [sourceType, setSourceType] = useState('');
  const [operator, setOperator] = useState('');
  const [occurred, setOccurred] = useState(today);
  const [posted, setPosted] = useState(today);
  const [planning, setPlanning] = useState(today);
  const [evidence, setEvidence] = useState('');
  const [basis, setBasis] = useState('');
  const [knownFee, setKnownFee] = useState(false);
  const [observed, setObserved] = useState(false);
  const [amount, setAmount] = useState(emptyAmount);
  const [fee, setFee] = useState(emptyAmount);
  const [net, setNet] = useState(emptyAmount);
  const [selected, setSelected] = useState<SelectedClaim[]>([]);
  const [chequeDestination, setChequeDestination] = useState('');
  const [receiptId, setReceiptId] = useState('');
  const operation = useFinancialCommand<BankCommand, BankResult>(
    'banking-workspace',
    async (request, key, options) => {
      const headers = { 'Idempotency-Key': key };
      switch (request.kind) {
        case 'provider':
          return (await postCardProvider(request.body, headers, options)).data;
        case 'settlement':
          return (await postCardSettlement(request.body, headers, options)).data;
        case 'movement':
          return (await postBankMovement(request.body, headers, options)).data;
        case 'cheque':
          return request.operation === 'custody'
            ? (
                await postChequeCustody(
                  {
                    safeAccountId: request.destination,
                    occurredOn: request.occurredOn,
                    postedOn: request.postedOn,
                    items: chequeItems(request.selected),
                  },
                  headers,
                  options,
                )
              ).data
            : (
                await postChequeDeposit(
                  {
                    bankAccountId: request.destination,
                    occurredOn: request.occurredOn,
                    postedOn: request.postedOn,
                    items: chequeItems(request.selected),
                  },
                  headers,
                  options,
                )
              ).data;
      }
    },
  );
  async function run(request: BankCommand) {
    if (await operation.run(request)) await queries.invalidateQueries();
  }
  const blocked =
    writesPaused ||
    operation.blocked ||
    operation.receipt !== null ||
    accounts.isError ||
    accounts.isPending;
  const provider = providers.data?.data.find((row) => row.id === providerId);
  const typeChoices = (types.data?.data.items ?? [])
    .filter((row) => row.active && !row.systemRole)
    .map((row) => ({
      value: row.id,
      label: `${row.name} · ${financialClassLabels[row.financialClass]}`,
    }));
  const receipt =
    operation.receipt && 'bankReceipt' in operation.receipt ? operation.receipt.bankReceipt : null;
  return (
    <div className={cn('flex flex-col gap-stack-lg', formMeasure)}>
      <ScreenHeader
        context={`${operationLabels[mode as keyof typeof operationLabels] ?? 'Operação bancária'} · nada é conferido sem o extrato bancário`}
      />
      <ChoiceField
        label="Operação"
        value={mode}
        onChange={(value) => {
          setMode(value);
          setSelected([]);
        }}
        disabled={operation.blocked || operation.receipt !== null}
        options={(Object.keys(operationLabels) as (keyof typeof operationLabels)[]).map(
          (value) => ({ value, label: operationLabels[value] }),
        )}
      />
      {operation.feedback}
      {operation.receipt && (
        <Button
          variant="secondary"
          disabled={operation.blocked || writesPaused}
          onClick={() => {
            if (!operation.newIntent()) return;
            setIdentity('');
            setSelected([]);
            setAmount(emptyAmount);
            setFee(emptyAmount);
            setNet(emptyAmount);
            setKnownFee(false);
            setObserved(false);
            setEvidence('');
          }}
        >
          Preparar outra operação bancária
        </Button>
      )}
      {receipt && (
        <ButtonLink variant="text" href={`${base}/liquidacoes/comprovantes/${receipt.id}` as never}>
          Abrir comprovante · pendente de conferência no extrato
        </ButtonLink>
      )}
      {operation.receipt && 'grossAmount' in operation.receipt && (
        <dl>
          <dt>Valor bruto</dt>
          <dd>{formatBrlWire(operation.receipt.grossAmount)}</dd>
          <dt>Taxa confirmada</dt>
          <dd>
            {operation.receipt.feeUnknown
              ? 'Taxa não informada'
              : operation.receipt.confirmedFee == null
                ? 'Indisponível'
                : formatBrlWire(operation.receipt.confirmedFee)}
          </dd>
          <dt>Líquido esperado</dt>
          <dd>
            {operation.receipt.expectedNetAmount == null
              ? 'Indisponível'
              : formatBrlWire(operation.receipt.expectedNetAmount)}
          </dd>
          <dt>Valor observado</dt>
          <dd>
            {operation.receipt.observedNetAmount == null
              ? 'Não informado'
              : formatBrlWire(operation.receipt.observedNetAmount)}
          </dd>
        </dl>
      )}
      {mode === 'provider' ? (
        <>
          <TextField label="Nome do provedor" value={name} onChange={setName} disabled={blocked} />
          <TextField
            label="Identidade externa do provedor"
            value={identity}
            onChange={setIdentity}
            disabled={blocked}
          />
          <TextField
            label="Bandeira / marca"
            value={brand}
            onChange={setBrand}
            disabled={blocked}
          />
          <ChoiceField
            label="Instrumento"
            value={instrument}
            onChange={(value) => setInstrument(value as SettlementInstrument)}
            disabled={blocked}
            options={['CreditCard', 'DebitCard', 'Pix', 'MarketPlace'].map((value) => ({
              value,
              label: settlementInstrumentLabels[value as SettlementInstrument],
            }))}
          />
          <ChoiceField
            label="Conta bancária de recebimento"
            value={bank}
            onChange={setBank}
            disabled={blocked}
            options={accounts.options.filter((row) => row.type === 'BankAccount')}
          />
          <TextField
            label="Prazo de chegada em dias"
            value={delay}
            onChange={setDelay}
            disabled={blocked}
          />
          <label>
            <input
              type="checkbox"
              checked={businessDays}
              onChange={(event) => setBusinessDays(event.target.checked)}
              disabled={blocked}
            />
            Contar somente dias úteis
          </label>
          <p>
            Estes termos identificam este provedor. Uma mudança de termos exige outra identidade.
          </p>
          <Button
            variant="primary"
            disabled={blocked || !name || !identity || !brand || !bank || !/^\d+$/.test(delay)}
            onClick={() =>
              void run({
                kind: 'provider',
                body: {
                  name,
                  externalIdentity: identity,
                  brand,
                  bankAccountId: bank,
                  instrument,
                  delayDays: delay,
                  businessDays,
                },
              })
            }
          >
            Salvar provedor
          </Button>
        </>
      ) : (
        <>
          <PostingDates
            occurred={occurred}
            posted={posted}
            onOccurred={setOccurred}
            onPosted={setPosted}
            disabled={blocked}
          />
          {(mode === 'settlement' || mode === 'cheques') && (
            <>
              <ClaimPicker
                key={mode}
                cheque={mode === 'cheques'}
                disabled={blocked}
                selected={selected}
                onSelect={(row) => setSelected((previous) => [...previous, row])}
              />
              <h2 className="type-section-title">Seleção exata do lote</h2>
              {selected.map((row) => (
                <article key={row.item.transactionId}>
                  <p>{row.label}</p>
                  <Button
                    variant="secondary"
                    disabled={blocked}
                    onClick={() =>
                      setSelected((previous) =>
                        previous.filter(
                          (item) => item.item.transactionId !== row.item.transactionId,
                        ),
                      )
                    }
                  >
                    Remover esta transação do lote
                  </Button>
                </article>
              ))}
            </>
          )}
          {mode === 'settlement' ? (
            <>
              {providers.isError && (
                <Notice
                  kind="danger"
                  title="Não foi possível ler os provedores."
                  messages={providers.error.errorMessages}
                  actions={
                    <Button variant="secondary" onClick={() => void providers.refetch()}>
                      Verificar provedores
                    </Button>
                  }
                />
              )}
              <ChoiceField
                label="Provedor e termos"
                value={providerId}
                onChange={setProviderId}
                disabled={blocked}
                options={(providers.data?.data ?? []).map((row) => ({
                  value: row.id,
                  label: `${row.name} · ${row.brand} · ${settlementInstrumentLabels[row.instrument]} · ${row.externalIdentity}`,
                }))}
              />
              <TextField
                label="Identificação externa deste lote"
                value={identity}
                onChange={setIdentity}
                disabled={blocked}
              />
              <TextField
                label="Data-base da previsão de chegada (AAAA-MM-DD)"
                value={planning}
                onChange={setPlanning}
                disabled={blocked}
              />
              <label>
                <input
                  type="checkbox"
                  checked={knownFee}
                  onChange={(event) => setKnownFee(event.target.checked)}
                  disabled={blocked}
                />
                Tenho confirmação do valor da taxa
              </label>
              {knownFee && (
                <>
                  <MoneyExpression
                    label="Taxa confirmada (incluindo zero)"
                    value={fee}
                    onChange={setFee}
                    disabled={blocked}
                  />
                  <TextField
                    label="Base da confirmação da taxa"
                    value={basis}
                    onChange={setBasis}
                    disabled={blocked}
                  />
                  <TextField
                    label="Evidência da taxa"
                    value={evidence}
                    onChange={setEvidence}
                    disabled={blocked}
                  />
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={observed}
                  onChange={(event) => setObserved(event.target.checked)}
                  disabled={blocked}
                />
                Tenho uma observação do valor líquido
              </label>
              {observed && (
                <MoneyExpression
                  label="Valor líquido observado"
                  value={net}
                  onChange={setNet}
                  disabled={blocked}
                />
              )}
              <Button
                variant="primary"
                disabled={
                  blocked ||
                  providers.isError ||
                  providers.isFetching ||
                  !provider ||
                  !identity ||
                  !selected.length ||
                  (knownFee && (enteredAmount(fee) === null || !basis || !evidence)) ||
                  (observed && enteredAmount(net) === null)
                }
                onClick={() => {
                  if (provider)
                    void run({
                      kind: 'settlement',
                      body: {
                        providerId: provider.id,
                        providerVersion: provider.version,
                        externalIdentity: identity,
                        occurredOn: occurred,
                        postedOn: posted,
                        planningBasisOn: planning,
                        confirmedFee: knownFee ? enteredAmount(fee) : null,
                        managerConfirmedFee: knownFee,
                        feeBasis: knownFee ? basis : null,
                        feeEvidence: knownFee ? evidence : null,
                        observedNetAmount: observed ? enteredAmount(net) : null,
                        items: selected.map((row) => row.item),
                      },
                    });
                }}
              >
                Liquidar lote selecionado
              </Button>
            </>
          ) : mode === 'cheques' ? (
            <>
              <ChoiceField
                label="Cofre ou banco de destino"
                value={chequeDestination}
                onChange={setChequeDestination}
                options={accounts.options.filter(
                  (row) => row.type === 'Safe' || row.type === 'BankAccount',
                )}
                disabled={blocked}
              />
              <Button
                variant="secondary"
                disabled={
                  blocked ||
                  !selected.length ||
                  !accounts.options.some(
                    (row) => row.value === chequeDestination && row.type === 'Safe',
                  )
                }
                onClick={() =>
                  void run({
                    kind: 'cheque',
                    operation: 'custody',
                    selected,
                    destination: chequeDestination,
                    occurredOn: occurred,
                    postedOn: posted,
                  })
                }
              >
                Levar lote inteiro ao cofre
              </Button>
              <Button
                variant="secondary"
                disabled={
                  blocked ||
                  !selected.length ||
                  !accounts.options.some(
                    (row) => row.value === chequeDestination && row.type === 'BankAccount',
                  )
                }
                onClick={() =>
                  void run({
                    kind: 'cheque',
                    operation: 'deposit',
                    selected,
                    destination: chequeDestination,
                    occurredOn: occurred,
                    postedOn: posted,
                  })
                }
              >
                Depositar lote de cheques inteiros
              </Button>
            </>
          ) : (
            <>
              <ChoiceField
                label="Tipo de movimento bancário"
                value={kind}
                onChange={(value) => setKind(value as BankMovementKind)}
                options={Object.entries(bankMovementKindLabels).map(([value, label]) => ({
                  value,
                  label,
                }))}
                disabled={blocked}
              />
              <ChoiceField
                label="Conta bancária"
                value={bank}
                onChange={setBank}
                options={accounts.options.filter((row) => row.type === 'BankAccount')}
                disabled={blocked}
              />
              {kind === 'SafeCollection' && (
                <ChoiceField
                  label="Cofre de origem"
                  value={safe}
                  onChange={setSafe}
                  options={accounts.options.filter((row) => row.type === 'Safe')}
                  disabled={blocked}
                />
              )}
              <ChoiceField
                label="Classificação do lançamento bancário"
                value={bankType}
                onChange={setBankType}
                options={typeChoices}
                disabled={blocked || types.isError}
              />
              {kind === 'SafeCollection' && (
                <ChoiceField
                  label="Classificação da saída do cofre"
                  value={sourceType}
                  onChange={setSourceType}
                  options={typeChoices}
                  disabled={blocked || types.isError}
                />
              )}
              <ChoiceField
                label="Registrado por"
                value={operator}
                onChange={setOperator}
                options={(operators.data?.data.operators ?? []).map((row) => ({
                  value: row.id,
                  label: row.name,
                }))}
                disabled={blocked || operators.isError}
              />
              <MoneyExpression
                label="Valor observado / recolhido"
                value={amount}
                onChange={setAmount}
                disabled={blocked}
              />
              <TextField
                label="Evidência do movimento"
                value={evidence}
                onChange={setEvidence}
                disabled={blocked}
              />
              {kind !== 'SafeCollection' && (
                <label>
                  <input
                    type="checkbox"
                    checked={observed}
                    onChange={(event) => setObserved(event.target.checked)}
                    disabled={blocked}
                  />
                  Confirmo que este movimento foi observado na conta bancária.
                </label>
              )}
              <p>
                O recolhimento registra os dois lados da transferência. A chegada precisa ser
                conferida no extrato.
              </p>
              <Button
                variant="primary"
                disabled={
                  blocked ||
                  types.isError ||
                  operators.isError ||
                  !bank ||
                  !bankType ||
                  !operator ||
                  !evidence ||
                  enteredAmount(amount) === null ||
                  (kind === 'SafeCollection' ? !safe || !sourceType : !observed)
                }
                onClick={() => {
                  const value = enteredAmount(amount);
                  if (value !== null)
                    void run({
                      kind: 'movement',
                      body: {
                        kind,
                        bankAccountId: bank,
                        safeAccountId: kind === 'SafeCollection' ? safe : null,
                        sourceTransactionTypeId: kind === 'SafeCollection' ? sourceType : null,
                        bankTransactionTypeId: bankType,
                        recordedByOperatorId: operator,
                        amount: value,
                        occurredOn: occurred,
                        postedOn: posted,
                        observedBankMovement: kind !== 'SafeCollection' && observed,
                        evidence,
                      },
                    });
                }}
              >
                Confirmar movimento bancário
              </Button>
            </>
          )}
        </>
      )}
      <section className="flex flex-col gap-stack-sm">
        <h2 className="type-section-title">Consultar comprovante conhecido</h2>
        <p>
          Os comprovantes abrem pelo resultado ou pela origem. A listagem geral de comprovantes
          ainda não é fornecida pelo servidor.
        </p>
        <TextField label="Identificador do comprovante" value={receiptId} onChange={setReceiptId} />
        {/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(receiptId) && (
          <ButtonLink
            variant="text"
            href={`${base}/liquidacoes/comprovantes/${receiptId}` as never}
          >
            Consultar comprovante
          </ButtonLink>
        )}
      </section>
    </div>
  );
}
