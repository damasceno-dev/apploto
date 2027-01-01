import {
  isApiError,
  postBankMovement,
  postBankStatementConfirm,
  postCardSettlement,
  postCardSettlementFeeEvidence,
  postChequeCustody,
  postChequeDeposit,
  postChequeTransactionIdConvertToFiado,
  postChequeTransactionIdRepresent,
  postChequeTransactionIdReturn,
  postTransaction,
  postTransactionInstallment,
  postTransactionFiadoPayment,
  postTransactionSafeDeposit,
  type RequestBankMatchConfirmJson,
  type RequestBankMovementJson,
  type RequestCardFeeEvidenceJson,
  type RequestCardSettlementJson,
  type RequestChequeConvertToFiadoJson,
  type RequestChequeCustodyJson,
  type RequestChequeDepositJson,
  type RequestChequeRepresentJson,
  type RequestChequeReturnJson,
  type RequestCreateTransactionJson,
  type RequestCreateTransactionInstallmentJson,
  type RequestReceiveFiadoPaymentJson,
  type RequestSafeDepositJson,
  type ApiRequestOptions,
} from '@loto/api';
import type { SessionEngine } from '../session/engine';
import { SessionSupersededError } from '../session/types';
import type { ScopedDeviceStore, StorageScope } from '../storage/scoped';
import { validFinancialPayload } from './request-shape';
import { assertDeviceSafe } from '../storage/privacy';
import { actionFailure, type ActionFailure } from './failures';
import { readableReceipt, UnreadableReceiptError } from './sent-text';

/**
 * Every contract-idempotent financial command (`Idempotency-Key`, deterministic replay). Cheque
 * return/re-present/conversion address one cheque in the path: `target` is part of the intent.
 */
export type FinancialIntent =
  | { operation: 'transaction'; payload: RequestCreateTransactionJson; target?: null }
  | { operation: 'installment'; payload: RequestCreateTransactionInstallmentJson; target?: null }
  | { operation: 'fiado-payment'; payload: RequestReceiveFiadoPaymentJson; target?: null }
  | { operation: 'safe-deposit'; payload: RequestSafeDepositJson; target?: null }
  | { operation: 'cheque-custody'; payload: RequestChequeCustodyJson; target?: null }
  | { operation: 'cheque-deposit'; payload: RequestChequeDepositJson; target?: null }
  | { operation: 'cheque-return'; payload: RequestChequeReturnJson; target: string }
  | { operation: 'cheque-represent'; payload: RequestChequeRepresentJson; target: string }
  | { operation: 'cheque-convert'; payload: RequestChequeConvertToFiadoJson; target: string }
  // Mobile M8 banking commands: same durable, contract-idempotent protocol (body-level versions are
  // part of the idempotent request; a replay returns the stored response).
  | { operation: 'bank-movement'; payload: RequestBankMovementJson; target?: null }
  | { operation: 'card-settlement'; payload: RequestCardSettlementJson; target?: null }
  | { operation: 'card-fee-evidence'; payload: RequestCardFeeEvidenceJson; target?: null }
  | { operation: 'bank-match-confirm'; payload: RequestBankMatchConfirmJson; target?: null };
/** What is sent, and the id of the send whose mark its form's text carries (none: no text kept). */
export type SentIntent = FinancialIntent & { readonly textId?: string };
const targeted = new Set(['cheque-return', 'cheque-represent', 'cheque-convert']);
export interface OperationRecord {
  readonly operation: FinancialIntent['operation'];
  /** The path resource (cheque transaction id) for targeted commands; absent otherwise. */
  readonly target?: string | null;
  readonly key: string;
  readonly payloadJson: string;
  readonly status: 'pending' | ActionFailure['kind'];
  readonly dispatches: number;
  readonly everUncertain: boolean;
  readonly firstServerMs: number | null;
  /** The send whose mark the form's text carries (absent or null: none). */
  readonly textId?: string | null;
}
export type OperationOutcome =
  | { kind: 'confirmed'; data: unknown; deviceRecordCleared: boolean; textId: string | null }
  | { kind: 'failed'; failure: ActionFailure; record: OperationRecord }
  | {
      kind:
        | 'paused'
        | 'in-flight'
        | 'nothing-to-retry'
        | 'storage-unreadable'
        | 'reconcile'
        | 'unresolved'
        | 'cancelled';
    };
export type Reconciliation = 'confirmed' | 'not-executed' | 'unresolved';
const operations = new Set([
  'transaction',
  'installment',
  'fiado-payment',
  'safe-deposit',
  'cheque-custody',
  'cheque-deposit',
  'cheque-return',
  'cheque-represent',
  'cheque-convert',
  'bank-movement',
  'card-settlement',
  'card-fee-evidence',
  'bank-match-confirm',
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isOperationRecord(value: unknown): value is OperationRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as OperationRecord;
  if (
    !operations.has(record.operation) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.key) ||
    typeof record.payloadJson !== 'string' ||
    ![
      'pending',
      'not-sent',
      'uncertain',
      'auth-refused',
      'rate-limited',
      'conflict',
      'rejected',
    ].includes(record.status) ||
    !Number.isSafeInteger(record.dispatches) ||
    record.dispatches < 1 ||
    typeof record.everUncertain !== 'boolean' ||
    (record.status === 'uncertain' && !record.everUncertain) ||
    !(
      record.firstServerMs === null ||
      (typeof record.firstServerMs === 'number' && Number.isFinite(record.firstServerMs))
    ) ||
    !(
      record.textId === undefined ||
      record.textId === null ||
      (typeof record.textId === 'string' && uuidPattern.test(record.textId))
    ) ||
    (targeted.has(record.operation)
      ? typeof record.target !== 'string' || !uuidPattern.test(record.target)
      : record.target !== undefined && record.target !== null)
  )
    return false;
  try {
    const payload = JSON.parse(record.payloadJson);
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
    assertDeviceSafe(payload);
    return validFinancialPayload(record.operation, payload);
  } catch {
    return false;
  }
}
function send(record: OperationRecord, options: ApiRequestOptions) {
  const headers = { 'Idempotency-Key': record.key };
  switch (record.operation) {
    case 'transaction':
      return postTransaction(
        JSON.parse(record.payloadJson) as RequestCreateTransactionJson,
        headers,
        options,
      );
    case 'installment':
      return postTransactionInstallment(
        JSON.parse(record.payloadJson) as RequestCreateTransactionInstallmentJson,
        headers,
        options,
      );
    case 'fiado-payment':
      return postTransactionFiadoPayment(
        JSON.parse(record.payloadJson) as RequestReceiveFiadoPaymentJson,
        headers,
        options,
      );
    case 'safe-deposit':
      return postTransactionSafeDeposit(
        JSON.parse(record.payloadJson) as RequestSafeDepositJson,
        headers,
        options,
      );
    case 'cheque-custody':
      return postChequeCustody(
        JSON.parse(record.payloadJson) as RequestChequeCustodyJson,
        headers,
        options,
      );
    case 'cheque-deposit':
      return postChequeDeposit(
        JSON.parse(record.payloadJson) as RequestChequeDepositJson,
        headers,
        options,
      );
    case 'cheque-return':
      return postChequeTransactionIdReturn(
        record.target!,
        JSON.parse(record.payloadJson) as RequestChequeReturnJson,
        headers,
        options,
      );
    case 'cheque-represent':
      return postChequeTransactionIdRepresent(
        record.target!,
        JSON.parse(record.payloadJson) as RequestChequeRepresentJson,
        headers,
        options,
      );
    case 'cheque-convert':
      return postChequeTransactionIdConvertToFiado(
        record.target!,
        JSON.parse(record.payloadJson) as RequestChequeConvertToFiadoJson,
        headers,
        options,
      );
    case 'bank-movement':
      return postBankMovement(
        JSON.parse(record.payloadJson) as RequestBankMovementJson,
        headers,
        options,
      );
    case 'card-settlement':
      return postCardSettlement(
        JSON.parse(record.payloadJson) as RequestCardSettlementJson,
        headers,
        options,
      );
    case 'card-fee-evidence':
      return postCardSettlementFeeEvidence(
        JSON.parse(record.payloadJson) as RequestCardFeeEvidenceJson,
        headers,
        options,
      );
    case 'bank-match-confirm':
      return postBankStatementConfirm(
        JSON.parse(record.payloadJson) as RequestBankMatchConfirmJson,
        headers,
        options,
      );
  }
}
/** Explicit user continuation only: there is no reconnect flush, automatic mutation retry or queue. */
export class FinancialOperation {
  private active = false;
  private readonly client;
  constructor(
    private readonly engine: SessionEngine,
    private readonly store: ScopedDeviceStore,
    private readonly scope: StorageScope,
    private readonly resource: string,
    private readonly uuid: () => string,
    private readonly dispatch: typeof send = send,
  ) {
    this.client = engine.client();
  }
  async submit(intent: SentIntent): Promise<OperationOutcome> {
    return this.execute(intent);
  }
  async verifyAndRetry(): Promise<OperationOutcome> {
    return this.execute(null);
  }
  /**
   * The retained record for this resource, read without dispatching, minting a key or changing it:
   * after a restart a `pending` record means its outcome is unknown.
   */
  async inspect(): Promise<
    | { status: 'none' }
    | { status: 'corrupt' }
    | { status: 'found'; record: OperationRecord; unknown: boolean }
  > {
    try {
      this.store.assert(this.scope);
    } catch {
      return { status: 'none' };
    }
    const loaded = await this.store.read('operation', this.scope, this.resource, isOperationRecord);
    if (loaded.status === 'found')
      return {
        status: 'found',
        record: loaded.value,
        unknown: loaded.value.status === 'pending' || loaded.value.everUncertain,
      };
    return loaded.status === 'corrupt' ? { status: 'corrupt' } : { status: 'none' };
  }
  /** Explicit loss acknowledgement after a fresh supported-resource/manual outcome check.
   * A missing listing row alone is not proof of non-execution. Never dispatches or mints a key.
   */
  async discardAfterReconciliation(
    checkOutcome: (record: Readonly<OperationRecord>) => Promise<Reconciliation>,
    confirmDiscard: boolean,
  ): Promise<'discarded' | 'unresolved' | 'in-flight' | 'nothing-to-discard' | 'paused'> {
    if (!confirmDiscard) return 'unresolved';
    const key = this.store.key('operation', this.scope, this.resource);
    const release = this.store.claimOperation(key);
    if (!release) return 'in-flight';
    try {
      await this.engine.refresh();
      this.store.assert(this.scope);
      if (this.engine.getSnapshot().writesPaused) return 'paused';
      const loaded = await this.store.read(
        'operation',
        this.scope,
        this.resource,
        isOperationRecord,
      );
      if (loaded.status === 'none') return 'nothing-to-discard';
      if (loaded.status !== 'found') return 'unresolved';
      const original = JSON.stringify(loaded.value);
      const outcome = await checkOutcome(Object.freeze({ ...loaded.value }));
      this.store.assert(this.scope);
      if (outcome !== 'confirmed' && outcome !== 'not-executed') return 'unresolved';
      await this.engine.refresh();
      this.store.assert(this.scope);
      if (this.engine.getSnapshot().writesPaused) return 'paused';
      return await this.store.exclusive(async () => {
        const current = await this.store.read(
          'operation',
          this.scope,
          this.resource,
          isOperationRecord,
        );
        if (current.status !== 'found' || JSON.stringify(current.value) !== original)
          return 'unresolved';
        await this.store.storage.removeItem(key);
        this.store.assert(this.scope);
        return 'discarded';
      });
    } finally {
      release();
    }
  }
  /**
   * Nothing left the device: its record goes back to what it was before this attempt, whatever the
   * session is now. Left as it is, it would read as a request whose outcome is unknown. A device that
   * cannot put it back keeps that reading, the safe one.
   */
  private async putBack(key: string, before: string | null | undefined) {
    // What the record held before could not be read: it is left as it is (the safe reading).
    if (before === undefined) return;
    try {
      await this.store.exclusive(() =>
        before === null
          ? this.store.storage.removeItem(key)
          : this.store.storage.setItem(key, before),
      );
    } catch {
      // Verified with its own key next time: a replay, never a second write.
    }
  }
  private async execute(intent: SentIntent | null): Promise<OperationOutcome> {
    if (this.active) return { kind: 'in-flight' };
    if (this.engine.getSnapshot().writesPaused) return { kind: 'paused' };
    try {
      this.store.assert(this.scope);
    } catch {
      return { kind: 'cancelled' };
    }
    const release = this.store.claimOperation(
      this.store.key('operation', this.scope, this.resource),
    );
    if (!release) return { kind: 'in-flight' };
    this.active = true;
    try {
      const prepared = await this.store.exclusive(
        async (): Promise<OperationRecord | OperationOutcome> => {
          const loaded = await this.store.read(
            'operation',
            this.scope,
            this.resource,
            isOperationRecord,
          );
          if (loaded.status === 'corrupt') return { kind: 'storage-unreadable' };
          let record = loaded.status === 'found' ? loaded.value : null;
          if (record?.status === 'pending')
            record = { ...record, status: 'uncertain', everUncertain: true };
          if (intent) {
            assertDeviceSafe(intent.payload);
            if (!validFinancialPayload(intent.operation, intent.payload))
              throw new RangeError('Invalid financial request shape');
            const payloadJson = JSON.stringify(intent.payload);
            const target = targeted.has(intent.operation) ? (intent.target ?? null) : null;
            if (targeted.has(intent.operation) && (!target || !uuidPattern.test(target)))
              throw new RangeError('Invalid financial command target');
            if (
              record &&
              (record.operation !== intent.operation ||
                record.payloadJson !== payloadJson ||
                (record.target ?? null) !== target)
            ) {
              if (
                record.everUncertain ||
                !['not-sent', 'rejected', 'auth-refused', 'rate-limited', 'conflict'].includes(
                  record.status,
                )
              )
                return { kind: 'unresolved' };
              record = null;
            }
            if (!record)
              record = {
                operation: intent.operation,
                ...(target ? { target } : {}),
                key: this.uuid(),
                payloadJson,
                status: 'pending',
                dispatches: 0,
                everUncertain: false,
                firstServerMs: null,
                textId: intent.textId ?? null,
              };
            // The same request sent again from a text marked now: that mark is the one it carries.
            else if (intent.textId) record = { ...record, textId: intent.textId };
          }
          return record ?? { kind: 'nothing-to-retry' };
        },
      );
      if ('kind' in prepared) return prepared;
      await this.engine.refresh();
      if (
        this.engine.getSnapshot().scope !== this.scope.generation &&
        !prepared.everUncertain &&
        intent?.textId
      ) {
        await this.store
          .rollbackUnsent(this.scope, this.resource, null, null, intent.textId)
          .catch(() => undefined);
        return { kind: 'cancelled' };
      }
      this.store.assert(this.scope);
      if (this.engine.getSnapshot().writesPaused) return { kind: 'paused' };
      const now = this.engine.serverNow();
      if (
        prepared.everUncertain &&
        (prepared.firstServerMs === null ||
          now === null ||
          now < prepared.firstServerMs ||
          now - prepared.firstServerMs >= 23 * 3600000)
      )
        return { kind: 'reconcile' };
      const pending: OperationRecord = {
        ...prepared,
        status: 'pending',
        dispatches: prepared.dispatches + 1,
        firstServerMs: prepared.dispatches === 0 ? now : prepared.firstServerMs,
      };
      if (!isOperationRecord(pending)) throw new RangeError('Invalid operation record');
      const key = this.store.key('operation', this.scope, this.resource);
      // What the record held before this attempt; undefined while it has not been read. A record the
      // device could not read is never taken for an empty one: that would remove its original key.
      let before: string | null | undefined = undefined;
      try {
        await this.store.exclusive(async () => {
          before = await this.store.storage.getItem(key);
          await this.store.write('operation', this.scope, this.resource, pending);
        });
        this.store.assert(this.scope);
      } catch (error) {
        await this.putBack(key, before);
        throw error;
      }
      if (this.engine.getSnapshot().writesPaused) {
        await this.putBack(key, before);
        return { kind: 'paused' };
      }
      let response: Awaited<ReturnType<typeof send>>;
      try {
        response = await this.dispatch(pending, { client: this.client });
        // A 2xx without what it registered is not a receipt: unknown, and verified with its key.
        if (!readableReceipt(response)) throw new UnreadableReceiptError();
      } catch (error) {
        if (isApiError(error) && !error.dispatched && before !== undefined) {
          await this.store
            .rollbackUnsent(
              this.scope,
              this.resource,
              pending.key,
              before,
              pending.everUncertain ? null : intent?.textId,
            )
            .catch(() => undefined);
          if (this.engine.getSnapshot().scope !== this.scope.generation)
            return { kind: 'cancelled' };
          return { kind: 'paused' };
        }
        const failure = actionFailure(error);
        const failed: OperationRecord = {
          ...pending,
          status: failure.kind,
          everUncertain: pending.everUncertain || failure.kind === 'uncertain',
        };
        try {
          this.store.assert(this.scope);
          await this.store.exclusive(() =>
            this.store.write('operation', this.scope, this.resource, failed),
          );
        } catch {
          if (
            error instanceof SessionSupersededError ||
            this.engine.getSnapshot().scope !== this.scope.generation
          )
            return { kind: 'cancelled' };
          // The request left: its outcome is what it is, whatever the device could write after it.
          // The record kept before the dispatch is still there and reads as unknown next time.
        }
        return { kind: 'failed', failure, record: failed };
      }
      this.store.assert(this.scope);
      // A storage acknowledgement failure is NOT a server rejection. Keep the durable record
      // and report the known result separately; a second create remains blocked by that record.
      try {
        await this.store.exclusive(() =>
          this.store.storage.removeItem(this.store.key('operation', this.scope, this.resource)),
        );
      } catch {
        return {
          kind: 'confirmed',
          data: response,
          deviceRecordCleared: false,
          textId: pending.textId ?? null,
        };
      }
      this.store.assert(this.scope);
      return {
        kind: 'confirmed',
        data: response,
        deviceRecordCleared: true,
        textId: pending.textId ?? null,
      };
    } finally {
      this.active = false;
      release();
    }
  }
}
