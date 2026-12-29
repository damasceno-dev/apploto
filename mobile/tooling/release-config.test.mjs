import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mobile = fileURLToPath(new URL('../', import.meta.url));

/** Evaluates app.config.ts in a child with only the given variables (no inherited profile). */
function config(variables) {
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "const c = (await import('./app.config.ts')).default; console.log(JSON.stringify(c));",
    ],
    {
      cwd: mobile,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...variables },
    },
  );
  return child.status === 0
    ? { ok: true, config: JSON.parse(child.stdout.trim().split('\n').at(-1)) }
    : { ok: false, error: child.stderr };
}

test('development keeps the development identifier and no update channel', () => {
  const result = config({});
  assert.ok(result.ok, result.error);
  assert.equal(result.config.ios.bundleIdentifier, 'com.example.lotero.development');
  assert.equal(result.config.android.package, 'com.example.lotero.development');
  assert.equal(result.config.extra.appEnv, 'development');
  assert.deepEqual(result.config.updates, { enabled: false });
  assert.deepEqual(result.config.runtimeVersion, { policy: 'fingerprint' });
});

test('a release profile without its configuration fails and names what is missing', () => {
  for (const profile of ['staging', 'production']) {
    const result = config({ LOTO_APP_ENV: profile });
    assert.equal(result.ok, false);
    for (const name of ['LOTO_APP_ID', 'EXPO_PUBLIC_ACCOUNT_LINK_HOST', 'EXPO_PUBLIC_API_BASE_URL'])
      assert.match(result.error, new RegExp(name));
  }
  const placeholder = config({
    LOTO_APP_ENV: 'production',
    LOTO_APP_ID: 'com.example.lotero.development',
    EXPO_PUBLIC_ACCOUNT_LINK_HOST: 'app.lotero.com.br',
    EXPO_PUBLIC_API_BASE_URL: 'https://api.lotero.com.br',
  });
  assert.equal(placeholder.ok, false);
  const plainHttp = config({
    LOTO_APP_ENV: 'production',
    LOTO_APP_ID: 'br.com.lotero.app',
    EXPO_PUBLIC_ACCOUNT_LINK_HOST: 'app.lotero.com.br',
    EXPO_PUBLIC_API_BASE_URL: 'http://api.lotero.com.br',
  });
  assert.equal(plainHttp.ok, false);
  assert.match(plainHttp.error, /EXPO_PUBLIC_API_BASE_URL/);
});

test('build and app apply one API rule: credentials, query or fragment fail the build', () => {
  for (const api of [
    'https://user:secret@api.lotero.com.br',
    'https://api.lotero.com.br/?x=1',
    'https://api.lotero.com.br/#x',
    'ftp://api.lotero.com.br',
  ]) {
    const result = config({
      LOTO_APP_ENV: 'production',
      LOTO_APP_ID: 'br.com.lotero.app',
      LOTO_APP_VERSION: '1.0.0',
      EXPO_PUBLIC_ACCOUNT_LINK_HOST: 'app.lotero.com.br',
      EXPO_PUBLIC_API_BASE_URL: api,
    });
    assert.equal(result.ok, false, api);
    assert.match(result.error, /EXPO_PUBLIC_API_BASE_URL/);
  }
});

test('staging and production cannot share an identity', () => {
  const production = {
    LOTO_APP_ID: 'br.com.lotero.app',
    LOTO_APP_VERSION: '1.0.0',
    EXPO_PUBLIC_ACCOUNT_LINK_HOST: 'app.lotero.com.br',
    EXPO_PUBLIC_API_BASE_URL: 'https://api.lotero.com.br',
  };
  const staging = {
    LOTO_APP_ID: 'br.com.lotero.app.staging',
    LOTO_APP_VERSION: '1.0.0',
    EXPO_PUBLIC_ACCOUNT_LINK_HOST: 'staging.lotero.com.br',
    EXPO_PUBLIC_API_BASE_URL: 'https://api-staging.lotero.com.br',
  };
  assert.ok(config({ LOTO_APP_ENV: 'production', ...production }).ok);
  assert.ok(config({ LOTO_APP_ENV: 'staging', ...staging }).ok);
  // Either profile given the other's settings, or a mix, is refused and names each overlap.
  const swapped = config({ LOTO_APP_ENV: 'staging', ...production });
  assert.equal(swapped.ok, false);
  for (const name of ['LOTO_APP_ID', 'EXPO_PUBLIC_ACCOUNT_LINK_HOST', 'EXPO_PUBLIC_API_BASE_URL'])
    assert.match(swapped.error, new RegExp(`${name} de staging`));
  const reversed = config({ LOTO_APP_ENV: 'production', ...staging });
  assert.equal(reversed.ok, false);
  for (const name of ['LOTO_APP_ID', 'EXPO_PUBLIC_ACCOUNT_LINK_HOST', 'EXPO_PUBLIC_API_BASE_URL'])
    assert.match(reversed.error, new RegExp(`${name} de produção`));
  assert.equal(
    config({ LOTO_APP_ENV: 'production', ...production, LOTO_APP_ID: 'br.com.lotero.app.dev' }).ok,
    false,
  );
});

test('a complete release profile takes identifiers, link host and update channel from configuration', () => {
  const result = config({
    LOTO_APP_ENV: 'staging',
    LOTO_APP_ID: 'br.com.lotero.app.staging',
    LOTO_APP_VERSION: '1.2.0',
    LOTO_BUILD_NUMBER: '34',
    EXPO_PUBLIC_ACCOUNT_LINK_HOST: 'staging.lotero.com.br',
    EXPO_PUBLIC_API_BASE_URL: 'https://api-staging.lotero.com.br',
    LOTO_UPDATES_URL: 'https://u.expo.dev/00000000-0000-0000-0000-000000000000',
  });
  assert.ok(result.ok, result.error);
  assert.equal(result.config.ios.bundleIdentifier, 'br.com.lotero.app.staging');
  assert.equal(result.config.android.package, 'br.com.lotero.app.staging');
  assert.equal(result.config.ios.buildNumber, '34');
  assert.equal(result.config.android.versionCode, 34);
  assert.equal(result.config.version, '1.2.0');
  assert.deepEqual(result.config.ios.associatedDomains, ['applinks:staging.lotero.com.br']);
  assert.equal(result.config.updates.enabled, true);
  assert.equal(result.config.updates.requestHeaders['expo-channel-name'], 'staging');
  assert.equal(result.config.extra.appEnv, 'staging');
});

test('the contract verifier fails while any N journey is missing', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'loto-contract-proof-'));
  try {
    const result = spawnSync(
      process.execPath,
      [path.join(mobile, 'tooling/check-account-proof.mjs'), root, '--contracts'],
      { encoding: 'utf8' },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /8\/8 contract journey definitions are available/);
    assert.match(result.stdout, /ios incomplete: N01, N02, N03, N04, N05, N06, N07, N08/);
    assert.match(result.stdout, /android incomplete: N01, N02, N03, N04, N05, N06, N07, N08/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
