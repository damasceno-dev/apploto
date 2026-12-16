import { useState } from 'react';
import { View } from 'react-native';
import { type BankMovementKind, type ResponseBankMovementJson } from '@loto/api';
import { bankMovementKindLabels, parseCalendarDate } from '@loto/core';
import { useFormDraft, useLatestState } from '@/data/use-form-draft';
import { IntentNotices, useFinancialIntent, useOperators, useTypes } from '@/ledger/common';
import { managerRole } from '@/manager/contracts';
import {
  KeptNotice,
  errorMessages,
  useAccountOptions,
  useOpenFromReport,
  useRevealOnShow,
} from '@/reports/common';
import {
  dateOf,
  dayText,
  receiptPath,
  reconciliationPath,
  transactionPath,
} from '@/reports/contracts';
import { useSession } from '@/session/provider';
import {
  AppText,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DateField,
  FormField,
  MoneyInput,
  Notice,
  Radio,
  RadioGroup,
  Select,
  TextField,
  RuledSection,
} from '@/ui';
import { DiscoveryLimit, ReceiptFacts, UNREADABLE, intentBusy, intentLocked } from './common';
import {
  MOVEMENT_KINDS,
  digitsMoney,
  isKeptMovement,
  movementMissing,
  movementRequest,
  movementTypes,
  type MovementInput,
} from './contracts';

const explanation: Record<BankMovementKind, string> = {
  SafeCollection:
    'O recolhimento registra os dois lados da transferência (saída do cofre e entrada no banco). A chegada ainda precisa ser conferida no extrato. Não é uma contagem de caixa nem tem diferença.',
  CaixaPrizeReimbursement:
    'Use só para um ressarcimento de prêmios já observado no banco, com valor e evidência. Um valor desconhecido não é registrado como crédito; nada é copiado de um prêmio pago no caixa.',
  BankFee:
    'Use só para uma tarifa bancária já observada no extrato, com valor e evidência. Nenhuma tarifa é deduzida de uma diferença.',
};

/**
 * Recolhimento do cofre e movimentos bancários observados: one durable command that posts the bank
 * row (and, for a recolhimento, the cofre row) and one receipt pending statement confirmation.
 */
export function MovementScreen() {
  const { snapshot, engine } = useSession();
  const open = useOpenFromReport();
  const today = snapshot.clock!.branchLocalDate;
  const todayDate = dateOf(today)!;
  const banks = useAccountOptions(['BankAccount']);
  const safes = useAccountOptions(['Safe']);
  const types = useTypes();
  const operators = useOperators();
  const empty = (kind: BankMovementKind): MovementInput => ({
    kind,
    bankAccountId: null,
    safeAccountId: null,
    bankTypeId: null,
    sourceTypeId: null,
    operatorId: snapshot.selfContext?.operatorId ?? null,
    amount: '',
    occurredOn: today,
    postedOn: '',
    evidence: '',
    observed: false,
  });
  const draft = useFormDraft('banking/bank-movement', isKeptMovement, () =>
    managerRole(engine.getSnapshot().branch?.role),
  );
  const [input, setInput] = useLatestState<MovementInput>(() => empty('SafeCollection'));
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ResponseBankMovementJson | null>(null);
  const resultAnchor = useRevealOnShow(!!result);
  const intent = useFinancialIntent('banking/bank-movement', (data) => {
    setResult(data as ResponseBankMovementJson);
    setConfirming(false);
    draft.forget();
  });
  const busy = intentBusy(intent);
  const all = types.data ?? [];
  const bankTypes = movementTypes(all, input.kind, 'bank');
  const sourceTypes =
    input.kind === 'SafeCollection' ? movementTypes(all, input.kind, 'source') : [];
  const missing = movementMissing(input);
  // The lists the movement's accounts, types and person were chosen from.
  const unreadable =
    types.isError ||
    operators.isError ||
    banks.state === 'failed' ||
    (input.kind === 'SafeCollection' && safes.state === 'failed');
  /** What is typed stays on the device; a form put back to its start has nothing to keep. */
  const keep = (next: MovementInput) =>
    JSON.stringify(next) === JSON.stringify(empty(next.kind)) ? draft.drop() : draft.keep(next);
  const set = (patch: Partial<MovementInput>) => keep(setInput((now) => ({ ...now, ...patch })));
  /** Another kind asks for other accounts and types, and for its own statement; the rest stays. */
  const choose = (kind: BankMovementKind) => {
    if (kind === input.kind) return;
    set({
      kind,
      safeAccountId: null,
      bankTypeId: null,
      sourceTypeId: null,
      observed: false,
    });
  };
  const closed = intentLocked(intent) || !!result;
  return (
    <>
      <DiscoveryLimit testID="movement-discovery-limit" />
      {/* While an earlier command's outcome is unknown, what was typed for it is not offered again. */}
      {['idle', 'refused', 'retained'].includes(intent.state.phase) ? (
        <KeptNotice
          draft={draft}
          locked={closed}
          testID="movement-kept"
          onRestore={(kept) => keep(setInput(kept))}
        />
      ) : null}
      {draft.undecided ? null : (
        <RuledSection title="Registrar movimento bancário" testID="movement-form">
          <FormField label="O que aconteceu" required>
            <RadioGroup
              testID="movement-kind"
              value={input.kind}
              disabled={closed}
              onValueChange={(value) => choose(value as BankMovementKind)}
            >
              {MOVEMENT_KINDS.map((kind) => (
                <Radio
                  key={kind}
                  value={kind}
                  label={bankMovementKindLabels[kind]}
                  testID={`movement-kind-${kind}`}
                />
              ))}
            </RadioGroup>
          </FormField>
          <AppText variant="helper" testID="movement-explanation">
            {explanation[input.kind]}
          </AppText>
          {input.kind === 'SafeCollection' ? (
            <FormField label="Cofre de origem" required>
              <Select
                testID="movement-safe"
                options={safes.options}
                value={input.safeAccountId}
                onValueChange={(safeAccountId) => set({ safeAccountId })}
                state={safes.state}
                onRetry={safes.retry}
                disabled={closed}
              />
            </FormField>
          ) : null}
          <FormField label="Conta bancária" required>
            <Select
              testID="movement-bank"
              options={banks.options}
              value={input.bankAccountId}
              onValueChange={(bankAccountId) => set({ bankAccountId })}
              state={banks.state}
              onRetry={banks.retry}
              disabled={closed}
            />
          </FormField>
          {types.isError ? (
            <Notice
              kind="danger"
              title="Não foi possível ler os tipos de transação."
              messages={errorMessages(types.error)}
              actions={<Button label="Tentar novamente" onPress={() => void types.refetch()} />}
            />
          ) : null}
          {input.kind === 'SafeCollection' ? (
            <FormField
              label="Tipo da saída do cofre"
              required
              helper="Tipos configurados como transferência interna de saída."
            >
              <Select
                testID="movement-source-type"
                options={sourceTypes.map((t) => ({ value: t.id, label: t.name }))}
                value={input.sourceTypeId}
                onValueChange={(sourceTypeId) => set({ sourceTypeId })}
                state={types.isPending ? 'loading' : types.isError ? 'failed' : 'ready'}
                emptyText="Nenhum tipo de saída de recolhimento configurado"
                disabled={closed}
              />
            </FormField>
          ) : null}
          <FormField
            label="Tipo do lançamento no banco"
            required
            helper="Só os tipos com a direção e a classe exigidas para este movimento."
          >
            <Select
              testID="movement-bank-type"
              options={bankTypes.map((t) => ({ value: t.id, label: t.name }))}
              value={input.bankTypeId}
              onValueChange={(bankTypeId) => set({ bankTypeId })}
              state={types.isPending ? 'loading' : types.isError ? 'failed' : 'ready'}
              emptyText="Nenhum tipo compatível configurado"
              disabled={closed}
            />
          </FormField>
          <FormField label="Registrado por" required>
            <Select
              testID="movement-operator"
              options={(operators.data ?? []).map((o) => ({ value: o.id, label: o.name }))}
              value={input.operatorId}
              onValueChange={(operatorId) => set({ operatorId })}
              state={operators.isPending ? 'loading' : operators.isError ? 'failed' : 'ready'}
              onRetry={() => void operators.refetch()}
              disabled={closed}
            />
          </FormField>
          <FormField label="Valor" required>
            <MoneyInput
              testID="movement-amount"
              value={input.amount}
              disabled={closed}
              onValueChange={(amount) => set({ amount })}
            />
          </FormField>
          <FormField label="Data do evento" required>
            <DateField
              testID="movement-occurred"
              value={parseCalendarDate(input.occurredOn)}
              today={todayDate}
              max={todayDate}
              disabled={closed}
              onValueChange={(d) => set({ occurredOn: d ? String(d) : '' })}
            />
          </FormField>
          <FormField label="Lançar em" optional helper="Período aberto. Vazio usa hoje.">
            <DateField
              testID="movement-posted"
              value={input.postedOn ? parseCalendarDate(input.postedOn) : null}
              today={todayDate}
              max={todayDate}
              disabled={closed}
              onValueChange={(d) => set({ postedOn: d ? String(d) : '' })}
            />
          </FormField>
          <FormField
            label="Evidência"
            required
            helper="Documento, comprovante ou referência do extrato."
          >
            <TextField
              testID="movement-evidence"
              kind="textarea"
              value={input.evidence}
              maxLength={1000}
              disabled={closed}
              onChangeText={(evidence) => set({ evidence })}
            />
          </FormField>
          {input.kind !== 'SafeCollection' ? (
            <Checkbox
              testID="movement-observed"
              label="Conferi este movimento no banco"
              checked={input.observed}
              disabled={closed}
              onCheckedChange={(observed) => set({ observed })}
            />
          ) : null}
          {missing.length && !result ? (
            <AppText variant="helper" testID="movement-missing">
              {`Falta informar: ${missing.join(', ')}.`}
            </AppText>
          ) : null}
          {!result ? (
            <Button
              label={
                input.kind === 'SafeCollection' ? 'Registrar recolhimento' : 'Registrar movimento'
              }
              testID="movement-submit"
              loading={busy}
              loadingLabel="Enviando…"
              disabled={missing.length > 0 || intent.blocked || unreadable}
              disabledReason={unreadable ? UNREADABLE : undefined}
              onPress={() => setConfirming(true)}
            />
          ) : null}
        </RuledSection>
      )}
      <IntentNotices
        intent={intent}
        testID="movement-intent"
        onDiscarded={(found) => {
          if (found === 'confirmed') draft.forget();
        }}
      />
      <View ref={resultAnchor} />
      {result ? (
        <Card title="Movimento registrado no servidor" testID="movement-result" accent="success">
          <AppText selectable>
            {`${bankMovementKindLabels[result.kind]} · movimento ${result.id}`}
          </AppText>
          <ReceiptFacts
            receipt={result.bankReceipt}
            open={(path) => open(path)}
            testID="movement-result-receipt"
          />
          <Button
            label="Abrir lançamento no banco"
            role="link"
            variant="secondary"
            testID="movement-result-bank"
            onPress={() => open(transactionPath(result.bankTransactionId))}
          />
          {result.sourceTransactionId ? (
            <Button
              label="Abrir saída do cofre"
              role="link"
              variant="secondary"
              testID="movement-result-source"
              onPress={() => open(transactionPath(result.sourceTransactionId!))}
            />
          ) : null}
          <Button
            label="Abrir recebimento"
            role="link"
            variant="secondary"
            testID="movement-result-receipt-open"
            onPress={() => open(receiptPath(result.bankReceipt.id))}
          />
          <Button
            label="Conciliar extrato"
            role="link"
            variant="secondary"
            testID="movement-result-reconcile"
            onPress={() => open(reconciliationPath(null, result.bankReceipt.id))}
          />
          <Button
            label="Registrar outro movimento"
            variant="link"
            testID="movement-again"
            onPress={() => {
              setResult(null);
              intent.reset();
              setInput(empty(input.kind));
            }}
          />
        </Card>
      ) : null}
      <ConfirmDialog
        visible={confirming}
        testID="movement-dialog"
        title={`Registrar ${bankMovementKindLabels[input.kind].toLowerCase()}?`}
        consequence={
          input.kind === 'SafeCollection'
            ? 'A saída do cofre e a entrada no banco são lançadas juntas, e um recebimento fica pendente de confirmação no extrato.'
            : 'O lançamento no banco é registrado uma vez e fica pendente de confirmação no extrato.'
        }
        confirmLabel="Registrar"
        busyLabel="Registrando…"
        busy={busy}
        confirmDisabled={unreadable}
        confirmDisabledReason={UNREADABLE}
        onConfirm={() => {
          if (unreadable) return;
          void intent.submit(
            { operation: 'bank-movement', payload: movementRequest(input) },
            draft.sending(input),
          );
          setConfirming(false);
        }}
        onDismiss={() => setConfirming(false)}
      >
        <AppText variant="helper" testID="movement-dialog-summary">
          {`${digitsMoney(input.amount)} · ${banks.nameOf(input.bankAccountId) ?? ''}${input.kind === 'SafeCollection' ? ` · de ${safes.nameOf(input.safeAccountId) ?? ''}` : ''} · evento em ${dayText(input.occurredOn)}`}
        </AppText>
      </ConfirmDialog>
    </>
  );
}
