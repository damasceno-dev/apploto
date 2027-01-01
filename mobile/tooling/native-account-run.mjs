import assert from 'node:assert/strict';
import { verifyAccountReadback } from './native-account-readback.mjs';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { nativeAppId } from './native-app.mjs';
import { loadState, repoRoot } from './native-report-lib.mjs';
import { nativeEnvironment } from './native-environment.mjs';
import { accountIdentity, executedCommands, fileDigest, sha } from './native-account-proof.mjs';
import { journeys } from './native-account-journeys.mjs';
import {
  iosKeyboardKey,
  layoutDevice,
  layoutStages,
  pngSize,
  verifyLayoutSettings,
} from './native-account-layout.mjs';
import { proxyIdentity } from './native-account-transport.mjs';
import { canonicalOpenapiDigest, serverBuildIdentityOf } from './report-proof-identity.mjs';

const APP_ID = nativeAppId({});
const [platform, statePath, evidence, name] = process.argv.slice(2);
const target = platform === 'ios' ? process.env.LOTO_IOS_DEVICE : process.env.LOTO_ANDROID_SERIAL;
const providerMode = process.env.LOTO_ACCOUNT_PROVIDER_MODE ?? 'native-unconfigured';
const journey = journeys[name];
if (
  !['ios', 'android'].includes(platform) ||
  !target ||
  !journey ||
  !path.isAbsolute(evidence ?? '') ||
  path.relative(repoRoot, evidence).startsWith('..') === false ||
  !['native-unconfigured', 'provider-fixture'].includes(providerMode) ||
  (journey.providerMode ?? 'native-unconfigured') !== providerMode
)
  throw new Error(
    'Use ios|android <private state> <private evidence directory> <implemented journey>, with an explicit device.',
  );
const state = await loadState(statePath);
const metro = new URL(process.env.LOTO_METRO_URL ?? 'http://127.0.0.1:8097');
assert.equal(metro.hostname, '127.0.0.1');
const env = nativeEnvironment();
const adbPath = path.join(env.ANDROID_HOME ?? '', 'platform-tools/adb');
const command = (program, args) => {
  const run = spawnSync(program, args, { env, encoding: 'utf8', timeout: 120000 });
  if (run.status !== 0) throw new Error(`Native device command failed (${program}).`);
  return run.stdout.trim();
};
const adb = (...args) => command(adbPath, ['-s', target, ...args]);
const devUrl =
  'exp+lotero://expo-development-client/?url=' +
  encodeURIComponent(metro.origin) +
  (platform === 'ios' ? '&disableAutoLaunch=1&disableFab=1' : '');
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
await mkdir(evidence, { recursive: true, mode: 0o700 });
const evidenceRoot = await realpath(evidence);
assert.ok(
  path.relative(repoRoot, evidenceRoot).startsWith('..'),
  'Evidence must stay outside Git.',
);
assert.equal(statSync(evidenceRoot).mode & 0o077, 0, 'Evidence root must be private');
const platformRoot = path.join(evidenceRoot, platform);
await mkdir(platformRoot, { recursive: true, mode: 0o700 });
assert.equal(
  await realpath(platformRoot),
  platformRoot,
  'Evidence platform directory must not be a symlink.',
);
const out = path.join(platformRoot, name);
await mkdir(out, { mode: 0o700 }).catch((error) => {
  if (error.code !== 'EEXIST') throw error;
  throw new Error('This journey already has an evidence directory. Keep it and use a fresh root.');
});

function installed() {
  if (platform === 'ios') {
    assert.match(target, /^[a-f0-9-]{36}$/i);
    const app = command('xcrun', ['simctl', 'get_app_container', target, APP_ID, 'app']);
    const info = path.join(app, 'Info.plist');
    return {
      inputs: command('plutil', ['-extract', 'LoteroBuildInputs', 'raw', '-o', '-', info]),
      binary: fileDigest(
        path.join(
          app,
          command('plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', info]),
        ),
      ),
    };
  }
  assert.match(target, /^emulator-\d+$/);
  const apk = /package:(\S+base\.apk)/.exec(adb('shell', 'pm', 'path', APP_ID))?.[1];
  assert.ok(apk, 'Android development APK missing');
  const binary = adb('shell', 'sha256sum', apk).split(/\s+/)[0];
  const scratch = mkdtempSync(path.join(tmpdir(), 'loto-m11-apk-'));
  try {
    const local = path.join(scratch, 'base.apk');
    adb('pull', apk, local);
    assert.equal(fileDigest(local), binary);
    const tools = path.join(env.ANDROID_HOME, 'build-tools');
    const version = readdirSync(tools)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .at(-1);
    const tree = command(path.join(tools, version, 'aapt2'), [
      'dump',
      'xmltree',
      '--file',
      'AndroidManifest.xml',
      local,
    ]);
    const meta = tree.indexOf('"lotero.build.inputs"');
    assert.ok(meta >= 0);
    return {
      binary,
      inputs: /android:value\([^)]*\)="([a-f0-9]{64})"/.exec(tree.slice(meta))?.[1],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function runtime() {
  const identity = accountIdentity();
  assert.equal(identity.server, state.build.source);
  const serverBuild = serverBuildIdentityOf(repoRoot);
  assert.equal(serverBuild, state.build.assemblies);
  const health = await fetch(metro.origin + '/status');
  assert.equal(health.headers.get('x-react-native-project-root'), path.join(repoRoot, 'mobile'));
  const bundle = await fetch(
    `${metro.origin}/.expo/.virtual-metro-entry.bundle?platform=${platform}&dev=true&minify=false`,
  );
  assert.equal(bundle.status, 200);
  const source = await bundle.text();
  const apiBase = state.faultProxy?.url ?? state.apiUrl;
  assert.ok(source.includes(apiBase), 'Metro must serve the owned API address');
  const openapi = await fetch(state.apiUrl + '/openapi/v1.json');
  assert.equal(openapi.status, 200);
  const servedContract = canonicalOpenapiDigest(await openapi.text());
  assert.equal(servedContract, identity.canonicalOpenapi);
  const build = installed();
  assert.equal(build.inputs, identity.nativeInputs);
  const fixtureActive = !!state.accountFixtureKey && !!process.env.LOTO_ACCOUNT_PROVIDER_PORT;
  assert.equal(fixtureActive, providerMode === 'provider-fixture');
  if (fixtureActive)
    assert.ok(source.includes(`http://127.0.0.1:${process.env.LOTO_ACCOUNT_PROVIDER_PORT}`));
  return {
    ...identity,
    serverBuild,
    servedContract,
    build,
    bundle: sha(source),
    device: target,
    apiBase,
    providerMode,
    ...(state.faultProxy || journey.transport ? { proxy: await proxyIdentity(state) } : {}),
  };
}

const before = await runtime();
const prepared = await journey.prepare(state, platform);
const stages = [];
const foundAssertions = [];
const executedFlow = [];
const visualDevice = journey.layoutThemes ? layoutDevice(platform, target, command, adb) : null;
const layouts = journey.layoutThemes
  ? layoutStages(platform, journey.layoutThemes, journey.layoutKeyboard !== false)
  : [];
if (visualDevice) assert.equal(prepared.phases.length, layouts.length);
try {
  for (const [index, phase] of prepared.phases.entries()) {
    const dir = path.join(out, 'phase-' + (index + 1));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const layoutStage = layouts[index];
    const themeChanged = layoutStage && layoutStage.theme !== layouts[index - 1]?.theme;
    let measured;
    if (visualDevice) {
      assert.equal(phase.theme, layoutStage.theme);
      if (themeChanged) visualDevice.configure(phase.theme);
      measured = visualDevice.measure();
      verifyLayoutSettings(platform, phase.theme, measured);
    }
    const oldPid =
      platform === 'android' && phase.restart ? adb('shell', 'pidof', APP_ID).trim() : null;
    if (platform === 'ios' && (index === 0 || phase.restart || themeChanged)) {
      const terminated = spawnSync('xcrun', ['simctl', 'terminate', target, APP_ID], {
        stdio: 'ignore',
        timeout: 20000,
      });
      if (phase.restart)
        assert.equal(terminated.status, 0, 'The prior native process must terminate.');
      command('xcrun', ['simctl', 'openurl', target, devUrl]);
    }
    if (platform === 'android' && index === 0)
      for (const port of [
        metro.port,
        new URL(before.apiBase).port,
        process.env.LOTO_ACCOUNT_PROVIDER_PORT,
      ].filter(Boolean))
        adb('reverse', `tcp:${port}`, `tcp:${port}`);
    // iOS may ask "Open in Lotero?" for the development URL opened above.
    const opened = platform === 'ios' && (index === 0 || phase.restart || themeChanged);
    const commandsForPlatform =
      platform === 'android' && (index === 0 || phase.restart || visualDevice)
        ? [{ launchApp: { stopApp: true } }, ...phase.flow]
        : opened
          ? [{ tapOn: { text: 'Open', optional: true } }, ...phase.flow]
          : phase.flow;
    // A fresh simulator asks separately for the development client and the product scheme.
    const list =
      platform === 'ios'
        ? commandsForPlatform.flatMap((step) =>
            step.openLink ? [step, { tapOn: { text: 'Open', optional: true } }] : [step],
          )
        : commandsForPlatform;
    const flow = path.join(dir, 'journey.yaml');
    await writeFile(
      flow,
      JSON.stringify({ appId: APP_ID }) +
        '\n---\n' +
        list.map((item) => '- ' + JSON.stringify(item)).join('\n') +
        '\n',
      { mode: 0o600 },
    );
    const start = Date.now();
    const task =
      platform === 'ios'
        ? spawnSync(
            path.join(process.env.HOME, '.maestro/bin/maestro'),
            [
              '--device',
              target,
              'test',
              flow,
              '--format',
              'junit',
              '--output',
              path.join(dir, 'report.xml'),
              '--debug-output',
              dir,
              '--flatten-debug-output',
              ...(visualDevice ? ['--test-output-dir', path.join(dir, 'screens')] : []),
            ],
            {
              cwd: dir,
              env: { ...env, MAESTRO_CLI_NO_ANALYTICS: '1' },
              encoding: 'utf8',
              // A phase's whole budget: long phases on a loaded host ran past shorter ones while
              // every step was still passing.
              timeout: 25 * 60_000,
            },
          )
        : spawnSync(
            process.execPath,
            [path.join(repoRoot, 'mobile/tooling/native-day-android.mjs'), target, flow, dir],
            {
              cwd: dir,
              env: { ...env, LOTO_METRO_PORT: metro.port, LOTO_FAST_SCROLL: '1' },
              encoding: 'utf8',
              // As above: a phase's whole budget on a loaded host.
              timeout: 25 * 60_000,
              maxBuffer: 24 << 20,
            },
          );
    const finish = Date.now();
    const log = path.join(dir, 'runner.log');
    await writeFile(log, `${task.stdout ?? ''}\n${task.stderr ?? ''}`, { mode: 0o600 });
    await writeFile(
      path.join(dir, 'exit.json'),
      JSON.stringify({ exit: task.status, start, finish }),
      { mode: 0o600 },
    );
    if (task.status !== 0)
      throw new Error(`Native journey failed. See the private runner log in ${dir}.`);
    const commands =
      platform === 'ios'
        ? path.join(dir, 'journey', 'commands.json')
        : path.join(dir, 'commands.json');
    const results = await readJson(commands);
    foundAssertions.push(...executedCommands(platform, list, results, start, finish));
    executedFlow.push(...list);
    await phase.after?.();
    let lifecycle;
    if (phase.restart) {
      const newPid = platform === 'android' ? adb('shell', 'pidof', APP_ID).trim() : null;
      if (platform === 'android') {
        assert.match(oldPid, /^\d+$/);
        assert.match(newPid, /^\d+$/);
        assert.notEqual(oldPid, newPid);
      }
      lifecycle = path.join(dir, 'lifecycle.json');
      await writeFile(lifecycle, JSON.stringify({ platform, oldPid, newPid, terminated: true }), {
        mode: 0o600,
      });
    }
    let layout;
    if (visualDevice) {
      const screenshots = list.flatMap((step) => step.takeScreenshot ?? []);
      if (layoutStage.screenshot) {
        assert.deepEqual(list.at(-1)?.extendedWaitUntil?.visible, { id: iosKeyboardKey });
        const output = path.join(dir, `${layoutStage.screenshot}.png`);
        // The driver captures the app layer. The simulator captures the system keyboard as well.
        command('xcrun', ['simctl', 'io', target, 'screenshot', output]);
        screenshots.push(layoutStage.screenshot);
      }
      assert.deepEqual(visualDevice.measure(), measured);
      const files = await readdir(dir, { recursive: true, withFileTypes: true });
      const captures = screenshots.map((name) => {
        const matches = files.filter((file) => file.isFile() && file.name === `${name}.png`);
        assert.equal(matches.length, 1, `Missing or duplicate native screenshot: ${name}`);
        const output = path.join(matches[0].parentPath, matches[0].name);
        const size = pngSize(output);
        assert.equal(size.width, measured.pixels);
        assert.ok(size.height > size.width);
        return path.relative(out, output);
      });
      layout = path.join(dir, 'layout.json');
      await writeFile(
        layout,
        JSON.stringify({ theme: phase.theme, settings: measured, captures }),
        { mode: 0o600 },
      );
    }
    stages.push({ flow, log, commands, lifecycle, layout, exit: task.status, start, finish });
  }
} finally {
  visualDevice?.restore();
}
const readback = await prepared.readback();
assert.deepEqual(foundAssertions.sort(), [...journey.assertions].sort());
assert.deepEqual(Object.keys(readback).sort(), [...journey.checks].sort());
verifyAccountReadback(name, journey, readback, executedFlow, platform);
const after = await runtime();
assert.deepEqual(before, after);
const artifacts = [];
for (const file of await readdir(out, { recursive: true, withFileTypes: true })) {
  if (!file.isFile() || file.name === 'result.json') continue;
  const full = path.join(file.parentPath, file.name);
  artifacts.push({ file: path.relative(out, full), digest: fileDigest(full) });
}
await writeFile(
  path.join(out, 'result.json'),
  JSON.stringify(
    {
      platform,
      name,
      before,
      after,
      readback,
      assertions: foundAssertions,
      stages: stages.map((stage) => ({
        ...stage,
        flow: path.relative(out, stage.flow),
        log: path.relative(out, stage.log),
        commands: path.relative(out, stage.commands),
        lifecycle: stage.lifecycle ? path.relative(out, stage.lifecycle) : undefined,
        layout: stage.layout ? path.relative(out, stage.layout) : undefined,
      })),
      artifacts,
    },
    null,
    2,
  ),
  { mode: 0o600 },
);
console.log(`${platform} ${name} executed and recorded. Private evidence: ${out}`);
