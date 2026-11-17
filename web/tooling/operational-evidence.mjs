import { createHash } from 'node:crypto';
import { readFile, writeFile, access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { sourceIdentity } from '../e2e/source-identity.ts';

export function validateEvidence(manifest, report, build, current) {
  const failures = [];
  const requiredIds = Array.from({ length: 18 }, (_, i) => `W${String(i + 1).padStart(2, '0')}`);
  if (
    Object.keys(manifest).length !== 18 ||
    requiredIds.some((id) => !Array.isArray(manifest[id]) || manifest[id].length === 0)
  )
    failures.push('Manifest must contain every W01–W18 assertion group exactly once.');
  if (
    !build?.buildId ||
    !build?.sourceSha256 ||
    build.sourceSha256 !== current.sourceSha256 ||
    build.contractSha256 !== current.contractSha256
  )
    failures.push('Missing or stale source/build/contract identity.');
  const runBuild = report.config?.metadata?.operationalBuild;
  if (
    !runBuild?.buildId ||
    runBuild.buildId !== build?.buildId ||
    runBuild.sourceSha256 !== build?.sourceSha256 ||
    runBuild.contractSha256 !== build?.contractSha256
  )
    failures.push('Playwright report does not identify this owned build.');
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
  const passing = (test) =>
    test.expectedStatus === 'passed' &&
    test.status === 'expected' &&
    test.results?.length === 1 &&
    test.results[0].status === 'passed' &&
    !test.results[0].error;
  const regressions = ['session', 'shell', 'branch-tabs', 'writes', 'go-live'].map((name) => {
    const matches = specs.filter((spec) =>
      String(spec.file).replaceAll('\\', '/').endsWith(`${name}.spec.ts`),
    );
    const tests = matches.flatMap((spec) => spec.tests ?? []);
    const passed = matches.length > 0 && tests.length > 0 && tests.every(passing);
    if (!passed) failures.push(`W18: ${name} regression suite is missing or not fully passed.`);
    return {
      name,
      passed,
      specifications: matches.map(({ file, line, title }) => ({ file, line, title })),
    };
  });
  const stepsOf = (results) => {
    const titles = [];
    const visitStep = (step) => {
      if (!step.error) titles.push(step.title);
      for (const child of step.steps ?? []) visitStep(child);
    };
    for (const result of results) for (const step of result.steps ?? []) visitStep(step);
    return titles;
  };
  const cases = Object.entries(manifest).map(([id, assertions]) => {
    const matches = specs.filter((spec) => new RegExp(`\\[${id}\\]`).test(spec.title));
    const tests = matches.flatMap((spec) => spec.tests ?? []);
    const steps = stepsOf(tests.flatMap((test) => test.results ?? []));
    const missing = assertions.filter((assertion) => !steps.includes(`assert: ${assertion}`));
    const passed =
      matches.length > 0 &&
      tests.length > 0 &&
      tests.every(
        (test) =>
          test.expectedStatus === 'passed' &&
          test.status === 'expected' &&
          test.results?.length === 1 &&
          test.results[0].status === 'passed' &&
          !test.results[0].error,
      ) &&
      missing.length === 0 &&
      steps.some((step) => step.startsWith('api: '));
    if (!passed)
      failures.push(
        `${id}: missing, skipped, failed, incomplete assertions or missing persisted API evidence.`,
      );
    return {
      id,
      passed,
      missingAssertions: missing,
      specifications: matches.map((spec) => ({
        file: spec.file,
        line: spec.line,
        title: spec.title,
      })),
      assertionSteps: steps,
      executions: tests.flatMap((test) =>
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
    };
  });
  return { complete: failures.length === 0, failures, cases, regressions };
}

export function validateExecution(run, reportBytes, build, current) {
  if (
    !run ||
    run.exitCode !== 0 ||
    run.signal !== null ||
    JSON.stringify(run.command) !== JSON.stringify(['pnpm', '--filter', '@loto/web', 'test:e2e']) ||
    !Number.isFinite(Date.parse(run.startedAt)) ||
    !Number.isFinite(Date.parse(run.finishedAt)) ||
    Date.parse(run.finishedAt) < Date.parse(run.startedAt) ||
    run.build?.buildId !== build?.buildId ||
    run.before?.sourceSha256 !== current.sourceSha256 ||
    run.after?.sourceSha256 !== current.sourceSha256 ||
    run.before?.contractSha256 !== current.contractSha256 ||
    run.after?.contractSha256 !== current.contractSha256 ||
    run.reportSha256 !== createHash('sha256').update(reportBytes).digest('hex')
  )
    return ['Missing, failed or stale real runner exit/report evidence.'];
  return [];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [reportPath, summaryPath] = process.argv.slice(2);
  const statePath = process.env.LOTO_WEB_E2E_STATE;
  if (!reportPath || !summaryPath || !statePath)
    throw new Error(
      'Usage: LOTO_WEB_E2E_STATE=<owned-state> node tooling/operational-evidence.mjs <Playwright JSON> <private summary JSON>',
    );
  const [manifest, report, state, current] = await Promise.all([
    readFile(new URL('../e2e/operational-manifest.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(reportPath, 'utf8').then(JSON.parse),
    readFile(statePath, 'utf8').then(JSON.parse),
    sourceIdentity(),
  ]);
  const result = validateEvidence(manifest, report, state.build, current);
  const execution = await readFile(`${reportPath}.run.json`, 'utf8')
    .then(JSON.parse)
    .catch(() => null);
  const reportBytes = await readFile(reportPath);
  result.failures.push(...validateExecution(execution, reportBytes, state.build, current));
  for (const entry of result.cases) {
    for (const attempt of entry.executions) {
      const captures = attempt.attachments.filter((item) => item.name === 'trace' && item.path);
      attempt.capturesAvailable =
        captures.length > 0 &&
        (
          await Promise.all(
            captures.map((item) =>
              access(item.path)
                .then(() => true)
                .catch(() => false),
            ),
          )
        ).every(Boolean);
      if (!attempt.capturesAvailable)
        result.failures.push(`${entry.id}: recorded browser capture is missing.`);
    }
  }
  result.complete = result.failures.length === 0;
  await writeFile(
    summaryPath,
    JSON.stringify(
      { ...result, identity: current, build: state.build, reportPath, execution },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(
    result.complete ? 'W01–W18: all required evidence verified.' : result.failures.join('\n'),
  );
  if (!result.complete) process.exitCode = 1;
}
