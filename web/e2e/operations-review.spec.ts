import { changeRole } from './operational-proof-helpers';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import { getSessionSessionIdReview, getTransaction } from '@loto/api';
import {
  operationalFixture,
  productLogin,
  startSyntheticSession,
  submitSyntheticCount,
} from './operational-fixtures';

async function expandedTheme(page: Page, scheme: 'light' | 'dark') {
  await page.setViewportSize({ width: 375, height: 850 });
  await page.emulateMedia({ colorScheme: scheme });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system');
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
    .toBe(scheme);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe(
    '32px',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve('axe-core/axe.min.js') });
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
  expect(violations, `${scheme} at 375px and 200% text`).toEqual([]);
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

test('[W01] [W17] Admin uses the real queue and review; expanded screens apply both themes and error focus', async ({
  page,
}) => {
  const f = await operationalFixture('ADMIN-ACCESSIBILITY');
  await changeRole(f, f.manager, 'Admin');
  const session = await startSyntheticSession(f);
  await submitSyntheticCount(f, session.id);
  await test.step('assert: failed login focuses the error summary', async () => {
    await page.goto(`${f.state.webUrl}/entrar`);
    await page.getByLabel('E-mail', { exact: true }).fill(f.manager.credentials.email);
    await page.getByLabel('Senha', { exact: true }).fill('Senha incorreta sintética 123!');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    const summary = page.getByRole('alert').filter({ hasText: 'Não foi possível entrar' });
    await expect(summary).toBeVisible();
    await expect(summary).toBeFocused();
  });
  await productLogin(page, f, f.manager, `/gestao/fila?data=${f.today}`);
  await test.step('assert: Admin product UI reads the queue and the submitted review', async () => {
    await expect(
      page.getByRole('heading', { name: 'Fila de trabalho', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /Conta de / })).toContainText('Administrador');
    await page
      .getByRole('link', { name: `${f.cashboxes[0]!.name} · Conferir`, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`/gestao/conferencia/${session.id}$`));
    await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toBeEnabled();
  });
  await test.step('assert: entry, queue and review retain 200% text and axe coverage in both applied themes', async () => {
    const screens = [
      { route: '/transacoes/nova', heading: 'Nova transação' },
      { route: `/gestao/fila?data=${f.today}`, heading: 'Fila de trabalho' },
      { route: `/gestao/conferencia/${session.id}`, heading: 'Conferência' },
    ];
    for (const screen of screens) {
      await page.goto(`${f.base}${screen.route}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const colors = [];
      for (const scheme of ['light', 'dark'] as const)
        colors.push(await expandedTheme(page, scheme));
      expect(colors[0], `${screen.heading} applies distinct themes`).not.toBe(colors[1]);
    }
  });
  await test.step('api: Admin inspection and accessibility checks do not approve or create finance', async () => {
    expect(
      (await getSessionSessionIdReview(session.id, { client: f.verifier.client })).data.status,
    ).toBe('Submitted');
    expect(
      (await getTransaction({ PageSize: 100 }, { client: f.verifier.client })).data.totalCount,
    ).toBe(0);
  });
});
