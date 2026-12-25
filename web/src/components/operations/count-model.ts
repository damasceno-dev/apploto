import type {
  RequestPutDailyCloseItemsJson,
  ResponseDailyCloseReviewJson,
  ResponseProductJson,
  SessionCloseField,
} from '@loto/api';
import {
  evaluateMoneyExpression,
  formatBrlAmount,
  centsFromWire,
  asCents,
  wireFromCents,
} from '@loto/core';
import type { CountInput } from './money-expression';

export interface CountDraft {
  repeatBefore?: Record<string, CountInput>;
  values: Record<string, CountInput>;
  fields: Record<SessionCloseField, CountInput>;
  notes: string;
}
export const closeFieldLabels: Record<SessionCloseField, string> = {
  TerminalReport: 'Relatório do terminal',
  BolaoFee: 'Tarifa Bolão',
  SpecialFee: 'Tarifa Especial',
};
export function amountText(value: number | null | undefined): string {
  if (value == null) return '';
  const cents = centsFromWire(value);
  return `${cents < 0 ? '-' : ''}${formatBrlAmount(asCents(Math.abs(cents)))}`;
}
export function countDraft(review: ResponseDailyCloseReviewJson): CountDraft {
  return {
    values: Object.fromEntries(
      review.items
        .filter((x) => !x.isCashVarianceProduct)
        .map((x) => [x.productId, { text: amountText(x.closingValue), accepted: false }]),
    ),
    fields: Object.fromEntries(
      Object.keys(closeFieldLabels).map((field) => [
        field,
        {
          text: amountText(review.closeFields.find((x) => x.field === field)?.value ?? 0),
          // Persisted amounts are already evaluated; a signed wire value is not new arithmetic.
          accepted: true,
        },
      ]),
    ) as CountDraft['fields'],
    notes: review.notes ?? '',
  };
}
type ReviewRow = ResponseDailyCloseReviewJson['items'][number];

/** A product deactivated after this close saved its count (gap AA): still correctable, never cleared. */
export function isDeactivatedRow(row: ReviewRow): boolean {
  return !row.isCashVarianceProduct && row.isProductActive === false;
}

/** A deactivated row left blank: the server would keep the old count, so the save is held instead. */
export function blankDeactivatedRows(
  draft: CountDraft,
  review: ResponseDailyCloseReviewJson,
): ReviewRow[] {
  return review.items.filter(
    (row) => isDeactivatedRow(row) && !(draft.values[row.productId]?.text ?? '').trim(),
  );
}

/**
 * True only for a server that predates gap AA (no `isProductActive` on the review): a saved value of a
 * product the catalog no longer lists then cannot round-trip, so the whole count stays protected.
 */
export function unsupportedCount(
  review: ResponseDailyCloseReviewJson,
  products: readonly ResponseProductJson[] | undefined,
): boolean {
  if (review.items.every((x) => x.isCashVarianceProduct || x.isProductActive != null)) return false;
  if (!products) return true;
  const active = new Set(products.filter((x) => x.active).map((x) => x.id));
  return review.items.some(
    (x) => !x.isCashVarianceProduct && x.closingValue != null && !active.has(x.productId),
  );
}
export function countPayload(
  draft: CountDraft,
  review: ResponseDailyCloseReviewJson,
): RequestPutDailyCloseItemsJson | null {
  const supported = new Set(
    review.items.filter((x) => !x.isCashVarianceProduct).map((x) => x.productId),
  );
  if (Object.keys(draft.values).some((id) => !supported.has(id))) return null;
  const items: NonNullable<RequestPutDailyCloseItemsJson['items']> = [];
  for (const row of review.items.filter((x) => !x.isCashVarianceProduct)) {
    const value = draft.values[row.productId];
    if (!value) return null;
    if (!value.text.trim()) {
      // Leaving a deactivated product out keeps its saved count on the server; refuse to look like a removal.
      if (isDeactivatedRow(row)) return null;
      continue;
    }
    const result = evaluateMoneyExpression(value.text);
    if (result.status !== 'ok' || (result.expression && !value.accepted)) return null;
    items.push({ productId: row.productId, value: wireFromCents(result.cents) });
  }
  const closeFields: NonNullable<RequestPutDailyCloseItemsJson['closeFields']> = [];
  for (const field of Object.keys(closeFieldLabels) as SessionCloseField[]) {
    const value = draft.fields[field];
    const result = evaluateMoneyExpression(value.text.trim() || '0', {
      allowNegative: field === 'TerminalReport',
    });
    if (result.status !== 'ok' || (result.expression && !value.accepted)) return null;
    const wire = wireFromCents(result.cents);
    if (wire !== (review.closeFields.find((x) => x.field === field)?.value ?? 0))
      closeFields.push({ field, value: wire });
  }
  return { items, notes: draft.notes, closeFields };
}

/** Stored candidates contain input only, never authority, versions, tokens or write acknowledgments. */
export function isCountDraft(
  value: unknown,
  review: ResponseDailyCloseReviewJson,
): value is CountDraft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Partial<CountDraft>;
  const valid = (input: unknown) =>
    input !== null &&
    typeof input === 'object' &&
    typeof (input as CountInput).text === 'string' &&
    (input as CountInput).text.length <= 256 &&
    typeof (input as CountInput).accepted === 'boolean';
  return (
    typeof draft.notes === 'string' &&
    draft.notes.length <= 1000 &&
    !!draft.values &&
    !!draft.fields &&
    (draft.repeatBefore === undefined ||
      (typeof draft.repeatBefore === 'object' &&
        draft.repeatBefore !== null &&
        Object.entries(draft.repeatBefore).every(
          ([id, input]) =>
            review.items.some((row) => row.productId === id && !row.isCashVarianceProduct) &&
            valid(input),
        ))) &&
    Object.keys(draft.values).every((id) =>
      review.items.some((row) => !row.isCashVarianceProduct && row.productId === id),
    ) &&
    review.items
      .filter((x) => !x.isCashVarianceProduct)
      .every((x) => valid(draft.values?.[x.productId])) &&
    Object.keys(closeFieldLabels).every((x) => valid(draft.fields?.[x as SessionCloseField]))
  );
}
