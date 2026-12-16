import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { focusManager } from '@tanstack/react-query';
import { useEffect as mockEffect, useSyncExternalStore as mockStore } from 'react';
import { StyleSheet } from 'react-native';
import { ReportSurface, type ReportSurfaceKey } from '../../src/reports/surface';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider } from '../../src/shell/provider';
import { nativeDeviceStore } from '../../src/storage/native';
import { ToastProvider } from '../../src/ui';
import { deferred, otherBranch, response, rig, userId } from './support';
import { light, renderThemed } from './ui/support';

let mockPath = '/';
let mockParams: Record<string, string> = {};
const mockListeners = new Set<() => void>();
const mockSubscribe = (listener: () => void) => {
  mockListeners.add(listener);
  return () => mockListeners.delete(listener);
};
const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  setParams: jest.fn(),
  canGoBack: () => true,
  canDismiss: () => false,
};
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  usePathname: () => mockPath,
  useGlobalSearchParams: () => mockParams,
  useLocalSearchParams: () => mockStore(mockSubscribe, () => mockParams),
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void | (() => void)) => mockEffect(cb, [cb]),
}));
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));
jest.mock('../../src/probes/entry-tools', () => ({
  DevelopmentTools: () => null,
}));

beforeEach(async () => {
  jest.clearAllMocks();
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
});

type Handle = (path: string, method: string) => Response | Promise<Response> | undefined;
async function setup(handle: Handle) {
  const r = rig();
  r.role('Manager');
  r.intercept(async (path, init) => handle(path, init.method ?? 'GET'));
  await r.ready();
  await r.engine.refresh({ selfContext: true });
  return r;
}
type Rig = Awaited<ReturnType<typeof setup>>;
async function mount(
  r: Rig,
  destination: ReportSurfaceKey,
  path: string,
  params: Record<string, string> = {},
) {
  mockPath = path;
  mockParams = params;
  const statuses: string[] = [];
  const unsubscribe = r.engine.subscribe(() => statuses.push(r.engine.getSnapshot().status));
  renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <ReportSurface destination={destination} />
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
  await waitFor(() => {
    expect(statuses).toContain('starting');
    expect(r.engine.getSnapshot()).toMatchObject({
      status: 'branch',
      writesPaused: false,
    });
  });
  unsubscribe();
}
/** The address the screen shows changes under it, as a filter or a deep link changes it. */
const readdress = async (params: Record<string, string>) => {
  mockParams = params;
  await act(async () => mockListeners.forEach((listener) => listener()));
};
const refocused = async () => {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
};
const disabled = (testID: string) =>
  screen.getByTestId(testID).props.accessibilityState?.disabled === true;
const press = async (testID: string) => {
  const target = await waitFor(() => {
    const node = screen.getByTestId(testID);
    if (node.props.accessibilityState?.disabled) throw new Error(`${testID} disabled`);
    return node;
  });
  await act(async () => fireEvent.press(target));
};

describe('Fechamento mensal: the month lock', () => {
  const ready = {
    year: 2026,
    month: 9,
    lockReady: true,
    lockDate: '2026-08-31T00:00:00',
    isMonthLocked: false,
    isMonthElapsed: true,
    days: [],
    blockers: [],
  };
  const locked = {
    ...ready,
    isMonthLocked: true,
    lockDate: '2026-09-30T00:00:00',
  };
  const blocked = {
    ...ready,
    lockReady: false,
    blockers: [{ type: 'DraftTransactions', day: 3, draftTransactionCount: 2 }],
  };
  const month = '/report/monthly-reconciliation/2026/9';
  const setting = () =>
    response(
      {
        id: '81000000-0000-4000-8000-000000000001',
        version: 7,
        lockDate: ready.lockDate,
      },
      200,
      { etag: '"7"' },
    );
  const unreachable = (): Response => {
    throw new TypeError('Network request failed');
  };
  /** The month read as each moment shows it: before anything is sent, and after the command. */
  const scenario = async (
    send: () => Response,
    after: () => Response = () => response(ready),
    before: () => Response = () => response(ready),
  ) => {
    let sent = false;
    const r = await setup((path, method) => {
      if (path === month) return sent ? after() : before();
      if (path === '/setting') return setting();
      if (path === '/setting/lock-month' && method === 'POST') {
        sent = true;
        return send();
      }
      return undefined;
    });
    await mount(r, 'month-close', '/relatorios/fechamento-mensal/2026/9', {
      year: '2026',
      month: '9',
    });
    return r;
  };
  const commands = (r: Rig) => r.calls.filter((c) => c.path === '/setting/lock-month');
  const confirm = async () => {
    await press('month-close-lock');
    await screen.findByTestId('month-lock-evidence');
    await press('month-lock-acknowledge');
    await press('month-lock-dialog-confirm');
  };

  it('sends the month once, on the settings version read right before the dialog, when acknowledged', async () => {
    const r = await scenario(
      () => response({ lockDate: locked.lockDate, version: 8 }),
      () => response(locked),
    );
    await press('month-close-lock');
    await screen.findByTestId('month-lock-evidence');
    expect(disabled('month-lock-dialog-confirm')).toBe(true);
    expect(commands(r)).toHaveLength(0);
    await press('month-lock-acknowledge');
    await press('month-lock-dialog-confirm');
    await screen.findByTestId('month-close-receipt');
    expect(commands(r)).toHaveLength(1);
    expect(commands(r)[0]!.body).toEqual({ year: 2026, month: 9 });
    expect(commands(r)[0]!.headers['if-match']).toBe('"7"');
    await screen.findByText(/^Dados bloqueados até 30\/09\/2026\.$/);
  });

  it('a refusal says the month is locked when the read after it shows that it is', async () => {
    const r = await scenario(
      () => response({ errorMessages: ['As configurações mudaram.'] }, 409),
      () => response(locked),
    );
    await confirm();
    await screen.findByTestId('month-close-refused');
    await screen.findByText(/o mês está bloqueado no servidor.*até 30\/09\/2026/);
    await screen.findByText('As configurações mudaram.');
    expect(screen.queryByText(/continua sem bloqueio/)).toBeNull();
    expect(commands(r)).toHaveLength(1);
  });

  it('a refusal says the month is still open only when the read after it shows so', async () => {
    await scenario(() => response({ errorMessages: ['As configurações mudaram.'] }, 409));
    await confirm();
    await screen.findByText(/o mês continua sem bloqueio/);
    expect(screen.queryByText(/está bloqueado no servidor/)).toBeNull();
  });

  it('a refusal whose month could not be read again claims neither', async () => {
    await scenario(
      () => response({ errorMessages: ['As configurações mudaram.'] }, 409),
      unreachable,
    );
    await confirm();
    await screen.findByText(/Não foi possível conferir o mês depois da recusa/);
    expect(screen.queryByText(/continua sem bloqueio/)).toBeNull();
    expect(screen.queryByText(/está bloqueado no servidor/)).toBeNull();
  });

  it('a lost response is an unknown outcome: read again, never sent again', async () => {
    const r = await scenario(unreachable, () => response(locked));
    await confirm();
    await screen.findByTestId('month-close-unknown');
    const reads = r.calls.filter((c) => c.path === month).length;
    await press('month-close-unknown-reread');
    await screen.findByText('Este mês já está bloqueado. Os registros são somente leitura.');
    expect(r.calls.filter((c) => c.path === month).length).toBeGreaterThan(reads);
    expect(screen.queryByTestId('month-close-unknown')).toBeNull();
    expect(commands(r)).toHaveLength(1);
  });

  it('while an outcome is unknown the lock is not offered again', async () => {
    const r = await scenario(unreachable, () => response(ready));
    await confirm();
    await screen.findByTestId('month-close-unknown');
    expect(disabled('month-close-lock')).toBe(true);
    expect(commands(r)).toHaveLength(1);
  });

  it('a month that stopped being ready since it was shown opens no dialog', async () => {
    let shown = 0;
    const r = await scenario(
      () => response({}),
      () => response(ready),
      () => response(shown++ === 0 ? ready : blocked),
    );
    await press('month-close-lock');
    await screen.findByTestId('month-close-not-ready');
    expect(screen.queryByTestId('month-lock-evidence')).toBeNull();
    expect(commands(r)).toHaveLength(0);
  });

  it.each([
    ['cannot be read again', () => response({ errorMessages: ['Indisponível.'] }, 500)],
    ['is now blocked', () => response(blocked)],
    ['is already locked', () => response(locked)],
  ])('an open dialog sends nothing once the month %s', async (_, answer) => {
    let before: () => Response = () => response(ready);
    const r = await scenario(
      () => response({ lockDate: locked.lockDate, version: 8 }),
      () => response(locked),
      () => before(),
    );
    await press('month-close-lock');
    await screen.findByTestId('month-lock-evidence');
    await press('month-lock-acknowledge');
    expect(disabled('month-lock-dialog-confirm')).toBe(false);
    before = answer;
    await refocused();
    await waitFor(() => expect(disabled('month-lock-dialog-confirm')).toBe(true));
    await act(async () => fireEvent.press(screen.getByTestId('month-lock-dialog-confirm')));
    expect(commands(r)).toHaveLength(0);
    // Read as it was shown, the same dialog may send.
    before = () => response(ready);
    await refocused();
    await press('month-lock-dialog-confirm');
    await waitFor(() => expect(commands(r)).toHaveLength(1));
  });

  it('the receipt says that the reread failed only until the month is read', async () => {
    let readable = false;
    await scenario(
      () => response({ lockDate: locked.lockDate, version: 8 }),
      () => (readable ? response(locked) : unreachable()),
    );
    await confirm();
    await screen.findByText(/A releitura do mês não foi concluída/);
    readable = true;
    await act(async () => fireEvent.press(screen.getByText('Reler o fechamento do mês')));
    await screen.findByText(/^Dados bloqueados até 30\/09\/2026\.$/);
    expect(screen.queryByText('Reler o fechamento do mês')).toBeNull();
  });

  it('a settings version that cannot be verified offers no lock', async () => {
    const r = await setup((path) => {
      if (path === month) return response(ready);
      if (path === '/setting')
        return response({ version: 7, lockDate: ready.lockDate }, 200, {
          etag: '"8"',
        });
      return undefined;
    });
    await mount(r, 'month-close', '/relatorios/fechamento-mensal/2026/9', {
      year: '2026',
      month: '9',
    });
    await press('month-close-lock');
    await screen.findByTestId('month-close-read-failed');
    expect(screen.queryByTestId('month-lock-evidence')).toBeNull();
    expect(commands(r)).toHaveLength(0);
  });
});

describe('Diferenças por pessoa: two effects of one source', () => {
  const SOURCE = '82000000-0000-4000-8000-000000000001';
  const SESSION = '82000000-0000-4000-8000-000000000002';
  const PEOPLE = [userId, '82000000-0000-4000-8000-000000000003'];
  const KINDS = ['OpeningDiscrepancyAdjustment', 'OpeningDiscrepancyAdjustmentOffset'] as const;
  const report = {
    dateFrom: '2026-10-01',
    dateTo: '2026-10-31',
    asOfDate: '2026-10-27',
    currentShortageThreshold: 50,
    automaticPayrollDeduction: false,
    unassignedSourceCount: 0,
    totalCount: 2,
    page: 1,
    pageSize: 50,
    people: [],
    entries: KINDS.map((sourceKind, i) => ({
      sourceId: SOURCE,
      sourceKind,
      sessionId: SESSION,
      operatorId: PEOPLE[i],
      sourceDate: '2026-09-12',
      postedOn: '2026-10-27',
      sourceSignedAmount: -10,
      shortageContribution: i === 0 ? 10 : -10,
      overageContribution: 0,
      thresholdShortageContribution: i === 0 ? 10 : -10,
      comparisonRevision: 1,
    })),
  };
  const row = (kind: string) => `personal-source-${kind}-${SOURCE}`;
  const open = async (focus?: string) => {
    const r = await setup((path) =>
      path === '/report/personal-differences'
        ? response(report)
        : path === '/operator'
          ? response({ operators: [] })
          : undefined,
    );
    await mount(r, 'personal-differences', '/relatorios/diferencas-por-pessoa', {
      ...(focus ? { focus } : {}),
    });
    await screen.findByTestId(row(KINDS[0]));
    return r;
  };

  it('are two rows, each opening the session they belong to', async () => {
    await open();
    for (const kind of KINDS) {
      expect(screen.getAllByTestId(row(kind))).toHaveLength(1);
      mockRouter.push.mockClear();
      await press(`personal-open-${kind}-${SOURCE}`);
      await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
      // The discrepancy's own id is not a session: the review opens by the session id.
      expect(mockRouter.push).toHaveBeenCalledWith({
        pathname: '/gestao/conferencia/[id]',
        params: expect.objectContaining({ id: SESSION }),
      });
    }
  });

  it('a return brings back the row that was opened, not the other effect of its source', async () => {
    for (const kind of KINDS) {
      await open(`source-${kind}-${SOURCE}`);
      const focused = (k: string) =>
        (
          StyleSheet.flatten(screen.getByTestId(row(k)).props.style) as
            Record<string, unknown> | undefined
        )?.backgroundColor === light.sem.surface.selected;
      expect(KINDS.map(focused)).toEqual(KINDS.map((k) => k === kind));
      screen.unmount();
    }
  });
});

describe('Conciliação de extrato: an import opened by its exact id', () => {
  const IMPORT = '83000000-0000-4000-8000-000000000001';
  const field = async (text: string) => {
    const node = await screen.findByTestId('import-by-id-input');
    await act(async () => fireEvent.changeText(node, text));
  };
  const open = async (params: Record<string, string> = {}) => {
    const r = await setup((path) =>
      path === '/account'
        ? response({ accounts: [] })
        : path === `/bank-statement/${IMPORT}`
          ? response({ errorMessages: ['Extrato não encontrado.'] }, 404)
          : undefined,
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', params);
    return r;
  };

  it('is asked for by that id from a fresh screen, and by a well-formed id only', async () => {
    await open();
    await field('não é um id');
    await screen.findByText('Este não é um identificador válido.');
    expect(disabled('import-by-id-open')).toBe(true);
    await field(`  ${IMPORT}  `);
    await press('import-by-id-open');
    expect(mockRouter.setParams).toHaveBeenCalledWith(
      expect.objectContaining({ importId: IMPORT }),
    );
  });

  it('one the server does not return is said, with nothing offered over it', async () => {
    const r = await open({ importId: IMPORT });
    await screen.findByTestId('statement-read-error');
    await screen.findByText('Extrato não encontrado.');
    expect(screen.queryByTestId('statement-propose')).toBeNull();
    expect(r.calls.some((c) => c.path === `/bank-statement/${IMPORT}`)).toBe(true);
  });
});

describe('a report whose address changes while it is on screen', () => {
  const ledger = (totalPages: number, items: object[] = []) => ({
    accountId: userId,
    accountName: 'Caixa 1',
    accountActive: true,
    dateFrom: '2026-10-01',
    dateTo: '2026-10-27',
    openingBalance: 0,
    closingBalance: 0,
    totalIn: 0,
    totalOut: 0,
    netTotal: 0,
    totalCount: 1,
    totalPages,
    hasNext: false,
    hasPrevious: false,
    items,
  });
  const open = async (second: Promise<Response>) => {
    let reads = 0;
    const r = await setup((path) => {
      if (path === '/report/daily-ledger') return reads++ === 0 ? response(ledger(1)) : second;
      return path === '/account' ? response({ accounts: [] }) : undefined;
    });
    await mount(r, 'ledger', '/relatorios/movimento', { accountId: userId });
    await screen.findByTestId('ledger-summary');
    await readdress({ accountId: userId, page: '2', from: '2026-01-01', to: '2026-10-27' });
    await screen.findByTestId('ledger-updating');
  };

  it('a page still being read is not said not to exist', async () => {
    const answer = deferred<Response>();
    await open(answer.promise);
    expect(screen.queryByTestId('ledger-pager-out-of-range')).toBeNull();
    await act(async () => answer.resolve(response(ledger(3))));
    await waitFor(() => expect(screen.queryByTestId('ledger-updating')).toBeNull());
    expect(screen.queryByTestId('ledger-pager-out-of-range')).toBeNull();
  });

  it('a page that does not exist is said, with the way back', async () => {
    const answer = deferred<Response>();
    await open(answer.promise);
    await act(async () => answer.resolve(response(ledger(1))));
    await screen.findByTestId('ledger-pager-first');
  });

  it('the account remembered is the one viewed last, even when an earlier one is kept late', async () => {
    const first = '70000000-0000-4000-8000-0000000000a1';
    const second = '70000000-0000-4000-8000-0000000000b2';
    let reads = 0;
    const r = await setup((path) => {
      if (path === '/report/daily-ledger')
        return response({ ...ledger(1), accountId: reads++ === 0 ? first : second });
      return path === '/account' ? response({ accounts: [] }) : undefined;
    });
    // The device keeps the first account viewed only when released.
    const setItem = nativeDeviceStore.setItem as jest.Mock;
    const keeping = setItem.getMockImplementation()!;
    const held = deferred<void>();
    let kept = 0;
    setItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.report.ledger-account.') && kept++ === 0) await held.promise;
      return keeping(key, ...rest);
    });
    try {
      await mount(r, 'ledger', '/relatorios/movimento', { accountId: first });
      await screen.findByTestId('ledger-summary');
      await waitFor(() => expect(kept).toBe(1));
      await readdress({ accountId: second });
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(screen.queryByTestId('ledger-updating')).toBeNull());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      await act(async () => held.resolve());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    } finally {
      setItem.mockImplementation(keeping);
    }
    const key = (await nativeDeviceStore.getAllKeys()).find((k) =>
      k.startsWith('loto.report.ledger-account.'),
    )!;
    expect(await nativeDeviceStore.getItem(key)).toBe(second);
  });

  it('an account viewed while an earlier one is still being kept is not remembered for a branch chosen meanwhile', async () => {
    const first = '70000000-0000-4000-8000-0000000000a1';
    const second = '70000000-0000-4000-8000-0000000000b2';
    let reads = 0;
    // The branch chosen later shows no account (its read fails): nothing of its own is remembered there.
    let elsewhere = false;
    const r = await setup((path) => {
      if (path === '/report/daily-ledger')
        return elsewhere
          ? response({ errorMessages: ['Indisponível.'] }, 500)
          : response({ ...ledger(1), accountId: reads++ === 0 ? first : second });
      return path === '/account' ? response({ accounts: [] }) : undefined;
    });
    // The device keeps the first account viewed only when released.
    const setItem = nativeDeviceStore.setItem as jest.Mock;
    const keeping = setItem.getMockImplementation()!;
    const held = deferred<void>();
    let kept = 0;
    setItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.report.ledger-account.') && kept++ === 0) await held.promise;
      return keeping(key, ...rest);
    });
    try {
      await mount(r, 'ledger', '/relatorios/movimento', { accountId: first });
      await screen.findByTestId('ledger-summary');
      await waitFor(() => expect(kept).toBe(1));
      await readdress({ accountId: second });
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(screen.queryByTestId('ledger-updating')).toBeNull());
      // Another branch is chosen before the second account is kept.
      elsewhere = true;
      await act(async () => {
        await r.engine.selectBranch(otherBranch);
      });
      await act(async () => held.resolve());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    } finally {
      setItem.mockImplementation(keeping);
    }
    const keys = await nativeDeviceStore.getAllKeys();
    expect(
      keys.filter((k) => k.startsWith('loto.report.ledger-account.') && k.endsWith(otherBranch)),
    ).toEqual([]);
  });

  it('an account viewed while the screen is left and opened again without one is the one it shows', async () => {
    const first = '70000000-0000-4000-8000-0000000000a1';
    const r = await setup((path) => {
      if (path === '/report/daily-ledger') return response({ ...ledger(1), accountId: first });
      return path === '/account' ? response({ accounts: [] }) : undefined;
    });
    const asked = () =>
      r.calls
        .filter((c) => c.path === '/report/daily-ledger')
        .map((c) => new URL(c.url).searchParams.get('AccountId'));
    // The device keeps the account viewed only when released.
    const setItem = nativeDeviceStore.setItem as jest.Mock;
    const keeping = setItem.getMockImplementation()!;
    const held = deferred<void>();
    let kept = 0;
    setItem.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.report.ledger-account.') && kept++ === 0) await held.promise;
      return keeping(key, ...rest);
    });
    const visit = (n: number) => (
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <ReportSurface key={n} destination="ledger" />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>
    );
    try {
      mockPath = '/relatorios/movimento';
      mockParams = { accountId: first };
      const view = renderThemed(visit(1));
      await screen.findByTestId('ledger-summary');
      await waitFor(() => expect(kept).toBe(1));
      // Left while that account is still being kept, and opened again without an account.
      mockParams = {};
      view.rerenderThemed(visit(2));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      await act(async () => held.resolve());
      await waitFor(() => expect(asked()).toHaveLength(2));
      expect(asked()[1]).toBe(first);
    } finally {
      setItem.mockImplementation(keeping);
    }
  });
});

describe('Saldo fiado of one client', () => {
  it('an empty result is said of that client only', async () => {
    const client = '84000000-0000-4000-8000-000000000001';
    const r = await setup((path) => {
      if (path === '/report/fiado/balance')
        return response({
          asOfDate: '2026-10-27',
          totalDebt: 0,
          totalCredit: 0,
          debtorCount: 0,
          creditorCount: 0,
          items: [],
        });
      return path === '/client' ? response({ clients: [] }) : undefined;
    });
    await mount(r, 'fiado', '/relatorios/saldo-fiado', { clientId: client });
    await screen.findByText('O cliente escolhido não tem dívida em aberto.');
    expect(screen.queryByText('Nenhum cliente com dívida em aberto.')).toBeNull();
    await readdress({});
    await screen.findByText('Nenhum cliente com dívida em aberto.');
  });
});
