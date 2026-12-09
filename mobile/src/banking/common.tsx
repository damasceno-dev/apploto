import { useState } from 'react';
import { View } from 'react-native';
import { type ResponseBankReceiptJson } from '@loto/api';
import { bankReceiptSourceKindLabels, bankReceiptStatusLabels } from '@loto/core';
import { money, signedMoney, instantText } from '@/reports/common';
import { dayText, transactionPath } from '@/reports/contracts';
import { spacing } from '@/theme/style';
import { AppText, Badge, Button, DetailList, Disclosure, FormField, Notice, TextField } from '@/ui';
import { isId, receiptReview } from './contracts';

/** The current API has no pending receipt/import/batch/movement lists: say so wherever it matters. */
export const DISCOVERY_LIMIT =
  'O servidor ainda não oferece uma lista geral de recebimentos, extratos, lotes ou movimentos pendentes. Abra pelo lançamento de origem, pelo resultado de um comando, por uma proposta de conciliação ou pelo identificador exato.';

export function DiscoveryLimit({ testID }: { testID: string }) {
  return (
    <Notice
      kind="info"
      blocking={false}
      testID={testID}
      title="Lista geral de pendências indisponível"
      body={DISCOVERY_LIMIT}
    />
  );
}

/** Open one exact receipt by its identifier (a validated exact-id read, not a search). */
export function OpenReceiptById({ onOpen }: { onOpen: (receiptId: string) => void }) {
  const [text, setText] = useState('');
  const id = text.trim();
  return (
    <View style={{ gap: spacing.stack.sm }} testID="receipt-by-id">
      <FormField
        label="Identificador do recebimento"
        helper="Cole o identificador exato mostrado em um comprovante ou em um lançamento de origem."
        error={id && !isId(id) ? 'Este não é um identificador válido.' : undefined}
      >
        <TextField testID="receipt-by-id-input" value={text} onChangeText={setText} />
      </FormField>
      <Button
        label="Abrir recebimento"
        variant="secondary"
        testID="receipt-by-id-open"
        disabled={!isId(id)}
        onPress={() => onOpen(id)}
      />
    </View>
  );
}

/** An OFX import opened again by its exact id (the server offers no list of imports). */
export function OpenImportById({ onOpen }: { onOpen: (importId: string) => void }) {
  const [text, setText] = useState('');
  const id = text.trim();
  return (
    <View style={{ gap: spacing.stack.sm }} testID="import-by-id">
      <FormField
        label="Identificador da importação"
        helper="Cole o identificador exato mostrado no extrato importado (Extrato …)."
        error={id && !isId(id) ? 'Este não é um identificador válido.' : undefined}
      >
        <TextField testID="import-by-id-input" value={text} onChangeText={setText} />
      </FormField>
      <Button
        label="Abrir extrato importado"
        variant="secondary"
        testID="import-by-id-open"
        disabled={!isId(id)}
        onPress={() => onOpen(id)}
      />
    </View>
  );
}

/**
 * One bank receipt exactly as the server returned it: status, source, the original amount apart
 * from the effective expectation, fee evidence and history, allocations and provenance links.
 */
export function ReceiptFacts({
  receipt,
  open,
  testID,
}: {
  receipt: ResponseBankReceiptJson;
  open: (path: string) => void;
  testID: string;
}) {
  const review = receiptReview(receipt);
  return (
    <View style={{ gap: spacing.stack.sm }} testID={testID}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
        <Badge
          kind="feedback"
          tone={receipt.status === 'Confirmed' ? 'success' : 'info'}
          label={
            receipt.status === 'Confirmed'
              ? 'Confirmado no extrato'
              : bankReceiptStatusLabels[receipt.status]
          }
          context="Situação"
        />
        <Badge
          kind="feedback"
          tone="neutral"
          label={bankReceiptSourceKindLabels[receipt.sourceKind]}
          context="Origem"
        />
        {receipt.isDebit ? <Badge kind="feedback" tone="neutral" label="Débito no banco" /> : null}
      </View>
      {review === 'fee-unknown' ? (
        <Notice
          kind="warning"
          blocking={false}
          testID={`${testID}-fee-unknown`}
          title="Taxa não informada"
          body="Enquanto a taxa do lote não for informada, este recebimento não pode ser conciliado. A taxa nunca é deduzida de uma diferença."
        />
      ) : null}
      {review === 'difference' ? (
        <Notice
          kind="warning"
          blocking={false}
          testID={`${testID}-difference`}
          title="Diferença sem conciliação — revise a origem"
          body="O valor observado não corresponde ao esperado. Nenhuma tarifa é sugerida para fechar a diferença."
        />
      ) : null}
      <DetailList
        testID={`${testID}-facts`}
        rows={[
          { label: 'Conta bancária', value: receipt.bankAccountName },
          { label: 'Valor original do recebimento', value: money(receipt.amount) },
          {
            label: 'Valor esperado atual',
            value: money(receipt.expectedAmount),
            provenance: 'calculated',
          },
          {
            label: 'Valor devolvido',
            value: receipt.returnedAmount ? money(receipt.returnedAmount) : null,
          },
          { label: 'Data do evento', value: dayText(receipt.occurredOn) },
          { label: 'Lançado em', value: dayText(receipt.postedOn) },
          {
            label: 'Previsão de chegada',
            value: receipt.plannedArrivalOn ? dayText(receipt.plannedArrivalOn) : null,
          },
          {
            label: 'Provedor',
            value: receipt.providerName
              ? `${receipt.providerName}${receipt.brand ? ` · ${receipt.brand}` : ''}`
              : null,
          },
          {
            label: 'Valor bruto',
            value:
              receipt.grossAllocatedAmount === null || receipt.grossAllocatedAmount === undefined
                ? null
                : money(receipt.grossAllocatedAmount),
          },
          {
            label: 'Taxa confirmada',
            value: receipt.cardBatchId
              ? receipt.feeUnknown ||
                receipt.confirmedFee === null ||
                receipt.confirmedFee === undefined
                ? 'Taxa não informada'
                : money(receipt.confirmedFee)
              : null,
          },
          { label: 'Base da taxa', value: receipt.feeBasis ?? null },
          { label: 'Evidência da taxa', value: receipt.feeEvidence ?? null },
          {
            label: 'Valor observado',
            value:
              receipt.observedNetAmount === null || receipt.observedNetAmount === undefined
                ? null
                : money(receipt.observedNetAmount),
            provenance: 'informed',
          },
          {
            label: 'Diferença sem conciliação',
            value:
              receipt.unmatchedDifference === null || receipt.unmatchedDifference === undefined
                ? null
                : signedMoney(receipt.unmatchedDifference),
          },
          { label: 'Descrição', value: receipt.description ?? null },
          { label: 'Registrado em', value: instantText(receipt.createdAt) },
          { label: 'Versão do recebimento', value: String(receipt.version) },
          { label: 'Versão da evidência de taxa', value: String(receipt.feeEvidenceVersion) },
          { label: 'Identificador', value: receipt.id },
        ]}
      />
      {receipt.allocations.length ? (
        <Disclosure
          label={`Recebíveis deste recebimento (${receipt.allocations.length})`}
          defaultExpanded
          testID={`${testID}-allocations`}
        >
          <View style={{ gap: spacing.stack.sm }}>
            {receipt.allocations.map((allocation) => (
              <View key={allocation.settlementEventId} style={{ gap: spacing.stack.xs }}>
                <AppText variant="helper" selectable>
                  {`${money(allocation.amount)}${allocation.returnedByEventId ? ' · devolvido' : ''}`}
                </AppText>
                <Button
                  label="Abrir transação de origem"
                  role="link"
                  variant="link"
                  testID={`${testID}-allocation-${allocation.transactionId}`}
                  onPress={() => open(transactionPath(allocation.transactionId))}
                />
              </View>
            ))}
          </View>
        </Disclosure>
      ) : null}
      {receipt.feeEvidenceHistory.length ? (
        <Disclosure
          label={`Histórico de evidência de taxa (${receipt.feeEvidenceHistory.length})`}
          defaultExpanded
          testID={`${testID}-fee-history`}
        >
          <View style={{ gap: spacing.stack.sm }}>
            {receipt.feeEvidenceHistory.map((evidence) => (
              <View key={evidence.id} style={{ gap: spacing.stack.xs }}>
                <AppText variant="helper" selectable>
                  {`Versão ${evidence.version} · taxa ${money(evidence.confirmedFee)}${evidence.observedNetAmount === null || evidence.observedNetAmount === undefined ? '' : ` · observado ${money(evidence.observedNetAmount)}`}`}
                </AppText>
                <AppText variant="helper" selectable>
                  {`Evidência de ${dayText(evidence.occurredOn)} · lançada em ${dayText(evidence.postedOn)}`}
                </AppText>
                <AppText variant="helper" selectable>
                  {`${evidence.basis} — ${evidence.evidence} — ${evidence.reason}`}
                </AppText>
              </View>
            ))}
          </View>
        </Disclosure>
      ) : null}
      {receipt.sourceTransactionId ? (
        <Button
          label="Abrir lançamento de origem"
          role="link"
          variant="link"
          testID={`${testID}-source`}
          onPress={() => open(transactionPath(receipt.sourceTransactionId!))}
        />
      ) : null}
      {receipt.bankTransactionId ? (
        <Button
          label="Abrir lançamento no banco"
          role="link"
          variant="link"
          testID={`${testID}-bank-row`}
          onPress={() => open(transactionPath(receipt.bankTransactionId!))}
        />
      ) : null}
      {receipt.returnReceivableTransactionId ? (
        <Button
          label="Abrir cheque devolvido"
          role="link"
          variant="link"
          testID={`${testID}-returned`}
          onPress={() => open(transactionPath(receipt.returnReceivableTransactionId!))}
        />
      ) : null}
    </View>
  );
}

/** Why a confirmation is not offered: what it would confirm could not be read again. */
export const UNREADABLE =
  'Não foi possível reler o que será confirmado. Nada será enviado até ler.';
export { intentBusy, intentLocked } from '@/ledger/common';
