import { expect, test } from '@playwright/test';
import {
  deleteAccountTerminalTerminalAccountIdTab,
  getAccount,
  getCategory,
  getClient,
  getOperator,
  getOperatorOperatorIdAccounts,
  getReportFinancialResult,
  getTransactionTransactionId,
  getTransactionType,
  postAccountPairTab,
  getTransactionTypeIdReclassificationCandidates,
  postAccountTerminal,
  postOperator,
  postTerminal,
  postTransactionTypeIdReclassify,
  putOperatorOperatorId,
} from '@loto/api';
import {
  action,
  adminRoutes,
  br,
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
  finishSyntheticSession,
  operationalFixture,
  productLogin,
  startSyntheticSession,
  submitSyntheticCount,
} from './operational-fixtures';
import { lockThrough } from './reports-helpers';
import {
  activeTransactions,
  approveFixture,
  branchClock,
  changeRole,
} from './operational-proof-helpers';

const boundary = 'Esta função estará disponível em uma próxima etapa.';

test('[A01] every administration route by menu and direct link; a Member is refused before any read', async ({
  page,
}) => {
  const f = await operationalFixture('A01');
  for (const role of ['Manager', 'Admin'] as const) {
    if (role === 'Admin') await changeRole(f, f.manager, 'Admin');
    await productLogin(page, f, f.manager, '/gestao/fila');
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    for (const [route, title] of [...adminRoutes, ['/clientes', 'Clientes'] as const]) {
      await nav.getByRole('link', { name: title, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${route}$`));
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      await opened(page, f, route);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
      await expect(page.getByText(boundary)).toHaveCount(0);
      await expect(page.getByRole('main').getByText(/^Não foi possível/)).toHaveCount(0);
    }
    // The guided flow (Web M11) replaces the boundary notice.
    await opened(page, f, '/gestao/funcionarios/novo');
    await expect(page.getByText(boundary)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Passo 1 de 4 · Funcionário' })).toBeVisible();
  }
  await productLogin(page, f, f.operator, '/turno/hoje');
  // Hoje's own reads (its lock date among them) must land before the admin routes are recorded.
  await page.waitForLoadState('networkidle');
  const reads: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/bff/api/')) reads.push(path.slice('/bff/api'.length));
  });
  for (const [route] of adminRoutes) {
    await page.goto(`${f.base}${route}`);
    await expect(page.getByRole('heading', { name: 'Acesso indisponível' })).toBeVisible();
  }
  expect(
    reads.filter((path) =>
      /^\/(operator$|operator\/[0-9a-f-]{36}|operator-link|account|terminal|category|transaction-type|product|holiday|setting|branch\/users|invitation)/.test(
        path,
      ),
    ),
  ).toEqual([]);
  await opened(page, f, '/clientes');
  await expect(rowOf(page, f.customer.name)).toBeVisible();
});

test('[A02] operator create, rename, link, unlink and deactivate; a link conflict stays verbatim', async ({
  page,
}) => {
  const f = await operationalFixture('A02');
  const read = async (name: string) =>
    (await getOperator({ client: f.verifier.client })).data.operators.find(
      (row) => row.name === name,
    );
  await productLogin(page, f, f.manager, '/gestao/operadores');
  await loaded(page);
  await expect(rowOf(page, 'Operador inicial A02')).toContainText('Sem login');

  await press(page, 'Novo operador');
  await field(dialog(page, 'Novo operador'), 'Nome').fill('Balcão da tarde');
  await press(dialog(page, 'Novo operador'), 'Salvar');
  await confirmed(page, 'Operador criado.');
  const created = (await read('Balcão da tarde'))!;
  expect(created.userId ?? null).toBeNull();

  await action(page, 'Editar', 'Balcão da tarde').click();
  let editor = dialog(page, 'Editar Balcão da tarde');
  await field(editor, 'Nome').fill('Balcão da noite');
  await field(editor, 'Login').selectOption(f.unlinked.userId);
  // Someone else links the same person first: the server's refusal is shown as it came.
  const rival = (
    await postOperator({ name: 'Rival', userId: f.unlinked.userId }, { client: f.owner.client })
  ).data;
  await press(editor, 'Salvar');
  await expect(
    editor.getByText('Este usuário já está vinculado a outro operador ativo nesta filial'),
  ).toBeVisible();
  await expect(field(editor, 'Nome')).toHaveValue('Balcão da noite');
  expect((await read('Balcão da tarde'))!.id).toBe(created.id);
  await putOperatorOperatorId(
    rival.id,
    { name: 'Rival', userId: null },
    { client: f.owner.client },
  );
  await press(editor, 'Salvar');
  await confirmed(page, 'Operador salvo.');
  expect(await read('Balcão da noite')).toMatchObject({
    id: created.id,
    userId: f.unlinked.userId,
  });
  await expect(rowOf(page, 'Balcão da noite')).toContainText(f.unlinked.credentials.email);

  await action(page, 'Editar', 'Balcão da noite').click();
  editor = dialog(page, 'Editar Balcão da noite');
  await field(editor, 'Login').selectOption('');
  await expect(editor.getByText('O login será removido deste operador.')).toBeVisible();
  await press(editor, 'Salvar');
  await confirmed(page, 'Operador salvo.');
  expect((await read('Balcão da noite'))!.userId ?? null).toBeNull();

  // The operator's accounts and records open from the row and return to it.
  for (const [label, url] of [
    ['Contas', `/gestao/contas-dos-operadores\\?operador=${created.id}`],
    [
      'Transações',
      `/gestao/operadores/${created.id}/transacoes\\?de=${f.today.slice(0, 8)}01&ate=${f.today}`,
    ],
  ] as const) {
    const link = page.getByRole('link', { name: `${label}: Balcão da noite`, exact: true });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${url}$`));
    await loaded(page);
    await page
      .getByRole('navigation', { name: 'Você está em' })
      .getByRole('link', { name: 'Operadores', exact: true })
      .click();
    await expect(page).toHaveURL(/\/gestao\/operadores$/);
    await expect(link).toBeFocused();
  }

  await action(page, 'Desativar', 'Balcão da noite').click();
  await press(dialog(page, 'Desativar Balcão da noite?'), 'Desativar operador');
  await confirmed(page, 'Operador desativado.');
  await expect(rowOf(page, 'Balcão da noite')).toHaveCount(0);
  expect(await read('Balcão da noite')).toBeUndefined();
});

test('[A03] assign, set primary and remove; the Member then sees exactly those accounts', async ({
  page,
}) => {
  const f = await operationalFixture('A03', 2);
  const operator = (
    await postOperator(
      { name: 'Nova pessoa', userId: f.unlinked.userId },
      { client: f.owner.client },
    )
  ).data;
  const assigned = async () =>
    (await getOperatorOperatorIdAccounts(operator.id, { client: f.verifier.client })).data
      .operatorAccounts;
  await productLogin(page, f, f.manager, '/gestao/contas-dos-operadores');
  await loaded(page);
  await field(page, 'Operador').selectOption(operator.id);
  await expect(page.getByText('Este operador ainda não tem contas.')).toBeVisible();
  const title = `Adicionar conta a Nova pessoa`;
  for (const account of [f.cashboxes[0]!, f.cashboxes[1]!, f.safe]) {
    await press(page, 'Adicionar conta');
    await field(dialog(page, title), 'Conta').selectOption(account.id);
    if (account.id === f.cashboxes[0]!.id)
      await expect(
        dialog(page, title).getByText('Este terminal tem uma conta fiado pareada.'),
      ).toBeVisible();
    await press(dialog(page, title), 'Adicionar conta');
    await confirmed(page, 'Conta adicionada ao operador.');
  }
  // The conta fiado is a separate grant: assigning the caixa never brought it along.
  expect((await assigned()).map((row) => row.accountId).sort()).toEqual(
    [f.cashboxes[0]!.id, f.cashboxes[1]!.id, f.safe.id].sort(),
  );

  for (const cashbox of [f.cashboxes[0]!, f.cashboxes[1]!]) {
    await action(page, 'Definir como principal', cashbox.name).click();
    await press(dialog(page, `Definir ${cashbox.name} como principal?`), 'Definir como principal');
    await confirmed(page, 'Conta principal definida.');
    expect((await assigned()).filter((row) => row.isPrimary).map((row) => row.accountId)).toEqual([
      cashbox.id,
    ]);
    await expect(rowOf(page, cashbox.name)).toContainText('Principal');
  }
  await action(page, 'Remover', f.cashboxes[0]!.name).click();
  await press(dialog(page, `Remover ${f.cashboxes[0]!.name} de Nova pessoa?`), 'Remover conta');
  await confirmed(page, 'Conta removida do operador.');
  expect((await assigned()).map((row) => row.accountId).sort()).toEqual(
    [f.cashboxes[1]!.id, f.safe.id].sort(),
  );

  await productLogin(page, f, f.unlinked, '/transacoes/nova');
  const choices = field(page, 'Conta').locator('option:not([value=""])');
  await expect(choices).toHaveCount(2);
  expect(
    (await choices.evaluateAll((rows) => rows.map((row) => row.getAttribute('value')))).sort(),
  ).toEqual([f.cashboxes[1]!.id, f.safe.id].sort());
});

test('[A04] caixa with a new, an existing and no conta fiado; pairing conflict, busy retry and unpair', async ({
  page,
}) => {
  const f = await operationalFixture('A04');
  const request = { client: f.owner.client };
  const accounts = async () => (await getAccount({ client: f.verifier.client })).data.accounts;
  // A conta fiado created with its caixa has the same name, in no fixed order: ask for the caixa.
  const read = async (name: string) =>
    (await accounts()).find((row) => row.type === 'Terminal' && row.name === name);
  // A conta fiado without a caixa exists only after a pair was undone.
  const origin = (
    await postAccountTerminal({ name: 'Caixa de origem', createTabAccount: true }, request)
  ).data;
  await deleteAccountTerminalTerminalAccountIdTab(origin.id, request);
  const loose = (await getAccount(request)).data.accounts.find(
    (row) => row.id === origin.tabAccountId,
  )!;
  const other = (
    await postAccountTerminal({ name: 'Caixa rival', createTabAccount: false }, request)
  ).data;
  await productLogin(page, f, f.manager, '/gestao/contas');
  await loaded(page);
  const form = dialog(page, 'Adicionar conta');
  const start = async (name: string) => {
    await press(page, 'Adicionar conta');
    await field(form, 'Nome').fill(name);
  };

  await start('Caixa novo');
  await press(form, 'Criar conta');
  await confirmed(page, 'Conta criada.');
  const fresh = (await read('Caixa novo'))!;
  expect((await accounts()).find((row) => row.id === fresh.tabAccountId)).toMatchObject({
    type: 'Tab',
    terminalAccountId: fresh.id,
  });
  expect(fresh.terminalId).toBeTruthy();

  await start('Caixa com fiado existente');
  await form.getByRole('radio', { name: 'Usar uma conta fiado existente' }).check();
  await expect(form.getByRole('button', { name: 'Criar conta', exact: true })).toBeDisabled();
  await field(form, 'Conta fiado existente').selectOption(loose.id);
  await press(form, 'Criar conta');
  await confirmed(page, 'Conta criada.');
  expect((await read('Caixa com fiado existente'))!.tabAccountId).toBe(loose.id);

  await start('Caixa sem fiado');
  await form.getByRole('radio', { name: /^Sem conta fiado/ }).check();
  await press(form, 'Criar conta');
  await confirmed(page, 'Conta criada.');
  expect((await read('Caixa sem fiado'))!.tabAccountId ?? null).toBeNull();
  await expect(rowOf(page, 'Caixa sem fiado')).toContainText('Sem conta fiado');

  // Undoing the pair keeps both accounts; the tab is then free for another caixa.
  await action(page, 'Desfazer pareamento', 'Caixa com fiado existente').click();
  await press(
    dialog(page, 'Desfazer o pareamento de Caixa com fiado existente?'),
    'Desfazer pareamento',
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(rowOf(page, 'Caixa com fiado existente')).toContainText('Sem conta fiado');
  expect((await read('Caixa com fiado existente'))!.tabAccountId ?? null).toBeNull();
  expect((await accounts()).some((row) => row.id === loose.id)).toBe(true);

  await action(page, 'Parear', 'Caixa sem fiado').click();
  const pair = dialog(page, 'Parear Caixa sem fiado');
  await field(pair, 'Conta fiado').selectOption(loose.id);
  await postAccountPairTab({ terminalAccountId: other.id, tabAccountId: loose.id }, request);
  await press(pair, 'Parear');
  await expect(
    pair.getByText('Esta conta fiado já está associada a um Terminal ativo'),
  ).toBeVisible();
  expect((await read('Caixa rival'))!.tabAccountId).toBe(loose.id);
  expect((await read('Caixa sem fiado'))!.tabAccountId ?? null).toBeNull();
  await press(pair, 'Cancelar');
  await press(pair, 'Descartar e fechar');

  // A busy coordination is a definite refusal: the same dialog may try again.
  const busy = 'As contas da filial estão sendo alteradas por outra operação; tente novamente';
  let refused = false;
  await page.route('**/bff/api/account/tab', async (route) => {
    if (refused || route.request().method() !== 'POST') return route.fallback();
    refused = true;
    await route.fulfill({ status: 409, json: { errorMessages: [busy] } });
  });
  await action(page, 'Criar conta fiado', 'Caixa sem fiado').click();
  const create = dialog(page, 'Criar conta fiado para Caixa sem fiado?');
  await press(create, 'Criar conta fiado');
  await expect(create.getByText(busy)).toBeVisible();
  expect((await read('Caixa sem fiado'))!.tabAccountId ?? null).toBeNull();
  await press(create, 'Criar conta fiado');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect((await read('Caixa sem fiado'))!.tabAccountId).toBeTruthy();

  const machine = (await postTerminal({ name: 'Equipamento reserva' }, request)).data;
  await opened(page, f, '/gestao/contas');
  await action(page, 'Trocar terminal CAIXA', 'Caixa rival').click();
  const swap = dialog(page, 'Trocar o terminal CAIXA de Caixa rival');
  await field(swap, 'Terminal CAIXA').selectOption(machine.id);
  await press(swap, 'Trocar terminal');
  await confirmed(page, 'Terminal CAIXA trocado.');
  expect((await read('Caixa rival'))!.terminalId).toBe(machine.id);
  await expect(rowOf(page, 'Equipamento reserva')).toContainText('Caixa rival');
});

test('[A05] bank account and cofre; edit with an immutable type; deactivation releases the pairing', async ({
  page,
}) => {
  const f = await operationalFixture('A05');
  const read = async (id: string) =>
    (await getAccount({ client: f.verifier.client })).data.accounts.find((row) => row.id === id);
  const named = async (name: string) =>
    (await getAccount({ client: f.verifier.client })).data.accounts.find(
      (row) => row.name === name,
    )!;
  await productLogin(page, f, f.manager, '/gestao/contas');
  await loaded(page);
  const form = dialog(page, 'Adicionar conta');
  await press(page, 'Adicionar conta');
  await form.getByRole('radio', { name: /^Conta bancária/ }).check();
  await field(form, 'Nome').fill('Conta corrente');
  await field(form, 'Instituição').fill('Banco Sintético');
  await field(form, 'Número').fill('0001-9');
  await press(form, 'Criar conta');
  await confirmed(page, 'Conta criada.');
  const bank = await named('Conta corrente');
  expect(bank).toMatchObject({
    type: 'BankAccount',
    institution: 'Banco Sintético',
    number: '0001-9',
  });
  await press(page, 'Adicionar conta');
  await form.getByRole('radio', { name: /^Cofre/ }).check();
  await field(form, 'Nome').fill('Cofre dos fundos');
  await press(form, 'Criar conta');
  await confirmed(page, 'Conta criada.');
  expect((await named('Cofre dos fundos')).type).toBe('Safe');

  await action(page, 'Editar', 'Conta corrente').click();
  const editor = dialog(page, 'Editar Conta corrente');
  await expect(
    editor.getByText('O tipo não pode ser mudado. Para outro tipo, crie outra conta.'),
  ).toBeVisible();
  await field(editor, 'Nome').fill('Conta principal');
  await field(editor, 'Número').fill('');
  await press(editor, 'Salvar');
  await confirmed(page, 'Conta salva.');
  const edited = (await read(bank.id))!;
  expect(edited).toMatchObject({ name: 'Conta principal', institution: 'Banco Sintético' });
  expect(edited.number ?? null).toBeNull();

  // The OFX identity keeps its one existing screen.
  await page
    .getByRole('link', { name: 'Identidade do extrato OFX: Conta principal', exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/gestao/conferencia-extrato\\?conta=${bank.id}`));
  await opened(page, f, '/gestao/contas');

  const cashbox = f.cashboxes[0]!;
  await action(page, 'Desativar', cashbox.name).click();
  const off = dialog(page, `Desativar ${cashbox.name}?`);
  await expect(off).toContainText('O pareamento é desfeito na mesma ação');
  await press(off, 'Desativar conta');
  await confirmed(page, 'Conta desativada.');
  expect(await read(cashbox.id)).toBeUndefined();
  const tab = (await read(cashbox.tabAccountId!))!;
  expect(tab.terminalAccountId ?? null).toBeNull();
  await expect(rowOf(page, tab.name)).toContainText('Sem caixa pareado');
});

test('[A06] client create as a Member, duplicate CPF, search and edit; deactivation only as Manager', async ({
  page,
}) => {
  const f = await operationalFixture('A06');
  const clients = async () => (await getClient({ client: f.verifier.client })).data.clients;
  await productLogin(page, f, f.operator, '/clientes');
  await loaded(page);
  const form = dialog(page, 'Adicionar cliente');
  await press(page, 'Adicionar cliente');
  await field(form, 'Nome').fill('José Antônio');
  await field(form, 'Telefone').fill('11987654321');
  await field(form, 'CPF').fill('52998224725');
  await expect(field(form, 'CPF')).toHaveValue('529.982.247-25');
  await press(form, 'Salvar');
  await confirmed(page, 'Cliente cadastrado.');
  const jose = (await clients()).find((row) => row.name === 'José Antônio')!;
  expect(jose.cpf).toBe('52998224725');

  await press(page, 'Adicionar cliente');
  await field(form, 'Nome').fill('Outra pessoa');
  await field(form, 'Telefone').fill('11911112222');
  await field(form, 'CPF').fill('52998224725');
  await press(form, 'Salvar');
  await expect(
    form.getByText('Já existe um cliente ativo com este CPF nesta filial'),
  ).toBeVisible();
  await expect(field(form, 'Nome')).toHaveValue('Outra pessoa');
  await field(form, 'CPF').fill('');
  await press(form, 'Salvar');
  await confirmed(page, 'Cliente cadastrado.');
  expect((await clients()).filter((row) => row.cpf === '52998224725')).toHaveLength(1);

  await field(page, 'Buscar por nome').fill('jose antonio');
  await expect(rowOf(page, 'José Antônio')).toBeVisible();
  await expect(rowOf(page, 'Outra pessoa')).toHaveCount(0);
  await expect(page.getByRole('main').getByRole('status').filter({ hasText: /^1 / })).toBeVisible();
  await action(page, 'Editar', 'José Antônio').click();
  const editor = dialog(page, 'Editar José Antônio');
  await field(editor, 'Endereço').fill('Rua Sintética, 10');
  await press(editor, 'Salvar');
  await confirmed(page, 'Cliente salvo.');
  expect((await clients()).find((row) => row.id === jose.id)).toMatchObject({
    address: 'Rua Sintética, 10',
    cpf: '52998224725',
  });
  await expect(page.getByRole('button', { name: /^Desativar/ })).toHaveCount(0);

  await productLogin(page, f, f.manager, '/clientes');
  await loaded(page);
  await action(page, 'Desativar', 'Outra pessoa').click();
  await press(dialog(page, 'Desativar Outra pessoa?'), 'Desativar cliente');
  await confirmed(page, 'Cliente desativado.');
  expect((await clients()).some((row) => row.name === 'Outra pessoa')).toBe(false);
});

test('[A07] a client created from Nova transação returns to the same form with its values kept', async ({
  page,
}) => {
  const f = await operationalFixture('A07');
  const tab = f.cashboxes[0]!.tabAccountId!;
  await startSyntheticSession(f);
  await productLogin(page, f, f.operator, `/transacoes/nova?conta=${tab}`);
  await field(page, 'Tipo de transação').selectOption(f.fiadoType.id);
  await field(page, 'Valor').fill('12,50');
  await field(page, 'Descrição').fill('Venda no balcão');
  await press(page, 'Cadastrar cliente');
  const form = dialog(page, 'Adicionar cliente');
  await field(form, 'Nome').fill('Cliente do balcão');
  await field(form, 'Telefone').fill('11933334444');
  await press(form, 'Salvar');
  await confirmed(page, 'Cliente cadastrado.');
  const client = (await getClient({ client: f.verifier.client })).data.clients.find(
    (row) => row.name === 'Cliente do balcão',
  )!;
  await expect(field(page, 'Cliente')).toHaveValue(client.id);
  await expect(field(page, 'Conta')).toHaveValue(tab);
  await expect(field(page, 'Tipo de transação')).toHaveValue(f.fiadoType.id);
  await expect(field(page, 'Valor')).toHaveValue(/12,50/);
  await expect(field(page, 'Descrição')).toHaveValue('Venda no balcão');
  await expect(page).toHaveURL(/\/transacoes\/nova/);
  await press(page, 'Registrar transação');
  await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
  const sold = (await activeTransactions(f)).filter((row) => row.clientId === client.id);
  expect(sold.length).toBeGreaterThan(0);
  expect(sold.every((row) => Math.abs(row.value) === 12.5)).toBe(true);
});

test('[A08] category and type create, edit and deactivate; system types cannot be changed', async ({
  page,
}) => {
  const f = await operationalFixture('A08');
  const category = async (name: string) =>
    (await getCategory({ client: f.verifier.client })).data.items.find((row) => row.name === name);
  const type = async (name: string) =>
    (await getTransactionType({ client: f.verifier.client })).data.items.find(
      (row) => row.name === name,
    );
  await productLogin(page, f, f.manager, '/gestao/categorias');
  await loaded(page);
  await press(page, 'Nova categoria');
  let form = dialog(page, 'Nova categoria');
  await field(form, 'Nome').fill('Serviços extras');
  await field(form, 'Direção padrão').selectOption('In');
  await press(form, 'Salvar');
  await confirmed(page, 'Categoria criada.');
  const extras = (await category('Serviços extras'))!;
  expect(extras.defaultDirection).toBe('In');
  await action(page, 'Editar nome', 'Serviços extras').click();
  form = dialog(page, 'Editar Serviços extras');
  await expect(form.getByText(/A direção não pode ser mudada/)).toBeVisible();
  await field(form, 'Nome').fill('Serviços da loja');
  await press(form, 'Salvar');
  await confirmed(page, 'Categoria salva.');
  expect((await category('Serviços da loja'))!.id).toBe(extras.id);

  await page.getByRole('tab', { name: /^Tipos de transação/ }).click();
  await press(page, 'Novo tipo');
  form = dialog(page, 'Novo tipo de transação');
  await field(form, 'Categoria').selectOption(extras.id);
  await field(form, 'Nome').fill('Cópia e impressão');
  await field(form, 'Regra de vencimento').selectOption('SameDay');
  await press(form, 'Salvar');
  await confirmed(page, 'Tipo criado.');
  expect(await type('Cópia e impressão')).toMatchObject({
    categoryId: extras.id,
    settlementRule: 'SameDay',
    settlementInstrument: 'None',
    monthlyFinancialRole: 'None',
    financialClass: 'Unclassified',
  });
  await action(page, 'Editar', 'Cópia e impressão').click();
  form = dialog(page, 'Editar Cópia e impressão');
  await expect(form.getByText('A categoria de um tipo não pode ser mudada.')).toBeVisible();
  await field(form, 'Nome').fill('Impressão');
  await press(form, 'Salvar');
  await confirmed(page, 'Tipo salvo.');
  expect((await type('Impressão'))!.categoryId).toBe(extras.id);

  // Each conditional choice appears only where the server accepts it.
  await press(page, 'Novo tipo');
  form = dialog(page, 'Novo tipo de transação');
  const roles = field(form, 'Relatório financeiro mensal').locator('option');
  const outgoing = (await getCategory({ client: f.verifier.client })).data.items.find(
    (row) => row.name === 'Despesas Administrativas',
  )!;
  await field(form, 'Categoria').selectOption(outgoing.id);
  await expect(roles).toHaveText(['Nenhuma', 'Sobra (perda comercial)']);
  await expect(field(form, 'Forma de recebimento de fiado')).toBeDisabled();
  await field(form, 'Relatório financeiro mensal').selectOption('CommercialLeftover');
  await field(form, 'Categoria').selectOption(extras.id);
  await expect(roles).toHaveText(['Nenhuma', 'Tarifa de bolão', 'Tarifa especial']);
  await expect(field(form, 'Relatório financeiro mensal')).toHaveValue('None');
  await field(form, 'Relatório financeiro mensal').selectOption('BolaoServiceFee');
  await field(form, 'Nome').fill('Recebimento na loja');
  await field(form, 'Regra de vencimento').selectOption('SameDay');
  await form.getByRole('checkbox', { name: /^Exige conta fiado e cliente/ }).check();
  await expect(form.getByRole('button', { name: 'Salvar', exact: true })).toBeDisabled();
  await field(form, 'Forma de recebimento de fiado').selectOption('CountedCash');
  await press(form, 'Salvar');
  await confirmed(page, 'Tipo criado.');
  expect(await type('Recebimento na loja')).toMatchObject({
    requiresTabAccountAndClient: true,
    fiadoPaymentKind: 'CountedCash',
    monthlyFinancialRole: 'BolaoServiceFee',
  });
  await action(page, 'Editar', 'Recebimento na loja').click();
  form = dialog(page, 'Editar Recebimento na loja');
  await field(form, 'Forma de recebimento de fiado').selectOption('NonCash');
  await press(form, 'Salvar');
  await confirmed(page, 'Tipo salvo.');
  expect((await type('Recebimento na loja'))!.fiadoPaymentKind).toBe('NonCash');

  // A system type names who writes it and offers neither editing nor deactivation.
  const system = rowOf(page, 'Escrito só pelo campo Tarifa Bolão do fechamento.');
  await expect(system).toBeVisible();
  await expect(action(page, 'Editar', 'Tarifa Bolão')).toHaveCount(0);
  await expect(action(page, 'Desativar', 'Tarifa Bolão')).toHaveCount(0);

  await action(page, 'Desativar', 'Impressão').click();
  await press(dialog(page, 'Desativar Impressão?'), 'Desativar tipo');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await type('Impressão')).toBeUndefined();
  await page.getByRole('tab', { name: /^Categorias/ }).click();
  await action(page, 'Desativar', 'Serviços da loja').click();
  await press(dialog(page, 'Desativar Serviços da loja?'), 'Desativar categoria');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await category('Serviços da loja')).toBeUndefined();
  await expect(action(page, 'Desativar', 'Receita')).toHaveCount(0);
});

test('[A09] classification kept, changed and cleared; posted rows change only by reviewed reclassification', async ({
  page,
}) => {
  const f = await operationalFixture('A09');
  const [year, month] = [Number(f.today.slice(0, 4)), Number(f.today.slice(5, 7))];
  const type = async () =>
    (await getTransactionType({ client: f.verifier.client })).data.items.find(
      (row) => row.id === f.pixType.id,
    )!;
  await startSyntheticSession(f);
  await productLogin(page, f, f.operator, `/transacoes/nova?conta=${f.cashboxes[0]!.id}`);
  await field(page, 'Tipo de transação').selectOption(f.pixType.id);
  await field(page, 'Valor').fill('30,00');
  await press(page, 'Registrar transação');
  await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
  const posted = (await activeTransactions(f)).find(
    (row) => row.transactionTypeId === f.pixType.id,
  )!;
  const frozen = async () =>
    (await getTransactionTransactionId(posted.id, { client: f.verifier.client })).data
      .classification!;
  const reported = async () =>
    (
      await getReportFinancialResult(
        { Year: year, Month: month, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data.entries.find((row) => row.transactionId === posted.id)!.financialClass;
  expect(await reported()).toBe('CaixaAndClientMoney');

  await productLogin(page, f, f.manager, '/gestao/categorias?aba=tipos');
  await loaded(page);
  const edit = async (change: (form: ReturnType<typeof dialog>) => Promise<void>) => {
    const { name } = await type();
    await action(page, 'Editar', name).click();
    const form = dialog(page, `Editar ${name}`);
    await change(form);
    await press(form, 'Salvar');
    await confirmed(page, 'Tipo salvo.');
  };
  await edit((form) => field(form, 'Nome').fill('PIX do balcão'));
  expect(await type()).toMatchObject({
    name: 'PIX do balcão',
    settlementInstrument: 'Pix',
    financialClass: 'CaixaAndClientMoney',
  });
  await edit(async (form) => {
    await field(form, 'Classe financeira').selectOption('ShopFeesAndIncome');
    await expect(
      form.getByText('A classificação vale para os próximos lançamentos.'),
    ).toBeVisible();
  });
  const changed = 'ShopFeesAndIncome';
  expect((await type()).financialClass).toBe(changed);
  // Frozen at posting: the row and the report keep what was recorded.
  expect((await frozen()).financialClass).toBe('CaixaAndClientMoney');
  expect(await reported()).toBe('CaixaAndClientMoney');

  await action(page, 'Reclassificar período', 'PIX do balcão').click();
  await expect(
    page.getByRole('heading', { name: 'Reclassificar período aberto: PIX do balcão' }),
  ).toBeFocused();
  await press(page, 'Buscar transações');
  await expect(page.getByRole('heading', { name: /^1 transação será alterada/ })).toBeVisible();
  await field(page, 'Motivo').fill('Classificação corrigida na prova');
  await press(page, 'Reclassificar 1 transação');
  await expect(page.getByText('1 transação reclassificada.')).toBeVisible();
  expect((await frozen()).financialClass).toBe(changed);
  expect(await reported()).toBe(changed);

  await edit(async (form) => {
    await field(form, 'Classe financeira').selectOption('Unclassified');
    await field(form, 'Recebível').selectOption('None');
  });
  expect(await type()).toMatchObject({
    settlementInstrument: 'None',
    financialClass: 'Unclassified',
    monthlyFinancialRole: 'None',
  });
  expect((await frozen()).financialClass).toBe(changed);

  // Someone else reclassifies the reviewed rows first: refused verbatim, cleared by a new search.
  const window = { DateFrom: `${f.today.slice(0, 8)}01`, DateTo: f.today };
  const name = 'PIX do balcão';
  const search = async () => {
    await action(page, 'Reclassificar período', name).click();
    await press(page, 'Buscar transações');
    await expect(page.getByRole('heading', { name: /^1 transação será alterada/ })).toBeVisible();
    await field(page, 'Motivo').fill('Segunda correção na prova');
  };
  await search();
  const candidates = (
    await getTransactionTypeIdReclassificationCandidates(f.pixType.id, window, {
      client: f.owner.client,
    })
  ).data.rows;
  await postTransactionTypeIdReclassify(
    f.pixType.id,
    {
      dateFrom: window.DateFrom,
      dateTo: window.DateTo,
      reason: 'Outra pessoa corrigiu antes',
      rows: candidates.map((row) => ({ transactionId: row.transactionId, version: row.version })),
    },
    { client: f.owner.client },
  );
  await press(page, 'Reclassificar 1 transação');
  const stale = page.getByText('Os lançamentos a reclassificar mudaram desde a consulta', {
    exact: false,
  });
  await expect(stale).toBeVisible();
  await press(page, 'Buscar transações');
  await expect(stale).toHaveCount(0);
  await expect(page.getByText(/^Nenhuma transação a reclassificar/)).toBeVisible();

  // The change is applied but its answer is lost: the list empties and the check stays available.
  await press(page, 'Voltar para os tipos');
  await edit(async (form) => {
    await field(form, 'Classe financeira').selectOption(changed);
  });
  await search();
  const writes = recordWrites(page);
  await loseAnswer(page, `/transaction-type/${f.pixType.id}/reclassify`, 'POST');
  await press(page, 'Reclassificar 1 transação');
  await expect(page.getByText('Resultado não confirmado')).toBeVisible();
  await expect(page.getByText(/^Nenhuma transação a reclassificar/)).toBeVisible();
  await press(page, 'Verificar o resultado');
  await expect(page.getByText('1 transação reclassificada.')).toBeVisible();
  expect((await frozen()).financialClass).toBe(changed);
  expect(writes).toEqual([`POST /transaction-type/${f.pixType.id}/reclassify`]);
});

test('[A09] a period with locked dates is named, refused by the server and then narrowed', async ({
  page,
}) => {
  // An approved close last month makes it the branch's first operational month, so it can lock.
  const now = new Date();
  const prior = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 20))
    .toISOString()
    .slice(0, 10);
  let f;
  await branchClock(prior);
  try {
    f = await operationalFixture('A09-locked');
    const session = await startSyntheticSession(f);
    await submitSyntheticCount(f, session.id, f.operator, 0);
    await branchClock(prior, '12:01');
    await finishSyntheticSession(f, session.id);
    await approveFixture(f, session.id);
  } finally {
    await branchClock(null);
  }
  await lockThrough(f, Number(prior.slice(0, 4)), Number(prior.slice(5, 7)));
  f.today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  await startSyntheticSession(f);
  await productLogin(page, f, f.operator, `/transacoes/nova?conta=${f.cashboxes[0]!.id}`);
  await field(page, 'Tipo de transação').selectOption(f.pixType.id);
  await field(page, 'Valor').fill('30,00');
  await press(page, 'Registrar transação');
  await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();

  await productLogin(page, f, f.manager, '/gestao/categorias?aba=tipos');
  await loaded(page);
  const notice = page.getByText(/^O período inclui datas bloqueadas até \d{2}\/\d{2}\/\d{4}\.$/);
  const search = async (from: string) => {
    await field(page, 'De').fill(br(from));
    await press(page, 'Buscar transações');
  };
  await action(page, 'Reclassificar período', f.pixType.name).click();
  await search(prior);
  await expect(notice).toBeVisible();
  await expect(page.getByText('A busca considerou só as datas abertas do período.')).toBeVisible();
  await press(page, 'Voltar para os tipos');

  await action(page, 'Editar', f.pixType.name).click();
  const form = dialog(page, `Editar ${f.pixType.name}`);
  await field(form, 'Classe financeira').selectOption('ShopFeesAndIncome');
  await press(form, 'Salvar');
  await confirmed(page, 'Tipo salvo.');
  await action(page, 'Reclassificar período', f.pixType.name).click();
  await search(prior);
  await expect(notice).toBeVisible();
  await field(page, 'Motivo').fill('Correção na prova');
  await press(page, 'Reclassificar 1 transação');
  const refused = page.getByText(
    'O período inclui datas bloqueadas; lançamentos de meses bloqueados nunca são reclassificados.',
  );
  await expect(refused).toBeVisible();
  await search(`${f.today.slice(0, 8)}01`);
  await expect(notice).toHaveCount(0);
  await expect(refused).toHaveCount(0);
  await press(page, 'Reclassificar 1 transação');
  await expect(page.getByText('1 transação reclassificada.')).toBeVisible();
});
