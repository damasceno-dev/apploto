// Request composition and presentation helpers for the administration screens. Permissions,
// uniqueness and ranges stay server-owned; these only shape what is sent and shown.
import type {
  Direction,
  FiadoPaymentKind,
  FinancialClass,
  MonthlyFinancialRole,
  RequestCreateClientJson,
  RequestCreateTerminalAccountJson,
  RequestCreateTransactionTypeJson,
  RequestUpdateTransactionTypeJson,
  ResponseAccountJson,
  ResponseBranchUserJson,
  ResponseClientJson,
  ResponseOperatorAccountJson,
  ResponseOperatorJson,
  ResponseProductJson,
  ResponseTransactionTypeJson,
  Role,
  SettlementInstrument,
  SettlementRule,
  TransactionTypeSystemRole,
} from '@loto/api';
import { accountTypeLabels, formatDuration, identifierDigits } from '@loto/core';

/** Optional text is stored as null, never as blanks. */
export const blankToNull = (value: string): string | null => (value.trim() === '' ? null : value);

/* Clients ---------------------------------------------------------------------------------- */

export const clientFields = [
  'name',
  'phone',
  'cpf',
  'cep',
  'address',
  'phoneSecondary',
  'email',
  'notes',
] as const;
export type ClientInput = Readonly<Record<(typeof clientFields)[number], string>>;
export const clientInput = (client: ResponseClientJson | null): ClientInput =>
  Object.fromEntries(clientFields.map((key) => [key, client?.[key] ?? ''])) as ClientInput;
/**
 * The whole record: the server stores every optional field from the request. CPF goes as digits;
 * text the mask cannot hold goes as typed so the server's own validation explains it.
 */
export function clientPayload(input: ClientInput): RequestCreateClientJson {
  return {
    name: input.name,
    phone: input.phone,
    cpf: input.cpf.trim() === '' ? null : identifierDigits(input.cpf),
    cep: blankToNull(input.cep),
    address: blankToNull(input.address),
    phoneSecondary: blankToNull(input.phoneSecondary),
    email: blankToNull(input.email),
    notes: blankToNull(input.notes),
  };
}
const searchable = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
/** Local name search over the complete list (the endpoint has no search filter). */
export function searchClients(clients: readonly ResponseClientJson[], query: string) {
  const needle = searchable(query);
  return needle === ''
    ? clients
    : clients.filter((client) => searchable(client.name).includes(needle));
}
export const countLabel = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/* Operators -------------------------------------------------------------------------------- */

export type LoginState =
  | { readonly kind: 'none' }
  | { readonly kind: 'member'; readonly member: ResponseBranchUserJson }
  | { readonly kind: 'unresolved' };
export function operatorLogin(
  operator: ResponseOperatorJson,
  members: readonly ResponseBranchUserJson[],
): LoginState {
  if (!operator.userId) return { kind: 'none' };
  const member = members.find((row) => row.active && row.userId === operator.userId);
  return member ? { kind: 'member', member } : { kind: 'unresolved' };
}
/** Active memberships not linked to another operator, plus the edited operator's own login. */
export function linkableMembers(
  members: readonly ResponseBranchUserJson[],
  operators: readonly ResponseOperatorJson[],
  editing: string | null,
) {
  const taken = new Set(
    operators.filter((row) => row.id !== editing && row.userId).map((row) => row.userId),
  );
  return members.filter((row) => row.active && !taken.has(row.userId));
}

/* Accounts --------------------------------------------------------------------------------- */

export type AccountKind = 'Terminal' | 'BankAccount' | 'Safe';
export type CashboxPairing = 'new' | 'existing' | 'none';
export interface AccountInput {
  readonly kind: AccountKind;
  readonly name: string;
  readonly institution: string;
  readonly number: string;
  readonly pairing: CashboxPairing;
  readonly tabAccountId: string;
  /** '' lets the server create the Terminal CAIXA reference. */
  readonly terminalId: string;
}
export const emptyAccount: AccountInput = {
  kind: 'Terminal',
  name: '',
  institution: '',
  number: '',
  pairing: 'new',
  tabAccountId: '',
  terminalId: '',
};
/**
 * Exactly one pairing choice reaches the server: a new fiado account sends an explicit `true`, an
 * existing one only its id, and none an explicit `false` (an omitted flag would create one).
 */
export function terminalAccountPayload(input: AccountInput): RequestCreateTerminalAccountJson {
  return {
    name: input.name,
    institution: blankToNull(input.institution),
    number: blankToNull(input.number),
    ...(input.pairing === 'existing'
      ? { existingTabAccountId: input.tabAccountId }
      : { createTabAccount: input.pairing === 'new' }),
    ...(input.terminalId === '' ? {} : { terminalId: input.terminalId }),
  };
}
/** The other side of a caixa ↔ conta fiado pair, or null when unpaired or not pairable. */
export const pairedAccountId = (account: ResponseAccountJson): string | null =>
  (account.type === 'Terminal'
    ? account.tabAccountId
    : account.type === 'Tab'
      ? account.terminalAccountId
      : null) ?? null;
export const unpairedTabs = (accounts: readonly ResponseAccountJson[]) =>
  accounts.filter((row) => row.type === 'Tab' && !row.terminalAccountId);
export const unpairedCashboxes = (accounts: readonly ResponseAccountJson[]) =>
  accounts.filter((row) => row.type === 'Terminal' && !row.tabAccountId);
export const accountDetail = (
  institution: string | null | undefined,
  number: string | null | undefined,
) => [institution, number].filter((value) => !!value && value.trim() !== '').join(' · ') || '—';
/**
 * An account's name for a sentence or an action. A caixa and the conta fiado created with it share
 * the name, so a repeated one also says its type.
 */
export function accountTitle(
  account: Pick<ResponseAccountJson, 'name' | 'type'>,
  accounts: readonly Pick<ResponseAccountJson, 'name' | 'type'>[],
): string {
  return accounts.filter((row) => row.name === account.name).length > 1
    ? `${account.name} (${accountTypeLabels[account.type]})`
    : account.name;
}
/** Active accounts this operator does not hold yet; each grant is its own command. */
export function assignableAccounts(
  accounts: readonly ResponseAccountJson[],
  assigned: readonly ResponseOperatorAccountJson[],
) {
  const held = new Set(assigned.map((row) => row.accountId));
  return accounts.filter((row) => !held.has(row.id));
}

/* Products --------------------------------------------------------------------------------- */

export const isSystemProduct = (product: { readonly name: string }) =>
  product.name.trim() === 'Diferença Caixa';
/** The server's order: DisplayOrder, then id. */
export const countingOrder = (items: readonly ResponseProductJson[]) =>
  [...items].sort(
    (a, b) => a.displayOrder - b.displayOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
export interface ReorderStep {
  readonly id: string;
  readonly name: string;
  readonly from: number;
  readonly to: number;
}
/**
 * The individual `PUT /product/{id}` updates that produce `target` (ids in counting order). Distinct
 * neighbours swap their values; ties are renumbered in steps of 10. Null when `target` is not
 * exactly the current set: one was added or retired since the list was shown.
 */
export function reorderPlan(
  current: readonly ResponseProductJson[],
  target: readonly string[],
): readonly ReorderStep[] | null {
  const byId = new Map(current.map((row) => [row.id, row]));
  const ordered = target.map((id) => byId.get(id)).filter((row) => row !== undefined);
  if (ordered.length !== current.length || new Set(target).size !== current.length) return null;
  const values = countingOrder(current).map((row) => row.displayOrder);
  const distinct = new Set(values).size === values.length;
  const base = Math.max(0, values[0] ?? 0);
  return ordered.flatMap((product, index) => {
    const to = distinct ? values[index]! : base + index * 10;
    return product.displayOrder === to
      ? []
      : [{ id: product.id, name: product.name, from: product.displayOrder, to }];
  });
}
export function moveTarget(
  items: readonly ResponseProductJson[],
  id: string,
  direction: -1 | 1,
): readonly string[] | null {
  const ids = countingOrder(items).map((row) => row.id);
  const index = ids.indexOf(id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= ids.length) return null;
  [ids[index], ids[next]] = [ids[next]!, ids[index]!];
  return ids;
}

/* Settings --------------------------------------------------------------------------------- */

export interface DurationText {
  readonly hours: string;
  readonly minutes: string;
}
export const settingFields = [
  'dailyTargetHours',
  'lunchDeductionOver6H',
  'lunchDeductionOver4H',
] as const;
export type SettingField = (typeof settingFields)[number];
export function durationText(hours: number): DurationText {
  const match = /^(\d+)h (\d{2})min$/.exec(formatDuration(hours));
  return match ? { hours: match[1]!, minutes: match[2]! } : { hours: '', minutes: '' };
}
export type DurationValue =
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'changed'; readonly wire: string; readonly display: string }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'imprecise' };
/**
 * Display units only. The server stores hours with two decimals, so a changed value is sent only
 * when it is exact in hundredths (minutes divisible by 3); anything else is refused here, not rounded.
 */
export function durationValue(loaded: number, input: DurationText): DurationValue {
  const hours = input.hours.trim();
  const minutes = input.minutes.trim();
  if (!/^\d{1,3}$/.test(hours) || !/^\d{1,2}$/.test(minutes) || Number(minutes) > 59)
    return { kind: 'invalid' };
  const total = Number(hours) * 60 + Number(minutes);
  const display = `${Number(hours)}h ${String(Number(minutes)).padStart(2, '0')}min`;
  if (display === formatDuration(loaded)) return { kind: 'unchanged' };
  if (total % 3 !== 0) return { kind: 'imprecise' };
  const hundredths = (total * 5) / 3;
  return {
    kind: 'changed',
    wire: `${Math.floor(hundredths / 100)}.${String(hundredths % 100).padStart(2, '0')}`,
    display,
  };
}

/* Categories and transaction types --------------------------------------------------------- */

/** 'none' is the explicit "not a repayment method"; '' is not chosen yet. */
export type FiadoKindChoice = FiadoPaymentKind | 'none' | '';
export interface TypeInput {
  readonly categoryId: string;
  readonly name: string;
  readonly settlementRule: SettlementRule | '';
  readonly requiresTabAccountAndClient: boolean;
  readonly fiadoPaymentKind: FiadoKindChoice;
  readonly settlementInstrument: SettlementInstrument;
  readonly monthlyFinancialRole: MonthlyFinancialRole;
  readonly financialClass: FinancialClass;
}
export const typeInput = (
  type: ResponseTransactionTypeJson | null,
  categoryId = '',
): TypeInput => ({
  categoryId: type?.categoryId ?? categoryId,
  name: type?.name ?? '',
  settlementRule: type?.settlementRule ?? '',
  requiresTabAccountAndClient: type?.requiresTabAccountAndClient ?? false,
  fiadoPaymentKind: type ? (type.fiadoPaymentKind ?? 'none') : '',
  settlementInstrument: type?.settlementInstrument ?? 'None',
  monthlyFinancialRole: type?.monthlyFinancialRole ?? 'None',
  financialClass: type?.financialClass ?? 'Unclassified',
});
/** The server's rule: an entrada that requires conta fiado and client. */
export const fiadoKindAllowed = (direction: Direction | undefined, requiresTab: boolean) =>
  direction === 'In' && requiresTab;
/** The server's rule: fees only on entrada, Sobra only on saída. */
export function monthlyRoleAllowed(role: MonthlyFinancialRole, direction: Direction | undefined) {
  if (role === 'BolaoServiceFee' || role === 'SpecialDrawServiceFee') return direction === 'In';
  if (role === 'CommercialLeftover') return direction === 'Out';
  return true;
}
/** Every field the form shows is sent, so nothing depends on how the server treats an omission. */
export function typePayload(input: TypeInput): RequestUpdateTransactionTypeJson {
  return {
    name: input.name,
    settlementRule: input.settlementRule as SettlementRule,
    requiresTabAccountAndClient: input.requiresTabAccountAndClient,
    fiadoPaymentKind:
      input.fiadoPaymentKind === 'CountedCash' || input.fiadoPaymentKind === 'NonCash'
        ? input.fiadoPaymentKind
        : null,
    settlementInstrument: input.settlementInstrument,
    monthlyFinancialRole: input.monthlyFinancialRole,
    financialClass: input.financialClass,
  };
}
export const typeCreatePayload = (input: TypeInput): RequestCreateTransactionTypeJson => ({
  categoryId: input.categoryId,
  ...typePayload(input),
});
export const sameType = (
  type: ResponseTransactionTypeJson,
  sent: RequestUpdateTransactionTypeJson,
) =>
  type.name === sent.name.trim() &&
  type.settlementRule === sent.settlementRule &&
  type.requiresTabAccountAndClient === sent.requiresTabAccountAndClient &&
  (type.fiadoPaymentKind ?? null) === (sent.fiadoPaymentKind ?? null) &&
  type.settlementInstrument === sent.settlementInstrument &&
  type.monthlyFinancialRole === sent.monthlyFinancialRole &&
  type.financialClass === sent.financialClass;
/** A classification change affects only rows posted afterwards. */
export const reclassifies = (reference: TypeInput, input: TypeInput) =>
  reference.settlementInstrument !== input.settlementInstrument ||
  reference.monthlyFinancialRole !== input.monthlyFinancialRole ||
  reference.financialClass !== input.financialClass;
const systemCategoryRoles: readonly TransactionTypeSystemRole[] = [
  'FiadoSaleCounterpart',
  'FiadoCashRepaymentCounterpart',
  'SafeDepositIn',
];
/** A category reserved for the system's automatic movements: it takes no types of its own. */
export const isSystemCategory = (id: string, types: readonly ResponseTransactionTypeJson[]) =>
  types.some(
    (type) =>
      type.categoryId === id && type.systemRole && systemCategoryRoles.includes(type.systemRole),
  );
/** Deactivation is refused while the category holds any system type. */
export const hostsSystemType = (id: string, types: readonly ResponseTransactionTypeJson[]) =>
  types.some((type) => type.categoryId === id && type.systemRole);

/* Branch members --------------------------------------------------------------------------- */

/** An Admin assigns any role; a Manager never Admin. */
export const assignableRoles = (actor: Role): readonly Role[] =>
  actor === 'Admin'
    ? ['Admin', 'Manager', 'Member']
    : actor === 'Manager'
      ? ['Manager', 'Member']
      : [];
/** Why this member's access cannot be changed by this person, or null when it can. */
export function memberProtection(
  actor: Role,
  actorUserId: string | undefined,
  member: ResponseBranchUserJson,
  members: readonly ResponseBranchUserJson[],
): string | null {
  if (member.userId === actorUserId)
    return 'Você não pode alterar o próprio cargo nem remover o próprio acesso.';
  if (actor !== 'Admin' && member.role === 'Admin')
    return 'Somente um administrador pode alterar ou remover o acesso de um administrador.';
  if (
    member.role === 'Admin' &&
    members.filter((row) => row.active && row.role === 'Admin').length <= 1
  )
    return 'Esta é a única pessoa administradora ativa da filial. Promova outra pessoa a administrador antes.';
  return null;
}
