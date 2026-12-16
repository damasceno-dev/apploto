// Employee statement, pay items, commission, hour bank and special draws (Mobile M8 Batch D).
// The .NET People contracts (v67) own every total, the commission proposal and its calculation id,
// precision, periods, locks and the revision chain. The device composes typed requests from what
// the manager entered and the exact identities/versions the server returned; it never derives a
// deduction, a payment, a wage conversion or a commission amount.
import {
  type HourBankEntryKind,
  type PayItemKind,
  type RequestCommissionRuleJson,
  type RequestCommissionSourceJson,
  type RequestHourBankEntryJson,
  type RequestPayCategoryJson,
  type RequestPayItemJson,
  type RequestSpecialDrawAllocationJson,
  type RequestSpecialDrawJson,
  type ResponseCommissionRuleJson,
  type ResponseEmployeeCommissionJson,
  type ResponseHourBankEntryJson,
  type ResponsePayCategoryJson,
  type ResponsePayItemJson,
  type ResponseSpecialDrawAllocationJson,
  type ResponseSpecialDrawJson,
  type ResponseSpecialFeeSourceJson,
} from '@loto/api';
import { calendarDateFromParts, centsFromMoneyDigits, formatBrl, wireFromCents } from '@loto/core';
import {
  keptDate,
  keptDigits,
  keptFlag,
  keptForm,
  keptId,
  keptOneOf,
  keptText,
  type FieldCheck,
} from '@/data/kept-fields';
import { typedDay, typedLines, typedMoney } from '@/reports/contracts';

export const calendarPart = (value: string) => value.slice(0, 10);
export const monthStart = (year: number, month: number) => calendarDateFromParts(year, month, 1);
export const amountOf = (digits: string): number | null =>
  digits === '' ? null : wireFromCents(centsFromMoneyDigits(digits));
export const positive = (digits: string) => digits !== '' && centsFromMoneyDigits(digits) > 0;
export const digitsMoney = (digits: string) =>
  digits === '' ? 'não informado' : formatBrl(centsFromMoneyDigits(digits));
export const uuidIn = (text: string): string[] =>
  [...text.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)].map(
    (m) => m[0],
  );

/* Revision chains ------------------------------------------------------------------------------ */

interface Chained {
  readonly id: string;
  readonly previousId?: string | null;
}
/** Records nobody revised yet (the current version of each chain). */
export function heads<T extends Chained>(rows: readonly T[]): T[] {
  const replaced = new Set(rows.map((r) => r.previousId).filter(Boolean));
  return rows.filter((r) => !replaced.has(r.id));
}
/** The chain of one record, newest first, from the full returned history. */
export function chainOf<T extends Chained>(rows: readonly T[], id: string): T[] {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const chain: T[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.push(current);
    current = current.previousId ? byId.get(current.previousId) : undefined;
  }
  return chain;
}
/** The current head of the chain that contains `id` (following successors). */
export function headOf<T extends Chained>(rows: readonly T[], id: string): T | null {
  const successor = new Map(rows.filter((r) => r.previousId).map((r) => [r.previousId!, r]));
  let current = rows.find((r) => r.id === id) ?? null;
  const seen = new Set<string>();
  while (current && successor.has(current.id) && !seen.has(current.id)) {
    seen.add(current.id);
    current = successor.get(current.id)!;
  }
  return current;
}

/* Common evidence ------------------------------------------------------------------------------ */

export interface Evidence {
  readonly postedOn: string;
  readonly reason: string;
  readonly evidence: string;
}
export function evidenceMissing(input: Evidence): string[] {
  const missing: string[] = [];
  if (!input.postedOn) missing.push('a data de lançamento');
  if (!input.reason.trim()) missing.push('o motivo');
  if (!input.evidence.trim()) missing.push('a evidência');
  return missing;
}
const evidenceOf = (input: Evidence) => ({
  postedOn: input.postedOn,
  reason: input.reason.trim(),
  evidence: input.evidence.trim(),
});

/* Pay items ------------------------------------------------------------------------------------ */

export interface PayItemInput extends Evidence {
  readonly categoryId: string | null;
  readonly kind: PayItemKind | null;
  readonly amount: string;
  readonly sourceDate: string;
  readonly deductionPolicy: string;
}
export function payItemMissing(input: PayItemInput): string[] {
  const missing: string[] = [];
  if (!input.categoryId || !input.kind) missing.push('a categoria');
  if (!positive(input.amount)) missing.push('o valor');
  if (!input.sourceDate) missing.push('a data de origem');
  if (input.kind === 'Deduction' && !input.deductionPolicy.trim())
    missing.push('a política do desconto');
  return [...missing, ...evidenceMissing(input)];
}
/** A new pay item for the selected employee and source month. */
export function payItemRequest(
  operatorId: string,
  sourceMonth: string,
  input: PayItemInput,
): RequestPayItemJson {
  return {
    operatorId,
    categoryId: input.categoryId!,
    sourceMonth,
    sourceDate: input.sourceDate,
    amount: amountOf(input.amount) ?? 0,
    kind: input.kind!,
    ...(input.kind === 'Deduction' ? { deductionPolicy: input.deductionPolicy.trim() } : {}),
    ...evidenceOf(input),
  };
}
/** A correction or cancellation keeps the item's identity and appends a revision. */
export function payItemRevision(
  prior: ResponsePayItemJson,
  change: {
    readonly amount: string;
    readonly cancelled: boolean;
    readonly deductionPolicy: string;
  } & Evidence,
): RequestPayItemJson {
  return {
    operatorId: prior.operatorId,
    categoryId: prior.categoryId,
    sourceMonth: prior.sourceMonth,
    sourceDate: prior.sourceDate,
    amount: change.cancelled ? prior.amount : (amountOf(change.amount) ?? 0),
    kind: prior.kind,
    ...(prior.kind === 'Deduction'
      ? { deductionPolicy: change.deductionPolicy.trim() || prior.deductionPolicy || '' }
      : {}),
    cancelled: change.cancelled,
    ...(prior.commissionCalculationId
      ? { commissionCalculationId: prior.commissionCalculationId }
      : {}),
    previousId: prior.id,
    ...evidenceOf(change),
  };
}
/** Records the exact commission the statement proposed (its calculation id and amount). */
export function commissionRequest(
  operatorId: string,
  sourceMonth: string,
  calculation: { readonly calculationId: string; readonly amount: number },
  categoryId: string,
  sourceDate: string,
  input: Evidence,
  prior: ResponsePayItemJson | null,
): RequestPayItemJson {
  return {
    operatorId,
    categoryId: prior?.categoryId ?? categoryId,
    sourceMonth,
    sourceDate: prior?.sourceDate ?? sourceDate,
    amount: calculation.amount,
    kind: 'Addition',
    commissionCalculationId: calculation.calculationId,
    ...(prior ? { previousId: prior.id } : {}),
    ...evidenceOf(input),
  };
}
/**
 * The recorded commission the manager may revise toward the statement's proposal, or null: the
 * current head of the month's commission chain in the loaded history, while the server asks for
 * reconciliation toward a calculated, positive proposal. A cancelled head is terminal — the server
 * refuses both its revision and a new recording for that month — so it is never offered.
 */
export function revisableCommission<T extends Chained & { readonly cancelled: boolean }>(
  commission: Pick<
    ResponseEmployeeCommissionJson,
    'requiresReconciliation' | 'calculationId' | 'proposedAmount' | 'recordedPayItemId'
  >,
  history: readonly T[] | null,
): T | null {
  if (
    !history ||
    !commission.recordedPayItemId ||
    !commission.requiresReconciliation ||
    !commission.calculationId ||
    (commission.proposedAmount ?? 0) <= 0
  )
    return null;
  const head = heads(history).find((r) => r.id === commission.recordedPayItemId);
  return head && !head.cancelled ? head : null;
}

/* Pay categories ------------------------------------------------------------------------------- */

export interface CategoryInput extends Evidence {
  readonly name: string;
  readonly kind: PayItemKind | null;
  readonly enabled: boolean;
}
export function categoryMissing(input: CategoryInput): string[] {
  const missing: string[] = [];
  if (!input.name.trim()) missing.push('o nome');
  if (!input.kind) missing.push('o tipo');
  return [...missing, ...evidenceMissing(input)];
}
export const categoryRequest = (
  input: CategoryInput,
  prior?: ResponsePayCategoryJson | null,
): RequestPayCategoryJson => ({
  name: input.name.trim(),
  kind: prior?.kind ?? input.kind!,
  enabled: input.enabled,
  ...(prior ? { previousId: prior.id } : {}),
  ...evidenceOf(input),
});

/* Commission rules and sources ----------------------------------------------------------------- */

export interface RuleInput extends Evidence {
  readonly effectiveFrom: string;
  readonly effectiveTo: string;
  readonly ratePercent: string;
  readonly includeBolaoFee: boolean;
  readonly includeSpecialFee: boolean;
  readonly includeExplicitSources: boolean;
  readonly enabled: boolean;
}
/** Up to four decimals, 0–100, with a comma or a dot; the exact text is sent as typed. */
export function rateValue(text: string): string | null {
  const normalized = text.trim().replace(',', '.');
  if (!/^\d{1,3}(?:\.\d{1,4})?$/.test(normalized)) return null;
  const [whole] = normalized.split('.');
  if (Number(whole) > 100 || (Number(whole) === 100 && /\.\d*[1-9]/.test(normalized))) return null;
  return normalized;
}
export function ruleMissing(input: RuleInput): string[] {
  const missing: string[] = [];
  if (!input.effectiveFrom) missing.push('o início da vigência');
  if (!input.effectiveTo) missing.push('o fim da vigência');
  if (rateValue(input.ratePercent) === null) missing.push('a taxa (0 a 100, até 4 casas)');
  if (!input.includeBolaoFee && !input.includeSpecialFee && !input.includeExplicitSources)
    missing.push('ao menos uma base');
  return [...missing, ...evidenceMissing(input)];
}
export const ruleRequest = (
  operatorId: string,
  input: RuleInput,
  prior?: ResponseCommissionRuleJson | null,
): RequestCommissionRuleJson => ({
  operatorId,
  effectiveFrom: input.effectiveFrom,
  effectiveTo: input.effectiveTo,
  ratePercent: rateValue(input.ratePercent)!,
  includeBolaoFee: input.includeBolaoFee,
  includeSpecialFee: input.includeSpecialFee,
  includeExplicitSources: input.includeExplicitSources,
  enabled: input.enabled,
  ...(prior ? { previousId: prior.id } : {}),
  ...evidenceOf(input),
});
export const SOURCE_ROLES = ['BolaoLeftover', 'EnteredPrize'] as const;
export const sourceRoleLabels: Record<(typeof SOURCE_ROLES)[number], string> = {
  BolaoLeftover: 'Sobra de Bolão',
  EnteredPrize: 'Prêmio informado',
};
export interface SourceInput extends Evidence {
  readonly sourceDate: string;
  readonly amount: string;
  readonly negative: boolean;
  readonly externalIdentity: string;
  readonly sourceRole: (typeof SOURCE_ROLES)[number] | null;
}
export function sourceMissing(input: SourceInput): string[] {
  const missing: string[] = [];
  if (!input.sourceDate) missing.push('a data de origem');
  if (input.amount === '') missing.push('o valor (zero comprovado também é informado)');
  if (!input.externalIdentity.trim()) missing.push('a identificação externa');
  if (!input.sourceRole) missing.push('o papel da origem');
  return [...missing, ...evidenceMissing(input)];
}
export const sourceRequest = (
  operatorId: string,
  input: SourceInput,
  prior?: { readonly id: string } | null,
): RequestCommissionSourceJson => {
  const amount = amountOf(input.amount) ?? 0;
  return {
    operatorId,
    sourceDate: input.sourceDate,
    signedAmount: input.negative ? -amount : amount,
    externalIdentity: input.externalIdentity.trim(),
    sourceRole: input.sourceRole!,
    ...(prior ? { previousId: prior.id } : {}),
    ...evidenceOf(input),
  };
};

/* Hour bank ------------------------------------------------------------------------------------ */

export const HOUR_KINDS = [
  'Opening',
  'Payment',
  'Adjustment',
] as const satisfies readonly HourBankEntryKind[];
export const hourKindAction: Record<HourBankEntryKind, string> = {
  Opening: 'Saldo inicial comprovado',
  Payment: 'Pagamento de horas',
  Adjustment: 'Ajuste de horas',
};
/**
 * Hours and minutes as the exact decimal-hours text the server stores (up to 4 decimals). Only
 * minute counts divisible by 3 are exact in 4 decimals; others are refused rather than rounded.
 * Nothing typed is nothing informed, never zero hours.
 */
export function hoursValue(hours: string, minutes: string, negative: boolean): string | null {
  if (hours === '' && minutes === '') return null;
  if (!/^\d{1,5}$/.test(hours || '0') || !/^\d{1,2}$/.test(minutes || '0')) return null;
  const m = Number(minutes || '0');
  if (m > 59 || m % 3 !== 0) return null;
  const total = Number(hours || '0') * 60 + m;
  // total / 60 hours = total * 500 / 3 ten-thousandths, an integer when total % 3 === 0.
  const tenThousandths = (total * 500) / 3;
  const whole = Math.floor(tenThousandths / 10000);
  const fraction = String(tenThousandths % 10000)
    .padStart(4, '0')
    .replace(/0+$/, '');
  const text = fraction ? `${whole}.${fraction}` : String(whole);
  return total === 0 ? '0' : `${negative ? '-' : ''}${text}`;
}
export interface HourInput extends Evidence {
  readonly kind: HourBankEntryKind | null;
  readonly hours: string;
  readonly minutes: string;
  readonly negative: boolean;
  readonly sourceDate: string;
  readonly externalIdentity: string;
}
/** What the typed hours of a movement lack: a value, and for anything but an opening, not zero. */
export function hoursMissing(
  kind: HourBankEntryKind | null,
  input: Pick<HourInput, 'hours' | 'minutes' | 'negative'>,
): string[] {
  const value = hoursValue(input.hours, input.minutes, kind === 'Payment' || input.negative);
  if (value === null) return ['as horas (minutos múltiplos de 3)'];
  return value === '0' && kind !== 'Opening' ? ['uma quantidade de horas diferente de zero'] : [];
}
export function hourMissing(input: HourInput): string[] {
  const missing: string[] = [];
  if (!input.kind) missing.push('o tipo de movimentação');
  missing.push(...hoursMissing(input.kind, input));
  if (!input.sourceDate) missing.push('a data de origem');
  if (input.kind === 'Opening' && !input.externalIdentity.trim())
    missing.push('a identificação externa do saldo inicial');
  return [...missing, ...evidenceMissing(input)];
}
export const hourRequest = (operatorId: string, input: HourInput): RequestHourBankEntryJson => ({
  operatorId,
  kind: input.kind!,
  sourceDate: input.sourceDate,
  // A payment always reduces the bank: its hours are negative by contract.
  signedHours: hoursValue(input.hours, input.minutes, input.kind === 'Payment' || input.negative)!,
  externalIdentity: input.externalIdentity.trim(),
  ...evidenceOf(input),
});
export const hourRevision = (
  prior: ResponseHourBankEntryJson,
  change: {
    readonly hours: string;
    readonly minutes: string;
    readonly negative: boolean;
    readonly cancelled: boolean;
  } & Evidence,
): RequestHourBankEntryJson => ({
  operatorId: prior.operatorId,
  kind: prior.kind,
  sourceDate: prior.sourceDate,
  signedHours: change.cancelled
    ? prior.signedHours
    : hoursValue(change.hours, change.minutes, prior.kind === 'Payment' || change.negative)!,
  cancelled: change.cancelled,
  externalIdentity: prior.externalIdentity,
  previousId: prior.id,
  ...evidenceOf(change),
});

/* Special draws -------------------------------------------------------------------------------- */

export interface DrawInput extends Evidence {
  readonly name: string;
  readonly modality: string;
  readonly contest: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly prize: string;
  readonly enabled: boolean;
}
export function drawMissing(input: DrawInput): string[] {
  const missing: string[] = [];
  if (!input.name.trim()) missing.push('o nome');
  if (!input.modality.trim()) missing.push('a modalidade');
  if (!input.contest.trim()) missing.push('o concurso');
  if (!input.periodFrom || !input.periodTo) missing.push('o período');
  else if (input.periodTo < input.periodFrom) missing.push('um período em ordem');
  if (input.prize === '') missing.push('o prêmio (zero também é informado)');
  return [...missing, ...evidenceMissing(input)];
}
export const drawRequest = (
  input: DrawInput,
  prior?: ResponseSpecialDrawJson | null,
): RequestSpecialDrawJson => ({
  name: input.name.trim(),
  modality: input.modality.trim(),
  contest: input.contest.trim(),
  periodFrom: input.periodFrom,
  periodTo: input.periodTo,
  prize: amountOf(input.prize) ?? 0,
  enabled: input.enabled,
  ...(prior ? { previousId: prior.id } : {}),
  ...evidenceOf(input),
});
/** A new allocation on the exact official source an existing allocation already identifies. */
export const allocationRequest = (
  drawId: string,
  source: Pick<
    AllocationSource,
    'sessionId' | 'sessionFieldEffectId' | 'sourceRevision' | 'sourceDate'
  >,
  amount: string,
  input: Evidence,
): RequestSpecialDrawAllocationJson => ({
  drawId,
  sessionId: source.sessionId,
  sessionFieldEffectId: source.sessionFieldEffectId,
  sourceRevision: source.sourceRevision,
  sourceDate: calendarPart(source.sourceDate),
  amount: amountOf(amount) ?? 0,
  ...evidenceOf(input),
});
export const allocationRevision = (
  prior: ResponseSpecialDrawAllocationJson,
  change: { readonly amount: string; readonly cancelled: boolean } & Evidence,
): RequestSpecialDrawAllocationJson => ({
  drawId: prior.drawId,
  sessionId: prior.sessionId,
  sessionFieldEffectId: prior.sessionFieldEffectId,
  sourceRevision: prior.sourceRevision,
  sourceDate: calendarPart(prior.sourceDate),
  amount: change.cancelled ? prior.amount : (amountOf(change.amount) ?? 0),
  cancelled: change.cancelled,
  previousId: prior.id,
  ...evidenceOf(change),
});
/** The supported read contracts do not expose the Tarifa Especial source identity of a turno. */
/** Where a distribution starts: the fee is read in the statement of whoever recorded its session. */
export const SPECIAL_SOURCE =
  'A primeira distribuição de uma tarifa começa no demonstrativo do funcionário, em Sorteios especiais: lá estão as tarifas de cada sessão. Aqui ficam as distribuições já registradas.';

/* Special fees of a statement ------------------------------------------------------------------ */

/** The statement a fee is read from. */
export interface FeeStatement {
  readonly operatorId: string;
  /** `YYYY-MM`. */
  readonly month: string;
}
/** The fee a distribution targets, as it stands now (a registered allocation names the same fields). */
export interface AllocationSource {
  readonly recordId: string;
  readonly sessionId: string;
  readonly sessionFieldEffectId: string;
  readonly sourceRevision: number;
  readonly sourceDate: string;
  readonly sourceValue: number;
  /** Set when it was chosen in a statement rather than from a registered allocation. */
  readonly statement: FeeStatement | null;
}
/** A new distribution always targets the present fee, never the figures of the statement's date. */
export const feeSource = (
  fee: ResponseSpecialFeeSourceJson,
  statement: FeeStatement,
): AllocationSource => ({
  recordId: fee.sessionFieldEffectId,
  sessionId: fee.sessionId,
  sessionFieldEffectId: fee.sessionFieldEffectId,
  sourceRevision: fee.currentRevision,
  sourceDate: fee.sourceDate,
  sourceValue: fee.currentValue,
  statement,
});
export const allocationSource = (from: ResponseSpecialDrawAllocationJson): AllocationSource => ({
  recordId: from.id,
  sessionId: from.sessionId,
  sessionFieldEffectId: from.sessionFieldEffectId,
  sourceRevision: from.sourceRevision,
  sourceDate: from.sourceDate,
  sourceValue: from.sourceValue,
  statement: null,
});
/** The fee was revised after the statement's date: its present figures are shown beside the old. */
export const feeChanged = (fee: ResponseSpecialFeeSourceJson) =>
  fee.currentRevision !== fee.revision || fee.currentValue !== fee.value;
/** Official now and not wholly distributed; the server still decides every total. */
export const feeDistributable = (fee: ResponseSpecialFeeSourceJson) =>
  fee.currentOfficial && fee.currentValue > fee.currentAllocatedAmount;

/* What each editor keeps on the device --------------------------------------------------------- */

// What was typed and which record it is about; never a version, a calculation or a proposal.
const evidenceFields = {
  postedOn: keptDate,
  reason: keptText(500),
  evidence: keptText(1000),
} satisfies Record<keyof Evidence, FieldCheck>;
const evidenceLines = (input: Evidence): [string, string][] => [
  ['Lançar em', typedDay(input.postedOn)],
  ['Motivo', input.reason],
  ['Evidência', input.evidence],
];
const keptMonth: FieldCheck = (value) =>
  typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const PAY_KINDS = ['Addition', 'Deduction'] as const;
export const PAY_FORMS = ['new', 'correct', 'cancel', 'commission', 'commission-correct'] as const;
export interface KeptPay extends PayItemInput {
  readonly form: (typeof PAY_FORMS)[number];
  /** The month of the statement the form was opened in (`YYYY-MM`). */
  readonly month: string;
  readonly recordId: string | null;
}
export const isKeptPay = keptForm<KeptPay>({
  form: keptOneOf(PAY_FORMS),
  month: keptMonth,
  recordId: keptId,
  categoryId: keptId,
  kind: keptOneOf([null, ...PAY_KINDS]),
  amount: keptDigits,
  sourceDate: keptDate,
  deductionPolicy: keptText(1000),
  ...evidenceFields,
});
/** What a pay form kept, in words; a category is only known by the current history. */
export const payText = (kept: KeptPay, category: string | null) =>
  typedLines([
    ['Categoria', category ?? ''],
    ['Valor', typedMoney(kept.amount)],
    ['Data de origem', typedDay(kept.sourceDate)],
    ['Política do desconto', kept.deductionPolicy],
    ...evidenceLines(kept),
  ]);
export const HOUR_FORMS = ['new', 'correct', 'cancel'] as const;
export interface KeptHours extends HourInput {
  readonly form: (typeof HOUR_FORMS)[number];
  readonly recordId: string | null;
}
export const isKeptHours = keptForm<KeptHours>({
  form: keptOneOf(HOUR_FORMS),
  recordId: keptId,
  kind: keptOneOf([null, ...HOUR_KINDS]),
  hours: keptText(5),
  minutes: keptText(2),
  negative: keptFlag,
  sourceDate: keptDate,
  externalIdentity: keptText(200),
  ...evidenceFields,
});
export const hoursText = (kept: KeptHours) =>
  typedLines([
    ['Movimentação', kept.kind ? hourKindAction[kept.kind] : ''],
    [
      'Horas',
      kept.hours || kept.minutes
        ? `${kept.negative ? '−' : ''}${kept.hours || '0'}h${kept.minutes.padStart(2, '0')}`
        : '',
    ],
    ['Data de origem', kept.form === 'new' ? typedDay(kept.sourceDate) : ''],
    ['Identificação externa', kept.externalIdentity],
    ...evidenceLines(kept),
  ]);
const isKeptCategory = keptForm<CategoryInput>({
  name: keptText(200),
  kind: keptOneOf([null, ...PAY_KINDS]),
  enabled: keptFlag,
  ...evidenceFields,
});
const isKeptRule = keptForm<RuleInput>({
  effectiveFrom: keptDate,
  effectiveTo: keptDate,
  ratePercent: keptText(9),
  includeBolaoFee: keptFlag,
  includeSpecialFee: keptFlag,
  includeExplicitSources: keptFlag,
  enabled: keptFlag,
  ...evidenceFields,
});
const isKeptSource = keptForm<SourceInput>({
  sourceDate: keptDate,
  amount: keptDigits,
  negative: keptFlag,
  externalIdentity: keptText(200),
  sourceRole: keptOneOf([null, ...SOURCE_ROLES]),
  ...evidenceFields,
});
/**
 * One text for every employee's screen, like the one unresolved write: a category belongs to the whole
 * branch (no employee), a rule or a base to the employee it was typed for.
 */
interface KeptConfigOf<F extends string, I> {
  readonly form: F;
  readonly operatorId: string | null;
  readonly recordId: string | null;
  readonly input: I;
}
export type KeptConfig =
  | KeptConfigOf<'category', CategoryInput>
  | KeptConfigOf<'rule', RuleInput>
  | KeptConfigOf<'source', SourceInput>;
const isKeptConfigOf = (form: KeptConfig['form'], input: FieldCheck) =>
  keptForm<KeptConfigOf<string, unknown>>({
    form: keptOneOf([form]),
    operatorId:
      form === 'category' ? (value) => value === null : (value) => !!value && keptId(value),
    recordId: keptId,
    input,
  });
const keptConfigForms = [
  isKeptConfigOf('category', isKeptCategory),
  isKeptConfigOf('rule', isKeptRule),
  isKeptConfigOf('source', isKeptSource),
];
export const isKeptConfig = (value: unknown): value is KeptConfig =>
  keptConfigForms.some((valid) => valid(value));
export const configText = (kept: KeptConfig) =>
  kept.form === 'category'
    ? typedLines([
        ['Nome', kept.input.name],
        ['Situação', kept.input.enabled ? 'ativa' : 'desativada'],
        ...evidenceLines(kept.input),
      ])
    : kept.form === 'rule'
      ? typedLines([
          [
            'Vigência',
            kept.input.effectiveFrom || kept.input.effectiveTo
              ? `${typedDay(kept.input.effectiveFrom) || '—'} a ${typedDay(kept.input.effectiveTo) || '—'}`
              : '',
          ],
          ['Taxa', kept.input.ratePercent && `${kept.input.ratePercent}%`],
          [
            'Bases',
            [
              kept.input.includeBolaoFee ? 'Tarifa Bolão' : '',
              kept.input.includeSpecialFee ? 'Tarifa Especial' : '',
              kept.input.includeExplicitSources ? 'bases explícitas' : '',
            ]
              .filter(Boolean)
              .join(', '),
          ],
          ['Situação', kept.input.enabled ? 'ativa' : 'desativada'],
          ...evidenceLines(kept.input),
        ])
      : typedLines([
          ['Papel da origem', kept.input.sourceRole ? sourceRoleLabels[kept.input.sourceRole] : ''],
          [
            'Valor',
            kept.input.amount &&
              `${kept.input.negative ? '−' : ''}${typedMoney(kept.input.amount)}`,
          ],
          ['Data de origem', typedDay(kept.input.sourceDate)],
          ['Identificação externa', kept.input.externalIdentity],
          ...evidenceLines(kept.input),
        ]);
export interface AllocationInput extends Evidence {
  readonly drawId: string | null;
  readonly amount: string;
}
const isKeptDraw = keptForm<DrawInput>({
  name: keptText(200),
  modality: keptText(200),
  contest: keptText(200),
  periodFrom: keptDate,
  periodTo: keptDate,
  prize: keptDigits,
  enabled: keptFlag,
  ...evidenceFields,
});
const isKeptAllocation = keptForm<AllocationInput>({
  drawId: keptId,
  amount: keptDigits,
  ...evidenceFields,
});
export const DRAW_FORMS = ['draw', 'retire', 'allocate', 'correct', 'cancel'] as const;
export interface KeptDraws {
  readonly form: (typeof DRAW_FORMS)[number];
  readonly recordId: string | null;
  readonly draw: DrawInput;
  readonly allocation: AllocationInput;
  /** The statement a first distribution was opened from: its fee is read there again. */
  readonly statement?: FeeStatement;
}
const isKeptStatement = keptForm<FeeStatement>({
  operatorId: (value) => value !== null && keptId(value),
  month: keptMonth,
});
const isKeptDrawsBase = keptForm<Omit<KeptDraws, 'statement'>>({
  form: keptOneOf(DRAW_FORMS),
  recordId: keptId,
  draw: isKeptDraw,
  allocation: isKeptAllocation,
});
export const isKeptDraws = (value: unknown): value is KeptDraws => {
  if (typeof value !== 'object' || value === null || !('statement' in value))
    return isKeptDrawsBase(value);
  const { statement, ...base } = value;
  return isKeptStatement(statement) && isKeptDrawsBase(base);
};
export const drawsText = ({ form, draw, allocation }: KeptDraws) =>
  form === 'draw'
    ? typedLines([
        ['Nome', draw.name],
        ['Modalidade', draw.modality],
        ['Concurso', draw.contest],
        ['Início do período', typedDay(draw.periodFrom)],
        ['Fim do período', typedDay(draw.periodTo)],
        ['Prêmio', typedMoney(draw.prize)],
        ...evidenceLines(draw),
      ])
    : form === 'retire'
      ? typedLines(evidenceLines(draw))
      : typedLines([['Valor', typedMoney(allocation.amount)], ...evidenceLines(allocation)]);
