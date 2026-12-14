import { describe, expect, it } from 'vitest';
import {
  exactMean,
  meanMoney,
  moneyOf,
  signedDecimalText,
  signedMoney,
  signedMoneyOf,
} from '@/components/reports/report-kit';
import { decimalTextOf, parseWithDecimalTexts } from '@/lib/exact-decimals';
import { createScopedQueryClient } from '@/client/query/scoped-query-provider';
import { importMatchesAccount } from '@/components/reports/statement-verification';
import { publicationDivergence } from '@/components/reports/employee-statement';

describe('exact report mean', () => {
  it('rebuilds the .NET decimal quotient the wire number truncates', () => {
    expect(exactMean(7, 6, 7 / 6)).toBe('1.1666666666666666666666666667');
    expect(exactMean(-7, 6, -7 / 6)).toBe('-1.1666666666666666666666666667');
    expect(exactMean(100, 3, 100 / 3)).toBe('33.333333333333333333333333333');
  });
  it('keeps exact quotients without trailing zeros', () => {
    expect(exactMean(6, 3, 2)).toBe('2');
    // A whole-filter total may exceed the per-entry money cap and still be exact in cents.
    const total = 10_000_000_000_000.01;
    expect(exactMean(total, 3, total / 3)).toBe('3333333333333.3366666666666667');
    expect(exactMean(0.1 + 0.2, 3, 0.1)).toBeNull();
    expect(exactMean(1, 4, 0.25)).toBe('0.25');
    expect(exactMean(0, 2, 0)).toBe('0');
  });
  it('refuses a rebuild that disagrees with the server value', () => {
    expect(exactMean(7, 6, 1.2)).toBeNull();
    expect(exactMean(7, 0, 0)).toBeNull();
    expect(exactMean(0.001, 1, 0.001)).toBeNull();
  });
  it('displays every digit with pt-BR grouping and sign', () => {
    expect(meanMoney(7 / 6, 7, 6)).toBe('+R$ 1,1666666666666666666666666667');
    expect(meanMoney(-2.5, -5, 2)).toBe('−R$ 2,50');
    expect(signedDecimalText('-1234.5')).toBe('−R$ 1.234,50');
    expect(signedDecimalText('0')).toBe('R$ 0,00');
  });
});

describe('statement import account', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  const binding = '22222222-2222-4222-8222-222222222222';
  it('accepts only the selected account and its own binding', () => {
    expect(
      importMatchesAccount({ bankAccountId: account, accountBindingId: binding }, account, [
        binding,
      ]),
    ).toBe(true);
    expect(
      importMatchesAccount({ bankAccountId: account, accountBindingId: null }, account, []),
    ).toBe(true);
    expect(
      importMatchesAccount(
        { bankAccountId: '33333333-3333-4333-8333-333333333333', accountBindingId: binding },
        account,
        [binding],
      ),
    ).toBe(false);
    expect(
      importMatchesAccount({ bankAccountId: account, accountBindingId: binding }, account, []),
    ).toBe(false);
  });
});

describe('commission publication divergence', () => {
  it('extracts the reclassified transaction and the session to resubmit', () => {
    const transaction = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const session = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    expect(
      publicationDivergence(
        `Gestor: a classificação atual da transação ${transaction} diverge da base publicada. Ressubmeter a sessão ${session} após conferência; a comissão mantém a classificação da última submissão oficial até essa publicação.`,
      ),
    ).toEqual({ transactionId: transaction, sessionId: session });
    expect(publicationDivergence('Regra de comissão ausente.')).toBeNull();
  });
});

describe('server decimal text of each response field a double cannot hold', () => {
  const body =
    '{"totalVariance":36900000000000.02,"meanVariance":900000000000.0004878048780488,"maxVariance":12.5}';
  // The doubles nearest the server decimals, as JSON.parse produces them.
  const total = Number('36900000000000.02');
  const mean = Number('900000000000.0004878048780488');
  interface Variance {
    totalVariance: number;
    meanVariance: number;
    minVariance: number;
    maxVariance: number;
  }

  it('displays a whole-filter total and mean from their own field texts', () => {
    const data = parseWithDecimalTexts(body) as Variance;
    expect(data).toEqual(JSON.parse(body));
    expect(signedMoneyOf(data, 'totalVariance')).toBe('+R$\u00a036.900.000.000.000,02');
    expect(moneyOf(data, 'totalVariance')).toBe('R$\u00a036.900.000.000.000,02');
    expect(meanMoney(mean, total, 41, decimalTextOf(data, 'meanVariance'))).toBe(
      '+R$\u00a0900.000.000.000,0004878048780488',
    );
    expect(decimalTextOf(data, 'maxVariance')).toBeNull();
    expect(signedMoneyOf(data, 'maxVariance')).toBe('+R$\u00a012,50');
  });

  it('keeps a minimum and a mean that parse to the same double apart', () => {
    // 170 entries: one at 900000000000.00, the rest one cent higher.
    const data = parseWithDecimalTexts(
      '{"minVariance":900000000000.00,"meanVariance":900000000000.0000588235294118,' +
        '"maxVariance":900000000000.01,"totalVariance":153000000000001.69}',
    ) as Variance;
    expect(data.meanVariance).toBe(data.minVariance);
    expect(signedMoneyOf(data, 'minVariance')).toBe('+R$\u00a0900.000.000.000,00');
    expect(signedMoneyOf(data, 'meanVariance')).toBe('+R$\u00a0900.000.000.000,0000588235294118');
    expect(signedMoney(data.minVariance)).toBe('+R$\u00a0900.000.000.000,00');
    expect(
      meanMoney(data.meanVariance, data.totalVariance, 170, decimalTextOf(data, 'meanVariance')),
    ).toBe('+R$\u00a0900.000.000.000,0000588235294118');
  });

  it('keeps each response its own text when two responses give one field the same double', () => {
    const first = parseWithDecimalTexts('{"a":12345678901234567.01}') as { a: number };
    const second = parseWithDecimalTexts('{"a":12345678901234567.02}') as { a: number };
    expect(second.a).toBe(first.a);
    expect(decimalTextOf(first, 'a')).toBe('12345678901234567.01');
    expect(decimalTextOf(second, 'a')).toBe('12345678901234567.02');
    expect(decimalTextOf({ a: first.a }, 'a')).toBeNull();
    first.a = 1;
    expect(decimalTextOf(first, 'a')).toBeNull();
  });

  it('carries the latest response texts onto the objects the query cache keeps', async () => {
    const client = createScopedQueryClient();
    const key = ['variance'];
    type Rows = { rows: { meanVariance: number; label: string }[]; other: { v: number } };
    const respond = (text: string) => () => Promise.resolve(parseWithDecimalTexts(text));
    // The cached value, after structural sharing (fetchQuery resolves with the raw response).
    const cached = async (queryFn: () => Promise<unknown>, staleTime?: number) => {
      await client.fetchQuery({ queryKey: key, queryFn, staleTime });
      return client.getQueryData(key) as Rows;
    };
    const rows = (mean: string) =>
      `{"rows":[{"meanVariance":${mean},"label":"x"}],"other":{"v":1}}`;
    const first = await cached(respond(rows('900000000000.0000588235294118')));
    expect(decimalTextOf(first.rows[0], 'meanVariance')).toBe('900000000000.0000588235294118');
    // Same double, different server text: the cache keeps the old objects, with the new text.
    const same = await cached(respond(rows('900000000000.0000588235294117')), 0);
    expect(same).toBe(first);
    expect(decimalTextOf(same.rows[0], 'meanVariance')).toBe('900000000000.0000588235294117');
    // A changed response: the copied containers carry the new texts, unchanged ones stay.
    const changed = await cached(
      respond('{"rows":[{"meanVariance":1234567890123.4567890123,"label":"y"}],"other":{"v":1}}'),
      0,
    );
    expect(changed).not.toBe(first);
    expect(changed.other).toBe(first.other);
    expect(decimalTextOf(changed.rows[0], 'meanVariance')).toBe('1234567890123.4567890123');
    const plain = await cached(
      respond('{"rows":[{"meanVariance":2.5,"label":"y"}],"other":{"v":1}}'),
      0,
    );
    expect(decimalTextOf(plain.rows[0], 'meanVariance')).toBeNull();
    client.clear();
  });

  it('without a recorded text, rebuilds the mean exactly from a total above the entry cap', () => {
    expect(exactMean(total, 41, mean)).toBe('900000000000.0004878048780488');
    expect(meanMoney(mean, total, 41)).toBe('+R$\u00a0900.000.000.000,0004878048780488');
    expect(meanMoney(12.5, 25, 2)).toBe('+R$\u00a012,50');
  });

  it('records nothing for numbers a double always keeps and rejects bodies that are not JSON', () => {
    const data = parseWithDecimalTexts('{"a":123456789012345,"b":[1.5]}') as {
      a: number;
      b: number[];
    };
    expect(decimalTextOf(data, 'a')).toBeNull();
    expect(decimalTextOf(data.b, 0)).toBeNull();
    expect(() => parseWithDecimalTexts('not json')).toThrow(SyntaxError);
  });
});
