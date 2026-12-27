import { randomUUID, createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import {
  getBranchMyBranches,
  getReportEmployeeStatement,
  getSessionSessionIdReview,
  postInvitation,
  postInvitationRegister,
  postPeoplePayCategory,
  postPeoplePayItem,
  postUserLogin,
  postUserRenewToken,
  putTimeentry,
} from '@loto/api';
import {
  anonymousClient,
  googleAs,
  login,
  loseBffAnswer,
  mailCount,
  nextLink,
  person,
  recordBff,
  teamFixture,
  tokenClient,
} from './account-helpers';
import { action, axeViolations, field, press, rowOf, loaded } from './admin-helpers';
import {
  finishSyntheticSession,
  operationalFixture,
  startSyntheticSession,
  submitSyntheticCount,
} from './operational-fixtures';
import { readState, type StackState } from './stack';

const endpoint = '/bff/session/delete-account';
const password = (page: Page) => page.getByLabel('Senha atual');
async function open(page: Page, state: StackState) {
  await page.goto(state.webUrl + '/conta');
  await page.getByRole('link', { name: 'Excluir conta', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Excluir conta', exact: true })).toBeVisible();
}
async function confirm(page: Page, value: string) {
  await password(page).fill(value);
  await press(page, 'Continuar');
  const answer = page.waitForResponse((r) => r.url().endsWith(endpoint));
  await press(page, 'Excluir definitivamente');
  return answer;
}
async function finished(page: Page) {
  await expect(page).toHaveURL(/\/entrar/);
  await expect(page.getByText('Conta excluída. Todos os acessos foram encerrados.')).toBeVisible();
}

for (const google of [false, true]) {
  test(
    google ? '[P02] Google-only proof ends access' : '[P01] Password proof ends access',
    async ({ page, context }) => {
      const f = await teamFixture(google ? 'P02' : 'P01');
      const user = google
        ? person(f.prefix, 'google')
        : (await f.member('member', 'Member')).credentials;
      if (google) {
        await postInvitation({ email: user.email, role: 'Member' }, { client: await f.api() });
        const link = await nextLink(f.state, user.email, f.seen);
        await googleAs(page, f.state, () => user.email);
        await page.goto(link.url);
        await page.getByRole('tab', { name: 'Continuar com Google' }).click();
        await page.getByLabel('Seu nome').fill('Pessoa Google');
        await press(page.getByRole('tabpanel'), 'Continuar com Google');
        await expect(page.getByText('Você agora faz parte de ' + f.branchName + '.')).toBeVisible();
      } else await login(page, f.state, user);
      const second = await context.newPage();
      await second.goto(f.state.webUrl + '/conta');
      await expect(second.getByText(user.email, { exact: true })).toBeVisible();
      const refresh = (await context.cookies()).find((c) => c.name === '__Host-loto-rt')!.value;
      const before = await mailCount(f.state, user.email);
      await open(page, f.state);
      if (google) {
        await press(page, 'Confirmar com Google');
        await press(page, 'Excluir definitivamente');
      } else expect((await confirm(page, user.password)).status()).toBe(200);
      await finished(page);
      await expect(second).toHaveURL(/\/entrar/);
      await expect.poll(() => mailCount(f.state, user.email)).toBe(before + 1);
      const client = anonymousClient(f.state);
      await expect(
        postUserRenewToken({ value: decodeURIComponent(refresh) }, { client }),
      ).rejects.toMatchObject({ status: 401 });
      if (google) {
        const response = page.waitForResponse((r) => r.url().endsWith('/bff/session/google'));
        await press(page, 'Continuar com Google');
        expect((await response).status()).toBe(401);
      } else await expect(postUserLogin(user, { client })).rejects.toMatchObject({ status: 401 });
    },
  );
}

test('[P03] last Admin promotes another member', async ({ page }) => {
  test.setTimeout(120000);
  const f = await teamFixture('P03', {
    checkerRole: 'Member',
    secondShop: await teamFixture('P03other'),
  });
  await login(page, f.state, f.owner);
  await open(page, f.state);
  expect((await confirm(page, f.owner.password)).status()).toBe(409);
  const members = page.getByRole('link', { name: 'Abrir Membros em ' + f.branchName });
  await expect(members).toHaveAttribute('href', '/f/' + f.branchId + '/gestao/membros');
  await sweep(page, 'recusa');
  await members.click();
  await expect(page).toHaveURL(f.base + '/gestao/membros');
  await action(page, 'Alterar função', 'Conferente P03').click();
  await page.getByRole('radio', { name: /^Administrador/ }).check();
  await press(page.getByRole('dialog'), 'Salvar');
  await expect(page.getByText('Conferente P03 agora é Administrador.')).toBeVisible();
  await open(page, f.state);
  await confirm(page, f.owner.password);
  await finished(page);
});

test('[P04] active custody blocks until finished', async ({ page }) => {
  const f = await operationalFixture('P04');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id);
  await login(page, f.state, f.operator.credentials);
  await open(page, f.state);
  expect((await confirm(page, f.operator.credentials.password)).status()).toBe(409);
  await page.getByRole('link', { name: 'Abrir Meu turno' }).click();
  await expect(page).toHaveURL(f.base + '/turno/hoje');
  await page.goto(f.base + '/fechamentos/' + session.id);
  await press(page, 'Encerrar turno');
  await expect
    .poll(
      async () =>
        (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.custody
          .custodyState,
    )
    .toBe('Finished');
  await open(page, f.state);
  await confirm(page, f.operator.credentials.password);
  await finished(page);
});

test('[P05] wrong proof consumes the failure budget', async ({ page }) => {
  const f = await teamFixture('P05');
  await login(page, f.state, f.owner);
  await open(page, f.state);
  for (let i = 0; i < 5; i++) {
    const answer = await confirm(page, 'senha-incorreta');
    expect(answer.status()).toBe(400);
    const body = (await answer.json()) as { errorMessages: string[] };
    await expect(page.getByText(body.errorMessages[0]!, { exact: true })).toBeVisible();
  }
  const blocked = await confirm(page, f.owner.password);
  expect(blocked.status()).toBe(429);
  expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0);
  await expect(page.getByText(/O servidor sugere aguardar/)).toBeVisible();
});

test('[P06] lost answer is checked without replay', async ({ page }) => {
  test.setTimeout(120000);
  const f = await teamFixture('P06');
  await login(page, f.state, f.owner);
  await open(page, f.state);
  const calls = recordBff(page);
  const hash = createHash('sha256')
    .update(f.ownerUserId + '\n' + f.owner.email)
    .digest('hex');
  const draft = 'loto:draft:v1:' + hash + ':' + f.branchId + ':form';
  const op = 'loto:op:v1:' + hash + ':' + f.branchId + ':test';
  await page.evaluate(
    ({ draft, op }) => {
      localStorage.setItem(draft, JSON.stringify({ v: 1, data: { notes: 'Exemplo' } }));
      localStorage.setItem(
        op,
        JSON.stringify({
          v: 1,
          operation: 'close',
          payloadJson: '{}',
          key: crypto.randomUUID(),
          firstDispatchAfterMs: Date.now(),
          status: 'uncertain',
          dispatches: 1,
          everUncertain: true,
          messages: [],
        }),
      );
    },
    { draft, op },
  );
  await password(page).fill(f.owner.password);
  await press(page, 'Continuar');
  await press(page, 'Excluir definitivamente');
  await expect(page.getByText(/Há uma operação sem resultado confirmado/)).toBeVisible();
  expect(calls.filter((c) => c === 'POST ' + endpoint)).toHaveLength(0);
  // Simulate resolution by the original command screen.
  await page.evaluate((key) => localStorage.removeItem(key), op);
  await loseBffAnswer(page, endpoint, 'POST');
  await password(page).fill(f.owner.password);
  await press(page, 'Continuar');
  await press(page, 'Excluir definitivamente');
  await expect(page).toHaveURL(/\/entrar/);
  await expect(page.getByRole('button', { name: 'Verificar o resultado' })).toBeEnabled();
  expect(await page.evaluate((key) => localStorage.getItem(key), draft)).not.toBeNull();
  await sweep(page, 'incerto');
  await press(page, 'Verificar o resultado');
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), draft)).toBeNull();
  await finished(page);
  expect(calls.filter((c) => c === 'POST ' + endpoint)).toHaveLength(1);
  expect(calls.filter((c) => c.endsWith('/user/deletion-receipt'))).toHaveLength(1);
});

test('[P07] close, hours, pay and employee name survive', async ({ page, browser }) => {
  const f = await operationalFixture('P07');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id, f.operator, 10);
  await finishSyntheticSession(f, session.id);
  const operatorId = f.operator.operatorId!;
  const client = f.verifier.client;
  const date = f.today;
  const Year = Number(date.slice(0, 4)),
    Month = Number(date.slice(5, 7));
  await putTimeentry(
    {
      operatorId,
      date,
      status: 'Present',
      segments: [{ id: null, clockIn: date + 'T08:00:00', clockOut: date + 'T12:00:00' }],
    },
    undefined,
    { client },
  );
  const category = (
    await postPeoplePayCategory(
      {
        name: 'Adicional P07',
        kind: 'Addition',
        postedOn: date,
        reason: 'Categoria',
        evidence: 'Teste local',
      },
      { 'Idempotency-Key': randomUUID() },
      { client },
    )
  ).data;
  await postPeoplePayItem(
    {
      operatorId,
      categoryId: category.id,
      sourceMonth: date.slice(0, 7) + '-01',
      sourceDate: date,
      amount: 50,
      kind: 'Addition',
      postedOn: date,
      reason: 'Adicional',
      evidence: 'Teste local',
    },
    { 'Idempotency-Key': randomUUID() },
    { client },
  );
  const statement = async () =>
    (await getReportEmployeeStatement({ OperatorId: operatorId, Year, Month }, { client })).data;
  const before = await statement();
  expect(before.recordedPaySignedTotal).toBe(50);
  expect(before.attendance.totalHours).toBe(4);
  await login(page, f.state, f.operator.credentials);
  await open(page, f.state);
  await confirm(page, f.operator.credentials.password);
  await finished(page);
  const after = await statement();
  expect(after.sessions).toEqual(before.sessions);
  expect(after.attendance).toEqual(before.attendance);
  expect(after.recordedPaySignedTotal).toBe(before.recordedPaySignedTotal);
  expect(after.operatorName).toBe(before.operatorName);
  const review = (await getSessionSessionIdReview(session.id, { client })).data;
  expect(JSON.stringify(review)).toContain('Conta excluída');
  const manager = await browser.newPage();
  try {
    await login(manager, f.state, f.manager.credentials);
    await manager.goto(f.base + '/gestao/membros');
    await loaded(manager);
    await expect(rowOf(manager, 'revisor P07')).toBeVisible();
    await expect(manager.getByRole('main')).not.toContainText(f.operator.credentials.email);
    await expect(rowOf(manager, before.operatorName)).toHaveCount(0);
    await manager.goto(f.base + '/gestao/operadores');
    await expect(rowOf(manager, before.operatorName)).toContainText('Sem login');
    await manager.goto(f.base + '/gestao/fila?data=' + date);
    const reviewLink = manager.getByRole('link', {
      name: f.cashboxes[0]!.name + ' · Conferir',
      exact: true,
    });
    await expect(reviewLink).toBeVisible();
    await expect(manager.getByRole('main')).not.toContainText(f.operator.credentials.email);
    await reviewLink.click();
    await expect(manager.getByRole('main')).toContainText(before.operatorName);
    await manager.goto(
      f.base + '/relatorios/funcionarios/' + operatorId + '?ano=' + Year + '&mes=' + Month,
    );
    await expect(manager.getByRole('main')).toContainText(before.operatorName);
    await press(manager, 'Visualizar impressão');
    await expect(
      manager.frameLocator('[data-testid="print-preview"]').locator('body'),
    ).toContainText(before.operatorName);
  } finally {
    await manager.close();
  }
});

test('[P08] reinvitation gives a new principal with only the new branch', async ({ page }) => {
  const f = await teamFixture('P08'),
    dest = await teamFixture('P08B');
  const old = await f.member('member', 'Member');
  await login(page, f.state, old.credentials);
  await open(page, f.state);
  await confirm(page, old.credentials.password);
  await finished(page);
  await postInvitation(
    { email: old.credentials.email, role: 'Member' },
    { client: await dest.api() },
  );
  const link = await nextLink(f.state, old.credentials.email, f.seen);
  const result = (
    await postInvitationRegister(
      { token: link.token, name: 'Nova pessoa', password: old.credentials.password },
      { client: anonymousClient(f.state) },
    )
  ).data;
  expect(result.userId).not.toBe(old.userId);
  const mine = await getBranchMyBranches({
    client: tokenClient(f.state, result.responseToken.token),
  });
  expect(mine.data.branches.map((row) => row.id)).toEqual([dest.branchId]);
});

test('[P09] public guidance leads to sign-in and deletion', async ({ page }) => {
  const f = await teamFixture('P09');
  await page.goto(f.state.webUrl + '/entrar');
  for (const name of ['Privacidade', 'Suporte', 'Excluir conta']) {
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page.getByRole('main')).toContainText(
      name === 'Excluir conta' ? 'O que será apagado' : 'suporte@example.invalid',
    );
    if (name !== 'Excluir conta')
      await page.getByRole('link', { name: 'Entrar', exact: true }).click();
  }
  await page.getByRole('link', { name: 'Acessar minha conta' }).click();
  await expect(page).toHaveURL(/\/entrar/);
  await page.getByLabel('E-mail').fill(f.owner.email);
  await page.getByLabel('Senha', { exact: true }).fill(f.owner.password);
  await press(page, 'Entrar');
  await expect(page).toHaveURL(/\/conta\/excluir/);
});

test('[P10] association documents are direct, path-limited and optional', async ({ request }) => {
  const state = await readState();
  const paths = ['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json'];
  for (const route of paths) {
    const response = await request.get(state.webUrl + route, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/json');
    expect(response.headers()['set-cookie']).toBeUndefined();
    const data = await response.json();
    if (route.endsWith('json')) {
      expect(data[0].target.package_name).toBe('com.example.lotero.development');
      expect(
        data[0].relation_extensions['delegate_permission/common.handle_all_urls']
          .dynamic_app_link_components,
      ).toEqual([{ '/': '/invitation' }, { '/': '/reset-password' }, { '/': '*', exclude: true }]);
    } else {
      expect(data.applinks.details).toEqual([
        {
          appIDs: ['ABCDE12345.com.example.lotero.development'],
          components: [{ '/': '/invitation' }, { '/': '/reset-password' }],
        },
      ]);
    }
  }
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback port');
  const port = address.port;
  server.close();
  await once(server, 'close');
  const child = spawn(
    process.execPath,
    [
      '--conditions=react-server',
      'tooling/run-next.mjs',
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(port),
    ],
    {
      env: {
        ...process.env,
        LOTO_WEB_E2E_FIXTURES: '1',
        LOTO_API_BASE_URL: state.apiUrl,
        LOTO_COMPANY_NAME: 'Teste',
        LOTO_COMPANY_CNPJ: '00.000.000/0001-00',
        LOTO_COMPANY_ADDRESS: 'Rua',
        LOTO_SUPPORT_EMAIL: 'suporte@example.invalid',
        LOTO_APPLE_TEAM_ID: '',
        LOTO_APPLE_BUNDLE_IDS: '',
        LOTO_ANDROID_APPS: '',
      },
      stdio: 'ignore',
    },
  );
  const closed = once(child, 'close');
  try {
    for (const route of paths) {
      await expect
        .poll(async () =>
          request.get('http://127.0.0.1:' + port + route, { maxRedirects: 0 }).then(
            (r) => r.status(),
            () => 0,
          ),
        )
        .toBe(404);
    }
  } finally {
    child.kill('SIGTERM');
    await closed;
  }
});

async function sweep(page: Page, name: string) {
  const captures = process.env.LOTO_WEB_E2E_SCREENSHOTS;
  if (captures) await mkdir(captures, { recursive: true, mode: 0o700 });

  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  for (const width of [375, 900, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const size of [100, 200]) {
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = value + '%';
      }, size);
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await expect
          .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
          .toBe(colorScheme);
        const label = 'privacy-' + name + '-' + width + '-' + size + '-' + colorScheme;
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          label,
        ).toBe(true);
        await axeViolations(page, label);
        if (captures)
          await page.screenshot({ path: path.join(captures, label + '.png'), fullPage: true });
      }
    }
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
}

test('[P11] keyboard, both themes, narrow and large text', async ({ page }) => {
  test.setTimeout(420000);
  const f = await teamFixture('P11');
  const check = (name: string) => sweep(page, name);
  for (const route of ['entrar', 'privacidade', 'suporte', 'excluir-conta']) {
    await page.goto(f.state.webUrl + '/' + route);
    await check(route);
  }
  await login(page, f.state, f.owner);
  await page.goto(f.state.webUrl + '/conta');
  const link = page.getByRole('link', { name: 'Excluir conta', exact: true });
  await expect(link).toBeVisible();
  await check('conta');
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(password(page)).toBeVisible();
  await check('excluir');
  await password(page).focus();
  await page.keyboard.type(f.owner.password);
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('heading', { name: 'Excluir sua conta definitivamente?' }),
  ).toBeFocused();
  await check('confirmar');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Cancelar', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(password(page)).toHaveValue('');
  await confirm(page, f.owner.password);
  await finished(page);

  await login(page, f.state, f.checker);
  await page.goto(f.base + '/gestao/membros?aba=convites');
  await field(page, 'Situação').selectOption('Accepted');
  await expect(page.getByText('Conta excluída', { exact: true })).toBeVisible();
  await check('convites');

  await login(page, f.state, f.state.users.operator);
  await page.goto(f.state.webUrl + '/plataforma');
  await page.getByLabel('Consultar por código').fill(f.onboardingId);
  await press(page, 'Consultar');
  await expect(page.getByRole('heading', { name: f.branchName, exact: true })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: 'Conta excluída' })).toBeVisible();
  await check('plataforma');
});
