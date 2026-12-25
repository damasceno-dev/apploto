import { describe, expect, it } from 'vitest';
import {
  keptOrTypedInstant,
  offsetMinutesAt,
  utcToWall,
  wallToUtcCandidates,
  wallToUtcIso,
} from '@/lib/branch-offset';

const zone = 'America/Sao_Paulo';

describe('branch wall time under the server zone on the selected date', () => {
  it('uses today’s offset for a present-day date (control)', () => {
    expect(wallToUtcIso('2026-12-18', '08:00', zone)).toBe('2026-12-18T11:00:00Z');
    expect(wallToUtcIso('2026-12-18', '22:30', zone)).toBe('2026-12-19T01:30:00Z');
    expect(utcToWall('2026-12-19T01:30:00Z', zone)).toEqual({ date: '2026-12-18', time: '22:30' });
  });

  it('applies historical daylight saving (São Paulo, January 2018: UTC−2)', () => {
    expect(offsetMinutesAt(Date.UTC(2018, 0, 15, 12), zone)).toBe(-120);
    expect(wallToUtcIso('2018-01-15', '08:00', zone)).toBe('2018-01-15T10:00:00Z');
    // Late evening stays on the same business date.
    expect(wallToUtcIso('2018-01-15', '23:10', zone)).toBe('2018-01-16T01:10:00Z');
    expect(utcToWall('2018-01-16T01:10:00Z', zone)).toEqual({ date: '2018-01-15', time: '23:10' });
  });

  it('refuses a wall time the zone skipped and takes the first of a repeated one', () => {
    // 2018-11-04: clocks jumped from 00:00 to 01:00.
    expect(wallToUtcIso('2018-11-04', '00:30', zone)).toBeNull();
    expect(wallToUtcIso('2018-11-04', '01:00', zone)).toBe('2018-11-04T03:00:00Z');
    // 2018-02-17 23:30 happened twice (clocks went back at midnight to 23:00); the first is UTC−2.
    expect(wallToUtcIso('2018-02-17', '23:30', zone)).toBe('2018-02-18T01:30:00Z');
    // Midnight boundary after the fall back.
    expect(wallToUtcIso('2018-02-18', '00:00', zone)).toBe('2018-02-18T03:00:00Z');
  });

  it('refuses malformed input and unknown zones', () => {
    expect(wallToUtcIso('2026-12-18', '24:00', zone)).toBeNull();
    expect(wallToUtcIso('2026-02-30', '08:00', zone)).toBeNull();
    expect(wallToUtcIso('2026-12-18', '08:00', 'Not/AZone')).toBeNull();
    expect(utcToWall('not a date', zone)).toBeNull();
  });

  it('keeps an untouched stored endpoint exactly (review round 2)', () => {
    // The second 23:10 of 17/02/2018 (UTC−3) is shown as 23:10; rebuilding it would give the first (01:10Z).
    const repeated = '2018-02-18T02:10:00';
    const shownRepeated = utcToWall(repeated, zone)!;
    expect(shownRepeated).toEqual({ date: '2018-02-17', time: '23:10' });
    expect(wallToUtcIso('2018-02-17', '23:10', zone)).toBe('2018-02-18T01:10:00Z');
    expect(
      keptOrTypedInstant(
        { day: '2018-02-17', time: '23:10' },
        { day: shownRepeated.date, time: shownRepeated.time, instant: repeated },
        zone,
      ),
    ).toBe('2018-02-18T02:10:00Z');
    // Seconds survive on an ordinary date.
    const withSeconds = '2026-12-18T11:00:49.1234567Z';
    expect(
      keptOrTypedInstant(
        { day: '2026-12-18', time: '08:00' },
        { day: '2026-12-18', time: '08:00', instant: withSeconds },
        zone,
      ),
    ).toBe(withSeconds);
    // A changed time, or a changed day, is the typed wall time.
    expect(
      keptOrTypedInstant(
        { day: '2026-12-18', time: '08:30' },
        { day: '2026-12-18', time: '08:00', instant: withSeconds },
        zone,
      ),
    ).toBe('2026-12-18T11:30:00Z');
    expect(
      keptOrTypedInstant(
        { day: '2026-12-17', time: '08:00' },
        { day: '2026-12-18', time: '08:00', instant: withSeconds },
        zone,
      ),
    ).toBe('2026-12-17T11:00:00Z');
  });

  it('resolves a retyped end in a repeated hour after a kept start', () => {
    expect(wallToUtcCandidates('2018-02-17', '23:50', zone)).toEqual([
      '2018-02-18T01:50:00Z',
      '2018-02-18T02:50:00Z',
    ]);
    expect(wallToUtcCandidates('2018-11-04', '00:30', zone)).toEqual([]);
    expect(
      keptOrTypedInstant(
        { day: '2018-02-17', time: '23:50' },
        { day: '2018-02-17', time: '23:40', instant: '2018-02-18T02:40:00Z' },
        zone,
        '2018-02-18T02:10:00Z',
      ),
    ).toBe('2018-02-18T02:50:00Z');
    // Without a start to follow, the first occurrence.
    expect(
      keptOrTypedInstant(
        { day: '2018-02-17', time: '23:50' },
        { day: '2018-02-17', time: '23:40', instant: null },
        zone,
      ),
    ).toBe('2018-02-18T01:50:00Z');
  });

  it('orders across the repeated hour by instant, not by clock text (review round 3)', () => {
    // Kept start 23:40 (UTC−2, 01:40Z); a typed end of 23:20 is the second 23:20 (UTC−3, 02:20Z): 40 minutes later.
    expect(
      keptOrTypedInstant(
        { day: '2018-02-17', time: '23:20' },
        { day: '2018-02-17', time: '23:55', instant: '2018-02-18T01:55:00Z' },
        zone,
        '2018-02-18T01:40:00Z',
      ),
    ).toBe('2018-02-18T02:20:00Z');
    // Genuinely reversed: 22:50 exists once (00:50Z), before the start; it stays before, for the order check to refuse.
    expect(
      keptOrTypedInstant(
        { day: '2018-02-17', time: '22:50' },
        { day: '2018-02-17', time: '23:55', instant: '2018-02-18T01:55:00Z' },
        zone,
        '2018-02-18T01:40:00Z',
      ),
    ).toBe('2018-02-18T00:50:00Z');
  });
});
