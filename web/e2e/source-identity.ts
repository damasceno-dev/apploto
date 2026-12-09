import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../..', import.meta.url));
/** Includes unstaged and untracked source; HEAD alone cannot identify this checkout's build. */
export async function sourceIdentity() {
  const { stdout } = await promisify(execFile)(
    'git',
    [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      'web',
      'shared',
      'server',
      'design',
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'tsconfig.base.json',
    ],
    { cwd: root, maxBuffer: 16 * 1024 * 1024 },
  );
  const files = [...new Set(stdout.split('\0').filter(Boolean))].sort();
  const source = createHash('sha256');
  for (const file of files) {
    source.update(file).update('\0');
    try {
      source.update(await readFile(path.join(root, file)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      source.update('DELETED');
    }
    source.update('\0');
  }
  return {
    sourceSha256: source.digest('hex'),
    contractSha256: createHash('sha256')
      .update(await readFile(path.join(root, 'shared/api/openapi/server-api.openapi.json')))
      .digest('hex'),
  };
}
