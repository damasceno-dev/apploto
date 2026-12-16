import { describe, expect, it } from 'vitest';
import { TimeEntryStatus, type ResponseTimeEntryJson } from '@loto/api';
import { parseCalendarDate } from '@loto/core';
import {
  buildAdminSnapshot,
  dailyTargetHours,
  dayTrail,
  draftsFromEntry,
  entryResourceStamp,
  isLockedDate,
  memberTapPayload,
  monthPeriod,
  parseWallInput,
  timeEntryRemovalConfirmation,
  validPeriod,
} from '@/components/time/time-contracts';

const d = (iso: string) => parseCalendarDate(iso)!;

const baseEntry: ResponseTimeEntryJson = {
  id: '11111111-1111-1111-1111-111111111111',
  date: '2026-12-10T00:00:00',
  status: TimeEntryStatus.Present,
  totalHours: 8,
  balanceHours: 0,
  isInProgress: false,
  operatorId: '22222222-2222-2222-2222-222222222222',
  operatorName: 'Ana Operadora',
  branchId: '33333333-3333-3333-3333-333333333333',
  createdAt: '2026-12-10T08:00:00Z',
  updatedAt: '2026-12-10T17:00:00Z',
  updatedByUserId: '44444444-4444-4444-4444-444444444444',
  version: 1,
  active: true,
  segments: [
    {
      id: '55555555-5555-5555-5555-555555555555',
      clockIn: '2026-12-10T08:00:00',
      clockOut: '2026-12-10T12:00:00',
      createdAt: '2026-12-10T08:00:00Z',
      updatedAt: '2026-12-10T12:00:00Z',
      updatedByUserId: '44444444-4444-4444-4444-444444444444',
      active: true,
    },
  ],
};

describe('time-contracts', () => {
  it('computes month period and validates 366-day inclusive spans', () => {
    expect(monthPeriod('2026-02-15')).toEqual({ from: d('2026-02-01'), to: d('2026-02-28') });
    expect(validPeriod('2026-01-01', '2026-01-01')).toEqual({
      from: d('2026-01-01'),
      to: d('2026-01-01'),
    });
    expect(validPeriod('2026-01-02', '2026-01-01')).toBeNull();
    expect(validPeriod('2025-01-01', '2026-01-02')).toEqual({
      from: d('2025-01-01'),
      to: d('2026-01-02'),
    });
    expect(validPeriod('2025-01-01', '2026-01-03')).toBeNull();
  });

  it('expands dayTrail with missing days as null (Sem registro) and derives daily target', () => {
    const trail = dayTrail(d('2026-12-01'), d('2026-12-03'), [
      {
        date: '2026-12-02T00:00:00',
        status: TimeEntryStatus.Present,
        totalHours: 7.5,
        balanceHours: -0.5,
        isInProgress: false,
      },
    ]);
    expect(trail).toHaveLength(3);
    expect(trail[0]?.entry).toBeNull();
    expect(trail[1]?.entry?.totalHours).toBe(7.5);
    expect(dailyTargetHours(trail[1]!.entry!)).toBe(8);
    expect(trail[2]?.entry).toBeNull();
  });

  it('builds Member tap payload with Action and never Segments', () => {
    const payload = memberTapPayload(
      '22222222-2222-2222-2222-222222222222',
      d('2026-12-10'),
      'Open',
    );
    expect(payload).toEqual({
      operatorId: '22222222-2222-2222-2222-222222222222',
      date: '2026-12-10',
      status: 'Present',
      action: 'Open',
    });
    expect('segments' in payload).toBe(false);
  });

  it('parses pt-BR wall date-time, ISO wall date-time, and HH:mm shorthand', () => {
    expect(parseWallInput('10/12/2026 08:30', d('2026-12-10'))).toBe('2026-12-10T08:30:00');
    expect(parseWallInput('08:30', d('2026-12-10'))).toBe('2026-12-10T08:30:00');
    expect(parseWallInput('2026-12-11T01:15:00', d('2026-12-10'))).toBe('2026-12-11T01:15:00');
    expect(parseWallInput('25:99', d('2026-12-10'))).toBeNull();
  });

  it('keeps existing segment ids and read-only clockIn in snapshot and refuses omission', () => {
    const ok = buildAdminSnapshot(
      baseEntry.operatorId,
      d('2026-12-10'),
      TimeEntryStatus.Present,
      [
        {
          key: baseEntry.segments[0]!.id,
          id: baseEntry.segments[0]!.id,
          clockIn: '10/12/2026 09:99', // ignored for persisted segment; server ClockIn preserved
          clockOut: '10/12/2026 12:30',
        },
        {
          key: 'new-1',
          id: null,
          clockIn: '13:30',
          clockOut: '17:30',
        },
      ],
      baseEntry,
    );
    expect('payload' in ok).toBe(true);
    if ('payload' in ok) {
      expect(ok.payload.segments).toEqual([
        {
          id: '55555555-5555-5555-5555-555555555555',
          clockIn: '2026-12-10T08:00:00',
          clockOut: '2026-12-10T12:30:00',
        },
        {
          id: null,
          clockIn: '2026-12-10T13:30:00',
          clockOut: '2026-12-10T17:30:00',
        },
      ]);
    }

    const omitted = buildAdminSnapshot(
      baseEntry.operatorId,
      d('2026-12-10'),
      TimeEntryStatus.Present,
      [],
      baseEntry,
    );
    expect('error' in omitted).toBe(true);
  });

  it('preserves untouched seconds-bearing clockOut verbatim when adding a segment and detects server drift', () => {
    const withSeconds: ResponseTimeEntryJson = {
      ...baseEntry,
      segments: [
        {
          ...baseEntry.segments[0]!,
          clockOut: '2026-12-10T12:00:47',
        },
      ],
    };
    const drafts = draftsFromEntry(withSeconds);
    const ok = buildAdminSnapshot(
      withSeconds.operatorId,
      d('2026-12-10'),
      TimeEntryStatus.Present,
      [
        ...drafts,
        {
          key: 'new-2',
          id: null,
          clockIn: '13:30',
          clockOut: '17:30',
        },
      ],
      withSeconds,
    );
    expect('payload' in ok).toBe(true);
    if ('payload' in ok) {
      expect(ok.payload.segments?.[0]).toEqual({
        id: '55555555-5555-5555-5555-555555555555',
        clockIn: '2026-12-10T08:00:00',
        clockOut: '2026-12-10T12:00:47',
      });
    }

    const edited: ResponseTimeEntryJson = {
      ...withSeconds,
      segments: [
        {
          ...withSeconds.segments[0]!,
          clockOut: '2026-12-10T13:00:00',
        },
      ],
    };
    expect(entryResourceStamp(withSeconds)).not.toBe(entryResourceStamp(edited));
  });

  it('checks locked dates and formats catalog removal confirmation verbatim', () => {
    expect(isLockedDate('2026-11-30', '2026-11-30')).toBe(true);
    expect(isLockedDate('2026-11-15', '2026-11-30')).toBe(true);
    expect(isLockedDate('2026-12-01', '2026-11-30')).toBe(false);
    expect(isLockedDate('2026-12-01', null)).toBe(false);
    expect(timeEntryRemovalConfirmation('2026-12-10', 'Ana Operadora')).toBe(
      'O registro de 10/12/2026 de Ana Operadora será removido. O dia passa a contar como sem registro e sai do banco de horas. Essa ação não pode ser desfeita.',
    );
  });
});
