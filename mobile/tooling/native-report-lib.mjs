// Shared helpers for the Mobile M8 native fixtures, readbacks and flows. Everything here targets
// Mobile's owned disposable stack only (loopback API + owned database); credentials and ids stay in
// the private state file, outside Git.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const ownedContainer = /^loto-mobile-shell-(?:db|mail)-[a-f0-9]+$/;

/** Loads and guards the private state: owned containers, loopback API, synthetic identities only. */
export async function loadState(statePath) {
  if (!statePath || !path.isAbsolute(statePath) || path.resolve(statePath).startsWith(repoRoot))
    throw new Error('Use the absolute private state path printed by native-shell-stack.mjs.');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  if (
    !state.owned ||
    !state.owned.containers.every((name) => ownedContainer.test(name)) ||
    new URL(state.apiUrl).hostname !== '127.0.0.1' ||
    !state.users?.ana?.email.endsWith('@example.invalid')
  )
    throw new Error('Owned loopback fixture state required.');
  return state;
}
export const saveState = (statePath, state) =>
  writeFile(statePath, JSON.stringify(state), { mode: 0o600 });

/** One HTTP call returning status, ETag and parsed body (never throws on an HTTP status). */
export function client(baseUrl) {
  return async function request(method, route, body, token, headers = {}) {
    const response = await fetch(baseUrl + route, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: response.status, etag: response.headers.get('etag'), body: parsed };
  };
}
export const must = (label, result) => {
  if (result.status >= 300)
    throw new Error(
      `${label} refused (${result.status}): ${JSON.stringify(result.body).slice(0, 600)}`,
    );
  return result;
};
export const key = () => ({ 'Idempotency-Key': randomUUID() });
export const ifMatch = (version) => ({ 'If-Match': `"${version}"` });

/** Branch tokens per synthetic user for one base URL (a login here revokes that user's device refresh token). */
export function tokens(state, request) {
  const cache = new Map();
  const born = new Map();
  return async function tokenOf(userKey) {
    // The owned API may issue 1-minute tokens: sign in again well before one expires.
    if (cache.has(userKey) && Date.now() - born.get(userKey) > 40_000) cache.delete(userKey);
    if (!cache.has(userKey)) {
      born.set(userKey, Date.now());
      const user = state.users[userKey];
      if (!user) throw new Error(`Unknown synthetic user ${userKey}`);
      const identity = must('login', await request('POST', '/user/login', user)).body.responseToken
        .token;
      cache.set(
        userKey,
        must(
          'branch session',
          await request('POST', '/branch/session', { branchId: state.branches.alfa }, identity),
        ).body.token,
      );
    }
    return cache.get(userKey);
  };
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(new Error('port')),
      );
    });
  });

/** The owned database's loopback connection string, read from the owned container only. */
export function ownedConnection(state) {
  const name = state.owned.containers.find((n) => n.includes('-db-'));
  const db = JSON.parse(execFileSync('docker', ['inspect', name], { encoding: 'utf8' }))[0];
  const password = db.Config.Env.find((e) => e.startsWith('POSTGRES_PASSWORD=')).slice(18);
  const port = db.NetworkSettings.Ports['5432/tcp'][0].HostPort;
  return `Host=127.0.0.1;Port=${port};Database=loto_dev_mobile_shell;Username=postgres;Password=${password}`;
}
/** Read-only SQL against the owned disposable database (identities the public contract omits). */
export function ownedQuery(state, sql) {
  const name = state.owned.containers.find((n) => n.includes('-db-'));
  if (!/^\s*select\b/i.test(sql) || /;\s*\S/.test(sql)) throw new Error('Read-only SELECT only.');
  return execFileSync(
    'docker',
    [
      'exec',
      name,
      'psql',
      '-U',
      'postgres',
      '-d',
      'loto_dev_mobile_shell',
      '-At',
      '-F',
      '\t',
      '-c',
      sql,
    ],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'));
}

/**
 * The test-owned fixture host (server/tests/NativeFixtureHost): the real API pipeline on a loopback
 * port with a settable branch clock. `at('2026-06-10T08:00:00')` moves the branch-local instant, so
 * synthetic history is created through the ordinary commands as if issued on that day.
 */
export async function startPastHost(state) {
  const dll = path.join(
    repoRoot,
    'server/tests/NativeFixtureHost/bin/Debug/net10.0/NativeFixtureHost.dll',
  );
  if (!existsSync(dll))
    execFileSync(
      'dotnet',
      [
        'build',
        'server/tests/NativeFixtureHost/NativeFixtureHost.csproj',
        '-v',
        'quiet',
        '-nologo',
      ],
      { cwd: repoRoot, stdio: 'inherit' },
    );
  const port = await freePort();
  const child = spawn('dotnet', [dll, String(port)], {
    cwd: repoRoot,
    env: {
      ...process.env,
      DOTNET_NOLOGO: '1',
      LOTO_NATIVE_FIXTURE_HOST: 'owned-disposable',
      ASPNETCORE_ENVIRONMENT: 'Development',
      Logging__LogLevel__Default: 'Warning',
      'Logging__LogLevel__Microsoft.EntityFrameworkCore': 'Warning',
      'Logging__LogLevel__Microsoft.AspNetCore': 'Warning',
      ConnectionStrings__DefaultConnection: ownedConnection(state),
      AccountSecurity__LoginRequestsPerMinute: '1000',
      AccountSecurity__ApplicationUrl: state.accountUrl + '/',
      // The fixture host never delivers mail; invitations are not issued through it.
      SecurityMail__Enabled: 'false',
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = [];
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (/^(ready|ok|error) /.test(line)) waiting.shift()?.(line);
  });
  const reply = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Fixture host did not answer.')), 60000);
      waiting.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  const ready = await reply();
  if (!ready.startsWith('ready ')) throw new Error('Fixture host failed to start: ' + ready);
  const say = async (command) => {
    const answer = reply();
    child.stdin.write(command + '\n');
    const line = await answer;
    if (!line.startsWith('ok ')) throw new Error(`Fixture host refused "${command}": ${line}`);
  };
  return {
    url: `http://127.0.0.1:${port}`,
    at: (branchLocal) => say(`at ${branchLocal}`),
    async stop() {
      child.stdin.write('quit\n');
      child.stdin.end();
      await new Promise((resolve) => child.once('exit', resolve));
    },
  };
}
