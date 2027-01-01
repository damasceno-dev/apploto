import { describe, expect, it } from 'vitest';
import { compact, numberShifts, rowDate } from '@/components/go-live/go-live-import-groups';

describe('go-live grouped decisions', () => {
  it('keeps only real decision fields for device storage and the saved mapping', () => {
    expect(
      compact({
        table: 'TblLancamentos',
        sourceId: '12',
        action: 'Exclude',
        reason: 'Fora do recorte',
        exclusionDisposition: 'OutsideScope',
        accountId: null,
        targetValue: undefined,
        historyComplete: false,
        targetName: '',
      }),
    ).toEqual({
      table: 'TblLancamentos',
      sourceId: '12',
      action: 'Exclude',
      reason: 'Fora do recorte',
      exclusionDisposition: 'OutsideScope',
    });
  });

  it('keeps a zero value and a confirmed history flag', () => {
    expect(
      compact({
        table: 'TblEstoque',
        sourceId: '1',
        action: 'SessionField',
        reason: 'x',
        targetValue: 0,
        historyComplete: true,
      }),
    ).toMatchObject({ targetValue: 0, historyComplete: true });
  });

  it('reads the calendar day of ledger, count, attendance and hour-bank rows', () => {
    expect(rowDate({ lco_data: '2026/11/14 00:00:00' })).toBe('2026-11-14');
    expect(rowDate({ est_data: '2026/11/13 0:00:00' })).toBe('2026-11-13');
    expect(rowDate({ pon_data: '2026/11/12 08:00:00' })).toBe('2026-11-12');
    expect(rowDate({ mov_data: '2026/11/11 00:00:00' })).toBe('2026-11-11');
    expect(rowDate({})).toBe('');
  });
});

describe('shift numbering for grouped counts', () => {
  const count = (id: string, date: string, product = '6', account = '6') => ({
    table: 'TblEstoque',
    sourceId: id,
    record: { est_id: id, est_data: `${date} 00:00:00`, prod_id: product, con_id: account },
  });
  const movement = (id: string, date: string, account = '6') => ({
    table: 'TblLancamentos',
    sourceId: id,
    record: { lco_id: id, lco_data: `${date} 00:00:00`, id_conta: account },
  });
  const decide = (row: { table: string; sourceId: string }, action: string, sequence = 1) => ({
    [`${row.table}:${row.sourceId}`]: {
      table: row.table,
      sourceId: row.sourceId,
      action,
      reason: 'x',
      sequence,
    },
  });

  it('numbers consecutive and gapped counted days 1, 2, 3 and gives each day its slots and movements', () => {
    const rows = [
      count('1', '2026/11/12'),
      count('2', '2026/11/13'),
      count('3', '2026/11/13', '12'),
      count('4', '2026/11/16'),
      movement('9', '2026/11/16'),
      movement('10', '2026/11/14'),
    ];
    const decisions = {
      ...decide(rows[0]!, 'CountedSession'),
      ...decide(rows[1]!, 'CountedSession'),
      ...decide(rows[2]!, 'SessionField'),
      ...decide(rows[3]!, 'CountedSession'),
      ...decide(rows[4]!, 'Transaction'),
      ...decide(rows[5]!, 'Transaction'),
    };
    const changed = numberShifts(rows, decisions);
    expect(changed['TblEstoque:1']).toBeUndefined();
    expect(changed['TblEstoque:2']?.sequence).toBe(2);
    expect(changed['TblEstoque:3']?.sequence).toBe(2);
    expect(changed['TblEstoque:4']?.sequence).toBe(3);
    expect(changed['TblLancamentos:9']?.sequence).toBe(3);
    expect(changed['TblLancamentos:10']?.sequence).toBeUndefined();
    expect('TblLancamentos:10' in changed).toBe(true);
  });

  it('keeps each cashbox on its own chain', () => {
    const rows = [count('1', '2026/11/12', '6', '6'), count('2', '2026/11/13', '6', '7')];
    const changed = numberShifts(rows, {
      ...decide(rows[0]!, 'CountedSession', 3),
      ...decide(rows[1]!, 'CountedSession', 1),
    });
    expect(changed['TblEstoque:1']?.sequence).toBe(1);
    expect(changed['TblEstoque:2']).toBeUndefined();
  });

  it('keeps two reviewed shifts on the same date apart, with their slots, and numbers the next day after them', () => {
    const rows = [
      count('1', '2026/11/13'),
      count('2', '2026/11/13'),
      count('3', '2026/11/13', '12'),
      count('4', '2026/11/13', '12'),
      movement('5', '2026/11/13'),
      count('6', '2026/11/14'),
    ];
    const decisions = {
      ...decide(rows[0]!, 'CountedSession', 1),
      ...decide(rows[1]!, 'CountedSession', 2),
      ...decide(rows[2]!, 'SessionField', 1),
      ...decide(rows[3]!, 'SessionField', 2),
      ...decide(rows[4]!, 'Transaction', 2),
      ...decide(rows[5]!, 'CountedSession', 1),
    };
    const merged = { ...decisions, ...numberShifts(rows, decisions) };
    expect(['1', '2', '3', '4'].map((id) => merged[`TblEstoque:${id}`]!.sequence)).toEqual([
      1, 2, 1, 2,
    ]);
    expect(merged['TblLancamentos:5']!.sequence).toBe(2);
    expect(merged['TblEstoque:6']!.sequence).toBe(3);
    // Saving again changes nothing.
    expect(numberShifts(rows, merged)).toEqual({});
  });
});
