import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import {
  createApiClient,
  postUserLogin,
  postUserRenewToken,
  postPlatformOnboarding,
  postPlatformOnboardingRequestIdReissueOwnerInvitation,
  postInvitationRegister,
  postInvitation,
  postInvitationAccept,
  postInvitationIdReissue,
  postBranchSession,
  postOperator,
  postOperatorOperatorIdAccounts,
  getAccount,
  getTransactionType,
  getProduct,
  getBranchCurrent,
  postAccountSafe,
  postAccountBank,
  postClient,
  postCategory,
  postTransactionType,
  postSessionStart,
  getSessionOpeningProposal,
  getSessionSessionIdReview,
  putSessionSessionIdItems,
  postSessionSessionIdConferir,
  postSessionSessionIdSubmit,
  postSessionSessionIdFinish,
  toIfMatch,
  type ApiClient,
  type Role,
  type ResponseDailyCloseReviewJson,
  type ResponseTokenJson,
} from '@loto/api';
import { readState, type StackUser } from './stack';

export interface OperationalActor {
  credentials: StackUser;
  client: ApiClient;
  userId: string;
  operatorId: string | null;
  apiOnly?: true;
}

export async function capturedCapability(mailUrl: string, email: string): Promise<string> {
  const origin = new URL(mailUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
    throw new Error('Synthetic mail must use owned loopback capture.');
  for (let attempt = 0; attempt < 300; attempt++) {
    const messages = (await (
      await fetch(`${mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)
    ).json()) as { messages: { ID: string }[] };
    for (const item of messages.messages) {
      const full = (await (await fetch(`${mailUrl}/api/v1/message/${item.ID}`)).json()) as {
        Text: string;
        HTML: string;
      };
      const token = /#token=([A-Za-z0-9%._~-]+)/.exec(`${full.Text}\n${full.HTML}`)?.[1];
      if (token) return decodeURIComponent(token);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Synthetic invitation was not captured.');
}

/** Only supported onboarding/auth/assignment APIs, isolated branch and identities for every case. */
export async function operationalFixture(
  name: string,
  terminalCount = 1,
  additionalProducts: string[] = [],
) {
  const state = await readState();
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(state.apiUrl).hostname) ||
    !state.owned.containers.some((value) => value.startsWith('loto-web-m2-e2e-db-'))
  )
    throw new Error('Operational fixtures require the owned disposable loopback stack.');
  const anonymous = createApiClient({ baseUrl: state.apiUrl, getAccessToken: () => null });
  const authenticated = (token: string) =>
    createApiClient({ baseUrl: state.apiUrl, getAccessToken: () => token });
  // Assertion identities never sign in through the product. Renew only these
  // private sessions; renewing a UI actor here would revoke the browser's refresh.
  const apiOnlyClient = (
    initial: ResponseTokenJson,
    branchId: string,
    firstBranchToken: string,
  ) => {
    let tokens = initial;
    let branchToken = firstBranchToken;
    let renewal: Promise<void> | null = null;
    const expiresSoon = () => {
      const payload = JSON.parse(
        Buffer.from(branchToken.split('.')[1]!, 'base64url').toString(),
      ) as {
        exp: number;
      };
      return payload.exp * 1000 < Date.now() + 15_000;
    };
    return createApiClient({
      baseUrl: state.apiUrl,
      getAccessToken: async () => {
        if (expiresSoon()) {
          renewal ??= (async () => {
            tokens = (
              await postUserRenewToken({ value: tokens.refreshToken }, { client: anonymous })
            ).data;
            branchToken = (
              await postBranchSession({ branchId }, { client: authenticated(tokens.token) })
            ).data.token;
          })().finally(() => {
            renewal = null;
          });
          await renewal;
        }
        return branchToken;
      },
    });
  };
  const platform = (await postUserLogin(state.users.operator, { client: anonymous })).data;
  const prefix = `${name.toLowerCase()}-${randomBytes(5).toString('hex')}`;
  const credentials = (label: string): StackUser => ({
    email: `${prefix}-${label}@example.invalid`,
    password: randomBytes(16).toString('base64url'),
  });
  const ownerCredentials = credentials('owner');
  const branch = (
    await postPlatformOnboarding(
      {
        requestId: randomUUID(),
        name: `Operações ${prefix}`,
        ownerEmail: ownerCredentials.email,
        terminals: Array.from({ length: terminalCount }, (_, index) => ({
          name: `Caixa ${index + 1} ${name}`,
          pairedTabName: `Fiado ${index + 1} ${name}`,
        })),
        additionalProducts,
        operators: [{ name: `Operador inicial ${name}`, terminalIndexes: [0] }],
      },
      { client: authenticated(platform.responseToken.token) },
    )
  ).data;
  if (branch.deliveryStatus === 'Failed') {
    const resent = (
      await postPlatformOnboardingRequestIdReissueOwnerInvitation(branch.requestId, {
        client: authenticated(platform.responseToken.token),
      })
    ).data;
    expect(resent.deliveryStatus).toBe('Sent');
  } else expect(branch.deliveryStatus).toBe('Sent');
  const registered = (
    await postInvitationRegister(
      {
        token: await capturedCapability(state.mailUrl, ownerCredentials.email),
        name: `Gestor ${name}`,
        password: ownerCredentials.password,
      },
      { client: anonymous },
    )
  ).data;
  const ownerBranch = (
    await postBranchSession(
      { branchId: branch.branchId },
      { client: authenticated(registered.responseToken.token) },
    )
  ).data;
  const owner: OperationalActor = {
    credentials: ownerCredentials,
    client: apiOnlyClient(registered.responseToken, branch.branchId, ownerBranch.token),
    userId: registered.userId,
    operatorId: null,
    apiOnly: true,
  };
  const accounts = (await getAccount({ client: owner.client })).data.accounts;
  owner.operatorId = (
    await postOperator(
      { name: `Preparador ${name}`, userId: owner.userId },
      { client: owner.client },
    )
  ).data.id;
  const cashboxes = accounts.filter((row) => row.type === 'Terminal');
  expect(cashboxes).toHaveLength(terminalCount);
  for (const cashbox of cashboxes)
    expect(accounts.some((row) => row.type === 'Tab' && row.id === cashbox.tabAccountId)).toBe(
      true,
    );
  const safe = (await postAccountSafe({ name: `Cofre ${name}` }, { client: owner.client })).data;
  const bank = (await postAccountBank({ name: `Banco ${name}` }, { client: owner.client })).data;
  async function actor(label: string, role: Role, linked: boolean): Promise<OperationalActor> {
    const login = credentials(label);
    const issued = (await postInvitation({ email: login.email, role }, { client: owner.client }))
      .data;
    if (issued.deliveryStatus === 'Failed') {
      const resent = (await postInvitationIdReissue(issued.id, undefined, { client: owner.client }))
        .data;
      expect(resent.deliveryStatus).toBe('Sent');
    } else expect(issued.deliveryStatus).toBe('Sent');
    const user = (
      await postInvitationRegister(
        {
          token: await capturedCapability(state.mailUrl, login.email),
          name: `${label} ${name}`,
          password: login.password,
        },
        { client: anonymous },
      )
    ).data;
    const session = (
      await postBranchSession(
        { branchId: branch.branchId },
        { client: authenticated(user.responseToken.token) },
      )
    ).data;
    const result: OperationalActor = {
      credentials: login,
      client:
        label === 'verificador'
          ? apiOnlyClient(user.responseToken, branch.branchId, session.token)
          : authenticated(session.token),
      userId: user.userId,
      operatorId: null,
      ...(label === 'verificador' ? { apiOnly: true as const } : {}),
    };
    if (linked) {
      result.operatorId = (
        await postOperator(
          { name: `${label} ${name}`, userId: user.userId },
          { client: owner.client },
        )
      ).data.id;
      for (const account of [...accounts, safe].filter(
        (row) => row.type === 'Terminal' || row.type === 'Tab' || row.type === 'Safe',
      ))
        await postOperatorOperatorIdAccounts(
          result.operatorId,
          { accountId: account.id },
          { client: owner.client },
        );
    }
    return result;
  }
  const operator = await actor('caixa', 'Member', true);
  const incoming = await actor('recebedor', 'Member', true);
  const manager = await actor('revisor', 'Manager', false);
  const verifier = await actor('verificador', 'Admin', false);
  const unlinked = await actor('sem-vinculo', 'Member', false);
  const current = (await getBranchCurrent({ client: verifier.client })).data;
  const inputCategory = (
    await postCategory(
      { name: `Entradas sintéticas ${name}`, defaultDirection: 'In' },
      { client: verifier.client },
    )
  ).data;
  const outputCategory = (
    await postCategory(
      { name: `Saídas sintéticas ${name}`, defaultDirection: 'Out' },
      { client: verifier.client },
    )
  ).data;
  const cashType = (
    await postTransactionType(
      {
        categoryId: inputCategory.id,
        name: `Entrada sintética ${name}`,
        financialClass: 'Unclassified',
        settlementInstrument: 'None',
      },
      { client: verifier.client },
    )
  ).data;
  const cardType = (
    await postTransactionType(
      {
        categoryId: inputCategory.id,
        name: `Cartão sintético ${name}`,
        financialClass: 'CaixaAndClientMoney',
        settlementInstrument: 'CreditCard',
      },
      { client: verifier.client },
    )
  ).data;
  const pixType = (
    await postTransactionType(
      {
        categoryId: inputCategory.id,
        name: `PIX sintético ${name}`,
        financialClass: 'CaixaAndClientMoney',
        settlementInstrument: 'Pix',
      },
      { client: verifier.client },
    )
  ).data;
  const fiadoType = (
    await postTransactionType(
      {
        categoryId: outputCategory.id,
        name: `Fiado sintético ${name}`,
        financialClass: 'CaixaAndClientMoney',
        requiresTabAccountAndClient: true,
      },
      { client: verifier.client },
    )
  ).data;
  const expenseType = (
    await postTransactionType(
      {
        categoryId: outputCategory.id,
        name: `Despesa sintética ${name}`,
        financialClass: 'OperatingExpenseAndLoss',
      },
      { client: verifier.client },
    )
  ).data;
  const chequeType = (
    await postTransactionType(
      {
        categoryId: inputCategory.id,
        name: `Cheque sintético ${name}`,
        financialClass: 'CaixaAndClientMoney',
        settlementInstrument: 'Cheque',
        settlementRule: 'OperatorEnteredCheque',
      },
      { client: verifier.client },
    )
  ).data;
  const types = (await getTransactionType({ client: verifier.client })).data.items;
  const products = (await getProduct({ client: verifier.client })).data.items;
  const customer = (
    await postClient({ name: `Cliente ${name}`, phone: '11999999999' }, { client: verifier.client })
  ).data;
  const directory = path.join(state.owned.directory, 'operational');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const credentialPath = path.join(directory, `${prefix}.json`);
  await writeFile(
    credentialPath,
    JSON.stringify({
      branchId: branch.branchId,
      webUrl: state.webUrl,
      operator: operator.credentials,
      incoming: incoming.credentials,
      manager: manager.credentials,
      owner: owner.credentials,
    }),
    { mode: 0o600 },
  );
  return {
    state,
    base: `${state.webUrl}/f/${branch.branchId}`,
    branch,
    owner,
    operator,
    incoming,
    manager,
    verifier,
    unlinked,
    cashboxes,
    safe,
    bank,
    customer,
    types,
    cashType,
    cardType,
    pixType,
    fiadoType,
    expenseType,
    chequeType,
    products,
    today: current.branchLocalDate,
    credentialPath,
  };
}
export type OperationalFixture = Awaited<ReturnType<typeof operationalFixture>>;

export async function productLogin(
  page: Page,
  fixture: OperationalFixture,
  actor: OperationalActor,
  route: string,
) {
  if (actor.apiOnly) throw new Error('Assertion identities cannot become active product users.');
  await page.goto(`${fixture.state.webUrl}/entrar`);
  await page.getByLabel('E-mail').fill(actor.credentials.email);
  await page.getByLabel('Senha', { exact: true }).fill(actor.credentials.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).not.toHaveURL(/\/entrar$/);
  await page.goto(`${fixture.base}${route}`);
  await expect(page.getByRole('main')).toBeVisible();
}
/** A second branch for an existing identity, through the ordinary invitation and acceptance. */
export async function joinBranch(
  host: OperationalFixture,
  guest: OperationalActor,
  role: Role,
): Promise<void> {
  const issued = (
    await postInvitation({ email: guest.credentials.email, role }, { client: host.owner.client })
  ).data;
  expect(issued.deliveryStatus).toBe('Sent');
  const at = (token: string | null) =>
    createApiClient({ baseUrl: host.state.apiUrl, getAccessToken: () => token });
  const login = (await postUserLogin(guest.credentials, { client: at(null) })).data;
  await postInvitationAccept(
    { token: await capturedCapability(host.state.mailUrl, guest.credentials.email) },
    { client: at(login.responseToken.token) },
  );
}
export async function startSyntheticSession(
  fixture: OperationalFixture,
  actor = fixture.operator,
  index = 0,
) {
  const account = fixture.cashboxes[index]!;
  const proposal = (
    await getSessionOpeningProposal({ accountId: account.id }, { client: actor.client })
  ).data;
  return (
    await postSessionStart(
      {
        accountId: account.id,
        opening: {
          sourceKind: proposal.sourceKind,
          sourceId: proposal.sourceId,
          sourceRevision: proposal.sourceRevision,
          custodianOperatorId: actor.operatorId,
          explicitZero: proposal.isMissing || proposal.items.every((row) => !row.value),
          items: proposal.items.map((row) => ({ productId: row.productId, value: row.value ?? 0 })),
        },
      },
      { 'Idempotency-Key': randomUUID() },
      { client: actor.client },
    )
  ).data.session;
}
export async function submitSyntheticCount(
  fixture: OperationalFixture,
  sessionId: string,
  actor = fixture.operator,
  cash = 0,
): Promise<ResponseDailyCloseReviewJson> {
  let review = (await getSessionSessionIdReview(sessionId, { client: actor.client })).data;
  await putSessionSessionIdItems(
    sessionId,
    {
      items: review.items
        .filter((row) => !row.isCashVarianceProduct)
        .map((row) => ({
          productId: row.productId,
          value: row.productName === 'Dinheiro' ? cash : 0,
        })),
      notes: 'Contagem sintética de prova',
    },
    { 'If-Match': toIfMatch(review.version) },
    { client: actor.client },
  );
  review = (await getSessionSessionIdReview(sessionId, { client: actor.client })).data;
  const conferred = (
    await postSessionSessionIdConferir(
      sessionId,
      {
        confirmationToken: review.count.confirmationToken,
        countRevision: review.count.countRevision,
        ledgerRevision: review.count.ledgerRevision,
        openingRevision: review.count.openingRevision,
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
  return (await getSessionSessionIdReview(sessionId, { client: fixture.verifier.client })).data;
}
export async function finishSyntheticSession(
  fixture: OperationalFixture,
  id: string,
  actor = fixture.operator,
) {
  const review = (await getSessionSessionIdReview(id, { client: actor.client })).data;
  return (
    await postSessionSessionIdFinish(
      id,
      {},
      { 'Idempotency-Key': randomUUID(), 'If-Match': toIfMatch(review.version) },
      { client: actor.client },
    )
  ).data;
}
