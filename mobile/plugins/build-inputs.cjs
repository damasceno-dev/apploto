// The native build's inputs: the app config, its config plugins, the mobile manifest and the
// workspace lockfile. Their digest is stamped into each development build (plugins/native-build-identity.js)
// and recomputed by the native proof tooling, so a proof run names the inputs its installed build
// came from. Shared by the config plugin (CommonJS, evaluated by Expo) and the tooling (ESM).
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function files(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
    );
}
/** Digest of the native build inputs, by path relative to the repository root and content. */
function buildInputsDigest(mobileRoot = path.join(path.dirname(module.filename), '..')) {
  const repoRoot = path.join(mobileRoot, '..');
  const inputs = [
    path.join(mobileRoot, 'app.config.ts'),
    ...files(path.join(mobileRoot, 'plugins')),
    ...files(path.join(mobileRoot, 'modules')).filter((file) =>
      /(?:expo-module\.config\.json|build\.gradle|\.kt|\.swift|\.podspec)$/.test(file),
    ),
    path.join(mobileRoot, 'package.json'),
    path.join(repoRoot, 'pnpm-lock.yaml'),
  ];
  const hash = createHash('sha256');
  for (const file of inputs.map((f) => path.relative(repoRoot, f)).sort())
    hash.update(file).update(fs.readFileSync(path.join(repoRoot, file)));
  return hash.digest('hex');
}
module.exports = { buildInputsDigest };
