import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { associations } from '../src/config/app-links.ts';
import { companyDetails } from '../src/config/company.ts';

test('no platform, partial platform and malformed identifiers', () => {
  assert.deepEqual(associations({}), { apple: null, android: null });
  for (const env of [
    { LOTO_APPLE_TEAM_ID: 'A123456789' },
    { LOTO_APPLE_BUNDLE_IDS: 'com.example.app' },
    { LOTO_APPLE_TEAM_ID: 'ABC', LOTO_APPLE_BUNDLE_IDS: 'com.example.app' },
    { LOTO_APPLE_TEAM_ID: 'A123456789', LOTO_APPLE_BUNDLE_IDS: 'com.example.app,' },
    { LOTO_ANDROID_APPS: 'com.example,AB:CD' },
    { LOTO_ANDROID_APPS: 'bad-name,' + Array(32).fill('11').join(':') },
  ]) {
    assert.throws(() => associations(env), /LOTO_/);
  }
});
test('platforms bind packages to their own certificates and exact routes', () => {
  const cert = Array(32).fill('aa').join(':');
  const result = associations({
    LOTO_APPLE_TEAM_ID: 'AB12345678',
    LOTO_APPLE_BUNDLE_IDS: 'com.example.app,com.example.beta',
    LOTO_ANDROID_APPS:
      'com.example.app,' + cert + ';com.example.beta,' + cert.replaceAll('aa', 'bb'),
  });
  assert.equal(result.android.length, 2);
  assert.deepEqual(result.android[0].target.sha256_cert_fingerprints, [cert.toUpperCase()]);
  assert.deepEqual(result.apple.applinks.details[0].appIDs, [
    'AB12345678.com.example.app',
    'AB12345678.com.example.beta',
  ]);
  assert.deepEqual(result.apple.applinks.details[0].components, [
    { '/': '/invitation' },
    { '/': '/reset-password' },
  ]);
});
test('production requires every company setting', () => {
  const env = {
    LOTO_COMPANY_NAME: 'Teste',
    LOTO_COMPANY_ADDRESS: 'Rua',
    LOTO_SUPPORT_EMAIL: 'suporte@example.invalid',
    LOTO_COMPANY_CNPJ: '00.000.000/0001-00',
  };
  for (const key of Object.keys(env))
    assert.throws(() => companyDetails({ ...env, [key]: ' ' }, true), new RegExp(key));
});

test('the production launcher requires contacts on loopback and in CI', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'lotero-launcher-'));
  try {
    for (const mode of ['build', 'start']) {
      const result = spawnSync(
        process.execPath,
        [
          '--conditions=react-server',
          fileURLToPath(new URL('./run-next.mjs', import.meta.url)),
          mode,
        ],
        {
          cwd,
          encoding: 'utf8',
          timeout: 10000,
          env: {
            NODE_ENV: 'production',
            LOTO_API_BASE_URL: 'http://127.0.0.1:59999',
            ...(mode === 'start'
              ? { LOTO_CI: 'true', LOTO_WEB_ORIGIN: 'https://localhost:18443' }
              : {}),
          },
        },
      );
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /LOTO_COMPANY_NAME, LOTO_COMPANY_CNPJ, LOTO_COMPANY_ADDRESS, LOTO_SUPPORT_EMAIL/,
      );
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
