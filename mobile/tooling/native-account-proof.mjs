import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { didCommand } from './native-android-target.mjs';
import { commandSpec } from './native-command-spec.mjs';
import { nativeAppId } from './native-app.mjs';
import {
  buildInputsIdentityOf,
  canonicalOpenapiDigest,
  serverIdentityOf,
  sourceIdentityOf,
} from './report-proof-identity.mjs';
import { repoRoot } from './native-report-lib.mjs';

export const sha = (value) => createHash('sha256').update(value).digest('hex');
export const fileDigest = (file) => sha(readFileSync(file));
const contract = path.join(repoRoot, 'shared/api/openapi/server-api.openapi.json');
export function accountIdentity() {
  return {
    source: sourceIdentityOf(repoRoot),
    nativeInputs: buildInputsIdentityOf(repoRoot),
    server: serverIdentityOf(repoRoot),
    openapi: fileDigest(contract),
    canonicalOpenapi: canonicalOpenapiDigest(readFileSync(contract, 'utf8')),
    tooling: sha(
      [
        'native-account-proof.mjs',
        'native-account-run.mjs',
        'native-account-journeys.mjs',
        'native-deletion-journeys.mjs',
        'native-account-flow.mjs',
        'native-account-checklist-journeys.mjs',
        'native-account-fixture.mjs',
        'native-account-provider.mjs',
        'native-account-transport.mjs',
        'native-account-storage.mjs',
        'native-account-regression.mjs',
        'native-account-layout.mjs',
        'native-shell-stack.mjs',
        'native-stack.mjs',
        'native-fault-proxy.mjs',
        'native-day-android.mjs',
        'native-android-target.mjs',
        'native-command-spec.mjs',
        'native-ui.mjs',
        'native-ime.mjs',
        'native-report-lib.mjs',
        'report-proof-identity.mjs',
        'native-app.mjs',
        'native-environment.mjs',
        'check-account-proof.mjs',
        'native-account-readback.mjs',
        'native-contract-journeys.mjs',
        'native-release-proof.mjs',
      ]
        .map((file) => fileDigest(path.join(repoRoot, 'mobile/tooling', file)))
        .join(''),
    ),
    fixture: sha(
      ['FixtureHost.cs', 'FixtureGoogleVerifier.cs']
        .map((file) => fileDigest(path.join(repoRoot, 'server/tests/NativeFixtureHost', file)))
        .join(''),
    ),
  };
}

const definitions = {
  extendedWaitUntil: 'assertConditionCommand',
  tapOn: 'tapOnElement',
  inputText: 'inputTextCommand',
  eraseText: 'eraseTextCommand',
  hideKeyboard: 'hideKeyboardCommand',
  openLink: 'openLinkCommand',
  swipe: 'swipeCommand',
  pressKey: 'pressKeyCommand',
  launchApp: 'launchAppCommand',
  stopApp: 'stopAppCommand',
  takeScreenshot: 'takeScreenshotCommand',
  assertNotVisible: 'assertConditionCommand',
  scrollUntilVisible: 'scrollUntilVisible',
};
function iosMatches(command, definition) {
  const [kind] = Object.keys(command);
  const name = definitions[kind];
  if (!name || !definition?.[name]) return false;
  const expected = command[kind];
  const actual = definition[name];
  if ((expected?.label ?? null) !== (actual.label ?? null)) return false;
  if (kind === 'inputText') return expected === actual.text;
  if (kind === 'eraseText') return expected === actual.charactersToErase;
  if (kind === 'openLink') return expected.link === actual.link;
  if (kind === 'hideKeyboard') return true;
  if (kind === 'pressKey') return expected.toUpperCase() === actual.code;
  if (kind === 'launchApp')
    return expected.stopApp === actual.stopApp && actual.appId === nativeAppId({});
  if (kind === 'stopApp') return actual.appId === nativeAppId({});
  if (kind === 'takeScreenshot') return expected === actual.path;
  if (kind === 'swipe')
    return (
      expected.start === actual.startRelative &&
      expected.end === actual.endRelative &&
      expected.duration === actual.duration
    );
  if (kind === 'scrollUntilVisible')
    return (
      (!!expected.element.id || !!expected.element.text) &&
      actual.selector?.idRegex === expected.element.id &&
      actual.selector?.textRegex === expected.element.text &&
      actual.direction === expected.direction &&
      actual.timeout === String(expected.timeout) &&
      actual.visibilityPercentage === (expected.visibilityPercentage ?? 100) &&
      actual.centerElement === (expected.centerElement ?? false)
    );
  const selector =
    kind === 'tapOn' ? expected : kind === 'assertNotVisible' ? expected : expected.visible;
  const applied =
    kind === 'tapOn'
      ? actual.selector
      : actual.condition?.[kind === 'assertNotVisible' ? 'notVisible' : 'visible'];
  return (
    (!!selector?.text || !!selector?.id) &&
    applied?.textRegex === selector.text &&
    applied?.idRegex === selector.id &&
    (applied?.index ?? null) === (selector.index === undefined ? null : String(selector.index)) &&
    (kind !== 'tapOn' || !!actual.optional === !!selector.optional)
  );
}
function androidMatches(command, raw) {
  const [kind] = Object.keys(command);
  return (
    raw.command === kind &&
    raw.spec === commandSpec(command) &&
    (command[kind]?.label ?? null) === (raw.label ?? null) &&
    didCommand(command, raw)
  );
}

export function executedCommands(platform, commands, raw, start, finish) {
  const results =
    platform === 'ios'
      ? raw.filter(
          (item) =>
            !['defineVariablesCommand', 'applyConfigurationCommand'].some(
              (name) => name in item.command,
            ),
        )
      : raw;
  assert.equal(results.length, commands.length, 'Runner command count differs from flow');
  const assertions = [];
  let previous = -1;
  for (const [index, command] of commands.entries()) {
    const result = results[index];
    const metadata = platform === 'ios' ? result.metadata : result;
    const sequence = metadata.sequenceNumber ?? metadata.seq;
    const time =
      typeof metadata.timestamp === 'number'
        ? metadata.timestamp
        : Date.parse(metadata.timestamp ?? metadata.at);
    assert.ok(
      sequence > previous && time >= start - 1000 && time <= finish + 1000,
      'Command order or execution time is invalid',
    );
    previous = sequence;
    const optionalPlatformPrompt =
      command.tapOn?.optional === true &&
      metadata.status === 'WARNED' &&
      ((platform === 'ios' && ['Not Now', 'Open'].includes(command.tapOn.text)) ||
        command.tapOn.text === 'Sair e manter os dados' ||
        /^\.\*:\d{4,5}\.\*$/.test(command.tapOn.text ?? ''));
    assert.ok(
      metadata.status === 'COMPLETED' || optionalPlatformPrompt,
      'Required runner command did not complete',
    );
    assert.ok(
      platform === 'ios'
        ? iosMatches(command, result.command) && iosMatches(command, metadata.evaluatedCommand)
        : androidMatches(command, result),
      `Runner action or selector differs at step ${index + 1}`,
    );
    const argument = Object.values(command)[0];
    if (argument?.label) assertions.push(argument.label);
  }
  return assertions;
}
