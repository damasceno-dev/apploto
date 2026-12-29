import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  accountAdmin,
  issueAccountInvitation,
  prepareAccountDemo,
  registerFixture,
} from './native-account-fixture.mjs';
import { prepareChecklistScenario } from './native-account-checklist-journeys.mjs';
import {
  hide,
  id,
  input,
  label,
  login,
  open,
  scrollTo,
  see,
  signOut,
  tap,
} from './native-account-flow.mjs';
import { client, key } from './native-report-lib.mjs';
import { iosKeyboardKey } from './native-account-layout.mjs';

const themes = ['light', 'dark'];
/** Native detail rows expose label and value together; the proof looks for the same text. */
const sourceDescription = (text) => `(Descrição: )?${text}`;
const views = [
  'login',
  'login-keyboard',
  'forgot',
  'reset',
  'reset-form',
  'invite-summary',
  'invite-methods',
  'invite-form',
  'top-bar',
  'drawer',
  'session-menu',
  'profile',
  'password-change',
  'guided-add',
  'guided-offboard',
  'offboard-invites',
  'operator-list',
  'link-requests',
  'dashboard',
  'dashboard-total',
  'checklist',
  'checklist-optional',
];
const capture = (theme, view) => ({ takeScreenshot: `${theme}-${view}` });
const layoutScroll = (element, options = {}) => ({
  scrollUntilVisible: { element, direction: 'DOWN', timeout: 42000, ...options },
});

export const compactLayout = {
  layoutThemes: themes,
  assertions: themes.flatMap((theme) => [
    `${theme}-reset`,
    `${theme}-invite`,
    `${theme}-offboard`,
    `${theme}-checklist`,
  ]),
  checks: ['fixture-scope'],
  verifyReadback({ 'fixture-scope': scope }, flow, platform) {
    assert.equal(scope.role, 'Member');
    assert.equal(scope.checklistTerminals, 0);
    assert.equal(scope.managerRole, 'Manager');
    assert.ok(scope.operatorName.length > 70);
    assert.deepEqual(
      flow.flatMap((step) => step.takeScreenshot ?? []),
      themes.flatMap((theme) =>
        views
          .filter((view) => platform !== 'ios' || view !== 'login-keyboard')
          .map((view) => `${theme}-${view}`),
      ),
    );
  },
  async prepare(state, platform) {
    const demo = await prepareAccountDemo(state);
    const checklistFixture = await prepareChecklistScenario(state);
    const setup = await accountAdmin(state);
    const request = client(state.apiUrl);
    const name =
      'Atendimento e conferência de movimentações do caixa principal durante o turno de abertura';
    const operator = await setup.request(
      'POST',
      '/operator',
      { name: `${name} ${randomBytes(2).toString('hex')}` },
      setup.token,
    );
    assert.equal(operator.status, 201);
    const operatorId = operator.body.id;
    const pending = await issueAccountInvitation(state, 'compact-long', 'Member', operatorId);
    const route = (path) => ({ openLink: { link: `lotero://${path}` } });
    const choice = (title) => [scrollTo(label(title)), tap(label(title))];
    const finish = [...signOut, see(id('login-email'))];
    const enter = (actor) => {
      const email = id('login-email');
      const password = id('login-password');
      const submit = id('login-submit');
      // At the largest iOS text size the password field sits behind the keyboard, and Maestro's
      // hideKeyboard is unreliable there. Return on the e-mail lowers the keyboard (and moves focus),
      // uncovering the password; Return on the password submits.
      if (platform === 'ios')
        return [
          scrollTo(email),
          ...input(email, actor.email),
          { pressKey: 'Enter' },
          // Return focuses the password, but the simulator lowers the keyboard: tap the uncovered field.
          scrollTo(password),
          ...input(password, actor.password),
          { pressKey: 'Enter' },
          { tapOn: { text: 'Not Now', optional: true } },
          see(id('navigation-menu')),
        ];
      return [
        scrollTo(email),
        ...input(email, actor.email),
        hide,
        scrollTo(password),
        ...input(password, actor.password),
        hide,
        scrollTo(submit),
        tap(submit),
        see(id('navigation-menu')),
      ];
    };
    const closeDrawer = platform === 'ios' ? tap(label('Fechar')) : { back: {} };
    return {
      phases: themes.flatMap((theme) => {
        const shot = (view) => capture(theme, view);
        const focusPassword = [
          see(id('login-email')),
          shot('login'),
          scrollTo(id('login-password')),
          tap(id('login-password')),
        ];
        const accountScreens = [
          ...choice('Esqueci minha senha'),
          see(label('Recuperar acesso')),
          shot('forgot'),
          ...choice('Voltar para entrar'),
          see(id('login-email')),
          open(demo.reset.mail),
          see(label('Definir nova senha'), `${theme}-reset`),
          shot('reset'),
          scrollTo(id('account-repeat-password')),
          shot('reset-form'),
          ...choice('Voltar para entrar'),
          see(id('login-email')),
          open(pending.mail),
          see(label('^Convite$'), `${theme}-invite`),
          see(label('Você foi convidado para .*')),
          shot('invite-summary'),
          scrollTo(label('Criar conta com senha')),
          shot('invite-methods'),
          tap(label('Criar conta com senha')),
          scrollTo(id('invitation-name')),
          shot('invite-form'),
          ...choice('^Voltar$'),
          see(id('login-email')),
          ...enter(demo.manager),
          shot('top-bar'),
          tap(id('navigation-menu')),
          see(label('^Menu$')),
          shot('drawer'),
          closeDrawer,
          tap(id('session-menu')),
          see(label('Sua conta')),
          shot('session-menu'),
          ...choice('Minha conta'),
          see(label('Dados da conta')),
          shot('profile'),
          ...choice('Alterar senha'),
          layoutScroll(id('account-current-password')),
          shot('password-change'),
          route('gestao/funcionarios/novo'),
          layoutScroll(id('team-operator-name')),
          shot('guided-add'),
          route(`gestao/funcionarios/${operatorId}/desligar`),
          layoutScroll(label('Sem login nesta lotérica')),
          see(label('Sem login nesta lotérica'), `${theme}-offboard`),
          shot('guided-offboard'),
          ...choice('Continuar para convites'),
          // The invitation row can be taller than the compact iOS viewport at maximum text size.
          layoutScroll(
            id(`offboard-invitation-${pending.invitation}`),
            platform === 'ios' ? { visibilityPercentage: 25 } : {},
          ),
          shot('offboard-invites'),
          route('gestao/operadores'),
          platform === 'ios'
            ? layoutScroll(id(`operator-row-${operatorId}`), { visibilityPercentage: 20 })
            : scrollTo(id(`operator-edit-${operatorId}`)),
          shot('operator-list'),
          route('gestao/operadores?section=solicitacoes'),
          layoutScroll(
            label('Solicitações de vínculo'),
            platform === 'ios' ? { visibilityPercentage: 30 } : {},
          ),
          shot('link-requests'),
          route('relatorios/dashboard'),
          layoutScroll(id('dashboard-filters')),
          shot('dashboard'),
          layoutScroll(
            label('Para conferir hoje: .*'),
            platform === 'ios'
              ? { timeout: 90000, visibilityPercentage: 50, centerElement: true }
              : {},
          ),
          shot('dashboard-total'),
          ...finish,
          ...enter(checklistFixture.owner),
          layoutScroll(label('Configuração inicial')),
          see(label('Configuração inicial'), `${theme}-checklist`),
          shot('checklist'),
          // The checklist is long at the largest size and iOS reads the whole screen at every
          // scroll step: from where the previous search stops, 23 s was one step short.
          layoutScroll(label('Conforme o uso'), platform === 'ios' ? { timeout: 90000 } : {}),
          shot('checklist-optional'),
          ...finish,
        ];
        return platform === 'ios'
          ? [
              { theme, flow: [...focusPassword, see(id(iosKeyboardKey))] },
              { theme, flow: accountScreens },
            ]
          : [{ theme, flow: [...focusPassword, shot('login-keyboard'), hide, ...accountScreens] }];
      }),
      async readback() {
        const reader = await accountAdmin(state);
        const checklist = await checklistFixture.reader();
        const [preview, roster, accounts] = await Promise.all([
          request('POST', '/invitation/preview', { token: pending.mail.token }),
          reader.request('GET', '/branch/users', undefined, reader.token),
          checklist.call('GET', '/account'),
        ]);
        await checklist.close();
        for (const result of [preview, roster, accounts]) assert.equal(result.status, 200);
        const manager = roster.body.branchUsers.find((row) => row.userId === demo.manager.userId);
        return {
          'fixture-scope': {
            operatorId,
            operatorName: preview.body.operatorName,
            role: preview.body.role,
            managerRole: manager?.role,
            checklistTerminals: accounts.body.accounts.filter((row) => row.type === 'Terminal')
              .length,
          },
        };
      },
    };
  },
};

export const dayAndReports = {
  assertions: [
    'cashbox-opened',
    'blind-count-saved',
    'native-count-confirmed',
    'member-cannot-open-management',
    'manager-queue-date',
    'report-opened-exact-source',
    'report-returned-to-source-row',
  ],
  checks: ['cash-count', 'report-source'],
  verifyReadback({ 'cash-count': count, 'report-source': report }, flow) {
    assert.equal(count.opening, 0);
    assert.equal(count.closing, 12.34);
    assert.equal(count.accountId, count.openedAccountId);
    assert.equal(report.value, 19.75);
    assert.equal(report.reportedOperator, report.recordedByOperator);
    assert.ok(flow.some((step) => step.tapOn?.id === `ledger-open-${report.transactionId}`));
    assert.ok(
      flow.some(
        (step) => step.extendedWaitUntil?.visible.text === sourceDescription(report.description),
      ),
    );
  },
  async prepare(state, platform) {
    const owner = await accountAdmin(state);
    const call = async (method, route, body, status = 200, headers) => {
      const response = await owner.request(method, route, body, owner.token, headers);
      assert.equal(response.status, status);
      return response.body;
    };
    const business = await call('GET', '/branch/current');
    const date = business.branchLocalDate;
    const suffix = randomBytes(4).toString('hex');
    const cashier = await registerFixture(state, 'report-day-cashier', 'Operador M11');
    const manager = await registerFixture(state, 'report-day-manager', 'Gerente M11', 'Manager');
    const physical = await call('POST', '/terminal', { name: `Terminal ${suffix}` }, 201);
    const cashbox = await call(
      'POST',
      '/account/terminal',
      {
        name: `Caixa ${suffix}`,
        terminalId: physical.id,
        createTabAccount: true,
      },
      201,
    );
    const operator = await call(
      'POST',
      '/operator',
      { name: `Operador ${suffix}`, userId: cashier.userId },
      201,
    );
    await call('POST', `/operator/${operator.id}/accounts`, { accountId: cashbox.id });
    const catalog = await call('GET', '/product');
    const money = catalog.items.find((product) => product.name === 'Dinheiro');
    assert.ok(money);
    const description = `Movimento M11 ${suffix}`;
    const bank = state.transaction.accountId;
    const transaction = await call(
      'POST',
      '/transaction',
      {
        date,
        value: 19.75,
        description,
        accountId: bank,
        transactionTypeId: state.transaction.transactionTypeId,
        recordedByOperatorId: operator.id,
      },
      201,
      key(),
    );
    const row = id(`ledger-row-${transaction.id}`);
    const source = id(`ledger-open-${transaction.id}`);
    const queue = { openLink: { link: `lotero://gestao/fila?date=${date}` } };
    const day = { openLink: { link: 'lotero://turno/hoje' } };
    const count = id(`close-input-${money.id}`);
    const back =
      platform === 'ios'
        ? { swipe: { start: '1%, 50%', end: '80%, 50%', duration: 400 } }
        : { back: {} };
    const pressVisible = (value) => [scrollTo(id(value)), tap(id(value))];
    const summaries = async () => {
      const reader = await accountAdmin(state);
      const filter = `dateFrom=${date}&dateTo=${date}`;
      const [list, exact, report] = await Promise.all([
        reader.request(
          'GET',
          `/session?AccountId=${cashbox.id}&DateFrom=${date}&DateTo=${date}`,
          undefined,
          reader.token,
        ),
        reader.request('GET', `/transaction/${transaction.id}`, undefined, reader.token),
        reader.request(
          'GET',
          `/report/operator-summary?operatorId=${operator.id}&${filter}`,
          undefined,
          reader.token,
        ),
      ]);
      for (const result of [list, exact, report]) assert.equal(result.status, 200);
      assert.equal(list.body.items.length, 1);
      const saved = await reader.request(
        'GET',
        `/session/${list.body.items[0].id}`,
        undefined,
        reader.token,
      );
      assert.equal(saved.status, 200);
      return { saved: saved.body, transaction: exact.body, report: report.body };
    };
    return {
      phases: [
        {
          flow: [
            ...login(cashier.email, cashier.password, platform),
            see(id('navigation-menu')),
            day,
            see(id('cockpit-context')),
            ...pressVisible('cockpit-next-cta'),
            see(id('open-start')),
            ...pressVisible('open-explicit-zero'),
            ...pressVisible('open-submit'),
            see(label('.*Turno iniciado.*A abertura foi registrada.*'), 'cashbox-opened'),
            ...pressVisible('open-go-close'),
            see(id('close-context')),
            scrollTo(count),
            ...input(count, '1234'),
            ...(platform === 'android' ? [hide] : []),
            scrollTo(label('.*Salvo às.*')),
            see(label('.*Salvo às.*'), 'blind-count-saved'),
            { assertNotVisible: label('.*Diferença calculada pelo servidor.*') },
            ...pressVisible('close-conferir-button'),
            // The result is inserted above the fields and pushes Recontar below the screen.
            scrollTo(id('close-recount-button')),
            {
              scrollUntilVisible: {
                ...scrollTo(label('.*Resultado da conferência.*')).scrollUntilVisible,
                direction: 'UP',
              },
            },
            see(label('.*Resultado da conferência.*'), 'native-count-confirmed'),
            queue,
            see(
              label('Seu perfil não tem acesso a este destino.'),
              'member-cannot-open-management',
            ),
            day,
            see(id('cockpit-context')),
            ...signOut,
            see(id('login-email')),
          ],
        },
        {
          flow: [
            ...login(manager.email, manager.password, platform),
            see(id('navigation-menu')),
            queue,
            see(id('queue-date-context')),
            see(label('.*hoje na filial.*'), 'manager-queue-date'),
            {
              openLink: {
                link: `lotero://relatorios/movimento?accountId=${bank}&from=${date}&to=${date}`,
              },
            },
            see(id('ledger-summary')),
            scrollTo(source),
            tap(source),
            see(id('detail-summary')),
            see(label(sourceDescription(description)), 'report-opened-exact-source'),
            back,
            // The report keeps its scroll position, so the returned row is on screen, not the summary.
            scrollTo(row),
            see(row, 'report-returned-to-source-row'),
            ...signOut,
            see(id('login-email')),
          ],
        },
      ],
      async readback() {
        const facts = await summaries();
        const attempt = facts.saved.count?.confirmedAttempt;
        const item = attempt?.items.find((entry) => entry.productId === money.id);
        assert.ok(item);
        assert.equal(facts.saved.accountId, cashbox.id);
        assert.equal(facts.saved.custody.custodianOperatorId, operator.id);
        assert.equal(facts.saved.status, 'Draft');
        assert.equal(facts.transaction.description, description);
        assert.equal(facts.report.operatorId, operator.id);
        return {
          'cash-count': {
            id: facts.saved.id,
            date,
            openedAccountId: cashbox.id,
            accountId: facts.saved.accountId,
            opening: Number(item.openingValue),
            closing: Number(item.countedValue),
          },
          'report-source': {
            transactionId: facts.transaction.id,
            description,
            value: Number(facts.transaction.value),
            recordedByOperator: facts.transaction.recordedByOperatorId,
            reportedOperator: facts.report.operatorId,
          },
        };
      },
    };
  },
};
