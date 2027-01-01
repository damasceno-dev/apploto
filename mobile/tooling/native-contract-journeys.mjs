// Native journeys for the v70 contract follow-ups (Mobile Milestone 13): N01–N08. Same shape as
// the account journeys (native-account-run.mjs runs them, check-account-proof.mjs verifies them):
// each prepares synthetic records through the supported API, runs phases of native touches and
// rereads the result through the API. Credentials, links and evidence stay outside Git.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { client } from './native-report-lib.mjs';
import { accountTransport } from './native-account-transport.mjs';
import {
  accountAdmin,
  issueAccountInvitation,
  registerFixture,
  waitForAccountMail,
} from './native-account-fixture.mjs';
import { hide, id, label, login, open, see, signOut, tap } from './native-account-flow.mjs';

const suffix = () => randomBytes(3).toString('hex');
const route = (path) => ({ openLink: { link: `lotero://${path}` } });
// Work kept on the device (a typed form after a lost create) makes Sair ask first; it may or may not.
const out = [
  ...signOut,
  { tapOn: { text: 'Sair e manter os dados', optional: true } },
  see(id('login-email')),
];
const find = (selector, platform) => ({
  scrollUntilVisible: {
    element: selector,
    direction: 'DOWN',
    // Lists on this disposable stack grow with every run (products, cashboxes, invitations).
    timeout: 120000,
    ...(platform === 'ios' ? { centerElement: true } : {}),
  },
});
const press = (selector, platform) => [find(selector, platform), tap(selector)];
/** A control at the top of a screen that may reopen scrolled down (its position is kept). */
const pressTop = (selector) => [
  { scrollUntilVisible: { element: selector, direction: 'UP', timeout: 120000 } },
  tap(selector),
];
/** Replaces a money field's digits (entry digits: `1500` is R$ 15,00). */
const money = (field, digits, platform) => [
  find(id(field), platform),
  tap(id(field)),
  { eraseText: 20 },
  { inputText: digits },
  platform === 'ios' ? { pressKey: 'Enter' } : hide,
];
// Return commits a date or time field (it commits on submit or blur) and lowers the keyboard. No
// further hide: on Android, with the keyboard already down, it is a Back press that closes a sheet.
const text = (field, value, platform) => [
  find(id(field), platform),
  tap(id(field)),
  { eraseText: 40 },
  { inputText: value },
  { pressKey: 'Enter' },
];
/** A searchable picker: the name is typed in its search (no drag inside a sheet, which closes it). */
const choose = (select, value, platform, name) => [
  find(id(select), platform),
  tap(id(select)),
  ...(name ? [tap(id(`${select}-search`)), { inputText: name }] : []),
  see(id(`${select}-option-${value}`)),
  tap(id(`${select}-option-${value}`)),
];
const instant = (value) => Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value}Z`);

async function api(state) {
  const admin = await accountAdmin(state);
  const call = async (method, path, body, headers) => {
    const result = await admin.request(method, path, body, admin.token, headers);
    if (result.status >= 300)
      throw new Error(
        `${method} ${path} refused (${result.status}): ${JSON.stringify(result.body)}`,
      );
    return result;
  };
  return { admin, call, raw: (m, p, b, h) => admin.request(m, p, b, admin.token, h) };
}

/** A manager, a member with an operator, and a fresh cashbox granted to that operator. */
export async function world(state, tag) {
  const { call } = await api(state);
  const sfx = suffix();
  const manager = await registerFixture(
    state,
    `${tag}-manager`,
    `Gerente ${tag} ${sfx}`,
    'Manager',
  );
  const member = await registerFixture(state, `${tag}-member`, `Membro ${tag} ${sfx}`, 'Member');
  const operator = (await call('POST', '/operator', { name: member.name, userId: member.userId }))
    .body;
  const managerOperator = (
    await call('POST', '/operator', { name: manager.name, userId: manager.userId })
  ).body;
  const terminal = (await call('POST', '/terminal', { name: `T-${tag}-${sfx}` })).body;
  const box = async (name) =>
    (
      await call('POST', '/account/terminal', {
        name,
        createTabAccount: true,
        terminalId: terminal.id,
      })
    ).body;
  const cashbox = await box(`Caixa ${tag} ${sfx}`);
  const second = await box(`Caixa ${tag} B ${sfx}`);
  for (const account of [cashbox.id, cashbox.tabAccountId, second.id, second.tabAccountId])
    await call('POST', `/operator/${operator.id}/accounts`, { accountId: account });
  return { manager, member, operator, managerOperator, cashbox, second, sfx };
}

/** A branch session for one synthetic person (to drive a close through the supported commands). */
async function personToken(state, person) {
  const send = client(state.apiUrl);
  const identity = (
    await send('POST', '/user/login', { email: person.email, password: person.password })
  ).body.responseToken.token;
  return (await send('POST', '/branch/session', { branchId: state.branches.alfa }, identity)).body
    .token;
}
export async function sessionAs(state, person) {
  const send = client(state.apiUrl);
  const token = await personToken(state, person);
  const call = async (method, path, body, headers) => {
    const result = await send(method, path, body, token, headers);
    if (result.status >= 300)
      throw new Error(
        `${method} ${path} refused (${result.status}): ${JSON.stringify(result.body)}`,
      );
    return result;
  };
  const read = async (sessionId) => call('GET', `/session/${sessionId}`);
  return {
    call,
    async start(accountId, custodianOperatorId) {
      const proposal = (await call('GET', `/session/opening-proposal?accountId=${accountId}`)).body;
      const opening = proposal.isMissing
        ? { explicitZero: true, reason: 'Abertura sintética', custodianOperatorId }
        : {
            custodianOperatorId,
            sourceKind: proposal.sourceKind,
            sourceId: proposal.sourceId,
            sourceRevision: proposal.sourceRevision,
            items: proposal.items.map((i) => ({ productId: i.productId, value: i.value ?? 0 })),
          };
      const started = (
        await call(
          'POST',
          '/session/start',
          { accountId, opening },
          { 'Idempotency-Key': randomUUID() },
        )
      ).body;
      return started.id ?? started.session?.id;
    },
    async count(sessionId, items) {
      const current = await read(sessionId);
      await call(
        'PUT',
        `/session/${sessionId}/items`,
        { items, notes: 'Contagem sintética' },
        {
          'If-Match': current.etag,
        },
      );
    },
    async conferirAndSubmit(sessionId) {
      let current = await read(sessionId);
      const c = current.body.count;
      await call(
        'POST',
        `/session/${sessionId}/conferir`,
        {
          confirmationToken: c.confirmationToken,
          countRevision: c.countRevision,
          ledgerRevision: c.ledgerRevision,
          openingRevision: c.openingRevision,
        },
        { 'Idempotency-Key': randomUUID(), 'If-Match': current.etag },
      );
      current = await read(sessionId);
      const d = current.body.count;
      await call(
        'POST',
        `/session/${sessionId}/submit`,
        {
          attemptId: d.confirmedAttempt.id,
          countRevision: d.countRevision,
          ledgerRevision: d.ledgerRevision,
          openingRevision: d.openingRevision,
        },
        { 'Idempotency-Key': randomUUID(), 'If-Match': current.etag },
      );
    },
    read,
  };
}

const wireWrites = (wire, method, pattern) =>
  wire.filter((row) => row.method === method && new RegExp(pattern).test(row.path));

/* N01 ------------------------------------------------------------------------------------------- */

const N01 = {
  transport: true,
  assertions: [
    'draft-marked',
    'draft-corrected',
    'draft-sent',
    'returned-marked',
    'returned-corrected',
    'returned-sent',
    'draft-approved',
    'returned-approved',
  ],
  checks: ['closes', 'product'],
  verifyReadback({ closes, product }) {
    assert.equal(product.active, false);
    assert.deepEqual(
      closes.map((c) => [c.status, c.deactivatedValue]),
      [
        ['Approved', 15],
        ['Approved', 25],
      ],
    );
  },
  async prepare(state, platform) {
    const { call } = await api(state);
    const w = await world(state, 'n01');
    const product = (
      await call('POST', '/product', { name: `Produto N01 ${w.sfx}`, displayOrder: 90 })
    ).body;
    const member = await sessionAs(state, w.member);
    const products = (await call('GET', '/product')).body.items.filter((p) => p.active);
    const counted = (value) =>
      products
        .filter((p) => !/Diferença/i.test(p.name))
        .map((p) => ({ productId: p.id, value: p.id === product.id ? value : 1 }));
    // A draft that counts the product, and a close that counts it and was returned for correction.
    const draft = await member.start(w.cashbox.id, w.operator.id);
    await member.count(draft, counted(10));
    const returned = await member.start(w.second.id, w.operator.id);
    await member.count(returned, counted(20));
    await member.conferirAndSubmit(returned);
    const manager = await sessionAs(state, w.manager);
    await manager.call('POST', `/session/${returned}/reject`, {
      rejectionReason: 'Conferir o produto desativado',
    });
    await call('DELETE', `/product/${product.id}`);
    const correct = (sessionId, digits, marked, corrected, sent, correction) => [
      route(`fechamentos/${sessionId}${correction ? '/correcao' : ''}`),
      see(id('close-context')),
      find(id(`close-deactivated-${product.id}`), platform),
      see(id(`close-deactivated-${product.id}`), marked),
      ...money(`close-input-${product.id}`, digits, platform),
      // Only today's plain Draft autosaves; a returned close is saved explicitly.
      ...(correction ? press(label('^Salvar$'), platform) : []),
      // The save status sits below the field: brought into view before it is read.
      find(label('.*Salvo às.*|.*Salvo em.*'), platform),
      {
        extendedWaitUntil: {
          visible: { text: '.*Salvo às.*|.*Salvo em.*' },
          timeout: 60000,
          label: corrected,
        },
      },
      ...press(label('^Conferir$'), platform),
      ...press(label(correction ? 'Reenviar para aprovação' : 'Enviar para aprovação'), platform),
      // The close's status badge: the receipt notice may be below the fold.
      // The status badge sits in the header: scroll back up to it.
      {
        scrollUntilVisible: {
          element: label('(Situação:? ?)?Enviado'),
          direction: 'UP',
          timeout: 60000,
        },
      },
      {
        extendedWaitUntil: {
          visible: { text: '(Situação:? ?)?Enviado' },
          timeout: 60000,
          label: sent,
        },
      },
    ];
    const approve = (sessionId, assertion) => [
      route(`gestao/conferencia/${sessionId}`),
      see(id('review-screen')),
      ...press(label('^Aprovar$'), platform),
      see(id('approve-dialog-confirm')),
      tap(id('approve-dialog-confirm')),
      // The receipt is shown above the decision controls: scroll back up to it.
      {
        scrollUntilVisible: {
          element: label('.*Fechamento aprovado no servidor.*'),
          direction: 'UP',
          timeout: 60000,
        },
      },
      {
        extendedWaitUntil: {
          visible: { text: '.*Fechamento aprovado no servidor.*' },
          timeout: 60000,
          label: assertion,
        },
      },
    ];
    return {
      phases: [
        {
          flow: [
            ...login(w.member.email, w.member.password, platform),
            see(id('navigation-menu')),
            ...correct(draft, '1500', 'draft-marked', 'draft-corrected', 'draft-sent', false),
            ...correct(
              returned,
              '2500',
              'returned-marked',
              'returned-corrected',
              'returned-sent',
              true,
            ),
            ...out,
          ],
        },
        {
          flow: [
            ...login(w.manager.email, w.manager.password, platform),
            see(id('navigation-menu')),
            ...approve(draft, 'draft-approved'),
            ...approve(returned, 'returned-approved'),
            ...out,
          ],
        },
      ],
      async readback() {
        const closes = [];
        for (const sessionId of [draft, returned]) {
          const review = (await call('GET', `/session/${sessionId}/review`)).body;
          const row = review.items.find((item) => item.productId === product.id);
          assert.equal(row.isProductActive, false);
          closes.push({ id: sessionId, status: review.status, deactivatedValue: row.closingValue });
        }
        const listed = (await call('GET', '/product')).body.items.some((p) => p.id === product.id);
        // GET /product lists active products only: a deactivated one is absent.
        return { closes, product: { id: product.id, active: listed } };
      },
    };
  },
};

/* N02 ------------------------------------------------------------------------------------------- */

const N02 = {
  transport: true,
  assertions: ['cancel-confirmed', 'cancel-unknown', 'cancel-settled', 'cancelled-link-refused'],
  checks: ['cancelled', 'wire'],
  verifyReadback({ cancelled, wire }) {
    assert.equal(cancelled.length, 2);
    for (const row of cancelled) {
      assert.ok(row.cancelledAt);
      assert.equal(row.status, 'Expired');
      assert.equal(row.cancelledByUserId, cancelled[0].cancelledByUserId);
    }
    const lost = wireWrites(wire, 'POST', `^/invitation/${cancelled[1].id}/cancel$`);
    assert.equal(lost.length, 1, 'The lost cancel was sent once and never resent.');
    assert.equal(lost[0].fault, 'lose');
    assert.ok(
      wire.some((row) => row.method === 'GET' && row.path === `/invitation/${cancelled[1].id}`),
      'The lost cancel was settled by reading the invitation.',
    );
    // The cancelled link's preview: refused as an unusable code, which alone asks for a new one.
    const previews = wireWrites(wire, 'POST', '^/invitation/preview$').filter(
      (row) => row.status >= 400,
    );
    assert.ok(previews.length >= 1);
    for (const row of previews) {
      assert.equal(row.status, 409);
      assert.equal(row.errorCode, 'SECURITY_TOKEN_INVALID');
    }
  },
  async prepare(state, platform) {
    const { call } = await api(state);
    const manager = await registerFixture(
      state,
      'n02-manager',
      `Gerente N02 ${suffix()}`,
      'Manager',
    );
    const first = await issueAccountInvitation(state, 'n02-first', 'Member');
    const second = await issueAccountInvitation(state, 'n02-second', 'Member');
    const proxy = accountTransport(state, platform);
    const cancel = (invitation) => [
      find(id(`invitation-cancel-${invitation}`), platform),
      tap(id(`invitation-cancel-${invitation}`)),
      see(id('invitation-cancel-dialog-confirm')),
      tap(id('invitation-cancel-dialog-confirm')),
    ];
    return {
      phases: [
        {
          flow: [
            ...login(manager.email, manager.password, platform),
            see(id('navigation-menu')),
            route('gestao/membros?section=convites'),
            ...cancel(first.invitation),
            see(label('Convite cancelado no servidor\\.'), 'cancel-confirmed'),
            tap(id('invitation-cancel-dialog-confirm')),
            route('gestao/membros?section=convites'),
            find(id(`invitation-cancel-${second.invitation}`), platform),
          ],
          async after() {
            await proxy.arm('lose', 'POST', `^/invitation/${second.invitation}/cancel$`);
          },
        },
        {
          flow: [
            ...cancel(second.invitation),
            see(label('Resultado não confirmado'), 'cancel-unknown'),
            find(id('invitation-cancel-dialog-check'), platform),
            tap(id('invitation-cancel-dialog-check')),
            see(label('Convite cancelado no servidor\\.'), 'cancel-settled'),
            tap(id('invitation-cancel-dialog-confirm')),
            ...out,
            open(first.mail),
            // SECURITY_TOKEN_INVALID: only an unusable code leads to asking for a new invitation.
            see(
              label('Peça um novo convite a quem administra a lotérica\\.'),
              'cancelled-link-refused',
            ),
            ...press(label('^Voltar$'), platform),
            see(id('login-email')),
          ],
        },
      ],
      async readback() {
        const cancelled = [];
        for (const invitation of [first.invitation, second.invitation])
          cancelled.push((await call('GET', `/invitation/${invitation}`)).body);
        const wire = await proxy.requests();
        await proxy.disarm();
        return { cancelled, wire };
      },
    };
  },
};

/* N03 ------------------------------------------------------------------------------------------- */

async function twinBranch(state) {
  const send = client(state.apiUrl);
  const { call } = await api(state);
  const name = (await call('GET', '/branch/current')).body.branch.name;
  const operator = await send('POST', '/user/login', state.users.operator);
  const token = operator.body.responseToken.token;
  const ownerEmail = `n03-owner-${suffix()}@example.invalid`;
  const onboarding = await send(
    'POST',
    '/platform/onboarding',
    {
      requestId: randomUUID(),
      name,
      ownerEmail,
      terminals: [],
      additionalProducts: [],
      operators: [{ name: 'Operador da filial gêmea', terminalIndexes: [] }],
    },
    token,
  );
  assert.equal(onboarding.status, 201);
  const mail = await waitForAccountMail(state, ownerEmail, 'invitation');
  const password = randomBytes(15).toString('base64url');
  const owner = await send('POST', '/invitation/register', {
    token: mail.token,
    name: 'Dona da filial gêmea',
    password,
  });
  assert.equal(owner.status, 201);
  return { branchId: onboarding.body.branchId, name, owner: { email: ownerEmail, password } };
}

/** An invitation issued by the twin branch's own owner (the fixture admin is not a member there). */
async function ownerInvites(state, twin, email) {
  const send = client(state.apiUrl);
  const identity = (await send('POST', '/user/login', twin.owner)).body.responseToken.token;
  const token = (await send('POST', '/branch/session', { branchId: twin.branchId }, identity)).body
    .token;
  const issued = await send(
    'POST',
    '/invitation',
    { email, role: 'Member', operatorId: null },
    token,
  );
  assert.equal(issued.status, 201);
  const mail = await waitForAccountMail(state, email, 'invitation');
  return { email, invitation: issued.body.id, mail };
}

const N03 = {
  transport: true,
  assertions: [
    'accept-unknown',
    'accept-settled-by-id',
    'register-unknown',
    'register-settled-by-id',
  ],
  checks: ['memberships', 'wire'],
  verifyReadback({ memberships, wire }, flow) {
    assert.equal(memberships.twinName, memberships.homeName, 'Both branches share one name.');
    assert.notEqual(memberships.twinId, memberships.homeId);
    assert.ok(memberships.existing.includes(memberships.twinId));
    assert.ok(memberships.existing.includes(memberships.homeId));
    assert.deepEqual(memberships.registered, [memberships.twinId]);
    const accepts = wireWrites(wire, 'POST', '^/invitation/accept$');
    const registers = wireWrites(wire, 'POST', '^/invitation/register$');
    assert.equal(accepts.length, 1);
    assert.equal(registers.length, 1);
    // Each answer was lost on the way back: the server committed and the app never learned it.
    for (const write of [accepts[0], registers[0]]) assert.equal(write.fault, 'lose');
    assert.equal(flow.filter((step) => step.tapOn?.id === 'invitation-open-branch').length, 2);
    // After each lost answer, the branch the app opened (the session it asked for) is the invited
    // twin by id, never the same-named home branch. Each opening is bound to its own operation: the
    // accept's in the window before the registration was sent, the registration's after it, and
    // they are two distinct requests (removing either one fails here).
    const openings = (after, before) =>
      wire.filter(
        (row) =>
          row.method === 'POST' &&
          row.path === '/branch/session' &&
          row.status < 300 &&
          row.at > after &&
          (before === undefined || row.at < before),
      );
    const afterAccept = openings(accepts[0].at, registers[0].at);
    const afterRegister = openings(registers[0].at);
    assert.ok(afterAccept.length >= 1, 'A branch session was opened after the lost accept.');
    assert.ok(
      afterRegister.length >= 1,
      'A branch session was opened after the lost registration.',
    );
    // The windows do not overlap, so these are two distinct requests.
    assert.equal(afterAccept[0].branchId, memberships.twinId);
    assert.equal(afterRegister[0].branchId, memberships.twinId);
  },
  async prepare(state, platform) {
    const twin = await twinBranch(state);
    const existing = await registerFixture(
      state,
      'n03-existing',
      `Pessoa N03 ${suffix()}`,
      'Member',
    );
    const toExisting = await ownerInvites(state, twin, existing.email);
    const newcomer = await ownerInvites(state, twin, `n03-register-${suffix()}@example.invalid`);
    const newcomerPassword = `N03-${randomBytes(9).toString('base64url')}`;
    const proxy = accountTransport(state, platform);
    return {
      phases: [
        {
          flow: [
            ...login(existing.email, existing.password, platform),
            see(id('navigation-menu')),
            open(toExisting.mail),
            find(id('invitation-accept'), platform),
          ],
          async after() {
            await proxy.arm('lose', 'POST', '^/invitation/accept$');
          },
        },
        {
          flow: [
            tap(id('invitation-accept')),
            see(id('invitation-uncertain'), 'accept-unknown'),
            ...press(id('invitation-check-access'), platform),
            see(id('invitation-joined'), 'accept-settled-by-id'),
            ...press(id('invitation-open-branch'), platform),
            see(id('navigation-menu')),
            ...out,
            open(newcomer.mail),
            ...press(label('Criar conta com senha'), platform),
            ...text('invitation-name', 'Pessoa nova N03', platform),
          ],
          async after() {
            await proxy.arm('lose', 'POST', '^/invitation/register$');
          },
        },
        {
          flow: [
            // Return on the repeated password submits the registration (its answer is lost). iOS
            // shows the secure fields as text first, as the account journeys do, so the typing lands
            // and no generated credential reaches iOS Passwords.
            ...(platform === 'ios'
              ? [
                  tap({ text: 'Mostrar senha', index: 0 }),
                  tap({ text: 'Mostrar senha', index: 0 }),
                  ...text('account-new-password', newcomerPassword, platform),
                  ...text('account-repeat-password', newcomerPassword, platform),
                  { tapOn: { text: 'Not Now', optional: true } },
                ]
              : [
                  ...text('account-new-password', newcomerPassword, platform),
                  ...text('account-repeat-password', newcomerPassword, platform),
                ]),
            see(id('invitation-uncertain'), 'register-unknown'),
            ...press(id('invitation-check-access'), platform),
            see(id('invitation-sign-in-to-check')),
            ...text('invitation-login-email', newcomer.email, platform),
            ...text('invitation-login-password', newcomerPassword, platform),
            ...press(id('invitation-login-submit'), platform),
            see(id('invitation-joined'), 'register-settled-by-id'),
            ...press(id('invitation-open-branch'), platform),
            see(id('navigation-menu')),
            ...out,
          ],
        },
      ],
      async readback() {
        const send = client(state.apiUrl);
        const branches = async (email, password) => {
          const identity = (await send('POST', '/user/login', { email, password })).body
            .responseToken.token;
          return (await send('GET', '/branch/my-branches', undefined, identity)).body.branches;
        };
        const mine = await branches(existing.email, existing.password);
        const registered = await branches(newcomer.email, newcomerPassword);
        const wire = await proxy.requests();
        await proxy.disarm();
        const home = mine.find((b) => b.id === state.branches.alfa);
        return {
          memberships: {
            twinId: twin.branchId,
            twinName: twin.name,
            homeId: state.branches.alfa,
            homeName: home?.name,
            existing: mine.map((b) => b.id),
            registered: registered.map((b) => b.id),
          },
          wire,
        };
      },
    };
  },
};

/* N04 ------------------------------------------------------------------------------------------- */

const N04 = {
  transport: true,
  assertions: ['changed-refused', 'changed-reread', 'mismatch-step'],
  checks: ['invitation', 'mismatch', 'wire'],
  verifyReadback({ invitation, mismatch, wire }) {
    assert.equal(invitation.status, 'Pending');
    assert.equal(invitation.cancelledAt ?? null, null);
    assert.equal(invitation.issueRevision, 2);
    assert.equal(mismatch.status, 'Pending');
    // The screens decided on these exact refusals from the server.
    const cancels = wireWrites(wire, 'POST', `^/invitation/${invitation.id}/cancel$`);
    assert.equal(cancels.length, 1);
    assert.equal(cancels[0].status, 409);
    assert.equal(cancels[0].errorCode, 'INVITATION_CHANGED');
    const accepts = wireWrites(wire, 'POST', '^/invitation/accept$');
    assert.equal(accepts.length, 1);
    assert.ok(accepts[0].status >= 400);
    assert.equal(accepts[0].errorCode, 'INVITATION_EMAIL_MISMATCH');
  },
  async prepare(state, platform) {
    const { call } = await api(state);
    const manager = await registerFixture(
      state,
      'n04-manager',
      `Gerente N04 ${suffix()}`,
      'Manager',
    );
    const target = await issueAccountInvitation(state, 'n04-changed', 'Member');
    const other = await issueAccountInvitation(state, 'n04-mismatch', 'Member');
    const proxy = accountTransport(state, platform);
    return {
      phases: [
        {
          flow: [
            ...login(manager.email, manager.password, platform),
            see(id('navigation-menu')),
            route('gestao/membros?section=convites'),
            find(id(`invitation-cancel-${target.invitation}`), platform),
            tap(id(`invitation-cancel-${target.invitation}`)),
            see(id('invitation-cancel-dialog-confirm')),
          ],
          // A colleague reissues the link while the confirmation is open (INVITATION_CHANGED).
          async after() {
            await call('POST', `/invitation/${target.invitation}/reissue`);
          },
        },
        {
          flow: [
            tap(id('invitation-cancel-dialog-confirm')),
            see(id('invitation-cancel-dialog-refused'), 'changed-refused'),
            see(id('invitation-cancel-dialog-reread'), 'changed-reread'),
            tap(id('invitation-cancel-dialog-reread')),
            see(id(`invitation-row-${target.invitation}`)),
            open(other.mail),
            find(id('invitation-accept'), platform),
            tap(id('invitation-accept')),
            // INVITATION_EMAIL_MISMATCH leads to the switch-account step: the server's message is shown
            // and Aceitar stays unavailable until another account is used.
            see(label('.*Entre com a conta correspondente ao e-mail do convite.*')),
            {
              extendedWaitUntil: {
                visible: { id: 'invitation-accept', enabled: false },
                timeout: 30000,
                label: 'mismatch-step',
              },
            },
            route('gestao/fila'),
            see(id('navigation-menu')),
            ...out,
          ],
        },
      ],
      async readback() {
        return {
          invitation: (await call('GET', `/invitation/${target.invitation}`)).body,
          mismatch: (await call('GET', `/invitation/${other.invitation}`)).body,
          wire: await proxy.requests(),
        };
      },
    };
  },
};

/**
 * The monthly lock cannot go before the branch's earliest close, so a locked month needs history:
 * an approved close declared on 15/12/2017, then the supported monthly lock of December 2017.
 */
async function lockDecember2017(state, w) {
  const { call } = await api(state);
  const box = (
    await call('POST', '/account/terminal', {
      name: `Caixa histórico 2017 ${w.sfx}`,
      createTabAccount: true,
      terminalId: w.cashbox.terminalId,
    })
  ).body;
  const declared = (
    await call(
      'POST',
      '/session/declare',
      {
        accountId: box.id,
        custodianOperatorId: w.operator.id,
        startedAt: '2017-12-15T12:00:00Z',
        endedAt: '2017-12-15T13:00:00Z',
        reason: 'Histórico para o bloqueio mensal',
      },
      { 'Idempotency-Key': randomUUID() },
    )
  ).body.session;
  const products = (await call('GET', '/product')).body.items.filter(
    (p) => p.active && !/Diferença/i.test(p.name),
  );
  // A declared past close belongs to no Member's cashboxes: the fixture administrator, who may edit
  // it, counts and submits it, and the manager approves it (approval stays with another person).
  const admin = await sessionAs(state, state.users.ana);
  await admin.count(
    declared.id,
    products.map((p) => ({ productId: p.id, value: 0 })),
  );
  await admin.conferirAndSubmit(declared.id);
  const manager = await sessionAs(state, w.manager);
  const current = await manager.read(declared.id);
  await manager.call(
    'POST',
    `/session/${declared.id}/approve`,
    {},
    {
      'Idempotency-Key': randomUUID(),
      'If-Match': current.etag,
    },
  );
  const setting = await call('GET', '/setting');
  await call(
    'POST',
    '/setting/lock-month',
    { year: 2017, month: 12 },
    { 'If-Match': setting.etag },
  );
}

/* N05 ------------------------------------------------------------------------------------------- */

// 2018-02-18 00:00 (−02:00) went back to 2018-02-17 23:00 (−03:00): 23:xx on 17/02 happened twice.
const REPEATED_DAY = '2018-02-17';
const LOCK_DATE = '2017-12-31';
const N05 = {
  transport: true,
  assertions: [
    'locked-date-refused',
    'declared',
    'rearrange-loaded',
    'stale-refused',
    'rearranged',
  ],
  checks: ['session', 'lock', 'wire'],
  verifyReadback({ session, lock, wire }) {
    // The locked date: the screen refused it without sending, and the server refuses it too.
    assert.equal(wireWrites(wire, 'POST', '^/session/declare$').length, 1);
    assert.equal(lock.status, 409);
    assert.equal(lock.errorCode, 'DAILYCLOSE_LOCK_DATE_VIOLATION');
    // Declared 23:40 → 23:20 across the repeated hour: 01:40Z → 02:20Z. The rearrange typed 23:30 as
    // the start and left the end as shown, so the stored end instant went back unchanged.
    assert.equal(instant(session.startedAt), Date.parse('2018-02-18T01:30:00Z'));
    assert.equal(instant(session.endedAt), Date.parse('2018-02-18T02:20:00Z'));
    const moves = wireWrites(wire, 'POST', `^/session/${session.id}/rearrange$`);
    assert.equal(moves.length, 2, 'One stale refusal and one move after the reread.');
    assert.equal(moves[0].status, 409);
    assert.ok(moves[1].status >= 200 && moves[1].status < 300);
    assert.notEqual(moves[0].ifMatch, moves[1].ifMatch);
  },
  async prepare(state, platform) {
    const { call } = await api(state);
    const w = await world(state, 'n05');
    const setting = await call('GET', '/setting');
    if ((setting.body.lockDate ?? '0001-01-01').slice(0, 10) < LOCK_DATE)
      await lockDecember2017(state, w);
    const proxy = accountTransport(state, platform);
    let sessionId;
    const declareForm = [
      route('gestao/turnos/registrar'),
      see(id('past-shift-new-form')),
      ...choose('past-shift-new-account', w.cashbox.id, platform, w.cashbox.name),
    ];
    return {
      phases: [
        {
          flow: [
            ...login(w.manager.email, w.manager.password, platform),
            see(id('navigation-menu')),
            ...declareForm,
            ...text('past-shift-new-date', '15/12/2017', platform),
            see(label('.*esta data está em mês bloqueado\\.'), 'locked-date-refused'),
            ...text('past-shift-new-date', '17/02/2018', platform),
            ...text('past-shift-new-start', '23:40', platform),
            ...text('past-shift-new-end', '23:20', platform),
            ...choose('past-shift-new-custodian', w.operator.id, platform, w.operator.name),
            ...text('past-shift-new-reason', 'Turno feito sem o sistema', platform),
            ...press(id('past-shift-new-submit'), platform),
            see(label('Turno registrado no servidor\\.'), 'declared'),
          ],
          async after() {
            const sessions = (
              await call(
                'GET',
                `/session?AccountId=${w.cashbox.id}&DateFrom=${REPEATED_DAY}&DateTo=${REPEATED_DAY}&PageSize=10`,
              )
            ).body.items;
            assert.equal(sessions.length, 1);
            sessionId = sessions[0].id;
          },
        },
        {
          get flow() {
            return [
              route(`gestao/turnos/${sessionId}/reposicionar`),
              see(id('past-shift-move-form'), 'rearrange-loaded'),
              ...text('past-shift-move-reason', 'Horário corrigido', platform),
            ];
          },
          // Another manager moves the shift while this form is open: its version is now stale.
          async after() {
            const current = await call('GET', `/session/${sessionId}`);
            await call(
              'POST',
              `/session/${sessionId}/rearrange`,
              {
                startedAt: current.body.custody.startedAt,
                endedAt: current.body.custody.endedAt,
                reason: 'Revisão de outra pessoa',
              },
              { 'If-Match': current.etag },
            );
          },
        },
        {
          flow: [
            ...press(id('past-shift-move-submit'), platform),
            see(label('O turno mudou desde a sua leitura\\.'), 'stale-refused'),
            ...press(id('past-shift-move-reread'), platform),
            see(id('past-shift-move-form')),
            ...text('past-shift-move-start', '23:30', platform),
            ...text('past-shift-move-reason', 'Horário corrigido', platform),
            ...press(id('past-shift-move-submit'), platform),
            see(label('Turno registrado no servidor\\.'), 'rearranged'),
            ...out,
          ],
        },
      ],
      async readback() {
        const session = (await call('GET', `/session/${sessionId}`)).body;
        const wire = await proxy.requests();
        // The date the screen refused, sent by the API itself: the server refuses it the same way.
        const { raw } = await api(state);
        const locked = await raw(
          'POST',
          '/session/declare',
          {
            accountId: w.cashbox.id,
            custodianOperatorId: w.operator.id,
            startedAt: '2017-12-15T15:00:00Z',
            endedAt: '2017-12-15T16:00:00Z',
            reason: 'Conferência do bloqueio',
          },
          { 'Idempotency-Key': randomUUID() },
        );
        return {
          session: {
            id: sessionId,
            startedAt: session.custody.startedAt,
            endedAt: session.custody.endedAt,
          },
          lock: { status: locked.status, errorCode: locked.body?.errorCode ?? null },
          wire,
        };
      },
    };
  },
};

/* N06 ------------------------------------------------------------------------------------------- */

const N06 = {
  transport: true,
  assertions: [
    'operator-request-lost',
    'operator-answer-lost',
    'invite-request-lost',
    'invite-answer-lost',
    'invite-colleague',
  ],
  checks: ['operators', 'invitations', 'wire'],
  verifyReadback({ operators, invitations, wire }) {
    assert.equal(operators.sameName, 2, 'The older record and the one the lost answer created.');
    const operatorWrites = wireWrites(wire, 'POST', '^/operator$');
    const inviteWrites = wireWrites(wire, 'POST', '^/invitation$');
    // The three cases happened as claimed: a request that never arrived (dropped before the server),
    // an answer lost after the server committed, and (last invitation) a request that never arrived
    // while a colleague invited the same e-mail through the API.
    assert.deepEqual(
      operatorWrites.map((row) => row.fault),
      ['drop-before', 'lose'],
    );
    assert.deepEqual(
      inviteWrites.map((row) => row.fault),
      ['drop-before', 'lose', 'drop-before'],
    );
    for (const row of [operatorWrites[0], inviteWrites[0], inviteWrites[2]])
      assert.equal(row.forwarded, false);
    for (const row of [operatorWrites[1], inviteWrites[1]])
      assert.ok(row.status >= 200 && row.status < 300);
    assert.deepEqual(invitations.pending, [1, 1, 1]);
  },
  async prepare(state, platform) {
    const { call } = await api(state);
    const manager = await registerFixture(
      state,
      'n06-manager',
      `Gerente N06 ${suffix()}`,
      'Manager',
    );
    const name = `Operador repetido ${suffix()}`;
    await call('POST', '/operator', { name });
    const older = await issueAccountInvitation(state, 'n06-older', 'Member');
    const lostEmail = `n06-lost-${suffix()}@example.invalid`;
    const colleagueEmail = `n06-colleague-${suffix()}@example.invalid`;
    const proxy = accountTransport(state, platform);
    const newOperator = [
      route('gestao/operadores'),
      ...pressTop(id('operator-new')),
      ...text('operator-name', name, platform),
      ...press(id('operator-save'), platform),
    ];
    const invite = (email) => [
      route('gestao/membros?section=convites'),
      ...pressTop(id('invitation-new')),
      ...text('invitation-email', email, platform),
      tap(id('invitation-role-Member')),
      ...press(id('invitation-send'), platform),
    ];
    const settle = (testID, assertion) => [
      see(label('Resultado não confirmado')),
      ...press(label('Reler .* para conferir'), platform),
      see(id(testID), assertion),
    ];
    return {
      phases: [
        {
          flow: [
            ...login(manager.email, manager.password, platform),
            see(id('navigation-menu')),
            route('gestao/operadores'),
          ],
          async after() {
            await proxy.arm('drop-before', 'POST', '^/operator$');
          },
        },
        {
          flow: [
            ...newOperator,
            ...settle('operator-reconciled', 'operator-request-lost'),
            see(label('A releitura não mostra nada novo com estes dados\\.')),
          ],
          async after() {
            await proxy.arm('lose', 'POST', '^/operator$');
          },
        },
        {
          flow: [
            ...press(id('operator-save'), platform),
            ...settle('operator-reconciled', 'operator-answer-lost'),
            see(
              label(
                'Resultado não confirmado: 1 operador com estes dados apareceu depois do envio\\.',
              ),
            ),
            tap(label('^Cancelar$')),
          ],
          async after() {
            await proxy.arm('drop-before', 'POST', '^/invitation$');
          },
        },
        {
          flow: [
            ...invite(older.email),
            ...settle('invitation-reconciled', 'invite-request-lost'),
            see(label('A releitura não mostra nada novo com estes dados\\.')),
            tap(label('^Cancelar$')),
          ],
          async after() {
            await proxy.arm('lose', 'POST', '^/invitation$');
          },
        },
        {
          flow: [
            ...invite(lostEmail),
            ...settle('invitation-reconciled', 'invite-answer-lost'),
            see(
              label(
                'Resultado não confirmado: 1 convite com estes dados apareceu depois do envio\\.',
              ),
            ),
            tap(label('^Cancelar$')),
          ],
          async after() {
            await proxy.arm('drop-before', 'POST', '^/invitation$');
          },
        },
        {
          flow: [...invite(colleagueEmail), see(label('Resultado não confirmado'))],
          // The request never arrived, but a colleague invited the same e-mail meanwhile.
          async after() {
            await call('POST', '/invitation', {
              email: colleagueEmail,
              role: 'Member',
              operatorId: null,
            });
          },
        },
        {
          flow: [
            ...press(label('Reler .* para conferir'), platform),
            see(id('invitation-reconciled'), 'invite-colleague'),
            see(
              label(
                'Resultado não confirmado: 1 convite com estes dados apareceu depois do envio\\.',
              ),
            ),
            tap(label('^Cancelar$')),
            ...out,
          ],
        },
      ],
      async readback() {
        const all = (await call('GET', '/operator')).body.operators;
        const pending = [];
        for (const email of [older.email, lostEmail, colleagueEmail]) {
          const list = (await call('GET', '/invitation?Status=Pending&Page=1&PageSize=100')).body
            .items;
          pending.push(list.filter((i) => i.email === email).length);
        }
        const wire = await proxy.requests();
        await proxy.disarm();
        return {
          operators: { sameName: all.filter((o) => o.name === name).length },
          invitations: { pending },
          wire,
        };
      },
    };
  },
};

/**
 * A server mean as the app shows it (src/data/money.ts): rounded half away from zero to cents from
 * the decimal the server sent, then `1.234,57`. Kept apart from the app so a wrong app is caught.
 */
export function brlAmount(value) {
  const [mantissa = '0', exponent = '0'] = String(Math.abs(value)).toLowerCase().split('e');
  const [whole = '0', part = ''] = mantissa.split('.');
  const digits = whole + part;
  const point = whole.length + Number(exponent);
  const integer =
    point <= 0
      ? '0'
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : digits.slice(0, point);
  const fraction =
    point <= 0 ? '0'.repeat(-point) + digits : point >= digits.length ? '' : digits.slice(point);
  const padded = (fraction + '000').slice(0, 3);
  let cents = BigInt(integer) * 100n + BigInt(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) cents += 1n;
  const reais = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${reais},${(cents % 100n).toString().padStart(2, '0')}`;
}

/* N07 ------------------------------------------------------------------------------------------- */

const N07_STAGES = ['light@default', 'light', 'dark@default', 'dark'];
const N07_VIEWS = [
  'queue-mean',
  'top-bar',
  'drawer',
  'account-menu',
  'link-requests',
  'members-invites',
  'product-usage',
  'close-deactivated',
  'paused',
  'past-shift-move',
  'past-shift-new',
];
const N07 = {
  transport: true,
  layoutThemes: N07_STAGES,
  layoutKeyboard: false,
  assertions: N07_STAGES.flatMap((stage) => [`${stage}-mean-brl`, `${stage}-paused-reason`]),
  checks: ['mean', 'wire'],
  verifyReadback({ mean, wire }, flow) {
    // The server mean has more than two decimals; the screen showed exactly it rounded to cents.
    assert.ok(Math.round(mean.value * 100) !== mean.value * 100);
    assert.equal(mean.text, brlAmount(mean.value));
    const shown = flow.filter((step) => step.extendedWaitUntil?.label?.endsWith('-mean-brl'));
    assert.equal(shown.length, N07_STAGES.length);
    for (const step of shown)
      assert.ok(
        new RegExp(step.extendedWaitUntil.visible.text).test(`Média R$ ${mean.text} · sobra`),
        'The asserted label is the exact amount',
      );
    assert.deepEqual(
      flow.flatMap((step) => step.takeScreenshot ?? []),
      N07_STAGES.flatMap((stage) => N07_VIEWS.map((view) => `${stage.replace('@', '-')}-${view}`)),
    );
    assert.equal(
      wire.filter((row) => row.fault === 'delay' && row.path === '/operator/self-context').length,
      N07_STAGES.length,
    );
  },
  async prepare(state, platform) {
    const { call } = await api(state);
    const w = await world(state, 'n07');
    const third = (
      await call('POST', '/account/terminal', {
        name: `Caixa n07 C ${w.sfx}`,
        createTabAccount: true,
        terminalId: w.cashbox.terminalId,
      })
    ).body;
    await call('POST', `/operator/${w.operator.id}/accounts`, { accountId: third.id });
    const member = await sessionAs(state, w.member);
    const cash = (await call('GET', '/product')).body.items.find((p) => p.name === 'Dinheiro');
    // Three submitted closes whose cash differs by R$ 1,00, R$ 0,00 and R$ 0,00: mean R$ 0,333…
    for (const [account, value] of [
      [w.cashbox.id, 1],
      [w.second.id, 0],
      [third.id, 0],
    ]) {
      const sessionId = await member.start(account, w.operator.id);
      await member.count(sessionId, [{ productId: cash.id, value }]);
      await member.conferirAndSubmit(sessionId);
    }
    const today = (await call('GET', '/branch/current')).body.branchLocalDate;
    const variance = async () =>
      (
        await call(
          'GET',
          `/report/cash-variance?DateFrom=${today}&DateTo=${today}&Page=1&PageSize=20`,
        )
      ).body;
    // The day's report also holds closes from earlier runs on this stack: while its mean happens to
    // fall on whole cents, one more close differing by R$ 1,00 moves it off them.
    let report = await variance();
    for (
      let extra = 1;
      Math.round(report.meanVariance * 100) === report.meanVariance * 100;
      extra++
    ) {
      assert.ok(extra <= 5, 'The cash-variance mean stays on whole cents');
      const more = (
        await call('POST', '/account/terminal', {
          name: `Caixa n07 media ${extra} ${w.sfx}`,
          createTabAccount: true,
          terminalId: w.cashbox.terminalId,
        })
      ).body;
      await call('POST', `/operator/${w.operator.id}/accounts`, { accountId: more.id });
      const sessionId = await member.start(more.id, w.operator.id);
      await member.count(sessionId, [{ productId: cash.id, value: 1 }]);
      await member.conferirAndSubmit(sessionId);
      report = await variance();
    }
    // The exact amount the queue must show for this mean (any separator between R$ and the digits).
    const meanText = brlAmount(report.meanVariance);
    const meanLabel = `Média.*R\\$.${meanText.replace(/\./g, '\\.')}(\\D.*)?`;
    // The other changed screens: a draft that counts two products, one of them deactivated after;
    // a pending and a cancelled invitation; a declared past shift to move.
    const box = async (name) =>
      (
        await call('POST', '/account/terminal', {
          name: `${name} ${w.sfx}`,
          createTabAccount: true,
          terminalId: w.cashbox.terminalId,
        })
      ).body;
    // Earlier runs' synthetic products would make the Produtos list long at the largest text:
    // retire them on this disposable stack (only names this tooling creates).
    for (const old of (await call('GET', '/product')).body.items)
      if (/^Produto (contado|desativado) N07 |^Produto N01 /.test(old.name))
        await call('DELETE', `/product/${old.id}`);
    const draftBox = await box('Caixa n07 rascunho');
    await call('POST', `/operator/${w.operator.id}/accounts`, { accountId: draftBox.id });
    const retired = (
      await call('POST', '/product', { name: `Produto desativado N07 ${w.sfx}`, displayOrder: 91 })
    ).body;
    const counted = (
      await call('POST', '/product', { name: `Produto contado N07 ${w.sfx}`, displayOrder: 92 })
    ).body;
    const draft = await member.start(draftBox.id, w.operator.id);
    await member.count(draft, [
      { productId: retired.id, value: 12.5 },
      { productId: counted.id, value: 8 },
    ]);
    await call('DELETE', `/product/${retired.id}`);
    const pending = await issueAccountInvitation(state, 'n07-pending', 'Member');
    const cancelled = await issueAccountInvitation(state, 'n07-cancelled', 'Member');
    await call('POST', `/invitation/${cancelled.invitation}/cancel`, { issueRevision: 1 });
    const pastBox = await box('Caixa n07 passado');
    const past = (
      await call(
        'POST',
        '/session/declare',
        {
          accountId: pastBox.id,
          custodianOperatorId: w.operator.id,
          startedAt: '2026-12-20T12:00:00Z',
          endedAt: '2026-12-20T13:30:45Z',
          reason: 'Turno passado para a revisão visual',
        },
        { 'Idempotency-Key': randomUUID() },
      )
    ).body.session;
    const closeMenu = platform === 'ios' ? tap(label('Fechar')) : { back: {} };
    const proxy = accountTransport(state, platform);
    // The pause holds the account menu's quiet recheck: its self-context read
    // (`GET /operator/self-context`; background clock polls never send it) is held, and writes stay
    // held until it answers, without covering the screen; the button says why. It applies from 5 s
    // after the shift list's read (`GET /session`): the screen's own link check reads self-context
    // right with it. Holding a clock read instead depended on which read came first (a background
    // poll let the menu's read through, and on Android the menu's recheck sends no
    // `GET /branch/my-branches` to tell it apart); holding more than one kept the next link waiting.
    const armPause = () =>
      proxy.arm(
        'delay',
        'GET',
        '^/operator/self-context$',
        1,
        150000,
        { method: 'GET', pattern: '^/session$' },
        5000,
      );
    await armPause();
    const closeDrawer = platform === 'ios' ? tap(label('Fechar')) : { back: {} };
    const phases = N07_STAGES.map((stage, index) => {
      const shot = (view) => ({ takeScreenshot: `${stage.replace('@', '-')}-${view}` });
      return {
        theme: stage,
        flow: [
          // This simulator asks before the runner's link opens the app at each stage.
          ...(platform === 'ios' ? [{ tapOn: { text: 'Open', optional: true } }] : []),
          ...(index === 0
            ? [...login(w.manager.email, w.manager.password, platform), see(id('navigation-menu'))]
            : [see(id('navigation-menu'))]),
          // The cash-difference report for today: its mean sits at the top of the summary.
          route(`relatorios/diferencas?from=${today}&to=${today}`),
          find(label(meanLabel), platform),
          see(label(meanLabel), `${stage}-mean-brl`),
          shot('queue-mean'),
          route('gestao/categorias'),
          see(id('navigation-menu')),
          shot('top-bar'),
          tap(id('navigation-menu')),
          see(label('^Menu$')),
          shot('drawer'),
          closeDrawer,
          // The account menu refreshes self-context: it comes before the pause is armed.
          tap(id('session-menu')),
          find(id('app-version'), platform),
          shot('account-menu'),
          closeMenu,
          route('gestao/operadores?section=solicitacoes'),
          find(label('Solicitações de vínculo'), platform),
          shot('link-requests'),
          route('gestao/membros?section=convites&status=all'),
          find(id(`invitation-cancelled-${cancelled.invitation}`), platform),
          find(id(`invitation-cancel-${pending.invitation}`), platform),
          shot('members-invites'),
          route('gestao/produtos'),
          find(id(`product-deactivate-${counted.id}`), platform),
          tap(id(`product-deactivate-${counted.id}`)),
          find(label('.*ainda não aprovad.* conta.* este produto:'), platform),
          shot('product-usage'),
          ...press(label('^Voltar$'), platform),
          route(`fechamentos/${draft}`),
          // The close form is long at the largest size and iOS reads the whole screen at every
          // scroll step: this search has a longer budget than the others.
          {
            scrollUntilVisible: {
              ...find(id(`close-deactivated-${retired.id}`), platform).scrollUntilVisible,
              timeout: 300000,
            },
          },
          shot('close-deactivated'),
          // Registrar turno (no reason of its own) says why it is paused.
          // The preset cashbox and date make its shift list read GET /session (the trigger).
          route(`gestao/turnos/registrar?accountId=${draftBox.id}&date=${today}`),
          // Small targets: Android cannot bring a whole tall section fully into view.
          find(id('past-shift-new-account'), platform),
          find(id('past-shift-new-submit'), platform),
          // Opening the account menu re-reads authority quietly; writes stay held while its
          // self-context read is held.
          tap(id('session-menu')),
          closeMenu,
          // The reason line is hidden from the accessibility tree (VoiceOver reads it as the button's
          // hint), which Maestro on iOS cannot read: there the paused button is asserted and the
          // screenshot shows the reason; Android reads the text itself.
          ...(platform === 'ios'
            ? [
                find(id('past-shift-new-submit'), platform),
                {
                  extendedWaitUntil: {
                    visible: { id: 'past-shift-new-submit', enabled: false },
                    // Writes are held as soon as the menu's self-context read is held.
                    timeout: 120000,
                    label: `${stage}-paused-reason`,
                  },
                },
              ]
            : [
                find(label('Pausado.*'), platform),
                see(label('Pausado.*'), `${stage}-paused-reason`),
              ]),
          shot('paused'),
          route(`gestao/turnos/${past.id}/reposicionar`),
          find(id('past-shift-move-date'), platform),
          shot('past-shift-move'),
          // The other past-shift form with its date filled: a whole date at every size.
          route(`gestao/turnos/registrar?accountId=${draftBox.id}&date=${today}`),
          find(id('past-shift-new-date'), platform),
          shot('past-shift-new'),
          // Each stage reopens the remembered place: end on the Fila (no GET /session there).
          route(`gestao/fila?date=${today}`),
          see(id('navigation-menu')),
        ],
        ...(index < N07_STAGES.length - 1 ? { after: armPause } : {}),
      };
    });
    phases.at(-1).flow.push(...out);
    return {
      phases,
      async readback() {
        const wire = await proxy.requests();
        await proxy.disarm();
        return { mean: { date: today, value: report.meanVariance, text: meanText }, wire };
      },
    };
  },
};

/* N08: a release build, run by native-release-proof.mjs and verified by check-account-proof.mjs. */
/**
 * N08 builds the staging profile with synthetic settings (never a real identifier or domain; the API
 * is never reached) and these version numbers, so the screen must show exactly this environment.
 */
export const N08_EXPECTED = {
  environment: 'Homologação',
  build: {
    LOTO_APP_ENV: 'staging',
    LOTO_APP_ID: 'br.com.example.lotero.staging',
    LOTO_APP_VERSION: '1.0.8',
    LOTO_BUILD_NUMBER: '8',
    EXPO_PUBLIC_ACCOUNT_LINK_HOST: 'staging.lotero.example.com',
    EXPO_PUBLIC_API_BASE_URL: 'https://api-staging.lotero.example.com',
  },
};

export const contractJourneys = {
  'N01-deactivated-product': N01,
  'N02-cancel-invitation': N02,
  'N03-twin-branches': N03,
  'N04-coded-refusals': N04,
  'N05-past-shift': N05,
  'N06-lost-creates': N06,
  'N07-visual-defects': N07,
};
export const contractMatrix = ['N01', 'N02', 'N03', 'N04', 'N05', 'N06', 'N07', 'N08'];
