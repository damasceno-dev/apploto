import { describe, expect, it } from 'vitest';
import type { ResponseDailyCloseReviewJson, ResponseProductJson } from '@loto/api';
import {
  amountText,
  countDraft,
  countPayload,
  isCountDraft,
  unsupportedCount,
} from '@/components/operations/count-model';

function review(): ResponseDailyCloseReviewJson {
  return {
    id: 'session',
    version: 20,
    date: '2026-11-14T00:00:00',
    status: 'Draft',
    accountId: 'cashbox',
    accountName: 'Caixa',
    branchId: 'branch',
    openedByUserId: 'opener',
    openedByUserName: 'Ana',
    createdAt: '2026-11-14T10:00:00Z',
    custody: {
      mappingState: 'Ready',
      origin: 'Started',
      countRevision: 1,
      ledgerRevision: 1,
      openingRevision: 1,
      openingAcknowledged: true,
      custodyHistoryComplete: true,
    },
    count: {
      confirmationToken: 'opaque',
      countRevision: 1,
      ledgerRevision: 1,
      openingRevision: 1,
      candidateState: 'NotConferred',
      requiresStillObservedConfirmation: false,
    },
    allowedActions: {
      canSaveCount: true,
      canConferir: true,
      canRecount: false,
      canSubmit: false,
      canRecall: false,
      canApprove: false,
      canApproveAsSingleManager: false,
      canReject: false,
      canReopen: false,
    },
    closeFields: [],
    items: [
      {
        productId: 'cash',
        productName: 'Dinheiro',
        displayOrder: 1,
        openingValue: 20,
        closingValue: 10,
        isCashVarianceProduct: false,
      },
      {
        productId: 'variance',
        productName: 'Diferença',
        displayOrder: 2,
        isCashVarianceProduct: true,
      },
    ],
  };
}
describe('operator count boundary', () => {
  it('never sends the system variance row or an unchanged close field', () => {
    const source = review();
    const payload = countPayload(countDraft(source), source)!;
    expect(payload.items).toEqual([{ productId: 'cash', value: 10 }]);
    expect(payload.closeFields).toEqual([]);
    expect(JSON.stringify(payload)).not.toContain('opaque');
  });
  it('allows a persisted negative report after reload without accepting arithmetic again', () => {
    const source = review();
    source.closeFields = [{ field: 'TerminalReport', value: -2, revision: 1 }];
    const payload = countPayload(countDraft(source), source);
    expect(payload).not.toBeNull();
    expect(payload!.closeFields).toEqual([]);
  });
  it('keeps blank distinct from an explicit zero', () => {
    const source = review();
    const draft = countDraft(source);
    draft.values.cash = { text: '', accepted: false };
    expect(countPayload(draft, source)?.items).toEqual([]);
    draft.values.cash = { text: '0', accepted: false };
    expect(countPayload(draft, source)?.items).toEqual([{ productId: 'cash', value: 0 }]);
  });
  it('blocks every write while any arithmetic expression is incomplete or unaccepted', () => {
    const source = review();
    const draft = countDraft(source);
    draft.values.cash = { text: '20 +', accepted: false };
    expect(countPayload(draft, source)).toBeNull();
    draft.values.cash = { text: '20 + 5,50', accepted: false };
    expect(countPayload(draft, source)).toBeNull();
    draft.values.cash.accepted = true;
    expect(countPayload(draft, source)?.items).toEqual([{ productId: 'cash', value: 25.5 }]);
  });
  it('accepts a signed report only after arithmetic acceptance and refuses negative fees', () => {
    const source = review();
    const draft = countDraft(source);
    draft.fields.TerminalReport = { text: '-12,50', accepted: false };
    expect(countPayload(draft, source)).toBeNull();
    draft.fields.TerminalReport.accepted = true;
    expect(countPayload(draft, source)?.closeFields).toEqual([
      { field: 'TerminalReport', value: -12.5 },
    ]);
    draft.fields.BolaoFee = { text: '-1', accepted: true };
    expect(countPayload(draft, source)).toBeNull();
  });
  it('clearing a fee sends zero; untouched server fees remain omitted', () => {
    const source = review();
    source.closeFields = [{ field: 'BolaoFee', value: 4.5, revision: 1 }];
    const draft = countDraft(source);
    expect(countPayload(draft, source)?.closeFields).toEqual([]);
    draft.fields.BolaoFee = { text: '', accepted: false };
    expect(countPayload(draft, source)?.closeFields).toEqual([{ field: 'BolaoFee', value: 0 }]);
  });
  it('locks the whole count when the active catalog cannot prove every stored product', () => {
    const source = review();
    const active: ResponseProductJson[] = [
      {
        id: 'cash',
        name: 'Dinheiro',
        displayOrder: 1,
        branchId: 'branch',
        createdAt: '',
        active: true,
      },
    ];
    expect(unsupportedCount(source, undefined)).toBe(true);
    expect(unsupportedCount(source, [])).toBe(true);
    expect(unsupportedCount(source, [{ ...active[0]!, active: false }])).toBe(true);
    expect(unsupportedCount(source, active)).toBe(false);
    expect(source.items[0]?.closingValue).toBe(10);
  });
  it('retains only input, validates every row and formats negative wire values without hiding the sign', () => {
    const source = review();
    const draft = countDraft(source);
    expect(isCountDraft(draft, source)).toBe(true);
    expect(isCountDraft({ ...draft, values: {} }, source)).toBe(false);
    expect(amountText(-12.5)).toBe('-12,50');
    expect(amountText(null)).toBe('');
  });
  it('never trims a retained row that disappeared from the current review', () => {
    const source = review();
    const draft = countDraft(source);
    draft.values.retired = { text: '25,00', accepted: false };
    expect(countPayload(draft, source)).toBeNull();
    expect(isCountDraft(draft, source)).toBe(false);
    expect(draft.values.retired.text).toBe('25,00');
  });
});
