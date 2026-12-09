import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The plugin is CommonJS, as Expo loads it (this package is an ES module scope): it is evaluated as
// such here, with its two mods captured instead of registered.
const require = createRequire(import.meta.url);
const pluginFile = new URL('../plugins/android-one-shot-writes.js', import.meta.url);
function mods() {
  const captured = {};
  const plugins = {
    withDangerousMod: (config, [, action]) => ((captured.kotlin = action), config),
    withMainApplication: (config, action) => ((captured.main = action), config),
  };
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', readFileSync(pluginFile, 'utf8'))(
    (request) => (request === 'expo/config-plugins' ? plugins : require(request)),
    loaded,
    loaded.exports,
  );
  loaded.exports({});
  return captured;
}
const pkg = 'com.example.lotero.development';
/** A MainApplication as prebuild writes it, with `body` after `super.onCreate()`. */
const onCreate = (body, imports = '') => `package ${pkg}

import android.app.Application
${imports}import android.content.res.Configuration

class MainApplication : Application(), ReactApplication {
  override fun onCreate() {
    super.onCreate()
${body}    loadReactNative(this)
  }
}
`;
const earlier = `    // Writes go out once on a fresh connection (never resent); reads keep the pool and its retry.
    OkHttpClientProvider.setOkHttpClientFactory {
      OkHttpClientProvider.createClientBuilder(applicationContext)
        .addInterceptor(OneShotWrites())
        .build()
    }
`;
const main = async (contents) =>
  (await mods().main({ modResults: { language: 'kt', contents } })).modResults.contents;

test('the app client gets the interceptor and its cancellation listener, once', async () => {
  const once = await main(onCreate(''));
  assert.match(once, /import com\.facebook\.react\.modules\.network\.OkHttpClientProvider\n/);
  assert.match(
    once,
    /val writes = OneShotWrites\(\)\n\s+OkHttpClientProvider\.createClientBuilder\(applicationContext\)\n\s+\.addInterceptor\(writes\)\n\s+\.eventListener\(writes\.cancellation\)\n\s+\.build\(\)/,
  );
  assert.equal(await main(once), once);
});

test('a factory written by the earlier version is replaced, not kept beside the new one', async () => {
  const upgraded = await main(
    onCreate(earlier, 'import com.facebook.react.modules.network.OkHttpClientProvider\n'),
  );
  assert.equal(upgraded, await main(onCreate('')));
  assert.equal(upgraded.match(/setOkHttpClientFactory/g)?.length, 1);
});

test('a factory the plugin does not know stops the build', async () => {
  await assert.rejects(
    main(onCreate('    OkHttpClientProvider.setOkHttpClientFactory { OneShotWrites.custom() }\n')),
    /does not know/,
  );
});

test('the interceptor written has the listener the factory uses: a cancel cancels its write and drops the link', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'one-shot-writes-'));
  try {
    await mods().kotlin({ android: { package: pkg }, modRequest: { platformProjectRoot: root } });
    const kotlin = readFileSync(
      path.join(root, 'app/src/main/java', ...pkg.split('.'), 'OneShotWrites.kt'),
      'utf8',
    );
    assert.match(kotlin, /val cancellation: EventListener/);
    assert.match(
      kotlin,
      // The link goes with the cancel: an answer whose body is never read nor closed (React Native's
      // networking module returns at once while it shuts down) keeps nothing.
      /override fun canceled\(call: Call\) \{\n\s+started\.remove\(call\)\?\.cancel\(\)/,
    );
    assert.match(
      kotlin,
      /started\[app\] = write\n\s+val response =\n\s+try \{\n[^}]*if \(app\.isCanceled\(\)\) write\.cancel\(\)/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the link to the write stays until its answer body is read to its end, fails or is closed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'one-shot-writes-'));
  try {
    await mods().kotlin({ android: { package: pkg }, modRequest: { platformProjectRoot: root } });
    const kotlin = readFileSync(
      path.join(root, 'app/src/main/java', ...pkg.split('.'), 'OneShotWrites.kt'),
      'utf8',
    );
    // Not dropped when the answer's headers are in (execute returns): only a failure there drops it.
    assert.doesNotMatch(kotlin, /finally \{\n\s+started\.remove/);
    assert.match(
      kotlin,
      /\} catch \(error: Throwable\) \{\n\s+started\.remove\(app, write\)\n\s+throw error/,
    );
    assert.match(kotlin, /\.body\(LinkedBody\(answer\) \{ started\.remove\(app, write\) \}\)/);
    // The body the app reads ends the link at its end, on a failed read and when it is closed.
    assert.match(kotlin, /if \(read == -1L\) finish\(\)/);
    assert.match(kotlin, /\} catch \(error: IOException\) \{\n\s+finish\(\)\n\s+throw error/);
    assert.match(kotlin, /override fun close\(\) \{\n\s+finish\(\)\n\s+super\.close\(\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
