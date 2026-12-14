// Review-driven B cases: each test title starts with the B ID whose matrix row it completes.
import { randomUUID } from 'node:crypto';
import { expect, test, type Page, type Request } from '@playwright/test';
import {
  deleteOperatorOperatorId,
  getBankReceiptReceiptId,
  getBankStatementId,
  getPeopleHourBankEntry,
  getPeoplePayItem,
  getPeopleSpecialDrawAllocation,
  getReportCashVariance,
  getReportEmployeeStatement,
  getReportMonthlyReconciliationYearMonth,
  getReportOperatorSummary,
  getSessionSessionIdReview,
  getSetting,
  getTransactionTypeIdReclassificationCandidates,
  postAccountBank,
  postBankStatementAccountBinding,
  postBankStatementImport,
  postCardSettlementFeeEvidence,
  postPeopleCommissionRule,
  postPeopleHourBankEntry,
  postPeopleHourBankEntryIdRevision,
  postPeoplePayCategory,
  postPeoplePayItem,
  postPeopleSpecialDraw,
  postTransaction,
  postTransactionType,
  postSessionSessionIdConferir,
  postSessionSessionIdRecall,
  postSessionSessionIdSubmit,
  postTransactionTypeIdReclassify,
  putSessionSessionIdItems,
  putSetting,
  putTransactionTypeTransactionTypeId,
  toIfMatch,
  getAccount,
  postAccountTerminal,
  postOperator,
  postOperatorOperatorIdAccounts,
  getReportDailyLedger,
  deleteAccountAccountId,
  getClientClientIdFiadoStatement,
  getReceivableTransactionId,
  getReportChequesOpenAging,
  getTransaction,
} from '@loto/api';
import { addDays, parseCalendarDate } from '@loto/core';
import {
  finishSyntheticSession,
  joinBranch,
  operationalFixture,
  productLogin,
  startSyntheticSession,
  submitSyntheticCount,
  type OperationalFixture,
} from './operational-fixtures';
import { approveFixture, branchClock, createPlan } from './operational-proof-helpers';
import { bindStatement, cardReceipt, importThroughPage, lockThrough, ofx } from './reports-helpers';
const readReceipt = getBankReceiptReceiptId;

const plus = (date: string, days: number) => addDays(parseCalendarDate(date)!, days) as string;
const br = (date: string) => date.split('-').reverse().join('/');
const monthOf = (date: string) => ({
  year: Number(date.slice(0, 4)),
  month: Number(date.slice(5, 7)),
});

async function audit(form: import('@playwright/test').Locator, reason: string) {
  await form.getByLabel('Motivo', { exact: true }).fill(reason);
  await form.getByLabel('Evidência', { exact: true }).fill(`Evidência sintética: ${reason}`);
}

/** Counts requests matching `match` while `run` executes. */
async function dispatches(
  page: Page,
  match: (request: Request) => boolean,
  run: () => Promise<void>,
) {
  let count = 0;
  const listener = (request: Request) => {
    if (match(request)) count++;
  };
  page.on('request', listener);
  try {
    await run();
  } finally {
    page.off('request', listener);
  }
  return count;
}
const isPost = (fragment: string) => (request: Request) =>
  request.method() === 'POST' && request.url().includes(fragment);

/**
 * A branch whose first operational month is the prior month: one approved session on day 5 of
 * that month (created under the fixture branch clock, which is then restored).
 */
/** Sets the session's special fee close field; the item values stay as they are. */
async function setSpecialFee(
  f: OperationalFixture,
  sessionId: string,
  actor: OperationalFixture['operator'],
  value: number,
) {
  const review = (await getSessionSessionIdReview(sessionId, { client: actor.client })).data;
  await putSessionSessionIdItems(
    sessionId,
    {
      items: review.items
        .filter((row) => !row.isCashVarianceProduct)
        .map((row) => ({ productId: row.productId, value: 0 })),
      closeFields: [{ field: 'SpecialFee', value }],
    },
    { 'If-Match': toIfMatch(review.version) },
    { client: actor.client },
  );
}

/**
 * Confers and submits a recalled session whose cash count did not change, stating that the count
 * still represents the drawer, as the server requires after a recall.
 */
async function resubmitUnchangedCount(sessionId: string, actor: OperationalFixture['manager']) {
  let review = (await getSessionSessionIdReview(sessionId, { client: actor.client })).data;
  const conferred = (
    await postSessionSessionIdConferir(
      sessionId,
      {
        confirmationToken: review.count.confirmationToken,
        countRevision: review.count.countRevision,
        ledgerRevision: review.count.ledgerRevision,
        openingRevision: review.count.openingRevision,
        confirmCountStillObserved: true,
      },
      { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(review.version) },
      { client: actor.client },
    )
  ).data;
  review = (await getSessionSessionIdReview(sessionId, { client: actor.client })).data;
  await postSessionSessionIdSubmit(
    sessionId,
    {
      attemptId: conferred.attempt.id,
      countRevision: review.count.countRevision,
      ledgerRevision: review.count.ledgerRevision,
      openingRevision: review.count.openingRevision,
    },
    { 'If-Match': toIfMatch(review.version) },
    { client: actor.client },
  );
}

async function priorMonthFixture(name: string, before?: (f: OperationalFixture) => Promise<void>) {
  const realToday = (await operationalFixture(`${name}-anchor`)).today;
  const oldDay = `${plus(`${realToday.slice(0, 7)}-01`, -1).slice(0, 7)}-05`;
  await branchClock(oldDay);
  let f: OperationalFixture;
  try {
    f = await operationalFixture(name);
    const old = await startSyntheticSession(f);
    await submitSyntheticCount(f, old.id, f.operator, 0);
    await branchClock(oldDay, '12:01');
    await finishSyntheticSession(f, old.id);
    await approveFixture(f, old.id);
    if (before) await before(f);
  } finally {
    await branchClock(null);
  }
  f.today = realToday;
  return { f, oldDay, prior: monthOf(oldDay) };
}

/** Answers matching GET reads with 503 until the returned function is called. */
async function failReads(page: Page, match: (url: URL) => boolean, status = 503) {
  const matcher = (url: URL) => match(url);
  const handler = (routed: import('@playwright/test').Route) =>
    routed.request().method() === 'GET'
      ? routed.fulfill({ status, body: '{"errorMessages":["Indisponível"]}' })
      : routed.continue();
  await page.route(matcher, handler);
  return () => page.unroute(matcher, handler);
}

/** Makes every report read stale for react-query and asks the page to refetch on focus. */
async function staleRefetch(page: Page) {
  await page.waitForTimeout(31_000);
  await page.evaluate(() => {
    // TanStack Query's focus manager listens for visibilitychange on window.
    window.dispatchEvent(new Event('visibilitychange'));
  });
}

test('[B12] a deep link pairing another bank import is not actionable', async ({ page }) => {
  const f = await operationalFixture('B12-banks');
  await startSyntheticSession(f);
  const receipt = await cardReceipt(f, 50, 'B12-banks');
  const bindingA = await bindStatement(f);
  const bankB = (await postAccountBank({ name: 'Banco B B12' }, { client: f.owner.client })).data;
  await postBankStatementAccountBinding(
    {
      bankAccountId: bankB.id,
      bankIdentity: '998',
      accountIdentity: `SINTB${f.branch.branchId.slice(0, 5)}`,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.verifier.client },
  );
  const content = ofx(bindingA.bankIdentity, bindingA.accountIdentity, f.today, f.today, [
    { date: f.today, amount: '50.00', fitId: 'B12-A-1' },
  ]);
  const importA = (
    await postBankStatementImport(
      {
        accountBindingId: bindingA.id,
        bankAccountId: f.bank.id,
        bankIdentity: bindingA.bankIdentity,
        accountIdentity: bindingA.accountIdentity,
        contentBase64: Buffer.from(content, 'latin1').toString('base64'),
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    )
  ).data;
  await test.step('assert: bank B with bank A import shows a mismatch and sends no proposal or confirmation', async () => {
    const sent = await dispatches(
      page,
      (request) =>
        isPost('/bank-statement/propose')(request) || isPost('/bank-statement/confirm')(request),
      async () => {
        await productLogin(
          page,
          f,
          f.manager,
          `/gestao/conferencia-extrato?conta=${bankB.id}&extrato=${importA.id}`,
        );
        await expect(
          page.getByText('Este extrato foi importado para outra conta bancária ou identificação.'),
        ).toBeVisible();
        await expect(page.getByRole('button', { name: /^Buscar correspondências/ })).toHaveCount(0);
        await expect(page.locator('[data-testid^="statement-line-"]')).toHaveCount(0);
        await expect(page.getByRole('table', { name: 'Linhas do extrato importado' })).toHaveCount(
          0,
        );
      },
    );
    expect(sent).toBe(0);
  });
  await test.step('assert: the same import under its own bank is reviewable', async () => {
    await page.goto(
      `${f.base}/gestao/conferencia-extrato?conta=${f.bank.id}&extrato=${importA.id}`,
    );
    await expect(page.getByRole('table', { name: 'Linhas do extrato importado' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Buscar correspondências', exact: true }),
    ).toBeEnabled();
  });
  await test.step('api: no match, receipt pending, import belongs to bank A', async () => {
    const statement = (await getBankStatementId(importA.id, { client: f.verifier.client })).data;
    expect(statement.bankAccountId).toBe(f.bank.id);
    expect(statement.lines.filter((line) => line.matched)).toHaveLength(0);
    expect(
      (await getBankReceiptReceiptId(receipt.id, { client: f.verifier.client })).data.status,
    ).toBe('Pending');
  });
});

test('[B13] a fee revision on one of two selections refuses all until an explicit reproposal', async ({
  page,
}) => {
  const f = await operationalFixture('B13-fee');
  await startSyntheticSession(f);
  const receipts = [
    await cardReceipt(f, 30, 'B13-fee-0', { fee: 0 }),
    await cardReceipt(f, 40, 'B13-fee-1', { fee: 0 }),
  ];
  const binding = await bindStatement(f);
  await productLogin(page, f, f.manager, `/gestao/conferencia-extrato?conta=${f.bank.id}`);
  const importId = await importThroughPage(
    page,
    'b13-fee.ofx',
    ofx(binding.bankIdentity, binding.accountIdentity, f.today, f.today, [
      { date: f.today, amount: '30.00', fitId: 'B13-F-30' },
      { date: f.today, amount: '40.00', fitId: 'B13-F-40' },
    ]),
  );
  const lines = (await getBankStatementId(importId, { client: f.verifier.client })).data.lines;
  await page.getByRole('button', { name: 'Buscar correspondências', exact: true }).click();
  for (const line of lines)
    await page.getByTestId(`statement-line-${line.id}`).getByRole('radio').nth(1).check();
  await page.getByLabel('Data do lançamento da conferência').fill(br(f.today));
  await test.step('assert: revising one receipt fee makes the two-line confirmation fail atomically', async () => {
    const latest = (await readReceipt(receipts[1]!.id, { client: f.verifier.client })).data;
    await postCardSettlementFeeEvidence(
      {
        batchId: latest.cardBatchId!,
        receiptVersion: latest.version,
        expectedFeeEvidenceVersion: latest.feeEvidenceVersion,
        confirmedFee: 0,
        basis: 'Extrato revisado',
        evidence: 'Taxa zero reconfirmada com outro documento',
        reason: 'Revisão de evidência da taxa',
        occurredOn: latest.occurredOn.slice(0, 10),
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    );
    await page.getByRole('button', { name: 'Revisar 2 conferência(s)' }).click();
    await page.getByRole('button', { name: 'Confirmar conferência', exact: true }).click();
    await expect(
      page.getByText('Nenhuma linha foi conferida. Um comprovante ou linha mudou desde a busca.'),
    ).toBeVisible();
  });
  await test.step('assert: the refused selection stays readable and nothing more is dispatched before reproposal', async () => {
    const sent = await dispatches(page, isPost('/bank-statement/confirm'), async () => {
      for (const line of lines) {
        const radios = page.getByTestId(`statement-line-${line.id}`).getByRole('radio');
        await expect(radios.nth(1)).toBeChecked();
        await expect(radios.nth(1)).toBeDisabled();
      }
      await expect(
        page.getByRole('button', { name: 'Confirmar conferência', exact: true }),
      ).toHaveCount(0);
      const review = page.getByRole('button', { name: 'Revisar 2 conferência(s)' });
      await expect(review).toBeDisabled();
      await review.click({ force: true });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
    });
    expect(sent).toBe(0);
    for (const receipt of receipts)
      expect(
        (await getBankReceiptReceiptId(receipt.id, { client: f.verifier.client })).data.status,
      ).toBe('Pending');
  });
  await test.step('assert: an explicit reproposal allows a fresh selection and confirmation', async () => {
    await Promise.all([
      page.waitForResponse(
        (response) => response.url().includes('/bank-statement/propose') && response.ok(),
      ),
      page.getByRole('button', { name: 'Buscar correspondências novamente', exact: true }).click(),
    ]);
    for (const line of lines)
      await page.getByTestId(`statement-line-${line.id}`).getByRole('radio').nth(1).check();
    await page.getByRole('button', { name: 'Revisar 2 conferência(s)' }).click();
    await page.getByRole('button', { name: 'Confirmar conferência', exact: true }).click();
    await expect(page.getByText('2 conferência(s) registrada(s).')).toBeVisible();
  });
  await test.step('api: both receipts confirmed once by the explicit second confirmation', async () => {
    const after = (await getBankStatementId(importId, { client: f.verifier.client })).data.lines;
    expect(after.filter((line) => line.matched)).toHaveLength(2);
    for (const receipt of receipts)
      expect(
        (await getBankReceiptReceiptId(receipt.id, { client: f.verifier.client })).data.status,
      ).toBe('Confirmed');
  });
});

test('[B13] a failed required read keeps the open confirmation from being sent', async ({
  page,
}) => {
  const f = await operationalFixture('B13-read');
  await startSyntheticSession(f);
  const receipt = await cardReceipt(f, 30, 'B13-read', { fee: 0 });
  const binding = await bindStatement(f);
  await productLogin(page, f, f.manager, `/gestao/conferencia-extrato?conta=${f.bank.id}`);
  const importId = await importThroughPage(
    page,
    'b13-read.ofx',
    ofx(binding.bankIdentity, binding.accountIdentity, f.today, f.today, [
      { date: f.today, amount: '30.00', fitId: 'B13-R-30' },
    ]),
  );
  const line = (await getBankStatementId(importId, { client: f.verifier.client })).data.lines[0]!;
  await page.getByRole('button', { name: 'Buscar correspondências', exact: true }).click();
  await page.getByTestId(`statement-line-${line.id}`).getByRole('radio').nth(1).check();
  await page.getByLabel('Data do lançamento da conferência').fill(br(f.today));
  await page.getByRole('button', { name: 'Revisar 1 conferência(s)' }).click();
  const confirm = page.getByRole('button', { name: 'Confirmar conferência', exact: true });
  await expect(confirm).toBeEnabled();
  await test.step('assert: a failed statement refresh disables the open confirmation and sends nothing', async () => {
    const restore = await failReads(page, (url) =>
      url.pathname.endsWith(`/bank-statement/${importId}`),
    );
    const sent = await dispatches(page, isPost('/bank-statement/confirm'), async () => {
      await page.getByRole('button', { name: 'Atualizar extrato', exact: true }).click();
      await expect(
        page.getByText(
          'Não foi possível atualizar o extrato ou a identificação da conta. Nada pode ser conferido até uma nova leitura.',
        ),
      ).toBeVisible();
      await expect(confirm).toBeDisabled();
      await confirm.click({ force: true });
      await page.waitForTimeout(500);
    });
    expect(sent).toBe(0);
    await restore();
  });
  await test.step('assert: after a successful read the same confirmation is sent once', async () => {
    const sent = await dispatches(page, isPost('/bank-statement/confirm'), async () => {
      await page.getByRole('button', { name: 'Atualizar extrato', exact: true }).click();
      await expect(confirm).toBeEnabled();
      await confirm.click();
      await expect(page.getByText('1 conferência(s) registrada(s).')).toBeVisible();
    });
    expect(sent).toBe(1);
  });
  await test.step('api: the receipt was confirmed exactly once by the explicit confirmation', async () => {
    expect(
      (await getBankReceiptReceiptId(receipt.id, { client: f.verifier.client })).data.status,
    ).toBe('Confirmed');
    const lines = (await getBankStatementId(importId, { client: f.verifier.client })).data.lines;
    expect(lines.filter((row) => row.matched)).toHaveLength(1);
  });
});

test('[B05] whole-filter totals, means and minimums keep each field its own server digits', async ({
  page,
}) => {
  test.setTimeout(480_000);
  // 170 official counts near the per-entry cap: 169 at 900000000000.00 and one a cent higher. The
  // 16-digit total is past the 15 digits a double always keeps, and the mean 900000000000.0000588…
  // parses to the same double as the minimum, so each field must keep its own text.
  const entries = 170;
  // Onboarding creates at most 30 terminals; the rest are added through the account API.
  const f = await operationalFixture('B05-cap', 30);
  const onboarded = new Set(f.cashboxes.map((box) => box.id));
  for (let index = onboarded.size; index < entries; index++) {
    const account = (
      await postAccountTerminal(
        { name: `Caixa de prova ${index + 1}`, createTabAccount: false },
        { client: f.owner.client },
      )
    ).data;
    await postOperatorOperatorIdAccounts(
      f.owner.operatorId!,
      { accountId: account.id },
      { client: f.owner.client },
    );
  }
  const accounts = (await getAccount({ client: f.owner.client })).data.accounts;
  f.cashboxes.push(
    ...accounts.filter((account) => account.type === 'Terminal' && !onboarded.has(account.id)),
  );
  expect(f.cashboxes.filter((box) => box.type === 'Terminal')).toHaveLength(entries);
  // The owner's test session renews itself; one official count per terminal.
  for (let index = 0; index < entries; index++) {
    const session = await startSyntheticSession(f, f.owner, index);
    await submitSyntheticCount(
      f,
      session.id,
      f.owner,
      index === 0 ? 900_000_000_000.01 : 900_000_000_000,
    );
  }
  const literals = (body: string) => {
    const read = (key: string) => new RegExp(`"${key}":\\s*(-?\\d+(?:\\.\\d+)?)`).exec(body)![1]!;
    return {
      total: read('totalVariance'),
      mean: read('meanVariance'),
      max: read('maxVariance'),
      min: read('minVariance'),
    };
  };
  const display = (literal: string) => {
    const [whole, fraction = ''] = literal.replace('-', '').split('.');
    const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return `${literal.startsWith('-') ? '−' : '+'}R$\u00a0${grouped},${fraction.padEnd(2, '0')}`;
  };
  const digits = (literal: string) => literal.replace(/[-.]/g, '').replace(/^0+/, '').length;
  const collide = (figures: ReturnType<typeof literals>) => {
    expect(digits(figures.total)).toBeGreaterThan(15);
    expect(digits(figures.mean)).toBeGreaterThan(15);
    expect(Number(figures.mean)).toBe(Number(figures.min));
    expect(display(figures.mean)).not.toBe(display(figures.min));
  };
  const answer = (path: string) =>
    page.waitForResponse(
      (candidate) =>
        candidate.url().includes(path) && candidate.request().method() === 'GET' && candidate.ok(),
    );
  const figure = (scope: ReturnType<typeof page.locator>, label: string) =>
    scope
      .locator('div', { hasText: new RegExp(`^${label}`) })
      .locator('dd')
      .first();
  await productLogin(page, f, f.manager, `/relatorios/diferencas?de=${f.today}&ate=${f.today}`);
  await test.step('assert: the cash-variance total, mean, maximum and minimum are each their own server decimal', async () => {
    // The first load must have answered, or its response is the one caught and the reload discards it.
    await expect(page.getByTestId('variance-total')).toBeVisible();
    const [response] = await Promise.all([answer('/report/cash-variance'), page.reload()]);
    const figures = literals(await response.text());
    collide(figures);
    const report = page.locator('dl[aria-label="Totais das diferenças oficiais"]');
    await expect(page.getByTestId('variance-total').locator('dd').first()).toHaveText(
      display(figures.total),
    );
    await expect(page.getByTestId('variance-mean').locator('dd').first()).toHaveText(
      display(figures.mean),
    );
    await expect(figure(report, 'Maior')).toHaveText(display(figures.max));
    await expect(figure(report, 'Menor')).toHaveText(display(figures.min));
  });
  await test.step('assert: the Dashboard month total, mean, maximum and minimum are each their own server decimal', async () => {
    const [response] = await Promise.all([
      answer('/report/management-overview'),
      page.goto(`${f.base}/relatorios/dashboard`),
    ]);
    const figures = literals(/"cashVariance":\{[^}]*\}/.exec(await response.text())![0]);
    collide(figures);
    const month = page.locator('dl[aria-label="Diferença de caixa do mês"]');
    await expect(figure(month, 'Total')).toHaveText(display(figures.total));
    await expect(figure(month, 'Média')).toHaveText(display(figures.mean));
    await expect(figure(month, 'Maior')).toHaveText(display(figures.max));
    await expect(figure(month, 'Menor')).toHaveText(display(figures.min));
  });
  await test.step('api: 170 official attempts whose mean and minimum parse to the same double', async () => {
    const api = (
      await getReportCashVariance(
        { DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(api.submittedCount + api.approvedCount + api.rejectedCount).toBe(entries);
    expect(api.minVariance).toBe(900_000_000_000);
    expect(api.meanVariance).toBe(api.minVariance);
    expect(api.maxVariance).toBe(900_000_000_000.01);
  });
});

test('[B06] month lock confirmation requires fresh successful reads and closes when they fail or change', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { f, prior } = await priorMonthFixture('B06-reads');
  const route = `/relatorios/fechamento-mensal/${prior.year}/${prior.month}`;
  const reconciliation = (url: string) =>
    url.includes(`/report/monthly-reconciliation/${prior.year}/${prior.month}`);
  const settingRead = (url: string) => new URL(url).pathname.endsWith('/setting');
  const lockPosts = isPost('/setting/lock-month');
  const dialog = page.getByRole('dialog');
  await productLogin(page, f, f.manager, route);
  await expect(page.getByText('Pronto para bloquear')).toBeVisible();
  await test.step('assert: a failed readiness or settings refresh before confirmation opens nothing', async () => {
    const sent = await dispatches(page, lockPosts, async () => {
      for (const failing of [reconciliation, settingRead]) {
        const restore1 = await failReads(page, (url) => failing(url.toString()));
        await page.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
        await page.waitForTimeout(1_000);
        await expect(dialog).toHaveCount(0);
        await restore1();
        await page.reload();
        await expect(page.getByText('Pronto para bloquear')).toBeVisible();
      }
    });
    expect(sent).toBe(0);
  });
  await test.step('assert: a failed read during confirmation closes it without sending', async () => {
    const sent = await dispatches(page, lockPosts, async () => {
      await page.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      await expect(dialog).toBeVisible();
      const restore2 = await failReads(page, (url) => reconciliation(url.toString()));
      await staleRefetch(page);
      await expect(dialog).toHaveCount(0);
      await expect(
        page.getByText('A prontidão ou as configurações mudaram ou não puderam ser lidas.', {
          exact: false,
        }),
      ).toBeVisible();
      await restore2();
    });
    expect(sent).toBe(0);
  });
  await test.step('assert: a settings change during confirmation invalidates the reviewed version', async () => {
    await page.reload();
    const sent = await dispatches(page, lockPosts, async () => {
      await page.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      await expect(dialog).toBeVisible();
      const setting = (await getSetting({ client: f.verifier.client })).data;
      await putSetting(
        { personalShortageThreshold: 7 },
        { 'If-Match': toIfMatch(setting.version) },
        { client: f.verifier.client },
      );
      await staleRefetch(page);
      await expect(dialog).toHaveCount(0);
    });
    expect(sent).toBe(0);
  });
  await test.step('assert: with fresh reads the explicit lock succeeds once', async () => {
    await page.reload();
    const sent = await dispatches(page, lockPosts, async () => {
      await page.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      await dialog.getByRole('button', { name: 'Bloquear mês', exact: true }).click();
      await expect(page.getByText('Mês bloqueado')).toBeVisible();
    });
    expect(sent).toBe(1);
  });
  await test.step('api: lock date advanced only by the explicit confirmation', async () => {
    const setting = (await getSetting({ client: f.verifier.client })).data;
    expect(setting.lockDate.slice(0, 7)).toBe(
      `${prior.year}-${String(prior.month).padStart(2, '0')}`,
    );
    expect(setting.personalShortageThreshold).toBe(7);
  });
});

test('[B06] a past missing-close blocker opens its own day and returns to the same blocker', async ({
  page,
}) => {
  const { f, oldDay, prior } = await priorMonthFixture('B06-missing');
  const day = Number(oldDay.slice(8, 10));
  const account = f.cashboxes[0]!;
  // No supported write creates session-less cashbox rows (only legacy history does), so the
  // blocker is injected into the real report response; the resolver and return are real.
  await page.route(
    (url) => url.toString().includes(`/report/monthly-reconciliation/${prior.year}/${prior.month}`),
    async (routed) => {
      const response = await routed.fetch();
      const body = await response.json();
      body.lockReady = false;
      body.blockers = [
        ...body.blockers,
        { type: 'MissingExpectedClose', day, accountId: account.id, accountName: account.name },
      ];
      await routed.fulfill({ response, json: body });
    },
  );
  const route = `/relatorios/fechamento-mensal/${prior.year}/${prior.month}`;
  await productLogin(page, f, f.manager, route);
  const id = `blocker-MissingExpectedClose-${oldDay}-${account.id}`;
  await test.step('assert: the resolver is the blocked day ledger, never today session start', async () => {
    const link = page.locator(`#${id}`);
    await expect(link).toHaveText('Ver lançamentos sem sessão');
    await expect(page.locator('[data-blocker="MissingExpectedClose"]')).toContainText(
      'Nenhum comando cria um fechamento para eles',
    );
    await link.focus();
    await link.click();
    await expect(page).toHaveURL(
      new RegExp(`/transacoes\\?status=Active&de=${oldDay}&ate=${oldDay}&conta=${account.id}`),
    );
    await expect(page).not.toHaveURL(/fechamentos\/abrir/);
  });
  await test.step('assert: the explicit return reopens the same month with focus on the same blocker', async () => {
    await page
      .getByRole('navigation', { name: 'Você está em' })
      .getByRole('link', { name: 'Fechamento mensal', exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`${route}$`));
    await expect(page.locator(`#${id}`)).toBeFocused();
  });
  await test.step('api: the real report for that month is unchanged and the month stays unlocked', async () => {
    const report = (
      await getReportMonthlyReconciliationYearMonth(prior.year, prior.month, {
        client: f.verifier.client,
      })
    ).data;
    expect(report.isMonthLocked).toBe(false);
    expect((await getSetting({ client: f.verifier.client })).data.lockDate.slice(0, 7)).not.toBe(
      `${prior.year}-${String(prior.month).padStart(2, '0')}`,
    );
  });
});

test('[B02] the compact header return restores the filtered ledger, its rows and focus', async ({
  page,
}) => {
  const f = await operationalFixture('B02-return');
  await startSyntheticSession(f);
  for (const value of [7, 9, 11])
    await postTransaction(
      { date: f.today, value, accountId: f.cashboxes[0]!.id, transactionTypeId: f.cashType.id },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    );
  const account = f.cashboxes[0]!.id;
  const route = `/relatorios/movimento?conta=${account}&de=${f.today}&ate=${f.today}`;
  await page.setViewportSize({ width: 375, height: 850 });
  await productLogin(page, f, f.manager, route);
  const rows = page.getByRole('link', { name: /^Abrir transação / });
  let target = '';
  await test.step('assert: a ledger row opens its transaction through the client navigation', async () => {
    await expect(rows).toHaveCount(3);
    const link = rows.nth(1);
    target = (await link.getAttribute('href'))!;
    await link.focus();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${target.split('/').at(-1)}$`));
  });
  await test.step('assert: the visible compact return reopens the same account, dates, rows and focus', async () => {
    const back = page.getByRole('link', { name: 'Voltar para Movimento da conta', exact: true });
    await expect(back).toBeVisible();
    await back.click();
    await expect(page).toHaveURL(
      new RegExp(`/relatorios/movimento\\?conta=${account}&de=${f.today}&ate=${f.today}$`),
    );
    await expect(page.getByText('Escolha uma conta para ver o movimento.')).toHaveCount(0);
    await expect(rows).toHaveCount(3);
    await expect(page.locator(`a[href="${target}"]`)).toBeFocused();
  });
  await test.step('api: the ledger still reads the same three rows', async () => {
    const ledger = (
      await getReportDailyLedger(
        { AccountId: account, DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(ledger.totalCount).toBe(3);
  });
});

test('[B08] operator activity opens the authorized operator summary and returns with focus', async ({
  page,
}) => {
  const f = await operationalFixture('B08-operator');
  await startSyntheticSession(f);
  for (const value of [12, 8])
    await postTransaction(
      { date: f.today, value, accountId: f.cashboxes[0]!.id, transactionTypeId: f.cashType.id },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    );
  const operatorId = f.operator.operatorId!;
  const summary = (
    await getReportOperatorSummary(
      { OperatorId: operatorId, DateFrom: f.today, DateTo: f.today },
      { client: f.verifier.client },
    )
  ).data;
  await productLogin(page, f, f.manager, '/relatorios/dashboard');
  await test.step('assert: the Dashboard links to the operator summary and to no placeholder', async () => {
    await expect(page.locator('section[aria-labelledby]').first()).toBeVisible();
    // Category/type configuration is a later Web milestone: the Dashboard states it instead of linking to a placeholder.
    await expect(
      page.locator('section[aria-labelledby] a[href*="/gestao/categorias"]'),
    ).toHaveCount(0);
    const link = page.locator(`#operator-${operatorId}`);
    await link.focus();
    await link.click();
    await expect(page).toHaveURL(
      new RegExp(`/gestao/operadores/${operatorId}/transacoes\\?de=${f.today}&ate=${f.today}$`),
    );
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Registros do operador');
    await expect(page.locator('main header')).toContainText(
      `${summary.operatorName} · ${br(f.today)} a ${br(f.today)}`,
    );
    await expect(page.getByTestId('report-scope')).toHaveText(`padrão — hoje (${br(f.today)})`);
    await expect(page.getByTestId('operator-count').locator('dd').first()).toHaveText(
      String(summary.totalTransactionCount),
    );
    await expect(page.getByRole('table', { name: 'Registros por categoria' })).toContainText(
      summary.byCategory[0]!.categoryName,
    );
    await expect(page.locator('#operator-ledger')).toHaveAttribute(
      'href',
      new RegExp(`/transacoes\\?operador=${operatorId}&de=${f.today}&ate=${f.today}`),
    );
  });
  await test.step('assert: the explicit return restores the Dashboard focus on the same operator', async () => {
    await page
      .getByRole('navigation', { name: 'Você está em' })
      .getByRole('link', { name: 'Dashboard', exact: true })
      .click();
    await expect(page).toHaveURL(/\/relatorios\/dashboard/);
    await expect(page.locator(`#operator-${operatorId}`)).toBeFocused();
  });
  await test.step('api: the operator summary counts the real registrations', async () => {
    expect(summary.totalTransactionCount).toBeGreaterThanOrEqual(2);
    expect(summary.totalInValue).toBeGreaterThanOrEqual(20);
  });
});

test('[B08] period reports state where type classification lives instead of linking to it', async ({
  page,
}) => {
  const f = await operationalFixture('B08-types');
  const { year, month } = monthOf(f.today);
  const limit =
    'A classificação de tipos é feita em Cadastros › Categorias e tipos, que ainda não está disponível na web.';
  const categoryLinks = page.locator('main a[href*="/gestao/categorias"]');
  await productLogin(page, f, f.manager, `/relatorios/financeiro-mensal/${year}/${month}`);
  await test.step('assert: the monthly financial report explains classification without an unavailable action', async () => {
    await page.getByText('Sobre as classificações').click();
    await expect(page.getByText(limit)).toBeVisible();
    await expect(categoryLinks).toHaveCount(0);
  });
  await page.goto(`${f.base}/relatorios/a-receber`);
  await test.step('assert: upcoming settlements offer no unavailable configuration action', async () => {
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await expect(categoryLinks).toHaveCount(0);
  });
  await test.step('api: the reports read for this branch and month', async () => {
    const { getReportMonthlyFinancialYearMonth, getReportUpcomingSettlements } =
      await import('@loto/api');
    expect(
      (await getReportMonthlyFinancialYearMonth(year, month, { client: f.verifier.client })).status,
    ).toBe(200);
    const upcoming = await getReportUpcomingSettlements(
      { DueDateFrom: f.today, DueDateTo: plus(f.today, 30), Page: 1, PageSize: 10 },
      { client: f.verifier.client },
    );
    expect(upcoming.status).toBe(200);
    if (!upcoming.data.isConfigured) await expect(page.getByText(limit)).toBeVisible();
  });
});

test('[B09] bank position states what the API reports, not pending receipts', async ({ page }) => {
  const f = await operationalFixture('B09-bank');
  await productLogin(page, f, f.manager, '/relatorios/resultado-por-classe');
  await test.step('assert: an empty branch shows an unproven position without claiming pending receipts', async () => {
    await expect(page.getByText(/Posição bancária: não comprovada/)).toBeVisible();
    await expect(page.getByText('há comprovantes pendentes')).toHaveCount(0);
  });
  await test.step('api: the API reports the position incomplete for an empty branch', async () => {
    const { getReportFinancialResult } = await import('@loto/api');
    const { year, month } = monthOf(f.today);
    const data = (
      await getReportFinancialResult(
        { Year: year, Month: month, Page: 1, PageSize: 10 },
        { client: f.verifier.client },
      )
    ).data;
    expect(data.bankPositionComplete).toBe(false);
    expect(data.totalCount).toBe(0);
  });
});

test('[B15] a locked pay original is corrected in the open month and revised again', async ({
  page,
}) => {
  let originalId = '';
  const { f, oldDay, prior } = await priorMonthFixture('B15-locked', async (fixture) => {
    // Runs under the prior-month branch clock: fixture.today is the old day here.
    const category = (
      await postPeoplePayCategory(
        {
          name: 'Adicional B15L',
          kind: 'Addition',
          postedOn: fixture.today,
          reason: 'Categoria',
          evidence: 'Evidência sintética',
        },
        { 'Idempotency-Key': randomUUID() },
        { client: fixture.verifier.client },
      )
    ).data;
    originalId = (
      await postPeoplePayItem(
        {
          operatorId: fixture.operator.operatorId!,
          categoryId: category.id,
          sourceMonth: `${fixture.today.slice(0, 7)}-01`,
          sourceDate: fixture.today,
          amount: 50,
          kind: 'Addition',
          postedOn: fixture.today,
          reason: 'Adicional original',
          evidence: 'Evidência sintética',
        },
        { 'Idempotency-Key': randomUUID() },
        { client: fixture.verifier.client },
      )
    ).data.id;
  });
  await lockThrough(f, prior.year, prior.month);
  const operatorId = f.operator.operatorId!;
  const current = monthOf(f.today);
  await productLogin(
    page,
    f,
    f.manager,
    `/relatorios/funcionarios/${operatorId}?ano=${prior.year}&mes=${prior.month}`,
  );
  await test.step('assert: the locked original offers an open-period correction and its receipt stays visible', async () => {
    const row = page.getByTestId(`pay-item-${originalId}`);
    await row.getByRole('button', { name: 'Corrigir no período aberto' }).click();
    const form = page.getByRole('form', { name: 'Revisar item de pagamento' });
    await expect(form).toContainText(`origem ${br(oldDay)}`);
    await expect(form).toContainText('O mês de origem está bloqueado.');
    await form.getByLabel('Valor (R$)').fill('60');
    await audit(form, 'Correção do adicional bloqueado');
    await form.getByRole('button', { name: 'Salvar revisão' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('confirmed-receipt')).toContainText(
      'Revisão do item de pagamento confirmado pelo servidor',
    );
  });
  await test.step('assert: the open-month correction row is revised again from its own statement', async () => {
    await page.goto(
      `${f.base}/relatorios/funcionarios/${operatorId}?ano=${current.year}&mes=${current.month}`,
    );
    const correction = (await getPeoplePayItem({ client: f.verifier.client })).data.find(
      (row) => row.previousId === originalId,
    )!;
    const row = page.getByTestId(`pay-item-${correction.id}`);
    await row.getByRole('button', { name: 'Revisar ou cancelar' }).click();
    const form = page.getByRole('form', { name: 'Revisar item de pagamento' });
    await form.getByLabel('Valor (R$)').fill('70');
    await audit(form, 'Segunda revisão da correção');
    const save = form.getByRole('button', { name: 'Salvar revisão' });
    await expect(save).toBeEnabled();
    await save.click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('confirmed-receipt')).toBeVisible();
  });
  await test.step('api: one chain 50 → 60 → 70, source month kept, posted in the open month', async () => {
    const items = (await getPeoplePayItem({ client: f.verifier.client })).data.filter(
      (row) => row.operatorId === operatorId,
    );
    expect(items).toHaveLength(3);
    const second = items.find((row) => row.previousId === originalId)!;
    const third = items.find((row) => row.previousId === second.id)!;
    expect([
      items.find((row) => row.id === originalId)!.amount,
      second.amount,
      third.amount,
    ]).toEqual([50, 60, 70]);
    for (const row of [second, third]) {
      expect(row.sourceMonth.slice(0, 7)).toBe(oldDay.slice(0, 7));
      expect(row.postedOn.slice(0, 10)).toBe(f.today);
    }
    const locked = (
      await getReportEmployeeStatement(
        { OperatorId: operatorId, Year: prior.year, Month: prior.month },
        { client: f.verifier.client },
      )
    ).data;
    expect(locked.isLockedPeriod).toBe(true);
  });
});

test('[B15] a publication divergence links to its session and clears only after official resubmission', async ({
  page,
}) => {
  const f = await operationalFixture('B15-divergence');
  const operatorId = f.operator.operatorId!;
  const { year, month } = monthOf(f.today);
  const first = `${f.today.slice(0, 7)}-01`;
  const last = plus(`${plus(first, 32).slice(0, 7)}-01`, -1);
  await postPeopleCommissionRule(
    {
      operatorId,
      effectiveFrom: first,
      effectiveTo: last,
      ratePercent: 10,
      includeBolaoFee: true,
      includeSpecialFee: false,
      includeExplicitSources: false,
      enabled: true,
      postedOn: f.today,
      reason: 'Regra sobre tarifa de bolão',
      evidence: 'Evidência sintética',
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.verifier.client },
  );
  await postPeoplePayCategory(
    {
      name: 'Comissão B15D',
      kind: 'Addition',
      postedOn: f.today,
      reason: 'Categoria',
      evidence: 'Evidência sintética',
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.verifier.client },
  );
  const type = (
    await postTransactionType(
      {
        name: 'Serviço B15D',
        categoryId: f.cashType.categoryId,
        financialClass: 'CaixaAndClientMoney',
      },
      { client: f.verifier.client },
    )
  ).data;
  const session = await startSyntheticSession(f);
  const row = (
    await postTransaction(
      { date: f.today, value: 100, accountId: f.cashboxes[0]!.id, transactionTypeId: type.id },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    )
  ).data;
  await submitSyntheticCount(f, session.id, f.operator, 0);
  await putTransactionTypeTransactionTypeId(
    type.id,
    {
      name: type.name,
      monthlyFinancialRole: 'BolaoServiceFee',
      financialClass: 'ShopFeesAndIncome',
    },
    { client: f.verifier.client },
  );
  const candidates = (
    await getTransactionTypeIdReclassificationCandidates(
      type.id,
      { DateFrom: f.today, DateTo: f.today },
      { client: f.verifier.client },
    )
  ).data;
  const candidate = candidates.rows.find((item) => item.transactionId === row.id)!;
  await postTransactionTypeIdReclassify(
    type.id,
    {
      dateFrom: f.today,
      dateTo: f.today,
      reason: 'Reclassificação explícita sintética',
      rows: [{ transactionId: row.id, version: candidate.version }],
    },
    { client: f.verifier.client },
  );
  const statementRoute = `/relatorios/funcionarios/${operatorId}?ano=${year}&mes=${month}`;
  await productLogin(page, f, f.manager, statementRoute);
  await test.step('assert: the blocked proposal names the transaction and links its session resolver', async () => {
    await expect(page.getByTestId('commission-state')).toContainText('proposta indisponível');
    await expect(
      page.getByRole('link', { name: 'Abrir a transação reclassificada' }),
    ).toHaveAttribute('href', new RegExp(`/transacoes/${row.id}$`));
    await page
      .getByRole('link', {
        name: 'Desfazer envio, conferir e reenviar: sessão da transação reclassificada',
      })
      .click();
    await expect(page).toHaveURL(new RegExp(`/fechamentos/${session.id}$`));
  });
  await test.step('assert: after the official resubmission the statement publishes the corrected proposal', async () => {
    // The submitted close is withdrawn on its own page; the count is then conferred and resent.
    await page.getByRole('button', { name: 'Desfazer envio' }).click();
    await expect
      .poll(
        async () =>
          (await getSessionSessionIdReview(session.id, { client: f.manager.client })).data.status,
      )
      .toBe('Draft');
    await submitSyntheticCount(f, session.id, f.manager, 0);
    await page
      .getByRole('navigation', { name: 'Você está em' })
      .getByRole('link', { name: 'Demonstrativo do funcionário', exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(statementRoute.replace('?', '\\?')));
    await page.reload();
    await expect(page.getByTestId('commission-state')).toContainText('proposta R$ 10,00');
    await expect(
      page.getByRole('link', { name: /sessão da transação reclassificada$/ }),
    ).toHaveCount(0);
  });
  await test.step('assert: the published proposal is registered only explicitly', async () => {
    const form = page.getByRole('form', { name: 'Registrar comissão proposta' });
    await form.getByLabel('Categoria do adicional').selectOption({ label: 'Comissão B15D' });
    await audit(form, 'Comissão publicada');
    await form.getByRole('button', { name: 'Registrar comissão de R$ 10,00' }).click();
    await expect(
      page.getByText('Comissão deste mês já registrada como item de pagamento.'),
    ).toBeVisible();
  });
  await test.step('api: complete published commission, one recorded item and no divergence', async () => {
    const statement = (
      await getReportEmployeeStatement(
        { OperatorId: operatorId, Year: year, Month: month },
        { client: f.verifier.client },
      )
    ).data;
    expect(statement.commission.completeness).toBe('Complete');
    expect(statement.commission.missingInputs).toEqual([]);
    expect(statement.commission.recordedSourceMonthAmount).toBe(10);
    const items = (await getPeoplePayItem({ client: f.verifier.client })).data.filter(
      (item) => item.operatorId === operatorId,
    );
    expect(items).toHaveLength(1);
    expect(items[0]!.commissionCalculationId).toBe(statement.commission.calculationId);
  });
});

test('[B16] a fee republished later is allocated from its earlier statement against the current revision', async ({
  page,
}) => {
  const realToday = (await operationalFixture('B16-current-anchor')).today;
  const oldDay = `${plus(`${realToday.slice(0, 7)}-01`, -1).slice(0, 7)}-05`;
  const prior = monthOf(oldDay);
  await branchClock(oldDay);
  let f: OperationalFixture;
  let sessionId = '';
  try {
    f = await operationalFixture('B16-current');
    const session = await startSyntheticSession(f);
    sessionId = session.id;
    await setSpecialFee(f, session.id, f.operator, 30);
    await submitSyntheticCount(f, session.id, f.operator, 0);
  } finally {
    await branchClock(null);
  }
  f.today = realToday;
  const operatorId = f.operator.operatorId!;
  const feeAt = async () =>
    (
      await getReportEmployeeStatement(
        { OperatorId: operatorId, Year: prior.year, Month: prior.month },
        { client: f.verifier.client },
      )
    ).data.specialDraws.fees[0]!;
  // Republished this month: recalled, a new special fee and an official resubmission.
  await postSessionSessionIdRecall(sessionId, { client: f.manager.client });
  await setSpecialFee(f, sessionId, f.manager, 40);
  await resubmitUnchangedCount(sessionId, f.manager);
  const republished = await feeAt();
  const name = 'Sorteio atual B16';
  await postPeopleSpecialDraw(
    {
      name,
      modality: 'Especial',
      contest: 'C16',
      periodFrom: `${prior.year}-${String(prior.month).padStart(2, '0')}-01`,
      periodTo: plus(f.today, 20),
      prize: 1000,
      postedOn: f.today,
      reason: 'Sorteio sintético',
      evidence: 'Evidência sintética: sorteio',
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.manager.client },
  );
  await productLogin(
    page,
    f,
    f.manager,
    `/relatorios/funcionarios/${operatorId}?ano=${prior.year}&mes=${prior.month}`,
  );
  await test.step('assert: the earlier statement shows the published fee and allocates its current revision', async () => {
    expect(republished.revision).toBe(1);
    expect(republished.currentRevision).toBeGreaterThan(1);
    expect(republished.currentValue).toBe(40);
    const row = page.getByTestId(`special-fee-${republished.sessionFieldEffectId}`);
    await expect(row).toContainText('R$ 30,00 · revisão 1');
    await expect(row).toContainText(`Atual: R$ 40,00 · revisão ${republished.currentRevision}`);
    await row.getByRole('button', { name: 'Distribuir tarifa' }).click();
    const form = page.getByRole('form', { name: 'Distribuir tarifa' });
    await expect(form).toContainText(`R$ 40,00 (revisão ${republished.currentRevision})`);
    await form.getByLabel('Sorteio').selectOption({ label: `${name} · C16` });
    await form.getByLabel('Valor distribuído (R$)').fill('15');
    await audit(form, 'Alocação da revisão atual');
    await form.getByRole('button', { name: 'Distribuir tarifa' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('confirmed-receipt')).toContainText(
      'Distribuição confirmada pelo servidor',
    );
  });
  await test.step('api: the allocation references the current revision and counts against it', async () => {
    const allocation = (
      await getPeopleSpecialDrawAllocation({ client: f.verifier.client })
    ).data.find((row) => row.sessionFieldEffectId === republished.sessionFieldEffectId)!;
    expect(allocation.sourceRevision).toBe(republished.currentRevision);
    expect(allocation.amount).toBe(15);
    const after = await feeAt();
    expect(after.currentAllocatedAmount).toBe(15);
    expect(after.revision).toBe(1);
  });
});

test('[B17] hour bank receipt survives failed reads, stale revision refused, history and return context', async ({
  page,
}) => {
  const f = await operationalFixture('B17-receipt');
  const operatorId = f.operator.operatorId!;
  const { year, month } = monthOf(f.today);
  await postPeopleHourBankEntry(
    {
      operatorId,
      kind: 'Opening',
      sourceDate: f.today,
      signedHours: 4,
      externalIdentity: 'ANCORA-B17R',
      postedOn: f.today,
      reason: 'Saldo inicial',
      evidence: 'Evidência sintética',
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.verifier.client },
  );
  const cutoff = f.today.slice(8, 10) === '01' ? f.today : `${f.today.slice(0, 7)}-01`;
  const statementRoute = `/relatorios/funcionarios/${operatorId}?ano=${year}&mes=${month}&corte=${cutoff}&pagina=2`;
  await productLogin(page, f, f.manager, statementRoute);
  await test.step('assert: the hour-bank link keeps the cutoff and its return restores cutoff, page and focus', async () => {
    const link = page.locator('#open-hour-bank');
    await expect(link).toHaveAttribute('href', new RegExp(`corte=${cutoff}`));
    await link.focus();
    await link.click();
    await expect(page).toHaveURL(
      new RegExp(`/banco-de-horas\\?ano=${year}&mes=${month}&corte=${cutoff}`),
    );
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`corte=${cutoff}`));
    // One visible return at 375 px: the header's compact origin, no second link to the statement.
    await page.setViewportSize({ width: 375, height: 850 });
    const statementLinks = page.locator(`main a[href*="/relatorios/funcionarios/${operatorId}?"]`);
    await expect(statementLinks.filter({ visible: true })).toHaveCount(1);
    await page
      .getByRole('link', { name: 'Voltar para Demonstrativo do funcionário', exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`corte=${cutoff}&pagina=2$`));
    await expect(page.locator('#open-hour-bank')).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator('#open-hour-bank').click();
    await expect(page).toHaveURL(/banco-de-horas/);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`corte=${cutoff}&pagina=2$`));
    await page.goto(
      `${f.base}/relatorios/funcionarios/${operatorId}/banco-de-horas?ano=${year}&mes=${month}`,
    );
  });
  await test.step('assert: opened without a statement origin at 375 px, the header names the employee and status', async () => {
    const statement = (
      await getReportEmployeeStatement(
        { OperatorId: operatorId, Year: year, Month: month, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    await page.setViewportSize({ width: 375, height: 850 });
    const header = page.getByRole('heading', { level: 1, name: 'Banco de horas' }).locator('../..');
    await expect(header).toContainText(
      `${statement.operatorName}${statement.operatorActive ? '' : ' · Inativo'} · `,
    );
    await page.setViewportSize({ width: 1280, height: 720 });
  });
  let adjustments = 0;
  await test.step('assert: a confirmed adjustment stays visible while both reads fail', async () => {
    const failing = (url: URL) =>
      url.pathname.endsWith('/people/hour-bank-entry') ||
      url.pathname.endsWith('/report/hour-bank');
    await page.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
    await form.getByLabel('Tipo').selectOption('Adjustment');
    await form.getByLabel('Data de origem').fill(br(f.today));
    await form.getByLabel('Horas (com sinal)').fill('1,5');
    await audit(form, 'Ajuste com leituras indisponíveis');
    const restore3 = await failReads(page, (url) => failing(url));
    const sent = await dispatches(page, isPost('/people/hour-bank-entry'), async () => {
      await form.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
      await expect(form).toHaveCount(0);
      await expect(page.getByTestId('confirmed-receipt')).toContainText(
        `Ajuste de horas de +1,5 h em ${br(f.today)} confirmado pelo servidor`,
      );
      await page.waitForTimeout(1_000);
      await expect(page.getByTestId('confirmed-receipt')).toBeVisible();
    });
    expect(sent).toBe(1);
    await restore3();
    adjustments = (await getPeopleHourBankEntry({ client: f.verifier.client })).data.filter(
      (entry) => entry.operatorId === operatorId && entry.kind === 'Adjustment',
    ).length;
    expect(adjustments).toBe(1);
  });
  await test.step('assert: a revision from a stale version is refused and history shows the real revision', async () => {
    await page.reload();
    const entry = (await getPeopleHourBankEntry({ client: f.verifier.client })).data.find(
      (item) => item.operatorId === operatorId && item.kind === 'Adjustment',
    )!;
    await page
      .getByTestId(`hour-entry-${entry.id}`)
      .getByRole('button', { name: 'Revisar ou cancelar' })
      .click();
    const form = page.getByRole('form', { name: 'Revisar lançamento de horas' });
    await postPeopleHourBankEntryIdRevision(
      entry.id,
      {
        operatorId,
        kind: 'Adjustment',
        sourceDate: f.today,
        signedHours: 2,
        externalIdentity: entry.externalIdentity,
        postedOn: f.today,
        reason: 'Revisão concorrente',
        evidence: 'Evidência sintética',
        previousId: entry.id,
      },
      { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(entry.version) },
      { client: f.verifier.client },
    );
    await form.getByLabel('Horas (com sinal)').fill('3');
    await audit(form, 'Revisão desatualizada');
    await form.getByRole('button', { name: 'Salvar revisão' }).click();
    await expect(form.getByRole('alert').first()).toBeVisible();
    await form.getByRole('button', { name: 'Fechar' }).click();
    await page.reload();
    await expect(page.getByRole('table', { name: 'Lançamentos atuais' })).toContainText(
      '1 revisão(ões)',
    );
    await expect(page.getByRole('table', { name: 'Lançamentos atuais' })).toContainText('+2 h');
  });
  await test.step('api: one adjustment chain revised once, no stale write', async () => {
    const entries = (await getPeopleHourBankEntry({ client: f.verifier.client })).data.filter(
      (entry) => entry.operatorId === operatorId && entry.kind === 'Adjustment',
    );
    expect(entries).toHaveLength(2);
    expect(entries.find((entry) => entry.previousId)!.signedHours).toBe(2);
    expect(entries.some((entry) => entry.signedHours === 3)).toBe(false);
  });
});

test('[B17] hour bank names the employee without the statement and blocks entries when nobody is identified', async ({
  page,
}) => {
  const f = await operationalFixture('B17-identity');
  const operatorId = f.operator.operatorId!;
  const { year, month } = monthOf(f.today);
  const opening = (person: string, externalIdentity: string) =>
    postPeopleHourBankEntry(
      {
        operatorId: person,
        kind: 'Opening',
        sourceDate: f.today,
        signedHours: 4,
        externalIdentity,
        postedOn: f.today,
        reason: 'Saldo inicial',
        evidence: 'Evidência sintética',
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    );
  await opening(operatorId, 'ANCORA-B17I');
  const inactive = (
    await postOperator({ name: 'Pessoa desligada B17' }, { client: f.owner.client })
  ).data;
  await opening(inactive.id, 'ANCORA-B17X');
  await deleteOperatorOperatorId(inactive.id, { client: f.owner.client });
  const name = (
    await getReportEmployeeStatement(
      { OperatorId: operatorId, Year: year, Month: month, Page: 1, PageSize: 50 },
      { client: f.verifier.client },
    )
  ).data.operatorName;
  const route = (person: string) =>
    `/relatorios/funcionarios/${person}/banco-de-horas?ano=${year}&mes=${month}`;
  const statementRead = (url: URL) => url.pathname.endsWith('/report/employee-statement');
  const employeeRead = (url: URL) => /\/operator\/[0-9a-f-]{36}$/.test(url.pathname);
  const header = page.getByRole('heading', { level: 1, name: 'Banco de horas' }).locator('../..');
  const register = page.getByRole('button', { name: 'Registrar lançamento', exact: true });
  const revise = page.getByRole('button', { name: 'Revisar', exact: true });
  const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
  const problem = page.getByText(/Não foi possível identificar o funcionário/);
  await productLogin(page, f, f.manager, '/relatorios/funcionarios');
  await page.setViewportSize({ width: 375, height: 850 });
  await test.step('assert: at 375 px a refused statement read keeps the name and the editor available', async () => {
    const restore = await failReads(page, statementRead, 409);
    await page.goto(`${f.base}${route(operatorId)}`);
    await expect(header).toContainText(`${name} · `);
    await expect(problem).toHaveCount(0);
    await register.click();
    await expect(form).toBeVisible();
    await restore();
  });
  await test.step('assert: an identity failure keeps the name and the open draft', async () => {
    await form.getByLabel('Horas (com sinal)').fill('1,5');
    const restore = await failReads(page, (url) => statementRead(url) || employeeRead(url), 409);
    const refused = page.waitForResponse(
      (response) => statementRead(new URL(response.url())) && response.status() === 409,
      { timeout: 60_000 },
    );
    await staleRefetch(page);
    await refused;
    await expect(header).toContainText(`${name} · `);
    await expect(form.getByLabel('Horas (com sinal)')).toHaveValue('1,5');
    await restore();
  });
  await test.step('assert: with no identity read the error is visible, every editor is blocked and retry restores them', async () => {
    const restore = await failReads(page, (url) => statementRead(url) || employeeRead(url), 409);
    await page.reload();
    await expect(problem).toBeVisible();
    await expect(page.getByTestId('closing-balance')).toBeVisible();
    await expect(header).not.toContainText(name);
    await expect(register).toBeDisabled();
    await expect(revise).toBeDisabled();
    await expect(form).toHaveCount(0);
    const retry = page.getByRole('button', { name: 'Tentar novamente' });
    const refusedAgain = page.waitForResponse(
      (response) => statementRead(new URL(response.url())) && response.status() === 409,
    );
    await retry.click();
    await refusedAgain;
    await expect(retry).toBeFocused();
    await expect(register).toBeDisabled();
    await restore();
    await retry.click();
    await expect(header).toContainText(`${name} · `);
    await expect(problem).toHaveCount(0);
    await expect(revise).toBeEnabled();
    await register.click();
    await expect(form).toBeVisible();
  });
  await test.step('assert: an inactive employee is named as inactive by the statement, or blocked without it', async () => {
    await page.goto(`${f.base}${route(inactive.id)}`);
    await expect(header).toContainText('Pessoa desligada B17 · Inativo · ');
    await expect(register).toBeEnabled();
    const restore = await failReads(page, statementRead, 409);
    await page.reload();
    await expect(problem).toBeVisible();
    await expect(register).toBeDisabled();
    await restore();
  });
  await test.step('api: no entry was recorded while the identity was failing', async () => {
    const rows = (await getPeopleHourBankEntry({ client: f.verifier.client })).data;
    expect(rows.filter((row) => row.operatorId === operatorId)).toHaveLength(1);
    expect(rows.filter((row) => row.operatorId === inactive.id)).toHaveLength(1);
  });
});

test('[B02] a deactivated cashbox keeps its history readable and says it is inactive', async ({
  page,
}) => {
  const f = await operationalFixture('B02-inactive', 2);
  const closed = f.cashboxes[1]!;
  const session = await startSyntheticSession(f, f.operator, 1);
  for (const value of [6, 4])
    await postTransaction(
      { date: f.today, value, accountId: closed.id, transactionTypeId: f.cashType.id },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    );
  await submitSyntheticCount(f, session.id, f.operator, 10);
  await finishSyntheticSession(f, session.id);
  await approveFixture(f, session.id);
  await deleteAccountAccountId(closed.id, { client: f.owner.client });
  const route = `/relatorios/movimento?conta=${closed.id}&de=${f.today}&ate=${f.today}`;
  await productLogin(page, f, f.manager, route);
  const rows = page.getByRole('link', { name: /^Abrir transação / });
  await test.step('assert: the inactive source opens by address with its totals, badge and rows', async () => {
    await expect(page.getByRole('heading', { name: `${closed.name} Inativa` })).toBeVisible();
    await expect(page.getByTestId('total-in').locator('dd').first()).toContainText('10,00');
    await expect(rows).toHaveCount(2);
  });
  await test.step('assert: the filter keeps the source and names it outside the current options', async () => {
    await expect(page.getByLabel('Conta', { exact: true })).toHaveValue(closed.id);
    await expect(page.getByTestId('report-scope')).toContainText(
      `${closed.name} (fora das opções atuais)`,
    );
  });
  await test.step('assert: a historical row opens and returns to the same inactive source', async () => {
    const link = rows.first();
    const href = (await link.getAttribute('href'))!;
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${href.split('/').at(-1)}$`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`conta=${closed.id}`));
    await expect(rows).toHaveCount(2);
  });
  await test.step('api: the account left the active list and its ledger still reads both rows', async () => {
    const active = (await getAccount({ client: f.verifier.client })).data.accounts;
    expect(active.some((row) => row.id === closed.id)).toBe(false);
    const ledger = (
      await getReportDailyLedger(
        { AccountId: closed.id, DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(ledger.accountActive).toBe(false);
    expect(ledger.totalIn).toBe(10);
    expect(ledger.totalCount).toBe(2);
  });
});

test('[B04] plan cheques follow deposit, return, re-presentation and conversion from the report', async ({
  page,
}) => {
  const f = await operationalFixture('B04-plan');
  await startSyntheticSession(f);
  await productLogin(page, f, f.operator, '/transacoes/cheque-pre-datado/novo');
  await createPlan(page, f, true);
  await expect
    .poll(
      async () =>
        (await getTransaction({ Status: 'Active', PageSize: 100 }, { client: f.verifier.client }))
          .data.totalCount,
    )
    .toBe(2);
  const report = `/relatorios/cheques?posicao=${f.today}`;
  await productLogin(page, f, f.manager, report);
  const total = page.getByTestId('cheque-total').locator('dd').first();
  const group = page.getByRole('list', { name: 'Grupos de cheques' }).getByRole('listitem').first();
  const installments = page.getByRole('link', { name: /^Abrir parcela, vencimento/ });
  /** Opens the first listed installment from the report and returns its transaction id. */
  const openFirst = async () => {
    await page.getByText('Ver parcelas', { exact: true }).click();
    const id = (await installments.first().getAttribute('href'))!.split('/').at(-1)!;
    await installments.first().click();
    await expect(page).toHaveURL(new RegExp(`/transacoes/${id}$`));
    return id;
  };
  const state = async (id: string, expected: string) =>
    expect
      .poll(
        async () =>
          (await getReceivableTransactionId(id, undefined, { client: f.verifier.client })).data
            .chequeState,
      )
      .toBe(expected);
  /** The screen's own return to the same report. */
  const backToReport = async () => {
    await page
      .getByRole('navigation', { name: 'Você está em' })
      .getByRole('link', { name: 'Cheques em aberto', exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/relatorios/cheques\\?posicao=${f.today}`));
  };
  let cheque = '';
  await test.step('assert: one plan group lists both open installments', async () => {
    await expect(total).toContainText('20,00');
    await expect(group).toContainText('Plano de cheques');
    await expect(group).toContainText('2/2 parcelas em aberto');
  });
  await test.step('assert: a deposited installment leaves the plan total', async () => {
    cheque = await openFirst();
    await page.getByLabel('Destino do cheque').selectOption(f.bank.id);
    await page.getByRole('button', { name: 'Depositar cheque inteiro', exact: true }).click();
    await state(cheque, 'Deposited');
    await backToReport();
    await expect(total).toContainText('10,00');
    await expect(group).toContainText('1/2 parcelas em aberto');
  });
  await test.step('assert: the returned and the re-presented cheque are open in the plan again', async () => {
    await page.goto(`${f.base}/transacoes/${cheque}`);
    await page.getByLabel('Motivo da devolução').fill('Devolução sintética comprovada');
    await page.getByRole('button', { name: 'Cheque devolvido', exact: true }).click();
    await state(cheque, 'Returned');
    await page.goto(`${f.base}${report}`);
    await expect(total).toContainText('20,00');
    await expect(group).toContainText('2/2 parcelas em aberto');
    expect(await openFirst()).toBe(cheque);
    await page.getByRole('button', { name: 'Reapresentar', exact: true }).click();
    await state(cheque, 'AwaitingRedeposit');
    await backToReport();
    await expect(total).toContainText('20,00');
    await expect(group).toContainText('2/2 parcelas em aberto');
  });
  await test.step('assert: a converted cheque leaves the report for the fiado balance', async () => {
    await openFirst();
    await page.getByLabel('Destino do cheque').selectOption(f.bank.id);
    await page.getByRole('button', { name: 'Depositar cheque inteiro', exact: true }).click();
    await state(cheque, 'Deposited');
    await page.getByLabel('Motivo da devolução').fill('Segunda devolução sintética');
    await page.getByRole('button', { name: 'Cheque devolvido', exact: true }).click();
    await state(cheque, 'Returned');
    await page.getByLabel('Conta fiado para conversão').selectOption(f.cashboxes[0]!.tabAccountId!);
    await page.getByRole('button', { name: 'Converter em fiado', exact: true }).click();
    await state(cheque, 'ConvertedToFiado');
    await backToReport();
    await expect(total).toContainText('10,00');
    await expect(group).toContainText('1/2 parcelas em aberto');
    await page.goto(`${f.base}/relatorios/saldo-fiado`);
    await expect(page.getByTestId('total-debt').locator('dd').first()).toContainText('10,00');
  });
  await test.step('api: two deposits, one converted debt and the second installment still open', async () => {
    const value = (
      await getReceivableTransactionId(cheque, undefined, { client: f.verifier.client })
    ).data;
    expect(value.depositAttempts).toBe(2);
    const aging = (
      await getReportChequesOpenAging(
        { AsOfDate: f.today, CutoffBasis: 'Posted', Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(aging.outstandingTotal).toBe(10);
    expect(aging.items).toHaveLength(1);
    expect(aging.items[0]!.openRowCount).toBe(1);
    expect(aging.items[0]!.rows.some((row) => row.transactionId === cheque)).toBe(false);
    expect(
      (
        await getClientClientIdFiadoStatement(f.customer.id, undefined, {
          client: f.verifier.client,
        })
      ).data.outstandingTotal,
    ).toBe(10);
  });
});

test('[B05] a failed variance read is unknown, never zero or current', async ({ page }) => {
  const f = await operationalFixture('B05-failed');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id, f.operator, 5);
  const total = page.getByTestId('variance-total');
  const stale = page.getByText('A atualização falhou. Dados anteriores — desatualizados.');
  const isReport = (url: URL) => url.pathname.endsWith('/report/cash-variance');
  const recover = await failReads(page, isReport);
  await productLogin(page, f, f.manager, `/relatorios/diferencas?de=${f.today}&ate=${f.today}`);
  await test.step('assert: the first failed read shows no figure, only the failure and a retry', async () => {
    await expect(
      page.getByText('Não foi possível carregar as diferenças de caixa.', { exact: true }),
    ).toBeVisible();
    await expect(total).toHaveCount(0);
    await expect(page.getByTestId('variance-counts')).toHaveCount(0);
    await expect(page.getByRole('main')).not.toContainText('R$');
  });
  await test.step('assert: the retry shows the official difference', async () => {
    await recover();
    await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
    await expect(total.locator('dd').first()).toContainText('5,00');
    await expect(stale).toHaveCount(0);
  });
  await test.step('assert: a failed refresh keeps the figure marked out of date until a retry succeeds', async () => {
    const again = await failReads(page, isReport);
    await staleRefetch(page);
    await expect(stale).toBeVisible();
    await expect(total.locator('dd').first()).toContainText('5,00');
    await again();
    await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
    await expect(stale).toHaveCount(0);
    await expect(total.locator('dd').first()).toContainText('5,00');
  });
  await test.step('api: the report total is the one shown', async () => {
    const api = (
      await getReportCashVariance(
        { DateFrom: f.today, DateTo: f.today, Page: 1, PageSize: 50 },
        { client: f.verifier.client },
      )
    ).data;
    expect(Math.abs(api.totalVariance)).toBe(5);
    expect(api.submittedCount).toBe(1);
  });
});

test('[B18] a response that arrives after a branch switch changes nothing in the new branch', async ({
  page,
}) => {
  const a = await operationalFixture('B18-first');
  const b = await operationalFixture('B18-second');
  await joinBranch(b, a.manager, 'Manager');
  const hourBank = (f: OperationalFixture) =>
    `/relatorios/funcionarios/${f.operator.operatorId}/banco-de-horas`;
  const entriesOf = async (f: OperationalFixture) =>
    (await getPeopleHourBankEntry({ client: f.verifier.client })).data;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  let settled = 0;
  const posts: string[] = [];
  page.on('request', (request) => {
    if (isPost('/people/hour-bank-entry')(request))
      posts.push(request.headers()['x-loto-branch'] ?? '');
  });
  await postPeopleHourBankEntry(
    {
      operatorId: a.operator.operatorId!,
      kind: 'Opening',
      sourceDate: a.today,
      signedHours: 0,
      externalIdentity: 'B18-ANCORA',
      postedOn: a.today,
      reason: 'Saldo inicial declarado',
      evidence: 'Evidência sintética',
    },
    { 'Idempotency-Key': randomUUID() },
    { client: a.verifier.client },
  );
  await productLogin(page, a, a.manager, hourBank(a));
  await expect(page.getByTestId('closing-balance')).toBeVisible();
  // Held at the browser edge: the write the first branch already confirmed, then every later
  // read of the first branch's reports.
  await page.route('**/bff/api/**', async (route) => {
    const request = route.request();
    const isWrite = isPost('/people/hour-bank-entry')(request);
    const isFirstBranchReport =
      posts.length > 0 &&
      request.url().includes('/bff/api/report/') &&
      request.headers()['x-loto-branch'] === a.branch.branchId;
    if (!isWrite && !isFirstBranchReport) return route.continue();
    const response = await route.fetch();
    held++;
    await gate;
    // The document that asked is gone; the late answer has nowhere to land.
    await route.fulfill({ response }).catch(() => undefined);
    settled++;
  });
  await test.step('assert: the command is confirmed by the server while its answer is still on the way', async () => {
    await page.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    const form = page.getByRole('form', { name: 'Registrar lançamento de horas' });
    await form.getByLabel('Tipo').selectOption('Adjustment');
    await form.getByLabel('Data de origem').fill(br(a.today));
    await form.getByLabel('Identificação externa (opcional)').fill('B18-TROCA');
    await form.getByLabel('Horas (com sinal)').fill('2');
    await audit(form, 'Lançamento antes da troca');
    await form.getByRole('button', { name: 'Registrar lançamento', exact: true }).click();
    await expect.poll(() => held).toBeGreaterThan(0);
  });
  await test.step('assert: the late answer reaches no screen, editor or request of the other branch', async () => {
    await page.getByRole('button', { name: 'Trocar filial', exact: true }).click();
    await page.getByRole('button', { name: /b18-second-.*Gerente/ }).click();
    await expect(page).toHaveURL(new RegExp(`/f/${b.branch.branchId}/`));
    await page.goto(`${b.base}${hourBank(b)}`);
    await expect(page.getByTestId('closing-balance')).toBeVisible();
    release();
    await expect.poll(() => settled).toBe(held);
    await page.waitForTimeout(500);
    const main = page.getByRole('main');
    await expect(main).not.toContainText('B18-TROCA');
    await expect(main).not.toContainText('Resultado não confirmado');
    await expect(page.getByRole('form', { name: 'Registrar lançamento de horas' })).toHaveCount(0);
    await expect(page.getByText('Nenhum lançamento.', { exact: false })).toBeVisible();
    expect(posts).toEqual([a.branch.branchId]);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  await test.step('assert: the first branch reads its confirmed entry again, without a second send', async () => {
    await page.goto(`${a.base}${hourBank(a)}`);
    await expect(page.getByRole('main')).toContainText('B18-TROCA');
    expect(posts).toHaveLength(1);
  });
  await test.step('api: one entry in the first branch and none in the second', async () => {
    expect((await entriesOf(a)).map((row) => row.externalIdentity).sort()).toEqual([
      'B18-ANCORA',
      'B18-TROCA',
    ]);
    expect(await entriesOf(b)).toHaveLength(0);
  });
});

test('[B02] report filters name each applied value and clear to the defaults', async ({ page }) => {
  const f = await operationalFixture('B02-filters');
  const { year, month } = monthOf(f.today);
  const before = plus(f.today, -1);
  const otherMonth = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  const monthly = `ano=${otherMonth.year}&mes=${otherMonth.month}`;
  const person = f.operator.operatorId!;
  const changed: [route: string, query: string, applied: string][] = [
    [`/relatorios/dashboard`, monthly, ` de ${otherMonth.year}`],
    [
      '/relatorios/movimento',
      `conta=${f.cashboxes[0]!.id}&de=${before}&ate=${f.today}`,
      `${f.cashboxes[0]!.name} · ${br(before)} a ${br(f.today)} · padrão — 50 por página`,
    ],
    [
      '/relatorios/saldo-fiado',
      `cliente=${f.customer.id}`,
      `${f.customer.name} · padrão — hoje (${br(f.today)})`,
    ],
    [
      '/relatorios/fiado-por-idade',
      `posicao=${before}`,
      `posição em ${br(before)} · padrão — todos os clientes, todas as contas, 50 por página`,
    ],
    [
      '/relatorios/cheques',
      'base=Occurred',
      `padrão — hoje (${br(f.today)}), todas as contas, todos os clientes`,
    ],
    ['/relatorios/a-receber', 'instrumento=Cheque', 'Cheque · padrão — próximos 14 dias'],
    [
      '/relatorios/diferencas',
      `de=${before}&ate=${f.today}&conta=${f.cashboxes[0]!.id}`,
      f.cashboxes[0]!.name,
    ],
    ['/relatorios/resultado-por-classe', monthly, 'todas as classes'],
    ['/relatorios/diferencas-por-pessoa', `operador=${person}`, 'padrão — '],
    [`/relatorios/funcionarios/${person}`, monthly, 'padrão — posição mais recente do período'],
    [
      `/relatorios/funcionarios/${person}/banco-de-horas`,
      monthly,
      'padrão — posição mais recente do período',
    ],
    [
      `/gestao/operadores/${person}/transacoes`,
      `de=${before}&ate=${f.today}`,
      `${br(before)} a ${br(f.today)}`,
    ],
  ];
  await productLogin(page, f, f.manager, '/relatorios/dashboard');
  const scope = page.getByTestId('report-scope');
  const clear = page.getByRole('button', { name: 'Limpar filtros', exact: true });
  await test.step('assert: every report names its applied values and offers a way back to the defaults', async () => {
    for (const [route, query, applied] of changed) {
      await page.goto(`${f.base}${route}?${query}`);
      await expect(scope, route).toContainText(applied);
      await expect(clear, route).toBeVisible();
      await clear.click();
      await expect(clear, route).toHaveCount(0);
      await expect(scope, route).toContainText('padrão — ');
      await expect(page.getByRole('button', { name: 'Ver', exact: true }), route).toBeFocused();
    }
  });
  await test.step('assert: clearing the ledger keeps its required account', async () => {
    await page.goto(
      `${f.base}/relatorios/movimento?conta=${f.cashboxes[0]!.id}&de=${before}&ate=${f.today}`,
    );
    await clear.click();
    await expect(scope).toHaveText(
      `${f.cashboxes[0]!.name} · padrão — hoje (${br(f.today)}), 50 por página`,
    );
    await expect(page.getByLabel('Conta', { exact: true })).toHaveValue(f.cashboxes[0]!.id);
  });
  await test.step('api: the cleared ledger is the default one-day read', async () => {
    const ledger = (
      await getReportDailyLedger(
        {
          AccountId: f.cashboxes[0]!.id,
          DateFrom: f.today,
          DateTo: f.today,
          Page: 1,
          PageSize: 50,
        },
        { client: f.verifier.client },
      )
    ).data;
    expect(ledger.dateFrom.slice(0, 10)).toBe(f.today);
    await expect(page.locator('main header')).toContainText(`${br(f.today)} a ${br(f.today)}`);
  });
});
