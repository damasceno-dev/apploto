import { test } from 'node:test';
import assert from 'node:assert/strict';
import { journeys } from './native-report-journeys.mjs';

/** A synthetic report context: only what R02 reads (no stack, no device). */
function context(os) {
  const row = (n) => ({
    id: `row-${n}`,
    description: `Movimento ${n}`,
    transactionTypeName: 'Aluguel',
  });
  const page = (number) => ({
    page: number,
    totalPages: 2,
    totalCount: 60,
    closingBalance: -2370,
    items: Array.from({ length: number === 1 ? 50 : 10 }, (_, k) => row((number - 1) * 50 + k)),
  });
  return {
    os,
    state: {
      branches: { alfa: 'branch-alfa' },
      users: { 'manager-key': { email: 'manager@example.invalid', password: 'synthetic' } },
      day: { os: { [os]: { people: { manager: { key: 'manager-key' } } } } },
      report: {
        shared: { bankPaged: 'bank-paged', bankInactive: 'bank-inactive', today: '2026-12-16' },
      },
    },
    get: async (route) => page(Number(/[?&]Page=(\d+)/.exec(route)[1])),
  };
}
const pager = (command) =>
  JSON.stringify(command.scrollUntilVisible?.element ?? command.tapOn ?? null).includes(
    'Próxima página',
  );
const toEnd = (command) =>
  command.repeat?.times === 30 &&
  command.repeat.commands[0]?.swipe?.start === '50%, 75%' &&
  command.repeat.commands[0]?.swipe?.end === '50%, 5%';

test('R02 on iOS carries the 50-row page to its end, then searches the pager upward', async () => {
  const [ledger] = await journeys.R02(context('ios'));
  const commands = ledger.flow;
  const shot = commands.findIndex((c) => c.takeScreenshot === 'ios-r02-page1');
  const search = commands.findIndex((c, at) => at > shot && pager(c));
  assert.ok(shot >= 0 && search > shot);
  assert.ok(
    commands.slice(shot, search).some(toEnd),
    'the page is carried to its end before the pager is searched',
  );
  assert.equal(commands[search].scrollUntilVisible.direction, 'UP');
});

test('R02 on Android leaves the pager to the runner, which reveals real bounds', async () => {
  const [ledger] = await journeys.R02(context('android'));
  assert.ok(!ledger.flow.some(toEnd));
  assert.ok(ledger.flow.some((c) => pager(c) && c.tapOn));
});

/** G03's first step, before anything is seeded: only the June discrepancy's responsibility read. */
function g03(os, sourceLocked) {
  const reads = [];
  const writes = [];
  return {
    reads,
    writes,
    context: {
      os,
      state: {
        report: { os: { [os]: { history: { jun12: { discrepancy: 'disc-june' } } } } },
        day: { os: { [os]: {} } },
      },
    },
    ctx: {
      get: async (route) => {
        reads.push(route);
        return { sourceLocked };
      },
      api: async (...args) => writes.push(args),
      call: async (...args) => writes.push(args),
    },
  };
}

test('G03 refuses to start before R06 locked June on its OS, and writes nothing', async () => {
  const { context, ctx, reads, writes } = g03('ios', false);
  const [first] = await journeys.G03(context);
  await assert.rejects(() => first.hook(ctx), /run R06 on this OS first/);
  assert.deepEqual(reads, [
    '/session/opening-discrepancy/disc-june/responsibility?AfterSequence=0&PageSize=1',
  ]);
  assert.equal(writes.length, 0);
});

test('R19 backs its refusal check with the allocation records the server listed, not their count', async () => {
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(
    await readFile(new URL('./report-proof-manifest.json', import.meta.url), 'utf8'),
  );
  const r19 = Object.values(manifest.cases ?? manifest).find(
    (entry) => entry?.fields?.['R19.api-refusal-recorded-nothing'],
  );
  const fields = r19.fields['R19.api-refusal-recorded-nothing'];
  // The checker matches summary values against what GET /people/special-draw-allocation returned:
  // a length is never in that response, the records' own values are.
  assert.ok(fields.includes('allocations[].id'));
  assert.ok(!fields.includes('count'));
  assert.deepEqual(r19.api['R19.api-refusal-recorded-nothing'].sort(), [
    'GET /people/special-draw-allocation',
    'GET /report/employee-statement',
  ]);
});
