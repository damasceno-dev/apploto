import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import {
  createApiClient,
  isApiError,
  postBranchSession,
  postInvitation,
  postInvitationAccept,
  postInvitationRegister,
  postPlatformOnboarding,
  postUserLogin,
  type Role,
} from '@loto/api';
import { readState, type StackState, type StackUser } from './stack';

/** Web M11 browser suite helpers. Mail is read only from the owned loopback Mailpit. */

const loopback = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Runs a fixture request that spends the API's per-network capability budget (120 a minute, shared
 * by every case on this host). A 429 waits the declared `Retry-After` and asks once more; the
 * product's own handling of 429 is asserted by U06, not here.
 */
export async function withBudget<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (error) {
      if (attempt >= 2 || !isApiError(error) || error.status !== 429) throw error;
      const seconds = Number(error.headers?.get('retry-after') ?? '60');
      await new Promise((resolve) =>
        setTimeout(resolve, ((Number.isFinite(seconds) ? seconds : 60) + 1) * 1000),
      );
    }
  }
}

export const anonymousClient = (state: StackState) =>
  createApiClient({ baseUrl: state.apiUrl, getAccessToken: () => null });
export const tokenClient = (state: StackState, token: string) =>
  createApiClient({ baseUrl: state.apiUrl, getAccessToken: () => token });

interface MailMessage {
  readonly ID: string;
  readonly Created: string;
}
async function mailSearch(state: StackState, email: string): Promise<readonly MailMessage[]> {
  if (!loopback.includes(new URL(state.mailUrl).hostname))
    throw new Error('Synthetic mail must use owned loopback capture.');
  const response = await fetch(
    `${state.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`,
  );
  return ((await response.json()) as { messages: MailMessage[] }).messages;
}
/** How many messages reached `email` so far. */
export async function mailCount(state: StackState, email: string): Promise<number> {
  return (await mailSearch(state, email)).length;
}
/**
 * The capability link of the newest message to `email` that the caller has not seen. `seen` keeps
 * the message ids already consumed, so a reissued or second link is read as a new one.
 */
export async function nextLink(
  state: StackState,
  email: string,
  seen: Set<string> = new Set(),
): Promise<{ readonly url: string; readonly token: string }> {
  for (let attempt = 0; attempt < 300; attempt++) {
    const messages = [...(await mailSearch(state, email))].sort((a, b) =>
      b.Created.localeCompare(a.Created),
    );
    for (const item of messages) {
      if (seen.has(item.ID)) continue;
      const full = (await (await fetch(`${state.mailUrl}/api/v1/message/${item.ID}`)).json()) as {
        Text: string;
        HTML: string;
      };
      const match = /(https?:\/\/[^\s"<>]+)#token=([A-Za-z0-9%._~-]+)/.exec(
        `${full.Text}\n${full.HTML}`,
      );
      if (match?.[1] && match[2]) {
        seen.add(item.ID);
        const token = decodeURIComponent(match[2]);
        return { url: `${match[1]}#token=${token}`, token };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`No new capability mail reached ${email}.`);
}

export const person = (prefix: string, label: string): StackUser => ({
  email: `${prefix}-${label}@example.invalid`,
  password: randomBytes(16).toString('base64url'),
});

/**
 * One fresh lotérica for one test: an owner who uses the browser (Admin) and a separate API-only
 * Admin for setup and assertions, so the two never revoke each other's sessions.
 */
export async function teamFixture(
  name: string,
  options: {
    readonly terminals?: number;
    readonly checkerRole?: 'Member' | 'Admin';
    readonly secondShop?: { api: () => Promise<ReturnType<typeof tokenClient>> };
    readonly operators?: number;
    /** Names are not unique: pass another fixture's name for two branches that read the same. */
    readonly branchName?: string;
  } = {},
) {
  const state = await readState();
  if (
    !loopback.includes(new URL(state.apiUrl).hostname) ||
    !state.owned.containers.some((value) => value.startsWith('loto-web-m2-e2e-db-'))
  )
    throw new Error('Account fixtures require the owned disposable loopback stack.');
  const anonymous = anonymousClient(state);
  const prefix = `${name.toLowerCase()}-${randomBytes(5).toString('hex')}`;
  const owner = person(prefix, 'dona');
  const checker = person(prefix, 'conferente');
  const platform = (await postUserLogin(state.users.operator, { client: anonymous })).data;
  const terminals = options.terminals ?? 1;
  const branchName = options.branchName ?? `Lotérica ${prefix}`;
  const onboarding = (
    await postPlatformOnboarding(
      {
        requestId: randomUUID(),
        name: branchName,
        ownerEmail: owner.email,
        terminals: Array.from({ length: terminals }, (_, index) => ({
          name: `Caixa ${index + 1} ${name}`,
          pairedTabName: `Fiado ${index + 1} ${name}`,
        })),
        additionalProducts: [],
        operators: Array.from({ length: options.operators ?? 1 }, (_, index) => ({
          name: `Operador ${index + 1} ${name}`,
          terminalIndexes: terminals > 0 ? [0] : [],
        })),
      },
      { client: tokenClient(state, platform.responseToken.token) },
    )
  ).data;
  expect(onboarding.deliveryStatus).toBe('Sent');
  const seen = new Set<string>();
  const register = async (login: StackUser, label: string) => {
    const { token } = await nextLink(state, login.email, seen);
    return (
      await withBudget(() =>
        postInvitationRegister(
          { token, name: label, password: login.password },
          { client: anonymous },
        ),
      )
    ).data;
  };
  const ownerUser = await register(owner, `Dona ${name}`);
  if (options.secondShop) {
    await postInvitation(
      { email: owner.email, role: 'Member' },
      { client: await options.secondShop.api() },
    );
    const link = await nextLink(state, owner.email, seen);
    await postInvitationAccept(
      { token: link.token },
      { client: tokenClient(state, ownerUser.responseToken.token) },
    );
  }
  const ownerBranch = (
    await postBranchSession(
      { branchId: onboarding.branchId },
      { client: tokenClient(state, ownerUser.responseToken.token) },
    )
  ).data;
  await postInvitation(
    { email: checker.email, role: options.checkerRole ?? 'Admin' },
    { client: tokenClient(state, ownerBranch.token) },
  );
  const checkerUser = await register(checker, `Conferente ${name}`);
  /** A fresh branch-scoped API client as the API-only Admin. */
  const api = async () => {
    const login = (await postUserLogin(checker, { client: anonymous })).data;
    const session = (
      await postBranchSession(
        { branchId: onboarding.branchId },
        { client: tokenClient(state, login.responseToken.token) },
      )
    ).data;
    return tokenClient(state, session.token);
  };
  /** A person invited with `role` and registered through the API (never signed in here). */
  const member = async (label: string, role: Role, operatorId?: string) => {
    const login = person(prefix, label);
    await postInvitation(
      { email: login.email, role, operatorId: operatorId ?? null },
      { client: await api() },
    );
    const user = await register(login, `${label} ${name}`);
    return { credentials: login, userId: user.userId };
  };
  return {
    state,
    prefix,
    branchId: onboarding.branchId,
    branchName,
    base: `${state.webUrl}/f/${onboarding.branchId}`,
    owner,
    onboardingId: onboarding.requestId,
    checker,
    ownerUserId: ownerUser.userId,
    checkerUserId: checkerUser.userId,
    api,
    member,
    seen,
  };
}
export type TeamFixture = Awaited<ReturnType<typeof teamFixture>>;

/** Signs in through the product's Login page. */
export async function login(page: Page, state: StackState, user: StackUser) {
  await page.goto(`${state.webUrl}/entrar`);
  await page.getByLabel('E-mail').fill(user.email);
  await page.getByLabel('Senha', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).not.toHaveURL(/\/entrar$/);
}

/**
 * Answers the page's Google fixture source with an assertion signed by the stack's per-run key, as
 * `email` would. The fixture API host alone accepts it; `null` closes the dialog.
 */
export async function googleAs(page: Page, state: StackState, identity: () => string | null) {
  const key = state.googleKey;
  if (!key) throw new Error('This stack has no Google fixture key (temporal stack required).');
  await page.exposeFunction('__lotoGoogleFixture', (nonce: string) => {
    const email = identity();
    if (email === null) return null;
    const now = Math.floor(Date.now() / 1000);
    const claims = Buffer.from(
      JSON.stringify({
        Audience: 'lotero-web-fixture',
        Expiry: now + 120,
        Email: email,
        Subject: email,
        Nonce: nonce,
        Verified: true,
      }),
    ).toString('base64url');
    const signature = createHmac('sha256', Buffer.from(key, 'hex'))
      .update(claims, 'ascii')
      .digest('base64url');
    return `loto-web-test.${claims}.${signature}`;
  });
}

/** Every request the page sent under `/bff`, as `METHOD /path`, writes and reads alike. */
export function recordBff(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/bff/')) seen.push(`${request.method()} ${url.pathname}`);
  });
  return seen;
}

/** The first matching request is dropped before it reaches the server. */
export async function dropBffRequest(page: Page, path: string, method: string) {
  let dropped = false;
  await page.route(`**${path}`, async (route) => {
    if (dropped || route.request().method() !== method) return route.fallback();
    dropped = true;
    await route.abort('connectionreset');
  });
}

/**
 * The server applies the request; its answer never reaches the page (any `/bff` path). Returns the
 * cookies that answer carried, for a test that lets them arrive late.
 */
export async function loseBffAnswer(page: Page, path: string, method: string) {
  let lost = false;
  const late: Awaited<ReturnType<ReturnType<Page['context']>['cookies']>> = [];
  await page.route(`**${path}`, async (route) => {
    if (lost || route.request().method() !== method) return route.fallback();
    lost = true;
    // The server handles the request; its answer, cookies included, never reaches the browser.
    const context = page.context();
    const before = await context.cookies();
    await route.fetch();
    late.push(...(await context.cookies()));
    await context.clearCookies();
    await context.addCookies(before);
    await route.abort('connectionreset');
  });
  return late;
}
