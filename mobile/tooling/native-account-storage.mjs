import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { nativeAppId } from './native-app.mjs';
import { nativeEnvironment } from './native-environment.mjs';

export async function scanOrdinaryAccountStorage(platform, passwords, capabilities = []) {
  const env = nativeEnvironment();
  const device = platform === 'ios' ? env.LOTO_IOS_DEVICE : env.LOTO_ANDROID_SERIAL;
  const app = nativeAppId({});
  const run = (program, arguments_) =>
    execFileSync(program, arguments_, { env, maxBuffer: 32 << 20, timeout: 60000 });
  const files = new Map();
  if (platform === 'ios') {
    assert.match(device, /^[0-9a-f-]{36}$/i);
    const root = run('xcrun', ['simctl', 'get_app_container', device, app, 'data'])
      .toString()
      .trim();
    for (const parent of ['Documents', 'Library/Application Support', 'Library/Preferences']) {
      const directory = path.join(root, parent);
      const entries = await readdir(directory, { withFileTypes: true, recursive: true }).catch(
        (error) => {
          if (error.code !== 'ENOENT') throw error;
          return [];
        },
      );
      for (const entry of entries) {
        const filename = path.join(entry.parentPath, entry.name);
        const relative = path.relative(root, filename);
        if (entry.isFile() && (/AsyncStorage/i.test(relative) || entry.name.endsWith('.plist')))
          files.set(relative, await readFile(filename));
      }
    }
  } else {
    assert.equal(platform, 'android');
    assert.match(device, /^emulator-\d+$/);
    const adb = path.join(env.ANDROID_HOME, 'platform-tools/adb');
    const roots = ['databases', 'shared_prefs', 'files'];
    for (const directory of roots) {
      // app-private directory names are fixed and a missing directory is an empty sample.
      const found = run(adb, [
        '-s',
        device,
        'shell',
        'run-as',
        app,
        'find',
        directory,
        '-type',
        'f',
        '2>/dev/null',
        '||',
        'true',
      ]);
      for (const file of found.toString().trim().split('\n')) {
        if (
          !/^(?:databases|shared_prefs|files)\/[A-Za-z0-9_./-]+$/.test(file) ||
          file.split('/').includes('..')
        )
          continue;
        if (/RKStorage|AsyncStorage|^shared_prefs\//i.test(file))
          files.set(file, run(adb, ['-s', device, 'exec-out', 'run-as', app, 'cat', file]));
      }
    }
  }
  assert.ok(files.size, 'No ordinary app storage was sampled.');
  const matches = (secrets) =>
    secrets.filter((value) => [...files.values()].some((data) => data.includes(value, 'utf8')))
      .length;
  const facts = {
    files: [...files.keys()].sort(),
    passwordsSampled: passwords.length,
    capabilitiesSampled: capabilities.length,
    passwordMatches: matches(passwords),
    capabilityMatches: matches(capabilities),
  };
  assert.equal(
    facts.passwordMatches + facts.capabilityMatches,
    0,
    'Ordinary storage retained a sampled credential.',
  );
  return facts;
}

// Read live rows only. A byte scan can still find deleted rows in SQLite free pages.
export async function userStorage(platform, userId) {
  assert.match(userId, /^[0-9a-f-]{36}$/i);
  const env = nativeEnvironment();
  const app = nativeAppId({});
  const run = (program, args) =>
    execFileSync(program, args, { env, maxBuffer: 32 << 20, timeout: 60000 });
  let rows;
  if (platform === 'ios') {
    const device = env.LOTO_IOS_DEVICE;
    assert.match(device, /^[0-9a-f-]{36}$/i);
    const root = run('xcrun', ['simctl', 'get_app_container', device, app, 'data'])
      .toString()
      .trim();
    const folder = path.join(root, 'Library/Application Support', app, 'RCTAsyncLocalStorage_V1');
    const manifest = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8'));
    rows = await Promise.all(
      Object.entries(manifest).map(async ([key, value]) => {
        if (value === null && key.startsWith('loto.draft.v1:' + userId + ':')) {
          const name = createHash('md5').update(key).digest('hex');
          value = await readFile(path.join(folder, name), 'utf8');
        }
        return { key, value };
      }),
    );
  } else {
    assert.equal(platform, 'android');
    const serial = env.LOTO_ANDROID_SERIAL;
    assert.match(serial, /^emulator-\d+$/);
    const adb = (...args) =>
      run(path.join(env.ANDROID_HOME, 'platform-tools/adb'), [
        '-s',
        serial,
        'exec-out',
        'run-as',
        app,
        ...args,
      ]);
    const dir = await mkdtemp(path.join(tmpdir(), 'loto-readback-'));
    try {
      const files = adb('ls', 'databases').toString().split(/\s+/);
      assert.ok(files.includes('RKStorage'));
      for (const name of ['RKStorage', 'RKStorage-wal'])
        if (files.includes(name))
          await writeFile(path.join(dir, name), adb('cat', 'databases/' + name), { mode: 0o600 });
      rows = JSON.parse(
        run('/usr/bin/sqlite3', [
          '-json',
          path.join(dir, 'RKStorage'),
          "SELECT key,value FROM catalystLocalStorage WHERE key LIKE 'loto.%'",
        ]).toString(),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  assert.ok(rows.some((r) => r.key === 'loto.install.v1' && r.value === '1'));
  const owned = rows.filter((r) => r.key.includes(':' + userId + ':'));
  const drafts = owned.filter((r) => r.key.startsWith('loto.draft.v1:'));
  return {
    owned: owned.length,
    drafts: drafts.length,
    marked: drafts.filter((r) => JSON.parse(r.value).value.sent).length,
    operations: owned.filter((r) => r.key.startsWith('loto.operation.v1:')).length,
  };
}
