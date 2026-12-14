import { formatDate, parseCalendarDate } from '@loto/core';

/**
 * The branch lock date in words, the same on every screen: **Data de bloqueio dd/mm/aaaa**, or
 * **Nunca bloqueado** for the server's never-locked value (`0001-01-01`, null or empty).
 */
export function lockDateText(lockDate: string | null | undefined): string {
  if (!lockDate || lockDate.startsWith('0001-01-01')) return 'Nunca bloqueado';
  const parsed = parseCalendarDate(lockDate.slice(0, 10));
  return `Data de bloqueio ${parsed ? formatDate(parsed) : lockDate.slice(0, 10)}`;
}
