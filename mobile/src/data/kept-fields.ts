import { parseCalendarDate } from '@loto/core';

/**
 * Shape checks of what a form kept on the device: it is read back only as exactly the fields the
 * form has, each in its own form. What the values mean is decided by the form and the server.
 */
export type FieldCheck = (value: unknown) => boolean;
export const keptText =
  (max: number): FieldCheck =>
  (value) =>
    typeof value === 'string' && value.length <= max;
/** Money entry digits: blank is nothing typed, never zero. */
export const keptDigits: FieldCheck = (value) =>
  typeof value === 'string' && /^\d{0,15}$/.test(value);
export const keptDate: FieldCheck = (value) =>
  value === '' || (typeof value === 'string' && parseCalendarDate(value) !== null);
export const keptId: FieldCheck = (value) =>
  value === null ||
  (typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value));
export const keptFlag: FieldCheck = (value) => typeof value === 'boolean';
export const keptOneOf =
  (options: readonly (string | null)[]): FieldCheck =>
  (value) =>
    options.includes(value as string | null);
/** An object with exactly these fields. */
export function keptForm<T extends object>(
  fields: Readonly<Record<keyof T, FieldCheck>>,
): (value: unknown) => value is T {
  const names = Object.keys(fields) as (keyof T & string)[];
  return (value): value is T =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every(
      (name) =>
        Object.prototype.hasOwnProperty.call(value, name) &&
        fields[name]((value as Record<string, unknown>)[name]),
    );
}
