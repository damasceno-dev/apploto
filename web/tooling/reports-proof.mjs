// Web M8 report proof: runs the whole real-browser suite (regressions, W01–W18, B01–B20) once and binds
// its actual exit code to its exact report, then verifies both manifests against it.
// All artifacts live under the owned private stack directory, never under Git.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverIdentity, sourceIdentity } from '../e2e/source-identity.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const statePath = process.env.LOTO_WEB_E2E_STATE;
if (!statePath) throw new Error('LOTO_WEB_E2E_STATE must name an owned running stack.');
const state = JSON.parse(await readFile(statePath, 'utf8'));
if (
  !['127.0.0.1', 'localhost'].includes(new URL(state.apiUrl).hostname) ||
  !path.basename(state.owned.directory).startsWith('loto-web-m2-e2e-') ||
  path.dirname(await realpath(statePath)) !== (await realpath(state.owned.directory))
)
  throw new Error('Proof artifacts require the private owned loopback fixture state.');
const directory = path.join(state.owned.directory, `reports-proof-${Date.now()}`);
await mkdir(directory, { mode: 0o700 });
const reportPath = path.join(directory, 'playwright.json');
const summaryPath = path.join(directory, 'summary.json');
const logPath = path.join(directory, 'runner.log');
const command = ['pnpm', '--filter', '@loto/web', 'test:e2e'];
const identity = async () => ({
  ...(await sourceIdentity()),
  ...(await serverIdentity(state.build?.serverAssemblies)),
});
const before = await identity();
const startedAt = new Date().toISOString();
const log = createWriteStream(logPath, { mode: 0o600 });
const child = spawn(command[0], command.slice(1), {
  cwd: root,
  env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath, LOTO_WEB_E2E_CAPTURE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (chunk) => {
  log.write(chunk);
  process.stdout.write(chunk);
});
child.stderr.on('data', (chunk) => {
  log.write(chunk);
  process.stderr.write(chunk);
});
const outcome = await new Promise((resolve, reject) => {
  child.once('error', reject);
  child.once('exit', (exitCode, signal) => resolve({ exitCode, signal }));
});
await new Promise((resolve) => log.end(resolve));
const after = await identity();
const reportBytes = await readFile(reportPath).catch(() => null);
// Every trace the report attaches, hashed as the run left it.
const traces = {};
const attachments = (node) => [
  ...(node.suites ?? []).flatMap(attachments),
  ...(node.specs ?? []).flatMap((spec) =>
    spec.tests.flatMap((test) =>
      test.results.flatMap((result) =>
        (result.attachments ?? []).filter((item) => item.name === 'trace' && item.path),
      ),
    ),
  ),
];
if (reportBytes)
  for (const item of attachments(JSON.parse(reportBytes.toString('utf8')))) {
    const bytes = await readFile(item.path).catch(() => null);
    if (bytes) traces[item.path] = createHash('sha256').update(bytes).digest('hex');
  }
const logBytes = await readFile(logPath);
await writeFile(
  `${reportPath}.run.json`,
  JSON.stringify(
    {
      command,
      startedAt,
      finishedAt: new Date().toISOString(),
      ...outcome,
      before,
      after,
      build: state.build,
      reportPath,
      logPath,
      logSha256: createHash('sha256').update(logBytes).digest('hex'),
      runtime: { webUrl: state.webUrl, apiUrl: state.apiUrl },
      traces,
      reportSha256: reportBytes ? createHash('sha256').update(reportBytes).digest('hex') : null,
    },
    null,
    2,
  ),
  { mode: 0o600 },
);
console.log(`Private proof directory: ${directory}`);
if (!reportBytes)
  throw new Error(
    `Browser runner produced no report; actual exit: ${outcome.exitCode}. See ${logPath}`,
  );
const validator = spawn(
  process.execPath,
  [path.join(root, 'web/tooling/reports-evidence.mjs'), reportPath, summaryPath],
  { cwd: root, env: process.env, stdio: 'inherit' },
);
const checked = await new Promise((resolve, reject) => {
  validator.once('error', reject);
  validator.once('exit', (code) => resolve(code));
});
process.exitCode = outcome.exitCode === 0 && checked === 0 ? 0 : 1;
