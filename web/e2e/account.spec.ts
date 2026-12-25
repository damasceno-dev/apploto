import { expect, test, type Page } from '@playwright/test';
import {
  getBranchMyBranches,
  getBranchUsers,
  isApiError,
  postInvitation,
  postInvitationAccept,
  postUserGoogleChallenge,
  postUserGoogleSignIn,
  postUserLogin,
  postUserRenewToken,
  putBranchUsersBranchUserIdRole,
} from '@loto/api';
import {
  anonymousClient,
  dropBffRequest,
  googleAs,
  login,
  loseBffAnswer,
  mailCount,
  nextLink,
  person,
  recordBff,
  teamFixture,
  tokenClient,
  type TeamFixture,
} from './account-helpers';
import { renewThroughBrowser } from './operational-proof-helpers';
import type { StackUser } from './stack';

// Web M11 — account and onboarding, U01–U14, U23, U25, U26, U28 and U31. Every case owns a fresh lotérica.

const menu = (page: Page, name: string) =>
  page.getByRole('button', { name: new RegExp(`^Conta de ${name}`) });

/** The server's own answer to a request, read through the API as a separate person. */
async function serverMessages(run: () => Promise<unknown>): Promise<string[]> {
  try {
    await run();
  } catch (error) {
    if (isApiError(error)) return [...error.errorMessages];
    throw error;
  }
  throw new Error('The request was expected to be refused.');
}

async function invited(f: TeamFixture, label: string, role: 'Member' | 'Manager' | 'Admin') {
  const login = person(f.prefix, label);
  await postInvitation({ email: login.email, role }, { client: await f.api() });
  return { login, link: await nextLink(f.state, login.email, f.seen) };
}

/** The lotéricas a person belongs to, read through the API as a separate client. */
async function branchIdsOf(f: TeamFixture, user: StackUser): Promise<string[]> {
  const signedIn = (await postUserLogin(user, { client: anonymousClient(f.state) })).data;
  const mine = await getBranchMyBranches({
    client: tokenClient(f.state, signedIn.responseToken.token),
  });
  return mine.data.branches.map((branch) => branch.id).sort();
}

/**
 * After a lost answer the memberships are read and matched by the invited branch's id (v70): the
 * invited branch is confirmed, and Abrir opens exactly that branch, even beside a same-name twin.
 */
async function expectConfirmed(page: Page, branchName: string, invitedBranchId: string) {
  await expect(page.getByText(`Você agora faz parte de ${branchName}.`)).toBeVisible();
  await expect(page.getByText('Não encontramos este acesso ainda.')).toHaveCount(0);
  await page.getByRole('button', { name: `Abrir ${branchName}` }).click();
  await expect(page).toHaveURL(new RegExp(`/f/${invitedBranchId}/`));
}

/** No membership is the invited branch: no success and nothing to open, whatever the names say. */
async function expectAbsent(page: Page) {
  await expect(page.getByText('Não encontramos este acesso ainda.')).toBeVisible();
  await expect(page.getByText(/Você agora faz parte de/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Abrir / })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Ver minhas filiais' })).toBeVisible();
}

/** An account that only signs in with Google (created by accepting an invitation with it). */
async function googleOnly(f: TeamFixture, label: string) {
  const { login: account, link } = await invited(f, label, 'Member');
  const anonymous = anonymousClient(f.state);
  const challenge = (await postUserGoogleChallenge({ client: anonymous })).data;
  const { createHmac } = await import('node:crypto');
  const now = Math.floor(Date.now() / 1000);
  const claims = Buffer.from(
    JSON.stringify({
      Audience: 'lotero-web-fixture',
      Expiry: now + 120,
      Email: account.email,
      Subject: account.email,
      Nonce: challenge.nonce,
      Verified: true,
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', Buffer.from(f.state.googleKey!, 'hex'))
    .update(claims, 'ascii')
    .digest('base64url');
  await postUserGoogleSignIn(
    {
      challengeId: challenge.challengeId,
      state: challenge.state,
      idToken: `loto-web-test.${claims}.${signature}`,
      invitationToken: link.token,
      name: `Google ${label}`,
    },
    { client: anonymous },
  );
  return account;
}

test('[U01] Minha conta changes the name with and without a branch, and the shell shows it', async ({
  page,
}) => {
  const f = await teamFixture('U01');
  await login(page, f.state, f.owner);
  await expect(page).toHaveURL(new RegExp(`/f/${f.branchId}/`));
  await menu(page, 'Dona U01').click();
  await page.getByRole('menuitem', { name: 'Minha conta' }).click();
  await expect(page).toHaveURL(/\/conta$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Minha conta' })).toBeVisible();
  await expect(page.getByText(f.owner.email)).toBeVisible();
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Dona Renomeada U01');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Nome atualizado')).toBeVisible();
  await page.getByRole('link', { name: 'Voltar' }).click();
  await expect(page).toHaveURL(new RegExp(`/f/${f.branchId}/`));
  await expect(menu(page, 'Dona Renomeada U01')).toBeVisible();

  await page.goto(`${f.state.webUrl}/conta`);
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Dona Sem Filial U01');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Nome atualizado')).toBeVisible();
  await page.goto(`${f.base}/gestao/fila`);
  await expect(menu(page, 'Dona Sem Filial U01')).toBeVisible();
  const read = (await postUserLogin(f.owner, { client: anonymousClient(f.state) })).data;
  expect(read.name).toBe('Dona Sem Filial U01');
});

test('[U02] Alterar senha refuses a wrong current password verbatim, then ends every tab', async ({
  page,
  context,
}) => {
  const f = await teamFixture('U02');
  const other = await f.member('apoio', 'Member');
  const wrong = await serverMessages(() =>
    postUserLogin(
      { email: other.credentials.email, password: 'senha-errada-123' },
      { client: anonymousClient(f.state) },
    ),
  );
  await login(page, f.state, f.owner);
  const second = await context.newPage();
  await second.goto(`${f.base}/gestao/fila`);
  await expect(second.getByRole('main')).toBeVisible();

  await page.goto(`${f.state.webUrl}/conta/senha`);
  await page.getByLabel('Senha atual').fill('senha-errada-123');
  await page.getByLabel('Nova senha', { exact: true }).fill('nova-senha-u02-ok');
  await page.getByLabel('Repita a nova senha').fill('nova-senha-u02-ok');
  await page.getByRole('button', { name: 'Alterar senha', exact: true }).click();
  for (const message of wrong) await expect(page.getByText(message, { exact: true })).toBeVisible();
  await expect(page.getByLabel('Senha atual')).toHaveValue('');
  await expect(page.getByLabel('Senha atual')).toBeFocused();

  await page.getByLabel('Senha atual').fill(f.owner.password);
  await page.getByLabel('Nova senha', { exact: true }).fill('nova-senha-u02-ok');
  await page.getByLabel('Repita a nova senha').fill('nova-senha-u02-ok');
  await page.getByRole('button', { name: 'Alterar senha', exact: true }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.getByText('Senha alterada. Entre novamente com a nova senha.')).toBeVisible();
  await second.goto(`${f.base}/gestao/fila`);
  await expect(second).toHaveURL(/\/entrar/);
  await login(page, f.state, { email: f.owner.email, password: 'nova-senha-u02-ok' });
  await expect(page).toHaveURL(new RegExp(`/f/${f.branchId}/`));
});

test('[U03] Recuperar acesso answers the same for an existing and a missing e-mail and resends only on request', async ({
  page,
}) => {
  const f = await teamFixture('U03');
  const missing = `${f.prefix}-ninguem@example.invalid`;
  const before = await mailCount(f.state, f.owner.email);
  await page.goto(`${f.state.webUrl}/entrar`);
  await page.getByRole('link', { name: 'Esqueci minha senha' }).click();
  await expect(page).toHaveURL(/\/entrar\/esqueci-senha$/);
  const ask = async (email: string) => {
    await page.getByLabel('E-mail').fill(email);
    await page.getByRole('button', { name: 'Enviar link' }).click();
    await expect(page.getByRole('heading', { name: 'Pedido enviado' })).toBeVisible();
    return page.getByRole('status').first().innerText();
  };
  const existing = await ask(f.owner.email);
  await expect.poll(() => mailCount(f.state, f.owner.email)).toBe(before + 1);
  await page.waitForTimeout(1500);
  expect(await mailCount(f.state, f.owner.email)).toBe(before + 1);
  // Only an explicit resend asks again; within the server's recovery cooldown it sends no mail.
  const resend = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().includes('/forgot-password'),
  );
  await page.getByRole('button', { name: 'Enviar novamente' }).click();
  await resend;
  await expect(page.getByRole('heading', { name: 'Pedido enviado' })).toBeVisible();
  expect(await page.getByRole('status').first().innerText()).toBe(existing);

  await page.goto(`${f.state.webUrl}/entrar/esqueci-senha`);
  expect(await ask(missing)).toBe(existing);
  expect(await mailCount(f.state, missing)).toBe(0);
});

test('[U04] Recuperar acesso from Minha conta creates the password of a Google-only account', async ({
  page,
}) => {
  const f = await teamFixture('U04');
  const account = await googleOnly(f, 'google');
  await googleAs(page, f.state, () => account.email);
  await page.goto(`${f.state.webUrl}/entrar`);
  await page.getByRole('button', { name: 'Continuar com Google' }).click();
  await expect(page).not.toHaveURL(/\/entrar$/);
  await page.goto(`${f.state.webUrl}/conta`);
  await expect(page.getByText('Sem senha — esta conta entra com Google')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Alterar senha' })).toHaveCount(0);
  const seen = new Set<string>();
  await nextLink(f.state, account.email, seen).catch(() => null);
  await page.getByRole('button', { name: 'Receber link para criar senha' }).click();
  const email = page.getByLabel('E-mail');
  await expect(email).toHaveValue(account.email);
  await expect(email).not.toBeEditable();
  await page.getByRole('button', { name: 'Enviar link' }).click();
  await expect(page.getByRole('heading', { name: 'Pedido enviado' })).toBeVisible();
  const link = await nextLink(f.state, account.email, seen);
  await page.goto(link.url);
  await page.getByLabel('Nova senha', { exact: true }).fill('senha-criada-u04');
  await page.getByLabel('Repita a nova senha').fill('senha-criada-u04');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.getByText('Senha definida. Entre com a nova senha.')).toBeVisible();
  await login(page, f.state, { email: account.email, password: 'senha-criada-u04' });
});

async function resetLink(f: TeamFixture, user: StackUser, page: Page) {
  const seen = new Set<string>();
  for (let index = await mailCount(f.state, user.email); index > 0; index--)
    await nextLink(f.state, user.email, seen).catch(() => null);
  await page.goto(`${f.state.webUrl}/entrar/esqueci-senha`);
  await page.getByLabel('E-mail').fill(user.email);
  await page.getByRole('button', { name: 'Enviar link' }).click();
  await expect(page.getByRole('heading', { name: 'Pedido enviado' })).toBeVisible();
  return nextLink(f.state, user.email, seen);
}

test('[U05] Definir nova senha strips the token, ends other sessions and refuses the used link', async ({
  page,
}) => {
  const f = await teamFixture('U05');
  // Another device: its refresh session is revoked by the reset (its bearer token expires naturally).
  const elsewhere = (
    await postUserLogin(
      { email: f.owner.email, password: f.owner.password },
      { client: anonymousClient(f.state) },
    )
  ).data.responseToken;
  const link = await resetLink(f, f.owner, page);
  // This browser is signed in too, with a second tab open: the reset clears it, and both tabs leave.
  await login(page, f.state, f.owner);
  const second = await page.context().newPage();
  await second.goto(`${f.state.webUrl}/conta`);
  await expect(second.getByRole('textbox', { name: 'Nome', exact: true })).toBeVisible();
  await page.goto(link.url);
  await expect(page).toHaveURL(`${f.state.webUrl}/reset-password`);
  expect(await page.evaluate(() => window.location.hash)).toBe('');
  expect(await page.evaluate(() => history.length)).toBeGreaterThan(0);
  await page.getByLabel('Nova senha', { exact: true }).fill('senha-u05-nova');
  await page.getByLabel('Repita a nova senha').fill('senha-u05-nova');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(second).toHaveURL(/\/entrar/, { timeout: 20_000 });
  const jar = await page.context().cookies();
  expect(jar.filter((cookie) => /^__Host-loto-(id|rt|meta|b-)/.test(cookie.name))).toEqual([]);
  await second.close();
  await page.goBack();
  expect(page.url()).not.toContain('token');

  const renewed = await postUserRenewToken(
    { value: elsewhere.refreshToken },
    { client: tokenClient(f.state, elsewhere.token) },
  ).then(
    () => 'renewed',
    (error: unknown) => (isApiError(error) ? 'refused' : 'failed'),
  );
  expect(renewed).toBe('refused');

  await page.goto(link.url);
  await page.getByLabel('Nova senha', { exact: true }).fill('senha-u05-outra');
  await page.getByLabel('Repita a nova senha').fill('senha-u05-outra');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(
    page.getByText('O código é inválido, expirou ou já foi utilizado.', { exact: true }),
  ).toBeVisible();
  // Leaving in the app and coming Back finds no code held in memory.
  await page.getByRole('link', { name: 'Voltar para entrar' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/reset-password$/);
  await expect(page.getByText('Abra novamente o link recebido por e-mail.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar nova senha' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Abra novamente o link recebido por e-mail.')).toBeVisible();
  await login(page, f.state, { email: f.owner.email, password: 'senha-u05-nova' });
});

test('[U06] capability links refuse malformed, repeated, oversized and query-string tokens; 429 shows Retry-After', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const state = (await teamFixture('U06')).state;
  const token = 'A'.repeat(43);
  const cases: [string, string][] = [
    ['/reset-password', 'Abra novamente o link recebido por e-mail.'],
    ['/reset-password#token=curto', 'Este endereço não é um link de redefinição válido.'],
    [
      `/reset-password#token=${token}&token=${token}`,
      'Este endereço não é um link de redefinição válido.',
    ],
    [
      `/reset-password#token=${'b'.repeat(120)}`,
      'Este endereço não é um link de redefinição válido.',
    ],
    [`/reset-password?token=${token}`, 'Este endereço não é um link de redefinição válido.'],
    [`/invitation?token=${token}`, 'Este link de convite não é válido.'],
    [`/invitation#token=${token}&x=1`, 'Este link de convite não é válido.'],
  ];
  const sent = recordBff(page);
  for (const [address, message] of cases) {
    await page.goto(`${state.webUrl}${address}`);
    await expect(page.getByText(message).first()).toBeVisible();
    expect(new URL(page.url()).search + new URL(page.url()).hash).toBe('');
  }
  expect(sent.filter((line) => line.startsWith('POST'))).toEqual([]);

  // The capability budget is per client; spend it on a well-formed unknown token.
  // The API allows 120 capability requests a minute per client network (fixed in the API).
  let limited: { headers(): Record<string, string> } | null = null;
  await page.goto(`${state.webUrl}/reset-password#token=${token}`);
  for (let attempt = 0; attempt < 150 && limited === null; attempt++) {
    const response = await page.request.post(`${state.apiUrl}/user/reset-password`, {
      data: { token, newPassword: 'qualquer-senha-1' },
      failOnStatusCode: false,
    });
    if (response.status() === 429) limited = response;
  }
  expect(limited, 'the capability rate limit answered 429').not.toBeNull();
  await page.getByLabel('Nova senha', { exact: true }).fill('qualquer-senha-1');
  await page.getByLabel('Repita a nova senha').fill('qualquer-senha-1');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page.getByText(/aguardar cerca de \d+ segundos/)).toBeVisible();
  // The budget is shared by every later case on this host: wait the window out.
  const wait = Number(limited?.headers()['retry-after'] ?? '60');
  await page.waitForTimeout((Number.isFinite(wait) ? wait + 1 : 61) * 1000);
});

test('[U07] a lost reset answer is unconfirmed; the new password signs in and nothing is sent twice', async ({
  page,
}) => {
  const f = await teamFixture('U07');
  const link = await resetLink(f, f.owner, page);
  await page.goto(link.url);
  const sent = recordBff(page);
  await loseBffAnswer(page, '/bff/api/user/reset-password', 'POST');
  await page.getByLabel('Nova senha', { exact: true }).fill('senha-u07-nova');
  await page.getByLabel('Repita a nova senha').fill('senha-u07-nova');
  await page.getByRole('button', { name: 'Salvar nova senha' }).click();
  await expect(page.getByRole('link', { name: 'Tente entrar com a nova senha' })).toBeVisible();
  expect(sent.filter((line) => line === 'POST /bff/api/user/reset-password')).toHaveLength(1);
  await page.getByRole('link', { name: 'Tente entrar com a nova senha' }).click();
  await login(page, f.state, { email: f.owner.email, password: 'senha-u07-nova' });
  expect(sent.filter((line) => line === 'POST /bff/api/user/reset-password')).toHaveLength(1);
});

test('[U08] Convite previews, creates the account and opens the branch only when asked', async ({
  page,
}) => {
  const f = await teamFixture('U08');
  const { login: guest, link } = await invited(f, 'novo', 'Member');
  await page.goto(link.url);
  await expect(page).toHaveURL(`${f.state.webUrl}/invitation`);
  await expect(
    page.getByRole('heading', { name: `Você foi convidado para ${f.branchName} como Membro.` }),
  ).toBeVisible();
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Pessoa Nova U08');
  await page.getByLabel('Senha', { exact: true }).fill(guest.password);
  await page.getByLabel('Repita a senha').fill(guest.password);
  await page.getByRole('button', { name: 'Criar conta e entrar' }).click();
  await expect(page.getByText(`Você agora faz parte de ${f.branchName}.`)).toBeVisible();
  await expect(page).toHaveURL(`${f.state.webUrl}/invitation`);
  await page.getByRole('button', { name: `Abrir ${f.branchName}` }).click();
  await expect(page).toHaveURL(new RegExp(`/f/${f.branchId}/`));
});

test('[U09] Convite with an existing account signs in and accepts; an existing member is refused verbatim', async ({
  page,
  browser,
}) => {
  const f = await teamFixture('U09');
  const existing = await f.member('antiga', 'Member');
  const second = await teamFixture('U09b');
  await postInvitation(
    { email: existing.credentials.email, role: 'Manager' },
    { client: await second.api() },
  );
  const link = await nextLink(f.state, existing.credentials.email, f.seen);
  await page.goto(link.url);
  await page.getByRole('tab', { name: 'Já tenho conta' }).click();
  await page.getByLabel('E-mail').fill(existing.credentials.email);
  await page.getByLabel('Senha', { exact: true }).fill(existing.credentials.password);
  await page.getByRole('button', { name: 'Entrar e aceitar' }).click();
  await expect(page.getByText(`Você agora faz parte de ${second.branchName}.`)).toBeVisible();

  // Convidar someone who already belongs to the lotérica: the screen shows the server's refusal.
  const ownerDevice = await browser.newContext();
  const owner = await ownerDevice.newPage();
  await login(owner, f.state, f.owner);
  await owner.goto(`${f.base}/gestao/membros?aba=convites`);
  await expect(owner.locator('main [aria-busy="true"]')).toHaveCount(0);
  await owner.getByRole('button', { name: 'Convidar' }).click();
  const dialog = owner.getByRole('dialog', { name: 'Convidar' });
  await dialog.getByLabel('E-mail').fill(existing.credentials.email);
  await dialog.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(
    owner.getByText('Esta pessoa já possui vínculo ativo com a lotérica.', { exact: true }),
  ).toBeVisible();
  await ownerDevice.close();
});

test('[U10] a Convite opened while signed in as another account offers Sair e usar outra conta', async ({
  page,
}) => {
  const f = await teamFixture('U10');
  const { login: guest, link } = await invited(f, 'convidada', 'Member');
  const other = await f.member('outra', 'Member');
  await login(page, f.state, other.credentials);
  await page.goto(link.url);
  await expect(page.getByText(`Você entrou como ${other.credentials.email}`)).toBeVisible();
  await page.getByRole('button', { name: 'Aceitar convite' }).click();
  await expect(
    page.getByText('Entre com a conta correspondente ao e-mail do convite.', { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aceitar convite' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sair e usar outra conta' }).click();
  await expect(page.getByRole('tab', { name: 'Criar conta com senha' })).toBeVisible();
  await expect(page).toHaveURL(`${f.state.webUrl}/invitation`);
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Convidada U10');
  await page.getByLabel('Senha', { exact: true }).fill(guest.password);
  await page.getByLabel('Repita a senha').fill(guest.password);
  await page.getByRole('button', { name: 'Criar conta e entrar' }).click();
  await expect(page.getByText(`Você agora faz parte de ${f.branchName}.`)).toBeVisible();
});

test('[U11] Convite can be declined after confirmation; replaced and declined links are unusable', async ({
  page,
}) => {
  const f = await teamFixture('U11');
  const { login: guest, link } = await invited(f, 'recusa', 'Member');
  await page.goto(link.url);
  await page.getByRole('button', { name: 'Recusar convite' }).click();
  const confirm = page.getByRole('dialog', { name: 'Recusar convite?' });
  await expect(confirm).toContainText('O convite deixará de valer.');
  await confirm.getByRole('button', { name: 'Recusar convite' }).click();
  await expect(page.getByText('Convite recusado.')).toBeVisible();
  await page.goto(link.url);
  await expect(page.getByRole('link', { name: 'Ir para entrar' })).toBeVisible();

  const { login: replaced, link: first } = await invited(f, 'substituida', 'Member');
  const api = await f.api();
  const pending = (
    await (
      await import('@loto/api')
    ).getInvitation({ Status: 'Pending', Page: 1, PageSize: 100 }, { client: api })
  ).data.items.find((row) => row.email === replaced.email)!;
  await (await import('@loto/api')).postInvitationIdReissue(pending.id, undefined, { client: api });
  await nextLink(f.state, replaced.email, f.seen);
  await page.goto(first.url);
  await expect(page.getByRole('link', { name: 'Ir para entrar' })).toBeVisible();
  void guest;
});

test('[U12] lost answers on register and accept are settled by reading memberships, never resent', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const f = await teamFixture('U12');
  const { login: guest, link } = await invited(f, 'perdida', 'Member');
  await page.goto(link.url);
  const sent = recordBff(page);
  await loseBffAnswer(page, '/bff/session/invitation', 'POST');
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Perdida U12');
  await page.getByLabel('Senha', { exact: true }).fill(guest.password);
  await page.getByLabel('Repita a senha').fill(guest.password);
  await page.getByRole('button', { name: 'Criar conta e entrar' }).click();
  await expect(page.getByText(/A conta pode já ter sido criada\./)).toBeVisible();
  expect(sent.filter((line) => line === 'POST /bff/session/invitation')).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Entrar para conferir' })).toBeVisible();
  // The server did create the account and the membership; nothing was sent twice.
  const created = (await postUserLogin(guest, { client: anonymousClient(f.state) })).data;
  const joined = (
    await getBranchMyBranches({ client: tokenClient(f.state, created.responseToken.token) })
  ).data;
  expect(JSON.stringify(joined)).toContain(f.branchId);
  expect(sent.filter((line) => line === 'POST /bff/session/invitation')).toHaveLength(1);
  expect(sent.filter((line) => line === 'POST /bff/api/invitation/accept')).toHaveLength(0);

  // Entrar para conferir signs in on this browser at once — the tab names the command whose answer
  // it lost — and reads the memberships instead of accepting again.
  await page.getByRole('button', { name: 'Entrar para conferir' }).click();
  await page.getByLabel('E-mail').fill(guest.email);
  await page.getByLabel('Senha', { exact: true }).fill(guest.password);
  await page.getByRole('button', { name: 'Entrar e aceitar' }).click();
  await expectConfirmed(page, f.branchName, f.branchId);
  expect(sent.filter((line) => line === 'POST /bff/session/invitation')).toHaveLength(1);
  expect(sent.filter((line) => line === 'POST /bff/api/invitation/accept')).toHaveLength(0);

  // Accept path, on another device: an existing account, signed in, whose accept answer is lost.
  const member = await f.member('aceita', 'Member');
  const other = await teamFixture('U12b');
  await postInvitation(
    { email: member.credentials.email, role: 'Member' },
    { client: await other.api() },
  );
  const acceptLink = await nextLink(f.state, member.credentials.email, f.seen);
  const device = await browser.newContext();
  const tab = await device.newPage();
  const accepts = recordBff(tab);
  await login(tab, f.state, member.credentials);
  await tab.goto(acceptLink.url);
  await loseBffAnswer(tab, '/bff/api/invitation/accept', 'POST');
  await tab.getByRole('button', { name: 'Aceitar convite' }).click();
  await tab.getByRole('button', { name: 'Verifique se você já tem acesso' }).click();
  await expectConfirmed(tab, other.branchName, other.branchId);
  expect(accepts.filter((line) => line === 'POST /bff/api/invitation/accept')).toHaveLength(1);
  await device.close();
  const mine = (
    await getBranchMyBranches({
      client: tokenClient(
        f.state,
        (await postUserLogin(member.credentials, { client: anonymousClient(f.state) })).data
          .responseToken.token,
      ),
    })
  ).data;
  expect(JSON.stringify(mine)).toContain(other.branchId);
});

test('[U25] two lotéricas with the same name: a lost accept is settled by the invited branch id', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const f = await teamFixture('U25');
  const twin = await teamFixture('U25b', { branchName: f.branchName });
  expect(twin.branchId).not.toBe(f.branchId);
  const accepts = (sent: string[]) =>
    sent.filter((line) => line === 'POST /bff/api/invitation/accept');

  // The accept never reaches the server: the person still belongs only to the first lotérica.
  const first = (await f.member('nao-chegou', 'Admin')).credentials;
  await postInvitation({ email: first.email, role: 'Admin' }, { client: await twin.api() });
  const firstLink = await nextLink(f.state, first.email, f.seen);
  const sent = recordBff(page);
  await login(page, f.state, first);
  await page.goto(firstLink.url);
  await dropBffRequest(page, '/bff/api/invitation/accept', 'POST');
  await page.getByRole('button', { name: 'Aceitar convite' }).click();
  await page.getByRole('button', { name: 'Verifique se você já tem acesso' }).click();
  await expectAbsent(page);
  expect(accepts(sent)).toHaveLength(1);
  expect(await branchIdsOf(f, first)).toEqual([f.branchId]);

  // The link still works, and an answered accept names its branch: Abrir opens the invited one.
  await page.goto(firstLink.url);
  await page.getByRole('button', { name: 'Aceitar convite' }).click();
  await expect(page.getByText(`Você agora faz parte de ${f.branchName}.`)).toBeVisible();
  await page.getByRole('button', { name: `Abrir ${f.branchName}` }).click();
  await expect(page).toHaveURL(new RegExp(`/f/${twin.branchId}/`));

  // The accept succeeds and only its answer is lost: the person belongs to both.
  const second = (await f.member('resposta-perdida', 'Admin')).credentials;
  await postInvitation({ email: second.email, role: 'Admin' }, { client: await twin.api() });
  const secondLink = await nextLink(f.state, second.email, f.seen);
  const device = await browser.newContext();
  const tab = await device.newPage();
  const sentThere = recordBff(tab);
  await login(tab, f.state, second);
  await tab.goto(secondLink.url);
  await loseBffAnswer(tab, '/bff/api/invitation/accept', 'POST');
  await tab.getByRole('button', { name: 'Aceitar convite' }).click();
  await tab.getByRole('button', { name: 'Verifique se você já tem acesso' }).click();
  await expectConfirmed(tab, f.branchName, twin.branchId);
  expect(accepts(sentThere)).toHaveLength(1);
  expect(await branchIdsOf(f, second)).toEqual([f.branchId, twin.branchId].sort());
  await device.close();
});

test('[U26] two lotéricas with the same name: a lost Criar conta is settled by the invited branch id', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const f = await teamFixture('U26');
  const twin = await teamFixture('U26b', { branchName: f.branchName });
  const create = async (target: Page, user: StackUser) => {
    await target.getByRole('textbox', { name: 'Nome', exact: true }).fill('Pessoa U26');
    await target.getByLabel('Senha', { exact: true }).fill(user.password);
    await target.getByLabel('Repita a senha').fill(user.password);
    await target.getByRole('button', { name: 'Criar conta e entrar' }).click();
    await target.getByRole('button', { name: 'Entrar para conferir' }).click();
    await target.getByLabel('E-mail').fill(user.email);
    await target.getByLabel('Senha', { exact: true }).fill(user.password);
  };
  const counts = (sent: string[]) => ({
    register: sent.filter((line) => line === 'POST /bff/session/invitation').length,
    accept: sent.filter((line) => line === 'POST /bff/api/invitation/accept').length,
  });

  // Criar conta never reaches the server, from someone who already has an account in the other one.
  const known = (await f.member('ja-tinha-conta', 'Member')).credentials;
  await postInvitation({ email: known.email, role: 'Member' }, { client: await twin.api() });
  const knownLink = await nextLink(f.state, known.email, f.seen);
  const sent = recordBff(page);
  await page.goto(knownLink.url);
  await dropBffRequest(page, '/bff/session/invitation', 'POST');
  await create(page, known);
  await page.getByRole('button', { name: 'Entrar e aceitar' }).click();
  await expectAbsent(page);
  expect(counts(sent)).toEqual({ register: 1, accept: 0 });
  expect(await branchIdsOf(f, known)).toEqual([f.branchId]);

  // Criar conta succeeds and only its answer is lost; the new person also joins the other one.
  const { login: guest, link } = await invited(twin, 'nova', 'Member');
  const device = await browser.newContext();
  const tab = await device.newPage();
  const sentThere = recordBff(tab);
  await tab.goto(link.url);
  await loseBffAnswer(tab, '/bff/session/invitation', 'POST');
  await create(tab, guest);
  expect(await branchIdsOf(f, guest)).toEqual([twin.branchId]);
  await postInvitation({ email: guest.email, role: 'Member' }, { client: await f.api() });
  const other = await nextLink(f.state, guest.email, twin.seen);
  const signedIn = (await postUserLogin(guest, { client: anonymousClient(f.state) })).data;
  await postInvitationAccept(
    { token: other.token },
    { client: tokenClient(f.state, signedIn.responseToken.token) },
  );
  await tab.getByRole('button', { name: 'Entrar e aceitar' }).click();
  await expectConfirmed(tab, f.branchName, twin.branchId);
  expect(counts(sentThere)).toEqual({ register: 1, accept: 0 });
  expect(await branchIdsOf(f, guest)).toEqual([f.branchId, twin.branchId].sort());
  await device.close();
});

test('[U28] after a lost Criar conta only the tab that lost it signs in at once; the lost session stays dead', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const f = await teamFixture('U28');
  const { login: guest, link } = await invited(f, 'recupera', 'Member');
  const other = await page.context().newPage();
  await other.goto(`${f.state.webUrl}/entrar`);
  const signIn = async (target: Page, password: string) => {
    await target.getByLabel('E-mail').fill(guest.email);
    await target.getByLabel('Senha', { exact: true }).fill(password);
    const answered = target.waitForResponse((response) =>
      response.url().endsWith('/bff/session/login'),
    );
    await target.getByRole('button', { name: 'Entrar', exact: true }).click();
    return (await answered).status();
  };
  await page.goto(link.url);
  const late = await loseBffAnswer(page, '/bff/session/invitation', 'POST');
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Pessoa U28');
  await page.getByLabel('Senha', { exact: true }).fill(guest.password);
  await page.getByLabel('Repita a senha').fill(guest.password);
  await page.getByRole('button', { name: 'Criar conta e entrar' }).click();
  await expect(page.getByText(/A conta pode já ter sido criada\./)).toBeVisible();
  const lostAt = Date.now();

  // A tab that lost nothing cannot tell whether the answer is on its way: still fenced.
  expect(await signIn(other, guest.password)).toBe(409);

  // This tab knows, even after a full page load; a mistyped password does not bring the fence back.
  await page.goto(`${f.state.webUrl}/entrar`);
  expect(await signIn(page, 'senha-errada-u28')).toBe(401);
  expect(await signIn(page, guest.password)).toBe(200);
  expect(Date.now() - lostAt).toBeLessThan(30_000);
  await expect(page).toHaveURL(new RegExp(`/f/${f.branchId}/`));

  // The lost answer's own cookies, arriving late, open nothing.
  const recovered = await page.context().cookies();
  expect(late.some((cookie) => cookie.name.startsWith('__Host-'))).toBe(true);
  await page.context().clearCookies();
  await page.context().addCookies(late);
  await other.goto(`${f.state.webUrl}/filiais`);
  await expect(other).toHaveURL(/\/entrar/);
  // The recovered session is untouched.
  await page.context().clearCookies();
  await page.context().addCookies(recovered);
  await page.goto(`${f.state.webUrl}/f/${f.branchId}/`);
  await expect(page).toHaveURL(new RegExp(`/f/${f.branchId}/`));
});

test('[U13] Continuar com Google on Login: an unknown account is refused, the link proof keeps its challenge', async ({
  page,
}) => {
  const f = await teamFixture('U13');
  let as = `${f.prefix}-desconhecida@example.invalid`;
  await googleAs(page, f.state, () => as);
  await page.goto(`${f.state.webUrl}/entrar`);
  await page.getByRole('button', { name: 'Continuar com Google' }).click();
  await expect(page.getByText('Não foi possível entrar com Google.')).toBeVisible();
  await expect(page).toHaveURL(/\/entrar$/);

  as = f.owner.email;
  const sent = recordBff(page);
  await page.getByRole('button', { name: 'Continuar com Google' }).click();
  await expect(page.getByRole('heading', { name: 'Confirme sua senha do Lotero' })).toBeVisible();
  await page.getByLabel('Senha', { exact: true }).fill('senha-errada-u13');
  await page.getByRole('button', { name: 'Confirmar senha e vincular' }).click();
  await expect(
    page.getByText('Confirme a senha atual para vincular esta conta ao Google.').first(),
  ).toBeVisible();
  await page.getByLabel('Senha', { exact: true }).fill(f.owner.password);
  await page.getByRole('button', { name: 'Confirmar senha e vincular' }).click();
  await expect(page).toHaveURL(new RegExp(`/f/${f.branchId}/`));
  expect(sent.filter((line) => line === 'POST /bff/session/google/challenge')).toHaveLength(1);
});

test('[U14] Continuar com Google on Convite creates the account; another Google e-mail is refused', async ({
  page,
}) => {
  const f = await teamFixture('U14');
  const { login: guest, link } = await invited(f, 'google', 'Member');
  let as = `${f.prefix}-outra@example.invalid`;
  await googleAs(page, f.state, () => as);
  await page.goto(link.url);
  await page.getByRole('tab', { name: 'Continuar com Google' }).click();
  await page.getByLabel('Seu nome').fill('Pessoa Google U14');
  await page.getByRole('tabpanel').getByRole('button', { name: 'Continuar com Google' }).click();
  await expect(
    page.getByText('Entre com a conta correspondente ao e-mail do convite.', { exact: true }),
  ).toBeVisible();
  as = guest.email;
  await page.getByRole('tabpanel').getByRole('button', { name: 'Continuar com Google' }).click();
  await expect(page.getByText(`Você agora faz parte de ${f.branchName}.`)).toBeVisible();
  await page.goto(`${f.state.webUrl}/conta`);
  await expect(page.getByText('Sem senha — esta conta entra com Google')).toBeVisible();
});

test('[U31] Continuar com Google on Convite: a lost answer is settled by signing in, and the link proof stands alone', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const f = await teamFixture('U31');
  const sentTokens = (target: Page) => {
    const tokens: (string | null)[] = [];
    target.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/bff/session/google'))
        tokens.push((request.postDataJSON() as { invitationToken: string | null }).invitationToken);
    });
    return tokens;
  };
  const begin = async (target: Page, url: string, name: string) => {
    await target.goto(url);
    await target.getByRole('tab', { name: 'Continuar com Google' }).click();
    await target.getByLabel('Seu nome').fill(name);
    await target
      .getByRole('tabpanel')
      .getByRole('button', { name: 'Continuar com Google' })
      .click();
  };
  const confer = (target: Page) =>
    target.getByRole('button', { name: 'Entrar com Google para conferir' });

  // The account is created and only the answer is lost: the invitation is not sent again.
  const { login: guest, link } = await invited(f, 'google-perdida', 'Member');
  await googleAs(page, f.state, () => guest.email);
  const tokens = sentTokens(page);
  await loseBffAnswer(page, '/bff/session/google', 'POST');
  await begin(page, link.url, 'Pessoa Google U31');
  await expect(page.getByText(/O convite pode já ter sido usado\./)).toBeVisible();
  await expect(page.getByRole('tabpanel').getByLabel('Seu nome')).toHaveCount(0);
  await confer(page).click();
  await expectConfirmed(page, f.branchName, f.branchId);
  expect(tokens).toEqual([link.token, null]);

  // Nothing reached the server and the account does not exist: the refusal brings the invitation back.
  const { login: other, link: otherLink } = await invited(f, 'google-nao-chegou', 'Member');
  const device = await browser.newContext();
  const tab = await device.newPage();
  await googleAs(tab, f.state, () => other.email);
  await dropBffRequest(tab, '/bff/session/google', 'POST');
  await begin(tab, otherLink.url, 'Outra Google U31');
  await confer(tab).click();
  await tab.getByRole('button', { name: 'Tentar o convite de novo' }).click();
  await tab.getByRole('tabpanel').getByRole('button', { name: 'Continuar com Google' }).click();
  await expect(tab.getByText(`Você agora faz parte de ${f.branchName}.`)).toBeVisible();
  await device.close();

  // An existing password account: the proof step replaces the name and the choices, and cancels back.
  const twin = await teamFixture('U31b');
  const known = (await f.member('com-senha', 'Member')).credentials;
  await postInvitation({ email: known.email, role: 'Member' }, { client: await twin.api() });
  const knownLink = await nextLink(f.state, known.email, f.seen);
  const second = await browser.newContext();
  const proofPage = await second.newPage();
  await googleAs(proofPage, f.state, () => known.email);
  await begin(proofPage, knownLink.url, 'Com Senha U31');
  const proof = proofPage.getByRole('heading', { name: 'Confirme sua senha do Lotero' });
  await expect(proof).toBeFocused();
  await expect(proofPage.getByLabel('Seu nome')).toHaveCount(0);
  await expect(proofPage.getByRole('tab')).toHaveCount(0);
  await expect(proofPage.getByRole('button', { name: 'Recusar convite' })).toHaveCount(0);
  await proofPage.getByRole('button', { name: 'Cancelar' }).click();
  await expect(proofPage.getByRole('tab')).toHaveCount(3);
  await expect(proofPage.getByLabel('Seu nome')).toHaveValue('Com Senha U31');
  await proofPage
    .getByRole('tabpanel')
    .getByRole('button', { name: 'Continuar com Google' })
    .click();
  await proofPage.getByLabel('Senha', { exact: true }).fill(known.password);
  await proofPage.getByRole('button', { name: 'Confirmar senha e vincular' }).click();
  await expect(proofPage.getByText(`Você agora faz parte de ${twin.branchName}.`)).toBeVisible();
  expect(await branchIdsOf(f, known)).toEqual([f.branchId, twin.branchId].sort());
  await second.close();
});

test('[U23] two tabs and Sair; a real renewal keeps typed input; a role change closes an open dialog', async ({
  page,
  context,
  browser,
}) => {
  const f = await teamFixture('U23');
  const manager = await f.member('gerente', 'Manager');
  await login(page, f.state, f.owner);

  // Typed input in an open dialog survives a renewal of this browser's session.
  await page.goto(`${f.base}/gestao/membros?aba=convites`);
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Convidar' }).click();
  const invite = page.getByRole('dialog', { name: 'Convidar' });
  await invite.getByLabel('E-mail').fill('digitado-u23@example.invalid');
  await renewThroughBrowser(page, {
    state: f.state,
    branch: { branchId: f.branchId },
  } as unknown as Parameters<typeof renewThroughBrowser>[1]);
  await expect(invite.getByLabel('E-mail')).toHaveValue('digitado-u23@example.invalid');
  await page.keyboard.press('Escape');
  // Typed input is never dropped silently: closing asks first.
  await invite.getByRole('button', { name: 'Descartar e fechar' }).click();
  await expect(invite).toHaveCount(0);

  // On another device, a Manager's open Convidar dialog closes when the role changes.
  const managerDevice = await browser.newContext();
  const managerPage = await managerDevice.newPage();
  await login(managerPage, f.state, manager.credentials);
  await managerPage.goto(`${f.base}/gestao/membros?aba=convites`);
  await expect(managerPage.locator('main [aria-busy="true"]')).toHaveCount(0);
  await managerPage.getByRole('button', { name: 'Convidar' }).click();
  await expect(managerPage.getByRole('dialog', { name: 'Convidar' })).toBeVisible();
  const row = (await getBranchUsers({ client: await f.api() })).data.branchUsers.find(
    (item) => item.userId === manager.userId,
  )!;
  await putBranchUsersBranchUserIdRole(row.id, { role: 'Member' }, { client: await f.api() });
  await managerPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(managerPage.getByRole('dialog', { name: 'Convidar' })).toHaveCount(0);
  await managerDevice.close();

  // Two tabs: Sair in one ends the other.
  const second = await context.newPage();
  await second.goto(`${f.state.webUrl}/conta`);
  await expect(second.getByRole('textbox', { name: 'Nome', exact: true })).toBeVisible();
  await menu(page, 'Dona U23').click();
  await page.getByRole('menuitem', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/entrar/);
  await expect(second).toHaveURL(/\/entrar/, { timeout: 20_000 });
});
