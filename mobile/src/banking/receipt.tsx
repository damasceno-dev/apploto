import { useEffect, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getBankReceiptReceiptId, type ResponseBankReceiptJson } from '@loto/api';
import { parseCalendarDate, bankReceiptStatusLabels } from '@loto/core';
import { useFormDraft, useLatestState } from '@/data/use-form-draft';
import { IntentNotices, useFinancialIntent } from '@/ledger/common';
import { managerRole } from '@/manager/contracts';
import {
  KeptLeft,
  KeptNotice,
  errorMessages,
  money,
  reportsKey,
  useOpenFromReport,
  useReportReads,
} from '@/reports/common';
import { dayText, reconciliationPath } from '@/reports/contracts';
import { useScopedApiClient, useSession } from '@/session/provider';
import {
  AppText,
  Button,
  Card,
  ConfirmDialog,
  DateField,
  FormField,
  MoneyInput,
  Notice,
  Skeleton,
  TextField,
  PageScope,
} from '@/ui';
import { ReceiptFacts, UNREADABLE, intentBusy, intentLocked } from './common';
import {
  canRecordFeeEvidence,
  digitsMoney,
  feeEvidenceMissing,
  feeEditMoved,
  feeEvidenceRequest,
  feeEvidenceText,
  isId,
  isKeptFeeEvidence,
  receiptReview,
  type FeeEvidenceInput,
} from './contracts';

const CLOSED = 'Este recebimento já foi confirmado no extrato: não recebe nova evidência de taxa.';

/**
 * One exact bank receipt: persistent status, evidence and history. A pending provider batch may
 * receive later fee evidence (append-only, versioned); that never rewrites the original amounts,
 * and any revision invalidates earlier matching proposals. There is no "mark as paid" here.
 */
export function ReceiptScreen() {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const reads = useReportReads();
  const queries = useQueryClient();
  const open = useOpenFromReport();
  const params = useLocalSearchParams<{ id?: string }>();
  const id = isId(params.id) ? params.id : null;
  const today = snapshot.clock!.branchLocalDate;
  const receipt = useQuery({
    queryKey: reportsKey(snapshot.scope, 'bank-receipt', id),
    queryFn: async ({ signal }) => (await getBankReceiptReceiptId(id!, { client, signal })).data,
    enabled: reads && !!id,
    retry: false,
    staleTime: 0,
  });
  const draft = useFormDraft(`banking/fee-evidence/${id ?? 'none'}`, isKeptFeeEvidence, () =>
    managerRole(engine.getSnapshot().branch?.role),
  );
  const [form, setForm] = useLatestState<FeeEvidenceInput | null>(null);
  // The receipt as it was when the edit began: its versions are the ones the request carries.
  const [base, setBase] = useState<ResponseBankReceiptJson | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState<ResponseBankReceiptJson | null>(null);
  const [rereadFailed, setRereadFailed] = useState(false);
  const intent = useFinancialIntent(`banking/fee-evidence/${id ?? 'none'}`, async (data) => {
    // The same receipt comes back with the appended evidence; show it even if the reread fails.
    setConfirmed(data as ResponseBankReceiptJson);
    setForm(null);
    setBase(null);
    setConfirming(false);
    draft.forget();
    await queries.invalidateQueries({ queryKey: reportsKey(snapshot.scope, 'bank-statement') });
    const reread = await receipt.refetch();
    setRereadFailed(reread.isError);
  });
  // Refused about the receipt's state (the server sends BANKING_STATE_CONFLICT without a code): what
  // is there now is read at once, for the review.
  const { refetch } = receipt;
  const conflict = intent.state.phase === 'refused' && !!intent.state.failure.rereadFirst;
  useEffect(() => {
    if (conflict) void refetch();
  }, [conflict, refetch]);
  if (!id) return <Notice kind="danger" title="Este recebimento não é válido." />;
  const data = receipt.data;
  const shown = data ?? confirmed;
  const missing = form ? feeEvidenceMissing(form) : [];
  const edit = (patch: Partial<FeeEvidenceInput>) => {
    const next = setForm((now) => now && { ...now, ...patch });
    if (next) draft.keep(next);
  };
  const start = (input?: FeeEvidenceInput) => {
    if (!data) return;
    // An earlier refusal or confirmation of this visit ends where a new edit begins.
    if (intent.state.phase === 'refused' || intent.state.phase === 'confirmed') intent.reset();
    setBase(data);
    setForm(
      input ?? {
        fee: '',
        observed: '',
        basis: '',
        evidence: '',
        reason: '',
        occurredOn: today,
        postedOn: '',
      },
    );
  };
  // A refused or finished command offers a new edit; an unknown one is verified first.
  const startable =
    !!data &&
    canRecordFeeEvidence(data) &&
    !form &&
    ['idle', 'refused', 'confirmed', 'retained'].includes(intent.state.phase);
  // Another manager's evidence refreshed the receipt under an open edit: the request is never
  // rebased silently — the manager reviews the current version before anything is sent.
  const moved = !!form && feeEditMoved(base, data);
  // The confirmation that was open ends there: it is asked for again after the review.
  if (confirming && moved) setConfirming(false);
  // The evidence being revised could not be read again: nothing is sent over the cached one.
  const unreadable = receipt.isError;
  // Confirmed against the statement meanwhile: it takes no more evidence.
  const closed = !!form && !!data && !canRecordFeeEvidence(data);
  const locked = intentLocked(intent);
  return (
    <>
      {receipt.isPending ? <Skeleton label="Carregando o recebimento bancário…" /> : null}
      {receipt.isError ? (
        <Notice
          kind="danger"
          testID="receipt-error"
          title="Não foi possível ler este recebimento."
          body={
            confirmed
              ? 'O comprovante abaixo é o que o servidor devolveu no último envio.'
              : undefined
          }
          messages={errorMessages(receipt.error)}
          actions={<Button label="Tentar novamente" onPress={() => void receipt.refetch()} />}
        />
      ) : null}
      {confirmed ? (
        <Notice
          kind="success"
          testID="receipt-evidence-saved"
          title="Evidência de taxa registrada no servidor."
          body={`Valor esperado atual: ${money(confirmed.expectedAmount)}. Propostas de conciliação anteriores deixaram de valer; peça novas propostas.${rereadFailed ? ' A releitura do recebimento não foi concluída; nada será enviado de novo.' : ''}`}
          actions={
            <Button
              label="Conciliar extrato"
              role="link"
              variant="secondary"
              testID="receipt-saved-reconcile"
              onPress={() => open(reconciliationPath(null, confirmed.id))}
            />
          }
        />
      ) : null}
      {shown ? (
        <>
          <PageScope
            testID="receipt-scope"
            text={`${shown.bankAccountName} · ${shown.status === 'Confirmed' ? 'Confirmado no extrato' : bankReceiptStatusLabels[shown.status]}`}
          />
          <ReceiptFacts receipt={shown} open={(path) => open(path)} testID="receipt" />
          {shown.status === 'Pending' ? (
            <Button
              label="Conciliar extrato"
              role="link"
              variant="secondary"
              testID="receipt-reconcile"
              onPress={() => open(reconciliationPath(null, shown.id))}
            />
          ) : (
            <AppText variant="helper" testID="receipt-confirmed-note">
              Confirmado no extrato: a conciliação não criou outro pagamento nem outro crédito no
              banco.
            </AppText>
          )}
          {startable && !draft.undecided ? (
            <Button
              label="Conferir tarifa do lote"
              testID="receipt-fee-start"
              variant={receiptReview(data) ? 'primary' : 'secondary'}
              disabled={receipt.isFetching}
              onPress={() => start()}
            />
          ) : null}
          {startable ? (
            <KeptNotice
              draft={draft}
              locked={locked}
              testID="receipt-fee-kept"
              onRestore={(kept) => {
                start(kept);
                draft.keep(kept);
              }}
            />
          ) : null}
          {data && !canRecordFeeEvidence(data) && draft.offered && !form && !locked ? (
            <KeptLeft
              testID="receipt-fee-left"
              text={feeEvidenceText(draft.offered)}
              reason="Este recebimento já foi confirmado no extrato e não recebe nova evidência de taxa."
              sent={draft.sent}
              onDiscard={draft.forget}
            />
          ) : null}
          {data && data.status !== 'Pending' && data.cardBatchId ? (
            <AppText variant="helper">
              Um recebimento já confirmado no extrato não recebe nova evidência de taxa.
            </AppText>
          ) : null}
        </>
      ) : null}
      <IntentNotices
        intent={intent}
        testID="receipt-fee"
        onDiscarded={(found) => {
          if (found === 'confirmed') draft.forget();
        }}
      />
      {form && draft.problem ? (
        <Notice kind="warning" testID="receipt-fee-unkept" title={draft.problem} />
      ) : null}
      {form && base ? (
        <Card title="Conferir tarifa do lote" testID="receipt-fee-form">
          <AppText variant="helper">
            {`Lote do recebimento de ${money(base.amount)} (versão ${base.version}, evidência ${base.feeEvidenceVersion}). Informe a taxa que você conferiu — inclusive zero. Nada é calculado a partir de um repasse menor.`}
          </AppText>
          {moved && data ? (
            <Notice
              kind="warning"
              testID="receipt-fee-moved"
              title="O recebimento mudou desde que você abriu este formulário."
              body={`Agora: versão ${data.version}, evidência ${data.feeEvidenceVersion}. Confira o histórico atual antes de enviar; o que você digitou continua aqui.`}
              actions={
                <Button
                  label="Revisar com a versão atual"
                  testID="receipt-fee-rebase"
                  onPress={() => setBase(data)}
                />
              }
            />
          ) : null}
          <FormField label="Taxa conferida" required helper="Zero precisa ser informado como zero.">
            <MoneyInput
              testID="receipt-fee-value"
              value={form.fee}
              disabled={locked}
              onValueChange={(fee) => edit({ fee })}
            />
          </FormField>
          <FormField label="Base da taxa" required>
            <TextField
              testID="receipt-fee-basis"
              value={form.basis}
              disabled={locked}
              maxLength={500}
              onChangeText={(basis) => edit({ basis })}
            />
          </FormField>
          <FormField label="Evidência" required>
            <TextField
              testID="receipt-fee-evidence"
              value={form.evidence}
              disabled={locked}
              maxLength={1000}
              onChangeText={(evidence) => edit({ evidence })}
            />
          </FormField>
          <FormField label="Motivo" required>
            <TextField
              testID="receipt-fee-reason"
              value={form.reason}
              disabled={locked}
              maxLength={500}
              onChangeText={(reason) => edit({ reason })}
            />
          </FormField>
          <FormField label="Data da evidência" required>
            <DateField
              testID="receipt-fee-occurred"
              value={parseCalendarDate(form.occurredOn)}
              disabled={locked}
              today={parseCalendarDate(today) ?? undefined}
              max={parseCalendarDate(today) ?? undefined}
              onValueChange={(d) => edit({ occurredOn: d ? String(d) : '' })}
            />
          </FormField>
          <FormField
            label="Lançar em"
            optional
            helper="Data de lançamento em período aberto. Vazio usa a data de hoje da filial."
          >
            <DateField
              testID="receipt-fee-posted"
              value={form.postedOn ? parseCalendarDate(form.postedOn) : null}
              disabled={locked}
              today={parseCalendarDate(today) ?? undefined}
              max={parseCalendarDate(today) ?? undefined}
              onValueChange={(d) => edit({ postedOn: d ? String(d) : '' })}
            />
          </FormField>
          <FormField
            label="Valor líquido observado"
            optional
            helper="Só se você conferiu um novo valor no banco. Vazio mantém a observação anterior."
          >
            <MoneyInput
              testID="receipt-fee-observed"
              value={form.observed}
              disabled={locked}
              onValueChange={(observed) => edit({ observed })}
            />
          </FormField>
          {missing.length ? (
            <AppText variant="helper" testID="receipt-fee-missing">
              {`Falta informar: ${missing.join(', ')}.`}
            </AppText>
          ) : null}
          <Button
            label="Registrar evidência de taxa"
            testID="receipt-fee-submit"
            disabled={
              missing.length > 0 ||
              intent.blocked ||
              receipt.isFetching ||
              moved ||
              unreadable ||
              closed
            }
            disabledReason={unreadable ? UNREADABLE : closed ? CLOSED : undefined}
            loading={intentBusy(intent)}
            loadingLabel="Enviando…"
            onPress={() => setConfirming(true)}
          />
          <Button
            label="Cancelar"
            variant="link"
            testID="receipt-fee-cancel"
            disabled={locked}
            onPress={() => {
              setForm(null);
              setBase(null);
              draft.drop();
            }}
          />
        </Card>
      ) : null}
      <ConfirmDialog
        visible={confirming && !!form && !!base && !moved}
        testID="receipt-fee-dialog"
        title="Registrar evidência de taxa?"
        consequence="A evidência é acrescentada ao histórico do lote. O recebimento e os recebíveis originais não mudam, e as propostas de conciliação anteriores deixam de valer."
        confirmLabel="Registrar evidência"
        busyLabel="Registrando…"
        busy={intentBusy(intent)}
        confirmDisabled={unreadable || closed}
        confirmDisabledReason={unreadable ? UNREADABLE : CLOSED}
        onConfirm={() => {
          if (unreadable || closed) return;
          if (form && base && !moved)
            void intent.submit(
              { operation: 'card-fee-evidence', payload: feeEvidenceRequest(base, form) },
              draft.sending(form),
            );
          setConfirming(false);
        }}
        onDismiss={() => setConfirming(false)}
      >
        {form ? (
          <AppText variant="helper" testID="receipt-fee-review">
            {`Taxa ${digitsMoney(form.fee)} · base: ${form.basis} · evidência de ${dayText(form.occurredOn)}${form.observed ? ` · observado ${digitsMoney(form.observed)}` : ' · observação anterior mantida'}`}
          </AppText>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
