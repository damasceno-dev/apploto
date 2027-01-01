import assert from 'node:assert/strict';
import { verifyAccountReadback } from './native-account-readback.mjs';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { accountIdentity, executedCommands, fileDigest } from './native-account-proof.mjs';
import { accountMatrix, journeys } from './native-account-journeys.mjs';
import { contractMatrix, N08_EXPECTED } from './native-contract-journeys.mjs';
import {
  iosKeyboardKey,
  layoutStages,
  pngSize,
  stageSetting,
  verifyLayoutSettings,
} from './native-account-layout.mjs';
import { repoRoot } from './native-report-lib.mjs';

function privateChild(directory, file) {
  assert.equal(typeof file, 'string');
  assert.ok(!path.isAbsolute(file) && !file.split(path.sep).includes('..'), 'Unsafe artifact path');
  const target = realpathSync(path.join(directory, file));
  assert.ok(target.startsWith(directory + path.sep));
  return target;
}
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const digest = /^[a-f0-9]{64}$/;

function verify(directory, platform, name, identity) {
  const expected = journeys[name];
  const record = json(privateChild(directory, 'result.json'));
  assert.equal(record.platform, platform);
  assert.equal(record.name, name);
  assert.deepEqual(record.before, record.after);
  for (const [field, value] of Object.entries(identity))
    assert.equal(record.before[field], value, `Stale ${field}`);
  const runtime = record.before;
  assert.equal(runtime.servedContract, identity.canonicalOpenapi);
  assert.equal(runtime.build.inputs, identity.nativeInputs);
  for (const value of [runtime.bundle, runtime.serverBuild, runtime.build.binary])
    assert.match(value, digest);
  assert.ok(runtime.device);
  assert.equal(runtime.providerMode, expected.providerMode ?? 'native-unconfigured');
  if (expected.transport)
    assert.equal(runtime.proxy, fileDigest(new URL('./native-fault-proxy.mjs', import.meta.url)));
  const files = new Set();
  for (const { file, digest: recorded } of record.artifacts) {
    assert.ok(!files.has(file), 'Duplicate artifact');
    files.add(file);
    assert.equal(fileDigest(privateChild(directory, file)), recorded, 'Artifact digest mismatch');
  }
  assert.ok(record.stages.length && record.stages.every((stage) => stage.exit === 0));
  const assertions = [];
  const commands = [];
  const restoredStages = [];
  const layouts = expected.layoutThemes
    ? layoutStages(platform, expected.layoutThemes, expected.layoutKeyboard !== false)
    : [];
  const layoutThemes = [];
  for (const [index, stage] of record.stages.entries()) {
    for (const file of [stage.flow, stage.log, stage.commands]) assert.ok(files.has(file));
    const savedExit = path.join(path.dirname(stage.flow), 'exit.json');
    assert.ok(files.has(savedExit));
    assert.deepEqual(json(privateChild(directory, savedExit)), {
      exit: stage.exit,
      start: stage.start,
      finish: stage.finish,
    });
    const flow = readFileSync(privateChild(directory, stage.flow), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .map((line) => JSON.parse(line.slice(2)));
    const raw = json(privateChild(directory, stage.commands));
    if (stage.layout) {
      assert.ok(expected.layoutThemes && files.has(stage.layout));
      const planned = layouts[index];
      const layout = json(privateChild(directory, stage.layout));
      verifyLayoutSettings(platform, planned.theme, layout.settings);
      assert.equal(stageSetting(layout.theme).theme, layout.settings.theme);
      layoutThemes.push(layout.theme);
      const screenshots = flow.flatMap((step) =>
        step.takeScreenshot ? [`${step.takeScreenshot}.png`] : [],
      );
      if (planned.screenshot) {
        assert.deepEqual(flow.at(-1)?.extendedWaitUntil?.visible, { id: iosKeyboardKey });
        const screenshot = `${planned.screenshot}.png`;
        assert.ok(layout.captures.includes(path.join(path.dirname(stage.flow), screenshot)));
        screenshots.push(screenshot);
      }
      assert.deepEqual(
        layout.captures.map((file) => path.basename(file)),
        screenshots,
      );
      assert.ok(layout.captures.length);
      for (const file of layout.captures) {
        assert.ok(files.has(file) && file.startsWith(path.dirname(stage.flow) + path.sep));
        const size = pngSize(privateChild(directory, file));
        assert.equal(size.width, layout.settings.pixels);
        assert.ok(size.height > size.width);
      }
    }
    if (stage.lifecycle) {
      assert.ok(files.has(stage.lifecycle));
      const restart = json(privateChild(directory, stage.lifecycle));
      assert.equal(restart.platform, platform);
      assert.equal(restart.terminated, true);
      if (platform === 'android') {
        assert.match(restart.oldPid, /^\d+$/);
        assert.match(restart.newPid, /^\d+$/);
        assert.notEqual(restart.oldPid, restart.newPid);
        assert.equal(flow[0]?.launchApp?.stopApp, true);
      }
      restoredStages.push(index + 1);
    }
    commands.push(...flow);
    const log = readFileSync(privateChild(directory, stage.log), 'utf8');
    assert.match(log, platform === 'ios' ? /1\/1 Flow Passed/ : /\] PASS/);
    assertions.push(...executedCommands(platform, flow, raw, stage.start, stage.finish));
  }
  assert.deepEqual(assertions.sort(), [...expected.assertions].sort());
  assert.deepEqual(restoredStages, expected.restartStages ?? []);
  assert.deepEqual(
    layoutThemes,
    layouts.map(({ theme }) => theme),
  );
  assert.deepEqual(record.assertions, assertions);
  assert.deepEqual(Object.keys(record.readback).sort(), [...expected.checks].sort());
  assert.ok(
    Object.values(record.readback).every((readback) => readback && Object.keys(readback).length),
  );
  verifyAccountReadback(name, expected, record.readback, commands, platform);
}

/**
 * N08: a configured release build (staging profile) from the current source and native inputs,
 * started from its embedded bundle with no development client, showing exactly its installed
 * version, build number and environment.
 */
function verifyRelease(directory, platform, identity) {
  const record = json(privateChild(directory, 'result.json'));
  assert.equal(record.platform, platform);
  assert.equal(record.name, 'N08-release-build');
  assert.match(record.appId, /^com\.example\.lotero\.nativeproof\.[a-z][a-z0-9]*$/);
  for (const field of ['source', 'nativeInputs', 'tooling'])
    assert.equal(record.identity?.[field], identity[field], `Stale ${field}`);
  assert.equal(record.build.source, identity.source, 'Stale source in the binary');
  assert.equal(
    record.build.nativeInputs,
    identity.nativeInputs,
    'Stale native inputs in the binary',
  );
  assert.equal(record.build.developmentClient, false);
  if (platform === 'android') assert.equal(record.build.debuggable, false);
  assert.equal(record.build.version, N08_EXPECTED.build.LOTO_APP_VERSION);
  assert.equal(record.build.buildNumber, N08_EXPECTED.build.LOTO_BUILD_NUMBER);
  assert.equal(
    record.label,
    `Versão ${record.build.version} (${record.build.buildNumber}) · ${N08_EXPECTED.environment}`,
  );
  for (const value of [record.build.binary, record.build.bundle]) assert.match(value, digest);
  assert.deepEqual(record.assertions, ['starts-configured', 'shows-installed-version']);
  const files = new Set();
  for (const { file, digest: recorded } of record.artifacts) {
    files.add(file);
    assert.equal(fileDigest(privateChild(directory, file)), recorded, 'Artifact digest mismatch');
  }
  for (const file of [record.flow, record.log]) assert.ok(files.has(file));
  const log = readFileSync(privateChild(directory, record.log), 'utf8');
  // A single-flow iOS run lists each step; Android's runner ends with PASS.
  if (platform === 'ios')
    for (const step of [
      'starts-configured',
      'shows-installed-version',
      'Take screenshot release-start',
    ])
      assert.match(log, new RegExp(`${step}\\.\\.\\. COMPLETED`));
  else assert.match(log, /\] PASS/);
  assert.ok([...files].some((file) => file.endsWith('release-start.png')));
}

const [root, mode] = process.argv.slice(2);
assert.ok(
  path.isAbsolute(root ?? '') &&
    !realpathSync(root).startsWith(repoRoot) &&
    !(statSync(root).mode & 0o077),
  'Use an absolute private evidence directory outside the repository.',
);
const identity = accountIdentity();
let verified = 0;
let rejected = 0;
const verifiedCases = new Map(['ios', 'android'].map((platform) => [platform, new Set()]));
const acceptance = {
  A01: ['A01-profile-identity', 'A01-profile-branch', 'A01-profile-storage'],
  A02: ['A02-known', 'A02-unknown', 'A02-readonly', 'A02-resend-faults'],
  A03: ['A03-reset', 'A03-invalid-and-expired', 'A03-used-and-wrong-purpose', 'A03-storage'],
  A04: ['A04-change', 'A04-validation', 'A04-lost-response', 'A04-passwordless'],
  A05: ['A05-register'],
  A06: ['A06-existing', 'A06-mismatch', 'A06-branch-change'],
  A07: ['A07-unusable', 'A07-decline', 'A07-lost-writes'],
  A08: ['A08-new-link', 'A08-cold-warm', 'A08-reopen', 'A08-untrusted', 'A08-native-back'],
  A09: ['A09-not-configured', 'A09-cancel-unavailable', 'A09-expired'],
  A10: ['A10-invite-google', 'A10-existing-google', 'A10-invalid-claims'],
  A11: ['A11-password-proof', 'A11-cancel-reissue'],
  A12: ['A12-guided-new'],
  A13: ['A13-unlinked-existing', 'A13-role-and-partial', 'A13-reentry', 'A13-guided-self-link'],
  A14: ['A14-offboard-all', 'A14-history'],
  A15: ['A15-refusals', 'A15-keep-or-no-login'],
  A16: ['A16-invite-union', 'A16-blocked-and-still-usable', 'A16-read-error'],
  A17: ['A17-own-request', 'A17-stale-authority'],
  A18: ['A18-setup-status', 'A18-open-return', 'A18-independent-failure'],
  A19: ['A19-renewal', 'A19-authority-change'],
  A20: [
    'A20-team-fault',
    'A20-profile-fault',
    'A20-invite-fault',
    'A20-password-fault',
    'A20-create-not-delivered',
  ],
  A21: ['A21-native-navigation', 'A21-financial-retention'],
  A22: ['A22-native-layout', 'A22-report-day-scope-regression'],
};
/** The v70 contract journeys: `--contracts` requires every one of them on both systems. */
const contracts = {
  N01: ['N01-deactivated-product'],
  N02: ['N02-cancel-invitation'],
  N03: ['N03-twin-branches'],
  N04: ['N04-coded-refusals'],
  N05: ['N05-past-shift'],
  N06: ['N06-lost-creates'],
  N07: ['N07-visual-defects'],
  N08: ['N08-release-build'],
};
for (const platform of ['ios', 'android']) {
  const directory = path.join(root, platform);
  let files;
  try {
    files = readdirSync(directory);
  } catch {
    continue;
  }
  for (const name of files) {
    try {
      if (name === 'N08-release-build')
        verifyRelease(realpathSync(path.join(directory, name)), platform, identity);
      else {
        assert.ok(journeys[name], 'Unknown journey');
        verify(realpathSync(path.join(directory, name)), platform, name, identity);
      }
      console.log(`Verified ${platform} ${name}`);
      verifiedCases.get(platform).add(name);
      verified++;
    } catch (error) {
      console.log(`Rejected ${platform} ${name} — ${error.message.split('\n')[0]}`);
      rejected++;
    }
  }
}
console.log(`${verified} recorded subjourneys verified; ${rejected} rejected.`);
if (mode === '--deletion') {
  const required = [
    'D01-password',
    'D02-google',
    'D03-admin',
    'D03-support',
    'D03-platform',
    'D03-custody',
    'D03-handover',
    'D04-after',
    'D04-before',
    'D05-draft',
    'D05-pending',
    'D06-configured',
    'D06-absent',
    'D07-transaction',
    'D07-close',
    'D07-admin',
    'D07-refusal',
    'D07-role-transaction',
    'D07-role',
    'D07-renewal-failed',
    'A01-profile-identity',
    'A01-profile-branch',
    'A05-register',
    'A06-existing',
    'A19-renewal',
  ];
  for (const [platform, passed] of verifiedCases) {
    const missing = required.filter((name) => !passed.has(name));
    if (missing.length) {
      console.log(platform + ' incomplete: ' + missing.join(', '));
      process.exitCode = 1;
    }
  }
} else if (mode === '--contracts') {
  const required = Object.values(contracts).flat();
  const missingJourneys = required.filter(
    (name) => !journeys[name] && name !== 'N08-release-build',
  );
  console.log(
    `${required.length - missingJourneys.length}/${required.length} contract journey definitions are available.`,
  );
  if (missingJourneys.length) {
    console.log(`Missing definitions: ${missingJourneys.join(', ')}`);
    process.exitCode = 1;
  }
  for (const [platform, passed] of verifiedCases) {
    const missing = contractMatrix.filter((area) =>
      contracts[area].some((caseName) => !passed.has(caseName)),
    );
    if (missing.length) {
      console.log(`${platform} incomplete: ${missing.join(', ')}`);
      process.exitCode = 1;
    }
  }
} else if (mode !== '--recorded-only') {
  const required = Object.values(acceptance).flat();
  const missingJourneys = required.filter((name) => !journeys[name]);
  console.log(
    `${required.length - missingJourneys.length}/${required.length} required journey definitions are available.`,
  );
  if (missingJourneys.length) console.log(`Missing definitions: ${missingJourneys.join(', ')}`);
  for (const [platform, passed] of verifiedCases) {
    const missing = accountMatrix.filter((area) =>
      acceptance[area].some((caseName) => !passed.has(caseName)),
    );
    if (missing.length) {
      console.log(`${platform} incomplete: ${missing.join(', ')}`);
      process.exitCode = 1;
    }
  }
}
if (rejected || !verified) process.exitCode = 1;
