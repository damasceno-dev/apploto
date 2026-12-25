import { randomUUID } from 'node:crypto';
import { addDays, parseCalendarDate, formatDate } from '@loto/core';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect, test, type Page, type Locator } from '@playwright/test';
import {
  getSessionSessionIdReview,
  getSessionSessionIdHistory,
  getTransaction,
  getTransactionTransactionId,
  getReceivableTransactionId,
  getBankReceiptReceiptId,
  getCardProvider,
  getSessionOpeningProposal,
  postSessionStart,
  getSessionOpeningDiscrepancyDiscrepancyIdResponsibility,
  getGoLiveImportsId,
  getSession,
  putSessionSessionIdItems,
  deleteProductProductId,
  postTransaction,
  postSessionSessionIdReject,
  postSessionSessionIdApprove,
  postSessionSessionIdHandover,
  getClientClientIdFiadoStatement,
  toIfMatch,
  type ResponseTransactionTypeJson,
} from '@loto/api';
import {
  operationalFixture,
  productLogin,
  startSyntheticSession,
  submitSyntheticCount,
  finishSyntheticSession,
  type OperationalFixture,
} from './operational-fixtures';

async function keyboardReach(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let step = 0; step < 250; step++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Keyboard focus could not reach the requested product control.');
}
async function keyboardFill(page: Page, target: Locator, value: string) {
  await expect(target).toBeEditable();
  await keyboardReach(page, target);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(value);
  await page.keyboard.press('Tab');
}
async function keyboardActivate(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  await keyboardReach(page, target);
  await page.keyboard.press('Enter');
}

async function movement(
  page: Page,
  fixture: OperationalFixture,
  type: ResponseTransactionTypeJson,
  amount: string,
  account = fixture.cashboxes[0]!.id,
  draft = false,
) {
  await page.goto(`${fixture.base}/transacoes/nova?conta=${account}`);
  await page.getByLabel('Tipo de transação', { exact: true }).selectOption(type.id);
  await page.getByLabel('Valor', { exact: true }).fill(amount);
  if (type.requiresTabAccountAndClient)
    await page.getByLabel('Cliente', { exact: true }).selectOption(fixture.customer.id);
  await page
    .getByRole('button', { name: draft ? 'Salvar rascunho' : 'Registrar transação', exact: true })
    .click();
  await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
}
async function countThroughUi(
  page: Page,
  fixture: OperationalFixture,
  sessionId: string,
  cash = '10,00',
  beforeConfer?: () => Promise<void>,
) {
  const source = (await getSessionSessionIdReview(sessionId, { client: fixture.verifier.client }))
    .data;
  await page.goto(`${fixture.base}/fechamentos/${sessionId}`);
  for (const row of source.items.filter((row) => !row.isCashVarianceProduct))
    await page
      .getByLabel(`Fechamento · ${row.productName}`, { exact: true })
      .fill(row.productName === 'Dinheiro' ? cash : '0');
  await beforeConfer?.();
  await expect(page.getByRole('button', { name: 'Conferir', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Conferir', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
  await page.getByRole('button', { name: 'Enviar para aprovação', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await getSessionSessionIdReview(sessionId, { client: fixture.verifier.client })).data
          .status,
    )
    .toBe('Submitted');
}

test('[W01] product roles, unlinked state and cross-branch resource privacy', async ({ page }) => {
  const f = await operationalFixture('W01');
  await test.step('assert: role and linked-account boundaries', async () => {
    await productLogin(page, f, f.unlinked, '/turno/hoje');
    await expect(
      page.getByText('Seu login ainda não está vinculado a um operador desta filial.', {
        exact: true,
      }),
    ).toBeVisible();
    let reads = 0;
    page.on('request', (request) => {
      if (request.url().includes('/report/manager-queue')) reads++;
    });
    await page.goto(`${f.base}/gestao/fila`);
    await expect(
      page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
    ).toBeVisible();
    expect(reads).toBe(0);
    await productLogin(page, f, f.manager, '/gestao/fila');
    await expect(
      page.getByRole('heading', { name: 'Fila de trabalho', exact: true }),
    ).toBeVisible();
  });
  await test.step('assert: cross-branch resource privacy', async () => {
    const other = await operationalFixture('W01-other');
    const source = await startSyntheticSession(other);
    await page.goto(`${f.base}/gestao/conferencia/${source.id}`);
    await expect(
      page.getByText('Não foi possível ler este fechamento.', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(other.cashboxes[0]!.name, { exact: true })).toHaveCount(0);
  });
  await test.step('api: current branch retains its own empty session scope', async () => {
    const list = (await getTransaction({ Mine: false }, { client: f.verifier.client })).data;
    expect(list.totalCount).toBe(0);
  });
});

test('[W18] imported obligation is consumed through the real operator entry flow', async ({
  page,
}) => {
  const f = await operationalFixture('W18');
  await test.step('assert: entry, branch-tabs, session, writes and go-live regressions', async () => {
    // The runner executes these actual suites first; the report validator also
    // requires every recorded regression result, rather than trusting this step.
    expect(test.info().project.dependencies).toContain('regressions');
    await productLogin(page, f, f.manager, '/gestao/implantacao');
    await expect(page.getByRole('heading', { name: 'Implantação da filial' })).toBeVisible();
  });
  await test.step('assert: imported opening consumed by operator flow', async () => {
    await page.getByLabel('Versão da exportação').selectOption('windows');
    await page.getByLabel('Codificação', { exact: true }).selectOption('utf-8-sig');
    const directory = path.resolve('../server/tests/CommonTestUtilities/Fixtures/Access/windows');
    const files = await Promise.all(
      (await readdir(directory))
        .filter((name) => name.endsWith('.csv'))
        .map(async (name) => ({
          name,
          mimeType: 'text/csv',
          buffer: await readFile(path.join(directory, name)),
        })),
    );
    await page.getByLabel('Tabelas CSV').setInputFiles(files);
    await page.getByRole('button', { name: 'Enviar para revisão' }).click();
    await page.getByLabel('Filtrar tabela ou pendência').fill('TblLancamentos');
    await page.getByText('TblLancamentos · registro 1 · Pendente', { exact: true }).click();
    await page.getByLabel('Destino do registro').selectOption('OpeningFiado');
    await page
      .getByLabel('Motivo e evidência')
      .fill('Obrigação sintética de origem importada, conferida para a jornada W18');
    await page.getByLabel('Conta de destino').selectOption(f.cashboxes[0]!.tabAccountId!);
    await page.getByLabel('Cliente identificado').selectOption(f.customer.id);
    await page.getByLabel('Operador identificado').selectOption(f.operator.operatorId!);
    await page
      .getByLabel('Tipo de destino')
      .selectOption(
        f.types.find(
          (row) =>
            row.requiresTabAccountAndClient &&
            !row.fiadoPaymentKind &&
            !row.systemRole &&
            row.categoryName === 'Saídas',
        )!.id,
      );
    await page.getByLabel('Valor validado de destino').fill('125,50');
    await page.getByRole('button', { name: 'Salvar mapeamento' }).click();
    await page.getByRole('button', { name: 'Gerar prévia' }).click();
    await page
      .getByRole('checkbox', {
        name: 'Revisei esta versão, os destinos, as exclusões e as evidências.',
      })
      .check();
    await page.getByRole('button', { name: 'Confirmar ativação desta versão' }).click();
    await expect(page.getByText('Ativação confirmada', { exact: true })).toBeVisible();
    const id = await page.getByLabel('Retomar revisão').inputValue();
    const imported = (await getGoLiveImportsId(id, { client: f.verifier.client })).data;
    expect(imported.status).toBe('Activated');
    expect(imported.targetIds).toHaveLength(1);
    const opening = (
      await getTransactionTransactionId(imported.targetIds[0]!, { client: f.verifier.client })
    ).data;
    expect(opening.goLiveOpeningId).toBeTruthy();
    expect(opening.sessionId).toBeNull();
    await productLogin(page, f, f.operator, `/clientes/${f.customer.id}/receber`);
    await page.getByLabel('Conta de fiado').selectOption(f.cashboxes[0]!.tabAccountId!);
    await page
      .getByLabel('Como o cliente pagou?')
      .selectOption(f.types.find((row) => row.fiadoPaymentKind === 'CountedCash')!.id);
    await page.getByLabel('Valor', { exact: true }).fill('5,00');
    await page.getByRole('checkbox', { name: 'Conferi e confirmo a abertura em zero.' }).check();
    await page.getByRole('button', { name: 'Conferir abertura para a primeira operação' }).click();
    await page.getByRole('button', { name: 'Confirmar recebimento' }).click();
    await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
  });
  await test.step('api: import stays intact and only the real cash repayment creates a cashbox leg', async () => {
    const statement = (
      await getClientClientIdFiadoStatement(f.customer.id, undefined, { client: f.verifier.client })
    ).data;
    expect(statement.outstandingTotal).toBe(120.5);
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows.filter((row) => row.goLiveOpeningId)).toHaveLength(1);
    const cash = rows.filter((row) => row.generationKind === 'FiadoCashRepayment');
    expect(cash).toHaveLength(1);
    expect(cash[0]!.sessionId).toBeTruthy();
    expect(
      (await getSessionSessionIdHistory(cash[0]!.sessionId!, { client: f.verifier.client })).data
        .custodyEvents,
    ).not.toHaveLength(0);
  });
});

test('[W06] own and other Draft blockers resolve through the original count', async ({ page }) => {
  const f = await operationalFixture('W06');
  const session = await startSyntheticSession(f);
  const mine = (
    await postTransaction(
      {
        date: f.today,
        value: 4,
        accountId: f.cashboxes[0]!.id,
        transactionTypeId: f.cashType.id,
        saveAsDraft: true,
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    )
  ).data;
  const other = (
    await postTransaction(
      {
        date: f.today,
        value: 6,
        accountId: f.cashboxes[0]!.id,
        transactionTypeId: f.cashType.id,
        recordedByOperatorId: f.incoming.operatorId,
        saveAsDraft: true,
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    )
  ).data;
  await test.step('assert: own and other Draft blockers', async () => {
    await productLogin(page, f, f.operator, '/turno/hoje');
    await expect(
      page.getByText(/2 movimentações em rascunho · 1 suas · 1 de outros/),
    ).toBeVisible();
    await page.goto(`${f.base}/transacoes/${other.id}`);
    await expect(
      page.getByRole('button', { name: 'Finalizar transação', exact: true }),
    ).toBeDisabled();
  });
  await test.step('assert: return to retained count and queue', async () => {
    await page.goto(`${f.base}/fechamentos/${session.id}`);
    await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('10 +');
    await page.getByRole('link', { name: 'Finalizar movimentações', exact: true }).click();
    await expect(page.getByLabel('Situação', { exact: true })).toHaveValue('Draft');
    await page.goto(`${f.base}/transacoes/${mine.id}`);
    await page.getByRole('button', { name: 'Finalizar transação', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getTransactionTransactionId(mine.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Active');
    await page.goto(`${f.base}/fechamentos/${session.id}`);
    await page.getByRole('button', { name: 'Restaurar para conferir' }).click();
    await expect(page.getByLabel('Fechamento · Dinheiro', { exact: true })).toHaveValue('10 +');
  });
  await test.step('api: only the exact permitted row was finalized', async () => {
    expect(
      (await getTransactionTransactionId(other.id, { client: f.verifier.client })).data.status,
    ).toBe('Draft');
    expect(
      (await getTransaction({ Status: 'Draft' }, { client: f.verifier.client })).data.totalCount,
    ).toBe(1);
  });
});

test('[W08] explicit repayments, server credit and protected cofre legs', async ({ page }) => {
  const f = await operationalFixture('W08');
  await startSyntheticSession(f);
  await postTransaction(
    {
      date: f.today,
      value: 10,
      accountId: f.cashboxes[0]!.tabAccountId!,
      transactionTypeId: f.fiadoType.id,
      clientId: f.customer.id,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.operator.client },
  );
  await productLogin(page, f, f.operator, `/clientes/${f.customer.id}/receber`);
  await test.step('assert: cash versus noncash repayment', async () => {
    for (const [kind, amount] of [
      ['CountedCash', '4,00'],
      ['NonCash', '8,00'],
    ] as const) {
      await page.goto(`${f.base}/clientes/${f.customer.id}/receber`);
      await page
        .getByLabel('Conta de fiado', { exact: true })
        .selectOption(f.cashboxes[0]!.tabAccountId!);
      await expect(page.getByLabel('Como o cliente pagou?', { exact: true })).toHaveValue('');
      await page
        .getByLabel('Como o cliente pagou?', { exact: true })
        .selectOption(f.types.find((row) => row.fiadoPaymentKind === kind)!.id);
      await page.getByLabel('Valor', { exact: true }).fill(amount);
      await page.getByRole('button', { name: 'Confirmar recebimento', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
    }
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows.filter((row) => row.generationKind === 'FiadoCashRepayment')).toHaveLength(1);
  });
  await test.step('assert: server overpayment credit', async () => {
    await page.goto(`${f.base}/clientes/${f.customer.id}/extrato`);
    await expect(page.getByText(/crédito do cliente/).first()).toBeVisible();
    expect(
      (
        await getClientClientIdFiadoStatement(f.customer.id, undefined, {
          client: f.verifier.client,
        })
      ).data.outstandingTotal,
    ).toBe(-2);
  });
  await test.step('assert: cofre linked legs', async () => {
    await page.goto(`${f.base}/transacoes/deposito-cofre`);
    await page.getByLabel('Caixa de origem').selectOption(f.cashboxes[0]!.id);
    await page.getByLabel('Cofre de destino').selectOption(f.safe.id);
    await page.getByLabel('Valor', { exact: true }).fill('1,00');
    await page.getByRole('button', { name: 'Confirmar depósito no cofre' }).click();
    await page.getByRole('link', { name: 'Abrir operação confirmada' }).click();
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    const generated = rows.find((row) => row.generationKind === 'SafeCashDeposit')!;
    expect(generated.generatedFromTransactionId).toBeTruthy();
    await page.goto(`${f.base}/transacoes/${generated.id}`);
    await expect(page.getByRole('button', { name: 'Salvar correção', exact: true })).toBeDisabled();
    await expect(
      page.getByRole('button', { name: 'Cancelar transação', exact: true }),
    ).toBeDisabled();
  });
  await test.step('assert: statement grant denial', async () => {
    await productLogin(page, f, f.unlinked, `/clientes/${f.customer.id}/extrato`);
    await expect(
      page.getByText('Não foi possível consultar este extrato com seu acesso atual.', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByText(/crédito do cliente/)).toHaveCount(0);
  });
  await test.step('api: repayments and cofre transfer are persisted once', async () => {
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(
      rows.filter((row) => row.clientId === f.customer.id && row.direction === 'In'),
    ).toHaveLength(2);
    expect(rows.filter((row) => row.generationKind === 'SafeCashDeposit')).toHaveLength(1);
    const generated = rows.find((row) => row.generationKind === 'SafeCashDeposit')!;
    const source = (
      await getTransactionTransactionId(generated.generatedFromTransactionId!, {
        client: f.verifier.client,
      })
    ).data;
    const counterpart = (
      await getTransactionTransactionId(generated.id, { client: f.verifier.client })
    ).data;
    expect(source.generatedTransactionId).toBe(counterpart.id);
    expect(counterpart.generatedFromTransactionId).toBe(source.id);
    expect(source.direction).toBe('Out');
    expect(counterpart.direction).toBe('In');
    expect(source.value).toBe(counterpart.value);
  });
});

test('[W11] independent queue reads retain the selected branch day on partial failure', async ({
  page,
}) => {
  const f = await operationalFixture('W11');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id);
  await page.route('**/bff/api/report/monthly-reconciliation/**', (route) => route.abort());
  await productLogin(page, f, f.manager, `/gestao/fila?data=${f.today}`);
  await test.step('assert: partial-read failure', async () => {
    await expect(
      page.getByText('Não foi possível verificar os bloqueios do mês.', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Pendências de aprovação · 1' })).toBeVisible();
    await expect(
      page.getByRole('link', { name: `${f.cashboxes[0]!.name} · Conferir`, exact: true }),
    ).toBeVisible();
  });
  await test.step('assert: stable selected date after reload', async () => {
    await expect(page.getByLabel('Dia da fila', { exact: true })).toHaveValue(
      formatDate(parseCalendarDate(f.today)!),
    );
    await page.reload();
    await expect(page.getByLabel('Dia da fila', { exact: true })).toHaveValue(
      formatDate(parseCalendarDate(f.today)!),
    );
  });
  await test.step('api: a failed auxiliary read does not change the submitted session', async () => {
    expect(
      (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
    ).toBe('Submitted');
  });
});

test('[W09] accepted cheque schedule, atomic plan and whole-cheque lifecycle', async ({ page }) => {
  const f = await operationalFixture('W09');
  await startSyntheticSession(f);
  await productLogin(page, f, f.operator, '/transacoes/cheque-pre-datado/novo');
  await test.step('assert: accepted cheque schedule and atomic plan', async () => {
    await page.getByLabel('Tipo de cheque', { exact: true }).selectOption(f.chequeType.id);
    await page.getByLabel('Conta', { exact: true }).selectOption(f.cashboxes[0]!.id);
    await page.getByLabel('Cliente', { exact: true }).selectOption(f.customer.id);
    await page.getByLabel('Valor total', { exact: true }).fill('20,00');
    await page
      .getByLabel('Vencimento da parcela 1 (AAAA-MM-DD)')
      .fill(addDays(parseCalendarDate(f.today)!, 1));
    await page
      .getByLabel('Vencimento da parcela 2 (AAAA-MM-DD)')
      .fill(addDays(parseCalendarDate(f.today)!, 2));
    await page.getByLabel('Valor da parcela 1', { exact: true }).fill('10,00');
    await page.getByLabel('Valor da parcela 2', { exact: true }).fill('10,00');
    await expect(
      page.getByRole('button', { name: 'Salvar plano como rascunho', exact: true }),
    ).toBeDisabled();
    await page.getByRole('checkbox', { name: 'Conferi e aceito este plano de parcelas.' }).check();
    await page.getByRole('button', { name: 'Salvar plano como rascunho', exact: true }).click();
    await page.getByRole('link', { name: 'Abrir plano salvo', exact: true }).click();
    await page.getByRole('button', { name: 'Finalizar plano', exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await getTransaction(
              { AccountId: f.cashboxes[0]!.id, Status: 'Active' },
              { client: f.verifier.client },
            )
          ).data.totalCount,
      )
      .toBe(2);
  });
  const installments = (
    await getTransaction(
      { AccountId: f.cashboxes[0]!.id, Status: 'Active' },
      { client: f.verifier.client },
    )
  ).data.items;
  const cheque = installments[0]!;
  await productLogin(page, f, f.manager, `/transacoes/${cheque.id}`);
  const assertState = async (state: string) =>
    expect
      .poll(
        async () =>
          (await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client }))
            .data.chequeState,
      )
      .toBe(state);
  await test.step('assert: custody, deposit, return, re-presentation and conversion', async () => {
    await page.getByLabel('Destino do cheque').selectOption(f.safe.id);
    await page.getByRole('button', { name: 'Levar ao cofre', exact: true }).click();
    await assertState('InSafe');
    await page.getByLabel('Destino do cheque').selectOption(f.bank.id);
    await page.getByRole('button', { name: 'Depositar cheque inteiro', exact: true }).click();
    await assertState('Deposited');
    await page.getByLabel('Motivo da devolução').fill('Devolução sintética comprovada');
    await page.getByRole('button', { name: 'Cheque devolvido', exact: true }).click();
    await assertState('Returned');
    await page.getByRole('button', { name: 'Reapresentar', exact: true }).click();
    await assertState('AwaitingRedeposit');
    await page.getByRole('button', { name: 'Depositar cheque inteiro', exact: true }).click();
    await assertState('Deposited');
    await page.getByRole('button', { name: 'Cheque devolvido', exact: true }).click();
    await assertState('Returned');
    await page.getByLabel('Conta fiado para conversão').selectOption(f.cashboxes[0]!.tabAccountId!);
    await page.getByRole('button', { name: 'Converter em fiado', exact: true }).click();
    await assertState('ConvertedToFiado');
  });
  await test.step('api: exact deposit chain and a single converted debt', async () => {
    const value = (
      await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client })
    ).data;
    expect(value.depositAttempts).toBe(2);
    const rows = (
      await getTransaction(
        { ClientId: f.customer.id, PageSize: 100 },
        { client: f.verifier.client },
      )
    ).data.items;
    expect(rows.filter((row) => row.generationKind === 'ChequeFiadoConversion')).toHaveLength(1);
    expect(
      (
        await getClientClientIdFiadoStatement(f.customer.id, undefined, {
          client: f.verifier.client,
        })
      ).data.outstandingTotal,
    ).toBe(10);
  });
});

test('[W10] explicit provider, partial settlement and fee evidence share one receipt', async ({
  page,
}) => {
  const f = await operationalFixture('W10');
  await startSyntheticSession(f);
  const claim = (
    await postTransaction(
      { date: f.today, value: 20, accountId: f.cashboxes[0]!.id, transactionTypeId: f.cardType.id },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    )
  ).data;
  await productLogin(page, f, f.manager, '/gestao/liquidacoes');
  await test.step('assert: provider terms and partial settlement', async () => {
    await page.getByLabel('Operação', { exact: true }).selectOption('provider');
    await page.getByLabel('Nome do provedor').fill('Provedor E2E');
    await page.getByLabel('Identidade externa do provedor').fill('provedor-e2e');
    await page.getByLabel('Bandeira / marca').fill('Marca E2E');
    await page.getByLabel('Conta bancária de recebimento').selectOption(f.bank.id);
    await page.getByLabel('Prazo de chegada em dias').fill('2');
    await page.getByRole('button', { name: 'Salvar provedor', exact: true }).click();
    await expect(page.getByText('Operação confirmada.', { exact: true })).toBeVisible();
    await page
      .getByRole('button', { name: 'Preparar outra operação bancária', exact: true })
      .click();
    await page.getByLabel('Operação', { exact: true }).selectOption('settlement');
    await page.getByLabel('Identificador da transação a selecionar').fill(claim.id);
    await page.getByRole('button', { name: 'Consultar transação', exact: true }).click();
    await page.getByLabel('Valor bruto a liquidar desta transação').fill('15,00');
    await page.getByRole('button', { name: 'Selecionar valor para o lote' }).click();
    const provider = (await getCardProvider({ client: f.verifier.client })).data.find(
      (row) => row.externalIdentity === 'provedor-e2e',
    )!;
    await page.getByLabel('Provedor e termos').selectOption(provider.id);
    await page.getByLabel('Identificação externa deste lote').fill('lote-e2e');
    await page.getByRole('button', { name: 'Liquidar lote selecionado', exact: true }).click();
    await page
      .getByRole('link', {
        name: 'Abrir comprovante · pendente de conferência no extrato',
        exact: true,
      })
      .click();
  });
  await expect(page).toHaveURL(/\/liquidacoes\/comprovantes\/[0-9a-f-]{36}$/);
  const receiptId = page.url().split('/').at(-1)!;
  const before = (await getBankReceiptReceiptId(receiptId, { client: f.verifier.client })).data;
  await test.step('assert: fee evidence', async () => {
    await page.getByLabel('Taxa explicitamente confirmada (incluindo zero)').fill('0');
    await page.getByLabel('Base da evidência').fill('Extrato sintético');
    await page.getByLabel('Evidência', { exact: true }).fill('Confirmação explícita de taxa zero');
    await page.getByLabel('Motivo da revisão').fill('Taxa confirmada após o lote');
    await page.getByRole('button', { name: 'Confirmar evidência da taxa' }).click();
    await expect
      .poll(
        async () =>
          (await getBankReceiptReceiptId(receiptId, { client: f.verifier.client })).data.feeUnknown,
      )
      .toBe(false);
  });
  await test.step('api: fee revision keeps receipt identity and partial claim outstanding', async () => {
    const after = (await getBankReceiptReceiptId(receiptId, { client: f.verifier.client })).data;
    expect(after.id).toBe(before.id);
    expect(after.feeEvidenceVersion).toBeGreaterThan(before.feeEvidenceVersion);
    expect(
      (await getReceivableTransactionId(claim.id, undefined, { client: f.verifier.client })).data
        .outstandingValue,
    ).toBe(5);
  });
});

test('[W16] lost approval response recovers the same intent while reads fail', async ({ page }) => {
  const f = await operationalFixture('W16');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id);
  const sent: { key: string | undefined; version: string | undefined; body: string | null }[] = [];
  let failReads = false;
  await page.route(`**/bff/api/session/${session.id}/review`, (route) =>
    failReads ? route.abort() : route.continue(),
  );
  await page.route(`**/bff/api/session/${session.id}/approve`, async (route) => {
    const request = route.request();
    sent.push({
      key: request.headers()['idempotency-key'],
      version: request.headers()['if-match'],
      body: request.postData(),
    });
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    if (sent.length === 1) await route.abort('failed');
    else {
      failReads = true;
      await route.fulfill({ response });
    }
  });
  await productLogin(page, f, f.manager, `/gestao/conferencia/${session.id}`);
  await test.step('assert: lost decision response and failed reads', async () => {
    await page.getByRole('button', { name: 'Aprovar', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Verificar e tentar novamente', exact: true }).click();
    await expect(page.getByText('Operação confirmada.', { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        'Não foi possível atualizar o fechamento. As ações aguardam uma leitura válida.',
        { exact: true },
      ),
    ).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(sent[0]!.key).toBeTruthy();
    expect(sent[0]).toEqual(sent[1]);
    await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toBeDisabled();
  });
  await test.step('api: one persisted approval and original count attempt after recovery', async () => {
    const review = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    expect(review.status).toBe('Approved');
    expect(review.approvedByUserId).toBe(f.manager.userId);
    const history = (await getSessionSessionIdHistory(session.id, { client: f.verifier.client }))
      .data;
    expect(history.countAttempts).toHaveLength(1);
    expect(history.countAttempts![0]!.id).toBe(review.count.submittedAttemptId);
  });
});

test('[W14] current opening attribution requires complete current custody history', async ({
  page,
}) => {
  const f = await operationalFixture('W14');
  const previous = await startSyntheticSession(f);
  await submitSyntheticCount(f, previous.id, f.operator, 10);
  await finishSyntheticSession(f, previous.id);
  const proposal = (
    await getSessionOpeningProposal(
      { accountId: f.cashboxes[0]!.id },
      { client: f.incoming.client },
    )
  ).data;
  const started = (
    await postSessionStart(
      {
        accountId: f.cashboxes[0]!.id,
        opening: {
          custodianOperatorId: f.incoming.operatorId,
          sourceKind: proposal.sourceKind,
          sourceId: proposal.sourceId,
          sourceRevision: proposal.sourceRevision,
          items: proposal.items.map((row) => ({
            productId: row.productId,
            value: row.productName === 'Dinheiro' ? 12 : (row.value ?? 0),
          })),
          reason: 'Observação física sintética de abertura diferente',
        },
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.incoming.client },
    )
  ).data;
  expect(started.openingDiscrepancy).toBeTruthy();
  const discrepancyId = started.openingDiscrepancy!.id;
  const before = (
    await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
      discrepancyId,
      { AfterSequence: 0, PageSize: 200 },
      { client: f.verifier.client },
    )
  ).data;
  await productLogin(page, f, f.manager, `/gestao/conferencia/${started.session.id}`);
  await test.step('assert: current attribution preserves the source revision', async () => {
    await page.getByLabel('A quem atribuir esta diferença?').selectOption('Incoming');
    await page
      .getByLabel('Motivo da atribuição')
      .fill('Responsabilidade conferida com os dois operadores');
    await page.getByRole('button', { name: 'Confirmar responsabilidade', exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
              discrepancyId,
              { AfterSequence: 0, PageSize: 200 },
              { client: f.verifier.client },
            )
          ).data.discrepancy.attribution,
      )
      .toBe('Incoming');
  });
  await test.step('assert: unknown custody history refuses attribution', async () => {
    await page.route(`**/bff/api/session/${started.session.id}/history`, (route) => route.abort());
    await page.reload();
    await expect(
      page.getByText('Não foi possível verificar a comparação e seu histórico.', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Confirmar responsabilidade', exact: true }),
    ).toHaveCount(0);
  });
  await test.step('api: current attribution creates no ledger row or late adjustment', async () => {
    const after = (
      await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
        discrepancyId,
        { AfterSequence: 0, PageSize: 200 },
        { client: f.verifier.client },
      )
    ).data;
    expect(after.discrepancy.currentRevision).toBe(before.discrepancy.currentRevision);
    expect(after.latestAdjustment).toBeNull();
    expect(after.discrepancy.attribution).toBe('Incoming');
    expect((await getTransaction(undefined, { client: f.verifier.client })).data.totalCount).toBe(
      0,
    );
  });
});

test('[W02] explicit opening is acknowledged and a first movement starts another terminal atomically', async ({
  page,
}) => {
  const f = await operationalFixture('W02', 2);
  await test.step('assert: one and multiple terminals', async () => {
    const one = await operationalFixture('W02-one');
    await productLogin(page, one, one.operator, '/turno/hoje');
    await expect(page.getByLabel('Em qual terminal você vai operar hoje?')).toHaveCount(0);
    await productLogin(page, f, f.operator, '/turno/hoje');
    await expect(page.getByLabel('Em qual terminal você vai operar hoje?')).toBeVisible();
    await page
      .getByLabel('Em qual terminal você vai operar hoje?')
      .selectOption(f.cashboxes[0]!.id);
    await page.reload();
    await expect(page.getByLabel('Em qual terminal você vai operar hoje?')).toHaveValue(
      f.cashboxes[0]!.id,
    );
  });
  await test.step('assert: standalone and atomic start', async () => {
    await page.goto(`${f.base}/fechamentos/abrir?conta=${f.cashboxes[0]!.id}`);
    await page.getByRole('checkbox', { name: 'Conferi e confirmo a abertura em zero.' }).check();
    await page.getByRole('button', { name: 'Conferir abertura e iniciar', exact: true }).click();
    await expect(page).toHaveURL(/\/fechamentos\/[0-9a-f-]{36}$/);
    await page.goto(`${f.base}/transacoes/nova?conta=${f.cashboxes[1]!.id}`);
    await page.getByLabel('Tipo de transação', { exact: true }).selectOption(f.cashType.id);
    await page.getByLabel('Valor', { exact: true }).fill('5,00');
    await page.getByRole('checkbox', { name: 'Conferi e confirmo a abertura em zero.' }).check();
    await page
      .getByRole('button', { name: 'Conferir abertura para a primeira operação', exact: true })
      .click();
    await page.getByRole('button', { name: 'Registrar transação', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
  });
  await test.step('api: first operation names the created session exactly once', async () => {
    const transactions = (
      await getTransaction({ AccountId: f.cashboxes[1]!.id }, { client: f.verifier.client })
    ).data;
    expect(transactions.totalCount).toBe(1);
    expect(transactions.items[0]!.sessionId).toBeTruthy();
  });
  await test.step('assert: zero and predecessor opening', async () => {
    const previous = (
      await getSession(
        { AccountId: f.cashboxes[0]!.id, DateFrom: f.today, DateTo: f.today },
        { client: f.verifier.client },
      )
    ).data.items[0]!;
    await countThroughUi(page, f, previous.id, '10,00');
    await page.getByRole('button', { name: 'Encerrar turno', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(previous.id, { client: f.verifier.client })).data.custody
            .custodyState,
      )
      .toBe('Finished');
    await productLogin(page, f, f.incoming, `/fechamentos/abrir?conta=${f.cashboxes[0]!.id}`);
    await page.getByRole('checkbox', { name: 'Abertura diferente', exact: true }).check();
    await page.getByLabel('Dinheiro', { exact: true }).fill('12,00');
    await page
      .getByLabel('Motivo da abertura diferente ou em nome de outro operador')
      .fill('Observação física de 12,00, ante a abertura proposta de 10,00');
    await page.getByRole('button', { name: 'Conferir abertura e iniciar', exact: true }).click();
    await expect(page).toHaveURL(/\/fechamentos\/[0-9a-f-]{36}$/);
    const received = (
      await getSessionSessionIdReview(page.url().split('/').at(-1)!, { client: f.verifier.client })
    ).data;
    expect(received.openingDiscrepancy?.predecessorSessionId).toBe(previous.id);
    expect(received.openingDiscrepancy?.currentTotalDelta).toBe(2);
  });
});

test('[W03] operator movements, blind count and independent manager approval', async ({
  page,
  browser,
}) => {
  const f = await operationalFixture('W03');
  const session = await startSyntheticSession(f);
  await productLogin(page, f, f.operator, '/turno/hoje');
  await test.step('assert: complete single-person day', async () => {
    for (const type of [f.cashType, f.cardType, f.pixType]) await movement(page, f, type, '20,00');
    await movement(page, f, f.fiadoType, '10,00', f.cashboxes[0]!.tabAccountId!);
    for (const kind of ['CountedCash', 'NonCash'] as const) {
      const method = f.types.find((row) => row.fiadoPaymentKind === kind)!;
      await page.goto(`${f.base}/clientes/${f.customer.id}/receber`);
      await page
        .getByLabel('Conta de fiado', { exact: true })
        .selectOption(f.cashboxes[0]!.tabAccountId!);
      await page.getByLabel('Como o cliente pagou?', { exact: true }).selectOption(method.id);
      await page.getByLabel('Valor', { exact: true }).fill('2,00');
      await page.getByRole('button', { name: 'Confirmar recebimento', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
    }
    await page.goto(`${f.base}/transacoes/deposito-cofre`);
    await page.getByLabel('Caixa de origem', { exact: true }).selectOption(f.cashboxes[0]!.id);
    await page.getByLabel('Cofre de destino', { exact: true }).selectOption(f.safe.id);
    await page.getByLabel('Valor', { exact: true }).fill('3,00');
    await page.getByRole('button', { name: 'Confirmar depósito no cofre' }).click();
    await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
    await movement(page, f, f.expenseType, '1,00');
    await page.goto(`${f.base}/fechamentos/${session.id}`);
    await expect(page.getByText('Diferença', { exact: true })).toHaveCount(0);
    await countThroughUi(page, f, session.id, '10,00', async () => {
      await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('8 + 2');
      await page.getByRole('button', { name: /Aceitar resultado: 10,00/ }).click();
      await page.getByLabel('Relatório do terminal', { exact: true }).fill('12,50');
      await page.getByLabel('Tarifa Bolão', { exact: true }).fill('0,50');
      await page.getByLabel('Tarifa Especial', { exact: true }).fill('0');
    });
    await page.getByRole('button', { name: 'Encerrar turno', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.custody
            .custodyState,
      )
      .toBe('Finished');
    const context = await browser.newContext();
    const manager = await context.newPage();
    await productLogin(manager, f, f.manager, `/gestao/conferencia/${session.id}`);
    await manager.getByRole('button', { name: 'Aprovar', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Approved');
    await context.close();
  });
  await test.step('assert: persisted transaction legs, count attempt and independent approval exactly once', async () => {
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Approved');
    const history = (await getSessionSessionIdHistory(session.id, { client: f.verifier.client }))
      .data;
    expect(history.countAttempts).toHaveLength(1);
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows.filter((row) => row.generationKind === 'SafeCashDeposit')).toHaveLength(1);
    expect(rows.filter((row) => row.generatedFromTransactionId)).toHaveLength(3);
    expect(rows.filter((row) => row.generationKind === 'SessionTerminalReport')).toHaveLength(1);
    expect(rows.filter((row) => row.generationKind === 'SessionBolaoFee')).toHaveLength(1);
  });
  await test.step('api: statement contains only the fiado sale and explicit repayments', async () => {
    const statement = (
      await getClientClientIdFiadoStatement(f.customer.id, undefined, { client: f.verifier.client })
    ).data;
    expect(statement.outstandingTotal).toBe(6);
  });
});

test('[W05] count arithmetic, autosave, retention and revision-bound recheck', async ({ page }) => {
  const f = await operationalFixture('W05', 1, ['Produto AA W05']);
  const session = await startSyntheticSession(f);
  await productLogin(page, f, f.operator, `/fechamentos/${session.id}`);
  await test.step('assert: signed and incomplete calculation', async () => {
    await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('20 +');
    await expect(page.getByRole('button', { name: 'Conferir', exact: true })).toBeDisabled();
    await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('20 + 5,50');
    await page.getByRole('button', { name: /Aceitar resultado: 25,50/ }).click();
    await page.getByLabel('Relatório do terminal', { exact: true }).fill('-2,00');
    await page.getByRole('button', { name: /Aceitar resultado: 2,00 negativo/ }).click();
  });
  await test.step('assert: retention, autosave and concurrency', async () => {
    await expect
      .poll(
        async () =>
          (
            await getSessionSessionIdReview(session.id, { client: f.verifier.client })
          ).data.items.find((row) => row.productName === 'Dinheiro')?.closingValue,
      )
      .toBe(25.5);
    await page.reload();
    await expect(page.getByLabel('Fechamento · Dinheiro', { exact: true })).toHaveValue('25,50');
  });
  await test.step('api: accepted signed close field is persisted independently of the count', async () => {
    const value = (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data;
    expect(value.closeFields.find((row) => row.field === 'TerminalReport')?.value).toBe(-2);
  });
  await test.step('assert: ledger invalidation', async () => {
    const current = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    for (const row of current.items.filter(
      (row) => !row.isCashVarianceProduct && row.productName !== 'Dinheiro',
    ))
      await page.getByLabel(`Fechamento · ${row.productName}`, { exact: true }).fill('0');
    await page.getByRole('button', { name: 'Conferir', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
    await postTransaction(
      {
        date: f.today,
        value: 1,
        accountId: f.cashboxes[0]!.id,
        transactionTypeId: f.cashType.id,
        recordedByOperatorId: f.operator.operatorId,
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    );
    await page.reload();
    await expect(
      page.getByText('O movimento mudou depois da conferência.', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Enviar para aprovação', exact: true }),
    ).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Conferir', exact: true })).toBeDisabled();
    await page
      .getByRole('checkbox', { name: 'Confirmo que esta contagem ainda representa o caixa' })
      .check();
    await page.getByRole('button', { name: 'Conferir', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.count
            .candidateState,
      )
      .toBe('Current');
    expect(
      (await getSessionSessionIdHistory(session.id, { client: f.verifier.client })).data
        .countAttempts,
    ).toHaveLength(2);
  });
  await test.step('assert: stale autosave preserves local input until deliberate reconciliation', async () => {
    let race = true;
    await page.route(`**/bff/api/session/${session.id}/items`, async (route) => {
      if (race && route.request().method() === 'PUT') {
        race = false;
        const current = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
          .data;
        await putSessionSessionIdItems(
          session.id,
          {
            items: current.items
              .filter((row) => !row.isCashVarianceProduct)
              .map((row) => ({ productId: row.productId, value: row.closingValue ?? 0 })),
            notes: 'Alteração concorrente no servidor',
          },
          { 'If-Match': toIfMatch(current.version) },
          { client: f.verifier.client },
        );
      }
      await route.continue();
    });
    await page.getByLabel('Observações', { exact: true }).fill('Minha edição retida');
    await expect(page.getByText('Recarregar e conferir', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Observações', { exact: true })).toHaveValue(
      'Minha edição retida',
    );
    await page
      .getByRole('button', { name: 'Conferi; manter meus valores para um novo salvamento' })
      .click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.notes,
      )
      .toBe('Minha edição retida');
  });
  await test.step('assert: AA deactivated row stays correctable', async () => {
    // v70 (gap AA closed): the counted row of a deactivated product is marked and stays editable;
    // the old whole-count guard is gone.
    const retired = f.products.find((row) => row.name === 'Produto AA W05')!;
    await deleteProductProductId(retired.id, { client: f.verifier.client });
    await page.reload();
    await expect(
      page.getByText('Produto desativado nesta contagem', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText('Esta contagem contém produtos que precisam de revisão.', { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText('Produto AA W05: Desativado', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Fechamento · Produto AA W05', { exact: true })).toBeEditable();
    const current = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    const row = current.items.find((item) => item.productId === retired.id)!;
    expect(row.isProductActive).toBe(false);
    expect(row.isEditable).toBe(true);
  });
});

test('[W07] a lost transaction response is recovered with the original intent after reload', async ({
  page,
}) => {
  const f = await operationalFixture('W07');
  await startSyntheticSession(f);
  await productLogin(page, f, f.operator, `/transacoes/nova?conta=${f.cashboxes[0]!.id}`);
  const sent: { key: string | undefined; body: string | null }[] = [];
  let lost = false;
  await page.route('**/bff/api/transaction', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    sent.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    });
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await test.step('assert: lost transaction response and reload', async () => {
    await page.getByLabel('Tipo de transação', { exact: true }).selectOption(f.cashType.id);
    await page.getByLabel('Valor', { exact: true }).fill('12,50');
    await page.getByRole('button', { name: 'Registrar transação', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado', { exact: true })).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Verificar e tentar novamente', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
  });
  await test.step('assert: original key, body and version', async () => {
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]!.key).toBeTruthy();
  });
  await test.step('assert: no duplicate finance', async () => {
    const rows = (
      await getTransaction({ AccountId: f.cashboxes[0]!.id }, { client: f.verifier.client })
    ).data;
    expect(rows.totalCount).toBe(1);
    expect(rows.items[0]!.value).toBe(12.5);
  });
  await test.step('api: persisted receipt belongs to the original cashbox session', async () => {
    expect(
      (await getTransaction({}, { client: f.verifier.client })).data.items[0]!.sessionId,
    ).toBeTruthy();
  });
});

test('[W12] manager duties refusal and independent approval use the reviewed version', async ({
  page,
}) => {
  const f = await operationalFixture('W12');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id);
  await test.step('assert: independent approval and duties refusal', async () => {
    const own = (await getSessionSessionIdReview(session.id, { client: f.operator.client })).data;
    expect(own.allowedActions.canApprove).toBe(false);
    await productLogin(page, f, f.manager, `/gestao/conferencia/${session.id}`);
    await page.getByRole('button', { name: 'Aprovar', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Approved');
  });
  await test.step('api: approval records an actor distinct from the recorder', async () => {
    const result = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    expect(result.approvedByUserId).toBe(f.manager.userId);
    expect(result.approvedByUserId).not.toBe(result.recordedByUserId);
  });
});

test('[W13] rejection, correction and resubmission keep separate official attempts', async ({
  page,
}) => {
  const f = await operationalFixture('W13');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id);
  await test.step('assert: reject, correct, confer, resubmit and approve', async () => {
    await postSessionSessionIdReject(
      session.id,
      { rejectionReason: 'Reconte o dinheiro, por favor.' },
      { client: f.manager.client },
    );
    await productLogin(page, f, f.operator, `/fechamentos/${session.id}/correcao`);
    await expect(
      page.getByText('Reconte o dinheiro, por favor.', { exact: true }).first(),
    ).toBeVisible();
    await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('5,00');
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await page.getByRole('button', { name: 'Conferir', exact: true }).click();
    await page.getByRole('button', { name: 'Enviar para aprovação', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Submitted');
    const review = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    await postSessionSessionIdApprove(
      session.id,
      { mode: 'Independent' },
      { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(review.version) },
      { client: f.manager.client },
    );
  });
  await test.step('assert: official attempt history', async () => {
    const history = (await getSessionSessionIdHistory(session.id, { client: f.verifier.client }))
      .data;
    expect(history.countAttempts).toHaveLength(2);
    expect(
      history.events.some((event) => event.rejectionReason === 'Reconte o dinheiro, por favor.'),
    ).toBe(true);
  });
  await test.step('assert: guarded Approved reopen', async () => {
    await productLogin(page, f, f.manager, `/gestao/conferencia/${session.id}`);
    await page.getByRole('button', { name: 'Reabrir fechamento aprovado' }).click();
    await expect(page.getByRole('dialog', { name: 'Reabrir para correção' })).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar decisão' }).click();
  });
  await test.step('api: reopening returns the existing session to Draft without another attempt', async () => {
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Draft');
    expect(
      (await getSessionSessionIdHistory(session.id, { client: f.verifier.client })).data
        .countAttempts,
    ).toHaveLength(2);
  });
});

test('[W15] Draft resolver keeps filters and restores the validated count origin', async ({
  page,
}) => {
  const f = await operationalFixture('W15');
  const session = await startSyntheticSession(f);
  await postTransaction(
    {
      date: f.today,
      value: 3,
      accountId: f.cashboxes[0]!.id,
      transactionTypeId: f.cashType.id,
      saveAsDraft: true,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.operator.client },
  );
  await productLogin(page, f, f.operator, `/fechamentos/${session.id}`);
  await test.step('assert: Draft and custody resolver return context', async () => {
    await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('20 +');
    await page.getByRole('link', { name: 'Finalizar movimentações', exact: true }).click();
    await expect(page.getByLabel('Situação', { exact: true })).toHaveValue('Draft');
    await page
      .getByRole('navigation', { name: 'Você está em' })
      .locator(`a[href$="/fechamentos/${session.id}"]`)
      .click();
    await expect(page).toHaveURL(new RegExp(`/fechamentos/${session.id}$`));
    await page.getByRole('button', { name: 'Restaurar para conferir' }).click();
    await expect(page.getByLabel('Fechamento · Dinheiro', { exact: true })).toHaveValue('20 +');
  });
  await test.step('assert: reload, direct link and Back', async () => {
    await page.reload();
    await page.getByRole('button', { name: 'Restaurar para conferir' }).click();
    await expect(page.getByLabel('Fechamento · Dinheiro', { exact: true })).toHaveValue('20 +');
  });
  await test.step('api: resolver navigation does not finalize the Draft implicitly', async () => {
    expect(
      (await getTransaction({ Status: 'Draft' }, { client: f.verifier.client })).data.totalCount,
    ).toBe(1);
  });
});

test('[W17] compact themes and enlarged text retain keyboard-operable count controls', async ({
  page,
}) => {
  const f = await operationalFixture('W17');
  const session = await startSyntheticSession(f);
  await productLogin(page, f, f.operator, `/fechamentos/${session.id}`);
  await test.step('assert: 375px and doubled text', async () => {
    await page.setViewportSize({ width: 375, height: 850 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await expect(page.getByLabel('Fechamento · Dinheiro', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
  await test.step('assert: light and dark themes', async () => {
    await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system');
    await page.addScriptTag({
      path: createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
    });
    const backgrounds: string[] = [];
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
        .toBe(scheme);
      await page.evaluate(async () => {
        await Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      backgrounds.push(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
      await expect(page.getByLabel('Fechamento · Dinheiro', { exact: true })).toBeVisible();
      const violations = await page.evaluate(async () => {
        const axe = (
          window as unknown as {
            axe: {
              run: (
                context: unknown,
                options: unknown,
              ) => Promise<{ violations: { id: string }[] }>;
            };
          }
        ).axe;
        return (
          await axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
          })
        ).violations.map((row) => row.id);
      });
      expect(violations, `count screen axe in ${scheme}`).toEqual([]);
    }
    expect(backgrounds[0]).not.toBe(backgrounds[1]);
  });
  await test.step('api: theme and text changes leave the count unrecorded', async () => {
    expect(
      (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data
        .itemsFirstRecordedAt,
    ).toBeNull();
  });
  await test.step('assert: keyboard journeys and focus', async () => {
    const review = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    for (const row of review.items.filter((row) => !row.isCashVarianceProduct)) {
      await keyboardFill(
        page,
        page.getByLabel(`Fechamento · ${row.productName}`, { exact: true }),
        row.productName === 'Dinheiro' ? '5 + 5' : '0',
      );
      if (row.productName === 'Dinheiro')
        await keyboardActivate(
          page,
          page.getByRole('button', { name: /Aceitar resultado: 10,00/ }),
        );
    }
    await keyboardActivate(page, page.getByRole('button', { name: 'Conferir', exact: true }));
    await expect(page.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
    await keyboardActivate(
      page,
      page.getByRole('button', { name: 'Enviar para aprovação', exact: true }),
    );
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Submitted');
    await productLogin(page, f, f.manager, `/gestao/conferencia/${session.id}`);
    await keyboardActivate(page, page.getByRole('button', { name: 'Aprovar', exact: true }));
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Approved');
    const reopen = page.getByRole('button', { name: 'Reabrir fechamento aprovado', exact: true });
    await keyboardActivate(page, reopen);
    await expect(
      page.getByRole('dialog', { name: 'Reabrir para correção', exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(reopen).toBeFocused();
    await page.addScriptTag({
      path: createRequire(import.meta.url).resolve('axe-core/axe.min.js'),
    });
    const violations = await page.evaluate(async () => {
      const axe = (
        window as unknown as {
          axe: {
            run: (context: unknown, options: unknown) => Promise<{ violations: { id: string }[] }>;
          };
        }
      ).axe;
      return (
        await axe.run(document, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
        })
      ).violations.map((row) => row.id);
    });
    expect(violations).toEqual([]);
  });
  await test.step('api: keyboard review persists one attempt and one independent approval', async () => {
    const review = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    expect(review.status).toBe('Approved');
    expect(review.approvedByUserId).toBe(f.manager.userId);
    expect(
      (await getSessionSessionIdHistory(session.id, { client: f.verifier.client })).data
        .countAttempts,
    ).toHaveLength(1);
  });
});

test('[W04] distinct cashboxes and a real offered custody transfer', async ({ page }) => {
  const resolutions: { key?: string; version?: string }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/handover\/[^/]+\/(dispute|withdraw)$/.test(request.url()))
      resolutions.push({
        key: request.headers()['idempotency-key'],
        version: request.headers()['if-match'],
      });
  });
  const f = await operationalFixture('W04', 2);
  const first = await startSyntheticSession(f);
  const second = await startSyntheticSession(f, f.operator, 1);
  await test.step('assert: separate cashboxes', async () => {
    await submitSyntheticCount(f, first.id, f.operator, 10);
    await submitSyntheticCount(f, second.id, f.operator, 20);
    const one = (await getSessionSessionIdReview(first.id, { client: f.verifier.client })).data;
    const two = (await getSessionSessionIdReview(second.id, { client: f.verifier.client })).data;
    expect(one.accountId).not.toBe(two.accountId);
    expect(one.count.confirmedAttempt!.totalClosing).not.toBe(
      two.count.confirmedAttempt!.totalClosing,
    );
  });
  const outgoing = (await getSessionSessionIdReview(first.id, { client: f.verifier.client })).data;
  const offered = (
    await postSessionSessionIdHandover(
      first.id,
      { incomingOperatorId: f.incoming.operatorId!, countRevision: outgoing.custody.countRevision },
      { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(outgoing.version) },
      { client: f.operator.client },
    )
  ).data;
  await finishSyntheticSession(f, second.id);
  await productLogin(page, f, f.incoming, `/fechamentos/${first.id}`);
  await page.getByRole('button', { name: 'Receber caixa', exact: true }).click();
  await test.step('api: the offered immutable vector is accepted into a distinct incoming session', async () => {
    await expect
      .poll(
        async () =>
          (
            await getSessionSessionIdHistory(first.id, { client: f.verifier.client })
          ).data.handovers.find((row) => row.id === offered.id)?.state,
      )
      .toBe('Accepted');
    const received = (
      await getSessionSessionIdHistory(first.id, { client: f.verifier.client })
    ).data.handovers.find((row) => row.id === offered.id)!;
    expect(received.incomingSessionId).not.toBe(first.id);
  });
  await test.step('assert: matching and different handover', async () => {
    const matched = (
      await getSessionSessionIdHistory(first.id, { client: f.verifier.client })
    ).data.handovers.find((row) => row.id === offered.id)!;
    const matchedReview = (
      await getSessionSessionIdReview(matched.incomingSessionId!, { client: f.verifier.client })
    ).data;
    expect(matchedReview.items.find((row) => row.productName === 'Dinheiro')?.openingValue).toBe(
      10,
    );
    await countThroughUi(page, f, matched.incomingSessionId!, '12,00');
    const outgoing = (
      await getSessionSessionIdReview(matched.incomingSessionId!, { client: f.verifier.client })
    ).data;
    const disputed = (
      await postSessionSessionIdHandover(
        outgoing.id,
        {
          incomingOperatorId: f.operator.operatorId!,
          countRevision: outgoing.custody.countRevision,
          reason: 'Gestor identifica o próximo responsável',
        },
        { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(outgoing.version) },
        { client: f.verifier.client },
      )
    ).data;
    await test.step('assert: custody and dispute', async () => {
      await productLogin(page, f, f.operator, `/fechamentos/${outgoing.id}`);
      await page
        .getByLabel('Motivo da passagem ou do encerramento')
        .fill('Contagem recebida precisa de esclarecimento');
      await page.getByRole('button', { name: 'Contestar passagem', exact: true }).click();
      await expect
        .poll(
          async () =>
            (
              await getSessionSessionIdHistory(outgoing.id, { client: f.verifier.client })
            ).data.handovers.find((row) => row.id === disputed.id)?.state,
        )
        .toBe('Disputed');
      await expect(page.getByRole('button', { name: 'Receber caixa', exact: true })).toBeDisabled();
      await productLogin(page, f, f.manager, `/gestao/conferencia/${outgoing.id}`);
      await page
        .getByLabel('Motivo da passagem ou do encerramento')
        .fill('Retirada para esclarecer e conferir a passagem');
      await page.getByRole('button', { name: 'Retirar oferta', exact: true }).click();
      await expect
        .poll(
          async () =>
            (
              await getSessionSessionIdHistory(outgoing.id, { client: f.verifier.client })
            ).data.handovers.find((row) => row.id === disputed.id)?.state,
        )
        .toBe('Withdrawn');
      expect(resolutions).toHaveLength(2);
      for (const request of resolutions) {
        expect(request.key).toBeUndefined();
        expect(request.version).toMatch(/^"[1-9][0-9]*"$/);
      }
    });
    await page.getByLabel('Próximo responsável').selectOption(f.operator.operatorId!);
    await page.getByRole('button', { name: 'Passar o caixa', exact: true }).click();
    await expect
      .poll(async () =>
        (
          await getSessionSessionIdHistory(outgoing.id, { client: f.verifier.client })
        ).data.handovers.some((row) => row.state === 'Offered'),
      )
      .toBe(true);
    await productLogin(page, f, f.operator, `/fechamentos/${outgoing.id}`);
    await page.getByRole('checkbox', { name: 'Abertura diferente', exact: true }).check();
    await page.getByLabel('Dinheiro', { exact: true }).fill('11,00');
    await page
      .getByLabel('Motivo da passagem ou do encerramento')
      .fill('Recebimento físico de 11,00 após comparação com os 12,00 oferecidos');
    await page.getByRole('button', { name: 'Receber caixa', exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'Abrir turno recebido', exact: true }),
    ).toBeVisible();
    const accepted = (
      await getSessionSessionIdHistory(outgoing.id, { client: f.verifier.client })
    ).data.handovers.find(
      (row) =>
        row.state === 'Accepted' &&
        row.outgoingSessionId === outgoing.id &&
        row.intendedIncomingOperatorId === f.operator.operatorId,
    )!;
    const current = (
      await getSessionSessionIdReview(accepted.incomingSessionId!, { client: f.verifier.client })
    ).data;
    expect(current.custody.custodianOperatorId).toBe(f.operator.operatorId);
    expect(current.openingDiscrepancy?.currentTotalDelta).toBe(-1);
  });
});
