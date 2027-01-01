import { userStorage } from './native-account-storage.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  accountAdmin,
  registerFixture,
  issueAccountInvitation,
} from './native-account-fixture.mjs';
import { accountTransport } from './native-account-transport.mjs';
import { client } from './native-report-lib.mjs';
import { id, label, login, see, signOut, tap, hide, reveal } from './native-account-flow.mjs';
import { world, sessionAs } from './native-contract-journeys.mjs';

const press = (selector, os) => [reveal(selector, os), tap(selector)];
const profile = [tap(id('session-menu')), tap(label('Minha conta')), see(id('profile-name'))];
const leave = [
  ...signOut,
  { tapOn: { text: 'Sair e manter os dados', optional: true } },
  see(id('login-email')),
];
const enter = (actor, os) => [
  ...login(actor.email, actor.password, os),
  see(id('navigation-menu')),
];
const page = (os) => [...profile, ...press(id('profile-delete'), os)];
const proof = (password, os) => [
  ...press(id('delete-password'), os),
  { inputText: password },
  os === 'ios' ? tap(label('Confirme sua identidade')) : hide,
  ...press(id('delete-continue'), os),
];
const submit = (actor, os) => [
  ...page(os),
  ...proof(actor.password, os),
  ...press(id('delete-final'), os),
];
const done = (name) => [see(label('.*Conta excluída.*'), name), see(id('login-email'))];
async function read(state, route) {
  const admin = await accountAdmin(state);
  const result = await admin.request('GET', route, undefined, admin.token);
  assert.equal(result.status, 200);
  return result.body;
}
async function history(state, actor) {
  const row = await read(state, '/invitation/' + actor.invitation);
  assert.equal(row.id, actor.invitation);
  return { id: row.id, erased: row.recipientErased };
}
const writes = (wire, path) => wire.filter((e) => e.method === 'POST' && e.path === path);
const deletions = (wire) => writes(wire, '/user/delete-account');
const checkDeleted = ({ wire, invitation }) => {
  assert.equal(invitation.erased, true);
  assert.match(invitation.id, /^[a-f0-9-]{36}$/i);
  assert.deepEqual(
    deletions(wire).map((e) => e.status),
    [204],
  );
  assert.equal(deletions(wire)[0].bodyDigest, null);
};
function journey(assertions, prepare, verify) {
  return {
    transport: true,
    assertions,
    checks: ['facts'],
    verifyReadback: ({ facts }, flow, os) => verify(facts, flow, os),
    async prepare(state, os) {
      const proxy = accountTransport(state, os);
      await proxy.disarm();
      const run = await prepare(state, os, proxy);
      return {
        phases: run.phases,
        async readback() {
          const facts = await run.read();
          const wire = await proxy.requests();
          await proxy.disarm();
          return { facts: { ...facts, wire } };
        },
      };
    },
  };
}
const password = journey(
  ['deleted', 'new-person'],
  async (state, os) => {
    const old = await registerFixture(state, 'd01', 'Cadastro anterior');
    const again = [];
    let userId;
    return {
      phases: [
        {
          flow: [...enter(old, os), ...submit(old, os), ...done('deleted')],
          async after() {
            const fixture = await issueAccountInvitation(
              state,
              'd01new',
              'Member',
              null,
              old.email,
            );
            const result = await client(state.apiUrl)('POST', '/invitation/register', {
              token: fixture.mail.token,
              password: fixture.password,
              name: 'Pessoa nova',
            });
            assert.equal(result.status, 201);
            userId = result.body.userId;
            again.push(
              ...enter(fixture, os),
              ...profile,
              see(label('Pessoa nova'), 'new-person'),
              { assertNotVisible: label('Cadastro anterior') },
              ...leave,
            );
          },
        },
        { flow: again },
      ],
      async read() {
        const members = await read(state, '/branch/users');
        const active = members.branchUsers.filter((r) => r.active && r.email === old.email);
        return {
          invitation: await history(state, old),
          prior: old.userId,
          device: await userStorage(os, old.userId),
          userId,
          active: active.map((r) => r.userId),
        };
      },
    };
  },
  (facts) => {
    checkDeleted(facts);
    assert.equal(facts.device.owned, 0);
    assert.notEqual(facts.prior, facts.userId);
    assert.deepEqual(facts.active, [facts.userId]);
  },
);
function lost(mode) {
  const erased = mode === 'lose';
  const themes = ['light@default', 'dark', 'light', 'dark@default'];
  const capture = (theme) => ({ takeScreenshot: theme + '-receipt' });
  const run = journey(
    ['unknown', 'reopened', 'checked'],
    async (state, os, proxy) => {
      const actor = await registerFixture(state, 'd04', 'Conta D04');
      await proxy.arm(mode, 'POST', '^/user/delete-account$');
      const check = id('delete-check');
      return {
        phases: [
          {
            theme: themes[0],
            flow: [
              ...enter(actor, os),
              ...submit(actor, os),
              see(check, 'unknown'),
              ...(erased ? [capture(themes[0])] : []),
            ],
          },
          ...(erased
            ? themes.slice(1, 3).map((theme) => ({
                theme,
                restart: true,
                flow: [reveal(check, os), see(check), capture(theme)],
              }))
            : []),
          {
            theme: themes[3],
            restart: true,
            flow: [
              see(check, 'reopened'),
              ...(erased ? [capture(themes[3])] : []),
              tap(check),
              ...(erased
                ? done('checked')
                : [
                    see(label('.*Ainda não há confirmação.*'), 'checked'),
                    reveal(check, os),
                    see(check),
                    { assertNotVisible: label('Voltar sem confirmar a exclusão') },
                  ]),
            ],
          },
          ...(erased
            ? []
            : [
                {
                  restart: true,
                  flow: [
                    see(check),
                    tap(check),
                    see(label('.*Ainda não há confirmação.*')),
                    reveal(check, os),
                    see(check),
                  ],
                },
              ]),
        ],
        async read() {
          return { invitation: await history(state, actor) };
        },
      };
    },
    ({ wire, invitation }) => {
      assert.equal(!!invitation.erased, erased);
      const sent = deletions(wire);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].fault, mode);
      if (erased) assert.equal(sent[0].status, 204);
      else assert.equal(sent[0].forwarded, false);
      assert.deepEqual(
        writes(wire, '/user/deletion-receipt').map((r) => r.status),
        erased ? [200] : [200, 200],
      );
    },
  );
  return erased
    ? { ...run, layoutThemes: themes, layoutKeyboard: false, restartStages: [2, 3, 4] }
    : { ...run, restartStages: [2, 3] };
}
function google({ googleFixtureSession, planProvider, readGoogleProfile }) {
  return {
    ...journey(
      ['google-login', 'deleted'],
      async (state, os) => {
        const actor = await issueAccountInvitation(state, 'd02');
        const bootstrap = await googleFixtureSession(state, actor.email, actor);
        await bootstrap.close();
        const original = await readGoogleProfile(state, actor.email);
        assert.equal(original.hasPassword, false);
        await planProvider(state, actor.email, 'success');
        return {
          phases: [
            {
              flow: [
                see(id('login-email')),
                ...press(id('google-sign-in'), os),
                see(id('navigation-menu'), 'google-login'),
                ...page(os),
                ...press(id('delete-continue'), os),
                ...press(id('delete-final'), os),
                ...done('deleted'),
              ],
            },
          ],
          async read() {
            return { invitation: await history(state, actor) };
          },
        };
      },
      (facts) => {
        checkDeleted(facts);
        assert.equal(writes(facts.wire, '/user/google/challenge').length, 2);
        assert.equal(writes(facts.wire, '/user/google/sign-in').length, 1);
      },
    ),
    providerMode: 'provider-fixture',
  };
}
function refused(code, configured = false) {
  const admin = code === 'DELETE_LAST_ADMIN',
    platform = code === 'DELETE_LAST_PLATFORM_OPERATOR';
  return journey(
    ['resolved'],
    async (state, os) => {
      let actor;
      let session;
      let cashbox;
      const request = client(state.apiUrl);
      if (admin) {
        actor = state.users.bia;
        const invite = await issueAccountInvitation(state, 'cross', 'Member', null, actor.email);
        const identity = (await request('POST', '/user/login', actor)).body.responseToken.token;
        assert.ok(
          (await request('POST', '/invitation/accept', { token: invite.mail.token }, identity))
            .status < 300,
        );
      } else if (platform) actor = state.users.operator;
      else {
        const w = await world(state, code === 'DELETE_CUSTODY' ? 'D03C' : 'D03H');
        actor = w.member;
        cashbox = w.cashbox.id;
        const person = await sessionAs(state, actor);
        session = await person.start(w.cashbox.id, w.operator.id);
        if (code === 'DELETE_HANDOVER') {
          const product = (await read(state, '/product')).items.find((p) => p.name === 'Dinheiro');
          await person.count(session, [{ productId: product.id, value: 123 }]);
          await person.conferirAndSubmit(session);
          const a = await accountAdmin(state);
          const grant = await a.request(
            'POST',
            '/operator/' + w.managerOperator.id + '/accounts',
            { accountId: w.cashbox.id },
            a.token,
          );
          assert.ok(grant.status < 300);
          const current = await person.read(session);
          await person.call(
            'POST',
            '/session/' + session + '/handover',
            {
              incomingOperatorId: w.managerOperator.id,
              countRevision: current.body.count.countRevision,
            },
            { 'If-Match': current.etag, 'Idempotency-Key': randomUUID() },
          );
        }
      }
      const next = label(admin ? 'Abrir Membros' : platform ? 'Abrir Suporte' : 'Abrir Meu turno');
      const destination = admin
        ? id('members-tabs')
        : platform
          ? label(
              configured
                ? '.*links.example.invalid/suporte.*'
                : '.*endereço das páginas públicas.*',
            )
          : id('cockpit-context');
      return {
        phases: [
          {
            flow: [
              ...login(actor.email, actor.password, os),
              ...(admin
                ? [
                    see(id('branch-' + state.branches.alfa)),
                    tap(id('branch-' + state.branches.alfa)),
                  ]
                : []),
              see(id('session-menu')),
              ...submit(actor, os),
              ...press(next, os),
              ...(configured ? [{ launchApp: { stopApp: false } }] : []),
              ...(cashbox ? [...press(id('cockpit-choose-' + cashbox), os)] : []),
              reveal(destination, os),
              see(destination, 'resolved'),
              // The branchless operator is inside an identity sheet, without a branch toolbar.
              ...(platform
                ? [
                    ...press(label('Voltar para Minha conta'), os),
                    ...press(label('^Voltar$'), os),
                    see(id('session-menu')),
                  ]
                : []),
              ...leave,
            ],
          },
        ],
        async read() {
          const account = await request('POST', '/user/login', {
            email: actor.email,
            password: actor.password,
          });
          assert.equal(account.status, 200);
          const branches = await request(
            'GET',
            '/branch/my-branches',
            undefined,
            account.body.responseToken.token,
          );
          assert.equal(branches.status, 200);
          return {
            userId: account.body.userId,
            branches: branches.body.branches.map((b) => b.id),
            target: admin ? state.branches.gama : null,
            session: session ? (await read(state, '/session/' + session)).id : null,
          };
        },
      };
    },
    (facts) => {
      assert.match(facts.userId, /^[0-9a-f-]{36}$/i);
      assert.deepEqual(
        deletions(facts.wire).map((r) => [r.status, r.errorCode]),
        [[409, code]],
      );
      if (admin) {
        assert.ok(facts.branches.includes(facts.target));
        const changes = writes(facts.wire, '/branch/session');
        assert.notEqual(changes[0].branchId, facts.target);
        assert.equal(changes.at(-1).branchId, facts.target);
        assert.equal(changes.at(-1).status, 200);
      } else if (platform) assert.deepEqual(facts.branches, []);
      else assert.match(facts.session, /^[0-9a-f-]{36}$/i);
    },
  );
}
const route = (path) => ({ openLink: { link: 'lotero://' + path } });
const up = (selector) => ({
  scrollUntilVisible: { element: selector, direction: 'UP', timeout: 60000 },
});
const fill = (field, text, os) => [
  ...press(id(field), os),
  { inputText: text },
  os !== 'ios'
    ? hide
    : field.startsWith('create-')
      ? { swipe: { start: '50%, 30%', end: '50%, 92%', duration: 700 } }
      : { pressKey: 'Enter' },
];
async function bank(state, os, tag) {
  const actor = await registerFixture(state, tag, 'Gerente ' + tag, 'Manager');
  const { accountId, transactionTypeId, operatorId } = state.transaction;
  const date = (await read(state, '/branch/current')).branchLocalDate;
  const name = 'Teste ' + randomUUID().slice(0, 8);
  const type = (await read(state, '/transaction-type')).items.find(
    (r) => r.id === transactionTypeId,
  );
  const operator = (await read(state, '/operator')).operators.find((o) => o.id === operatorId);
  const picker = (field, value, query) => [
    ...press(id(field), os),
    ...(query ? [tap(id(field + '-search')), { inputText: query }] : []),
    see(id(field + '-option-' + value)),
    tap(id(field + '-option-' + value)),
  ];
  return {
    actor,
    name,
    flow: [
      ...enter(actor, os),
      route('transacoes/nova?accountId=' + accountId),
      see(id('create-type')),
      ...picker('create-type', transactionTypeId, type.name.slice(0, 4)),
      // On the SE, closing the searchable picker can leave Valor underneath the fixed toolbar.
      // Return to the top of the form before targeting the amount.
      ...(os === 'ios'
        ? [
            { swipe: { start: '50%, 30%', end: '50%, 92%', duration: 700 } },
            up(id('create-type')),
            see(id('create-value')),
            tap(id('create-value')),
          ]
        : press(id('create-value'), os)),
      { eraseText: 20 },
      { inputText: '1234' },
      os === 'ios' ? { pressKey: 'Enter' } : hide,
      ...fill('create-description', name, os),
      ...picker('create-operator', operatorId, operator.name.slice(0, 5)),
      reveal(id('create-preview'), os),
      reveal(id('create-save'), os),
    ],
    async matches() {
      const list = await read(
        state,
        '/transaction?AccountId=' +
          accountId +
          '&DateFrom=' +
          date +
          '&DateTo=' +
          date +
          '&PageSize=100',
      );
      return list.items.filter((t) => t.description === name).map((t) => t.id);
    },
  };
}
const pending = journey(
  ['unknown', 'draft', 'blocked'],
  async (state, os, proxy) => {
    const b = await bank(state, os, 'd05');
    await proxy.arm('lose', 'POST', '^/transaction$');
    const warning = label('.*Há uma operação sem resultado confirmado.*');
    const draft = label('.*Rascunhos que serão apagados.*');
    return {
      phases: [
        {
          flow: [
            ...b.flow,
            tap(id('create-save')),
            up(id('create-intent-uncertain')),
            see(id('create-intent-uncertain'), 'unknown'),
            ...page(os),
            reveal(draft, os),
            see(draft, 'draft'),
            reveal(warning, os),
            see(warning, 'blocked'),
            { assertNotVisible: id('delete-continue') },
            { assertNotVisible: id('delete-password') },
            { assertNotVisible: id('delete-final') },
            ...leave,
          ],
        },
      ],
      read: async () => ({ ids: await b.matches() }),
    };
  },
  ({ wire, ids }) => {
    assert.equal(ids.length, 1);
    assert.equal(deletions(wire).length, 0);
    assert.deepEqual(
      writes(wire, '/transaction').map((e) => e.fault),
      ['lose'],
    );
  },
);
const draft = journey(
  ['named', 'deleted'],
  async (state, os) => {
    const b = await bank(state, os, 'd05draft');
    const name = label('.*Nova transação.*');
    let before;
    return {
      phases: [
        {
          flow: [...b.flow, ...page(os), reveal(name, os), see(name, 'named')],
          async after() {
            before = await userStorage(os, b.actor.userId);
          },
        },
        {
          flow: [
            ...proof(b.actor.password, os),
            ...press(id('delete-final'), os),
            ...done('deleted'),
          ],
        },
      ],
      read: async () => ({
        before,
        device: await userStorage(os, b.actor.userId),
        invitation: await history(state, b.actor),
        ids: await b.matches(),
      }),
    };
  },
  (facts) => {
    checkDeleted(facts);
    assert.ok(facts.before.drafts > 0);
    assert.equal(facts.before.marked, 0);
    assert.equal(facts.before.operations, 0);
    assert.equal(facts.device.owned, 0);
    assert.deepEqual(facts.ids, []);
    assert.equal(writes(facts.wire, '/transaction').length, 0);
  },
);
const pages = ['privacidade', 'suporte', 'excluir-conta'];
function links(configured) {
  const names = ['login', 'profile'].flatMap((place) => pages.map((p) => place + '-' + p));
  return journey(
    names,
    async (state, os) => {
      const actor = await registerFixture(state, 'd06', 'Links');
      const check = (place) =>
        pages.flatMap((p) => {
          const confirmation = configured
            ? label('.*links.example.invalid/' + p + '.*')
            : label('.*endereço das páginas públicas não está configurado.*');
          return [
            ...press(id('public-' + p), os),
            ...(configured ? [{ launchApp: { stopApp: false } }] : []),
            reveal(confirmation, os),
            see(confirmation, place + '-' + p),
            up(id('public-privacidade')),
          ];
        });
      return {
        phases: [
          {
            flow: [
              see(id('login-email')),
              ...check('login'),
              up(id('login-email')),
              ...enter(actor, os),
              ...profile,
              ...check('profile'),
              ...leave,
            ],
          },
        ],
        async read() {
          const members = (await read(state, '/branch/users')).branchUsers;
          return { active: members.some((m) => m.userId === actor.userId && m.active) };
        },
      };
    },
    ({ active, wire }, flow) => {
      assert.equal(active, true);
      assert.equal(deletions(wire).length, 0);
      for (const p of pages)
        assert.equal(flow.filter((item) => item.tapOn?.id === 'public-' + p).length, 2);
    },
  );
}
// Wait against the observed branch issuance on the one-minute stack, leaving the native editor open.
async function age(proxy, elapsed = 47000) {
  const issuance = writes(await proxy.requests(), '/branch/session').at(-1);
  assert.equal(issuance.status, 200);
  const remaining = Date.parse(issuance.at) + elapsed - Date.now();
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}
function rotated(wire, path, method = 'POST') {
  const attempts = wire.filter((r) => r.method === method && r.path === path);
  assert.equal(attempts.length, 1);
  const sent = attempts[0];
  assert.ok(sent.status >= 200 && sent.status < 300);
  assert.ok(
    writes(wire, '/user/renew-token').some((r) => r.status === 200 && r.answeredAt < sent.at),
  );
}
const transaction = journey(
  ['registered'],
  async (state, os, proxy) => {
    assert.equal(state.tokenMinutes, 1);
    const b = await bank(state, os, 'd07');
    return {
      phases: [
        { flow: b.flow, after: () => age(proxy) },
        {
          flow: [
            tap(id('create-save')),
            up(id('ledger-receipt')),
            see(id('ledger-receipt'), 'registered'),
            ...leave,
          ],
        },
      ],
      read: async () => ({ ids: await b.matches() }),
    };
  },
  ({ ids, wire }) => {
    assert.equal(ids.length, 1);
    rotated(wire, '/transaction');
  },
);
const close = journey(
  ['confirmed'],
  async (state, os, proxy) => {
    assert.equal(state.tokenMinutes, 1);
    const w = await world(state, 'D07');
    const person = await sessionAs(state, w.member);
    const session = await person.start(w.cashbox.id, w.operator.id);
    const product = (await read(state, '/product')).items.find((p) => p.name === 'Dinheiro');
    const field = id('close-input-' + product.id);
    return {
      phases: [
        {
          flow: [
            ...enter(w.member, os),
            route('fechamentos/' + session),
            see(id('close-context')),
            reveal(field, os),
          ],
          after: () => age(proxy),
        },
        {
          flow: [
            tap(field),
            { inputText: '4500' },
            os === 'ios' ? { pressKey: 'Enter' } : hide,
            reveal(label('.*Salvo às.*|.*Salvo em.*'), os),
            ...press(id('close-conferir-button'), os),
            reveal(id('close-submit-button'), os),
            see(id('close-submit-button'), 'confirmed'),
            ...leave,
          ],
        },
      ],
      async read() {
        const current = await read(state, '/session/' + session);
        return { session, attempt: current.count.confirmedAttempt?.id };
      },
    };
  },
  ({ wire, session, attempt }) => {
    assert.match(attempt, /^[0-9a-f-]{36}$/i);
    rotated(wire, '/session/' + session + '/items', 'PUT');
    rotated(wire, '/session/' + session + '/conferir');
  },
);
async function demote(state, member) {
  const a = await accountAdmin(state);
  const result = await a.request(
    'PUT',
    '/branch/users/' + member.id + '/role',
    { role: 'Member' },
    a.token,
  );
  assert.equal(result.status, 200);
}
const changedTransaction = journey(
  ['changed'],
  async (state, os, proxy) => {
    assert.equal(state.tokenMinutes, 1);
    const b = await bank(state, os, 'd07role');
    const roster = async () =>
      (await read(state, '/branch/users')).branchUsers.find((m) => m.userId === b.actor.userId);
    const member = await roster();
    assert.equal(member.role, 'Manager');
    let device, changedAt;
    return {
      phases: [
        {
          flow: b.flow,
          async after() {
            if (os === 'ios') {
              // The iOS driver starts a new process per phase. Wait out the periodic
              // profile check, then start the driver before the next expiry window.
              const previous = writes(await proxy.requests(), '/branch/session').at(-1);
              for (let i = 0; i < 110; i++) {
                const latest = writes(await proxy.requests(), '/branch/session').at(-1);
                if (latest.at !== previous.at && latest.status === 200) break;
                await new Promise((resolve) => setTimeout(resolve, 1000));
              }
              await age(proxy, 39000);
            } else await age(proxy);
            // Hold the renewal answer so the new branch session sees the role change.
            await proxy.arm('delay', 'POST', '^/user/renew-token$', 1, 15000);
          },
        },
        {
          flow: [tap(id('create-save'))],
          async after() {
            for (let i = 0; i < 60; i++) {
              if (
                writes(await proxy.requests(), '/user/renew-token').some(
                  (r) => r.fault === 'delay' && !r.answeredAt,
                )
              ) {
                await demote(state, member);
                changedAt = new Date().toISOString();
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            throw new Error('No renewal in progress during transaction submission');
          },
        },
        {
          flow: [
            see(label('.*Seu acesso nesta filial mudou.*'), 'changed'),
            tap(label('Entendi a mudança de acesso')),
            see(id('navigation-menu')),
          ],
          async after() {
            device = await userStorage(os, b.actor.userId);
          },
        },
        { flow: leave },
      ],
      read: async () => ({
        role: (await roster()).role,
        changedAt,
        device,
        ids: await b.matches(),
      }),
    };
  },
  ({ role, wire, changedAt, device, ids }) => {
    assert.equal(role, 'Member');
    assert.equal(writes(wire, '/transaction').length, 0);
    assert.ok(
      writes(wire, '/user/renew-token').some(
        (r) =>
          r.fault === 'delay' && r.status === 200 && r.at <= changedAt && changedAt < r.answeredAt,
      ),
    );
    assert.deepEqual(ids, []);
    assert.ok(device.drafts > 0);
    assert.equal(device.marked, 0);
    assert.equal(device.operations, 0);
  },
);
function administrative(mode) {
  return journey(
    [mode],
    async (state, os, proxy) => {
      assert.equal(state.tokenMinutes, 1);
      const actor = await registerFixture(state, 'd07', 'Gestor', 'Manager');
      const name = 'Nome ' + randomUUID().slice(0, 8);
      const roster = async () =>
        (await read(state, '/branch/users')).branchUsers.find((m) => m.userId === actor.userId);
      const member = await roster();
      const save = id('operator-save');
      const prepare = [
        ...enter(actor, os),
        route('gestao/operadores'),
        up(id('operator-new')),
        tap(id('operator-new')),
        ...fill('operator-name', name, os),
        reveal(save, os),
      ];
      const retry = mode === 'refused';
      const sent = mode === 'saved' || retry;
      const changed = mode === 'changed';
      const marker = changed
        ? label('.*Seu acesso nesta filial mudou.*')
        : sent
          ? id('operator-new')
          : label('Verificar sessão');
      return {
        phases: [
          {
            flow: prepare,
            async after() {
              await age(proxy);
              if (retry) await proxy.arm('omit-access', 'POST', '^/operator$');
              else if (changed) await demote(state, member);
              else if (!sent) await proxy.arm('drop-before', 'POST', '^/user/renew-token$');
            },
          },
          {
            flow: [
              tap(save),
              ...(retry ? [see(label('.*Nada foi salvo.*')), see(label(name)), tap(save)] : []),
              ...(sent ? [up(marker)] : []),
              see(marker, mode),
              ...(changed
                ? [tap(label('Entendi a mudança de acesso')), see(id('navigation-menu'))]
                : []),
              ...(!sent && !changed
                ? [tap(marker), see(id('operator-name')), see(label(name)), tap(label('Cancelar'))]
                : []),
              ...leave,
            ],
          },
        ],
        async read() {
          return {
            role: (await roster()).role,
            matches: (await read(state, '/operator')).operators
              .filter((row) => row.name === name)
              .map((row) => row.id),
          };
        },
      };
    },
    ({ role, matches, wire }) => {
      assert.equal(role, mode === 'changed' ? 'Member' : 'Manager');
      if (mode === 'refused') {
        assert.equal(matches.length, 1);
        const attempts = writes(wire, '/operator');
        assert.deepEqual(
          attempts.map((r) => r.status),
          [401, 201],
        );
        assert.equal(attempts[0].bodyDigest, attempts[1].bodyDigest);
        return;
      }
      assert.equal(matches.length, mode === 'saved' ? 1 : 0);
      if (mode === 'saved') rotated(wire, '/operator');
      else {
        assert.equal(writes(wire, '/operator').length, 0);
        const renewals = writes(wire, '/user/renew-token');
        if (mode === 'failed') assert.ok(renewals.some((r) => r.forwarded === false));
        else assert.ok(renewals.some((r) => r.status === 200));
      }
    },
  );
}
export function deletionJourneys(helpers) {
  return {
    'D-layout': layout(['light@default', 'dark@default', 'light', 'dark']),
    'D-layout-large': layout(['light', 'dark']),
    'D01-password': password,
    'D02-google': google(helpers),
    'D03-admin': refused('DELETE_LAST_ADMIN'),
    'D03-support': refused('DELETE_LAST_PLATFORM_OPERATOR', true),
    'D03-platform': refused('DELETE_LAST_PLATFORM_OPERATOR'),
    'D03-custody': refused('DELETE_CUSTODY'),
    'D03-handover': refused('DELETE_HANDOVER'),
    'D04-after': lost('lose'),
    'D04-before': lost('drop-before'),
    'D05-draft': draft,
    'D05-pending': pending,
    'D06-configured': links(true),
    'D06-absent': links(false),
    'D07-transaction': transaction,
    'D07-close': close,
    'D07-admin': administrative('saved'),
    'D07-refusal': administrative('refused'),
    'D07-role-transaction': changedTransaction,
    'D07-role': administrative('changed'),
    'D07-renewal-failed': administrative('failed'),
  };
}

function layout(themes) {
  return {
    ...journey(
      themes.map((stage) => stage + '-decision'),
      async (state, os) => {
        const actor = await registerFixture(state, 'visual', 'Conta de revisão', 'Manager');
        const former = await registerFixture(state, 'former', 'Cadastro encerrado');
        const api = client(state.apiUrl);
        const identity = (
          await api('POST', '/user/login', { email: former.email, password: former.password })
        ).body.responseToken.token;
        const erased = await api(
          'POST',
          '/user/delete-account',
          { receipt: randomUUID(), currentPassword: former.password },
          identity,
        );
        assert.equal(erased.status, 204);
        const phases = themes.map((theme) => {
          const shot = (part) => ({ takeScreenshot: theme + '-' + part });
          return {
            theme,
            flow: [
              see(id('login-email')),
              shot('login'),
              reveal(id('public-excluir-conta'), os),
              shot('login-links'),
              up(id('login-email')),
              ...enter(actor, os),
              route('conta'),
              reveal(id('profile-name'), os),
              shot('account'),
              reveal(id('profile-delete'), os),
              shot('account-links'),
              tap(id('profile-delete')),
              reveal(label('O que será excluído'), os),
              shot('delete'),
              reveal(id('delete-continue'), os),
              shot('proof'),
              up(id('delete-password')),
              tap(id('delete-password')),
              { inputText: actor.password },
              os === 'ios' ? tap(id('^Done:?$')) : hide,
              ...press(id('delete-continue'), os),
              reveal(id('delete-final'), os),
              see(id('delete-final'), theme + '-decision'),
              shot('decision'),
              up(label('Cancelar')),
              tap(label('Cancelar')),
              route('gestao/membros?section=convites&status=Accepted'),
              reveal(label('Conta excluída'), os),
              shot('members'),
              ...leave,
            ],
          };
        });
        return { phases, read: async () => ({ invitation: await history(state, former) }) };
      },
      ({ wire, invitation }) => {
        assert.equal(invitation.erased, true);
        assert.equal(deletions(wire).length, 0);
      },
    ),
    layoutThemes: themes,
    layoutKeyboard: false,
  };
}
