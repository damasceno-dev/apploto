import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { serverBuildIdentityOf, toolingIdentityOf } from './report-proof-identity.mjs';

/** A throwaway checkout: writes its files and passes its root on. */
function inCheckout(body) {
  const root = mkdtempSync(path.join(tmpdir(), 'loto-identity-test-'));
  const write = (file, text) => {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  };
  try {
    body(root, write);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
test("the server build identity is the built assemblies' own, and nothing else's", () =>
  inCheckout((root, write) => {
    const bin = 'server/server.API/bin/Debug/net10.0';
    assert.equal(serverBuildIdentityOf(root), null);
    write(`${bin}/Npgsql.dll`, 'library');
    assert.equal(serverBuildIdentityOf(root), null);
    write(`${bin}/server.API.dll`, 'api');
    write(`${bin}/server.Domain.dll`, 'domain');
    const built = serverBuildIdentityOf(root);
    assert.match(built, /^[0-9a-f]{64}$/);
    write(`${bin}/Npgsql.dll`, 'another library');
    write(`${bin}/server.API.pdb`, 'symbols');
    write(`${bin}/ref/server.API.dll`, 'reference assembly');
    assert.equal(serverBuildIdentityOf(root), built);
    write(`${bin}/server.Domain.dll`, 'another domain');
    assert.notEqual(serverBuildIdentityOf(root), built);
  }));
test('the tooling identity covers every tool the run names, on the platforms that use it', () =>
  inCheckout((root, write) => {
    const tooling = 'mobile/tooling';
    write(`${tooling}/native-report-run.mjs`, "'native-day-android.mjs' './native-lib.mjs'");
    write(`${tooling}/native-report-fixture.mjs`, '');
    write(`${tooling}/native-lib.mjs`, "'./native-deeper.mjs' './native-missing.mjs'");
    write(`${tooling}/native-deeper.mjs`, '1');
    write(`${tooling}/native-unrelated.mjs`, '1');
    write(`${tooling}/native-day-android.mjs`, "'./native-android-target.mjs'");
    write(`${tooling}/native-android-target.mjs`, '1');
    const both = () => [toolingIdentityOf(root, 'ios'), toolingIdentityOf(root, 'android')];
    const before = both();
    write(`${tooling}/native-unrelated.mjs`, '2');
    assert.deepEqual(both(), before);
    write(`${tooling}/native-deeper.mjs`, '2');
    const after = both();
    assert.notEqual(after[0], before[0]);
    assert.notEqual(after[1], before[1]);
    for (const name of ['native-day-android.mjs', 'native-android-target.mjs']) {
      const [ios, android] = both();
      write(`${tooling}/${name}`, "'./native-android-target.mjs' changed");
      assert.equal(toolingIdentityOf(root, 'ios'), ios);
      assert.notEqual(toolingIdentityOf(root, 'android'), android);
    }
  }));
