// Branch wall time ↔ UTC instant for the past-shift commands (spec §6.9 clock, §6.20 F2). The zone is
// the IANA identifier `GET /branch/current` publishes (`timeZone`, v70); its rules on the chosen date
// apply (historical daylight saving included), never today's offset and never the device's zone.
// Hermes formats the offset differently per OS: iOS tags the offset digits as hour/minute/literal
// parts after a bare `GMT`, Android gives one complete `GMT-03:00` part (same handling as
// `@loto/core`'s instant formatter, accepted natively in Shared M3).

const dayMs = 86_400_000;
const pad = (value: number, size = 2) => String(value).padStart(size, '0');
const wallPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const zoned = /[zZ]|[+-]\d{2}:\d{2}$/;
const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatter(timeZone: string): Intl.DateTimeFormat | null {
  if (formatters.has(timeZone)) return formatters.get(timeZone)!;
  let made: Intl.DateTimeFormat | null = null;
  try {
    made = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
      hour: '2-digit',
      hourCycle: 'h23',
      numberingSystem: 'latn',
    });
  } catch {
    made = null;
  }
  formatters.set(timeZone, made);
  return made;
}

/** The zone's offset from UTC, in seconds, at a UTC instant; null when the zone is unknown. */
export function offsetSecondsAt(utcMs: number, timeZone: string): number | null {
  const format = formatter(timeZone);
  if (!format) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = format.formatToParts(new Date(utcMs));
  } catch {
    return null;
  }
  const zoneIndex = parts.findIndex((part) => part.type === 'timeZoneName');
  if (zoneIndex < 0) return null;
  let name = parts[zoneIndex]!.value;
  if (name === 'GMT' || name === 'UTC') {
    const suffix = parts
      .slice(zoneIndex + 1)
      .map((part) => part.value)
      .join('')
      .trim();
    if (/^[+-]/.test(suffix)) name += suffix;
  }
  if (name === 'GMT' || name === 'UTC') return 0;
  const match = /^(?:GMT|UTC)([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(name);
  if (!match || Number(match[2]) > 23 || Number(match[3]) > 59) return null;
  const seconds = Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0);
  return match[1] === '-' ? -seconds : seconds;
}

/** True when the engine knows the zone (a usable zone is required before anything is converted). */
export function usableZone(timeZone: string | null | undefined): timeZone is string {
  return !!timeZone && offsetSecondsAt(Date.UTC(2020, 0, 1), timeZone) !== null;
}

function wallMs(date: string, time: string): number | null {
  const match = wallPattern.exec(`${date}T${time}`);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(ms);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) return null;
  return ms;
}

/** Epoch ms of an API instant (with `Z` or an offset; an offset-free one is read as UTC). */
export function instantMs(instant: string): number | null {
  const ms = Date.parse(zoned.test(instant) ? instant : `${instant}Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** The branch wall date `YYYY-MM-DD` and `hh:mm` of a UTC instant the API returned. */
export function utcToWall(
  instant: string,
  timeZone: string,
): { readonly date: string; readonly time: string } | null {
  const ms = instantMs(instant);
  if (ms === null) return null;
  const offset = offsetSecondsAt(ms, timeZone);
  if (offset === null) return null;
  const at = new Date(ms + offset * 1000);
  return {
    date: `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`,
    time: `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`,
  };
}

const iso = (utcMs: number) => {
  const at = new Date(utcMs);
  return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}T${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:00Z`;
};

/**
 * Every UTC instant (ascending) of a branch wall date and `hh:mm` under the zone's rules on that
 * date: none for a skipped wall time (spring forward), two for a repeated one (fall back).
 */
export function wallToUtcCandidates(date: string, time: string, timeZone: string): string[] {
  const wall = wallMs(date, time);
  if (wall === null) return [];
  const offsets = new Set<number>();
  for (const probe of [wall - dayMs, wall, wall + dayMs]) {
    const offset = offsetSecondsAt(probe, timeZone);
    if (offset === null) return [];
    offsets.add(offset);
  }
  return [...new Set([...offsets].map((offset) => wall - offset * 1000))]
    .filter((utcMs) => {
      const back = utcToWall(new Date(utcMs).toISOString(), timeZone);
      return back !== null && back.date === date && back.time === time;
    })
    .sort((x, y) => x - y)
    .map(iso);
}

/**
 * The instant to send for an interval endpoint. Left as shown (same wall day and time as the stored
 * instant), the stored instant goes back with its digits unchanged (`Z` added when absent): seconds
 * and the repeated-hour occurrence are kept. Otherwise the typed wall time is converted (null in a
 * skipped hour); with `after` (an end), a repeated wall time takes its first occurrence after it.
 */
export function keptOrTypedInstant(
  typed: { readonly day: string | null; readonly time: string },
  shown: { readonly day: string | null; readonly time: string; readonly instant: string | null },
  timeZone: string,
  after?: string | null,
): string | null {
  if (shown.instant && typed.day === shown.day && typed.time === shown.time)
    return zoned.test(shown.instant) ? shown.instant : `${shown.instant}Z`;
  if (typed.day === null) return null;
  const candidates = wallToUtcCandidates(typed.day, typed.time, timeZone);
  const floor = after ? instantMs(after) : null;
  return (
    (floor === null ? undefined : candidates.find((c) => instantMs(c)! > floor)) ??
    candidates[0] ??
    null
  );
}

/** True when `end` falls strictly after `start` (compared as instants, never as clock text). */
export function endsAfter(start: string, end: string): boolean {
  const a = instantMs(start);
  const b = instantMs(end);
  return a !== null && b !== null && b > a;
}
