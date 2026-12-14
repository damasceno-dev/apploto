import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import {
  logProblem,
  traceProblem,
  validateReports,
  zipEntries,
  recordedTraceProblem,
  serverProblem,
} from './reports-evidence.mjs';

const identity = { sourceSha256: 'source', contractSha256: 'contract' };
const build = { ...identity, buildId: 'actual-next-build' };
const ids = Array.from({ length: 20 }, (_, i) => `B${String(i + 1).padStart(2, '0')}`);
const steps = ['assert: report boundary', 'api: persisted state read back'];
// B06 carries two tests to prove that every listed test is required, not just one per ID.
const titlesOf = (id) =>
  id === 'B06' ? [`[${id}] Report boundary`, `[${id}] Second case`] : [`[${id}] Report boundary`];
const manifest = () =>
  Object.fromEntries(
    ids.map((id) => [id, Object.fromEntries(titlesOf(id).map((title) => [title, [...steps]]))]),
  );
const passingTest = (stepTitles) => ({
  status: 'expected',
  expectedStatus: 'passed',
  results: [{ status: 'passed', steps: stepTitles.map((title) => ({ title })) }],
});
const report = () => ({
  config: { metadata: { operationalBuild: build } },
  stats: { expected: 21, unexpected: 0, skipped: 0, flaky: 0 },
  suites: [
    {
      specs: ids.flatMap((id) =>
        titlesOf(id).map((title, index) => ({
          title,
          file: 'reports.spec.ts',
          line: 10 + index,
          tests: [passingTest(steps)],
        })),
      ),
    },
  ],
});
const operational = { complete: true };
const failuresOf = (value, ops = operational, m = manifest(), b = build, current = identity) =>
  validateReports(m, value, b, current, ops).failures;
const specOf = (value, title) => value.suites[0].specs.find((spec) => spec.title === title);

test('accepts every listed B test executed once with all steps', () => {
  assert.deepEqual(failuresOf(report()), []);
});

test('refuses a missing test, a missing listed step and a failed step', () => {
  const missing = report();
  missing.suites[0].specs = missing.suites[0].specs.filter(
    (spec) => spec.title !== '[B06] Second case',
  );
  assert.match(failuresOf(missing).join('\n'), /B06: "\[B06\] Second case": missing/);
  const step = report();
  specOf(step, '[B03] Report boundary').tests[0].results[0].steps.shift();
  assert.match(failuresOf(step).join('\n'), /B03: .*missing steps \(assert: report boundary\)/);
  const failedStep = report();
  specOf(failedStep, '[B05] Report boundary').tests[0].results[0].steps[0].error = {
    message: 'boom',
  };
  assert.match(failuresOf(failedStep).join('\n'), /B05: .*missing steps/);
});

test('refuses a missing persisted API readback step', () => {
  const value = report();
  specOf(value, '[B11] Report boundary').tests[0].results[0].steps.pop();
  assert.match(failuresOf(value).join('\n'), /B11: .*missing persisted API readback/);
});

test('refuses a retried, flaky, skipped, duplicated or unlisted execution', () => {
  const retried = report();
  specOf(retried, '[B01] Report boundary').tests[0].results.unshift({
    status: 'failed',
    steps: [],
  });
  assert.match(failuresOf(retried).join('\n'), /B01: .*retried execution/);
  const flaky = report();
  flaky.stats.flaky = 1;
  assert.match(failuresOf(flaky).join('\n'), /flaky/);
  const skipped = report();
  specOf(skipped, '[B07] Report boundary').tests[0] = {
    status: 'skipped',
    expectedStatus: 'skipped',
    results: [],
  };
  assert.match(failuresOf(skipped).join('\n'), /B07: .*skipped/);
  const duplicated = report();
  duplicated.suites[0].specs.push(structuredClone(specOf(duplicated, '[B08] Report boundary')));
  assert.match(failuresOf(duplicated).join('\n'), /B08: .*duplicated/);
  const unlisted = report();
  unlisted.suites[0].specs.push({
    ...structuredClone(specOf(unlisted, '[B09] Report boundary')),
    title: '[B09] Not in the manifest',
  });
  assert.match(failuresOf(unlisted).join('\n'), /B09: unlisted test/);
});

test('refuses stale or foreign build identity', () => {
  assert.match(
    failuresOf(report(), operational, manifest(), build, {
      ...identity,
      sourceSha256: 'edited',
    }).join('\n'),
    /stale/,
  );
  const foreign = report();
  foreign.config.metadata.operationalBuild = { ...build, buildId: 'other' };
  assert.match(failuresOf(foreign).join('\n'), /stale/);
});

test('B20 fails when the W01–W18 operational evidence is incomplete', () => {
  assert.match(failuresOf(report(), { complete: false }).join('\n'), /B20: W01–W18/);
});

test('refuses an incomplete manifest or a test without assert and api steps', () => {
  const short = manifest();
  delete short.B12;
  assert.match(failuresOf(report(), operational, short).join('\n'), /Manifest/);
  const noApi = manifest();
  noApi.B02['[B02] Report boundary'] = ['assert: report boundary'];
  assert.match(failuresOf(report(), operational, noApi).join('\n'), /Manifest/);
  const foreignTitle = manifest();
  foreignTitle.B04 = { '[B05] Report boundary': steps };
  assert.match(failuresOf(report(), operational, foreignTitle).join('\n'), /Manifest/);
});

/** A minimal deflated zip in the Playwright trace layout. */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = deflateRawSync(Buffer.from(content));
    const nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
const web = 'http://localhost:4100';
const testTrace = (line, titles = steps) =>
  titles
    .map((title) =>
      JSON.stringify({
        type: 'before',
        title,
        stack: [{ file: '/repo/web/e2e/reports.spec.ts', line, column: 3 }],
      }),
    )
    .join('\n');
const browserTrace = [
  { type: 'context-options', browserName: 'chromium' },
  { type: 'before', method: 'goto', params: { url: `${web}/entrar` } },
  { type: 'frame-snapshot', snapshot: {} },
]
  .map((event) => JSON.stringify(event))
  .join('\n');
const network = JSON.stringify({
  type: 'resource-snapshot',
  snapshot: { request: { method: 'GET', url: `${web}/bff/api/report` } },
});
const trace = (overrides = {}) =>
  zip({
    'test.trace': testTrace(12),
    '0-trace.trace': '{"type":"context-options"}',
    '1-trace.trace': browserTrace,
    '1-trace.network': network,
    ...overrides,
  });
const location = { file: 'reports.spec.ts', from: 10, to: 40 };

test('reads stored zip entries back', () => {
  const archive = zipEntries(trace(), (name) => name === 'test.trace');
  assert.ok(archive.names.includes('1-trace.network'));
  assert.match(archive.found.get('test.trace').toString(), /assert: report boundary/);
});

test('accepts a real trace of this test against this stack', () => {
  assert.equal(traceProblem(trace(), location, steps, web), null);
});

test('refuses a text file, a foreign test, missing steps, no browser trace or another stack', () => {
  assert.match(traceProblem(Buffer.from('not a trace'), location, steps, web), /readable/);
  assert.match(traceProblem(null, location, steps, web), /readable/);
  assert.match(
    traceProblem(trace({ 'test.trace': testTrace(80) }), location, steps, web),
    /another test/,
  );
  assert.match(
    traceProblem(trace({ 'test.trace': testTrace(12, [steps[0]]) }), location, steps, web),
    /lacks steps \(api: persisted state read back\)/,
  );
  const noBrowser = zip({ 'test.trace': testTrace(12), '1-trace.network': network });
  assert.match(traceProblem(noBrowser, location, steps, web), /no browser trace/);
  assert.match(
    traceProblem(trace({ '1-trace.trace': 'Invalid browser trace body.' }), location, steps, web),
    /not readable/,
  );
  assert.match(
    traceProblem(trace({ '1-trace.trace': '{"type":"context-options"}' }), location, steps, web),
    /not a recorded browser session/,
  );
  assert.match(
    traceProblem(trace({ 'test.trace': 'not json' }), location, steps, web),
    /no readable test-runner trace/,
  );
  assert.match(traceProblem(trace(), location, steps, 'http://localhost:9'), /never reached/);
});

const log = Buffer.from(
  '  ✓  1 [reports] › e2e/reports.spec.ts:10:1 › [B01] Report boundary (1.0s)\n\n  1 passed (3.0s)\n',
);
const run = { logSha256: createHash('sha256').update(log).digest('hex') };

test('accepts the exact recorded runner log', () => {
  assert.equal(logProblem(run, log, ['[B01] Report boundary'], 1), null);
});

test('refuses a missing, edited, unclean or incomplete runner log', () => {
  assert.match(logProblem(run, null, ['[B01] Report boundary'], 1), /missing/);
  assert.match(logProblem({}, log, ['[B01] Report boundary'], 1), /missing/);
  const edited = Buffer.concat([log, Buffer.from(' ')]);
  assert.match(logProblem(run, edited, ['[B01] Report boundary'], 1), /does not match/);
  assert.match(logProblem(run, log, ['[B01] Report boundary'], 2), /clean result/);
  const flaky = Buffer.from(`${log}  1 flaky\n`);
  assert.match(
    logProblem(
      { logSha256: createHash('sha256').update(flaky).digest('hex') },
      flaky,
      ['[B01] Report boundary'],
      1,
    ),
    /clean result/,
  );
  assert.match(
    logProblem(run, log, ['[B01] Report boundary', '[B02] Report boundary'], 1),
    /lacks 1 test/,
  );
});

test('the server build must be the one the owned stack launched, before, after and now', () => {
  const build = { serverSha256: 'server' };
  const run = { before: { serverSha256: 'server' }, after: { serverSha256: 'server' } };
  assert.equal(serverProblem(run, build, { serverSha256: 'server' }), null);
  assert.match(serverProblem(run, {}, { serverSha256: 'server' }), /no server build identity/);
  assert.match(serverProblem(run, build, { serverSha256: 'rebuilt' }), /differs/);
  assert.match(
    serverProblem({ ...run, after: { serverSha256: 'rebuilt' } }, build, {
      serverSha256: 'server',
    }),
    /differs/,
  );
  assert.match(serverProblem(null, build, { serverSha256: 'server' }), /differs/);
});

test('a trace must be byte-identical to the one the run recorded', () => {
  const bytes = Buffer.from('trace bytes');
  const run = { traces: { '/t.zip': createHash('sha256').update(bytes).digest('hex') } };
  assert.equal(recordedTraceProblem(bytes, '/t.zip', run), null);
  assert.match(
    recordedTraceProblem(Buffer.from('trace byte'), '/t.zip', run),
    /differs from the one the proof run recorded/,
  );
  assert.match(recordedTraceProblem(bytes, '/other.zip', run), /not recorded/);
  assert.match(recordedTraceProblem(null, '/t.zip', run), /differs/);
  assert.match(recordedTraceProblem(bytes, '/t.zip', {}), /not recorded/);
});
