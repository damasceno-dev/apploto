// Verifies the Web M8 report proof: every B01–B20 case from e2e/reports-manifest.json must have run
// exactly once and passed with all of its named assertion steps plus a persisted API readback, on the
// same owned build, inside a run whose W01–W18 operational evidence and regression suites also passed.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { serverIdentity, sourceIdentity } from '../e2e/source-identity.ts';
import { validateEvidence, validateExecution } from './operational-evidence.mjs';

const ids = Array.from({ length: 20 }, (_, i) => `B${String(i + 1).padStart(2, '0')}`);

/** Every manifest group maps exact test titles to the exact assert:/api: step titles each must pass. */
function manifestProblem(manifest) {
  if (!manifest || typeof manifest !== 'object' || Object.keys(manifest).length !== ids.length)
    return true;
  return ids.some((id) => {
    const group = manifest[id];
    if (!group || typeof group !== 'object' || Array.isArray(group)) return true;
    const titles = Object.keys(group);
    return (
      titles.length === 0 ||
      titles.some(
        (title) =>
          !title.startsWith(`[${id}] `) ||
          !Array.isArray(group[title]) ||
          !group[title].some((step) => step.startsWith('assert: ')) ||
          !group[title].some((step) => step.startsWith('api: ')) ||
          group[title].some((step) => typeof step !== 'string' || !/^(assert|api): \S/.test(step)),
      )
    );
  });
}

export function validateReports(manifest, report, build, current, operational) {
  const failures = [];
  const badManifest = manifestProblem(manifest);
  if (badManifest)
    failures.push(
      'Manifest must map every B01–B20 group to named tests with assert: and api: steps.',
    );
  const runBuild = report.config?.metadata?.operationalBuild;
  if (
    !build?.buildId ||
    build.sourceSha256 !== current.sourceSha256 ||
    build.contractSha256 !== current.contractSha256 ||
    runBuild?.buildId !== build.buildId ||
    runBuild?.sourceSha256 !== build.sourceSha256 ||
    runBuild?.contractSha256 !== build.contractSha256
  )
    failures.push('Missing or stale source/build/contract identity.');
  if (
    report.errors?.length ||
    !report.stats ||
    report.stats.unexpected ||
    report.stats.skipped ||
    report.stats.flaky
  )
    failures.push(
      'Playwright run contains errors, missing statistics, skips, failures or flaky cases.',
    );
  const specs = [];
  const visit = (suite) => {
    specs.push(...(suite.specs ?? []));
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites ?? []) visit(suite);
  const passedSteps = (results) => {
    const titles = [];
    const visitStep = (step) => {
      if (!step.error) titles.push(step.title);
      for (const child of step.steps ?? []) visitStep(child);
    };
    for (const result of results) for (const step of result.steps ?? []) visitStep(step);
    return titles;
  };
  const cases = ids.map((id) => {
    const group = badManifest ? {} : manifest[id];
    const problems = [];
    const tests = [];
    for (const extra of specs.filter(
      (spec) => spec.title.startsWith(`[${id}] `) && !(spec.title in group),
    ))
      problems.push(`unlisted test "${extra.title}"`);
    for (const [title, required] of Object.entries(group)) {
      const matches = specs.filter((spec) => spec.title === title);
      const runs = matches.flatMap((spec) => spec.tests ?? []);
      const executed =
        matches.length === 1 &&
        runs.length === 1 &&
        runs[0].expectedStatus === 'passed' &&
        runs[0].status === 'expected' &&
        runs[0].results?.length === 1 &&
        runs[0].results[0].status === 'passed' &&
        !runs[0].results[0].error;
      const steps = passedSteps(runs.flatMap((test) => test.results ?? []));
      const missing = required.filter((step) => !steps.includes(step));
      if (!executed)
        problems.push(`"${title}": missing, duplicated, skipped, failed or retried execution`);
      else if (missing.length)
        problems.push(
          `"${title}": missing ${missing.some((step) => step.startsWith('api: ')) ? 'persisted API readback or ' : ''}steps (${missing.join('; ')})`,
        );
      tests.push({
        title,
        executed,
        missingSteps: missing,
        specifications: matches.map(({ file, line }) => ({ file, line })),
        passedSteps: steps,
        executions: runs.flatMap((test) =>
          (test.results ?? []).map((result) => ({
            status: result.status,
            startTime: result.startTime,
            duration: result.duration,
            errors: result.errors ?? [],
            attachments: (result.attachments ?? []).map(({ name, path, contentType }) => ({
              name,
              path,
              contentType,
            })),
          })),
        ),
      });
    }
    if (badManifest) problems.push('no valid manifest group');
    if (id === 'B20' && operational?.complete !== true)
      problems.push('W01–W18 operational regression evidence is incomplete');
    for (const problem of problems) failures.push(`${id}: ${problem}.`);
    return { id, passed: problems.length === 0, tests };
  });
  return { complete: failures.length === 0, failures, cases };
}

/** Reads the named entries of a real zip archive (central directory, stored or deflated). */
export function zipEntries(bytes, wanted) {
  const found = new Map();
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) return null;
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at--)
    if (bytes.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  if (end < 0) return null;
  let at = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  const names = [];
  for (let index = 0; index < count; index++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) return null;
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extra = bytes.readUInt16LE(at + 30);
    const comment = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    names.push(name);
    if (wanted(name)) {
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const raw = bytes.subarray(start, start + size);
      found.set(name, method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null);
    }
    at += 46 + nameLength + extra + comment;
  }
  return { names, found };
}

/**
 * A capture is evidence only if it is a real Playwright trace whose test-runner frames lie inside this
 * test's own body ([from, to) in its spec file), whose steps include every required step, and whose
 * browser traffic reached this stack.
 */
/** The running server build: recorded at launch, unchanged through the run and still on disk. */
export function serverProblem(run, build, current) {
  const recorded = build?.serverSha256;
  if (!recorded) return 'the owned stack recorded no server build identity';
  if (
    run?.before?.serverSha256 !== recorded ||
    run?.after?.serverSha256 !== recorded ||
    current.serverSha256 !== recorded
  )
    return 'the server build differs from the one the owned stack launched';
  return null;
}

/** A trace file must be byte-identical to the one the proof run hashed when it finished. */
export function recordedTraceProblem(bytes, path, run) {
  const recorded = run?.traces?.[path];
  if (!recorded) return 'trace was not recorded by the proof run';
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== recorded)
    return 'trace differs from the one the proof run recorded';
  return null;
}

export function traceProblem(bytes, location, steps, webUrl) {
  const archive = bytes
    ? zipEntries(bytes, (name) => /^test\.trace$|^\d+-trace\.(trace|network)$/.test(name))
    : null;
  if (!archive) return 'not a readable trace archive';
  /** Every line of an entry must be a JSON event; null when it is not. */
  const events = (name) => {
    const value = archive.found.get(name);
    if (!value) return null;
    try {
      return value
        .toString('utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line));
    } catch {
      return null;
    }
  };
  const runner = events('test.trace');
  if (!runner?.length) return 'no readable test-runner trace';
  const origin = new URL(webUrl).origin;
  const browserNames = archive.names.filter((name) => /^\d+-trace\.trace$/.test(name));
  if (!browserNames.length) return 'no browser trace';
  const parsed = browserNames.map((name) => events(name));
  // Every recorded entry must be intact; at least one must be a real browser session (API-only
  // request contexts record a short trace of their own).
  if (parsed.some((entry) => entry === null)) return 'browser trace is not readable';
  if (
    !parsed.some(
      (entry) =>
        entry[0]?.type === 'context-options' &&
        entry.some((event) => event.type === 'frame-snapshot' || event.type === 'screencast-frame'),
    )
  )
    return 'browser trace is not a recorded browser session';
  const navigations = parsed
    .flat()
    .filter((event) => event.type === 'before' && event.method === 'goto')
    .map((event) => String(event.params?.url ?? ''));
  const traffic = archive.names
    .filter((name) => /^\d+-trace\.network$/.test(name))
    .flatMap((name) => events(name) ?? [])
    .map((event) => String(event.snapshot?.request?.url ?? ''));
  if (
    !navigations.some((url) => url.startsWith(`${origin}/`)) ||
    !traffic.some((url) => url.startsWith(`${origin}/`))
  )
    return 'trace never reached this stack';
  const ownFrame = (frame) =>
    typeof frame?.file === 'string' &&
    frame.file.endsWith(`/e2e/${location.file}`) &&
    frame.line > location.from &&
    frame.line < location.to;
  if (!runner.some((event) => (event.stack ?? []).some(ownFrame)))
    return 'trace belongs to another test';
  const titles = new Set(
    runner.filter((event) => event.type === 'before').map((event) => event.title),
  );
  const absent = steps.filter((step) => !titles.has(step));
  if (absent.length) return `trace lacks steps (${absent.join('; ')})`;
  return null;
}

/** The runner log must be the exact bytes recorded at run time and report every B test passing. */
export function logProblem(run, logBytes, titles, expected) {
  if (!run?.logSha256 || !logBytes) return 'runner log is missing';
  if (createHash('sha256').update(logBytes).digest('hex') !== run.logSha256)
    return 'runner log does not match the recorded run';
  const log = logBytes.toString('utf8');
  if (
    !new RegExp(`^\\s*${expected} passed \\(`, 'm').test(log) ||
    /^\s*\d+ (failed|flaky|skipped)\b/m.test(log)
  )
    return 'runner log does not report the same clean result';
  const absent = titles.filter((title) => !log.includes(`› ${title} (`));
  if (absent.length) return `runner log lacks ${absent.length} test(s)`;
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [reportPath, summaryPath] = process.argv.slice(2);
  const statePath = process.env.LOTO_WEB_E2E_STATE;
  if (!reportPath || !summaryPath || !statePath)
    throw new Error(
      'Usage: LOTO_WEB_E2E_STATE=<owned-state> node tooling/reports-evidence.mjs <Playwright JSON> <private summary JSON>',
    );
  const [manifest, operationalManifest, report, state, current] = await Promise.all([
    readFile(new URL('../e2e/reports-manifest.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('../e2e/operational-manifest.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(reportPath, 'utf8').then(JSON.parse),
    readFile(statePath, 'utf8').then(JSON.parse),
    sourceIdentity(),
  ]);
  Object.assign(current, await serverIdentity(state.build?.serverAssemblies));
  const operational = validateEvidence(operationalManifest, report, state.build, current);
  const result = validateReports(manifest, report, state.build, current, operational);
  const execution = await readFile(`${reportPath}.run.json`, 'utf8')
    .then(JSON.parse)
    .catch(() => null);
  result.failures.push(
    ...validateExecution(execution, await readFile(reportPath), state.build, current),
  );
  if (
    !execution ||
    execution.runtime?.webUrl !== state.webUrl ||
    execution.runtime?.apiUrl !== state.apiUrl ||
    report.config?.metadata?.operationalBuild?.buildId !== execution.build?.buildId
  )
    result.failures.push('Runner runtime identity does not match the owned stack.');
  const server = serverProblem(execution, state.build, current);
  if (server) result.failures.push(`Server build: ${server}.`);
  const titles = result.cases.flatMap((entry) => entry.tests.map((test) => test.title));
  const allSpecs = [];
  const collect = (suite) => {
    allSpecs.push(...(suite.specs ?? []));
    for (const child of suite.suites ?? []) collect(child);
  };
  for (const suite of report.suites ?? []) collect(suite);
  const locate = ({ file, line }) => ({
    file,
    from: line,
    to: Math.min(
      ...allSpecs.filter((spec) => spec.file === file && spec.line > line).map((spec) => spec.line),
      Number.MAX_SAFE_INTEGER,
    ),
  });
  const logIssue = logProblem(
    execution,
    execution?.logPath ? await readFile(execution.logPath).catch(() => null) : null,
    titles,
    report.stats?.expected,
  );
  if (logIssue) result.failures.push(`Runner log: ${logIssue}.`);
  for (const entry of result.cases)
    for (const test of entry.tests)
      for (const attempt of test.executions) {
        const traces = attempt.attachments.filter((item) => item.name === 'trace' && item.path);
        const issues = await Promise.all(
          traces.map(async (item) => {
            const bytes = await readFile(item.path).catch(() => null);
            return (
              recordedTraceProblem(bytes, item.path, execution) ??
              traceProblem(
                bytes,
                locate(test.specifications[0]),
                manifest[entry.id][test.title],
                state.webUrl,
              )
            );
          }),
        );
        attempt.captureProblems = traces.length ? issues.filter(Boolean) : ['no trace attached'];
        for (const issue of attempt.captureProblems)
          result.failures.push(`${entry.id} "${test.title}": browser capture ${issue}.`);
      }
  result.complete = result.failures.length === 0;
  await writeFile(
    summaryPath,
    JSON.stringify(
      {
        ...result,
        operational: {
          complete: operational.complete,
          failures: operational.failures,
          regressions: operational.regressions,
        },
        identity: current,
        build: state.build,
        reportPath,
        execution,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(
    result.complete
      ? 'B01–B20 and W01–W18: all required evidence verified.'
      : result.failures.join('\n'),
  );
  if (!result.complete) process.exitCode = 1;
}
