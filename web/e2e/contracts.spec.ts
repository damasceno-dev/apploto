import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  deleteProductProductId,
  getBranchMyBranches,
  getInvitationId,
  getPlatformOnboarding,
  getSession,
  getSessionSessionIdReview,
  getSessionOpeningProposal,
  getTimeentryTimeEntryId,
  isApiError,
  postInvitation,
  postInvitationAccept,
  postInvitationIdCancel,
  postInvitationIdReissue,
  postInvitationPreview,
  postPlatformOnboarding,
  postSessionDeclare,
  postSessionSessionIdApprove,
  postSessionSessionIdConferir,
  postSessionSessionIdRearrange,
  postSessionSessionIdReject,
  postSessionSessionIdSubmit,
  postBranchSession,
  postOperator,
  postUserForgotPassword,
  postUserLogin,
  putSessionSessionIdItems,
  putTimeentry,
  toIfMatch,
  type ApiClient,
  type ResponseDailyCloseReviewJson,
} from '@loto/api';
import { addDays, parseCalendarDate } from '@loto/core';
import {
  anonymousClient,
  googleAs,
  login,
  loseBffAnswer,
  mailCount,
  nextLink,
  person,
  recordBff,
  teamFixture,
  tokenClient,
  type TeamFixture,
} from './account-helpers';
import { axeViolations, br } from './admin-helpers';
import {
  finishSyntheticSession,
  operationalFixture,
  productLogin,
  startSyntheticSession,
  type OperationalFixture,
} from './operational-fixtures';
import { branchClock, keyboardPress } from './operational-proof-helpers';
import { readState } from './stack';

// Web M13 — contract follow-ups, K01–K16: deactivated products in a close (gap AA), cancelling an
// invitation (gap AC), the invited branch's id, stable error codes, the Plataforma list (gap AB),
// recording and moving a past shift, and a Member's clock tap beside a manager's edit. Real API,
// real Mailpit; UI identities and API identities are always different people.

const reviewOf = (f: OperationalFixture, id: string) =>
  getSessionSessionIdReview(id, { client: f.verifier.client }).then((read) => read.data);
const productOf = (f: OperationalFixture, name: string) =>
  f.products.find((row) => row.name === name)!;

/** Saves `values` (product name → amount, every other product 0) as `client`, the session's own counter. */
async function saveCount(
  f: OperationalFixture,
  id: string,
  client: ApiClient,
  values: Record<string, number>,
) {
  const review = (await getSessionSessionIdReview(id, { client })).data;
  await putSessionSessionIdItems(
    id,
    {
      items: review.items
        .filter((row) => !row.isCashVarianceProduct)
        .map((row) => ({ productId: row.productId, value: values[row.productName] ?? 0 })),
    },
    { 'If-Match': toIfMatch(review.version) },
    { client },
  );
}
async function conferAndSubmit(id: string, client: ApiClient) {
  let review: ResponseDailyCloseReviewJson = (await getSessionSessionIdReview(id, { client })).data;
  const conferred = (
    await postSessionSessionIdConferir(
      id,
      {
        confirmationToken: review.count.confirmationToken,
        countRevision: review.count.countRevision,
        ledgerRevision: review.count.ledgerRevision,
        openingRevision: review.count.openingRevision,
      },
      { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(review.version) },
      { client },
    )
  ).data;
  review = (await getSessionSessionIdReview(id, { client })).data;
  await postSessionSessionIdSubmit(
    id,
    {
      attemptId: conferred.attempt.id,
      countRevision: review.count.countRevision,
      ledgerRevision: review.count.ledgerRevision,
      openingRevision: review.count.openingRevision,
    },
    { 'If-Match': toIfMatch(review.version) },
    { client },
  );
}
async function approveAs(f: OperationalFixture, id: string, client: ApiClient) {
  const review = await reviewOf(f, id);
  await postSessionSessionIdApprove(
    id,
    { mode: 'Independent' },
    { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(review.version) },
    { client },
  );
}
/** Conferir and Enviar para aprovação through the close page as it stands. */
async function conferAndSendThroughUi(page: Page, f: OperationalFixture, id: string) {
  await expect(page.getByText('Contagem sincronizada')).toBeVisible();
  await page.getByRole('button', { name: 'Conferir', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Resultado da conferência/ })).toBeVisible();
  await page.getByRole('button', { name: 'Enviar para aprovação', exact: true }).click();
  await expect.poll(async () => (await reviewOf(f, id)).status).toBe('Submitted');
}

test('[K01] a product deactivated while the close is in draft is corrected, conferred, submitted and approved', async ({
  page,
}) => {
  const f = await operationalFixture('K01');
  const telesena = productOf(f, 'Telesena');
  const session = await startSyntheticSession(f);
  await saveCount(f, session.id, f.operator.client, { Dinheiro: 40, Telesena: 100 });
  await deleteProductProductId(telesena.id, { client: f.owner.client });

  await productLogin(page, f, f.operator, `/fechamentos/${session.id}`);
  await expect(page.getByText('Produto desativado nesta contagem')).toBeVisible();
  await expect(page.getByText('Telesena: Desativado', { exact: true }).first()).toBeVisible();
  const field = page.getByLabel('Fechamento · Telesena', { exact: true });
  await expect(field).toHaveValue('100,00');
  // Clearing the row is not a removal: the save waits for a value.
  await field.fill('');
  await expect(
    page.getByText('Produto desativado: informe o valor corrigido (0 se não houver mais).'),
  ).toBeVisible();
  await field.fill('150');
  await conferAndSendThroughUi(page, f, session.id);

  const submitted = await reviewOf(f, session.id);
  const row = submitted.items.find((item) => item.productId === telesena.id)!;
  expect(row.closingValue).toBe(150);
  expect(row.isProductActive).toBe(false);
  // §6.12 unchanged: closing 40 + 150 − opening 0 − movements 0.
  expect(submitted.items.find((item) => item.isCashVarianceProduct)!.closingValue).toBe(190);

  await approveAs(f, session.id, f.manager.client);
  const approved = await reviewOf(f, session.id);
  expect(approved.status).toBe('Approved');
  expect(approved.items.find((item) => item.productId === telesena.id)!.closingValue).toBe(150);
  expect(approved.items.every((item) => item.isEditable === false)).toBe(true);
});

test('[K02] the same on a returned close; the next opening carries the correction and the product is gone', async ({
  page,
}) => {
  const f = await operationalFixture('K02');
  const telesena = productOf(f, 'Telesena');
  const session = await startSyntheticSession(f);
  await saveCount(f, session.id, f.operator.client, { Dinheiro: 30, Telesena: 100 });
  await conferAndSubmit(session.id, f.operator.client);
  await finishSyntheticSession(f, session.id);
  await postSessionSessionIdReject(
    session.id,
    { rejectionReason: 'Telesena contada a mais' },
    { client: f.manager.client },
  );
  await deleteProductProductId(telesena.id, { client: f.owner.client });

  await productLogin(page, f, f.operator, `/fechamentos/${session.id}/correcao`);
  await expect(page.getByText('Telesena contada a mais').first()).toBeVisible();
  await expect(page.getByText('Produto desativado nesta contagem')).toBeVisible();
  await page.getByLabel('Fechamento · Telesena', { exact: true }).fill('0');
  await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('130');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await conferAndSendThroughUi(page, f, session.id);
  await approveAs(f, session.id, f.manager.client);

  const proposal = (
    await getSessionOpeningProposal(
      { accountId: f.cashboxes[0]!.id },
      { client: f.verifier.client },
    )
  ).data;
  const cash = proposal.items.find((row) => row.productName === 'Dinheiro')!;
  expect(cash.value).toBe(130);
  const retired = proposal.items.find((row) => row.productId === telesena.id)!;
  expect(retired.value).toBe(0);
  expect(retired.isProductActive).toBe(false);
  const next = await startSyntheticSession(f, f.incoming);
  const nextReview = await reviewOf(f, next.id);
  expect(nextReview.items.find((row) => row.productName === 'Dinheiro')!.openingValue).toBe(130);
  expect(nextReview.items.some((row) => row.productId === telesena.id)).toBe(false);
  await page.goto(`${f.base}/fechamentos/${next.id}`);
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByLabel('Fechamento · Telesena', { exact: true })).toHaveCount(0);
});

test('[K03] a stale page that leaves the deactivated product out does not delete its count', async ({
  page,
}) => {
  const f = await operationalFixture('K03');
  const telesena = productOf(f, 'Telesena');
  const session = await startSyntheticSession(f);
  await saveCount(f, session.id, f.operator.client, { Dinheiro: 10, Telesena: 70 });
  await deleteProductProductId(telesena.id, { client: f.owner.client });
  await productLogin(page, f, f.operator, `/fechamentos/${session.id}`);
  await expect(page.getByLabel('Fechamento · Telesena', { exact: true })).toHaveValue('70,00');
  // An older client that does not know the row sends the save without it.
  await page.route(`**/bff/api/session/${session.id}/items`, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    const body = route.request().postDataJSON() as { items: { productId: string }[] };
    await route.continue({
      postData: JSON.stringify({
        ...body,
        items: body.items.filter((item) => item.productId !== telesena.id),
      }),
    });
  });
  await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('15');
  await expect(page.getByText('Contagem sincronizada')).toBeVisible();
  const review = await reviewOf(f, session.id);
  expect(review.items.find((row) => row.productName === 'Dinheiro')!.closingValue).toBe(15);
  expect(review.items.find((row) => row.productId === telesena.id)!.closingValue).toBe(70);
});

test('[K04] Products names the unapproved closes that still count a product before deactivating', async ({
  page,
}) => {
  const f = await operationalFixture('K04');
  const session = await startSyntheticSession(f);
  await saveCount(f, session.id, f.operator.client, { Telesena: 25 });
  await productLogin(page, f, f.manager, '/gestao/produtos');
  await page.getByRole('button', { name: /Desativar.*Telesena/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Desativar Telesena?' });
  await expect(dialog.getByText(/1 fechamento não aprovado conta este produto/)).toBeVisible();
  await expect(dialog.getByText(new RegExp(f.cashboxes[0]!.name))).toBeVisible();
  await expect(dialog.getByText(/Rascunho/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Desativar produto' }).click();
  await expect(page.getByText('Produto desativado.')).toBeVisible();
  // The close keeps the count and can still correct it.
  const review = await reviewOf(f, session.id);
  const row = review.items.find((item) => item.productName === 'Telesena')!;
  expect(row.closingValue).toBe(25);
  expect(row.isProductActive).toBe(false);
});

async function invite(f: TeamFixture, label: string, role: 'Member' | 'Manager' | 'Admin') {
  const user = person(f.prefix, label);
  const issued = (await postInvitation({ email: user.email, role }, { client: await f.api() }))
    .data;
  return { user, issued, link: await nextLink(f.state, user.email, f.seen) };
}

test('[K05] cancel an invitation: its open link stops working; a Manager cannot cancel an Admin invitation', async ({
  page,
  browser,
}) => {
  const f = await teamFixture('K05');
  const manager = (await f.member('gerente', 'Manager')).credentials;
  const member = await invite(f, 'cancelado', 'Member');
  const admin = await invite(f, 'admin', 'Admin');

  await login(page, f.state, manager);
  await page.goto(`${f.base}/gestao/membros?aba=convites`);
  await expect(page.getByText(member.user.email)).toBeVisible();
  await expect(
    page.getByRole('button', { name: new RegExp(`Cancelar convite.*${admin.user.email}`) }),
  ).toHaveCount(0);
  await page
    .getByRole('button', { name: new RegExp(`Cancelar convite.*${member.user.email}`) })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Cancelar convite?' });
  await dialog.getByRole('button', { name: 'Cancelar convite' }).click();
  await expect(page.getByText(`Convite para ${member.user.email} cancelado.`)).toBeVisible();
  // It leaves the pending list; every status shows it, marked for what it is.
  await expect(page.getByText(member.user.email)).toHaveCount(0);
  await page.getByLabel('Situação', { exact: true }).selectOption('todas');
  await expect(
    page
      .getByRole('row')
      .filter({ hasText: member.user.email })
      .getByText('Cancelado', { exact: true }),
  ).toBeVisible();

  const refused = await postInvitationPreview(
    { token: member.link.token },
    { client: anonymousClient(f.state) },
  ).catch((error: unknown) => error);
  expect(isApiError(refused) && refused.status).toBe(409);
  expect(isApiError(refused) && refused.errorCode).toBe('SECURITY_TOKEN_INVALID');
  const guest = await browser.newContext();
  const tab = await guest.newPage();
  await tab.goto(member.link.url);
  await expect(tab.getByText('Peça um novo convite a quem administra a lotérica.')).toBeVisible();
  await expect(tab.getByRole('button', { name: 'Criar conta e entrar' })).toHaveCount(0);
  await guest.close();

  // The server holds the same matrix: a Manager's direct call cannot cancel the Admin invitation.
  const managerLogin = (await postUserLogin(manager, { client: anonymousClient(f.state) })).data;
  const managerBranch = (
    await postBranchSession(
      { branchId: f.branchId },
      { client: tokenClient(f.state, managerLogin.responseToken.token) },
    )
  ).data;
  const denied = await postInvitationIdCancel(admin.issued.id, null, {
    client: tokenClient(f.state, managerBranch.token),
  }).catch((error: unknown) => error);
  expect(isApiError(denied) && denied.status).toBe(404);
  expect((await getInvitationId(admin.issued.id, { client: await f.api() })).data.status).toBe(
    'Pending',
  );
});

test('[K06] cancel and accept at the same moment: one result, and each screen tells the truth', async ({
  page,
  browser,
}) => {
  const f = await teamFixture('K06');
  // Accept wins: the person accepts while the manager's confirmation is open.
  const first = (await f.member('ja-tem-conta', 'Member')).credentials;
  const other = await teamFixture('K06b');
  await postInvitation({ email: first.email, role: 'Member' }, { client: await other.api() });
  const firstLink = await nextLink(f.state, first.email, f.seen);
  await login(page, other.state, other.owner);
  await page.goto(`${other.base}/gestao/membros?aba=convites`);
  await page.getByRole('button', { name: new RegExp(`Cancelar convite.*${first.email}`) }).click();
  const signedIn = (await postUserLogin(first, { client: anonymousClient(f.state) })).data;
  await postInvitationAccept(
    { token: firstLink.token },
    { client: tokenClient(f.state, signedIn.responseToken.token) },
  );
  await page
    .getByRole('dialog', { name: 'Cancelar convite?' })
    .getByRole('button', { name: 'Cancelar convite' })
    .click();
  await expect(page.getByText('Este convite já foi aceito.')).toBeVisible();
  await expect(page.getByText(`Convite para ${first.email} cancelado.`)).toHaveCount(0);

  // Cancel wins: the guest's open page then refuses, and no account or membership appears.
  const second = await invite(other, 'cancela-antes', 'Member');
  const guest = await browser.newContext();
  const tab = await guest.newPage();
  await tab.goto(second.link.url);
  await expect(tab.getByRole('button', { name: 'Criar conta e entrar' })).toBeVisible();
  await page.reload();
  await page
    .getByRole('button', { name: new RegExp(`Cancelar convite.*${second.user.email}`) })
    .click();
  await page
    .getByRole('dialog', { name: 'Cancelar convite?' })
    .getByRole('button', { name: 'Cancelar convite' })
    .click();
  await expect(page.getByText(`Convite para ${second.user.email} cancelado.`)).toBeVisible();
  await tab.getByRole('textbox', { name: 'Nome', exact: true }).fill('Pessoa K06');
  await tab.getByLabel('Senha', { exact: true }).fill(second.user.password);
  await tab.getByLabel('Repita a senha').fill(second.user.password);
  await tab.getByRole('button', { name: 'Criar conta e entrar' }).click();
  await expect(tab.getByText('O código é inválido, expirou ou já foi utilizado.')).toBeVisible();
  await expect(tab.getByText(/Você agora faz parte de/)).toHaveCount(0);
  await guest.close();
  const noAccount = await postUserLogin(second.user, { client: anonymousClient(f.state) }).catch(
    (error: unknown) => error,
  );
  expect(isApiError(noAccount) && noAccount.status).toBe(401);

  // Truly simultaneous: the manager's cancel is held at the BFF until the accept is in flight, then
  // both reach the server together. Exactly one wins; the screen and the stored state agree.
  const third = (await f.member('ao-mesmo-tempo', 'Member')).credentials;
  const raced = (
    await postInvitation({ email: third.email, role: 'Member' }, { client: await other.api() })
  ).data;
  const raceLink = await nextLink(f.state, third.email, f.seen);
  const thirdSignedIn = (await postUserLogin(third, { client: anonymousClient(f.state) })).data;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let arrived: () => void = () => {};
  const reached = new Promise<void>((resolve) => (arrived = resolve));
  await page.route(`**/bff/api/invitation/${raced.id}/cancel`, async (route) => {
    arrived();
    await held;
    await route.continue();
  });
  await page.reload();
  await page.getByRole('button', { name: new RegExp(`Cancelar convite.*${third.email}`) }).click();
  await page
    .getByRole('dialog', { name: 'Cancelar convite?' })
    .getByRole('button', { name: 'Cancelar convite' })
    .click();
  await reached;
  const accepting = postInvitationAccept(
    { token: raceLink.token },
    { client: tokenClient(f.state, thirdSignedIn.responseToken.token) },
  ).then(
    () => 'accepted' as const,
    (error: unknown) => error,
  );
  release();
  const acceptOutcome = await accepting;
  await page.unroute(`**/bff/api/invitation/${raced.id}/cancel`);
  const stored = (await getInvitationId(raced.id, { client: await other.api() })).data;
  const thirdBranches = await branchIdsOf(f, third);
  if (acceptOutcome === 'accepted') {
    expect(stored.status).toBe('Accepted');
    expect(stored.cancelledAt ?? null).toBeNull();
    expect(thirdBranches).toContain(other.branchId);
    await expect(page.getByText('Este convite já foi aceito.')).toBeVisible();
    await expect(page.getByText(`Convite para ${third.email} cancelado.`)).toHaveCount(0);
  } else {
    expect(isApiError(acceptOutcome)).toBe(true);
    expect(stored.cancelledAt ?? null).not.toBeNull();
    expect(thirdBranches).not.toContain(other.branchId);
    await expect(page.getByText(`Convite para ${third.email} cancelado.`)).toBeVisible();
  }
});

test('[K07] a lost answer on Cancelar convite is settled by reading the invitation, never by sending again', async ({
  page,
}) => {
  const f = await teamFixture('K07');
  const target = await invite(f, 'perdida', 'Member');
  await login(page, f.state, f.owner);
  await page.goto(`${f.base}/gestao/membros?aba=convites`);
  const sent = recordBff(page);
  await loseBffAnswer(page, `/bff/api/invitation/${target.issued.id}/cancel`, 'POST');
  await page
    .getByRole('button', { name: new RegExp(`Cancelar convite.*${target.user.email}`) })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Cancelar convite?' });
  await dialog.getByRole('button', { name: 'Cancelar convite' }).click();
  await expect(dialog.getByText('Resultado não confirmado')).toBeVisible();
  await dialog.getByRole('button', { name: 'Verificar o resultado' }).click();
  await expect(page.getByText(`Convite para ${target.user.email} cancelado.`)).toBeVisible();
  expect(sent.filter((line) => line.startsWith('POST /bff/api/invitation/'))).toHaveLength(1);
  expect(
    sent.filter((line) => line === `GET /bff/api/invitation/${target.issued.id}`),
  ).toHaveLength(1);

  // A confirmation left open while someone reissues the invitation (review round 2): confirming it does not revoke
  // the new link; the server's answer is shown and the invitation stays pending.
  const stale = await invite(f, 'confirmacao-antiga', 'Member');
  await page.reload();
  await page
    .getByRole('button', { name: new RegExp(`Cancelar convite.*${stale.user.email}`) })
    .click();
  const open = page.getByRole('dialog', { name: 'Cancelar convite?' });
  await expect(open).toBeVisible();
  const reissued = (await postInvitationIdReissue(stale.issued.id, null, { client: await f.api() }))
    .data;
  expect(reissued.issueRevision).toBe(2);
  const newLink = await nextLink(f.state, stale.user.email, new Set([...f.seen]));
  expect(newLink.token).not.toBe(stale.link.token);
  await open.getByRole('button', { name: 'Cancelar convite' }).click();
  await expect(
    open.getByText(
      'O convite foi reenviado depois que você o leu, com um novo link. Confira o convite antes de tentar de novo.',
    ),
  ).toBeVisible();
  const kept = (await getInvitationId(stale.issued.id, { client: await f.api() })).data;
  expect(kept.status).toBe('Pending');
  expect(kept.cancelledAt ?? null).toBeNull();
  expect(
    (await postInvitationPreview({ token: newLink.token }, { client: anonymousClient(f.state) }))
      .data.branchId,
  ).toBe(f.branchId);
});

const branchIdsOf = async (f: TeamFixture, user: { email: string; password: string }) => {
  const signedIn = (await postUserLogin(user, { client: anonymousClient(f.state) })).data;
  return (
    await getBranchMyBranches({ client: tokenClient(f.state, signedIn.responseToken.token) })
  ).data.branches
    .map((branch) => branch.id)
    .sort();
};
async function expectInvitedBranch(page: Page, name: string, branchId: string) {
  await expect(page.getByText(`Você agora faz parte de ${name}.`)).toBeVisible();
  await page.getByRole('button', { name: `Abrir ${name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/f/${branchId}/`));
}

test('[K08] two branches with the same name and a lost accept: the invited branch is confirmed by its id', async ({
  page,
}) => {
  const f = await teamFixture('K08');
  const twin = await teamFixture('K08b', { branchName: f.branchName });
  const person1 = (await f.member('gemea', 'Member')).credentials;
  await postInvitation({ email: person1.email, role: 'Member' }, { client: await twin.api() });
  const link = await nextLink(f.state, person1.email, f.seen);
  await login(page, f.state, person1);
  await page.goto(link.url);
  const sent = recordBff(page);
  await loseBffAnswer(page, '/bff/api/invitation/accept', 'POST');
  await page.getByRole('button', { name: 'Aceitar convite' }).click();
  await page.getByRole('button', { name: 'Verifique se você já tem acesso' }).click();
  await expectInvitedBranch(page, f.branchName, twin.branchId);
  expect(sent.filter((line) => line === 'POST /bff/api/invitation/accept')).toHaveLength(1);
  expect(await branchIdsOf(f, person1)).toEqual([f.branchId, twin.branchId].sort());
});

test('[K09] the same for Criar conta and for Continuar com Google', async ({ page, browser }) => {
  const f = await teamFixture('K09');
  const twin = await teamFixture('K09b', { branchName: f.branchName });
  // Criar conta: the account is created and joins the twin; only the answer is lost.
  const guest = await invite(twin, 'nova', 'Member');
  await page.goto(guest.link.url);
  const sent = recordBff(page);
  await loseBffAnswer(page, '/bff/session/invitation', 'POST');
  await page.getByRole('textbox', { name: 'Nome', exact: true }).fill('Pessoa K09');
  await page.getByLabel('Senha', { exact: true }).fill(guest.user.password);
  await page.getByLabel('Repita a senha').fill(guest.user.password);
  await page.getByRole('button', { name: 'Criar conta e entrar' }).click();
  await page.getByRole('button', { name: 'Entrar para conferir' }).click();
  await page.getByLabel('E-mail').fill(guest.user.email);
  await page.getByLabel('Senha', { exact: true }).fill(guest.user.password);
  await page.getByRole('button', { name: 'Entrar e aceitar' }).click();
  await expectInvitedBranch(page, f.branchName, twin.branchId);
  expect(sent.filter((line) => line === 'POST /bff/session/invitation')).toHaveLength(1);
  expect(sent.filter((line) => line === 'POST /bff/api/invitation/accept')).toHaveLength(0);

  // Google: the account is created through the invitation; the answer is lost and signing in settles it.
  const google = await invite(twin, 'google', 'Member');
  const device = await browser.newContext();
  const tab = await device.newPage();
  await googleAs(tab, f.state, () => google.user.email);
  await loseBffAnswer(tab, '/bff/session/google', 'POST');
  await tab.goto(google.link.url);
  await tab.getByRole('tab', { name: 'Continuar com Google' }).click();
  await tab.getByLabel('Seu nome').fill('Google K09');
  await tab.getByRole('tabpanel').getByRole('button', { name: 'Continuar com Google' }).click();
  await tab.getByRole('button', { name: 'Entrar com Google para conferir' }).click();
  await expectInvitedBranch(tab, f.branchName, twin.branchId);
  await device.close();
});

test('[K10] coded refusals lead to the right step even when the message text changes', async ({
  page,
  browser,
}) => {
  const f = await teamFixture('K10');
  // Every coded refusal reaching this page carries other words; the decision must read the code.
  const rewrite = async (target: Page, pattern: string) =>
    target.route(pattern, async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      if (response.status() < 400 || !body.includes('errorCode'))
        return route.fulfill({ response, body });
      const parsed = JSON.parse(body) as { errorMessages: string[]; errorCode?: string };
      await route.fulfill({
        response,
        body: JSON.stringify({
          ...parsed,
          errorMessages: parsed.errorMessages.map(() => 'Texto reescrito pelo teste.'),
        }),
      });
    });

  // GOOGLE_LINK_PROOF_REQUIRED opens the password proof step.
  await googleAs(page, f.state, () => f.owner.email);
  await rewrite(page, '**/bff/session/google');
  await page.goto(`${f.state.webUrl}/entrar`);
  await page.getByRole('button', { name: 'Continuar com Google' }).click();
  await expect(page.getByRole('heading', { name: 'Confirme sua senha do Lotero' })).toBeVisible();

  // INVITATION_EMAIL_MISMATCH replaces Aceitar convite with Sair e usar outra conta.
  const stranger = (await f.member('outra-pessoa', 'Member')).credentials;
  const target = await invite(f, 'convidada', 'Member');
  const device = await browser.newContext();
  const tab = await device.newPage();
  await rewrite(tab, '**/bff/api/invitation/accept');
  await login(tab, f.state, stranger);
  await tab.goto(target.link.url);
  await tab.getByRole('button', { name: 'Aceitar convite' }).click();
  await expect(tab.getByText('Texto reescrito pelo teste.')).toBeVisible();
  await expect(tab.getByRole('button', { name: 'Aceitar convite' })).toHaveCount(0);
  await expect(tab.getByRole('button', { name: 'Sair e usar outra conta' })).toBeVisible();
  await device.close();

  // SECURITY_TOKEN_INVALID on Redefinir senha is the unusable-link screen; nothing else is.
  const mails = new Set<string>();
  for (let index = await mailCount(f.state, f.owner.email); index > 0; index--)
    await nextLink(f.state, f.owner.email, mails).catch(() => null);
  await postUserForgotPassword({ email: f.owner.email }, { client: anonymousClient(f.state) });
  const reset = await nextLink(f.state, f.owner.email, mails);
  const resetDevice = await browser.newContext();
  const resetTab = await resetDevice.newPage();
  // First a busy refusal (another code, same rewritten words): the form stays, with the message.
  let code = 'SECURITY_COORDINATION_BUSY';
  await resetTab.route('**/bff/api/user/reset-password', async (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ errorMessages: ['Texto reescrito pelo teste.'], errorCode: code }),
    }),
  );
  await resetTab.goto(reset.url);
  const submitReset = async () => {
    await resetTab.getByLabel('Nova senha', { exact: true }).fill('Nova-senha-k10-segura');
    await resetTab.getByLabel('Repita a nova senha').fill('Nova-senha-k10-segura');
    await resetTab.getByRole('button', { name: 'Salvar nova senha' }).click();
  };
  await submitReset();
  await expect(resetTab.getByText('Texto reescrito pelo teste.')).toBeVisible();
  await expect(resetTab.getByText('Não foi possível usar este link.')).toHaveCount(0);
  code = 'SECURITY_TOKEN_INVALID';
  await submitReset();
  await expect(resetTab.getByText('Não foi possível usar este link.')).toBeVisible();
  await expect(resetTab.getByRole('link', { name: 'Peça um novo link' })).toBeVisible();
  await resetDevice.close();
});

test('[K11] Plataforma lists every onboarding from the server, pages it, shows the owner invitation status and refuses everyone else', async ({
  page,
}) => {
  const state = await readState();
  const anonymous = anonymousClient(state);
  const platform = (await postUserLogin(state.users.operator, { client: anonymous })).data;
  const client = tokenClient(state, platform.responseToken.token);
  const prefix = `k11-${randomUUID().slice(0, 8)}`;
  const names: string[] = [];
  for (let index = 0; index < 21; index++) {
    const name = `Lista ${prefix} ${String(index).padStart(2, '0')}`;
    names.push(name);
    await postPlatformOnboarding(
      {
        requestId: randomUUID(),
        name,
        ownerEmail: `${prefix}-${index}@example.invalid`,
        terminals: [{ name: 'Terminal 1', pairedTabName: 'Fiado 1' }],
        additionalProducts: [],
        operators: [],
      },
      { client },
    );
  }
  const listed = (await getPlatformOnboarding({ Page: 1, PageSize: 20 }, { client })).data;
  expect(listed.items[0]!.branchName).toBe(names[20]);

  await page.goto(`${state.webUrl}/entrar`);
  await page.getByLabel('E-mail').fill(state.users.operator.email);
  await page.getByLabel('Senha', { exact: true }).fill(state.users.operator.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).not.toHaveURL(/\/entrar$/);
  await page.goto(`${state.webUrl}/plataforma`);
  const list = page.getByRole('list', { name: 'Cadastros feitos' });
  await expect(list.getByText(names[20]!)).toBeVisible();
  await expect(list.getByText(names[1]!)).toBeVisible();
  await expect(list.getByText(names[0]!)).toHaveCount(0);
  await expect(list.getByText('Pendente').first()).toBeVisible();
  await page.getByRole('button', { name: /Próxima/ }).click();
  await expect(list.getByText(names[0]!)).toBeVisible();
  await expect(list.getByText(names[20]!)).toHaveCount(0);
  // The search by code stays.
  await page.getByLabel('Consultar por código').fill(listed.items[0]!.requestId);
  await page.getByRole('button', { name: 'Consultar' }).click();
  await expect(page.getByRole('heading', { name: names[20]! })).toBeVisible();

  // Nobody else reads the list: an ordinary account is refused by the server and by the screen.
  const f = await teamFixture('K11');
  const ordinary = (await postUserLogin(f.owner, { client: anonymous })).data;
  const refused = await getPlatformOnboarding(
    {},
    { client: tokenClient(state, ordinary.responseToken.token) },
  ).catch((error: unknown) => error);
  expect(isApiError(refused) && refused.status).toBe(403);
  await login(page, f.state, f.owner);
  await page.goto(`${f.state.webUrl}/plataforma`);
  await expect(page.getByText('Esta área exige acesso de operador da plataforma.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Cadastros feitos' })).toHaveCount(0);
});

const yesterdayOf = (today: string) => addDays(parseCalendarDate(today)!, -1);

test('[K12] a manager records a forgotten shift; the next opening and the month show it', async ({
  page,
}) => {
  const f = await operationalFixture('K12');
  const yesterday = yesterdayOf(f.today);
  await productLogin(page, f, f.manager, `/gestao/fila?data=${yesterday}`);
  await page.getByRole('link', { name: 'Registrar turno esquecido' }).click();
  await expect(page).toHaveURL(/\/gestao\/turnos\/registrar\?data=/);
  await page.getByLabel('Caixa', { exact: true }).selectOption(f.cashboxes[0]!.id);
  await page.getByLabel('Início', { exact: true }).fill('08:00');
  await page.getByLabel('Fim', { exact: true }).fill('12:00');
  await page
    .getByLabel('Responsável pelo caixa', { exact: true })
    .selectOption(f.operator.operatorId!);
  await page.getByLabel('Motivo', { exact: true }).fill('Turno esquecido no sistema');
  await page.getByRole('button', { name: 'Registrar turno', exact: true }).click();
  await expect(page.getByText('Turno registrado no servidor.')).toBeVisible();
  // Not counted yet, it is no opening source: no later shift changes now.
  await expect(page.getByText('Nenhum turno seguinte teve a abertura alterada.')).toBeVisible();

  const declared = (
    await getSession(
      { AccountId: f.cashboxes[0]!.id, DateFrom: yesterday, DateTo: yesterday },
      { client: f.verifier.client },
    )
  ).data.items;
  expect(declared).toHaveLength(1);
  expect(declared[0]!.custody.origin).toBe('ManagerDeclared');
  expect(declared[0]!.custody.custodyState).toBe('Finished');

  // The counts are entered on the declared shift's close; the next shift inherits them.
  await page.getByRole('link', { name: 'Contar o turno' }).click();
  await expect(page).toHaveURL(new RegExp(`/fechamentos/${declared[0]!.id}`));
  await page.getByLabel('Fechamento · Dinheiro', { exact: true }).fill('55');
  for (const row of (await reviewOf(f, declared[0]!.id)).items.filter(
    (item) => !item.isCashVarianceProduct && item.productName !== 'Dinheiro',
  ))
    await page.getByLabel(`Fechamento · ${row.productName}`, { exact: true }).fill('0');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Contagem sincronizada')).toBeVisible();
  const proposal = (
    await getSessionOpeningProposal(
      { accountId: f.cashboxes[0]!.id },
      { client: f.verifier.client },
    )
  ).data;
  expect(proposal.sourceId).toBe(declared[0]!.id);
  expect(proposal.items.find((row) => row.productName === 'Dinheiro')!.value).toBe(55);

  // The month shows the declared day as an unapproved close.
  const [year, month] = [yesterday.slice(0, 4), Number(yesterday.slice(5, 7))];
  await page.goto(`${f.base}/relatorios/fechamento-mensal/${year}/${month}`);
  await expect(
    page.getByText(new RegExp(`${f.cashboxes[0]!.name} em ${br(yesterday)}`)),
  ).toBeVisible();

  // A historical date converts under that date's zone rules: 04/11/2018 00:30 did not exist in the branch
  // zone (daylight saving began at midnight). The field says so, focus goes to the summary, nothing is sent.
  await page.goto(`${f.base}/gestao/turnos/registrar`);
  const posted = recordBff(page);
  await page.getByLabel('Caixa', { exact: true }).selectOption(f.cashboxes[0]!.id);
  await page.getByLabel('Data do turno', { exact: true }).fill('04/11/2018');
  await page.getByLabel('Início', { exact: true }).fill('00:30');
  await page.getByLabel('Fim', { exact: true }).fill('02:00');
  await page
    .getByLabel('Responsável pelo caixa', { exact: true })
    .selectOption(f.operator.operatorId!);
  await page.getByLabel('Motivo', { exact: true }).fill('Data antiga');
  await page.getByRole('button', { name: 'Registrar turno', exact: true }).click();
  const summary = page.getByRole('alert').filter({ hasText: 'Confira os campos do turno.' });
  await expect(summary).toBeFocused();
  await expect(page.getByLabel('Início', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Fim', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');
  await expect(
    page.getByText(/Este horário não existe nesta data na filial/).first(),
  ).toBeVisible();
  expect(posted.filter((line) => line.startsWith('POST /bff/api/session/declare'))).toHaveLength(0);
});

async function declareThroughApi(f: OperationalFixture, day: string, from: string, to: string) {
  return (
    await postSessionDeclare(
      {
        accountId: f.cashboxes[0]!.id,
        custodianOperatorId: f.operator.operatorId!,
        startedAt: `${day}T${from}:00-03:00`,
        endedAt: `${day}T${to}:00-03:00`,
        reason: 'Turno de teste',
      },
      { 'Idempotency-Key': randomUUID() },
      { client: f.verifier.client },
    ).catch((error: unknown) => {
      throw new Error(
        `Declare refused: ${isApiError(error) ? error.errorMessages.join(' ') : String(error)}`,
      );
    })
  ).data.session;
}

test('[K13] rearrange a past shift; a locked month and a stale version are refused', async ({
  page,
  browser,
}) => {
  const f = await operationalFixture('K13');
  const yesterday = yesterdayOf(f.today);
  // A lockable month: the earliest close sets the branch's first month, so an approved shift in the
  // prior month makes that month lockable.
  const priorDay = addDays(parseCalendarDate(`${f.today.slice(0, 7)}-01`)!, -20);
  const prior = await declareThroughApi(f, priorDay, '08:00', '10:00');
  await saveCount(f, prior.id, f.manager.client, {});
  await conferAndSubmit(prior.id, f.manager.client);
  await approveAs(f, prior.id, f.verifier.client);
  const session = await declareThroughApi(f, yesterday, '08:00', '10:00');

  await productLogin(page, f, f.manager, `/fechamentos/${session.id}`);
  await page.getByRole('link', { name: 'Reposicionar turno' }).click();
  await expect(page.getByLabel('Início', { exact: true })).toHaveValue('08:00');
  await page.getByLabel('Início', { exact: true }).fill('13:00');
  await page.getByLabel('Fim', { exact: true }).fill('15:30');
  await page.getByLabel('Motivo', { exact: true }).fill('Horário corrigido');
  await page.getByRole('button', { name: 'Reposicionar turno', exact: true }).click();
  await expect(page.getByText('Turno registrado no servidor.')).toBeVisible();
  const moved = await reviewOf(f, session.id);
  expect(moved.custody.startedAt).toMatch(/T16:00:00/);

  // Stale version: another manager moves it first while this form is being filled. A background re-read
  // (refetch on focus, after the 30 s stale time) shows the new interval but never re-targets the form:
  // the If-Match stays the version the form was filled from, and the server refuses it.
  await page.reload();
  await expect(page.getByLabel('Início', { exact: true })).toHaveValue('13:00');
  await page.getByLabel('Fim', { exact: true }).fill('16:00');
  await page.getByLabel('Motivo', { exact: true }).fill('Ajuste de fim');
  const ifMatch: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/session/${session.id}/rearrange`))
      ifMatch.push(request.headers()['if-match'] ?? '');
  });
  await postSessionSessionIdRearrange(
    session.id,
    {
      startedAt: `${yesterday}T09:00:00-03:00`,
      endedAt: `${yesterday}T11:00:00-03:00`,
      reason: 'Outra correção',
    },
    { 'If-Match': toIfMatch(moved.version) },
    { client: f.verifier.client },
  );
  await page.waitForTimeout(31_000);
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
  await expect(page.getByText('09:00 – 11:00')).toBeVisible();
  await expect(
    page.getByText('O turno mudou desde que o formulário foi preenchido.'),
  ).toBeVisible();
  await expect(page.getByLabel('Início', { exact: true })).toHaveValue('13:00');
  await expect(page.getByLabel('Fim', { exact: true })).toHaveValue('16:00');
  await page.getByRole('button', { name: 'Reposicionar turno', exact: true }).click();
  await expect(page.getByText('O turno mudou desde a sua leitura.').first()).toBeVisible();
  expect(ifMatch).toEqual([toIfMatch(moved.version)]);
  expect((await reviewOf(f, session.id)).custody.startedAt).toMatch(/T12:00:00/);

  // Locked month: the screen will not send a date at or before the lock; the server refuses it.
  const { lockThrough } = await import('./reports-helpers');
  await lockThrough(f, Number(priorDay.slice(0, 4)), Number(priorDay.slice(5, 7)));
  await page.getByRole('button', { name: 'Ler o turno atual' }).click();
  await expect(page.getByLabel('Início', { exact: true })).toHaveValue('09:00');
  const lockedDay = addDays(parseCalendarDate(priorDay)!, 2);
  await page.getByLabel('Nova data', { exact: true }).fill(br(lockedDay));
  await page.getByLabel('Motivo', { exact: true }).fill('Para o mês bloqueado');
  await expect(page.getByText(/esta data está em mês bloqueado/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Reposicionar turno', exact: true }),
  ).toBeDisabled();
  const current = await reviewOf(f, session.id);
  const locked = await postSessionSessionIdRearrange(
    session.id,
    {
      startedAt: `${lockedDay}T08:00:00-03:00`,
      endedAt: `${lockedDay}T10:00:00-03:00`,
      reason: 'Mês bloqueado',
    },
    { 'If-Match': toIfMatch(current.version) },
    { client: f.verifier.client },
  ).catch((error: unknown) => error);
  expect(isApiError(locked) && locked.errorCode).toBe('DAILYCLOSE_LOCK_DATE_VIOLATION');

  // An endpoint left as shown keeps its exact stored instant (review round 2): the second 23:10 of 17/02/2018 (fall
  // back in the branch zone) and a start with seconds both survive a change of Fim alone. Own branch: these old
  // shifts must not touch the month lock above.
  const g = await operationalFixture('K13b');
  const instantOf = async (id: string) => (await reviewOf(g, id)).custody;
  const declareAt = async (startedAt: string, endedAt: string) =>
    (
      await postSessionDeclare(
        {
          accountId: g.cashboxes[0]!.id,
          custodianOperatorId: g.operator.operatorId!,
          startedAt,
          endedAt,
          reason: 'Instante exato',
        },
        { 'Idempotency-Key': randomUUID() },
        { client: g.verifier.client },
      )
    ).data.session;
  const repeated = await declareAt('2018-02-18T02:10:00Z', '2018-02-18T02:40:00Z');
  const seconds = await declareAt(`${yesterday}T11:00:49Z`, `${yesterday}T12:00:00Z`);
  const gContext = await browser.newContext();
  const gPage = await gContext.newPage();
  await productLogin(gPage, g, g.manager, `/gestao/turnos/${repeated.id}/reposicionar`);
  for (const [shift, shownStart, shownEnd, newEnd] of [
    [repeated, '23:10', '23:40', '23:50'],
    [seconds, '08:00', '09:00', '10:00'],
  ] as const) {
    await gPage.goto(`${g.base}/gestao/turnos/${shift.id}/reposicionar`);
    await expect(gPage.getByLabel('Início', { exact: true })).toHaveValue(shownStart);
    await expect(gPage.getByLabel('Fim', { exact: true })).toHaveValue(shownEnd);
    await gPage.getByLabel('Fim', { exact: true }).fill(newEnd);
    await gPage.getByLabel('Motivo', { exact: true }).fill('Só o fim');
    await gPage.getByRole('button', { name: 'Reposicionar turno', exact: true }).click();
    await expect(gPage.getByText('Turno registrado no servidor.')).toBeVisible();
  }
  // Crossing the repeated hour (review round 3): kept start 23:40 (UTC−2) and a new Fim of 23:20 is the second
  // 23:20 (UTC−3), 40 minutes later — valid. 22:50 exists once, before the start — refused on Fim, nothing sent.
  const crossing = await declareAt('2019-02-17T01:40:00Z', '2019-02-17T01:55:00Z');
  const crossingSent: string[] = [];
  gPage.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/session/${crossing.id}/rearrange`))
      crossingSent.push(request.url());
  });
  await gPage.goto(`${g.base}/gestao/turnos/${crossing.id}/reposicionar`);
  await expect(gPage.getByLabel('Início', { exact: true })).toHaveValue('23:40');
  await expect(gPage.getByLabel('Fim', { exact: true })).toHaveValue('23:55');
  await gPage.getByLabel('Motivo', { exact: true }).fill('Atravessa a hora repetida');
  await gPage.getByLabel('Fim', { exact: true }).fill('22:50');
  await gPage.getByRole('button', { name: 'Reposicionar turno', exact: true }).click();
  await expect(gPage.getByLabel('Fim', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(
    gPage.getByText('O fim precisa ser depois do início, no mesmo dia.').first(),
  ).toBeVisible();
  expect(crossingSent).toHaveLength(0);
  await gPage.getByLabel('Fim', { exact: true }).fill('23:20');
  await gPage.getByRole('button', { name: 'Reposicionar turno', exact: true }).click();
  await expect(gPage.getByText('Turno registrado no servidor.')).toBeVisible();
  expect(crossingSent).toHaveLength(1);
  const crossed = await instantOf(crossing.id);
  expect(Date.parse(crossed.startedAt!.replace(/Z?$/, 'Z'))).toBe(
    Date.parse('2019-02-17T01:40:00Z'),
  );
  expect(Date.parse(crossed.endedAt!.replace(/Z?$/, 'Z'))).toBe(Date.parse('2019-02-17T02:20:00Z'));
  await gContext.close();
  const keptRepeated = await instantOf(repeated.id);
  expect(Date.parse(`${keptRepeated.startedAt!.replace(/Z?$/, 'Z')}`)).toBe(
    Date.parse('2018-02-18T02:10:00Z'),
  );
  // The new end is the 23:50 after that start (the second one), not the first.
  expect(Date.parse(`${keptRepeated.endedAt!.replace(/Z?$/, 'Z')}`)).toBe(
    Date.parse('2018-02-18T02:50:00Z'),
  );
  const keptSeconds = await instantOf(seconds.id);
  expect(Date.parse(`${keptSeconds.startedAt!.replace(/Z?$/, 'Z')}`)).toBe(
    Date.parse(`${yesterday}T11:00:49Z`),
  );
  expect(Date.parse(`${keptSeconds.endedAt!.replace(/Z?$/, 'Z')}`)).toBe(
    Date.parse(`${yesterday}T13:00:00Z`),
  );
});

test('[K14] lost answers on both past-shift commands send nothing twice', async ({ page }) => {
  const f = await operationalFixture('K14');
  const yesterday = yesterdayOf(f.today);
  const keys: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/bff/api/session/declare'
    )
      keys.push(request.headers()['idempotency-key'] ?? '');
  });
  await productLogin(page, f, f.manager, `/gestao/turnos/registrar?data=${yesterday}`);
  await loseBffAnswer(page, '/bff/api/session/declare', 'POST');
  await page.getByLabel('Caixa', { exact: true }).selectOption(f.cashboxes[0]!.id);
  await page.getByLabel('Início', { exact: true }).fill('07:00');
  await page.getByLabel('Fim', { exact: true }).fill('09:00');
  await page
    .getByLabel('Responsável pelo caixa', { exact: true })
    .selectOption(f.operator.operatorId!);
  await page.getByLabel('Motivo', { exact: true }).fill('Resposta perdida');
  await page.getByRole('button', { name: 'Registrar turno', exact: true }).click();
  await expect(page.getByText('Resultado não confirmado')).toBeVisible();
  await page.getByRole('button', { name: 'Verificar e tentar novamente' }).click();
  await expect(page.getByText('Turno registrado no servidor.')).toBeVisible();
  // The recovery carries the frozen key: the server replays its first result.
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
  const declared = (
    await getSession(
      { AccountId: f.cashboxes[0]!.id, DateFrom: yesterday, DateTo: yesterday },
      { client: f.verifier.client },
    )
  ).data.items;
  expect(declared).toHaveLength(1);

  const sessionId = declared[0]!.id;
  await page.goto(`${f.base}/gestao/turnos/${sessionId}/reposicionar`);
  await expect(page.getByLabel('Início', { exact: true })).toHaveValue('07:00');
  const sent = recordBff(page);
  await loseBffAnswer(page, `/bff/api/session/${sessionId}/rearrange`, 'POST');
  await page.getByLabel('Início', { exact: true }).fill('10:00');
  await page.getByLabel('Fim', { exact: true }).fill('11:00');
  await page.getByLabel('Motivo', { exact: true }).fill('Resposta perdida de novo');
  await page.getByRole('button', { name: 'Reposicionar turno', exact: true }).click();
  await expect(page.getByText('Resultado não confirmado')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Reposicionar turno', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Ler o turno atual' }).click();
  // The read confirms the interval only: no chain effects are claimed, both dates' Fila are offered.
  await expect(
    page.getByText('O turno foi reposicionado, mas os efeitos não foram confirmados.'),
  ).toBeVisible();
  await expect(page.getByText('Turno registrado no servidor.')).toHaveCount(0);
  await expect(page.getByText('Nenhum turno seguinte teve a abertura alterada.')).toHaveCount(0);
  await expect(page.getByRole('link', { name: `Fila de ${br(yesterday)}` })).toHaveAttribute(
    'href',
    new RegExp(`/gestao/fila\\?data=${yesterday}$`),
  );
  expect(
    sent.filter((line) => line === `POST /bff/api/session/${sessionId}/rearrange`),
  ).toHaveLength(1);
  expect((await reviewOf(f, sessionId)).custody.startedAt).toMatch(/T13:00:00/);
});

test("[K15] a Member's clock tap while the manager edits the same day: both writes stay", async ({
  page,
}) => {
  const f = await operationalFixture('K15');
  try {
    await branchClock(f.today, '12:00');
    const opened = (
      await putTimeentry(
        { operatorId: f.operator.operatorId!, date: f.today, status: 'Present', action: 'Open' },
        {},
        { client: f.operator.client },
      )
    ).data;
    await productLogin(
      page,
      f,
      f.manager,
      `/gestao/ponto?de=${f.today}&ate=${f.today}&registro=${opened.id}`,
    );
    await branchClock(f.today, '12:30');
    // The manager's add and the Member's tap reach the server together.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/bff/api/timeentry/${opened.id}/segment`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await held;
      await route.continue();
    });
    await page.getByRole('button', { name: 'Adicionar segmento', exact: true }).click();
    await page.getByLabel('Entrada 2', { exact: true }).fill('08:00');
    await page.getByLabel('Saída 2 (opcional)', { exact: true }).fill('09:00');
    await page.getByRole('button', { name: 'Salvar dia', exact: true }).click();
    const tap = putTimeentry(
      { operatorId: f.operator.operatorId!, date: f.today, status: 'Present', action: 'Close' },
      {},
      { client: f.operator.client },
    );
    release();
    const tapped = await tap;
    expect(tapped.status).toBe(200);
    await expect(page.getByText('Registro do dia atualizado.')).toBeVisible();
    await expect(page.getByText(/mudou desde a sua leitura/)).toHaveCount(0);
    const entry = (await getTimeentryTimeEntryId(opened.id, { client: f.verifier.client })).data;
    const active = entry.segments.filter((segment) => segment.active);
    expect(active).toHaveLength(2);
    expect(active.every((segment) => segment.clockOut != null)).toBe(true);
  } finally {
    await branchClock(null);
  }
});

/**
 * Past-shift layout (blueprint past-shift.md): one field column at 200% text at every width; at 100% from
 * 900 px, Início and Fim share a row; on compact (375 px) the primary action spans the form's width.
 */
function pastShiftLayout(page: Page, action: string): SweepCheck {
  return async (label, width, text) => {
    const start = await page.getByLabel('Início', { exact: true }).boundingBox();
    const end = await page.getByLabel('Fim', { exact: true }).boundingBox();
    expect(start && end, `${label}: fields measured`).toBeTruthy();
    if (text === '200%' || width === 375)
      expect(Math.abs(start!.x - end!.x), `${label}: one field column`).toBeLessThan(2);
    else expect(end!.x - start!.x, `${label}: Início and Fim side by side`).toBeGreaterThan(40);
    if (width === 375) {
      const button = await page.getByRole('button', { name: action, exact: true }).boundingBox();
      const reason = await page.getByLabel('Motivo', { exact: true }).boundingBox();
      expect(
        Math.abs(button!.width - reason!.width),
        `${label}: the action spans the form`,
      ).toBeLessThan(2);
    }
  };
}

const sizes = [
  [375, '100%'],
  [900, '100%'],
  [1440, '100%'],
  [375, '200%'],
  [900, '200%'],
  [1440, '200%'],
] as const;
type SweepCheck = (label: string, width: number, text: string) => Promise<void>;
async function sweep(page: Page, name: string, open: () => Promise<void>, check?: SweepCheck) {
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
        `${label}: page scrolls sideways`,
      ).toBe(true);
      await axeViolations(page, label);
      if (check) await check(label, width, text);
      if (captures)
        await page.screenshot({
          path: path.join(captures, `m13-${name}-${width}-${text.replace('%', '')}-${scheme}.png`),
          fullPage: true,
        });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
}

test('[K16] new and changed screens: keyboard, 375 px, 200% text, both themes and axe', async ({
  page,
  browser,
}) => {
  test.setTimeout(1_200_000);
  const f = await operationalFixture('K16');
  const yesterday = yesterdayOf(f.today);
  const telesena = productOf(f, 'Telesena');
  const session = await startSyntheticSession(f);
  await saveCount(f, session.id, f.operator.client, { Dinheiro: 10, Telesena: 5 });
  const declared = await declareThroughApi(f, yesterday, '08:00', '10:00');

  // Keyboard: Registrar turno esquecido end to end, without the pointer.
  await productLogin(page, f, f.manager, `/gestao/turnos/registrar?data=${yesterday}`);
  // Typeahead needs the options: wait until the cashboxes and operators are loaded.
  await expect(page.getByRole('option', { name: /^Caixa 1/ })).toBeAttached();
  await expect(page.getByRole('option', { name: 'Escolha o operador' })).toBeAttached();
  await page.getByLabel('Caixa', { exact: true }).focus();
  await page.keyboard.type('Caixa 1');
  await page.getByLabel('Início', { exact: true }).focus();
  await page.keyboard.type('13:00');
  await page.getByLabel('Fim', { exact: true }).focus();
  await page.keyboard.type('14:00');
  await page.getByLabel('Responsável pelo caixa', { exact: true }).focus();
  await page.keyboard.type('caixa');
  await page.getByLabel('Motivo', { exact: true }).focus();
  await page.keyboard.type('Pelo teclado');
  await keyboardPress(page, page.getByRole('button', { name: 'Registrar turno', exact: true }));
  await expect(page.getByText('Turno registrado no servidor.')).toBeVisible();

  // Keyboard: Reposicionar turno, without the pointer.
  await page.goto(`${f.base}/gestao/turnos/${declared.id}/reposicionar`);
  await expect(page.getByLabel('Início', { exact: true })).toHaveValue('08:00');
  for (const [label, value] of [
    ['Início', '10:30'],
    ['Fim', '11:30'],
  ] as const) {
    await page.getByLabel(label, { exact: true }).focus();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(value);
  }
  await page.getByLabel('Motivo', { exact: true }).focus();
  await page.keyboard.type('Pelo teclado');
  await keyboardPress(page, page.getByRole('button', { name: 'Reposicionar turno', exact: true }));
  await expect(page.getByText('Turno registrado no servidor.')).toBeVisible();
  expect((await reviewOf(f, declared.id)).custody.startedAt).toMatch(/T13:30:00/);

  await sweep(
    page,
    'registrar-turno',
    () => page.goto(`${f.base}/gestao/turnos/registrar?data=${yesterday}`).then(() => undefined),
    pastShiftLayout(page, 'Registrar turno'),
  );
  await sweep(
    page,
    'reposicionar-turno',
    async () => {
      await page.goto(`${f.base}/gestao/turnos/${declared.id}/reposicionar`);
      await expect(page.getByLabel('Início', { exact: true })).toHaveValue('10:30');
    },
    pastShiftLayout(page, 'Reposicionar turno'),
  );
  await sweep(page, 'fila', () => page.goto(`${f.base}/gestao/fila`).then(() => undefined));
  await sweep(page, 'produtos-desativar', async () => {
    await page.goto(`${f.base}/gestao/produtos`);
    await page.getByRole('button', { name: /Desativar.*Telesena/ }).click();
    await expect(page.getByText(/1 fechamento não aprovado/)).toBeVisible();
  });
  await deleteProductProductId(telesena.id, { client: f.owner.client });
  await page.keyboard.press('Escape');

  // The close with a deactivated row, as its counter sees it.
  const operatorTab = await (await browser.newContext()).newPage();
  await productLogin(operatorTab, f, f.operator, `/fechamentos/${session.id}`);
  await sweep(operatorTab, 'fechar-dia-desativado', async () => {
    await operatorTab.goto(`${f.base}/fechamentos/${session.id}`);
    await expect(operatorTab.getByText('Produto desativado nesta contagem')).toBeVisible();
  });
  // The same close returned for correction (correcao), with its deactivated row.
  await conferAndSubmit(session.id, f.operator.client);
  await finishSyntheticSession(f, session.id);
  await postSessionSessionIdReject(
    session.id,
    { rejectionReason: 'Conferir a Telesena' },
    { client: f.manager.client },
  );
  await sweep(operatorTab, 'correcao-desativado', async () => {
    await operatorTab.goto(`${f.base}/fechamentos/${session.id}/correcao`);
    await expect(operatorTab.getByText('Produto desativado nesta contagem')).toBeVisible();
  });
  await operatorTab.context().close();

  // Membros with a cancellable invitation and its confirmation; Plataforma's list.
  const team = await teamFixture('K16');
  // Long valid addresses: the confirmation must wrap them at 375 px and 200% text, never clip them.
  const longMember = person(team.prefix, 'pendente-com-um-endereco-de-email-bem-comprido').email;
  const longOffboard = person(team.prefix, 'desligar-com-um-endereco-de-email-bem-comprido').email;
  await postInvitation({ email: longMember, role: 'Member' }, { client: await team.api() });
  const teamTab = await (await browser.newContext()).newPage();
  await login(teamTab, team.state, team.owner);
  const confirmation = teamTab.getByRole('dialog', { name: 'Cancelar convite?' });
  /** Applied after each size, text scale and theme: the consequence (with the e-mail) is not clipped. */
  const confirmationFits: SweepCheck = async (label) => {
    await expect(confirmation, label).toBeVisible();
    await expect(confirmation.getByText(/O link enviado para/), label).toContainText(/comprido/);
    expect(
      await confirmation
        .locator('p')
        .first()
        .evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      `${label}: the consequence is clipped`,
    ).toBe(true);
  };
  /** Opens the confirmation from the keyboard: focus the row's button and press Enter. */
  const openByKeyboard = async (email: string) => {
    const trigger = teamTab.getByRole('button', {
      name: new RegExp(`Cancelar convite.*${email}`),
    });
    await trigger.focus();
    await teamTab.keyboard.press('Enter');
    await expect(confirmation).toBeVisible();
    return trigger;
  };
  await sweep(teamTab, 'membros-convites', () =>
    teamTab.goto(`${team.base}/gestao/membros?aba=convites`).then(() => undefined),
  );
  await sweep(
    teamTab,
    'cancelar-convite',
    async () => {
      await teamTab.goto(`${team.base}/gestao/membros?aba=convites`);
      await openByKeyboard(longMember);
    },
    confirmationFits,
  );
  // Keyboard dismissal returns focus to the button that opened it: Escape, then Manter convite.
  await teamTab.setViewportSize({ width: 375, height: 900 });
  await teamTab.goto(`${team.base}/gestao/membros?aba=convites`);
  await teamTab.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  let trigger = await openByKeyboard(longMember);
  await teamTab.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(trigger).toBeFocused();
  trigger = await openByKeyboard(longMember);
  await keyboardPress(teamTab, confirmation.getByRole('button', { name: 'Manter convite' }));
  await expect(confirmation).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await teamTab.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await teamTab.setViewportSize({ width: 1440, height: 900 });

  // Offboarding step 2: cancelling an operator's pending invitation, with its confirmation.
  const teamApi = await team.api();
  const unlinked = (
    await postOperator({ name: `Convidado ${team.prefix}`, userId: null }, { client: teamApi })
  ).data;
  await postInvitation(
    { email: longOffboard, role: 'Member', operatorId: unlinked.id },
    { client: teamApi },
  );
  await sweep(
    teamTab,
    'desligar-cancelar-convite',
    async () => {
      await teamTab.goto(`${team.base}/gestao/funcionarios/${unlinked.id}/desligar`);
      await teamTab.getByRole('button', { name: 'Continuar', exact: true }).click();
      await expect(
        teamTab.getByRole('heading', { name: 'Passo 2 de 5 · Convites pendentes' }),
      ).toBeVisible();
      await openByKeyboard(longOffboard);
    },
    confirmationFits,
  );
  // The same keyboard round trip on the offboarding step (the sweep left its confirmation open).
  await teamTab.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  trigger = await openByKeyboard(longOffboard);
  await teamTab.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await teamTab.context().close();

  const state = await readState();
  const platformTab = await (await browser.newContext()).newPage();
  await platformTab.goto(`${state.webUrl}/entrar`);
  await platformTab.getByLabel('E-mail').fill(state.users.operator.email);
  await platformTab.getByLabel('Senha', { exact: true }).fill(state.users.operator.password);
  await platformTab.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(platformTab).not.toHaveURL(/\/entrar$/);
  await sweep(platformTab, 'plataforma-lista', async () => {
    await platformTab.goto(`${state.webUrl}/plataforma`);
    await expect(platformTab.getByRole('list', { name: 'Cadastros feitos' })).toBeVisible();
  });
  await platformTab.context().close();
});
