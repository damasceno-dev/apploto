import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test, type Page } from '@playwright/test';
import {
  deleteOperatorOperatorId,
  getSetting,
  getTimeentry,
  getTimeentryTimeEntryId,
  isApiError,
  postOperator,
  postTimeentryTimeEntryIdSegment,
  postTransaction,
  postTransactionFiadoPayment,
  putSetting,
  putTimeentry,
  putTimeentrySegmentSegmentId,
  TimeEntryStatus,
  toIfMatch,
} from '@loto/api';
import { addDays, parseCalendarDate } from '@loto/core';
import {
  joinBranch,
  operationalFixture,
  productLogin,
  startSyntheticSession,
  type OperationalFixture,
} from './operational-fixtures';
import { branchClock, changeRole, renewThroughBrowser } from './operational-proof-helpers';
import { lockThrough, noReadsOf } from './reports-helpers';

const require = createRequire(import.meta.url);
const axeSource: string = require('axe-core').source;

const plus = (date: string, days: number) => addDays(parseCalendarDate(date)!, days) as string;

async function runAxe(page: Page, label: string) {
  await page.addScriptTag({ content: axeSource });
  const results = await page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            c: unknown,
            opts: unknown,
          ) => Promise<{ violations: { id: string; impact: string; description: string }[] }>;
        };
      }
    ).axe;
    return axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    });
  });
  const severe = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious',
  );
  expect(severe, `axe violations on ${label}: ${JSON.stringify(severe)}`).toEqual([]);
}

async function seedAdminDay(
  f: OperationalFixture,
  operatorId: string,
  date: string,
  segments: { clockIn: string; clockOut: string | null }[],
  status: TimeEntryStatus = TimeEntryStatus.Present,
) {
  return (
    await putTimeentry(
      {
        operatorId,
        date,
        status,
        segments: segments.map((s) => ({ id: null, clockIn: s.clockIn, clockOut: s.clockOut })),
      },
      undefined,
      { client: f.verifier.client },
    )
  ).data;
}

test('[T01] all M9 routes by menu and direct link for Member, Manager and Admin; linked and unlinked', async ({
  page,
}) => {
  const f = await operationalFixture('T01');

  await test.step('linked Member accesses shift routes via menu and direct link, refused on management routes', async () => {
    await productLogin(page, f, f.operator, '/turno/hoje');
    for (const [label, heading] of [
      ['Ponto', 'Ponto'],
      ['Minhas transações', 'Minhas transações'],
      ['Meu banco de horas', 'Meu banco de horas'],
    ] as const) {
      await page
        .getByRole('navigation', { name: 'Navegação principal' })
        .getByRole('link', { name: label, exact: true })
        .click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await expect(
        page.getByText('Esta função estará disponível em uma próxima etapa.'),
      ).toHaveCount(0);
    }

    for (const route of ['/gestao/ponto', '/gestao/ponto/banco-de-horas']) {
      await noReadsOf(page, '/bff/api/timeentry', async () => {
        await page.goto(`${f.base}${route}`);
        await expect(
          page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
        ).toBeVisible();
      });
    }
  });

  await test.step('unlinked Member sees setup/empty states on shift routes and is refused on management routes', async () => {
    await productLogin(page, f, f.unlinked, '/turno/ponto');
    await expect(page.getByText('Seu login ainda não está vinculado a um operador.')).toBeVisible();
    await page.goto(`${f.base}/turno/minhas-transacoes`);
    await expect(page.getByText('Nenhuma transação no período.')).toBeVisible();
    await page.goto(`${f.base}/turno/banco-de-horas`);
    await expect(page.getByText('Nenhum registro no período.')).toBeVisible();
    await page.goto(`${f.base}/gestao/ponto`);
    await expect(
      page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
    ).toBeVisible();
  });

  await test.step('unlinked Manager accesses Gestão de ponto and Banco de horas, refused on Member Ponto', async () => {
    await productLogin(page, f, f.manager, '/gestao/fila');
    await page
      .getByRole('navigation', { name: 'Navegação principal' })
      .getByRole('link', { name: 'Gestão de ponto', exact: true })
      .click();
    await expect(page.getByRole('heading', { name: 'Gestão de ponto', exact: true })).toBeVisible();
    await expect(page.getByText('Esta função estará disponível em uma próxima etapa.')).toHaveCount(
      0,
    );

    await page.getByRole('link', { name: 'Banco de horas da equipe', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Banco de horas', exact: true })).toBeVisible();

    await page.goto(`${f.base}/turno/ponto`);
    await expect(
      page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
    ).toBeVisible();

    await page.goto(`${f.base}/turno/minhas-transacoes`);
    await expect(
      page.getByText('Meu turno não está disponível para você nesta filial.'),
    ).toBeVisible();
  });

  await test.step('Admin accesses Gestão de ponto and Banco de horas, refused on Member Ponto', async () => {
    await changeRole(f, f.manager, 'Admin');
    try {
      await productLogin(page, f, f.manager, '/gestao/ponto');
      await expect(
        page.getByRole('heading', { name: 'Gestão de ponto', exact: true }),
      ).toBeVisible();
      await page.goto(`${f.base}/gestao/ponto/banco-de-horas`);
      await expect(
        page.getByRole('heading', { name: 'Banco de horas', exact: true }),
      ).toBeVisible();
      await page.goto(`${f.base}/turno/ponto`);
      await expect(
        page.getByText('Seu perfil não permite acessar esta página.', { exact: true }),
      ).toBeVisible();
    } finally {
      await changeRole(f, f.manager, 'Manager');
    }
  });
});

test('[T02] clock in, running, clock out, second segment; double click sends one command', async ({
  page,
}) => {
  const f = await operationalFixture('T02');
  await productLogin(page, f, f.operator, '/turno/ponto');
  await expect(page.getByTestId('clock-today-status')).toHaveText('Fora do ponto');

  let putCount = 0;
  await page.route('**/bff/api/timeentry', async (route) => {
    if (route.request().method() === 'PUT') {
      putCount++;
      await new Promise((r) => setTimeout(r, 200));
    }
    await route.continue();
  });

  const tapButton = page.getByTestId('clock-tap-button');
  await expect(tapButton).toHaveText('Entrada');
  await tapButton.dblclick();

  await expect(page.getByTestId('clock-today-status')).toContainText('Em andamento desde');
  expect(putCount).toBe(1);
  await page.unroute('**/bff/api/timeentry');

  const duration = page.getByTestId('clock-running-duration');
  await expect(duration).toBeVisible();
  expect(await duration.getAttribute('aria-live')).toBeNull();
  expect(await duration.getAttribute('role')).toBeNull();

  const afterOpen = (
    await getTimeentry(
      { OperatorId: f.operator.operatorId!, DateFrom: f.today, DateTo: f.today },
      { client: f.verifier.client },
    )
  ).data.items;
  expect(afterOpen).toHaveLength(1);
  expect(afterOpen[0]!.isInProgress).toBe(true);

  await expect(tapButton).toHaveText('Saída');
  await tapButton.click();
  await expect(page.getByTestId('clock-today-status')).toHaveText('Dia encerrado');

  const afterClose = (
    await getTimeentryTimeEntryId(afterOpen[0]!.id, { client: f.verifier.client })
  ).data;
  expect(afterClose.isInProgress).toBe(false);
  expect(afterClose.segments.filter((s) => s.active)).toHaveLength(1);

  await expect(tapButton).toHaveText('Entrada');
  await tapButton.click();
  await expect(page.getByTestId('clock-today-status')).toContainText('Em andamento desde');
  await tapButton.click();
  await expect(page.getByTestId('clock-today-status')).toHaveText('Dia encerrado');

  const afterSecond = (
    await getTimeentryTimeEntryId(afterOpen[0]!.id, { client: f.verifier.client })
  ).data;
  expect(afterSecond.segments.filter((s) => s.active)).toHaveLength(2);
});

test('[T03] yesterday still open: close yesterday; and, separately, start today', async ({
  page,
}) => {
  const f = await operationalFixture('T03');
  const yesterday = plus(f.today, -1);

  await branchClock(f.today, '08:30');
  try {
    const y1 = await seedAdminDay(f, f.operator.operatorId!, yesterday, [
      { clockIn: `${yesterday}T22:00:00`, clockOut: null },
    ]);
    const y2 = await seedAdminDay(f, f.incoming.operatorId!, yesterday, [
      { clockIn: `${yesterday}T22:00:00`, clockOut: null },
    ]);

    await test.step('close yesterday open shift', async () => {
      await productLogin(page, f, f.operator, '/turno/ponto');
      await expect(page.getByText('Seu turno de ontem ainda está aberto.')).toBeVisible();
      await page.getByTestId('clock-close-yesterday').click();
      await expect(page.getByText('Seu turno de ontem ainda está aberto.')).toHaveCount(0);

      const verified = (await getTimeentryTimeEntryId(y1.id, { client: f.verifier.client })).data;
      expect(verified.isInProgress).toBe(false);
      expect(verified.segments.filter((s) => s.active)[0]!.clockOut).not.toBeNull();
    });

    await test.step('start today separately while leaving yesterday open', async () => {
      await productLogin(page, f, f.incoming, '/turno/ponto');
      await expect(page.getByText('Seu turno de ontem ainda está aberto.')).toBeVisible();
      await page.getByTestId('clock-open-today').click();
      await expect(page.getByTestId('clock-today-status')).toContainText('Em andamento desde');

      const verifiedYesterday = (
        await getTimeentryTimeEntryId(y2.id, { client: f.verifier.client })
      ).data;
      expect(verifiedYesterday.isInProgress).toBe(true);
      const verifiedToday = (
        await getTimeentry(
          { OperatorId: f.incoming.operatorId!, DateFrom: f.today, DateTo: f.today },
          { client: f.verifier.client },
        )
      ).data.items;
      expect(verifiedToday).toHaveLength(1);
      expect(verifiedToday[0]!.isInProgress).toBe(true);
    });
  } finally {
    await branchClock(null);
  }
});

test('[T04] the branch day changes while the page is open', async ({ page }) => {
  const f = await operationalFixture('T04');
  const nextDay = plus(f.today, 1);
  try {
    await branchClock(f.today, '23:55');
    await productLogin(page, f, f.operator, '/turno/ponto');
    await page.getByTestId('clock-tap-button').click();
    await expect(page.getByTestId('clock-today-status')).toContainText('Em andamento desde');

    await branchClock(nextDay, '00:05');
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(page.getByText('Seu turno de ontem ainda está aberto.')).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('clock-today-status')).toHaveText('Fora do ponto');

    // Pre-refresh midnight tap: advance clock past midnight without focus/visibility event,
    // tap Entrada immediately, and verify the punch lands on the new branch day (not yesterday).
    const dayAfter = plus(nextDay, 1);
    await branchClock(nextDay, '23:59');
    await productLogin(page, f, f.incoming, '/turno/ponto');
    await expect(page.getByTestId('clock-today-status')).toHaveText('Fora do ponto');

    await branchClock(dayAfter, '00:01');
    await page.getByTestId('clock-tap-button').click();
    await expect(page.getByTestId('clock-today-status')).toContainText('Em andamento desde');

    const landed = (
      await getTimeentry(
        { OperatorId: f.incoming.operatorId!, DateFrom: dayAfter, DateTo: dayAfter },
        { client: f.verifier.client },
      )
    ).data.items;
    expect(landed).toHaveLength(1);
    expect(landed[0]!.isInProgress).toBe(true);
  } finally {
    await branchClock(null);
  }
});

test('[T05] manager filters, paging and in-progress first beyond one page', async ({ page }) => {
  const f = await operationalFixture('T05');
  const baseDay = `${f.today.slice(0, 8)}01`;
  const openIds: string[] = [];

  for (let i = 0; i < 22; i++) {
    const d = plus(baseDay, i);
    const isOpen = i === 0 || i === 1;
    const op = i % 2 === 0 ? f.operator.operatorId! : f.incoming.operatorId!;
    const created = await seedAdminDay(f, op, d, [
      { clockIn: `${d}T08:00:00`, clockOut: isOpen ? null : `${d}T12:00:00` },
    ]);
    if (isOpen) openIds.push(created.id);
  }

  await productLogin(page, f, f.manager, `/gestao/ponto?de=${baseDay}&ate=${plus(baseDay, 25)}`);
  const rows = page.locator('tbody tr[data-testid^="time-entry-row-"]');
  await expect(rows).toHaveCount(20);
  await expect(rows.nth(0)).toHaveAttribute('data-in-progress', 'true');
  await expect(rows.nth(1)).toHaveAttribute('data-in-progress', 'true');

  await page.getByRole('button', { name: 'Próxima página' }).click();
  await expect(rows).toHaveCount(2);

  await page.getByRole('checkbox', { name: 'Somente em andamento' }).check();
  await page.getByRole('button', { name: 'Ver', exact: true }).click();
  await expect(rows).toHaveCount(2);
  for (const id of openIds) {
    await expect(page.getByTestId(`time-entry-row-${id}`)).toBeVisible();
  }

  await page.reload();
  await expect(rows).toHaveCount(2);

  // At 900 px (detail replaces list), Browser Back returns to the filtered list with row focus.
  await page.setViewportSize({ width: 900, height: 800 });
  const targetId = openIds[0]!;
  await page.locator(`#time-row-${targetId}`).click();
  await expect(page.getByTestId('time-detail-panel')).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId('time-detail-panel')).toHaveCount(0);
  await expect(page).toHaveURL(/andamento=true/);
  await expect(page.locator(`#time-row-${targetId}`)).toBeFocused();
});

test('[T06] day status, new segment, edit and remove segment, remove day; ids kept', async ({
  page,
}) => {
  const f = await operationalFixture('T06');
  const created = await seedAdminDay(f, f.operator.operatorId!, f.today, [
    { clockIn: `${f.today}T08:00:43`, clockOut: `${f.today}T12:00:47` },
  ]);
  const originalSegmentId = created.segments[0]!.id;

  await productLogin(page, f, f.manager, `/gestao/ponto?de=${f.today}&ate=${f.today}`);
  await page
    .getByTestId(`time-entry-row-${created.id}`)
    .getByRole('button', { name: 'Abrir registro' })
    .click();
  await expect(page.getByTestId('time-detail-panel')).toBeVisible();

  const firstClockIn = page.getByLabel('Entrada 1 (somente leitura no dia)');
  await expect(firstClockIn).toHaveAttribute('readonly', '');

  // Simulate another manager editing segment 1's exit AFTER the preflight GET completes,
  // right before adding a new segment: adding a segment via POST must never overwrite 12:45:00.
  let injectedRace = false;
  await page.route(`**/bff/api/timeentry/${created.id}/segment`, async (route) => {
    if (!injectedRace && route.request().method() === 'POST') {
      injectedRace = true;
      await putTimeentry(
        {
          operatorId: f.operator.operatorId!,
          date: f.today,
          status: TimeEntryStatus.Present,
          segments: [
            {
              id: originalSegmentId,
              clockIn: `${f.today}T08:00:43`,
              clockOut: `${f.today}T12:45:47`,
            },
          ],
        },
        undefined,
        { client: f.verifier.client },
      );
    }
    await route.continue();
  });

  await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
  await page.getByLabel('Entrada 2', { exact: true }).fill('13:00');
  await page.getByLabel('Saída 2 (opcional)', { exact: true }).fill('17:00');
  await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
  await expect(page.getByText('Registro do dia atualizado.')).toBeVisible();
  await page.unroute(`**/bff/api/timeentry/${created.id}/segment`);

  const afterAdd = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client })).data;
  const activeAfterAdd = afterAdd.segments.filter((s) => s.active);
  expect(activeAfterAdd).toHaveLength(2);
  const preservedFirst = activeAfterAdd.find((s) => s.id === originalSegmentId)!;
  expect(preservedFirst).toBeTruthy();
  expect(preservedFirst.clockIn).toContain('T08:00:43');
  expect(preservedFirst.clockOut).toContain('T12:45:47');

  // Concurrent edit BEFORE preflight: stale form still notifies and refuses overwrite.
  await putTimeentry(
    {
      operatorId: f.operator.operatorId!,
      date: f.today,
      status: TimeEntryStatus.Present,
      segments: activeAfterAdd.map((s) =>
        s.id === originalSegmentId
          ? { id: s.id, clockIn: s.clockIn, clockOut: `${f.today}T12:30:00` }
          : { id: s.id, clockIn: s.clockIn, clockOut: s.clockOut },
      ),
    },
    undefined,
    { client: f.verifier.client },
  );
  await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
  await page.getByLabel('Entrada 3', { exact: true }).fill('18:00');
  await page.getByLabel('Saída 3 (opcional)', { exact: true }).fill('19:00');
  await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
  await expect(page.getByTestId('time-stale-notice')).toBeVisible();
  const afterStaleRefusal = (
    await getTimeentryTimeEntryId(created.id, { client: f.verifier.client })
  ).data;
  expect(afterStaleRefusal.segments.find((s) => s.id === originalSegmentId)!.clockOut).toContain(
    'T12:30:00',
  );
  await page.getByRole('button', { name: 'Recarregar registro atual', exact: true }).click();
  await expect(page.getByTestId('time-stale-notice')).toHaveCount(0);

  // Edit ONLY exit in segment dialog: untouched arrival must keep :43 seconds.
  const origItem = page.getByTestId(`segment-item-${originalSegmentId}`);
  await origItem.getByRole('button', { name: 'Editar segmento', exact: true }).click();
  const editDialog = page.getByRole('dialog', { name: 'Editar segmento' });
  await editDialog.getByLabel('Saída (opcional)', { exact: true }).fill('12:15');
  await editDialog.getByRole('button', { name: 'Salvar segmento', exact: true }).click();
  await expect(editDialog).toBeHidden();

  const afterExitOnlyEdit = (
    await getTimeentryTimeEntryId(created.id, { client: f.verifier.client })
  ).data;
  const exitEdited = afterExitOnlyEdit.segments.find((s) => s.id === originalSegmentId)!;
  expect(exitEdited.clockIn).toContain('T08:00:43');
  expect(exitEdited.clockOut).toContain('T12:15');

  // Now edit arrival explicitly as well.
  await origItem.getByRole('button', { name: 'Editar segmento', exact: true }).click();
  await editDialog.getByLabel('Entrada', { exact: true }).fill('07:30');
  await editDialog.getByRole('button', { name: 'Salvar segmento', exact: true }).click();
  await expect(editDialog).toBeHidden();

  const afterEdit = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client })).data;
  const edited = afterEdit.segments.find((s) => s.id === originalSegmentId)!;
  expect(edited.clockIn).toContain('T07:30');

  for (const seg of afterEdit.segments.filter((s) => s.active)) {
    await page
      .getByTestId(`segment-item-${seg.id}`)
      .getByRole('button', { name: 'Remover segmento', exact: true })
      .click();
    const removeDialog = page.getByRole('dialog', { name: 'Remover segmento' });
    await removeDialog.getByRole('button', { name: 'Confirmar remoção', exact: true }).click();
    await expect(removeDialog).toBeHidden();
  }

  await expect(page.getByText('Nenhum segmento registrado neste dia.')).toBeVisible();
  await page
    .getByLabel('Situação do dia', { exact: true })
    .selectOption(TimeEntryStatus.UnjustifiedAbsence);
  await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
  await expect(page.getByText('Registro do dia atualizado.')).toBeVisible();

  const afterStatus = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client }))
    .data;
  expect(afterStatus.status).toBe(TimeEntryStatus.UnjustifiedAbsence);

  await page.getByRole('button', { name: 'Remover registro do dia', exact: true }).click();
  const removeDayDialog = page.getByRole('dialog', { name: 'Remover registro do dia' });
  await expect(removeDayDialog).toContainText(
    'O dia passa a contar como sem registro e sai do banco de horas. Essa ação não pode ser desfeita.',
  );
  await removeDayDialog
    .getByRole('button', { name: 'Confirmar remoção do dia', exact: true })
    .click();
  await expect(removeDayDialog).toBeHidden();

  let notFound = false;
  try {
    await getTimeentryTimeEntryId(created.id, { client: f.verifier.client });
  } catch (error) {
    notFound = isApiError(error) && error.status === 404;
  }
  expect(notFound).toBe(true);
});

test('[T07] overlap, over 24 hours and invalid times refused verbatim, input kept', async ({
  page,
}) => {
  const f = await operationalFixture('T07');
  const created = await seedAdminDay(f, f.operator.operatorId!, f.today, [
    { clockIn: `${f.today}T08:00:00`, clockOut: `${f.today}T12:00:00` },
  ]);

  await productLogin(
    page,
    f,
    f.manager,
    `/gestao/ponto?de=${f.today}&ate=${f.today}&registro=${created.id}`,
  );
  await expect(page.getByTestId('time-detail-panel')).toBeVisible();

  await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
  const in2 = page.getByLabel('Entrada 2', { exact: true });
  const out2 = page.getByLabel('Saída 2 (opcional)', { exact: true });

  const submitExpectingServerError = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes('/bff/api/timeentry') &&
          (res.request().method() === 'PUT' || res.request().method() === 'POST'),
      ),
      page.getByRole('button', { name: 'Salvar dia', exact: true }).click(),
    ]);
    expect(response.status()).toBe(400);
    const body = (await response.json()) as { errorMessages?: string[] };
    expect(body.errorMessages?.length).toBeGreaterThan(0);
    for (const msg of body.errorMessages ?? []) {
      await expect(page.getByText(msg, { exact: true })).toBeVisible();
    }
    const verified = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client }))
      .data;
    expect(verified.segments.filter((s) => s.active)).toHaveLength(1);
  };

  await in2.fill('11:00');
  await out2.fill('14:00');
  await submitExpectingServerError();
  await expect(in2).toHaveValue('11:00');
  await expect(out2).toHaveValue('14:00');

  const over24Out = `${plus(f.today, 2)}T15:00:00`;
  await in2.fill('13:00');
  await out2.fill(over24Out);
  await submitExpectingServerError();
  await expect(out2).toHaveValue(over24Out);

  await in2.fill('15:00');
  await out2.fill('14:00');
  await submitExpectingServerError();
  await expect(in2).toHaveValue('15:00');
  await expect(out2).toHaveValue('14:00');

  // While an unsaved new segment is staged, Adicionar segmento, Editar segmento, Remover segmento,
  // and existing exits are disabled/read-only so no pending draft can be discarded or mixed into a
  // multi-request save.
  await expect(
    page.getByRole('button', { name: 'Adicionar segmento', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Editar segmento', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Remover segmento', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Saída 1 (opcional)', { exact: true })).toHaveAttribute(
    'readonly',
    '',
  );

  // Concurrent overlapping segment (16:30–18:00) committed right before POST /segment:
  // single atomic POST returns 400, rejected draft (16:00–17:00) stays editable, 16:30–18:00 stays intact.
  await in2.fill('16:00');
  await out2.fill('17:00');
  let injectedConcurrent = false;
  await page.route(`**/bff/api/timeentry/${created.id}/segment`, async (route) => {
    if (!injectedConcurrent && route.request().method() === 'POST') {
      injectedConcurrent = true;
      await postTimeentryTimeEntryIdSegment(
        created.id,
        { clockIn: `${f.today}T16:30:00`, clockOut: `${f.today}T18:00:00` },
        { client: f.verifier.client },
      );
    }
    await route.continue();
  });
  const [raceRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes(`/bff/api/timeentry/${created.id}/segment`) &&
        res.request().method() === 'POST',
    ),
    page.getByRole('button', { name: 'Salvar dia', exact: true }).click(),
  ]);
  await page.unroute(`**/bff/api/timeentry/${created.id}/segment`);
  expect(raceRes.status()).toBe(400);
  await expect(in2).toHaveValue('16:00');
  await expect(out2).toHaveValue('17:00');
  const afterRace = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client })).data;
  const activeAfterRace = afterRace.segments.filter((s) => s.active);
  expect(activeAfterRace).toHaveLength(2);
  expect(activeAfterRace.some((s) => s.clockIn.includes('T16:00'))).toBe(false);
  expect(activeAfterRace.some((s) => s.clockIn.includes('T16:30'))).toBe(true);

  // Reload fresh entry, then edit exit 1 while another manager concurrently changes arrival 1
  // after preflight: PUT /timeentry with If-Match must refuse with 409 (TIMEENTRY_STALE_WRITE)
  // and preserve the concurrent arrival 08:30:43.
  await page.reload();
  const seg1Id = created.segments[0]!.id;
  await page.getByLabel('Saída 1 (opcional)', { exact: true }).fill('12:30');
  let injectedArrivalRace = false;
  await page.route('**/bff/api/timeentry', async (route) => {
    if (!injectedArrivalRace && route.request().method() === 'PUT') {
      injectedArrivalRace = true;
      await putTimeentrySegmentSegmentId(
        seg1Id,
        { clockIn: `${f.today}T08:30:43`, clockOut: `${f.today}T12:00:00` },
        undefined,
        { client: f.verifier.client },
      );
    }
    await route.continue();
  });
  const [arrivalRaceRes] = await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes('/bff/api/timeentry') && res.request().method() === 'PUT',
    ),
    page.getByRole('button', { name: 'Salvar dia', exact: true }).click(),
  ]);
  await page.unroute('**/bff/api/timeentry');
  expect(arrivalRaceRes.status()).toBe(409);
  await expect(page.getByText(/mudou desde a sua leitura/i)).toBeVisible();
  await expect(page.getByLabel('Saída 1 (opcional)', { exact: true })).toHaveValue('12:30');
  const afterArrivalRace = (
    await getTimeentryTimeEntryId(created.id, { client: f.verifier.client })
  ).data;
  const seg1After = afterArrivalRace.segments.find((s) => s.id === seg1Id)!;
  expect(seg1After.clockIn).toContain('T08:30:43');
  expect(seg1After.clockOut).toContain('T12:00:00');

  // Multi-segment Salvar dia race: edit segment 2's exit while another manager concurrently
  // edits segment 1's exit to 10:30:47 after preflight. If-Match must reject with 409 and
  // preserve segment 1's 10:30:47 exit.
  const seg2Id = afterArrivalRace.segments.find((s) => s.active && s.id !== seg1Id)!.id;
  await page.reload();
  await page.getByLabel('Saída 2 (opcional)', { exact: true }).fill('18:30');
  let injectedSiblingExitRace = false;
  await page.route('**/bff/api/timeentry', async (route) => {
    if (!injectedSiblingExitRace && route.request().method() === 'PUT') {
      injectedSiblingExitRace = true;
      await putTimeentrySegmentSegmentId(
        seg1Id,
        { clockIn: `${f.today}T08:30:43`, clockOut: `${f.today}T10:30:47` },
        undefined,
        { client: f.verifier.client },
      );
    }
    await route.continue();
  });
  const [siblingExitRaceRes] = await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes('/bff/api/timeentry') && res.request().method() === 'PUT',
    ),
    page.getByRole('button', { name: 'Salvar dia', exact: true }).click(),
  ]);
  await page.unroute('**/bff/api/timeentry');
  expect(siblingExitRaceRes.status()).toBe(409);
  await expect(page.getByLabel('Saída 2 (opcional)', { exact: true })).toHaveValue('18:30');
  const afterSiblingRace = (
    await getTimeentryTimeEntryId(created.id, { client: f.verifier.client })
  ).data;
  expect(afterSiblingRace.segments.find((s) => s.id === seg1Id)!.clockOut).toContain('T10:30:47');

  // Multi-segment Editar segmento dialog race: edit only segment 2's exit in the dialog while
  // another manager concurrently edits segment 2's arrival to 16:15:23 after preflight.
  // If-Match on PUT /timeentry/segment/{segmentId} must reject with 409 and preserve 16:15:23.
  await page.reload();
  await page.getByRole('button', { name: 'Editar segmento', exact: true }).nth(1).click();
  const editDialog = page.getByRole('dialog', { name: 'Editar segmento' });
  await editDialog.getByLabel('Saída (opcional)', { exact: true }).fill('18:45');
  let injectedDialogArrivalRace = false;
  await page.route(`**/bff/api/timeentry/segment/${seg2Id}`, async (route) => {
    if (!injectedDialogArrivalRace && route.request().method() === 'PUT') {
      injectedDialogArrivalRace = true;
      await putTimeentrySegmentSegmentId(
        seg2Id,
        { clockIn: `${f.today}T16:15:23`, clockOut: `${f.today}T18:00:00` },
        undefined,
        { client: f.verifier.client },
      );
    }
    await route.continue();
  });
  const [dialogArrivalRaceRes] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes(`/bff/api/timeentry/segment/${seg2Id}`) &&
        res.request().method() === 'PUT',
    ),
    editDialog.getByRole('button', { name: 'Salvar segmento', exact: true }).click(),
  ]);
  await page.unroute(`**/bff/api/timeentry/segment/${seg2Id}`);
  expect(dialogArrivalRaceRes.status()).toBe(409);
  await expect(editDialog.getByText(/mudou desde a sua leitura/i)).toBeVisible();
  await expect(editDialog.getByLabel('Saída (opcional)', { exact: true })).toHaveValue('18:45');
  const afterDialogRace = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client }))
    .data;
  const seg2After = afterDialogRace.segments.find((s) => s.id === seg2Id)!;
  expect(seg2After.clockIn).toContain('T16:15:23');
  expect(seg2After.clockOut).toContain('T18:00:00');

  // Background window-focus refresh while Editar segmento dialog is open: another manager
  // updates segment 2's arrival to 16:20:11 and the browser triggers a background focus refetch.
  // Saving from the dialog must STILL refuse (preflight / If-Match) and preserve 16:20:11.
  await page.reload();
  await page.getByRole('button', { name: 'Editar segmento', exact: true }).nth(1).click();
  const focusDialog = page.getByRole('dialog', { name: 'Editar segmento' });
  await focusDialog.getByLabel('Saída (opcional)', { exact: true }).fill('18:50');
  await putTimeentrySegmentSegmentId(
    seg2Id,
    { clockIn: `${f.today}T16:20:11`, clockOut: `${f.today}T18:00:00` },
    undefined,
    { client: f.verifier.client },
  );
  // Trigger a real background visibilitychange refetch of the detail query while the dialog stays
  // open (headless Chromium keeps visibilityState='visible' across tabs, so toggle hidden->visible).
  const [focusRefetch] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes(`/bff/api/timeentry/${created.id}`) && res.request().method() === 'GET',
    ),
    page.evaluate(() => {
      window.dispatchEvent(new Event('visibilitychange'));
    }),
  ]);
  expect(focusRefetch.status()).toBe(200);
  await focusDialog.getByRole('button', { name: 'Salvar segmento', exact: true }).click();
  await expect(focusDialog.getByText(/alterado em outra sessão/i)).toBeVisible();
  const afterFocusRace = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client }))
    .data;
  const seg2FocusAfter = afterFocusRace.segments.find((s) => s.id === seg2Id)!;
  expect(seg2FocusAfter.clockIn).toContain('T16:20:11');
  expect(seg2FocusAfter.clockOut).toContain('T18:00:00');
});

test('[T08] locked day: read-only, and a write refused when the lock lands after the page opened', async ({
  page,
}) => {
  const f = await operationalFixture('T08');
  const targetDate = f.today;
  const year = Number(targetDate.slice(0, 4));
  const month = Number(targetDate.slice(5, 7));

  try {
    const created = await seedAdminDay(f, f.operator.operatorId!, targetDate, [
      { clockIn: `${targetDate}T08:00:00`, clockOut: `${targetDate}T12:00:00` },
    ]);

    await branchClock(plus(targetDate, 35), '10:00');
    await productLogin(
      page,
      f,
      f.manager,
      `/gestao/ponto?de=${targetDate}&ate=${targetDate}&registro=${created.id}`,
    );
    await expect(page.getByRole('button', { name: 'Salvar dia', exact: true })).toBeEnabled();

    await lockThrough(f, year, month);

    await page.getByLabel('Saída 1 (opcional)', { exact: true }).fill('13:00');
    await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
    await expect(page.getByText('Não foi possível concluir a operação.')).toBeVisible();
    await expect(page.getByTestId('time-locked-notice')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Salvar dia', exact: true })).toBeDisabled();

    const verified = (await getTimeentryTimeEntryId(created.id, { client: f.verifier.client }))
      .data;
    expect(verified.segments[0]!.clockOut).toContain('T12:00');

    // Failed settings read must never present a locked day as editable ("Nunca bloqueado").
    await page.route('**/bff/api/setting', async (route) => {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"errorMessages":["Serviço de configurações indisponível."]}',
      });
    });
    await page.reload();
    await expect(page.getByTestId('time-lock-unknown-notice')).toBeVisible();
    await expect(page.getByText('Nunca bloqueado')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Salvar dia', exact: true })).toBeDisabled();
    await page.unroute('**/bff/api/setting');
  } finally {
    await branchClock(null);
  }
});

test('[T09] own transactions with automatic share; Ver transações opens the right filter', async ({
  page,
}) => {
  const f = await operationalFixture('T09');
  await startSyntheticSession(f, f.operator, 0);
  const tabAccountId = f.cashboxes[0]!.tabAccountId!;
  await postTransaction(
    {
      date: f.today,
      value: 50,
      accountId: tabAccountId,
      transactionTypeId: f.fiadoType.id,
      clientId: f.customer.id,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.operator.client },
  );
  const cashRepayment = f.types.find((t) => t.fiadoPaymentKind === 'CountedCash');
  if (cashRepayment) {
    await postTransactionFiadoPayment(
      {
        clientId: f.customer.id,
        date: f.today,
        value: 30,
        accountId: tabAccountId,
        transactionTypeId: cashRepayment.id,
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.operator.client },
    );
  }

  await productLogin(page, f, f.operator, '/turno/minhas-transacoes');
  await expect(page.getByTestId('operator-count')).toBeVisible();
  await expect(page.getByText(/delas automáticas/)).toBeVisible();
  await expect(page.getByText(/entradas \/ .* saídas automáticas/)).toBeVisible();

  let txUrl = '';
  page.on('request', (req) => {
    if (req.url().includes('/bff/api/transaction?')) txUrl = req.url();
  });

  await page.getByRole('link', { name: 'Ver transações', exact: true }).click();
  await expect(page).toHaveURL(/\/transacoes\?.*mine=true/);
  expect(page.url()).not.toContain('operador=');
  await expect.poll(() => txUrl).toContain('Mine=true');
  expect(txUrl).not.toContain('OperatorId=');
});

test('[T10] manager opens an operator from the Dashboard and returns to the same row and period', async ({
  page,
}) => {
  const f = await operationalFixture('T10');
  await startSyntheticSession(f, f.operator, 0);
  await postTransaction(
    {
      date: f.today,
      value: 40,
      accountId: f.cashboxes[0]!.id,
      transactionTypeId: f.cashType.id,
    },
    { 'Idempotency-Key': randomUUID() },
    { client: f.operator.client },
  );

  await productLogin(page, f, f.manager, '/relatorios/dashboard');
  const rowLink = page.locator(`#operator-${f.operator.operatorId}`);
  await expect(rowLink).toBeVisible();
  await rowLink.click();

  await expect(page).toHaveURL(
    new RegExp(`/gestao/operadores/${f.operator.operatorId}/transacoes`),
  );
  await expect(page.getByTestId('operator-count')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Você está em' })
    .getByRole('link', { name: 'Dashboard' })
    .click();
  await expect(page).toHaveURL(/\/relatorios\/dashboard/);
  await expect(page.locator(`#operator-${f.operator.operatorId}`)).toBeFocused();
});

test('[T11] own, team and operator hours: inactive and empty operators, missing days, targets across a settings change', async ({
  page,
}) => {
  const f = await operationalFixture('T11');
  const day1 = `${f.today.slice(0, 8)}01`;
  const day2 = plus(day1, 1);
  const day3 = plus(day1, 2);

  try {
    await branchClock(day1, '10:00');
    const emptyOp = (
      await postOperator({ name: 'Operador Sem Ponto' }, { client: f.verifier.client })
    ).data;
    const inactiveOp = (
      await postOperator({ name: 'Operador Inativo Ponto' }, { client: f.verifier.client })
    ).data;

    await seedAdminDay(f, f.operator.operatorId!, day1, [
      { clockIn: `${day1}T08:00:00`, clockOut: `${day1}T16:00:00` },
    ]);
    await seedAdminDay(f, inactiveOp.id, day1, [
      { clockIn: `${day1}T08:00:00`, clockOut: `${day1}T12:00:00` },
    ]);
    await deleteOperatorOperatorId(inactiveOp.id, { client: f.verifier.client });

    await branchClock(day3, '10:00');
    const currentSetting = await getSetting({ client: f.verifier.client });
    await putSetting(
      {
        dailyTargetHours: 6,
        lunchDeductionOver6H: currentSetting.data.lunchDeductionOver6H,
        lunchDeductionOver4H: currentSetting.data.lunchDeductionOver4H,
      },
      { 'If-Match': toIfMatch(currentSetting.data.version) },
      { client: f.verifier.client },
    );

    await seedAdminDay(f, f.operator.operatorId!, day3, [
      { clockIn: `${day3}T08:00:00`, clockOut: `${day3}T14:00:00` },
    ]);

    await productLogin(page, f, f.operator, `/turno/banco-de-horas?de=${day1}&ate=${day3}`);
    await expect(page.getByTestId(`balance-day-${day2}`)).toContainText('Sem registro');
    const day1Target = await page.getByTestId(`balance-day-${day1}`).innerText();
    const day3Target = await page.getByTestId(`balance-day-${day3}`).innerText();
    expect(day1Target).not.toBe(day3Target);
    await expect(page.getByTestId(`balance-day-${day3}`)).toContainText('6');

    await productLogin(page, f, f.manager, `/gestao/ponto/banco-de-horas?de=${day1}&ate=${day3}`);
    await expect(page.getByTestId(`balance-operator-${emptyOp.id}`)).toBeVisible();
    await expect(page.getByTestId(`balance-operator-${inactiveOp.id}`)).toContainText('Inativo');
    await expect(page.getByRole('columnheader', { name: 'Meta do dia' })).toHaveCount(0);

    await page.locator(`#balance-op-${f.operator.operatorId}`).click();
    await expect(page.getByRole('columnheader', { name: 'Meta do dia' })).toBeVisible();
    await expect(page.getByTestId(`balance-day-${day2}`)).toContainText('Sem registro');
    await expect(page.locator('#balance-lifetime-hour-bank')).toBeVisible();
  } finally {
    await branchClock(null);
  }
});

test('[T12] month report -> operator hours -> day -> back, with everything kept', async ({
  page,
}) => {
  const f = await operationalFixture('T12');
  const year = Number(f.today.slice(0, 4));
  const month = Number(f.today.slice(5, 7));

  await seedAdminDay(f, f.operator.operatorId!, f.today, [
    { clockIn: `${f.today}T08:00:00`, clockOut: `${f.today}T12:00:00` },
  ]);

  await productLogin(page, f, f.manager, `/relatorios/financeiro-mensal/${year}/${month}`);
  const opHoursLink = page.locator(`#month-hours-${f.today}-${f.operator.operatorId}`);
  await expect(opHoursLink).toBeVisible();
  await opHoursLink.click();

  await expect(page).toHaveURL(/\/gestao\/ponto\/banco-de-horas\?.*operador=/);
  const dayLink = page.locator(`#balance-day-link-${f.today}`);
  await expect(dayLink).toBeVisible();
  await dayLink.click();

  await expect(page).toHaveURL(/\/gestao\/ponto\?/);
  await expect(page.getByTestId('time-detail-panel')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Você está em' })
    .getByRole('link', { name: 'Banco de horas' })
    .click();
  await expect(page).toHaveURL(/\/gestao\/ponto\/banco-de-horas\?.*operador=/);
  await expect(page.locator(`#balance-day-link-${f.today}`)).toBeFocused();

  await page
    .getByRole('navigation', { name: 'Você está em' })
    .getByRole('link', { name: 'Relatório financeiro mensal' })
    .click();
  await expect(page).toHaveURL(new RegExp(`/relatorios/financeiro-mensal/${year}/${month}`));
  await expect(page.locator(`#month-hours-${f.today}-${f.operator.operatorId}`)).toBeFocused();
});

test('[T13] lost response, failed reread, renewal while editing, role change and branch switch', async ({
  page,
}) => {
  const f = await operationalFixture('T13');
  const f2 = await operationalFixture('T13-other');
  await joinBranch(f2, f.manager, 'Manager');

  await test.step('lost response and failed reread never resend write', async () => {
    await productLogin(page, f, f.operator, '/turno/ponto');
    let puts = 0;
    await page.route('**/bff/api/timeentry', async (route) => {
      if (route.request().method() === 'PUT') {
        puts++;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });

    await page.getByTestId('clock-tap-button').click();
    await expect(page.getByText('Resultado não confirmado')).toBeVisible();
    expect(puts).toBe(1);
    await page.unroute('**/bff/api/timeentry');

    let failReads = true;
    await page.route('**/bff/api/timeentry?*', async (route) => {
      if (failReads) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"errorMessages":["Falha temporária de leitura."]}',
        });
        return;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: 'Reler registros', exact: true }).click();
    await expect(page.getByText('Não foi possível reler os registros.')).toBeVisible();
    await expect(page.getByText('Resultado não confirmado')).toBeVisible();

    failReads = false;
    await page.unroute('**/bff/api/timeentry?*');
    await page.getByRole('button', { name: 'Reler registros', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toHaveCount(0);
    expect(puts).toBe(1);
  });

  await test.step('token renewal while editing preserves typed input and saves cleanly', async () => {
    const entry = await seedAdminDay(f, f.operator.operatorId!, f.today, [
      { clockIn: `${f.today}T08:00:00`, clockOut: `${f.today}T12:00:00` },
    ]);
    await productLogin(
      page,
      f,
      f.manager,
      `/gestao/ponto?de=${f.today}&ate=${f.today}&registro=${entry.id}`,
    );
    await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
    await page.getByLabel('Entrada 2', { exact: true }).fill('13:30');
    await page.getByLabel('Saída 2 (opcional)', { exact: true }).fill('17:30');

    await renewThroughBrowser(page, f);
    await expect(page.getByLabel('Entrada 2', { exact: true })).toHaveValue('13:30');
    await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
    await expect(page.getByText('Registro do dia atualizado.')).toBeVisible();

    const verified = (await getTimeentryTimeEntryId(entry.id, { client: f.verifier.client })).data;
    expect(verified.segments.filter((s) => s.active)).toHaveLength(2);

    // Committed segment add with dropped response: Reler registro must replace the unsaved draft
    // with the persisted segment without resending POST /timeentry/{id}/segment.
    let segmentPosts = 0;
    await page.route(`**/bff/api/timeentry/${entry.id}/segment`, async (route) => {
      if (route.request().method() === 'POST') {
        segmentPosts++;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
    await page.getByLabel('Entrada 3', { exact: true }).fill('18:00');
    await page.getByLabel('Saída 3 (opcional)', { exact: true }).fill('19:00');
    await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toBeVisible();
    expect(segmentPosts).toBe(1);
    await page.unroute(`**/bff/api/timeentry/${entry.id}/segment`);

    await page.getByRole('button', { name: 'Reler registro', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Descartar linha', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Editar segmento', exact: true })).toHaveCount(3);
    expect(segmentPosts).toBe(1);

    const afterReread = (await getTimeentryTimeEntryId(entry.id, { client: f.verifier.client }))
      .data;
    expect(afterReread.segments.filter((s) => s.active)).toHaveLength(3);

    // Uncommitted segment add (aborted before dispatch) + concurrent edit to a DIFFERENT segment
    // by another manager: Reler registro must show the other manager's correction AND preserve
    // the unsaved 19:30–20:30 draft so the manager can review/retry without retyping.
    let uncommittedPosts = 0;
    await page.route(`**/bff/api/timeentry/${entry.id}/segment`, async (route) => {
      if (route.request().method() === 'POST') {
        uncommittedPosts++;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
    await page.getByLabel('Entrada 4', { exact: true }).fill('19:30');
    await page.getByLabel('Saída 4 (opcional)', { exact: true }).fill('20:30');
    await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toBeVisible();
    expect(uncommittedPosts).toBe(1);
    await page.unroute(`**/bff/api/timeentry/${entry.id}/segment`);

    const seg1ToEdit = afterReread.segments.filter((s) => s.active)[0]!;
    await putTimeentrySegmentSegmentId(
      seg1ToEdit.id,
      { clockIn: seg1ToEdit.clockIn, clockOut: `${f.today}T12:15:00` },
      undefined,
      { client: f.verifier.client },
    );

    await page.getByRole('button', { name: 'Reler registro', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toHaveCount(0);
    await expect(page.getByLabel('Saída 1 (opcional)', { exact: true })).toHaveValue(/12:15$/);
    await expect(page.getByLabel('Entrada 4', { exact: true })).toHaveValue('19:30');
    await expect(page.getByLabel('Saída 4 (opcional)', { exact: true })).toHaveValue('20:30');
    await expect(page.getByRole('button', { name: 'Descartar linha', exact: true })).toHaveCount(1);
    expect(uncommittedPosts).toBe(1);
    await page.getByRole('button', { name: 'Descartar linha', exact: true }).click();

    // Distinct segments sharing the same display minute (seconds differ): blocking 21:00:20–21:00:50
    // while another manager saves 21:00:01–21:00:05 must NOT falsely treat the draft as committed.
    let sameMinutePosts = 0;
    await page.route(`**/bff/api/timeentry/${entry.id}/segment`, async (route) => {
      if (route.request().method() === 'POST') {
        sameMinutePosts++;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
    await page.getByLabel('Entrada 4', { exact: true }).fill(`${f.today}T21:00:20`);
    await page.getByLabel('Saída 4 (opcional)', { exact: true }).fill(`${f.today}T21:00:50`);
    await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toBeVisible();
    expect(sameMinutePosts).toBe(1);
    await page.unroute(`**/bff/api/timeentry/${entry.id}/segment`);

    await postTimeentryTimeEntryIdSegment(
      entry.id,
      { clockIn: `${f.today}T21:00:01`, clockOut: `${f.today}T21:00:05` },
      { client: f.verifier.client },
    );

    await page.getByRole('button', { name: 'Reler registro', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toHaveCount(0);
    await expect(page.getByLabel('Entrada 5', { exact: true })).toHaveValue(`${f.today}T21:00:20`);
    await expect(page.getByLabel('Saída 5 (opcional)', { exact: true })).toHaveValue(
      `${f.today}T21:00:50`,
    );
    await expect(page.getByRole('button', { name: 'Descartar linha', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Descartar linha', exact: true }).click();

    // Distinct segments differing only by fractional seconds: blocking 21:30:00.2–21:30:00.5
    // while another manager saves 21:30:00.01–21:30:00.05 must keep the draft editable.
    let fracPosts = 0;
    await page.route(`**/bff/api/timeentry/${entry.id}/segment`, async (route) => {
      if (route.request().method() === 'POST') {
        fracPosts++;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });
    await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
    await page.getByLabel('Entrada 5', { exact: true }).fill(`${f.today}T21:30:00.2`);
    await page.getByLabel('Saída 5 (opcional)', { exact: true }).fill(`${f.today}T21:30:00.5`);
    await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toBeVisible();
    expect(fracPosts).toBe(1);
    await page.unroute(`**/bff/api/timeentry/${entry.id}/segment`);

    await postTimeentryTimeEntryIdSegment(
      entry.id,
      { clockIn: `${f.today}T21:30:00.01`, clockOut: `${f.today}T21:30:00.05` },
      { client: f.verifier.client },
    );

    await page.getByRole('button', { name: 'Reler registro', exact: true }).click();
    await expect(page.getByText('Resultado não confirmado')).toHaveCount(0);
    await expect(page.getByLabel('Entrada 6', { exact: true })).toHaveValue(
      `${f.today}T21:30:00.2`,
    );
    await expect(page.getByLabel('Saída 6 (opcional)', { exact: true })).toHaveValue(
      `${f.today}T21:30:00.5`,
    );
    await expect(page.getByRole('button', { name: 'Descartar linha', exact: true })).toHaveCount(1);
    expect(fracPosts).toBe(1);
    await page.getByRole('button', { name: 'Descartar linha', exact: true }).click();
  });

  await test.step('committed create and delete with dropped responses resolve cleanly', async () => {
    const createDay = plus(f.today, -2);
    await page.goto(`${f.base}/gestao/ponto?de=${createDay}&ate=${f.today}`);

    let createPuts = 0;
    await page.route('**/bff/api/timeentry', async (route) => {
      if (route.request().method() === 'PUT') {
        createPuts++;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Registrar dia', exact: true }).click();
    const createPanel = page.getByTestId('time-detail-panel');
    const createDayBr = `${createDay.slice(8, 10)}/${createDay.slice(5, 7)}/${createDay.slice(0, 4)}`;
    await createPanel.getByLabel('Operador', { exact: true }).selectOption(f.incoming.operatorId!);
    await createPanel.getByLabel('Data', { exact: true }).fill(createDayBr);
    await createPanel.getByLabel('Data', { exact: true }).blur();
    await createPanel.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
    await createPanel.getByLabel('Entrada do segmento 1', { exact: true }).fill('08:00');
    await createPanel.getByLabel('Saída do segmento 1 (opcional)', { exact: true }).fill('12:00');
    await createPanel.getByRole('button', { name: 'Salvar dia', exact: true }).click();

    await expect(createPanel.getByText('Resultado não confirmado')).toBeVisible();
    expect(createPuts).toBe(1);
    await page.unroute('**/bff/api/timeentry');

    // Editing the form date after a dropped create must NEVER divert recovery to another day.
    const otherDay = plus(f.today, -3);
    const otherDayBr = `${otherDay.slice(8, 10)}/${otherDay.slice(5, 7)}/${otherDay.slice(0, 4)}`;
    await createPanel.getByLabel('Data', { exact: true }).fill(otherDayBr);
    await createPanel.getByLabel('Data', { exact: true }).blur();

    // Fail the first detail read during recovery: target must NOT be lost on retry.
    let failFirstDetail = true;
    await page.route('**/bff/api/timeentry/*', async (route) => {
      if (failFirstDetail && route.request().method() === 'GET') {
        failFirstDetail = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"errorMessages":["Falha temporária no detalhe."]}',
        });
        return;
      }
      await route.continue();
    });
    await createPanel.getByRole('button', { name: 'Reler lista e conferir', exact: true }).click();
    await expect(createPanel.getByText('Não foi possível reler os registros.')).toBeVisible();
    await expect(createPanel.getByText('Resultado não confirmado')).toBeVisible();
    await page.unroute('**/bff/api/timeentry/*');

    await createPanel.getByRole('button', { name: 'Reler lista e conferir', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Remover registro do dia', exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId('time-detail-panel')).toContainText(createDayBr);
    expect(createPuts).toBe(1);

    const createdList = (
      await getTimeentry(
        { OperatorId: f.incoming.operatorId!, DateFrom: createDay, DateTo: createDay },
        { client: f.verifier.client },
      )
    ).data.items;
    expect(createdList).toHaveLength(1);
    const createdId = createdList[0]!.id;

    let deletes = 0;
    await page.route(`**/bff/api/timeentry/${createdId}`, async (route) => {
      if (route.request().method() === 'DELETE') {
        deletes++;
        await route.fetch();
        await route.abort('failed');
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Remover registro do dia', exact: true }).click();
    const removeDialog = page.getByRole('dialog', { name: 'Remover registro do dia' });
    await removeDialog
      .getByRole('button', { name: 'Confirmar remoção do dia', exact: true })
      .click();
    await expect(page.getByText('Resultado não confirmado')).toBeVisible();
    expect(deletes).toBe(1);
    await page.unroute(`**/bff/api/timeentry/${createdId}`);

    await page.getByRole('button', { name: 'Reler registro', exact: true }).click();
    await expect(page.getByTestId('time-detail-panel')).toHaveCount(0);
    await expect(page.getByTestId(`time-entry-row-${createdId}`)).toHaveCount(0);
    expect(deletes).toBe(1);
  });

  await test.step('role change and branch switch close open dialogs and isolate scope', async () => {
    const reopenDay = await seedAdminDay(f, f.incoming.operatorId!, f.today, [
      { clockIn: `${f.today}T08:00:00`, clockOut: `${f.today}T11:00:00` },
    ]);
    await page.goto(`${f.base}/gestao/ponto?de=${f.today}&ate=${f.today}&registro=${reopenDay.id}`);
    await expect(page.getByTestId('time-detail-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Remover registro do dia', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Remover registro do dia' })).toBeVisible();

    await page.goto(`${f2.base}/gestao/ponto`);
    await expect(page.getByRole('dialog', { name: 'Remover registro do dia' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Gestão de ponto', exact: true })).toBeVisible();

    await page.goto(`${f.base}/gestao/ponto?de=${f.today}&ate=${f.today}`);
    await changeRole(f, f.manager, 'Member');
    try {
      await page.evaluate(() => {
        window.dispatchEvent(new Event('focus'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect(page).toHaveURL(/\/turno\/hoje/, { timeout: 20_000 });
    } finally {
      await changeRole(f, f.manager, 'Manager');
    }
  });
});

test('[T14] keyboard, focus return, 375 px, 200% text, both themes and axe on every M9 screen', async ({
  page,
}) => {
  const f = await operationalFixture('T14');
  const entry = await seedAdminDay(f, f.operator.operatorId!, f.today, [
    { clockIn: `${f.today}T08:00:00`, clockOut: `${f.today}T12:00:00` },
  ]);

  const checkSurface = async (route: string, label: string) => {
    for (const theme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${f.base}${route}`);
      await page.evaluate((t) => {
        document.documentElement.dataset.themePreference = t;
      }, theme);
      await expect(page.getByRole('main')).toBeVisible();
      await runAxe(page, `${label} (${theme}, 1440)`);

      await page.setViewportSize({ width: 375, height: 812 });
      const overflow375 = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow375, `horizontal overflow at 375px on ${label}`).toBeLessThanOrEqual(2);

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      const overflow200 = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow200, `horizontal overflow at 200% text on ${label}`).toBeLessThanOrEqual(4);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
    }
  };

  await productLogin(page, f, f.operator, '/turno/ponto');
  await checkSurface('/turno/ponto', 'Ponto');
  await checkSurface('/turno/minhas-transacoes', 'Minhas transações');
  await checkSurface('/turno/banco-de-horas', 'Meu banco de horas');

  await productLogin(page, f, f.manager, `/gestao/ponto?de=${f.today}&ate=${f.today}`);
  await page.setViewportSize({ width: 900, height: 900 });
  const openBtn = page.locator(`#time-row-${entry.id}`);
  await openBtn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('time-detail-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Voltar para a lista', exact: true }).click();
  await expect(openBtn).toBeFocused();

  await checkSurface(`/gestao/ponto?de=${f.today}&ate=${f.today}`, 'Gestão de ponto');
  await checkSurface('/gestao/ponto/banco-de-horas', 'Banco de horas da equipe');
});
