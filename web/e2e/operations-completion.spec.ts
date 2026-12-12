import { formatDate, formatLongDate, parseCalendarDate } from '@loto/core';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  getBranchUsers,
  putBranchUsersBranchUserIdRole,
  postTransaction,
  getTransactionTransactionId,
  getTransaction,
  postGoLiveOpenings,
  getReportFiadoAging,
  getClientClientIdFiadoStatement,
  postCardProvider,
  postCardSettlement,
  getReceivableTransactionId,
  postTransactionType,
  postSessionSessionIdRecall,
  getSessionSessionIdReview,
  getSessionSessionIdHistory,
  postSessionOpeningCount,
  getSessionOpeningProposal,
  postSessionStart,
  getSetting,
  postSettingLockMonth,
  getSessionOpeningDiscrepancyDiscrepancyIdResponsibility,
  postSessionOpeningDiscrepancyDiscrepancyIdAttribution,
  toIfMatch,
  type ResponseTransactionJson,
} from '@loto/api';
import {
  operationalFixture,
  productLogin,
  startSyntheticSession,
  submitSyntheticCount,
  finishSyntheticSession,
  type OperationalFixture,
} from './operational-fixtures';
import {
  branchClock,
  dayAfter,
  createPlan,
  fillCount,
  changeRole,
  renewThroughBrowser,
  approveFixture,
} from './operational-proof-helpers';

test.afterEach(async () => branchClock(null));

async function repayment(page: Page, f: OperationalFixture, amount: string) {
  await page.goto(`${f.base}/clientes/${f.customer.id}/receber`);
  await page
    .getByLabel('Conta de fiado', { exact: true })
    .selectOption(f.cashboxes[0]!.tabAccountId!);
  await page
    .getByLabel('Como o cliente pagou?', { exact: true })
    .selectOption(f.types.find((x) => x.fiadoPaymentKind === 'NonCash')!.id);
  await page.getByLabel('Valor', { exact: true }).fill(amount);
  await page.getByRole('button', { name: 'Confirmar recebimento', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
}

/** The queue's mean as the server wrote it, before any JSON number conversion, in pt-BR. */
async function queueMeanText(page: Page) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => candidate.url().includes('/report/manager-queue?') && candidate.ok(),
    ),
    page.reload(),
  ]);
  const literal = /"meanVariance":\s*(-?\d+(?:\.\d+)?)/.exec(await response.text())![1]!;
  return `${literal.startsWith('-') ? '−' : '+'}R$\u00a0${literal.replace('-', '').replace('.', ',')}`;
}

test('[W08] repayments consume older obligations first and retain signed credit', async ({
  page,
}) => {
  const f = await operationalFixture('W08-FIFO', 2);
  for (const [index, value] of [100, 50].entries())
    await postGoLiveOpenings(
      {
        accountId: f.cashboxes[index]!.tabAccountId!,
        clientId: f.customer.id,
        transactionTypeId: f.fiadoType.id,
        recordedByOperatorId: f.operator.operatorId!,
        asOfDate: dayAfter(f.today, index - 2),
        sourceReference: `FIFO documentado ${index}`,
        sourceEvidence: 'Obrigação sintética identificada por conta e vencimento',
        items: [{ value, dueDate: dayAfter(f.today, index - 2) }],
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.owner.client },
    );
  const before = (
    await getReportFiadoAging(
      { ClientId: f.customer.id, Page: 1, PageSize: 100 },
      { client: f.verifier.client },
    )
  ).data.items;
  expect(before.map((x) => x.value)).toEqual([100, 50]);
  await productLogin(page, f, f.operator, `/clientes/${f.customer.id}/extrato`);
  await test.step('assert: server FIFO and overpayment credit', async () => {
    await repayment(page, f, '60,00');
    const partial = (
      await getReportFiadoAging(
        { ClientId: f.customer.id, Page: 1, PageSize: 100 },
        { client: f.verifier.client },
      )
    ).data.items;
    expect(partial.map((x) => ({ id: x.transactionId, value: x.value }))).toEqual([
      { id: before[0]!.transactionId, value: 40 },
      { id: before[1]!.transactionId, value: 50 },
    ]);
    await repayment(page, f, '100,00');
    await page.goto(`${f.base}/clientes/${f.customer.id}/extrato`);
    await expect(page.getByText(/crédito do cliente/).first()).toBeVisible();
  });
  await test.step('api: FIFO leaves no aged debt and exact signed credit without a cash leg', async () => {
    expect(
      (
        await getReportFiadoAging(
          { ClientId: f.customer.id, Page: 1, PageSize: 100 },
          { client: f.verifier.client },
        )
      ).data.items,
    ).toEqual([]);
    expect(
      (
        await getClientClientIdFiadoStatement(f.customer.id, undefined, {
          client: f.verifier.client,
        })
      ).data.outstandingTotal,
    ).toBe(-10);
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows.filter((x) => x.generationKind === 'FiadoCashRepayment')).toHaveLength(0);
    expect(rows.filter((x) => x.goLiveOpeningId)).toHaveLength(2);
  });
});

test('[W06] transaction and cheque plan blockers are finalized before returning to the count and queue', async ({
  page,
}) => {
  const f = await operationalFixture('W06-PLAN');
  const session = await startSyntheticSession(f);
  const draft = (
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
    )
  ).data;
  await productLogin(page, f, f.operator, `/fechamentos/${session.id}`);
  await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('23 +');
  await test.step('assert: transaction and plan finalization', async () => {
    const plan = await createPlan(page, f);
    await page.goto(`${f.base}/fechamentos/${session.id}`);
    await page.getByRole('button', { name: 'Restaurar para conferir' }).click();
    await expect(page.getByLabel('Fechamento · Dinheiro', { exact: true })).toHaveValue('23 +');
    await page.getByRole('link', { name: 'Finalizar movimentações', exact: true }).click();
    await expect(page.getByLabel('Situação', { exact: true })).toHaveValue('Draft');
    await page.goto(`${f.base}/transacoes/${draft.id}`);
    await page.getByRole('button', { name: 'Finalizar transação', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getTransactionTransactionId(draft.id, { client: f.verifier.client })).data.status,
      )
      .toBe('Active');
    await page.goto(`${f.state.webUrl}${plan}`);
    await page.getByRole('button', { name: 'Finalizar plano', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getTransaction({ Status: 'Draft', PageSize: 100 }, { client: f.verifier.client }))
            .data.totalCount,
      )
      .toBe(0);
    await fillCount(page, f, session.id, '23,00');
    await productLogin(page, f, f.manager, `/gestao/fila?data=${f.today}`);
    await expect(
      page.getByRole('link', { name: `${f.cashboxes[0]!.name} · Conferir`, exact: true }),
    ).toBeVisible();
  });
  await test.step('api: exact plan rows and transaction remain active with one submitted attempt', async () => {
    const rows = (
      await getTransaction({ Status: 'Active', PageSize: 100 }, { client: f.verifier.client })
    ).data.items;
    expect(rows.filter((x) => x.originTransactionId != null)).toHaveLength(2);
    expect(
      (await getSessionSessionIdHistory(session.id, { client: f.verifier.client })).data
        .countAttempts,
    ).toHaveLength(1);
  });
});

async function selectClaim(page: Page, id: string, amount: string) {
  await page.getByLabel('Identificador da transação a selecionar').fill(id);
  await page.getByRole('button', { name: 'Consultar transação', exact: true }).click();
  await page.getByLabel('Valor bruto a liquidar desta transação').fill(amount);
  await page.getByRole('button', { name: 'Selecionar valor para o lote', exact: true }).click();
}

test('[W10] one stale claim refuses the entire selected provider batch', async ({ page }) => {
  const f = await operationalFixture('W10-STALE');
  await startSyntheticSession(f);
  const claims: ResponseTransactionJson[] = [];
  for (const value of [20, 30])
    claims.push(
      (
        await postTransaction(
          { date: f.today, value, accountId: f.cashboxes[0]!.id, transactionTypeId: f.cardType.id },
          { 'Idempotency-Key': randomUUID() },
          { client: f.operator.client },
        )
      ).data,
    );
  const provider = (
    await postCardProvider(
      {
        name: 'Provedor stale',
        brand: 'Marca',
        externalIdentity: randomUUID(),
        bankAccountId: f.bank.id,
        instrument: 'CreditCard',
        delayDays: 2,
        businessDays: false,
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.owner.client },
    )
  ).data;
  await productLogin(page, f, f.manager, '/gestao/liquidacoes');
  await test.step('assert: stale-all refusal', async () => {
    for (const c of claims) await selectClaim(page, c.id, '10,00');
    await page.getByLabel('Provedor e termos').selectOption(provider.id);
    await page
      .getByLabel('Identificação externa deste lote')
      .fill('Lote que deve falhar por inteiro');
    const r = (
      await getReceivableTransactionId(claims[0]!.id, undefined, { client: f.verifier.client })
    ).data;
    await postCardSettlement(
      {
        providerId: provider.id,
        providerVersion: provider.version,
        externalIdentity: randomUUID(),
        occurredOn: f.today,
        planningBasisOn: f.today,
        items: [
          {
            transactionId: claims[0]!.id,
            transactionVersion: claims[0]!.version,
            expectedVersion: r.version,
            grossAmount: 1,
          },
        ],
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.owner.client },
    );
    const response = page.waitForResponse(
      (x) => x.request().method() === 'POST' && x.url().endsWith('/card-settlement'),
    );
    await page.getByRole('button', { name: 'Liquidar lote selecionado', exact: true }).click();
    expect((await response).status()).toBe(409);
    await expect(
      page.getByText('Não foi possível concluir a ação.', { exact: true }),
    ).toBeVisible();
  });
  await test.step('api: neither selected amount commits when one claim is stale', async () => {
    expect(
      (await getReceivableTransactionId(claims[0]!.id, undefined, { client: f.verifier.client }))
        .data.outstandingValue,
    ).toBe(19);
    expect(
      (await getReceivableTransactionId(claims[1]!.id, undefined, { client: f.verifier.client }))
        .data.outstandingValue,
    ).toBe(30);
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(2);
  });
});

test('[W10] recolhimento and observed bank facts create exactly their authoritative legs', async ({
  page,
}) => {
  const f = await operationalFixture('W10-BANK');
  const makeType = async (
    name: string,
    input: boolean,
    financialClass: 'InternalTransfer' | 'CaixaAndClientMoney' | 'OperatingExpenseAndLoss',
  ) =>
    (
      await postTransactionType(
        {
          name,
          categoryId: input ? f.cashType.categoryId : f.expenseType.categoryId,
          financialClass,
        },
        { client: f.owner.client },
      )
    ).data;
  const bankIn = await makeType('Recolhimento entrada', true, 'InternalTransfer');
  const safeOut = await makeType('Recolhimento saída', false, 'InternalTransfer');
  const reimbursement = await makeType('Ressarcimento observado', true, 'CaixaAndClientMoney');
  const fee = await makeType('Tarifa observada', false, 'OperatingExpenseAndLoss');
  await postTransaction(
    {
      date: f.today,
      value: 100,
      accountId: f.safe.id,
      transactionTypeId: f.cashType.id,
      recordedByOperatorId: f.owner.operatorId,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.owner.client },
  );
  await productLogin(page, f, f.manager, '/gestao/liquidacoes');
  await test.step('assert: recolhimento and observed bank movement', async () => {
    for (const [kind, type, amount] of [
      ['SafeCollection', bankIn, '20,00'],
      ['CaixaPrizeReimbursement', reimbursement, '7,00'],
      ['BankFee', fee, '2,00'],
    ] as const) {
      await page.goto(`${f.base}/gestao/liquidacoes`);
      await page.getByLabel('Operação', { exact: true }).selectOption('movement');
      await page.getByLabel('Tipo de movimento bancário').selectOption(kind);
      await page.getByLabel('Conta bancária', { exact: true }).selectOption(f.bank.id);
      await page.getByLabel('Classificação do lançamento bancário').selectOption(type.id);
      if (kind === 'SafeCollection') {
        await page.getByLabel('Cofre de origem').selectOption(f.safe.id);
        await page.getByLabel('Classificação da saída do cofre').selectOption(safeOut.id);
      } else
        await page
          .getByRole('checkbox', {
            name: 'Confirmo que este movimento foi observado na conta bancária.',
          })
          .check();
      await page.getByLabel('Registrado por', { exact: true }).selectOption(f.operator.operatorId!);
      await page.getByLabel('Valor observado / recolhido').fill(amount);
      await page.getByLabel('Evidência do movimento').fill(`Evidência sintética explícita ${kind}`);
      await page.getByRole('button', { name: 'Confirmar movimento bancário', exact: true }).click();
      await expect(
        page.getByRole('link', {
          name: 'Abrir comprovante · pendente de conferência no extrato',
          exact: true,
        }),
      ).toBeVisible();
    }
  });
  await test.step('api: recolhimento has two legs and observations never duplicate principal', async () => {
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows).toHaveLength(5);
    expect(
      rows
        .filter((x) => x.accountId === f.bank.id)
        .map((x) => ({ value: x.value, direction: x.direction })),
    ).toEqual(
      expect.arrayContaining([
        { value: 20, direction: 'In' },
        { value: 7, direction: 'In' },
        { value: 2, direction: 'Out' },
      ]),
    );
    expect(rows.filter((x) => x.accountId === f.safe.id && x.direction === 'Out')).toHaveLength(1);
  });
});

async function submittedChain(f: OperationalFixture, count: number, fixedDay?: string) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const clockAt = (minute: number) =>
      `${String(8 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    if (fixedDay) await branchClock(fixedDay, clockAt(i * 2));
    const s = await startSyntheticSession(f, f.owner);
    await submitSyntheticCount(f, s.id, f.owner, i);
    if (fixedDay) await branchClock(fixedDay, clockAt(i * 2 + 1));
    await finishSyntheticSession(f, s.id, f.owner);
    ids.push(s.id);
  }
  return ids;
}

test('[W12] exact batch approval is atomic when one captured session becomes stale', async ({
  page,
}) => {
  const f = await operationalFixture('W12-BATCH');
  const ids = await submittedChain(f, 2);
  await productLogin(page, f, f.manager, `/gestao/fila?data=${f.today}`);
  await test.step('assert: exact batch and stale-all refusal', async () => {
    await page.getByRole('button', { name: 'Aprovar dia do caixa', exact: true }).click();
    const confirm = page.getByRole('button', {
      name: 'Confirmar aprovação dos turnos exibidos',
      exact: true,
    });
    await expect(confirm).toBeEnabled();
    await page.route('**/bff/api/session/approve-day', async (route) => {
      await postSessionSessionIdRecall(ids[0]!, { client: f.owner.client });
      await route.continue();
    });
    const failed = page.waitForResponse(
      (x) => x.url().endsWith('/session/approve-day') && x.request().method() === 'POST',
    );
    await confirm.click();
    expect((await failed).status()).toBe(409);
    expect(
      (await getSessionSessionIdReview(ids[1]!, { client: f.verifier.client })).data.status,
    ).toBe('Submitted');
    await page.unroute('**/bff/api/session/approve-day');
    const third = (await submittedChain(f, 1))[0]!;
    await page.reload();
    await page.getByRole('button', { name: 'Aprovar dia do caixa', exact: true }).click();
    const sent = page.waitForRequest(
      (x) => x.url().endsWith('/session/approve-day') && x.method() === 'POST',
    );
    await page
      .getByRole('button', { name: 'Confirmar aprovação dos turnos exibidos', exact: true })
      .click();
    const body = (await sent).postDataJSON();
    expect(body.sessions.map((x: { sessionId: string }) => x.sessionId).sort()).toEqual(
      [ids[1]!, third].sort(),
    );
    for (const id of [ids[1]!, third])
      await expect
        .poll(
          async () =>
            (await getSessionSessionIdReview(id, { client: f.verifier.client })).data.status,
        )
        .toBe('Approved');
  });
  await test.step('api: stale batch left the recalled session untouched', async () => {
    expect(
      (await getSessionSessionIdReview(ids[0]!, { client: f.verifier.client })).data.status,
    ).toBe('Draft');
  });
});

test('[W12] the sole active manager must record a reason for approving their own count', async ({
  page,
}) => {
  const f = await operationalFixture('W12-SINGLE');
  // The sole remaining approver is the real count recorder. Role changes use the ordinary admin API.
  const { postOperator } = await import('@loto/api');
  f.manager.operatorId = (
    await postOperator(
      { name: 'Gestor que contou', userId: f.manager.userId },
      { client: f.owner.client },
    )
  ).data.id;
  const session = await startSyntheticSession(f, f.manager);
  await submitSyntheticCount(f, session.id, f.manager);
  const users = (await getBranchUsers({ client: f.owner.client })).data.branchUsers;
  const manager = users.find((x) => x.userId === f.manager.userId)!;
  await putBranchUsersBranchUserIdRole(manager.id, { role: 'Admin' }, { client: f.owner.client });
  for (const user of users.filter(
    (x) =>
      x.userId !== f.manager.userId &&
      x.userId !== f.owner.userId &&
      (x.role === 'Admin' || x.role === 'Manager'),
  ))
    await putBranchUsersBranchUserIdRole(user.id, { role: 'Member' }, { client: f.owner.client });
  await putBranchUsersBranchUserIdRole(
    users.find((x) => x.userId === f.owner.userId)!.id,
    { role: 'Member' },
    { client: f.manager.client },
  );
  await productLogin(page, f, f.manager, `/gestao/conferencia/${session.id}`);
  await test.step('assert: single-manager reason', async () => {
    await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Aprovar como único gestor', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('button', { name: 'Confirmar decisão', exact: true }),
    ).toBeDisabled();
    await dialog
      .getByLabel('Motivo', { exact: true })
      .fill('Único gestor ativo, conferência própria explicitamente auditada');
    const response = page.waitForResponse(
      (x) => x.url().endsWith(`/session/${session.id}/approve`) && x.request().method() === 'POST',
    );
    await dialog.getByRole('button', { name: 'Confirmar decisão', exact: true }).click();
    const result = await response;
    expect(result.status()).toBe(200);
    expect((await result.json()).status).toBe('Approved');
  });
  await test.step('api: the persisted exception records the same approver and recorder with its reason', async () => {
    // This read uses the already-issued access token; it never signs in or renews the active UI identity.
    const result = (await getSessionSessionIdReview(session.id, { client: f.manager.client })).data;
    expect(result.status).toBe('Approved');
    expect(result.approvedByUserId).toBe(result.recordedByUserId);
    const audit = (
      await getSessionSessionIdHistory(session.id, { client: f.manager.client })
    ).data.custodyEvents.find((event) => event.kind === 'SessionApproved')!;
    expect(audit.reason).toContain('Único gestor ativo');
    expect(JSON.parse(audit.details).activeManagerCount).toBe(1);
  });
});

test('[W07] renewal retains an entry and role changes cannot replay its original financial intent', async ({
  page,
}) => {
  const f = await operationalFixture('W07-AUTH');
  await startSyntheticSession(f);
  await productLogin(page, f, f.operator, `/transacoes/nova?conta=${f.cashboxes[0]!.id}`);
  let creates = 0;
  let held = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/bff/api/transaction', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    creates++;
    const response = await route.fetch();
    held = true;
    await gate;
    await route.fulfill({ response });
  });
  await test.step('assert: renewal and authority changes', async () => {
    await page.getByLabel('Tipo de transação', { exact: true }).selectOption(f.cashType.id);
    await page.getByLabel('Valor', { exact: true }).fill('9,50');
    await renewThroughBrowser(page, f);
    await expect(page.getByLabel('Valor', { exact: true })).toHaveValue('9,50');
    await page.getByRole('button', { name: 'Registrar transação', exact: true }).click();
    await expect.poll(() => held).toBe(true);
    await renewThroughBrowser(page, f);
    release();
    await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
    expect(creates).toBe(1);
    await changeRole(f, f.operator, 'Manager');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('button', { name: /Conta de / })).toContainText('Gerente');
    expect(creates).toBe(1);
  });
  await test.step('api: authority transition and two actual renewals leave one persisted operation', async () => {
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.value).toBe(9.5);
  });
});

test('[W16] a decision reason survives renewal and is removed from dispatch after role reduction', async ({
  page,
}) => {
  const f = await operationalFixture('W16-AUTH');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id);
  await productLogin(page, f, f.manager, `/gestao/conferencia/${session.id}`);
  let decisions = 0;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new RegExp(`/session/${session.id}/(approve|reject|reopen)$`).test(request.url())
    )
      decisions++;
  });
  await test.step('assert: role reduction and same-authority renewal', async () => {
    await page.getByRole('button', { name: 'Rejeitar', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByLabel('Motivo', { exact: true })
      .fill('Motivo retido durante renovação real');
    await renewThroughBrowser(page, f);
    await expect(page.getByRole('dialog').getByLabel('Motivo', { exact: true })).toHaveValue(
      'Motivo retido durante renovação real',
    );
    await changeRole(f, f.manager, 'Member');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Confirmar decisão', exact: true })).toHaveCount(
      0,
    );
    expect(decisions).toBe(0);
  });
  await test.step('assert: receipt and reason retention', async () => {
    // The confirmed-receipt/read-failure half is exercised by W16 in operations.spec.ts;
    // here the same-authority reason is retained, then the authority fence removes dispatch.
    expect(decisions).toBe(0);
    const review = (await getSessionSessionIdReview(session.id, { client: f.verifier.client }))
      .data;
    expect(review.status).toBe('Submitted');
    expect(review.rejectionReason).toBeNull();
  });
  await test.step('api: no decision or additional count attempt is persisted after role loss', async () => {
    expect(
      (await getSessionSessionIdHistory(session.id, { client: f.verifier.client })).data
        .countAttempts,
    ).toHaveLength(1);
  });
});

test('[W15] an untrusted return origin cannot restore another branch resource or management access', async ({
  page,
}) => {
  const f = await operationalFixture('W15-ORIGIN');
  const other = await operationalFixture('W15-FOREIGN');
  const hidden = await startSyntheticSession(other);
  await productLogin(
    page,
    f,
    f.operator,
    `/transacoes?origem=${encodeURIComponent(`${other.base}/gestao/conferencia/${hidden.id}`)}`,
  );
  await test.step('assert: no unauthorized restoration', async () => {
    await expect(
      page.getByRole('navigation', { name: 'Você está em' }).locator(`a[href*="${hidden.id}"]`),
    ).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole('navigation', { name: 'Você está em' }).locator(`a[href*="${hidden.id}"]`),
    ).toHaveCount(0);
    await page.goto(`${f.base}/gestao/conferencia/${hidden.id}`);
    await expect(
      page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
    ).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole('navigation', { name: 'Você está em' }).locator(`a[href*="${hidden.id}"]`),
    ).toHaveCount(0);
  });
  await test.step('api: foreign custody remains untouched and its identity is absent from the current ledger', async () => {
    expect(
      (await getSessionSessionIdReview(hidden.id, { client: other.verifier.client })).data.custody
        .custodianOperatorId,
    ).toBe(other.operator.operatorId);
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(0);
  });
});

async function priorMonthDay() {
  const real = (await import('./stack')).readState;
  const state = await real();
  // Read the business day through the existing authenticated fixture, never the device date.
  const f = await operationalFixture('TEMPORAL-ANCHOR');
  const today = f.today;
  const last = dayAfter(today.slice(0, 7) + '-01', -1);
  return {
    today,
    old: last.slice(0, 7) + '-15',
    year: Number(last.slice(0, 4)),
    month: Number(last.slice(5, 7)),
    state,
  };
}
async function lockPriorMonth(f: OperationalFixture, year: number, month: number) {
  const setting = (await getSetting({ client: f.owner.client })).data;
  return postSettingLockMonth(
    { year, month },
    { 'If-Match': toIfMatch(setting.version) },
    { client: f.owner.client },
  );
}

test('[W09] returned cheque preserves locked occurrence and posts explicitly in the open period', async ({
  page,
}) => {
  const { today, old, year, month } = await priorMonthDay();
  await branchClock(old);
  const f = await operationalFixture('W09-LOCK');
  const session = await startSyntheticSession(f);
  await productLogin(page, f, f.operator, '/transacoes/cheque-pre-datado/novo');
  await createPlan(page, f, true);
  await expect
    .poll(
      async () =>
        (await getTransaction({ Status: 'Active', PageSize: 100 }, { client: f.verifier.client }))
          .data.totalCount,
    )
    .toBe(2);
  const cheque = (
    await getTransaction({ Status: 'Active', PageSize: 100 }, { client: f.verifier.client })
  ).data.items[0]!;
  await productLogin(page, f, f.manager, `/transacoes/${cheque.id}`);
  await page.getByLabel('Destino do cheque').selectOption(f.safe.id);
  await page.getByRole('button', { name: 'Levar ao cofre', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client })).data
          .chequeState,
    )
    .toBe('InSafe');
  await page.getByLabel('Destino do cheque').selectOption(f.bank.id);
  await page.getByRole('button', { name: 'Depositar cheque inteiro', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client })).data
          .chequeState,
    )
    .toBe('Deposited');
  await submitSyntheticCount(f, session.id, f.owner);
  await branchClock(old, '12:01');
  await finishSyntheticSession(f, session.id);
  await approveFixture(f, session.id);
  await branchClock(null);
  await lockPriorMonth(f, year, month);
  await page.reload();
  await test.step('assert: locked occurrence and open posting', async () => {
    await page.getByLabel('Data do evento (AAAA-MM-DD)').fill(old);
    await page.getByLabel('Lançado em (AAAA-MM-DD)').fill(old);
    await page
      .getByLabel('Motivo da devolução')
      .fill('Devolução observada no mês bloqueado, informada posteriormente');
    await page.getByLabel('Próxima apresentação prevista (AAAA-MM-DD)').fill(dayAfter(today, 1));
    const refused = page.waitForResponse(
      (x) => x.url().endsWith(`/cheque/${cheque.id}/return`) && x.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Cheque devolvido', exact: true }).click();
    expect((await refused).status()).toBe(409);
    expect(
      (await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client })).data
        .chequeState,
    ).toBe('Deposited');
    await page.getByLabel('Lançado em (AAAA-MM-DD)').fill(today);
    await page.getByRole('button', { name: 'Cheque devolvido', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client }))
            .data.chequeState,
      )
      .toBe('Returned');
  });
  await test.step('api: locked occurrence, open posting and the original principal remain distinct', async () => {
    const value = (
      await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client })
    ).data;
    const event = value.events.find((x) => x.kind === 'ChequeReturned')!;
    expect(event.occurredOn.slice(0, 10)).toBe(old);
    expect(event.postedOn.slice(0, 10)).toBe(today);
    expect(event.isLatePosting).toBe(true);
    expect(
      (await getTransactionTransactionId(cheque.id, { client: f.verifier.client })).data.date.slice(
        0,
        10,
      ),
    ).toBe(old);
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(2);
  });
});

test('[W14] locked discrepancy adjustments append the exact current attribution chain', async ({
  page,
}) => {
  const { today, old, year, month } = await priorMonthDay();
  await branchClock(old);
  const f = await operationalFixture('W14-LOCK');
  const items = (
    await getSessionOpeningProposal({ accountId: f.cashboxes[0]!.id }, { client: f.owner.client })
  ).data.items.map((x) => ({
    productId: x.productId,
    value: x.productName === 'Dinheiro' ? 10 : 0,
  }));
  await postSessionOpeningCount(
    { accountId: f.cashboxes[0]!.id, asOfDate: old, items },
    { client: f.owner.client },
  );
  const proposal = (
    await getSessionOpeningProposal(
      { accountId: f.cashboxes[0]!.id },
      { client: f.operator.client },
    )
  ).data;
  const started = (
    await postSessionStart(
      {
        accountId: f.cashboxes[0]!.id,
        opening: {
          sourceKind: proposal.sourceKind,
          sourceId: proposal.sourceId,
          sourceRevision: proposal.sourceRevision,
          custodianOperatorId: f.operator.operatorId,
          items: proposal.items.map((x) => ({
            productId: x.productId,
            value: x.productName === 'Dinheiro' ? 9 : (x.value ?? 0),
          })),
          reason: 'Contagem física sintética de 9,00 confrontada com proposta de 10,00',
        },
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    )
  ).data;
  const id = started.openingDiscrepancy!.id;
  let context = (
    await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
      id,
      { AfterSequence: 0, PageSize: 200 },
      {
        client: f.owner.client,
      },
    )
  ).data;
  await postSessionOpeningDiscrepancyDiscrepancyIdAttribution(
    id,
    {
      discrepancyRevision: context.discrepancy.currentRevision,
      target: 'Incoming',
      reason: 'Conferência atual antes do bloqueio',
    },
    { 'If-Match': toIfMatch(context.discrepancy.version) },
    { client: f.owner.client },
  );
  await submitSyntheticCount(f, started.session.id, f.operator, 9);
  await branchClock(old, '12:01');
  await finishSyntheticSession(f, started.session.id);
  await approveFixture(f, started.session.id);
  await branchClock(null);
  await lockPriorMonth(f, year, month);
  context = (
    await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
      id,
      { AfterSequence: 0, PageSize: 200 },
      {
        client: f.verifier.client,
      },
    )
  ).data;
  const original = context;
  await productLogin(page, f, f.manager, `/gestao/conferencia/${started.session.id}`);
  await test.step('assert: current attribution and locked-source adjustment', async () => {
    await expect(
      page.getByText(
        'A origem está bloqueada. Esta decisão será um ajuste registrado em período aberto.',
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByLabel('A quem atribuir esta diferença?').selectOption('Neither');
    await page
      .getByLabel('Motivo da atribuição')
      .fill('Revisão tardia sintética, sem efeito financeiro');
    await page.getByLabel('Lançado em (AAAA-MM-DD)').fill(today);
    await page
      .getByRole('button', { name: 'Registrar ajuste de responsabilidade', exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
              id,
              { AfterSequence: 0, PageSize: 200 },
              {
                client: f.verifier.client,
              },
            )
          ).data.latestAdjustment?.sequence,
      )
      .toBe(1);
  });
  await test.step('assert: version, sequence and prior chain', async () => {
    const first = (
      await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
        id,
        { AfterSequence: 0, PageSize: 200 },
        {
          client: f.verifier.client,
        },
      )
    ).data;
    expect(first.latestAdjustment!.previousAdjustmentId).toBeNull();
    expect(first.latestAdjustment!.priorAttributionId).toBe(original.latestAttributionId);
    expect(first.latestAdjustment!.comparisonRevision).toBe(original.discrepancy.currentRevision);
    expect(first.discrepancy.attribution).toBe('Incoming');
    // A second explicit decision must be a new intent; confirmed amounts/history remain immutable.
    await page.reload();
    await page.getByLabel('A quem atribuir esta diferença?').selectOption('Incoming');
    await page
      .getByLabel('Motivo da atribuição')
      .fill('Segunda revisão tardia explicitamente encadeada');
    await page
      .getByRole('button', { name: 'Registrar ajuste de responsabilidade', exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
              id,
              { AfterSequence: 0, PageSize: 200 },
              {
                client: f.verifier.client,
              },
            )
          ).data.latestAdjustment?.sequence,
      )
      .toBe(2);
    const second = (
      await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
        id,
        { AfterSequence: 0, PageSize: 200 },
        {
          client: f.verifier.client,
        },
      )
    ).data;
    expect(second.latestAdjustment!.previousAdjustmentId).toBe(first.latestAdjustment!.id);
    expect(second.adjustments).toHaveLength(2);
  });
  await test.step('assert: unknown history and superseded source refusal', async () => {
    const { postSessionOpeningDiscrepancyAdjustment } = await import('@loto/api');
    await expect(
      postSessionOpeningDiscrepancyAdjustment(
        {
          discrepancyId: id,
          expectedVersion: original.discrepancy.version,
          comparisonRevision: original.discrepancy.currentRevision,
          expectedAdjustmentSequence: 0,
          priorAttributionId: original.latestAttributionId,
          target: 'Neither',
          postedOn: today,
          reason: 'Decisão de contexto substituído deve ser recusada',
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.verifier.client },
      ),
    ).rejects.toMatchObject({ status: 409 });
    await page.route(`**/bff/api/session/${started.session.id}/history`, (route) => route.abort());
    await page.reload();
    await expect(
      page.getByText('Não foi possível verificar a comparação e seu histórico.', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Registrar ajuste de responsabilidade', exact: true }),
    ).toHaveCount(0);
  });
  await test.step('api: late history preserves the original source and creates no financial movement', async () => {
    const final = (
      await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
        id,
        { AfterSequence: 0, PageSize: 200 },
        {
          client: f.verifier.client,
        },
      )
    ).data;
    expect(final.latestAdjustment!.sequence).toBe(2);
    expect(final.discrepancy.attribution).toBe('Incoming');
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(0);
  });
});

test('[W11] all queue groups, 101 sessions and a midnight transition retain the selected day', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const f = await operationalFixture('W11-PAGING', 2);
  const today = f.today;
  const yesterday = dayAfter(today, -1);
  await branchClock(yesterday);
  const backlog = await startSyntheticSession(f, f.owner);
  await submitSyntheticCount(f, backlog.id, f.owner, 0);
  await branchClock(yesterday, '12:01');
  await finishSyntheticSession(f, backlog.id, f.owner);
  await branchClock(null);
  const ids = await submittedChain(f, 101, today);
  await branchClock(today, '12:00');
  const { postSessionSessionIdReject, getReportManagerQueue, getSession } =
    await import('@loto/api');
  await postSessionSessionIdReject(
    ids[0]!,
    { rejectionReason: 'Recontagem sintética para grupo de rejeitados' },
    { client: f.owner.client },
  );
  await startSyntheticSession(f, f.owner, 1);
  const source = (await getReportManagerQueue({ Date: today }, { client: f.verifier.client })).data;
  await productLogin(page, f, f.manager, `/gestao/fila?data=${today}`);
  await test.step('assert: queue groups and backlog', async () => {
    await expect(
      page.getByRole('heading', { name: 'Pendências de aprovação · 100', exact: true }),
    ).toBeVisible();
    const headings = await page.getByRole('heading', { level: 2 }).allTextContents();
    expect(
      headings.filter((x) =>
        /Pendências de aprovação|Rejeitados|Não enviados|Exceções de diferença|Bloqueios do fechamento|Transações em rascunho|Solicitações de vínculo/.test(
          x,
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        'Pendências de aprovação · 100',
        'Rejeitados / precisam de correção · 1',
        expect.stringMatching(/^Não enviados/),
        'Exceções de diferença de caixa',
        expect.stringMatching(/^Bloqueios do fechamento mensal — /),
        expect.stringMatching(/^Transações em rascunho/),
        expect.stringMatching(/^Solicitações de vínculo/),
      ]),
    );
    await expect(
      page.getByText('Dias anteriores com fechamentos pendentes', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Ver dia mais antigo', exact: true }).click();
    await expect(page.getByLabel('Dia da fila', { exact: true })).toHaveValue(
      formatDate(parseCalendarDate(yesterday)!),
    );
  });
  await test.step('assert: more than 100 rows', async () => {
    expect(source.closes).toHaveLength(101);
    await page.goto(`${f.base}/gestao/fila?data=${today}`);
    for (const id of [ids[1]!, ids[100]!])
      await expect(page.locator(`a[href$="/gestao/conferencia/${id}"]`).first()).toBeVisible();
    let pageTwo = false;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith('/bff/api/session') && url.searchParams.get('Page') === '2')
        pageTwo = true;
    });
    await productLogin(page, f, f.operator, '/turno/hoje');
    await expect.poll(() => pageTwo).toBe(true);
    expect(
      (await getSession({ Page: 2, PageSize: 100 }, { client: f.verifier.client })).data.items
        .length,
    ).toBeGreaterThan(0);
  });
  await test.step('assert: mean precision and stable selected date', async () => {
    await productLogin(page, f, f.manager, `/gestao/fila?data=${today}`);
    const mean = await queueMeanText(page);
    expect(mean.length).toBeGreaterThan(20);
    await expect(page.getByText('Total do dia:', { exact: false })).toHaveText(
      new RegExp(`Média: ${mean.replace(/[+$]/g, '\\$&')}$`),
    );
    await page.goto(`${f.base}/gestao/fila?data=${yesterday}`);
    await branchClock(today, '23:59');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await branchClock(dayAfter(today, 1), '00:01');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByLabel('Dia da fila', { exact: true })).toHaveValue(
      formatDate(parseCalendarDate(yesterday)!),
    );
    await page.reload();
    await expect(page.getByLabel('Dia da fila', { exact: true })).toHaveValue(
      formatDate(parseCalendarDate(yesterday)!),
    );
  });
  await test.step('api: paging and date transitions preserve every session identity', async () => {
    const current = (await getReportManagerQueue({ Date: today }, { client: f.verifier.client }))
      .data;
    expect(current.closes.map((x) => x.dailyCloseId).sort()).toEqual(
      source.closes.map((x) => x.dailyCloseId).sort(),
    );
    expect(current.meanVariance).toBe(source.meanVariance);
  });
});

test('[W17] keyboard-only sign-in, opening, movement, blind count and independent approval', async ({
  page,
  browser,
}) => {
  const f = await operationalFixture('W17-KEYBOARD');
  const { keyboardType, keyboardPress, keyboardSelect } =
    await import('./operational-proof-helpers');
  const signIn = async (p: Page, credentials: { email: string; password: string }) => {
    await p.goto(`${f.state.webUrl}/entrar`);
    await keyboardType(p, p.getByLabel('E-mail', { exact: true }), credentials.email);
    await keyboardType(p, p.getByLabel('Senha', { exact: true }), credentials.password);
    await keyboardPress(p, p.getByRole('button', { name: 'Entrar', exact: true }));
    await expect(p).not.toHaveURL(/\/entrar$/);
  };
  let id = '';
  await test.step('assert: keyboard-only opening and financial entry through real navigation', async () => {
    await page.setViewportSize({ width: 375, height: 850 });
    await signIn(page, f.operator.credentials);
    await keyboardPress(
      page,
      page.getByRole('link', { name: 'Conferir abertura e iniciar', exact: true }),
    );
    await keyboardPress(
      page,
      page.getByRole('checkbox', { name: 'Conferi e confirmo a abertura em zero.' }),
      'Space',
    );
    await keyboardPress(
      page,
      page.getByRole('button', { name: 'Conferir abertura e iniciar', exact: true }),
    );
    await expect(page).toHaveURL(/\/fechamentos\/[0-9a-f-]{36}$/);
    id = page.url().split('/').at(-1)!;
    await keyboardPress(page, page.getByRole('button', { name: 'Menu', exact: true }));
    await keyboardPress(
      page,
      page
        .getByRole('navigation', { name: 'Navegação principal' })
        .getByRole('link', { name: 'Nova transação', exact: true }),
    );
    await keyboardSelect(page, page.getByLabel('Conta', { exact: true }), f.cashboxes[0]!.id);
    await keyboardSelect(
      page,
      page.getByLabel('Tipo de transação', { exact: true }),
      f.cashType.id,
    );
    await keyboardType(page, page.getByLabel('Valor', { exact: true }), '10,00');
    await keyboardPress(
      page,
      page.getByRole('button', { name: 'Registrar transação', exact: true }),
    );
    await expect(page.getByRole('link', { name: 'Abrir transação confirmada' })).toBeVisible();
    await keyboardPress(page, page.getByRole('button', { name: 'Menu', exact: true }));
    await keyboardPress(
      page,
      page
        .getByRole('navigation', { name: 'Navegação principal' })
        .getByRole('link', { name: 'Hoje', exact: true }),
    );
    await keyboardPress(page, page.getByRole('link', { name: 'Fechar caixa', exact: true }));
    const review = (await getSessionSessionIdReview(id, { client: f.verifier.client })).data;
    for (const row of review.items.filter((x) => !x.isCashVarianceProduct))
      await keyboardType(
        page,
        page.getByLabel(`Fechamento · ${row.productName}`, { exact: true }),
        row.productName === 'Dinheiro' ? '10,00' : '0',
      );
    await keyboardPress(page, page.getByRole('button', { name: 'Conferir', exact: true }));
    await expect(page.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
    await keyboardPress(
      page,
      page.getByRole('button', { name: 'Enviar para aprovação', exact: true }),
    );
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(id, { client: f.verifier.client })).data.status,
      )
      .toBe('Submitted');
    await keyboardPress(page, page.getByRole('button', { name: 'Encerrar turno', exact: true }));
    const context = await browser.newContext({ viewport: { width: 375, height: 850 } });
    const manager = await context.newPage();
    await signIn(manager, f.manager.credentials);
    await keyboardPress(
      manager,
      manager.getByRole('link', { name: `${f.cashboxes[0]!.name} · Conferir`, exact: true }),
    );
    await keyboardPress(manager, manager.getByRole('button', { name: 'Aprovar', exact: true }));
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(id, { client: f.verifier.client })).data.status,
      )
      .toBe('Approved');
    await context.close();
  });
  await test.step('api: keyboard journey persists one movement, attempt, approval and custody finish', async () => {
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(1);
    const result = (await getSessionSessionIdReview(id, { client: f.verifier.client })).data;
    expect(result.approvedByUserId).toBe(f.manager.userId);
    expect(result.custody.custodyState).toBe('Finished');
    expect(
      (await getSessionSessionIdHistory(id, { client: f.verifier.client })).data.countAttempts,
    ).toHaveLength(1);
  });
});

for (const instrument of ['Pix', 'MarketPlace', 'DebitCard'] as const)
  test(`[W10] configured ${instrument} claims settle partially without an inferred bank credit`, async ({
    page,
  }) => {
    const f = await operationalFixture(`W10-${instrument}`);
    await startSyntheticSession(f);
    const type =
      instrument === 'Pix'
        ? f.pixType
        : (
            await postTransactionType(
              {
                name: `Recebível ${instrument}`,
                categoryId: f.cashType.categoryId,
                financialClass: 'CaixaAndClientMoney',
                settlementInstrument: instrument,
              },
              { client: f.owner.client },
            )
          ).data;
    const claim = (
      await postTransaction(
        { date: f.today, value: 20, accountId: f.cashboxes[0]!.id, transactionTypeId: type.id },
        { 'Idempotency-Key': randomUUID() },
        { client: f.operator.client },
      )
    ).data;
    const provider = (
      await postCardProvider(
        {
          name: `Provedor ${instrument}`,
          brand: `Marca ${instrument}`,
          externalIdentity: randomUUID(),
          bankAccountId: f.bank.id,
          instrument,
          delayDays: 2,
          businessDays: true,
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.owner.client },
      )
    ).data;
    await productLogin(page, f, f.manager, '/gestao/liquidacoes');
    await test.step(`assert: explicit ${instrument} provider terms and partial settlement`, async () => {
      await selectClaim(page, claim.id, '7,00');
      await page.getByLabel('Provedor e termos').selectOption(provider.id);
      await page.getByLabel('Identificação externa deste lote').fill(`Lote parcial ${instrument}`);
      await page.getByRole('button', { name: 'Liquidar lote selecionado', exact: true }).click();
      const receipt = page.getByRole('link', {
        name: 'Abrir comprovante · pendente de conferência no extrato',
        exact: true,
      });
      await expect(receipt).toBeVisible();
      await expect(page.getByText('Taxa não informada', { exact: true })).toBeVisible();
      expect(
        (await getReceivableTransactionId(claim.id, undefined, { client: f.verifier.client })).data
          .outstandingValue,
      ).toBe(13);
      await receipt.click();
      await expect(page).toHaveURL(/\/liquidacoes\/comprovantes\/[0-9a-f-]{36}$/);
    });
    await test.step(`api: ${instrument} keeps the receipt distinct from bank-ledger principal`, async () => {
      const { getBankReceiptReceiptId } = await import('@loto/api');
      const receipt = (
        await getBankReceiptReceiptId(page.url().split('/').at(-1)!, { client: f.verifier.client })
      ).data;
      expect(receipt.providerId).toBe(provider.id);
      expect(receipt.feeUnknown).toBe(true);
      expect(receipt.bankTransactionId).toBeNull();
      const claimState = (
        await getReceivableTransactionId(claim.id, undefined, { client: f.verifier.client })
      ).data;
      expect(claimState.settledValue).toBe(7);
      expect(claimState.outstandingValue).toBe(13);
      expect(
        (
          await getTransaction(
            { AccountId: f.bank.id, PageSize: 100 },
            { client: f.verifier.client },
          )
        ).data.totalCount,
      ).toBe(0);
    });
  });

test('[W14] a superseded opening comparison cannot accept attribution with a fresh row version', async ({
  page,
}) => {
  const f = await operationalFixture('W14-SUPERSEDED');
  const date = f.today;
  await branchClock(date, '08:00');
  const previous = await startSyntheticSession(f);
  await submitSyntheticCount(f, previous.id, f.operator, 10);
  await branchClock(date, '08:01');
  await finishSyntheticSession(f, previous.id);
  await approveFixture(f, previous.id);
  await branchClock(date, '08:02');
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
          sourceKind: proposal.sourceKind,
          sourceId: proposal.sourceId,
          sourceRevision: proposal.sourceRevision,
          custodianOperatorId: f.incoming.operatorId,
          items: proposal.items.map((x) => ({
            productId: x.productId,
            value: x.productName === 'Dinheiro' ? 9 : (x.value ?? 0),
          })),
          reason: 'Comparação sintética da passagem de 10,00 com o físico de 9,00',
        },
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.incoming.client },
    )
  ).data;
  const id = started.openingDiscrepancy!.id;
  const prior = (
    await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
      id,
      { AfterSequence: 0 },
      { client: f.owner.client },
    )
  ).data;
  await submitSyntheticCount(f, started.session.id, f.incoming, 9);
  await branchClock(date, '08:03');
  await finishSyntheticSession(f, started.session.id, f.incoming);
  await approveFixture(f, started.session.id);
  await test.step('assert: superseded comparison revision is refused independently of optimistic row version', async () => {
    const { postSessionSessionIdReopen } = await import('@loto/api');
    await postSessionSessionIdReopen(previous.id, { client: f.owner.client });
    await submitSyntheticCount(f, previous.id, f.owner, 11);
    await approveFixture(f, previous.id);
    const current = (
      await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
        id,
        { AfterSequence: 0 },
        { client: f.verifier.client },
      )
    ).data;
    expect(current.discrepancy.currentRevision).toBeGreaterThan(prior.discrepancy.currentRevision);
    await expect(
      postSessionOpeningDiscrepancyDiscrepancyIdAttribution(
        id,
        {
          discrepancyRevision: prior.discrepancy.currentRevision,
          target: 'Incoming',
          reason: 'Não atribuir comparação substituída',
        },
        { 'If-Match': toIfMatch(current.discrepancy.version) },
        { client: f.owner.client },
      ),
    ).rejects.toMatchObject({ status: 409 });
    await productLogin(page, f, f.manager, `/gestao/conferencia/${started.session.id}`);
    await expect(
      page.getByRole('heading', { name: 'Conferir responsabilidade da abertura', exact: true }),
    ).toBeVisible();
  });
  await test.step('api: successor retains the revised comparison without any financial or payroll row', async () => {
    const current = (
      await getSessionSessionIdReview(started.session.id, { client: f.verifier.client })
    ).data;
    expect(current.openingDiscrepancy!.currentRevision).toBeGreaterThan(
      prior.discrepancy.currentRevision,
    );
    expect(current.openingDiscrepancy!.attribution).toBe('Unattributed');
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(0);
  });
});

test('[W09] a lost plan response remains recoverable with its original key after branch midnight', async ({
  page,
}) => {
  const f = await operationalFixture('W09-MIDNIGHT');
  await branchClock(f.today, '23:59');
  await startSyntheticSession(f);
  const attempts: { key: string | undefined; body: string | null }[] = [];
  let lost = false;
  await page.route('**/bff/api/transaction/installment', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postData(),
    });
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await productLogin(page, f, f.operator, '/transacoes/cheque-pre-datado/novo');
  await test.step('assert: original plan intent recovers after its first due date becomes the current branch day', async () => {
    await page.getByLabel('Tipo de cheque', { exact: true }).selectOption(f.chequeType.id);
    await page.getByLabel('Conta', { exact: true }).selectOption(f.cashboxes[0]!.id);
    await page.getByLabel('Cliente', { exact: true }).selectOption(f.customer.id);
    await page.getByLabel('Valor total', { exact: true }).fill('20,00');
    for (const index of [1, 2]) {
      await page
        .getByLabel(`Vencimento da parcela ${index} (AAAA-MM-DD)`)
        .fill(dayAfter(f.today, index));
      await page.getByLabel(`Valor da parcela ${index}`, { exact: true }).fill('10,00');
    }
    await page.getByRole('checkbox', { name: 'Conferi e aceito este plano de parcelas.' }).check();
    await page.getByRole('button', { name: 'Salvar plano como rascunho', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado', { exact: true })).toBeVisible();
    await branchClock(dayAfter(f.today, 1), '00:01');
    await page.reload();
    await page.getByRole('button', { name: 'Verificar e tentar novamente', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Abrir plano salvo', exact: true })).toBeVisible();
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
  });
  await test.step('api: midnight recovery returns the original two Draft rows without a second plan', async () => {
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((x) => x.originTransactionId)).size).toBe(1);
    expect(rows.every((x) => x.date.slice(0, 10) === f.today && x.status === 'Draft')).toBe(true);
  });
});

test('[W11] a gross-shortage alert keeps overage separate and opens the person-scoped sources', async ({
  page,
}) => {
  const f = await operationalFixture('W11-PEOPLE', 2);
  const { putSetting, getReportPersonalDifferences } = await import('@loto/api');
  const setting = (await getSetting({ client: f.owner.client })).data;
  await putSetting(
    { personalShortageThreshold: '0.50' },
    { 'If-Match': toIfMatch(setting.version) },
    { client: f.owner.client },
  );
  for (const [index, observed] of [9, 12].entries()) {
    const p = (
      await getSessionOpeningProposal(
        { accountId: f.cashboxes[index]!.id },
        { client: f.owner.client },
      )
    ).data;
    await postSessionOpeningCount(
      {
        accountId: f.cashboxes[index]!.id,
        asOfDate: f.today,
        items: p.items.map((x) => ({
          productId: x.productId,
          value: x.productName === 'Dinheiro' ? 10 : 0,
        })),
      },
      { client: f.owner.client },
    );
    const proposal = (
      await getSessionOpeningProposal(
        { accountId: f.cashboxes[index]!.id },
        { client: f.operator.client },
      )
    ).data;
    const started = (
      await postSessionStart(
        {
          accountId: f.cashboxes[index]!.id,
          opening: {
            sourceKind: proposal.sourceKind,
            sourceId: proposal.sourceId,
            sourceRevision: proposal.sourceRevision,
            custodianOperatorId: f.operator.operatorId,
            items: proposal.items.map((x) => ({
              productId: x.productId,
              value: x.productName === 'Dinheiro' ? observed : (x.value ?? 0),
            })),
            reason: 'Observação física sintética explicitamente comparada com a implantação',
          },
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.operator.client },
      )
    ).data;
    const discrepancy = started.openingDiscrepancy!;
    await postSessionOpeningDiscrepancyDiscrepancyIdAttribution(
      discrepancy.id,
      {
        discrepancyRevision: discrepancy.currentRevision,
        target: 'Incoming',
        reason: 'Responsabilidade sintética atual conferida',
      },
      { 'If-Match': toIfMatch(discrepancy.version) },
      { client: f.owner.client },
    );
  }
  const source = (
    await getReportPersonalDifferences(
      {
        Year: Number(f.today.slice(0, 4)),
        Month: Number(f.today.slice(5, 7)),
        AsOfDate: f.today,
        Page: 1,
        PageSize: 100,
      },
      { client: f.verifier.client },
    )
  ).data;
  const person = source.people.find((x) => x.operatorId === f.operator.operatorId)!;
  expect(person.currentThresholdAlert).toBe(true);
  expect(person.shortage).toBe(1);
  expect(person.overage).toBe(2);
  await productLogin(page, f, f.manager, `/gestao/fila?data=${f.today}`);
  await test.step('assert: gross shortage and overage remain distinct in the live personal alert', async () => {
    const alert = page.getByRole('button', {
      name: `Ver diferenças de ${person.operatorName}`,
      exact: true,
    });
    await expect(alert).toBeVisible();
    const alerts = page.getByRole('table', { name: 'Limite de faltas atingido', exact: true });
    await expect(alerts.getByRole('columnheader')).toHaveText([
      'Pessoa',
      'Faltas',
      'Sobras',
      'Origens',
      'Abrir',
    ]);
    const cells = alerts.getByRole('row').filter({ has: alert }).getByRole('cell');
    await expect(cells.nth(1)).toContainText('1,00');
    await expect(cells.nth(2)).toContainText('2,00');
    await expect(cells.nth(3)).toHaveText('2 ocorrências');
    const scoped = page.waitForRequest(
      (request) =>
        request.url().includes('/report/personal-differences?') &&
        new URL(request.url()).searchParams.get('OperatorId') === f.operator.operatorId,
    );
    await alert.click();
    await scoped;
    await expect(page).toHaveURL(new RegExp(`pessoa=${f.operator.operatorId}`));
    await expect(
      page.getByText('Exibindo as diferenças da pessoa selecionada.', { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByText('Exibindo as diferenças da pessoa selecionada.', { exact: true }),
    ).toBeVisible();
  });
  await test.step('assert: the person-filtered queue returns from its verified source with the same filter', async () => {
    const origin = page.url();
    await page
      .locator(`a[href="${new URL(f.base).pathname}/fechamentos/${source.entries[0]!.sessionId}"]`)
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp(`/fechamentos/${source.entries[0]!.sessionId}`));
    await page
      .getByRole('navigation', { name: 'Você está em' })
      .locator(`a[href="${new URL(origin).pathname}${new URL(origin).search}"]`)
      .click();
    await expect(page).toHaveURL(origin);
    await expect(
      page.getByText('Exibindo as diferenças da pessoa selecionada.', { exact: true }),
    ).toBeVisible();
  });
  await test.step('api: personal responsibility is informational and never creates payroll or financial movement', async () => {
    expect(source.automaticPayrollDeduction).toBe(false);
    expect(person.sourceCount).toBe(2);
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(0);
  });
});

test('[W12] [W14] [W16] queue refocus preserves reasons and completed decisions retain their receipts', async ({
  page,
  context,
}) => {
  const f = await operationalFixture('QUEUE-RETENTION', 2);
  const ids = await submittedChain(f, 2);
  const predecessor = await startSyntheticSession(f, f.owner, 1);
  await submitSyntheticCount(f, predecessor.id, f.owner, 1);
  await finishSyntheticSession(f, predecessor.id, f.owner);
  const proposal = (
    await getSessionOpeningProposal({ accountId: f.cashboxes[1]!.id }, { client: f.owner.client })
  ).data;
  const started = (
    await postSessionStart(
      {
        accountId: f.cashboxes[1]!.id,
        opening: {
          sourceKind: proposal.sourceKind,
          sourceId: proposal.sourceId,
          sourceRevision: proposal.sourceRevision,
          custodianOperatorId: f.owner.operatorId,
          reason: 'Diferença observada na abertura sintética',
          items: proposal.items.map((row) => ({
            productId: row.productId,
            value: row.productName === 'Dinheiro' ? 2 : (row.value ?? 0),
          })),
        },
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.owner.client },
    )
  ).data;
  const discrepancyId = started.openingDiscrepancy!.id;
  await productLogin(page, f, f.manager, `/gestao/fila?data=${f.today}`);
  const responsibilityReason = 'Motivo da atribuição conservado durante atualização';
  const batchReason = 'Motivo do lote conservado durante atualização';
  await page
    .getByRole('button', {
      name: `${f.cashboxes[1]!.name} · Conferir responsabilidade`,
      exact: true,
    })
    .click();
  await page.getByLabel('A quem atribuir esta diferença?').selectOption('Incoming');
  await page.getByLabel('Motivo da atribuição').fill(responsibilityReason);
  await page.getByRole('button', { name: 'Aprovar dia do caixa', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Aprovar como único gestor', exact: true }).check();
  await page.getByLabel('Motivo da exceção').fill(batchReason);
  await test.step('assert: stale-time refocus keeps queue-hosted decision reasons', async () => {
    const away = await context.newPage();
    await away.bringToFront();
    await page.waitForTimeout(31_000);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fetched = false;
    await page.route('**/bff/api/report/manager-queue?*', async (route) => {
      fetched = true;
      await gate;
      await route.abort('failed');
    });
    await page.bringToFront();
    await page.evaluate(() => {
      window.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await expect.poll(() => fetched).toBe(true);
    try {
      await expect(
        page.getByText('Atualizando fila… As decisões aguardam esta verificação.', { exact: true }),
      ).toBeAttached();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByLabel('Motivo da exceção')).toHaveValue(batchReason);
      await expect(page.getByLabel('Motivo da atribuição')).toHaveValue(responsibilityReason);
      await expect(
        page.getByRole('button', { name: 'Confirmar aprovação dos turnos exibidos' }),
      ).toBeDisabled();
    } finally {
      release();
    }
    await expect(
      page.getByText('Atualizando fila… As decisões aguardam esta verificação.', { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText('Não foi possível verificar a fila.', { exact: true }),
    ).toBeAttached();
    await expect(
      page.getByRole('button', { name: 'Confirmar aprovação dos turnos exibidos' }),
    ).toBeDisabled();
    await page.unroute('**/bff/api/report/manager-queue?*');
    await expect(page.getByLabel('Motivo da exceção')).toHaveValue(batchReason);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
    await expect(page.getByText('Não foi possível verificar a fila.', { exact: true })).toHaveCount(
      0,
    );
    await away.close();
    await expect(page.getByLabel('Motivo da atribuição')).toHaveValue(responsibilityReason);
  });
  await test.step('assert: queue attribution receipt survives removal of its resolved row', async () => {
    await page.getByRole('button', { name: 'Confirmar responsabilidade', exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
              discrepancyId,
              { AfterSequence: 0 },
              { client: f.verifier.client },
            )
          ).data.discrepancy.attribution,
      )
      .toBe('Incoming');
    await expect(
      page.getByRole('button', {
        name: `${f.cashboxes[1]!.name} · Conferir responsabilidade`,
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(page.getByText('Operação confirmada.', { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        `Responsabilidade da abertura · ${f.cashboxes[1]!.name} · ${formatDate(parseCalendarDate(f.today)!)}.`,
        { exact: true },
      ),
    ).toBeVisible();
  });
  await test.step('assert: queue batch receipt survives removal of every approved row', async () => {
    await page.getByRole('button', { name: 'Aprovar dia do caixa', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Aprovar como único gestor', exact: true }).uncheck();
    await page
      .getByRole('button', { name: 'Confirmar aprovação dos turnos exibidos', exact: true })
      .click();
    for (const id of ids)
      await expect
        .poll(
          async () =>
            (await getSessionSessionIdReview(id, { client: f.verifier.client })).data.status,
        )
        .toBe('Approved');
    await expect(
      page.getByRole('button', { name: 'Aprovar dia do caixa', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByText('Operação confirmada.', { exact: true })).toHaveCount(2);
    await expect(
      page.getByText(
        `Aprovação de 2 turnos · ${f.cashboxes[0]!.name} · ${formatDate(parseCalendarDate(f.today)!)}.`,
        { exact: true },
      ),
    ).toBeVisible();
  });
  await test.step('api: retained receipts describe one attribution and exactly the reviewed approvals', async () => {
    expect(
      (
        await getSessionSessionIdHistory(started.session.id, { client: f.verifier.client })
      ).data.custodyEvents.filter((row) => row.reason === responsibilityReason),
    ).toHaveLength(1);
    for (const id of ids) {
      const history = (await getSessionSessionIdHistory(id, { client: f.verifier.client })).data;
      expect(history.custodyEvents.filter((row) => row.kind === 'SessionApproved')).toHaveLength(1);
    }
  });
});

test('[W11] the queue date accepts character-by-character pt-BR input without querying partial dates', async ({
  page,
}) => {
  const f = await operationalFixture('QUEUE-DATE');
  for (let i = 0; i < 3; i++) {
    const session = await startSyntheticSession(f, f.owner);
    if (i === 0)
      await postTransaction(
        {
          accountId: f.cashboxes[0]!.id,
          transactionTypeId: f.cashType.id,
          value: 1,
          date: f.today,
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.owner.client },
      );
    await submitSyntheticCount(f, session.id, f.owner, 0);
    await finishSyntheticSession(f, session.id, f.owner);
  }
  const { getReportManagerQueue } = await import('@loto/api');
  const source = (await getReportManagerQueue({ Date: f.today }, { client: f.verifier.client }))
    .data;
  expect(source.meanVariance).toBeLessThan(0);
  await productLogin(page, f, f.manager, `/gestao/fila?data=${f.today}`);
  await test.step('assert: negative mean keeps its sign before the currency and preserves every decimal', async () => {
    const mean = await queueMeanText(page);
    expect(mean).toMatch(/^−R\$\u00a0\d+,\d{3,}$/);
    await expect(page.getByText('Total do dia:', { exact: false })).toHaveText(
      new RegExp(`Média: ${mean.replace(/[+$]/g, '\\$&')}$`),
    );
  });
  await test.step('assert: queue date typing commits a valid pt-BR day only on blur', async () => {
    const date = page.getByLabel('Dia da fila', { exact: true });
    const previous = dayAfter(f.today, -2);
    const text = formatDate(parseCalendarDate(previous)!);
    await date.fill('');
    for (let i = 0; i < text.length; i++) {
      await date.pressSequentially(text[i]!);
      await expect(date).toHaveValue(text.slice(0, i + 1));
      await expect(page).toHaveURL(new RegExp(`data=${f.today}$`));
    }
    const query = page.waitForRequest(
      (request) =>
        request.url().includes('/report/manager-queue?') &&
        new URL(request.url()).searchParams.get('Date') === previous,
    );
    await date.press('Tab');
    await query;
    await expect(page).toHaveURL(new RegExp(`data=${previous}$`));
    // The queue day is the header's context line, in the long pt-BR form.
    await expect(page.locator('main header')).toContainText(
      new RegExp(`(?<!\\d)${formatLongDate(parseCalendarDate(previous)!)} ·`),
    );
    await date.fill('31/02/2026');
    await date.press('Tab');
    await expect(date).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL(new RegExp(`data=${previous}$`));
  });
  await test.step('api: date navigation does not create sessions or financial rows', async () => {
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(1);
  });
});

for (const decision of ['reject', 'reopen'] as const) {
  test(`[W16] lost ${decision} response is read back without resending the non-idempotent decision`, async ({
    page,
  }) => {
    const f = await operationalFixture(`W16-${decision}`);
    const session = await startSyntheticSession(f);
    await submitSyntheticCount(f, session.id);
    if (decision === 'reopen') await approveFixture(f, session.id);
    let failReads = false;
    const sends: Record<string, string>[] = [];
    await page.route(`**/bff/api/session/${session.id}/review`, (route) =>
      failReads ? route.abort() : route.continue(),
    );
    await page.route(`**/bff/api/session/${session.id}/${decision}`, async (route) => {
      sends.push(route.request().headers());
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      failReads = true;
      await route.abort('failed');
    });
    await productLogin(page, f, f.manager, `/gestao/conferencia/${session.id}`);
    await test.step('assert: lost reject and reopen responses block automatic or competing sends', async () => {
      await page
        .getByRole('button', {
          name: decision === 'reject' ? 'Rejeitar' : 'Reabrir fechamento aprovado',
          exact: true,
        })
        .click();
      if (decision === 'reject')
        await page
          .getByLabel('Motivo', { exact: true })
          .fill('Rejeição explícita sintética com resposta perdida');
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Confirmar decisão', exact: true }).click();
      await expect(dialog.getByText('Resultado não confirmado', { exact: true })).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: 'Confirmar decisão', exact: true }),
      ).toBeDisabled();
      await expect(
        dialog.getByRole('button', { name: 'Verificar e tentar novamente', exact: true }),
      ).toHaveCount(0);
      expect(sends).toHaveLength(1);
      expect(sends[0]!['if-match']).toBeUndefined();
      expect(sends[0]!['idempotency-key']).toBeUndefined();
      failReads = false;
      await page.reload();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect
        .poll(
          async () =>
            (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data
              .status,
        )
        .toBe(decision === 'reject' ? 'Rejected' : 'Draft');
      expect(sends).toHaveLength(1);
    });
    await test.step('api: one original attempt remains after the single non-idempotent decision', async () => {
      expect(
        (await getSessionSessionIdHistory(session.id, { client: f.verifier.client })).data
          .countAttempts,
      ).toHaveLength(1);
      expect(
        (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data
          .rejectionReason,
      ).toBe(decision === 'reject' ? 'Rejeição explícita sintética com resposta perdida' : null);
    });
  });
}
