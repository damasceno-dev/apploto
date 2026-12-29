// N08: a configured release build (the staging profile, with synthetic identifiers, link host and an
// HTTPS API that is never reached), installed under an owned disposable identifier
// (LOTO_NATIVE_APP_ID=com.example.lotero.nativeproof.<name>). It must come from the final source
// (its stamped source and native-input digests equal the checkout's), start from its embedded bundle
// (no Metro, no development client) and show exactly the installed version, build number and
// environment. A release profile without its configuration does not build at all
// (release-config.test.mjs). Evidence goes to <private root>/<platform>/N08-release-build and is
// verified by check-account-proof.mjs.
//   node native-release-proof.mjs ios|android <private evidence root>
// with LOTO_NATIVE_APP_ID and LOTO_IOS_DEVICE or LOTO_ANDROID_SERIAL.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { nativeAppId } from './native-app.mjs';
import { nativeEnvironment } from './native-environment.mjs';
import { accountIdentity, fileDigest } from './native-account-proof.mjs';
import { repoRoot } from './native-report-lib.mjs';
import { N08_EXPECTED } from './native-contract-journeys.mjs';

const [platform, root] = process.argv.slice(2);
const appId = nativeAppId();
const target = platform === 'ios' ? process.env.LOTO_IOS_DEVICE : process.env.LOTO_ANDROID_SERIAL;
assert.ok(['ios', 'android'].includes(platform) && target, 'Use ios|android <root> with a device.');
assert.notEqual(appId, 'com.example.lotero.development', 'Use an owned nativeproof identifier.');
assert.ok(path.isAbsolute(root ?? '') && path.relative(repoRoot, root).startsWith('..'));
assert.equal(statSync(root).mode & 0o077, 0, 'Evidence root must be private');
const env = nativeEnvironment();
const run = (program, args, options = {}) => {
  const result = spawnSync(program, args, { env, encoding: 'utf8', timeout: 600000, ...options });
  if (result.status !== 0) throw new Error(`${program} failed: ${result.stderr?.slice(0, 400)}`);
  return result.stdout.trim();
};
const adbPath = path.join(env.ANDROID_HOME ?? '', 'platform-tools/adb');
const adb = (...args) => run(adbPath, ['-s', target, ...args]);
const out = path.join(root, platform, 'N08-release-build');
mkdirSync(out, { recursive: true, mode: 0o700 });
assert.equal(readdirSync(out).length, 0, 'Use a fresh evidence directory.');

/** The installed binary: its digest, its embedded JS bundle, and that it is not debuggable. */
function installed() {
  if (platform === 'ios') {
    const app = run('xcrun', ['simctl', 'get_app_container', target, appId, 'app']);
    const info = path.join(app, 'Info.plist');
    const executable = run('plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', info]);
    const bundle = path.join(app, 'main.jsbundle');
    assert.ok(statSync(bundle).size > 0, 'The release app must embed its JavaScript bundle.');
    const plist = (key) => run('plutil', ['-extract', key, 'raw', '-o', '-', info]);
    const files = readdirSync(app, { recursive: true }).map(String);
    return {
      binary: fileDigest(path.join(app, executable)),
      bundle: fileDigest(bundle),
      // iOS has no debuggable flag to read: what is read is that no development client is inside.
      developmentClient: files.some((f) => /EXDevLauncher|expo-dev-launcher|EXDevMenu/i.test(f)),
      version: plist('CFBundleShortVersionString'),
      buildNumber: plist('CFBundleVersion'),
      nativeInputs: plist('LoteroBuildInputs'),
      source: plist('LoteroProofSource'),
    };
  }
  const apk = /package:(\S+base\.apk)/.exec(adb('shell', 'pm', 'path', appId))?.[1];
  assert.ok(apk, 'Release APK missing');
  const scratch = mkdtempSync(path.join(tmpdir(), 'loto-n08-'));
  try {
    const local = path.join(scratch, 'base.apk');
    adb('pull', apk, local);
    const tools = path.join(env.ANDROID_HOME, 'build-tools');
    const version = readdirSync(tools)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .at(-1);
    const aapt = path.join(tools, version, 'aapt2');
    const badging = run(aapt, ['dump', 'badging', local]);
    const tree = run(aapt, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', local]);
    const meta = (name) => {
      const at = tree.indexOf(`"${name}"`);
      return at < 0 ? null : (/android:value\([^)]*\)="([^"]+)"/.exec(tree.slice(at))?.[1] ?? null);
    };
    const listing = run('unzip', ['-l', local]);
    assert.ok(/assets\/index\.android\.bundle/.test(listing), 'Embedded bundle missing');
    run('unzip', ['-o', local, 'assets/index.android.bundle', '-d', scratch]);
    return {
      binary: fileDigest(local),
      bundle: fileDigest(path.join(scratch, 'assets/index.android.bundle')),
      debuggable: /application-debuggable/.test(badging),
      developmentClient: /expo\.modules\.devlauncher|expo-dev-launcher/i.test(listing),
      version: /versionName='([^']+)'/.exec(badging)?.[1] ?? null,
      buildNumber: /versionCode='([^']+)'/.exec(badging)?.[1] ?? null,
      nativeInputs: meta('lotero.build.inputs'),
      source: meta('lotero.proof.source'),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const build = installed();
const identity = accountIdentity();
if (platform === 'android')
  assert.equal(build.debuggable, false, 'A release build is not debuggable.');
assert.equal(build.developmentClient, false, 'A release build carries no development client.');
assert.equal(build.source, identity.source, 'The release build is not from the current source.');
assert.equal(build.nativeInputs, identity.nativeInputs, 'Built from other native inputs.');
assert.equal(build.version, N08_EXPECTED.build.LOTO_APP_VERSION, 'Installed version differs.');
assert.equal(build.buildNumber, N08_EXPECTED.build.LOTO_BUILD_NUMBER, 'Installed build differs.');
// What the screen must show: the installed binary's own version and build, and the staging label.
const label = `Versão ${build.version} (${build.buildNumber}) · ${N08_EXPECTED.environment}`;
// Android's runner opens a development project on launch: the release app is started from its
// launcher here instead, and the flow only reads the screen.
if (platform === 'android') {
  adb('shell', 'am', 'force-stop', appId);
  // `monkey` exits non-zero even when it starts the app: start the resolved launcher activity.
  const launcher = adb(
    'shell',
    'cmd',
    'package',
    'resolve-activity',
    '--brief',
    '-c',
    'android.intent.category.LAUNCHER',
    appId,
  )
    .trim()
    .split('\n')
    .pop();
  adb('shell', 'am', 'start', '-n', launcher);
}
const flow = [
  ...(platform === 'ios' ? [{ launchApp: { appId, stopApp: true } }] : []),
  {
    extendedWaitUntil: {
      visible: { id: 'login-email' },
      timeout: 60000,
      label: 'starts-configured',
    },
  },
  {
    scrollUntilVisible: { element: { id: 'app-version' }, direction: 'DOWN', timeout: 30000 },
  },
  {
    extendedWaitUntil: {
      visible: { id: 'app-version', text: label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') },
      timeout: 10000,
      label: 'shows-installed-version',
    },
  },
  { takeScreenshot: 'release-start' },
];
const flowFile = path.join(out, 'release.yaml');
writeFileSync(
  flowFile,
  JSON.stringify({ appId }) +
    '\n---\n' +
    flow.map((step) => '- ' + JSON.stringify(step)).join('\n') +
    '\n',
  { mode: 0o600 },
);
const start = Date.now();
const task =
  platform === 'ios'
    ? spawnSync(
        path.join(process.env.HOME, '.maestro/bin/maestro'),
        ['--device', target, 'test', flowFile, '--test-output-dir', path.join(out, 'screens')],
        { cwd: out, env, encoding: 'utf8', timeout: 600000 },
      )
    : spawnSync(
        process.execPath,
        [path.join(repoRoot, 'mobile/tooling/native-day-android.mjs'), target, flowFile, out],
        {
          cwd: out,
          env: { ...env, LOTO_NATIVE_APP_ID: appId },
          encoding: 'utf8',
          timeout: 600000,
        },
      );
const log = path.join(out, 'runner.log');
writeFileSync(log, `${task.stdout ?? ''}\n${task.stderr ?? ''}`, { mode: 0o600 });
if (task.status !== 0) throw new Error(`Release journey failed; see ${log}.`);
// The iOS driver keeps writing its log for a moment after Maestro exits: hash the evidence only
// once no file has changed size for five seconds (at most one minute).
const sizes = () =>
  readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map(
      (file) =>
        `${path.join(file.parentPath, file.name)}:${statSync(path.join(file.parentPath, file.name)).size}`,
    )
    .join('|');
for (let waited = 0, last = sizes(); waited < 60; waited += 5) {
  spawnSync('sleep', ['5']);
  const now = sizes();
  if (now === last) break;
  last = now;
}
const artifacts = [];
for (const file of readdirSync(out, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const full = path.join(file.parentPath, file.name);
  artifacts.push({ file: path.relative(out, full), digest: fileDigest(full) });
}
writeFileSync(
  path.join(out, 'result.json'),
  JSON.stringify(
    {
      platform,
      name: 'N08-release-build',
      appId,
      build,
      identity: {
        source: identity.source,
        nativeInputs: identity.nativeInputs,
        tooling: identity.tooling,
      },
      label,
      flow: path.relative(out, flowFile),
      log: path.relative(out, log),
      start,
      finish: Date.now(),
      assertions: ['starts-configured', 'shows-installed-version'],
      artifacts,
    },
    null,
    2,
  ),
  { mode: 0o600 },
);
console.log(`${platform} N08-release-build recorded in ${out}`);
