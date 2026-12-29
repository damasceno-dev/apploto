import {
  endsAfter,
  keptOrTypedInstant,
  offsetSecondsAt,
  usableZone,
  utcToWall,
  wallToUtcCandidates,
} from '@/manager/branch-offset';
import { GAP_MESSAGE, intervalProblems } from '@/manager/past-shift';

const zone = 'America/Sao_Paulo';

describe('branch wall time ↔ instant (past shifts, spec §6.9 clock)', () => {
  it('uses the zone rules on the chosen date, not today', () => {
    expect(offsetSecondsAt(Date.parse('2026-12-25T12:00:00Z'), zone)).toBe(-3 * 3600);
    // January 2018 was daylight saving time in São Paulo (−02:00).
    expect(offsetSecondsAt(Date.parse('2018-01-15T12:00:00Z'), zone)).toBe(-2 * 3600);
    expect(wallToUtcCandidates('2018-01-15', '10:00', zone)).toEqual(['2018-01-15T12:00:00Z']);
    expect(wallToUtcCandidates('2026-12-25', '10:00', zone)).toEqual(['2026-12-25T13:00:00Z']);
  });

  it('has no instant for a skipped wall time and two for a repeated one', () => {
    // 2018-11-04 00:00 jumped to 01:00.
    expect(wallToUtcCandidates('2018-11-04', '00:30', zone)).toEqual([]);
    // 2019-02-17 00:00 (−02) went back to 2019-02-16 23:00 (−03): 23:xx happened twice.
    expect(wallToUtcCandidates('2019-02-16', '23:10', zone)).toEqual([
      '2019-02-17T01:10:00Z',
      '2019-02-17T02:10:00Z',
    ]);
    expect(intervalProblems('2018-11-04', '00:30', '02:00', 'x', zone, '').inicio).toBe(
      GAP_MESSAGE,
    );
  });

  it('takes the first occurrence after the start for an end typed in a repeated hour', () => {
    const start = wallToUtcCandidates('2019-02-16', '23:40', zone)[0]!;
    expect(start).toBe('2019-02-17T01:40:00Z');
    const end = keptOrTypedInstant(
      { day: '2019-02-16', time: '23:20' },
      { day: null, time: '', instant: null },
      zone,
      start,
    );
    expect(end).toBe('2019-02-17T02:20:00Z');
    expect(endsAfter(start, end!)).toBe(true);
    // 22:50 has one instant, before the start: refused on the instants, not on the text.
    const reversed = keptOrTypedInstant(
      { day: '2019-02-16', time: '22:50' },
      { day: null, time: '', instant: null },
      zone,
      start,
    );
    expect(reversed).toBe('2019-02-17T00:50:00Z');
    expect(endsAfter(start, reversed!)).toBe(false);
  });

  it('sends a stored endpoint left as shown with its digits unchanged', () => {
    const stored = '2019-02-17T02:10:37.123456Z';
    expect(utcToWall(stored, zone)).toEqual({ date: '2019-02-16', time: '23:10' });
    expect(
      keptOrTypedInstant(
        { day: '2019-02-16', time: '23:10' },
        { day: '2019-02-16', time: '23:10', instant: stored },
        zone,
      ),
    ).toBe(stored);
    expect(
      keptOrTypedInstant(
        { day: '2026-12-20', time: '08:00' },
        { day: '2026-12-20', time: '08:00', instant: '2026-12-20T11:00:42' },
        zone,
      ),
    ).toBe('2026-12-20T11:00:42Z');
  });

  it('refuses an unknown or missing zone', () => {
    expect(usableZone(null)).toBe(false);
    expect(usableZone('Mars/Olympus')).toBe(false);
    expect(usableZone(zone)).toBe(true);
    expect(wallToUtcCandidates('2026-12-20', '08:00', 'Mars/Olympus')).toEqual([]);
  });

  it('reads both Hermes offset shapes', () => {
    const real = Intl.DateTimeFormat;
    const parts = (list: Intl.DateTimeFormatPart[]) =>
      function Fake() {
        return { formatToParts: () => list };
      } as unknown as typeof Intl.DateTimeFormat;
    try {
      // iOS Hermes: a bare GMT followed by offset digits as separate parts.
      (Intl as { DateTimeFormat: unknown }).DateTimeFormat = parts([
        { type: 'hour', value: '10' },
        { type: 'literal', value: ' ' },
        { type: 'timeZoneName', value: 'GMT' },
        { type: 'literal', value: '-' },
        { type: 'hour', value: '03' },
        { type: 'literal', value: ':' },
        { type: 'minute', value: '00' },
      ]);
      expect(offsetSecondsAt(0, 'Test/iOS')).toBe(-10800);
      (Intl as { DateTimeFormat: unknown }).DateTimeFormat = parts([
        { type: 'timeZoneName', value: 'GMT-02:00' },
        { type: 'literal', value: ' ' },
        { type: 'hour', value: '10' },
      ]);
      expect(offsetSecondsAt(0, 'Test/Android')).toBe(-7200);
    } finally {
      (Intl as { DateTimeFormat: unknown }).DateTimeFormat = real;
    }
  });
});
