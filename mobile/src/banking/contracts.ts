// Statement verification, receipts, provider batches and bank movements (Mobile M8 Batch C).
// Everything mirrors the shipped .NET contracts (v63 banking): the server proposes matches, owns
// the expectation fingerprint and versions, computes net/expected amounts and refuses a stale
// selection as a whole. The device only repeats returned identities and the manager's own entries —
// it never infers a fee from a difference, splits or groups a line, or picks another candidate.
import {
  type BankMovementKind,
  type RequestBankMatchConfirmJson,
  type RequestBankMovementJson,
  type RequestCardFeeEvidenceJson,
  type RequestCardSettlementJson,
  type ResponseBankMatchProposalJson,
  type ResponseBankMatchProposalsJson,
  type ResponseBankReceiptJson,
  type ResponseBankStatementJson,
  type ResponseBankStatementLineJson,
} from '@loto/api';
import {
  keptDate,
  keptDigits,
  keptFlag,
  keptForm,
  keptId,
  keptOneOf,
  keptText,
} from '@/data/kept-fields';
import type { TypeWithDirection } from '@/ledger/contracts';
import { typedDay, typedLines, typedMoney } from '@/reports/contracts';
import {
  centsFromMoneyDigits,
  daysBetween,
  formatBrl,
  parseCalendarDate,
  wireFromCents,
} from '@loto/core';

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: unknown): value is string =>
  typeof value === 'string' && uuidPattern.test(value);
export const calendarPart = (value: string) => value.slice(0, 10);
/** Entry digits (MoneyInput) as the JSON amount; blank is not an amount. */
export const amountOf = (digits: string): number | null =>
  digits === '' ? null : wireFromCents(centsFromMoneyDigits(digits));
export const positive = (digits: string) => digits !== '' && centsFromMoneyDigits(digits) > 0;
/** Entry digits as displayed money; blank stays blank (never zero). */
export const digitsMoney = (digits: string): string =>
  digits === '' ? 'não informado' : formatBrl(centsFromMoneyDigits(digits));

/* OFX import ----------------------------------------------------------------------------------- */

/** The server's own limits, shown before upload; the server stays the authority. */
export const OFX_MAX_BYTES = 2 * 1024 * 1024;
export const OFX_FORMATS =
  'Extrato bancário em reais: OFX 1.02 (SGML, UTF-8 ou Windows-1252) ou OFX em XML UTF-8, até 2 MB e 5.000 lançamentos.';
export interface PickedStatement {
  readonly name: string;
  readonly size: number | null;
  readonly contentBase64: string;
}
/** Bytes a base64 text holds (padding aware): the size shown when the picker gives none. */
export const base64Bytes = (text: string): number =>
  Math.floor((text.length * 3) / 4) - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);

/* Proposals and selection ---------------------------------------------------------------------- */

export interface LineReview {
  readonly line: ResponseBankStatementLineJson;
  /** Every alternative the server proposed for this line, in returned order. */
  readonly alternatives: readonly ResponseBankMatchProposalJson[];
  /** The server listed the line as unmatched (no candidate), or it has no bank identity. */
  readonly unmatched: boolean;
}
/**
 * The statement's lines with the server's alternatives beside each. A line outside the proposal
 * response (already matched) keeps its own state; nothing is proposed or ranked on the device.
 */
export function reviewLines(
  statement: ResponseBankStatementJson,
  proposals: ResponseBankMatchProposalsJson | null,
): LineReview[] {
  return statement.lines.map((line) => ({
    line,
    alternatives: proposals ? proposals.proposals.filter((p) => p.lineId === line.id) : [],
    unmatched: proposals ? proposals.unmatchedLineIds.includes(line.id) : false,
  }));
}
export type LineState = 'matched' | 'ambiguous' | 'unmatched' | 'candidates' | 'not-proposed';
export function lineState(review: LineReview, proposed: boolean): LineState {
  if (review.line.matched) return 'matched';
  if (review.line.ambiguousIdentity) return 'ambiguous';
  if (!proposed) return 'not-proposed';
  return review.alternatives.length ? 'candidates' : 'unmatched';
}
export const lineStateLabel: Record<LineState, string> = {
  matched: 'Confirmado no extrato',
  ambiguous: 'Identidade bancária ambígua — revise o extrato',
  unmatched: 'Sem conciliação',
  candidates: 'Com propostas do servidor',
  'not-proposed': 'Propostas ainda não pedidas',
};
/** One explicit choice: exactly one full receipt for one full line, as proposed. */
export interface Selection {
  readonly proposal: ResponseBankMatchProposalJson;
}
/** At most one proposal per line and per receipt: a second choice replaces the first for its line. */
export function choose(
  selections: readonly Selection[],
  proposal: ResponseBankMatchProposalJson,
): Selection[] {
  return [
    ...selections.filter(
      (s) => s.proposal.lineId !== proposal.lineId && s.proposal.receiptId !== proposal.receiptId,
    ),
    { proposal },
  ];
}
export const unchoose = (selections: readonly Selection[], lineId: string) =>
  selections.filter((s) => s.proposal.lineId !== lineId);
/** The confirm envelope repeats exactly the displayed identities, versions and fingerprints. */
export function confirmRequest(
  selections: readonly Selection[],
  postedOn: string,
): RequestBankMatchConfirmJson {
  return {
    postedOn,
    items: selections.map(({ proposal }) => ({
      proposalId: proposal.id,
      lineId: proposal.lineId,
      lineVersion: proposal.lineVersion,
      receiptId: proposal.receiptId,
      receiptVersion: proposal.receiptVersion,
      amount: proposal.amount,
      expectationFingerprint: proposal.expectationFingerprint,
    })),
  };
}

/* Receipts ------------------------------------------------------------------------------------- */

/** A typed observation is a positive amount, sent as typed; blank means none was made. */
const observedMissing = (observed: string): string[] =>
  observed === '' || positive(observed) ? [] : ['um valor observado maior que zero (ou vazio)'];
const observedOf = (observed: string) =>
  observed === '' ? {} : { observedNetAmount: amountOf(observed)! };

/** Why a pending receipt cannot be reconciled yet, from its own returned fields. */
export function receiptReview(
  receipt: ResponseBankReceiptJson,
): 'fee-unknown' | 'difference' | null {
  if (receipt.cardBatchId && receipt.feeUnknown) return 'fee-unknown';
  if (
    receipt.unmatchedDifference !== null &&
    receipt.unmatchedDifference !== undefined &&
    receipt.unmatchedDifference !== 0
  )
    return 'difference';
  return null;
}
export const canRecordFeeEvidence = (receipt: ResponseBankReceiptJson) =>
  receipt.status === 'Pending' && !!receipt.cardBatchId;

export interface FeeEvidenceInput {
  readonly fee: string;
  readonly observed: string;
  readonly basis: string;
  readonly evidence: string;
  readonly reason: string;
  readonly occurredOn: string;
  readonly postedOn: string;
}
export function feeEvidenceMissing(input: FeeEvidenceInput): string[] {
  const missing: string[] = [];
  if (input.fee === '') missing.push('o valor da taxa (zero também precisa ser informado)');
  if (!input.basis.trim()) missing.push('a base da taxa');
  if (!input.evidence.trim()) missing.push('a evidência');
  if (!input.reason.trim()) missing.push('o motivo');
  if (!input.occurredOn) missing.push('a data da evidência');
  return [...missing, ...observedMissing(input.observed)];
}
/**
 * The receipt changed under an open fee edit (another manager appended evidence): the edit's
 * request keeps the versions it began with, and nothing is sent until the manager reviews the
 * current one.
 */
export function feeEditMoved(
  base: Pick<ResponseBankReceiptJson, 'version' | 'feeEvidenceVersion'> | null,
  current: Pick<ResponseBankReceiptJson, 'version' | 'feeEvidenceVersion'> | null | undefined,
): boolean {
  return (
    !!base &&
    !!current &&
    (current.version !== base.version || current.feeEvidenceVersion !== base.feeEvidenceVersion)
  );
}
/** Later fee evidence for one pending batch, under the versions the receipt read returned. */
export function feeEvidenceRequest(
  receipt: ResponseBankReceiptJson,
  input: FeeEvidenceInput,
): RequestCardFeeEvidenceJson {
  return {
    batchId: receipt.cardBatchId!,
    receiptVersion: receipt.version,
    expectedFeeEvidenceVersion: receipt.feeEvidenceVersion,
    confirmedFee: amountOf(input.fee) ?? 0,
    // An omitted observation keeps the prior one; nothing is derived from a short payout.
    ...observedOf(input.observed),
    basis: input.basis.trim(),
    evidence: input.evidence.trim(),
    reason: input.reason.trim(),
    occurredOn: input.occurredOn,
    ...(input.postedOn ? { postedOn: input.postedOn } : {}),
  };
}

/* Provider batch ------------------------------------------------------------------------------- */

/** One page of the batch picker (the report's page-size cap). */
export const CLAIM_PAGE_SIZE = 200;
/** The upcoming-settlements report's window cap: `to - from` of at most 366 days. */
export const CLAIM_WINDOW_MAX_DAYS = 366;
/** Why a batch picker's due-date window cannot be read, or null when it can. */
export function claimWindowProblem(window: {
  readonly from: string;
  readonly to: string;
}): string | null {
  const from = parseCalendarDate(window.from);
  const to = parseCalendarDate(window.to);
  if (!from || !to) return 'Informe as duas datas de vencimento.';
  const days = daysBetween(from, to);
  if (days < 0) return 'O vencimento inicial é depois do final.';
  if (days > CLAIM_WINDOW_MAX_DAYS)
    return `O intervalo de vencimentos pode ter no máximo ${CLAIM_WINDOW_MAX_DAYS} dias.`;
  return null;
}

export interface BatchItem {
  readonly transactionId: string;
  /** `Transaction.Version` from the transaction read. */
  readonly transactionVersion: number;
  /** The receivable chain version from the receivable read. */
  readonly expectedVersion: number;
  /** Outstanding at the read; an allocation above it is the server's refusal. */
  readonly outstanding: number;
  /** The manager's own allocation for this claim (entry digits). */
  readonly gross: string;
}
export interface BatchInput {
  readonly externalIdentity: string;
  readonly occurredOn: string;
  readonly planningBasisOn: string;
  readonly postedOn: string;
  readonly feeKnown: boolean;
  readonly fee: string;
  readonly feeBasis: string;
  readonly feeEvidence: string;
  readonly observed: string;
}
/** The batch command's own cap. */
export const BATCH_MAX_ITEMS = 200;
export function batchMissing(input: BatchInput, items: readonly BatchItem[]): string[] {
  const missing: string[] = [];
  if (!items.length) missing.push('ao menos um recebível');
  if (items.length > BATCH_MAX_ITEMS) missing.push(`um lote com até ${BATCH_MAX_ITEMS} recebíveis`);
  if (items.some((item) => !positive(item.gross))) missing.push('o valor de cada recebível');
  if (!input.externalIdentity.trim()) missing.push('a identificação do lote no provedor');
  if (!input.occurredOn) missing.push('a data do evento');
  if (!input.planningBasisOn) missing.push('a data base da previsão');
  if (input.feeKnown) {
    if (input.fee === '') missing.push('o valor da taxa (zero também precisa ser informado)');
    if (!input.feeBasis.trim()) missing.push('a base da taxa');
    if (!input.feeEvidence.trim()) missing.push('a evidência da taxa');
  }
  return [...missing, ...observedMissing(input.observed)];
}
/** The batch command: identities, versions and the manager's amounts; no gross/net formula here. */
export function batchRequest(
  provider: { readonly id: string; readonly version: number },
  input: BatchInput,
  items: readonly BatchItem[],
): RequestCardSettlementJson {
  return {
    providerId: provider.id,
    providerVersion: provider.version,
    externalIdentity: input.externalIdentity.trim(),
    occurredOn: input.occurredOn,
    ...(input.postedOn ? { postedOn: input.postedOn } : {}),
    planningBasisOn: input.planningBasisOn,
    ...(input.feeKnown
      ? {
          confirmedFee: amountOf(input.fee) ?? 0,
          managerConfirmedFee: true,
          feeBasis: input.feeBasis.trim(),
          feeEvidence: input.feeEvidence.trim(),
        }
      : {}),
    ...observedOf(input.observed),
    items: items.map((item) => ({
      transactionId: item.transactionId,
      transactionVersion: item.transactionVersion,
      expectedVersion: item.expectedVersion,
      grossAmount: amountOf(item.gross) ?? 0,
    })),
  };
}

/* Bank movements ------------------------------------------------------------------------------- */

/**
 * Types the contract accepts for one side of a movement: no system role, no instrument, no
 * monthly role, no fiado flag, the required direction and class. A hint only — the server decides.
 */
export function movementTypes(
  types: readonly TypeWithDirection[],
  kind: BankMovementKind,
  side: 'bank' | 'source',
): TypeWithDirection[] {
  const direction = side === 'source' ? 'Out' : kind === 'BankFee' ? 'Out' : 'In';
  const financialClass =
    kind === 'SafeCollection'
      ? 'InternalTransfer'
      : kind === 'CaixaPrizeReimbursement'
        ? 'CaixaAndClientMoney'
        : 'OperatingExpenseAndLoss';
  return types.filter(
    (type) =>
      type.active &&
      !type.systemRole &&
      type.direction === direction &&
      type.financialClass === financialClass &&
      type.settlementInstrument === 'None' &&
      type.monthlyFinancialRole === 'None' &&
      !type.requiresTabAccountAndClient,
  );
}
export interface MovementInput {
  readonly kind: BankMovementKind;
  readonly bankAccountId: string | null;
  readonly safeAccountId: string | null;
  readonly bankTypeId: string | null;
  readonly sourceTypeId: string | null;
  readonly operatorId: string | null;
  readonly amount: string;
  readonly occurredOn: string;
  readonly postedOn: string;
  readonly evidence: string;
  /** The manager states the bank movement was actually observed (reimbursement/fee only). */
  readonly observed: boolean;
}
export function movementMissing(input: MovementInput): string[] {
  const missing: string[] = [];
  if (!input.bankAccountId) missing.push('a conta bancária');
  if (!input.bankTypeId) missing.push('o tipo do lançamento no banco');
  if (input.kind === 'SafeCollection') {
    if (!input.safeAccountId) missing.push('o cofre de origem');
    if (!input.sourceTypeId) missing.push('o tipo da saída do cofre');
  } else if (!input.observed)
    missing.push('a confirmação de que o movimento foi observado no banco');
  if (!input.operatorId) missing.push('quem registrou');
  if (!positive(input.amount)) missing.push('o valor');
  if (!input.occurredOn) missing.push('a data do evento');
  if (!input.evidence.trim()) missing.push('a evidência');
  return missing;
}
export function movementRequest(input: MovementInput): RequestBankMovementJson {
  const collection = input.kind === 'SafeCollection';
  return {
    kind: input.kind,
    bankAccountId: input.bankAccountId!,
    ...(collection
      ? { safeAccountId: input.safeAccountId!, sourceTransactionTypeId: input.sourceTypeId! }
      : {}),
    bankTransactionTypeId: input.bankTypeId!,
    recordedByOperatorId: input.operatorId!,
    amount: amountOf(input.amount) ?? 0,
    occurredOn: input.occurredOn,
    ...(input.postedOn ? { postedOn: input.postedOn } : {}),
    observedBankMovement: !collection,
    evidence: input.evidence.trim(),
  };
}

/* What each form keeps on the device ------------------------------------------------------------ */

// Only what was typed or chosen: never a version, a fingerprint, a proposal or the statement's bytes.
export const isKeptFeeEvidence = keptForm<FeeEvidenceInput>({
  fee: keptDigits,
  observed: keptDigits,
  basis: keptText(500),
  evidence: keptText(1000),
  reason: keptText(500),
  occurredOn: keptDate,
  postedOn: keptDate,
});
export const feeEvidenceText = (input: FeeEvidenceInput) =>
  typedLines([
    ['Taxa conferida', typedMoney(input.fee)],
    ['Base da taxa', input.basis],
    ['Evidência', input.evidence],
    ['Motivo', input.reason],
    ['Data da evidência', typedDay(input.occurredOn)],
    ['Lançar em', typedDay(input.postedOn)],
    ['Valor líquido observado', typedMoney(input.observed)],
  ]);
export const MOVEMENT_KINDS = ['SafeCollection', 'CaixaPrizeReimbursement', 'BankFee'] as const;
export const isKeptMovement = keptForm<MovementInput>({
  kind: keptOneOf(MOVEMENT_KINDS),
  bankAccountId: keptId,
  safeAccountId: keptId,
  bankTypeId: keptId,
  sourceTypeId: keptId,
  operatorId: keptId,
  amount: keptDigits,
  occurredOn: keptDate,
  postedOn: keptDate,
  evidence: keptText(1000),
  observed: keptFlag,
});
export const PROVIDER_INSTRUMENTS = ['CreditCard', 'DebitCard', 'Pix', 'MarketPlace'] as const;
export interface ProviderInput {
  readonly name: string;
  readonly externalIdentity: string;
  readonly bankAccountId: string | null;
  readonly instrument: (typeof PROVIDER_INSTRUMENTS)[number] | null;
  readonly brand: string;
  readonly delayDays: string;
  readonly businessDays: boolean;
}
export const isKeptProvider = keptForm<ProviderInput>({
  name: keptText(100),
  externalIdentity: keptText(100),
  bankAccountId: keptId,
  instrument: keptOneOf([null, ...PROVIDER_INSTRUMENTS]),
  brand: keptText(50),
  delayDays: keptText(3),
  businessDays: keptFlag,
});
/** A batch being put together: its provider, the claims chosen with their typed amounts, its fields. */
export interface KeptBatch {
  readonly providerId: string | null;
  readonly input: BatchInput;
  readonly items: readonly { readonly transactionId: string; readonly gross: string }[];
}
const isKeptBatchInput = keptForm<BatchInput>({
  externalIdentity: keptText(100),
  occurredOn: keptDate,
  planningBasisOn: keptDate,
  postedOn: keptDate,
  feeKnown: keptFlag,
  fee: keptDigits,
  feeBasis: keptText(500),
  feeEvidence: keptText(1000),
  observed: keptDigits,
});
const isKeptClaim = keptForm<KeptBatch['items'][number]>({
  transactionId: isId,
  gross: keptDigits,
});
export const isKeptBatch = keptForm<KeptBatch>({
  providerId: keptId,
  input: isKeptBatchInput,
  items: (value) =>
    Array.isArray(value) && value.length <= BATCH_MAX_ITEMS && value.every(isKeptClaim),
});
export interface IdentityInput {
  readonly bankIdentity: string;
  readonly accountIdentity: string;
}
export const identityText = (input: IdentityInput) =>
  typedLines([
    ['Código do banco (BANKID)', input.bankIdentity],
    ['Conta no extrato (ACCTID)', input.accountIdentity],
  ]);
export const isKeptIdentity = keptForm<IdentityInput>({
  bankIdentity: keptText(100),
  accountIdentity: keptText(100),
});
