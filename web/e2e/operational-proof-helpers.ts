import { randomUUID } from 'node:crypto';
import { writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import {
  getBranchUsers,
  putBranchUsersBranchUserIdRole,
  getSessionSessionIdReview,
  getTransaction,
  toIfMatch,
  postSessionSessionIdApprove,
  type Role,
} from '@loto/api';
import { addDays, parseCalendarDate } from '@loto/core';
import { readState } from './stack';
import { branchSlot, putBranchSlot, sessionCookies } from './helpers';
import type { OperationalFixture, OperationalActor } from './operational-fixtures';

export const dayAfter = (date: string, days: number) => addDays(parseCalendarDate(date)!, days);
export async function branchClock(day: string | null, time = '12:00') {
  const state = await readState();
  const file = state.clockFile;
  if (
    !file ||
    path.dirname(file) !== state.owned.directory ||
    path.basename(file) !== 'branch-clock.txt' ||
    !['127.0.0.1', 'localhost'].includes(new URL(state.apiUrl).hostname) ||
    !state.owned.containers.some((name) => name.startsWith('loto-web-m2-e2e-db-'))
  )
    throw new Error('Temporal proof requires the guarded owned fixture host.');
  if (day !== null && !parseCalendarDate(day)) throw new Error('Invalid explicit fixture date.');
  const pending = `${file}.pending`;
  await writeFile(pending, day === null ? 'real' : `${day}T${time}:00.0000000-03:00`, {
    mode: 0o600,
  });
  await rename(pending, file);
}
export async function changeRole(f: OperationalFixture, actor: OperationalActor, role: Role) {
  const users = (await getBranchUsers({ client: f.owner.client })).data.branchUsers;
  const row = users.find((x) => x.userId === actor.userId)!;
  return putBranchUsersBranchUserIdRole(row.id, { role }, { client: f.owner.client });
}
export async function approveFixture(f: OperationalFixture, id: string) {
  const row = (await getSessionSessionIdReview(id, { client: f.verifier.client })).data;
  return postSessionSessionIdApprove(
    id,
    { mode: 'Independent' },
    { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(row.version) },
    { client: f.verifier.client },
  );
}
export async function fillCount(page: Page, f: OperationalFixture, id: string, cash = '0') {
  const review = (await getSessionSessionIdReview(id, { client: f.verifier.client })).data;
  await page.goto(`${f.base}/fechamentos/${id}`);
  for (const row of review.items.filter((x) => !x.isCashVarianceProduct))
    await page
      .getByLabel(`Fechamento · ${row.productName}`, { exact: true })
      .fill(row.productName === 'Dinheiro' ? cash : '0');
  await page.getByRole('button', { name: 'Conferir', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
  await page.getByRole('button', { name: 'Enviar para aprovação', exact: true }).click();
  await expect
    .poll(
      async () => (await getSessionSessionIdReview(id, { client: f.verifier.client })).data.status,
    )
    .toBe('Submitted');
}
export async function createPlan(
  page: Page,
  f: OperationalFixture,
  finalize = false,
  dueBasis = f.today,
) {
  await page.goto(`${f.base}/transacoes/cheque-pre-datado/novo`);
  await page.getByLabel('Tipo de cheque', { exact: true }).selectOption(f.chequeType.id);
  await page.getByLabel('Conta', { exact: true }).selectOption(f.cashboxes[0]!.id);
  await page.getByLabel('Cliente', { exact: true }).selectOption(f.customer.id);
  await page.getByLabel('Valor total', { exact: true }).fill('20,00');
  for (const index of [1, 2]) {
    await page
      .getByLabel(`Vencimento da parcela ${index} (AAAA-MM-DD)`)
      .fill(dayAfter(dueBasis, index));
    await page.getByLabel(`Valor da parcela ${index}`, { exact: true }).fill('10,00');
  }
  await page.getByRole('checkbox', { name: 'Conferi e aceito este plano de parcelas.' }).check();
  await page.getByRole('button', { name: 'Salvar plano como rascunho', exact: true }).click();
  const link = page.getByRole('link', { name: 'Abrir plano salvo', exact: true });
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  await link.click();
  await expect(page).toHaveURL(/cheque-pre-datado\/[0-9a-f-]{36}$/);
  if (finalize) await page.getByRole('button', { name: 'Finalizar plano', exact: true }).click();
  return href!;
}
export async function activeTransactions(f: OperationalFixture) {
  return (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.items;
}
/** The real 401/renewal path, keeping the signed scope and branch slot generation. */
export async function renewThroughBrowser(page: Page, f: OperationalFixture) {
  const context = page.context();
  const before = await sessionCookies(context, f.state);
  const slot = branchSlot(before, f.branch.branchId)!;
  const identity = JSON.parse(
    Buffer.from(before['__Host-loto-meta']!.value, 'base64url').toString(),
  );
  const forged = [
    { alg: 'HS256', typ: 'JWT' },
    { exp: Math.floor(Date.now() / 1000) + 3600 },
    'refused',
  ]
    .map((x) => (typeof x === 'string' ? x : Buffer.from(JSON.stringify(x)).toString('base64url')))
    .join('.');
  await putBranchSlot(context, f.state, f.branch.branchId, { token: forged });
  const result = await page.evaluate(
    async ({ branch, scope }) => {
      const response = await fetch('/bff/api/branch/current', {
        headers: { 'x-loto-bff': '1', 'x-loto-branch': branch, 'x-loto-scope': scope },
      });
      return { status: response.status, renewed: response.headers.get('x-loto-session') };
    },
    { branch: f.branch.branchId, scope: `${identity.scope}.${slot.gen}` },
  );
  expect(result).toEqual({ status: 200, renewed: 'renewed' });
  const after = await sessionCookies(context, f.state);
  expect(after['__Host-loto-rt']!.value).not.toBe(before['__Host-loto-rt']!.value);
  expect(branchSlot(after, f.branch.branchId)!.gen).toBe(slot.gen);
}

export async function keyboardReach(page: Page, target: import('@playwright/test').Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 250; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Keyboard focus did not reach the product control.');
}
export async function keyboardType(
  page: Page,
  target: import('@playwright/test').Locator,
  value: string,
) {
  await expect(target).toBeEditable();
  await keyboardReach(page, target);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(value);
  await page.keyboard.press('Tab');
}
export async function keyboardPress(
  page: Page,
  target: import('@playwright/test').Locator,
  key = 'Enter',
) {
  await expect(target).toBeEnabled();
  await keyboardReach(page, target);
  await page.keyboard.press(key);
}
export async function keyboardSelect(
  page: Page,
  target: import('@playwright/test').Locator,
  value: string,
) {
  await expect(target).toBeEnabled();
  await expect(target.locator(`option[value="${value}"]`)).toHaveCount(1);
  await keyboardReach(page, target);
  const label = (await target.locator(`option[value="${value}"]`).textContent())!.trim();
  // Repeated initial-letter type-ahead cycles native options without opening
  // the macOS popup (whose OS-level arrows are unavailable in headless Chrome).
  const count = await target.locator('option').count();
  for (let index = 0; index <= count; index++) {
    if ((await target.inputValue()) === value) {
      await page.keyboard.press('Tab');
      return;
    }
    await page.keyboard.press(label[0]!.toLowerCase());
  }
  throw new Error('Keyboard type-ahead did not reach the requested option.');
}
