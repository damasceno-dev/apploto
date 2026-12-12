import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  getClientClientIdFiadoStatement,
  getReceivableTransactionId,
  getReportCashVariance,
  getReportDailyLedger,
  getReportFiadoAging,
  getReportFiadoBalance,
  getReportFinancialResult,
  getReportHourBank,
  getReportEmployeeStatementPrint,
  getPeopleHourBankEntry,
  postPeopleHourBankEntry,
  getPeopleSpecialDrawAllocation,
  getSessionSessionIdReview,
  putSessionSessionIdItems,
  getReportEmployeeStatement,
  postPeopleCommissionSource,
  getBankReceiptReceiptId,
  getBankStatementId,
  postBankMovement,
  postBankStatementConfirm,
  postBankStatementImport,
  postBankStatementPropose,
  postTransactionType,
  getReportPersonalDifferences,
  getSessionOpeningDiscrepancyDiscrepancyIdResponsibility,
  getSessionOpeningProposal,
  postSessionOpeningCount,
  postSessionOpeningDiscrepancyDiscrepancyIdAttribution,
  postSessionStart,
  putSetting,
  getPeoplePayItem,
  getReportManagementOverview,
  putTransactionTypeTransactionTypeId,
  getReportUpcomingSettlements,
  getReportMonthlyReconciliationYearMonth,
  getReportMonthlyFinancialYearMonth,
  getSetting,
  postSettingLockMonth,
  postSessionSessionIdReopen,
  getReportChequesOpenAging,
  getTransaction,
  isApiError,
  postChequeDeposit,
  postSessionSessionIdReject,
  postTransaction,
} from '@loto/api';
import { addDays, parseCalendarDate } from '@loto/core';
import { toIfMatch } from '@loto/api';
import {
  finishSyntheticSession,
  operationalFixture,
  productLogin,
  startSyntheticSession,
  submitSyntheticCount,
  type OperationalFixture,
} from './operational-fixtures';
import {
  approveFixture,
  branchClock,
  changeRole,
  keyboardPress,
  keyboardReach,
  renewThroughBrowser,
} from './operational-proof-helpers';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  bindStatement,
  cardReceipt,
  importThroughPage,
  lockThrough,
  noReadsOf,
  ofx,
  uploadStatement,
} from './reports-helpers';

/** Locks up to the given month through the real API, locking each earlier month the server names first. */
const plus = (date: string, days: number) => addDays(parseCalendarDate(date)!, days) as string;
async function cash(f: OperationalFixture, value: number, extra: Record<string, unknown> = {}) {
  return (
    await postTransaction(
      {
        date: f.today,
        value,
        accountId: f.cashboxes[0]!.id,
        transactionTypeId: f.cashType.id,
        ...extra,
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    )
  ).data;
}

const reportRoutes = (year: number, month: number) =>
  [
    ['/relatorios/dashboard', 'Dashboard'],
    ['/relatorios/movimento', 'Movimento da conta'],
    ['/relatorios/saldo-fiado', 'Saldo fiado'],
    ['/relatorios/fiado-por-idade', 'Fiado por idade'],
    ['/relatorios/cheques', 'Cheques em aberto'],
    ['/relatorios/a-receber', 'A receber'],
    ['/relatorios/diferencas', 'Diferenças de caixa'],
    [`/relatorios/fechamento-mensal/${year}/${month}`, 'Fechamento mensal'],
    [`/relatorios/financeiro-mensal/${year}/${month}`, 'Relatório financeiro mensal'],
    ['/relatorios/resultado-por-classe', 'Resultado por classe'],
    ['/relatorios/diferencas-por-pessoa', 'Diferenças por pessoa'],
    ['/relatorios/funcionarios', 'Demonstrativo de funcionários'],
    ['/gestao/conferencia-extrato', 'Conferência do extrato bancário'],
    ['/gestao/sorteios-especiais', 'Sorteios especiais'],
  ] as const;

test('[B01] report entries, deep links and role boundaries before any read', async ({ page }) => {
  const f = await operationalFixture('B01');
  const year = Number(f.today.slice(0, 4));
  const month = Number(f.today.slice(5, 7));
  await test.step('assert: every report entry and deep link renders for an unlinked Manager', async () => {
    await productLogin(page, f, f.manager, '/gestao/fila');
    for (const [route, title] of reportRoutes(year, month)) {
      await page.goto(`${f.base}${route}`);
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(
        page.getByText('Esta função estará disponível em uma próxima etapa.'),
      ).toHaveCount(0);
      await expect(page.getByText('Seu perfil não permite acessar esta página.')).toHaveCount(0);
      await expect(page.getByText(/Não foi possível/)).toHaveCount(0);
    }
    await page.goto(
      `${f.base}/relatorios/funcionarios/${f.operator.operatorId}?ano=${year}&mes=${month}`,
    );
    await expect(page.getByTestId('employee-name')).toBeVisible();
    await page.goto(
      `${f.base}/relatorios/funcionarios/${f.operator.operatorId}/banco-de-horas?ano=${year}&mes=${month}`,
    );
    await expect(page.getByTestId('closing-balance')).toBeVisible();
  });
  await test.step('assert: Admin reads the Dashboard', async () => {
    await changeRole(f, f.manager, 'Admin');
    await productLogin(page, f, f.manager, '/relatorios/dashboard');
    await expect(page.getByTestId('overview-clock')).toBeVisible();
    await changeRole(f, f.manager, 'Manager');
  });
  await test.step('assert: Member is refused before any report read', async () => {
    await productLogin(page, f, f.operator, '/turno/hoje');
    for (const [route] of reportRoutes(year, month)) {
      await noReadsOf(page, '/bff/api/report/', async () => {
        await page.goto(`${f.base}${route}`);
        await expect(
          page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
        ).toBeVisible();
      });
    }
  });
  await test.step('assert: another branch employee is not readable here', async () => {
    const other = await operationalFixture('B01-other');
    await productLogin(page, f, f.manager, '/relatorios/funcionarios');
    await page.goto(`${f.base}/relatorios/funcionarios/${other.operator.operatorId}`);
    await expect(page.getByTestId('employee-name')).toHaveCount(0);
    await expect(page.getByText(other.operator.credentials.email)).toHaveCount(0);
  });
  await test.step('assert: a role change with an open report stops management reads', async () => {
    await page.goto(`${f.base}/relatorios/fechamento-mensal/${year}/${month}`);
    await expect(page.getByTestId('readiness')).toBeVisible();
    await changeRole(f, f.manager, 'Member');
    await page.reload();
    await expect(
      page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
    ).toBeVisible();
    await changeRole(f, f.manager, 'Manager');
  });
  await test.step('api: the API refuses a Member report read and nothing was written', async () => {
    const refused = await getReportManagementOverview(undefined, {
      client: f.operator.client,
    }).catch((error: unknown) => error);
    expect(isApiError(refused) && refused.status).toBe(403);
    expect((await getTransaction({}, { client: f.verifier.client })).data.totalCount).toBe(0);
  });
});

test('[B02] daily ledger pages keep full totals and return to the same row', async ({ page }) => {
  const f = await operationalFixture('B02');
  await startSyntheticSession(f);
  for (let index = 1; index <= 30; index++) await cash(f, index);
  const account = f.cashboxes[0]!.id;
  const api = (
    await getReportDailyLedger(
      { AccountId: account, DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 25 },
      { client: f.verifier.client },
    )
  ).data;
  await productLogin(
    page,
    f,
    f.manager,
    `/relatorios/movimento?conta=${account}&de=${f.today}&ate=${f.today}&tamanho=25`,
  );
  let totalIn = '';
  await test.step('assert: two pages with the same full-period totals', async () => {
    await expect(
      page.locator('nav[aria-label^="Paginação"] p').getByText('1–25 de 30', { exact: true }),
    ).toBeVisible();
    totalIn = (await page.getByTestId('total-in').locator('dd').first().innerText()).trim();
    expect(totalIn).toContain('465,00');
    await page.getByRole('button', { name: 'Próxima página' }).click();
    await expect(
      page.locator('nav[aria-label^="Paginação"] p').getByText('26–30 de 30', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Atualizando…')).toHaveCount(0);
    await expect(page.getByRole('link', { name: /^Abrir transação / })).toHaveCount(5);
    await expect(page.getByTestId('total-in').locator('dd').first()).toHaveText(totalIn);
    await expect(page).toHaveURL(/pagina=2/);
  });
  await test.step('assert: transaction audit returns to the same row, page and filter', async () => {
    const link = page.getByRole('link', { name: /^Abrir transação / }).first();
    const target = (await link.getAttribute('href'))!;
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${target.split('/').at(-1)}$`));
    await page.goBack();
    await expect(page).toHaveURL(/pagina=2/);
    await expect(page).toHaveURL(new RegExp(`conta=${account}`));
    await expect(
      page.locator('nav[aria-label^="Paginação"] p').getByText('26–30 de 30', { exact: true }),
    ).toBeVisible();
    await expect(page.locator(`a[href="${target}"]`)).toBeVisible();
  });
  await test.step('api: report totals equal the persisted active rows', async () => {
    const rows = (
      await getTransaction(
        { AccountId: account, Status: 'Active', PageSize: 100 },
        { client: f.verifier.client },
      )
    ).data;
    expect(rows.totalCount).toBe(30);
    expect(api.totalIn).toBe(465);
    expect(api.totalCount).toBe(30);
  });
});

test('[B03] fiado balance and aging follow real sales and explicit repayments', async ({
  page,
}) => {
  const f = await operationalFixture('B03');
  await startSyntheticSession(f);
  for (const value of [30, 20])
    await postTransaction(
      {
        date: f.today,
        value,
        accountId: f.cashboxes[0]!.tabAccountId!,
        transactionTypeId: f.fiadoType.id,
        clientId: f.customer.id,
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    );
  await productLogin(page, f, f.operator, `/clientes/${f.customer.id}/receber`);
  await test.step('assert: cash and PIX repayments through the real statement flow', async () => {
    for (const [kind, amount] of [
      ['CountedCash', '25,00'],
      ['NonCash', '5,00'],
    ] as const) {
      await page.goto(`${f.base}/clientes/${f.customer.id}/receber`);
      await page
        .getByLabel('Conta de fiado', { exact: true })
        .selectOption(f.cashboxes[0]!.tabAccountId!);
      await page
        .getByLabel('Como o cliente pagou?', { exact: true })
        .selectOption(f.types.find((row) => row.fiadoPaymentKind === kind)!.id);
      await page.getByLabel('Valor', { exact: true }).fill(amount);
      await page.getByRole('button', { name: 'Confirmar recebimento', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
    }
  });
  await productLogin(page, f, f.manager, '/relatorios/saldo-fiado');
  await test.step('assert: balance after FIFO partial payment', async () => {
    await expect(page.getByTestId('total-debt').locator('dd').first()).toContainText('20,00');
    await expect(page.getByRole('row', { name: new RegExp(`Cliente B03`) })).toContainText('20,00');
  });
  await test.step('assert: aging keeps the remaining partially paid sale', async () => {
    await page.goto(`${f.base}/relatorios/fiado-por-idade`);
    await expect(page.getByTestId('aging-total').locator('dd').first()).toContainText('20,00');
  });
  await test.step('api: legs and no principal revenue', async () => {
    const statement = (
      await getClientClientIdFiadoStatement(f.customer.id, undefined, { client: f.verifier.client })
    ).data;
    expect(statement.outstandingTotal).toBe(20);
    const balance = (await getReportFiadoBalance({}, { client: f.verifier.client })).data;
    expect(balance.totalDebt).toBe(20);
    const aging = (
      await getReportFiadoAging({ Page: 1, PageSize: 50 }, { client: f.verifier.client })
    ).data;
    expect(aging.outstandingTotal).toBe(20);
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows.filter((row) => row.generationKind === 'FiadoCashRepayment')).toHaveLength(1);
  });
});

test('[B04] open cheques by both cutoffs with deposit evidence', async ({ page }) => {
  const day0 = (await operationalFixture('B04-clock')).today;
  try {
    const f = await operationalFixture('B04');
    await startSyntheticSession(f);
    const cheque = (
      await postTransaction(
        {
          date: f.today,
          value: 40,
          dueDate: plus(f.today, 1),
          accountId: f.cashboxes[0]!.id,
          transactionTypeId: f.chequeType.id,
          clientId: f.customer.id,
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.operator.client },
      )
    ).data;
    await branchClock(plus(day0, 2));
    const receivable = (
      await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client })
    ).data;
    await postChequeDeposit(
      {
        bankAccountId: f.bank.id,
        occurredOn: plus(day0, 1),
        postedOn: plus(day0, 2),
        items: [{ transactionId: cheque.id, expectedVersion: receivable.version }],
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    );
    await productLogin(
      page,
      f,
      f.manager,
      `/relatorios/cheques?posicao=${plus(day0, 1)}&base=Posted`,
    );
    await test.step('assert: posted cutoff still shows the cheque open', async () => {
      await expect(page.getByTestId('cheque-total').locator('dd').first()).toContainText('40,00');
      await expect(page.getByText(/Cheque avulso/)).toBeVisible();
    });
    await test.step('assert: occurred cutoff shows it deposited', async () => {
      await page.goto(`${f.base}/relatorios/cheques?posicao=${plus(day0, 1)}&base=Occurred`);
      await expect(page.getByTestId('cheque-total').locator('dd').first()).toContainText('0,00');
    });
    await test.step('api: one deposit event and no duplicate debt or credit', async () => {
      const after = (
        await getReceivableTransactionId(cheque.id, undefined, { client: f.verifier.client })
      ).data;
      expect(after.depositAttempts).toBe(1);
      expect(after.chequeState).toBe('Deposited');
      const posted = (
        await getReportChequesOpenAging(
          { AsOfDate: plus(day0, 1), CutoffBasis: 'Posted', Page: 1, PageSize: 50 },
          { client: f.verifier.client },
        )
      ).data;
      const occurred = (
        await getReportChequesOpenAging(
          { AsOfDate: plus(day0, 1), CutoffBasis: 'Occurred', Page: 1, PageSize: 50 },
          { client: f.verifier.client },
        )
      ).data;
      expect(posted.outstandingTotal).toBe(40);
      expect(occurred.outstandingTotal).toBe(0);
      expect(
        (
          await getClientClientIdFiadoStatement(f.customer.id, undefined, {
            client: f.verifier.client,
          })
        ).data.outstandingTotal,
      ).toBe(0);
    });
  } finally {
    await branchClock(null);
  }
});

test('[B05] official cash variance attempts and resolver return', async ({ page }) => {
  const f = await operationalFixture('B05', 3);
  const sessions: string[] = [];
  for (const [index, counted, sale] of [
    [0, 5, 0],
    [1, 0, 2],
    [2, 0.5, 0],
  ] as const) {
    const session = await startSyntheticSession(f, f.operator, index);
    if (sale)
      await postTransaction(
        {
          date: f.today,
          value: sale,
          accountId: f.cashboxes[index]!.id,
          transactionTypeId: f.cashType.id,
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.operator.client },
      );
    await submitSyntheticCount(f, session.id, f.operator, counted);
    sessions.push(session.id);
  }
  await approveFixture(f, sessions[0]!);
  await postSessionSessionIdReject(
    sessions[1]!,
    { rejectionReason: 'Recontar a gaveta' },
    { client: f.manager.client },
  );
  await productLogin(page, f, f.manager, `/relatorios/diferencas?de=${f.today}&ate=${f.today}`);
  await test.step('assert: submitted, approved and rejected official attempts with a decimal mean', async () => {
    await expect(page.getByTestId('variance-counts')).toContainText('1 / 1 / 1');
    const api = (
      await getReportCashVariance(
        { DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(api.submittedCount + api.approvedCount + api.rejectedCount).toBe(3);
  });
  await test.step('assert: the mean keeps every digit of the server decimal', async () => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (candidate) =>
          candidate.url().includes('/report/cash-variance') &&
          candidate.request().method() === 'GET' &&
          candidate.ok(),
      ),
      page.reload(),
    ]);
    // The authoritative literal as the server wrote it, before any JSON → number conversion.
    const literal = /"meanVariance":\s*(-?\d+(?:\.\d+)?)/.exec(await response.text())![1]!;
    expect(literal.replace(/[-.]/g, '').replace(/^0+/, '').length).toBeGreaterThan(17);
    const [whole, fraction] = literal.replace('-', '').split('.');
    const expected = `${literal.startsWith('-') ? '−' : '+'}R$\u00a0${whole},${fraction}`;
    await expect(page.getByTestId('variance-mean').locator('dd').first()).toHaveText(expected);
  });
  await test.step('assert: submitted row resolves through Conferir and returns to the report', async () => {
    await page.getByRole('link', { name: /^Conferir fechamento/ }).click();
    await expect(page).toHaveURL(new RegExp(`/gestao/conferencia/${sessions[2]}`));
    await approveFixture(f, sessions[2]!);
    await page.goBack();
    await expect(page).toHaveURL(/\/relatorios\/diferencas/);
    await page.reload();
    await expect(page.getByTestId('variance-counts')).toContainText('0 / 2 / 1');
  });
  await test.step('api: statuses persisted and one official attempt per close', async () => {
    const api = (
      await getReportCashVariance(
        { DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(api.submittedCount).toBe(0);
    expect(api.approvedCount).toBe(2);
    expect(api.rejectedCount).toBe(1);
  });
});

/** One submitted (not yet approved) close with cash on the real branch day; the clock then moves to the next month. */
async function elapsedMonthWithSubmittedClose(name: string) {
  const f = await operationalFixture(name);
  const session = await startSyntheticSession(f);
  await cash(f, 10);
  await submitSyntheticCount(f, session.id, f.operator, 10);
  const year = Number(f.today.slice(0, 4));
  const month = Number(f.today.slice(5, 7));
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  const lastDay = plus(`${next.year}-${String(next.month).padStart(2, '0')}-01`, -1);
  await branchClock(`${next.year}-${String(next.month).padStart(2, '0')}-05`);
  return { f, session, year, month, lastDay };
}

test('[B06] month blockers resolve and return, then an explicit lock refuses later writes', async ({
  page,
}) => {
  try {
    const { f, session, year, month, lastDay } = await elapsedMonthWithSubmittedClose('B06');
    const route = `/relatorios/fechamento-mensal/${year}/${month}`;
    await productLogin(page, f, f.manager, route);
    await test.step('assert: blocker resolver opens the exact close and returns to the same month', async () => {
      await expect(page.getByTestId('readiness')).toContainText('bloqueios');
      const blocker = page.locator('[data-blocker="UnapprovedClose"]');
      await expect(blocker).toHaveCount(1);
      await blocker.getByRole('link', { name: /^Conferir fechamento/ }).click();
      await expect(page).toHaveURL(new RegExp(`/gestao/conferencia/${session.id}$`));
      await approveFixture(f, session.id);
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${route}$`));
      await page
        .getByRole('button', { name: 'Atualizar' })
        .first()
        .click()
        .catch(() => undefined);
      await page.reload();
      await expect(page.getByTestId('readiness')).toContainText('Pronto para bloquear');
    });
    await test.step('assert: explicit lock confirmation', async () => {
      await page.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('não podem mais ser alterados');
      await dialog.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      await expect(page.getByText('Mês bloqueado', { exact: true })).toBeVisible();
      await expect(page.getByTestId('readiness')).toContainText('Este mês está bloqueado');
    });
    await test.step('api: lock date persisted and a later write into the locked month is refused', async () => {
      expect((await getSetting({ client: f.verifier.client })).data.lockDate.slice(0, 10)).toBe(
        lastDay,
      );
      const refused = await postTransaction(
        {
          date: lastDay,
          value: 3,
          accountId: f.cashboxes[0]!.id,
          transactionTypeId: f.cashType.id,
          saveAsDraft: true,
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.verifier.client },
      ).catch((error: unknown) => error);
      expect(isApiError(refused)).toBe(true);
      expect(
        (await getReportMonthlyReconciliationYearMonth(year, month, { client: f.verifier.client }))
          .data.isMonthLocked,
      ).toBe(true);
    });
  } finally {
    await branchClock(null);
  }
});

test('[B07] current month refusal, late blocker and unknown lock response', async ({ page }) => {
  try {
    const { f, session, year, month, lastDay } = await elapsedMonthWithSubmittedClose('B07');
    await approveFixture(f, session.id);
    const current = lastDay < '2100' ? plus(lastDay, 5) : lastDay;
    await productLogin(
      page,
      f,
      f.manager,
      `/relatorios/fechamento-mensal/${current.slice(0, 4)}/${Number(current.slice(5, 7))}`,
    );
    await test.step('assert: current month cannot be locked and the API refuses it', async () => {
      await expect(page.getByTestId('readiness')).toContainText(
        'O mês atual não pode ser bloqueado.',
      );
      await expect(page.getByRole('button', { name: 'Bloquear mês', exact: true })).toHaveCount(0);
      const setting = (await getSetting({ client: f.verifier.client })).data;
      const refused = await postSettingLockMonth(
        { year: Number(current.slice(0, 4)), month: Number(current.slice(5, 7)) },
        { 'If-Match': toIfMatch(setting.version) },
        { client: f.verifier.client },
      ).catch((error: unknown) => error);
      expect(isApiError(refused)).toBe(true);
    });
    await test.step('assert: a blocker created after readiness refuses the lock without auto-retry', async () => {
      await page.goto(`${f.base}/relatorios/fechamento-mensal/${year}/${month}`);
      await expect(page.getByTestId('readiness')).toContainText('Pronto para bloquear');
      await page.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await postSessionSessionIdReopen(session.id, { client: f.verifier.client });
      let dispatches = 0;
      page.on('request', (request) => {
        if (request.url().includes('/setting/lock-month')) dispatches++;
      });
      await dialog.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      await expect(page.getByText('A ação não foi confirmada.')).toBeVisible();
      await expect.poll(() => dispatches).toBe(1);
      await page.waitForTimeout(500);
      expect(dispatches).toBe(1);
      expect(
        (await getSetting({ client: f.verifier.client })).data.lockDate.slice(0, 10) < lastDay,
      ).toBe(true);
    });
    await test.step('assert: unknown lock response is reconciled from the setting, never resent', async () => {
      await submitSyntheticCount(f, session.id, f.owner, 10);
      await approveFixture(f, session.id);
      await page.goto(`${f.base}/relatorios/fechamento-mensal/${year}/${month}`);
      await expect(page.getByTestId('readiness')).toContainText('Pronto para bloquear');
      let sent = 0;
      await page.route('**/bff/api/setting/lock-month', async (route) => {
        sent++;
        await route.fetch();
        await route.abort('connectionreset');
      });
      await page.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Bloquear mês', exact: true })
        .click();
      await expect(page.getByText('Resultado não confirmado')).toBeVisible();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Verificar bloqueio' }).click();
      await expect(
        page.getByText('O bloqueio foi confirmado pela leitura atual das configurações.'),
      ).toBeVisible();
      expect(sent).toBe(1);
    });
    await test.step('api: exactly one lock applied', async () => {
      expect((await getSetting({ client: f.verifier.client })).data.lockDate.slice(0, 10)).toBe(
        lastDay,
      );
    });
  } finally {
    await branchClock(null);
  }
});

test('[B08] Dashboard sections, refresh failure and period reports', async ({ page }) => {
  const f = await operationalFixture('B08');
  const session = await startSyntheticSession(f);
  await cash(f, 12);
  const due = plus(f.today, 3);
  await postTransaction(
    {
      date: f.today,
      value: 25,
      dueDate: due,
      accountId: f.cashboxes[0]!.id,
      transactionTypeId: f.chequeType.id,
      clientId: f.customer.id,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.operator.client },
  );
  await submitSyntheticCount(f, session.id, f.operator, 12.5);
  await productLogin(page, f, f.manager, '/');
  await test.step('assert: the queue remains the management home', async () => {
    await expect(page).toHaveURL(/\/gestao\/fila/);
  });
  await test.step('assert: every Dashboard section renders with a source link', async () => {
    await page.goto(`${f.base}/relatorios/dashboard`);
    for (const id of [
      'queue',
      'recent',
      'variance',
      'reconciliation',
      'fiado',
      'cheques',
      'upcoming',
      'accounts',
      'operators',
      'hours',
      'financial',
    ])
      await expect(page.locator(`[data-section="${id}"]`)).toBeVisible();
    await page.locator('[data-section="cheques"] a[href*="/relatorios/cheques?posicao="]').click();
    await expect(page).toHaveURL(/\/relatorios\/cheques\?posicao=/);
    await page.goBack();
    await expect(page.getByTestId('overview-clock')).toBeVisible();
  });
  await test.step('assert: a failed refresh keeps the previous Dashboard marked stale', async () => {
    await page.route('**/bff/api/report/management-overview**', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: '{"title":"indisponível"}',
      }),
    );
    await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
    await expect(
      page.getByText('Dados anteriores — desatualizados. A atualização falhou.'),
    ).toBeVisible();
    await expect(page.getByTestId('overview-clock')).toBeVisible();
    await page.unroute('**/bff/api/report/management-overview**');
  });
  await test.step('assert: upcoming window lists the cheque with its due date and freshness', async () => {
    await page.goto(`${f.base}/relatorios/a-receber?de=${f.today}&ate=${plus(f.today, 13)}`);
    await expect(page.locator('main header')).toContainText('posição em');
    await expect(page.getByTestId('report-scope')).toContainText('padrão — próximos 14 dias');
    await expect(page.getByTestId('upcoming-total').locator('dd').first()).toContainText('25,00');
  });
  await test.step('assert: monthly financial report shows the official variance and terminal days', async () => {
    const year = Number(f.today.slice(0, 4));
    const month = Number(f.today.slice(5, 7));
    await page.goto(`${f.base}/relatorios/financeiro-mensal/${year}/${month}`);
    await expect(page.getByTestId('report-scope')).toBeVisible();
    const monthly = (
      await getReportMonthlyFinancialYearMonth(year, month, { client: f.verifier.client })
    ).data;
    const shown = Math.abs(monthly.officialVarianceTotal).toFixed(2).replace('.', ',');
    expect(monthly.officialCloseCount).toBe(1);
    await expect(page.getByTestId('official-variance').locator('dd').first()).toContainText(shown);
    await expect(page.getByRole('heading', { name: 'Por terminal e dia' })).toBeVisible();
  });
  await test.step('api: report reads match persisted sources', async () => {
    const overview = (await getReportManagementOverview(undefined, { client: f.verifier.client }))
      .data;
    expect(overview.upcomingSettlements.totalCount).toBeGreaterThanOrEqual(1);
    const upcoming = (
      await getReportUpcomingSettlements(
        { DueDateFrom: f.today, DueDateTo: plus(f.today, 13), Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(upcoming.items.some((row) => row.dueDate.slice(0, 10) === due)).toBe(true);
  });
});

test('[B09] financial result classes, pending signals and late recognition', async ({ page }) => {
  try {
    const f = await operationalFixture('B09');
    const session = await startSyntheticSession(f);
    const year = Number(f.today.slice(0, 4));
    const month = Number(f.today.slice(5, 7));
    await cash(f, 10);
    for (const value of [4, 3])
      await postTransaction(
        {
          date: f.today,
          value,
          accountId: f.cashboxes[0]!.id,
          transactionTypeId: f.expenseType.id,
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.operator.client },
      );
    await putTransactionTypeTransactionTypeId(
      f.expenseType.id,
      { name: f.expenseType.name, financialClass: 'ShopFeesAndIncome' },
      { client: f.verifier.client },
    );
    await cardReceipt(f, 50, 'b09-unknown', { fee: null });
    const route = `/relatorios/resultado-por-classe?ano=${year}&mes=${month}`;
    await productLogin(page, f, f.manager, route);
    await test.step('assert: pending classification and unknown fee are flagged, never summed', async () => {
      await expect(page.getByTestId('completeness')).toContainText(
        'incompleta — há lançamentos sem classe financeira',
      );
      await expect(page.getByTestId('completeness')).toContainText(
        'incompletas — há taxa ainda desconhecida',
      );
      await expect(page.getByText('Valor ainda desconhecido').first()).toBeVisible();
    });
    await test.step('assert: posted rows keep their frozen class after the type is reclassified', async () => {
      await page.getByLabel('Classe', { exact: true }).selectOption('ShopFeesAndIncome');
      await expect(page.getByText('Nenhum lançamento neste filtro')).toBeVisible();
      await page.getByLabel('Classe', { exact: true }).selectOption('OperatingExpenseAndLoss');
      await expect(page.getByRole('row', { name: /−R\$\s4,00/ })).toBeVisible();
      await expect(page.getByRole('row', { name: /−R\$\s3,00/ })).toBeVisible();
    });
    await test.step('assert: paging keeps the same full-period result', async () => {
      await page.goto(`${f.base}${route}&tamanho=2`);
      await expect(
        page.locator('nav[aria-label^="Paginação"] p').getByText(/^1–2 de \d+$/),
      ).toBeVisible();
      const known = await page.getByTestId('known-own-result').locator('dd').first().innerText();
      await page.getByRole('button', { name: 'Próxima página' }).click();
      await expect(page).toHaveURL(/pagina=2/);
      await expect(page.getByTestId('known-own-result').locator('dd').first()).toHaveText(known);
    });
    const api = (
      await getReportFinancialResult(
        { Year: year, Month: month, Page: 1, PageSize: 100 },
        { client: f.verifier.client },
      )
    ).data;
    await test.step('api: classes, conflicts, unknown fee and known result', async () => {
      expect(api.classificationComplete).toBe(false);
      expect(api.feeAmountsComplete).toBe(false);
      const expenses = api.entries.filter(
        (row) => row.transactionId && row.financialClass === 'OperatingExpenseAndLoss',
      );
      expect(expenses).toHaveLength(2);
      expect(api.entries.some((row) => row.financialClass === 'ShopFeesAndIncome')).toBe(false);
      expect(
        api.entries.some(
          (row) => row.sourceKind === 'CardSettlementBatchFee' && row.signedAmount == null,
        ),
      ).toBe(true);
      expect(api.knownOwnResult).toBe(-7);
    });
    await test.step('assert: a fee recognized after the source month is locked lands in the open posting month', async () => {
      const claim = (
        await postTransaction(
          {
            date: f.today,
            value: 80,
            accountId: f.cashboxes[0]!.id,
            transactionTypeId: f.cardType.id,
          },
          { 'Idempotency-Key': randomUUID() },
          { client: f.operator.client },
        )
      ).data;
      await submitSyntheticCount(f, session.id, f.operator, 10);
      await approveFixture(f, session.id);
      const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
      const nextDay = `${next.year}-${String(next.month).padStart(2, '0')}-03`;
      await branchClock(nextDay);
      const setting = (await getSetting({ client: f.verifier.client })).data;
      await postSettingLockMonth(
        { year, month },
        { 'If-Match': toIfMatch(setting.version) },
        { client: f.verifier.client },
      );
      await cardReceipt(f, 80, 'b09-late', { fee: 1.5, on: nextDay, claimId: claim.id });
      await page.goto(
        `${f.base}/relatorios/resultado-por-classe?ano=${next.year}&mes=${next.month}`,
      );
      const shown = `${nextDay.slice(8, 10)}/${nextDay.slice(5, 7)}/${nextDay.slice(0, 4)}`;
      await expect(
        page
          .getByRole('table', { name: 'Lançamentos do resultado' })
          .getByRole('row', { name: /1,50/ }),
      ).toContainText(shown);
      const late = (
        await getReportFinancialResult(
          { Year: next.year, Month: next.month, Page: 1, PageSize: 100 },
          { client: f.verifier.client },
        )
      ).data;
      const fee = late.entries.find(
        (row) => row.sourceKind === 'CardSettlementBatchFee' && row.signedAmount != null,
      );
      expect(fee?.signedAmount).toBe(-1.5);
      expect(fee?.postedOn.slice(0, 10)).toBe(nextDay);
      const locked = (
        await getReportFinancialResult(
          { Year: year, Month: month, Page: 1, PageSize: 100 },
          { client: f.verifier.client },
        )
      ).data;
      expect(locked.knownOwnResult).toBe(api.knownOwnResult);
      const principal = late.entries.filter(
        (row) => row.sourceKind === 'ProviderPrincipalSettlement',
      );
      expect(principal).toHaveLength(1);
      expect(principal[0]!.financialClass).toBe('InternalTransfer');
      expect(late.knownOwnResult).toBe(-1.5);
    });
  } finally {
    await branchClock(null);
  }
});

test('[B10] personal differences follow attribution, threshold and late adjustment only', async ({
  page,
}) => {
  const anchor = await operationalFixture('B10-anchor');
  const today = anchor.today;
  const last = plus(today.slice(0, 7) + '-01', -1);
  const old = last.slice(0, 7) + '-15';
  const year = Number(last.slice(0, 4));
  const month = Number(last.slice(5, 7));
  try {
    await branchClock(old);
    const f = await operationalFixture('B10');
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
            reason: 'Contagem sintética de 9,00 contra proposta de 10,00',
          },
        },
        { 'Idempotency-Key': randomUUID() },
        { client: f.operator.client },
      )
    ).data;
    const discrepancy = started.openingDiscrepancy!.id;
    await submitSyntheticCount(f, started.session.id, f.operator, 7);
    await branchClock(old, '12:01');
    await finishSyntheticSession(f, started.session.id);
    await approveFixture(f, started.session.id);
    const transactionsBefore = (
      await getTransaction({ PageSize: 100 }, { client: f.verifier.client })
    ).data.totalCount;
    const route = `/relatorios/diferencas-por-pessoa?ano=${year}&mes=${month}`;
    await productLogin(page, f, f.manager, route);
    await test.step('assert: unattributed opening and unconfigured threshold', async () => {
      await expect(page.getByTestId('threshold')).toHaveText('Alerta não configurado.');
      await expect(page.getByText('1 diferença(s) sem pessoa responsável definida.')).toBeVisible();
      await expect(
        page.getByText('Informativo. Não há desconto automático em folha.'),
      ).toBeVisible();
    });
    await test.step('assert: configured threshold flags the gross shortage', async () => {
      const setting = (await getSetting({ client: f.verifier.client })).data;
      await putSetting(
        { personalShortageThreshold: 1 },
        { 'If-Match': toIfMatch(setting.version) },
        { client: f.verifier.client },
      );
      await page.reload();
      await expect(page.getByTestId('threshold')).toContainText('1,00');
      await expect(
        page.getByRole('table', { name: 'Diferenças por pessoa' }).getByText('Acima do alerta'),
      ).toBeVisible();
    });
    await test.step('assert: current attribution moves the opening to the incoming person', async () => {
      const context = (
        await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
          discrepancy,
          { AfterSequence: 0, PageSize: 200 },
          { client: f.owner.client },
        )
      ).data;
      await postSessionOpeningDiscrepancyDiscrepancyIdAttribution(
        discrepancy,
        {
          discrepancyRevision: context.discrepancy.currentRevision,
          target: 'Incoming',
          reason: 'Atribuição atual sintética',
        },
        { 'If-Match': toIfMatch(context.discrepancy.version) },
        { client: f.owner.client },
      );
      await page.reload();
      await expect(page.getByText(/sem pessoa responsável definida/)).toHaveCount(0);
    });
    const before = (
      await getReportPersonalDifferences(
        { Year: year, Month: month, Page: 1, PageSize: 100 },
        { client: f.verifier.client },
      )
    ).data;
    await branchClock(null);
    const lockSetting = (await getSetting({ client: f.verifier.client })).data;
    await postSettingLockMonth(
      { year, month },
      { 'If-Match': toIfMatch(lockSetting.version) },
      { client: f.verifier.client },
    );
    await test.step('assert: late adjustment from the report is posted in the open month', async () => {
      await page.goto(`${f.base}${route}`);
      await page.getByRole('button', { name: 'Responsabilidade da abertura' }).click();
      await expect(
        page.getByText(
          'A origem está bloqueada. Esta decisão será um ajuste registrado em período aberto.',
          { exact: true },
        ),
      ).toBeVisible();
      await page.getByLabel('A quem atribuir esta diferença?').selectOption('Neither');
      await page.getByLabel('Motivo da atribuição').fill('Revisão tardia sintética pelo relatório');
      await page.getByLabel('Lançado em (AAAA-MM-DD)').fill(today);
      await page
        .getByRole('button', { name: 'Registrar ajuste de responsabilidade', exact: true })
        .click();
      await expect
        .poll(
          async () =>
            (
              await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
                discrepancy,
                { AfterSequence: 0, PageSize: 200 },
                { client: f.verifier.client },
              )
            ).data.latestAdjustment?.sequence,
        )
        .toBe(1);
      await page.goto(
        `${f.base}/relatorios/diferencas-por-pessoa?ano=${today.slice(0, 4)}&mes=${Number(today.slice(5, 7))}`,
      );
      const offset = page
        .getByRole('table', { name: 'Origens das diferenças' })
        .getByRole('row', { name: /Compensação de atribuição anterior/ });
      await expect(offset).toContainText(
        `${today.slice(8, 10)}/${today.slice(5, 7)}/${today.slice(0, 4)}`,
      );
      await expect(offset).toContainText('−R$\u00a01,00');
    });
    await test.step('api: locked month history unchanged, adjustment in the open month, no finance or payroll effect', async () => {
      const after = (
        await getReportPersonalDifferences(
          { Year: year, Month: month, Page: 1, PageSize: 100 },
          { client: f.verifier.client },
        )
      ).data;
      // Recorded amounts of the locked month are unchanged; only the current-state alert follows the
      // late re-attribution (the opening shortage no longer counts toward the incoming person).
      const amounts = (rows: typeof before.people) =>
        rows.map((row) => [
          row.operatorId,
          row.shortage,
          row.overage,
          row.signedNet,
          row.thresholdShortageBasis,
          row.sourceCount,
        ]);
      expect(amounts(after.people)).toEqual(amounts(before.people));
      expect(before.people[0]!.currentThresholdAlert).toBe(true);
      expect(after.people[0]!.currentThresholdAlert).toBe(false);
      expect(after.automaticPayrollDeduction).toBe(false);
      const open = (
        await getReportPersonalDifferences(
          {
            Year: Number(today.slice(0, 4)),
            Month: Number(today.slice(5, 7)),
            Page: 1,
            PageSize: 100,
          },
          { client: f.verifier.client },
        )
      ).data;
      expect(
        open.entries.filter((row) => row.sourceKind.startsWith('OpeningDiscrepancyAdjustment'))
          .length,
      ).toBeGreaterThan(0);
      expect(
        open.entries.every((row) => row.postedOn.slice(0, 10) >= today.slice(0, 7) + '-01'),
      ).toBe(true);
      expect(
        (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
      ).toBe(transactionsBefore);
      expect((await getPeoplePayItem({ client: f.verifier.client })).data).toHaveLength(0);
    });
  } finally {
    await branchClock(null);
  }
});

const statementRoute = (f: OperationalFixture) => `/gestao/conferencia-extrato?conta=${f.bank.id}`;
async function receiptCount(f: OperationalFixture) {
  return (
    await getTransaction({ AccountId: f.bank.id, PageSize: 100 }, { client: f.verifier.client })
  ).data.totalCount;
}

test('[B11] statement binding, import, duplicate, encodings and refusals', async ({ page }) => {
  const f = await operationalFixture('B11');
  const acct = `SINT${f.branch.branchId.slice(0, 6)}`;
  await productLogin(page, f, f.manager, statementRoute(f));
  const movementsBefore = await receiptCount(f);
  const content = ofx('999', acct, f.today, f.today, [
    { date: f.today, amount: '12.34', fitId: 'B11-1', name: 'CREDITO SINTETICO' },
    { date: f.today, amount: '5.00', name: 'SEM FITID' },
  ]);
  let importId = '';
  await test.step('assert: explicit binding through the page', async () => {
    await page.getByLabel('Código do banco no arquivo (BANKID)').fill('999');
    await page.getByLabel('Conta no arquivo (ACCTID)').fill(acct);
    await page.getByRole('button', { name: 'Salvar identificação', exact: true }).click();
    await expect(page.getByTestId('binding')).toContainText(`Banco 999 · conta ${acct}`);
  });
  await test.step('assert: select, import and read the lines', async () => {
    importId = await importThroughPage(page, 'extrato-b11.ofx', content);
    await expect(page.getByTestId('statement-summary')).toHaveText(
      '2 linhas · 0 já conferidas · 1 sem identificador (FITID)',
    );
    await expect(page.getByText('Sem identificador — confira manualmente')).toBeVisible();
  });
  await test.step('assert: the same file again shows the existing import', async () => {
    await page.goto(`${f.base}${statementRoute(f)}`);
    const again = await importThroughPage(page, 'extrato-b11-copia.ofx', content);
    expect(again).toBe(importId);
    await expect(
      page.getByText('Este arquivo já tinha sido importado. Mostrando a importação existente.'),
    ).toBeVisible();
  });
  await test.step('assert: UTF-8 statement is accepted', async () => {
    await page.goto(`${f.base}${statementRoute(f)}`);
    const utf8 = ofx('999', acct, f.today, f.today, [
      { date: f.today, amount: '7.00', fitId: 'B11-U', name: 'PAGAMENTO AÇÃO' },
    ]).replace('CHARSET:1252', 'CHARSET:UTF-8');
    await importThroughPage(page, 'extrato-utf8.ofx', Buffer.from(utf8, 'utf8'));
    await expect(page.getByText('PAGAMENTO AÇÃO')).toBeVisible();
  });
  await test.step('assert: malformed file is refused by the server', async () => {
    await page.goto(`${f.base}${statementRoute(f)}`);
    await uploadStatement(page, 'quebrado.ofx', content.replace('<CURDEF>BRL', '<CURDEF>USD'));
    await page.getByRole('button', { name: 'Importar extrato', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: /.+/ }).first()).toBeVisible();
    expect(new URL(page.url()).searchParams.get('extrato')).toBeNull();
  });
  await test.step('assert: oversize file is refused before sending', async () => {
    let sent = 0;
    page.on('request', (request) => {
      if (request.url().includes('/bank-statement/import')) sent++;
    });
    await uploadStatement(page, 'grande.ofx', Buffer.alloc(2 * 1024 * 1024 + 1, 32));
    await expect(
      page.getByText('O arquivo tem mais de 2 MB. Exporte um período menor.'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Importar extrato', exact: true }),
    ).toBeDisabled();
    expect(sent).toBe(0);
  });
  await test.step('api: lines persisted, nothing matched and no movement created', async () => {
    const statement = (await getBankStatementId(importId, { client: f.verifier.client })).data;
    expect(statement.lines).toHaveLength(2);
    expect(statement.lines.filter((line) => line.ambiguousIdentity)).toHaveLength(1);
    expect(statement.lines.some((line) => line.matched)).toBe(false);
    expect(await receiptCount(f)).toBe(movementsBefore);
    const refused = await postBankStatementImport(
      {
        accountBindingId: statement.accountBindingId!,
        bankAccountId: f.bank.id,
        bankIdentity: '999',
        accountIdentity: 'OUTRA',
        contentBase64: Buffer.from(content, 'latin1').toString('base64'),
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    ).catch((error: unknown) => error);
    expect(isApiError(refused)).toBe(true);
  });
});

async function proposalSetup(name: string, amounts: number[]) {
  const f = await operationalFixture(name);
  await startSyntheticSession(f);
  const receipts = [];
  for (const [index, amount] of amounts.entries())
    receipts.push(await cardReceipt(f, amount, `${name}-${index}`));
  const binding = await bindStatement(f);
  return { f, receipts, binding };
}

test('[B12] candidate alternatives, explicit review and full match', async ({ page }) => {
  const { f, receipts, binding } = await proposalSetup('B12', [50, 50]);
  const before = (
    await getReportFinancialResult(
      {
        Year: Number(f.today.slice(0, 4)),
        Month: Number(f.today.slice(5, 7)),
        Page: 1,
        PageSize: 100,
      },
      { client: f.verifier.client },
    )
  ).data.knownOwnResult;
  const bankRows = await receiptCount(f);
  await productLogin(page, f, f.manager, statementRoute(f));
  const importId = await importThroughPage(
    page,
    'b12.ofx',
    ofx(binding.bankIdentity, binding.accountIdentity, f.today, f.today, [
      { date: f.today, amount: '50.00', fitId: 'B12-1' },
      { date: f.today, amount: '50.00' },
    ]),
  );
  const statement = (await getBankStatementId(importId, { client: f.verifier.client })).data;
  const fit = statement.lines.find((line) => !line.ambiguousIdentity)!;
  await test.step('assert: both receipts are offered as alternatives for the identified line', async () => {
    await page.getByRole('button', { name: 'Buscar correspondências', exact: true }).click();
    const row = page.getByTestId(`statement-line-${fit.id}`);
    await expect(row).toContainText('2 comprovante(s) compatível(is)');
    await expect(row.getByRole('radio')).toHaveCount(3);
    await expect(row.getByRole('radio', { name: 'Não conferir agora' })).toBeChecked();
  });
  await test.step('assert: no-FITID line cannot be confirmed', async () => {
    const ambiguous = page.getByTestId(
      `statement-line-${statement.lines.find((line) => line.ambiguousIdentity)!.id}`,
    );
    await expect(ambiguous).toContainText('Sem identificador — confira manualmente');
    await expect(ambiguous.getByRole('radio')).toHaveCount(0);
  });
  await test.step('assert: explicit review then confirm marks the receipt confirmed', async () => {
    const row = page.getByTestId(`statement-line-${fit.id}`);
    await row.getByRole('radio').nth(1).check();
    await page
      .getByLabel('Data do lançamento da conferência')
      .fill(f.today.split('-').reverse().join('/'));
    await page.getByRole('button', { name: 'Revisar 1 conferência(s)' }).click();
    await expect(page.getByText('Confirmar 1 conferência(s)?')).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar conferência', exact: true }).click();
    await expect(row).toContainText('Conferida');
    await expect(page.getByTestId('statement-summary')).toContainText('1 já conferidas');
  });
  await test.step('api: one receipt confirmed, no second credit, no payment, result unchanged', async () => {
    const states = await Promise.all(
      receipts.map(
        async (receipt) =>
          (await getBankReceiptReceiptId(receipt.id, { client: f.verifier.client })).data.status,
      ),
    );
    expect(states.sort()).toEqual(['Confirmed', 'Pending']);
    expect(
      (await getBankStatementId(importId, { client: f.verifier.client })).data.lines.filter(
        (line) => line.matched,
      ),
    ).toHaveLength(1);
    expect(await receiptCount(f)).toBe(bankRows);
    expect(
      (
        await getReportFinancialResult(
          {
            Year: Number(f.today.slice(0, 4)),
            Month: Number(f.today.slice(5, 7)),
            Page: 1,
            PageSize: 100,
          },
          { client: f.verifier.client },
        )
      ).data.knownOwnResult,
    ).toBe(before);
  });
});

test('[B13] one stale selection refuses all and requires an explicit reproposal', async ({
  page,
}) => {
  const { f, receipts, binding } = await proposalSetup('B13', [30, 40]);
  await productLogin(page, f, f.manager, statementRoute(f));
  const importId = await importThroughPage(
    page,
    'b13.ofx',
    ofx(binding.bankIdentity, binding.accountIdentity, f.today, f.today, [
      { date: f.today, amount: '30.00', fitId: 'B13-30' },
      { date: f.today, amount: '40.00', fitId: 'B13-40' },
    ]),
  );
  const lines = (await getBankStatementId(importId, { client: f.verifier.client })).data.lines;
  await page.getByRole('button', { name: 'Buscar correspondências', exact: true }).click();
  for (const line of lines)
    await page.getByTestId(`statement-line-${line.id}`).getByRole('radio').nth(1).check();
  await test.step('assert: a concurrent confirmation makes one selection stale and all are refused', async () => {
    const proposals = (
      await postBankStatementPropose(
        { importId },
        { 'Idempotency-Key': randomUUID() },
        { client: f.verifier.client },
      )
    ).data.proposals;
    const first = proposals.find((row) => row.receiptId === receipts[0]!.id)!;
    await postBankStatementConfirm(
      {
        postedOn: f.today,
        items: [
          {
            proposalId: first.id,
            lineId: first.lineId,
            lineVersion: first.lineVersion,
            receiptId: first.receiptId,
            receiptVersion: first.receiptVersion,
            amount: first.amount,
            expectationFingerprint: first.expectationFingerprint,
          },
        ],
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    );
    await page
      .getByLabel('Data do lançamento da conferência')
      .fill(f.today.split('-').reverse().join('/'));
    await page.getByRole('button', { name: 'Revisar 2 conferência(s)' }).click();
    await page.getByRole('button', { name: 'Confirmar conferência', exact: true }).click();
    await expect(
      page.getByText('Nenhuma linha foi conferida. Um comprovante ou linha mudou desde a busca.'),
    ).toBeVisible();
    for (const line of lines)
      for (const radio of await page
        .getByTestId(`statement-line-${line.id}`)
        .getByRole('radio')
        .all())
        await expect(radio).toBeDisabled();
    expect(
      (await getBankReceiptReceiptId(receipts[1]!.id, { client: f.verifier.client })).data.status,
    ).toBe('Pending');
  });
  await test.step('assert: after the refusal no confirmation can be sent before an explicit reproposal', async () => {
    let confirms = 0;
    const listener = (request: import('@playwright/test').Request) => {
      if (request.method() === 'POST' && request.url().includes('/bank-statement/confirm'))
        confirms++;
    };
    page.on('request', listener);
    await expect(
      page.getByRole('button', { name: 'Confirmar conferência', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Revisar \d+ conferência/ })).toBeDisabled();
    await page.getByRole('button', { name: /^Revisar \d+ conferência/ }).click({ force: true });
    await page.waitForTimeout(500);
    page.off('request', listener);
    expect(confirms).toBe(0);
  });
  await test.step('assert: explicit reproposal shows the current state and confirms nothing by itself', async () => {
    await page
      .getByRole('button', { name: 'Buscar correspondências novamente', exact: true })
      .click();
    const done = lines.find((line) => line.amount === 30)!;
    const open = lines.find((line) => line.amount === 40)!;
    await page.getByRole('button', { name: 'Atualizar extrato' }).click();
    await expect(page.getByTestId(`statement-line-${done.id}`)).toContainText('Conferida');
    await expect(
      page
        .getByTestId(`statement-line-${open.id}`)
        .getByRole('radio', { name: 'Não conferir agora' }),
    ).toBeChecked();
  });
  await test.step('api: only the concurrent confirmation exists', async () => {
    const after = (await getBankStatementId(importId, { client: f.verifier.client })).data.lines;
    expect(after.filter((line) => line.matched).map((line) => line.amount)).toEqual([30]);
    expect(
      (await getBankReceiptReceiptId(receipts[1]!.id, { client: f.verifier.client })).data.status,
    ).toBe('Pending');
  });
});

test('[B14] provider batches, fee evidence, recolhimento and observed movement', async ({
  page,
}) => {
  const f = await operationalFixture('B14');
  await startSyntheticSession(f);
  const unknown = await cardReceipt(f, 60, 'b14-unknown', { fee: null, claimValue: 100 });
  const known = await cardReceipt(f, 40, 'b14-known', { fee: 1.5, observedNet: 38.5 });
  const zero = await cardReceipt(f, 20, 'b14-zero', { fee: 0 });
  const type = async (
    name: string,
    input: boolean,
    financialClass: 'InternalTransfer' | 'OperatingExpenseAndLoss',
  ) =>
    (
      await postTransactionType(
        {
          name,
          categoryId: input ? f.cashType.categoryId : f.expenseType.categoryId,
          financialClass,
        },
        { client: f.verifier.client },
      )
    ).data;
  await postTransaction(
    {
      date: f.today,
      value: 100,
      accountId: f.safe.id,
      transactionTypeId: f.cashType.id,
      recordedByOperatorId: f.owner.operatorId,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.verifier.client },
  );
  const collection = (
    await postBankMovement(
      {
        kind: 'SafeCollection',
        bankAccountId: f.bank.id,
        safeAccountId: f.safe.id,
        bankTransactionTypeId: (await type('Recolhimento entrada', true, 'InternalTransfer')).id,
        sourceTransactionTypeId: (await type('Recolhimento saída', false, 'InternalTransfer')).id,
        recordedByOperatorId: f.operator.operatorId!,
        amount: 25,
        occurredOn: f.today,
        evidence: 'Recolhimento sintético',
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    )
  ).data;
  const fee = (
    await postBankMovement(
      {
        kind: 'BankFee',
        bankAccountId: f.bank.id,
        bankTransactionTypeId: (await type('Tarifa observada', false, 'OperatingExpenseAndLoss'))
          .id,
        recordedByOperatorId: f.operator.operatorId!,
        amount: 2,
        occurredOn: f.today,
        observedBankMovement: true,
        evidence: 'Tarifa observada no extrato',
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    )
  ).data;
  await productLogin(page, f, f.manager, `/liquidacoes/comprovantes/${unknown.id}`);
  const term = (name: string) => page.locator(`dt:text-is("${name}") + dd`);
  await test.step('assert: partial batch with unknown fee keeps the receipt amount open', async () => {
    await expect(term('Taxa confirmada')).toHaveText('Não informado');
    await expect(term('Valor bruto alocado')).toHaveText('R$\u00a060,00');
    await expect(term('Valor esperado atual do comprovante')).toHaveText('R$\u00a060,00');
    await expect(
      page.getByRole('link', { name: 'Transação alocada · R$\u00a060,00' }),
    ).toBeVisible();
  });
  await test.step('assert: known fee and its retained net observation; zero fee explicit', async () => {
    await page.goto(`${f.base}/liquidacoes/comprovantes/${known.id}`);
    await expect(term('Taxa confirmada')).toHaveText('R$\u00a01,50');
    await expect(term('Valor observado')).toHaveText('R$\u00a038,50');
    await expect(term('Valor esperado atual do comprovante')).toHaveText('R$\u00a038,50');
    await page.goto(`${f.base}/liquidacoes/comprovantes/${zero.id}`);
    await expect(term('Taxa confirmada')).toHaveText('R$\u00a00,00');
    await expect(term('Valor observado')).toHaveText('Não informado');
  });
  await test.step('assert: receipt to OFX verification and back to its source', async () => {
    await page.goto(`${f.base}/liquidacoes/comprovantes/${known.id}`);
    await page.getByRole('link', { name: 'Conferir pelo extrato bancário' }).click();
    await expect(page).toHaveURL(new RegExp(`conta=${f.bank.id}`));
    const binding = await bindStatement(f);
    await page.reload();
    const importId = await importThroughPage(
      page,
      'b14.ofx',
      ofx(binding.bankIdentity, binding.accountIdentity, f.today, f.today, [
        { date: f.today, amount: '38.50', fitId: 'B14-NET' },
        { date: f.today, amount: '25.00', fitId: 'B14-REC' },
        { date: f.today, amount: '-2.00', fitId: 'B14-FEE' },
      ]),
    );
    await page.getByRole('button', { name: 'Buscar correspondências', exact: true }).click();
    const lines = (await getBankStatementId(importId, { client: f.verifier.client })).data.lines;
    for (const line of lines) {
      const row = page.getByTestId(`statement-line-${line.id}`);
      await expect(row).toContainText('compatível');
      await row.getByRole('radio').nth(1).check();
    }
    await page
      .getByLabel('Data do lançamento da conferência')
      .fill(f.today.split('-').reverse().join('/'));
    await page.getByRole('button', { name: 'Revisar 3 conferência(s)' }).click();
    await page.getByRole('button', { name: 'Confirmar conferência', exact: true }).click();
    await expect(page.getByTestId('statement-summary')).toContainText('3 já conferidas');
    await page.goto(`${f.base}/liquidacoes/comprovantes/${collection.bankReceipt.id}`);
    await expect(
      page.getByRole('heading', { level: 2 }).filter({ hasNotText: 'Pendente' }).first(),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Pendente de confirmação' })).toHaveCount(0);
  });
  await test.step('api: receipts, legs and fee report', async () => {
    const status = async (id: string) =>
      (await getBankReceiptReceiptId(id, { client: f.verifier.client })).data;
    expect((await status(unknown.id)).feeUnknown).toBe(true);
    expect((await status(unknown.id)).status).toBe('Pending');
    expect((await status(known.id)).status).toBe('Confirmed');
    expect((await status(known.id)).observedNetAmount).toBe(38.5);
    expect((await status(collection.bankReceipt.id)).status).toBe('Confirmed');
    expect((await status(fee.bankReceipt.id)).status).toBe('Confirmed');
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(
      rows.filter((row) => row.accountId === f.safe.id && row.direction === 'Out'),
    ).toHaveLength(1);
    const result = (
      await getReportFinancialResult(
        {
          Year: Number(f.today.slice(0, 4)),
          Month: Number(f.today.slice(5, 7)),
          Page: 1,
          PageSize: 100,
        },
        { client: f.verifier.client },
      )
    ).data;
    expect(result.feeAmountsComplete).toBe(false);
    const fees = result.entries.filter((row) => row.sourceKind === 'CardSettlementBatchFee');
    expect(fees.map((row) => row.signedAmount).sort()).toEqual([-1.5, 0, null].sort());
  });
});

async function audit(form: import('@playwright/test').Locator, reason: string) {
  await form.getByLabel('Motivo', { exact: true }).fill(reason);
  await form.getByLabel('Evidência', { exact: true }).fill(`Evidência sintética: ${reason}`);
}

test('[B15] employee configuration, commission proposal, registration and explicit reconcile', async ({
  page,
}) => {
  const f = await operationalFixture('B15');
  const operatorId = f.operator.operatorId!;
  const year = Number(f.today.slice(0, 4));
  const month = Number(f.today.slice(5, 7));
  const first = `${f.today.slice(0, 7)}-01`;
  const route = `/relatorios/funcionarios/${operatorId}?ano=${year}&mes=${month}`;
  const read = async () =>
    (
      await getReportEmployeeStatement(
        { OperatorId: operatorId, Year: year, Month: month },
        { client: f.verifier.client },
      )
    ).data;
  const transactionsBefore = (
    await getTransaction({ PageSize: 100 }, { client: f.verifier.client })
  ).data.totalCount;
  await productLogin(page, f, f.manager, route);
  await test.step('assert: commission unavailable without a rule', async () => {
    await expect(page.getByTestId('commission-state')).toContainText('proposta indisponível');
    await expect(page.getByText('Faltam informações para a comissão')).toBeVisible();
  });
  await test.step('assert: category, rule and explicit source configured through the page', async () => {
    await page.getByRole('button', { name: 'Nova categoria' }).click();
    let form = page.getByRole('form', { name: 'Nova categoria' });
    await form.getByLabel('Nome da categoria').fill('Comissão B15');
    await form.getByLabel('Natureza').selectOption('Addition');
    await audit(form, 'Categoria de comissão');
    await form.getByRole('button', { name: 'Salvar categoria' }).click();
    await expect(form).toHaveCount(0);
    await page.getByRole('button', { name: 'Nova regra' }).click();
    form = page.getByRole('form', { name: 'Nova regra de comissão' });
    await form.getByLabel('Vigência de').fill(first.split('-').reverse().join('/'));
    await form.getByLabel('Vigência até').fill(
      plus(plus(first, 32).slice(0, 7) + '-01', -1)
        .split('-')
        .reverse()
        .join('/'),
    );
    await form.getByLabel('Taxa (%)').fill('10');
    await form.getByLabel('Origens explícitas').check();
    await audit(form, 'Regra de comissão');
    await form.getByRole('button', { name: 'Salvar regra' }).click();
    await expect(form).toHaveCount(0);
    await page.getByRole('button', { name: 'Nova origem' }).click();
    form = page.getByRole('form', { name: 'Nova origem de comissão' });
    await form.getByLabel('Data de origem').fill(f.today.split('-').reverse().join('/'));
    await form.getByLabel('Valor (R$, negativo para estorno)').fill('100');
    await form.getByLabel('Identificação externa').fill('B15-1');
    await form.getByLabel('Papel da origem').selectOption('EnteredPrize');
    await audit(form, 'Prêmio informado');
    await form.getByRole('button', { name: 'Salvar origem' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('commission-state')).toContainText('proposta R$ 10,00');
  });
  await test.step('assert: explicit registration of the proposal', async () => {
    const form = page.getByRole('form', { name: 'Registrar comissão proposta' });
    await form.getByLabel('Categoria do adicional').selectOption({ label: 'Comissão B15' });
    await audit(form, 'Comissão do mês');
    await form.getByRole('button', { name: 'Registrar comissão de R$ 10,00' }).click();
    await expect(
      page.getByText('Comissão deste mês já registrada como item de pagamento.'),
    ).toBeVisible();
  });
  await test.step('assert: a later source diverges and is reconciled only explicitly', async () => {
    await postPeopleCommissionSource(
      {
        operatorId,
        sourceDate: f.today,
        signedAmount: 50,
        externalIdentity: 'B15-2',
        sourceRole: 'BolaoLeftover',
        postedOn: f.today,
        reason: 'Sobra informada depois',
        evidence: 'Evidência sintética',
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    );
    await page.reload();
    await expect(
      page.getByText(
        'A proposta mudou depois do registro desta comissão. Confira a base e reconcilie explicitamente o valor registrado.',
      ),
    ).toBeVisible();
    expect((await read()).commission.recordedSourceMonthAmount).toBe(10);
    const form = page.getByRole('form', { name: 'Reconciliar comissão registrada' });
    await audit(form, 'Reconciliação da comissão');
    await form.getByRole('button', { name: 'Reconciliar para R$ 15,00' }).click();
    await expect(
      page.getByText('Comissão deste mês já registrada como item de pagamento.'),
    ).toBeVisible();
  });
  await test.step('api: one revision chain, exact amounts and no payment or movement', async () => {
    const statement = await read();
    expect(statement.commission.requiresReconciliation).toBe(false);
    expect(statement.commission.recordedSourceMonthAmount).toBe(15);
    const items = (await getPeoplePayItem({ client: f.verifier.client })).data.filter(
      (row) => row.operatorId === operatorId,
    );
    expect(items).toHaveLength(2);
    const head = items.find((row) => row.previousId)!;
    expect(head.amount).toBe(15);
    expect(head.previousId).toBe(items.find((row) => !row.previousId)!.id);
    expect(head.commissionCalculationId).toBe(statement.commission.calculationId);
    expect(statement.representsPayment).toBe(false);
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(transactionsBefore);
  });
});

test('[B16] special draw catalog, first allocation from the statement and cross-period history', async ({
  page,
}) => {
  // The official fee is published in the prior month; allocations are posted in the current one.
  const realToday = (await operationalFixture('B16-anchor')).today;
  const oldDay = `${plus(`${realToday.slice(0, 7)}-01`, -1).slice(0, 7)}-05`;
  await branchClock(oldDay);
  let f: OperationalFixture;
  let sessionId = '';
  try {
    f = await operationalFixture('B16');
    const session = await startSyntheticSession(f);
    sessionId = session.id;
    const review = (await getSessionSessionIdReview(session.id, { client: f.operator.client }))
      .data;
    await putSessionSessionIdItems(
      session.id,
      {
        items: review.items
          .filter((row) => !row.isCashVarianceProduct)
          .map((row) => ({ productId: row.productId, value: 0 })),
        closeFields: [{ field: 'SpecialFee', value: 30 }],
      },
      { 'If-Match': toIfMatch(review.version) },
      { client: f.operator.client },
    );
    await submitSyntheticCount(f, session.id, f.operator, 0);
    await branchClock(oldDay, '12:01');
    await finishSyntheticSession(f, session.id);
    await approveFixture(f, session.id);
  } finally {
    await branchClock(null);
  }
  f.today = realToday;
  const operatorId = f.operator.operatorId!;
  const year = Number(f.today.slice(0, 4));
  const month = Number(f.today.slice(5, 7));
  const prior = plus(`${f.today.slice(0, 7)}-01`, -1);
  const priorStart = `${prior.slice(0, 7)}-01`;
  const br = (date: string) => date.split('-').reverse().join('/');
  const statement = async (y: number, m: number) =>
    (
      await getReportEmployeeStatement(
        { OperatorId: operatorId, Year: y, Month: m },
        { client: f.verifier.client },
      )
    ).data;
  await productLogin(page, f, f.manager, '/gestao/sorteios-especiais');
  await test.step('assert: two draws registered through the catalog', async () => {
    for (const name of ['Mega da Virada B16', 'Quina de São João B16']) {
      await page.getByRole('button', { name: 'Cadastrar sorteio' }).click();
      const form = page.getByRole('form', { name: 'Cadastrar sorteio' });
      await form.getByLabel('Nome', { exact: true }).fill(name);
      await form.getByLabel('Modalidade').fill('Especial');
      await form.getByLabel('Concurso').fill(name.slice(0, 4));
      await form.getByLabel('Período de').fill(br(priorStart));
      await form.getByLabel('Período até').fill(br(plus(f.today, 20)));
      await form.getByLabel('Prêmio (R$)').fill('1000');
      await audit(form, `Sorteio ${name}`);
      await form.getByRole('button', { name: 'Cadastrar sorteio' }).click();
      await expect(form).toHaveCount(0);
      await expect(page.getByRole('table', { name: 'Sorteios especiais' })).toContainText(name);
    }
  });
  const fee = (await statement(Number(prior.slice(0, 4)), Number(prior.slice(5, 7)))).specialDraws
    .fees[0]!;
  await test.step('assert: the official fee is listed on its statement and its first allocation is made there', async () => {
    expect(fee.official).toBe(true);
    expect(fee.allocatedAmount).toBe(0);
    await page.goto(
      `${f.base}/relatorios/funcionarios/${operatorId}?ano=${prior.slice(0, 4)}&mes=${Number(prior.slice(5, 7))}`,
    );
    const row = page.getByTestId(`special-fee-${fee.sessionFieldEffectId}`);
    await expect(row).toContainText('R$ 30,00 · revisão 1');
    await expect(row).toContainText('Oficial');
    await row.getByRole('button', { name: 'Distribuir tarifa' }).click();
    const form = page.getByRole('form', { name: 'Distribuir tarifa' });
    await expect(form).toContainText('R$ 30,00');
    await form.getByLabel('Sorteio').selectOption({ label: 'Mega da Virada B16 · Mega' });
    await form.getByLabel('Valor distribuído (R$)').fill('20');
    await audit(form, 'Primeira alocação da tarifa oficial');
    await form.getByRole('button', { name: 'Distribuir tarifa' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('confirmed-receipt')).toContainText(
      'Distribuição confirmada pelo servidor',
    );
  });
  await test.step('assert: the current month explains its negative unallocated value with the original publication', async () => {
    await page.goto(`${f.base}/relatorios/funcionarios/${operatorId}?ano=${year}&mes=${month}`);
    await expect(page.getByTestId('special-draw-summary')).toContainText(
      'saldo sem distribuição no período −R$ 20,00',
    );
    const note = page.getByText(
      'Saldo sem distribuição negativo: há alocações publicadas neste período para tarifas publicadas em outro mês. O valor representa movimentos do período.',
    );
    await expect(note).toBeVisible();
    await expect(page.locator('section[aria-labelledby="special-draws-heading"]')).toContainText(
      `Distribuição de R$ 20,00 lançada em ${br(f.today)} sobre a tarifa de ${br(oldDay)}, publicada com R$ 30,00 (revisão 1)`,
    );
  });
  const seed = (await getPeopleSpecialDrawAllocation({ client: f.verifier.client })).data.find(
    (row) => row.sessionFieldEffectId === fee.sessionFieldEffectId,
  )!;
  await page.goto(`${f.base}/gestao/sorteios-especiais`);
  await test.step('assert: a second allocation from the same official fee through the page', async () => {
    await page
      .getByTestId(`allocation-${seed.id}`)
      .getByRole('button', { name: 'Distribuir tarifa' })
      .click();
    const form = page.getByRole('form', { name: 'Distribuir tarifa' });
    await expect(form).toContainText('R$ 30,00');
    await form.getByLabel('Sorteio').selectOption({ label: 'Quina de São João B16 · Quin' });
    await form.getByLabel('Valor distribuído (R$)').fill('10');
    await audit(form, 'Segunda alocação');
    await form.getByRole('button', { name: 'Distribuir tarifa' }).click();
    await expect(form).toHaveCount(0);
  });
  await test.step('assert: an allocation beyond the official fee is refused', async () => {
    await page
      .getByTestId(`allocation-${seed.id}`)
      .getByRole('button', { name: 'Distribuir tarifa' })
      .click();
    const form = page.getByRole('form', { name: 'Distribuir tarifa' });
    await form.getByLabel('Sorteio').selectOption({ label: 'Mega da Virada B16 · Mega' });
    await form.getByLabel('Valor distribuído (R$)').fill('1');
    await audit(form, 'Excedente');
    await form.getByRole('button', { name: 'Distribuir tarifa' }).click();
    await expect(form.getByRole('alert').first()).toBeVisible();
    await form.getByRole('button', { name: 'Fechar' }).click();
  });
  await test.step('assert: cancelling keeps history and frees the fee', async () => {
    await page
      .getByTestId(`allocation-${seed.id}`)
      .getByRole('button', { name: 'Corrigir ou cancelar' })
      .click();
    const form = page.getByRole('form', { name: 'Corrigir distribuição' });
    await form.getByLabel('Cancelar esta distribuição').check();
    await audit(form, 'Cancelamento da primeira alocação');
    await form.getByRole('button', { name: 'Cancelar distribuição' }).click();
    await expect(page.getByRole('table', { name: 'Distribuições' })).toContainText('Cancelada');
  });
  await test.step('api: append-only chain on the published basis, cross-period totals and no financial effect', async () => {
    const rows = (await getPeopleSpecialDrawAllocation({ client: f.verifier.client })).data;
    expect(rows).toHaveLength(3);
    expect(rows.find((row) => row.previousId === seed.id)!.cancelled).toBe(true);
    expect(
      rows.every(
        (row) =>
          row.sourceValue === 30 &&
          row.sourceRevision === 1 &&
          row.sessionId === sessionId &&
          row.sourceDate.slice(0, 10) === oldDay,
      ),
    ).toBe(true);
    const current = await statement(year, month);
    expect(current.specialDraws.sourceFeeTotal).toBe(0);
    expect(current.specialDraws.allocatedFeeTotal).toBe(10);
    expect(current.specialDraws.unallocatedFeeTotal).toBe(-10);
    expect(current.specialDraws.fees.map((row) => row.allocatedAmount)).toEqual([10]);
    const old = await statement(Number(prior.slice(0, 4)), Number(prior.slice(5, 7)));
    expect(old.specialDraws.sourceFeeTotal).toBe(30);
    expect(old.specialDraws.allocatedFeeTotal).toBe(0);
  });
});

test('[B17] hour bank anchor, payment and adjustment, locked source and print preview', async ({
  page,
}) => {
  const realToday = (await operationalFixture('B17-anchor')).today;
  const oldDay = `${plus(`${realToday.slice(0, 7)}-01`, -1).slice(0, 7)}-05`;
  await branchClock(oldDay);
  let f: OperationalFixture;
  try {
    f = await operationalFixture('B17');
    const old = await startSyntheticSession(f);
    await submitSyntheticCount(f, old.id, f.operator, 0);
    await branchClock(oldDay, '12:01');
    await finishSyntheticSession(f, old.id);
    await approveFixture(f, old.id);
  } finally {
    await branchClock(null);
  }
  f.today = realToday;
  const operatorId = f.operator.operatorId!;
  const year = Number(f.today.slice(0, 4));
  const month = Number(f.today.slice(5, 7));
  const prior = plus(`${f.today.slice(0, 7)}-01`, -1);
  const anchor = `${prior.slice(0, 7)}-10`;
  const br = (date: string) => date.split('-').reverse().join('/');
  const bank = async (y = year, m = month) =>
    (
      await getReportHourBank(
        { OperatorId: operatorId, Year: y, Month: m },
        { client: f.verifier.client },
      )
    ).data;
  await productLogin(
    page,
    f,
    f.manager,
    `/relatorios/funcionarios/${operatorId}/banco-de-horas?ano=${year}&mes=${month}`,
  );
  const register = async (
    kind: 'Opening' | 'Payment' | 'Adjustment',
    date: string,
    hoursText: string,
    identity: string,
  ) => {
    await page.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
    await form.getByLabel('Tipo').selectOption(kind);
    await form.getByLabel('Data de origem').fill(br(date));
    await form
      .getByLabel(
        kind === 'Opening' ? 'Identificação do saldo inicial' : 'Identificação externa (opcional)',
      )
      .fill(identity);
    await form.getByLabel('Horas (com sinal)').fill(hoursText);
    await audit(form, `${kind} ${identity}`);
    await form.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    return form;
  };
  await test.step('assert: explicit anchor becomes carry-over, separate from attendance', async () => {
    const form = await register('Opening', anchor, '5', 'ANCORA-B17');
    await expect(form).toHaveCount(0);
    const data = await bank();
    expect(data.carryOverHours).toBe(5);
    await expect(page.getByTestId('closing-balance')).toBeVisible();
    await page.goto(
      `${f.base}/relatorios/funcionarios/${operatorId}/banco-de-horas?ano=${prior.slice(0, 4)}&mes=${Number(prior.slice(5, 7))}`,
    );
    // Posting cutoff: the anchor posted today is outside the prior month's own position; today's month carries it over.
    const atMonthEnd = await bank(Number(prior.slice(0, 4)), Number(prior.slice(5, 7)));
    expect(atMonthEnd.completeness).toBe('NotConfigured');
    expect(data.openingSourceDate?.slice(0, 10)).toBe(anchor);
    await page.goto(
      `${f.base}/relatorios/funcionarios/${operatorId}/banco-de-horas?ano=${year}&mes=${month}`,
    );
  });
  let before = '';
  await test.step('assert: Pagamento and Ajuste with reasons change the balance', async () => {
    before = await page.getByTestId('closing-balance').innerText();
    await expect(await register('Payment', f.today, '-2', 'PAG-B17')).toHaveCount(0);
    await expect(await register('Adjustment', f.today, '1,5', 'AJ-B17')).toHaveCount(0);
    await expect(page.getByTestId('closing-balance')).not.toHaveText(before);
    const data = await bank();
    expect(data.paymentHours).toBe(-2);
    expect(data.adjustmentHours).toBe(1.5);
    expect(data.closingBalanceHours).toBe(5 + data.attendanceContributionHours - 2 + 1.5);
  });
  await test.step('assert: a payment must be negative before sending', async () => {
    await page.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
    await form.getByLabel('Tipo').selectOption('Payment');
    await form.getByLabel('Horas (com sinal)').fill('2');
    await expect(
      form.getByRole('button', { name: 'Registrar lançamento', exact: true }),
    ).toBeDisabled();
    await form.getByRole('button', { name: 'Fechar' }).click();
  });
  await test.step('assert: locked-month source posts in the open month; a locked posting date is refused', async () => {
    await lockThrough(f, Number(prior.slice(0, 4)), Number(prior.slice(5, 7)));
    const priorBefore = await bank(Number(prior.slice(0, 4)), Number(prior.slice(5, 7)));
    const accepted = await register('Adjustment', `${prior.slice(0, 7)}-20`, '1', 'AJ-OPEN');
    await expect(accepted).toHaveCount(0);
    const entry = (await getPeopleHourBankEntry({ client: f.verifier.client })).data.find(
      (row) => row.externalIdentity === 'AJ-OPEN',
    )!;
    expect(entry.postedOn.slice(0, 10)).toBe(f.today);
    expect(await bank(Number(prior.slice(0, 4)), Number(prior.slice(5, 7)))).toEqual(priorBefore);
    const count = (await getPeopleHourBankEntry({ client: f.verifier.client })).data.length;
    await page.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
    await form.getByLabel('Tipo').selectOption('Adjustment');
    await form.getByLabel('Data de origem').fill(br(`${prior.slice(0, 7)}-21`));
    await form.getByLabel('Horas (com sinal)').fill('1');
    await audit(form, 'Lançamento em mês bloqueado');
    await form.getByLabel('Data do lançamento').fill(br(`${prior.slice(0, 7)}-21`));
    await form.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    await expect(form.getByRole('alert').first()).toBeVisible();
    expect((await getPeopleHourBankEntry({ client: f.verifier.client })).data.length).toBe(count);
    await form.getByRole('button', { name: 'Fechar' }).click();
  });
  await test.step('assert: server print HTML in a readable preview', async () => {
    await page.goto(`${f.base}/relatorios/funcionarios/${operatorId}?ano=${year}&mes=${month}`);
    const name = (
      await getReportEmployeeStatement(
        { OperatorId: operatorId, Year: year, Month: month },
        { client: f.verifier.client },
      )
    ).data.operatorName;
    await page.getByRole('button', { name: 'Visualizar impressão' }).click();
    const frame = page.frameLocator('[data-testid="print-preview"]');
    await expect(frame.locator('body')).toContainText(name);
    await expect(page.getByRole('button', { name: 'Imprimir' })).toBeEnabled();
  });
  await test.step('api: append-only entries and printable statement', async () => {
    const entries = (await getPeopleHourBankEntry({ client: f.verifier.client })).data.filter(
      (row) => row.operatorId === operatorId,
    );
    expect(entries.map((row) => row.kind).sort()).toEqual([
      'Adjustment',
      'Adjustment',
      'Opening',
      'Payment',
    ]);
    const html = (
      await getReportEmployeeStatementPrint(
        { OperatorId: operatorId, Year: year, Month: month },
        { client: f.verifier.client },
      )
    ).data as unknown as string;
    expect(html).toContain(
      (
        await getReportEmployeeStatement(
          { OperatorId: operatorId, Year: year, Month: month },
          { client: f.verifier.client },
        )
      ).data.operatorName,
    );
  });
});

test('[B18] renewal, lost response recovery and authority fences on a report command', async ({
  page,
}) => {
  const f = await operationalFixture('B18');
  const operatorId = f.operator.operatorId!;
  const route = `/relatorios/funcionarios/${operatorId}/banco-de-horas`;
  const entries = async () =>
    (await getPeopleHourBankEntry({ client: f.verifier.client })).data.filter(
      (row) => row.operatorId === operatorId,
    );
  const keys: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/people/hour-bank-entry'))
      keys.push(request.headers()['idempotency-key'] ?? '');
  });
  await postPeopleHourBankEntry(
    {
      operatorId,
      kind: 'Opening',
      sourceDate: f.today,
      signedHours: 0,
      externalIdentity: 'B18-ANCORA',
      postedOn: f.today,
      reason: 'Saldo inicial declarado',
      evidence: 'Evidência sintética',
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.verifier.client },
  );
  await productLogin(page, f, f.manager, route);
  const open = async (identity: string, hoursText: string) => {
    await page.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
    await form.getByLabel('Tipo').selectOption('Adjustment');
    await form.getByLabel('Data de origem').fill(f.today.split('-').reverse().join('/'));
    await form.getByLabel('Identificação externa (opcional)').fill(identity);
    await form.getByLabel('Horas (com sinal)').fill(hoursText);
    await audit(form, `Motivo ${identity}`);
    return form;
  };
  await test.step('assert: same-authority renewal keeps the editor and reason', async () => {
    const form = await open('B18-RENEW', '1');
    await renewThroughBrowser(page, f);
    await expect(form.getByLabel('Motivo', { exact: true })).toHaveValue('Motivo B18-RENEW');
    await form.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    await expect(form).toHaveCount(0);
    expect((await entries()).filter((row) => row.externalIdentity === 'B18-RENEW')).toHaveLength(1);
  });
  await test.step('assert: a lost response is recovered with the original identity, never a second record', async () => {
    const form = await open('B18-LOST', '2');
    let first = true;
    await page.route('**/bff/api/people/hour-bank-entry', async (call) => {
      if (first && call.request().method() === 'POST') {
        first = false;
        await call.fetch();
        await call.abort('connectionreset');
        return;
      }
      await call.continue();
    });
    const before = keys.length;
    await form.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    await expect(form.getByText('Resultado não confirmado')).toBeVisible();
    await form.getByRole('button', { name: 'Verificar e tentar novamente' }).click();
    await expect(form).toHaveCount(0);
    await page.unroute('**/bff/api/people/hour-bank-entry');
    expect(keys.length - before).toBe(2);
    expect(keys.at(-1)).toBe(keys.at(-2));
    expect((await entries()).filter((row) => row.externalIdentity === 'B18-LOST')).toHaveLength(1);
  });
  await test.step('assert: a confirmed command keeps its receipt when the reread fails', async () => {
    const form = await open('B18-REREAD', '3');
    await page.route('**/bff/api/report/hour-bank**', (call) =>
      call.fulfill({ status: 503, contentType: 'application/problem+json', body: '{}' }),
    );
    await page.route('**/bff/api/people/hour-bank-entry', (call) =>
      call.request().method() === 'GET'
        ? call.fulfill({ status: 503, body: '{}' })
        : call.continue(),
    );
    const before = keys.length;
    await form.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    await expect
      .poll(
        async () => (await entries()).filter((row) => row.externalIdentity === 'B18-REREAD').length,
      )
      .toBe(1);
    await page.waitForTimeout(500);
    expect(keys.length - before).toBe(1);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await test.step('assert: role loss removes the editor before any dispatch', async () => {
    await page.goto(`${f.base}${route}`);
    await open('B18-ROLE', '1');
    const before = keys.length;
    await changeRole(f, f.manager, 'Member');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('form', { name: 'Registrar lançamento de horas' })).toHaveCount(0);
    expect(keys.length).toBe(before);
    await changeRole(f, f.manager, 'Manager');
  });
  await test.step('api: exactly the three confirmed records, no replay', async () => {
    const rows = await entries();
    expect(rows.map((row) => row.externalIdentity).sort()).toEqual([
      'B18-ANCORA',
      'B18-LOST',
      'B18-RENEW',
      'B18-REREAD',
    ]);
  });
});

async function noAxeViolations(page: Page, label: string) {
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            c: unknown,
            o: unknown,
          ) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }>;
        };
      }
    ).axe;
    return (
      await axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
      })
    ).violations.map(
      (row) => `${row.id} ${JSON.stringify(row.nodes.map((n) => n.target).slice(0, 3))}`,
    );
  });
  expect(violations, `${page.url()} ${label}`).toEqual([]);
}

async function expandedReport(page: Page, scheme: 'light' | 'dark') {
  await page.setViewportSize({ width: 375, height: 850 });
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
    .toBe(scheme);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );
  expect(
    await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations === Infinity && a.playState === 'running')
          .length,
    ),
  ).toBe(0);
  await noAxeViolations(page, scheme);
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

test('[B19] keyboard drill-down and return, deep links, small screen, large text, themes and axe', async ({
  page,
}) => {
  const f = await operationalFixture('B19', 2);
  const session = await startSyntheticSession(f);
  for (const value of [3, 4]) await cash(f, value);
  const second = await startSyntheticSession(f, f.operator, 1);
  await submitSyntheticCount(f, second.id, f.operator, 1);
  const account = f.cashboxes[0]!.id;
  const ledger = `/relatorios/movimento?conta=${account}&de=${f.today}&ate=${f.today}`;
  await productLogin(page, f, f.manager, ledger);
  await test.step('assert: keyboard-only report → transaction → Back keeps filters, then reload and deep link', async () => {
    await expect(page.getByRole('link', { name: /^Abrir transação / })).toHaveCount(2);
    const link = page.getByRole('link', { name: /^Abrir transação / }).first();
    const href = (await link.getAttribute('href'))!;
    await keyboardPress(page, link);
    await expect(page).toHaveURL(new RegExp(`${href.split('/').at(-1)}$`));
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`conta=${account}`));
    await expect(page.getByRole('link', { name: /^Abrir transação / })).toHaveCount(2);
    await page.reload();
    await expect(page.getByRole('link', { name: /^Abrir transação / })).toHaveCount(2);
    await expect(page.getByTestId('total-in').locator('dd').first()).toContainText('7,00');
  });
  await test.step('assert: keyboard report → resolver → return to the same report', async () => {
    await page.goto(`${f.base}/relatorios/diferencas?de=${f.today}&ate=${f.today}`);
    const resolver = page.getByRole('link', { name: /^Conferir fechamento/ });
    await keyboardPress(page, resolver);
    await expect(page).toHaveURL(new RegExp(`/gestao/conferencia/${second.id}`));
    await keyboardReach(page, page.getByRole('button', { name: 'Aprovar', exact: true }));
    await page.goBack();
    await expect(page).toHaveURL(
      new RegExp(`/relatorios/diferencas\\?de=${f.today}&ate=${f.today}`),
    );
    await expect(page.getByTestId('variance-counts')).toBeVisible();
  });
  await test.step('assert: report screens at 375px with 200% text, both themes, reduced motion and axe', async () => {
    const year = Number(f.today.slice(0, 4));
    const month = Number(f.today.slice(5, 7));
    for (const route of [
      '/relatorios/dashboard',
      ledger,
      `/relatorios/fechamento-mensal/${year}/${month}`,
      `/relatorios/financeiro-mensal/${year}/${month}`,
      `/relatorios/resultado-por-classe?ano=${year}&mes=${month}`,
      `/relatorios/diferencas-por-pessoa?ano=${year}&mes=${month}`,
      `/relatorios/funcionarios/${f.operator.operatorId}?ano=${year}&mes=${month}`,
      `/relatorios/funcionarios/${f.operator.operatorId}/banco-de-horas`,
      `/gestao/conferencia-extrato?conta=${f.bank.id}`,
      '/gestao/sorteios-especiais',
    ]) {
      await page.goto(`${f.base}${route}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
      const colors = [];
      for (const scheme of ['light', 'dark'] as const)
        colors.push(await expandedReport(page, scheme));
      expect(colors[0], route).not.toBe(colors[1]);
    }
  });
  await test.step('assert: an invalid form error is visible and announced at 375px', async () => {
    await page.goto(`${f.base}/relatorios/funcionarios/${f.operator.operatorId}/banco-de-horas`);
    await page.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
    await form.getByLabel('Tipo').selectOption('Opening');
    await form.getByLabel('Data de origem').fill(f.today.split('-').reverse().join('/'));
    await form.getByLabel('Identificação do saldo inicial').fill('B19');
    await form.getByLabel('Horas (com sinal)').fill('1,23456');
    await expect(
      form.getByRole('button', { name: 'Registrar lançamento', exact: true }),
    ).toBeDisabled();
    const box = await form.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(375);
  });
  await test.step('api: browsing and keyboard checks wrote nothing', async () => {
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(2);
    expect(
      (await getSessionSessionIdReview(second.id, { client: f.verifier.client })).data.status,
    ).toBe('Submitted');
    void session;
  });
});

test('[B19] reports at 200% browser zoom keep every figure, control and return', async ({
  playwright,
}, testInfo) => {
  const f = await operationalFixture('B19-zoom');
  await startSyntheticSession(f);
  for (const value of [3, 4]) await cash(f, value);
  const receipt = await cardReceipt(f, 60, 'b19-zoom', { fee: 2 });
  const employee = `/relatorios/funcionarios/${f.operator.operatorId}`;
  const transactions = async () =>
    (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount;
  const before = await transactions();
  const year = Number(f.today.slice(0, 4));
  const month = Number(f.today.slice(5, 7));
  const ledger = `/relatorios/movimento?conta=${f.cashboxes[0]!.id}&de=${f.today}&ate=${f.today}`;
  // Chrome's own zoom, as Ctrl/Cmd + sets it: 200% is level log1.2(2) in the profile's preferences.
  const profile = testInfo.outputPath('zoom-profile');
  await mkdir(path.join(profile, 'Default'), { recursive: true });
  await writeFile(
    path.join(profile, 'Default', 'Preferences'),
    JSON.stringify({ partition: { default_zoom_level: { x: Math.log(2) / Math.log(1.2) } } }),
  );
  const context = await playwright.chromium.launchPersistentContext(profile, {
    channel: 'chrome',
    headless: true,
    viewport: null,
    args: ['--window-size=1440,900'],
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await productLogin(page, f, f.manager, ledger);
    await test.step('assert: Chrome applies 200% zoom to a 1440 px window', async () => {
      expect(
        await page.evaluate(() => ({
          css: innerWidth,
          window: outerWidth,
          font: getComputedStyle(document.documentElement).fontSize,
        })),
      ).toEqual({ css: 720, window: 1440, font: '16px' });
    });
    await test.step('assert: every M8 screen reflows without page scrolling and passes axe in both themes', async () => {
      for (const [route, title] of [
        ...reportRoutes(year, month),
        [`${employee}?ano=${year}&mes=${month}`, 'Demonstrativo do funcionário'],
        [`${employee}/banco-de-horas?ano=${year}&mes=${month}`, 'Banco de horas do funcionário'],
        [`/gestao/operadores/${f.operator.operatorId}/transacoes`, 'Registros do operador'],
        ['/gestao/liquidacoes', 'Liquidações e banco'],
        [`/liquidacoes/comprovantes/${receipt.id}`, 'Comprovante bancário'],
        ['/gestao/fila', 'Fila de trabalho'],
        [ledger, 'Movimento da conta'],
      ] as const) {
        await page.goto(`${f.base}${route}`);
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
        await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
        for (const scheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          // The settled colours, not a frame of the transition between themes.
          await expect
            .poll(() =>
              page.evaluate(
                () =>
                  document
                    .getAnimations()
                    .filter(
                      (animation) =>
                        animation.playState === 'running' &&
                        animation.effect?.getTiming().iterations !== Infinity,
                    ).length,
              ),
            )
            .toBe(0);
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            route,
          ).toBe(true);
          await noAxeViolations(page, `200% ${scheme}`);
        }
      }
    });
    await test.step('assert: a ledger row opens by keyboard and returns to the same rows', async () => {
      const rows = page.getByRole('link', { name: /^Abrir transação / });
      await expect(page.getByTestId('total-in').locator('dd').first()).toContainText('67,00');
      await expect(rows).toHaveCount(3);
      await keyboardPress(page, rows.first());
      await expect(page).toHaveURL(/\/transacoes\/[0-9a-f-]{36}$/);
      await page.goBack();
      await expect(rows).toHaveCount(3);
    });
  } finally {
    await context.close();
  }
  await test.step('api: zoomed browsing wrote nothing', async () => {
    expect(await transactions()).toBe(before);
  });
});

test('[B20] shell entries per role and a real operation consumed by the reports', async ({
  page,
}) => {
  const f = await operationalFixture('B20');
  await startSyntheticSession(f);
  await cash(f, 10);
  await productLogin(page, f, f.manager, '/gestao/fila');
  await test.step('assert: management navigation lists every delivered report and opens it without a boundary', async () => {
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    const links = await nav.getByRole('link').evaluateAll((nodes) =>
      nodes.map((node) => ({
        href: node.getAttribute('href')!,
        title: node.textContent!.trim(),
      })),
    );
    const reports = links.filter((link) => link.href.includes('/relatorios/'));
    expect(reports).toHaveLength(12);
    expect(links.some((link) => link.href.endsWith('/gestao/conferencia-extrato'))).toBe(true);
    expect(links.some((link) => link.href.endsWith('/gestao/sorteios-especiais'))).toBe(true);
    for (const link of [
      ...reports,
      ...links.filter((l) => /conferencia-extrato|sorteios-especiais/.test(l.href)),
    ]) {
      await page.goto(`${f.state.webUrl}${link.href}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(
        page.getByText('Esta função estará disponível em uma próxima etapa.'),
      ).toHaveCount(0);
    }
  });
  await test.step('assert: a Member sees no report entry', async () => {
    await productLogin(page, f, f.operator, '/turno');
    const links = await page
      .getByRole('navigation', { name: 'Navegação principal' })
      .getByRole('link')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')!));
    expect(
      links.filter((href) => href.includes('/relatorios/') || href.includes('/gestao/')),
    ).toHaveLength(0);
  });
  await test.step('assert: a cofre deposit made in the product appears in the ledger report', async () => {
    await page.goto(`${f.base}/transacoes/deposito-cofre`);
    await page.getByLabel('Caixa de origem').selectOption(f.cashboxes[0]!.id);
    await page.getByLabel('Cofre de destino').selectOption(f.safe.id);
    await page.getByLabel('Valor', { exact: true }).fill('4,00');
    await page.getByRole('button', { name: 'Confirmar depósito no cofre' }).click();
    await expect(page.getByRole('link', { name: 'Abrir operação confirmada' })).toBeVisible();
    await productLogin(
      page,
      f,
      f.manager,
      `/relatorios/movimento?conta=${f.safe.id}&de=${f.today}&ate=${f.today}`,
    );
    await expect(page.getByTestId('total-in').locator('dd').first()).toContainText('4,00');
    await page.goto(
      `${f.base}/relatorios/movimento?conta=${f.cashboxes[0]!.id}&de=${f.today}&ate=${f.today}`,
    );
    await expect(page.getByTestId('total-out').locator('dd').first()).toContainText('4,00');
  });
  await test.step('api: the ledger report equals the persisted legs', async () => {
    const safe = (
      await getReportDailyLedger(
        { AccountId: f.safe.id, DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(safe.totalIn).toBe(4);
    const rows = (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data
      .items;
    expect(rows.filter((row) => row.generationKind === 'SafeCashDeposit')).toHaveLength(1);
  });
});
