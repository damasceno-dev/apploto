import { lockDateText, neverLocked } from '../../src/data/lock-date';
import { parseCalendarDate } from '@loto/core';
import {
  blockerKey,
  blockerLink,
  blockerSentence,
  classParam,
  closePath,
  cutoffParam,
  firstUnlockedMonth,
  idParam,
  instrumentParam,
  monthLockState,
  monthNamedBy,
  monthParam,
  monthWindow,
  pageParam,
  pageSizeParam,
  query,
  reconciliationPath,
  resultPath,
  sessionReviewPath,
  shiftMonth,
  windowParam,
} from '../../src/reports/contracts';

const today = parseCalendarDate('2026-11-17')!;
const id = '50000000-0000-4000-8000-000000000001';
const october = { year: 2026, month: 10 };
const blocker = (over: Record<string, unknown>) =>
  ({
    type: 'UnapprovedClose',
    day: 27,
    dailyCloseId: null,
    accountId: null,
    accountName: null,
    closeStatus: null,
    draftTransactionCount: null,
    ...over,
  }) as never;
const status = (s: string) => `«${s}»`;

describe('retained report filters', () => {
  it('refuses a malformed id instead of dropping it', () => {
    expect(idParam(undefined)).toBeNull();
    expect(idParam('')).toBeNull();
    expect(idParam(id)).toBe(id);
    expect(idParam('not-an-id')).toBe('invalid');
  });
  it('keeps pages from 1 and only the offered page sizes', () => {
    expect(pageParam(undefined)).toBe(1);
    expect(pageParam('0')).toBe(1);
    expect(pageParam('2.5')).toBe(1);
    expect(pageParam('3')).toBe(3);
    expect(pageSizeParam('25')).toBe(25);
    expect(pageSizeParam('200')).toBe(200);
    expect(pageSizeParam('201')).toBe(50);
    expect(pageSizeParam(undefined)).toBe(50);
  });
  it('derives the default window from the branch day and refuses an explicit bad window', () => {
    expect(windowParam(today, undefined, undefined, 'today')).toEqual({ from: today, to: today });
    expect(windowParam(today, undefined, undefined, 'month-to-date')).toEqual({
      from: '2026-11-01',
      to: today,
    });
    expect(windowParam(today, undefined, undefined, 'next-14')).toEqual({
      from: today,
      to: '2026-11-30',
    });
    // Explicit dates win; one of the pair alone, inverted or wider than 366 days reads nothing.
    expect(windowParam(today, '2026-01-01', '2027-01-02', 'today')).toEqual({
      from: '2026-01-01',
      to: '2027-01-02',
    });
    expect(windowParam(today, '2026-01-01', '2027-01-03', 'today')).toBeNull();
    expect(windowParam(today, '2026-11-17', '2026-11-16', 'today')).toBeNull();
    expect(windowParam(today, '2026-11-01', undefined, 'today')).toBeNull();
    expect(windowParam(today, '2026-02-30', '2026-03-01', 'today')).toBeNull();
  });
  it('takes both month fields or neither, within the contract range', () => {
    expect(monthParam(today, undefined, undefined)).toEqual({ year: 2026, month: 11 });
    expect(monthParam(today, '2026', '6')).toEqual({ year: 2026, month: 6 });
    expect(monthParam(today, '2026', undefined)).toBeNull();
    expect(monthParam(today, '2026', '13')).toBeNull();
    expect(monthParam(today, '1999', '12')).toBeNull();
    expect(monthParam(today, '26', '1')).toBeNull();
  });
  it('shifts months across the year and spans the whole month', () => {
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(monthWindow({ year: 2028, month: 2 })).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('omits Todos filters and refuses unknown enum or date text', () => {
    expect(instrumentParam(undefined)).toBeNull();
    expect(instrumentParam('Pix')).toBe('Pix');
    expect(instrumentParam('None')).toBe('invalid');
    expect(classParam('ShopFeesAndIncome')).toBe('ShopFeesAndIncome');
    expect(classParam('Profit')).toBe('invalid');
    expect(cutoffParam('')).toBeNull();
    expect(cutoffParam('2026-10-31')).toBe('2026-10-31');
    expect(cutoffParam('31/10/2026')).toBe('invalid');
  });
  it('composes only defined query fields', () => {
    expect(query({ a: null, b: undefined, c: '' })).toBe('');
    expect(query({ year: 2026, month: 6, asOf: '2026-11-01', class: null })).toBe(
      '?year=2026&month=6&asOf=2026-11-01',
    );
  });
});

describe('drill-down destinations', () => {
  it('routes a close by its returned status', () => {
    expect(closePath(id, 'Submitted')).toBe(`/gestao/conferencia/${id}`);
    expect(closePath(id, 'Approved')).toBe(`/gestao/conferencia/${id}`);
    expect(closePath(id, 'Draft')).toBe(`/fechamentos/${id}`);
    expect(closePath(id, 'Rejected')).toBe(`/fechamentos/${id}/correcao`);
  });
  it('keeps the selected month, cutoff, class and returned identities in the path', () => {
    expect(resultPath(october, '2026-11-17', 'ShopFeesAndIncome')).toBe(
      '/relatorios/resultado?year=2026&month=10&asOf=2026-11-17&class=ShopFeesAndIncome',
    );
    expect(reconciliationPath(id, null)).toBe(`/relatorios/conciliacao?importId=${id}`);
    // A personal-difference source opens its session's review, which leads with the opening
    // discrepancy; no source id is passed off as a discrepancy id.
    expect(sessionReviewPath(id)).toBe(`/gestao/conferencia/${id}`);
  });
});

describe('month lock', () => {
  it('treats the minimum-date sentinel as never locked', () => {
    expect(neverLocked(null)).toBe(true);
    expect(neverLocked('0001-01-01T00:00:00')).toBe(true);
    expect(neverLocked('2026-07-31T00:00:00')).toBe(false);
    expect(lockDateText('0001-01-01T00:00:00')).toBe('Nunca bloqueado');
    expect(lockDateText('2026-07-31T00:00:00')).toBe('Data de bloqueio 31/07/2026');
  });
  it('takes the state from the report flags in precedence order', () => {
    const report = (isMonthLocked: boolean, isMonthElapsed: boolean, lockReady: boolean) =>
      monthLockState({ isMonthLocked, isMonthElapsed, lockReady });
    expect(report(true, true, false)).toBe('locked');
    // An unfinished month never shows a ready label, whatever the advisory flag says.
    expect(report(false, false, true)).toBe('in-progress');
    expect(report(false, true, true)).toBe('elapsed-ready');
    expect(report(false, true, false)).toBe('elapsed-blocked');
  });
  it('names the first workable month after a lock date', () => {
    expect(firstUnlockedMonth('0001-01-01T00:00:00')).toBeNull();
    expect(firstUnlockedMonth('2026-07-31T00:00:00')).toEqual({ year: 2026, month: 8 });
    expect(firstUnlockedMonth('2026-12-31')).toEqual({ year: 2027, month: 1 });
  });
  it('makes only a real MM/yyyy in a refusal navigable', () => {
    expect(monthNamedBy(['Feche antes 13/2026.', 'O mês 09/2026 precisa ser bloqueado.'])).toEqual({
      year: 2026,
      month: 9,
    });
    expect(monthNamedBy(['Mês 09/1999 fora do contrato.'])).toBeNull();
    expect(monthNamedBy([])).toBeNull();
  });
  it('says each blocker with its day and account, and links only returned identities', () => {
    const unapproved = blocker({
      dailyCloseId: id,
      closeStatus: 'Submitted',
      accountName: 'Caixa 1',
    });
    expect(blockerSentence(unapproved, october, status)).toBe(
      '27/10/2026 · Caixa 1 — fechamento não aprovado («Submitted»).',
    );
    expect(blockerLink(unapproved, october)).toEqual({
      label: 'Conferir',
      path: `/gestao/conferencia/${id}`,
    });
    // Without the close identity the row stays readable but has no guessed destination.
    expect(blockerLink(blocker({ closeStatus: 'Submitted' }), october)).toBeNull();

    const drafts = blocker({ type: 'DraftTransactions', draftTransactionCount: 1 });
    expect(blockerSentence(drafts, october, status)).toBe('27/10/2026 — 1 transação em rascunho.');
    expect(blockerLink(drafts, october)?.path).toBe(
      '/transacoes?status=Draft&from=2026-10-27&to=2026-10-27',
    );

    const missing = blocker({ type: 'MissingExpectedClose', accountId: id, accountName: 'Caixa' });
    expect(blockerLink(missing, october)?.path).toBe(
      `/fechamentos/abrir?accountId=${id}&date=2026-10-27`,
    );
    expect(blockerLink(blocker({ type: 'MissingExpectedClose' }), october)).toBeNull();

    // A day outside the month is said as returned, never mapped to another date.
    const outside = blocker({ type: 'DraftTransactions', day: 31, draftTransactionCount: 2 });
    expect(blockerSentence(outside, { year: 2026, month: 11 }, status)).toBe(
      'dia 31 — 2 transações em rascunho.',
    );
    expect(blockerLink(outside, { year: 2026, month: 11 })).toBeNull();
  });
  it('keys blockers by type, day and returned id', () => {
    expect(blockerKey(blocker({ dailyCloseId: id }))).toBe(`UnapprovedClose-27-${id}`);
    expect(blockerKey(blocker({ type: 'DraftTransactions' }))).toBe('DraftTransactions-27-day');
  });
});
