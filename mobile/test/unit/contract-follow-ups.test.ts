import {
  ApiError,
  type ResponseDailyCloseReviewJson,
  type ResponseInvitationJson,
} from '@loto/api';
import {
  blankDeactivatedRows,
  countRequest,
  isDeactivatedRow,
  reviewMarksProducts,
  rowEditable,
  type CountInput,
} from '@/day/contracts';
import { readCancel } from '@/team/cancel-invitation';
import { lostCreateCopy, matchingIds, readLostCreate } from '@/data/lost-create';
import { centsForDisplay, displayBrl } from '@/data/money';
import { splitsWord, splitWordCap } from '@/ui/text';
import { pausedReason } from '@/ui/paused';
import { actionFailure, staleConflict } from '@/data/failures';

const row = (
  productId: string,
  extra: Partial<ResponseDailyCloseReviewJson['items'][number]> = {},
): ResponseDailyCloseReviewJson['items'][number] => ({
  productId,
  productName: productId,
  displayOrder: 1,
  openingValue: 0,
  closingValue: 10,
  isCashVarianceProduct: false,
  isProductActive: true,
  isEditable: true,
  ...extra,
});
const review = (
  items: ResponseDailyCloseReviewJson['items'],
  canSaveCount = true,
): Pick<ResponseDailyCloseReviewJson, 'items' | 'allowedActions'> =>
  ({ items, allowedActions: { canSaveCount } }) as never;
const zero = { digits: '', negative: false };
const input = (items: Record<string, string>): CountInput =>
  ({
    v: 1,
    items,
    notes: '',
    fields: { TerminalReport: zero, BolaoFee: zero, SpecialFee: zero },
    buffers: {},
  }) as never;

describe('deactivated products in a close (gap AA, v70)', () => {
  const retired = row('p-retired', { isProductActive: false });
  const variance = row('v', { isCashVarianceProduct: true, isProductActive: null });

  it('marks a deactivated row, keeps it editable while the server says so, never the variance', () => {
    expect(isDeactivatedRow(retired)).toBe(true);
    expect(isDeactivatedRow(variance)).toBe(false);
    expect(rowEditable(review([retired]), retired)).toBe(true);
    expect(rowEditable(review([retired]), { ...retired, isEditable: false })).toBe(false);
    expect(rowEditable(review([retired], false), retired)).toBe(false);
    expect(rowEditable(review([variance]), variance)).toBe(false);
  });

  it('holds the save while a deactivated row is blank and sends it once a value is typed', () => {
    const r = review([row('a'), retired, variance]);
    expect(
      blankDeactivatedRows(r, input({ a: '100', 'p-retired': '' })).map((x) => x.productId),
    ).toEqual(['p-retired']);
    expect(blankDeactivatedRows(r, input({ a: '', 'p-retired': '0' }))).toEqual([]);
    const sent = countRequest(r, input({ a: '100', 'p-retired': '1500' }), input({}));
    expect(sent.items).toEqual([
      { productId: 'a', value: 1 },
      { productId: 'p-retired', value: 15 },
    ]);
  });

  it('knows a v70 review from an older one (the whole-count protection is only for older servers)', () => {
    expect(reviewMarksProducts(review([row('a'), retired, variance]))).toBe(true);
    expect(reviewMarksProducts(review([row('a', { isProductActive: null })]))).toBe(false);
  });
});

describe('a lost invitation cancel is settled by reading the invitation (v70)', () => {
  const shown = { issueRevision: 1 };
  const fresh = (extra: Partial<ResponseInvitationJson>): ResponseInvitationJson =>
    ({
      id: 'i',
      email: 'x@example.invalid',
      role: 'Member',
      status: 'Pending',
      expiresAt: '2026-12-30T00:00:00Z',
      deliveryStatus: 'Sent',
      issueRevision: 1,
      ...extra,
    }) as ResponseInvitationJson;
  it('claims only a cancellation stamped by this user', () => {
    expect(
      readCancel(
        shown,
        fresh({ status: 'Expired', cancelledAt: 'x', cancelledByUserId: 'me' }),
        'me',
      ),
    ).toBe('cancelled-by-me');
    expect(
      readCancel(
        shown,
        fresh({ status: 'Expired', cancelledAt: 'x', cancelledByUserId: 'other' }),
        'me',
      ),
    ).toBe('cancelled-by-other');
    expect(readCancel(shown, fresh({}), 'me')).toBe('still-pending');
    expect(readCancel(shown, fresh({ issueRevision: 2 }), 'me')).toBe('reissued');
    expect(readCancel(shown, fresh({ status: 'Accepted' }), 'me')).toBe('accepted');
    expect(readCancel(shown, fresh({ status: 'Declined' }), 'me')).toBe('not-pending');
  });
});

describe('lost creates never claim success from a read', () => {
  const rows = [
    { id: 'old', name: 'Ana' },
    { id: 'new', name: 'Ana' },
    { id: 'x', name: 'Bia' },
  ];
  const same = (r: { name: string }) => r.name === 'Ana';
  it('request never arrived: only the older record matches', () => {
    const before = matchingIds(rows.slice(0, 1), same, (r) => r.id);
    const reading = readLostCreate(
      before,
      rows.slice(0, 1),
      same,
      (r) => r.id,
      (r) => r.name,
    );
    expect(reading).toEqual({ appeared: 0, existed: 1, labels: [] });
    expect(lostCreateCopy(reading, 'operador').title).toBe(
      'A releitura não mostra nada novo com estes dados.',
    );
  });
  it('answer lost or a colleague created it: the new record is described, never confirmed', () => {
    const before = matchingIds(rows.slice(0, 1), same, (r) => r.id);
    const reading = readLostCreate(
      before,
      rows,
      same,
      (r) => r.id,
      (r) => r.name,
    );
    expect(reading).toEqual({ appeared: 1, existed: 1, labels: ['Ana'] });
    const copy = lostCreateCopy(reading, 'operador');
    expect(copy.title).toMatch(/^Resultado não confirmado/);
    expect(copy.body).toMatch(/outra pessoa/);
    expect(`${copy.title} ${copy.body}`).not.toMatch(
      /salvo|criado no servidor|chegou ao servidor\./i,
    );
  });
});

describe('the cash-difference mean is shown as BRL', () => {
  it('rounds a server mean half away from zero to cents for display', () => {
    expect(centsForDisplay(191.33333333333334)).toBe(19133);
    expect(centsForDisplay(-0.6666666666666666)).toBe(-67);
    expect(centsForDisplay(1.005)).toBe(101);
    // Half cents read from the decimal the server sent, not from its binary approximation.
    expect(centsForDisplay(10000.005)).toBe(1000001);
    expect(centsForDisplay(-10000.005)).toBe(-1000001);
    expect(centsForDisplay(123456789.125)).toBe(12345678913);
    expect(centsForDisplay(0.004)).toBe(0);
    expect(centsForDisplay(-0.004)).toBe(0);
    expect(centsForDisplay(1e-7)).toBe(0);
    expect(centsForDisplay(2.5e-3)).toBe(0);
    expect(centsForDisplay(5e-3)).toBe(1);
    expect(centsForDisplay(1.5e21)).toBe(150000000000000000000000);
    expect(displayBrl(191.33333333333334)).toBe('R$ 191,33');
    expect(displayBrl(-191.33333333333334)).toBe('−R$ 191,33');
    expect(displayBrl(0.3333333333333333, true)).toBe('+R$ 0,33');
  });
});

describe('words are never split inside the compact top bar, drawer and headings', () => {
  it('detects a word broken across lines, not a break at a space', () => {
    expect(splitsWord([{ text: 'Configuraçõe' }, { text: 's' }])).toBe(true);
    expect(splitsWord([{ text: 'Solicitações ' }, { text: 'de vínculo' }])).toBe(false);
    expect(splitsWord([{ text: 'Diferenças por' }, { text: ' pessoa' }])).toBe(false);
    expect(splitsWord([{ text: 'Uma linha' }])).toBe(false);
    // Punctuation pushed off its word is a split too; a break after a hyphen is not.
    expect(splitsWord([{ text: 'não confirmado' }, { text: ': 1 operador' }])).toBe(true);
    expect(splitsWord([{ text: 'bem-' }, { text: 'vindo' }])).toBe(false);
  });

  it('gives the size at which every split word fits the widest line, from one report', () => {
    const at = (lines: { text: string; width: number }[]) => splitWordCap(lines, 3);
    expect(at([{ text: 'Uma linha', width: 100 }])).toBeNull();
    expect(
      at([
        { text: 'Solicitações ', width: 200 },
        { text: 'de vínculo', width: 150 },
      ]),
    ).toBeNull();
    // "confirmad" + "o" = 256 wide; the widest line is 228: 3 × 228 / 256, less 4 %.
    const one = at([
      { text: 'Resultado ', width: 236 },
      { text: 'confirmad', width: 228 },
      { text: 'o', width: 28 },
    ])!;
    expect(one).toBeCloseTo((3 * 228 * 0.96) / 256, 5);
    // A word over three lines counts every piece; a piece after a space counts only its letters.
    const long = at([
      { text: 'abcd', width: 100 },
      { text: 'efgh', width: 100 },
      { text: 'ij kl', width: 100 },
    ])!;
    expect(long).toBeCloseTo((3 * 100 * 0.96) / 240, 5);
    // "confirmado:" counts its colon: the iPhone SE broke "Resultado não confirmado: 1 …" there.
    const colon = at([
      { text: 'Resultado não ', width: 210 },
      { text: 'confirmado', width: 220 },
      { text: ': 1 operador ', width: 260 },
    ])!;
    expect(colon).toBeCloseTo((3 * 260 * (12 / 13) * 0.96) / (220 + 260 / 13), 5);
  });
});

describe('a paused action says why', () => {
  const base = {
    writesPaused: true,
    dayChanged: false,
    online: true,
    status: 'branch',
    selfStatus: 'ready',
    clock: {},
  };
  it('names the pause, most specific first', () => {
    expect(pausedReason({ ...base, writesPaused: false })).toBeNull();
    expect(pausedReason({ ...base, dayChanged: true })).toMatch(/data da filial mudou/);
    expect(pausedReason({ ...base, online: false })).toMatch(/sem conexão/);
    expect(pausedReason({ ...base, status: 'recovering' })).toMatch(/sessão é verificada/);
    expect(pausedReason({ ...base, selfStatus: 'checking' })).toMatch(/acesso nesta filial/);
    expect(pausedReason({ ...base, clock: null })).toMatch(/data e a hora da filial/);
  });
});

describe('decisions read the error code (spec §6.15)', () => {
  const refusal = (status: number, errorCode: string | null) =>
    new ApiError({
      kind: 'http',
      status,
      method: 'POST',
      path: '/x',
      dispatched: true,
      errorMessages: ['mensagem do servidor'],
      errorCode,
    } as never);
  it('a stale version is a conflict; a busy coordination or a locked date is not', () => {
    expect(staleConflict(refusal(409, 'TRANSACTION_STALE_WRITE'))).toBe(true);
    expect(staleConflict(refusal(409, 'TIMEENTRY_COORDINATION_BUSY'))).toBe(false);
    expect(staleConflict(refusal(409, 'TRANSACTION_DATE_LOCKED'))).toBe(false);
    expect(actionFailure(refusal(409, 'TIMEENTRY_COORDINATION_BUSY')).kind).toBe('rejected');
    expect(actionFailure(refusal(409, 'SESSION_STALE_WRITE')).kind).toBe('conflict');
    expect(actionFailure(refusal(409, 'SESSION_STALE_WRITE')).code).toBe('SESSION_STALE_WRITE');
  });
  it.each([
    ['INVITATION_CHANGED', 'conflict'],
    ['SECURITY_TOKEN_INVALID', 'rejected'],
    ['INVITATION_MEMBERSHIP_EXISTS', 'rejected'],
    ['IDEMPOTENCY_KEY_PAYLOAD_CONFLICT', 'rejected'],
    ['SOME_FUTURE_CODE', 'rejected'],
    [null, 'rejected'],
  ] as const)('a 409 with code %s is %s, with the server message kept', (code, kind) => {
    const failure = actionFailure(refusal(409, code));
    expect(failure.kind).toBe(kind);
    expect(staleConflict(refusal(409, code))).toBe(kind === 'conflict');
    expect(failure.messages).toEqual(['mensagem do servidor']);
    expect(failure.code).toBe(code);
  });
});

describe('a date field fits a whole date at the largest sizes', () => {
  const { dateFit } = jest.requireActual('@/ui/date-picker') as typeof import('@/ui/date-picker');
  it('caps its own size on a narrow field, never below regular or above the OS size', () => {
    const narrow = dateFit(273, 3.1).maxFontSizeMultiplier;
    expect(narrow).toBeGreaterThanOrEqual(1);
    expect(narrow).toBeLessThan(3.1);
    expect(dateFit(1000, 3.1)).toEqual({});
    expect(dateFit(0, 3.1)).toEqual({});
    expect(dateFit(40, 3.1).maxFontSizeMultiplier).toBe(1);
  });
});

describe('whole words fit before any line is reported', () => {
  const { longestWordCap } = jest.requireActual('@/ui/text') as typeof import('@/ui/text');
  it('caps a text whose longest word is wider than the screen line, and only then', () => {
    // 375 pt iPhone SE less margins, helper text: “Desenvolvimento” needs the cap at the largest size.
    const cap = longestWordCap('Versão 0.0.0 (1) · Desenvolvimento', 375 - 64, 14);
    expect(cap).toBeLessThan(3.12);
    expect(cap).toBeGreaterThan(1);
    expect(longestWordCap('Sim', 375 - 64, 14)).toBeGreaterThan(3.12);
    expect(longestWordCap(null, 311, 14)).toBe(Infinity);
    expect(longestWordCap('palavra', 0, 14)).toBe(Infinity);
  });
});
