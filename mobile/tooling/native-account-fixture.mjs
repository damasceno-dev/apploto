import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { client, loadState, saveState } from './native-report-lib.mjs';

const suffix = () => randomBytes(4).toString('hex');
const password = () => randomBytes(15).toString('base64url');

export async function accountAdmin(state, branchId = state.branches.alfa) {
  const send = client(state.apiUrl);
  // Setup and readback use this synthetic administrator. No runner signs in as its UI users.
  const signIn = async () => {
    const result = await send('POST', '/user/login', state.users.ana);
    if (result.status !== 200) throw new Error('Dedicated fixture administrator login failed.');
    const identity = result.body.responseToken.token;
    const branch = await send('POST', '/branch/session', { branchId }, identity);
    if (branch.status !== 200) throw new Error('Dedicated fixture branch session failed.');
    return { token: branch.body.token, identity, at: Date.now() };
  };
  const first = await signIn();
  let current = first;
  // The stack issues one-minute tokens and a native phase can outlast one: this administrator's own
  // two tokens are signed in again by age. Every other token is sent exactly as given.
  const request = async (method, route, body, token, headers) => {
    const own = token === undefined ? null : ['token', 'identity'].find((k) => first[k] === token);
    if (own && Date.now() - current.at > 30_000) current = await signIn();
    return send(method, route, body, own ? current[own] : token, headers);
  };
  return { request, token: first.token, identity: first.identity };
}

export async function waitForAccountMail(state, email, purpose, exclude = new Set()) {
  if (!email.endsWith('@example.invalid') || !['invitation', 'reset-password'].includes(purpose))
    throw new Error('Synthetic account mail only.');
  const link = new RegExp(
    `(?:^|[\\s>])${state.accountUrl.replaceAll('.', '\\.').replaceAll(':', '\\:')}/${purpose}#token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])`,
    'm',
  );
  for (let attempt = 0; attempt < 30; attempt++) {
    const search = await fetch(
      state.mailUrl + '/api/v1/search?query=' + encodeURIComponent(`to:"${email}"`),
    );
    if (search.ok) {
      for (const item of (await search.json()).messages ?? []) {
        if (exclude.has(item.ID)) continue;
        const response = await fetch(
          state.mailUrl + '/api/v1/message/' + encodeURIComponent(item.ID),
        );
        if (!response.ok) continue;
        const mail = await response.json();
        const found = link.exec(mail.Text ?? '');
        if (found) return { id: item.ID, token: found[1], purpose, received: item.Created };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`No local ${purpose} message was captured.`);
}

export async function issueAccountInvitation(
  state,
  prefix,
  role = 'Member',
  operatorId = null,
  address,
  branchId,
) {
  const email = address ?? `m11-${prefix}-${suffix()}@example.invalid`;
  const { request, token } = await accountAdmin(state, branchId);
  const invitation = await request('POST', '/invitation', { email, role, operatorId }, token);
  if (invitation.status !== 201)
    throw new Error(`Fixture invitation refused (${invitation.status}).`);
  const mail = await waitForAccountMail(state, email, 'invitation');
  return { email, password: password(), invitation: invitation.body.id, mail, role, operatorId };
}

async function registerInvitation(state, fixture, name) {
  const result = await client(state.apiUrl)('POST', '/invitation/register', {
    token: fixture.mail.token,
    name,
    password: fixture.password,
  });
  if (result.status !== 201) throw new Error(`Fixture registration refused (${result.status}).`);
  return { ...fixture, name, userId: result.body.userId };
}

export async function registerFixture(state, prefix, name, role = 'Member', branchId) {
  const fixture = await issueAccountInvitation(state, prefix, role, null, undefined, branchId);
  return registerInvitation(state, fixture, name);
}

export async function prepareChecklistOwner(state) {
  const request = client(state.apiUrl);
  const email = `m11-demo-owner-${suffix()}@example.invalid`;
  const branchName = `Lotérica da configuração ${suffix()}`;
  const operator = await request('POST', '/user/login', state.users.operator);
  if (operator.status !== 200) throw new Error('Dedicated fixture platform operator login failed.');
  const token = operator.body.responseToken.token;
  const profile = await request('GET', '/user/profile', undefined, token);
  if (profile.status !== 200 || profile.body.isPlatformOperator !== true)
    throw new Error('Dedicated fixture account must be a platform operator.');
  const onboarding = await request(
    'POST',
    '/platform/onboarding',
    {
      requestId: randomUUID(),
      name: branchName,
      ownerEmail: email,
      terminals: [],
      additionalProducts: [],
      operators: [{ name: 'Operador da configuração', terminalIndexes: [] }],
    },
    token,
  );
  if (onboarding.status !== 201 || !onboarding.body.branchId)
    throw new Error(`Checklist demo onboarding refused (${onboarding.status}).`);
  const mail = await waitForAccountMail(state, email, 'invitation');
  const owner = await registerInvitation(
    state,
    { email, password: password(), mail },
    'Responsável pela configuração',
  );
  return { ...owner, branchId: onboarding.body.branchId, branchName };
}

export async function prepareAccountDemo(state) {
  const manager = await registerFixture(state, 'demo-manager', 'Gerente demonstração', 'Manager');
  const member = await registerFixture(state, 'demo-member', 'Membro sem operador', 'Member');
  const pending = await issueAccountInvitation(state, 'demo-first-access');
  const resetUser = await registerFixture(state, 'demo-reset', 'Conta para recuperar');
  const forgot = await client(state.apiUrl)('POST', '/user/forgot-password', {
    email: resetUser.email,
  });
  if (forgot.status !== 202) throw new Error(`Fixture recovery refused (${forgot.status}).`);
  const reset = await waitForAccountMail(state, resetUser.email, 'reset-password');
  const checklistOwner = await prepareChecklistOwner(state);
  return {
    manager,
    member,
    checklistOwner,
    pending,
    reset: { ...resetUser, mail: reset },
    identityOnly: state.users.operator,
  };
}

if (process.argv[1]?.endsWith('/native-account-fixture.mjs')) {
  const [stateFile] = process.argv.slice(2);
  const state = await loadState(stateFile);
  const demo = await prepareAccountDemo(state);
  state.accountDemo = demo;
  await saveState(stateFile, state);
  const directory = state.owned.directory;
  await writeFile(directory + '/m11-demo.json', JSON.stringify(demo, null, 2), { mode: 0o600 });
  console.log(`Private M11 demo credentials and local scenarios: ${directory}/m11-demo.json`);
}
