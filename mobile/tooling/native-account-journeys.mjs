import { deletionJourneys } from './native-deletion-journeys.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { client, key } from './native-report-lib.mjs';
import { accountTransport } from './native-account-transport.mjs';
import { scanOrdinaryAccountStorage } from './native-account-storage.mjs';
import { checklistJourneys } from './native-account-checklist-journeys.mjs';
import { compactLayout, dayAndReports } from './native-account-regression.mjs';
import { contractJourneys } from './native-contract-journeys.mjs';
import {
  hide,
  id,
  input,
  iosDismissSavePassword,
  label,
  login,
  open,
  reveal,
  scrollTo,
  see,
  signOut,
  tap,
} from './native-account-flow.mjs';
import {
  accountAdmin,
  issueAccountInvitation,
  prepareChecklistOwner,
  registerFixture,
  waitForAccountMail,
} from './native-account-fixture.mjs';

function setPassword(platform, value) {
  if (platform === 'ios') {
    // Exercise manual password entry without storing generated credentials in iOS Passwords.
    const show = tap({ text: 'Mostrar senha', index: 0 });
    return [
      show,
      show,
      ...input(id('account-new-password'), value),
      { pressKey: 'Enter' },
      scrollTo(id('account-repeat-password')),
      ...input(id('account-repeat-password'), value),
      { pressKey: 'Enter' },
      iosDismissSavePassword,
    ];
  }
  return [
    ...input(id('account-new-password'), value),
    hide,
    ...input(id('account-repeat-password'), value),
    hide,
    tap(id('account-save-password')),
  ];
}
const confirmation =
  'Se houver uma conta ativa com este e-mail, enviaremos um link para definir uma nova senha. O link vale por tempo limitado.';
const invalidCapability = label('O código é inválido, expirou ou já foi utilizado.');

async function waitForCapabilityExpiry(state, issued) {
  assert.equal(state.accountExpiryProof, true, 'Start an owned stack with --account-expiry-proof.');
  const issuedAt = Date.parse(issued);
  assert.ok(Number.isFinite(issuedAt));
  const expiresAt = issuedAt + 60_000;
  const remaining = expiresAt - Date.now() + 1_000;
  assert.ok(remaining <= 65_000, 'The issued capability must use current server time.');
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  return { issuedAt, expiresAt, observedAt: Date.now() };
}

function verifyExpired({ issuedAt, expiresAt, observedAt, status }) {
  assert.equal(expiresAt - issuedAt, 60_000);
  assert.ok(observedAt > expiresAt);
  assert.equal(status, 409);
}

function requestRecovery(email) {
  return [
    see(id('login-email')),
    tap(label('Esqueci minha senha')),
    ...input(id('recovery-email'), email),
    hide,
    tap(id('recovery-submit')),
    see(label('Solicitação recebida'), 'generic-confirmation'),
    see(label(confirmation), 'generic-copy'),
  ];
}

async function planProvider(state, email, mode, lifetime = 8 * 60_000) {
  assert.ok(state.accountFixtureKey);
  await writeFile(
    path.join(state.owned.directory, 'account-provider-plan.json'),
    JSON.stringify({
      email,
      mode,
      until: Date.now() + lifetime,
    }),
    { mode: 0o600 },
  );
}

async function googleFixtureSession(state, email, invitation) {
  const port = process.env.LOTO_ACCOUNT_PROVIDER_PORT;
  assert.match(port, /^\d{4,5}$/);
  await planProvider(state, email, 'success');
  const request = client(state.apiUrl);
  const challenge = await request('POST', '/user/google/challenge');
  assert.equal(challenge.status, 200);
  const provider = await fetch(`http://127.0.0.1:${port}/__lotero-account-provider-fixture`, {
    method: 'POST',
    body: JSON.stringify({ nonce: challenge.body.nonce }),
  });
  assert.equal(provider.status, 200);
  const proof = await provider.json();
  assert.equal(proof.kind, 'authorized');
  const login = await request('POST', '/user/google/sign-in', {
    challengeId: challenge.body.challengeId,
    state: challenge.body.state,
    idToken: proof.idToken,
    ...(invitation ? { invitationToken: invitation.mail.token, name: 'Pessoa Google M11' } : {}),
  });
  assert.equal(login.status, 200);
  const identity = login.body.responseToken;
  return {
    identity,
    async close() {
      assert.equal(
        (
          await request(
            'POST',
            '/user/logout',
            { refreshToken: identity.refreshToken },
            identity.token,
          )
        ).status,
        204,
      );
    },
  };
}

async function readGoogleProfile(state, email) {
  const request = client(state.apiUrl);
  const { identity, close } = await googleFixtureSession(state, email);
  const profile = await request('GET', '/user/profile', undefined, identity.token);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.email, email);
  await close();
  return profile.body;
}

async function createCashier(state, operatorName) {
  const admin = await accountAdmin(state);
  const created = await admin.request('POST', '/operator', { name: operatorName }, admin.token);
  assert.equal(created.status, 201);
  const operatorId = created.body.id;
  const accounts = await admin.request('GET', '/account', undefined, admin.token);
  assert.equal(accounts.status, 200);
  const terminal = accounts.body.accounts.find(
    (row) => row.name === 'Caixa shell E2E' && row.type === 'Terminal',
  );
  assert.ok(terminal?.tabAccountId);
  for (const accountId of [terminal.id, terminal.tabAccountId]) {
    const granted = await admin.request(
      'POST',
      `/operator/${operatorId}/accounts`,
      { accountId },
      admin.token,
    );
    assert.equal(granted.status, 200);
  }
  return { operatorId, terminal };
}

const inviteCopy = 'Use o e-mail que recebeu este convite.';
const invitationMenu = (branch, assertion) => [
  see(id('navigation-menu')),
  tap(id('session-menu')),
  see(label(`Lotérica ${branch} E2E.*Membro.*`), assertion),
];

const employeePath = 'lotero://gestao/funcionarios/novo';
const employeeEntry = (operatorId) => ({
  openLink: { link: operatorId ? employeePath + '?operatorId=' + operatorId : employeePath },
});
const chosenOperator = (name) => label(`Operador selecionado: ${name}`);
const operatorPicker = label('^Operador, .*');
// The field is found while the linked screen is still arriving, and text typed then is lost. A tap on
// the plain step heading waits for the screen to settle without changing anything.
const employeeFormReady = [see(id('team-operator-name')), tap(label('Passo 1 de 4 · Funcionário'))];
// Both team forms leave for Operadores or Membros. Wait for that list: a tap on the account menu
// while it is still arriving is lost.
const teamListReady = see(id('operator-new|members-tabs'));
const offboardMember = (id) => ({ openLink: { link: `lotero://gestao/membros/${id}/desligar` } });
const offboardOperator = (id) => ({
  openLink: { link: `lotero://gestao/funcionarios/${id}/desligar` },
});
const namedAction = (text) => [scrollTo(label(text)), tap(label(text))];

function chooseOperator(name) {
  return [
    scrollTo(operatorPicker),
    tap(operatorPicker),
    scrollTo(label(name)),
    tap(label(name)),
    scrollTo(label('^Continuar$')),
    tap(label('^Continuar$')),
  ];
}

async function newOperator(state, name) {
  const admin = await accountAdmin(state);
  const result = await admin.request('POST', '/operator', { name }, admin.token);
  assert.equal(result.status, 201);
  return result.body.id;
}

function existingOperatorJourney(reenter) {
  return {
    assertions: reenter
      ? ['terminal-assigned', 'same-terminal-after-reopen']
      : ['operator-selected', 'login-linked'],
    checks: ['existing-operator'],
    async prepare(state, platform) {
      const manager = await registerFixture(
        state,
        'team-existing-manager',
        'Gerente M11',
        'Manager',
      );
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const operatorId = await newOperator(state, name);
      const member = reenter
        ? null
        : await registerFixture(state, 'team-existing-member', 'Membro M11');
      const admin = await accountAdmin(state);
      const list = await admin.request('GET', '/account', undefined, admin.token);
      assert.equal(list.status, 200);
      const terminal = list.body.accounts.find(
        (row) => row.name === 'Caixa shell E2E' && row.type === 'Terminal',
      );
      assert.ok(terminal);
      const grant = id('team-grant-' + terminal.id);
      const assigned = label('^Atribuída$');
      const choose = label('Membro ativo para vincular, Escolha.*');
      const memberLabel = member
        ? label(`Membro M11 · ${member.email.replaceAll('.', '\\.')}`)
        : null;
      const path = reenter
        ? [
            employeeEntry(operatorId),
            scrollTo(grant),
            tap(grant),
            see(assigned, 'terminal-assigned'),
            scrollTo(label('Concluir depois')),
            tap(label('Concluir depois')),
            teamListReady,
            employeeEntry(operatorId),
            see(label('Terminais e contas de ' + name)),
            scrollTo(assigned),
            see(assigned, 'same-terminal-after-reopen'),
            scrollTo(label('Concluir depois')),
            tap(label('Concluir depois')),
          ]
        : [
            employeeEntry(),
            ...employeeFormReady,
            tap(label('Operador existente sem login')),
            ...chooseOperator(name),
            see(chosenOperator(name), 'operator-selected'),
            scrollTo(label('Continuar para acesso')),
            tap(label('Continuar para acesso')),
            scrollTo(id('team-invite-email')),
            ...input(id('team-invite-email'), member.email),
            platform === 'ios' ? { pressKey: 'Enter' } : hide,
            scrollTo(choose),
            tap(choose),
            scrollTo(memberLabel),
            tap(memberLabel),
            scrollTo(label('Vincular membro')),
            tap(label('Vincular membro')),
            see(label('Login vinculado'), 'login-linked'),
            scrollTo(label('^Concluir$')),
            tap(label('^Concluir$')),
          ];
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              ...path,
              teamListReady,
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const result = await reader.request('GET', '/operator', undefined, reader.token);
          assert.equal(result.status, 200);
          const matches = result.body.operators.filter((row) => row.name === name);
          assert.equal(matches.length, 1);
          assert.equal(matches[0].id, operatorId);
          assert.equal(matches[0].userId ?? null, member?.userId ?? null);
          const assignments = await reader.request(
            'GET',
            `/operator/${operatorId}/accounts`,
            undefined,
            reader.token,
          );
          assert.equal(assignments.status, 200);
          const expected = reenter ? [terminal.id] : [];
          assert.deepEqual(
            assignments.body.operatorAccounts.map((row) => row.accountId),
            expected,
          );
          return {
            'existing-operator': {
              operatorId,
              userId: member?.userId ?? null,
              accountIds: expected,
            },
          };
        },
      };
    },
  };
}

function verifyTeamFault(readback, flow) {
  const { wire, operator } = readback;
  const writes = wire.filter((row) => row.method === 'POST' && row.path === '/operator');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].status, 201);
  assert.equal(writes[0].fault, 'lose');
  assert.ok(!writes[0].answeredAt);
  const failed = wire.filter(
    (row) => row.method === 'GET' && row.path === '/operator' && row.fault === 'fail-read',
  );
  assert.equal(failed.length, 1);
  assert.equal(failed[0].status, 503);
  assert.ok(
    wire.some(
      (row) =>
        row.method === 'GET' &&
        row.path === '/operator' &&
        row.status === 200 &&
        row.at > failed[0].at,
    ),
  );
  const auth = wire.filter((row) => row.method === 'POST' && row.path === '/user/login');
  assert.ok(auth.length && auth.every((row) => row.bodyDigest === null && row.query === null));
  assert.match(operator.id, /^[a-f0-9-]{36}$/i);
  assert.equal(operator.count, 1);
  if (flow) {
    const chosen = flow.find((step) => step.extendedWaitUntil?.label === 'exact-operator-selected');
    assert.deepEqual(chosen?.extendedWaitUntil.visible, chosenOperator(operator.name));
    assert.ok(flow.some((step) => step.inputText === operator.name));
  }
}

function lostSecurityWrite(wire, method, path, status, recovery) {
  const writes = wire.filter((row) => row.path === path && row.method === method);
  assert.equal(writes.length, 1);
  const [write] = writes;
  assert.equal(write.status, status);
  assert.equal(write.fault, 'lose');
  assert.equal(write.bodyDigest, null);
  assert.equal(write.query, null);
  assert.ok(!write.answeredAt);
  assert.ok(
    wire.some(
      (row) => row.path === recovery && row.status === 200 && row.answeredAt && row.at > write.at,
    ),
    'The explicit recovery did not reach the owned API.',
  );
}

const profileEntry = [
  see(id('navigation-menu')),
  tap(id('session-menu')),
  tap(label('Minha conta')),
];

function changeFields(platform, old, next, confirmation = next) {
  const current = id('account-current-password');
  const value = id('account-new-password');
  const repeat = id('account-repeat-password');
  if (platform === 'ios') {
    const show = tap({ text: 'Mostrar senha', index: 0 });
    return [
      show,
      show,
      show,
      ...input(current, old),
      { pressKey: 'Enter' },
      scrollTo(value),
      ...input(value, next),
      { pressKey: 'Enter' },
      scrollTo(repeat),
      ...input(repeat, confirmation),
      { pressKey: 'Enter' },
    ];
  }
  return [
    ...input(current, old),
    hide,
    ...input(value, next),
    hide,
    ...input(repeat, confirmation),
    hide,
    scrollTo(id('account-save-password')),
    tap(id('account-save-password')),
  ];
}

function changedPasswordJourney(lost) {
  return {
    transport: lost,
    assertions: ['password-change-outcome', 'signed-in-with-new-password'],
    checks: lost ? ['password', 'wire'] : ['password'],
    verifyReadback(readback) {
      assert.equal(readback.password.oldStatus, 401);
      if (lost)
        lostSecurityWrite(readback.wire, 'POST', '/user/change-password', 204, '/user/login');
    },
    async prepare(state, platform) {
      const actor = await registerFixture(state, 'change-password', 'Senha M11', 'Manager');
      const request = client(state.apiUrl);
      const next = randomBytes(15).toString('base64url');
      const proxy = lost ? accountTransport(state, platform) : null;
      await proxy?.arm('lose', 'POST', '^/user/change-password$');
      const outcome = lost
        ? 'Não foi possível confirmar a alteração. Tente entrar com a nova senha.'
        : 'Senha alterada. Entre novamente com a nova senha.';
      return {
        phases: [
          {
            flow: [
              ...login(actor.email, actor.password, platform),
              ...profileEntry,
              scrollTo(label('Alterar senha')),
              tap(label('Alterar senha')),
              see(id('account-current-password')),
              ...changeFields(platform, actor.password, next),
              see(label(outcome), 'password-change-outcome'),
              ...login(actor.email, next, platform),
              see(id('navigation-menu'), 'signed-in-with-new-password'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const old = await request('POST', '/user/login', {
            email: actor.email,
            password: actor.password,
          });
          assert.equal(old.status, 401);
          const password = { userId: actor.userId, oldStatus: old.status };
          if (!proxy) return { password };
          const wire = await proxy.requests();
          lostSecurityWrite(wire, 'POST', '/user/change-password', 204, '/user/login');
          await proxy.disarm();
          return { password, wire };
        },
      };
    },
  };
}

function passwordlessRecovery() {
  const google = id('google-sign-in');
  return {
    providerMode: 'provider-fixture',
    assertions: [
      'passwordless-account-entered',
      'profile-has-no-password',
      'profile-email-prefilled',
      'recovery-confirmed',
    ],
    checks: ['mail', 'profile'],
    verifyReadback({ mail, profile }) {
      assert.equal(mail.purpose, 'reset-password');
      assert.ok(mail.messageId);
      assert.equal(profile.hasPassword, false);
    },
    async prepare(state, platform) {
      const fixture = await issueAccountInvitation(state, 'google-passwordless');
      await planProvider(state, fixture.email, 'success');
      const choose = label('Usar conta Google');
      const recovery = label('Receber link para criar senha');
      const email = id('recovery-email');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(fixture.mail),
              see(label(inviteCopy)),
              scrollTo(choose),
              tap(choose),
              ...input(id('invitation-google-name'), 'Pessoa M11'),
              platform === 'ios' ? tap(id('Done')) : hide,
              scrollTo(google),
              tap(google),
              see(id('navigation-menu'), 'passwordless-account-entered'),
              tap(id('session-menu')),
              tap(label('Minha conta')),
              see(
                label('(Forma de entrada: )?Sem senha — esta conta entra com Google'),
                'profile-has-no-password',
              ),
              { assertNotVisible: label('Alterar senha') },
              scrollTo(recovery),
              tap(recovery),
              see(email, 'profile-email-prefilled'),
              tap(email),
              ...(platform === 'ios' ? [{ assertNotVisible: id('^Go:?$') }] : []),
              tap(id('recovery-submit')),
              see(label('Solicitação recebida'), 'recovery-confirmed'),
              scrollTo(label('Voltar para minha conta')),
              tap(label('Voltar para minha conta')),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const mail = await waitForAccountMail(state, fixture.email, 'reset-password');
          const reader = await accountAdmin(state);
          const members = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(members.status, 200);
          const rows = members.body.branchUsers.filter(
            (row) => row.active && row.email === fixture.email,
          );
          assert.equal(rows.length, 1);
          const profile = await readGoogleProfile(state, fixture.email);
          assert.equal(profile.userId, rows[0].userId);
          assert.equal(profile.hasPassword, false);
          return {
            mail: { messageId: mail.id, purpose: mail.purpose },
            profile: { userId: profile.userId, hasPassword: profile.hasPassword },
          };
        },
      };
    },
  };
}

function storageJourney(reset) {
  return {
    assertions: reset ? ['reset-submitted', 'new-credential-used'] : ['profile-opened'],
    checks: ['storage'],
    verifyReadback({ storage }) {
      assert.ok(storage.files.length > 0);
      assert.equal(storage.passwordsSampled, reset ? 2 : 1);
      assert.equal(storage.capabilitiesSampled, reset ? 1 : 0);
      assert.equal(storage.passwordMatches + storage.capabilityMatches, 0);
    },
    async prepare(state, platform) {
      const actor = await registerFixture(state, 'storage', 'Conta M11');
      const request = client(state.apiUrl);
      const passwords = [actor.password];
      const capabilities = [];
      let flow;
      if (reset) {
        const pending = await request('POST', '/user/forgot-password', { email: actor.email });
        assert.equal(pending.status, 202);
        const mail = await waitForAccountMail(state, actor.email, 'reset-password');
        const next = randomBytes(15).toString('base64url');
        passwords.push(next);
        capabilities.push(mail.token);
        flow = [
          see(id('login-email')),
          open(mail),
          see(id('account-new-password')),
          ...setPassword(platform, next),
          see(label('Senha definida. Entre com a nova senha.'), 'reset-submitted'),
          ...login(actor.email, next, platform),
          see(id('navigation-menu'), 'new-credential-used'),
        ];
      } else {
        flow = [
          ...login(actor.email, actor.password, platform),
          ...profileEntry,
          see(id('profile-name'), 'profile-opened'),
        ];
      }
      let storage;
      return {
        phases: [
          {
            flow,
            async after() {
              storage = await scanOrdinaryAccountStorage(platform, passwords, capabilities);
            },
          },
          { flow: [...signOut, see(id('login-email'))] },
        ],
        readback: () => ({ storage }),
      };
    },
  };
}

function existingInvitationJourney(mode) {
  const embedded = mode !== 'branch-change';
  const mismatch = mode === 'mismatch';
  const beforeAcceptance = embedded
    ? [
        'reviewed-invitation',
        ...(mismatch ? ['wrong-account-denied', 'same-link-after-logout'] : []),
      ]
    : ['prior-branch-verified', 'no-pending-invitation-after-switch', 'returned-to-prior-branch'];
  return {
    assertions: [...beforeAcceptance, 'invited-branch-verified'],
    checks: ['exact-memberships', 'consumed-invitation'],
    async prepare(state, platform) {
      const recipient = await registerFixture(
        state,
        'join-existing',
        'Pessoa convidada M11',
        'Member',
        state.branches.beta,
      );
      const invitation = await issueAccountInvitation(
        state,
        'existing',
        'Member',
        null,
        recipient.email,
      );
      const unmatched = mismatch
        ? await registerFixture(state, 'join-unmatched', 'Gerente de outra conta M11', 'Manager')
        : null;
      const dismissKeyboard = platform === 'ios' ? tap(id('Return')) : hide;
      const accept = [scrollTo(id('invitation-accept')), tap(id('invitation-accept'))];
      const priorBranch = id(`branch-${state.branches.beta}`);
      return {
        phases: [
          {
            flow: [
              ...(unmatched
                ? [
                    ...login(unmatched.email, unmatched.password, platform),
                    see(id('navigation-menu')),
                  ]
                : embedded
                  ? [see(id('login-email'))]
                  : [
                      ...login(recipient.email, recipient.password, platform),
                      ...invitationMenu('Beta', 'prior-branch-verified'),
                      tap(label('Fechar')),
                    ]),
              open(invitation.mail),
              see(label(inviteCopy)),
              ...(mismatch
                ? [
                    ...accept,
                    see(
                      label('Entre com a conta correspondente ao e-mail do convite.'),
                      'wrong-account-denied',
                    ),
                    scrollTo(label('Sair e usar outra conta')),
                    tap(label('Sair e usar outra conta')),
                    see(label(inviteCopy), 'same-link-after-logout'),
                  ]
                : []),
              ...(embedded
                ? [
                    scrollTo(label('Já tenho conta')),
                    tap(label('Já tenho conta')),
                    ...input(id('invitation-login-email'), recipient.email),
                    dismissKeyboard,
                    ...input(id('invitation-login-password'), recipient.password),
                    dismissKeyboard,
                    scrollTo(id('invitation-login-submit')),
                    tap(id('invitation-login-submit')),
                    ...(platform === 'ios' ? [iosDismissSavePassword] : []),
                    see(id('invitation-accept'), 'reviewed-invitation'),
                  ]
                : []),
              ...accept,
              ...invitationMenu('Alfa', 'invited-branch-verified'),
              ...(!embedded
                ? [
                    scrollTo(id('switch-branch')),
                    tap(id('switch-branch')),
                    see(priorBranch),
                    tap(priorBranch),
                    ...invitationMenu('Beta', 'returned-to-prior-branch'),
                    {
                      assertNotVisible: {
                        id: 'invitation-accept',
                        label: 'no-pending-invitation-after-switch',
                      },
                    },
                  ]
                : []),
              scrollTo(id('logout')),
              tap(id('logout')),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const memberships = [];
          for (const branchId of [state.branches.alfa, state.branches.beta]) {
            const admin = await accountAdmin(state, branchId);
            const response = await admin.request('GET', '/branch/users', undefined, admin.token);
            assert.equal(response.status, 200);
            const matches = response.body.branchUsers.filter(
              (row) => row.userId === recipient.userId,
            );
            assert.equal(matches.length, 1);
            assert.ok(matches[0].active && matches[0].role === 'Member');
            memberships.push({ branchId, memberId: matches[0].id, userId: recipient.userId });
          }
          const consumed = await client(state.apiUrl)('POST', '/invitation/preview', {
            token: invitation.mail.token,
          });
          assert.equal(consumed.status, 409);
          return {
            'exact-memberships': memberships,
            'consumed-invitation': {
              invitationId: invitation.invitation,
              messageId: invitation.mail.id,
              status: consumed.status,
            },
          };
        },
      };
    },
  };
}

/**
 * Leaves the Google proof's password field. On iOS Maestro's keyboard dismissal (a short swipe) does
 * not close the keyboard of this secure field, so the proof's heading is tapped instead: a tap
 * outside any control closes the keyboard (`keyboardShouldPersistTaps="handled"`).
 */
const leaveProofField = (platform) =>
  platform === 'ios' ? tap(label('^Confirme sua senha do Lotero$')) : hide;

export const journeys = {
  ...deletionJourneys({ googleFixtureSession, planProvider, readGoogleProfile }),
  ...checklistJourneys,
  'A19-renewal': {
    transport: true,
    assertions: [
      'profile-draft-present',
      'profile-draft-after-renewal',
      'guided-draft-present',
      'guided-draft-after-renewal',
    ],
    checks: ['renewals', 'drafts'],
    verifyReadback({ renewals, drafts }) {
      assert.equal(renewals.length, 2);
      assert.ok(
        renewals.every(
          ({ typedBefore, row }) =>
            row.at >= typedBefore &&
            row.answeredAt &&
            row.status === 200 &&
            row.bodyDigest === null,
        ),
      );
      assert.ok(renewals[1].row.at > renewals[0].row.at);
      assert.equal(drafts.profileWrites, 0);
      assert.equal(drafts.operatorWrites, 0);
    },
    async prepare(state, platform) {
      assert.equal(state.tokenMinutes, 1, 'Use the one-minute owned session configuration.');
      const actor = await registerFixture(state, 'scoped-renewal', 'X', 'Manager');
      const suffix = randomBytes(4).toString('hex');
      const profile = 'Nome mantido ' + suffix;
      const operator = 'Operador digitado ' + suffix;
      const field = id('profile-name');
      const team = id('team-operator-name');
      const done = platform === 'ios' ? tap(id('Return')) : hide;
      const proxy = accountTransport(state, platform);
      const renewals = [];
      async function waitForRenewal() {
        const start = Date.now();
        const typedBefore = new Date(start).toISOString();
        while (Date.now() - start < 145000) {
          const row = (await proxy.requests()).find(
            (event) =>
              event.path === '/user/renew-token' &&
              event.method === 'POST' &&
              event.at >= typedBefore &&
              event.answeredAt &&
              event.status === 200,
          );
          if (row) {
            renewals.push({ typedBefore, row });
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        throw new Error('No answered renewal arrived while the field stayed open.');
      }
      return {
        phases: [
          {
            flow: [
              ...login(actor.email, actor.password, platform),
              ...profileEntry,
              scrollTo(field),
              tap(field),
              { eraseText: 20 },
              { inputText: profile },
              done,
              see(label(profile), 'profile-draft-present'),
            ],
            after: waitForRenewal,
          },
          {
            flow: [
              see(label(profile), 'profile-draft-after-renewal'),
              employeeEntry(),
              ...employeeFormReady,
              ...input(team, operator),
              done,
              see(label(operator), 'guided-draft-present'),
            ],
            after: waitForRenewal,
          },
          {
            flow: [
              see(label(operator), 'guided-draft-after-renewal'),
              ...signOut,
              ...namedAction('Sair e manter os dados'),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const wire = await proxy.requests();
          const profileWrites = wire.filter(
            (row) => row.method === 'PUT' && row.path === '/user/profile',
          ).length;
          const operatorWrites = wire.filter(
            (row) => row.method === 'POST' && row.path === '/operator',
          ).length;
          const reader = await accountAdmin(state);
          const roster = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(roster.status, 200);
          assert.equal(
            roster.body.branchUsers.find((row) => row.userId === actor.userId)?.name,
            actor.name,
          );
          const operators = await reader.request('GET', '/operator', undefined, reader.token);
          assert.equal(operators.status, 200);
          assert.ok(!operators.body.operators.some((row) => row.name === operator));
          return { renewals, drafts: { profileWrites, operatorWrites } };
        },
      };
    },
  },
  'A19-authority-change': {
    assertions: [
      'privileged-draft-entered',
      'confirmed-live-authority-change',
      'direct-route-denied',
    ],
    checks: ['scope'],
    async prepare(state, platform) {
      const actor = await registerFixture(state, 'authority-role', 'Gerente M11', 'Manager');
      const admin = await accountAdmin(state);
      const roster = async () => {
        const response = await admin.request('GET', '/branch/users', undefined, admin.token);
        assert.equal(response.status, 200);
        const member = response.body.branchUsers.find(
          (row) => row.active && row.userId === actor.userId,
        );
        assert.ok(member);
        return member;
      };
      const member = await roster();
      assert.equal(member.role, 'Manager');
      const draft = 'Operador digitado ' + randomBytes(4).toString('hex');
      const field = id('team-operator-name');
      const create = id('team-create-operator');
      return {
        phases: [
          {
            flow: [
              ...login(actor.email, actor.password, platform),
              see(id('navigation-menu')),
              employeeEntry(),
              ...employeeFormReady,
              ...input(field, draft),
              platform === 'ios' ? tap(id('Return')) : hide,
              see(label(draft), 'privileged-draft-entered'),
              see(create),
              { pressKey: 'Home' },
            ],
            async after() {
              const changed = await admin.request(
                'PUT',
                `/branch/users/${member.id}/role`,
                { role: 'Member' },
                admin.token,
              );
              assert.equal(changed.status, 200);
              assert.equal((await roster()).role, 'Member');
            },
          },
          {
            flow: [
              { launchApp: { stopApp: false } },
              see(
                label('Seu acesso nesta filial mudou. Confira os dados antes de continuar.'),
                'confirmed-live-authority-change',
              ),
              { assertNotVisible: field },
              { assertNotVisible: create },
              tap(label('Entendi a mudança de acesso')),
              employeeEntry(),
              see(label('Seu perfil não tem acesso a este destino.'), 'direct-route-denied'),
              { assertNotVisible: create },
              { openLink: { link: 'lotero://transacoes' } },
              see(id('navigation-menu')),
              ...signOut,
              ...namedAction('Sair e manter os dados'),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const next = await roster();
          assert.equal(next.role, 'Member');
          assert.equal(next.id, member.id);
          const operators = await admin.request('GET', '/operator', undefined, admin.token);
          assert.equal(operators.status, 200);
          assert.ok(!operators.body.operators.some((row) => row.name === draft));
          return {
            scope: {
              memberId: member.id,
              before: member.role,
              after: next.role,
              operatorCreated: false,
            },
          };
        },
      };
    },
  },
  'A16-read-error': {
    transport: true,
    assertions: ['invite-read-unknown', 'invite-read-explicitly-recovered'],
    checks: ['wire'],
    verifyReadback({ wire }) {
      const failed = wire.find(
        (row) => row.method === 'GET' && row.path === '/invitation' && row.fault === 'fail-read',
      );
      assert.equal(failed?.status, 503);
      assert.ok(
        wire.some(
          (row) =>
            row.method === 'GET' &&
            row.path === '/invitation' &&
            row.status === 200 &&
            row.at > failed.at,
        ),
      );
      assert.ok(
        !wire.some(
          (row) =>
            row.method !== 'GET' &&
            !row.path.startsWith('/user/') &&
            row.path !== '/branch/session',
        ),
      );
    },
    async prepare(state, platform) {
      const manager = await registerFixture(state, 'invite-read-manager', 'Gerente M11', 'Manager');
      const operatorId = await newOperator(state, 'Operador ' + randomBytes(4).toString('hex'));
      const proxy = accountTransport(state, platform);
      await proxy.arm('fail-read', 'GET', '^/invitation$', 8);
      const unknown = label('Não foi possível verificar convites.');
      const empty = label(
        'Nenhum convite pendente encontrado(?: entre os convites visíveis para gerentes)?\\.',
      );
      const retry = label('Tentar novamente');
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              offboardOperator(operatorId),
              ...namedAction('Continuar para convites'),
              scrollTo(unknown),
              see(unknown, 'invite-read-unknown'),
              { assertNotVisible: empty },
              { assertNotVisible: label('Cancelar convite') },
            ],
            after: () => proxy.disarm(),
          },
          {
            flow: [
              {
                scrollUntilVisible: {
                  element: retry,
                  direction: 'UP',
                  timeout: 23000,
                  ...(platform === 'ios' ? { centerElement: true } : {}),
                },
              },
              tap(retry),
              scrollTo(empty),
              see(empty, 'invite-read-explicitly-recovered'),
              { assertNotVisible: unknown },
              { assertNotVisible: label('Cancelar convite') },
              ...namedAction('Concluir depois'),
              teamListReady,
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          return { wire: await proxy.requests() };
        },
      };
    },
  },
  'A14-history': {
    assertions: [
      'removed-access',
      'deactivated-operator',
      'old-user-denied',
      'native-historic-transaction',
      'returned-to-historical-row',
    ],
    checks: ['membership-inactive', 'operator-inactive', 'old-token-rejected', 'history'],
    verifyReadback({ history }, flow) {
      assert.equal(history.activeBefore, true);
      assert.equal(history.activeAfter, false);
      assert.equal(history.transaction.recordedByOperatorId, history.operatorId);
      const source = flow.find(
        (step) => step.extendedWaitUntil?.label === 'native-historic-transaction',
      );
      // DetailList reads each row as one label ("Descrição: …"), so the assertion carries the prefix.
      assert.equal(
        source?.extendedWaitUntil.visible.text,
        `(Descrição: )?${history.transaction.description}`,
      );
    },
    async prepare(state, platform) {
      const offboard = await journeys['A14-offboard-all'].prepare(state, platform);
      const firstPhase = offboard.phases[0].flow;
      const opening = firstPhase.findIndex((command) => command.openLink);
      const operatorId = /funcionarios\/([^/]+)\/desligar/.exec(
        firstPhase[opening].openLink.link,
      )?.[1];
      assert.match(operatorId, /^[a-f0-9-]{36}$/i);
      const setup = await accountAdmin(state);
      const current = await setup.request('GET', '/branch/current', undefined, setup.token);
      assert.equal(current.status, 200);
      const date = current.body.branchLocalDate;
      const description = 'Movimento sintético M11 ' + randomBytes(4).toString('hex');
      const accountId = state.transaction.accountId;
      const posted = await setup.request(
        'POST',
        '/transaction',
        {
          date,
          value: 19.75,
          description,
          accountId,
          transactionTypeId: state.transaction.transactionTypeId,
          recordedByOperatorId: operatorId,
        },
        setup.token,
        key(),
      );
      assert.equal(posted.status, 201);
      const transactionId = posted.body.id;
      const filter = `dateFrom=${date}&dateTo=${date}`;
      const read = async () => {
        const authority = await accountAdmin(state);
        const [row, summary, ledger] = await Promise.all([
          authority.request('GET', '/transaction/' + transactionId, undefined, authority.token),
          authority.request(
            'GET',
            `/report/operator-summary?operatorId=${operatorId}&${filter}`,
            undefined,
            authority.token,
          ),
          authority.request(
            'GET',
            `/report/daily-ledger?accountId=${accountId}&${filter}&pageSize=50`,
            undefined,
            authority.token,
          ),
        ]);
        for (const response of [row, summary, ledger]) assert.equal(response.status, 200);
        const witness = ledger.body.items.find((item) => item.id === transactionId);
        assert.equal(witness?.recordedByOperatorName, summary.body.operatorName);
        assert.equal(witness?.description, description);
        return {
          transaction: {
            id: row.body.id,
            description: row.body.description,
            version: row.body.version,
            recordedByOperatorId: row.body.recordedByOperatorId,
            value: row.body.value,
          },
          summary: summary.body,
        };
      };
      const before = await read();
      assert.equal(before.summary.operatorActive, true);
      const source = id('ledger-open-' + transactionId);
      const sameRow = id('ledger-row-' + transactionId);
      const goBack =
        platform === 'ios'
          ? { swipe: { start: '1%, 50%', end: '80%, 50%', duration: 400 } }
          : { back: {} };
      return {
        phases: [
          ...offboard.phases,
          {
            flow: [
              ...firstPhase.slice(0, opening),
              {
                openLink: {
                  link: `lotero://relatorios/movimento?accountId=${accountId}&from=${date}&to=${date}`,
                },
              },
              see(id('ledger-summary')),
              scrollTo(source),
              tap(source),
              see(id('detail-summary')),
              see(label(`(Descrição: )?${description}`), 'native-historic-transaction'),
              goBack,
              scrollTo(sameRow),
              see(sameRow, 'returned-to-historical-row'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const after = await read();
          assert.equal(after.summary.operatorActive, false);
          assert.deepEqual(after.transaction, before.transaction);
          assert.deepEqual({ ...after.summary, operatorActive: true }, before.summary);
          return {
            ...(await offboard.readback()),
            history: {
              operatorId,
              transaction: after.transaction,
              name: after.summary.operatorName,
              activeBefore: true,
              activeAfter: false,
              transactionCount: after.summary.totalTransactionCount,
            },
          };
        },
      };
    },
  },
  'A22-native-layout': compactLayout,
  'A22-report-day-scope-regression': dayAndReports,
  'A21-native-navigation': {
    assertions: [
      'operators-from-drawer',
      'guided-add-from-list',
      'returned-after-native-back',
      'offboard-exact-row',
      'link-request-section',
      'checklist-on-queue',
      'profile-returned-to-queue',
    ],
    checks: ['operator-unchanged', 'queue-date', 'transient-storage'],
    verifyReadback(
      { 'operator-unchanged': operator, 'queue-date': queue, 'transient-storage': storage },
      flow,
    ) {
      assert.ok(flow.some((step) => step.tapOn?.id === `operator-offboard-${operator.id}`));
      assert.equal(operator.active, true);
      assert.equal(operator.userId, null);
      assert.match(queue.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(storage.passwordMatches, 0);
    },
    async prepare(state, platform) {
      const actor = await registerFixture(state, 'native-navigation', 'Gerente M11', 'Manager');
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const operatorId = await newOperator(state, name);
      const operator = id(`operator-edit-${operatorId}`);
      const offboard = id(`operator-offboard-${operatorId}`);
      const back =
        platform === 'ios'
          ? { swipe: { start: '1%, 50%', end: '80%, 50%', duration: 400 } }
          : { back: {} };
      const deviceMenu = id('navigation-menu');
      const field = id('team-operator-name');
      const queue = id('queue-day-stepper');
      return {
        phases: [
          {
            flow: [
              ...login(actor.email, actor.password, platform),
              see(deviceMenu),
              tap(deviceMenu),
              ...namedAction('^Operadores$'),
              see(id('operator-new'), 'operators-from-drawer'),
              ...namedAction('^Adicionar funcionário$'),
              see(field, 'guided-add-from-list'),
              tap(field),
              platform === 'ios' ? { pressKey: 'Enter' } : hide,
              back,
              see(id('operator-new'), 'returned-after-native-back'),
              scrollTo(offboard),
              tap(offboard),
              see(label('Sem login nesta lotérica'), 'offboard-exact-row'),
              back,
              scrollTo(operator),
              see(operator),
              tap(deviceMenu),
              ...namedAction('^Operadores$'),
              {
                scrollUntilVisible: {
                  ...scrollTo(label('^Solicitações de vínculo$')).scrollUntilVisible,
                  direction: platform === 'ios' ? 'UP' : 'DOWN',
                },
              },
              tap(label('^Solicitações de vínculo$')),
              see(label('Ver operadores'), 'link-request-section'),
              tap(deviceMenu),
              ...namedAction('^Fila de trabalho$'),
              see(queue),
              scrollTo(label('Configuração inicial')),
              see(id('owner-checklist'), 'checklist-on-queue'),
              ...profileEntry,
              see(id('profile-name')),
              ...namedAction('Voltar para tela anterior'),
              see(queue, 'profile-returned-to-queue'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const [exact, branch] = await Promise.all([
            admin.request('GET', `/operator/${operatorId}`, undefined, admin.token),
            admin.request('GET', '/branch/current', undefined, admin.token),
          ]);
          assert.equal(exact.status, 200);
          assert.equal(branch.status, 200);
          assert.equal(exact.body.name, name);
          assert.equal(exact.body.userId ?? null, null);
          return {
            'operator-unchanged': {
              id: exact.body.id,
              active: true,
              userId: exact.body.userId ?? null,
            },
            'queue-date': { date: branch.body.branchLocalDate },
            'transient-storage': await scanOrdinaryAccountStorage(platform, [actor.password]),
          };
        },
      };
    },
  },
  'A21-financial-retention': {
    assertions: [
      'kept-on-signout',
      'other-identity-draft-isolated',
      'restore-offered-to-owner',
      'exact-financial-text-restored',
    ],
    checks: ['financial-draft'],
    verifyReadback({ 'financial-draft': data }, flow) {
      assert.notEqual(data.firstUserId, data.secondUserId);
      assert.equal(data.serverMatches, 0);
      const restored = flow.find(
        (step) => step.extendedWaitUntil?.label === 'exact-financial-text-restored',
      );
      assert.ok(flow.some((step) => step.inputText === restored?.extendedWaitUntil.visible.text));
    },
    async prepare(state, platform) {
      const first = await registerFixture(state, 'draft-owner', 'Gerente M11', 'Manager');
      const second = await registerFixture(state, 'draft-other', 'Outro gerente M11', 'Manager');
      const text = 'Texto financeiro retido ' + randomBytes(4).toString('hex');
      const accountId = state.transaction.accountId;
      const authority = await accountAdmin(state);
      const branch = await authority.request('GET', '/branch/current', undefined, authority.token);
      assert.equal(branch.status, 200);
      const date = branch.body.branchLocalDate;
      const create = { openLink: { link: 'lotero://transacoes/nova?accountId=' + accountId } };
      const description = id('create-description');
      const kept = label('Há texto guardado neste dispositivo.');
      const revealForm = [create, see(label('Dados da transação'))];
      const keepOnLogout = [
        ...signOut,
        see(label('Sair da conta\\?')),
        tap(label('Sair e manter os dados')),
      ];
      const ready = (actor) => [
        ...login(actor.email, actor.password, platform),
        see(id('navigation-menu')),
      ];
      const liftToHeader =
        platform === 'ios'
          ? [
              { swipe: { start: '48%, 32%', end: '48%, 86%', duration: 480 } },
              { swipe: { start: '48%, 32%', end: '48%, 86%', duration: 480 } },
            ]
          : [];
      return {
        phases: [
          {
            flow: [
              ...ready(first),
              ...revealForm,
              scrollTo(description),
              ...input(description, text),
              ...(platform === 'android' ? [hide] : []),
              ...liftToHeader,
              ...keepOnLogout,
              see(id('login-email'), 'kept-on-signout'),
              ...ready(second),
              ...revealForm,
              { assertNotVisible: kept },
              { assertNotVisible: label(text) },
              see(label('Dados da transação'), 'other-identity-draft-isolated'),
              ...liftToHeader,
              ...signOut,
              see(id('login-email')),
              ...ready(first),
              create,
              see(kept, 'restore-offered-to-owner'),
              { assertNotVisible: label(text) },
              tap(label('Restaurar para revisão')),
              scrollTo(label(text)),
              see(label(text), 'exact-financial-text-restored'),
              ...liftToHeader,
              ...keepOnLogout,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          let serverMatches = 0;
          for (let page = 1; ; page++) {
            const query = new URLSearchParams({
              AccountId: accountId,
              DateFrom: date,
              DateTo: date,
              PageSize: '100',
              Page: String(page),
            });
            const response = await reader.request(
              'GET',
              '/transaction?' + query,
              undefined,
              reader.token,
            );
            assert.equal(response.status, 200);
            const { items, totalCount, pageSize } = response.body;
            assert.ok(Array.isArray(items) && Number.isInteger(totalCount) && pageSize > 0);
            serverMatches += items.filter((row) => row.description === text).length;
            if (page * pageSize >= totalCount) break;
            assert.ok(items.length > 0);
          }
          assert.equal(serverMatches, 0);
          return {
            'financial-draft': {
              firstUserId: first.userId,
              secondUserId: second.userId,
              accountId,
              date,
              serverMatches,
            },
          };
        },
      };
    },
  },
  'A15-refusals': {
    assertions: ['own-access-protected', 'admin-protected-from-manager', 'sole-admin-protected'],
    checks: ['protection'],
    async prepare(state, platform) {
      const manager = await registerFixture(
        state,
        'offboard-refusal-manager',
        'Gerente M11',
        'Manager',
      );
      const owner = await prepareChecklistOwner(state);
      const request = client(state.apiUrl);
      const roster = async () => {
        const admin = await accountAdmin(state);
        const result = await admin.request('GET', '/branch/users', undefined, admin.token);
        assert.equal(result.status, 200);
        return result.body.branchUsers;
      };
      async function soleAdministrator() {
        const login = await request('POST', '/user/login', {
          email: owner.email,
          password: owner.password,
        });
        assert.equal(login.status, 200);
        const identity = login.body.responseToken;
        const scoped = await request(
          'POST',
          '/branch/session',
          { branchId: owner.branchId },
          identity.token,
        );
        assert.equal(scoped.status, 200);
        const result = await request('GET', '/branch/users', undefined, scoped.body.token);
        assert.equal(result.status, 200);
        const active = result.body.branchUsers.filter((row) => row.active && row.role === 'Admin');
        assert.equal(active.length, 1);
        assert.equal(active[0].userId, owner.userId);
        assert.equal(
          (
            await request(
              'POST',
              '/user/logout',
              { refreshToken: identity.refreshToken },
              identity.token,
            )
          ).status,
          204,
        );
        return active[0].id;
      }
      const rows = await roster();
      const current = rows.find((row) => row.userId === manager.userId);
      const protectedAdmin = rows.find((row) => row.active && row.role === 'Admin');
      assert.ok(current && protectedAdmin);
      const sole = await soleAdministrator();
      const ownCopy = label('Você não pode alterar o próprio cargo nem remover o próprio acesso.');
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              offboardMember(current.id),
              see(ownCopy, 'own-access-protected'),
              ...namedAction('Concluir depois'),
              offboardMember(protectedAdmin.id),
              see(
                label(
                  'Somente um administrador pode alterar ou remover o acesso de um administrador.',
                ),
                'admin-protected-from-manager',
              ),
              ...namedAction('Concluir depois'),
              see(id('members-tabs')),
              ...signOut,
              see(id('login-email')),
            ],
          },
          {
            flow: [
              ...login(owner.email, owner.password, platform),
              see(id('navigation-menu')),
              offboardMember(sole),
              see(ownCopy, 'sole-admin-protected'),
              ...namedAction('Concluir depois'),
              see(id('members-tabs')),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const currentRows = await roster();
          assert.equal(
            currentRows.find((row) => row.active && row.id === current.id)?.role,
            'Manager',
          );
          assert.equal(
            currentRows.find((row) => row.active && row.id === protectedAdmin.id)?.role,
            'Admin',
          );
          assert.equal(await soleAdministrator(), sole);
          return {
            protection: { managerId: current.id, adminId: protectedAdmin.id, soleAdminId: sole },
          };
        },
      };
    },
  },
  'A15-keep-or-no-login': {
    assertions: ['no-login-operator', 'operator-kept', 'grant-kept', 'unlinked-access-removed'],
    checks: ['kept'],
    async prepare(state, platform) {
      const manager = await registerFixture(
        state,
        'offboard-keep-manager',
        'Gerente M11',
        'Manager',
      );
      const member = await registerFixture(state, 'offboard-no-operator', 'Membro M11');
      const operatorId = await newOperator(state, 'Operador ' + randomBytes(4).toString('hex'));
      const reader = await accountAdmin(state);
      const accounts = await reader.request('GET', '/account', undefined, reader.token);
      assert.equal(accounts.status, 200);
      const account = accounts.body.accounts.find(
        (row) => row.name === 'Caixa shell E2E' && row.type === 'Terminal',
      );
      assert.ok(account);
      assert.equal(
        (
          await reader.request(
            'POST',
            `/operator/${operatorId}/accounts`,
            { accountId: account.id },
            reader.token,
          )
        ).status,
        200,
      );
      const roster = async () => {
        const rows = await reader.request('GET', '/branch/users', undefined, reader.token);
        assert.equal(rows.status, 200);
        return rows.body.branchUsers;
      };
      const membership = (await roster()).find((row) => row.active && row.userId === member.userId);
      assert.ok(membership);
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              offboardOperator(operatorId),
              see(label('Sem login nesta lotérica'), 'no-login-operator'),
              ...namedAction('Continuar para convites'),
              ...namedAction('Continuar para contas'),
              ...namedAction('Manter contas e continuar'),
              ...namedAction('Manter operador'),
              see(label('Operador ativo'), 'operator-kept'),
              see(label('Contas mantidas: Caixa shell E2E'), 'grant-kept'),
              ...namedAction('^Concluir$'),
              offboardMember(membership.id),
              scrollTo(id('offboard-remove-access')),
              tap(id('offboard-remove-access')),
              see(label('Remover acesso\\?')),
              tap(label('Confirmar')),
              ...namedAction('Continuar para contas'),
              ...namedAction('Continuar para operador'),
              ...namedAction('Ver resumo'),
              see(label('Acesso à filial removido'), 'unlinked-access-removed'),
              see(label('Sem operador associado')),
              ...namedAction('^Concluir$'),
              see(id('members-tabs')),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const same = await reader.request(
            'GET',
            '/operator/' + operatorId,
            undefined,
            reader.token,
          );
          assert.equal(same.status, 200);
          assert.equal(same.body.userId ?? null, null);
          const grants = await reader.request(
            'GET',
            `/operator/${operatorId}/accounts`,
            undefined,
            reader.token,
          );
          assert.equal(grants.status, 200);
          assert.deepEqual(
            grants.body.operatorAccounts.map((row) => row.accountId),
            [account.id],
          );
          assert.ok(!(await roster()).some((row) => row.active && row.id === membership.id));
          return {
            kept: { operatorId, accountId: account.id, removedMembershipId: membership.id },
          };
        },
      };
    },
  },
  'A10-existing-google': {
    providerMode: 'provider-fixture',
    assertions: ['existing-google-account-entered'],
    checks: ['existing-google-member'],
    async prepare(state) {
      const invite = await issueAccountInvitation(state, 'google-existing');
      const bootstrap = await googleFixtureSession(state, invite.email, invite);
      await bootstrap.close();
      const original = await readGoogleProfile(state, invite.email);
      assert.equal(original.hasPassword, false);
      await planProvider(state, invite.email, 'success');
      const google = id('google-sign-in');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              scrollTo(google),
              tap(google),
              see(id('navigation-menu'), 'existing-google-account-entered'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const roster = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(roster.status, 200);
          const rows = roster.body.branchUsers.filter(
            (row) => row.active && row.email === invite.email,
          );
          assert.equal(rows.length, 1);
          assert.equal(rows[0].userId, original.userId);
          return {
            'existing-google-member': {
              userId: original.userId,
              memberId: rows[0].id,
              hasPassword: false,
            },
          };
        },
      };
    },
  },
  'A10-invalid-claims': {
    providerMode: 'provider-fixture',
    assertions: ['nonce-rejected', 'audience-rejected', 'expired-rejected', 'unverified-rejected'],
    checks: ['pending-invitation'],
    async prepare(state, platform) {
      const modes = ['nonce', 'audience', 'expired', 'unverified'];
      const fixture = await issueAccountInvitation(state, 'google-invalid');
      const google = id('google-sign-in');
      await planProvider(state, fixture.email, modes[0]);
      return {
        phases: modes.map((mode, index) => ({
          flow: [
            ...(index === 0
              ? [
                  see(id('login-email')),
                  open(fixture.mail),
                  see(label(inviteCopy)),
                  scrollTo(label('Usar conta Google')),
                  tap(label('Usar conta Google')),
                  ...input(id('invitation-google-name'), 'Pessoa Google M11'),
                  platform === 'ios' ? tap(id('Done')) : hide,
                ]
              : []),
            scrollTo(google),
            tap(google),
            see(label('Não foi possível entrar com Google'), mode + '-rejected'),
            { assertNotVisible: id('navigation-menu') },
            ...(index === modes.length - 1
              ? [
                  reveal(label('^Voltar$'), platform),
                  tap(label('^Voltar$')),
                  see(id('login-email')),
                ]
              : []),
          ],
          after:
            index < modes.length - 1
              ? () => planProvider(state, fixture.email, modes[index + 1])
              : undefined,
        })),
        async readback() {
          const reader = await accountAdmin(state);
          const roster = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(roster.status, 200);
          const matching = roster.body.branchUsers.filter((row) => row.email === fixture.email);
          assert.equal(matching.length, 0);
          const preview = await client(state.apiUrl)('POST', '/invitation/preview', {
            token: fixture.mail.token,
          });
          assert.equal(preview.status, 200);
          return {
            'pending-invitation': {
              id: fixture.invitation,
              membersFound: matching.length,
              previewStatus: preview.status,
            },
          };
        },
      };
    },
  },
  'A01-profile-storage': storageJourney(false),
  'A03-storage': storageJourney(true),
  'A02-readonly': passwordlessRecovery(),
  'A04-passwordless': passwordlessRecovery(),
  'A02-resend-faults': {
    transport: true,
    assertions: [
      'generic-confirmation',
      'generic-copy',
      'resend-outcome-unknown',
      'generic-unknown-guidance',
    ],
    checks: ['mail', 'wire'],
    verifyReadback({ wire, mail }) {
      const sends = wire.filter(
        (row) => row.method === 'POST' && row.path === '/user/forgot-password',
      );
      assert.equal(sends.length, 2);
      assert.ok(
        sends.every((row) => row.status === 202 && row.bodyDigest === null && row.query === null),
      );
      assert.ok(sends[0].answeredAt && !sends[1].answeredAt);
      assert.equal(sends[1].fault, 'lose');
      assert.equal(mail.messageCount, 1);
    },
    async prepare(state, platform) {
      const actor = await registerFixture(state, 'recovery-resend', 'Recuperação M11');
      const proxy = accountTransport(state, platform);
      let mail;
      return {
        phases: [
          {
            flow: requestRecovery(actor.email),
            async after() {
              mail = await waitForAccountMail(state, actor.email, 'reset-password');
              await proxy.arm('lose', 'POST', '^/user/forgot-password$');
            },
          },
          {
            flow: [
              see(label('Enviar novamente')),
              tap(id('recovery-submit')),
              see(label('Resultado não confirmado'), 'resend-outcome-unknown'),
              see(label(`.*${confirmation.replaceAll('.', '\\.')}`), 'generic-unknown-guidance'),
              scrollTo(label('Voltar para entrar')),
              tap(label('Voltar para entrar')),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const response = await fetch(
            state.mailUrl + '/api/v1/search?query=' + encodeURIComponent(`to:"${actor.email}"`),
          );
          assert.equal(response.status, 200);
          const { messages } = await response.json();
          const reset = [];
          for (const message of messages) {
            const body = await fetch(
              state.mailUrl + '/api/v1/message/' + encodeURIComponent(message.ID),
            );
            assert.equal(body.status, 200);
            if ((await body.json()).Text?.includes('/reset-password#token='))
              reset.push(message.ID);
          }
          assert.deepEqual(reset, [mail.id]);
          const wire = await proxy.requests();
          await proxy.disarm();
          return { mail: { messageId: mail.id, messageCount: reset.length }, wire };
        },
      };
    },
  },
  'A16-invite-union': {
    assertions: [
      'membership-removed',
      'by-operator',
      'by-operator-and-email',
      'no-duplicate',
      'unrelated-omitted',
    ],
    checks: ['invitations'],
    verifyReadback({ invitations }, flow) {
      const { retainedOperator, removedMember, byOperator, byBoth, unrelated } = invitations;
      assert.equal(removedMember.active, false);
      assert.equal(byOperator.operatorId, retainedOperator);
      assert.equal(byBoth.operatorId, retainedOperator);
      assert.notEqual(byOperator.id, byBoth.id);
      assert.equal(unrelated.operatorId, null);
      const locator = (row) => `offboard-invitation-${row.id}`;
      assert.ok(flow.some((step) => step.extendedWaitUntil?.visible.id === locator(byOperator)));
      assert.ok(flow.some((step) => step.extendedWaitUntil?.visible.id === locator(byBoth)));
      assert.ok(
        flow.some(
          (step) =>
            step.assertNotVisible?.id === locator(byBoth) && step.assertNotVisible.index === 1,
        ),
      );
      assert.ok(flow.some((step) => step.assertNotVisible?.id === locator(unrelated)));
    },
    async prepare(state, platform) {
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const operatorId = await newOperator(state, name);
      const linked = await issueAccountInvitation(state, 'union-operator', 'Member', operatorId);
      const unrelated = await issueAccountInvitation(state, 'union-unrelated');
      const offboarding = await registerFixture(state, 'union-member', 'Pessoa desligada');
      const manager = await registerFixture(state, 'union-manager', 'Gerente M11', 'Manager');
      const initial = await accountAdmin(state);
      const linkedOperator = await initial.request(
        'PUT',
        `/operator/${operatorId}`,
        { name, userId: offboarding.userId },
        initial.token,
      );
      assert.equal(linkedOperator.status, 200);
      const roster = async () => {
        const admin = await accountAdmin(state);
        const response = await admin.request('GET', '/branch/users', undefined, admin.token);
        assert.equal(response.status, 200);
        return response.body.branchUsers.filter(
          (row) => row.userId === offboarding.userId && row.active,
        );
      };
      const [membership] = await roster();
      assert.ok(membership);
      const matched = [];
      let overlapping;
      const remove = id('offboard-remove-access');
      const step = (text) => [scrollTo(label(text)), tap(label(text))];
      const locator = (fixture) => id(`offboard-invitation-${fixture.invitation}`);
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              { openLink: { link: `lotero://gestao/membros/${membership.id}/desligar` } },
              scrollTo(remove),
              tap(remove),
              see(label('Remover acesso\\?')),
              tap(label('Confirmar')),
              see(label('Convites pendentes'), 'membership-removed'),
            ],
            async after() {
              assert.deepEqual(await roster(), []);
              overlapping = await issueAccountInvitation(
                state,
                'union-both',
                'Member',
                operatorId,
                offboarding.email,
              );
              matched.push(
                ...step('Continuar para contas'),
                ...step('Manter contas e continuar'),
                ...step('Manter operador'),
                scrollTo(locator(linked)),
                see(locator(linked), 'by-operator'),
                scrollTo(locator(overlapping)),
                see(locator(overlapping), 'by-operator-and-email'),
                { assertNotVisible: { ...locator(overlapping), index: 1, label: 'no-duplicate' } },
                { assertNotVisible: { ...locator(unrelated), label: 'unrelated-omitted' } },
                ...step('^Concluir$'),
                teamListReady,
                ...signOut,
                see(id('login-email')),
              );
            },
          },
          { flow: matched },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const result = await admin.request(
            'GET',
            '/invitation?Status=Pending&PageSize=100',
            undefined,
            admin.token,
          );
          assert.equal(result.status, 200);
          const entry = (fixture) => {
            const found = result.body.items.filter((row) => row.id === fixture.invitation);
            assert.equal(found.length, 1);
            return found[0];
          };
          const byBoth = entry(overlapping);
          const byOperator = entry(linked);
          assert.equal(byBoth.email, offboarding.email);
          assert.notEqual(byOperator.email, offboarding.email);
          assert.deepEqual(await roster(), []);
          const other = entry(unrelated);
          assert.notEqual(other.email, offboarding.email);
          const ids = ({ id, operatorId }) => ({ id, operatorId: operatorId ?? null });
          return {
            invitations: {
              retainedOperator: operatorId,
              removedMember: { id: membership.id, active: false },
              byOperator: ids(byOperator),
              byBoth: ids(byBoth),
              unrelated: ids(other),
            },
          };
        },
      };
    },
  },
  'A16-blocked-and-still-usable': {
    assertions: [
      'access-removed-before-invite',
      'email-invite-remains-usable',
      'operator-invite-blocked',
      'confirmed-offboard-summary',
    ],
    checks: ['invitations'],
    verifyReadback({ invitations }) {
      assert.equal(invitations.linkedStatus, 409);
      assert.equal(invitations.emailStatus, 200);
      assert.equal(invitations.membershipIdBefore, invitations.membershipIdAfter);
      assert.notEqual(invitations.linkedId, invitations.emailId);
    },
    async prepare(state, platform) {
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const operatorId = await newOperator(state, name);
      const linked = await issueAccountInvitation(state, 'offboard-linked', 'Member', operatorId);
      const member = await registerFixture(state, 'offboard-email', 'Membro M11');
      const manager = await registerFixture(state, 'offboard-reader', 'Gerente M11', 'Manager');
      const reader = await accountAdmin(state);
      const linkedUser = await reader.request(
        'PUT',
        '/operator/' + operatorId,
        { name, userId: member.userId },
        reader.token,
      );
      assert.equal(linkedUser.status, 200);
      const roster = async () => {
        const response = await reader.request('GET', '/branch/users', undefined, reader.token);
        assert.equal(response.status, 200);
        return response.body.branchUsers.filter(
          (row) => row.active && row.userId === member.userId,
        );
      };
      const [membership] = await roster();
      assert.ok(membership);
      const memberRoute = {
        openLink: { link: `lotero://gestao/membros/${membership.id}/desligar` },
      };
      const remove = id('offboard-remove-access');
      const confirm = label('Confirmar');
      const step = (text) => [scrollTo(label(text)), tap(label(text))];
      const stillWorks = label('Acesso ainda possível por convite até.*');
      const blocked = label('^Convite impedido: operador desativado$');
      let emailOnly;
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              memberRoute,
              scrollTo(remove),
              tap(remove),
              see(label('Remover acesso\\?')),
              tap(confirm),
              see(label('Convites pendentes'), 'access-removed-before-invite'),
            ],
            async after() {
              assert.deepEqual(await roster(), []);
              emailOnly = await issueAccountInvitation(
                state,
                'offboard-retained-email',
                'Member',
                null,
                member.email,
              );
            },
          },
          {
            flow: [
              ...step('Continuar para contas'),
              ...step('Manter contas e continuar'),
              ...step('Desativar operador'),
              see(label('Desativar operador\\?')),
              tap(confirm),
              scrollTo(stillWorks),
              see(stillWorks, 'email-invite-remains-usable'),
              scrollTo(blocked),
              see(blocked, 'operator-invite-blocked'),
              scrollTo(label('^Operador desativado$')),
              see(label('^Operador desativado$'), 'confirmed-offboard-summary'),
              ...step('^Concluir$'),
              teamListReady,
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          assert.equal(
            (await reader.request('GET', '/operator/' + operatorId, undefined, reader.token))
              .status,
            404,
          );
          const request = client(state.apiUrl);
          const refused = await request('POST', '/invitation/register', {
            token: linked.mail.token,
            name: 'Pessoa M11',
            password: linked.password,
          });
          assert.equal(refused.status, 409);
          assert.ok(
            refused.body.errorMessages.includes(
              'O operador indicado não está disponível para este convite.',
            ),
          );
          const login = await request('POST', '/user/login', {
            email: member.email,
            password: member.password,
          });
          assert.equal(login.status, 200);
          const identity = login.body.responseToken;
          const accepted = await request(
            'POST',
            '/invitation/accept',
            { token: emailOnly.mail.token },
            identity.token,
          );
          assert.equal(accepted.status, 200);
          assert.equal(accepted.body.branchId, state.branches.alfa);
          const active = await roster();
          assert.equal(active.length, 1);
          assert.equal(active[0].id, membership.id);
          assert.equal(
            (
              await request(
                'POST',
                '/user/logout',
                { refreshToken: identity.refreshToken },
                identity.token,
              )
            ).status,
            204,
          );
          return {
            invitations: {
              linkedId: linked.invitation,
              emailId: emailOnly.invitation,
              linkedStatus: refused.status,
              emailStatus: accepted.status,
              membershipIdBefore: membership.id,
              membershipIdAfter: active[0].id,
            },
          };
        },
      };
    },
  },
  'A09-cancel-unavailable': {
    providerMode: 'provider-fixture',
    assertions: [
      'password-after-cancellation',
      'provider-unavailable',
      'password-after-provider-failure',
    ],
    checks: ['alternatives'],
    async prepare(state) {
      const fixture = await registerFixture(state, 'google-cancel', 'Conta de prova M11');
      await planProvider(state, fixture.email, 'cancel');
      const alternative = id('login-submit');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              scrollTo(id('google-sign-in')),
              tap(id('google-sign-in')),
              see(alternative, 'password-after-cancellation'),
              { assertNotVisible: id('google-proof-password') },
              { assertNotVisible: id('navigation-menu') },
            ],
            after: () => planProvider(state, fixture.email, 'cancel', -1000),
          },
          {
            flow: [
              tap(id('google-sign-in')),
              see(
                label('A entrada com Google está indisponível neste dispositivo.'),
                'provider-unavailable',
              ),
              see(alternative, 'password-after-provider-failure'),
              { assertNotVisible: id('google-proof-password') },
              { assertNotVisible: id('navigation-menu') },
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const { status, body } = await reader.request(
            'GET',
            '/branch/users',
            undefined,
            reader.token,
          );
          assert.equal(status, 200);
          const matches = body.branchUsers.filter((row) => row.email === fixture.email);
          assert.equal(matches.length, 1);
          assert.equal(matches[0].userId, fixture.userId);
          return {
            alternatives: {
              userId: fixture.userId,
              memberCount: matches.length,
              mode: 'provider-fixture',
            },
          };
        },
      };
    },
  },
  'A09-expired': {
    providerMode: 'provider-fixture',
    assertions: ['proof-before-expiry', 'challenge-expired', 'proof-after-explicit-restart'],
    checks: ['clock'],
    verifyReadback({ clock }) {
      assert.ok(clock.elapsedMs >= 305000);
      assert.equal(clock.mode, 'provider-fixture');
    },
    async prepare(state) {
      const fixture = await registerFixture(state, 'google-expiry', 'Expiração M11');
      await planProvider(state, fixture.email, 'success');
      const google = id('google-sign-in');
      const proof = id('google-proof-password');
      const cancel = label('^Cancelar$');
      let elapsedMs;
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              scrollTo(google),
              tap(google),
              see(proof, 'proof-before-expiry'),
            ],
            async after() {
              const began = performance.now();
              while (performance.now() - began < 305000)
                await new Promise((resolve) => setTimeout(resolve, 5000));
              elapsedMs = Math.floor(performance.now() - began);
              await planProvider(state, fixture.email, 'success');
            },
          },
          {
            flow: [
              see(
                label('A tentativa expirou. Toque em Continuar com Google para começar de novo.'),
                'challenge-expired',
              ),
              { assertNotVisible: proof },
              tap(google),
              see(proof, 'proof-after-explicit-restart'),
              scrollTo(cancel),
              tap(cancel),
              see(id('login-email')),
              { assertNotVisible: proof },
            ],
          },
        ],
        readback() {
          return { clock: { mode: 'provider-fixture', elapsedMs } };
        },
      };
    },
  },
  'A08-reopen': {
    assertions: [
      'preview-before-process-death',
      'incomplete-link-after-restart',
      'same-mail-link-reopened',
    ],
    checks: ['mail'],
    restartStages: [2],
    verifyReadback({ mail }, flow) {
      const links = flow.filter((step) =>
        step.openLink?.link.startsWith('lotero://invitation#token='),
      );
      assert.equal(links.length, 2);
      assert.equal(links[0].openLink.link, links[1].openLink.link);
      assert.equal(mail.status, 200);
    },
    async prepare(state) {
      const invite = await issueAccountInvitation(state, 'process-reopen');
      const back = label('^Voltar$');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(invite.mail),
              see(label(inviteCopy), 'preview-before-process-death'),
            ],
          },
          {
            restart: true,
            flow: [
              see(id('login-email')),
              { openLink: { link: 'lotero://invitation' } },
              see(
                label('Abra novamente o link recebido por e-mail.'),
                'incomplete-link-after-restart',
              ),
              scrollTo(back),
              tap(back),
              see(id('login-email')),
              open(invite.mail),
              see(label(inviteCopy), 'same-mail-link-reopened'),
              scrollTo(back),
              tap(back),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const preview = await client(state.apiUrl)('POST', '/invitation/preview', {
            token: invite.mail.token,
          });
          assert.equal(preview.status, 200);
          return {
            mail: {
              messageId: invite.mail.id,
              invitationId: invite.invitation,
              status: preview.status,
            },
          };
        },
      };
    },
  },
  // Leaving an invitation by the native back (the iOS edge swipe, Android's back button) ends the
  // link, and with it what the app kept to complete that invitation: the route opened again without
  // a code asks for the e-mail link, and the invitation itself stays unused on the server.
  'A08-native-back': {
    assertions: ['preview-shown', 'left-by-native-back', 'link-ended-by-native-back'],
    checks: ['mail'],
    verifyReadback({ mail }, flow) {
      assert.ok(flow.some((step) => step.swipe || step.back));
      assert.equal(mail.status, 200);
    },
    async prepare(state, platform) {
      const invite = await issueAccountInvitation(state, 'native-back');
      const back = label('^Voltar$');
      const nativeBack =
        platform === 'ios'
          ? { swipe: { start: '1%, 50%', end: '80%, 50%', duration: 400 } }
          : { back: {} };
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(invite.mail),
              see(label(inviteCopy), 'preview-shown'),
              nativeBack,
              see(id('login-email'), 'left-by-native-back'),
              { openLink: { link: 'lotero://invitation' } },
              see(label('Abra novamente o link recebido por e-mail.'), 'link-ended-by-native-back'),
              scrollTo(back),
              tap(back),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const preview = await client(state.apiUrl)('POST', '/invitation/preview', {
            token: invite.mail.token,
          });
          return {
            mail: {
              messageId: invite.mail.id,
              invitationId: invite.invitation,
              status: preview.status,
            },
          };
        },
      };
    },
  },
  'A08-cold-warm': {
    assertions: [
      'cold-reset-opened',
      'reset-abandoned',
      'next-invitation-opened',
      'competing-reset-held',
    ],
    checks: ['pending-invitation', 'transient-storage'],
    verifyReadback({ 'pending-invitation': invitation, 'transient-storage': storage }, flow) {
      const stop = flow.findIndex((step) => step.stopApp);
      assert.ok(stop >= 0);
      assert.match(flow[stop + 1].openLink.link, /^lotero:\/\/reset-password#token=/);
      assert.equal(invitation.status, 200);
      assert.equal(invitation.memberships, 0);
      assert.equal(storage.capabilitiesSampled, 2);
      assert.equal(storage.capabilityMatches, 0);
    },
    async prepare(state, platform) {
      const reset = await registerFixture(state, 'cold-reset', 'Recuperação M11');
      const invite = await issueAccountInvitation(state, 'warm-after-reset');
      const request = client(state.apiUrl);
      assert.equal(
        (await request('POST', '/user/forgot-password', { email: reset.email })).status,
        202,
      );
      const captured = await waitForAccountMail(state, reset.email, 'reset-password');
      const port = new URL(process.env.LOTO_METRO_URL ?? 'http://127.0.0.1:8097').port;
      assert.match(port, /^\d{4,5}$/);
      // Use the Android launcher's own Connect button. Sending a second OS link for Metro here
      // replaces the intent that carried the reset, so it cannot prove initial-link delivery.
      const attachProject =
        platform === 'android'
          ? [
              see(label('Development Build')),
              ...input(label('http://'), `http://127.0.0.1:${port}`),
              hide,
              tap(label('^Connect$')),
            ]
          : [
              see(label(`.*(:${port}|Definir nova senha).*`)),
              tap({ text: `.*:${port}.*`, optional: true }),
            ];
      const inviteBack = label('^Voltar$');
      const keep = label('Continuar com este link');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              { stopApp: {} },
              open(captured),
              ...attachProject,
              see(id('account-new-password'), 'cold-reset-opened'),
              { openLink: { link: 'lotero://entrar' } },
              see(id('login-email'), 'reset-abandoned'),
              open(invite.mail),
              see(label(inviteCopy), 'next-invitation-opened'),
              open(captured),
              see(label('Outro link foi recebido'), 'competing-reset-held'),
              scrollTo(keep),
              tap(keep),
              see(label(inviteCopy)),
              { assertNotVisible: id('account-new-password') },
              scrollTo(inviteBack),
              tap(inviteBack),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const preview = await request('POST', '/invitation/preview', {
            token: invite.mail.token,
          });
          assert.equal(preview.status, 200);
          const admin = await accountAdmin(state);
          const roster = await admin.request('GET', '/branch/users', undefined, admin.token);
          assert.equal(roster.status, 200);
          const found = roster.body.branchUsers.filter((row) => row.email === invite.email);
          assert.equal(found.length, 0);
          return {
            'pending-invitation': {
              status: preview.status,
              memberships: found.length,
              invitationId: invite.invitation,
              messageId: invite.mail.id,
              resetMessageId: captured.id,
            },
            'transient-storage': await scanOrdinaryAccountStorage(
              platform,
              [],
              [captured.token, invite.mail.token],
            ),
          };
        },
      };
    },
  },
  'A04-change': changedPasswordJourney(false),
  'A04-lost-response': changedPasswordJourney(true),
  'A04-validation': {
    transport: true,
    assertions: ['wrong-current-password', 'different-password-confirmation'],
    checks: ['password', 'wire'],
    verifyReadback({ password, wire }) {
      assert.equal(password.loginStatus, 200);
      const writes = wire.filter(
        (row) => row.method === 'POST' && row.path === '/user/change-password',
      );
      assert.equal(writes.length, 1);
      assert.equal(writes[0].status, 401);
      assert.equal(writes[0].bodyDigest, null);
      assert.equal(writes[0].query, null);
    },
    async prepare(state, platform) {
      const actor = await registerFixture(state, 'change-validation', 'Validação M11', 'Manager');
      const enterChange = [
        scrollTo(label('Alterar senha')),
        tap(label('Alterar senha')),
        see(id('account-current-password')),
      ];
      const proxy = accountTransport(state, platform);
      const wrong = randomBytes(15).toString('base64url');
      const next = randomBytes(15).toString('base64url');
      const mismatch = randomBytes(15).toString('base64url');
      return {
        phases: [
          {
            flow: [
              ...login(actor.email, actor.password, platform),
              ...profileEntry,
              ...enterChange,
              ...changeFields(platform, wrong, next),
              see(label('A senha ou o e-mail estão incorretos'), 'wrong-current-password'),
              ...(platform === 'android' ? [hide] : []),
              scrollTo(label('^Cancelar$')),
              tap(label('^Cancelar$')),
              ...enterChange,
              ...changeFields(platform, actor.password, next, mismatch),
              see(label('As senhas precisam ser iguais.'), 'different-password-confirmation'),
              ...(platform === 'android' ? [hide] : []),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const wire = await proxy.requests();
          const writes = wire.filter(
            (row) => row.method === 'POST' && row.path === '/user/change-password',
          );
          assert.equal(writes.length, 1);
          assert.equal(writes[0].status, 401);
          const request = client(state.apiUrl);
          const access = await request('POST', '/user/login', {
            email: actor.email,
            password: actor.password,
          });
          assert.equal(access.status, 200);
          const identity = access.body.responseToken;
          assert.equal(
            (
              await request(
                'POST',
                '/user/logout',
                { refreshToken: identity.refreshToken },
                identity.token,
              )
            ).status,
            204,
          );
          return { password: { loginStatus: access.status }, wire };
        },
      };
    },
  },
  'A13-unlinked-existing': existingOperatorJourney(false),
  'A13-role-and-partial': {
    assertions: [
      'accepted-account-grant',
      'refused-account-grant',
      'manager-cannot-invite-admin',
      'manager-invitation-issued',
      'admin-invitation-issued',
    ],
    checks: ['grants', 'invited-roles'],
    verifyReadback({ grants, 'invited-roles': invites }, flow) {
      assert.deepEqual(grants.accountIds, [grants.terminalId]);
      assert.notEqual(grants.terminalId, grants.inactiveId);
      assert.equal(grants.inactive, true);
      assert.deepEqual(
        invites.map((row) => row.role),
        ['Manager', 'Admin'],
      );
      assert.ok(invites.every((row) => row.operatorId === null && row.id && row.messageId));
      for (const accountId of [grants.terminalId, grants.inactiveId]) {
        assert.ok(flow.some((step) => step.tapOn?.id === `team-grant-${accountId}`));
      }
    },
    async prepare(state, platform) {
      const manager = await registerFixture(
        state,
        'partial-grant-manager',
        'Gerente M11',
        'Manager',
      );
      const administrator = await registerFixture(
        state,
        'partial-grant-admin',
        'Administrador M11',
        'Admin',
      );
      const operatorName = 'Operador ' + randomBytes(4).toString('hex');
      const operatorId = await newOperator(state, operatorName);
      const reader = await accountAdmin(state);
      const created = await reader.request(
        'POST',
        '/account/bank',
        { name: 'Conta temporária M11 ' + randomBytes(4).toString('hex') },
        reader.token,
      );
      assert.equal(created.status, 201);
      const inactiveId = created.body.id;
      const list = await reader.request('GET', '/account', undefined, reader.token);
      assert.equal(list.status, 200);
      const terminal = list.body.accounts.find(
        (row) => row.name === 'Caixa shell E2E' && row.type === 'Terminal',
      );
      assert.ok(terminal);
      const terminalGrant = id(`team-grant-${terminal.id}`);
      const staleGrant = id(`team-grant-${inactiveId}`);
      const role = label('Função, Membro.*');
      const adminRole = label('^Administrador$');
      const emailField = id('team-invite-email');
      const subject = () => `m11-role-invite-${randomBytes(6).toString('hex')}@example.invalid`;
      const managerEmail = subject();
      const adminEmail = subject();
      const chooseRole = (option) => [scrollTo(role), tap(role), scrollTo(option), tap(option)];
      const invite = (email, assertion) => [
        scrollTo(emailField),
        ...input(emailField, email),
        platform === 'ios' ? { pressKey: 'Enter' } : hide,
        scrollTo(label('Enviar convite')),
        tap(label('Enviar convite')),
        see(label('Vincular login depois'), assertion),
        scrollTo(label('^Concluir$')),
        tap(label('^Concluir$')),
        teamListReady,
        ...signOut,
        see(id('login-email')),
      ];
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              employeeEntry(operatorId),
              scrollTo(terminalGrant),
              tap(terminalGrant),
              see(label('^Atribuída$'), 'accepted-account-grant'),
              scrollTo(staleGrant),
            ],
            async after() {
              const admin = await accountAdmin(state);
              const gone = await admin.request(
                'DELETE',
                `/account/${inactiveId}`,
                undefined,
                admin.token,
              );
              assert.equal(gone.status, 200);
            },
          },
          {
            flow: [
              tap(staleGrant),
              scrollTo(label('Atribuição por conferir')),
              see(label('Atribuição por conferir'), 'refused-account-grant'),
              scrollTo(label('Continuar para acesso')),
              tap(label('Continuar para acesso')),
              scrollTo(role),
              tap(role),
              see(label('^Gerente$')),
              { assertNotVisible: { ...adminRole, label: 'manager-cannot-invite-admin' } },
              tap(label('^Gerente$')),
              ...invite(managerEmail, 'manager-invitation-issued'),
            ],
          },
          {
            flow: [
              ...login(administrator.email, administrator.password, platform),
              see(id('navigation-menu')),
              employeeEntry(operatorId),
              scrollTo(label('Continuar para acesso')),
              tap(label('Continuar para acesso')),
              ...chooseRole(adminRole),
              ...invite(adminEmail, 'admin-invitation-issued'),
            ],
          },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const [stored, accounts, invitations] = await Promise.all([
            admin.request('GET', `/operator/${operatorId}/accounts`, undefined, admin.token),
            admin.request('GET', '/account', undefined, admin.token),
            admin.request('GET', '/invitation?Status=Pending&PageSize=100', undefined, admin.token),
          ]);
          assert.equal(stored.status, 200);
          assert.equal(accounts.status, 200);
          assert.equal(invitations.status, 200);
          const accountIds = stored.body.operatorAccounts.map((row) => row.accountId);
          assert.deepEqual(accountIds, [terminal.id]);
          const inactive = !accounts.body.accounts.some((row) => row.id === inactiveId);
          assert.equal(inactive, true);
          const invites = await Promise.all(
            [managerEmail, adminEmail].map(async (email) => {
              const matches = invitations.body.items.filter((row) => row.email === email);
              assert.equal(matches.length, 1);
              const [row] = matches;
              const mail = await waitForAccountMail(state, email, 'invitation');
              return {
                id: row.id,
                messageId: mail.id,
                role: row.role,
                operatorId: row.operatorId ?? null,
              };
            }),
          );
          return {
            grants: { operatorId, terminalId: terminal.id, inactiveId, accountIds, inactive },
            'invited-roles': invites,
          };
        },
      };
    },
  },
  'A13-reentry': existingOperatorJourney(true),
  'A13-guided-self-link': {
    transport: true,
    assertions: ['self-link-confirmed', 'self-link-outcome-unknown', 'self-link-reconciled'],
    checks: ['links', 'wire'],
    verifyReadback({ links, wire }) {
      assert.equal(links.length, 2);
      assert.notEqual(links[0].operatorId, links[1].operatorId);
      for (const [index, linked] of links.entries()) {
        assert.equal(linked.userId, linked.expectedUserId);
        const writes = wire.filter(
          (row) => row.method === 'PUT' && row.path === `/operator/${linked.operatorId}`,
        );
        assert.equal(writes.length, 1);
        assert.equal(writes[0].status, 200);
        assert.equal(writes[0].fault, index === 1 ? 'lose' : null);
        assert.equal(!!writes[0].answeredAt, index === 0);
      }
    },
    async prepare(state, platform) {
      const proxy = accountTransport(state, platform);
      const nameFor = () => 'Operador ' + randomBytes(4).toString('hex');
      const fixtures = [];
      for (const lost of [false, true]) {
        const actor = await registerFixture(state, 'guided-self-link', 'Gerente M11', 'Manager');
        const name = nameFor();
        fixtures.push({ actor, name, operatorId: await newOperator(state, name), lost });
      }
      const receipt = label('Seu vínculo de operador nesta filial foi atualizado no servidor.');
      const memberPicker = label('Membro ativo para vincular, Escolha.*');
      return {
        phases: fixtures.flatMap(({ actor, name, operatorId, lost }) => {
          const member = label(`Gerente M11 · ${actor.email.replaceAll('.', '\\.')}`);
          return [
            {
              flow: [
                ...login(actor.email, actor.password, platform),
                see(id('navigation-menu')),
                employeeEntry(),
                ...employeeFormReady,
                ...namedAction('Operador existente sem login'),
                ...chooseOperator(name),
                see(chosenOperator(name)),
                reveal(label('Continuar para acesso'), platform),
                tap(label('Continuar para acesso')),
                reveal(memberPicker, platform),
                tap(memberPicker),
                scrollTo(member),
                tap(member),
              ],
              async after() {
                if (lost) await proxy.arm('lose', 'PUT', `^/operator/${operatorId}$`);
              },
            },
            {
              flow: [
                ...namedAction('Vincular membro'),
                ...(lost
                  ? [
                      see(label('Resultado não confirmado'), 'self-link-outcome-unknown'),
                      ...namedAction('Reler dados para conferir'),
                    ]
                  : []),
                see(receipt, lost ? 'self-link-reconciled' : 'self-link-confirmed'),
                scrollTo(label('Login vinculado')),
                see(label('Login vinculado')),
                { assertNotVisible: id('team-operator-name') },
                ...namedAction('^Concluir$'),
                teamListReady,
                ...signOut,
                see(id('login-email')),
              ],
            },
          ];
        }),
        async readback() {
          const admin = await accountAdmin(state);
          const links = [];
          for (const { operatorId, actor } of fixtures) {
            const linked = await admin.request(
              'GET',
              `/operator/${operatorId}`,
              undefined,
              admin.token,
            );
            assert.equal(linked.status, 200);
            links.push({ operatorId, userId: linked.body.userId, expectedUserId: actor.userId });
          }
          const wire = await proxy.requests();
          await proxy.disarm();
          return { links, wire };
        },
      };
    },
  },
  'A20-password-fault': changedPasswordJourney(true),
  'A20-profile-fault': {
    transport: true,
    assertions: ['profile-outcome-unknown', 'profile-confirmed-after-read'],
    checks: ['profile', 'wire'],
    verifyReadback({ profile, wire }, flow) {
      lostSecurityWrite(wire, 'PUT', '/user/profile', 200, '/user/profile');
      assert.ok(flow.some((step) => step.inputText === profile.name));
      assert.match(profile.userId, /^[a-f0-9-]{36}$/i);
    },
    async prepare(state, platform) {
      const actor = await registerFixture(state, 'profile-loss', 'X', 'Manager');
      const name = 'Nome ' + randomBytes(4).toString('hex');
      const saved = id('profile-save');
      const read = label('Conferir nome no servidor');
      const proxy = accountTransport(state, platform);
      await proxy.arm('lose', 'PUT', '^/user/profile$');
      return {
        phases: [
          {
            flow: [
              ...login(actor.email, actor.password, platform),
              ...profileEntry,
              scrollTo(id('profile-name')),
              tap(id('profile-name')),
              { eraseText: 20 },
              { inputText: name },
              platform === 'ios' ? tap(id('^Return:?$')) : hide,
              scrollTo(saved),
              tap(saved),
              see(label('Resultado não confirmado'), 'profile-outcome-unknown'),
              scrollTo(read),
              tap(read),
              see(label('Nome atualizado'), 'profile-confirmed-after-read'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const roster = await admin.request('GET', '/branch/users', undefined, admin.token);
          assert.equal(roster.status, 200);
          const stored = roster.body.branchUsers.find(
            (row) => row.active && row.userId === actor.userId,
          );
          assert.equal(stored?.name, name);
          const wire = await proxy.requests();
          lostSecurityWrite(wire, 'PUT', '/user/profile', 200, '/user/profile');
          await proxy.disarm();
          return { wire, profile: { userId: actor.userId, name } };
        },
      };
    },
  },
  'A20-invite-fault': {
    transport: true,
    assertions: ['registration-outcome-unknown', 'invited-account-signed-in'],
    checks: ['membership', 'wire'],
    verifyReadback({ membership, wire }) {
      lostSecurityWrite(wire, 'POST', '/invitation/register', 201, '/user/login');
      assert.equal(membership.role, 'Member');
      assert.match(membership.operatorId, /^[a-f0-9-]{36}$/i);
    },
    async prepare(state, platform) {
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const operatorId = await newOperator(state, name);
      const fixture = await issueAccountInvitation(
        state,
        'registration-loss',
        'Member',
        operatorId,
      );
      const proxy = accountTransport(state, platform);
      await proxy.arm('lose', 'POST', '^/invitation/register$');
      const enter = label('Verifique se você já tem acesso');
      const method = label('Criar conta com senha');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(fixture.mail),
              see(label(inviteCopy)),
              scrollTo(method),
              tap(method),
              ...input(id('invitation-name'), 'Pessoa M11'),
              platform === 'ios' ? tap(id('Return')) : hide,
              ...setPassword(platform, fixture.password),
              see(label('Resultado não confirmado'), 'registration-outcome-unknown'),
              scrollTo(enter),
              tap(enter),
              // v70: without a session the person signs in on the invitation, which then checks the
              // invited branch by its id and opens exactly it.
              see(id('invitation-sign-in-to-check')),
              scrollTo(id('invitation-login-email')),
              ...input(id('invitation-login-email'), fixture.email),
              // Each field is committed before the next (as N03 does): on iOS a tap straight into the
              // next field left the e-mail cut short and the password empty.
              platform === 'ios' ? tap(id('Return')) : hide,
              ...input(id('invitation-login-password'), fixture.password),
              platform === 'ios' ? tap(id('Return')) : hide,
              scrollTo(id('invitation-login-submit')),
              tap(id('invitation-login-submit')),
              see(id('invitation-joined')),
              scrollTo(id('invitation-open-branch')),
              tap(id('invitation-open-branch')),
              see(id('navigation-menu'), 'invited-account-signed-in'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const [roster, operator] = await Promise.all([
            reader.request('GET', '/branch/users', undefined, reader.token),
            reader.request('GET', '/operator/' + operatorId, undefined, reader.token),
          ]);
          assert.equal(roster.status, 200);
          assert.equal(operator.status, 200);
          const matching = roster.body.branchUsers.filter(
            (row) => row.active && row.email === fixture.email,
          );
          assert.equal(matching.length, 1);
          assert.equal(matching[0].role, 'Member');
          assert.equal(matching[0].userId, operator.body.userId);
          const wire = await proxy.requests();
          lostSecurityWrite(wire, 'POST', '/invitation/register', 201, '/user/login');
          await proxy.disarm();
          return { wire, membership: { id: matching[0].id, operatorId, role: matching[0].role } };
        },
      };
    },
  },
  'A20-team-fault': {
    transport: true,
    assertions: ['create-outcome-unknown', 'explicit-read-failed', 'exact-operator-selected'],
    checks: ['wire', 'operator'],
    verifyReadback: verifyTeamFault,
    async prepare(state, platform) {
      const manager = await registerFixture(state, 'team-loss-manager', 'Gerente M11', 'Manager');
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const proxy = accountTransport(state, platform);
      await proxy.arm('lose', 'POST', '^/operator$');
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              employeeEntry(),
              ...employeeFormReady,
              ...input(id('team-operator-name'), name),
              platform === 'ios' ? tap(id('Return')) : hide,
              scrollTo(id('team-create-operator')),
              tap(id('team-create-operator')),
              see(label('Resultado não confirmado'), 'create-outcome-unknown'),
            ],
            after: () => proxy.arm('fail-read', 'GET', '^/operator$'),
          },
          {
            flow: [
              scrollTo(label('Reler dados para conferir')),
              tap(label('Reler dados para conferir')),
              see(label('Não foi possível verificar o resultado'), 'explicit-read-failed'),
            ],
          },
          {
            flow: [
              tap(label('Conferir novamente')),
              see(
                label(
                  'Resultado não confirmado: 1 operador com este nome apareceu depois do envio\\.',
                ),
              ),
              ...chooseOperator(name),
              see(chosenOperator(name), 'exact-operator-selected'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const result = await reader.request('GET', '/operator', undefined, reader.token);
          assert.equal(result.status, 200);
          const matches = result.body.operators.filter((row) => row.name === name);
          assert.equal(matches.length, 1);
          const readback = {
            wire: await proxy.requests(),
            operator: { id: matches[0].id, name, count: matches.length },
          };
          verifyTeamFault(readback);
          await proxy.disarm();
          return readback;
        },
      };
    },
  },
  'A20-create-not-delivered': {
    transport: true,
    assertions: ['create-not-confirmed', 'no-created-record', 'explicit-create-succeeded'],
    checks: ['operator', 'wire'],
    verifyReadback({ operator, wire }) {
      assert.equal(operator.afterReread, 0);
      assert.equal(operator.afterRetry, 1);
      const writes = wire.filter((entry) => entry.method === 'POST' && entry.path === '/operator');
      assert.equal(writes.length, 2);
      assert.equal(writes[0].fault, 'drop-before');
      assert.equal(writes[0].forwarded, false);
      assert.equal(writes[0].answeredAt, undefined);
      assert.equal(writes[1].status, 201);
      assert.equal(writes[0].bodyDigest, writes[1].bodyDigest);
    },
    async prepare(state, platform) {
      const manager = await registerFixture(state, 'team-not-delivered', 'Gerente M11', 'Manager');
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const proxy = accountTransport(state, platform);
      const showCreate = id('team-create-operator');
      let afterReread;
      const count = async () => {
        const reader = await accountAdmin(state);
        const result = await reader.request('GET', '/operator', undefined, reader.token);
        assert.equal(result.status, 200);
        return result.body.operators.filter((row) => row.name === name).length;
      };
      await proxy.arm('drop-before', 'POST', '^/operator$');
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              employeeEntry(),
              ...employeeFormReady,
              ...input(id('team-operator-name'), name),
              platform === 'ios' ? tap(id('Return')) : hide,
              reveal(showCreate, platform),
              tap(showCreate),
              see(label('Resultado não confirmado'), 'create-not-confirmed'),
              ...namedAction('Reler dados para conferir'),
              see(
                label('A releitura não mostra operador novo com este nome\\.'),
                'no-created-record',
              ),
            ],
            async after() {
              afterReread = await count();
              assert.equal(afterReread, 0);
            },
          },
          {
            flow: [
              ...namedAction('Preparar nova tentativa'),
              reveal(showCreate, platform),
              tap(showCreate),
              see(label(`Operador criado: ${name}`), 'explicit-create-succeeded'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const wire = await proxy.requests();
          await proxy.disarm();
          return { operator: { afterReread, afterRetry: await count() }, wire };
        },
      };
    },
  },
  'A01-profile-identity': {
    assertions: ['no-branch', 'platform-marker', 'password-state', 'returned-to-identity-opener'],
    checks: ['identity-only-profile'],
    async prepare(state, platform) {
      const user = state.users.operator;
      const request = client(state.apiUrl);
      const session = await request('POST', '/user/login', user);
      assert.equal(session.status, 200);
      const identity = session.body.responseToken.token;
      const profile = await request('GET', '/user/profile', undefined, identity);
      const branches = await request('GET', '/branch/my-branches', undefined, identity);
      assert.equal(profile.status, 200);
      assert.equal(branches.status, 200);
      assert.equal(profile.body.userId, session.body.userId);
      assert.ok(profile.body.hasPassword && profile.body.isPlatformOperator);
      assert.deepEqual(branches.body.branches, []);
      const logout = await request(
        'POST',
        '/user/logout',
        { refreshToken: session.body.responseToken.refreshToken },
        identity,
      );
      assert.equal(logout.status, 204);
      const noBranch = label('Você ainda não tem acesso a uma lotérica.');
      const back = label('^Voltar$');
      return {
        phases: [
          {
            flow: [
              ...login(user.email, user.password, platform),
              see(noBranch, 'no-branch'),
              tap(id('session-menu')),
              tap(label('Minha conta')),
              see(id('profile-name')),
              see(label('Operador da plataforma'), 'platform-marker'),
              see(label('(Forma de entrada: )?Senha definida'), 'password-state'),
              scrollTo(back),
              tap(back),
              see(noBranch, 'returned-to-identity-opener'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        readback: () => ({
          'identity-only-profile': {
            userId: profile.body.userId,
            hasPassword: profile.body.hasPassword,
            isPlatformOperator: profile.body.isPlatformOperator,
            branches: branches.body.branches.length,
          },
        }),
      };
    },
  },
  'A01-profile-branch': {
    assertions: ['account-profile', 'name-confirmed', 'returned-to-opener', 'new-name-in-menu'],
    checks: ['persisted-profile'],
    async prepare(state, platform) {
      const manager = await registerFixture(
        state,
        'profile-manager',
        'Gerente M11 inicial',
        'Manager',
      );
      const name = 'Gerente perfil ' + randomBytes(3).toString('hex');
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('owner-checklist')),
              tap(id('session-menu')),
              tap(label('Minha conta')),
              see(id('profile-name'), 'account-profile'),
              see(label('(Forma de entrada: )?Senha definida')),
              tap(id('profile-name')),
              { eraseText: 100 },
              { inputText: name },
              platform === 'ios' ? tap(id('Return')) : hide,
              tap(id('profile-save')),
              see(label('Nome atualizado'), 'name-confirmed'),
              {
                scrollUntilVisible: {
                  element: label('Dados da conta'),
                  direction: 'UP',
                  timeout: 23000,
                },
              },
              tap(label('Voltar para tela anterior')),
              see(id('owner-checklist'), 'returned-to-opener'),
              tap(id('session-menu')),
              see(label(name), 'new-name-in-menu'),
              { scrollUntilVisible: { element: id('logout'), direction: 'DOWN', timeout: 20000 } },
              tap(id('logout')),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const memberships = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(memberships.status, 200);
          const member = memberships.body.branchUsers.find(
            (item) => item.userId === manager.userId,
          );
          assert.ok(member?.active && member.role === 'Manager');
          assert.equal(member.name, name);
          return { 'persisted-profile': { userId: member.userId, role: member.role, name } };
        },
      };
    },
  },
  'A02-known': {
    assertions: ['generic-confirmation', 'generic-copy'],
    checks: ['mail-captured'],
    async prepare(state) {
      const fixture = await registerFixture(state, 'recovery', 'Recuperação M11');
      return {
        phases: [{ flow: requestRecovery(fixture.email) }],
        async readback() {
          const mail = await waitForAccountMail(state, fixture.email, 'reset-password');
          return { 'mail-captured': { messageId: mail.id, purpose: mail.purpose } };
        },
      };
    },
  },
  'A02-unknown': {
    assertions: ['generic-confirmation', 'generic-copy'],
    checks: ['no-mail'],
    async prepare(state) {
      const email = `m11-unknown-${randomBytes(6).toString('hex')}@example.invalid`;
      return {
        phases: [{ flow: requestRecovery(email) }],
        async readback() {
          const response = await fetch(
            state.mailUrl + '/api/v1/search?query=' + encodeURIComponent(`to:"${email}"`),
          );
          assert.equal(response.status, 200);
          const messageCount = (await response.json()).messages?.length ?? 0;
          assert.equal(messageCount, 0);
          return { 'no-mail': { status: response.status, messageCount } };
        },
      };
    },
  },
  'A03-reset': {
    assertions: ['reset-form', 'reset-confirmed', 'new-password-login'],
    checks: ['old-refresh-rejected'],
    async prepare(state, platform) {
      const fixture = await registerFixture(state, 'reset', 'Senha redefinida M11');
      const request = client(state.apiUrl);
      const signed = await request('POST', '/user/login', {
        email: fixture.email,
        password: fixture.password,
      });
      assert.equal(signed.status, 200);
      assert.equal(
        (await request('POST', '/user/forgot-password', { email: fixture.email })).status,
        202,
      );
      const mail = await waitForAccountMail(state, fixture.email, 'reset-password');
      const next = randomBytes(14).toString('base64url');
      let oldRefresh;
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(mail),
              see(id('account-new-password'), 'reset-form'),
              ...setPassword(platform, next),
              see(label('Senha definida. Entre com a nova senha.'), 'reset-confirmed'),
            ],
            async after() {
              const response = await request('POST', '/user/renew-token', {
                value: signed.body.responseToken.refreshToken,
              });
              assert.equal(response.status, 401);
              oldRefresh = { status: response.status, messageId: mail.id };
            },
          },
          {
            flow: [
              ...login(fixture.email, next, platform),
              see(id('navigation-menu'), 'new-password-login'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        readback() {
          return { 'old-refresh-rejected': oldRefresh };
        },
      };
    },
  },
  'A03-invalid-and-expired': {
    assertions: ['reset-missing', 'reset-duplicate-refused', 'expired-reset-refused'],
    checks: ['expired-reset', 'unchanged-password'],
    verifyReadback({ 'expired-reset': expired, 'unchanged-password': unchanged }) {
      verifyExpired(expired);
      assert.equal(unchanged.original, 200);
      assert.equal(unchanged.candidate, 401);
    },
    async prepare(state, platform) {
      assert.equal(state.accountExpiryProof, true);
      const actor = await registerFixture(state, 'expiry-reset', 'Recuperação vencida M11');
      const request = client(state.apiUrl);
      const result = await request('POST', '/user/forgot-password', { email: actor.email });
      assert.equal(result.status, 202);
      const captured = await waitForAccountMail(state, actor.email, 'reset-password');
      const expiry = await waitForCapabilityExpiry(state, captured.received);
      const next = randomBytes(15).toString('base64url');
      const back = label('Voltar para entrar');
      const leave = [scrollTo(back), tap(back), see(id('login-email'))];
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              { openLink: { link: 'lotero://reset-password' } },
              see(label('Abra novamente o link recebido por e-mail.'), 'reset-missing'),
              { assertNotVisible: id('account-new-password') },
              ...leave,
              {
                openLink: {
                  link: `lotero://reset-password#token=${captured.token}&token=${captured.token}`,
                },
              },
              see(label('Este link não pode ser usado.'), 'reset-duplicate-refused'),
              { assertNotVisible: id('account-new-password') },
              ...leave,
              open(captured),
              see(id('account-new-password')),
              ...setPassword(platform, next),
              see(invalidCapability, 'expired-reset-refused'),
              ...leave,
            ],
          },
        ],
        async readback() {
          const expired = await request('POST', '/user/reset-password', {
            token: captured.token,
            newPassword: next,
          });
          assert.equal(expired.status, 409);
          const original = await request('POST', '/user/login', {
            email: actor.email,
            password: actor.password,
          });
          const candidate = await request('POST', '/user/login', {
            email: actor.email,
            password: next,
          });
          assert.equal(original.status, 200);
          assert.equal(candidate.status, 401);
          return {
            'expired-reset': { ...expiry, status: expired.status, messageId: captured.id },
            'unchanged-password': { original: original.status, candidate: candidate.status },
          };
        },
      };
    },
  },
  'A03-used-and-wrong-purpose': {
    assertions: ['used-reset-rejected', 'invitation-rejected-as-reset'],
    checks: ['purpose-isolated'],
    async prepare(state, platform) {
      const user = await registerFixture(state, 'used-reset', 'Pessoa com link já usado');
      const invitation = await issueAccountInvitation(state, 'wrong-reset-purpose');
      const request = client(state.apiUrl);
      assert.equal(
        (await request('POST', '/user/forgot-password', { email: user.email })).status,
        202,
      );
      const reset = await waitForAccountMail(state, user.email, 'reset-password');
      const used = await request('POST', '/user/reset-password', {
        token: reset.token,
        newPassword: randomBytes(15).toString('base64url'),
      });
      assert.equal(used.status, 204);
      const rejected = (mail, assertion) => [
        see(id('login-email')),
        open(mail),
        see(id('account-new-password')),
        ...setPassword(platform, randomBytes(15).toString('base64url')),
        see(label('O código é inválido, expirou ou já foi utilizado.'), assertion),
        see(label('Peça um novo link.')),
        tap(label('Pedir novo link')),
        tap(label('Voltar para entrar')),
        see(id('login-email')),
      ];
      return {
        phases: [
          {
            flow: [
              ...rejected(reset, 'used-reset-rejected'),
              ...rejected(
                { ...invitation.mail, purpose: 'reset-password' },
                'invitation-rejected-as-reset',
              ),
            ],
          },
        ],
        async readback() {
          const preview = await request('POST', '/invitation/preview', {
            token: invitation.mail.token,
          });
          assert.equal(preview.status, 200);
          return {
            'purpose-isolated': {
              resetMessageId: reset.id,
              originalReset: used.status,
              invitationMessageId: invitation.mail.id,
              invitationPreview: preview.status,
            },
          };
        },
      };
    },
  },
  'A05-register': {
    assertions: ['real-preview', 'native-first-entry', 'cashier-proposal', 'self-custodian'],
    checks: ['membership-active', 'operator-link', 'cashier-proposal'],
    async prepare(state, platform) {
      const { operatorId, terminal } = await createCashier(state, 'Operador primeiro acesso M11');
      const fixture = await issueAccountInvitation(state, 'first-access', 'Member', operatorId);
      const name = 'Primeiro acesso M11';
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(fixture.mail),
              see(label('Operador associado: Operador primeiro acesso M11'), 'real-preview'),
              tap(label('Criar conta com senha')),
              ...input(id('invitation-name'), name),
              platform === 'ios' ? tap(id('Return')) : hide,
              ...setPassword(platform, fixture.password),
              see(id('navigation-menu'), 'native-first-entry'),
              { openLink: { link: `lotero://fechamentos/abrir?accountId=${terminal.id}` } },
              see(id('open-start'), 'cashier-proposal'),
              see(label('Responsável pelo turno: Operador primeiro acesso M11'), 'self-custodian'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const memberships = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(memberships.status, 200);
          const member = memberships.body.branchUsers.find((item) => item.email === fixture.email);
          assert.ok(member?.active && member.role === 'Member');
          const operator = await reader.request(
            'GET',
            `/operator/${operatorId}`,
            undefined,
            reader.token,
          );
          assert.equal(operator.status, 200);
          assert.equal(operator.body.userId, member.userId);
          const proposal = await reader.request(
            'GET',
            `/session/opening-proposal?accountId=${terminal.id}`,
            undefined,
            reader.token,
          );
          assert.equal(proposal.status, 200);
          assert.equal(proposal.body.accountId, terminal.id);
          return {
            'membership-active': {
              memberId: member.id,
              role: member.role,
              active: member.active,
              messageId: fixture.mail.id,
            },
            'operator-link': {
              operatorId,
              userId: member.userId,
              branchId: operator.body.branchId,
            },
            'cashier-proposal': { status: proposal.status, accountId: proposal.body.accountId },
          };
        },
      };
    },
  },
  'A06-existing': existingInvitationJourney('existing'),
  'A06-mismatch': existingInvitationJourney('mismatch'),
  'A06-branch-change': existingInvitationJourney('branch-change'),
  'A07-unusable': {
    assertions: ['malformed-invite-refused', 'expired-invite-refused', 'active-member-refused'],
    checks: ['expired-invite', 'single-active-membership'],
    verifyReadback({ 'expired-invite': expired, 'single-active-membership': active }) {
      verifyExpired(expired);
      assert.equal(expired.serverStatus, 'Expired');
      assert.equal(active.memberships, 1);
      assert.equal(active.acceptedInvitations, 1);
      assert.equal(active.pendingInvitations, 0);
    },
    async prepare(state, platform) {
      assert.equal(state.accountExpiryProof, true);
      const expired = await issueAccountInvitation(state, 'expires');
      const member = await registerFixture(state, 'invited-active', 'Pessoa já vinculada');
      const actor = await registerFixture(state, 'invite-active-manager', 'Gerente M11', 'Manager');
      const request = client(state.apiUrl);
      const initial = await request('POST', '/invitation/preview', { token: expired.mail.token });
      assert.equal(initial.status, 200);
      const deadline = Date.parse(initial.body.expiresAt);
      const expiry = await waitForCapabilityExpiry(
        state,
        new Date(deadline - 60_000).toISOString(),
      );
      const back = label('^Voltar$');
      const closeMalformed = [scrollTo(back), tap(back), see(id('login-email'))];
      const inviteButton = id('invitation-new');
      const send = id('invitation-send');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              { openLink: { link: 'lotero://invitation#token=invalid' } },
              see(label('Este link não pode ser usado.'), 'malformed-invite-refused'),
              ...closeMalformed,
              open(expired.mail),
              see(invalidCapability, 'expired-invite-refused'),
              tap(label('Verificar se você já tem acesso')),
              ...login(actor.email, actor.password, platform),
              see(id('navigation-menu')),
              { openLink: { link: 'lotero://gestao/membros' } },
              see(inviteButton),
              tap(inviteButton),
              ...input(id('invitation-email'), member.email),
              platform === 'ios' ? { pressKey: 'Enter' } : hide,
              scrollTo(id('invitation-role-Member')),
              tap(id('invitation-role-Member')),
              tap(send),
              see(
                label('Esta pessoa já possui vínculo ativo com a lotérica.'),
                'active-member-refused',
              ),
              tap(label('^Cancelar$')),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const [preview, invitations, roster] = await Promise.all([
            request('POST', '/invitation/preview', { token: expired.mail.token }),
            admin.request('GET', '/invitation?PageSize=100', undefined, admin.token),
            admin.request('GET', '/branch/users', undefined, admin.token),
          ]);
          assert.equal(preview.status, 409);
          assert.equal(invitations.status, 200);
          assert.equal(roster.status, 200);
          const expiredRow = invitations.body.items.find((row) => row.id === expired.invitation);
          assert.equal(expiredRow?.status, 'Expired');
          assert.equal(Date.parse(expiredRow.expiresAt), expiry.expiresAt);
          const memberRows = roster.body.branchUsers.filter((row) => row.userId === member.userId);
          const invites = invitations.body.items.filter((row) => row.email === member.email);
          assert.equal(memberRows.length, 1);
          assert.equal(memberRows[0].active, true);
          assert.equal(invites.length, 1);
          assert.equal(invites[0].status, 'Accepted');
          return {
            'expired-invite': {
              ...expiry,
              status: preview.status,
              serverStatus: expiredRow.status,
              id: expiredRow.id,
              messageId: expired.mail.id,
            },
            'single-active-membership': {
              id: memberRows[0].id,
              memberships: memberRows.length,
              acceptedInvitations: invites.filter((item) => item.status === 'Accepted').length,
              pendingInvitations: invites.filter((item) => item.status === 'Pending').length,
            },
          };
        },
      };
    },
  },
  'A07-lost-writes': {
    transport: true,
    assertions: [
      'registration-outcome-unknown',
      'invited-account-signed-in',
      'acceptance-outcome-unknown',
      'accepted-branch-verified',
    ],
    checks: ['registered-member', 'accepted-member', 'wire'],
    verifyReadback({ 'registered-member': registered, 'accepted-member': accepted, wire }, flow) {
      lostSecurityWrite(wire, 'POST', '/invitation/register', 201, '/user/login');
      lostSecurityWrite(wire, 'POST', '/invitation/accept', 200, '/branch/my-branches');
      assert.equal(registered.role, 'Member');
      assert.equal(accepted.role, 'Member');
      assert.equal(accepted.active, true);
      assert.ok(flow.some((step) => step.tapOn?.id === 'invitation-open-branch'));
    },
    async prepare(state, platform) {
      const actor = await registerFixture(
        state,
        'acceptance-loss',
        'Pessoa com acesso anterior',
        'Member',
        state.branches.beta,
      );
      const invited = await issueAccountInvitation(
        state,
        'acceptance-loss',
        'Member',
        null,
        actor.email,
        state.branches.alfa,
      );
      const register = await journeys['A20-invite-fault'].prepare(state, platform);
      const proxy = accountTransport(state, platform);
      let registration;
      return {
        phases: [
          ...register.phases,
          {
            flow: [
              ...login(actor.email, actor.password, platform),
              see(id('navigation-menu')),
              open(invited.mail),
              see(label(inviteCopy)),
              scrollTo(id('invitation-accept')),
            ],
            async after() {
              registration = await register.readback();
              await proxy.arm('lose', 'POST', '^/invitation/accept$');
            },
          },
          {
            flow: [
              tap(id('invitation-accept')),
              see(label('Resultado não confirmado'), 'acceptance-outcome-unknown'),
              { assertNotVisible: id('invitation-accept') },
              // v70: the lost answer is settled by the preview's branch id; Abrir opens exactly it.
              scrollTo(id('invitation-check-access')),
              tap(id('invitation-check-access')),
              see(id('invitation-joined')),
              scrollTo(id('invitation-open-branch')),
              tap(id('invitation-open-branch')),
              see(id('navigation-menu'), 'accepted-branch-verified'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const admin = await accountAdmin(state, state.branches.alfa);
          const roster = await admin.request('GET', '/branch/users', undefined, admin.token);
          assert.equal(roster.status, 200);
          const matches = roster.body.branchUsers.filter((row) => row.userId === actor.userId);
          assert.equal(matches.length, 1);
          const [member] = matches;
          assert.ok(member.active && member.role === 'Member');
          const wire = await proxy.requests();
          await proxy.disarm();
          return {
            wire,
            'registered-member': registration.membership,
            'accepted-member': {
              id: member.id,
              userId: member.userId,
              role: member.role,
              active: member.active,
              branchId: state.branches.alfa,
            },
          };
        },
      };
    },
  },
  'A07-decline': {
    assertions: ['preview', 'decline-confirmation', 'decline-receipt', 'used-link-refused'],
    checks: ['declined-without-membership'],
    async prepare(state) {
      const invitation = await issueAccountInvitation(state, 'decline');
      const decline = label('^Recusar convite$');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(invitation.mail),
              see(label(inviteCopy), 'preview'),
              scrollTo(decline),
              tap(decline),
              see(label('Recusar convite\\?'), 'decline-confirmation'),
              tap(decline),
              see(label('Convite recusado.'), 'decline-receipt'),
              tap(label('Ir para entrar')),
              see(id('login-email')),
              open(invitation.mail),
              see(label('O código é inválido, expirou ou já foi utilizado.'), 'used-link-refused'),
              tap(label('Verificar se você já tem acesso')),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const invitations = await reader.request(
            'GET',
            '/invitation?Status=Declined&PageSize=100',
            undefined,
            reader.token,
          );
          assert.equal(invitations.status, 200);
          const declined = invitations.body.items.find((item) => item.id === invitation.invitation);
          assert.ok(declined?.status === 'Declined' && declined.email === invitation.email);
          const memberships = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(memberships.status, 200);
          assert.ok(!memberships.body.branchUsers.some((item) => item.email === invitation.email));
          return {
            'declined-without-membership': {
              invitationId: declined.id,
              messageId: invitation.mail.id,
              status: declined.status,
            },
          };
        },
      };
    },
  },
  'A12-guided-new': {
    assertions: [
      'new-operator',
      'terminal-primary',
      'separate-tab',
      'invite-issued',
      'first-entry',
      'allowed-opening',
    ],
    checks: ['guided-employee'],
    async prepare(state, platform) {
      const manager = await registerFixture(
        state,
        'guided-manager',
        'Gerente de admissão M11',
        'Manager',
      );
      const suffix = randomBytes(4).toString('hex');
      const operatorName = `Atendimento ${suffix}`;
      const email = `m11-guided-recipient-${suffix}@example.invalid`;
      const password = randomBytes(15).toString('base64url');
      const reader = await accountAdmin(state);
      const accounts = await reader.request('GET', '/account', undefined, reader.token);
      assert.equal(accounts.status, 200);
      const terminal = accounts.body.accounts.find(
        (item) => item.type === 'Terminal' && item.name === 'Caixa shell E2E',
      );
      assert.ok(terminal?.tabAccountId);
      const grantTerminal = id(`team-grant-${terminal.id}`);
      const grantTab = id(`team-grant-${terminal.tabAccountId}`);
      const dismissKeyboard = platform === 'ios' ? tap(id('Return')) : hide;
      let mail;
      let operatorId;
      let invitationId;

      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              employeeEntry(),
              ...employeeFormReady,
              ...input(id('team-operator-name'), operatorName),
              dismissKeyboard,
              tap(id('team-create-operator')),
              see(label(`Operador criado: ${operatorName}`), 'new-operator'),
              scrollTo(grantTerminal),
              tap(grantTerminal),
              see(label('Definir como principal')),
              tap(grantTerminal),
              see(label('Atribuída · Principal'), 'terminal-primary'),
              scrollTo(grantTab),
              tap(grantTab),
              see(label('^Atribuída$'), 'separate-tab'),
              reveal(label('Continuar para acesso'), platform),
              tap(label('Continuar para acesso')),
              see(label('Acesso ao sistema')),
              scrollTo(id('team-invite-email')),
              ...input(id('team-invite-email'), email),
              dismissKeyboard,
              tap(label('Enviar convite')),
              see(label('Vincular login depois'), 'invite-issued'),
            ],
            async after() {
              mail = await waitForAccountMail(state, email, 'invitation');
              const admin = await accountAdmin(state);
              const operators = await admin.request('GET', '/operator', undefined, admin.token);
              assert.equal(operators.status, 200);
              const matches = operators.body.operators.filter((item) => item.name === operatorName);
              assert.equal(matches.length, 1);
              assert.equal(matches[0].userId ?? null, null);
              operatorId = matches[0].id;
              const invitations = await admin.request(
                'GET',
                '/invitation?Status=Pending&PageSize=100',
                undefined,
                admin.token,
              );
              assert.equal(invitations.status, 200);
              const invites = invitations.body.items.filter((item) => item.email === email);
              assert.equal(invites.length, 1);
              assert.equal(invites[0].operatorId, operatorId);
              assert.equal(invites[0].role, 'Member');
              invitationId = invites[0].id;
            },
          },
          {
            get flow() {
              assert.ok(mail && operatorId && invitationId);
              return [
                scrollTo(label('Concluir')),
                tap(label('Concluir')),
                see(id('operator-new')),
                ...signOut,
                see(id('login-email')),
                open(mail),
                see(label(`Operador associado: ${operatorName}`)),
                tap(label('Criar conta com senha')),
                ...input(id('invitation-name'), 'Pessoa atendente M11'),
                dismissKeyboard,
                ...setPassword(platform, password),
                see(id('navigation-menu'), 'first-entry'),
                { openLink: { link: `lotero://fechamentos/abrir?accountId=${terminal.id}` } },
                see(id('open-start')),
                see(label(`Responsável pelo turno: ${operatorName}`), 'allowed-opening'),
                ...signOut,
                see(id('login-email')),
              ];
            },
          },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const operator = await admin.request(
            'GET',
            `/operator/${operatorId}`,
            undefined,
            admin.token,
          );
          const members = await admin.request('GET', '/branch/users', undefined, admin.token);
          const grants = await admin.request(
            'GET',
            `/operator/${operatorId}/accounts`,
            undefined,
            admin.token,
          );
          assert.deepEqual([operator.status, members.status, grants.status], [200, 200, 200]);
          const matches = members.body.branchUsers.filter((item) => item.email === email);
          assert.equal(matches.length, 1);
          const member = matches[0];
          assert.ok(
            member.active && member.role === 'Member' && operator.body.userId === member.userId,
          );
          const assignments = grants.body.operatorAccounts;
          assert.deepEqual(
            assignments.map((row) => row.accountId).sort(),
            [terminal.id, terminal.tabAccountId].sort(),
          );
          assert.ok(assignments.find((item) => item.accountId === terminal.id).isPrimary);
          const consumed = await admin.request('POST', '/invitation/preview', {
            token: mail.token,
          });
          assert.equal(consumed.status, 409);
          return {
            'guided-employee': {
              operatorId,
              userId: member.userId,
              memberId: member.id,
              terminalId: terminal.id,
              tabId: terminal.tabAccountId,
              invitationId,
              messageId: mail.id,
            },
          };
        },
      };
    },
  },
  'A14-offboard-all': {
    assertions: ['removed-access', 'deactivated-operator', 'old-user-denied'],
    checks: ['membership-inactive', 'operator-inactive', 'old-token-rejected'],
    async prepare(state, platform) {
      const manager = await registerFixture(state, 'offboard-manager', 'Gerente M11', 'Manager');
      const { operatorId, terminal } = await createCashier(state, 'Operador desligamento M11');
      const member = await issueAccountInvitation(state, 'offboard-member', 'Member', operatorId);
      const request = client(state.apiUrl);
      const registered = await request('POST', '/invitation/register', {
        token: member.mail.token,
        name: 'Membro a desligar M11',
        password: member.password,
      });
      assert.equal(registered.status, 201);
      const userId = registered.body.userId;
      // Taken right before the removal: an access token lasts one minute here, and one that merely
      // expired would be refused whether or not the removal revoked it.
      let prior;
      let revokedStatus;
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              { openLink: { link: `lotero://gestao/funcionarios/${operatorId}/desligar` } },
              tap(id('offboard-remove-access')),
              see(label('Remover acesso\\?')),
            ],
            async after() {
              const issuedAt = Date.now();
              const signed = await request('POST', '/user/login', {
                email: member.email,
                password: member.password,
              });
              assert.equal(signed.status, 200);
              const session = await request(
                'POST',
                '/branch/session',
                { branchId: state.branches.alfa },
                signed.body.responseToken.token,
              );
              assert.equal(session.status, 200);
              prior = { token: session.body.token, issuedAt };
              const usable = await request('GET', '/branch/current', undefined, prior.token);
              assert.equal(usable.status, 200);
            },
          },
          {
            flow: [tap(label('Confirmar')), see(label('Convites pendentes'))],
            async after() {
              const old = await request('GET', '/branch/current', undefined, prior.token);
              assert.ok(
                Date.now() - prior.issuedAt < state.tokenMinutes * 60_000 - 5_000,
                'The old token must still be within its lifetime when it is refused.',
              );
              assert.equal(old.status, 401);
              revokedStatus = old.status;
            },
          },
          {
            flow: [
              tap(label('Continuar para contas')),
              ...[terminal.id, terminal.tabAccountId].flatMap((accountId) => [
                tap(id(`offboard-grant-${accountId}`)),
                see(label('Remover conta atribuída\\?')),
                tap(label('Confirmar')),
              ]),
              tap(label('Manter contas e continuar')),
              tap(label('Desativar operador')),
              see(label('Desativar operador\\?')),
              tap(label('Confirmar')),
              see(label('Resumo')),
              see(label('Acesso à filial removido'), 'removed-access'),
              see(label('Operador desativado'), 'deactivated-operator'),
            ],
          },
          {
            flow: [
              tap(label('Concluir')),
              teamListReady,
              ...signOut,
              ...login(member.email, member.password, platform),
              see(label('Você ainda não tem acesso a uma lotérica.'), 'old-user-denied'),
              { assertNotVisible: id('navigation-menu') },
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const [members, operators, grants] = await Promise.all([
            reader.request('GET', '/branch/users', undefined, reader.token),
            reader.request('GET', '/operator', undefined, reader.token),
            reader.request('GET', `/operator/${operatorId}/accounts`, undefined, reader.token),
          ]);
          assert.equal(members.status, 200);
          assert.equal(operators.status, 200);
          assert.ok(
            !members.body.branchUsers.some((item) => item.userId === userId && item.active),
          );
          assert.ok(!operators.body.operators.some((item) => item.id === operatorId));
          assert.ok(
            grants.status === 404 ||
              (grants.status === 200 && grants.body.operatorAccounts.length === 0),
          );
          return {
            'membership-inactive': { userId, branchId: state.branches.alfa, active: false },
            'operator-inactive': { operatorId, active: false, grantStatus: grants.status },
            'old-token-rejected': { status: revokedStatus },
          };
        },
      };
    },
  },
  'A17-own-request': {
    assertions: ['member-pending', 'manager-linked', 'manager-resolved', 'member-updated'],
    checks: ['pending-request', 'resolved-request'],
    async prepare(state, platform) {
      const member = await registerFixture(state, 'link-member', 'Solicitante M11');
      const manager = await registerFixture(
        state,
        'link-manager',
        'Gerente de vínculos M11',
        'Manager',
      );
      const operatorName = 'Operador de vínculo ' + randomBytes(3).toString('hex');
      const { operatorId } = await createCashier(state, operatorName);
      async function list(status) {
        const reader = await accountAdmin(state);
        const result = await reader.request(
          'GET',
          `/operator-link-request?Status=${status}&Page=1&PageSize=100`,
          undefined,
          reader.token,
        );
        assert.equal(result.status, 200);
        return result.body.items.filter((item) => item.userId === member.userId);
      }
      let pending;
      const resolve = { flow: [] };
      return {
        phases: [
          {
            flow: [
              ...login(member.email, member.password, platform),
              see(id('navigation-menu')),
              tap(id('operator-link-request-create')),
              see(label('Solicitação pendente'), 'member-pending'),
              { assertNotVisible: id('operator-link-request-create') },
            ],
            async after() {
              const items = await list('Pending');
              assert.equal(items.length, 1);
              [pending] = items;
              assert.equal(pending.operatorId, null);
              resolve.flow = [
                ...signOut,
                ...login(manager.email, manager.password, platform),
                see(id('navigation-menu')),
                {
                  openLink: {
                    link: `lotero://gestao/operadores?section=solicitacoes&focus=${pending.id}`,
                  },
                },
                scrollTo(id(`link-request-${pending.id}`)),
                see(id(`link-request-${pending.id}`)),
                tap(label('Operador sem login, .*')),
                scrollTo(label(operatorName)),
                tap(label(operatorName)),
                tap(label('Vincular operador')),
                see(label(`Operador vinculado: ${operatorName}`), 'manager-linked'),
                tap(id('operator-link-resolve')),
                see(label('Solicitação resolvida.'), 'manager-resolved'),
              ];
            },
          },
          resolve,
          {
            flow: [
              ...signOut,
              ...login(member.email, member.password, platform),
              see(label('Solicitação resolvida')),
              see(label('Operador vinculado e com conta disponível.'), 'member-updated'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          assert.equal((await list('Pending')).length, 0);
          const resolved = await list('Resolved');
          assert.equal(resolved.length, 1);
          const [receipt] = resolved;
          assert.equal(receipt.id, pending.id);
          assert.equal(receipt.operatorId, operatorId);
          assert.equal(receipt.hasUsableAccount, true);
          return {
            'pending-request': { requestId: pending.id, userId: member.userId, count: 1 },
            'resolved-request': { requestId: receipt.id, operatorId, status: receipt.status },
          };
        },
      };
    },
  },
  'A17-stale-authority': {
    transport: true,
    assertions: ['request-open', 'stale-link-refused', 'unprivileged-destination-refused'],
    checks: ['request', 'authority', 'wire'],
    verifyReadback({ request, authority, wire }) {
      const delayed = wire.find(
        (row) => row.path === '/operator-link-request' && row.fault === 'delay',
      );
      assert.equal(delayed?.status, 200);
      assert.ok(
        delayed.at < authority.subjectRemovedAt && authority.subjectRemovedAt < delayed.answeredAt,
      );
      assert.ok(
        wire.some(
          (row) =>
            row.method === 'GET' &&
            row.path === '/branch/users' &&
            row.at >= delayed.answeredAt &&
            row.status === 200,
        ),
      );
      assert.ok(
        !wire.some(
          (row) =>
            (row.method === 'PUT' && row.path === `/operator/${request.operatorId}`) ||
            (row.method === 'POST' && row.path === `/operator-link-request/${request.id}/resolve`),
        ),
      );
      assert.equal(request.operatorUserId, null);
      assert.equal(authority.managerRoleAfter, 'Member');
    },
    async prepare(state, platform) {
      const member = await registerFixture(state, 'stale-link-subject', 'Solicitante M11');
      const manager = await registerFixture(state, 'stale-link-manager', 'Gerente M11', 'Manager');
      const name = 'Operador ' + randomBytes(4).toString('hex');
      const operatorId = await newOperator(state, name);
      const reader = await accountAdmin(state);
      const roster = async () => {
        const admin = await accountAdmin(state);
        const result = await admin.request('GET', '/branch/users', undefined, admin.token);
        assert.equal(result.status, 200);
        return result.body.branchUsers;
      };
      const before = await roster();
      const subject = before.find((row) => row.userId === member.userId && row.active);
      const operatorManager = before.find(
        (row) => row.userId === manager.userId && row.role === 'Manager',
      );
      assert.ok(subject && operatorManager);
      const signed = await reader.request('POST', '/user/login', {
        email: member.email,
        password: member.password,
      });
      assert.equal(signed.status, 200);
      const identity = signed.body.responseToken;
      const session = await reader.request(
        'POST',
        '/branch/session',
        { branchId: state.branches.alfa },
        identity.token,
      );
      assert.equal(session.status, 200);
      const created = await reader.request(
        'POST',
        '/operator-link-request',
        undefined,
        session.body.token,
      );
      assert.equal(created.status, 200);
      const pending = created.body;
      assert.match(pending.id, /^[a-f0-9-]{36}$/i);
      const signedOut = await reader.request(
        'POST',
        '/user/logout',
        { refreshToken: identity.refreshToken },
        identity.token,
      );
      assert.equal(signedOut.status, 204);
      const proxy = accountTransport(state, platform);
      const requestsRoute = {
        openLink: { link: `lotero://gestao/operadores?section=solicitacoes&focus=${pending.id}` },
      };
      const selector = label('Operador sem login, .*');
      const link = label('^Vincular operador$');
      let subjectRemovedAt;
      return {
        phases: [
          {
            flow: [
              ...login(manager.email, manager.password, platform),
              see(id('navigation-menu')),
              requestsRoute,
              see(id(`link-request-${pending.id}`), 'request-open'),
              scrollTo(selector),
              tap(selector),
              scrollTo(label(name)),
              tap(label(name)),
              scrollTo(link),
            ],
            async after() {
              await proxy.arm('delay', 'GET', '^/operator-link-request$', 1, 30_000);
            },
          },
          {
            flow: [tap(link)],
            async after() {
              const end = Date.now() + 10_000;
              let delayed;
              do {
                delayed = (await proxy.requests()).find(
                  (row) => row.fault === 'delay' && row.status === 200,
                );
                if (!delayed) await new Promise((resolve) => setTimeout(resolve, 100));
              } while (!delayed && Date.now() < end);
              assert.ok(
                delayed && !delayed.answeredAt,
                'The older pending-list answer must still be held.',
              );
              const admin = await accountAdmin(state);
              const removed = await admin.request(
                'DELETE',
                `/branch/users/${subject.id}`,
                undefined,
                admin.token,
              );
              assert.equal(removed.status, 200);
              subjectRemovedAt = new Date().toISOString();
            },
          },
          {
            flow: [
              see(label('Não foi possível salvar.'), 'stale-link-refused'),
              { assertNotVisible: id('operator-link-resolve') },
              { pressKey: 'Home' },
            ],
            async after() {
              const admin = await accountAdmin(state);
              const change = await admin.request(
                'PUT',
                `/branch/users/${operatorManager.id}/role`,
                { role: 'Member' },
                admin.token,
              );
              assert.equal(change.status, 200);
            },
          },
          {
            flow: [
              { launchApp: { stopApp: false } },
              see(label('Seu acesso nesta filial mudou. Confira os dados antes de continuar.')),
              tap(label('Entendi a mudança de acesso')),
              requestsRoute,
              see(
                label('Seu perfil não tem acesso a este destino.'),
                'unprivileged-destination-refused',
              ),
              { assertNotVisible: link },
              { openLink: { link: 'lotero://transacoes' } },
              see(id('navigation-menu')),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const result = await admin.request(
            'GET',
            `/operator/${operatorId}`,
            undefined,
            admin.token,
          );
          assert.equal(result.status, 200);
          assert.equal(result.body.userId, null);
          const people = await roster();
          assert.ok(!people.some((row) => row.id === subject.id && row.active));
          const updated = people.find((row) => row.id === operatorManager.id);
          assert.equal(updated?.role, 'Member');
          return {
            request: { id: pending.id, operatorId, operatorUserId: result.body.userId },
            authority: { subjectRemovedAt, managerRoleAfter: updated.role },
            wire: await proxy.requests(),
          };
        },
      };
    },
  },
  'A10-invite-google': {
    providerMode: 'provider-fixture',
    assertions: ['google-invite-preview', 'google-invite-entered'],
    checks: ['member-created'],
    async prepare(state, platform) {
      const fixture = await issueAccountInvitation(state, 'google-first');
      await planProvider(state, fixture.email, 'success');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(fixture.mail),
              see(label('Use o e-mail que recebeu este convite.'), 'google-invite-preview'),
              tap(label('Usar conta Google')),
              ...input(id('invitation-google-name'), 'Primeiro acesso Google M11'),
              platform === 'ios' ? tap(id('Done')) : hide,
              tap(id('google-sign-in')),
              see(id('navigation-menu'), 'google-invite-entered'),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const members = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(members.status, 200);
          const member = members.body.branchUsers.find((item) => item.email === fixture.email);
          assert.ok(member?.active && member.role === 'Member');
          return {
            'member-created': {
              memberId: member.id,
              role: member.role,
              messageId: fixture.mail.id,
            },
          };
        },
      };
    },
  },
  'A11-password-proof': {
    providerMode: 'provider-fixture',
    assertions: ['google-proof-required', 'google-proof-refused', 'google-proof-entered'],
    checks: ['existing-member'],
    async prepare(state, platform) {
      const fixture = await registerFixture(state, 'google-link', 'Vínculo Google M11');
      await planProvider(state, fixture.email, 'success');
      const wrong = randomBytes(14).toString('base64url');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              tap(id('google-sign-in')),
              see(id('google-proof-password'), 'google-proof-required'),
              ...input(id('google-proof-password'), wrong),
              leaveProofField(platform),
              tap(id('google-proof-submit')),
              see(
                label('Confirme a senha atual para vincular esta conta ao Google.'),
                'google-proof-refused',
              ),
              ...input(id('google-proof-password'), fixture.password),
              leaveProofField(platform),
              tap(id('google-proof-submit')),
              see(id('navigation-menu'), 'google-proof-entered'),
            ],
          },
        ],
        async readback() {
          const reader = await accountAdmin(state);
          const members = await reader.request('GET', '/branch/users', undefined, reader.token);
          assert.equal(members.status, 200);
          const rows = members.body.branchUsers.filter((item) => item.email === fixture.email);
          assert.equal(rows.length, 1);
          assert.equal(rows[0].userId, fixture.userId);
          return {
            'existing-member': {
              memberId: rows[0].id,
              userId: rows[0].userId,
              active: rows[0].active,
            },
          };
        },
      };
    },
  },
  'A11-cancel-reissue': {
    providerMode: 'provider-fixture',
    transport: true,
    assertions: ['first-proof', 'proof-cancelled', 'new-proof', 'linked-existing-account'],
    checks: ['challenge-exchanges', 'existing-identity'],
    verifyReadback({ 'challenge-exchanges': exchanges, 'existing-identity': identity }) {
      assert.deepEqual(
        exchanges.map(({ path, status }) => [path, status]),
        [
          ['/user/google/challenge', 200],
          ['/user/google/sign-in', 409],
          ['/user/google/challenge', 200],
          ['/user/google/sign-in', 409],
          ['/user/google/sign-in', 200],
        ],
      );
      assert.ok(exchanges.every((row) => row.bodyDigest === null && row.query === null));
      assert.equal(identity.active, true);
      assert.match(identity.userId, /^[a-f0-9-]{36}$/i);
    },
    async prepare(state, platform) {
      const fixture = await registerFixture(state, 'google-cancel-proof', 'Vínculo Google M11');
      await planProvider(state, fixture.email, 'success');
      const proxy = accountTransport(state, platform);
      const start = id('google-sign-in');
      const proof = id('google-proof-password');
      const cancel = label('^Cancelar$');
      const confirm = id('google-proof-submit');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              scrollTo(start),
              tap(start),
              see(proof, 'first-proof'),
              scrollTo(cancel),
              tap(cancel),
              see(id('login-email'), 'proof-cancelled'),
              { assertNotVisible: proof },
              scrollTo(start),
              tap(start),
              see(proof, 'new-proof'),
              ...input(proof, fixture.password),
              leaveProofField(platform),
              scrollTo(confirm),
              tap(confirm),
              see(id('navigation-menu'), 'linked-existing-account'),
              ...signOut,
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const admin = await accountAdmin(state);
          const roster = await admin.request('GET', '/branch/users', undefined, admin.token);
          assert.equal(roster.status, 200);
          const members = roster.body.branchUsers.filter((row) => row.email === fixture.email);
          assert.equal(members.length, 1);
          const [member] = members;
          assert.equal(member.userId, fixture.userId);
          return {
            'challenge-exchanges': (await proxy.requests()).filter(
              (row) => row.method === 'POST' && row.path.startsWith('/user/google/'),
            ),
            'existing-identity': { id: member.id, userId: member.userId, active: member.active },
          };
        },
      };
    },
  },
  'A08-new-link': {
    assertions: ['invitation-opened', 'second-link-held', 'new-link-opened'],
    checks: ['captured-purposes'],
    async prepare(state) {
      const invite = await issueAccountInvitation(state, 'previous-link');
      const reset = await registerFixture(state, 'second-link', 'Segunda capacidade');
      assert.equal(
        (await client(state.apiUrl)('POST', '/user/forgot-password', { email: reset.email }))
          .status,
        202,
      );
      const resetMail = await waitForAccountMail(state, reset.email, 'reset-password');
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              open(invite.mail),
              see(label('Use o e-mail que recebeu este convite.'), 'invitation-opened'),
              open(resetMail),
              see(label('Outro link foi recebido'), 'second-link-held'),
              tap(label('Abrir novo link')),
              see(id('account-new-password'), 'new-link-opened'),
            ],
          },
        ],
        readback: () => ({
          'captured-purposes': {
            invitation: invite.mail.id,
            'reset-password': resetMail.id,
          },
        }),
      };
    },
  },
  'A08-untrusted': {
    assertions: [
      'malformed-refused',
      'no-password-form',
      'redirect-refused',
      'valid-link-still-works',
    ],
    checks: ['pending-invitation'],
    async prepare(state) {
      const invitation = await issueAccountInvitation(state, 'ambiguous-link');
      const { token } = invitation.mail;
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              { openLink: { link: `lotero://reset-password#token=${token}&token=${token}` } },
              see(label('Este link não pode ser usado.'), 'malformed-refused'),
              { assertNotVisible: { id: 'account-new-password', label: 'no-password-form' } },
              tap(label('Pedir novo link')),
              tap(label('Voltar para entrar')),
              { openLink: { link: 'lotero://conta?redirect=https://example.invalid' } },
              see(id('login-email'), 'redirect-refused'),
              open(invitation.mail),
              see(label(inviteCopy), 'valid-link-still-works'),
              tap(label('^Voltar$')),
              see(id('login-email')),
            ],
          },
        ],
        async readback() {
          const preview = await client(state.apiUrl)('POST', '/invitation/preview', { token });
          assert.equal(preview.status, 200);
          return {
            'pending-invitation': {
              invitationId: invitation.invitation,
              messageId: invitation.mail.id,
              status: preview.status,
            },
          };
        },
      };
    },
  },
  'A09-not-configured': {
    assertions: ['google-unconfigured', 'password-alternative'],
    checks: ['provider-mode'],
    async prepare() {
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              tap(id('google-sign-in')),
              see(
                label('A entrada com Google ainda não está configurada neste aplicativo.'),
                'google-unconfigured',
              ),
              see(id('login-email'), 'password-alternative'),
            ],
          },
        ],
        readback: () => ({ 'provider-mode': { kind: 'native-unconfigured' } }),
      };
    },
  },
};

// The v70 contract journeys (N01–N08) run through the same runner and verifier.
Object.assign(journeys, contractJourneys);

export const accountMatrix = Array.from(
  { length: 22 },
  (_, index) => 'A' + String(index + 1).padStart(2, '0'),
);
