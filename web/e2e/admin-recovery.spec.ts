import { mkdir } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  createApiClient,
  getAccount,
  getClient,
  getOperator,
  getProduct,
  getSessionSessionIdReview,
  getTransaction,
  getTransactionType,
  postBranchSession,
  postHoliday,
  postInvitation,
  postInvitationRegister,
  postPlatformOnboarding,
  postUserLogin,
} from '@loto/api';
import {
  action,
  adminRoutes,
  axeViolations,
  clippedRegions,
  confirmed,
  dialog,
  field,
  loaded,
  loseAnswer,
  opened,
  press,
  recordWrites,
  rowOf,
} from './admin-helpers';
import {
  capturedCapability,
  joinBranch,
  operationalFixture,
  productLogin,
} from './operational-fixtures';
import {
  changeRole,
  keyboardPress,
  keyboardReach,
  renewThroughBrowser,
} from './operational-proof-helpers';
import { readState } from './stack';

test('[A14] a lost response and a failed reread on a create and on an edit never write twice', async ({
  page,
}) => {
  const f = await operationalFixture('A14');
  const clients = async () => (await getClient({ client: f.verifier.client })).data.clients;
  const operators = async () => (await getOperator({ client: f.verifier.client })).data.operators;
  await productLogin(page, f, f.manager, '/clientes');
  await loaded(page);
  const writes = recordWrites(page);
  const refuseReads = async (pathname: string) => {
    let refusing = true;
    await page.route(`**/bff/api${pathname}`, (route) =>
      refusing && route.request().method() === 'GET'
        ? route.fulfill({ status: 503, json: { errorMessages: [] } })
        : route.fallback(),
    );
    return () => {
      refusing = false;
    };
  };

  await press(page, 'Adicionar cliente');
  const create = dialog(page, 'Adicionar cliente');
  await field(create, 'Nome').fill('Cliente sem resposta');
  await field(create, 'Telefone').fill('11955556666');
  await loseAnswer(page, '/client', 'POST');
  const allowClients = await refuseReads('/client');
  await press(create, 'Salvar');
  await expect(create.getByText('Resultado não confirmado')).toBeVisible();
  await expect(create.getByRole('button', { name: 'Salvar', exact: true })).toBeDisabled();
  await press(create, 'Verificar o resultado');
  await expect(create.getByText(/Não foi possível ler os dados agora/)).toBeVisible();
  await expect(field(create, 'Nome')).toHaveValue('Cliente sem resposta');
  await expect(create.getByRole('button', { name: 'Salvar', exact: true })).toBeDisabled();
  allowClients();
  await press(create, 'Verificar o resultado');
  await confirmed(page, 'Cliente cadastrado.');
  await expect(rowOf(page, 'Cliente sem resposta')).toBeVisible();
  expect(writes).toEqual(['POST /client']);
  expect((await clients()).filter((row) => row.name === 'Cliente sem resposta')).toHaveLength(1);
  await page.unrouteAll({ behavior: 'wait' });

  await opened(page, f, '/gestao/operadores');
  const target = (await operators()).find((row) => row.name === 'Operador inicial A14')!;
  await action(page, 'Editar', target.name).click();
  const edit = dialog(page, `Editar ${target.name}`);
  await field(edit, 'Nome').fill('Operador renomeado');
  await loseAnswer(page, `/operator/${target.id}`, 'PUT');
  const allowOperators = await refuseReads('/operator');
  await press(edit, 'Salvar');
  await expect(edit.getByText('Resultado não confirmado')).toBeVisible();
  await press(edit, 'Verificar o resultado');
  await expect(edit.getByText(/Não foi possível ler os dados agora/)).toBeVisible();
  allowOperators();
  await press(edit, 'Verificar o resultado');
  await confirmed(page, 'Operador salvo.');
  expect(writes).toEqual(['POST /client', `PUT /operator/${target.id}`]);
  expect((await operators()).find((row) => row.id === target.id)!.name).toBe('Operador renomeado');
  await page.unrouteAll({ behavior: 'wait' });

  // A write that never arrived: the reading shows it is absent, and only the person sends again.
  await action(page, 'Editar', 'Operador renomeado').click();
  const again = dialog(page, 'Editar Operador renomeado');
  await field(again, 'Nome').fill('Operador final');
  let dropped = false;
  await page.route(`**/bff/api/operator/${target.id}`, (route) => {
    if (dropped || route.request().method() !== 'PUT') return route.fallback();
    dropped = true;
    return route.abort('connectionreset');
  });
  await press(again, 'Salvar');
  await press(again, 'Verificar o resultado');
  await expect(again.getByText('A leitura atual não mostra esta alteração.')).toBeVisible();
  await expect(field(again, 'Nome')).toHaveValue('Operador final');
  expect(writes).toHaveLength(3);
  expect((await operators()).find((row) => row.id === target.id)!.name).toBe('Operador renomeado');
  await press(again, 'Salvar');
  await confirmed(page, 'Operador salvo.');
  expect(writes).toHaveLength(4);
  expect((await operators()).find((row) => row.id === target.id)!.name).toBe('Operador final');
});

test('[A15] renewal keeps typed input; a role change and a branch switch close dialogs and drop late replies', async ({
  page,
}) => {
  const a = await operationalFixture('A15-first');
  const b = await operationalFixture('A15-second');
  await joinBranch(b, a.manager, 'Manager');
  const named = async (f: typeof a, name: string) =>
    (await getOperator({ client: f.verifier.client })).data.operators.filter(
      (row) => row.name === name,
    );
  await productLogin(page, a, a.manager, '/gestao/operadores');
  await loaded(page);
  const form = dialog(page, 'Novo operador');
  await press(page, 'Novo operador');
  await field(form, 'Nome').fill('Digitado antes da renovação');
  await renewThroughBrowser(page, a);
  await expect(field(form, 'Nome')).toHaveValue('Digitado antes da renovação');
  await press(form, 'Salvar');
  await confirmed(page, 'Operador criado.');
  expect(await named(a, 'Digitado antes da renovação')).toHaveLength(1);

  const writes = recordWrites(page);
  await press(page, 'Novo operador');
  await field(form, 'Nome').fill('Nunca enviado');
  await changeRole(a, a.manager, 'Member');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('dialog', { name: 'Novo operador' })).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await named(a, 'Nunca enviado')).toHaveLength(0);
  await changeRole(a, a.manager, 'Manager');

  // The first branch confirms the write; its answer arrives after the person is in the second.
  await productLogin(page, a, a.manager, '/gestao/operadores');
  await loaded(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let state: 'idle' | 'held' | 'settled' = 'idle';
  await page.route('**/bff/api/operator', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const response = await route.fetch();
    state = 'held';
    await gate;
    await route.fulfill({ response }).catch(() => undefined);
    state = 'settled';
  });
  await press(page, 'Novo operador');
  await field(form, 'Nome').fill('Antes da troca');
  await press(form, 'Salvar');
  await expect.poll(() => state).toBe('held');
  // The open dialog keeps the page busy, so the switch happens by address, as from another link.
  await page.goto(`${b.base}/gestao/operadores`);
  await loaded(page);
  release();
  await expect.poll(() => state).toBe('settled');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText('Antes da troca');
  await expect(page.getByText('Operador criado.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Resultado não confirmado')).toHaveCount(0);
  expect(await named(a, 'Antes da troca')).toHaveLength(1);
  expect(await named(b, 'Antes da troca')).toHaveLength(0);
  expect(writes.filter((row) => row === 'POST /operator')).toHaveLength(1);
});

/** A branch with nothing registered: an owner who uses the product and a person to work in it. */
async function bareBranch(name: string) {
  const state = await readState();
  const at = (token: string | null) =>
    createApiClient({ baseUrl: state.apiUrl, getAccessToken: () => token });
  const prefix = `${name.toLowerCase()}-${randomBytes(5).toString('hex')}`;
  const person = (label: string) => ({
    email: `${prefix}-${label}@example.invalid`,
    password: randomBytes(16).toString('base64url'),
  });
  const [owner, worker, reader] = [person('dona'), person('caixa'), person('leitora')];
  const platform = (await postUserLogin(state.users.operator, { client: at(null) })).data;
  const branch = (
    await postPlatformOnboarding(
      {
        requestId: randomUUID(),
        name: `Filial nova ${prefix}`,
        ownerEmail: owner.email,
        terminals: [],
        additionalProducts: [],
        operators: [],
      },
      { client: at(platform.responseToken.token) },
    )
  ).data;
  const register = async (login: typeof owner, label: string) =>
    (
      await postInvitationRegister(
        {
          token: await capturedCapability(state.mailUrl, login.email),
          name: `${label} ${name}`,
          password: login.password,
        },
        { client: at(null) },
      )
    ).data;
  const registered = await register(owner, 'Dona');
  const session = (
    await postBranchSession(
      { branchId: branch.branchId },
      { client: at(registered.responseToken.token) },
    )
  ).data;
  for (const [login, role] of [
    [worker, 'Member'],
    [reader, 'Admin'],
  ] as const)
    await postInvitation({ email: login.email, role }, { client: at(session.token) });
  const workerUser = await register(worker, 'Caixa');
  await register(reader, 'Leitora');
  /** Assertions read as a person who never signs in through the browser. */
  const read = async () => {
    const login = (await postUserLogin(reader, { client: at(null) })).data;
    const own = (
      await postBranchSession(
        { branchId: branch.branchId },
        { client: at(login.responseToken.token) },
      )
    ).data;
    return at(own.token);
  };
  return { state, base: `${state.webUrl}/f/${branch.branchId}`, owner, worker, workerUser, read };
}

async function signIn(page: Page, webUrl: string, login: { email: string; password: string }) {
  await page.goto(`${webUrl}/entrar`);
  await page.getByLabel('E-mail').fill(login.email);
  await page.getByLabel('Senha', { exact: true }).fill(login.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).not.toHaveURL(/\/entrar$/);
}

test('[A16] a new branch configured only through these screens runs a real operator day', async ({
  page,
  browser,
}) => {
  const f = await bareBranch('A16');
  const visit = async (route: string) => {
    await page.goto(`${f.base}${route}`);
    await loaded(page);
  };
  await signIn(page, f.state.webUrl, f.owner);

  await visit('/gestao/contas');
  await press(page, 'Adicionar conta');
  await field(dialog(page, 'Adicionar conta'), 'Nome').fill('Caixa 1');
  await press(dialog(page, 'Adicionar conta'), 'Criar conta');
  await confirmed(page, 'Conta criada.');
  await press(page, 'Adicionar conta');
  await dialog(page, 'Adicionar conta')
    .getByRole('radio', { name: /^Cofre/ })
    .check();
  await field(dialog(page, 'Adicionar conta'), 'Nome').fill('Cofre');
  await press(dialog(page, 'Adicionar conta'), 'Criar conta');
  await confirmed(page, 'Conta criada.');

  await visit('/gestao/operadores');
  await press(page, 'Novo operador');
  const operator = dialog(page, 'Novo operador');
  await field(operator, 'Nome').fill('Pessoa do caixa');
  await field(operator, 'Login').selectOption(f.workerUser.userId);
  await press(operator, 'Salvar');
  await confirmed(page, 'Operador criado.');

  const accounts = (await getAccount({ client: await f.read() })).data.accounts;
  const cashbox = accounts.find((row) => row.type === 'Terminal')!;
  const tab = accounts.find((row) => row.id === cashbox.tabAccountId)!;
  await page.getByRole('link', { name: 'Contas: Pessoa do caixa', exact: true }).click();
  const assign = dialog(page, 'Adicionar conta a Pessoa do caixa');
  for (const account of [cashbox, tab]) {
    await press(page, 'Adicionar conta');
    await field(assign, 'Conta').selectOption(account.id);
    await press(assign, 'Adicionar conta');
    await confirmed(page, 'Conta adicionada ao operador.');
  }
  await action(page, 'Definir como principal', 'Caixa 1 (Terminal)').click();
  await press(dialog(page, 'Definir Caixa 1 (Terminal) como principal?'), 'Definir como principal');
  await confirmed(page, 'Conta principal definida.');

  await visit('/gestao/categorias');
  await press(page, 'Nova categoria');
  const category = dialog(page, 'Nova categoria');
  await field(category, 'Nome').fill('Vendas do balcão');
  await field(category, 'Direção padrão').selectOption('In');
  await press(category, 'Salvar');
  await confirmed(page, 'Categoria criada.');
  await page.getByRole('tab', { name: /^Tipos de transação/ }).click();
  await press(page, 'Novo tipo');
  const type = dialog(page, 'Novo tipo de transação');
  await field(type, 'Categoria').selectOption({ label: 'Vendas do balcão · Entrada' });
  await field(type, 'Nome').fill('Venda de jogos');
  await field(type, 'Regra de vencimento').selectOption('SameDay');
  await press(type, 'Salvar');
  await confirmed(page, 'Tipo criado.');

  await visit('/gestao/produtos');
  await press(page, 'Adicionar produto');
  await field(dialog(page, 'Adicionar produto'), 'Nome').fill('Bolão');
  await press(dialog(page, 'Adicionar produto'), 'Salvar');
  await confirmed(page, 'Produto adicionado.');

  const sale = (await getTransactionType({ client: await f.read() })).data.items.find(
    (row) => row.name === 'Venda de jogos',
  )!;
  const context = await browser.newContext();
  const worker = await context.newPage();
  await signIn(worker, f.state.webUrl, f.worker);
  await worker.goto(`${f.base}/turno/hoje`);
  await worker.getByRole('link', { name: 'Conferir abertura e iniciar', exact: true }).click();
  await worker.getByRole('checkbox', { name: 'Conferi e confirmo a abertura em zero.' }).check();
  await press(worker, 'Conferir abertura e iniciar');
  await expect(worker).toHaveURL(/\/fechamentos\/[0-9a-f-]{36}$/);
  const id = worker.url().split('/').at(-1)!;
  await worker.goto(`${f.base}/transacoes/nova?conta=${cashbox.id}`);
  await field(worker, 'Tipo de transação').selectOption(sale.id);
  await field(worker, 'Valor').fill('25,00');
  await press(worker, 'Registrar transação');
  await expect(worker.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
  await worker.goto(`${f.base}/fechamentos/${id}`);
  const products = (await getProduct({ client: await f.read() })).data.items;
  expect(products.some((row) => row.name === 'Bolão')).toBe(true);
  for (const row of products.filter((item) => item.name !== 'Diferença Caixa'))
    await worker
      .getByLabel(`Fechamento · ${row.name}`, { exact: true })
      .fill(row.name === 'Dinheiro' ? '25,00' : '0');
  await press(worker, 'Conferir');
  await expect(worker.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
  await press(worker, 'Enviar para aprovação');
  const status = async () =>
    (await getSessionSessionIdReview(id, { client: await f.read() })).data.status;
  await expect.poll(status).toBe('Submitted');
  await context.close();

  await visit('/gestao/fila');
  await page.getByRole('link', { name: 'Caixa 1 · Conferir', exact: true }).click();
  await press(page, 'Aprovar');
  await expect.poll(status).toBe('Approved');
  const posted = (await getTransaction({ PageSize: 100 }, { client: await f.read() })).data.items;
  expect(posted.filter((row) => row.transactionTypeId === sale.id)).toMatchObject([{ value: 25 }]);
});

const screens = [
  ...adminRoutes.map(([route]) => route),
  '/clientes',
  '/gestao/categorias?aba=tipos',
  '/gestao/membros?aba=convites',
];
/** Delivered screens this milestone changed: measured the same way, outside administration. */
const changedScreens = (today: string) => [
  '/relatorios/dashboard',
  '/relatorios/a-receber',
  `/relatorios/financeiro-mensal/${today.slice(0, 4)}/${Number(today.slice(5, 7))}`,
  '/transacoes/nova',
];

test('[A16] every administration screen: keyboard and focus return, 375 px, 200% text, themes and axe', async ({
  page,
}) => {
  const f = await operationalFixture('A16-screens', 2);
  const operator = f.operator.operatorId!;
  await productLogin(page, f, f.manager, '/gestao/operadores');
  await loaded(page);
  // Keyboard only: open, type, cancel back to the trigger, then save.
  const trigger = page.getByRole('button', { name: 'Novo operador', exact: true });
  const form = dialog(page, 'Novo operador');
  await keyboardPress(page, trigger);
  await expect(form).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await keyboardPress(page, trigger);
  await keyboardReach(page, field(form, 'Nome'));
  await page.keyboard.insertText('Só teclado');
  await page.keyboard.press('Enter');
  await confirmed(page, 'Operador criado.');
  await expect(trigger).toBeFocused();
  expect(
    (await getOperator({ client: f.verifier.client })).data.operators.some(
      (row) => row.name === 'Só teclado',
    ),
  ).toBe(true);

  await postHoliday(
    { holidays: [{ date: f.today, description: 'Aniversário da cidade' }] },
    { client: f.verifier.client },
  );
  const captures = process.env.LOTO_WEB_E2E_SCREENSHOTS;
  if (captures) await mkdir(captures, { recursive: true, mode: 0o700 });
  const routes = [
    ...screens,
    `/gestao/contas-dos-operadores?operador=${operator}`,
    ...changedScreens(f.today),
  ];
  for (const route of routes)
    for (const [width, text] of [
      [375, '100%'],
      [900, '100%'],
      [1440, '100%'],
      [375, '200%'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await opened(page, f, route);
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, text);
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await expect
          .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
          .toBe(scheme);
        const label = `${route} ${width}px ${text} ${scheme}`;
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          label,
        ).toBe(true);
        if (width === 375 && !changedScreens(f.today).includes(route))
          expect(await clippedRegions(page), label).toEqual([]);
        await axeViolations(page, label);
        if (captures)
          await page.screenshot({
            path: path.join(
              captures,
              `${route.replace(/\W+/g, '-').slice(1, 50)}-${width}-${text.replace('%', '')}-${scheme}.png`,
            ),
            fullPage: true,
          });
      }
    }
  // Large text from the first paint: the selected tab opens in sight, not past the row's edge.
  const large = await page.context().newPage();
  await large.setViewportSize({ width: 375, height: 900 });
  await large.addInitScript(() => {
    const style = document.createElement('style');
    style.textContent = 'html{font-size:200% !important}';
    new MutationObserver((_, observer) => {
      if (!document.head) return;
      document.head.append(style);
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await opened(large, f, '/gestao/categorias?aba=tipos');
  const selected = large.getByRole('tab', { selected: true });
  await expect(selected).toContainText('Tipos de transação');
  await expect.poll(async () => (await selected.boundingBox())!.x).toBeLessThan(120);
  await large.close();

  // The two flows of several steps, from the widest layout to the largest text.
  const sizes = async (name: string) => {
    for (const [width, text] of [
      [1440, '100%'],
      [900, '100%'],
      [375, '100%'],
      [375, '200%'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, text);
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        const label = `${name} ${width}px ${text} ${scheme}`;
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          label,
        ).toBe(true);
        await axeViolations(page, label);
        if (captures)
          await page.screenshot({
            path: path.join(
              captures,
              `flow-${name}-${width}-${text.replace('%', '')}-${scheme}.png`,
            ),
          });
      }
    }
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await opened(page, f, '/gestao/feriados');
  await press(page, 'Importar feriados nacionais');
  const importer = page.getByRole('dialog');
  await press(importer, 'Ver prévia');
  await expect(importer.getByRole('button', { name: 'Importar', exact: true })).toBeEnabled();
  await sizes('previa-feriados');
  await press(importer, 'Importar');
  await expect(importer.getByRole('button', { name: 'Concluir' })).toBeVisible();
  await sizes('resultado-feriados');
  await opened(page, f, '/gestao/configuracoes');
  await page.getByLabel('Meta diária: horas').fill('8');
  await page.getByLabel('Meta diária: minutos').fill('00');
  await press(page, 'Salvar');
  await expect(dialog(page, 'Confirmar alteração de meta?')).toBeVisible();
  await sizes('configuracoes-confirmar');
  await opened(page, f, '/gestao/categorias?aba=tipos');
  await page
    .getByRole('button', { name: /^Reclassificar período: / })
    .first()
    .click();
  await press(page, 'Buscar transações');
  await expect(page.getByText(/^Nenhuma transação a reclassificar/)).toBeVisible();
  await sizes('reclassificar');
  await page.setViewportSize({ width: 375, height: 900 });

  // Dialogs at the narrowest size and largest text, in both themes.
  for (const [route, button, title] of [
    ['/gestao/contas', 'Adicionar conta', 'Adicionar conta'],
    ['/clientes', 'Adicionar cliente', 'Adicionar cliente'],
    ['/gestao/categorias?aba=tipos', 'Novo tipo', 'Novo tipo de transação'],
    ['/gestao/feriados', 'Adicionar feriado', 'Adicionar feriado'],
  ] as const) {
    await opened(page, f, route);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await press(page, button);
    await expect(dialog(page, title)).toBeVisible();
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await axeViolations(page, `${title} ${scheme}`);
      const box = (await dialog(page, title).boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= 376, title).toBe(true);
      if (captures)
        await page.screenshot({
          path: path.join(captures, `dialog-${title.replace(/\W+/g, '-')}-${scheme}.png`),
        });
    }
  }
});
