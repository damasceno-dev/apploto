import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Component, useEffect, useEffect as mockEffect, useState, type ReactNode } from 'react';
import { Text } from 'react-native';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider, useShell } from '../../src/shell/provider';
import { useLeaveSource } from '../../src/shell/leave';
import * as navigation from '../../src/shell/navigation';
import { CLIENT_DELIVERY, type ClientDelivery } from '../../src/data/navigation';
import { ToastProvider } from '../../src/ui';
import { LedgerSurface, type LedgerSurfaceKey } from '../../src/ledger/surface';
import { nativeDeviceStore } from '../../src/storage/native';
import { rig, deferred, response } from './support';
import { deviceSteps, upTo, type Stop } from './device-steps';
import { renderThemed } from './ui/support';
import { ledgerServer, L, type LedgerOptions } from './ledger-server';
import { focusManager } from '@tanstack/react-query';

// Full M6 screens (sheets, pickers, providers) load cold in a fresh worker; behavior is unchanged.
configure({ asyncUtilTimeout: 10000 });
jest.setTimeout(20000);

let mockPath = '/transacoes';
let mockParams: Record<string, string> = {};
let mockParamsVersion = 0;
const mockParamsListeners = new Set<() => void>();
const mockParamsSubscribe = (listener: () => void) => {
  mockParamsListeners.add(listener);
  return () => void mockParamsListeners.delete(listener);
};
/** The router changes the params of the screen shown: what reads them renders again. */
const routeParams = (next: Record<string, string>) =>
  act(async () => {
    mockParams = next;
    mockParamsVersion += 1;
    for (const listener of mockParamsListeners) listener();
  });
const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  setParams: jest.fn((next: Record<string, string>) => {
    mockParams = { ...mockParams, ...next };
  }),
  canGoBack: () => true,
  canDismiss: () => false,
};
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  usePathname: () => mockPath,
  useGlobalSearchParams: () => mockParams,
  // Every screen reading the route's params renders again when they change, as with the router.
  useLocalSearchParams: () => {
    jest
      .requireActual<typeof import('react')>('react')
      .useSyncExternalStore(mockParamsSubscribe, () => mockParamsVersion);
    return mockParams;
  },
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void | (() => void)) => mockEffect(cb, [cb]),
}));
let mockKey = 0;
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  secureUuid: () => `40000000-0000-4000-8000-${String(++mockKey).padStart(12, '0')}`,
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
// The shell's own check of a destination, as it is: one test makes a destination unavailable.
jest.mock('../../src/shell/navigation', () => {
  const actual = jest.requireActual('../../src/shell/navigation');
  return { ...actual, permittedPath: jest.fn(actual.permittedPath) };
});

beforeEach(async () => {
  mockPath = '/transacoes';
  mockParams = {};
  jest.clearAllMocks();
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
});

async function setup(options: LedgerOptions = {}) {
  const r = rig();
  r.role(options.role ?? 'Member');
  const server = ledgerServer(options);
  r.intercept((path, init) => server.handle(path, init, r.calls));
  await r.ready();
  await r.engine.refresh({ selfContext: true });
  return { r, server };
}
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? (
      <Text testID="render-error">{String(this.state.error.stack)}</Text>
    ) : (
      this.props.children
    );
  }
}
/** Renders and waits for the provider's own session restore to settle before any interaction. */
/** The shell of the surface under test, as its last render saw it. */
const shellHandle: { current: ReturnType<typeof useShell> | null } = { current: null };
function GrabShell() {
  const value = useShell();
  mockEffect(() => {
    shellHandle.current = value;
  });
  return null;
}
async function mount(
  r: ReturnType<typeof rig>,
  destination: LedgerSurfaceKey,
  path: string,
  params: Record<string, string> = {},
  /** Rendered beside the surface, inside the shell. */
  beside: ReactNode = null,
) {
  // A shell of an earlier test is never the one this test drives.
  shellHandle.current = null;
  mockPath = path;
  mockParams = params;
  // The provider restarts the engine on mount (start → identity → branch); wait for that to finish.
  const statuses: string[] = [];
  const unsubscribe = r.engine.subscribe(() => statuses.push(r.engine.getSnapshot().status));
  const view = renderThemed(
    <Boundary>
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <GrabShell />
            <LedgerSurface destination={destination} />
            {beside}
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>
    </Boundary>,
  );
  await waitFor(() => {
    expect(statuses).toContain('starting');
    expect(r.engine.getSnapshot()).toMatchObject({
      status: 'branch',
      selfStatus: 'ready',
      writesPaused: false,
    });
  });
  unsubscribe();
  return view;
}
/** A ledger screen whose session provider stays mounted while the screen is left and opened again. */
async function mountLeaving(
  r: ReturnType<typeof rig>,
  destination: LedgerSurfaceKey,
  path: string,
  params: Record<string, string> = {},
) {
  // A shell of an earlier test is never the one this test drives.
  shellHandle.current = null;
  mockPath = path;
  mockParams = params;
  let show: (shown: boolean) => void = () => undefined;
  const expose = (set: (shown: boolean) => void) => {
    show = set;
  };
  function Screen() {
    const [shown, setShown] = useState(true);
    useEffect(() => expose(setShown), []);
    return shown ? <LedgerSurface destination={destination} /> : null;
  }
  // The provider restarts the engine on mount (start → identity → branch); wait for that to finish.
  const statuses: string[] = [];
  const unsubscribe = r.engine.subscribe(() => statuses.push(r.engine.getSnapshot().status));
  renderThemed(
    <Boundary>
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <GrabShell />
            <Screen />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>
    </Boundary>,
  );
  await waitFor(() => {
    expect(statuses).toContain('starting');
    expect(r.engine.getSnapshot()).toMatchObject({
      status: 'branch',
      selfStatus: 'ready',
      writesPaused: false,
    });
  });
  unsubscribe();
  return {
    leave: () => act(async () => show(false)),
    back: () => act(async () => show(true)),
  };
}
const until = async <T,>(read: () => T) => {
  let value!: T;
  await waitFor(() => {
    value = read();
  });
  return value;
};
const press = async (testID: string) => {
  const target = await until(() => {
    const node = screen.getByTestId(testID);
    if (node.props.accessibilityState?.disabled) throw new Error(`${testID} disabled`);
    return node;
  });
  await act(async () => fireEvent.press(target));
};
const choose = async (select: string, value: string) => {
  await press(select);
  await press(`${select}-option-${value}`);
};
const type = async (testID: string, text: string) => {
  const node = await screen.findByTestId(testID);
  await act(async () => fireEvent.changeText(node, text));
};
/** The confirmation's own button (the last element with that label: the dialog footer). */
const confirmLast = async (label: string) => {
  const target = await until(() => {
    const all = screen.getAllByLabelText(label);
    if (all.length < 2) throw new Error('dialog not open');
    return all.at(-1)!;
  });
  await act(async () => fireEvent.press(target));
};
/** Dates commit on blur/submit, like the native keyboard's Done. */
const typeDate = async (testID: string, text: string) => {
  const node = await screen.findByTestId(testID);
  await act(async () => fireEvent.changeText(node, text));
  await act(async () => fireEvent(node, 'blur'));
};
/** A captured write; its body is asserted structurally (property access on a known JSON shape). */
type Body = Record<string, unknown> & { items?: { expectedVersion: number }[] };
const writes = (
  r: ReturnType<typeof rig>,
  path: string,
): { body: Body; headers: Record<string, string>; path: string; url: string }[] =>
  r.calls.filter((c) => c.method !== 'GET' && c.path === path) as never;
const disabled = (testID: string) =>
  screen.getByTestId(testID).props.accessibilityState?.disabled === true;
/** The form opens Clientes to create a client from its client field: the router takes it. */
const toClientes = async (field: string) => {
  const before = mockRouter.push.mock.calls.length;
  await press(`${field}-new`);
  await until(() =>
    expect(
      mockRouter.push.mock.calls
        .slice(before)
        .some(([href]) => (href as { pathname: string }).pathname === '/clientes'),
    ).toBe(true),
  );
};
/** What Clientes's **Voltar com este cliente** leaves for the form that opened it (`CLIENT_DELIVERY`). */
const delivered = (clientId: string, destination: LedgerSurfaceKey) =>
  act(async () => {
    const delivery: ClientDelivery = {
      clientId,
      origin: destination === 'create' ? 'create' : 'plan-new',
    };
    shellHandle.current!.scoped.set(CLIENT_DELIVERY, delivery);
  });

describe('Transactions list', () => {
  it('reads the server page with the route filter; Members never send OperatorId; rows show Automática from structure', async () => {
    const { r, server } = await setup({ activeSession: true });
    const sale = server.add({
      transactionTypeId: L.sale,
      accountId: L.tab,
      value: 30,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    server.add({
      transactionTypeId: L.saleCounterpart,
      accountId: L.box,
      value: 30,
      date: '2026-10-27T00:00:00',
      generationKind: 'FiadoSale',
      generatedFromTransactionId: sale.id,
    });
    await mount(r, 'transactions', '/transacoes', {
      operatorId: L.otherOp,
      mine: 'false',
      from: '2026-10-27',
      to: '2026-10-27',
    });
    expect(await screen.findByText('2 transações')).toBeTruthy();
    const list = r.calls.filter((c) => c.path === '/transaction' && c.method === 'GET');
    expect(
      list.every((c) => !c.url.includes('OperatorId') && c.url.includes('DateFrom=2026-10-27')),
    ).toBe(true);
    expect(screen.getAllByText('Automática')).toHaveLength(1);
    expect(screen.queryByText(/Total/)).toBeNull();
  });
  it('the M5 Draft blocker shows the server own/other split and "nothing pending" only after a fresh read', async () => {
    const { r, server } = await setup({ activeSession: true });
    const mine = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 5,
      date: '2026-10-27T00:00:00',
      status: 'Draft',
    });
    server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 6,
      date: '2026-10-27T00:00:00',
      status: 'Draft',
      recordedByOperatorId: L.otherOp,
    });
    await mount(r, 'transactions', '/transacoes', {
      accountId: L.box,
      from: '2026-10-27',
      to: '2026-10-27',
      status: 'Draft',
    });
    await waitFor(() => expect(screen.getByTestId('list-blocker').props).toBeTruthy());
    expect(await screen.findByText(/1 sua · 1 de outros operadores/)).toBeTruthy();
    // Opening a row keeps the filter and the row for return focus.
    await act(async () =>
      fireEvent.press(screen.getByLabelText(new RegExp(`Abrir transação: Despesa, .*5,00`))),
    );
    expect(mockRouter.push.mock.calls.at(-1)?.[0]).toMatchObject({
      pathname: '/transacoes/[id]',
      params: { id: mine.id },
    });
  });
});

describe('Transaction — Create', () => {
  it('fast entry: complete candidate → fenced preview → one idempotent create → Draft receipt → explicit finalize with If-Match', async () => {
    const { r } = await setup({ activeSession: true });
    await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.expense);
    await type('create-value', '12,50');
    expect(await screen.findByTestId('create-preview-cash-blind')).toBeTruthy();
    expect(writes(r, '/transaction')).toHaveLength(0);
    await press('create-save-draft');
    expect(await screen.findByTestId('ledger-receipt')).toBeTruthy();
    const created = writes(r, '/transaction');
    expect(created).toHaveLength(1);
    expect(created[0]!.headers['idempotency-key']).toMatch(/^40000000-/);
    expect(created[0]!.body).toMatchObject({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 12.5,
      saveAsDraft: true,
    });
    expect(created[0]!.body.openingAcknowledgment).toBeUndefined();
    await press('ledger-receipt-finalize');
    await screen.findByTestId('ledger-receipt-finalized');
    const finalize = r.calls.find((c) => c.path.endsWith('/finalize'))!;
    expect(finalize.headers['if-match']).toBe('"1"');
    expect(writes(r, '/transaction')).toHaveLength(1);
  });
  it('excludes system and repayment types from the type list', async () => {
    const { r } = await setup({ activeSession: true });
    await mount(r, 'create', '/transacoes/nova');
    await press('create-type');
    expect(await screen.findByTestId(`create-type-option-${L.expense}`)).toBeTruthy();
    for (const hidden of [L.cashMethod, L.pixMethod, L.saleCounterpart, L.safeOut, L.conversion])
      expect(screen.queryByTestId(`create-type-option-${hidden}`)).toBeNull();
  });
  it('a late preview never overwrites the current candidate', async () => {
    const { r, server } = await setup({ activeSession: true });
    const slow = deferred<void>();
    server.state.previewDelay.set('10', slow.promise);
    await mount(r, 'create', '/transacoes/nova');
    await choose('create-type', L.sale);
    await choose('create-account', L.tab);
    await choose('create-client', L.ana);
    await type('create-value', '10,00');
    await waitFor(() => expect(r.calls.some((c) => c.path === '/transaction/preview')).toBe(true));
    await type('create-value', '20,00');
    await screen.findByText(/Fiado de Ana: \+R\$\s20,00/);
    await act(async () => slow.resolve());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/Fiado de Ana: \+R\$\s10,00/)).toBeNull();
    expect(writes(r, '/transaction')).toHaveLength(0);
  });
  it('no active turno: the opening is confirmed explicitly and travels atomically on the same create (no separate Start)', async () => {
    const { r, server } = await setup({ activeSession: false });
    await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.income);
    await type('create-value', '7,00');
    expect(await screen.findByTestId('create-opening')).toBeTruthy();
    await waitFor(() => expect(disabled('create-save')).toBe(true));
    await act(async () =>
      fireEvent(screen.getByTestId('create-opening-confirm'), 'checkedChange', true),
    );
    await press('create-save');
    await screen.findByTestId('ledger-receipt-started');
    const create = writes(r, '/transaction')[0]!;
    expect(create.body.openingAcknowledgment).toEqual({
      sourceKind: 'PreviousSession',
      sourceId: expect.any(String),
      sourceRevision: 4,
      explicitZero: false,
      items: [{ productId: L.product, value: 100 }],
    });
    expect(r.calls.some((c) => c.path === '/session/start')).toBe(false);
    expect(server.state.sessionsStarted).toBe(1);
  });
  it('an unknown outcome survives remount: nothing is sent until the explicit identical retry, which replays one row', async () => {
    const { r, server } = await setup({ activeSession: true });
    server.state.lose.add('POST /transaction');
    const view = await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.expense);
    await type('create-value', '3,00');
    await press('create-save');
    expect(await screen.findByTestId('create-intent-uncertain')).toBeTruthy();
    view.unmount();
    await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    expect(await screen.findByTestId('create-intent-uncertain')).toBeTruthy();
    expect(writes(r, '/transaction')).toHaveLength(1);
    await press('create-intent-retry');
    expect(await screen.findByTestId('ledger-receipt')).toBeTruthy();
    const sent = writes(r, '/transaction');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.headers['idempotency-key']).toBe(sent[0]!.headers['idempotency-key']);
    expect(sent[1]!.body).toEqual(sent[0]!.body);
    expect([...server.state.rows.values()].filter((row) => row.value === 3)).toHaveLength(1);
  });
  it('a verification refused by the rate limit leaves the outcome unknown and the form closed', async () => {
    const { r, server } = await setup({ activeSession: true });
    server.state.lose.add('POST /transaction');
    await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.expense);
    await type('create-value', '3,00');
    await press('create-save');
    await screen.findByTestId('create-intent-uncertain');
    server.state.fail.set('POST /transaction', { status: 429, message: 'Muitas tentativas.' });
    await press('create-intent-retry');
    await screen.findByText(/A verificação foi recusada; o resultado da operação original/);
    expect(screen.getByTestId('create-intent-uncertain')).toBeTruthy();
    expect(screen.queryByTestId('create-intent-refused')).toBeNull();
    await press('create-intent-retry');
    expect(await screen.findByTestId('ledger-receipt')).toBeTruthy();
    const sent = writes(r, '/transaction');
    expect(new Set(sent.map((c) => c.headers['idempotency-key'])).size).toBe(1);
    expect([...server.state.rows.values()].filter((row) => row.value === 3)).toHaveLength(1);
  });
  it('a fiado sale writes its cashbox leg server-side; the form never offers a second saída', async () => {
    const { r, server } = await setup({ activeSession: true });
    await mount(r, 'create', '/transacoes/nova');
    await choose('create-type', L.sale);
    await choose('create-account', L.tab);
    expect(await screen.findByTestId('create-fiado-pair')).toBeTruthy();
    await choose('create-client', L.ana);
    await type('create-value', '40,00');
    await press('create-save');
    await screen.findByTestId('ledger-receipt-generated');
    expect(JSON.stringify(writes(r, '/transaction')[0]!.body)).not.toMatch(/HandsOut/);
    expect(
      [...server.state.rows.values()].filter((row) => row.generationKind === 'FiadoSale'),
    ).toHaveLength(1);
  });
});

describe('Transaction — Edit', () => {
  it('stale If-Match keeps the edit; an explicit reread shows the current version; adoption sends the new version', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id });
    await type('detail-description', 'meu texto');
    row.version = 5; // another actor changed it
    row.description = 'deles';
    await press('detail-save');
    expect(await screen.findByTestId('detail-refused')).toBeTruthy();
    expect(screen.getByTestId('detail-description').props.value).toBe('meu texto');
    expect(disabled('detail-save')).toBe(true);
    await press('detail-reconcile');
    expect(await screen.findByTestId('detail-stale')).toBeTruthy();
    await press('detail-stale-adopt');
    await press('detail-save');
    await screen.findByTestId('detail-receipt');
    const puts = r.calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => c.headers['if-match'])).toEqual(['"1"', '"5"']);
    expect(puts[1]!.body).toEqual({
      description: 'meu texto',
      dueDate: '2026-10-27',
      clientId: null,
      transactionTime: null,
    });
  });
  it("generated rows and other operators' rows are read-only with their reason and source link", async () => {
    const { r, server } = await setup({ activeSession: true });
    const sale = server.add({
      transactionTypeId: L.sale,
      accountId: L.tab,
      value: 30,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    const leg = server.add({
      transactionTypeId: L.saleCounterpart,
      accountId: L.box,
      value: 30,
      date: '2026-10-27T00:00:00',
      generationKind: 'FiadoSale',
      generatedFromTransactionId: sale.id,
    });
    const view = await mount(r, 'edit', `/transacoes/${leg.id}`, { id: leg.id });
    expect(await screen.findByTestId('detail-generated')).toBeTruthy();
    expect(screen.queryByTestId('detail-edit')).toBeNull();
    expect(screen.getByTestId('detail-open-source')).toBeTruthy();
    view.unmount();
    const other = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 2,
      date: '2026-10-27T00:00:00',
      recordedByOperatorId: L.otherOp,
    });
    await mount(r, 'edit', `/transacoes/${other.id}`, { id: other.id });
    expect(
      await screen.findByText('Registrada por outro operador: somente leitura para você.'),
    ).toBeTruthy();
    expect(screen.queryByTestId('detail-cancel')).toBeNull();
  });
  it('the cancellation reason is closed while the cancellation is on the way or its outcome is unknown, until it is checked', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id });
    await press('detail-cancel');
    await type('detail-cancel-reason', 'erro de lançamento');
    // Held on the way, then answered 503: never executed, so its outcome is unknown.
    const gate = deferred<void>();
    r.intercept(async (path, init) => {
      if (path === `/transaction/${row.id}/cancel` && init.method === 'POST') {
        await gate.promise;
        return response({ errorMessages: ['Indisponível.'] }, 503);
      }
      return server.handle(path, init, r.calls);
    });
    const closed = () => screen.getByTestId('detail-cancel-reason').props.editable === false;
    await confirmLast('Cancelar transação');
    // On the way.
    await until(() => expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1));
    expect(closed()).toBe(true);
    // Its outcome unknown.
    await act(async () => gate.resolve());
    await until(() => expect(screen.getAllByTestId('detail-uncertain').length).toBeGreaterThan(0));
    expect(closed()).toBe(true);
    await act(async () => fireEvent.press(screen.getAllByTestId('detail-reconcile').at(-1)!));
    await until(() => expect(closed()).toBe(false));
    expect(screen.getByTestId('detail-cancel-reason').props.value).toBe('erro de lançamento');
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
    expect(row.status).toBe('Active');
  });
  const correction = async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id });
    await press('detail-recreate');
    await type('detail-cancel-reason', 'valor errado');
    return { r, server, row };
  };
  /** The new transaction, copied from the one cancelled, is the screen asked for last. */
  const opened = (id: string) =>
    until(() =>
      expect(mockRouter.push.mock.calls.at(-1)?.[0]).toMatchObject({
        pathname: '/transacoes/nova',
        params: { copyOf: id },
      }),
    );
  it('a correction of value, account, type or date cancels this transaction, then opens the new one copied from it', async () => {
    const { r, row } = await correction();
    await press('detail-cancel-dialog-confirm');
    await opened(row.id);
    expect(row.status).toBe('Cancelled');
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
    expect(shellHandle.current!.notice).toBeNull();
    expect(screen.queryByTestId('detail-replacement')).toBeNull();
  });
  it('a correction opens the new transaction also when this one cannot be read again after its cancellation', async () => {
    const { r, server, row } = await correction();
    r.intercept(async (path, init) => {
      if (row.status === 'Cancelled' && path === `/transaction/${row.id}` && init.method === 'GET')
        return response({ errorMessages: ['Indisponível.'] }, 503);
      return server.handle(path, init, r.calls);
    });
    await press('detail-cancel-dialog-confirm');
    await opened(row.id);
    expect(row.status).toBe('Cancelled');
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
  });
  it('a correction whose new transaction cannot open from here is not offered, and nothing is cancelled for it', async () => {
    const permitted = navigation.permittedPath as unknown as jest.Mock;
    const real = permitted.getMockImplementation()!;
    try {
      const { r, row } = await correction();
      // The new transaction stops being a destination while the confirmation is open.
      permitted.mockImplementation((value: unknown, role: unknown) =>
        typeof value === 'string' && value.startsWith('/transacoes/nova?copyOf=')
          ? false
          : real(value, role),
      );
      await type('detail-cancel-reason', 'valor errado de novo');
      expect(screen.queryByTestId('detail-recreate')).toBeNull();
      expect(screen.getByTestId('detail-cancel')).toBeTruthy();
      await act(async () => fireEvent.press(screen.getByTestId('detail-cancel-dialog-confirm')));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(0);
      expect(row.status).toBe('Active');
      expect(mockRouter.push).not.toHaveBeenCalled();
    } finally {
      permitted.mockImplementation(real);
    }
  });
  it('a correction whose new transaction did not open once this one was cancelled says so, and opens it from there', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    // Another text on this screen is only here (it could not be kept): leaving asks first.
    let only = true;
    const giveUp = jest.fn(() => {
      only = false;
    });
    function Elsewhere() {
      useLeaveSource({ onlyHere: () => only, settle: async () => undefined, giveUp }, only);
      return null;
    }
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id }, <Elsewhere />);
    await press('detail-recreate');
    await type('detail-cancel-reason', 'valor errado');
    await press('detail-cancel-dialog-confirm');
    // The person stays, to keep that text: the new transaction does not open.
    await screen.findByText(LEAVE_UNKEPT);
    await press('leave-stay');
    expect(await screen.findByTestId('detail-replacement')).toBeTruthy();
    expect(row.status).toBe('Cancelled');
    expect(mockRouter.push).not.toHaveBeenCalled();
    // From the notice, once that text is given up.
    await press('detail-replacement-open');
    await screen.findByText(LEAVE_UNKEPT);
    await press('leave-discard');
    await opened(row.id);
    await until(() => expect(screen.queryByTestId('detail-replacement')).toBeNull());
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
  });
  /**
   * The router as the person moves: the screen it opens is the one shown from the next render on.
   * This one stays mounted under it, with its own record.
   */
  const follow = (own: Record<string, string>) => {
    const to = (href: { pathname: string; params?: Record<string, string> }) => {
      const params: Record<string, string> = { ...href.params };
      delete params.branchId;
      mockPath = href.pathname.replace(
        /\[(\w+)\]/g,
        (part: string, name: string) => params[name] ?? part,
      );
      mockParams = { ...params, ...own };
    };
    mockRouter.push.mockImplementation(to);
    mockRouter.replace.mockImplementation(to);
    mockRouter.dismissTo.mockImplementation(to);
  };
  const pushed = () =>
    mockRouter.push.mock.calls.map(([href]) => (href as { pathname: string }).pathname);
  afterEach(() => {
    mockRouter.push.mockReset();
    mockRouter.replace.mockReset();
    mockRouter.dismissTo.mockReset();
  });
  it('a correction opens its new transaction once the cancellation is answered: the read of this one after it, ending once the person went elsewhere, opens nothing there', async () => {
    const { r, server, row } = await correction();
    follow({ id: row.id });
    // This transaction's read after its cancellation is held.
    const reread = deferred<void>();
    r.intercept(async (path, init) => {
      if (row.status === 'Cancelled' && path === `/transaction/${row.id}` && init.method === 'GET')
        await reread.promise;
      return server.handle(path, init, r.calls);
    });
    await press('detail-cancel-dialog-confirm');
    // The cancellation was answered here.
    await screen.findByTestId('detail-receipt');
    // The person goes to Clientes.
    await act(async () => {
      await shellHandle.current!.navigate('/clientes', true);
    });
    expect(mockPath).toBe('/clientes');
    await act(async () => reread.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(pushed()).toEqual(['/transacoes/nova', '/clientes']);
    expect(mockPath).toBe('/clientes');
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
  });
  it("a correction answered once the person went elsewhere takes no other screen's place: back on this transaction, it says so and opens the new one from there", async () => {
    const { r, server, row } = await correction();
    follow({ id: row.id });
    // The cancellation's answer is held.
    const answer = deferred<void>();
    r.intercept(async (path, init) => {
      if (path === `/transaction/${row.id}/cancel` && init.method === 'POST') await answer.promise;
      return server.handle(path, init, r.calls);
    });
    await press('detail-cancel-dialog-confirm');
    await until(() => expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1));
    // Meanwhile the person goes to Clientes (a link, say).
    await act(async () => {
      await shellHandle.current!.navigate('/clientes', true);
    });
    await act(async () => answer.resolve());
    await screen.findByTestId('detail-receipt');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(pushed()).toEqual(['/clientes']);
    expect(mockPath).toBe('/clientes');
    expect(row.status).toBe('Cancelled');
    // Back on this transaction (opened again from there): it says the new one did not open, and
    // opens it.
    await act(async () => {
      await shellHandle.current!.navigate(`/transacoes/${row.id}`, true);
    });
    expect(mockPath).toBe(`/transacoes/${row.id}`);
    expect(await screen.findByTestId('detail-replacement')).toBeTruthy();
    await press('detail-replacement-open');
    await opened(row.id);
    expect(pushed()).toEqual(['/clientes', '/transacoes/[id]', '/transacoes/nova']);
  });
  it('a correction answered once the router took another screen, before that screen shows, opens nothing over it', async () => {
    const { r, server, row } = await correction();
    // The router takes route changes and shows them later (none shows here).
    const answer = deferred<void>();
    r.intercept(async (path, init) => {
      if (path === `/transaction/${row.id}/cancel` && init.method === 'POST') await answer.promise;
      return server.handle(path, init, r.calls);
    });
    await press('detail-cancel-dialog-confirm');
    await until(() => expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1));
    await act(async () => {
      expect(await shellHandle.current!.navigate('/clientes', true)).toBe(true);
    });
    expect(mockPath).toBe(`/transacoes/${row.id}`);
    await act(async () => answer.resolve());
    await screen.findByTestId('detail-receipt');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(pushed()).toEqual(['/clientes']);
    expect(row.status).toBe('Cancelled');
    expect(screen.getByTestId('detail-replacement')).toBeTruthy();
  });
  it('a correction opens its new transaction once: two presses on its notice in one moment open one', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    // Another text on this screen is only here at first: leaving asks.
    let only = true;
    function Elsewhere() {
      useLeaveSource(
        { onlyHere: () => only, settle: async () => undefined, giveUp: () => undefined },
        only,
      );
      return null;
    }
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id }, <Elsewhere />);
    await press('detail-recreate');
    await type('detail-cancel-reason', 'valor errado');
    await press('detail-cancel-dialog-confirm');
    await screen.findByText(LEAVE_UNKEPT);
    await press('leave-stay');
    expect(await screen.findByTestId('detail-replacement')).toBeTruthy();
    // That text is kept now; two touches on the notice before the screen shows what the first did.
    only = false;
    const open = screen.getByTestId('detail-replacement-open');
    await act(async () => {
      fireEvent.press(open);
      fireEvent.press(open);
    });
    await opened(row.id);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(pushed()).toEqual(['/transacoes/nova']);
  });
  it('a correction whose new transaction the router could not open says so, and opens it from there', async () => {
    const { r, row } = await correction();
    mockRouter.push.mockImplementationOnce(() => {
      throw new Error('Navegação indisponível.');
    });
    await press('detail-cancel-dialog-confirm');
    expect(await screen.findByTestId('detail-replacement')).toBeTruthy();
    await until(() => expect(shellHandle.current!.notice).toBe('Não foi possível abrir a tela.'));
    expect(row.status).toBe('Cancelled');
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    await press('detail-replacement-open');
    await opened(row.id);
    await until(() => expect(screen.queryByTestId('detail-replacement')).toBeNull());
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
  });
  /** The cancellation is applied on the server, and its answer is lost on the way back. */
  const lostAnswer = (
    r: ReturnType<typeof rig>,
    server: ReturnType<typeof ledgerServer>,
    id: string,
  ) =>
    r.intercept(async (path, init) => {
      if (path === `/transaction/${id}/cancel` && init.method === 'POST') {
        await server.handle(path, init, r.calls);
        return response({ errorMessages: ['Indisponível.'] }, 503);
      }
      return server.handle(path, init, r.calls);
    });
  it('a correction refused by the server (cancelled meanwhile by someone else) offers no new transaction after the reread', async () => {
    const { r, server, row } = await correction();
    // Another manager cancels it first: this cancellation is refused (409).
    r.intercept(async (path, init) => {
      if (path === `/transaction/${row.id}/cancel` && init.method === 'POST') {
        row.status = 'Cancelled';
        row.cancelledAt = '2026-10-27T13:00:00Z';
        row.version += 1;
        return response({ errorMessages: ['A transação já está cancelada.'] }, 409);
      }
      return server.handle(path, init, r.calls);
    });
    await press('detail-cancel-dialog-confirm');
    await until(() => expect(screen.getAllByTestId('detail-reconcile').length).toBeGreaterThan(0));
    await act(async () => fireEvent.press(screen.getAllByTestId('detail-reconcile').at(-1)!));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByTestId('detail-replacement')).toBeNull();
    expect(screen.queryByText(/Transação cancelada no servidor/)).toBeNull();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
  });
  it('a correction whose cancellation answer was lost, found applied by the reread, says the transaction is cancelled and opens the new one only when asked', async () => {
    const { r, server, row } = await correction();
    lostAnswer(r, server, row.id);
    await press('detail-cancel-dialog-confirm');
    await until(() => expect(screen.getAllByTestId('detail-uncertain').length).toBeGreaterThan(0));
    expect(row.status).toBe('Cancelled');
    await act(async () => fireEvent.press(screen.getAllByTestId('detail-reconcile').at(-1)!));
    expect(await screen.findByTestId('detail-replacement')).toBeTruthy();
    expect(screen.getByTestId('detail-receipt')).toHaveTextContent(
      /Transação cancelada no servidor\./,
    );
    expect(screen.queryByTestId('detail-stale')).toBeNull();
    expect(screen.queryByText(/nada foi salvo/)).toBeNull();
    // The new transaction is its own action: it opens from the notice, not from the reread.
    expect(mockRouter.push).not.toHaveBeenCalled();
    await press('detail-replacement-open');
    await opened(row.id);
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
  });
  it('a cancellation whose answer was lost, found applied by the reread, says the transaction is cancelled', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id });
    lostAnswer(r, server, row.id);
    await press('detail-cancel');
    await type('detail-cancel-reason', 'erro de lançamento');
    await confirmLast('Cancelar transação');
    await until(() => expect(screen.getAllByTestId('detail-uncertain').length).toBeGreaterThan(0));
    await act(async () => fireEvent.press(screen.getAllByTestId('detail-reconcile').at(-1)!));
    await until(() =>
      expect(screen.getByTestId('detail-receipt')).toHaveTextContent(
        /Transação cancelada no servidor\./,
      ),
    );
    expect(screen.queryByTestId('detail-stale')).toBeNull();
    expect(screen.queryByTestId('detail-replacement')).toBeNull();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(writes(r, `/transaction/${row.id}/cancel`)).toHaveLength(1);
  });
});

describe('a new transaction copied from another', () => {
  const cancelled = (server: ReturnType<typeof ledgerServer>) =>
    server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
      description: 'Conta de luz',
      status: 'Cancelled',
      cancelledAt: '2026-10-27T13:00:00Z',
    });
  /** Answers the read of `id` with `answer` while it says so; the server answers otherwise. */
  const reading = (
    r: ReturnType<typeof rig>,
    server: ReturnType<typeof ledgerServer>,
    id: string,
    answer: () => Promise<Response | undefined>,
  ) =>
    r.intercept(async (path, init) => {
      if (path === `/transaction/${id}` && (init.method ?? 'GET') === 'GET') {
        const answered = await answer();
        if (answered) return answered;
      }
      return server.handle(path, init, r.calls);
    });
  it('the form waits for the read of what it copies: nothing is typed before the copy is in, and what is typed after it stays', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = cancelled(server);
    const read = deferred<void>();
    reading(r, server, row.id, async () => {
      await read.promise;
      return undefined;
    });
    await mount(r, 'create', '/transacoes/nova', { copyOf: row.id });
    expect(await screen.findByLabelText('Lendo a transação de origem…')).toBeTruthy();
    expect(screen.queryByTestId('create-value')).toBeNull();
    expect(screen.queryByTestId('create-description')).toBeNull();
    await act(async () => read.resolve());
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
    expect(screen.getByTestId('create-description').props.value).toBe('Conta de luz');
    expect(screen.getByTestId('create-copy')).toBeTruthy();
    await type('create-value', '12,50');
    await type('create-description', 'Conta de luz corrigida');
    // The app back in the foreground: what was typed stays (the copy is decided, and not read again).
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.getByTestId('create-value').props.value).toBe('12,50');
    expect(screen.getByTestId('create-description').props.value).toBe('Conta de luz corrigida');
  });
  it('a transaction that is not cancelled is not copied: the form says so and opens clean', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
      description: 'Conta de luz',
    });
    await mount(r, 'create', '/transacoes/nova', { copyOf: row.id });
    expect(await screen.findByTestId('create-copy-refused')).toBeTruthy();
    expect(screen.queryByTestId('create-copy')).toBeNull();
    expect(screen.queryByText('Nova transação a partir de uma cancelada.')).toBeNull();
    expect(screen.getByTestId('create-value').props.value).toBe('');
    expect(screen.getByTestId('create-description').props.value).toBe('');
    expect(row.status).toBe('Active');
    expect(writes(r, '/transaction')).toHaveLength(0);
  });
  it('a copy that could not be read says so, and is read again', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = cancelled(server);
    let failing = true;
    reading(r, server, row.id, async () =>
      failing ? response({ errorMessages: ['Indisponível.'] }, 503) : undefined,
    );
    await mount(r, 'create', '/transacoes/nova', { copyOf: row.id });
    expect(await screen.findByTestId('create-copy-failed')).toBeTruthy();
    expect(screen.queryByTestId('create-value')).toBeNull();
    failing = false;
    await press('create-copy-retry');
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
    expect(screen.getByTestId('create-copy')).toBeTruthy();
  });
  it('a copy that could not be read lets the person go on without it: the form opens clean, and nothing is copied later', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = cancelled(server);
    let failing = true;
    reading(r, server, row.id, async () =>
      failing ? response({ errorMessages: ['Indisponível.'] }, 503) : undefined,
    );
    await mount(r, 'create', '/transacoes/nova', { copyOf: row.id });
    await press('create-copy-drop');
    expect(screen.getByTestId('create-value').props.value).toBe('');
    await type('create-value', '3,00');
    failing = false;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.getByTestId('create-value').props.value).toBe('3,00');
    expect(screen.queryByTestId('create-copy')).toBeNull();
  });
  it('the copy is made from a read for this form: a read of that transaction kept from before it was cancelled is not taken', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
      description: 'Conta de luz',
    });
    const form = await mountLeaving(r, 'create', '/transacoes/nova', { copyOf: row.id });
    expect(await screen.findByTestId('create-copy-refused')).toBeTruthy();
    await form.leave();
    // The transaction is cancelled meanwhile (by its correction, say), and the form opens again for it
    // in the same session, moments later.
    row.status = 'Cancelled';
    row.cancelledAt = '2026-10-27T13:00:00Z';
    await form.back();
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
    expect(screen.getByTestId('create-description').props.value).toBe('Conta de luz');
    expect(screen.getByTestId('create-copy')).toBeTruthy();
    expect(screen.queryByTestId('create-copy-refused')).toBeNull();
  });
  it('the copy is made from a read started for this visit of the form: one still on its way from an earlier visit is not taken', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
      description: 'Conta de luz',
    });
    // The first read is answered as the transaction was then (Active), and held on the way.
    const held = deferred<void>();
    let reads = 0;
    r.intercept(async (path, init) => {
      if (path === `/transaction/${row.id}` && (init.method ?? 'GET') === 'GET' && ++reads === 1) {
        const early = await server.handle(path, init, r.calls);
        await held.promise;
        return early;
      }
      return server.handle(path, init, r.calls);
    });
    const form = await mountLeaving(r, 'create', '/transacoes/nova', { copyOf: row.id });
    await until(() => expect(reads).toBe(1));
    await form.leave();
    // The transaction is cancelled meanwhile; the form opens again for it, and the earlier read ends.
    row.status = 'Cancelled';
    row.cancelledAt = '2026-10-27T13:00:00Z';
    await form.back();
    await act(async () => held.resolve());
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
    expect(screen.getByTestId('create-copy')).toBeTruthy();
    expect(screen.queryByTestId('create-copy-refused')).toBeNull();
    expect(reads).toBe(2);
  });
  /** The router keeps the form mounted and changes its source to `id`. */
  const linkTo = (id: string) => routeParams({ copyOf: id });
  const water = (server: ReturnType<typeof ledgerServer>, status: 'Cancelled' | 'Active') =>
    server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 24,
      date: '2026-10-27T00:00:00',
      description: 'Conta de água',
      ...(status === 'Cancelled' ? { status, cancelledAt: '2026-10-27T13:00:00Z' } : {}),
    });
  it('a link to the form for another source, on the form already shown, copies that source', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const first = cancelled(server);
    const second = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 24,
      date: '2026-10-27T00:00:00',
      description: 'Conta de água',
      status: 'Cancelled',
      cancelledAt: '2026-10-27T13:00:00Z',
    });
    await mount(r, 'create', '/transacoes/nova', { copyOf: first.id });
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
    // The router keeps the form mounted and changes its source.
    await linkTo(second.id);
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('24,00'));
    expect(screen.getByTestId('create-description').props.value).toBe('Conta de água');
    expect(
      r.calls.filter((c) => c.method === 'GET' && c.path === `/transaction/${second.id}`),
    ).toHaveLength(1);
  });
  it('a link to a source that is not cancelled, on the form copied from another, keeps nothing of that one', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const first = cancelled(server);
    const second = water(server, 'Active');
    await mount(r, 'create', '/transacoes/nova', { copyOf: first.id });
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
    await linkTo(second.id);
    expect(await screen.findByTestId('create-copy-refused')).toBeTruthy();
    expect(screen.getByTestId('create-value').props.value).not.toBe('9,00');
    expect(screen.getByTestId('create-description').props.value).not.toBe('Conta de luz');
  });
  it.each(['receipt shown', 'Nova transação pressed'])(
    'a link to another source once the first was saved (%s) shows that source copied',
    async (after) => {
      const { r, server } = await setup({ role: 'Manager', activeSession: true });
      const first = cancelled(server);
      const second = water(server, 'Cancelled');
      await mount(r, 'create', '/transacoes/nova', { copyOf: first.id });
      await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
      await press('create-save');
      await screen.findByTestId('ledger-receipt');
      if (after === 'Nova transação pressed') await press('ledger-receipt-new');
      await linkTo(second.id);
      await until(() => expect(screen.getByTestId('create-value').props.value).toBe('24,00'));
      expect(screen.queryByTestId('ledger-receipt')).toBeNull();
      expect(screen.getByTestId('create-description').props.value).toBe('Conta de água');
      expect(
        r.calls.filter((c) => c.method === 'GET' && c.path === `/transaction/${second.id}`),
      ).toHaveLength(1);
    },
  );
  it('back from Clientes on a fresh form instance of a copy, what was typed comes back with the new client: the copy is not applied again', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = cancelled(server);
    const form = await mountLeaving(r, 'create', '/transacoes/nova', { copyOf: row.id });
    await until(() => expect(screen.getByTestId('create-value').props.value).toBe('9,00'));
    await type('create-value', '12,50');
    // Let the device copy be written, open Clientes from the form, then the router opens a new
    // instance with the client.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await toClientes('create-client');
    await form.leave();
    await delivered(L.ana, 'create');
    mockParams = { copyOf: row.id, clientId: L.ana };
    await form.back();
    await waitFor(() => expect(screen.getByTestId('create-value').props.value).toBe('12,50'));
    expect(screen.getByTestId('create-client').props.accessibilityLabel).toMatch(/Ana/);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(screen.getByTestId('create-value').props.value).toBe('12,50');
    expect(screen.getByTestId('create-client').props.accessibilityLabel).toMatch(/Ana/);
    expect(writes(r, '/transaction')).toHaveLength(0);
  });
});

describe('Installment plan', () => {
  it('the server schedule must be accepted before saving; the plan finalizes atomically with every Draft id and version', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const view = await mount(r, 'plan-new', '/transacoes/cheque-pre-datado/novo');
    await choose('plan-type', L.cheque);
    await choose('plan-account', L.bank);
    await type('plan-value', '300,00');
    await act(async () => fireEvent.press(screen.getByLabelText('Gerar mensais')));
    await typeDate('plan-first-due', '27/11/2026');
    await type('plan-count', '3');
    expect(await screen.findByTestId('plan-preview-row-3')).toBeTruthy();
    expect(disabled('plan-save-draft')).toBe(true);
    await act(async () => fireEvent(screen.getByTestId('plan-accept'), 'checkedChange', true));
    await press('plan-save-draft');
    await screen.findByTestId('plan-receipt');
    const created = writes(r, '/transaction/installment');
    expect(created).toHaveLength(1);
    expect(created[0]!.body).toMatchObject({
      autoGenerateInstallments: true,
      installmentCount: 3,
      saveAsDraft: true,
    });
    view.unmount();
    const rows = [...server.state.rows.values()];
    const origin = rows[0]!.originTransactionId!;
    await mount(r, 'plan', `/transacoes/cheque-pre-datado/${origin}`, { id: origin });
    expect(await screen.findByText('Plano de cheques · Rascunho')).toBeTruthy();
    // A stale version refuses the whole plan: nothing becomes Active.
    rows[1]!.version = 7;
    await press('plan-finalize');
    await confirmLast('Finalizar plano');
    expect(await screen.findByTestId('plan-finalize-state')).toBeTruthy();
    expect(rows.every((row) => row.status === 'Draft')).toBe(true);
    await press('plan-reread');
    await waitFor(() => expect(screen.queryByTestId('plan-finalize-state')).toBeNull());
    await press('plan-finalize');
    await confirmLast('Finalizar plano');
    await screen.findByText('Plano de cheques · Ativo');
    const finalizes = r.calls.filter((c) => c.path.endsWith('/finalize'));
    expect(finalizes).toHaveLength(2);
    expect(finalizes[1]!.body).toEqual({
      installments: rows.map((row) => ({
        transactionId: row.id,
        version: row.id === rows[1]!.id ? 7 : 1,
      })),
    });
    expect(rows.every((row) => row.status === 'Active')).toBe(true);
    // No per-row finalize loop pretending atomicity.
    expect(r.calls.some((c) => /^\/transaction\/[0-9a-f-]{36}\/finalize$/.test(c.path))).toBe(
      false,
    );
  });
});

describe('Client statement and Receber pagamento', () => {
  it('a Member without a Tab grant gets the explanation and no statement request', async () => {
    const { r } = await setup({ grants: [L.box] });
    await mount(r, 'statement', `/clientes/${L.ana}/extrato`, { id: L.ana });
    expect(await screen.findByText('Extrato de fiado indisponível para seu perfil.')).toBeTruthy();
    expect(r.calls.some((c) => c.path.includes('fiado-statement'))).toBe(false);
  });
  it('no default method: confirming without one is refused locally; PIX has no cashbox leg; Dinheiro writes it', async () => {
    const { r, server } = await setup({ activeSession: true });
    server.add({
      transactionTypeId: L.sale,
      accountId: L.tab,
      value: 50,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    const view = await mount(r, 'payment', `/clientes/${L.ana}/receber`, { id: L.ana });
    expect(await screen.findByTestId('payment-balance')).toBeTruthy();
    await choose('payment-account', L.tab);
    await type('payment-value', '20,00');
    await press('payment-confirm');
    expect(await screen.findByText('Escolha a forma de pagamento.')).toBeTruthy();
    expect(writes(r, '/transaction/fiado-payment')).toHaveLength(0);
    await press(`payment-method-${L.pixMethod}`);
    expect(await screen.findByText('Não entra no caixa')).toBeTruthy();
    await press('payment-confirm');
    await screen.findByTestId('payment-after-balance');
    expect(writes(r, '/transaction/fiado-payment')[0]!.body).not.toHaveProperty(
      'openingAcknowledgment',
    );
    expect(
      [...server.state.rows.values()].some((row) => row.generationKind === 'FiadoCashRepayment'),
    ).toBe(false);
    view.unmount();
    await mount(r, 'payment', `/clientes/${L.ana}/receber`, { id: L.ana });
    await choose('payment-account', L.tab);
    await type('payment-value', '10,00');
    await press(`payment-method-${L.cashMethod}`);
    expect(await screen.findByText('Dinheiro entra no caixa')).toBeTruthy();
    await press('payment-confirm');
    await screen.findByTestId('payment-after-balance');
    expect(
      [...server.state.rows.values()].filter((row) => row.generationKind === 'FiadoCashRepayment'),
    ).toHaveLength(1);
    expect(screen.getByTestId('payment-after-balance').props.children).toMatch(/20,00 · em aberto/);
  });
});

describe('Depósito Dinheiro', () => {
  it('one protected two-leg transfer: cashbox out and generated cofre in, never two manual rows', async () => {
    const { r, server } = await setup({ activeSession: true });
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await choose('safe-destination', L.safe);
    await type('safe-value', '100,00');
    await press('safe-confirm');
    expect(await screen.findByTestId('safe-receipt')).toBeTruthy();
    expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
    expect(writes(r, '/transaction')).toHaveLength(0);
    expect(screen.getByTestId('safe-open-in')).toBeTruthy();
    expect([...server.state.rows.values()].map((row) => row.generationKind)).toEqual([
      null,
      'SafeCashDeposit',
    ]);
  });
});

describe('Cheque lifecycle', () => {
  it('custody → deposit → return → re-present from the exact cheque id and current version', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const cheque = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 80,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
    expect(await screen.findByText('No caixa')).toBeTruthy();
    await press('cheque-action-custody');
    await choose('cheque-sheet-account', L.safe);
    await press('cheque-sheet-confirm');
    expect(await screen.findByText('No cofre')).toBeTruthy();
    await press('cheque-action-deposit');
    await choose('cheque-sheet-account', L.bank);
    await press('cheque-sheet-confirm');
    expect(await screen.findByTestId('cheque-result')).toBeTruthy();
    expect(screen.getByTestId('cheque-result').props).toBeTruthy();
    await screen.findByText('Depositado');
    await press('cheque-action-return');
    await typeDate('cheque-sheet-next', '10/11/2026');
    await type('cheque-sheet-reason', '11');
    await press('cheque-sheet-confirm');
    await screen.findByText('Devolvido');
    await press('cheque-action-represent');
    await press('cheque-sheet-confirm');
    await screen.findByText('Reapresentado (aguardando depósito)');
    const commands = r.calls.filter((c) => c.path.startsWith('/cheque/'));
    expect(commands.map((c) => c.path)).toEqual([
      '/cheque/custody',
      '/cheque/deposit',
      `/cheque/${cheque.id}/return`,
      `/cheque/${cheque.id}/represent`,
    ]);
    expect(
      commands.map((c) => {
        const body = c.body as { items?: { expectedVersion: number }[]; expectedVersion?: number };
        return body.items?.[0]?.expectedVersion ?? body.expectedVersion;
      }),
    ).toEqual([0, 1, 2, 3]);
    expect(commands[2]!.body).toMatchObject({
      clientId: L.ana,
      nextExpectedDepositDate: '2026-11-10',
      returnReason: '11',
    });
    expect(new Set(commands.map((c) => c.headers['idempotency-key'])).size).toBe(4);
  });
  it('conversion ends the cheque and creates one fiado debt without a cashbox leg', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const cheque = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 60,
      date: '2026-10-27T00:00:00',
      clientId: L.bruno,
    });
    await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
    await press('cheque-action-convert');
    await choose('cheque-sheet-account', L.tab);
    await press('cheque-sheet-confirm');
    await screen.findByText('Convertido em fiado');
    const conversions = [...server.state.rows.values()].filter(
      (row) => row.generationKind === 'ChequeFiadoConversion',
    );
    expect(conversions).toHaveLength(1);
    expect(conversions[0]).toMatchObject({ accountId: L.tab, clientId: L.bruno, value: 60 });
    expect([...server.state.rows.values()].filter((row) => row.accountId === L.box)).toHaveLength(
      1,
    );
  });
  it('the sheet fields are closed while its operation is on the way or its outcome is unknown', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const cheque = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 70,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
    await press('cheque-action-deposit');
    await choose('cheque-sheet-account', L.bank);
    await type('cheque-sheet-description', 'Depósito do dia');
    const gate = deferred<void>();
    server.state.hold.set('POST /cheque/deposit', gate.promise);
    server.state.lose.add('POST /cheque/deposit');
    const closed = () => [
      disabled('cheque-sheet-account'),
      screen.getByTestId('cheque-sheet-occurred').props.editable === false,
      screen.getByTestId('cheque-sheet-description').props.editable === false,
    ];
    await press('cheque-sheet-confirm');
    // On the way.
    await until(() => expect(writes(r, '/cheque/deposit')).toHaveLength(1));
    expect(closed()).toEqual([true, true, true]);
    // Its outcome unknown.
    await act(async () => gate.resolve());
    await screen.findByTestId('cheque-sheet-intent-uncertain');
    expect(closed()).toEqual([true, true, true]);
    await press('cheque-sheet-intent-retry');
    await screen.findByText('Depositado');
    const sent = writes(r, '/cheque/deposit');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toEqual(sent[0]!.body);
    expect(server.state.receipts.size).toBe(1);
  });
  it('the selected-cheques fields are closed while the batch is on the way or its outcome is unknown', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const first = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 40,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    const second = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 50,
      date: '2026-10-27T00:00:00',
      clientId: L.bruno,
    });
    await mount(r, 'transactions', '/transacoes', { from: '2026-10-27', to: '2026-10-27' });
    await act(async () =>
      fireEvent(await screen.findByTestId('list-select-cheques'), 'valueChange', true),
    );
    await press(`list-select-${first.id}`);
    await press(`list-select-${second.id}`);
    await press('list-batch');
    await choose('cheque-batch-account', L.safe);
    const gate = deferred<void>();
    server.state.hold.set('POST /cheque/custody', gate.promise);
    server.state.lose.add('POST /cheque/custody');
    const closed = () => [
      disabled('cheque-batch-account'),
      screen.getByTestId('cheque-batch-occurred').props.editable === false,
    ];
    await press('cheque-batch-confirm');
    // On the way.
    await until(() => expect(writes(r, '/cheque/custody')).toHaveLength(1));
    expect(closed()).toEqual([true, true]);
    // Its outcome unknown.
    await act(async () => gate.resolve());
    await screen.findByTestId('cheque-batch-intent-uncertain');
    expect(closed()).toEqual([true, true]);
    await press('cheque-batch-intent-retry');
    await screen.findByTestId('cheque-batch-done');
    const sent = writes(r, '/cheque/custody');
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toEqual(sent[0]!.body);
    expect(sent[1]!.headers['idempotency-key']).toBe(sent[0]!.headers['idempotency-key']);
  });
});

describe('M6 edge matrix', () => {
  it('a turno started by someone else after the opening was confirmed refuses locally, keeps the form and sends nothing', async () => {
    const { r, server } = await setup({ activeSession: false });
    await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.income);
    await type('create-value', '8,00');
    await act(async () =>
      fireEvent(await screen.findByTestId('create-opening-confirm'), 'checkedChange', true),
    );
    server.state.activeSession = '90000000-0000-4000-8000-000000000777';
    await press('create-save');
    expect(await screen.findByTestId('create-opening-problem')).toBeTruthy();
    expect(writes(r, '/transaction')).toHaveLength(0);
    expect(screen.getByTestId('create-value').props.value).toBe('8,00');
  });
  it('a failed turno re-read at the confirmation is said and sends nothing; the next confirmation sends once', async () => {
    const { r, server } = await setup({ activeSession: true });
    server.add({
      transactionTypeId: L.sale,
      accountId: L.tab,
      value: 50,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'payment', `/clientes/${L.ana}/receber`, { id: L.ana });
    await choose('payment-account', L.tab);
    await type('payment-value', '10,00');
    await press(`payment-method-${L.cashMethod}`);
    expect(await screen.findByTestId('payment-active')).toBeTruthy();
    server.state.fail.set('GET /session/opening-proposal', {
      status: 503,
      message: 'Serviço indisponível',
    });
    await press('payment-confirm');
    // The failed read is shown (never a silent no-op) and blocks the confirmation until reread.
    expect(await screen.findByTestId('payment-proposal-error')).toBeTruthy();
    expect(disabled('payment-confirm')).toBe(true);
    expect(writes(r, '/transaction/fiado-payment')).toHaveLength(0);
    expect(screen.getByTestId('payment-value').props.value).toBe('10,00');
    await act(async () => fireEvent.press(screen.getByText('Tentar novamente')));
    expect(await screen.findByText(/Nada foi enviado; tente de novo\./)).toBeTruthy();
    await press('payment-confirm');
    await screen.findByTestId('payment-after-balance');
    expect(writes(r, '/transaction/fiado-payment')).toHaveLength(1);
  });
  it('a refused atomic opening keeps every typed value and starts nothing', async () => {
    const { r, server } = await setup({ activeSession: false });
    server.state.fail.set('POST /transaction', {
      status: 409,
      message: 'A abertura proposta mudou.',
    });
    await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.income);
    await type('create-value', '9,00');
    await act(async () =>
      fireEvent(await screen.findByTestId('create-opening-confirm'), 'checkedChange', true),
    );
    await press('create-save');
    expect(await screen.findByText('A abertura proposta mudou.')).toBeTruthy();
    expect(server.state.sessionsStarted).toBe(0);
    expect(screen.getByTestId('create-value').props.value).toBe('9,00');
  });
  it('the confirmed receipt stays when the follow-up reads fail; nothing is re-sent', async () => {
    const { r, server } = await setup({ activeSession: true });
    await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.expense);
    await type('create-value', '4,00');
    server.state.fail.set('GET /transaction', { status: 500, message: 'Falha.' });
    await press('create-save');
    expect(await screen.findByTestId('ledger-receipt')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByTestId('ledger-receipt')).toBeTruthy();
    expect(writes(r, '/transaction')).toHaveLength(1);
  });
  it('an unlinked Manager never sends Mine (a server no-op that would look like "mine")', async () => {
    const { r } = await setup({ role: 'Manager', linked: false });
    await mount(r, 'transactions', '/transacoes', { mine: 'true' });
    await screen.findByTestId('list-heading');
    await waitFor(() => expect(r.calls.some((c) => c.path === '/transaction')).toBe(true));
    expect(
      r.calls.filter((c) => c.path === '/transaction').every((c) => !c.url.includes('Mine=')),
    ).toBe(true);
    expect(screen.queryByTestId('list-mine')).toBeNull();
  });
  it('a Member saves an own same-day correction without the Manager-only impact preview', async () => {
    const { r, server } = await setup({ activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 3,
      date: '2026-10-27T00:00:00',
    });
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id });
    await type('detail-description', 'corrigido');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(r.calls.some((c) => c.path.endsWith('/edit-preview'))).toBe(false);
    await press('detail-save');
    await screen.findByTestId('detail-receipt');
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });
  it('the statement maps a negative balance to client credit, never re-signed', async () => {
    const { r, server } = await setup({ activeSession: true });
    server.add({
      transactionTypeId: L.sale,
      accountId: L.tab,
      value: 80,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    server.add({
      transactionTypeId: L.pixMethod,
      accountId: L.tab,
      value: 90,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'statement', `/clientes/${L.ana}/extrato`, { id: L.ana });
    const outstanding = await screen.findByTestId('statement-outstanding');
    expect(outstanding.props.children).toMatch(/\+R\$\s10,00 · crédito do cliente/);
    expect(screen.getByTestId('statement-oldest').props.children).toMatch(/nenhuma/);
  });
  it('an unknown cheque deposit is verified by the identical retry: one bank receipt, never a second deposit', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const cheque = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 70,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    server.state.lose.add('POST /cheque/deposit');
    await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
    await press('cheque-action-deposit');
    await choose('cheque-sheet-account', L.bank);
    await press('cheque-sheet-confirm');
    expect(await screen.findByTestId('cheque-sheet-intent-uncertain')).toBeTruthy();
    await press('cheque-sheet-intent-retry');
    await screen.findByText('Depositado');
    const deposits = r.calls.filter((c) => c.path === '/cheque/deposit');
    expect(deposits).toHaveLength(2);
    expect(deposits[0]!.headers['idempotency-key']).toBe(deposits[1]!.headers['idempotency-key']);
    expect(server.state.receipts.size).toBe(1);
  });
  it('a receivable with settlement events refuses cancellation verbatim; no compensating row is written', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const cheque = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 50,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
    await press('cheque-action-custody');
    await choose('cheque-sheet-account', L.safe);
    await press('cheque-sheet-confirm');
    await screen.findByText('No cofre');
    const before = server.state.rows.size;
    await press('detail-cancel');
    await type('detail-cancel-reason', 'erro');
    await confirmLast('Cancelar transação');
    expect(
      await screen.findByText('O recebível já tem eventos e não pode ser cancelado.'),
    ).toBeTruthy();
    expect(server.state.rows.size).toBe(before);
    expect(cheque.status).toBe('Active');
  });
  it('the Draft blocker clears only after a fresh read shows none', async () => {
    const { r, server } = await setup({ activeSession: true });
    const draft = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 5,
      date: '2026-10-27T00:00:00',
      status: 'Draft',
    });
    const view = await mount(r, 'transactions', '/transacoes', {
      accountId: L.box,
      from: '2026-10-27',
      to: '2026-10-27',
      status: 'Draft',
    });
    expect(await screen.findByText(/Rascunhos que bloqueiam/)).toBeTruthy();
    draft.status = 'Active';
    // Nothing changes on screen until the list is actually read again.
    expect(screen.queryByText(/Nenhum rascunho pendente em/)).toBeNull();
    view.unmount();
    await mount(r, 'transactions', '/transacoes', {
      accountId: L.box,
      from: '2026-10-27',
      to: '2026-10-27',
      status: 'Draft',
    });
    expect(await screen.findByText(/Nenhum rascunho pendente em Caixa 1/)).toBeTruthy();
  });
});

it('a missing proposal needs the explicit zero, then the confirmation, then sends explicitZero only', async () => {
  const { r } = await setup({ activeSession: false, missingProposal: true });
  await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
  await choose('create-type', L.income);
  await type('create-value', '6,00');
  await act(async () => fireEvent.press(await screen.findByTestId('create-opening-zero')));
  await waitFor(() =>
    expect(screen.getByTestId('create-opening-zero').props.accessibilityState?.checked).toBe(true),
  );
  // Until the opening is confirmed the preview would only be refused: nothing is asked.
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(r.calls.some((c) => c.path === '/transaction/preview')).toBe(false);
  await act(async () => fireEvent.press(screen.getByTestId('create-opening-confirm')));
  expect(await screen.findByTestId('create-preview-cash-opening')).toBeTruthy();
  expect(screen.queryByTestId('create-preview-cash-none')).toBeNull();
  const preview = r.calls.find((c) => c.path === '/transaction/preview')!;
  expect((preview.body as { openingAcknowledgment: unknown }).openingAcknowledgment).toEqual({
    explicitZero: true,
    items: [],
  });
  await press('create-save');
  await screen.findByTestId('ledger-receipt-started');
  expect(writes(r, '/transaction')[0]!.body.openingAcknowledgment).toEqual({
    explicitZero: true,
    items: [],
  });
});

it('Nova transação after a receipt starts a fresh form whose input is retained on the device again', async () => {
  const { r } = await setup({ activeSession: true });
  await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
  await choose('create-type', L.expense);
  await type('create-value', '2,00');
  await press('create-save');
  await press('ledger-receipt-new');
  await choose('create-type', L.expense);
  await type('create-value', '7,00');
  await waitFor(async () => {
    const keys = await nativeDeviceStore.getAllKeys();
    const values = await Promise.all(keys.map((k) => nativeDeviceStore.getItem(k)));
    expect(values.some((v) => v?.includes('"value":"700"'))).toBe(true);
  });
});

it('a cancelled preview request is asked again, never shown as unavailable', async () => {
  const { r, server } = await setup({ activeSession: true });
  let first = true;
  const original = server.handle;
  r.intercept(async (path, init) => {
    if (path === '/transaction/preview' && first) {
      first = false;
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }
    return original(path, init, r.calls);
  });
  await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
  await choose('create-type', L.expense);
  await type('create-value', '5,00');
  expect(await screen.findByTestId('create-preview')).toBeTruthy();
  expect(screen.queryByTestId('create-preview-error')).toBeNull();
  expect(r.calls.filter((c) => c.path === '/transaction/preview').length).toBeGreaterThanOrEqual(2);
});

it('a client created in Clientes comes back selected and is not cleared by the list read before it existed', async () => {
  const { r, server } = await setup({ activeSession: true });
  void server;
  let created = false;
  const original = (path: string, init: RequestInit) => server.handle(path, init, r.calls);
  r.intercept(async (path, init) => {
    if (path === '/client' && (init.method ?? 'GET') === 'GET' && created)
      return new Response(
        JSON.stringify({
          clients: [
            { id: L.ana, name: 'Ana', phone: '1', branchId: 'b' },
            {
              id: '90000000-0000-4000-8000-000000000072',
              name: 'Nova Cliente',
              phone: '1',
              branchId: 'b',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    return original(path, init);
  });
  await mount(r, 'create', '/transacoes/nova', { accountId: L.box });
  await choose('create-type', L.expense);
  await screen.findByTestId('create-client');
  // Back from Clientes with the fresh client in the route; any render now reads it.
  created = true;
  mockParams = { accountId: L.box, clientId: '90000000-0000-4000-8000-000000000072' };
  await type('create-value', '1,00');
  await waitFor(() =>
    expect(screen.getByTestId('create-client').props.accessibilityLabel).toMatch(/Nova Cliente/),
  );
  expect(screen.queryByTestId('create-cleared')).toBeNull();
});

it('back from Clientes on a fresh form instance, the typed values come back with the new client', async () => {
  const { r } = await setup({ activeSession: true });
  const form = await mountLeaving(r, 'create', '/transacoes/nova', { accountId: L.box });
  await choose('create-type', L.expense);
  await type('create-value', '9,90');
  // Let the device copy be written, open Clientes from the form, then the router opens a new
  // instance with the client.
  await new Promise((resolve) => setTimeout(resolve, 300));
  await toClientes('create-client');
  await form.leave();
  await delivered(L.ana, 'create');
  mockParams = { accountId: L.box, clientId: L.ana };
  await form.back();
  await waitFor(() => expect(screen.getByTestId('create-value').props.value).toBe('9,90'));
  expect(screen.getByTestId('create-client').props.accessibilityLabel).toMatch(/Ana/);
  expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  expect(writes(r, '/transaction')).toHaveLength(0);
});

describe('back from Clientes after the form gave up what it typed', () => {
  const forms = {
    'a new transaction': {
      role: undefined,
      destination: 'create' as LedgerSurfaceKey,
      route: '/transacoes/nova',
      params: { accountId: L.box },
      value: 'create-value',
      client: 'create-client',
    },
    'a cheque plan': {
      role: 'Manager' as const,
      destination: 'plan-new' as LedgerSurfaceKey,
      route: '/transacoes/cheque-pre-datado/novo',
      params: {} as Record<string, string>,
      value: 'plan-value',
      client: 'plan-client',
    },
  };
  it.each(Object.keys(forms))(
    '%s: an older text on the device is not restored with the new client; it stays offered',
    async (name) => {
      const form = forms[name as keyof typeof forms];
      const { r } = await setup({ role: form.role, activeSession: true });
      // An older visit leaves R$ 77 on the device.
      const app = await mountLeaving(r, form.destination, form.route, form.params);
      await type(form.value, '77,00');
      await wait(300);
      await app.leave();
      // This visit types another amount (it waits: the older text is in its place), opens Clientes
      // and gives up what it typed.
      await app.back();
      await screen.findByText('Há texto guardado neste dispositivo.');
      await type(form.value, '12,00');
      await wait(300);
      await press(`${form.client}-new`);
      await screen.findByText(LEAVE_UNKEPT);
      await press('leave-discard');
      await until(() =>
        expect(
          mockRouter.push.mock.calls.some(
            ([href]) => (href as { pathname: string }).pathname === '/clientes',
          ),
        ).toBe(true),
      );
      await app.leave();
      await delivered(L.ana, form.destination);
      mockParams = { ...form.params, clientId: L.ana };
      await app.back();
      await wait(300);
      expect(screen.getByTestId(form.value).props.value).not.toBe('77,00');
      expect(screen.getByText('Há texto guardado neste dispositivo.')).toBeTruthy();
    },
  );
});

describe('a trip to Clientes and the text it may restore', () => {
  const typed = async (r: ReturnType<typeof rig>) => {
    const app = await mountLeaving(r, 'create', '/transacoes/nova', { accountId: L.box });
    await choose('create-type', L.expense);
    await type('create-value', '77,00');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await toClientes('create-client');
    await app.leave();
    return app;
  };
  const offered = async () => {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.getByTestId('create-value').props.value).not.toBe('77,00');
    expect(screen.getByText('Há texto guardado neste dispositivo.')).toBeTruthy();
  };
  it('given up (Back without a client), it restores nothing on a later link with a client', async () => {
    const { r } = await setup({ role: 'Manager', activeSession: true });
    const app = await typed(r);
    // Back from Clientes without a client; the person leaves the form.
    await app.back();
    await screen.findByTestId('create-value');
    await app.leave();
    // A link to the form with a client, not a return from that trip.
    mockParams = { accountId: L.box, clientId: L.ana };
    await app.back();
    await offered();
  });
  it('a link with a client right after it, not its return, restores nothing', async () => {
    const { r } = await setup({ role: 'Manager', activeSession: true });
    const app = await typed(r);
    mockParams = { accountId: L.box, clientId: L.ana };
    await app.back();
    await offered();
  });
  it('its return restores the text once: the form shown again later with that client offers it', async () => {
    const { r } = await setup({ role: 'Manager', activeSession: true });
    const app = await typed(r);
    await delivered(L.ana, 'create');
    mockParams = { accountId: L.box, clientId: L.ana };
    await app.back();
    await waitFor(() => expect(screen.getByTestId('create-value').props.value).toBe('77,00'));
    await app.leave();
    await app.back();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(screen.getByTestId('create-value').props.value).not.toBe('77,00');
  });
});

describe('back from Clientes while the earlier send of the form is on the way', () => {
  type Returning = {
    readonly role?: 'Manager';
    readonly destination: LedgerSurfaceKey;
    readonly route: string;
    readonly params: Record<string, string>;
    readonly resource: string;
    readonly path: string;
    readonly fill: () => Promise<void>;
    readonly amount: string;
    /** What `fill` types in `amount`. */
    readonly typed: string;
    /** Another amount, typed on the form that came back. */
    readonly meanwhile: string;
    readonly submit: string;
    readonly receipt: string;
    /** The form's client field. */
    readonly client: string;
  };
  const returning: Record<string, Returning> = {
    'a new transaction': {
      destination: 'create',
      route: '/transacoes/nova',
      params: { accountId: L.box },
      resource: 'ledger/create',
      path: '/transaction',
      fill: async () => {
        await choose('create-type', L.expense);
        await type('create-value', '9,90');
      },
      amount: 'create-value',
      typed: '9,90',
      meanwhile: '5,00',
      submit: 'create-save',
      receipt: 'ledger-receipt',
      client: 'create-client',
    },
    'a cheque plan': {
      role: 'Manager',
      destination: 'plan-new',
      route: '/transacoes/cheque-pre-datado/novo',
      params: {},
      resource: 'ledger/plan',
      path: '/transaction/installment',
      fill: async () => {
        await choose('plan-type', L.cheque);
        await choose('plan-account', L.bank);
        await type('plan-value', '300,00');
        await act(async () => fireEvent.press(screen.getByLabelText('Gerar mensais')));
        await typeDate('plan-first-due', '27/11/2026');
        await type('plan-count', '3');
        await screen.findByTestId('plan-preview-row-3');
        await act(async () => fireEvent(screen.getByTestId('plan-accept'), 'checkedChange', true));
      },
      amount: 'plan-value',
      typed: '300,00',
      meanwhile: '150,00',
      submit: 'plan-save-draft',
      receipt: 'plan-receipt',
      client: 'plan-client',
    },
  };
  /**
   * Sends the form with the write that marks its text as sent held, and comes back from Clientes with
   * a new client meanwhile, on a fresh form.
   */
  const sendAndReturn = async (form: Returning, r: ReturnType<typeof rig>) => {
    const app = await mountLeaving(r, form.destination, form.route, form.params);
    await form.fill();
    await wait(300);
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const gate = deferred<void>();
    let marks = 0;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.') && key.endsWith(`:${form.resource}`) && ++marks === 1)
        await gate.promise;
      return writing(key, ...rest);
    });
    const restore = () => void write.mockImplementation(writing);
    try {
      await press(form.submit);
      await until(() => expect(marks).toBe(1));
      await toClientes(form.client);
      await app.leave();
      await delivered(L.ana, form.destination);
      mockParams = { ...form.params, clientId: L.ana };
      await app.back();
      await wait(300);
    } catch (error) {
      restore();
      throw error;
    }
    return { app, release: () => act(async () => gate.resolve()), restore };
  };
  it.each(Object.keys(returning))(
    '%s: what that send took is not restored until it is settled, and nothing of it stays once it registers',
    async (name) => {
      const form = returning[name]!;
      const { r } = await setup({ role: form.role, activeSession: true });
      const { app, release, restore } = await sendAndReturn(form, r);
      try {
        // That send is on the way: what it took is not restored on its own.
        expect(screen.getByTestId(form.amount).props.value).toBe('');
        expect(writes(r, form.path)).toHaveLength(0);
        await release();
        await until(() => expect(writes(r, form.path)).toHaveLength(1));
        // Registered: this visit shows its receipt; it is gone from the device, and nothing was
        // restored in its place.
        await screen.findByTestId(form.receipt);
        await waitFor(async () => expect(await deviceCopies()).toEqual([]));
        await wait(300);
        expect(screen.queryByTestId(form.amount)).toBeNull();
        expect(await deviceCopies()).toEqual([]);
      } finally {
        restore();
      }
      // The next visit finds nothing to offer.
      await app.leave();
      mockParams = form.params;
      await app.back();
      await wait(300);
      expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
      expect(screen.getByTestId(form.amount).props.value).toBe('');
      expect(writes(r, form.path)).toHaveLength(1);
    },
  );
  it.each(Object.keys(returning))(
    '%s: refused, what that send took stays offered, and never replaces what was typed meanwhile',
    async (name) => {
      const form = returning[name]!;
      const { r, server } = await setup({ role: form.role, activeSession: true });
      server.state.fail.set(`POST ${form.path}`, { status: 422, message: 'Recusado.' });
      const { release, restore } = await sendAndReturn(form, r);
      try {
        await type(form.amount, form.meanwhile);
        await release();
        await until(() => expect(writes(r, form.path)).toHaveLength(1));
        // Not registered, and read here: the earlier text is offered, and what was typed stays.
        await screen.findByText('Há texto guardado neste dispositivo.');
        await wait(300);
        expect(screen.getByTestId(form.amount).props.value).toBe(form.meanwhile);
        const copies = await deviceCopies();
        expect(copies).toHaveLength(1);
        expect(copies[0]).not.toContain(L.ana);
        expect(copies[0]).not.toContain('"sent":true');
      } finally {
        restore();
      }
      expect(writes(r, form.path)).toHaveLength(1);
    },
  );
  it.each(Object.keys(returning))(
    '%s: refused, what that send took comes back with the new client once the refusal is read here',
    async (name) => {
      const form = returning[name]!;
      const { r, server } = await setup({ role: form.role, activeSession: true });
      server.state.fail.set(`POST ${form.path}`, { status: 422, message: 'Recusado.' });
      const { release, restore } = await sendAndReturn(form, r);
      try {
        expect(screen.getByTestId(form.amount).props.value).toBe('');
        await release();
        await until(() => expect(writes(r, form.path)).toHaveLength(1));
        // Not registered: what was typed before leaving comes back for review with the new client,
        // kept as unsent.
        await waitFor(() => expect(screen.getByTestId(form.amount).props.value).toBe(form.typed));
        await waitFor(async () => {
          const copies = await deviceCopies();
          expect(copies).toHaveLength(1);
          expect(copies[0]).toContain(L.ana);
          expect(copies[0]).not.toContain('"sent":true');
        });
      } finally {
        restore();
      }
      await wait(300);
      expect(writes(r, form.path)).toHaveLength(1);
    },
  );
});

it('a self-context re-check during Receber pagamento keeps the screen (and its receipt) mounted', async () => {
  const { r, server } = await setup({ activeSession: true });
  server.add({
    transactionTypeId: L.sale,
    accountId: L.tab,
    value: 50,
    date: '2026-10-27T00:00:00',
    clientId: L.ana,
  });
  await mount(r, 'payment', `/clientes/${L.ana}/receber`, { id: L.ana });
  await choose('payment-account', L.tab);
  await type('payment-value', '10,00');
  await press(`payment-method-${L.pixMethod}`);
  // An authority re-check (as before a protected send) must not tear the form down.
  await act(async () => {
    await r.engine.recheckSelfContext();
  });
  expect(screen.getByTestId('payment-value').props.value).toBe('10,00');
  await press('payment-confirm');
  expect(await screen.findByTestId('payment-after-balance')).toBeTruthy();
});

describe('M6 review corrections', () => {
  const fillPlan = async (value: string, account = L.bank) => {
    await choose('plan-type', L.cheque);
    await choose('plan-account', account);
    await type('plan-value', value);
    await act(async () => fireEvent.press(screen.getByLabelText('Gerar mensais')));
    await typeDate('plan-first-due', '27/11/2026');
    await type('plan-count', '3');
  };
  it('a plan restored on return from Clientes sends the value edited after the restore', async () => {
    const { r } = await setup({ role: 'Manager', activeSession: true });
    const form = await mountLeaving(r, 'plan-new', '/transacoes/cheque-pre-datado/novo');
    await fillPlan('300,00');
    await new Promise((resolve) => setTimeout(resolve, 300));
    await toClientes('plan-client');
    await form.leave();
    await delivered(L.ana, 'plan-new');
    mockParams = { clientId: L.ana };
    await form.back();
    await waitFor(() => expect(screen.getByTestId('plan-value').props.value).toBe('300,00'));
    await type('plan-value', '600,00');
    await screen.findByText(/total R\$\s600,00/);
    await act(async () => fireEvent(screen.getByTestId('plan-accept'), 'checkedChange', true));
    await press('plan-save-draft');
    await screen.findByTestId('plan-receipt');
    expect(writes(r, '/transaction/installment')[0]!.body).toMatchObject({
      value: 600,
      clientId: L.ana,
    });
  });
  it('an edit made while the turno is being checked is not sent without accepting it', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    await mount(r, 'plan-new', '/transacoes/cheque-pre-datado/novo');
    await fillPlan('300,00', L.box);
    await screen.findByTestId('plan-preview-row-3');
    await act(async () => fireEvent(screen.getByTestId('plan-accept'), 'checkedChange', true));
    const gate = deferred<void>();
    server.state.hold.set('GET /session/opening-proposal', gate.promise);
    await act(async () => fireEvent.press(screen.getByTestId('plan-save-draft')));
    await type('plan-value', '600,00');
    server.state.hold.delete('GET /session/opening-proposal');
    await act(async () => gate.resolve());
    expect(await screen.findByTestId('plan-changed')).toBeTruthy();
    expect(writes(r, '/transaction/installment')).toHaveLength(0);
  });
  it('after a payment the balance shown is a fresh read; a failed reread never shows the old balance', async () => {
    const { r, server } = await setup({ activeSession: true });
    server.add({
      transactionTypeId: L.sale,
      accountId: L.tab,
      value: 50,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'payment', `/clientes/${L.ana}/receber`, { id: L.ana });
    await screen.findByTestId('payment-balance');
    await choose('payment-account', L.tab);
    await type('payment-value', '20,00');
    await press(`payment-method-${L.pixMethod}`);
    server.state.fail.set(`GET /client/${L.ana}/fiado-statement`, {
      status: 503,
      message: 'Indisponível.',
    });
    await press('payment-confirm');
    expect(await screen.findByTestId('payment-after-error')).toBeTruthy();
    expect(screen.queryByTestId('payment-after-balance')).toBeNull();
    expect(screen.queryByText(/50,00 · em aberto/)).toBeNull();
    await act(async () => fireEvent.press(screen.getByLabelText('Reler saldo')));
    expect((await screen.findByTestId('payment-after-balance')).props.children).toMatch(
      /30,00 · em aberto/,
    );
  });
  it('a failed cheque reread after a confirmed command keeps the receipt and offers no new action', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const cheque = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 80,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
    await press('cheque-action-custody');
    await choose('cheque-sheet-account', L.safe);
    // Every reread fails from now on (the detail screen and the card share that read).
    r.intercept(async (path, init) =>
      path === `/receivable/${cheque.id}` && (init.method ?? 'GET') === 'GET'
        ? new Response(JSON.stringify({ errorMessages: ['Indisponível.'] }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          })
        : server.handle(path, init, r.calls),
    );
    await press('cheque-sheet-confirm');
    expect(await screen.findByTestId('cheque-result')).toBeTruthy();
    expect(await screen.findByTestId('cheque-error')).toBeTruthy();
    expect(screen.queryByTestId('cheque-action-deposit')).toBeNull();
    expect(r.calls.filter((c) => c.path === '/cheque/custody')).toHaveLength(1);
  });
});

it('a failed parent transaction reread after a confirmed cheque command keeps the receipt and blocks commands', async () => {
  const { r, server } = await setup({ role: 'Manager', activeSession: true });
  const cheque = server.add({
    transactionTypeId: L.cheque,
    accountId: L.box,
    value: 80,
    date: '2026-10-27T00:00:00',
    clientId: L.ana,
  });
  await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
  await press('cheque-action-custody');
  await choose('cheque-sheet-account', L.safe);
  // From now on every read of the transaction itself fails (the receivable read still works).
  r.intercept(async (path, init) =>
    path === `/transaction/${cheque.id}` && (init.method ?? 'GET') === 'GET'
      ? new Response(JSON.stringify({ errorMessages: ['Indisponível.'] }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })
      : server.handle(path, init, r.calls),
  );
  await press('cheque-sheet-confirm');
  expect(await screen.findByTestId('detail-read-failed')).toBeTruthy();
  expect(screen.getByTestId('cheque-result')).toBeTruthy();
  expect(screen.queryByTestId('detail-error')).toBeNull();
  expect(disabled('cheque-action-deposit')).toBe(true);
  expect(disabled('detail-cancel')).toBe(true);
  expect(r.calls.filter((c) => c.path === '/cheque/custody')).toHaveLength(1);
});

describe('open dialogs after a failed transaction reread', () => {
  const failTransactionReads = (
    r: ReturnType<typeof rig>,
    server: ReturnType<typeof ledgerServer>,
    id: string,
  ) =>
    r.intercept(async (path, init) =>
      path === `/transaction/${id}` && (init.method ?? 'GET') === 'GET'
        ? new Response(JSON.stringify({ errorMessages: ['Indisponível.'] }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          })
        : server.handle(path, init, r.calls),
    );
  /** The app re-reads stale queries when it regains focus. */
  const refocus = async () => {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
  };
  it('an open cancel dialog with a reason cannot send once the transaction reread fails', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    await mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id });
    await press('detail-cancel');
    await type('detail-cancel-reason', 'erro de lançamento');
    failTransactionReads(r, server, row.id);
    await refocus();
    expect(await screen.findByTestId('detail-read-failed')).toBeTruthy();
    const confirm = screen.getByTestId('detail-cancel-dialog-confirm');
    expect(confirm.props.accessibilityState?.disabled).toBe(true);
    await act(async () => fireEvent.press(confirm));
    expect(r.calls.filter((c) => c.path.endsWith('/cancel'))).toHaveLength(0);
    expect(row.status).toBe('Active');
  });
  it('an open cheque sheet cannot send once the transaction reread fails', async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const cheque = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 80,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    await mount(r, 'edit', `/transacoes/${cheque.id}`, { id: cheque.id });
    await press('cheque-action-custody');
    await choose('cheque-sheet-account', L.safe);
    failTransactionReads(r, server, cheque.id);
    await refocus();
    expect(await screen.findByTestId('detail-read-failed')).toBeTruthy();
    const confirm = screen.getByTestId('cheque-sheet-confirm');
    expect(confirm.props.accessibilityState?.disabled).toBe(true);
    await act(async () => fireEvent.press(confirm));
    expect(r.calls.filter((c) => c.path === '/cheque/custody')).toHaveLength(0);
  });
});

it('a cash deposit registered while its text cannot leave the device is shown as sent, never as unsent', async () => {
  const { r } = await setup({ activeSession: true });
  const first = await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const original = removal.getMockImplementation()!;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) throw new Error('device busy');
    return original(key, ...rest);
  });
  try {
    await press('safe-confirm');
    await screen.findByTestId('safe-receipt');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    removal.mockImplementation(original);
  }
  first.unmount();
  await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  // Whether it was registered is known on the server: it goes back only once that was checked.
  await waitFor(() =>
    expect(
      screen.queryByText('Há texto guardado neste dispositivo.') ??
        screen.queryByText('Este texto guardado já foi enviado ao servidor.'),
    ).toBeTruthy(),
  );
  expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
  expect(screen.getByTestId('safe-value').props.value).toBe('');
  await act(async () => fireEvent.press(screen.getByText('Conferi: ele não foi registrado')));
  await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
  await waitFor(() => expect(screen.getByTestId('safe-value').props.value).toBe('100,00'));
  expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
});

it('an amount changed while the turno is checked stays on the device when the earlier deposit is refused', async () => {
  const { r, server } = await setup({ activeSession: true });
  await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  const gate = deferred<void>();
  server.state.hold.set('GET /session/opening-proposal', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await type('safe-value', '200,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  /** The amounts kept on the device, and whether each is marked as sent. */
  const kept = async () => {
    const keys = (await nativeDeviceStore.getAllKeys()).filter((k) => k.startsWith('loto.draft.'));
    return Promise.all(
      keys.map(async (k) => {
        const { value } = JSON.parse((await nativeDeviceStore.getItem(k)) ?? '{}') as {
          value: { input: { value: string }; sent?: true };
        };
        return { amount: value.input.value, sent: Boolean(value.sent) };
      }),
    );
  };
  expect(await kept()).toEqual([{ amount: '20000', sent: false }]);
  server.state.fail.set('POST /transaction/safe-deposit', { status: 422, message: 'Recusado.' });
  server.state.hold.delete('GET /session/opening-proposal');
  await act(async () => gate.resolve());
  await screen.findByText('Recusado.');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(writes(r, '/transaction/safe-deposit')[0]!.body).toMatchObject({ value: 100 });
  // The newer amount, typed after the tap, is what the device keeps.
  expect(await kept()).toEqual([{ amount: '20000', sent: false }]);
});

it('a deposit still on the way is not taken back on another visit until its answer arrives', async () => {
  const { r, server } = await setup({ activeSession: true });
  const app = await mountLeaving(r, 'safe-deposit', '/transacoes/deposito-cofre', {
    accountId: L.box,
  });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  const gate = deferred<void>();
  server.state.hold.set('POST /transaction/safe-deposit', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
  await app.leave();
  await app.back();
  await waitFor(() =>
    expect(
      screen.queryByText('Há texto guardado neste dispositivo.') ??
        screen.queryByText('Um envio deste formulário ainda não terminou.') ??
        screen.queryByText('Este texto guardado já foi enviado ao servidor.'),
    ).toBeTruthy(),
  );
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  expect(screen.getByText('Um envio deste formulário ainda não terminou.')).toBeTruthy();
  server.state.hold.delete('POST /transaction/safe-deposit');
  await act(async () => gate.resolve());
  await screen.findByTestId('safe-receipt');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
});

/** The deposit amounts kept on the device, and whether each is marked as sent. */
const keptAmounts = async () => {
  const keys = (await nativeDeviceStore.getAllKeys()).filter((k) => k.startsWith('loto.draft.'));
  return Promise.all(
    keys.map(async (k) => {
      const { value } = JSON.parse((await nativeDeviceStore.getItem(k)) ?? '{}') as {
        value: { input: { value: string }; sent?: true };
      };
      return { amount: value.input.value, sent: Boolean(value.sent) };
    }),
  );
};

it('an amount changed while the turno is checked stays on the device when the earlier deposit is registered', async () => {
  const { r, server } = await setup({ activeSession: true });
  const first = await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  const gate = deferred<void>();
  server.state.hold.set('GET /session/opening-proposal', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await type('safe-value', '200,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]);
  server.state.hold.delete('GET /session/opening-proposal');
  await act(async () => gate.resolve());
  await screen.findByTestId('safe-receipt');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(writes(r, '/transaction/safe-deposit')[0]!.body).toMatchObject({ value: 100 });
  // Registered, what was sent goes; the amount typed after the tap stays, and is offered again.
  expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]);
  first.unmount();
  await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await screen.findByText('Há texto guardado neste dispositivo.');
  await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
  await waitFor(() => expect(screen.getByTestId('safe-value').props.value).toBe('200,00'));
});

it('the deposit receipt names the cashbox the deposit was sent from', async () => {
  const { r, server } = await setup({ activeSession: true, secondCashbox: true });
  await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  const gate = deferred<void>();
  server.state.hold.set('POST /transaction/safe-deposit', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
  // Another cashbox chosen on the form while the deposit is on the way.
  await choose('safe-source', L.box2);
  server.state.hold.delete('POST /transaction/safe-deposit');
  await act(async () => gate.resolve());
  const legs = await screen.findByTestId('safe-receipt-legs');
  expect(writes(r, '/transaction/safe-deposit')[0]!.body).toMatchObject({ accountId: L.box });
  expect(legs).toHaveTextContent(/saíram de Caixa 1 /);
});

it('an amount typed back to the one sent is the deposit sent: registered, it is not offered again', async () => {
  const { r, server } = await setup({ activeSession: true });
  const first = await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  const gate = deferred<void>();
  server.state.hold.set('GET /session/opening-proposal', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await type('safe-value', '200,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  server.state.hold.delete('GET /session/opening-proposal');
  await act(async () => gate.resolve());
  await screen.findByTestId('safe-receipt');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  // What is on the device has the values that were sent: it was registered, and it is gone.
  expect(await keptAmounts()).toEqual([]);
  first.unmount();
  await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
});

it('a deposit whose verification is on the way is held on another visit, and gone once it is registered', async () => {
  const { r, server } = await setup({ activeSession: true });
  const app = await mountLeaving(r, 'safe-deposit', '/transacoes/deposito-cofre', {
    accountId: L.box,
  });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  // The first attempt is answered 503 before anything is applied: its outcome is unknown.
  server.state.fail.set('POST /transaction/safe-deposit', {
    status: 503,
    message: 'Indisponível.',
  });
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await screen.findByTestId('safe-intent-uncertain');
  await app.leave();
  await app.back();
  await screen.findByTestId('safe-intent-uncertain');
  // The verification is held before it is applied.
  const gate = deferred<void>();
  server.state.hold.set('POST /transaction/safe-deposit', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-intent-retry')));
  await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(2));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  // The server has no deposit yet, and nothing of it can be taken back while it is verified.
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  server.state.hold.delete('POST /transaction/safe-deposit');
  await act(async () => gate.resolve());
  await screen.findByTestId('safe-receipt');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  // Registered by the verification: the text sent is gone, here and on the device.
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  expect(await keptAmounts()).toEqual([]);
  const keys = writes(r, '/transaction/safe-deposit').map((w) => w.headers['idempotency-key']);
  expect(keys[1]).toBe(keys[0]);
});

it('a deposit registered by its verification, opened again while its sent text is still being removed, never shows that text', async () => {
  const { r, server } = await setup({ activeSession: true });
  const app = await mountLeaving(r, 'safe-deposit', '/transacoes/deposito-cofre', {
    accountId: L.box,
  });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  // The first attempt is answered 503 before anything is applied: its outcome is unknown.
  server.state.fail.set('POST /transaction/safe-deposit', {
    status: 503,
    message: 'Indisponível.',
  });
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await screen.findByTestId('safe-intent-uncertain');
  // The device's removal of the deposit's text waits for the test.
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let removals = 0;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) {
      removals += 1;
      await gate.promise;
    }
    return removing(key, ...rest);
  });
  try {
    // The verification registers it, and its text is being removed.
    await act(async () => fireEvent.press(screen.getByTestId('safe-intent-retry')));
    await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(2));
    await until(() => expect(removals).toBe(1));
    // Opened again while that text is still being removed.
    await app.leave();
    await app.back();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeNull();
    expect(screen.queryByText('Este texto guardado já foi enviado ao servidor.')).toBeNull();
    await act(async () => gate.resolve());
  } finally {
    removal.mockImplementation(removing);
  }
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(screen.queryByText('Este texto guardado já foi enviado ao servidor.')).toBeNull();
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  expect(await keptAmounts()).toEqual([]);
});
it('a deposit saved on another visit while an earlier one is being sent is kept when the earlier one is registered', async () => {
  const { r, server } = await setup({ activeSession: true });
  const app = await mountLeaving(r, 'safe-deposit', '/transacoes/deposito-cofre', {
    accountId: L.box,
  });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  // The mark of R$100 is held, then its POST is held.
  const write = nativeDeviceStore.setItem as jest.Mock;
  const writing = write.getMockImplementation()!;
  const marking = deferred<void>();
  write.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) await marking.promise;
    return writing(key, ...rest);
  });
  const posting = deferred<void>();
  server.state.hold.set('POST /transaction/safe-deposit', posting.promise);
  try {
    await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
    // The form is opened again while R$100 is being marked; then its POST leaves.
    await app.leave();
    await app.back();
    await act(async () => marking.resolve());
  } finally {
    write.mockImplementation(writing);
  }
  await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
  // R$200, saved on the reopened form while R$100 is on the way.
  await choose('safe-destination', L.safe);
  await type('safe-value', '200,00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  server.state.hold.delete('POST /transaction/safe-deposit');
  await act(async () => posting.resolve());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  // R$100 registered: what goes is its own text; R$200, typed after it, stays unsent.
  expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]);
  expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
});

describe('a deposit left on the way, with any one step of the device stopped', () => {
  /** Device steps after the answer (measured): any kind (held), reads that find a copy (unreadable). */
  const STEPS = {
    refused: { hold: 5, slow: 5, corrupt: 4 },
    registered: { hold: 6, slow: 6, corrupt: 1 },
  } as const;
  const TAKEN_TEXT = /texto guardado de outra visita deste formulário/;
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  const cases = (['refused', 'registered'] as const).flatMap((outcome) =>
    (['hold', 'slow', 'corrupt'] as Stop[]).flatMap((how) =>
      upTo(STEPS[outcome][how]).map((nth) => [outcome, how, nth] as const),
    ),
  );
  it.each(cases)(
    '%s, %s step %d: no amount the person did not give up is lost, and the device keeps the latest one',
    async (outcome, how, nth) => {
      const { r, server } = await setup({ activeSession: true });
      // The deposit's answer waits for the test: a refusal, or what the server registers.
      const answer = deferred<void>();
      r.intercept(async (path, init) => {
        if (path === '/transaction/safe-deposit' && init.method === 'POST') {
          await answer.promise;
          if (outcome === 'refused') return response({ errorMessages: ['Recusado.'] }, 422);
        }
        return server.handle(path, init, r.calls);
      });
      const app = await mountLeaving(r, 'safe-deposit', '/transacoes/deposito-cofre', {
        accountId: L.box,
      });
      await choose('safe-destination', L.safe);
      await type('safe-value', '100,00');
      await pause(100);
      await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
      await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
      await app.leave();
      await app.back();
      await screen.findByText('Um envio deste formulário ainda não terminou.');
      await type('safe-value', '200,00');
      await screen.findByText(TAKEN_TEXT);
      const device = deviceSteps();
      try {
        device.stop(nth, how);
        await act(async () => answer.resolve());
        await pause(150);
        // Refused, the form stays: a newer amount is typed while the device is stopped.
        if (outcome === 'refused') await type('safe-value', '300,00');
        await pause(150);
        device.go();
        await pause(300);
      } finally {
        device.done();
      }
      // The stopped step came while the device was stopped: the case applied its fault.
      expect(device.applied).toBe(true);
      // What could not be read or validated is read again by the person.
      await pause(150);
      const again = screen.queryByText('Ler de novo');
      if (again) {
        await act(async () => fireEvent.press(again));
        await pause(300);
      }
      const latest = [{ amount: outcome === 'refused' ? '30000' : '20000', sent: false }];
      if (outcome === 'refused')
        expect(screen.getByTestId('safe-value').props.value).toBe('300,00');
      else await screen.findByTestId('safe-receipt');
      const left = await keptAmounts();
      if (outcome === 'refused' || JSON.stringify(left) !== JSON.stringify(latest)) {
        // The earlier amount is still there: refused, it is not lost; registered, it is never offered
        // as unsent.
        expect(left.map((kept) => kept.amount)).toEqual(['10000']);
        if (outcome === 'registered') expect(left[0]!.sent).toBe(true);
        // What was typed waits on the screen, and says so, until that amount is given up ...
        expect(screen.getByText(TAKEN_TEXT)).toBeTruthy();
        await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
      }
      // ... and then the device keeps the latest amount typed, never an older one.
      for (let tries = 0; tries < 30; tries++) {
        if (JSON.stringify(await keptAmounts()) === JSON.stringify(latest)) break;
        await pause(100);
      }
      expect(await keptAmounts()).toEqual(latest);
      expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
    },
  );
});

/** The draft copies on the device as stored: one that cannot be parsed comes back as it is. */
const deviceCopies = async () => {
  const keys = (await nativeDeviceStore.getAllKeys()).filter((k) => k.startsWith('loto.draft.'));
  return Promise.all(keys.map((k) => nativeDeviceStore.getItem(k)));
};
/** A first visit leaves a copy of the form's text; then what cannot be parsed is in its place. */
const unreadableCopy = async (
  open: () => Promise<{ unmount: () => void }>,
  fill: () => Promise<void>,
) => {
  const first = await open();
  await fill();
  let key: string | undefined;
  for (let tries = 0; tries < 30 && !key; tries++) {
    key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
    if (!key) await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  }
  first.unmount();
  await nativeDeviceStore.setItem(key!, '{not json');
};
const UNREADABLE_TEXT = /não pôde ser lido ou validado/;
const UNKEPT_TEXT =
  'Não foi possível guardar o texto neste dispositivo. Mantenha esta tela aberta.';
const TAKEN_NOTICE = /texto guardado de outra visita deste formulário/;
const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

type Form = {
  readonly role?: 'Manager';
  readonly path: string;
  readonly seed?: (server: Awaited<ReturnType<typeof setup>>['server']) => void;
  readonly open: (r: ReturnType<typeof rig>) => Promise<{ unmount: () => void }>;
  /** Fills the whole form with this amount. */
  readonly fill: (amount: string) => Promise<void>;
  readonly amount: string;
  readonly submit: string;
  readonly receipt: string;
  /** The receipt's button that starts a new form in this one's place. */
  readonly again?: string;
  /** The receipt's way back, and the button that opens what was registered. */
  readonly back: string;
  readonly opens: string;
};
const forms: Record<string, Form> = {
  'a cash deposit': {
    path: '/transaction/safe-deposit',
    open: (r) => mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box }),
    fill: async (amount) => {
      await choose('safe-destination', L.safe);
      await type('safe-value', amount);
    },
    amount: 'safe-value',
    submit: 'safe-confirm',
    receipt: 'safe-receipt',
    back: 'safe-receipt-back',
    opens: 'safe-open-out',
  },
  'a new transaction': {
    path: '/transaction',
    open: (r) => mount(r, 'create', '/transacoes/nova', { accountId: L.box }),
    fill: async (amount) => {
      await choose('create-type', L.expense);
      await type('create-value', amount);
    },
    amount: 'create-value',
    submit: 'create-save',
    receipt: 'ledger-receipt',
    again: 'ledger-receipt-new',
    back: 'ledger-receipt-back',
    opens: 'ledger-receipt-open',
  },
  'a payment': {
    path: '/transaction/fiado-payment',
    seed: (server) =>
      void server.add({
        transactionTypeId: L.sale,
        accountId: L.tab,
        value: 500,
        date: '2026-10-27T00:00:00',
        clientId: L.ana,
      }),
    open: async (r) => {
      const view = await mount(r, 'payment', `/clientes/${L.ana}/receber`, { id: L.ana });
      await screen.findByTestId('payment-balance');
      return view;
    },
    fill: async (amount) => {
      await choose('payment-account', L.tab);
      await type('payment-value', amount);
      await press(`payment-method-${L.pixMethod}`);
    },
    amount: 'payment-value',
    submit: 'payment-confirm',
    receipt: 'ledger-receipt',
    back: 'ledger-receipt-back',
    opens: 'ledger-receipt-open',
  },
  'a cheque plan': {
    role: 'Manager',
    path: '/transaction/installment',
    open: (r) => mount(r, 'plan-new', '/transacoes/cheque-pre-datado/novo'),
    fill: async (amount) => {
      await choose('plan-type', L.cheque);
      await choose('plan-account', L.bank);
      await type('plan-value', amount);
      await act(async () => fireEvent.press(screen.getByLabelText('Gerar mensais')));
      await typeDate('plan-first-due', '27/11/2026');
      await type('plan-count', '3');
      await screen.findByTestId('plan-preview-row-3');
      await act(async () => fireEvent(screen.getByTestId('plan-accept'), 'checkedChange', true));
    },
    amount: 'plan-value',
    submit: 'plan-save-draft',
    receipt: 'plan-receipt',
    back: 'plan-receipt-back',
    opens: 'plan-receipt-open',
  },
};

describe('what is typed after the tap beside a copy the device cannot read, once the request registers', () => {
  it.each(Object.keys(forms))(
    '%s: it stays on the screen under the receipt, and is kept once that copy is given up',
    async (name) => {
      const form = forms[name]!;
      const { r, server } = await setup({ role: form.role, activeSession: true });
      form.seed?.(server);
      await unreadableCopy(
        () => form.open(r),
        () => form.fill('50,00'),
      );
      await form.open(r);
      await screen.findByText(UNREADABLE_TEXT);
      await form.fill('100,00');
      await wait(100);
      const answer = deferred<void>();
      r.intercept(async (path, init) => {
        if (path === form.path && init.method === 'POST') await answer.promise;
        return server.handle(path, init, r.calls);
      });
      await press(form.submit);
      await until(() => expect(writes(r, form.path)).toHaveLength(1));
      // Typed while the request is on the way, with that copy in its place: it is only on the screen.
      await type(form.amount, '200,00');
      await wait(150);
      await act(async () => answer.resolve());
      await screen.findByTestId(form.receipt);
      await wait(300);
      expect(writes(r, form.path)).toHaveLength(1);
      // It stays on the screen, under the receipt, with the notice of that copy.
      expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
      expect(screen.getByText(UNREADABLE_TEXT)).toBeTruthy();
      // Nothing starts a new form in the place of this one meanwhile.
      if (form.again) expect(screen.queryByTestId(form.again)).toBeNull();
      await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
      // Given up, that copy goes and what was typed is kept in its place; the receipt then takes the
      // form's place.
      await waitFor(async () => {
        const copies = await deviceCopies();
        expect(copies).toHaveLength(1);
        expect(copies[0]).toContain('"20000"');
        expect(copies[0]).not.toContain('"sent":true');
      });
      await waitFor(() => expect(screen.queryByTestId(form.amount)).toBeNull());
      expect(screen.getByTestId(form.receipt)).toBeTruthy();
      if (form.again) expect(screen.getByTestId(form.again)).toBeTruthy();
      expect(writes(r, form.path)).toHaveLength(1);
    },
  );
});

it('an amount typed while the turno is checked, beside a copy the device cannot read, is kept once that copy is given up after the deposit registers', async () => {
  const { r, server } = await setup({ activeSession: true });
  const open = () => mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await unreadableCopy(open, async () => {
    await choose('safe-destination', L.safe);
    await type('safe-value', '50,00');
  });
  await open();
  await screen.findByText(UNREADABLE_TEXT);
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await wait(100);
  const gate = deferred<void>();
  server.state.hold.set('GET /session/opening-proposal', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await type('safe-value', '200,00');
  await wait(150);
  server.state.hold.delete('GET /session/opening-proposal');
  await act(async () => gate.resolve());
  await screen.findByTestId('safe-receipt');
  await wait(300);
  expect(writes(r, '/transaction/safe-deposit')[0]!.body).toMatchObject({ value: 100 });
  expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
  await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
  await waitFor(async () =>
    expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]),
  );
  await waitFor(() => expect(screen.queryByTestId('safe-value')).toBeNull());
  expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
});

it('an amount typed while the deposit is on the way and every read of its copy comes back unreadable stays on the screen, and is kept once the registered copy is given up', async () => {
  const { r, server } = await setup({ activeSession: true });
  await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
  await choose('safe-destination', L.safe);
  await type('safe-value', '100,00');
  await wait(100);
  const gate = deferred<void>();
  server.state.hold.set('POST /transaction/safe-deposit', gate.promise);
  await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
  await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
  await wait(100);
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  // From now on the device answers every copy it holds as what cannot be parsed.
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const raw = await reading(key, ...rest);
    return raw !== null && key.startsWith('loto.draft.') ? '{not json' : raw;
  });
  try {
    await type('safe-value', '200,00');
    await wait(200);
    server.state.hold.delete('POST /transaction/safe-deposit');
    await act(async () => gate.resolve());
    await screen.findByTestId('safe-receipt');
    await wait(300);
    // Registered, but what was typed after it is in no copy: it stays on the screen.
    expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
    expect(screen.getByText(UNREADABLE_TEXT)).toBeTruthy();
  } finally {
    read.mockImplementation(reading);
  }
  // The device reads again: the deposit sent, which could not be removed, is shown as sent.
  await act(async () => fireEvent.press(screen.getByText('Ler de novo')));
  await screen.findByText('Este texto guardado já foi enviado ao servidor.');
  expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
  await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
  await waitFor(async () =>
    expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]),
  );
  await waitFor(() => expect(screen.queryByTestId('safe-value')).toBeNull());
  expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
});

describe('an amount typed while the deposit is on the way, when the device cannot write it', () => {
  /** A deposit of R$ 100,00 on the way; what is typed until `restore` cannot be written on the device. */
  const onTheWay = async () => {
    const { r, server } = await setup({ activeSession: true });
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await choose('safe-destination', L.safe);
    await type('safe-value', '100,00');
    await wait(100);
    const answer = deferred<void>();
    r.intercept(async (path, init) => {
      if (path === '/transaction/safe-deposit' && init.method === 'POST') await answer.promise;
      return server.handle(path, init, r.calls);
    });
    await press('safe-confirm');
    await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device full');
      return writing(key, ...rest);
    });
    return { r, answer, restore: () => write.mockImplementation(writing) };
  };
  it('stays on the screen under the receipt, and the receipt takes its place once it is written', async () => {
    const { r, answer, restore } = await onTheWay();
    try {
      await type('safe-value', '200,00');
      await wait(150);
      await act(async () => answer.resolve());
      await screen.findByTestId('safe-receipt');
      await wait(300);
      // Only on the screen: it stays, with the notice that it could not be kept.
      expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
      expect(screen.getByText(UNKEPT_TEXT)).toBeTruthy();
    } finally {
      restore();
    }
    await type('safe-value', '210,00');
    await waitFor(async () =>
      expect(await keptAmounts()).toEqual([{ amount: '21000', sent: false }]),
    );
    await waitFor(() => expect(screen.queryByTestId('safe-value')).toBeNull());
    expect(screen.getByTestId('safe-receipt')).toBeTruthy();
    expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
  });
  it('typed back to the amount sent, it goes with the form once the deposit registers', async () => {
    const { r, answer, restore } = await onTheWay();
    try {
      await type('safe-value', '200,00');
      await wait(100);
      await type('safe-value', '100,00');
      await wait(150);
      expect(screen.getByText(UNKEPT_TEXT)).toBeTruthy();
      await act(async () => answer.resolve());
      await screen.findByTestId('safe-receipt');
      // What is on the screen is what registered: the receipt takes the form's place.
      await waitFor(() => expect(screen.queryByTestId('safe-value')).toBeNull());
    } finally {
      restore();
    }
    expect(await keptAmounts()).toEqual([]);
    expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
  });
});

/**
 * Every job on the device computes the session scope (a hash of the e-mail) before it takes the
 * device lock, under which the answer removes its operation record: held there, a write of what is
 * typed runs after the receipt is in. The session store keeps the function it is built with, so this
 * is installed before the store is built (on the module this file mocks, which the screens use);
 * `held` says the hold was applied.
 */
const scopeHash = () => {
  const native = jest.requireMock('../../src/storage/native') as {
    emailPartitionKey: (email: string) => Promise<string>;
  };
  const real = native.emailPartitionKey;
  const gate = deferred<void>();
  let holding = false;
  let held = 0;
  const spy = jest.spyOn(native, 'emailPartitionKey').mockImplementation(async (email) => {
    if (holding) {
      held++;
      await gate.promise;
    }
    return real(email);
  });
  return {
    hold: () => {
      holding = true;
    },
    release: () => act(async () => gate.resolve()),
    held: () => held,
    restore: () => spy.mockRestore(),
  };
};

describe('an amount typed after the tap, when the deposit registers before the device took it', () => {
  const isCopy = (key: string) =>
    key.startsWith('loto.draft.') && key.endsWith(':ledger/safe-deposit');
  /** A deposit of R$ 100,00, kept on the device; its answer waits for `answer`. */
  const typed = async () => {
    const { r, server } = await setup({ activeSession: true });
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await choose('safe-destination', L.safe);
    await type('safe-value', '100,00');
    await wait(100);
    const answer = deferred<void>();
    r.intercept(async (path, init) => {
      if (path === '/transaction/safe-deposit' && init.method === 'POST') await answer.promise;
      return server.handle(path, init, r.calls);
    });
    return { r, answer };
  };
  it('with a copy the device cannot read found where the deposit was to be marked, the form stays under the receipt', async () => {
    const hash = scopeHash();
    try {
      const { r, answer } = await typed();
      const read = nativeDeviceStore.getItem as jest.Mock;
      const reading = read.getMockImplementation()!;
      // From the tap on, the device answers this form's copy as what cannot be parsed.
      read.mockImplementation(async (key: string, ...rest: unknown[]) =>
        isCopy(key) ? '{not json' : reading(key, ...rest),
      );
      try {
        await press('safe-confirm');
        await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
        await wait(100);
        hash.hold();
        await type('safe-value', '200,00');
        await wait(150);
        await act(async () => answer.resolve());
        await screen.findByTestId('safe-receipt');
        await wait(300);
        expect(hash.held()).toBeGreaterThan(0);
        // That copy is in its place: what is typed waits on the screen, under the receipt.
        expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
        await hash.release();
        await wait(300);
        expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
        expect(screen.getByText(UNREADABLE_TEXT)).toBeTruthy();
      } finally {
        read.mockImplementation(reading);
      }
      // Read again, it is this visit's own copy: what was typed is kept over it, and the receipt
      // takes the form's place.
      await act(async () => fireEvent.press(screen.getByText('Ler de novo')));
      await waitFor(async () =>
        expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]),
      );
      await waitFor(() => expect(screen.queryByTestId('safe-value')).toBeNull());
      expect(screen.getByTestId('safe-receipt')).toBeTruthy();
      expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
    } finally {
      hash.restore();
    }
  });
  it('when the deposit could not be marked on the device, the form stays under the receipt until what was typed is written', async () => {
    const hash = scopeHash();
    try {
      const { r, answer } = await typed();
      const write = nativeDeviceStore.setItem as jest.Mock;
      const writing = write.getMockImplementation()!;
      let count = 0;
      // The write that marks the deposit fails; the ones after it land.
      write.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (isCopy(key) && ++count === 1) throw new Error('device full');
        return writing(key, ...rest);
      });
      try {
        await press('safe-confirm');
        await until(() => expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1));
        await wait(100);
        hash.hold();
        await type('safe-value', '200,00');
        await wait(150);
        await act(async () => answer.resolve());
        await screen.findByTestId('safe-receipt');
        await wait(300);
        expect(hash.held()).toBeGreaterThan(0);
        // Nothing of the form is on the device: what is typed is only on the screen, under the receipt.
        expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
        expect(screen.getByText(UNKEPT_TEXT)).toBeTruthy();
        await hash.release();
        await waitFor(async () =>
          expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]),
        );
        await waitFor(() => expect(screen.queryByTestId('safe-value')).toBeNull());
      } finally {
        write.mockImplementation(writing);
      }
      expect(screen.getByTestId('safe-receipt')).toBeTruthy();
      expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
    } finally {
      hash.restore();
    }
  });
});

describe('what is typed and cannot be kept on the device', () => {
  it.each(Object.keys(forms))('%s: the form says so until it is kept', async (name) => {
    const form = forms[name]!;
    const { r, server } = await setup({ role: form.role, activeSession: true });
    form.seed?.(server);
    await form.open(r);
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device full');
      return writing(key, ...rest);
    });
    try {
      await form.fill('100,00');
      expect(await screen.findByText(UNKEPT_TEXT)).toBeTruthy();
    } finally {
      write.mockImplementation(writing);
    }
    await type(form.amount, '110,00');
    await waitFor(() => expect(screen.queryByText(UNKEPT_TEXT)).toBeNull());
    const copies = await deviceCopies();
    expect(copies).toHaveLength(1);
    expect(copies[0]).toContain('"11000"');
  });
});

describe('what is typed after the tap and still being written when the request registers', () => {
  it.each(Object.keys(forms))(
    '%s: it stays on the screen under the receipt until it is written, and while it cannot be',
    async (name) => {
      const form = forms[name]!;
      const hash = scopeHash();
      try {
        const { r, server } = await setup({ role: form.role, activeSession: true });
        form.seed?.(server);
        await form.open(r);
        await form.fill('100,00');
        await wait(100);
        const answer = deferred<void>();
        r.intercept(async (path, init) => {
          if (path === form.path && init.method === 'POST') await answer.promise;
          return server.handle(path, init, r.calls);
        });
        await press(form.submit);
        await until(() => expect(writes(r, form.path)).toHaveLength(1));
        await wait(100);
        const write = nativeDeviceStore.setItem as jest.Mock;
        const writing = write.getMockImplementation()!;
        const fails = deferred<void>();
        let attempts = 0;
        // The write of what is typed now waits, and then fails.
        write.mockImplementation(async (key: string, ...rest: unknown[]) => {
          if (!key.startsWith('loto.draft.')) return writing(key, ...rest);
          attempts += 1;
          await fails.promise;
          throw new Error('device full');
        });
        try {
          // The device starts writing what is typed now only after the answer is in.
          hash.hold();
          await type(form.amount, '200,00');
          await wait(150);
          await act(async () => answer.resolve());
          await screen.findByTestId(form.receipt);
          await wait(300);
          expect(hash.held()).toBeGreaterThan(0);
          expect(attempts).toBe(0);
          // Not written yet: it stays on the screen under the receipt, and nothing starts a new form
          // in its place ...
          expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
          if (form.again) expect(screen.queryByTestId(form.again)).toBeNull();
          await hash.release();
          // ... nor while it is being written.
          await until(() => expect(attempts).toBe(1));
          await wait(150);
          expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
          if (form.again) expect(screen.queryByTestId(form.again)).toBeNull();
          await act(async () => fails.resolve());
          // It could not be written: it stays, with its notice.
          await screen.findByText(UNKEPT_TEXT);
          expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
          if (form.again) expect(screen.queryByTestId(form.again)).toBeNull();
        } finally {
          write.mockImplementation(writing);
        }
        // Written once the device can: the receipt takes the form's place.
        await type(form.amount, '210,00');
        await waitFor(async () => {
          const copies = await deviceCopies();
          expect(copies).toHaveLength(1);
          expect(copies[0]).toContain('"21000"');
          expect(copies[0]).not.toContain('"sent":true');
        });
        await waitFor(() => expect(screen.queryByTestId(form.amount)).toBeNull());
        expect(screen.getByTestId(form.receipt)).toBeTruthy();
        if (form.again) expect(screen.getByTestId(form.again)).toBeTruthy();
        expect(writes(r, form.path)).toHaveLength(1);
      } finally {
        hash.restore();
      }
    },
  );
});

/** The screen went: back to its origin (`dismissTo`/`replace`) or to what the receipt opens (`push`). */
const left = () =>
  mockRouter.replace.mock.calls.length +
  mockRouter.dismissTo.mock.calls.length +
  mockRouter.push.mock.calls.length;
const LEAVE_WAITING = 'Guardando o texto digitado…';
const LEAVE_UNKEPT = 'Sair sem o texto digitado?';
/**
 * A form sent with 100,00 whose answer registers while 200,00, typed after the tap, is still being
 * written: the device's draft writes wait for `device` and then do what it says.
 */
async function receiptWithTypedText(form: Form) {
  // Installed before the session store is built (see `scopeHash`).
  const hash = scopeHash();
  const { r, server } = await setup({ role: form.role, activeSession: true });
  form.seed?.(server);
  await form.open(r);
  await form.fill('100,00');
  await wait(100);
  const answer = deferred<void>();
  r.intercept(async (path, init) => {
    if (path === form.path && init.method === 'POST') await answer.promise;
    return server.handle(path, init, r.calls);
  });
  await press(form.submit);
  await until(() => expect(writes(r, form.path)).toHaveLength(1));
  await wait(100);
  const write = nativeDeviceStore.setItem as jest.Mock;
  const writing = write.getMockImplementation()!;
  const device = deferred<'write' | 'fail'>();
  let attempts = 0;
  write.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (!key.startsWith('loto.draft.')) return writing(key, ...rest);
    attempts += 1;
    if ((await device.promise) === 'fail') throw new Error('device full');
    return writing(key, ...rest);
  });
  // What is typed now is written only after the answer is in (it registers first).
  hash.hold();
  await type(form.amount, '200,00');
  await wait(150);
  await act(async () => answer.resolve());
  await screen.findByTestId(form.receipt);
  await wait(300);
  expect(hash.held()).toBeGreaterThan(0);
  await hash.release();
  await until(() => expect(attempts).toBeGreaterThan(0));
  // Under the receipt, still being written.
  expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
  mockRouter.replace.mockClear();
  mockRouter.dismissTo.mockClear();
  mockRouter.push.mockClear();
  return {
    r,
    device,
    restore: () => {
      write.mockImplementation(writing);
      hash.restore();
    },
  };
}

describe('leaving a receipt while what was typed after the tap is not on the device yet', () => {
  it.each(Object.keys(forms))(
    '%s: Voltar waits for its write; when it fails, the person stays with it or gives it up',
    async (name) => {
      const form = forms[name]!;
      const typed = await receiptWithTypedText(form);
      try {
        await press(form.back);
        // Its write is not done: the screen stays, and says it waits for it.
        await screen.findByText(LEAVE_WAITING);
        expect(left()).toBe(0);
        expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
        await act(async () => typed.device.resolve('fail'));
        // It could not be written: the person decides.
        await screen.findByText(LEAVE_UNKEPT);
        expect(left()).toBe(0);
        await press('leave-stay');
        await waitFor(() => expect(screen.queryByTestId('leave-stay')).toBeNull());
        await wait(100);
        expect(left()).toBe(0);
        expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
        await screen.findByText(UNKEPT_TEXT);
        // Asked again, the person gives it up: the screen goes, and nothing of it is on the device.
        await press(form.back);
        await screen.findByText(LEAVE_UNKEPT);
        await press('leave-discard');
        await until(() => expect(left()).toBe(1));
        expect(await deviceCopies()).toHaveLength(0);
      } finally {
        typed.restore();
      }
    },
  );

  it.each(Object.keys(forms))(
    '%s: Voltar waits for its write; written, the screen goes without a question and the text stays on the device',
    async (name) => {
      const form = forms[name]!;
      const typed = await receiptWithTypedText(form);
      try {
        await press(form.back);
        await wait(100);
        expect(left()).toBe(0);
        await act(async () => typed.device.resolve('write'));
        await until(() => expect(left()).toBe(1));
        expect(screen.queryByText(LEAVE_UNKEPT)).toBeNull();
        const copies = await deviceCopies();
        expect(copies).toHaveLength(1);
        expect(copies[0]).toContain('"20000"');
        expect(copies[0]).not.toContain('"sent":true');
      } finally {
        typed.restore();
      }
    },
  );

  it.each(Object.keys(forms))(
    '%s: opening what was registered waits for it too, and asks when it cannot be written',
    async (name) => {
      const form = forms[name]!;
      const typed = await receiptWithTypedText(form);
      try {
        await press(form.opens);
        await wait(100);
        expect(left()).toBe(0);
        await act(async () => typed.device.resolve('fail'));
        await screen.findByText(LEAVE_UNKEPT);
        expect(left()).toBe(0);
        await press('leave-stay');
        await wait(100);
        expect(left()).toBe(0);
        expect(screen.getByTestId(form.amount).props.value).toBe('200,00');
      } finally {
        typed.restore();
      }
    },
  );
});

describe('a deposit refused while what was typed waits behind another text', () => {
  it('an amount typed while the turno is checked, beside a copy the device cannot read, is kept once that copy is given up', async () => {
    const { r, server } = await setup({ activeSession: true });
    const open = () => mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await unreadableCopy(open, async () => {
      await choose('safe-destination', L.safe);
      await type('safe-value', '50,00');
    });
    await open();
    await screen.findByText(UNREADABLE_TEXT);
    await choose('safe-destination', L.safe);
    await type('safe-value', '100,00');
    await wait(100);
    const gate = deferred<void>();
    server.state.hold.set('GET /session/opening-proposal', gate.promise);
    server.state.fail.set('POST /transaction/safe-deposit', { status: 422, message: 'Recusado.' });
    await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
    await type('safe-value', '200,00');
    await wait(150);
    server.state.hold.delete('GET /session/opening-proposal');
    await act(async () => gate.resolve());
    await screen.findByText('Recusado.');
    await wait(200);
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await waitFor(async () =>
      expect(await keptAmounts()).toEqual([{ amount: '20000', sent: false }]),
    );
    // Nothing of another visit is in its place any more: no notice says so.
    expect(screen.queryByText(TAKEN_NOTICE)).toBeNull();
    expect(screen.getByTestId('safe-value').props.value).toBe('200,00');
  });
  it("an amount typed while another visit's text is offered, then sent, is kept once that text is given up", async () => {
    const { r, server } = await setup({ activeSession: true });
    const first = await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', {
      accountId: L.box,
    });
    await choose('safe-destination', L.safe);
    await type('safe-value', '50,00');
    await waitFor(async () =>
      expect(await keptAmounts()).toEqual([{ amount: '5000', sent: false }]),
    );
    first.unmount();
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await screen.findByText('Há texto guardado neste dispositivo.');
    await choose('safe-destination', L.safe);
    await type('safe-value', '100,00');
    await screen.findByText(TAKEN_NOTICE);
    server.state.fail.set('POST /transaction/safe-deposit', { status: 422, message: 'Recusado.' });
    await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
    await screen.findByText('Recusado.');
    await wait(200);
    // The earlier visit's R$50 stays until it is given up.
    expect(await keptAmounts()).toEqual([{ amount: '5000', sent: false }]);
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await waitFor(async () =>
      expect(await keptAmounts()).toEqual([{ amount: '10000', sent: false }]),
    );
    expect(screen.queryByText(TAKEN_NOTICE)).toBeNull();
    expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
  });
});

describe('what the person gave up when leaving, while its write was on the way', () => {
  /** Another visit's 150,00 on the device, and this visit opened beside it. */
  const besideAnother = async () => {
    const { r, server } = await setup({ activeSession: true });
    const first = await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', {
      accountId: L.box,
    });
    await choose('safe-destination', L.safe);
    await type('safe-value', '150,00');
    await waitFor(async () =>
      expect(await keptAmounts()).toEqual([{ amount: '15000', sent: false }]),
    );
    first.unmount();
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await screen.findByText('Há texto guardado neste dispositivo.');
    mockRouter.push.mockClear();
    return { r, server };
  };
  /** The device's reads of this form's text wait until released. */
  const holdReads = () => {
    const read = nativeDeviceStore.getItem as jest.Mock;
    const reading = read.getMockImplementation()!;
    const gate = deferred<void>();
    let held = 0;
    read.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) {
        held += 1;
        await gate.promise;
      }
      return reading(key, ...rest);
    });
    return {
      held: () => held,
      release: async () => {
        read.mockImplementation(reading);
        await act(async () => gate.resolve());
      },
    };
  };
  /** A link that keeps this screen under it; leaving waits for the write, and the person gives it up. */
  const leaveGivingUp = async () => {
    let going: Promise<unknown> = Promise.resolve();
    act(() => {
      going = shellHandle.current!.navigate('/transacoes', true);
    });
    await screen.findByText(LEAVE_WAITING);
    await press('leave-discard');
    await act(async () => {
      await going;
    });
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  };
  /** Nothing of this form waits on the screen: a way out goes without a question. */
  const nothingWaits = async () => {
    mockRouter.replace.mockClear();
    mockRouter.dismissTo.mockClear();
    await act(async () => {
      await shellHandle.current!.back();
    });
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    expect(mockRouter.replace.mock.calls.length + mockRouter.dismissTo.mock.calls.length).toBe(1);
  };

  it('a change whose write finds that text late is not waited on, nor kept once that text is given up', async () => {
    await besideAnother();
    const reads = holdReads();
    try {
      await type('safe-value', '200,00');
      await until(() => expect(reads.held()).toBeGreaterThan(0));
      await leaveGivingUp();
    } finally {
      await reads.release();
    }
    await wait(300);
    // Found late, beside what the person gave up: nothing waits on the screen.
    expect(screen.queryByText(TAKEN_NOTICE)).toBeNull();
    // That text is given up later: nothing of what was given up is kept in its place.
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await waitFor(async () => expect(await keptAmounts()).toEqual([]));
    await wait(300);
    expect(await keptAmounts()).toEqual([]);
    await nothingWaits();
  });

  /** From `start` on, the device cannot write this form's text, until `stop`. */
  const failWrites = () => {
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    return {
      start: () =>
        write.mockImplementation(async (key: string, ...rest: unknown[]) => {
          if (key.startsWith('loto.draft.')) throw new Error('device full');
          return writing(key, ...rest);
        }),
      stop: () => write.mockImplementation(writing),
    };
  };

  it('a deposit sent and given up when leaving, whose mark the device then cannot write, is not said to be unkept, and nothing waits', async () => {
    const { r, server } = await setup({ activeSession: true });
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await choose('safe-destination', L.safe);
    await wait(100);
    mockRouter.push.mockClear();
    server.state.fail.set('POST /transaction/safe-deposit', { status: 422, message: 'Recusado.' });
    const reads = holdReads();
    const device = failWrites();
    try {
      await type('safe-value', '200,00');
      await until(() => expect(reads.held()).toBeGreaterThan(0));
      await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
      await wait(100);
      await leaveGivingUp();
      // Given up while it waits: then the device cannot write its mark either.
      device.start();
      await reads.release();
      await screen.findByText('Recusado.');
      expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
      await wait(300);
      // What the person gave up is not said to be missing from the device.
      expect(screen.queryByText(UNKEPT_TEXT)).toBeNull();
    } finally {
      device.stop();
      await reads.release();
    }
    expect(await keptAmounts()).toEqual([]);
    await nothingWaits();
  });

  it("a deposit sent and given up when leaving with what was typed after it, whose mark the device then cannot write: its receipt takes the form's place", async () => {
    const { r } = await setup({ activeSession: true });
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await choose('safe-destination', L.safe);
    await wait(100);
    mockRouter.push.mockClear();
    const reads = holdReads();
    const device = failWrites();
    try {
      await type('safe-value', '200,00');
      await until(() => expect(reads.held()).toBeGreaterThan(0));
      await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
      await wait(100);
      // Typed after the tap, and given up with the rest.
      await type('safe-value', '250,00');
      await leaveGivingUp();
      device.start();
      await reads.release();
      await screen.findByTestId('safe-receipt');
      expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
      // Nothing the person gave up holds the form under the receipt.
      await waitFor(() => expect(screen.queryByTestId('safe-value')).toBeNull());
      expect(screen.queryByText(UNKEPT_TEXT)).toBeNull();
    } finally {
      device.stop();
      await reads.release();
    }
    expect(await keptAmounts()).toEqual([]);
  });

  it('a deposit whose text was given up when leaving, sent once the device can neither mark nor remove it, sends nothing and says only that', async () => {
    const { r } = await setup({ activeSession: true });
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await choose('safe-destination', L.safe);
    await wait(100);
    mockRouter.push.mockClear();
    const device = failWrites();
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const removing = removal.getMockImplementation()!;
    try {
      device.start();
      await type('safe-value', '200,00');
      await screen.findByText(UNKEPT_TEXT);
      // Left under another screen, giving up what was typed.
      let going: Promise<unknown> = Promise.resolve();
      act(() => {
        going = shellHandle.current!.navigate('/transacoes', true);
      });
      await screen.findByText(LEAVE_UNKEPT);
      await press('leave-discard');
      await act(async () => {
        await going;
      });
      expect(mockRouter.push).toHaveBeenCalledTimes(1);
      await wait(100);
      // Back on it, the deposit is sent: the device can neither mark its text nor remove it.
      removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (key.startsWith('loto.draft.')) throw new Error('device full');
        return removing(key, ...rest);
      });
      await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
      await screen.findByText(/este dispositivo não conseguiu marcar o texto como enviado/);
      await wait(300);
      expect(writes(r, '/transaction/safe-deposit')).toHaveLength(0);
      // What the person gave up is not said to be missing from the device.
      expect(screen.queryByText(UNKEPT_TEXT)).toBeNull();
    } finally {
      device.stop();
      removal.mockImplementation(removing);
    }
  });

  it('a deposit given up when leaving while it waited to be sent, refused once the device cannot write, is not said to be unkept', async () => {
    const { r, server } = await setup({ activeSession: true });
    await mount(r, 'safe-deposit', '/transacoes/deposito-cofre', { accountId: L.box });
    await choose('safe-destination', L.safe);
    await wait(100);
    mockRouter.push.mockClear();
    server.state.fail.set('POST /transaction/safe-deposit', { status: 422, message: 'Recusado.' });
    const reads = holdReads();
    // Once its text is marked as sent, the device writes nothing more of it (nor removes it): its
    // refusal cannot be written back as unsent.
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    let marked = false;
    write.mockImplementation(async (key: string, value: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) {
        if (marked) throw new Error('device full');
        if (value.includes('"sent":')) marked = true;
      }
      return writing(key, value, ...rest);
    });
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const removing = removal.getMockImplementation()!;
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device full');
      return removing(key, ...rest);
    });
    try {
      await type('safe-value', '200,00');
      await until(() => expect(reads.held()).toBeGreaterThan(0));
      await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
      await wait(100);
      // Given up while it waits to be sent.
      await leaveGivingUp();
      await reads.release();
      await screen.findByText('Recusado.');
      expect(marked).toBe(true);
      expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
      await wait(300);
      // What the person gave up is not said to be missing from the device.
      expect(screen.queryByText(UNKEPT_TEXT)).toBeNull();
    } finally {
      write.mockImplementation(writing);
      removal.mockImplementation(removing);
      await reads.release();
    }
  });

  it('a deposit sent beside that text and given up when leaving is not waited on, nor kept once that text is given up', async () => {
    const { r, server } = await besideAnother();
    await choose('safe-destination', L.safe);
    await screen.findByText(TAKEN_NOTICE);
    server.state.fail.set('POST /transaction/safe-deposit', { status: 422, message: 'Recusado.' });
    const reads = holdReads();
    try {
      await type('safe-value', '200,00');
      await until(() => expect(reads.held()).toBeGreaterThan(0));
      await act(async () => fireEvent.press(screen.getByTestId('safe-confirm')));
      await wait(100);
      await leaveGivingUp();
    } finally {
      await reads.release();
    }
    await screen.findByText('Recusado.');
    expect(writes(r, '/transaction/safe-deposit')).toHaveLength(1);
    await wait(300);
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await waitFor(async () => expect(await keptAmounts()).toEqual([]));
    await wait(300);
    expect(await keptAmounts()).toEqual([]);
    await nothingWaits();
  });
});

describe('the correction editor', () => {
  const correctable = async () => {
    const { r, server } = await setup({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    const open = () => mount(r, 'edit', `/transacoes/${row.id}`, { id: row.id });
    return { r, server, row, open };
  };
  it('says so when what is typed cannot be kept on the device, until it is kept', async () => {
    const { open } = await correctable();
    await open();
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device full');
      return writing(key, ...rest);
    });
    try {
      await type('detail-description', 'primeira');
      expect(await screen.findByText(UNKEPT_TEXT)).toBeTruthy();
      expect(screen.getByTestId('detail-description').props.value).toBe('primeira');
    } finally {
      write.mockImplementation(writing);
    }
    await type('detail-description', 'segunda');
    await waitFor(() => expect(screen.queryByText(UNKEPT_TEXT)).toBeNull());
    const copies = await deviceCopies();
    expect(copies.some((copy) => copy?.includes('"segunda"'))).toBe(true);
  });
  it('leaving while what is typed cannot be written asks; staying keeps it, giving it up leaves nothing kept', async () => {
    const { r, open } = await correctable();
    await open();
    await type('detail-description', 'primeira');
    await wait(100);
    expect(await deviceCopies()).toHaveLength(1);
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const device = deferred<'write' | 'fail'>();
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.') && (await device.promise) === 'fail')
        throw new Error('device full');
      return writing(key, ...rest);
    });
    try {
      await type('detail-description', 'segunda');
      await wait(50);
      mockRouter.replace.mockClear();
      mockRouter.dismissTo.mockClear();
      mockRouter.push.mockClear();
      void shellHandle.current!.back();
      await screen.findByText(LEAVE_WAITING);
      expect(left()).toBe(0);
      await act(async () => device.resolve('fail'));
      await screen.findByText(LEAVE_UNKEPT);
      await press('leave-stay');
      await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
      await wait(100);
      expect(left()).toBe(0);
      expect(screen.getByTestId('detail-description').props.value).toBe('segunda');
      await screen.findByText(UNKEPT_TEXT);
      void shellHandle.current!.back();
      await screen.findByText(LEAVE_UNKEPT);
      await press('leave-discard');
      await until(() => expect(left()).toBe(1));
      await wait(100);
      // Given up: not even the text this visit kept before stays on the device.
      expect(await deviceCopies()).toHaveLength(0);
      expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    } finally {
      write.mockImplementation(writing);
    }
  });
  it('cannot be typed in while its correction is on the way', async () => {
    const { r, server, open } = await correctable();
    await open();
    await type('detail-description', 'primeira');
    const answer = deferred<void>();
    r.intercept(async (path, init) => {
      if (init.method === 'PUT') await answer.promise;
      return server.handle(path, init, r.calls);
    });
    await press('detail-save');
    await until(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    // On the way: what would be typed now would be replaced by the server's answer.
    expect(screen.getByTestId('detail-description').props.editable).toBe(false);
    await act(async () => answer.resolve());
    await screen.findByTestId('detail-receipt');
    await waitFor(() => expect(screen.getByTestId('detail-description').props.editable).toBe(true));
    expect(screen.getByTestId('detail-description').props.value).toBe('primeira');
  });
  type Ending = (
    r: ReturnType<typeof rig>,
    server: Awaited<ReturnType<typeof setup>>['server'],
    row: ReturnType<Awaited<ReturnType<typeof setup>>['server']['add']>,
  ) => Promise<void>;
  const endings: Record<string, Ending> = {
    saved: async () => {
      await type('detail-description', 'primeira');
      await press('detail-save');
      await screen.findByTestId('detail-receipt');
    },
    'found applied after an unknown outcome': async (r, server) => {
      await type('detail-description', 'primeira');
      let lost = false;
      r.intercept(async (path, init) => {
        const answer = await server.handle(path, init, r.calls);
        if (init.method === 'PUT' && !lost) {
          lost = true;
          throw new TypeError('response lost after commit');
        }
        return answer;
      });
      await press('detail-save');
      await screen.findByTestId('detail-uncertain');
      await press('detail-reconcile');
      expect(await screen.findByText('A correção consta no servidor.')).toBeTruthy();
    },
    'given up for the version on the server': async (_, __, row) => {
      await type('detail-description', 'primeira');
      row.version = 5; // another actor changed it
      row.description = 'deles';
      await press('detail-save');
      await screen.findByTestId('detail-refused');
      await press('detail-reconcile');
      await screen.findByTestId('detail-stale');
      await act(async () => fireEvent.press(screen.getByText('Descartar minha edição')));
      expect(screen.getByTestId('detail-description').props.value).toBe('deles');
    },
  };
  it.each(Object.keys(endings))(
    'once %s, what is typed next is kept on the device and offered on the next visit',
    async (name) => {
      const { r, server, row, open } = await correctable();
      const view = await open();
      await endings[name]!(r, server, row);
      await type('detail-description', 'segunda');
      await waitFor(async () => {
        const copies = await deviceCopies();
        expect(copies.some((copy) => copy?.includes('"segunda"'))).toBe(true);
      });
      view.unmount();
      await open();
      expect(await screen.findByText('Há texto guardado neste dispositivo.')).toBeTruthy();
      await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
      expect(screen.getByTestId('detail-description').props.value).toBe('segunda');
    },
  );
});
