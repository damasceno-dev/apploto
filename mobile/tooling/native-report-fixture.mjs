// Mobile M8 (Reports, month lock, banking, employee statement) fixtures on Mobile's owned disposable
// stack only. Everything is created through the ordinary supported commands by synthetic people:
//   accounts  per-OS cashboxes, bank accounts, clients, providers, OFX bindings and types (real clock)
//   history   June–October sessions, sales, receivables, a handover discrepancy and October blockers,
//             issued through the test-owned fixture host at past branch-local instants
//   current   November activity on the real API (ledger pages, drafts, live receivables)
//   banking   cheque custody/deposits, provider batches and bank movements (pending receipts)
//   people    time entries, pay categories and an official special-fee source
//   divergence  a custom Bolão-fee type posted in an approved October turno (journey R14)
//   fees      Member B's November special fees: unchanged, changed later, zero, not official (R19)
// Optional, never part of `all`: `rerun-statement [ios|android] [member-key]` gives another synthetic
// Member (default: the OS's Member B; a new key is invited and registered) the same October
// commission setup, so R14 can run again on a reused stack (a month's commission is recorded once
// per operator).
// Stages are resumable: each records itself in the private state. No public seed route, no domain
// bypass and no device or host clock change is involved.
import { randomBytes } from 'node:crypto';
import {
  client,
  ifMatch,
  key,
  loadState,
  must,
  ownedQuery,
  saveState,
  startPastHost,
  tokens,
} from './native-report-lib.mjs';

/** The 25th of the month `ahead` months after the host's current month (YYYY-MM-DD). */
const monthly25 = (ahead) => {
  const now = new Date();
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() + ahead, 25));
  return d.toISOString().slice(0, 10);
};

/** The month of the reports' own data (YYYY-MM): the current one, or the previous one in its first week. */
const dataMonth = (today) => {
  if (Number(today.slice(8, 10)) > 7) return today.slice(0, 7);
  const d = new Date(`${today.slice(0, 8)}01T12:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 7);
};
/** The last day of `month` that is not after `today` (YYYY-MM-DD). */
const lastOf = (month, today) => {
  if (today.startsWith(month)) return today.slice(0, 10);
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  return d.toISOString().slice(0, 10);
};

const [statePath, ...requested] = process.argv.slice(2);
const stages = ['accounts', 'history', 'current', 'banking', 'people', 'divergence', 'fees'];
const isOs = (a) => a === 'ios' || a === 'android';
// rerun-statement [ios|android] [synthetic Member key]: the Member defaults to the OS's Member B.
const rerun =
  requested[0] === 'rerun-statement'
    ? {
        oses: requested.slice(1).some(isOs) ? requested.slice(1).filter(isOs) : ['ios', 'android'],
        user: requested.slice(1).find((a) => !isOs(a)),
      }
    : null;
const selected = rerun ? [] : requested.length && requested[0] !== 'all' ? requested : stages;
if (selected.some((s) => !stages.includes(s)))
  throw new Error(
    `Use <owned-state> [${stages.join('|')}|all] or rerun-statement [ios|android] [member-key]`,
  );
const state = await loadState(statePath);
if (!state.day || !state.ledger)
  throw new Error('Seed the operator-day and ledger fixtures first (native-day/ledger-fixture).');
state.report ??= { v: 1, done: {}, shared: {}, os: { ios: {}, android: {} } };
const R = state.report;
const save = () => saveState(statePath, state);
const real = client(state.apiUrl);
const realToken = tokens(state, real);
const oses = ['ios', 'android'];
const label = (os) => (os === 'ios' ? 'iOS' : 'Android');
const personKey = (os, role) => state.day.os[os].people[role].key;
const operatorOf = (os, role) => state.day.os[os].operators[role];
const typeNamed = (types, name, category) => {
  const found = types.find((t) => t.name === name && (!category || t.categoryName === category));
  if (!found) throw new Error(`Seeded transaction type missing: ${name}`);
  return found.id;
};
const countItems = (value) =>
  state.day.products
    .filter((p) => !/Diferença/i.test(p.name))
    .map((p) => ({ productId: p.id, value }));

/* ------------------------------------------------------------------------------------------------ */
/* Commands shared by the real API and the past host                                                 */
/* ------------------------------------------------------------------------------------------------ */

function commands(request, tokenOf) {
  const read = async (token, id) =>
    must('session read', await request('GET', `/session/${id}`, undefined, token));
  const api = {
    read,
    async start(userKey, account, operatorId) {
      const token = await tokenOf(userKey);
      const p = must(
        'proposal',
        await request('GET', `/session/opening-proposal?accountId=${account}`, undefined, token),
      ).body;
      if (p.activeSessionId) return p.activeSessionId;
      const opening = p.isMissing
        ? {
            explicitZero: true,
            reason: 'Abertura sintética do caixa',
            custodianOperatorId: operatorId,
          }
        : {
            custodianOperatorId: operatorId,
            sourceKind: p.sourceKind,
            sourceId: p.sourceId,
            sourceRevision: p.sourceRevision,
            // The proposed opening is acknowledged product by product, exactly as proposed.
            items: p.items
              .filter((item) => item.value !== null && item.value !== undefined)
              .map((item) => ({ productId: item.productId, value: item.value })),
          };
      const started = must(
        'start',
        await request('POST', '/session/start', { accountId: account, opening }, token, key()),
      ).body;
      return started.id ?? started.session?.id;
    },
    async transaction(userKey, body) {
      const token = await tokenOf(userKey);
      return must('transaction', await request('POST', '/transaction', body, token, key())).body;
    },
    async fiadoPayment(userKey, body) {
      const token = await tokenOf(userKey);
      return must(
        'fiado payment',
        await request('POST', '/transaction/fiado-payment', body, token, key()),
      ).body;
    },
    async installment(userKey, body) {
      const token = await tokenOf(userKey);
      return must(
        'installment plan',
        await request('POST', '/transaction/installment', body, token, key()),
      ).body;
    },
    /** Saves the count (and the close-form fields), then Conferir. */
    async count(userKey, id, value, fields, stillObserved = false) {
      const token = await tokenOf(userKey);
      let session = await read(token, id);
      must(
        'items',
        await request(
          'PUT',
          `/session/${id}/items`,
          {
            items: countItems(value),
            notes: 'Contagem sintética dos relatórios.',
            ...(fields
              ? {
                  closeFields: Object.entries(fields).map(([field, v]) => ({ field, value: v })),
                }
              : {}),
          },
          token,
          { 'If-Match': session.etag },
        ),
      );
      session = await read(token, id);
      const c = session.body.count;
      must(
        'conferir',
        await request(
          'POST',
          `/session/${id}/conferir`,
          {
            confirmationToken: c.confirmationToken,
            countRevision: c.countRevision,
            ledgerRevision: c.ledgerRevision,
            openingRevision: c.openingRevision,
            confirmCountStillObserved: stillObserved,
          },
          token,
          { ...key(), 'If-Match': session.etag },
        ),
      );
    },
    async submit(userKey, id) {
      const token = await tokenOf(userKey);
      const session = await read(token, id);
      const c = session.body.count;
      must(
        'submit',
        await request(
          'POST',
          `/session/${id}/submit`,
          {
            attemptId: c.confirmedAttempt.id,
            countRevision: c.countRevision,
            ledgerRevision: c.ledgerRevision,
            openingRevision: c.openingRevision,
          },
          token,
          { 'If-Match': session.etag },
        ),
      );
    },
    async finish(userKey, id) {
      const token = await tokenOf(userKey);
      const session = await read(token, id);
      if (
        session.body.custody?.state === 'Finished' ||
        session.body.custody?.state === 'HandedOver'
      )
        return;
      must(
        'finish',
        await request('POST', `/session/${id}/finish`, {}, token, {
          ...key(),
          'If-Match': session.etag,
        }),
      );
    },
    async approve(id) {
      const token = await tokenOf('ana');
      const session = await read(token, id);
      must(
        'approve',
        await request('POST', `/session/${id}/approve`, { mode: 'Independent' }, token, {
          ...key(),
          'If-Match': session.etag,
        }),
      );
    },
    async reject(id, reason) {
      const token = await tokenOf('ana');
      must(
        'reject',
        await request('POST', `/session/${id}/reject`, { rejectionReason: reason }, token),
      );
    },
    /** Member A hands the cashbox to Member B, who acknowledges a different opening. */
    async handover(os, account, ackValue) {
      const a = await api.start(personKey(os, 'memberA'), account, operatorOf(os, 'memberA'));
      await api.count(personKey(os, 'memberA'), a, 100);
      await api.submit(personKey(os, 'memberA'), a);
      const token = await tokenOf(personKey(os, 'memberA'));
      const readA = await read(token, a);
      const offered = must(
        'offer',
        await request(
          'POST',
          `/session/${a}/handover`,
          {
            incomingOperatorId: operatorOf(os, 'memberB'),
            countRevision: readA.body.count.countRevision,
          },
          token,
          { ...key(), 'If-Match': readA.etag },
        ),
      ).body;
      const handoverId = offered.id ?? offered.handover?.id;
      const version = offered.version ?? offered.handover?.version;
      const bToken = await tokenOf(personKey(os, 'memberB'));
      const accepted = must(
        'accept',
        await request(
          'POST',
          `/session/handover/${handoverId}/accept`,
          { items: countItems(ackValue), reason: 'Contagem de recebimento diferente' },
          bToken,
          { ...key(), ...ifMatch(version) },
        ),
      ).body;
      const b = accepted.session?.id ?? accepted.incomingSession?.id ?? accepted.id;
      return { a, b, accepted };
    },
  };
  return api;
}

/* ------------------------------------------------------------------------------------------------ */
/* accounts                                                                                          */
/* ------------------------------------------------------------------------------------------------ */

async function accounts() {
  const admin = await realToken('ana');
  const post = async (what, route, body, headers) =>
    must(what, await real('POST', route, body, admin, headers)).body;
  const types = must('types', await real('GET', '/transaction-type', undefined, admin)).body.items;
  const categories = must('categories', await real('GET', '/category', undefined, admin)).body
    .items;
  const entradas = categories.find((c) => c.name === 'Entradas' && c.defaultDirection === 'In');
  R.shared.types = {
    debit: typeNamed(types, 'Cartão de Débito', 'Saídas'),
    credit: typeNamed(types, 'Cartão de Crédito', 'Saídas'),
    pix: typeNamed(types, 'PIX', 'Saídas'),
    expense: typeNamed(types, 'Copa e Banheiro'),
    unclassified: typeNamed(types, 'Raspadinha', 'Saídas'),
    leftover: typeNamed(types, 'Sobra de Bolão'),
    fiadoSale: typeNamed(types, 'Cliente', 'Saídas'),
    fiadoCash: state.day.types.fiadoCash,
    fiadoPix: state.day.types.fiadoPix,
    cheque: state.ledger.chequeType,
    collectionIn: typeNamed(types, 'Recolhimento — entrada no banco'),
    collectionOut: typeNamed(types, 'Recolhimento — saída do cofre'),
    bankFee: typeNamed(types, 'Taxas Bancárias'),
    bankProbe: state.transaction.transactionTypeId,
  };
  R.shared.types.reimbursement ??= (
    await post('reimbursement type', '/transaction-type', {
      categoryId: entradas.id,
      name: 'Ressarcimento de prêmios CAIXA E2E',
      settlementRule: 'SameDay',
      requiresTabAccountAndClient: false,
      settlementInstrument: 'None',
      financialClass: 'CaixaAndClientMoney',
    })
  ).id;
  R.shared.bankPaged ??= (await post('bank', '/account/bank', { name: 'Banco Paginado E2E' })).id;
  R.shared.bankInactive ??= (await post('bank', '/account/bank', { name: 'Banco Inativo E2E' })).id;
  R.shared.clientInactive ??= (
    await post('client', '/client', { name: 'Cliente Inativo E2E', phone: '11999990009' })
  ).id;
  await save();
  for (const os of oses) {
    const o = state.day.os[os];
    const r = R.os[os];
    for (const [slot, name] of [
      ['hist1', `Caixa H1 ${label(os)}`],
      ['hist2', `Caixa H2 ${label(os)}`],
      ['live', `Caixa R ${label(os)}`],
    ]) {
      if (r[slot]) continue;
      const box = await post('cashbox', '/account/terminal', {
        name,
        createTabAccount: true,
        terminalId: o.terminal,
      });
      for (const role of ['memberA', 'memberB', 'manager']) {
        await post('grant', `/operator/${o.operators[role]}/accounts`, { accountId: box.id });
        await post('grant tab', `/operator/${o.operators[role]}/accounts`, {
          accountId: box.tabAccountId,
        });
      }
      r[slot] = box.id;
      r[`${slot}Tab`] = box.tabAccountId;
      await save();
    }
    r.bank ??= (await post('bank', '/account/bank', { name: `Banco OFX ${label(os)}` })).id;
    r.clientDebt ??= (
      await post('client', '/client', {
        name: `Cliente Fiado ${label(os)}`,
        phone: os === 'ios' ? '11999990001' : '11999990002',
      })
    ).id;
    r.clientCredit ??= (
      await post('client', '/client', {
        name: `Cliente Crédito ${label(os)}`,
        phone: os === 'ios' ? '11999990003' : '11999990004',
      })
    ).id;
    r.binding ??= await post(
      'binding',
      '/bank-statement/account-binding',
      {
        bankAccountId: r.bank,
        bankIdentity: '0341',
        accountIdentity: os === 'ios' ? '1001-1' : '2002-2',
      },
      key(),
    );
    for (const [slot, instrument, brand, delay] of [
      ['providerDebit', 'DebitCard', 'Débito E2E', 1],
      ['providerPix', 'Pix', 'PIX E2E', 0],
    ]) {
      r[slot] ??= await post(
        'provider',
        '/card-provider',
        {
          name: `Provedor ${brand} ${label(os)}`,
          externalIdentity: `m8-${os}-${slot}`,
          bankAccountId: r.bank,
          instrument,
          brand,
          delayDays: delay,
          businessDays: true,
        },
        key(),
      );
    }
    await save();
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* history (past host)                                                                               */
/* ------------------------------------------------------------------------------------------------ */

async function history() {
  const host = await startPastHost(state);
  const past = client(host.url);
  const pastToken = tokens(state, past);
  const cmd = commands(past, pastToken);
  const T = R.shared.types;
  try {
    for (const os of oses) {
      const r = R.os[os];
      r.history ??= {};
      const memberA = personKey(os, 'memberA');
      const opA = operatorOf(os, 'memberA');
      /**
       * One ordinary working day of Member A on a cashbox: start, movements, count, submit. Every
       * step is recorded in the private state as it completes, so an interrupted run resumes
       * without repeating a row.
       */
      const day = async (slot, date, account, tab, plan) => {
        const entry = (r.history[slot] ??= { date, rows: {}, steps: {} });
        if (entry.steps.done) return entry;
        const step = async (name, at, action) => {
          if (entry.steps[name]) return;
          await host.at(`${date}T${at}`);
          await action();
          entry.steps[name] = true;
          await save();
        };
        await step('start', '08:00:00', async () => {
          entry.session = await cmd.start(memberA, account, opA);
        });
        const id = entry.session;
        for (const [name, body] of Object.entries(plan.rows ?? {})) {
          if (entry.rows[name]) continue;
          await host.at(`${date}T10:00:00`);
          // A Member's rows are recorded by their own linked operator (never named in the request).
          const row = strip({ date, ...body });
          entry.rows[name] =
            body.kind === 'payment'
              ? (await cmd.fiadoPayment(memberA, row)).id
              : body.kind === 'plan'
                ? await cmd.installment(memberA, row)
                : (await cmd.transaction(memberA, row)).id;
          await save();
        }
        if (plan.count !== undefined) {
          await step('count', '17:00:00', () => cmd.count(memberA, id, plan.count, plan.fields));
          if (plan.submit !== false)
            await step('submit', '17:10:00', () => cmd.submit(memberA, id));
        }
        // A turno can only be finished after it is sent: an unsent Draft stays under custody (and
        // stays a month blocker) until a manager resolves it.
        if (plan.count !== undefined && plan.submit !== false)
          await step('finish', '17:30:00', () => cmd.finish(memberA, id));
        if (plan.approve) await step('approve', '18:00:00', () => cmd.approve(id));
        if (plan.reject) await step('reject', '18:00:00', () => cmd.reject(id, plan.reject));
        entry.steps.done = true;
        await save();
        return entry;
      };
      const strip = ({ kind: _kind, ...rest }) => rest;
      const sale = (clientId, value, dueDate) => ({
        value,
        transactionTypeId: T.fiadoSale,
        accountId: r.hist1Tab,
        clientId,
        dueDate,
        description: 'Venda fiado sintética',
      });
      const onBox = (typeId, value, extra = {}) => ({
        value,
        transactionTypeId: typeId,
        accountId: r.hist1,
        ...extra,
      });
      await day('jun10', '2026-06-10', r.hist1, r.hist1Tab, {
        rows: {
          fiado: sale(r.clientDebt, '120.00', '2026-06-10'),
          debit: onBox(T.debit, '200.00', { description: 'Venda no débito' }),
          expense: onBox(T.expense, '15.00', { description: 'Material de copa' }),
        },
        count: 100,
        fields: { BolaoFee: '30.00', SpecialFee: '12.00' },
        approve: true,
      });
      // A handover whose acknowledged opening differs: an opening discrepancy dated in June.
      if (!r.history.jun12) {
        await host.at('2026-06-12T08:00:00');
        const first = await cmd.start(memberA, r.hist2, opA);
        await host.at('2026-06-12T12:00:00');
        await cmd.count(memberA, first, 100);
        await cmd.submit(memberA, first);
        const token = await pastToken(memberA);
        const readA = await cmd.read(token, first);
        const offered = must(
          'offer',
          await past(
            'POST',
            `/session/${first}/handover`,
            {
              incomingOperatorId: operatorOf(os, 'memberB'),
              countRevision: readA.body.count.countRevision,
            },
            token,
            { ...key(), 'If-Match': readA.etag },
          ),
        ).body;
        await host.at('2026-06-12T12:10:00');
        const bToken = await pastToken(personKey(os, 'memberB'));
        const accepted = must(
          'accept',
          await past(
            'POST',
            `/session/handover/${offered.id ?? offered.handover?.id}/accept`,
            { items: countItems(90), reason: 'Contagem de recebimento diferente' },
            bToken,
            { ...key(), ...ifMatch(offered.version ?? offered.handover?.version) },
          ),
        ).body;
        const second =
          accepted.session?.id ??
          accepted.incomingSession?.id ??
          must(
            'proposal',
            await past('GET', `/session/opening-proposal?accountId=${r.hist2}`, undefined, bToken),
          ).body.activeSessionId;
        await host.at('2026-06-12T17:00:00');
        await cmd.count(personKey(os, 'memberB'), second, 100);
        await cmd.submit(personKey(os, 'memberB'), second);
        await host.at('2026-06-12T17:30:00');
        await cmd.finish(personKey(os, 'memberB'), second);
        await host.at('2026-06-12T18:00:00');
        await cmd.approve(first);
        await cmd.approve(second);
        const review = must(
          'review',
          await past('GET', `/session/${second}/review`, undefined, await pastToken('ana')),
        ).body;
        if (!review.openingDiscrepancy) throw new Error('The handover produced no discrepancy.');
        r.history.jun12 = { first, second, discrepancy: review.openingDiscrepancy.id };
        await save();
      }
      await day('jul15', '2026-07-15', r.hist1, r.hist1Tab, {
        rows: {
          payment: {
            kind: 'payment',
            value: '50.00',
            transactionTypeId: T.fiadoCash,
            accountId: r.hist1Tab,
            clientId: r.clientDebt,
            description: 'Recebimento parcial em dinheiro',
          },
          leftover: onBox(T.leftover, '8.00', { description: 'Sobra de bolão' }),
        },
        count: 110,
        fields: { BolaoFee: '25.00' },
        approve: true,
      });
      await day('aug12', '2026-08-12', r.hist1, r.hist1Tab, {
        rows: {
          fiado: sale(r.clientDebt, '80.00', '2026-08-12'),
          plan: {
            kind: 'plan',
            value: '300.00',
            transactionTypeId: T.cheque,
            accountId: r.hist1,
            clientId: r.clientDebt,
            description: 'Plano de cheques sintético',
            // The plan validator compares the first due date with the HOST date (not the branch
            // clock), so a plan recorded in August still needs installments due after today: the
            // 25th of each of the next three months.
            installments: [1, 2, 3].map((ahead) => ({
              dueDate: monthly25(ahead),
              value: '100.00',
            })),
          },
          unclassified: onBox(T.unclassified, '22.00', { description: 'Raspadinha' }),
        },
        count: 100,
        fields: { BolaoFee: '18.00', SpecialFee: '9.00' },
        approve: true,
      });
      await day('sep09', '2026-09-09', r.hist1, r.hist1Tab, {
        rows: {
          fiado: sale(r.clientDebt, '60.00', '2026-09-09'),
          credit: sale(r.clientCredit, '20.00', '2026-09-09'),
        },
        count: 90,
        approve: true,
      });
      await day('oct08', '2026-10-08', r.hist1, r.hist1Tab, {
        rows: {
          fiado: sale(r.clientDebt, '40.00', '2026-10-08'),
          overpay: {
            kind: 'payment',
            value: '35.00',
            transactionTypeId: T.fiadoPix,
            accountId: r.hist1Tab,
            clientId: r.clientCredit,
            description: 'Recebimento em PIX acima da dívida',
          },
          debit: onBox(T.debit, '150.00', { description: 'Venda no débito' }),
          cheque: onBox(T.cheque, '70.00', {
            clientId: r.clientDebt,
            dueDate: '2026-10-30',
            description: 'Cheque avulso sintético',
          }),
          chequeA: onBox(T.cheque, '100.00', {
            clientId: r.clientDebt,
            dueDate: '2026-10-15',
            description: 'Cheque avulso para depósito A',
          }),
          chequeB: onBox(T.cheque, '100.00', {
            clientId: r.clientDebt,
            dueDate: '2026-10-20',
            description: 'Cheque avulso para depósito B',
          }),
          chequeC: onBox(T.cheque, '55.00', {
            clientId: r.clientDebt,
            dueDate: '2026-10-25',
            description: 'Cheque avulso para devolução',
          }),
        },
        count: 100,
        fields: { BolaoFee: '20.00', SpecialFee: '10.00' },
        approve: true,
      });
      // October blockers, never resolved by the fixtures: Submitted, Rejected and Draft turnos.
      await day('oct20', '2026-10-20', r.hist1, r.hist1Tab, { count: 100 });
      await day('oct22', '2026-10-22', r.hist1, r.hist1Tab, {
        count: 110,
        reject: 'Conferir a contagem de Raspadinha',
      });
      await day('oct21', '2026-10-21', r.hist2, r.hist2Tab, { count: 100, submit: false });
    }
  } finally {
    await host.stop();
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* current (real API, branch today)                                                                  */
/* ------------------------------------------------------------------------------------------------ */

async function current() {
  const admin = await realToken('ana');
  const cmd = commands(real, realToken);
  const T = R.shared.types;
  const today = must('clock', await real('GET', '/branch/current', undefined, admin)).body
    .branchLocalDate;
  R.shared.today = today;
  const month = dataMonth(today);
  const lastDay = Number(lastOf(month, today).slice(8));
  // Daily ledger: 60 movements on one bank account across the month (two pages of 50).
  R.shared.pagedRows ??= [];
  for (let i = R.shared.pagedRows.length; i < 60; i++) {
    const day = String(1 + (i % lastDay)).padStart(2, '0');
    const row = must(
      'paged row',
      await real(
        'POST',
        '/transaction',
        {
          date: `${month}-${day}`,
          value: `${10 + i}.00`,
          transactionTypeId: T.bankProbe,
          accountId: R.shared.bankPaged,
          recordedByOperatorId: state.transaction.operatorId,
          description: `Movimento paginado ${i + 1}`,
        },
        admin,
        key(),
      ),
    ).body;
    R.shared.pagedRows.push(row.id);
    if (i % 10 === 9) await save();
  }
  await save();
  // An account that has history and is then deactivated: still readable in the ledger.
  if (!R.shared.inactiveDone) {
    for (let i = 0; i < 3; i++)
      must(
        'inactive row',
        await real(
          'POST',
          '/transaction',
          {
            date: `${month}-0${i + 2}`,
            value: `${(i + 1) * 7}.00`,
            transactionTypeId: T.bankProbe,
            accountId: R.shared.bankInactive,
            recordedByOperatorId: state.transaction.operatorId,
            description: 'Movimento antes da desativação',
          },
          admin,
          key(),
        ),
      );
    must(
      'deactivate account',
      await real('DELETE', `/account/${R.shared.bankInactive}`, undefined, admin),
    );
    R.shared.inactiveDone = true;
    await save();
  }
  for (const os of oses) {
    const r = R.os[os];
    r.current ??= {};
    const memberA = personKey(os, 'memberA');
    if (!r.current.session) {
      r.current.session = await cmd.start(memberA, r.live, operatorOf(os, 'memberA'));
      await save();
    }
    const rows = {
      debit: {
        value: '120.00',
        transactionTypeId: T.debit,
        accountId: r.live,
        description: 'Venda no débito de hoje',
      },
      pix: {
        value: '80.00',
        transactionTypeId: T.pix,
        accountId: r.live,
        description: 'Venda no PIX de hoje',
      },
      pix2: {
        value: '45.00',
        transactionTypeId: T.pix,
        accountId: r.live,
        description: 'Segunda venda no PIX',
      },
      fiado: {
        value: '30.00',
        transactionTypeId: T.fiadoSale,
        accountId: r.liveTab,
        clientId: r.clientDebt,
        dueDate: today,
        description: 'Venda fiado de hoje',
      },
      inactiveClient: {
        value: '12.00',
        transactionTypeId: T.fiadoSale,
        accountId: r.liveTab,
        clientId: R.shared.clientInactive,
        dueDate: today,
        description: 'Venda fiado de cliente depois desativado',
      },
      draft: {
        value: '9.00',
        transactionTypeId: T.expense,
        accountId: r.live,
        saveAsDraft: true,
        description: 'Despesa em rascunho',
      },
    };
    r.current.rows ??= {};
    for (const [name, body] of Object.entries(rows)) {
      if (name === 'inactiveClient' && os === 'android') continue;
      if (r.current.rows[name]) continue;
      r.current.rows[name] = (await cmd.transaction(memberA, { date: today, ...body })).id;
      await save();
    }
  }
  if (!R.shared.clientInactiveDone) {
    const result = await real('DELETE', `/client/${R.shared.clientInactive}`, undefined, admin);
    R.shared.clientInactiveDone = result.status < 300 ? 'deactivated' : `refused ${result.status}`;
    await save();
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* banking (real API): pending receipts, OFX evidence files                                          */
/* ------------------------------------------------------------------------------------------------ */

const ofx = (os, lines, { from, to }) => {
  const account = os === 'ios' ? '1001-1' : '2002-2';
  const body = lines
    .map(
      (l) =>
        `<STMTTRN>\n<TRNTYPE>${l.type}\n<DTPOSTED>${l.date.replaceAll('-', '')}120000[-3:BRT]\n<TRNAMT>${l.amount}\n${l.fitid ? `<FITID>${l.fitid}\n` : ''}<NAME>${l.name}\n<MEMO>${l.memo}\n</STMTTRN>`,
    )
    .join('\n');
  return [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    'SECURITY:NONE',
    'ENCODING:UTF-8',
    'CHARSET:UTF-8',
    'COMPRESSION:NONE',
    'OLDFILEUID:NONE',
    'NEWFILEUID:NONE',
    '',
    '<OFX>',
    '<SIGNONMSGSRSV1>',
    '<SONRS>',
    '<STATUS>',
    '<CODE>0',
    '<SEVERITY>INFO',
    '</STATUS>',
    `<DTSERVER>${to.replaceAll('-', '')}120000[-3:BRT]`,
    '<LANGUAGE>POR',
    '</SONRS>',
    '</SIGNONMSGSRSV1>',
    '<BANKMSGSRSV1>',
    '<STMTTRNRS>',
    '<TRNUID>1',
    '<STATUS>',
    '<CODE>0',
    '<SEVERITY>INFO',
    '</STATUS>',
    '<STMTRS>',
    '<CURDEF>BRL',
    '<BANKACCTFROM>',
    '<BANKID>0341',
    `<ACCTID>${account}`,
    '<ACCTTYPE>CHECKING',
    '</BANKACCTFROM>',
    '<BANKTRANLIST>',
    `<DTSTART>${from.replaceAll('-', '')}`,
    `<DTEND>${to.replaceAll('-', '')}`,
    body,
    '</BANKTRANLIST>',
    '<LEDGERBAL>',
    '<BALAMT>0.00',
    `<DTASOF>${to.replaceAll('-', '')}`,
    '</LEDGERBAL>',
    '</STMTRS>',
    '</STMTTRNRS>',
    '</BANKMSGSRSV1>',
    '</OFX>',
    '',
  ].join('\n');
};

async function banking() {
  const admin = await realToken('ana');
  const T = R.shared.types;
  const today =
    R.shared.today ??
    must('clock', await real('GET', '/branch/current', undefined, admin)).body.branchLocalDate;
  const receivable = async (id) =>
    must('receivable', await real('GET', `/receivable/${id}`, undefined, admin)).body;
  const transaction = async (id) =>
    must('transaction', await real('GET', `/transaction/${id}`, undefined, admin)).body;
  for (const os of oses) {
    const r = R.os[os];
    const oct = r.history.oct08.rows;
    r.banking ??= {};
    const b = r.banking;
    // Whole cheques: custody into the cofre, then one deposit batch → one pending receipt (200).
    if (!b.chequeCustody) {
      const items = [];
      for (const id of [oct.chequeA, oct.chequeB, oct.chequeC])
        items.push({ transactionId: id, expectedVersion: (await receivable(id)).version });
      b.chequeCustody = must(
        'custody',
        await real(
          'POST',
          '/cheque/custody',
          { safeAccountId: state.day.safe, occurredOn: today, items },
          admin,
          key(),
        ),
      ).body.receivables.map((x) => x.transactionId);
      await save();
    }
    if (!b.chequeDeposit) {
      const items = [];
      for (const id of [oct.chequeA, oct.chequeB])
        items.push({ transactionId: id, expectedVersion: (await receivable(id)).version });
      const result = must(
        'deposit',
        await real(
          'POST',
          '/cheque/deposit',
          {
            bankAccountId: r.bank,
            occurredOn: today,
            description: 'Depósito de cheques A e B',
            items,
          },
          admin,
          key(),
        ),
      ).body;
      b.chequeDeposit = result.bankReceipt.id;
      await save();
    }
    if (!b.chequeDepositC) {
      const result = must(
        'deposit C',
        await real(
          'POST',
          '/cheque/deposit',
          {
            bankAccountId: r.bank,
            occurredOn: today,
            description: 'Depósito do cheque C',
            items: [
              {
                transactionId: oct.chequeC,
                expectedVersion: (await receivable(oct.chequeC)).version,
              },
            ],
          },
          admin,
          key(),
        ),
      ).body;
      b.chequeDepositC = result.bankReceipt.id;
      await save();
    }
    // A provider batch for the October debit sale: full gross, known fee 3,00 → expected 147,00.
    if (!b.debitBatch) {
      const id = oct.debit;
      const [rec, tx] = [await receivable(id), await transaction(id)];
      const provider = r.providerDebit;
      const result = must(
        'card settlement',
        await real(
          'POST',
          '/card-settlement',
          {
            providerId: provider.id,
            providerVersion: provider.version,
            externalIdentity: `m8-${os}-lote-debito-outubro`,
            occurredOn: today,
            planningBasisOn: today,
            confirmedFee: '3.00',
            managerConfirmedFee: true,
            feeBasis: 'Taxa do contrato de débito',
            feeEvidence: 'Extrato do provedor (sintético)',
            items: [
              {
                transactionId: id,
                transactionVersion: tx.version,
                expectedVersion: rec.version,
                grossAmount: rec.outstandingValue,
              },
            ],
          },
          admin,
          key(),
        ),
      ).body;
      b.debitBatch = {
        id: result.id,
        receipt: result.bankReceipt.id,
        expected: result.expectedNetAmount,
      };
      await save();
    }
    // Two cash recolhimentos of the same amount: one statement line gets two alternatives.
    for (const slot of ['collection1', 'collection2']) {
      if (b[slot]) continue;
      const result = must(
        'bank movement',
        await real(
          'POST',
          '/bank-movement',
          {
            kind: 'SafeCollection',
            bankAccountId: r.bank,
            safeAccountId: state.day.safe,
            bankTransactionTypeId: T.collectionIn,
            sourceTransactionTypeId: T.collectionOut,
            recordedByOperatorId: state.transaction.operatorId,
            amount: '500.00',
            occurredOn: today,
            observedBankMovement: false,
            evidence: `Recolhimento sintético ${slot}`,
          },
          admin,
          key(),
        ),
      ).body;
      b[slot] = {
        id: result.id,
        receipt: result.bankReceipt.id,
        bankTransaction: result.bankTransactionId,
      };
      await save();
    }
    // OFX evidence (synthetic, BRL, OFX 1.02 SGML): cheque deposit, provider net, one recolhimento,
    // a line without FITID (ambiguous) and an unexplained bank debit.
    const lines = [
      {
        type: 'CREDIT',
        date: today,
        amount: '200.00',
        fitid: `${os}-chq-ab`,
        name: 'DEP CHEQUES',
        memo: 'Deposito cheques A B',
      },
      {
        type: 'CREDIT',
        date: today,
        amount: '147.00',
        fitid: `${os}-card-oct`,
        name: 'REPASSE DEBITO',
        memo: 'Repasse provedor debito',
      },
      {
        type: 'CREDIT',
        date: today,
        amount: '500.00',
        fitid: `${os}-recolh-1`,
        name: 'DEP DINHEIRO',
        memo: 'Recolhimento cofre',
      },
      {
        type: 'CREDIT',
        date: today,
        amount: '99.99',
        fitid: null,
        name: 'CREDITO SEM ID',
        memo: 'Lancamento sem FITID',
      },
      {
        type: 'DEBIT',
        date: today,
        amount: '-12.34',
        fitid: `${os}-tarifa`,
        name: 'TARIFA PACOTE',
        memo: 'Tarifa bancaria',
      },
    ];
    b.ofx = ofx(os, lines, { from: `${today.slice(0, 8)}01`, to: today });
    b.ofxMalformed = '<OFX>\n<SIGNONMSGSRSV1>\nnão é um extrato\n';
    await save();
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* people (real API): categories, rules, opening, attendance, special draw                           */
/* ------------------------------------------------------------------------------------------------ */

async function people() {
  const admin = await realToken('ana');
  const today =
    R.shared.today ??
    must('clock', await real('GET', '/branch/current', undefined, admin)).body.branchLocalDate;
  const evidence = (what) => ({
    postedOn: today,
    reason: `Fixture sintética: ${what}`,
    evidence: 'Documento sintético E2E',
  });
  R.shared.people ??= {};
  const P = R.shared.people;
  P.addition ??= must(
    'category',
    await real(
      'POST',
      '/people/pay-category',
      {
        name: 'Bonificação E2E',
        kind: 'Addition',
        enabled: true,
        ...evidence('categoria de acréscimo'),
      },
      admin,
      key(),
    ),
  ).body.id;
  P.commissionCategory ??= must(
    'category',
    await real(
      'POST',
      '/people/pay-category',
      {
        name: 'Comissão E2E',
        kind: 'Addition',
        enabled: true,
        ...evidence('categoria de comissão'),
      },
      admin,
      key(),
    ),
  ).body.id;
  P.deduction ??= must(
    'category',
    await real(
      'POST',
      '/people/pay-category',
      {
        name: 'Adiantamento E2E',
        kind: 'Deduction',
        enabled: true,
        ...evidence('categoria de desconto'),
      },
      admin,
      key(),
    ),
  ).body.id;
  await save();
  for (const os of oses) {
    const r = R.os[os];
    r.people ??= {};
    const op = operatorOf(os, 'memberA');
    r.people.rule ??= must(
      'rule',
      await real(
        'POST',
        '/people/commission-rule',
        {
          operatorId: op,
          effectiveFrom: '2026-06-01',
          effectiveTo: '2026-12-31',
          ratePercent: '10',
          includeBolaoFee: true,
          includeSpecialFee: true,
          includeExplicitSources: false,
          enabled: true,
          ...evidence('regra de comissão'),
        },
        admin,
        key(),
      ),
    ).body.id;
    r.people.opening ??= must(
      'opening',
      await real(
        'POST',
        '/people/hour-bank-entry',
        {
          operatorId: op,
          kind: 'Opening',
          sourceDate: '2026-06-01',
          signedHours: '10',
          externalIdentity: `saldo-inicial-${os}`,
          ...evidence('saldo inicial do banco de horas'),
        },
        admin,
        key(),
      ),
    ).body.id;
    // Attendance on earlier days of the data month (Manager time management): a Present day with one segment.
    r.people.days ??= [];
    for (const day of ['03', '04', '05']) {
      const date = `${dataMonth(today)}-${day}`;
      if (r.people.days.includes(date) || date >= today) continue;
      must(
        'time entry',
        await real(
          'PUT',
          '/timeentry',
          {
            operatorId: op,
            date,
            status: 'Present',
            segments: [
              {
                clockIn: `${date}T08:00:00`,
                clockOut: day === '05' ? `${date}T14:00:00` : `${date}T17:30:00`,
              },
            ],
          },
          admin,
        ),
      );
      r.people.days.push(date);
      await save();
    }
    r.people.payItem ??= must(
      'pay item',
      await real(
        'POST',
        '/people/pay-item',
        {
          operatorId: op,
          categoryId: P.addition,
          sourceMonth: `${dataMonth(today)}-01`,
          sourceDate: lastOf(dataMonth(today), today),
          amount: '50.00',
          kind: 'Addition',
          ...evidence('bonificação de novembro'),
        },
        admin,
        key(),
      ),
    ).body.id;
    await save();
  }
  // One special draw and one allocation from the iOS October official Tarifa Especial (10,00).
  P.draw ??= must(
    'draw',
    await real(
      'POST',
      '/people/special-draw',
      {
        name: 'Mega da Virada E2E',
        modality: 'Mega-Sena',
        contest: '2999',
        periodFrom: '2026-10-01',
        periodTo: '2026-12-31',
        prize: '0',
        enabled: true,
        ...evidence('sorteio especial'),
      },
      admin,
      key(),
    ),
  ).body.id;
  await save();
  for (const os of oses) {
    const r = R.os[os];
    if (r.people.allocation) continue;
    const session = r.history.oct08.session;
    // The source identity is not exposed by any read contract; read it from the owned database only.
    const [effect] = ownedQuery(
      state,
      // SessionCloseField is stored numerically: TerminalReport 1, BolaoFee 2, SpecialFee 3.
      `select "Id", "Revision", "Value" from "SessionFieldEffects" where "SessionId" = '${session}' and "Field" = 3`,
    );
    if (!effect) throw new Error('October special-fee source missing.');
    r.people.allocation = must(
      'allocation',
      await real(
        'POST',
        '/people/special-draw-allocation',
        {
          drawId: P.draw,
          sessionId: session,
          sessionFieldEffectId: effect[0],
          sourceRevision: Number(effect[1]),
          sourceDate: '2026-10-08',
          amount: '4.00',
          ...evidence('distribuição da tarifa especial de outubro'),
        },
        admin,
        key(),
      ),
    ).body.id;
    await save();
  }
}

/* ------------------------------------------------------------------------------------------------ */

/* ------------------------------------------------------------------------------------------------ */
/* divergence (past host): a custom Bolão-fee type posted in an approved October turno               */
/* ------------------------------------------------------------------------------------------------ */

/**
 * The employee statement compares the current fee classification with the last official published
 * basis. A user-defined fee type (system fee types are read-only) posted in an approved October
 * turno lets a later explicit open-period reclassification diverge from that basis (journey R14).
 */
async function divergence() {
  const admin = await realToken('ana');
  const D = (R.shared.divergence ??= {});
  if (!D.type) {
    const types = must('types', await real('GET', '/transaction-type', undefined, admin)).body
      .items;
    const bolao = types.find((t) => t.systemRole === 'BolaoFee');
    if (!bolao) throw new Error('System Bolão fee type missing.');
    D.type = must(
      'custom fee type',
      await real(
        'POST',
        '/transaction-type',
        {
          categoryId: bolao.categoryId,
          name: 'Tarifa Bolão Avulsa E2E',
          settlementRule: 'SameDay',
          requiresTabAccountAndClient: false,
          settlementInstrument: 'None',
          monthlyFinancialRole: 'BolaoServiceFee',
          financialClass: 'ShopFeesAndIncome',
        },
        admin,
      ),
    ).body.id;
    await save();
  }
  for (const os of oses) {
    const r = R.os[os];
    const o = state.day.os[os];
    const d = (r.divergence ??= { steps: {} });
    if (!d.box) {
      const box = must(
        'cashbox',
        await real(
          'POST',
          '/account/terminal',
          { name: `Caixa H3 ${label(os)}`, createTabAccount: true, terminalId: o.terminal },
          admin,
        ),
      ).body;
      for (const role of ['memberA', 'memberB', 'manager']) {
        must(
          'grant',
          await real(
            'POST',
            `/operator/${o.operators[role]}/accounts`,
            { accountId: box.id },
            admin,
          ),
        );
        must(
          'grant tab',
          await real(
            'POST',
            `/operator/${o.operators[role]}/accounts`,
            { accountId: box.tabAccountId },
            admin,
          ),
        );
      }
      d.box = box.id;
      await save();
    }
  }
  const host = await startPastHost(state);
  const past = client(host.url);
  const cmd = commands(past, tokens(state, past));
  try {
    for (const os of oses) {
      const r = R.os[os];
      const d = r.divergence;
      const memberA = personKey(os, 'memberA');
      // Each platform's turno has a day of its own: the server reclassifies a day's exact candidate
      // set, so on a shared day the first platform's R14 would reclassify the other's posting too.
      // A state seeded before the days were split keeps 27/10, which R14 falls back to.
      if (!d.steps.start) d.date ??= os === 'android' ? '2026-10-26' : '2026-10-27';
      const day = d.date ?? '2026-10-27';
      const step = async (name, at, action) => {
        if (d.steps[name]) return;
        await host.at(`${day}T${at}`);
        await action();
        d.steps[name] = true;
        await save();
      };
      await step('start', '08:00:00', async () => {
        d.session = await cmd.start(memberA, d.box, operatorOf(os, 'memberA'));
      });
      await step('fee', '10:00:00', async () => {
        d.transaction = (
          await cmd.transaction(memberA, {
            date: day,
            value: '50.00',
            transactionTypeId: D.type,
            accountId: d.box,
            description: 'Tarifa de bolão avulsa',
          })
        ).id;
      });
      await step('count', '17:00:00', () => cmd.count(memberA, d.session, 100));
      await step('submit', '17:10:00', () => cmd.submit(memberA, d.session));
      await step('finish', '17:30:00', () => cmd.finish(memberA, d.session));
      await step('approve', '18:00:00', () => cmd.approve(d.session));
    }
  } finally {
    await host.stop();
  }
}

/**
 * rerun-statement (optional, past host): the server records a month's commission once per operator
 * and never revises a cancelled one, so repeating R14 on a reused stack needs another operator's
 * untouched October. The chosen synthetic Member (given a linked operator when it has none) gets
 * the same commission rule, a cashbox of its own and one approved October turno there with the
 * custom Bolão fee (diverges later) and an official Bolão fee (keeps the proposal positive after
 * the reclassification), on a day of its own. Recorded as `statementRerun` (earlier ones in
 * `statementReruns`), which R14 uses.
 */
async function rerunStatement({ oses: targets, user }) {
  const admin = await realToken('ana');
  const D = R.shared.divergence;
  if (!D?.type) throw new Error('Seed the divergence stage first.');
  const today =
    R.shared.today ??
    must('clock', await real('GET', '/branch/current', undefined, admin)).body.branchLocalDate;
  // An earlier R14 turned the custom type into an ordinary fee: it is a Bolão fee again before the
  // new turno is published (published bases stay frozen; only explicit reclassification moves them).
  const type = must(
    'type',
    await real('GET', `/transaction-type/${D.type}`, undefined, admin),
  ).body;
  if (type.monthlyFinancialRole !== 'BolaoServiceFee')
    must(
      'type update',
      await real(
        'PUT',
        `/transaction-type/${type.id}`,
        {
          name: type.name,
          settlementRule: type.settlementRule,
          requiresTabAccountAndClient: type.requiresTabAccountAndClient,
          fiadoPaymentKind: type.fiadoPaymentKind,
          settlementInstrument: type.settlementInstrument,
          monthlyFinancialRole: 'BolaoServiceFee',
          financialClass: type.financialClass,
        },
        admin,
      ),
    );
  // A synthetic Member that does not exist yet is invited through the owned mail sink and registers
  // with a generated password (kept in the private state), as G02 does for its second manager.
  const ensureMember = async (userKey) => {
    if (state.users[userKey]) return;
    const user = {
      email: `${userKey.toLowerCase()}@example.invalid`,
      password: randomBytes(12).toString('base64url'),
    };
    must('invite', await real('POST', '/invitation', { email: user.email, role: 'Member' }, admin));
    let token = null;
    for (let attempt = 0; attempt < 40 && !token; attempt++) {
      const search = await (
        await fetch(
          `${state.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${user.email}"`)}`,
        )
      ).json();
      for (const message of search.messages) {
        const full = await (await fetch(`${state.mailUrl}/api/v1/message/${message.ID}`)).json();
        token = /#token=([A-Za-z0-9%._~-]+)/.exec(`${full.Text}\n${full.HTML}`)?.[1] ?? token;
      }
      if (!token) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!token) throw new Error('Invitation not captured.');
    must(
      'register',
      await real('POST', '/invitation/register', {
        token: decodeURIComponent(token),
        name: userKey,
        password: user.password,
      }),
    );
    state.users[userKey] = user;
    await save();
  };
  // The Member's linked operator; a synthetic Member without one gets it here (supported API).
  const operatorOfUser = async (userKey) => {
    const email = state.users[userKey]?.email;
    const branchUser = must(
      'users',
      await real('GET', '/branch/users', undefined, admin),
    ).body.branchUsers.find((u) => u.email === email && u.role === 'Member');
    if (!branchUser) throw new Error(`${userKey} is not a synthetic Member of this branch.`);
    const linked = must(
      'operators',
      await real('GET', '/operator', undefined, admin),
    ).body.operators.find((o) => o.userId === branchUser.userId);
    return (
      linked?.id ??
      must(
        'operator',
        await real(
          'POST',
          '/operator',
          { name: `Pessoa ${userKey} E2E`, userId: branchUser.userId },
          admin,
        ),
      ).body.id
    );
  };
  for (const os of targets) {
    const r = R.os[os];
    if (!r.divergence?.box || !r.divergence.steps?.approve)
      throw new Error('Seed the divergence stage first.');
    const userKey = user ?? personKey(os, 'memberB');
    let x = r.statementRerun;
    if (!x || x.user !== userKey) {
      // One turno day per rerun Member, never the other platform's (the server reclassifies a
      // day's exact candidate set): iOS 28/10 then 30/10, Android 29/10 then 31/10. The rule
      // starts with the statement month itself, since June and July may be locked by now.
      const n = (r.statementReruns?.length ?? 0) + (x ? 1 : 0);
      const day = 28 + 2 * n + (os === 'android' ? 1 : 0);
      if (day > 31) throw new Error(`No October day left for another ${label(os)} R14 rerun.`);
      if (x) (r.statementReruns ??= []).push(x);
      x = r.statementRerun = {
        user: userKey,
        date: `2026-10-${day}`,
        ruleFrom: '2026-10-01',
        steps: {},
      };
    }
    await ensureMember(userKey);
    x.operator ??= await operatorOfUser(userKey);
    const statement = must(
      'statement',
      await real(
        'GET',
        `/report/employee-statement?OperatorId=${x.operator}&Year=2026&Month=10&Page=1&PageSize=25`,
        undefined,
        admin,
      ),
    ).body;
    if (statement.commission.recordedPayItemId)
      throw new Error(`${label(os)} ${userKey} already has an October commission recorded.`);
    // Its own cashbox on the OS terminal: an earlier rerun may leave the divergence cashbox's last
    // turno reopened, which would hold the next opening.
    if (!x.box) {
      const box = must(
        'cashbox',
        await real(
          'POST',
          '/account/terminal',
          {
            name: `Caixa R${r.statementReruns?.length ?? 0} ${label(os)}`,
            createTabAccount: true,
            terminalId: state.day.os[os].terminal,
          },
          admin,
        ),
      ).body;
      must(
        'grant',
        await real('POST', `/operator/${x.operator}/accounts`, { accountId: box.id }, admin),
      );
      x.box = box.id;
    }
    x.rule ??= must(
      'rule',
      await real(
        'POST',
        '/people/commission-rule',
        {
          operatorId: x.operator,
          effectiveFrom: x.ruleFrom,
          effectiveTo: '2026-12-31',
          ratePercent: '10',
          includeBolaoFee: true,
          includeSpecialFee: true,
          includeExplicitSources: false,
          enabled: true,
          postedOn: today,
          reason: 'Fixture sintética: regra de comissão',
          evidence: 'Documento sintético E2E',
        },
        admin,
        key(),
      ),
    ).body.id;
    await save();
  }
  const host = await startPastHost(state);
  const past = client(host.url);
  const cmd = commands(past, tokens(state, past));
  try {
    for (const os of targets) {
      const r = R.os[os];
      const x = r.statementRerun;
      const box = x.box ?? r.divergence.box;
      const step = async (name, at, action) => {
        if (x.steps[name]) return;
        await host.at(`${x.date}T${at}`);
        await action();
        x.steps[name] = true;
        await save();
      };
      await step('start', '08:00:00', async () => {
        x.session = await cmd.start(x.user, box, x.operator);
      });
      await step('fee', '10:00:00', async () => {
        x.transaction = (
          await cmd.transaction(x.user, {
            date: x.date,
            value: '50.00',
            transactionTypeId: D.type,
            accountId: box,
            description: 'Tarifa de bolão avulsa',
          })
        ).id;
      });
      await step('count', '17:00:00', () =>
        cmd.count(x.user, x.session, 100, { BolaoFee: '20.00' }),
      );
      await step('submit', '17:10:00', () => cmd.submit(x.user, x.session));
      await step('finish', '17:30:00', () => cmd.finish(x.user, x.session));
      await step('approve', '18:00:00', () => cmd.approve(x.session));
    }
  } finally {
    await host.stop();
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* fees (past host): the special fees the employee statement lists                                   */
/* ------------------------------------------------------------------------------------------------ */

/**
 * Four November turnos of Member B on a cashbox of their own: a fee left unchanged, one changed two
 * days after it was published, one corrected to zero before it was sent and one whose turno was never sent (last, since
 * it stays under custody).
 */
async function fees() {
  const admin = await realToken('ana');
  for (const os of oses) {
    const r = R.os[os];
    const o = state.day.os[os];
    const f = (r.fees ??= { turnos: {} });
    if (f.box) continue;
    const box = must(
      'cashbox',
      await real(
        'POST',
        '/account/terminal',
        { name: `Caixa T ${label(os)}`, createTabAccount: true, terminalId: o.terminal },
        admin,
      ),
    ).body;
    for (const accountId of [box.id, box.tabAccountId])
      must(
        'grant',
        await real('POST', `/operator/${o.operators.memberB}/accounts`, { accountId }, admin),
      );
    f.box = box.id;
    await save();
  }
  const host = await startPastHost(state);
  const past = client(host.url);
  const pastToken = tokens(state, past);
  const cmd = commands(past, pastToken);
  try {
    for (const os of oses) {
      const f = R.os[os].fees;
      const memberB = personKey(os, 'memberB');
      for (const [slot, date, fee, later] of [
        ['unchanged', '2026-11-03', '12.00'],
        ['changed', '2026-11-04', '10.00', { date: '2026-11-06', fee: '14.00' }],
        ['zero', '2026-11-09', '0.00'],
        ['unofficial', '2026-11-10', '9.00'],
      ]) {
        const x = (f.turnos[slot] ??= { date, steps: {} });
        const step = async (name, on, at, action) => {
          if (x.steps[name]) return;
          await host.at(`${on}T${at}`);
          await action();
          x.steps[name] = true;
          await save();
        };
        await step('start', date, '08:00:00', async () => {
          x.session = await cmd.start(memberB, f.box, operatorOf(os, 'memberB'));
        });
        // A zero is listed when it replaced a value: one recorded from the start leaves no fee.
        if (slot === 'zero')
          await step('value', date, '16:50:00', () =>
            cmd.count(memberB, x.session, 100, { SpecialFee: '15.00' }),
          );
        await step('count', date, '17:00:00', () =>
          cmd.count(memberB, x.session, 100, { SpecialFee: fee }, slot === 'zero'),
        );
        if (slot === 'unofficial') continue;
        await step('submit', date, '17:10:00', () => cmd.submit(memberB, x.session));
        await step('finish', date, '17:30:00', () => cmd.finish(memberB, x.session));
        if (!later) continue;
        await step('recall', later.date, '09:00:00', async () =>
          must(
            'recall',
            await past('POST', `/session/${x.session}/recall`, undefined, await pastToken('ana')),
          ),
        );
        await step('recount', later.date, '09:10:00', () =>
          cmd.count('ana', x.session, 100, { SpecialFee: later.fee }, true),
        );
        await step('resubmit', later.date, '09:20:00', () => cmd.submit('ana', x.session));
      }
    }
  } finally {
    await host.stop();
  }
}

const run = { accounts, history, current, banking, people, divergence, fees };
if (rerun) {
  await rerunStatement(rerun);
  console.log('Statement rerun seeded; ids remain in private state.');
}
for (const stage of selected) {
  if (!run[stage]) {
    console.log(`Stage ${stage} is not implemented in this revision.`);
    continue;
  }
  if (R.done[stage]) {
    console.log(`Stage ${stage} already seeded.`);
    continue;
  }
  await run[stage]();
  R.done[stage] = true;
  await save();
  console.log(`Stage ${stage} seeded; ids remain in private state.`);
}
