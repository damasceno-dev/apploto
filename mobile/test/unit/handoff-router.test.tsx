import { useEffect, type ReactNode } from 'react';
import { Stack, router, useNavigation, useNavigationContainerRef } from 'expo-router';
import { renderRouter, screen, fireEvent, waitFor, act } from 'expo-router/testing-library';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ResponseTimeEntryJson } from '@loto/api';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider, useShell } from '../../src/shell/provider';
import { MobileScreen } from '../../src/shell/screen';
import { ToastProvider } from '../../src/ui';
import { ThemeProvider } from '../../src/theme/provider';
import { nativeDeviceStore } from '../../src/storage/native';
import { FakeAppearance, FakePlatform, MemoryPreferenceStore } from './ui/support';
import { rig, deferred, response, userId, branchId } from './support';
import { ledgerServer, L } from './ledger-server';

// What a confirmed write still has to open, through the screens as the app has them: Expo Router's
// stack, whose screens are taken off when another covers them (`MobileScreen`), and whose route
// changes are shown later than they are asked.
let mockRevision = 0;
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  secureUuid: () => `40000000-0000-4000-8000-${String(++mockRevision).padStart(12, '0')}`,
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
jest.setTimeout(30000);
afterEach(() => jest.useRealTimers());
const metrics = {
  frame: { x: 0, y: 0, width: 375, height: 812 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};
const shellHandle: { current: ReturnType<typeof useShell> | null } = { current: null };
/** The navigation container, where the native stack's own dismissals (the iOS edge swipe) go. */
const containerHandle: { current: ReturnType<typeof useNavigationContainerRef> | null } = {
  current: null,
};
function GrabShell() {
  const value = useShell();
  const container = useNavigationContainerRef();
  useEffect(() => {
    shellHandle.current = value;
    containerHandle.current = container;
  });
  return null;
}
type ClosingListener = (event: { type: string; data: { closing: boolean } }) => void;
/** What a route of the stack listens to for its closing transition (the native stack's `transitionStart`). */
const closingListeners = new Map<string, Set<ClosingListener>>();
const recorded = new WeakSet<object>();
/** A route of the stack whose `transitionStart` listeners the test can reach, as the stack's emitter does. */
function recording(path: string) {
  return function Recorded() {
    const navigation = useNavigation() as unknown as {
      addListener: (type: string, listener: ClosingListener) => () => void;
    };
    if (!recorded.has(navigation)) {
      recorded.add(navigation);
      const add = navigation.addListener.bind(navigation);
      navigation.addListener = (type, listener) => {
        const off = add(type, listener);
        if (type !== 'transitionStart') return off;
        const listeners = closingListeners.get(path) ?? new Set<ClosingListener>();
        closingListeners.set(path, listeners);
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          off();
        };
      };
    }
    return <MobileScreen />;
  };
}
/** The native stack's word that the screen at `path` is closing (`onWillDisappear`), before its pop. */
const closingTransition = (path: string) => {
  for (const listener of closingListeners.get(path) ?? [])
    listener({ type: 'transitionStart', data: { closing: true } });
};
async function journey(
  initialUrl: string,
  intercept: (r: ReturnType<typeof rig>) => Parameters<ReturnType<typeof rig>['intercept']>[0],
) {
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
  const r = rig();
  r.role('Manager');
  r.intercept(intercept(r));
  await r.ready();
  await r.engine.refresh({ selfContext: true });
  // A shell of an earlier test is never the one this journey drives.
  shellHandle.current = null;
  closingListeners.clear();
  function Layout() {
    return (
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <GrabShell />
          <Stack screenOptions={{ headerShown: false }} />
        </ShellProvider>
      </SessionProvider>
    );
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SafeAreaProvider initialMetrics={metrics}>
      <ThemeProvider
        store={new MemoryPreferenceStore()}
        appearance={new FakeAppearance()}
        platform={new FakePlatform()}
      >
        <ToastProvider>{children}</ToastProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
  const mounted = renderRouter(
    {
      _layout: Layout,
      index: MobileScreen,
      clientes: MobileScreen,
      transacoes: MobileScreen,
      'transacoes/[id]': MobileScreen,
      'transacoes/nova': MobileScreen,
      'gestao/ponto': recording('/gestao/ponto'),
      'gestao/ponto/[id]': MobileScreen,
    },
    { initialUrl, wrapper },
  );
  // renderRouter installs fake timers; the session and the screens need the real clock.
  jest.useRealTimers();
  await waitFor(() => expect(shellHandle.current).not.toBeNull());
  return { r, mounted };
}
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
const press = async (testID: string) => {
  const target = await waitFor(() => {
    const node = screen.getByTestId(testID);
    if (node.props.accessibilityState?.disabled) throw new Error(`${testID} disabled`);
    return node;
  });
  await act(async () => fireEvent.press(target));
};
const cancels = (r: ReturnType<typeof rig>, rowId: string) =>
  r.calls.filter((c) => c.method === 'POST' && c.path === `/transaction/${rowId}/cancel`);
const confirmCorrection = async (r: ReturnType<typeof rig>, rowId: string) => {
  await press('detail-recreate');
  const reason = await screen.findByTestId('detail-cancel-reason');
  await act(async () => fireEvent.changeText(reason, 'valor errado'));
  await press('detail-cancel-dialog-confirm');
  await waitFor(() => expect(cancels(r, rowId)).toHaveLength(1));
};

describe('a correction whose cancellation is answered while the router has another screen', () => {
  const correction = async () => {
    const server = ledgerServer({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.expense,
      accountId: L.box,
      value: 9,
      date: '2026-10-27T00:00:00',
    });
    // The cancellation's answer is held.
    const answer = deferred<void>();
    const j = await journey(`/transacoes/${row.id}`, (r) => async (path, init) => {
      if (path === `/transaction/${row.id}/cancel` && init.method === 'POST') await answer.promise;
      return server.handle(path, init, r.calls);
    });
    await screen.findByTestId('detail-recreate');
    await confirmCorrection(j.r, row.id);
    return { ...j, row, answer };
  };
  it('answered while another screen covers it: back on the transaction, the new one opens from there', async () => {
    const { r, row, answer, mounted } = await correction();
    await act(async () => {
      await shellHandle.current!.navigate('/clientes', true);
    });
    await waitFor(() => expect(mounted.getPathname()).toBe('/clientes'));
    // The transaction's screen is taken off while Clientes covers it.
    await waitFor(() => expect(screen.queryByTestId('detail-summary')).toBeNull());
    await act(async () => answer.resolve());
    await waitFor(() => expect(row.status).toBe('Cancelled'));
    await settle();
    expect(mounted.getPathname()).toBe('/clientes');
    // Back.
    await act(async () => router.back());
    await waitFor(() => expect(mounted.getPathname()).toBe(`/transacoes/${row.id}`));
    await press('detail-replacement-open');
    await waitFor(() => expect(mounted.getPathname()).toBe('/transacoes/nova'));
    expect(cancels(r, row.id)).toHaveLength(1);
    // Opened: nothing is left to open.
    expect(shellHandle.current!.handoff(`ledger/replacement/${row.id}`)).toBeNull();
  });
  it('answered once the person came back to the transaction: the new one opens from there', async () => {
    const { r, row, answer, mounted } = await correction();
    await act(async () => {
      await shellHandle.current!.navigate('/clientes', true);
    });
    await waitFor(() => expect(mounted.getPathname()).toBe('/clientes'));
    await waitFor(() => expect(screen.queryByTestId('detail-summary')).toBeNull());
    // Back, before the answer.
    await act(async () => router.back());
    await waitFor(() => expect(mounted.getPathname()).toBe(`/transacoes/${row.id}`));
    await screen.findByTestId('detail-summary');
    await act(async () => answer.resolve());
    await waitFor(() => expect(row.status).toBe('Cancelled'));
    await settle();
    expect(mounted.getPathname()).toBe(`/transacoes/${row.id}`);
    await press('detail-replacement-open');
    await waitFor(() => expect(mounted.getPathname()).toBe('/transacoes/nova'));
    expect(cancels(r, row.id)).toHaveLength(1);
  });
});

describe('a new day saved on Ponto while another screen covers the form', () => {
  const id = '30000000-0000-4000-8000-000000000001';
  const saved: ResponseTimeEntryJson = {
    id,
    operatorId: userId,
    operatorName: 'Pessoa teste',
    branchId,
    date: '2026-10-27',
    status: 'Present',
    totalHours: 0,
    balanceHours: -8,
    isInProgress: false,
    version: 1,
    active: true,
    createdAt: '2026-10-27T12:00:00Z',
    segments: [],
  };
  const savedAway = async (backFirst: boolean) => {
    const server = ledgerServer({ role: 'Manager', activeSession: true });
    const answer = deferred<void>();
    let sent = false;
    const { r, mounted } = await journey(
      `/gestao/ponto?section=new&operatorId=${userId}`,
      (r) => async (path, init) => {
        if (path === '/operator')
          return response({ operators: [{ id: userId, name: 'Pessoa teste', branchId }] });
        if (path === '/setting') return response({ lockDate: '2026-09-30' });
        if (path === '/timeentry/' + id) return response(saved);
        if (path === '/timeentry') {
          if (init.method === 'GET')
            return response({
              items: [],
              totalCount: 0,
              totalPages: 1,
              hasNext: false,
              hasPrevious: false,
              page: 1,
              pageSize: 20,
            });
          sent = true;
          await answer.promise;
          return response(saved);
        }
        return server.handle(path, init, r.calls);
      },
    );
    await press('time-prepare');
    await press('time-save-day');
    await waitFor(() => expect(sent).toBe(true));
    await act(async () => {
      await shellHandle.current!.navigate('/clientes', true);
    });
    await waitFor(() => expect(mounted.getPathname()).toBe('/clientes'));
    await waitFor(() => expect(screen.queryByTestId('time-prepare')).toBeNull());
    if (backFirst) {
      // Back on the form, before the answer.
      await act(async () => router.back());
      await waitFor(() => expect(mounted.getPathname()).toBe('/gestao/ponto'));
      await screen.findByTestId('time-prepare');
    }
    await act(async () => answer.resolve());
    await settle();
    if (!backFirst) {
      expect(mounted.getPathname()).toBe('/clientes');
      // Back.
      await act(async () => router.back());
      await waitFor(() => expect(mounted.getPathname()).toBe('/gestao/ponto'));
    }
    expect(mounted.getPathname()).toBe('/gestao/ponto');
    await press('time-open-confirmed');
    await waitFor(() => expect(mounted.getPathname()).toBe('/gestao/ponto/' + id));
    // Opened: nothing is left to open.
    expect(shellHandle.current!.handoff('time/new-day')).toBeNull();
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  };
  it('back on the form, the confirmed record opens from there; nothing is saved again', () =>
    savedAway(false));
  it('answered once the person came back to the form: the confirmed record opens from there; nothing is saved again', () =>
    savedAway(true));
});

describe('a day of Ponto written from one visit of its form, seen from another', () => {
  const id = '30000000-0000-4000-8000-000000000002';
  const saved: ResponseTimeEntryJson = {
    id,
    operatorId: userId,
    operatorName: 'Pessoa teste',
    branchId,
    date: '2026-10-27',
    status: 'Present',
    totalHours: 0,
    balanceHours: -8,
    isInProgress: false,
    version: 1,
    active: true,
    createdAt: '2026-10-27T12:00:00Z',
    segments: [],
  };
  const page = (items: unknown[]) => ({
    items,
    totalCount: items.length,
    totalPages: 1,
    hasNext: false,
    hasPrevious: false,
    page: 1,
    pageSize: 20,
  });
  /** Ponto's new-day form at `initialUrl`; the first save is held, then registered or lost. */
  const ponto = async (initialUrl: string, outcome: 'registered' | 'lost' | 'empty') => {
    const server = ledgerServer({ role: 'Manager', activeSession: true });
    const answer = deferred<void>();
    /** `failReads`: the next reads of the day that fail. */
    const state = { stored: false, puts: 0, failReads: 0 };
    const j = await journey(initialUrl, (r) => async (path, init) => {
      if (path === '/operator')
        return response({ operators: [{ id: userId, name: 'Pessoa teste', branchId }] });
      if (path === '/setting') return response({ lockDate: '2026-09-30' });
      if (path === '/timeentry/' + id) return response(saved);
      if (path === '/timeentry') {
        if (init.method === 'GET') {
          if (state.failReads > 0 && state.failReads--)
            return response({ errorMessages: ['Indisponível.'] }, 503);
          return response(page(state.stored ? [saved] : []));
        }
        if (++state.puts === 1) await answer.promise;
        if (outcome === 'lost' && state.puts === 1)
          return response({ errorMessages: ['Indisponível.'] }, 503);
        state.stored = true;
        // Applied, and answered without the record it registered.
        if (outcome === 'empty' && state.puts === 1) return new Response('', { status: 200 });
        return response(saved);
      }
      return server.handle(path, init, r.calls);
    });
    return { ...j, answer, state };
  };
  const newDay = `/gestao/ponto?section=new&operatorId=${userId}`;
  const disabledNow = (testID: string) =>
    screen.getByTestId(testID).props.accessibilityState?.disabled === true;
  /** Saves the day, goes to Clientes, and comes back to the form, the save still on its way. */
  const savedThenBack = async (
    outcome: 'registered' | 'lost' | 'empty',
    before?: (j: Awaited<ReturnType<typeof ponto>>) => void,
  ) => {
    const j = await ponto(newDay, outcome);
    await press('time-prepare');
    await press('time-save-day');
    await waitFor(() => expect(j.state.puts).toBe(1));
    await act(async () => {
      await shellHandle.current!.navigate('/clientes', true);
    });
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/clientes'));
    before?.(j);
    await act(async () => router.back());
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/gestao/ponto'));
    // The same day prepared again.
    await press('time-prepare');
    await screen.findByTestId('time-save-day');
    return j;
  };
  it('a save of the day on its way from another visit holds this visit’s save until it is answered', async () => {
    const j = await savedThenBack('registered');
    await settle();
    await act(async () => fireEvent.press(screen.getByTestId('time-save-day')));
    await settle();
    expect(j.state.puts).toBe(1);
    expect(screen.getByTestId('time-day-writing')).toBeTruthy();
    expect(disabledNow('time-save-day')).toBe(true);
    // Answered: this visit may send again (and finds the day registered meanwhile).
    await act(async () => j.answer.resolve());
    await waitFor(() => expect(screen.queryByTestId('time-day-writing')).toBeNull());
    expect(disabledNow('time-save-day')).toBe(false);
    expect(j.r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });
  it('a save of the day whose answer was lost on another visit holds this visit’s save until the day is read again', async () => {
    const j = await savedThenBack('lost');
    await act(async () => j.answer.resolve());
    await settle();
    await act(async () => fireEvent.press(screen.getByTestId('time-save-day')));
    await settle();
    expect(j.state.puts).toBe(1);
    expect(screen.getByTestId('time-day-unknown')).toBeTruthy();
    expect(disabledNow('time-save-day')).toBe(true);
    await act(async () =>
      fireEvent.press(screen.getByRole('button', { name: 'Reler registro para reconciliar' })),
    );
    const reviewed = await screen.findByRole('button', {
      name: 'Revisei o texto; preparar alteração',
    });
    await act(async () => fireEvent.press(reviewed));
    await waitFor(() => expect(screen.queryByTestId('time-day-unknown')).toBeNull());
    expect(disabledNow('time-save-day')).toBe(false);
    expect(j.r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });
  it('a way back the router took outside the shell is left before a save answered meanwhile opens its record', async () => {
    const j = await ponto('/clientes', 'registered');
    await act(async () => {
      await shellHandle.current!.navigate(newDay, true);
    });
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/gestao/ponto'));
    await press('time-prepare');
    await press('time-save-day');
    await waitFor(() => expect(j.state.puts).toBe(1));
    // Back through the router itself, and the answer, before the screen it goes to shows.
    await act(async () => {
      router.back();
      j.answer.resolve();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await settle();
    expect(j.mounted.getPathname()).toBe('/clientes');
    expect(shellHandle.current!.handoff('time/new-day')).toBe(id);
  });
  it('a way back the native stack dispatched itself (its swipe) is left before a save answered meanwhile opens its record', async () => {
    const j = await ponto('/clientes', 'registered');
    await act(async () => {
      await shellHandle.current!.navigate(newDay, true);
    });
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/gestao/ponto'));
    await press('time-prepare');
    await press('time-save-day');
    await waitFor(() => expect(j.state.puts).toBe(1));
    // What the stack dispatches once the swipe ended, and the answer, in the same moment.
    await act(async () => {
      containerHandle.current!.dispatch({ type: 'POP', payload: { count: 1 } });
      j.answer.resolve();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await settle();
    expect(j.mounted.getPathname()).toBe('/clientes');
    expect(shellHandle.current!.handoff('time/new-day')).toBe(id);
  });
  it('a review read while the save was on its way does not end its outcome once that is unknown', async () => {
    // This visit's first read fails; its reread is reviewed while the other visit's save is on its way.
    const j = await savedThenBack('lost', (k) => {
      k.state.failReads = 1;
    });
    await act(async () =>
      fireEvent.press(await screen.findByRole('button', { name: 'Reler registro atual' })),
    );
    const early = await screen.findByRole('button', {
      name: 'Revisei o texto; preparar alteração',
    });
    expect(screen.getByTestId('time-day-writing')).toBeTruthy();
    await act(async () => j.answer.resolve());
    await screen.findByTestId('time-day-unknown');
    const reads = j.r.calls.filter((c) => c.method === 'GET' && c.path === '/timeentry').length;
    await act(async () => fireEvent.press(early));
    await settle();
    // Nothing was read after the outcome became unknown: it stays, and nothing is sent.
    expect(j.r.calls.filter((c) => c.method === 'GET' && c.path === '/timeentry')).toHaveLength(
      reads,
    );
    expect(screen.getByTestId('time-day-unknown')).toBeTruthy();
    expect(disabledNow('time-save-day')).toBe(true);
    // Read again after it: the review ends it.
    await act(async () =>
      fireEvent.press(screen.getByRole('button', { name: 'Reler registro para reconciliar' })),
    );
    const late = await screen.findByRole('button', { name: 'Revisei o texto; preparar alteração' });
    await act(async () => fireEvent.press(late));
    await waitFor(() => expect(screen.queryByTestId('time-day-unknown')).toBeNull());
    expect(j.r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });
  it('a save answered 200 without the record it registered leaves the day to be read again', async () => {
    const j = await savedThenBack('empty');
    await act(async () => j.answer.resolve());
    expect(await screen.findByTestId('time-day-unknown')).toBeTruthy();
    expect(disabledNow('time-save-day')).toBe(true);
    expect(shellHandle.current!.handoff('time/new-day')).toBeNull();
    expect(j.r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });
  it('a way back the native stack began (its closing transition) is left before a save answered meanwhile opens its record', async () => {
    const j = await ponto('/clientes', 'registered');
    await act(async () => {
      await shellHandle.current!.navigate(newDay, true);
    });
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/gestao/ponto'));
    await press('time-prepare');
    await press('time-save-day');
    await waitFor(() => expect(j.state.puts).toBe(1));
    // The swipe: the stack says the screen is closing, the answer comes, then the stack pops it.
    await act(async () => {
      closingTransition('/gestao/ponto');
      j.answer.resolve();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await act(async () => {
      containerHandle.current!.dispatch({ type: 'POP', payload: { count: 1 } });
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await settle();
    expect(j.mounted.getPathname()).toBe('/clientes');
    expect(shellHandle.current!.handoff('time/new-day')).toBe(id);
  });
});

describe('a correction whose cancellation answer is lost while another screen covers it', () => {
  /** Nothing is sent from the transaction (a control is not shown, or shown closed). */
  const closedToWrites = () => {
    for (const id of ['detail-save', 'detail-cancel', 'detail-recreate']) {
      const control = screen.queryByTestId(id);
      expect([id, control === null || control.props.accessibilityState?.disabled]).toEqual([
        id,
        true,
      ]);
    }
  };
  const lost = async (applied = true, cheque = false) => {
    const server = ledgerServer({ role: 'Manager', activeSession: true });
    const row = server.add(
      cheque
        ? {
            transactionTypeId: L.cheque,
            accountId: L.box,
            value: 80,
            date: '2026-10-27T00:00:00',
            clientId: L.ana,
          }
        : { transactionTypeId: L.expense, accountId: L.box, value: 9, date: '2026-10-27T00:00:00' },
    );
    // The cancellation is held, then applied on the server (or not), and its answer lost.
    const answer = deferred<void>();
    const j = await journey(`/transacoes/${row.id}`, (r) => async (path, init) => {
      if (path === `/transaction/${row.id}/cancel` && init.method === 'POST') {
        await answer.promise;
        if (applied) await server.handle(path, init, r.calls);
        return response({ errorMessages: ['Indisponível.'] }, 503);
      }
      return server.handle(path, init, r.calls);
    });
    await screen.findByTestId('detail-recreate');
    await confirmCorrection(j.r, row.id);
    await act(async () => {
      await shellHandle.current!.navigate('/clientes', true);
    });
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/clientes'));
    await waitFor(() => expect(screen.queryByTestId('detail-summary')).toBeNull());
    return { ...j, row, answer };
  };
  it('lost while away: back on the transaction, its reread says it is cancelled and offers the new one', async () => {
    const { r, row, answer, mounted } = await lost();
    await act(async () => answer.resolve());
    await waitFor(() => expect(row.status).toBe('Cancelled'));
    await settle();
    await act(async () => router.back());
    await waitFor(() => expect(mounted.getPathname()).toBe(`/transacoes/${row.id}`));
    expect(await screen.findByTestId('detail-cancel-unknown')).toBeTruthy();
    closedToWrites();
    await press('detail-cancel-reconcile');
    await press('detail-replacement-open');
    await waitFor(() => expect(mounted.getPathname()).toBe('/transacoes/nova'));
    expect(cancels(r, row.id)).toHaveLength(1);
  });
  it('back before the answer: the screen says it is on its way, then that it was lost, and its reread offers the new one', async () => {
    const { r, row, answer, mounted } = await lost();
    await act(async () => router.back());
    await waitFor(() => expect(mounted.getPathname()).toBe(`/transacoes/${row.id}`));
    expect(await screen.findByTestId('detail-cancel-pending')).toBeTruthy();
    closedToWrites();
    await act(async () => answer.resolve());
    expect(await screen.findByTestId('detail-cancel-unknown')).toBeTruthy();
    closedToWrites();
    await press('detail-cancel-reconcile');
    await press('detail-replacement-open');
    await waitFor(() => expect(mounted.getPathname()).toBe('/transacoes/nova'));
    expect(cancels(r, row.id)).toHaveLength(1);
  });
  it('lost and not applied: its reread ends it, offers no new transaction, and the transaction can be cancelled again', async () => {
    const { r, row, answer, mounted } = await lost(false);
    await act(async () => answer.resolve());
    await settle();
    await act(async () => router.back());
    await waitFor(() => expect(mounted.getPathname()).toBe(`/transacoes/${row.id}`));
    expect(await screen.findByTestId('detail-cancel-unknown')).toBeTruthy();
    await press('detail-cancel-reconcile');
    await waitFor(() => expect(screen.queryByTestId('detail-cancel-unknown')).toBeNull());
    expect(row.status).not.toBe('Cancelled');
    expect(screen.queryByTestId('detail-replacement')).toBeNull();
    expect(shellHandle.current!.handoff(`ledger/cancel/${row.id}`)).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId('detail-cancel').props.accessibilityState?.disabled).not.toBe(true),
    );
    expect(cancels(r, row.id)).toHaveLength(1);
  });
  it('a cheque whose cancellation is on its way sends nothing of its own from the transaction', async () => {
    const { r, row, answer, mounted } = await lost(true, true);
    await act(async () => router.back());
    await waitFor(() => expect(mounted.getPathname()).toBe(`/transacoes/${row.id}`));
    expect(await screen.findByTestId('detail-cancel-pending')).toBeTruthy();
    const custody = await screen.findByTestId('cheque-action-custody');
    expect(custody.props.accessibilityState?.disabled).toBe(true);
    await act(async () => fireEvent.press(custody));
    await settle();
    expect(screen.queryByTestId('cheque-sheet-confirm')).toBeNull();
    expect(r.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/cheque'))).toHaveLength(
      0,
    );
    await act(async () => answer.resolve());
    expect(await screen.findByTestId('detail-cancel-unknown')).toBeTruthy();
    expect(
      screen.queryByTestId('cheque-action-custody')?.props.accessibilityState?.disabled ?? true,
    ).toBe(true);
  });
});

describe('a cheque whose custody is unconfirmed, under a cancellation on its way', () => {
  it('its verification, which sends the custody again, is closed while the cancellation is not answered', async () => {
    const server = ledgerServer({ role: 'Manager', activeSession: true });
    const row = server.add({
      transactionTypeId: L.cheque,
      accountId: L.box,
      value: 80,
      date: '2026-10-27T00:00:00',
      clientId: L.ana,
    });
    const answer = deferred<void>();
    let custody = 0;
    const j = await journey(`/transacoes/${row.id}`, (r) => async (path, init) => {
      // The first custody is lost before it applies: its outcome is unknown.
      if (path === '/cheque/custody' && init.method === 'POST' && ++custody === 1)
        return response({ errorMessages: ['Indisponível.'] }, 503);
      if (path === `/transaction/${row.id}/cancel` && init.method === 'POST') {
        await answer.promise;
        return response({ errorMessages: ['Indisponível.'] }, 503);
      }
      return server.handle(path, init, r.calls);
    });
    const away = async () => {
      await act(async () => {
        await shellHandle.current!.navigate('/clientes', true);
      });
      await waitFor(() => expect(j.mounted.getPathname()).toBe('/clientes'));
      await act(async () => router.back());
      await waitFor(() => expect(j.mounted.getPathname()).toBe(`/transacoes/${row.id}`));
    };
    await press('cheque-action-custody');
    await press('cheque-sheet-account');
    await press(`cheque-sheet-account-option-${L.safe}`);
    await press('cheque-sheet-confirm');
    await waitFor(() => expect(custody).toBe(1));
    await away();
    await screen.findByTestId('detail-recreate');
    await confirmCorrection(j.r, row.id);
    await away();
    expect(await screen.findByTestId('detail-cancel-pending')).toBeTruthy();
    const verify = await waitFor(
      () =>
        screen.queryByTestId('cheque-intent-retry') ??
        screen.getByTestId('cheque-intent-verify-previous'),
    );
    expect(verify.props.accessibilityState?.disabled).toBe(true);
    await act(async () => fireEvent.press(verify));
    await settle();
    expect(custody).toBe(1);
    expect(
      j.r.calls.filter((c) => c.method === 'POST' && c.path === '/cheque/custody'),
    ).toHaveLength(1);
    await act(async () => answer.resolve());
  });
});

describe('a trip to Clientes from a new transaction', () => {
  it('back with the client created there, what the form typed comes back with it', async () => {
    const server = ledgerServer({ role: 'Manager', activeSession: true });
    const j = await journey(`/transacoes/nova?accountId=${L.box}`, (r) => async (path, init) => {
      if (path === '/client' && init.method === 'POST')
        return response({ id: L.bruno, name: 'Bruno', phone: '11999990001', branchId });
      return server.handle(path, init, r.calls);
    });
    const value = await screen.findByTestId('create-value');
    await act(async () => fireEvent.changeText(value, '12,50'));
    await settle();
    await settle();
    await press('create-client-new');
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/clientes'));
    const name = await screen.findByTestId('client-name');
    await act(async () => fireEvent.changeText(name, 'Bruno'));
    await press('client-save');
    await press('client-return');
    await waitFor(() => expect(j.mounted.getPathname()).toBe('/transacoes/nova'));
    await waitFor(() => expect(screen.getByTestId('create-value').props.value).toBe('12,50'));
    expect(j.mounted.getSearchParams().clientId).toBe(L.bruno);
    // The return was this visit's alone.
    expect(shellHandle.current!.scoped.get('ledger/client-delivered')).toBeUndefined();
  });
});

describe('a correction link that names more than one source', () => {
  it('opens a new transaction form that copies nothing and says why', async () => {
    const server = ledgerServer({ role: 'Manager', activeSession: true });
    const source = (value: number) =>
      server.add({
        transactionTypeId: L.expense,
        accountId: L.box,
        value,
        date: '2026-10-27T00:00:00',
        status: 'Cancelled',
        cancelledAt: '2026-10-27T13:00:00Z',
      });
    const first = source(9);
    const second = source(24);
    const j = await journey(
      `/transacoes/nova?copyOf=${first.id}&copyOf=${second.id}`,
      (r) => async (path, init) => server.handle(path, init, r.calls),
    );
    expect(await screen.findByTestId('create-copy-ambiguous')).toBeTruthy();
    await settle();
    expect(screen.getByTestId('create-value').props.value).toBe('');
    expect(
      j.r.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/transaction/')),
    ).toHaveLength(0);
  });
});
