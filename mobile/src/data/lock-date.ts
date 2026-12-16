import { formatDate, parseCalendarDate } from '@loto/core';

/** The server's "never locked" sentinel is the minimum date (0001-01-01), never a real lock. */
export const neverLocked = (lockDate: string | null | undefined): boolean =>
  !lockDate || lockDate.slice(0, 10) <= '0001-01-01';

/** The lock state in words, the same on every screen: **Nunca bloqueado** or the lock date. */
export function lockDateText(lockDate: string | null | undefined): string {
  if (neverLocked(lockDate)) return 'Nunca bloqueado';
  const date = parseCalendarDate(lockDate!.slice(0, 10));
  return `Data de bloqueio ${date ? formatDate(date) : lockDate}`;
}
