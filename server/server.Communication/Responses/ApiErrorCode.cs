namespace server.Communication.Responses;

/// <summary>
/// Stable machine code of a refusal a client has to act on (spec §6.15 <i>Error codes</i>). Each member is named after
/// the server message it identifies, so the code survives a change of the pt-BR text; the message itself stays the
/// text a client shows. Refusals outside this list carry no code. New members may appear: a client treats an unknown
/// code as no code.
/// </summary>
public enum ApiErrorCode
{
    // A version the client holds is no longer current: reload, then decide again.
    DAILYCLOSE_STALE_WRITE,
    TRANSACTION_STALE_WRITE,
    TRANSACTION_PLAN_STALE_WRITE,
    SETTING_STALE_WRITE,
    SESSION_STALE_WRITE,
    SESSION_HANDOVER_STALE,
    SESSION_CONFIRMATION_STALE,
    OPENING_DISCREPANCY_STALE,
    OPENING_COUNT_STALE,
    CHEQUE_STALE_VERSION,
    TRANSACTION_TYPE_RECLASSIFY_STALE,
    PEOPLE_STALE,
    GOLIVE_IMPORT_STALE,
    TIMEENTRY_STALE_WRITE,

    // The date is in a locked month: nothing a retry can change.
    TRANSACTION_DATE_LOCKED,
    DAILYCLOSE_LOCK_DATE_VIOLATION,
    TIMEENTRY_DATE_LOCKED,
    SESSION_LOCKED_SUCCESSOR,
    OPENING_DISCREPANCY_LOCKED,
    SETTLEMENT_POSTED_ON_LOCKED,
    TRANSACTION_TYPE_RECLASSIFY_LOCKED_PERIOD,
    PEOPLE_PERIOD_LOCKED,

    // Another command holds the same coordination: nothing was written, a later retry may pass.
    SECURITY_COORDINATION_BUSY,
    SETTING_LOCK_MONTH_COORDINATION_BUSY,
    DAILYCLOSE_LEDGER_COORDINATION_BUSY,
    ACCOUNT_PAIRING_COORDINATION_BUSY,
    IDEMPOTENCY_COORDINATION_BUSY,
    TIMEENTRY_COORDINATION_BUSY,

    // The same Idempotency-Key was already used with a different request.
    IDEMPOTENCY_KEY_PAYLOAD_CONFLICT,

    // Close editing.
    DAILYCLOSE_NOT_EDITABLE,
    DAILYCLOSE_ITEM_PRODUCT_NOT_FOUND,

    // Account entry, invitations and onboarding.
    SECURITY_TOKEN_INVALID,
    GOOGLE_LINK_PROOF_REQUIRED,
    ONBOARDING_REQUEST_CONFLICT,
    INVITATION_MEMBERSHIP_EXISTS,
    INVITATION_EMAIL_MISMATCH,
    INVITATION_ALREADY_ACCEPTED,
    INVITATION_CANCELLED,
    INVITATION_CHANGED,
    INVITATION_NOT_PENDING,
    INVITATION_TARGET_UNAVAILABLE,
    DELETE_HANDOVER,
    DELETE_CUSTODY,
    DELETE_LAST_ADMIN,
    DELETE_LAST_PLATFORM_OPERATOR,
}
