// Mobile M8 native proof runner (owned disposable stack only). For one OS and one or more cases it
// generates native-touch journeys, runs them on the explicit simulator/emulator (iOS: Maestro;
// Android: the UIAutomator runner native-day-android.mjs), runs the case's API hooks/readbacks with
// a distinct synthetic identity that never logs in on a device, and writes a result record:
//   <evidence>/<os>/<case>/result.json  {status, steps, assertions, artifacts+sha256, identity}
// Each flow step keeps its flow, the runner's log and per-command results (assertion commands carry
// their assertion id as a `label`), the app requests the fault proxy saw and the app's console errors
// meanwhile (console.jsonl); every attempt at a case stays listed in <evidence>/attempts.jsonl; each hook
// keeps every API and proxy exchange it made (api.jsonl, credential routes without bodies); the
// identity names the installed development build (its stamped native inputs and binary digest) and
// the version of the running fault proxy. Every device's app reaches the same stack and proxy: the
// others are stopped before each case, and a hook reads and disturbs only the requests of the app
// under test. R18 runs on a compact iPhone (LOTO_IOS_DEVICE names the simulator).
// Credentials, flows and captures stay in the private evidence directory, outside Git.
//   node mobile/tooling/native-report-run.mjs ios|android <owned-state> <evidence-dir> <case...>
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { appendFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { journeys } from './native-report-journeys.mjs';
import { client, loadState, must, repoRoot, saveState, tokens } from './native-report-lib.mjs';
import { nativeEnvironment } from './native-environment.mjs';
import {
  canonicalOpenapiDigest,
  serverBuildIdentityOf,
  serverIdentityOf,
  sourceIdentityOf,
  toolingIdentityOf,
} from './report-proof-identity.mjs';

const [os, statePath, evidence, ...cases] = process.argv.slice(2);
if (
  !['ios', 'android'].includes(os) ||
  !evidence ||
  !path.isAbsolute(evidence) ||
  path.resolve(evidence).startsWith(repoRoot) ||
  cases.length === 0
)
  throw new Error('Use ios|android <owned-state> <absolute-outside-evidence-dir> <case...>');
const state = await loadState(statePath);
if (!state.faultProxy)
  throw new Error('Start the fault proxy first (native-fault-proxy.mjs start).');
const IOS_DEVICE = process.env.LOTO_IOS_DEVICE ?? '7EF49F51-EE6B-4715-92A4-C30AE531AC5E';
const ANDROID_SERIAL = process.env.LOTO_ANDROID_SERIAL ?? 'emulator-5554';
const METRO = process.env.LOTO_METRO_URL ?? 'http://127.0.0.1:8083';
const env = nativeEnvironment();

/* Identity ------------------------------------------------------------------------------------- */

const sha = (data) => createHash('sha256').update(data).digest('hex');
function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}
async function runtimeOpenapi() {
  try {
    const served = await fetch(`${state.apiUrl}/openapi/v1.json`);
    return served.ok ? canonicalOpenapiDigest(await served.text()) : null;
  } catch {
    return null;
  }
}
const APP_ID = 'com.example.lotero.development';
const ADB = path.join(env.ANDROID_HOME ?? '', 'platform-tools/adb');
let apkSeen = null;
function newestBuildTool(tool) {
  const dir = path.join(env.ANDROID_HOME ?? '', 'build-tools');
  const versions = existsSync(dir)
    ? readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];
  if (!versions.length) throw new Error('Android build-tools not found');
  return path.join(dir, versions.at(-1), tool);
}
/**
 * The installed development build: the native-inputs digest stamped into it at prebuild
 * (plugins/native-build-identity.js) and the digest of its binary (iOS executable, Android APK).
 */
function buildIdentity() {
  try {
    if (os === 'ios') {
      const app = execFileSync(
        'xcrun',
        ['simctl', 'get_app_container', IOS_DEVICE, APP_ID, 'app'],
        {
          encoding: 'utf8',
        },
      ).trim();
      const plist = path.join(app, 'Info.plist');
      const read = (key) =>
        execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', plist], {
          encoding: 'utf8',
        }).trim();
      return {
        inputs: read('LoteroBuildInputs'),
        binary: sha(readFileSync(path.join(app, read('CFBundleExecutable')))),
      };
    }
    const adb = (...args) =>
      execFileSync(ADB, ['-s', ANDROID_SERIAL, ...args], { encoding: 'utf8', timeout: 60000 });
    const apk = /package:(\S+base\.apk)/.exec(adb('shell', 'pm', 'path', APP_ID))?.[1];
    if (!apk) throw new Error('development build not installed');
    const binary = adb('shell', 'sha256sum', apk).trim().split(/\s+/)[0];
    if (apkSeen?.binary !== binary) {
      const local = mkdtempSync(path.join(tmpdir(), 'loto-apk-'));
      try {
        execFileSync(ADB, ['-s', ANDROID_SERIAL, 'pull', apk, path.join(local, 'base.apk')], {
          timeout: 180000,
        });
        const tree = execFileSync(
          newestBuildTool('aapt2'),
          ['dump', 'xmltree', '--file', 'AndroidManifest.xml', path.join(local, 'base.apk')],
          { encoding: 'utf8', maxBuffer: 64 << 20 },
        );
        const at = tree.indexOf('"lotero.build.inputs"');
        const inputs =
          at < 0
            ? null
            : (/android:value\([^)]*\)="([0-9a-f]{64})"/.exec(tree.slice(at))?.[1] ?? null);
        apkSeen = { binary, inputs };
      } finally {
        rmSync(local, { recursive: true, force: true });
      }
    }
    return { inputs: apkSeen.inputs, binary };
  } catch (error) {
    return { inputs: null, binary: null, error: String(error).slice(0, 200) };
  }
}
/** The sources the running API was built from, while its assemblies are still that build's. */
const runningServer = () =>
  state.build?.assemblies && state.build.assemblies === serverBuildIdentityOf(repoRoot)
    ? state.build.source
    : null;
/** The version of the fault proxy that is running (a process of its own, older than any edit). */
async function runningProxy() {
  try {
    const answer = await fetch(`${state.faultProxy.controlUrl}/identity`);
    return answer.ok ? ((await answer.json()).sha256 ?? null) : null;
  } catch {
    return null;
  }
}
/**
 * Stops the app on every other device that is there (the other platform's, and any other booted
 * simulator): only the app under test is running.
 */
function stopOtherApps() {
  const quiet = { stdio: 'ignore', timeout: 60000 };
  if (os === 'ios')
    spawnSync(ADB, ['-s', ANDROID_SERIAL, 'shell', 'am', 'force-stop', APP_ID], quiet);
  for (const { udid } of bootedSimulators())
    if (os !== 'ios' || udid !== IOS_DEVICE)
      spawnSync('xcrun', ['simctl', 'terminate', udid, APP_ID], quiet);
}
function bootedSimulators() {
  const listed = spawnSync('xcrun', ['simctl', 'list', 'devices', 'booted', '-j'], {
    encoding: 'utf8',
    timeout: 60000,
  });
  const { devices = {} } = listed.status === 0 ? JSON.parse(listed.stdout) : {};
  return Object.values(devices).flat();
}
/** The name by which Metro's debugger knows the simulator under test. */
function simulatorName() {
  const found = bootedSimulators().find(({ udid }) => udid === IOS_DEVICE);
  if (!found) throw new Error(`The simulator ${IOS_DEVICE} is not booted.`);
  return found.name;
}
async function identity() {
  const git = (args) => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).stdout.trim();
  const bundle = await fetch(
    `${METRO}/.expo/.virtual-metro-entry.bundle?platform=${os}&dev=true&minify=false`,
  );
  const bundleText = bundle.ok ? await bundle.text() : '';
  return {
    source: sourceIdentityOf(repoRoot),
    tooling: toolingIdentityOf(repoRoot, os),
    openapi: sha(readFileSync(path.join(repoRoot, 'shared/api/openapi/server-api.openapi.json'))),
    server: {
      head: git(['rev-parse', 'HEAD']),
      source: serverIdentityOf(repoRoot),
    },
    runtime: {
      metro: METRO,
      bundle: bundle.ok ? sha(bundleText) : null,
      bundleBytes: bundleText.length,
      apiBase: state.faultProxy.url,
      // The contract the running API actually serves (canonical: its own server list removed).
      openapi: await runtimeOpenapi(),
      server: runningServer(),
      proxy: await runningProxy(),
      device: os === 'ios' ? IOS_DEVICE : ANDROID_SERIAL,
      appId: APP_ID,
      build: buildIdentity(),
    },
  };
}

/* API context for hooks ------------------------------------------------------------------------ */

/**
 * Every exchange the current hook makes with the owned API or the fault proxy's control port, with
 * its time, status and response digest (and the fault it armed); responses of credential routes keep
 * no body.
 */
const exchanges = [];
const CREDENTIAL_ROUTES = /^\/(user\/(login|renew-token|logout|register)|branch\/session)\b/i;
const exchange = (target, method, route, status, body, own = {}) =>
  exchanges.push({
    at: new Date().toISOString(),
    target,
    method,
    route,
    status,
    sha256: sha(JSON.stringify(body ?? null)),
    ...(CREDENTIAL_ROUTES.test(route) ? {} : { body }),
    ...own,
  });
const direct = client(state.apiUrl);
const api = async (method, route, body, token, headers) => {
  const result = await direct(method, route, body, token, headers);
  exchange('api', method, route, result.status, result.body);
  return result;
};
const tokenOf = tokens(state, api);
async function control(method, route, body) {
  const at = new Date().toISOString();
  const response = await fetch(state.faultProxy.controlUrl + route, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  // A fault may meet a request before the answer that says it is armed has been read: both times.
  const arming = { at, answeredAt: new Date().toISOString(), armed: body };
  exchange(
    'proxy',
    method,
    route.split('?')[0],
    response.status,
    parsed,
    route === '/arm' ? arming : {},
  );
  return { status: response.status, body: parsed };
}
const proxy = {
  /** Arms a fault for the app under test only. */
  async arm(mode, method, pattern, extra = {}) {
    const r = await control('POST', '/arm', { mode, method, pattern, client: os, ...extra });
    if (r.status !== 204) throw new Error('Fault arm refused');
  },
  async disarm() {
    await control('POST', '/disarm');
  },
  /** The requests of the app under test since a time. */
  async requests(since) {
    return (await control('GET', `/requests?client=${os}&since=${encodeURIComponent(since)}`)).body;
  },
};
/**
 * Every request the fault proxy saw since a time, whichever app sent it: the verifier accepts only
 * the app under test (never part of a hook's exchanges).
 */
async function appRequests(since) {
  const response = await fetch(
    `${state.faultProxy.controlUrl}/requests?since=${encodeURIComponent(since)}`,
  );
  return response.ok ? response.json() : [];
}
/**
 * A generated flow's assertions are bound to its own last checks: the last waits or visibility
 * assertions carry the assertion ids as labels, so each holds only if that check completed.
 */
function labelGenerated(file, ids) {
  if (!ids?.length) return;
  const text = readFileSync(file, 'utf8');
  const split = text.indexOf('\n---\n');
  const lines = text.slice(split + 5).split('\n');
  const checks = [];
  lines.forEach((line, at) => {
    if (!line.startsWith('- ')) return;
    const command = JSON.parse(line.slice(2));
    const [name] = Object.keys(command);
    if (name === 'extendedWaitUntil' || name === 'assertVisible')
      checks.push({ at, command, name });
  });
  if (checks.length < ids.length)
    throw new Error('generated flow has fewer checks than assertions');
  ids.forEach((id, k) => {
    const { at, command, name } = checks[checks.length - ids.length + k];
    const arg = command[name];
    command[name] =
      typeof arg === 'object' && arg !== null ? { ...arg, label: id } : { text: arg, label: id };
    lines[at] = '- ' + JSON.stringify(command);
  });
  writeFileSync(file, text.slice(0, split + 5) + lines.join('\n'));
}
const ctx = {
  /** Re-reads the private state after a separate seed process wrote to it (never clobbers it). */
  async reload() {
    Object.assign(state, await loadState(statePath));
  },
  os,
  statePath,
  device: os === 'ios' ? IOS_DEVICE : ANDROID_SERIAL,
  adb: path.join(env.ANDROID_HOME ?? '', 'platform-tools/adb'),
  state,
  api,
  tokenOf,
  proxy,
  save: () => saveState(statePath, state),
  async get(route) {
    return must(route, await api('GET', route, undefined, await tokenOf('ana'))).body;
  },
  async call(method, route, body, headers = {}) {
    return api(method, route, body, await tokenOf('ana'), headers);
  },
  key: () => ({ 'Idempotency-Key': randomUUID() }),
};

/* Runners -------------------------------------------------------------------------------------- */

function yaml(commands) {
  return (
    JSON.stringify({ appId: 'com.example.lotero.development' }) +
    '\n---\n' +
    commands.map((c) => '- ' + JSON.stringify(c)).join('\n') +
    '\n'
  );
}
function runFlow(file, out) {
  const started = Date.now();
  let result;
  if (os === 'ios') {
    result = spawnSync(
      path.join(process.env.HOME, '.maestro/bin/maestro'),
      [
        '--device',
        IOS_DEVICE,
        'test',
        file,
        '--format',
        'junit',
        '--output',
        path.join(out, 'report.xml'),
        '--debug-output',
        out,
        '--flatten-debug-output',
      ],
      {
        cwd: out,
        env: {
          ...env,
          MAESTRO_CLI_NO_ANALYTICS: '1',
          MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: 'true',
        },
        encoding: 'utf8',
        maxBuffer: 64 << 20,
        timeout: 15 * 60 * 1000,
      },
    );
  } else {
    result = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'mobile/tooling/native-day-android.mjs'), ANDROID_SERIAL, file, out],
      {
        env: { ...env, LOTO_METRO_PORT: new URL(METRO).port, LOTO_FAST_SCROLL: '1' },
        encoding: 'utf8',
        maxBuffer: 64 << 20,
        // UIAutomator reveals are slower than Maestro's searches: long report pages and the M6
        // cheque lifecycle need longer.
        timeout: 60 * 60 * 1000,
      },
    );
  }
  // Maestro echoes typed text (synthetic passwords): never keep those lines.
  const log = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    .split('\n')
    .filter((line) => !/Input text|inputText/i.test(line))
    .join('\n');
  return { exit: result.status ?? -1, seconds: Math.round((Date.now() - started) / 1000), log };
}
/** The app's console errors while a flow runs, recorded by a process of its own (native-console). */
function listenToConsole(file) {
  const child = spawn(
    process.execPath,
    [
      path.join(repoRoot, 'mobile/tooling/native-console.mjs'),
      os,
      METRO,
      file,
      ...(os === 'ios' ? [simulatorName()] : []),
    ],
    { stdio: 'ignore' },
  );
  return {
    async stop() {
      // The listener attaches within a second of an app (re)start and then replays its messages.
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const gone = child.exitCode === null ? once(child, 'exit') : null;
      child.kill();
      await gone;
    },
  };
}
const artifacts = (dir) =>
  existsSync(dir)
    ? walk(dir)
        .filter((f) => /\.(png|xml|json|jsonl|log|yaml)$/.test(f) && statSync(f).size > 0)
        .map((f) => ({ path: path.relative(evidence, f), sha256: sha(readFileSync(f)) }))
    : [];

/* Main ----------------------------------------------------------------------------------------- */

let failures = 0;
for (const name of cases) {
  const journey = journeys[name];
  if (!journey) throw new Error(`Unknown case ${name}`);
  const dir = path.join(evidence, os, name);
  // A rerun replaces the case's previous artifacts: nothing stale can be read as this run's proof.
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  stopOtherApps();
  const record = {
    case: name,
    platform: os,
    startedAt: new Date().toISOString(),
    steps: [],
    assertions: [],
    readbacks: {},
    // Captured per case: a source or bundle change between cases never borrows an older identity.
    identityBefore: await identity(),
  };
  let ok = true;
  try {
    const plan = await journey(ctx);
    // The whole plan is declared up front: a step never reached (a skipped last step) is visible.
    record.plannedSteps = plan.length;
    let index = 0;
    for (let step of plan) {
      index++;
      // Cleanup hooks (restoring device or authority settings) run even after a failure.
      if (!ok && !step.always) continue;
      // A step may depend on earlier hooks' readbacks: build it only when its turn comes.
      exchanges.length = 0;
      if (typeof step === 'function') step = await step(ctx, record.readbacks);
      if (step.generator) {
        // An existing M5/M6/M7 journey generator writes the flow from its own read-only lookups.
        const stepDir = path.join(dir, `step-${index}`);
        await mkdir(stepDir, { recursive: true });
        const file = path.join(stepDir, 'flow.yaml');
        const made = spawnSync(
          process.execPath,
          [
            path.join(repoRoot, 'mobile/tooling', step.generator.script),
            os,
            statePath,
            file,
            step.generator.journey,
          ],
          { encoding: 'utf8', env: { ...env, ...(step.generator.env ?? {}) } },
        );
        if (made.status !== 0) {
          record.steps.push({
            index,
            kind: 'generator',
            name: step.name,
            ok: false,
            error: `${made.stdout}${made.stderr}`.slice(-800),
          });
          for (const id of step.asserts ?? [])
            record.assertions.push({ id, ok: false, by: 'runner', step: index });
          ok = false;
          continue;
        }
        labelGenerated(file, step.asserts);
        step = { flow: null, file, asserts: step.asserts, name: step.name };
      }
      if (step.flow || step.file) {
        const stepDir = path.join(dir, `step-${index}`);
        await mkdir(stepDir, { recursive: true });
        const file = step.file ?? path.join(stepDir, 'flow.yaml');
        if (!step.file) await writeFile(file, yaml(step.flow), { mode: 0o600 });
        const since = new Date().toISOString();
        const consoleFile = path.join(stepDir, 'console.jsonl');
        const listener = listenToConsole(consoleFile);
        const outcome = runFlow(file, stepDir);
        await listener.stop();
        const heard =
          existsSync(consoleFile) &&
          readFileSync(consoleFile, 'utf8').includes('"event":"attached"');
        await writeFile(path.join(stepDir, 'runner.log'), outcome.log, { mode: 0o600 });
        // What the app itself sent meanwhile, as the fault proxy (a separate process) recorded it.
        const traffic = await appRequests(since).catch(() => []);
        await writeFile(path.join(stepDir, 'app-requests.json'), JSON.stringify(traffic), {
          mode: 0o600,
        });
        const passed = outcome.exit === 0 && heard;
        // The runner's own failure line (Maestro "[Failed] …", UIAutomator runner "FAIL …").
        const failure = passed
          ? undefined
          : outcome.exit === 0
            ? "the app's console was not recorded"
            : (/\[Failed\][^\n]*|FAIL [^\n]*/.exec(outcome.log)?.[0] ?? 'runner failed').slice(
                0,
                400,
              );
        record.steps.push({
          index,
          kind: 'flow',
          exit: outcome.exit,
          seconds: outcome.seconds,
          name: step.name,
          failure,
          appRequests: traffic.length,
        });
        for (const id of step.asserts ?? [])
          record.assertions.push({ id, ok: passed, by: 'runner', step: index });
        if (!passed) ok = false;
      } else if (step.hook) {
        const started = Date.now();
        exchanges.length = 0;
        const stepDir = path.join(dir, `step-${index}`);
        // The hook's own exchanges, written whether it passed or failed.
        const keepExchanges = async () => {
          if (!exchanges.length) return 0;
          await mkdir(stepDir, { recursive: true });
          await writeFile(
            path.join(stepDir, 'api.jsonl'),
            exchanges.map((e) => JSON.stringify(e)).join('\n') + '\n',
            { mode: 0o600 },
          );
          return exchanges.length;
        };
        try {
          const facts = (await step.hook(ctx, record.readbacks)) ?? {};
          Object.assign(record.readbacks, facts.readbacks ?? {});
          // Device settings a hook reads or changes are device facts, never API readbacks.
          if (facts.device) record.device = { ...(record.device ?? {}), ...facts.device };
          for (const [by, asserts] of [
            ['api', facts.asserts],
            ['device', facts.deviceAsserts],
          ])
            for (const [id, value] of Object.entries(asserts ?? {}))
              record.assertions.push({
                id,
                ok: value === true,
                by,
                step: index,
                detail: value === true ? undefined : value,
              });
          const bad = [
            ...Object.values(facts.asserts ?? {}),
            ...Object.values(facts.deviceAsserts ?? {}),
          ].some((v) => v !== true);
          record.steps.push({
            index,
            kind: 'hook',
            name: step.name,
            ok: !bad,
            seconds: Math.round((Date.now() - started) / 1000),
            exchanges: await keepExchanges(),
            readbacks: facts.readbacks ?? {},
            ...(facts.device ? { device: facts.device } : {}),
          });
          if (bad) ok = false;
        } catch (error) {
          record.steps.push({
            index,
            kind: 'hook',
            name: step.name,
            ok: false,
            error: String(error).slice(0, 800),
            exchanges: await keepExchanges().catch(() => 0),
          });
          ok = false;
        }
      }
    }
  } catch (error) {
    record.error = String(error).slice(0, 800);
    ok = false;
  } finally {
    await proxy.disarm().catch(() => undefined);
  }
  record.finishedAt = new Date().toISOString();
  record.identityAfter = await identity();
  record.status = ok ? 'passed' : 'failed';
  record.artifacts = artifacts(dir);
  await writeFile(path.join(dir, 'result.json'), JSON.stringify(record, null, 2), { mode: 0o600 });
  // Every attempt stays on record: a rerun replaces a case's artifacts, never the fact that an
  // earlier attempt failed, nor where.
  const stopped = record.steps.find((s) => (s.kind === 'flow' ? s.exit !== 0 : s.ok === false));
  const broken = record.assertions.filter((a) => !a.ok && a.step === stopped?.index);
  await appendFile(
    path.join(evidence, 'attempts.jsonl'),
    JSON.stringify({
      platform: os,
      case: name,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      status: record.status,
      ...(ok
        ? {}
        : {
            failed:
              record.error ??
              stopped?.failure ??
              stopped?.error ??
              [stopped?.name ?? 'unknown step', ...broken.map((a) => a.id)].join(': '),
          }),
      source: record.identityAfter.source,
      tooling: record.identityAfter.tooling,
    }) + '\n',
    { mode: 0o600 },
  );
  console.log(
    `${os} ${name}: ${record.status} (${record.assertions.filter((a) => a.ok).length}/${record.assertions.length} assertions)`,
  );
  if (!ok) failures++;
}
process.exitCode = failures ? 1 : 0;
