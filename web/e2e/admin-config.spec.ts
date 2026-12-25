import { expect, test } from '@playwright/test';
import {
  getBranchUsers,
  getHoliday,
  getProduct,
  getSessionSessionIdReview,
  getSetting,
  putSetting,
  toIfMatch,
} from '@loto/api';
import {
  action,
  br,
  confirmed,
  dialog,
  field,
  loaded,
  opened,
  press,
  recordWrites,
  rowOf,
} from './admin-helpers';
import { operationalFixture, productLogin, startSyntheticSession } from './operational-fixtures';
import { changeRole } from './operational-proof-helpers';

test('[A10] product create and reorder, partial failure and the protected product; the next count follows', async ({
  page,
}) => {
  const f = await operationalFixture('A10');
  const products = async () =>
    (await getProduct({ client: f.verifier.client })).data.items.toSorted(
      (a, b) => a.displayOrder - b.displayOrder,
    );
  const position = async (name: string) => (await products()).findIndex((row) => row.name === name);
  await productLogin(page, f, f.manager, '/gestao/produtos');
  await loaded(page);
  await press(page, 'Adicionar produto');
  const form = dialog(page, 'Adicionar produto');
  await field(form, 'Nome').fill('Moedas');
  await press(form, 'Salvar');
  await confirmed(page, 'Produto adicionado.');
  expect(await position('Moedas')).toBe((await products()).length - 1);

  await action(page, 'Mover para cima', 'Jogos').click();
  await expect(page.getByText('Jogos agora é o 2º da contagem.')).toBeVisible();
  expect((await products()).slice(0, 3).map((row) => row.name)).toEqual([
    'Telesena',
    'Jogos',
    'Raspadinha',
  ]);
  await expect(action(page, 'Mover para cima', 'Jogos')).toBeFocused();

  // The second of the two saves is refused: the screen says what was saved and waits.
  let puts = 0;
  await page.route('**/bff/api/product/*', async (route) => {
    if (route.request().method() !== 'PUT' || ++puts !== 2) return route.fallback();
    await route.fulfill({ status: 409, json: { errorMessages: ['Recusa sintética.'] } });
  });
  await action(page, 'Mover para cima', 'Jogos').click();
  await expect(page.getByText('A nova ordem foi salva só em parte.')).toBeVisible();
  await expect(page.getByText('Recusa sintética.')).toBeVisible();
  expect(puts).toBe(2);
  await press(page, 'Concluir a nova ordem');
  await expect(page.getByText('Jogos agora é o 1º da contagem.')).toBeVisible();
  expect((await products()).slice(0, 2).map((row) => row.name)).toEqual(['Jogos', 'Telesena']);
  await page.unrouteAll({ behavior: 'wait' });

  // An unknown answer is settled by reading, never by sending again.
  const writes = recordWrites(page);
  let lost = false;
  await page.route('**/bff/api/product/*', async (route) => {
    if (route.request().method() !== 'PUT' || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await action(page, 'Mover para cima', 'Telesena').click();
  await expect(page.getByText('Resultado não confirmado')).toBeVisible();
  expect(writes).toHaveLength(1);
  await press(page, 'Verificar a ordem');
  await expect(page.getByText('A nova ordem foi salva só em parte.')).toBeVisible();
  expect(writes).toHaveLength(1);
  await press(page, 'Concluir a nova ordem');
  await expect(page.getByText('Telesena agora é o 1º da contagem.')).toBeVisible();
  await page.unrouteAll({ behavior: 'wait' });

  await expect(action(page, 'Desativar', 'Diferença Caixa')).toHaveCount(0);
  await action(page, 'Editar', 'Diferença Caixa').click();
  const system = dialog(page, 'Editar Diferença Caixa');
  await expect(system.getByText(/o nome é reservado/)).toBeVisible();
  await expect(system.getByRole('textbox')).toHaveCount(1);
  await press(system, 'Cancelar');

  const session = await startSyntheticSession(f);
  const review = (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data;
  const expected = (await products())
    .map((row) => row.name)
    .filter((name) => name !== 'Diferença Caixa');
  expect(review.items.filter((row) => !row.isCashVarianceProduct)).toHaveLength(expected.length);
  await productLogin(page, f, f.operator, `/fechamentos/${session.id}`);
  const counts = page.getByLabel(/^Fechamento · /);
  await expect(counts).toHaveCount(expected.length);
  const shown = await page.getByRole('main').evaluate(
    (main, names) =>
      names
        .map((name) => ({
          name,
          at: [...main.querySelectorAll('input')].findIndex(
            (input) =>
              (input.getAttribute('aria-label') ?? input.labels?.[0]?.textContent ?? '') ===
              `Fechamento · ${name}`,
          ),
        }))
        .sort((a, b) => a.at - b.at)
        .map((row) => row.name),
    expected,
  );
  expect(shown).toEqual(expected);
});

test('[A11] holidays: manual entry, import preview, import, repeated import and provider outage', async ({
  page,
}) => {
  const f = await operationalFixture('A11');
  const year = Number(f.today.slice(0, 4)) + 1;
  const holidays = async () =>
    (await getHoliday({ Year: year, Page: 1, PageSize: 100 }, { client: f.verifier.client })).data
      .items;
  await productLogin(page, f, f.manager, '/gestao/feriados');
  await loaded(page);
  await press(page, 'Próximo ano');
  await expect(page.getByText(`Nenhum feriado em ${year}.`)).toBeVisible();
  await press(page, 'Adicionar feriado');
  const form = dialog(page, 'Adicionar feriado');
  await field(form, 'Data').fill(`21/04/${year}`);
  await field(form, 'Descrição').fill('Aniversário da cidade');
  await press(form, 'Salvar');
  await confirmed(page, '1 feriado adicionado.');
  expect(await holidays()).toMatchObject([{ description: 'Aniversário da cidade' }]);

  // The same date again is refused with the server's words, and the input stays.
  await press(page, 'Adicionar feriado');
  await field(form, 'Data').fill(`21/04/${year}`);
  // A typed date is enough: Salvar works on the first press, with the field still focused.
  await press(form, 'Salvar');
  await expect(
    form.getByText('Já existe um feriado ativo para esta data nesta filial'),
  ).toBeVisible();
  await expect(field(form, 'Data')).toHaveValue(`21/04/${year}`);
  await press(form, 'Cancelar');
  await press(form, 'Descartar e fechar');

  await press(page, 'Adicionar feriado');
  await field(form, 'Data').fill(`02/01/${year}`);
  await field(form, 'Data').press('Enter');
  await confirmed(page, '1 feriado adicionado.');
  const extra = br(`${year}-01-02`);
  expect(await holidays()).toHaveLength(2);
  await action(page, 'Desativar', extra).click();
  await press(dialog(page, `Desativar o feriado de ${extra}?`), 'Desativar feriado');
  await confirmed(page, 'Feriado desativado.');

  const writes = recordWrites(page);
  await press(page, 'Importar feriados nacionais');
  const importer = dialog(page, `Importar feriados nacionais de ${year}`);
  await field(importer, 'Fonte').selectOption('BrasilApi');
  await press(importer, 'Ver prévia');
  await expect(
    importer.getByText('Não foi possível consultar a fonte externa de feriados'),
  ).toBeVisible();
  await expect(importer.getByRole('button', { name: 'Importar', exact: true })).toHaveCount(0);
  await field(importer, 'Fonte').selectOption('Nager');
  await press(importer, 'Ver prévia');
  // The source's three rows plus the seven the API completes from its own national calendar.
  await expect(importer.getByRole('row').filter({ hasText: 'Nager.Date' })).toHaveCount(3);
  await expect(importer.getByText('9 feriados novos · 1 já existe')).toBeVisible();
  await expect(importer.getByRole('row').filter({ hasText: 'Tiradentes' })).toContainText(
    'Já existe',
  );
  // Reading the preview wrote nothing.
  expect(writes).toEqual([]);
  expect(await holidays()).toHaveLength(1);
  await press(importer, 'Importar');
  await expect(importer.getByText('9 importados · 1 ignorado')).toBeVisible();
  await expect(importer.getByRole('row').filter({ hasText: 'Tiradentes' })).toContainText(
    'Ignorado',
  );
  await press(importer, 'Concluir');
  expect(await holidays()).toHaveLength(10);
  expect((await holidays()).find((row) => row.date.slice(5, 10) === '04-21')!.description).toBe(
    'Aniversário da cidade',
  );

  await press(page, 'Importar feriados nacionais');
  await field(importer, 'Fonte').selectOption('Nager');
  await press(importer, 'Ver prévia');
  await expect(importer.getByText('0 feriados novos · 10 já existem')).toBeVisible();
  await press(importer, 'Importar');
  await expect(importer.getByText('0 importados · 10 ignorados')).toBeVisible();
  await press(importer, 'Concluir');
  expect(await holidays()).toHaveLength(10);

  const proclamation = br(`${year}-11-15`);
  await action(page, 'Editar descrição', proclamation).click();
  const editor = dialog(page, `Editar o feriado de ${proclamation}`);
  await expect(editor.getByText('Para mudar a data, desative e crie de novo.')).toBeVisible();
  await field(editor, 'Descrição').fill('Proclamação');
  await press(editor, 'Salvar');
  await confirmed(page, 'Descrição salva.');
  expect((await holidays()).some((row) => row.description === 'Proclamação')).toBe(true);
  await action(page, 'Desativar', proclamation).click();
  await press(dialog(page, `Desativar o feriado de ${proclamation}?`), 'Desativar feriado');
  await confirmed(page, 'Feriado desativado.');
  expect(await holidays()).toHaveLength(9);

  // The years the API accepts are the ends of the selector.
  await opened(page, f, '/gestao/feriados?ano=2200');
  await expect(page.getByRole('heading', { name: 'Feriados de 2200' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Próximo ano' })).toBeDisabled();
  await opened(page, f, '/gestao/feriados?ano=1900');
  await expect(page.getByRole('heading', { name: 'Feriados de 1900' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ano anterior' })).toBeDisabled();
});

test('[A12] settings: unchanged sends nothing; target, lunch and a stale version', async ({
  page,
}) => {
  const f = await operationalFixture('A12');
  const setting = async () => (await getSetting({ client: f.verifier.client })).data;
  const before = await setting();
  await productLogin(page, f, f.manager, '/gestao/configuracoes');
  await loaded(page);
  const writes = recordWrites(page);
  const save = page.getByRole('button', { name: 'Salvar', exact: true });
  const hours = page.getByLabel('Meta diária: horas');
  const minutes = page.getByLabel('Meta diária: minutos');
  await expect(save).toBeDisabled();
  const kept = await hours.inputValue();
  await hours.fill('9');
  await hours.fill(kept);
  await expect(save).toBeDisabled();
  await minutes.fill('01');
  await expect(page.getByText(/múltiplos de 3/)).toBeVisible();
  await expect(save).toBeDisabled();
  expect(writes).toEqual([]);

  await hours.fill('6');
  await minutes.fill('30');
  await save.click();
  const target = dialog(page, 'Confirmar alteração de meta?');
  await expect(target).toContainText(`será aplicada a partir de hoje, ${br(f.today)}`);
  await press(target, 'Cancelar');
  expect(writes).toEqual([]);
  await save.click();
  await press(target, 'Confirmar e salvar');
  await confirmed(page, 'Configurações salvas.');
  const first = await setting();
  expect(first.dailyTargetHours).toBe(6.5);
  expect(first.lunchDeductionOver6H).toBe(before.lunchDeductionOver6H);
  expect(writes).toEqual(['PUT /setting']);
  await expect(save).toBeDisabled();

  await page.getByLabel('Desconto de almoço acima de 6h: horas').fill('2');
  await page.getByLabel('Desconto de almoço acima de 6h: minutos').fill('00');
  await save.click();
  const lunch = dialog(page, 'Confirmar alteração das regras de jornada?');
  // Someone else saves while the confirmation is open.
  await putSetting(
    { dailyTargetHours: '7.00' },
    { 'If-Match': toIfMatch(first.version) },
    { client: f.owner.client },
  );
  await press(lunch, 'Confirmar e salvar');
  await press(lunch, 'Recarregar e conferir');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('As configurações foram recarregadas.')).toBeVisible();
  expect((await setting()).lunchDeductionOver6H).toBe(before.lunchDeductionOver6H);
  await expect(page.getByLabel('Desconto de almoço acima de 6h: horas')).toHaveValue('2');
  // The untouched target follows the other person's save and the old refusal is gone, on the form
  // and in the next confirmation.
  const refusal = page.getByText('Não foi possível salvar.');
  const reload = page.getByRole('button', { name: 'Recarregar e conferir' });
  await expect(hours).toHaveValue('7');
  await expect(minutes).toHaveValue('00');
  await expect(refusal).toHaveCount(0);
  await save.click();
  await expect(lunch).toBeVisible();
  await expect(refusal).toHaveCount(0);
  await expect(reload).toHaveCount(0);
  await press(lunch, 'Confirmar e salvar');
  await confirmed(page, 'Configurações salvas.');
  expect(await setting()).toMatchObject({ dailyTargetHours: 7, lunchDeductionOver6H: 2 });

  // The seeded 7h 20min, untouched, never blocks a lunch change after someone moves the target.
  const moveTarget = async (dailyTargetHours: string) =>
    putSetting(
      { dailyTargetHours },
      { 'If-Match': toIfMatch((await setting()).version) },
      { client: f.owner.client },
    );
  await moveTarget('7.33');
  await opened(page, f, '/gestao/configuracoes');
  await expect(minutes).toHaveValue('20');
  await page.getByLabel('Desconto de almoço acima de 4h: minutos').fill('30');
  await save.click();
  await moveTarget('8.00');
  await press(lunch, 'Confirmar e salvar');
  await press(lunch, 'Recarregar e conferir');
  await expect(hours).toHaveValue('8');
  await expect(minutes).toHaveValue('00');
  await expect(page.getByText(/múltiplos de 3/)).toHaveCount(0);
  await save.click();
  await press(lunch, 'Confirmar e salvar');
  await confirmed(page, 'Configurações salvas.');
  expect(await setting()).toMatchObject({ dailyTargetHours: 8, lunchDeductionOver4H: 0.5 });

  await page.getByRole('link', { name: 'Ir para fechamento mensal' }).click();
  await expect(page).toHaveURL(
    new RegExp(
      `/relatorios/fechamento-mensal/${f.today.slice(0, 4)}/${Number(f.today.slice(5, 7))}$`,
    ),
  );
});

test('[A13] member roles by Manager and by Admin; the own row and the last Admin are protected', async ({
  page,
}) => {
  const f = await operationalFixture('A13');
  const roleOf = async (userId: string) =>
    (await getBranchUsers({ client: f.verifier.client })).data.branchUsers.find(
      (row) => row.userId === userId,
    )!.role;
  const [me, admin, target] = ['revisor A13', 'verificador A13', 'sem-vinculo A13'];
  await productLogin(page, f, f.manager, '/gestao/membros');
  await loaded(page);
  await expect(rowOf(page, me)).toContainText('Você não pode alterar o próprio cargo');
  await expect(rowOf(page, admin)).toContainText('Somente um administrador');
  for (const name of [me, admin]) {
    await expect(action(page, 'Alterar função', name)).toBeDisabled();
    await expect(action(page, 'Remover acesso', name)).toBeDisabled();
  }
  await action(page, 'Alterar função', target).click();
  const form = dialog(page, `Alterar função de ${target}`);
  await expect(form.getByRole('radio', { name: /^Administrador/ })).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Salvar', exact: true })).toBeDisabled();
  await form.getByRole('radio', { name: /^Gerente/ }).check();
  await press(form, 'Salvar');
  await confirmed(page, `${target} agora é Gerente.`);
  expect(await roleOf(f.unlinked.userId)).toBe('Manager');
  // Removing access is the guided offboarding flow (Web M11), never a direct action here.
  await page.getByRole('link', { name: `Remover acesso: ${target}`, exact: true }).click();
  await expect(page).toHaveURL(/\/gestao\/membros\/[0-9a-f-]{36}\/desligar$/);
  await expect(page.getByRole('heading', { name: 'Passo 1 de 5 · Acesso' })).toBeVisible();

  await changeRole(f, f.manager, 'Admin');
  await productLogin(page, f, f.manager, '/gestao/membros');
  await loaded(page);
  await action(page, 'Alterar função', target).click();
  await form.getByRole('radio', { name: /^Administrador/ }).check();
  await press(form, 'Salvar');
  await confirmed(page, `${target} agora é Administrador.`);
  expect(await roleOf(f.unlinked.userId)).toBe('Admin');
  for (const name of [target, admin, 'Gestor A13']) {
    await action(page, 'Alterar função', name).click();
    const change = dialog(page, `Alterar função de ${name}`);
    await change.getByRole('radio', { name: /^Gerente/ }).check();
    await press(change, 'Salvar');
    await confirmed(page, `${name} agora é Gerente.`);
  }
  // One active Admin is left, and the screen offers no way to take that access away.
  const people = (await getBranchUsers({ client: f.owner.client })).data.branchUsers;
  expect(
    people.filter((row) => row.active && row.role === 'Admin').map((row) => row.userId),
  ).toEqual([f.manager.userId]);
  await expect(action(page, 'Alterar função', me)).toBeDisabled();
  await expect(action(page, 'Remover acesso', me)).toBeDisabled();
  await page.getByRole('tab', { name: 'Convites' }).click();
  await field(page, 'Situação').selectOption('Accepted');
  await expect(rowOf(page, f.manager.credentials.email)).toBeVisible();
  await expect(page.getByRole('button', { name: /cancelar|reenviar/i })).toHaveCount(0);
  // v70 (gap AC closed): the section explains Cancelar convite; an accepted row offers neither action.
  await expect(page.getByText(/Cancelar convite faz o link deixar de valer agora/)).toBeVisible();
});
