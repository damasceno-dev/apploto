import { asCents, formatBrl, formatSignedBrl } from '@loto/core';

/**
 * A server figure that is not a whole number of cents (a mean, such as the cash-difference average
 * R$ 191,333…) shown as BRL: rounded half away from zero to cents for display only. The value itself
 * is never used in any calculation here.
 */
export function centsForDisplay(value: number): number {
  const { integer, fraction } = decimalDigits(Math.abs(value));
  const padded = (fraction + '000').slice(0, 3);
  let cents = Number(integer) * 100 + Number(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1;
  return value < 0 && cents !== 0 ? -cents : cents;
}

/**
 * The decimal digits of a non-negative number as JSON wrote it: `String` gives the shortest decimal
 * that reads back as the same number (10000.005, not the binary 10000.00499…), exponents expanded.
 */
function decimalDigits(value: number): { integer: string; fraction: string } {
  const [mantissa = '0', exponentText = '0'] = String(value).toLowerCase().split('e');
  const [whole = '0', part = ''] = mantissa.split('.');
  const digits = whole + part;
  const point = whole.length + Number(exponentText);
  if (point <= 0) return { integer: '0', fraction: '0'.repeat(-point) + digits };
  if (point >= digits.length)
    return { integer: digits + '0'.repeat(point - digits.length), fraction: '' };
  return { integer: digits.slice(0, point), fraction: digits.slice(point) };
}

/** `R$ 191,33`; negatives as `−R$ 191,33` when `signed`, else unsigned when non-negative. */
export function displayBrl(value: number, signed = false): string {
  const cents = centsForDisplay(value);
  return signed || cents < 0 ? formatSignedBrl(asCents(cents)) : formatBrl(asCents(cents));
}
