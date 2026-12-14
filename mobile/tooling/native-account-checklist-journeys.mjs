import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { prepareChecklistOwner, waitForAccountMail } from './native-account-fixture.mjs';
import {
  hide,
  id,
  input,
  label,
  login,
  scrollTo,
  see,
  signOut,
  tap,
} from './native-account-flow.mjs';
import { accountTransport } from './native-account-transport.mjs';
import { client } from './native-report-lib.mjs';

const queue = { openLink: { link: 'lotero://gestao/fila' } };
const checklist = id('owner-checklist');
const finish = [...signOut, see(id('login-email'))];

function checked(response, status) {
  assert.equal(response.status, status);
  return response.body;
}

async function branchSession(request, actor, branchId) {
  const credentials = { email: actor.email, password: actor.password };
  const { responseToken } = checked(await request('POST', '/user/login', credentials), 200);
  const scope = checked(
    await request('POST', '/branch/session', { branchId }, responseToken.token),
    200,
  );
  return {
    call: (method, route, body) => request(method, route, body, scope.token),
    async close() {
      checked(
        await request(
          'POST',
          '/user/logout',
          { refreshToken: responseToken.refreshToken },
          responseToken.token,
        ),
        204,
      );
    },
  };
}

export async function prepareChecklistScenario(state) {
  const owner = await prepareChecklistOwner(state);
  const request = client(state.apiUrl);
  const setup = await branchSession(request, owner, owner.branchId);
  const suffix = randomBytes(5).toString('hex');
  const verifier = {
    email: `m11-checklist-reader-${suffix}@example.invalid`,
    password: randomBytes(15).toString('base64url'),
  };
  checked(await setup.call('POST', '/invitation', { email: verifier.email, role: 'Admin' }), 201);
  const mail = await waitForAccountMail(state, verifier.email, 'invitation');
  checked(
    await request('POST', '/invitation/register', {
      token: mail.token,
      name: 'Conferência M11',
      password: verifier.password,
    }),
    201,
  );
  const { operators } = checked(await setup.call('GET', '/operator'), 200);
  const { accounts } = checked(await setup.call('GET', '/account'), 200);
  assert.equal(operators.length, 1);
  assert.ok(!accounts.some((row) => row.type === 'Terminal'));
  await setup.close();
  return {
    owner,
    operatorId: operators[0].id,
    name: 'Caixa M11 ' + suffix,
    reader: () => branchSession(request, verifier, owner.branchId),
  };
}

async function terminalFacts(reader, fixture) {
  const { accounts } = checked(await reader.call('GET', '/account'), 200);
  const terminals = accounts.filter((row) => row.type === 'Terminal' && row.name === fixture.name);
  assert.equal(terminals.length, 1);
  const [terminal] = terminals;
  assert.ok(accounts.some((row) => row.id === terminal.tabAccountId && row.type === 'Tab'));
  const { operatorAccounts } = checked(
    await reader.call('GET', `/operator/${fixture.operatorId}/accounts`),
    200,
  );
  return { terminal, operatorAccounts };
}

const signedOwner = (fixture, platform) => [
  ...login(fixture.owner.email, fixture.owner.password, platform),
  queue,
  scrollTo(label('Configuração inicial(?: concluída)?')),
  see(checklist),
];

export const checklistJourneys = {
  'A18-setup-status': {
    assertions: [
      'initial-terminal-missing',
      'terminal-listed',
      'exact-terminal-assigned',
      'complete-collapsed',
      'show-after-hiding',
    ],
    checks: ['setup'],
    async prepare(state, platform) {
      const fixture = await prepareChecklistScenario(state);
      let terminalId;
      return {
        phases: [
          {
            flow: [
              ...signedOwner(fixture, platform),
              see(label('Abrir terminais'), 'initial-terminal-missing'),
              tap(label('Abrir terminais')),
              see(id('account-new-Terminal')),
              tap(id('account-new-Terminal')),
              see(id('account-editor')),
              ...input(id('account-name'), fixture.name),
              platform === 'ios' ? tap(id('Return')) : hide,
              tap(id('account-save')),
              see(label(fixture.name), 'terminal-listed'),
            ],
            async after() {
              const reader = await fixture.reader();
              const { terminal, operatorAccounts } = await terminalFacts(reader, fixture);
              assert.equal(operatorAccounts.length, 0);
              terminalId = terminal.id;
              await reader.close();
            },
          },
          {
            get flow() {
              const assignment = id('assignment-row-' + terminalId);
              return [
                queue,
                scrollTo(label('Abrir terminal para cada operador')),
                tap(label('Abrir terminal para cada operador')),
                tap(id('assignment-operator')),
                tap(id('assignment-operator-option-' + fixture.operatorId)),
                see(id('assignment-add')),
                tap(id('assignment-add')),
                see(id('assignment-command-add')),
                tap(id('assignment-account-choice')),
                tap(id('assignment-account-choice-option-' + terminalId)),
                tap(label('Atribuir conta')),
                see(assignment, 'exact-terminal-assigned'),
                queue,
                see(label('Configuração inicial concluída'), 'complete-collapsed'),
                scrollTo(label('Ocultar neste dispositivo')),
                tap(label('Ocultar neste dispositivo')),
                see(label('Mostrar configuração inicial')),
                tap(label('Mostrar configuração inicial')),
                scrollTo(label('Configuração inicial(?: concluída)?')),
                see(checklist, 'show-after-hiding'),
                ...finish,
              ];
            },
          },
        ],
        async readback() {
          const reader = await fixture.reader();
          const { terminal, operatorAccounts } = await terminalFacts(reader, fixture);
          assert.equal(terminal.id, terminalId);
          assert.deepEqual(
            operatorAccounts.map((row) => row.accountId),
            [terminal.id],
          );
          await reader.close();
          return {
            setup: {
              terminalId: terminal.id,
              tabId: terminal.tabAccountId,
              operatorId: fixture.operatorId,
              grants: 1,
            },
          };
        },
      };
    },
  },
  'A18-open-return': {
    assertions: ['opening-resolver', 'read-back-checklist'],
    checks: ['opening'],
    async prepare(state, platform) {
      const fixture = await prepareChecklistScenario(state);
      const reader = await fixture.reader();
      const terminal = checked(
        await reader.call('POST', '/account/terminal', {
          name: fixture.name,
          createTabAccount: true,
        }),
        201,
      );
      checked(
        await reader.call('POST', `/operator/${fixture.operatorId}/accounts`, {
          accountId: terminal.id,
        }),
        200,
      );
      await reader.close();
      const opening = label('Conferir abertura');
      const complete = label('Configuração inicial concluída');
      return {
        phases: [
          {
            flow: [
              ...signedOwner(fixture, platform),
              see(complete),
              scrollTo(label('Ver configuração e equipe')),
              tap(label('Ver configuração e equipe')),
              scrollTo(opening),
              tap(opening),
              see(id('open-start')),
              see(label('Não há abertura registrada para este caixa.'), 'opening-resolver'),
              tap(label('Voltar para [Ff]ila de trabalho')),
              see(checklist, 'read-back-checklist'),
              ...finish,
            ],
          },
        ],
        async readback() {
          const authority = await fixture.reader();
          const facts = checked(
            await authority.call('GET', `/session/opening-proposal?accountId=${terminal.id}`),
            200,
          );
          assert.equal(facts.accountId, terminal.id);
          assert.equal(facts.isMissing, true);
          assert.ok(!facts.activeSessionId);
          await authority.close();
          return { opening: { accountId: terminal.id, isMissing: true, activeSessionId: null } };
        },
      };
    },
  },
  'A18-independent-failure': {
    transport: true,
    assertions: ['account-read-unknown', 'operator-read-success', 'account-read-recovered'],
    checks: ['wire'],
    verifyReadback({ wire }) {
      const failed = wire.find(
        (row) => row.method === 'GET' && row.path === '/account' && row.status === 503,
      );
      assert.ok(failed && failed.fault === 'fail-read');
      assert.ok(
        wire.some((row) => row.method === 'GET' && row.path === '/operator' && row.status === 200),
      );
      assert.ok(
        wire.some(
          (row) =>
            row.method === 'GET' &&
            row.path === '/account' &&
            row.status === 200 &&
            row.at > failed.at,
        ),
      );
      assert.ok(
        !wire.some(
          (row) => row.method !== 'GET' && ['account', 'operator'].includes(row.path.split('/')[1]),
        ),
      );
    },
    async prepare(state, platform) {
      const fixture = await prepareChecklistScenario(state);
      const proxy = accountTransport(state, platform);
      await proxy.arm('fail-read', 'GET', '^/account$', 8);
      const retry = label('Verificar novamente');
      return {
        phases: [
          {
            flow: [
              ...signedOwner(fixture, platform),
              see(label('Não foi possível verificar'), 'account-read-unknown'),
              scrollTo(label('Operadores')),
              see(label('Concluído'), 'operator-read-success'),
            ],
            after: () => proxy.disarm(),
          },
          {
            flow: [
              tap({ text: retry.text, index: 0 }),
              scrollTo(label('Terminais')),
              see(label('Pendente'), 'account-read-recovered'),
              ...finish,
            ],
          },
        ],
        async readback() {
          return { wire: await proxy.requests() };
        },
      };
    },
  },
};
