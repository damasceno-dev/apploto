import { describe, expect, it } from 'vitest';
import type { ResponseBankMatchProposalJson, ResponseFinancialResultEntryJson } from '@loto/api';
import { chain, heads, monthStart, parseDecimalInput } from '@/components/reports/people-kit';
import { hourEntryProblem } from '@/components/reports/hour-bank';
import {
  fileToBase64,
  maxStatementBytes,
  selectionItems,
} from '@/components/reports/statement-verification';
import { financialSourceHref } from '@/components/reports/financial-result';
import { parseYearMonth } from '@/components/reports/report-surface';
import { closeHref, money, monthEnd, signedMoney } from '@/components/reports/report-kit';

describe('typed decimals', () => {
  it('reads pt-BR numbers exactly, never rounding', () => {
    expect(parseDecimalInput('1.234,56', 2)).toBe('1234.56');
    expect(parseDecimalInput('-2,5', 4)).toBe('-2.5');
    expect(parseDecimalInput('8', 2)).toBe('8');
    expect(parseDecimalInput('0,00', 2)).toBe('0.00');
    expect(parseDecimalInput('-0', 2)).toBe('0');
  });
  it('refuses extra precision and malformed input instead of guessing', () => {
    expect(parseDecimalInput('1,234', 2)).toBeNull();
    expect(parseDecimalInput('12.34', 2)).toBeNull();
    expect(parseDecimalInput('1,2,3', 2)).toBeNull();
    expect(parseDecimalInput('abc', 2)).toBeNull();
    expect(parseDecimalInput('', 2)).toBeNull();
  });
  it('builds the first day of a source month', () => {
    expect(monthStart(2026, 3)).toBe('2026-03-01');
    expect(monthEnd(2028, 2)).toBe('2028-02-29');
  });
});

describe('append-only chains', () => {
  const rows = [
    { id: 'a', previousId: null },
    { id: 'b', previousId: 'a' },
    { id: 'c', previousId: 'b' },
    { id: 'x', previousId: null },
  ];
  it('keeps only the current head of each chain', () => {
    expect(heads(rows).map((row) => row.id)).toEqual(['c', 'x']);
  });
  it('walks a chain newest first and stops on a cycle', () => {
    expect(chain(rows, 'c').map((row) => row.id)).toEqual(['c', 'b', 'a']);
    expect(
      chain(
        [
          { id: 'p', previousId: 'q' },
          { id: 'q', previousId: 'p' },
        ],
        'p',
      ),
    ).toHaveLength(2);
  });
});

describe('hour bank signs', () => {
  it('follows the server rules per kind', () => {
    expect(hourEntryProblem('Payment', '8')).not.toBe('');
    expect(hourEntryProblem('Payment', '-8')).toBe('');
    expect(hourEntryProblem('Adjustment', '0')).not.toBe('');
    expect(hourEntryProblem('Opening', '0')).toBe('');
    expect(hourEntryProblem('Adjustment', null)).not.toBe('');
  });
});

describe('statement verification', () => {
  const proposal = (id: string, line: string, receipt: string): ResponseBankMatchProposalJson => ({
    id,
    lineId: line,
    lineVersion: 1,
    receiptId: receipt,
    receiptVersion: 1,
    amount: 10,
    expectationFingerprint: 'f',
  });
  const proposals = [
    proposal('p1', 'l1', 'r1'),
    proposal('p2', 'l2', 'r1'),
    proposal('p3', 'l2', 'r2'),
  ];
  it('accepts one receipt per line', () => {
    expect(selectionItems(proposals, { l1: 'p1', l2: 'p3' }).valid).toBe(true);
  });
  it('refuses the same receipt on two lines and an empty selection', () => {
    expect(selectionItems(proposals, { l1: 'p1', l2: 'p2' }).valid).toBe(false);
    expect(selectionItems(proposals, {}).valid).toBe(false);
  });
  it('encodes the file bytes as plain base64', async () => {
    const bytes = new Uint8Array([0, 255, 79, 70, 88]);
    expect(await fileToBase64(new Blob([bytes]))).toBe(Buffer.from(bytes).toString('base64'));
    expect(maxStatementBytes).toBe(2 * 1024 * 1024);
  });
});

describe('routing helpers', () => {
  it('parses report months strictly', () => {
    expect(parseYearMonth('/relatorios/fechamento-mensal/2026/12')).toEqual({
      year: 2026,
      month: 12,
    });
    expect(parseYearMonth('/relatorios/fechamento-mensal/2026/13')).toBeNull();
    expect(parseYearMonth('/relatorios/fechamento-mensal/1999/1')).toBeNull();
  });
  it('routes a close by its status', () => {
    expect(closeHref('/f/b', 'id', 'Draft')).toBe('/f/b/fechamentos/id');
    expect(closeHref('/f/b', 'id', 'Submitted')).toBe('/f/b/gestao/conferencia/id');
  });
  it('opens a financial-result source at the record carrying its amount', () => {
    const entry = {
      sourceId: 's',
      sourceKind: 'Transaction',
      transactionId: 't',
      bankReceiptId: null,
      sessionId: null,
    } as unknown as ResponseFinancialResultEntryJson;
    expect(financialSourceHref('/f/b', entry)).toBe('/f/b/transacoes/t');
    expect(financialSourceHref('/f/b', { ...entry, bankReceiptId: 'r' })).toBe(
      '/f/b/liquidacoes/comprovantes/r',
    );
    expect(financialSourceHref('/f/b', { ...entry, transactionId: null, sessionId: 'x' })).toBe(
      '/f/b/gestao/conferencia/x',
    );
  });
});

describe('report money', () => {
  it('shows a negative contribution with its minus instead of throwing', () => {
    expect(money(-1)).toBe('−R$ 1,00');
    expect(money(2.5)).toBe('R$ 2,50');
    expect(money(0.125)).toBe('R$ 0,125');
    expect(signedMoney(-1)).toBe('−R$ 1,00');
  });
});
