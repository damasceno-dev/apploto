import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { validateEvidence, validateExecution } from './operational-evidence.mjs';

const identity = { sourceSha256: 'source', contractSha256: 'contract' };
const build = { ...identity, buildId: 'actual-next-build' };
const manifest = () =>
  Object.fromEntries(
    Array.from({ length: 18 }, (_, i) => [
      `W${String(i + 1).padStart(2, '0')}`,
      ['role boundaries'],
    ]),
  );
const report = () => ({
  config: { metadata: { operationalBuild: build } },
  stats: { unexpected: 0, skipped: 0, flaky: 0 },
  suites: [
    {
      specs: Object.keys(manifest())
        .map((id) => ({
          title: `[${id}] Role boundaries`,
          file: 'operational.spec.ts',
          line: 10,
          tests: [
            {
              status: 'expected',
              expectedStatus: 'passed',
              results: [
                {
                  status: 'passed',
                  steps: [
                    { title: 'assert: role boundaries' },
                    { title: 'api: verify branch resource remains private' },
                  ],
                },
              ],
            },
          ],
        }))
        .concat(
          ['session', 'shell', 'branch-tabs', 'writes', 'go-live'].map((name) => ({
            title: `${name} regression`,
            file: `${name}.spec.ts`,
            line: 1,
            tests: [
              {
                status: 'expected',
                expectedStatus: 'passed',
                results: [{ status: 'passed', steps: [] }],
              },
            ],
          })),
        ),
    },
  ],
});
test('accepts actual single-run Playwright outcomes with assertion and persisted-check steps', () => {
  assert.equal(validateEvidence(manifest(), report(), build, identity).complete, true);
});
test('fails missing, skipped, failed, flaky, assertion-free and API-free evidence', () => {
  assert.equal(validateEvidence({ W02: ['missing'] }, report(), build, identity).complete, false);
  for (const status of ['skipped', 'failed', 'timedOut', 'interrupted']) {
    const input = report();
    input.suites[0].specs[0].tests[0].results[0].status = status;
    assert.equal(validateEvidence(manifest(), input, build, identity).complete, false);
  }
  for (const step of ['assert: role boundaries', 'api: verify branch resource remains private']) {
    const input = report();
    input.suites[0].specs[0].tests[0].results[0].steps =
      input.suites[0].specs[0].tests[0].results[0].steps.filter((x) => x.title !== step);
    assert.equal(validateEvidence(manifest(), input, build, identity).complete, false);
  }
  const input = report();
  input.stats.flaky = 1;
  assert.equal(validateEvidence(manifest(), input, build, identity).complete, false);
});
test('fails old or absent build identity, including dirty-source and contract drift', () => {
  for (const candidate of [
    null,
    {},
    { ...build, sourceSha256: 'old' },
    { ...build, contractSha256: 'old' },
  ])
    assert.equal(validateEvidence(manifest(), report(), candidate, identity).complete, false);
});

test('rejects a manifest that omits a required scenario even if its remaining tests pass', () => {
  const missing = manifest();
  delete missing.W18;
  assert.equal(validateEvidence(missing, report(), build, identity).complete, false);
});
test('requires the actual existing regression suites in addition to W18 assertion steps', () => {
  const missing = report();
  missing.suites[0].specs = missing.suites[0].specs.filter(
    (spec) => spec.file !== 'go-live.spec.ts',
  );
  assert.equal(validateEvidence(manifest(), missing, build, identity).complete, false);
  const failed = report();
  failed.suites[0].specs.find((spec) => spec.file === 'writes.spec.ts').tests[0].results[0].status =
    'failed';
  assert.equal(validateEvidence(manifest(), failed, build, identity).complete, false);
});
test('rejects an older Playwright report even when the current stack matches current source', () => {
  for (const candidate of [
    null,
    { ...build, buildId: 'earlier-build' },
    { ...build, sourceSha256: 'earlier-source' },
  ]) {
    const input = report();
    input.config.metadata.operationalBuild = candidate;
    assert.equal(validateEvidence(manifest(), input, build, identity).complete, false);
  }
});

test('requires the real zero exit code, unchanged source and exact report bytes', () => {
  const bytes = Buffer.from('actual runner JSON');
  const run = {
    command: ['pnpm', '--filter', '@loto/web', 'test:e2e'],
    exitCode: 0,
    signal: null,
    startedAt: '2026-11-14T12:00:00Z',
    finishedAt: '2026-11-14T12:01:00Z',
    build,
    before: identity,
    after: identity,
    reportSha256: createHash('sha256').update(bytes).digest('hex'),
  };
  assert.deepEqual(validateExecution(run, bytes, build, identity), []);
  for (const invalid of [
    null,
    { ...run, exitCode: 1 },
    { ...run, signal: 'SIGTERM' },
    { ...run, after: { ...identity, sourceSha256: 'changed' } },
    { ...run, reportSha256: 'substituted' },
    { ...run, build: { ...build, buildId: 'old' } },
  ])
    assert.notEqual(validateExecution(invalid, bytes, build, identity).length, 0);
});
