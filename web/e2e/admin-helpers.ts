import { createRequire } from 'node:module';
import { expect, type Locator, type Page } from '@playwright/test';
import type { OperationalFixture } from './operational-fixtures';

/** The administration routes of Web M10 with the title each screen shows. */
export const adminRoutes = [
  ['/gestao/operadores', 'Operadores'],
  ['/gestao/contas-dos-operadores', 'Contas dos operadores'],
  ['/gestao/contas', 'Contas'],
  ['/gestao/categorias', 'Categorias e tipos'],
  ['/gestao/produtos', 'Produtos'],
  ['/gestao/feriados', 'Feriados'],
  ['/gestao/configuracoes', 'Configurações'],
  ['/gestao/membros', 'Membros da filial'],
] as const;

export const br = (date: string) => date.split('-').reverse().join('/');
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A field by its exact label; an optional one also carries "(opcional)". */
export const field = (scope: Page | Locator, label: string) =>
  scope.getByLabel(new RegExp(`^${escaped(label)}( \\(opcional\\))?$`));
export const dialog = (page: Page, title: string) =>
  page.getByRole('dialog', { name: title, exact: true });
export const press = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true }).click();
/** A row's action, named `Label: subject` for assistive technology. */
export const action = (page: Page, label: string, subject: string) =>
  page.getByRole('button', { name: `${label}: ${subject}`, exact: true });
export const rowOf = (page: Page, text: string) =>
  page.getByRole('main').getByRole('row').filter({ hasText: text });

export async function opened(page: Page, f: OperationalFixture, route: string) {
  await page.goto(`${f.base}${route}`);
  await loaded(page);
}
export async function loaded(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
}
/** The confirmed outcome is announced and the dialog that asked for it is gone. */
export async function confirmed(page: Page, message: string) {
  await expect(page.getByText(message, { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
/** Every write the page dispatches, as `METHOD /path`. */
export function recordWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && path.startsWith('/bff/api/'))
      writes.push(`${request.method()} ${path.slice('/bff/api'.length)}`);
  });
  return writes;
}
/** The server applies the write; its answer never reaches the page. */
export async function loseAnswer(page: Page, path: string, method: string) {
  let lost = false;
  await page.route(`**/bff/api${path}`, async (route) => {
    if (lost || route.request().method() !== method) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort('connectionreset');
  });
}

export async function axeViolations(page: Page, label: string) {
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run: (
          context: unknown,
          options: unknown,
        ) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }>;
      };
    };
    const result = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    });
    return result.violations.map(
      (row) => `${row.id} ${JSON.stringify(row.nodes.map((node) => node.target).slice(0, 3))}`,
    );
  });
  expect(violations, label).toEqual([]);
}

/** Below the table breakpoint nothing may hide sideways, not even inside a scrolling region. */
export const clippedRegions = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('main *')]
      .filter(
        (element) =>
          element.scrollWidth > element.clientWidth + 1 &&
          ['auto', 'scroll', 'hidden'].includes(getComputedStyle(element).overflowX) &&
          element.clientWidth > 1 &&
          !element.closest('[role="tablist"]') &&
          !element.matches('input, select, textarea, .sr-only'),
      )
      .map((element) => `${element.tagName} ${element.getAttribute('aria-label') ?? ''}`),
  );
