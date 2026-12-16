import {
  type RequestTimeEntrySegmentJson,
  type RequestUpsertTimeEntryJson,
  type ResponseTimeEntryBalanceSummaryDayJson,
  type ResponseTimeEntryJson,
  type TimeEntryStatus,
} from '@loto/api';
import {
  addDays,
  addMonths,
  daysBetween,
  formatDate,
  formatWallDateTime,
  parseCalendarDate,
  parseDateInput,
  parseWallTime,
  type CalendarDate,
} from '@loto/core';

export interface Period {
  readonly from: CalendarDate;
  readonly to: CalendarDate;
}

export function datePart(value: string | null | undefined): CalendarDate | null {
  if (!value) return null;
  return parseCalendarDate(value.slice(0, 10));
}

export function monthPeriod(today: string): Period {
  const parsed = datePart(today);
  const start = parsed
    ? parseCalendarDate(`${parsed.slice(0, 8)}01`)!
    : ('2026-01-01' as CalendarDate);
  return { from: start, to: addDays(addMonths(start, 1), -1) };
}

export function validPeriod(
  from: string | null | undefined,
  to: string | null | undefined,
): Period | null {
  const start = datePart(from);
  const end = datePart(to);
  if (!start || !end) return null;
  const span = daysBetween(start, end);
  return span >= 0 && span <= 366 ? { from: start, to: end } : null;
}

export interface DayTrailRow {
  readonly date: CalendarDate;
  readonly entry: ResponseTimeEntryBalanceSummaryDayJson | null;
}

/** Expands a validated period into every calendar day, labelling missing days as `entry: null` (Sem registro). */
export function dayTrail(
  from: CalendarDate,
  to: CalendarDate,
  days: readonly ResponseTimeEntryBalanceSummaryDayJson[],
): readonly DayTrailRow[] {
  const span = daysBetween(from, to);
  if (span < 0 || span > 366) return [];
  const byDate = new Map(days.map((item) => [item.date.slice(0, 10), item]));
  return Array.from({ length: span + 1 }, (_, index) => {
    const date = addDays(from, index);
    return { date, entry: byDate.get(date) ?? null };
  });
}

/** Derived per-day target = TotalHours - BalanceHours (valid for single-operator returned days only). */
export function dailyTargetHours(day: ResponseTimeEntryBalanceSummaryDayJson): number {
  return Math.round((day.totalHours - day.balanceHours) * 10000) / 10000;
}

export function memberTapPayload(
  operatorId: string,
  date: CalendarDate,
  action: 'Open' | 'Close',
): RequestUpsertTimeEntryJson {
  return { operatorId, date, status: 'Present', action };
}

const wallIso = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,7})?)?$/;

export function isValidWallIso(value: string): boolean {
  return wallIso.test(value) && datePart(value) !== null;
}

/** Formats an API wall-clock timestamp for editable pt-BR input (`dd/mm/aaaa HH:mm`). */
export function formatWallInput(value: string | null | undefined): string {
  if (!value) return '';
  return isValidWallIso(value) ? formatWallDateTime(value) : value;
}

/**
 * Parses editable wall-clock input into an ISO wall-clock timestamp (`YYYY-MM-DDTHH:mm:00`).
 * Accepts `dd/mm/aaaa HH:mm`, ISO `YYYY-MM-DDTHH:mm(:ss)`, or shorthand `HH:mm` (bound to `fallbackDate`).
 * Returns null if the text cannot be parsed.
 */
export function parseWallInput(value: string, fallbackDate?: CalendarDate | null): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isValidWallIso(trimmed)) return trimmed.length === 16 ? `${trimmed}:00` : trimmed;
  const full = /^(\d{2}\/\d{2}\/\d{4})\s+(\d{2}:\d{2})$/.exec(trimmed);
  if (full) {
    const d = parseDateInput(full[1]!);
    const t = parseWallTime(full[2]!);
    if (d && t) return `${d}T${full[2]}:00`;
    return null;
  }
  const short = /^(\d{2}:\d{2})$/.exec(trimmed);
  if (short && fallbackDate && parseWallTime(short[1]!)) {
    return `${fallbackDate}T${short[1]}:00`;
  }
  return null;
}

/** Offset-free arithmetic for live elapsed duration display only (never sent to the server). */
export function wallMilliseconds(value: string): number | null {
  const [d, t] = value.split('T');
  if (!d || !t) return null;
  const [year, month, day] = d.split('-').map(Number);
  const [hour, minute, second = 0] = t.split(':').map(Number);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute)
  )
    return null;
  return Date.UTC(year!, month! - 1, day!, hour!, minute!, Math.floor(second));
}

export interface SegmentDraft {
  readonly key: string;
  readonly id: string | null;
  readonly clockIn: string;
  readonly clockOut: string;
  /** Formatted server ClockOut loaded into the input; unchanged text preserves exact server seconds. */
  readonly originalClockOutText?: string;
}

export function draftsFromEntry(entry: ResponseTimeEntryJson): SegmentDraft[] {
  return entry.segments
    .filter((segment) => segment.active)
    .map((segment) => {
      const formattedOut = formatWallInput(segment.clockOut);
      return {
        key: segment.id,
        id: segment.id,
        clockIn: segment.clockIn,
        clockOut: formattedOut,
        originalClockOutText: formattedOut,
      };
    });
}

/** Deterministic persisted identity/audit stamp (excludes live-recomputed running totals). */
export function entryResourceStamp(entry: ResponseTimeEntryJson | null): string {
  if (!entry) return '';
  return JSON.stringify({
    id: entry.id,
    version: entry.version,
    active: entry.active,
    status: entry.status,
    updatedAt: entry.updatedAt ?? null,
    segments: entry.segments
      .filter((s) => s.active)
      .map((s) => ({
        id: s.id,
        clockIn: s.clockIn,
        clockOut: s.clockOut ?? null,
        updatedAt: s.updatedAt ?? null,
      })),
  });
}

export function isLockedDate(
  date: string | null | undefined,
  lockDate: string | null | undefined,
): boolean {
  const entryDay = datePart(date);
  const lockDay = datePart(lockDate);
  return Boolean(entryDay && lockDay && entryDay <= lockDay);
}

/** Catalog verbatim confirmation text for whole-day removal. */
export function timeEntryRemovalConfirmation(date: string, operatorName: string): string {
  const parsed = datePart(date);
  const label = parsed ? formatDate(parsed) : date;
  return `O registro de ${label} de ${operatorName} será removido. O dia passa a contar como sem registro e sai do banco de horas. Essa ação não pode ser desfeita.`;
}

export function buildAdminSnapshot(
  operatorId: string,
  date: CalendarDate,
  status: TimeEntryStatus,
  drafts: readonly SegmentDraft[],
  base: ResponseTimeEntryJson | null,
): { readonly payload: RequestUpsertTimeEntryJson } | { readonly error: string } {
  const segments: RequestTimeEntrySegmentJson[] = [];
  if (base) {
    const activeBase = base.segments.filter((segment) => segment.active);
    for (const persisted of activeBase) {
      const match = drafts.find((draft) => draft.id === persisted.id);
      if (!match) {
        return {
          error:
            'Releia o registro. Todos os segmentos ativos precisam permanecer no dia; para remover, use a ação do segmento.',
        };
      }
    }
  }

  for (const draft of drafts) {
    const persisted = draft.id
      ? base?.segments.find((segment) => segment.active && segment.id === draft.id)
      : null;
    const clockIn = persisted ? persisted.clockIn : parseWallInput(draft.clockIn, date);
    if (!clockIn) {
      return {
        error:
          'Informe a entrada em formato válido (dd/mm/aaaa HH:mm ou HH:mm) no horário da filial.',
      };
    }
    let clockOut: string | null = null;
    if (
      persisted &&
      draft.originalClockOutText !== undefined &&
      draft.clockOut.trim() === draft.originalClockOutText.trim()
    ) {
      clockOut = persisted.clockOut ?? null;
    } else if (draft.clockOut.trim() !== '') {
      const parsedOut = parseWallInput(draft.clockOut, date);
      if (!parsedOut) {
        return {
          error:
            'Informe a saída em formato válido (dd/mm/aaaa HH:mm ou HH:mm) no horário da filial.',
        };
      }
      clockOut = parsedOut;
    }
    segments.push({
      id: persisted ? persisted.id : null,
      clockIn,
      clockOut,
    });
  }

  return {
    payload: {
      operatorId,
      date,
      status,
      segments,
    },
  };
}
