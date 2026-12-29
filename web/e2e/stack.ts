// Real local stack for the Web M2 end-to-end suite: a disposable PostgreSQL and Mailpit container,
// the committed .NET API (migrated, started from this checkout), fake identities seeded through
// supported flows only (first-operator CLI, password setup, operated onboarding, invitations), and
// the end-to-end Next build. Every resource is owned by this run and removed by teardown.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { openSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { serverIdentity, sourceIdentity } from './source-identity.ts';

const run = promisify(execFile);
export const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
export const webRoot = fileURLToPath(new URL('..', import.meta.url));
export const stateEnv = 'LOTO_WEB_E2E_STATE';

export interface StackUser {
  readonly email: string;
  readonly password: string;
}

export interface StackState {
  readonly build?: {
    readonly sourceSha256: string;
    readonly contractSha256: string;
    readonly buildId: string;
    /** Repository-relative directory of the server assemblies the API was launched from. */
    readonly serverAssemblies?: string;
    readonly serverSha256?: string | null;
  };
  readonly webUrl: string;
  readonly apiUrl: string;
  readonly mailUrl: string;
  readonly clockFile?: string;
  /** Hex key of the fixture API host's test-only Google verifier (temporal stacks only). */
  readonly googleKey?: string;
  readonly tokenMinutes: number;
  readonly users: {
    readonly operator: StackUser;
    readonly ana: StackUser;
    readonly bia: StackUser;
    readonly carla: StackUser;
    readonly memberLinked: StackUser;
    readonly manager: StackUser;
    readonly managerLinked: StackUser;
    readonly adminLinked: StackUser;
  };
  readonly branches: { readonly alfa: string; readonly beta: string; readonly gama: string };
  readonly transaction: {
    readonly accountId: string;
    readonly transactionTypeId: string;
    readonly operatorId: string;
  };
  readonly owned: {
    readonly containers: readonly string[];
    readonly pids: readonly number[];
    readonly directory: string;
  };
}

export async function readState(): Promise<StackState> {
  const file = process.env[stateEnv];
  if (!file)
    throw new Error('The end-to-end stack state is missing; run through playwright.config.ts.');
  return JSON.parse(await readFile(file, 'utf8')) as StackState;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    // Reject through the caller's startup/cleanup path when loopback binding is denied.
    // Without an error listener, Node terminates before owned-resource cleanup can run.
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('no port')),
      );
    });
  });
}

async function waitFor<T>(
  what: string,
  probe: () => Promise<T | null>,
  timeoutMs = 120_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = null;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== null) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${String(last)}` : ''}`);
}

function start(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  log: string,
): ChildProcess {
  // Logs go straight to files: the children outlive the process that started them.
  const output = openSync(log, 'a');
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', output, output],
  });
  child.unref();
  return child;
}

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${response.url} → ${response.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

export function apiCall(apiUrl: string) {
  return async <T>(
    method: string,
    route: string,
    body?: unknown,
    token?: string,
    headers: Record<string, string> = {},
  ) =>
    json<T>(
      await fetch(`${apiUrl}${route}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
}

/** The capability token from the newest captured message to `email` (local Mailpit only). */
async function capability(mailUrl: string, email: string, seen: Set<string>): Promise<string> {
  return waitFor(`mail to ${email}`, async () => {
    const search = await json<{ messages: { ID: string }[] }>(
      await fetch(`${mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`),
    );
    for (const message of search.messages) {
      if (seen.has(message.ID)) continue;
      const full = await json<{ Text: string; HTML: string }>(
        await fetch(`${mailUrl}/api/v1/message/${message.ID}`),
      );
      const match = /#token=([A-Za-z0-9%._~-]+)/.exec(`${full.Text}\n${full.HTML}`);
      if (match?.[1]) {
        seen.add(message.ID);
        return decodeURIComponent(match[1]);
      }
    }
    return null;
  });
}

export async function startStack(): Promise<string> {
  const identity = await sourceIdentity();
  const directory = await mkdtemp(path.join(tmpdir(), 'loto-web-m2-e2e-'));
  const id = randomBytes(4).toString('hex');
  const containers: string[] = [];
  const pids: number[] = [];
  const stateFile = path.join(directory, 'state.json');
  const persist = async (state: Partial<StackState>) => writeFile(stateFile, JSON.stringify(state));
  const owned = () => ({ containers, pids, directory });
  await persist({ owned: owned() });
  process.env[stateEnv] = stateFile;

  const [dbPort, smtpPort, mailPort, apiPort, webPort, holidayPort] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
    freePort(),
    freePort(),
    freePort(),
  ]);
  const dbPassword = randomBytes(16).toString('hex');
  const db = `loto-web-m2-e2e-db-${id}`;
  const mail = `loto-web-m2-e2e-mail-${id}`;
  await run('docker', [
    'run',
    '-d',
    '--rm',
    '--name',
    db,
    '-p',
    `127.0.0.1:${dbPort}:5432`,
    '-e',
    'POSTGRES_DB=loto_dev_web_m2_e2e',
    '-e',
    `POSTGRES_PASSWORD=${dbPassword}`,
    'postgres:16-alpine',
  ]);
  containers.push(db);
  await persist({ owned: owned() });
  await run('docker', [
    'run',
    '-d',
    '--rm',
    '--name',
    mail,
    '-p',
    `127.0.0.1:${smtpPort}:1025`,
    '-p',
    `127.0.0.1:${mailPort}:8025`,
    '-e',
    'MP_MAX_MESSAGES=200',
    '-e',
    'MP_DATABASE=/dev/shm/mailpit.db',
    '--tmpfs',
    '/dev/shm',
    'axllent/mailpit:v1.31.5',
  ]);
  containers.push(mail);
  await persist({ owned: owned() });
  await waitFor('PostgreSQL', async () => {
    await run('docker', ['exec', db, 'pg_isready', '-U', 'postgres', '-d', 'loto_dev_web_m2_e2e']);
    return true;
  });

  const connection = `Host=127.0.0.1;Port=${dbPort};Database=loto_dev_web_m2_e2e;Username=postgres;Password=${dbPassword}`;
  const webUrl = `http://localhost:${webPort}`;
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const mailUrl = `http://127.0.0.1:${mailPort}`;
  const tokenMinutes = 1;
  const clockFile = path.join(directory, 'branch-clock.txt');
  const googleKey = randomBytes(32).toString('hex');
  await writeFile(clockFile, 'real', { mode: 0o600 });
  const temporal = process.env.LOTO_WEB_E2E_TEMPORAL !== '0';
  const baseEnv = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
  // Build once from this checkout (restore included), then migrate the owned database. The
  // connection travels in the environment, never on a command line.
  for (const project of [
    'server/server.API/server.API.csproj',
    'server/server.Cli/server.Cli.csproj',
    ...(temporal ? ['server/tests/WebE2EHost/WebE2EHost.csproj'] : []),
  ]) {
    await run('dotnet', ['build', project, '-v', 'quiet', '-nologo'], {
      cwd: repoRoot,
      env: baseEnv,
      maxBuffer: 64 * 1024 * 1024,
    });
  }
  await run(
    'dotnet',
    [
      'ef',
      'database',
      'update',
      '--no-build',
      '--project',
      'server/server.Infrastructure',
      '--startup-project',
      'server/server.API',
    ],
    {
      cwd: repoRoot,
      env: {
        ...baseEnv,
        ASPNETCORE_ENVIRONMENT: 'Development',
        ConnectionStrings__DefaultConnection: connection,
      },
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  // The assemblies `dotnet run --no-build` launches below, hashed before launch.
  const serverAssemblies = path.join(
    temporal ? 'server/tests/WebE2EHost' : 'server/server.API',
    'bin/Debug/net10.0',
  );
  const server = await serverIdentity(serverAssemblies);
  if (!server.serverSha256) throw new Error('The server build output is missing.');
  const mailEnv = {
    Enabled: 'true',
    Host: '127.0.0.1',
    Port: String(smtpPort),
    LocalCapture: 'true',
  };
  // Holiday imports read this loopback stand-in, never the public services.
  const holidays = start(
    'node',
    [path.join(webRoot, 'e2e/holiday-provider.mjs'), String(holidayPort)],
    process.env,
    webRoot,
    path.join(directory, 'holidays.log'),
  );
  if (holidays.pid) pids.push(holidays.pid);
  await persist({ owned: owned() });
  const api = start(
    'dotnet',
    [
      'run',
      '--project',
      temporal ? 'server/tests/WebE2EHost' : 'server/server.API',
      '--no-launch-profile',
      '--no-build',
    ],
    {
      ...baseEnv,
      ASPNETCORE_ENVIRONMENT: 'Development',
      ASPNETCORE_URLS: apiUrl,
      ...(temporal
        ? {
            LOTO_WEB_E2E_CLOCK_FILE: clockFile,
            LOTO_WEB_E2E_API_CONTENT_ROOT: path.join(repoRoot, 'server/server.API'),
            LOTO_WEB_E2E_GOOGLE_KEY: googleKey,
          }
        : {}),
      ConnectionStrings__DefaultConnection: connection,
      Token__ExpirationTimeInMinutes: String(tokenMinutes),
      AccountSecurity__ApplicationUrl: `${webUrl}/`,
      AccountSecurity__LoginRequestsPerMinute: '1000',
      ExternalHolidaySources__BrasilApi__BaseUrl: `http://127.0.0.1:${holidayPort}/brasilapi/`,
      ExternalHolidaySources__NagerDate__BaseUrl: `http://127.0.0.1:${holidayPort}/nager/`,
      ...Object.fromEntries(
        Object.entries(mailEnv).map(([key, value]) => [`SecurityMail__${key}`, value]),
      ),
    },
    repoRoot,
    path.join(directory, 'api.log'),
  );
  if (api.pid) pids.push(api.pid);
  await persist({ owned: owned() });
  await waitFor('API', async () =>
    (await fetch(`${apiUrl}/branch/current`)).status === 401 ? true : null,
  );

  await waitFor('Mailpit', async () =>
    (await fetch(`${mailUrl}/api/v1/messages`)).ok ? true : null,
  );

  // First platform operator through the supported CLI, activated through the ordinary reset flow.
  const seen = new Set<string>();
  const users = {
    operator: {
      email: 'operador-e2e@example.invalid',
      password: randomBytes(12).toString('base64url'),
    },
    ana: { email: 'ana-e2e@example.invalid', password: randomBytes(12).toString('base64url') },
    bia: { email: 'bia-e2e@example.invalid', password: randomBytes(12).toString('base64url') },
    carla: { email: 'carla-e2e@example.invalid', password: randomBytes(12).toString('base64url') },
    memberLinked: {
      email: 'member-linked-e2e@example.invalid',
      password: randomBytes(12).toString('base64url'),
    },
    manager: {
      email: 'manager-e2e@example.invalid',
      password: randomBytes(12).toString('base64url'),
    },
    managerLinked: {
      email: 'manager-linked-e2e@example.invalid',
      password: randomBytes(12).toString('base64url'),
    },
    adminLinked: {
      email: 'admin-linked-e2e@example.invalid',
      password: randomBytes(12).toString('base64url'),
    },
  };
  await run(
    'dotnet',
    [
      'run',
      '--project',
      'server/server.Cli',
      '--',
      'bootstrap-platform',
      '--environment',
      'Development',
      '--connection-env',
      'LOTO_WEB_E2E_CONNECTION',
      '--name',
      'Operador E2E',
      '--email',
      users.operator.email,
      '--execute',
    ],
    {
      cwd: repoRoot,
      env: {
        ...baseEnv,
        LOTO_WEB_E2E_CONNECTION: connection,
        LOTO_CLI_AccountSecurity__ApplicationUrl: `${webUrl}/`,
        ...Object.fromEntries(
          Object.entries(mailEnv).map(([key, value]) => [`LOTO_CLI_SecurityMail__${key}`, value]),
        ),
      },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const call = apiCall(apiUrl);
  await call('POST', '/user/reset-password', {
    token: await capability(mailUrl, users.operator.email, seen),
    newPassword: users.operator.password,
  });
  type Login = { responseToken: { token: string } };
  const login = async (user: StackUser) =>
    (await call<Login>('POST', '/user/login', user)).responseToken.token;
  const operatorToken = await login(users.operator);

  type Onboarded = { branchId: string };
  const onboard = (name: string, ownerEmail: string) =>
    call<Onboarded>(
      'POST',
      '/platform/onboarding',
      {
        requestId: randomUUID(),
        name,
        ownerEmail,
        terminals: [],
        additionalProducts: [],
        operators: [{ name: `Operadora ${name}`, terminalIndexes: [] }],
      },
      operatorToken,
    );
  const alfa = await onboard('Lotérica Alfa E2E', users.ana.email);
  await call('POST', '/invitation/register', {
    token: await capability(mailUrl, users.ana.email, seen),
    name: 'Ana E2E',
    password: users.ana.password,
  });
  const beta = await onboard('Lotérica Beta E2E', users.ana.email);
  await call(
    'POST',
    '/invitation/accept',
    { token: await capability(mailUrl, users.ana.email, seen) },
    await login(users.ana),
  );
  const gama = await onboard('Lotérica Gama E2E', users.bia.email);
  await call('POST', '/invitation/register', {
    token: await capability(mailUrl, users.bia.email, seen),
    name: 'Bia E2E',
    password: users.bia.password,
  });

  // Ana (Admin of Alfa) invites a Member; Carla joins through the invitation.
  const anaIdentity = await login(users.ana);
  const alfaToken = (
    await call<{ token: string }>(
      'POST',
      '/branch/session',
      { branchId: alfa.branchId },
      anaIdentity,
    )
  ).token;
  await call('POST', '/invitation', { email: users.carla.email, role: 'Member' }, alfaToken);
  await call('POST', '/invitation/register', {
    token: await capability(mailUrl, users.carla.email, seen),
    name: 'Carla E2E',
    password: users.carla.password,
  });

  // A bank account (no open day needed) and a transaction type that accepts it, proven once here.
  const account = await call<{ id: string }>(
    'POST',
    '/account/bank',
    { name: 'Banco E2E' },
    alfaToken,
  );
  const operators = await call<{ operators: { id: string }[] }>(
    'GET',
    '/operator',
    undefined,
    alfaToken,
  );
  const types = await call<{ items: { id: string }[] }>(
    'GET',
    '/transaction-type',
    undefined,
    alfaToken,
  );
  const current = await call<{ branchLocalDate: string }>(
    'GET',
    '/branch/current',
    undefined,
    alfaToken,
  );
  const operatorId = operators.operators[0]?.id ?? '';
  let transactionTypeId = '';
  for (const type of types.items) {
    const response = await fetch(`${apiUrl}/transaction`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${alfaToken}`,
        'Idempotency-Key': randomUUID(),
      },
      body: JSON.stringify({
        date: current.branchLocalDate,
        value: '1.00',
        transactionTypeId: type.id,
        accountId: account.id,
        recordedByOperatorId: operatorId,
        description: 'E2E probe',
      }),
    });
    if (response.ok) {
      transactionTypeId = type.id;
      break;
    }
  }
  if (!transactionTypeId)
    throw new Error('No seeded transaction type accepts a bank-account movement.');

  // M4 role/link fixtures use ordinary invitations, registration and account assignment only.
  const terminal = await call<{ id: string }>(
    'POST',
    '/account/terminal',
    { name: 'Caixa shell E2E', createTabAccount: true },
    alfaToken,
  );
  for (const [key, role, linked] of [
    ['memberLinked', 'Member', true],
    ['manager', 'Manager', false],
    ['managerLinked', 'Manager', true],
    ['adminLinked', 'Admin', true],
  ] as const) {
    const user = users[key];
    await call('POST', '/invitation', { email: user.email, role }, alfaToken);
    const registered = await call<{ userId: string }>('POST', '/invitation/register', {
      token: await capability(mailUrl, user.email, seen),
      name: `Pessoa ${key} E2E`,
      password: user.password,
    });
    if (linked) {
      const employee = await call<{ id: string }>(
        'POST',
        '/operator',
        { name: `Pessoa ${key} E2E`, userId: registered.userId },
        alfaToken,
      );
      await call(
        'POST',
        `/operator/${employee.id}/accounts`,
        { accountId: terminal.id },
        alfaToken,
      );
    }
  }

  // The end-to-end Next build (fixtures included, own output directory) served on localhost.
  const webEnv = {
    ...process.env,
    LOTO_API_BASE_URL: apiUrl,
    LOTO_COMPANY_NAME: 'Lotero Testes',
    LOTO_COMPANY_ADDRESS: 'Rua de Testes, 1',
    LOTO_COMPANY_CNPJ: '00.000.000/0001-00',
    LOTO_SUPPORT_EMAIL: 'suporte@example.invalid',
    LOTO_APPLE_TEAM_ID: 'ABCDE12345',
    LOTO_APPLE_BUNDLE_IDS: 'com.example.lotero.development',
    LOTO_ANDROID_APPS: 'com.example.lotero.development,' + Array(32).fill('AB').join(':'),
    LOTO_WEB_E2E_FIXTURES: '1',
    NEXT_TELEMETRY_DISABLED: '1',
  };
  await run('node', ['--conditions=react-server', 'tooling/run-next.mjs', 'build'], {
    cwd: webRoot,
    env: webEnv,
    maxBuffer: 64 * 1024 * 1024,
  });
  const afterBuild = await sourceIdentity();
  if (afterBuild.sourceSha256 !== identity.sourceSha256)
    throw new Error('Source changed during the browser build; rebuild before collecting evidence.');
  const buildId = (await readFile(path.join(webRoot, '.next-e2e', 'BUILD_ID'), 'utf8')).trim();
  const web = start(
    'node',
    [
      '--conditions=react-server',
      'tooling/run-next.mjs',
      'start',
      '--hostname',
      'localhost',
      '--port',
      String(webPort),
    ],
    webEnv,
    webRoot,
    path.join(directory, 'web.log'),
  );
  if (web.pid) pids.push(web.pid);
  await persist({ owned: owned() });
  await waitFor('web', async () => ((await fetch(`${webUrl}/`)).ok ? true : null));

  const state: StackState = {
    build: { ...identity, buildId, serverAssemblies, ...server },
    webUrl,
    apiUrl,
    mailUrl,
    tokenMinutes,
    ...(temporal ? { clockFile, googleKey } : {}),
    users,
    branches: { alfa: alfa.branchId, beta: beta.branchId, gama: gama.branchId },
    transaction: { accountId: account.id, transactionTypeId, operatorId },
    owned: owned(),
  };
  await persist(state);
  return stateFile;
}

/** Stops only what `startStack` started (by recorded name/pid), then forgets the state. */
export async function stopStack(): Promise<void> {
  const file = process.env[stateEnv];
  if (!file) return;
  const state = JSON.parse(await readFile(file, 'utf8')) as Pick<StackState, 'owned'>;
  for (const pid of state.owned.pids) {
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  for (const name of state.owned.containers) {
    await run('docker', ['rm', '-f', name]).catch(() => undefined);
  }
}
