import { requestTier } from './request-tier';
import { isApiError, isOutcomeUncertain, type ApiErrorCode } from '@loto/api';
import { UnreadableReceiptError } from './sent-text';
export interface ActionFailure {
  readonly kind:
    'not-sent' | 'uncertain' | 'auth-refused' | 'rate-limited' | 'conflict' | 'rejected';
  readonly messages: readonly string[];
  readonly recovery: string;
  readonly retryAfter: string | null;
  /** The server's stable refusal code (spec §6.15), when it sent one: decisions read this. */
  readonly code?: string | null;
  /**
   * A refusal about the server's current state (any 409 that is not busy coordination or a locked
   * period): nothing is sent again until it is read again. It claims nothing about why.
   */
  readonly rereadFirst?: boolean;
}

/** Coordination held elsewhere for longer than the server waits: nothing changed, try again. */
export const BUSY_CODES: readonly ApiErrorCode[] = [
  'SECURITY_COORDINATION_BUSY',
  'SETTING_LOCK_MONTH_COORDINATION_BUSY',
  'DAILYCLOSE_LEDGER_COORDINATION_BUSY',
  'ACCOUNT_PAIRING_COORDINATION_BUSY',
  'IDEMPOTENCY_COORDINATION_BUSY',
  'TIMEENTRY_COORDINATION_BUSY',
];
/** A closed period: reading again changes nothing, the date has to change. */
export const LOCKED_CODES: readonly ApiErrorCode[] = [
  'TRANSACTION_DATE_LOCKED',
  'DAILYCLOSE_LOCK_DATE_VIOLATION',
  'TIMEENTRY_DATE_LOCKED',
  'SESSION_LOCKED_SUCCESSOR',
  'OPENING_DISCREPANCY_LOCKED',
  'SETTLEMENT_POSTED_ON_LOCKED',
  'TRANSACTION_TYPE_RECLASSIFY_LOCKED_PERIOD',
  'PEOPLE_PERIOD_LOCKED',
];
/**
 * The refusals that mean what the screen shows is out of date (the server's concurrency answers,
 * spec §6.15). Every stale write the server can refuse carries one of these codes.
 */
export const STALE_CODES: readonly ApiErrorCode[] = [
  'DAILYCLOSE_STALE_WRITE',
  'TRANSACTION_STALE_WRITE',
  'TRANSACTION_PLAN_STALE_WRITE',
  'SETTING_STALE_WRITE',
  'SESSION_STALE_WRITE',
  'SESSION_HANDOVER_STALE',
  'SESSION_CONFIRMATION_STALE',
  'OPENING_DISCREPANCY_STALE',
  'OPENING_COUNT_STALE',
  'CHEQUE_STALE_VERSION',
  'TRANSACTION_TYPE_RECLASSIFY_STALE',
  'PEOPLE_STALE',
  'GOLIVE_IMPORT_STALE',
  'TIMEENTRY_STALE_WRITE',
  'INVITATION_CHANGED',
];
/**
 * A 409 whose code says what the screen shows is out of date. Only those codes lead to reading
 * again; any other 409, with another code or none, is a refusal shown with the server's own words.
 */
export function staleConflict(error: unknown): boolean {
  if (!isApiError(error) || !error.dispatched || error.status !== 409) return false;
  const code = error.errorCode as ApiErrorCode | null;
  return code !== null && STALE_CODES.includes(code);
}
/**
 * A 409 refusal about the server's current state, with or without a code (busy coordination and
 * locked periods aside): the screen sends nothing again until it reads again. Unlike
 * `staleConflict`, it does not say the data changed; it only keeps a blind resend from happening.
 */
export function serverStateRefusal(error: unknown): boolean {
  if (!isApiError(error) || !error.dispatched || error.status !== 409) return false;
  const code = error.errorCode as ApiErrorCode | null;
  return code === null || !(BUSY_CODES.includes(code) || LOCKED_CODES.includes(code));
}
/**
 * A write that may have been applied, so its outcome is unknown: sent and not answered, answered with
 * a server error, or answered 2xx with a body that could not be read or without one.
 */
export function outcomeUnknown(error: unknown): boolean {
  return (
    error instanceof UnreadableReceiptError ||
    isOutcomeUncertain(error) ||
    (isApiError(error) &&
      error.dispatched &&
      error.method !== 'GET' &&
      error.kind === 'invalid-response')
  );
}
export function refusedWrite(error: unknown) {
  return (
    isApiError(error) &&
    error.dispatched &&
    error.method !== 'GET' &&
    error.status === 401 &&
    requestTier(error.method, error.path) === 'branch'
  );
}
export const writeRefusal = 'Nada foi salvo. Confira os dados e envie novamente.';
export function actionFailure(error: unknown): ActionFailure {
  const messages = isApiError(error)
    ? error.errorMessages
    : error instanceof UnreadableReceiptError
      ? [error.message]
      : [];
  const retryAfter = isApiError(error) ? (error.headers?.get('retry-after') ?? null) : null;
  const code = isApiError(error) ? error.errorCode : null;
  if (outcomeUnknown(error))
    return {
      kind: 'uncertain',
      messages,
      retryAfter,
      code,
      recovery: 'Não foi possível confirmar se a ação foi concluída.',
    };
  const kind =
    !isApiError(error) || !error.dispatched
      ? 'not-sent'
      : error.status === 401 || error.status === 403
        ? 'auth-refused'
        : error.status === 429
          ? 'rate-limited'
          : staleConflict(error)
            ? 'conflict'
            : 'rejected';
  const busy = !!code && BUSY_CODES.includes(code as ApiErrorCode);
  return {
    kind,
    messages,
    retryAfter,
    code,
    rereadFirst: serverStateRefusal(error),
    recovery: refusedWrite(error)
      ? writeRefusal
      : kind === 'conflict'
        ? 'Recarregue e confira os dados antes de continuar.'
        : busy
          ? 'Nada foi alterado. Tente novamente em instantes.'
          : messages.length
            ? ''
            : 'Não foi possível concluir a ação. Verifique sua conexão e tente novamente.',
  };
}
