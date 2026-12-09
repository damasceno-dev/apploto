import {
  base64Bytes,
  batchMissing,
  batchRequest,
  choose,
  confirmRequest,
  feeEvidenceMissing,
  claimWindowProblem,
  feeEditMoved,
  feeEvidenceRequest,
  lineState,
  movementMissing,
  movementRequest,
  movementTypes,
  receiptReview,
  reviewLines,
  unchoose,
  type BatchInput,
  type FeeEvidenceInput,
  type MovementInput,
} from '../../src/banking/contracts';

const proposal = (over: Record<string, unknown>) =>
  ({
    id: 'p1',
    lineId: 'l1',
    lineVersion: 3,
    receiptId: 'r1',
    receiptVersion: 7,
    amount: 120.5,
    expectationFingerprint: 'fp-1',
    ...over,
  }) as never;
const line = (over: Record<string, unknown>) =>
  ({ id: 'l1', matched: false, ambiguousIdentity: false, ...over }) as never;
const receipt = (over: Record<string, unknown> = {}) =>
  ({
    id: 'r1',
    status: 'Pending',
    version: 4,
    cardBatchId: 'b1',
    feeEvidenceVersion: 2,
    feeUnknown: false,
    unmatchedDifference: null,
    ...over,
  }) as never;
const fee = (over: Partial<FeeEvidenceInput> = {}): FeeEvidenceInput => ({
  fee: '0',
  observed: '',
  basis: ' Contrato ',
  evidence: ' Extrato do provedor ',
  reason: ' Taxa confirmada ',
  occurredOn: '2026-10-27',
  postedOn: '',
  ...over,
});

describe('statement review', () => {
  it('shows the server alternatives beside each line without ranking them', () => {
    const statement = { lines: [line({ id: 'l1' }), line({ id: 'l2' })] } as never;
    const proposals = {
      proposals: [proposal({ id: 'b', lineId: 'l1' }), proposal({ id: 'a', lineId: 'l1' })],
      unmatchedLineIds: ['l2'],
    } as never;
    const [first, second] = reviewLines(statement, proposals);
    expect(first!.alternatives.map((p) => p.id)).toEqual(['b', 'a']);
    expect(second!.unmatched).toBe(true);
    expect(lineState(first!, true)).toBe('candidates');
    expect(lineState(second!, true)).toBe('unmatched');
    expect(lineState(first!, false)).toBe('not-proposed');
    expect(lineState({ ...first!, line: line({ matched: true }) }, true)).toBe('matched');
    expect(lineState({ ...first!, line: line({ ambiguousIdentity: true }) }, true)).toBe(
      'ambiguous',
    );
  });
  it('keeps one choice per line and per receipt', () => {
    let selections = choose([], proposal({ id: 'p1', lineId: 'l1', receiptId: 'r1' }));
    // Another proposal for the same line replaces the first.
    selections = choose(selections, proposal({ id: 'p2', lineId: 'l1', receiptId: 'r2' }));
    expect(selections.map((s) => s.proposal.id)).toEqual(['p2']);
    // A proposal using an already chosen receipt on another line replaces that choice too.
    selections = choose(selections, proposal({ id: 'p3', lineId: 'l2', receiptId: 'r2' }));
    expect(selections.map((s) => s.proposal.id)).toEqual(['p3']);
    selections = choose(selections, proposal({ id: 'p4', lineId: 'l3', receiptId: 'r4' }));
    expect(unchoose(selections, 'l2').map((s) => s.proposal.id)).toEqual(['p4']);
  });
  it('confirms exactly the displayed identities, versions, amount and fingerprint', () => {
    const chosen = choose([], proposal({}));
    expect(confirmRequest(chosen, '2026-11-17')).toEqual({
      postedOn: '2026-11-17',
      items: [
        {
          proposalId: 'p1',
          lineId: 'l1',
          lineVersion: 3,
          receiptId: 'r1',
          receiptVersion: 7,
          amount: 120.5,
          expectationFingerprint: 'fp-1',
        },
      ],
    });
  });
  it('sizes a picked statement from its base64 text', () => {
    expect(base64Bytes('')).toBe(0);
    expect(base64Bytes('YQ==')).toBe(1);
    expect(base64Bytes('YWI=')).toBe(2);
    expect(base64Bytes('YWJj')).toBe(3);
  });
});

describe('receipts and fee evidence', () => {
  it('names why a pending receipt is not reconciled from its own fields', () => {
    expect(receiptReview(receipt({ feeUnknown: true }))).toBe('fee-unknown');
    expect(receiptReview(receipt({ unmatchedDifference: -1.5 }))).toBe('difference');
    expect(receiptReview(receipt({ unmatchedDifference: 0 }))).toBeNull();
    expect(receiptReview(receipt({ cardBatchId: null, feeUnknown: true }))).toBeNull();
  });
  it('requires a stated fee, zero included, with basis, evidence, reason and date', () => {
    expect(feeEvidenceMissing(fee())).toEqual([]);
    expect(feeEvidenceMissing(fee({ fee: '', basis: ' ', occurredOn: '' }))).toEqual([
      'o valor da taxa (zero também precisa ser informado)',
      'a base da taxa',
      'a data da evidência',
    ]);
  });
  it('sends an explicit zero fee and omits an unobserved net amount', () => {
    expect(feeEvidenceRequest(receipt(), fee())).toEqual({
      batchId: 'b1',
      receiptVersion: 4,
      expectedFeeEvidenceVersion: 2,
      confirmedFee: 0,
      basis: 'Contrato',
      evidence: 'Extrato do provedor',
      reason: 'Taxa confirmada',
      occurredOn: '2026-10-27',
    });
    const observed = feeEvidenceRequest(
      receipt(),
      fee({ fee: '350', observed: '11650', postedOn: '2026-11-17' }),
    );
    expect(observed).toMatchObject({
      confirmedFee: 3.5,
      observedNetAmount: 116.5,
      postedOn: '2026-11-17',
    });
  });
  it('sends the observation as typed: blank is none, and a zero is refused before it is sent', () => {
    expect(feeEvidenceMissing(fee({ observed: '0' }))).toEqual([
      'um valor observado maior que zero (ou vazio)',
    ]);
    expect(feeEvidenceMissing(fee({ observed: '1' }))).toEqual([]);
    expect(feeEvidenceRequest(receipt(), fee({ observed: '1' }))).toMatchObject({
      observedNetAmount: 0.01,
    });
    expect(feeEvidenceRequest(receipt(), fee())).not.toHaveProperty('observedNetAmount');
  });
  it('keeps the versions an edit began with and flags a receipt that moved under it', () => {
    const began = receipt();
    const refreshed = receipt({ version: 5, feeEvidenceVersion: 3 });
    // The request is built from the receipt the edit began with, never from a refreshed one.
    expect(feeEvidenceRequest(began, fee())).toMatchObject({
      receiptVersion: 4,
      expectedFeeEvidenceVersion: 2,
    });
    expect(feeEditMoved(began, refreshed)).toBe(true);
    expect(feeEditMoved(began, receipt({ feeEvidenceVersion: 3 }))).toBe(true);
    expect(feeEditMoved(began, receipt())).toBe(false);
    expect(feeEditMoved(null, refreshed)).toBe(false);
    expect(feeEditMoved(began, undefined)).toBe(false);
  });
});

describe('provider batch', () => {
  it("reads any due-date window within the report's 366-day cap", () => {
    expect(claimWindowProblem({ from: '2025-11-20', to: '2026-11-21' })).toBeNull();
    expect(claimWindowProblem({ from: '2025-11-20', to: '2026-11-22' })).toMatch(/366 dias/);
    expect(claimWindowProblem({ from: '2026-11-20', to: '2026-11-19' })).toMatch(/depois/);
    expect(claimWindowProblem({ from: '', to: '2026-11-19' })).toMatch(/duas datas/);
  });
  const input = (over: Partial<BatchInput> = {}): BatchInput => ({
    externalIdentity: ' LOTE-1 ',
    occurredOn: '2026-10-27',
    planningBasisOn: '2026-10-27',
    postedOn: '',
    feeKnown: false,
    fee: '',
    feeBasis: '',
    feeEvidence: '',
    observed: '',
    ...over,
  });
  const item = {
    transactionId: 't1',
    transactionVersion: 2,
    expectedVersion: 5,
    outstanding: 100,
    gross: '4000',
  };
  it('requires a claim, an amount per claim and the fee facts only when the fee is known', () => {
    expect(batchMissing(input(), [])).toEqual(['ao menos um recebível']);
    expect(batchMissing(input(), [{ ...item, gross: '0' }])).toEqual(['o valor de cada recebível']);
    expect(batchMissing(input({ feeKnown: true }), [item])).toEqual([
      'o valor da taxa (zero também precisa ser informado)',
      'a base da taxa',
      'a evidência da taxa',
    ]);
  });
  it('refuses more claims than a batch takes, and a zero observation, before they are sent', () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ ...item, transactionId: `t${i}` }));
    expect(batchMissing(input(), many)).toEqual(['um lote com até 200 recebíveis']);
    expect(batchMissing(input(), many.slice(1))).toEqual([]);
    expect(batchMissing(input({ observed: '0' }), [item])).toEqual([
      'um valor observado maior que zero (ou vazio)',
    ]);
    const provider = { id: 'prov', version: 9 };
    expect(batchRequest(provider, input({ observed: '3990' }), [item])).toMatchObject({
      observedNetAmount: 39.9,
    });
    expect(batchRequest(provider, input(), [item])).not.toHaveProperty('observedNetAmount');
  });
  it('sends the manager amounts and returned versions; an unknown fee stays unknown', () => {
    const unknown = batchRequest({ id: 'prov', version: 9 }, input(), [item]);
    expect(unknown).toEqual({
      providerId: 'prov',
      providerVersion: 9,
      externalIdentity: 'LOTE-1',
      occurredOn: '2026-10-27',
      planningBasisOn: '2026-10-27',
      items: [{ transactionId: 't1', transactionVersion: 2, expectedVersion: 5, grossAmount: 40 }],
    });
    expect(unknown).not.toHaveProperty('confirmedFee');
    const known = batchRequest(
      { id: 'prov', version: 9 },
      input({ feeKnown: true, fee: '0', feeBasis: ' 0% ', feeEvidence: ' Contrato ' }),
      [item],
    );
    expect(known).toMatchObject({
      confirmedFee: 0,
      managerConfirmedFee: true,
      feeBasis: '0%',
      feeEvidence: 'Contrato',
    });
  });
});

describe('bank movements', () => {
  const type = (over: Record<string, unknown>) =>
    ({
      id: 'x',
      active: true,
      systemRole: null,
      direction: 'In',
      financialClass: 'InternalTransfer',
      settlementInstrument: 'None',
      monthlyFinancialRole: 'None',
      requiresTabAccountAndClient: false,
      ...over,
    }) as never;
  it('offers only plain types of the required direction and class', () => {
    const types = [
      type({ id: 'in' }),
      type({ id: 'out', direction: 'Out' }),
      type({ id: 'system', systemRole: 'OpeningBalance' }),
      type({ id: 'pix', settlementInstrument: 'Pix' }),
      type({ id: 'fiado', requiresTabAccountAndClient: true }),
      type({ id: 'fee', direction: 'Out', financialClass: 'OperatingExpenseAndLoss' }),
    ];
    expect(movementTypes(types, 'SafeCollection', 'bank').map((t) => t.id)).toEqual(['in']);
    expect(movementTypes(types, 'SafeCollection', 'source').map((t) => t.id)).toEqual(['out']);
    expect(movementTypes(types, 'BankFee', 'bank').map((t) => t.id)).toEqual(['fee']);
  });
  const movement = (over: Partial<MovementInput> = {}): MovementInput => ({
    kind: 'SafeCollection',
    bankAccountId: 'bank',
    safeAccountId: 'safe',
    bankTypeId: 'bt',
    sourceTypeId: 'st',
    operatorId: 'op',
    amount: '50000',
    occurredOn: '2026-11-16',
    postedOn: '',
    evidence: ' Recibo ',
    observed: false,
    ...over,
  });
  it('requires the safe side for a collection and the observation otherwise', () => {
    expect(movementMissing(movement())).toEqual([]);
    expect(movementMissing(movement({ safeAccountId: null }))).toEqual(['o cofre de origem']);
    expect(movementMissing(movement({ kind: 'BankFee' }))).toEqual([
      'a confirmação de que o movimento foi observado no banco',
    ]);
    expect(movementMissing(movement({ kind: 'BankFee', observed: true, amount: '0' }))).toEqual([
      'o valor',
    ]);
  });
  it('sends the safe source only for a collection and marks other kinds observed', () => {
    expect(movementRequest(movement())).toEqual({
      kind: 'SafeCollection',
      bankAccountId: 'bank',
      safeAccountId: 'safe',
      sourceTransactionTypeId: 'st',
      bankTransactionTypeId: 'bt',
      recordedByOperatorId: 'op',
      amount: 500,
      occurredOn: '2026-11-16',
      observedBankMovement: false,
      evidence: 'Recibo',
    });
    const reimbursement = movementRequest(
      movement({ kind: 'CaixaPrizeReimbursement', observed: true, postedOn: '2026-11-17' }),
    );
    expect(reimbursement).not.toHaveProperty('safeAccountId');
    expect(reimbursement).toMatchObject({ observedBankMovement: true, postedOn: '2026-11-17' });
  });
});
