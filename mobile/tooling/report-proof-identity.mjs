// The identities a native proof is bound to, shared by the runner (recorded per run) and the
// verifier: the app source (mobile sources, the shared runtime packages, the mobile manifest and the
// lockfile), the native build's inputs (app config, config plugins, mobile manifest and lockfile, as
// stamped into each development build), the tooling that produced the run, the server source (its
// production projects), the server's assemblies as built, and the API contract (canonical OpenAPI).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const { buildInputsDigest } = createRequire(import.meta.url)('../plugins/build-inputs.cjs');

function walk(dir, out = [], skip = () => false) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (skip(entry.name)) continue;
    if (entry.isDirectory()) walk(full, out, skip);
    else out.push(full);
  }
  return out;
}
const digest = (repoRoot, files) => {
  const hash = createHash('sha256');
  for (const file of [...files].sort())
    hash.update(path.relative(repoRoot, file)).update(readFileSync(file));
  return hash.digest('hex');
};
export function sourceIdentityOf(repoRoot) {
  return digest(repoRoot, [
    ...walk(path.join(repoRoot, 'mobile/src')),
    ...walk(path.join(repoRoot, 'shared/api/src')),
    ...walk(path.join(repoRoot, 'shared/core/src')),
    path.join(repoRoot, 'mobile/package.json'),
    path.join(repoRoot, 'pnpm-lock.yaml'),
  ]);
}
/** What only runs on the other platform: changing it leaves this platform's runs as they are. */
const ANDROID_RUNNER = ['native-day-android.mjs', 'native-android-target.mjs'];
/**
 * The tooling a platform's native proof was produced with: the report runner, the report fixture and
 * every native tool they name, directly or through another (the Android runner only on Android).
 */
export function toolingIdentityOf(repoRoot, platform) {
  const dir = path.join(repoRoot, 'mobile/tooling');
  const seen = new Set(platform === 'ios' ? ANDROID_RUNNER : []);
  const used = [];
  const queue = ['native-report-run.mjs', 'native-report-fixture.mjs'];
  while (queue.length) {
    const name = queue.pop();
    const file = path.join(dir, name);
    if (seen.has(name) || !existsSync(file)) continue;
    seen.add(name);
    used.push(file);
    for (const [other] of readFileSync(file, 'utf8').matchAll(/native-[a-z]+(?:-[a-z]+)*\.mjs/g))
      queue.push(other);
  }
  return digest(repoRoot, used);
}
/** The native build inputs' digest, as plugins/native-build-identity.js stamps it into a build. */
export function buildInputsIdentityOf(repoRoot) {
  return buildInputsDigest(path.join(repoRoot, 'mobile'));
}
/** The server's production projects (no tests, tools or build output). */
export function serverIdentityOf(repoRoot) {
  const root = path.join(repoRoot, 'server');
  const projects = readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^server\./.test(e.name))
    .map((e) => path.join(root, e.name));
  return digest(repoRoot, [
    ...projects.flatMap((dir) => walk(dir, [], (name) => name === 'bin' || name === 'obj')),
    path.join(root, 'server.sln'),
  ]);
}
/** The server's own assemblies as they are built in this checkout: what the owned API process runs. */
export function serverBuildIdentityOf(repoRoot) {
  const bin = path.join(repoRoot, 'server/server.API/bin/Debug');
  const files = existsSync(bin)
    ? walk(bin, [], (name) => name === 'ref' || name === 'refint').filter((file) =>
        /^server\.\w+\.dll$/.test(path.basename(file)),
      )
    : [];
  return files.length ? digest(repoRoot, files) : null;
}
const sorted = (value) =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted(value[key])]),
        )
      : value;
/** A served or exported OpenAPI document's digest, without the server's own address list. */
export function canonicalOpenapiDigest(text) {
  const document = JSON.parse(text);
  delete document.servers;
  return createHash('sha256')
    .update(JSON.stringify(sorted(document)))
    .digest('hex');
}
