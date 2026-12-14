import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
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
