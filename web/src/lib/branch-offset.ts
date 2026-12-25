// Branch wall time ↔ UTC instant for commands whose contract takes instants (the past-shift interval,
// spec §6.20 F2). The server publishes the IANA zone it computes branch-local dates in
// (`GET /branch/current` → `TimeZone`, v70); the conversion applies that zone's rules on the selected date
// (historical daylight saving included), never today's offset and never the device's zone.

const dayMs = 86_400_000;
const pad = (value: number, size = 2) => String(value).padStart(size, '0');
const wallPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The zone's offset from UTC, in minutes, at a UTC instant; null when the zone is unknown. */
export function offsetMinutesAt(utcMs: number, timeZone: string): number | null {
  let name: string | undefined;
  try {
    name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(utcMs))
      .find((part) => part.type === 'timeZoneName')?.value;
  } catch {
    return null;
  }
  if (name === 'GMT') return 0;
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(name ?? '');
  if (!match) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}

function wallParts(date: string, time: string) {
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

/** The branch wall date `YYYY-MM-DD` and `hh:mm` of a UTC instant the API returned (with `Z` or an offset). */
export function utcToWall(
  instant: string,
  timeZone: string,
): { readonly date: string; readonly time: string } | null {
  const ms = Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(instant) ? instant : `${instant}Z`);
  if (!Number.isFinite(ms)) return null;
  const offset = offsetMinutesAt(ms, timeZone);
  if (offset === null) return null;
  const at = new Date(ms + offset * 60_000);
  return {
    date: `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`,
    time: `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`,
  };
}

/**
 * Every UTC instant (ISO, `Z`, ascending) of a branch wall date and `hh:mm` under the zone's rules on that date: none
 * for a wall time the zone skips (the spring-forward gap), two for one it repeats (fall back), otherwise one.
 */
export function wallToUtcCandidates(date: string, time: string, timeZone: string): string[] {
  const wallMs = wallParts(date, time);
  if (wallMs === null) return [];
  const offsets = new Set<number>();
  for (const probe of [wallMs - dayMs, wallMs, wallMs + dayMs]) {
    const offset = offsetMinutesAt(probe, timeZone);
    if (offset === null) return [];
    offsets.add(offset);
  }
  return [...new Set([...offsets].map((offset) => wallMs - offset * 60_000))]
    .filter((utcMs) => {
      const back = utcToWall(new Date(utcMs).toISOString(), timeZone);
      return back !== null && back.date === date && back.time === time;
    })
    .sort((x, y) => x - y)
    .map((utcMs) => {
      const at = new Date(utcMs);
      return `${pad(at.getUTCFullYear(), 4)}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}T${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:00Z`;
    });
}

/**
 * The UTC instant (ISO, `Z`) of a branch wall date and `hh:mm` under the zone's rules on that date. A wall time the
 * zone skips (the spring-forward gap) has no instant and returns null; one it repeats (fall back) resolves to its
 * first occurrence.
 */
export function wallToUtcIso(date: string, time: string, timeZone: string): string | null {
  return wallToUtcCandidates(date, time, timeZone)[0] ?? null;
}

/**
 * The instant to send for an interval endpoint the person may have edited. When its wall day and time are still the
 * ones shown from a stored instant, that stored instant is returned with its digits unchanged (`Z` added when the API
 * wrote none): rebuilding it from `hh:mm` would drop its seconds and move a repeated wall time to its first
 * occurrence. Otherwise the typed wall time is converted under the zone (null in a skipped hour or without a day); with
 * `after` (an end), a repeated wall time resolves to its first occurrence after that instant.
 */
export function keptOrTypedInstant(
  typed: { readonly day: string | null; readonly time: string },
  shown: { readonly day: string | null; readonly time: string; readonly instant: string | null },
  timeZone: string,
  after?: string | null,
): string | null {
  if (shown.instant && typed.day === shown.day && typed.time === shown.time)
    return /[zZ]|[+-]\d{2}:\d{2}$/.test(shown.instant) ? shown.instant : `${shown.instant}Z`;
  if (typed.day === null) return null;
  const candidates = wallToUtcCandidates(typed.day, typed.time, timeZone);
  // An end typed in a repeated hour is the first occurrence after the start (the one that keeps the interval).
  const floor = after
    ? Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(after) ? after : `${after}Z`)
    : null;
  return (
    (floor === null ? undefined : candidates.find((c) => Date.parse(c) > floor)) ??
    candidates[0] ??
    null
  );
}
