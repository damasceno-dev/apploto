import {
  allocationRequest,
  allocationRevision,
  chainOf,
  commissionRequest,
  drawMissing,
  headOf,
  heads,
  hourMissing,
  hourRequest,
  hourRevision,
  hoursMissing,
  hoursValue,
  payItemMissing,
  payItemRequest,
  payItemRevision,
  rateValue,
  revisableCommission,
  ruleMissing,
  sourceRequest,
  type DrawInput,
  type HourInput,
  type PayItemInput,
  type RuleInput,
} from '../../src/people/contracts';

const evidence = { postedOn: '2026-11-17', reason: ' Ajuste ', evidence: ' Folha ' };
const trimmed = { postedOn: '2026-11-17', reason: 'Ajuste', evidence: 'Folha' };

describe('revision chains', () => {
  const rows = [
    { id: 'a', previousId: null },
    { id: 'b', previousId: 'a' },
    { id: 'c', previousId: 'b' },
    { id: 'x', previousId: null },
  ];
  it('lists only current versions and walks a chain both ways', () => {
    expect(heads(rows).map((r) => r.id)).toEqual(['c', 'x']);
    expect(chainOf(rows, 'c').map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(headOf(rows, 'a')?.id).toBe('c');
    expect(headOf(rows, 'missing')).toBeNull();
  });
  it('stops on a cycle instead of looping', () => {
    const cycle = [
      { id: 'a', previousId: 'b' },
      { id: 'b', previousId: 'a' },
    ];
    expect(chainOf(cycle, 'a').map((r) => r.id)).toEqual(['a', 'b']);
    expect(headOf(cycle, 'a')).not.toBeNull();
  });
});

describe('pay items and commission', () => {
  const item = (over: Partial<PayItemInput> = {}): PayItemInput => ({
    categoryId: 'cat',
    kind: 'Addition',
    amount: '15000',
    sourceDate: '2026-10-31',
    deductionPolicy: '',
    ...evidence,
    ...over,
  });
  it('requires a written policy for a deduction and never derives one', () => {
    expect(payItemMissing(item())).toEqual([]);
    expect(payItemMissing(item({ kind: 'Deduction' }))).toEqual(['a política do desconto']);
    expect(payItemMissing(item({ amount: '0', reason: ' ' }))).toEqual(['o valor', 'o motivo']);
    expect(payItemRequest('op', '2026-10-01', item())).toEqual({
      operatorId: 'op',
      categoryId: 'cat',
      sourceMonth: '2026-10-01',
      sourceDate: '2026-10-31',
      amount: 150,
      kind: 'Addition',
      ...trimmed,
    });
    expect(
      payItemRequest('op', '2026-10-01', item({ kind: 'Deduction', deductionPolicy: ' Acordo ' })),
    ).toMatchObject({ kind: 'Deduction', deductionPolicy: 'Acordo' });
  });
  const prior = {
    id: 'p1',
    operatorId: 'op',
    categoryId: 'cat',
    sourceMonth: '2026-10-01',
    sourceDate: '2026-10-31',
    amount: 150,
    kind: 'Deduction',
    deductionPolicy: 'Acordo',
    commissionCalculationId: null,
  } as never;
  it('appends a revision that keeps identity; a cancellation keeps the prior amount', () => {
    const cancel = payItemRevision(prior, {
      amount: '',
      cancelled: true,
      deductionPolicy: '',
      ...evidence,
    });
    expect(cancel).toMatchObject({
      amount: 150,
      cancelled: true,
      previousId: 'p1',
      deductionPolicy: 'Acordo',
    });
    expect(
      payItemRevision(prior, {
        amount: '9000',
        cancelled: false,
        deductionPolicy: '',
        ...evidence,
      }),
    ).toMatchObject({ amount: 90, cancelled: false });
  });
  it('records the proposed commission exactly, by calculation id', () => {
    const request = commissionRequest(
      'op',
      '2026-10-01',
      { calculationId: 'calc-1', amount: 12.34 },
      'cat',
      '2026-10-31',
      evidence,
      null,
    );
    expect(request).toEqual({
      operatorId: 'op',
      categoryId: 'cat',
      sourceMonth: '2026-10-01',
      sourceDate: '2026-10-31',
      amount: 12.34,
      kind: 'Addition',
      commissionCalculationId: 'calc-1',
      ...trimmed,
    });
  });
  it('offers to revise only the current, uncancelled commission head', () => {
    // As the statement reads once the proposal moved away from what was recorded.
    const commission = {
      requiresReconciliation: true,
      calculationId: 'calc-2',
      proposedAmount: 37,
      recordedPayItemId: 'c2',
    };
    const history = (cancelled: boolean) => [
      { id: 'c1', previousId: null, cancelled: false },
      { id: 'c2', previousId: 'c1', cancelled },
      { id: 'other', previousId: null, cancelled: false },
    ];
    expect(revisableCommission(commission, history(false))?.id).toBe('c2');
    // A cancelled head reads as recorded zero and "requires reconciliation", but it is terminal:
    // the server refuses its revision and a new recording for the month.
    expect(revisableCommission(commission, history(true))).toBeNull();
    // Only the current head of the loaded history.
    expect(
      revisableCommission({ ...commission, recordedPayItemId: 'c1' }, history(false)),
    ).toBeNull();
    expect(revisableCommission(commission, null)).toBeNull();
    // Nothing to reconcile, or no calculated positive proposal to reconcile toward.
    for (const change of [
      { requiresReconciliation: false },
      { calculationId: null },
      { proposedAmount: null },
      { proposedAmount: 0 },
      { recordedPayItemId: null },
    ])
      expect(revisableCommission({ ...commission, ...change }, history(false))).toBeNull();
  });
});

describe('commission rules and sources', () => {
  it('keeps the typed rate text within 0–100 and four decimals', () => {
    expect(rateValue('2,5')).toBe('2.5');
    expect(rateValue('0')).toBe('0');
    expect(rateValue('100')).toBe('100');
    expect(rateValue('100.0')).toBe('100.0');
    expect(rateValue('100.0001')).toBeNull();
    expect(rateValue('1.23456')).toBeNull();
    expect(rateValue('-1')).toBeNull();
  });
  it('requires at least one base for a rule', () => {
    const rule: RuleInput = {
      effectiveFrom: '2026-10-01',
      effectiveTo: '2026-10-31',
      ratePercent: '3',
      includeBolaoFee: false,
      includeSpecialFee: false,
      includeExplicitSources: false,
      enabled: true,
      ...evidence,
    };
    expect(ruleMissing(rule)).toEqual(['ao menos uma base']);
  });
  it('signs a source amount only from the explicit negative choice', () => {
    const source = {
      sourceDate: '2026-10-10',
      amount: '2500',
      negative: true,
      externalIdentity: ' SB-1 ',
      sourceRole: 'BolaoLeftover' as const,
      ...evidence,
    };
    expect(sourceRequest('op', source)).toMatchObject({
      signedAmount: -25,
      externalIdentity: 'SB-1',
    });
    expect(sourceRequest('op', { ...source, negative: false }).signedAmount).toBe(25);
  });
});

describe('hour bank', () => {
  it('converts hours and minutes exactly and refuses minutes that would round', () => {
    expect(hoursValue('1', '30', false)).toBe('1.5');
    expect(hoursValue('0', '45', false)).toBe('0.75');
    expect(hoursValue('2', '03', true)).toBe('-2.05');
    expect(hoursValue('0', '21', false)).toBe('0.35');
    expect(hoursValue('0', '1', false)).toBeNull();
    expect(hoursValue('0', '20', false)).toBeNull();
    expect(hoursValue('0', '60', false)).toBeNull();
    // Nothing typed is nothing informed; a zero is typed.
    expect(hoursValue('', '', true)).toBeNull();
    expect(hoursValue('0', '', true)).toBe('0');
    expect(hoursValue('', '30', false)).toBe('0.5');
    expect(hoursValue('1.5', '0', false)).toBeNull();
  });
  const entry = (over: Partial<HourInput> = {}): HourInput => ({
    kind: 'Payment',
    hours: '1',
    minutes: '30',
    negative: false,
    sourceDate: '2026-10-31',
    externalIdentity: '',
    ...evidence,
    ...over,
  });
  it('always sends a payment as negative hours', () => {
    expect(hourRequest('op', entry())).toMatchObject({ kind: 'Payment', signedHours: '-1.5' });
    expect(
      hourRequest('op', entry({ kind: 'Adjustment', minutes: '45', hours: '0' })),
    ).toMatchObject({ signedHours: '0.75' });
  });
  it('allows a zero proven opening only, and requires its external identity', () => {
    expect(hourMissing(entry({ hours: '0', minutes: '0' }))).toEqual([
      'uma quantidade de horas diferente de zero',
    ]);
    expect(hourMissing(entry({ kind: 'Opening', hours: '0', minutes: '0' }))).toEqual([
      'a identificação externa do saldo inicial',
    ]);
    expect(hourMissing(entry({ minutes: '10' }))).toEqual(['as horas (minutos múltiplos de 3)']);
  });
  it('never takes blank hours for zero, in a new movement or in a correction', () => {
    const blank = { hours: '', minutes: '' };
    expect(hourMissing(entry({ ...blank, kind: 'Opening', externalIdentity: 'SI-1' }))).toEqual([
      'as horas (minutos múltiplos de 3)',
    ]);
    for (const kind of ['Opening', 'Payment', 'Adjustment'] as const)
      expect(hoursMissing(kind, { ...blank, negative: false })).toEqual([
        'as horas (minutos múltiplos de 3)',
      ]);
    const zero = { hours: '0', minutes: '0', negative: false };
    expect(hoursMissing('Opening', zero)).toEqual([]);
    expect(hoursMissing('Adjustment', zero)).toEqual(['uma quantidade de horas diferente de zero']);
    expect(hoursMissing('Payment', { ...zero, hours: '1' })).toEqual([]);
  });
  it('revises with the prior identity and keeps the prior hours on cancellation', () => {
    const prior = {
      id: 'h1',
      operatorId: 'op',
      kind: 'Payment',
      sourceDate: '2026-10-31',
      signedHours: '-1.5',
      externalIdentity: 'EXT',
    } as never;
    expect(
      hourRevision(prior, {
        hours: '',
        minutes: '',
        negative: false,
        cancelled: true,
        ...evidence,
      }),
    ).toMatchObject({ signedHours: '-1.5', cancelled: true, previousId: 'h1' });
    expect(
      hourRevision(prior, {
        hours: '2',
        minutes: '0',
        negative: false,
        cancelled: false,
        ...evidence,
      }),
    ).toMatchObject({ signedHours: '-2', cancelled: false });
  });
});

describe('special draws', () => {
  const draw = (over: Partial<DrawInput> = {}): DrawInput => ({
    name: 'Mega da Virada',
    modality: 'Mega-Sena',
    contest: '2955',
    periodFrom: '2026-12-01',
    periodTo: '2026-12-31',
    prize: '0',
    enabled: true,
    ...evidence,
    ...over,
  });
  it('requires an ordered period and a stated prize, zero included', () => {
    expect(drawMissing(draw())).toEqual([]);
    expect(drawMissing(draw({ periodTo: '2026-11-30', prize: '' }))).toEqual([
      'um período em ordem',
      'o prêmio (zero também é informado)',
    ]);
  });
  it('allocates on the exact source an allocation already identifies', () => {
    const source = {
      sessionId: 's1',
      sessionFieldEffectId: 'e1',
      sourceRevision: 4,
      sourceDate: '2026-10-27T00:00:00',
    };
    expect(allocationRequest('d1', source, '1250', evidence)).toEqual({
      drawId: 'd1',
      sessionId: 's1',
      sessionFieldEffectId: 'e1',
      sourceRevision: 4,
      sourceDate: '2026-10-27',
      amount: 12.5,
      ...trimmed,
    });
    const prior = { id: 'a1', drawId: 'd1', amount: 12.5, ...source } as never;
    expect(allocationRevision(prior, { amount: '', cancelled: true, ...evidence })).toMatchObject({
      amount: 12.5,
      cancelled: true,
      previousId: 'a1',
      sourceDate: '2026-10-27',
    });
  });
});
