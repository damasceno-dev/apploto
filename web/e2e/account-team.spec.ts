import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  getAccount,
  getBranchUsers,
  getInvitation,
  getOperator,
  getOperatorLinkRequest,
  getOperatorOperatorIdAccounts,
  getPlatformOnboardingRequestId,
  postInvitationDecline,
  postInvitationRegister,
  postOperator,
  postOperatorLinkRequest,
  postOperatorOperatorIdAccounts,
  postUserLogin,
  postBranchSession,
  postInvitation,
} from '@loto/api';
import {
  anonymousClient,
  dropBffRequest,
  login,
  loseBffAnswer,
  nextLink,
  person,
  recordBff,
  teamFixture,
  withBudget,
  tokenClient,
} from './account-helpers';
import { readState } from './stack';

// Web M11 — Plataforma and team journeys, U15–U22, U27, U29 and U30.

const loaded = async (page: Page) => {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
};

async function platformSignIn(page: Page) {
  const state = await readState();
  await login(page, state, state.users.operator);
  await page.goto(`${state.webUrl}/plataforma`);
  await expect(page.getByRole('heading', { level: 1, name: 'Plataforma' })).toBeVisible();
  return state;
}

async function fillWizard(page: Page, name: string, ownerEmail: string) {
  await page.getByRole('button', { name: 'Nova lotérica' }).click();
  await page.getByLabel('Nome', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Adicionar terminal' }).click();
  await page.getByLabel('Nome do terminal 1').fill('Caixa 1');
  await page.getByLabel(/^Conta fiado pareada/).fill('Fiado 1');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Adicionar produto' }).click();
  await page.getByRole('textbox', { name: 'Produto 1', exact: true }).fill('Raspadinha extra');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Adicionar operador' }).click();
  await page.getByLabel('Nome do operador 1').fill('Ana');
  await page.getByRole('checkbox', { name: 'Caixa 1' }).check();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByLabel('E-mail do responsável').fill(ownerEmail);
}

test('[U15] Plataforma creates a lotérica through the wizard, resends a lost answer with the same id and looks it up', async ({
  page,
}) => {
  const state = await platformSignIn(page);
  const prefix = `u15-${randomBytes(4).toString('hex')}`;
  const owner = `${prefix}-dona@example.invalid`;
  await fillWizard(page, `Lotérica ${prefix}`, owner);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/bff/api/platform/onboarding') && request.method() === 'POST')
      sent.push(request.postData() ?? '');
  });
  await loseBffAnswer(page, '/bff/api/platform/onboarding', 'POST');
  await page.getByRole('button', { name: 'Criar lotérica' }).click();
  await expect(page.getByText('Resultado não confirmado')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Verificar e tentar novamente' })).toBeVisible();
  await page.getByRole('button', { name: 'Verificar e tentar novamente' }).click();
  await expect(page.getByText('Lotérica criada')).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[0]).toBe(sent[1]);
  const requestId = (JSON.parse(sent[0]!) as { requestId: string }).requestId;
  await expect(page.getByText(requestId)).toBeVisible();
  const platform = (await postUserLogin(state.users.operator, { client: anonymousClient(state) }))
    .data;
  const read = (
    await getPlatformOnboardingRequestId(requestId, {
      client: tokenClient(state, platform.responseToken.token),
    })
  ).data;
  expect(read.branchName).toBe(`Lotérica ${prefix}`);

  await page.getByRole('button', { name: 'Voltar para Plataforma' }).click();
  await expect(page.getByText(`Lotérica ${prefix}`)).toBeVisible();
  await page.getByLabel('Consultar por código').fill(requestId);
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(page.getByText('Lotérica criada')).toBeVisible();

  const f = await teamFixture('U15');
  await login(page, f.state, f.owner);
  await page.goto(`${f.state.webUrl}/plataforma`);
  await expect(page.getByText('Esta área exige acesso de operador da plataforma.')).toBeVisible();
});

test('[U16] Plataforma reissues the owner invitation and shows acceptance; a request conflict is kept', async ({
  page,
}) => {
  const state = await platformSignIn(page);
  const prefix = `u16-${randomBytes(4).toString('hex')}`;
  const owner = person(prefix, 'dona');
  await fillWizard(page, `Lotérica ${prefix}`, owner.email);
  await page.getByRole('button', { name: 'Criar lotérica' }).click();
  await expect(page.getByText('Lotérica criada')).toBeVisible();
  const seen = new Set<string>();
  const first = await nextLink(state, owner.email, seen);
  const code = (await page.locator('code').innerText()).trim();
  await expect(page.getByRole('button', { name: 'Reenviar convite do responsável' })).toHaveCount(
    0,
  );
  // The owner declines (their own screen, through the API as a separate person): reissue is offered.
  await withBudget(() =>
    postInvitationDecline({ token: first.token }, { client: anonymousClient(state) }),
  );
  await page.getByRole('button', { name: 'Atualizar' }).click();
  await page.getByRole('button', { name: 'Reenviar convite do responsável' }).click();
  const link = await nextLink(state, owner.email, seen);
  expect(link.token).not.toBe(first.token);
  await withBudget(() =>
    postInvitationRegister(
      { token: link.token, name: 'Dona U16', password: owner.password },
      { client: anonymousClient(state) },
    ),
  );
  await page.getByRole('button', { name: 'Atualizar' }).click();
  await expect(page.getByText('O responsável já aceitou o convite.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reenviar convite do responsável' })).toHaveCount(
    0,
  );

  // A frozen request whose id was already used with other data: the server refuses, the record stays.
  await page.getByRole('button', { name: 'Voltar para Plataforma' }).click();
  await fillWizard(page, `Outra ${prefix}`, `${prefix}-outra@example.invalid`);
  await page.route('**/bff/api/platform/onboarding', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>;
    await route.continue({ postData: JSON.stringify({ ...body, requestId: code }) });
  });
  await page.getByRole('button', { name: 'Criar lotérica' }).click();
  await expect(
    page.getByText('Esta solicitação de cadastro já foi utilizada com dados diferentes.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Começar outro cadastro' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Verificar e tentar novamente' })).toBeVisible();
});

test('[U17] Adicionar funcionário: new operator, accounts, Member invitation linking the operator, summary', async ({
  page,
}) => {
  const f = await teamFixture('U17');
  await login(page, f.state, f.owner);
  await page.goto(`${f.base}/gestao/operadores`);
  await loaded(page);
  await page.getByRole('link', { name: 'Adicionar funcionário' }).click();
  await expect(page).toHaveURL(new RegExp('/gestao/funcionarios/novo'));
  await page.getByLabel('Nome', { exact: true }).fill('Bruno U17');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Passo 2 de 4 · Terminais e contas' }),
  ).toBeVisible();
  await page.getByRole('checkbox', { name: /^Caixa 1 U17/ }).click();
  await expect(page.getByRole('checkbox', { name: /^Caixa 1 U17/ })).toBeChecked();
  await page.getByRole('checkbox', { name: /^Fiado 1 U17/ }).click();
  await expect(page.getByRole('checkbox', { name: /^Fiado 1 U17/ })).toBeChecked();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar convite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Convidar' });
  const guest = person(f.prefix, 'bruno');
  await dialog.getByLabel('E-mail').fill(guest.email);
  await expect(dialog.getByText('O convite já vincula o login a este operador.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(`Convite pendente para ${guest.email}`)).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByText('2 contas atribuídas')).toBeVisible();
  await expect(page.getByText(/Convite pendente até/)).toBeVisible();

  const api = await f.api();
  const operator = (await getOperator({ client: api })).data.operators.find(
    (row) => row.name === 'Bruno U17',
  )!;
  expect(
    (await getOperatorOperatorIdAccounts(operator.id, { client: api })).data.operatorAccounts,
  ).toHaveLength(2);
  const link = await nextLink(f.state, guest.email, f.seen);
  const user = (
    await withBudget(() =>
      postInvitationRegister(
        { token: link.token, name: 'Bruno U17', password: guest.password },
        { client: anonymousClient(f.state) },
      ),
    )
  ).data;
  const after = (await getOperator({ client: await f.api() })).data.operators.find(
    (row) => row.id === operator.id,
  )!;
  expect(after.userId).toBe(user.userId);
});

test('[U18] Adicionar funcionário retries a lost step alone, resumes from Operadores, and a Manager never sees Administrador', async ({
  page,
}) => {
  const f = await teamFixture('U18');
  const manager = await f.member('gerente', 'Manager');
  await login(page, f.state, manager.credentials);
  await page.goto(`${f.base}/gestao/funcionarios/novo`);
  await loaded(page);
  const writes = recordBff(page);
  await loseBffAnswer(page, '/bff/api/operator', 'POST');
  await page.getByLabel('Nome', { exact: true }).fill('Clara U18');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByText('Resultado não confirmado')).toBeVisible();
  await page.getByRole('button', { name: 'Verificar o resultado' }).click();
  await expect(
    page.getByRole('heading', { name: 'Passo 2 de 4 · Terminais e contas' }),
  ).toBeVisible();
  expect(writes.filter((line) => line === 'POST /bff/api/operator')).toHaveLength(1);
  const operators = (await getOperator({ client: await f.api() })).data.operators.filter(
    (row) => row.name === 'Clara U18',
  );
  expect(operators).toHaveLength(1);

  await page.getByRole('link', { name: 'Concluir depois' }).click();
  await expect(page).toHaveURL(/\/gestao\/operadores$/);
  await loaded(page);
  await page.getByRole('link', { name: 'Completar cadastro: Clara U18' }).click();
  await expect(
    page.getByRole('heading', { name: 'Passo 2 de 4 · Terminais e contas' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar convite' }).click();
  const role = page.getByRole('dialog', { name: 'Convidar' }).getByLabel('Função');
  await expect(role.locator('option')).toHaveText(['Gerente', 'Membro']);
});

test('[U29] Novo operador with a name that already exists: a lost create never continues with the older person', async ({
  page,
}) => {
  const f = await teamFixture('U29');
  const name = 'Maria Duplicada U29';
  const api = await f.api();
  const older = (await postOperator({ name, userId: null }, { client: api })).data;
  const terminal = (await getAccount({ client: api })).data.accounts.find(
    (row) => row.type === 'Terminal',
  )!;
  await postOperatorOperatorIdAccounts(older.id, { accountId: terminal.id }, { client: api });
  const named = async () =>
    (await getOperator({ client: await f.api() })).data.operators.filter(
      (row) => row.name === name,
    );
  await login(page, f.state, f.owner);
  const open = async () => {
    await page.goto(`${f.base}/gestao/funcionarios/novo`);
    await loaded(page);
    await page.getByLabel('Nome', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await page.getByRole('button', { name: 'Verificar o resultado' }).click();
  };
  const writes = recordBff(page);
  const creates = () => writes.filter((line) => line === 'POST /bff/api/operator').length;

  // The create never reaches the server: the older Maria is not it.
  await dropBffRequest(page, '/bff/api/operator', 'POST');
  await open();
  await expect(page.getByText('A leitura atual não mostra esta alteração.')).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Passo 1 de 4/ })).toBeVisible();
  expect((await named()).map((row) => row.id)).toEqual([older.id]);

  // The create succeeds and only its answer is lost: the journey continues with the new Maria.
  await loseBffAnswer(page, '/bff/api/operator', 'POST');
  await open();
  await expect(
    page.getByRole('heading', { name: 'Passo 2 de 4 · Terminais e contas' }),
  ).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /^Caixa 1 U29/ })).not.toBeChecked();
  expect(creates()).toBe(2);
  const created = (await named()).filter((row) => row.id !== older.id);
  expect(created).toHaveLength(1);

  // Only a conta fiado is given: the summary still says the terminal is missing.
  await page.getByRole('checkbox', { name: /^Fiado 1 U29/ }).click();
  await expect(page.getByRole('checkbox', { name: /^Fiado 1 U29/ })).toBeChecked();
  const held = (
    await getOperatorOperatorIdAccounts(created[0]!.id, { client: await f.api() })
  ).data.operatorAccounts.map((row) => row.accountType);
  expect(held).toEqual(['Tab']);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Pular este passo' }).click();
  await expect(page.getByText(/1 conta atribuída · Sem terminal atribuído/)).toBeVisible();
});

test('[U30] a lost invitation is never confirmed by an older one, and an existing member is linked instead', async ({
  page,
}) => {
  const f = await teamFixture('U30');
  const api = await f.api();
  const operator = (await postOperator({ name: 'Operador U30', userId: null }, { client: api }))
    .data;
  const guest = person(f.prefix, 'antigo');
  const old = (
    await postInvitation({ email: guest.email, role: 'Member', operatorId: null }, { client: api })
  ).data;
  const pending = async (email: string) =>
    (
      await getInvitation({ Status: 'Pending', Page: 1, PageSize: 100 }, { client: await f.api() })
    ).data.items.filter((row) => row.email === email);
  await login(page, f.state, f.owner);
  await page.goto(`${f.base}/gestao/funcionarios/novo?operador=${operator.id}`);
  await loaded(page);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar convite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Convidar' });
  const send = dialog.getByRole('button', { name: 'Enviar convite' });
  const check = dialog.getByRole('button', { name: 'Verificar o resultado' });
  const absent = dialog.getByText('A leitura atual não mostra esta alteração.');

  // Never reached the server; an older invitation without the operator is not this one.
  await dropBffRequest(page, '/bff/api/invitation', 'POST');
  await dialog.getByLabel('E-mail').fill(guest.email);
  await send.click();
  await check.click();
  await expect(absent).toBeVisible();
  await send.click();
  await expect(
    dialog.getByText('Já existe um convite pendente para este e-mail nesta lotérica.'),
  ).toBeVisible();
  expect((await pending(guest.email)).map((row) => row.id)).toEqual([old.id]);

  // Someone who already belongs to the lotérica is linked, not invited.
  const member = await f.member('membro', 'Member');
  await page.reload();
  await loaded(page);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar convite' }).click();
  await dialog.getByLabel('E-mail').fill(member.credentials.email);
  await dialog.getByRole('button', { name: 'Vincular a membro U30' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Operador U30 já tem login vinculado.')).toBeVisible();
  const linked = (await getOperator({ client: await f.api() })).data.operators.find(
    (row) => row.id === operator.id,
  )!;
  expect(linked.userId).toBe(member.userId);

  // Sent and only the answer lost: the new invitation is recognized, with its operator.
  const second = (
    await postOperator({ name: 'Outro U30', userId: null }, { client: await f.api() })
  ).data;
  const fresh = person(f.prefix, 'novo');
  await page.goto(`${f.base}/gestao/funcionarios/novo?operador=${second.id}`);
  await loaded(page);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar convite' }).click();
  await loseBffAnswer(page, '/bff/api/invitation', 'POST');
  await dialog.getByLabel('E-mail').fill(fresh.email);
  await send.click();
  await check.click();
  await expect(page.getByText(`Convite pendente para ${fresh.email}`)).toBeVisible();
  expect((await pending(fresh.email)).map((row) => row.operatorId)).toEqual([second.id]);

  // Membros → Convidar: the same rule, before any success message.
  await page.goto(`${f.base}/gestao/membros?aba=convites`);
  await loaded(page);
  await dropBffRequest(page, '/bff/api/invitation', 'POST');
  await page.getByRole('button', { name: 'Convidar' }).click();
  await dialog.getByLabel('E-mail').fill(guest.email);
  await dialog.getByLabel('Função').selectOption('Member');
  await send.click();
  await check.click();
  await expect(absent).toBeVisible();
  await expect(page.getByText('Convite enviado.')).toHaveCount(0);
});

test('[U19] Desligar funcionário from an operator and from a member, with protections and a summary from reads', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const f = await teamFixture('U19');
  const api = await f.api();
  const operator = (await getOperator({ client: api })).data.operators[0]!;
  const linked = await f.member('ligada', 'Member', operator.id);
  const manager = await f.member('gerente', 'Manager');
  // A second operator with no login and a pending invitation that would link it.
  const invited = (
    await postOperator({ name: `Convidado ${f.prefix}`, userId: null }, { client: api })
  ).data;
  const pendingGuest = person(f.prefix, 'pendente');
  await postInvitation(
    { email: pendingGuest.email, role: 'Member', operatorId: invited.id },
    { client: api },
  );
  await login(page, f.state, f.owner);

  await page.goto(`${f.base}/gestao/operadores`);
  await loaded(page);
  await page.getByRole('link', { name: `Desligar: ${operator.name}` }).click();
  await expect(page.getByRole('heading', { name: 'Passo 1 de 5 · Acesso' })).toBeVisible();
  await page.getByRole('button', { name: 'Remover acesso' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remover acesso' }).click();
  await expect(
    page.getByRole('heading', { name: 'Passo 2 de 5 · Convites pendentes' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Passo 3 de 5 · Contas atribuídas' }),
  ).toBeVisible();
  // Each removal is a command of its own; the list is reread after each.
  const remove = page.getByRole('button', { name: /^Remover: / });
  for (let count = await remove.count(); count > 0; count--) {
    await remove.first().click();
    await expect(remove).toHaveCount(count - 1);
  }
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Desativar operador' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Desativar operador' }).click();
  await expect(page.getByText('Acesso removido.')).toBeVisible();
  await expect(page.getByText('Operador desativado.')).toBeVisible();
  const members = (await getBranchUsers({ client: await f.api() })).data.branchUsers;
  expect(members.some((row) => row.userId === linked.userId && row.active)).toBe(false);

  // From a member: own row and the last Admin are protected; a pending invitation is listed.
  await page.goto(`${f.base}/gestao/membros`);
  await loaded(page);
  const own = members.find((row) => row.userId === f.ownerUserId)!;
  await page.goto(`${f.base}/gestao/membros/${own.id}/desligar`);
  await expect(
    page.getByText('Você não pode alterar o próprio cargo nem remover o próprio acesso.').first(),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remover acesso' })).toBeDisabled();

  // An operator without a login: its pending invitation is listed, then blocked by deactivation.
  await page.goto(`${f.base}/gestao/operadores`);
  await loaded(page);
  await page.getByRole('link', { name: `Desligar: ${invited.name}` }).click();
  await expect(page.getByText('Sem login nesta lotérica.')).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Passo 2 de 5 · Convites pendentes' }),
  ).toBeVisible();
  await expect(page.getByText(new RegExp(`^${pendingGuest.email} · Membro`))).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: /^(Continuar|Manter contas)$/ }).click();
  await page.getByRole('button', { name: 'Desativar operador' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Desativar operador' }).click();
  await expect(page.getByText('Sem login nesta lotérica.')).toBeVisible();
  await expect(page.getByText('Operador desativado.')).toBeVisible();
  await expect(
    page.getByText(`Convite impedido: operador desativado (${pendingGuest.email})`),
  ).toBeVisible();

  // A Manager never removes an Administrator: the owner's row is protected for them.
  const managerContext = await browser.newContext();
  const managerPage = await managerContext.newPage();
  await login(managerPage, f.state, manager.credentials);
  await managerPage.goto(`${f.base}/gestao/membros/${own.id}/desligar`);
  await expect(
    managerPage
      .getByText('Somente um administrador pode alterar ou remover o acesso de um administrador.')
      .first(),
  ).toBeVisible();
  await expect(managerPage.getByRole('button', { name: 'Remover acesso' })).toBeDisabled();
  await managerContext.close();
});

test('[U20] Solicitação de vínculo: a Member asks from Hoje; the Fila (create) and Operadores (link) resolve', async ({
  page,
  browser,
}) => {
  const f = await teamFixture('U20');
  const first = await f.member('primeira', 'Member');
  const second = await f.member('segunda', 'Member');
  const memberContext = await browser.newContext();
  const member = await memberContext.newPage();
  await login(member, f.state, first.credentials);
  await member.goto(`${f.base}/turno/hoje`);
  await member.getByRole('button', { name: 'Pedir vínculo' }).click();
  await expect(member.getByText('Solicitação de vínculo enviada.')).toBeVisible();

  // The second request is made through the API by its own person.
  const secondLogin = (
    await postUserLogin(second.credentials, { client: anonymousClient(f.state) })
  ).data;
  const secondSession = (
    await postBranchSession(
      { branchId: f.branchId },
      { client: tokenClient(f.state, secondLogin.responseToken.token) },
    )
  ).data;
  await postOperatorLinkRequest({ client: tokenClient(f.state, secondSession.token) });

  await login(page, f.state, f.owner);
  await page.goto(`${f.base}/gestao/fila`);
  await loaded(page);
  await page.getByRole('button', { name: 'Resolver: primeira U20' }).click();
  const create = page.getByRole('dialog', { name: /Vincular primeira U20/ });
  await create.getByRole('button', { name: 'Criar operador' }).click();
  const conclude = page.getByRole('dialog', { name: /Concluir solicitação de primeira U20/ });
  await conclude.getByRole('button', { name: 'Concluir solicitação' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const unlinked = (await getOperator({ client: await f.api() })).data.operators.find(
    (row) => !row.userId,
  )!;
  await page.goto(`${f.base}/gestao/operadores`);
  await loaded(page);
  await page.getByRole('button', { name: 'Resolver: segunda U20' }).click();
  const link = page.getByRole('dialog', { name: /Vincular segunda U20/ });
  await link.getByRole('radio', { name: 'Usar um operador sem login' }).check();
  await link.getByLabel('Operador sem login', { exact: true }).selectOption(unlinked.id);
  await link.getByRole('button', { name: 'Vincular login' }).click();
  await page
    .getByRole('dialog', { name: /Concluir solicitação de segunda U20/ })
    .getByRole('button', { name: 'Concluir solicitação' })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const pending = (
    await getOperatorLinkRequest(
      { Status: 'Pending', Page: 1, PageSize: 50 },
      { client: await f.api() },
    )
  ).data.items;
  expect(pending).toHaveLength(0);
  await member.reload();
  await expect(member.getByRole('button', { name: 'Pedir vínculo' })).toHaveCount(0);
  await memberContext.close();
});

test('[U21] Configuração inicial shows pending items with links, collapses when done, and a failed read is unverified', async ({
  page,
}) => {
  const f = await teamFixture('U21', { terminals: 0, operators: 0 });
  await login(page, f.state, f.owner);
  await page.goto(`${f.base}/gestao/fila`);
  const card = page
    .getByRole('region', { name: 'Configuração inicial da lotérica' })
    .or(page.locator('section', { hasText: 'Configuração inicial da lotérica' }));
  await expect(card.first()).toBeVisible();
  await expect(card.first()).toContainText('Terminais');
  await expect(card.first()).toContainText('Pendente');
  // No terminal yet: the fiado pairing is not complete either.
  await expect(page.getByRole('listitem').filter({ hasText: 'Conta fiado pareada' })).toContainText(
    'Pendente',
  );
  await page.getByRole('link', { name: 'Abrir Contas' }).first().click();
  await expect(page).toHaveURL(/\/gestao\/contas$/);

  await page.route('**/bff/api/holiday**', (route) => route.abort('connectionreset'));
  await page.goto(`${f.base}/gestao/fila`);
  await expect(page.getByText('Não foi possível verificar').first()).toBeVisible();
  await page.unroute('**/bff/api/holiday**');

  // Completing the three required items collapses the checklist to one line — but never while a
  // required read failed: the ready branch then shows the item as unverified, not complete.
  const g = await teamFixture('U21b');
  await login(page, g.state, g.owner);
  const accounts = /\/bff\/api\/account(\?.*)?$/;
  await page.route(accounts, (route) => route.abort('connectionreset'));
  await page.goto(`${g.base}/gestao/fila`);
  await expect(page.getByRole('listitem').filter({ hasText: 'Terminais' }).first()).toContainText(
    'Não foi possível verificar',
  );
  await expect(page.getByText('Configuração inicial concluída')).toHaveCount(0);
  await page.unroute(accounts);
  await page.goto(`${g.base}/gestao/fila`);
  await expect(page.getByText('Configuração inicial concluída')).toBeVisible();
  await page.getByRole('button', { name: 'Ver itens opcionais' }).click();
  await expect(page.getByText('Forma de recebimento de fiado')).toBeVisible();
  await page.getByRole('button', { name: 'Ocultar', exact: true }).click();
  await page.reload();
  await expect(page.getByText('Configuração inicial concluída')).toHaveCount(0);
});

test('[U27] Configuração inicial checks 50 operators: 50 complete it, 51 never do, a failed check is unverified', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const f = await teamFixture('U27', { operators: 0 });
  const client = await f.api();
  const terminal = (await getAccount({ client })).data.accounts.find(
    (row) => row.type === 'Terminal',
  )!;
  const add = async (index: number) =>
    postOperator({ name: `Pessoa ${String(index).padStart(2, '0')} U27` }, { client });
  const unassigned = async () => {
    const missing: string[] = [];
    for (const row of (await getOperator({ client })).data.operators) {
      const accounts = (await getOperatorOperatorIdAccounts(row.id, { client })).data;
      if (accounts.operatorAccounts.length === 0) missing.push(row.id);
    }
    return missing;
  };
  const assign = (id: string) =>
    postOperatorOperatorIdAccounts(id, { accountId: terminal.id }, { client });
  for (let index = 1; index <= 50; index++) await add(index);
  for (const id of await unassigned()) await assign(id);

  const reads = /\/bff\/api\/operator\/[^/]+\/accounts$/;
  const checked = new Set<string>();
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (reads.test(path)) checked.add(path);
  });
  const item = page
    .getByRole('listitem')
    .filter({ hasText: 'Terminal para cada operador' })
    .first();
  const done = page.getByText('Configuração inicial concluída');
  await login(page, f.state, f.owner);

  // 50 of 50 checked, every one with a terminal.
  await page.goto(`${f.base}/gestao/fila`);
  await expect(done).toBeVisible();
  expect(checked.size).toBe(50);

  // One of the 50 checks fails: unverified, not complete.
  await page.route(`**${[...checked][0]!}`, (route) => route.abort('connectionreset'));
  await page.goto(`${f.base}/gestao/fila`);
  await expect(item).toContainText('Não foi possível verificar');
  await expect(done).toHaveCount(0);
  await page.unroute(`**${[...checked][0]!}`);

  // A 51st without a terminal is outside the 50 checked: the item says so and stays pending.
  await add(51);
  checked.clear();
  await page.goto(`${f.base}/gestao/fila`);
  await expect(item).toContainText('Pendente');
  await expect(item).toContainText('50 de 51 operadores verificados.');
  await expect(done).toHaveCount(0);
  expect(checked.size).toBe(50);

  // Even with a terminal for the 51st, what was not checked is not certified.
  const missing = await unassigned();
  expect(missing).toHaveLength(1);
  await assign(missing[0]!);
  await page.goto(`${f.base}/gestao/fila`);
  await expect(item).toContainText('50 de 51 operadores verificados.');
  await expect(done).toHaveCount(0);
});

test('[U22] Membros: Convidar and Reenviar by role; a Manager never sees Administrador; delivery shown', async ({
  page,
}) => {
  const f = await teamFixture('U22');
  await login(page, f.state, f.owner);
  await page.goto(`${f.base}/gestao/membros?aba=convites`);
  await loaded(page);
  await page.getByRole('button', { name: 'Convidar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Convidar' });
  await expect(dialog.getByLabel('Função').locator('option')).toHaveText([
    'Administrador',
    'Gerente',
    'Membro',
  ]);
  const guest = person(f.prefix, 'convite');
  await dialog.getByLabel('E-mail').fill(guest.email);
  await dialog.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(page.getByText(`Convite enviado para ${guest.email}.`)).toBeVisible();
  await page
    .getByLabel('Situação')
    .selectOption('Pending')
    .catch(() => null);
  const row = page.getByRole('row').filter({ hasText: guest.email });
  await expect(row).toContainText('Enviado');
  const seen = new Set<string>();
  const firstLink = await nextLink(f.state, guest.email, seen);
  await page.getByRole('button', { name: `Reenviar: ${guest.email}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reenviar convite' }).click();
  await expect(page.getByText(`Convite reenviado para ${guest.email}.`)).toBeVisible();
  const secondLink = await nextLink(f.state, guest.email, seen);
  expect(secondLink.token).not.toBe(firstLink.token);
  const invitations = (
    await getInvitation({ Status: 'Pending', Page: 1, PageSize: 100 }, { client: await f.api() })
  ).data.items.filter((item) => item.email === guest.email);
  expect(invitations.length).toBeGreaterThan(0);

  const manager = await f.member('gerente', 'Manager');
  await login(page, f.state, manager.credentials);
  await page.goto(`${f.base}/gestao/membros?aba=convites`);
  await loaded(page);
  await page.getByRole('button', { name: 'Convidar' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Convidar' }).getByLabel('Função').locator('option'),
  ).toHaveText(['Gerente', 'Membro']);
});
