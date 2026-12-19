import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { getBranchUsers, getOperator, postInvitation, postUserForgotPassword } from '@loto/api';
import { axeViolations } from './admin-helpers';
import {
  anonymousClient,
  login,
  mailCount,
  nextLink,
  person,
  teamFixture,
} from './account-helpers';
import { keyboardPress, keyboardReach } from './operational-proof-helpers';

// Web M11 — U24: every account and onboarding screen at 375/900/1440 px, 200% text, both themes and
// axe; keyboard and focus on the journeys. `LOTO_WEB_E2E_SCREENSHOTS` keeps the captures (outside Git).

const sizes = [
  [375, '100%'],
  [900, '100%'],
  [1440, '100%'],
  [375, '200%'],
] as const;

async function sweep(page: Page, name: string, open: () => Promise<void>) {
  const captures = process.env.LOTO_WEB_E2E_SCREENSHOTS;
  if (captures) await mkdir(captures, { recursive: true, mode: 0o700 });
  for (const [width, text] of sizes) {
    await page.setViewportSize({ width, height: 900 });
    await open();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    await page.evaluate((size) => {
      document.documentElement.style.fontSize = size;
    }, text);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
        .toBe(scheme);
      const label = `${name} ${width}px ${text} ${scheme}`;
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        label,
      ).toBe(true);
      // Content clipped inside a box does not scroll the page: check notices on their own.
      expect(
        await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-kind]')]
            .filter((box) => box.scrollWidth > box.clientWidth + 1)
            .map((box) => box.innerText.slice(0, 40)),
        ),
        `${label}: notice content wider than its box`,
      ).toEqual([]);
      // The icon sits beside the notice text; only large text on a narrow screen puts it above.
      if (text === '100%')
        expect
          .soft(
            await page.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('[data-kind]')]
                .filter((box) => {
                  const [icon, body] = [...box.children].map((part) =>
                    part.getBoundingClientRect(),
                  );
                  return icon && body && body.top >= icon.bottom;
                })
                .map((box) => box.innerText.slice(0, 40)),
            ),
            `${label}: notice icon above its text`,
          )
          .toEqual([]);
      // Large text wraps between words: addresses and codes may be cut, ordinary words may not.
      expect
        .soft(
          await page.evaluate(() => {
            const cut: string[] = [];
            const texts = document.createTreeWalker(
              document.querySelector('main') ?? document.body,
              NodeFilter.SHOW_TEXT,
            );
            for (let node = texts.nextNode(); node; node = texts.nextNode()) {
              if (!node.parentElement?.checkVisibility()) continue;
              for (const word of (node.textContent ?? '').matchAll(/\S+/g)) {
                if (!/^\P{L}*\p{L}+[.,;:!?)]*$/u.test(word[0])) continue;
                const range = document.createRange();
                range.setStart(node, word.index);
                range.setEnd(node, word.index + word[0].length);
                const lines = new Set(
                  [...range.getClientRects()].map((box) => Math.round(box.top)),
                );
                if (lines.size > 1) cut.push(word[0]);
              }
            }
            return cut;
          }),
          `${label}: words cut across lines`,
        )
        .toEqual([]);
      await axeViolations(page, label);
      if (captures)
        await page.screenshot({
          path: path.join(captures, `m11-${name}-${width}-${text.replace('%', '')}-${scheme}.png`),
          fullPage: true,
        });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
}

test('[U24] account and onboarding screens: keyboard, focus, 375 px, 200% text, themes and axe', async ({
  page,
  browser,
}) => {
  const f = await teamFixture('U24');
  const api = await f.api();
  const operator = (await getOperator({ client: api })).data.operators[0]!;
  const guest = person(f.prefix, 'convite');
  await postInvitation({ email: guest.email, role: 'Member', operatorId: null }, { client: api });
  const invitation = await nextLink(f.state, guest.email, f.seen);
  const member = await f.member('sem-operador', 'Member');
  // A live reset link for the active form (reading it consumes nothing; it is never submitted).
  const mails = new Set<string>();
  for (let index = await mailCount(f.state, f.owner.email); index > 0; index--)
    await nextLink(f.state, f.owner.email, mails).catch(() => null);
  await postUserForgotPassword({ email: f.owner.email }, { client: anonymousClient(f.state) });
  const reset = await nextLink(f.state, f.owner.email, mails);

  // Anonymous screens.
  await sweep(page, 'entrar', () => page.goto(`${f.state.webUrl}/entrar`).then(() => undefined));
  await sweep(page, 'esqueci-senha', () =>
    page.goto(`${f.state.webUrl}/entrar/esqueci-senha`).then(() => undefined),
  );
  await sweep(page, 'reset-sem-link', () =>
    page.goto(`${f.state.webUrl}/reset-password`).then(() => undefined),
  );
  await sweep(page, 'reset', async () => {
    await page.goto(reset.url);
    await expect(page.getByRole('button', { name: 'Salvar nova senha' })).toBeVisible();
  });
  await sweep(page, 'convite', async () => {
    await page.goto(invitation.url);
    // Tabs from 40em; stacked choices below it.
    await expect(page.getByText('Criar conta com senha').first()).toBeVisible();
  });

  // Keyboard: the invitation tabs and the decline dialog return focus to their trigger.
  await page.goto(invitation.url);
  const decline = page.getByRole('button', { name: 'Recusar convite' });
  await keyboardPress(page, decline);
  await expect(page.getByRole('dialog', { name: 'Recusar convite?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(decline).toBeFocused();

  // Signed-in identity and branch screens.
  await login(page, f.state, f.owner);
  await sweep(page, 'conta', () => page.goto(`${f.state.webUrl}/conta`).then(() => undefined));
  await sweep(page, 'conta-senha', () =>
    page.goto(`${f.state.webUrl}/conta/senha`).then(() => undefined),
  );
  await sweep(page, 'fila-configuracao', () =>
    page.goto(`${f.base}/gestao/fila`).then(() => undefined),
  );
  await sweep(page, 'membros-convites', () =>
    page.goto(`${f.base}/gestao/membros?aba=convites`).then(() => undefined),
  );
  await sweep(page, 'adicionar-funcionario', () =>
    page.goto(`${f.base}/gestao/funcionarios/novo`).then(() => undefined),
  );
  await sweep(page, 'adicionar-funcionario-contas', () =>
    page.goto(`${f.base}/gestao/funcionarios/novo?operador=${operator.id}`).then(() => undefined),
  );
  await sweep(page, 'desligar-operador', () =>
    page.goto(`${f.base}/gestao/funcionarios/${operator.id}/desligar`).then(() => undefined),
  );
  const row = (await getBranchUsers({ client: api })).data.branchUsers.find(
    (item) => item.userId === member.userId,
  )!;
  await sweep(page, 'desligar-membro', () =>
    page.goto(`${f.base}/gestao/membros/${row.id}/desligar`).then(() => undefined),
  );

  // Keyboard on Convidar: open, type, cancel back to the trigger.
  await page.goto(`${f.base}/gestao/membros?aba=convites`);
  const invite = page.getByRole('button', { name: 'Convidar', exact: true });
  await keyboardPress(page, invite);
  const dialog = page.getByRole('dialog', { name: 'Convidar' });
  await keyboardReach(page, dialog.getByLabel('E-mail'));
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(invite).toBeFocused();

  // The Member without an operator on Hoje.
  const memberContext = await browser.newContext();
  const memberPage = await memberContext.newPage();
  await login(memberPage, f.state, member.credentials);
  await sweep(memberPage, 'hoje-sem-vinculo', () =>
    memberPage.goto(`${f.base}/turno/hoje`).then(() => undefined),
  );
  await memberContext.close();

  // Plataforma: home and the wizard's first and last steps.
  const platformContext = await browser.newContext();
  const platform = await platformContext.newPage();
  await login(platform, f.state, f.state.users.operator);
  await sweep(platform, 'plataforma', () =>
    platform.goto(`${f.state.webUrl}/plataforma`).then(() => undefined),
  );
  await sweep(platform, 'plataforma-assistente', async () => {
    await platform.goto(`${f.state.webUrl}/plataforma`);
    await platform.getByRole('button', { name: 'Nova lotérica' }).click();
    await expect(platform.getByRole('heading', { name: 'Passo 1 de 5 · Lotérica' })).toBeFocused();
  });
  await platformContext.close();
});
