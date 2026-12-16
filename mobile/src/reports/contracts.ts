// Reports & month lock request composition and presentation rules (Mobile M8). Everything here
// mirrors the shipped .NET contracts (v68 candidate): the server owns totals, aging, FIFO netting,
// variance, lock readiness and classification. The device only parses retained filters, composes
// the endpoint's own query fields and routes returned identities — it never sums a page, nets debt
// with credit, derives a balance or decides that a month may be locked.
import {
  type DailyCloseStatus,
  type FinancialClass,
  type ReceivableCutoffBasis,
  type ResponseMonthlyReconciliationBlockerJson,
  type ResponseMonthlyReconciliationJson,
  type SettlementInstrument,
} from '@loto/api';
import {
  addDays,
  addMonths,
  calendarDateFromParts,
  calendarDateParts,
  centsFromMoneyDigits,
  daysBetween,
  daysInMonth,
  formatBrl,
  formatDate,
  formatMonthField,
  formatMonthYear,
  parseCalendarDate,
  type CalendarDate,
} from '@loto/core';
import { neverLocked } from '@/data/lock-date';

/* Retained filters ---------------------------------------------------------------------------- */

/** `YYYY-MM-DD` of an API business date (`…T00:00:00` or plain); never parsed as an instant. */
export const calendarPart = (value: string) => value.slice(0, 10);
export const dateOf = (value: string | null | undefined): CalendarDate | null =>
  value ? parseCalendarDate(calendarPart(value)) : null;
export const dayText = (value: string | null | undefined): string => {
  const date = dateOf(value);
  return date ? formatDate(date) : '—';
};

/* What a form kept, in words: only what was typed, as it was typed. */
export const typedLines = (lines: readonly (readonly [label: string, value: string])[]) =>
  lines.filter(([, value]) => value.trim() !== '').map(([label, value]) => `${label}: ${value}`);
/** Money entry digits; blank is nothing typed, never zero. */
export const typedMoney = (digits: string) =>
  digits === '' ? '' : formatBrl(centsFromMoneyDigits(digits));
export const typedDay = (date: string) => (date === '' ? '' : dayText(date));

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: unknown): value is string =>
  typeof value === 'string' && uuidPattern.test(value);
/** A retained id filter: absent, or a well-formed id. A malformed value is `invalid`, never dropped silently. */
export function idParam(raw: string | undefined): string | null | 'invalid' {
  if (raw === undefined || raw === '') return null;
  return isId(raw) ? raw : 'invalid';
}

/** The page sizes the report pagers offer; the server accepts 1–200 and owns the refusal. */
export const PAGE_SIZES = [25, 50, 100, 200] as const;
export const DEFAULT_PAGE_SIZE = 50;
export function pageParam(raw: string | undefined): number {
  const page = Number(raw);
  return raw !== undefined && Number.isSafeInteger(page) && page >= 1 ? page : 1;
}
export function pageSizeParam(raw: string | undefined): number {
  const size = Number(raw);
  return (PAGE_SIZES as readonly number[]).includes(size) ? size : DEFAULT_PAGE_SIZE;
}

export interface Window {
  readonly from: CalendarDate;
  readonly to: CalendarDate;
}
/** The server's own cap: `DateTo − DateFrom ≤ 366` with inclusive endpoints, in order. */
export const windowAllowed = (from: CalendarDate, to: CalendarDate): boolean => {
  const days = daysBetween(from, to);
  return days >= 0 && days <= 366;
};
export type WindowDefault = 'today' | 'month-to-date' | 'next-14';
/**
 * Retained explicit dates, or the catalog default derived from the BRANCH day. Explicit dates that
 * are malformed, inverted or wider than the cap are `null`: the screen says so and reads nothing.
 */
export function windowParam(
  today: CalendarDate,
  from: string | undefined,
  to: string | undefined,
  fallback: WindowDefault,
): Window | null {
  if (from !== undefined || to !== undefined) {
    const start = from ? parseCalendarDate(from) : null;
    const end = to ? parseCalendarDate(to) : null;
    return start && end && windowAllowed(start, end) ? { from: start, to: end } : null;
  }
  if (fallback === 'today') return { from: today, to: today };
  if (fallback === 'next-14') return { from: today, to: addDays(today, 13) };
  const { year, month } = calendarDateParts(today);
  return { from: calendarDateFromParts(year, month, 1), to: today };
}
export const windowText = (window: Window) =>
  window.from === window.to
    ? formatDate(window.from)
    : `${formatDate(window.from)} a ${formatDate(window.to)}`;

export interface MonthRef {
  readonly year: number;
  readonly month: number;
}
/** The contract's own range (years 2000–2100, months 1–12); a later month is the server's 400. */
export const monthAllowed = ({ year, month }: MonthRef): boolean =>
  Number.isInteger(year) &&
  Number.isInteger(month) &&
  year >= 2000 &&
  year <= 2100 &&
  month >= 1 &&
  month <= 12;
export const monthOf = (date: CalendarDate): MonthRef => {
  const { year, month } = calendarDateParts(date);
  return { year, month };
};
/** Both retained fields or neither (the branch's current month); anything else is `null`. */
export function monthParam(
  today: CalendarDate,
  year: string | undefined,
  month: string | undefined,
): MonthRef | null {
  if (year === undefined && month === undefined) return monthOf(today);
  if (!year || !month || !/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month)) return null;
  const ref = { year: Number(year), month: Number(month) };
  return monthAllowed(ref) ? ref : null;
}
export function shiftMonth({ year, month }: MonthRef, delta: number): MonthRef {
  const next = monthOf(addMonths(calendarDateFromParts(year, month, 1), delta));
  return next;
}
export const monthWindow = ({ year, month }: MonthRef): Window => ({
  from: calendarDateFromParts(year, month, 1),
  to: calendarDateFromParts(year, month, daysInMonth(year, month)),
});
/** `YYYY-MM`. */
export const monthKey = ({ year, month }: MonthRef) => `${year}-${String(month).padStart(2, '0')}`;
export const monthText = ({ year, month }: MonthRef) => formatMonthYear(year, month);
export const monthFieldText = ({ year, month }: MonthRef) => formatMonthField(year, month);
export const sameMonth = (a: MonthRef, b: MonthRef) => a.year === b.year && a.month === b.month;
export const compareMonth = (a: MonthRef, b: MonthRef) =>
  a.year !== b.year ? a.year - b.year : a.month - b.month;
/** A posting cutoff inside the selected month (or absent: the server's own default). */
export function cutoffParam(raw: string | undefined): CalendarDate | null | 'invalid' {
  if (raw === undefined || raw === '') return null;
  return parseCalendarDate(raw) ?? 'invalid';
}

export const INSTRUMENTS = ['Cheque', 'CreditCard', 'DebitCard', 'Pix', 'MarketPlace'] as const;
export type InstrumentFilter = (typeof INSTRUMENTS)[number];
/** `None` is not a filter: **Todos** omits the field. */
export function instrumentParam(raw: string | undefined): InstrumentFilter | null | 'invalid' {
  if (raw === undefined || raw === '') return null;
  return (INSTRUMENTS as readonly string[]).includes(raw) ? (raw as InstrumentFilter) : 'invalid';
}
export const CUTOFF_BASES = [
  'Posted',
  'Occurred',
] as const satisfies readonly ReceivableCutoffBasis[];
export function basisParam(raw: string | undefined): ReceivableCutoffBasis {
  return raw === 'Occurred' ? 'Occurred' : 'Posted';
}
export const FINANCIAL_CLASSES = [
  'Unclassified',
  'CaixaAndClientMoney',
  'ShopFeesAndIncome',
  'OperatingExpenseAndLoss',
  'InternalTransfer',
  'CashDifference',
] as const satisfies readonly FinancialClass[];
export function classParam(raw: string | undefined): FinancialClass | null | 'invalid' {
  if (raw === undefined || raw === '') return null;
  return (FINANCIAL_CLASSES as readonly string[]).includes(raw)
    ? (raw as FinancialClass)
    : 'invalid';
}

/** Query string from defined fields only (stable order as given). */
export function query(fields: Readonly<Record<string, string | number | null | undefined>>) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(fields))
    if (value !== null && value !== undefined && value !== '') q.set(key, String(value));
  return q.size ? '?' + q.toString() : '';
}

/* Drill-down destinations --------------------------------------------------------------------- */

/** Status-routed close: only Submitted is approvable; Approved opens the same review read-only. */
export function closePath(dailyCloseId: string, status: DailyCloseStatus): string {
  switch (status) {
    case 'Submitted':
    case 'Approved':
      return `/gestao/conferencia/${dailyCloseId}`;
    case 'Draft':
      return `/fechamentos/${dailyCloseId}`;
    case 'Rejected':
      return `/fechamentos/${dailyCloseId}/correcao`;
  }
}
export const closeLinkLabel = (status: DailyCloseStatus) =>
  status === 'Submitted'
    ? 'Conferir'
    : status === 'Draft'
      ? 'Fechar dia'
      : status === 'Rejected'
        ? 'Corrigir e reenviar'
        : 'Ver conferência';
export const transactionPath = (id: string) => `/transacoes/${id}`;
export const planPath = (originTransactionId: string) =>
  `/transacoes/cheque-pre-datado/${originTransactionId}`;
export const statementPath = (clientId: string, to?: string | null) =>
  `/clientes/${clientId}/extrato` + query({ to });
export const paymentPath = (clientId: string) => `/clientes/${clientId}/receber`;
export const queuePath = (date: string) => '/gestao/fila' + query({ date });
export const ledgerPath = (accountId: string | null, window?: Window | null, page?: number) =>
  '/relatorios/movimento' +
  query({ accountId, from: window?.from, to: window?.to, page: page && page > 1 ? page : null });
export const fiadoPath = (
  asOf?: string | null,
  clientId?: string | null,
  tab?: 'debt' | 'credit',
) => '/relatorios/saldo-fiado' + query({ asOf, clientId, tab: tab === 'credit' ? 'credit' : null });
export const agingPath = (asOf?: string | null, clientId?: string | null) =>
  '/relatorios/fiado-por-idade' + query({ asOf, clientId });
export const chequesPath = (asOf?: string | null) => '/relatorios/cheques' + query({ asOf });
export const receivablesPath = (window?: Window | null, instrument?: string | null) =>
  '/relatorios/a-receber' + query({ from: window?.from, to: window?.to, instrument });
export const variancePath = (window?: Window | null, accountId?: string | null) =>
  '/relatorios/diferencas' + query({ from: window?.from, to: window?.to, accountId });
export const monthClosePath = ({ year, month }: MonthRef) =>
  `/relatorios/fechamento-mensal/${year}/${month}`;
export const monthFinancialPath = ({ year, month }: MonthRef) =>
  `/relatorios/financeiro-mensal/${year}/${month}`;
export const dashboardPath = (ref?: MonthRef | null) =>
  '/relatorios/dashboard' + query({ year: ref?.year, month: ref?.month });
export const operatorTransactionsPath = (operatorId: string, date: string) =>
  `/gestao/operadores/${operatorId}/transacoes` + query({ from: date, to: date });
export const hoursPath = (window: Window, operatorId?: string | null) =>
  '/gestao/ponto/banco-de-horas' + query({ from: window.from, to: window.to, operatorId });
export const draftsPath = (date: string) =>
  '/transacoes' + query({ status: 'Draft', from: date, to: date });
export const openDayPath = (accountId: string, date: string) =>
  '/fechamentos/abrir' + query({ accountId, date });
export const categoriesPath = () => '/gestao/categorias';
export const resultPath = (ref: MonthRef, asOf?: string | null, financialClass?: string | null) =>
  '/relatorios/resultado' +
  query({ year: ref.year, month: ref.month, asOf, class: financialClass });
export const personalDifferencesPath = (
  ref: MonthRef,
  asOf?: string | null,
  operatorId?: string | null,
) =>
  '/relatorios/diferencas-por-pessoa' +
  query({ year: ref.year, month: ref.month, asOf, operatorId });
export const receiptPath = (receiptId: string) => `/relatorios/recebimentos/${receiptId}`;
export const reconciliationPath = (importId?: string | null, receiptId?: string | null) =>
  '/relatorios/conciliacao' + query({ importId, receiptId });
export const sessionReviewPath = (sessionId: string) => `/gestao/conferencia/${sessionId}`;
export const employeeStatementPath = (operatorId: string, ref?: MonthRef | null, asOf?: string) =>
  `/gestao/funcionarios/${operatorId}/demonstrativo` +
  query({ year: ref?.year, month: ref?.month, asOf });
export const hourBankPath = (operatorId: string, ref?: MonthRef | null, asOf?: string) =>
  `/gestao/funcionarios/${operatorId}/banco-de-horas` +
  query({ year: ref?.year, month: ref?.month, asOf });
export const payConfigPath = (operatorId: string) =>
  `/gestao/funcionarios/${operatorId}/remuneracao`;
/** The special draws, opened from one fee of an employee's statement when `fee` names it. */
export const specialDrawsPath = (fee?: {
  readonly feeId: string;
  readonly operatorId: string;
  readonly ref: MonthRef;
}) =>
  '/gestao/sorteios-especiais' +
  query({
    feeId: fee?.feeId,
    operatorId: fee?.operatorId,
    year: fee?.ref.year,
    month: fee?.ref.month,
  });
export const timeDayPath = (operatorId: string, date: string) =>
  '/gestao/ponto' + query({ operatorId, from: date, to: date, date });

/* Monthly reconciliation and lock ------------------------------------------------------------- */

export type MonthLockState = 'locked' | 'in-progress' | 'elapsed-ready' | 'elapsed-blocked';
/**
 * Precedence from the report's own flags: locked → in progress (never a ready label) → elapsed,
 * ready or blocked. `LockReady` is advisory; the lock command re-checks the whole interval.
 */
export function monthLockState(
  report: Pick<ResponseMonthlyReconciliationJson, 'isMonthLocked' | 'isMonthElapsed' | 'lockReady'>,
): MonthLockState {
  if (report.isMonthLocked) return 'locked';
  if (!report.isMonthElapsed) return 'in-progress';
  return report.lockReady ? 'elapsed-ready' : 'elapsed-blocked';
}
export const monthStateLabel: Record<MonthLockState, string> = {
  locked: 'Bloqueado',
  'in-progress': 'Em andamento',
  'elapsed-ready': 'Encerrado, não bloqueado',
  'elapsed-blocked': 'Encerrado, não bloqueado',
};
const blockerDate = (ref: MonthRef, day: number): CalendarDate | null =>
  day >= 1 && day <= daysInMonth(ref.year, ref.month)
    ? calendarDateFromParts(ref.year, ref.month, day)
    : null;
/** One structured blocker as a sentence (copy §5 wording + day + account). */
export function blockerSentence(
  blocker: ResponseMonthlyReconciliationBlockerJson,
  ref: MonthRef,
  statusLabel: (status: DailyCloseStatus) => string,
): string {
  const date = blockerDate(ref, blocker.day);
  const when = date ? formatDate(date) : `dia ${blocker.day}`;
  const account = blocker.accountName ? ` · ${blocker.accountName}` : '';
  switch (blocker.type) {
    case 'UnapprovedClose':
      return `${when}${account} — fechamento não aprovado${blocker.closeStatus ? ` (${statusLabel(blocker.closeStatus)})` : ''}.`;
    case 'DraftTransactions': {
      const n = blocker.draftTransactionCount;
      return `${when} — ${n === null || n === undefined ? 'transações' : n === 1 ? '1 transação' : `${n} transações`} em rascunho.`;
    }
    case 'MissingExpectedClose':
      return `${when}${account} — movimento no caixa sem fechamento.`;
    default:
      return `${when}${account} — ${String(blocker.type)}.`;
  }
}
export interface BlockerLink {
  readonly label: string;
  readonly path: string;
}
/**
 * The resolver a blocker names, from the returned identities only. A blocker without the ids its
 * destination needs has no link (it stays readable): nothing is guessed.
 */
export function blockerLink(
  blocker: ResponseMonthlyReconciliationBlockerJson,
  ref: MonthRef,
): BlockerLink | null {
  const date = blockerDate(ref, blocker.day);
  switch (blocker.type) {
    case 'UnapprovedClose':
      return blocker.dailyCloseId && blocker.closeStatus
        ? {
            label: closeLinkLabel(blocker.closeStatus),
            path: closePath(blocker.dailyCloseId, blocker.closeStatus),
          }
        : null;
    case 'DraftTransactions':
      return date ? { label: 'Ver rascunhos', path: draftsPath(date) } : null;
    case 'MissingExpectedClose':
      return date && blocker.accountId
        ? { label: 'Abrir o dia', path: openDayPath(blocker.accountId, date) }
        : null;
    default:
      return null;
  }
}
/** Stable identity of a blocker row for focus return (type + day + its returned ids). */
export const blockerKey = (blocker: ResponseMonthlyReconciliationBlockerJson) =>
  `${blocker.type}-${blocker.day}-${blocker.dailyCloseId ?? blocker.accountId ?? 'day'}`;
/** The first `MM/yyyy` a refused lock names (shown verbatim; this only makes it navigable). */
export function monthNamedBy(messages: readonly string[]): MonthRef | null {
  for (const message of messages) {
    const match = /\b(0[1-9]|1[0-2])\/(\d{4})\b/.exec(message);
    if (match) {
      const ref = { year: Number(match[2]), month: Number(match[1]) };
      if (monthAllowed(ref)) return ref;
    }
  }
  return null;
}
/** The month after the returned lock date: the earliest month that can still be worked on. */
export function firstUnlockedMonth(lockDate: string | null | undefined): MonthRef | null {
  if (neverLocked(lockDate)) return null;
  const date = dateOf(lockDate);
  return date ? monthOf(addDays(date, 1)) : null;
}

/* Instruments and labels kept local to reports ------------------------------------------------- */

export const instrumentOrder = (instrument: SettlementInstrument) =>
  (INSTRUMENTS as readonly string[]).indexOf(instrument);
