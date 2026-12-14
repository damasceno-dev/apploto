/**
 * The server writes .NET `decimal` values as JSON numbers. A JavaScript number keeps only about 15–17
 * significant digits, so an aggregate (a large total, a mean) can arrive with digits the browser
 * cannot hold. The browser client parses responses with `parseWithDecimalTexts`, which keeps the
 * server's own text of each such number on the object and field it arrived in. Displays read it per
 * field (`decimalTextOf(row, 'mean')`), so two fields whose texts parse to the same double — a
 * minimum of `900000000000.00` and a mean of `900000000000.0000588…` — each keep their own text.
 *
 * A field answers only with the text it was parsed with, and only while it still holds that text's
 * double; anything else (no text, a field written later, an object the client built) answers null.
 */

/** A double has exactly 15 significant decimal digits it always round-trips. */
const reliableDigits = 15;
const fieldTexts = new WeakMap<object, ReadonlyMap<string, string>>();

type SourceReviver = (
  this: unknown,
  key: string,
  value: unknown,
  context?: { readonly source?: string },
) => unknown;

function significantDigits(text: string): number {
  const [whole = '', fraction = ''] = text.replace('-', '').split('.');
  return `${whole}${fraction}`.replace(/^0+/, '').replace(/0+$/, '').length;
}

function keepsDigitsBeyondDouble(source: string | undefined): source is string {
  return (
    typeof source === 'string' &&
    /^-?\d+(\.\d+)?$/.test(source) &&
    significantDigits(source) > reliableDigits
  );
}

/**
 * `JSON.parse` that also records, on each parsed object or array, the exact text of every field whose
 * number has more significant digits than a double keeps. The parsed value is otherwise identical.
 */
export function parseWithDecimalTexts(body: string): unknown {
  const reviver: SourceReviver = function (this: unknown, key, value, context) {
    const source = context?.source;
    if (
      typeof value === 'number' &&
      typeof this === 'object' &&
      this !== null &&
      keepsDigitsBeyondDouble(source)
    ) {
      const fields = new Map(fieldTexts.get(this) ?? []);
      fields.set(key, source);
      fieldTexts.set(this, fields);
    }
    return value;
  };
  return JSON.parse(body, reviver as Parameters<typeof JSON.parse>[1]);
}

/** The server's exact decimal text of `holder[key]`, or null when the response held no such text. */
export function decimalTextOf(
  holder: object | null | undefined,
  key: string | number,
): string | null {
  if (typeof holder !== 'object' || holder === null) return null;
  const text = fieldTexts.get(holder)?.get(String(key));
  if (text === undefined) return null;
  const current = (holder as Record<string, unknown>)[String(key)];
  return typeof current === 'number' && Number(text) === current ? text : null;
}

function isContainer(value: unknown): value is object {
  return (
    typeof value === 'object' &&
    value !== null &&
    (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype)
  );
}

/**
 * Query results are structurally shared: an unchanged subtree keeps the previous objects and a
 * changed one is copied. This moves the texts the fresh response recorded onto the objects the
 * cache actually keeps, field by field, so each kept field carries the latest response's text.
 */
export function carryDecimalTexts(from: unknown, to: unknown): void {
  if (!isContainer(from) || !isContainer(to) || from === to) return;
  const texts = fieldTexts.get(from);
  if (texts) fieldTexts.set(to, texts);
  else fieldTexts.delete(to);
  for (const key of Object.keys(from))
    carryDecimalTexts((from as Record<string, unknown>)[key], (to as Record<string, unknown>)[key]);
}
