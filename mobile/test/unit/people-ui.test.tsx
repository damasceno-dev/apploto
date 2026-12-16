import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { focusManager } from '@tanstack/react-query';
import {
  useEffect as mockEffect,
  useState,
  useSyncExternalStore as mockStore,
  type ReactNode,
} from 'react';
import { deleteAsync } from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { PrintActions, rereadAll } from '../../src/people/common';
import { ReportSurface, type ReportSurfaceKey } from '../../src/reports/surface';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider } from '../../src/shell/provider';
import { nativeDeviceStore } from '../../src/storage/native';
import { ConfirmDialog, ToastProvider } from '../../src/ui';
import { branchId, deferred, response, rig, userId } from './support';
import { deviceSteps, upTo, type Stop } from './device-steps';
import { renderThemed } from './ui/support';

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
let mockKey = 0;
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  secureUuid: () => `70000000-0000-4000-8000-${String(++mockKey).padStart(12, '0')}`,
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
jest.mock('expo-print', () => ({ printAsync: jest.fn(), printToFileAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///app/cache/',
  deleteAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
});

type Handle = (
  path: string,
  method: string,
  url: URL,
  init: RequestInit,
) => Response | Promise<Response> | undefined;
async function setup(handle: Handle) {
  const r = rig();
  r.role('Manager');
  // The rig records each request before asking the interceptor: its last call is this one.
  r.intercept(async (path, init) =>
    handle(path, init.method ?? 'GET', new URL(r.calls.at(-1)!.url), init),
  );
  await r.ready();
  await r.engine.refresh({ selfContext: true });
  return r;
}
type Rig = Awaited<ReturnType<typeof setup>>;
/** Renders under the engine's session, once the provider's own start has verified it again. */
async function provide(r: Rig, child: ReactNode) {
  const statuses: string[] = [];
  const unsubscribe = r.engine.subscribe(() => statuses.push(r.engine.getSnapshot().status));
  renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        {child}
      </SessionProvider>
    </ToastProvider>,
  );
  await waitFor(() => {
    expect(statuses).toContain('starting');
    expect(r.engine.getSnapshot()).toMatchObject({ status: 'branch', writesPaused: false });
  });
  unsubscribe();
}
async function mount(r: Rig, destination: ReportSurfaceKey, path: string, id?: string) {
  mockPath = path;
  mockParams = id ? { id } : {};
  await provide(
    r,
    <ShellProvider>
      <ReportSurface destination={destination} />
    </ShellProvider>,
  );
}
/** The screen under one continuing session: another screen covers it, and it comes back later. */
async function visit(r: Rig, destination: ReportSurfaceKey, path: string, id?: string) {
  let show: (shown: boolean) => void = () => undefined;
  function Visit() {
    const [shown, setShown] = useState(true);
    show = setShown;
    return shown ? <ReportSurface destination={destination} /> : null;
  }
  mockPath = path;
  mockParams = id ? { id } : {};
  await provide(
    r,
    <ShellProvider>
      <Visit />
    </ShellProvider>,
  );
  return {
    leave: () => act(async () => show(false)),
    back: () => act(async () => show(true)),
  };
}
/** The address the screen shows changes under it, as a filter or a deep link changes it. */
const readdress = async (params: Record<string, string>) => {
  mockParams = params;
  await act(async () => mockListeners.forEach((listener) => listener()));
};
const press = async (testID: string) => {
  const target = await waitFor(() => {
    const node = screen.getByTestId(testID);
    if (node.props.accessibilityState?.disabled) throw new Error(`${testID} disabled`);
    return node;
  });
  await act(async () => fireEvent.press(target));
};
const type = async (testID: string, text: string) => {
  const node = await screen.findByTestId(testID);
  await act(async () => fireEvent.changeText(node, text));
};
/** Dates commit on blur, like the native keyboard's Done. */
const typeDate = async (testID: string, text: string) => {
  await type(testID, text);
  await act(async () => fireEvent(screen.getByTestId(testID), 'blur'));
};
const disabled = (testID: string) =>
  screen.getByTestId(testID).props.accessibilityState?.disabled === true;
const reads = (r: Rig, path: string) =>
  r.calls.filter((c) => c.method === 'GET' && c.path === path).length;

const OPERATOR = '71000000-0000-4000-8000-000000000001';
const audit = {
  createdAt: '2026-10-01T12:00:00Z',
  branchId,
  actorUserId: userId,
  postedOn: '2026-10-01',
  reason: 'Motivo anterior',
  evidence: 'Evidência anterior',
  version: 1,
};

describe('Banco de horas', () => {
  const opening = {
    ...audit,
    id: '71000000-0000-4000-8000-000000000002',
    operatorId: OPERATOR,
    kind: 'Opening',
    sourceDate: '2026-10-01',
    signedHours: 12.5,
    signedContribution: 12.5,
    previousId: null,
    cancelled: false,
    externalIdentity: 'SI-1',
  };
  const bank = {
    operatorId: OPERATOR,
    dateFrom: '2026-10-01',
    dateTo: '2026-10-31',
    asOfDate: '2026-10-27',
    completeness: 'Complete',
    openingSourceId: opening.id,
    openingSourceDate: '2026-10-01',
    carryOverHours: 0,
    periodOpeningHours: 12.5,
    attendanceContributionHours: 0,
    paymentHours: 0,
    adjustmentHours: 0,
    closingBalanceHours: 12.5,
    containsInProgress: false,
    entryCount: 1,
    entries: [opening],
    attendanceDays: [],
    missingInput: '',
  };
  const screenOf = async () => {
    const r = await setup((path, method) => {
      if (method !== 'GET') return undefined;
      if (path === '/report/hour-bank') return response(bank);
      if (path === '/people/hour-bank-entry') return response([opening]);
      return path.startsWith('/people/') ? response([]) : undefined;
    });
    await mount(r, 'hour-bank', `/gestao/funcionarios/${OPERATOR}/banco-de-horas`, OPERATOR);
    return r;
  };

  it('a correction with no hours typed is not a correction to zero', async () => {
    const r = await screenOf();
    await press(`hours-entry-revise-${opening.id}`);
    await type('hours-reason', 'Evidência trocada');
    await type('hours-evidence', 'Nova folha de ponto');
    await screen.findByText(/^Falta informar: as horas/);
    expect(disabled('hours-form-submit')).toBe(true);
    expect(screen.queryByTestId('hours-preview')).toBeNull();
    // A zero that was typed is a value, and an opening may have it.
    await type('hours-hours', '0');
    await type('hours-minutes', '0');
    await waitFor(() => expect(screen.queryByTestId('hours-form-missing')).toBeNull());
    expect(screen.getByTestId('hours-preview')).toBeTruthy();
    expect(disabled('hours-form-submit')).toBe(false);
    expect(r.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/people'))).toEqual([]);
  });

  it('a new opening asks for its hours', async () => {
    await screenOf();
    await press('hours-new');
    await press('hours-kind-Opening');
    await type('hours-external', 'SI-2');
    await type('hours-reason', 'Saldo inicial');
    await type('hours-evidence', 'Folha de ponto assinada');
    await screen.findByText(/^Falta informar: as horas/);
    expect(disabled('hours-form-submit')).toBe(true);
  });
});

it('a history read again counts only when every list of it was read', async () => {
  const list = (isError: boolean) => ({ refetch: jest.fn(async () => ({ isError })) });
  const lists = [list(false), list(false)];
  expect(await rereadAll(...lists)()).toBe(true);
  for (const { refetch } of lists) expect(refetch).toHaveBeenCalledTimes(1);
  expect(await rereadAll(list(false), list(true))()).toBe(false);
  expect(await rereadAll(list(true), list(false))()).toBe(false);
});

const lost = (): Response => {
  throw new TypeError('Network request failed');
};

describe('a write whose outcome is unknown is checked against every history of its screen', () => {
  it('Comissão e categorias reads the categories, the rules and the bases again', async () => {
    const r = await setup((path, method) => {
      if (path.startsWith('/people/')) return method === 'GET' ? response([]) : lost();
      return path === `/operator/${OPERATOR}` ? response({ id: OPERATOR, name: 'Ana' }) : undefined;
    });
    await mount(r, 'pay-config', `/gestao/funcionarios/${OPERATOR}/remuneracao`, OPERATOR);
    await press('config-category-new');
    await type('config-category-name', 'Bônus');
    await press('config-category-kind-Addition');
    await type('config-category-reason', 'Nova categoria');
    await type('config-category-evidence', 'Ata');
    await press('config-category-form-submit');
    await screen.findByTestId('config-category-form-command-uncertain');
    const paths = ['/people/pay-category', '/people/commission-rule', '/people/commission-source'];
    const before = paths.map((path) => reads(r, path));
    await press('config-category-form-command-reread');
    await waitFor(() =>
      expect(paths.map((path) => reads(r, path))).toEqual(before.map((n) => n + 1)),
    );
    // Reading again does not resolve it.
    expect(screen.getByTestId('config-category-form-command-uncertain')).toBeTruthy();
  });

  it('Sorteios especiais reads the draws and the allocations again', async () => {
    const r = await setup((path, method) => {
      if (path.startsWith('/people/')) return method === 'GET' ? response([]) : lost();
      return undefined;
    });
    await mount(r, 'special-draws', '/gestao/sorteios-especiais');
    await press('draws-new');
    await type('draws-name', 'Mega da Virada');
    await type('draws-modality', 'Mega-Sena');
    await type('draws-contest', '2955');
    await typeDate('draws-from', '01/12/2026');
    await typeDate('draws-to', '31/12/2026');
    await type('draws-prize', '0');
    await type('draws-reason', 'Novo sorteio');
    await type('draws-evidence', 'Circular');
    await press('draws-form-submit');
    await press('draws-dialog-confirm');
    await screen.findByTestId('draws-form-command-uncertain');
    const paths = ['/people/special-draw', '/people/special-draw-allocation'];
    const before = paths.map((path) => reads(r, path));
    await press('draws-form-command-reread');
    await waitFor(() =>
      expect(paths.map((path) => reads(r, path))).toEqual(before.map((n) => n + 1)),
    );
  });
});

describe('Demonstrativo print and share', () => {
  const html = '<html><body>Demonstrativo</body></html>';
  const print = Print.printAsync as jest.Mock;
  const open = async (body = html) => {
    const r = await setup((path) =>
      path === '/report/employee-statement/print'
        ? new Response(body, {
            status: 200,
            headers: { 'content-type': 'text/html', date: 'Tue, 27 Oct 2026 12:00:00 GMT' },
          })
        : undefined,
    );
    await provide(r, <PrintActions params={{ OperatorId: OPERATOR, Year: 2026, Month: 10 }} />);
  };
  const coded = (code: string) => Object.assign(new Error(code), { code });

  it("opens the print dialog with the server's own document", async () => {
    print.mockResolvedValueOnce(undefined);
    await open();
    await press('statement-print-open');
    await screen.findByText('Diálogo de impressão aberto com o demonstrativo do servidor.');
    expect(print).toHaveBeenCalledWith({ html });
  });

  it('a print dialog closed without printing (iOS) is not an error', async () => {
    print.mockRejectedValueOnce(coded('ERR_PRINT_INCOMPLETE'));
    await open();
    await press('statement-print-open');
    await screen.findByText('Diálogo de impressão fechado sem imprimir.');
    expect(screen.queryByTestId('statement-print-error')).toBeNull();
  });

  it('a failed print, or a document with a script, is said and never opened as printed', async () => {
    print.mockRejectedValueOnce(coded('ERR_PRINTING_JOB_FAILED'));
    await open();
    await press('statement-print-open');
    await screen.findByTestId('statement-print-error');
    expect(screen.queryByTestId('statement-print-done')).toBeNull();
    screen.unmount();
    print.mockClear();
    await open('<html><script>alert(1)</script></html>');
    await press('statement-print-open');
    await screen.findByTestId('statement-print-error');
    expect(print).not.toHaveBeenCalled();
  });

  it('shares the PDF made from that same document', async () => {
    (Print.printToFileAsync as jest.Mock).mockResolvedValueOnce({ uri: 'file:///cache/d.pdf' });
    await open();
    await press('statement-print-share');
    await screen.findByTestId('statement-print-done');
    expect(Print.printToFileAsync).toHaveBeenCalledWith({ html });
    expect(Sharing.shareAsync).toHaveBeenCalledWith('file:///cache/d.pdf', expect.anything());
  });

  it('the PDF does not stay in the app: gone when the screen is left, and when it is entered', async () => {
    (Print.printToFileAsync as jest.Mock).mockResolvedValueOnce({ uri: 'file:///cache/d.pdf' });
    await open();
    const removed = deleteAsync as jest.Mock;
    const gone = ['file:///app/cache/Print', { idempotent: true }];
    await waitFor(() => expect(removed).toHaveBeenCalledWith(...gone));
    removed.mockClear();
    await press('statement-print-share');
    await screen.findByTestId('statement-print-done');
    // The app chosen in the share sheet may still be reading it.
    expect(removed).not.toHaveBeenCalled();
    screen.unmount();
    expect(removed).toHaveBeenCalledWith(...gone);
  });

  it('a device that shares nothing says so, and makes no file', async () => {
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValueOnce(false);
    await open();
    await press('statement-print-share');
    await screen.findByText('Este aparelho não oferece o compartilhamento de arquivos.');
    expect(Print.printToFileAsync).not.toHaveBeenCalled();
    expect(screen.queryByTestId('statement-print-done')).toBeNull();
  });
});

/** A statement of October 2026 with one recorded item. */
const item = {
  ...audit,
  id: '71000000-0000-4000-8000-000000000010',
  operatorId: OPERATOR,
  categoryId: '71000000-0000-4000-8000-000000000011',
  categoryName: 'Bônus',
  kind: 'Addition',
  amount: 25,
  sourceMonth: '2026-10-01',
  sourceDate: '2026-10-15',
  signedContribution: 25,
  deductionPolicy: null,
  previousId: null,
  cancelled: false,
  commissionCalculationId: null,
};
const statement = {
  operatorId: OPERATOR,
  operatorName: 'Ana',
  operatorActive: true,
  isLockedPeriod: false,
  dateFrom: '2026-10-01',
  dateTo: '2026-10-31',
  asOfDate: '2026-10-27',
  contractRevision: 1,
  page: 1,
  pageSize: 50,
  recordedAdditions: 25,
  recordedDeductions: 0,
  recordedPaySignedTotal: 25,
  representsPayment: false,
  automaticPayrollDeduction: false,
  payItemCount: 1,
  payItems: [item],
  limitations: [],
  commission: {
    completeness: 'NotConfigured',
    knownBasis: 0,
    proposedAmount: null,
    missingInputs: [],
    rules: [],
    basis: [],
    basisSourceCount: 0,
    requiresReconciliation: false,
  },
  sessionCount: 0,
  sessions: [],
  custodyHistoryComplete: true,
  unresolvedCustodySessionIds: [],
  unassignedInformationalSourceCount: 0,
  differences: { totalCount: 0, people: [], entries: [] },
  attendance: {
    totalHours: 0,
    totalBalanceHours: 0,
    presentDays: 0,
    absentDays: 0,
    containsInProgress: false,
    days: [],
  },
  hourBank: { entryCount: 0, missingInput: '' },
  specialDraws: {
    sourceFeeTotal: 0,
    allocatedFeeTotal: 0,
    unallocatedFeeTotal: 0,
    unmappedSourceFeeTotal: 0,
    sourceMappingComplete: true,
    unmappedSourceIds: [],
    draws: [],
    fees: [],
    allocations: [],
    history: [],
  },
};

describe('an open editor sends nothing once what it rests on could not be read again', () => {
  const unreadable = () => response({ errorMessages: ['Indisponível.'] }, 500);
  const refocus = async () => {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
  };
  const posts = (r: Rig) =>
    r.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/people/'));
  /** A screen whose named read can be made to fail while its editor is open. */
  const screenOf = async (
    broken: string,
    reads: Readonly<Record<string, unknown>>,
    destination: ReportSurfaceKey,
    path: string,
    id?: string,
  ) => {
    const state = { readable: true };
    const r = await setup((at, method) => {
      if (method === 'POST' && at.startsWith('/people/'))
        return response({ errorMessages: ['Recusado.'] }, 400);
      if (!state.readable && at === broken) return unreadable();
      if (at in reads) return response(reads[at]);
      return at.startsWith('/people/') ? response([]) : undefined;
    });
    await mount(r, destination, path, id);
    return { r, state };
  };
  /** Nothing leaves while the read fails; once it is read again, the same press sends. */
  const blocks = async (
    { r, state }: Awaited<ReturnType<typeof screenOf>>,
    confirm: string,
    again: () => Promise<void> = async () => {},
  ) => {
    state.readable = false;
    await refocus();
    await waitFor(() => {
      const button = screen.queryByTestId(confirm);
      expect(!button || button.props.accessibilityState?.disabled === true).toBe(true);
    });
    const button = screen.queryByTestId(confirm);
    if (button) await act(async () => fireEvent.press(button));
    expect(posts(r)).toHaveLength(0);
    state.readable = true;
    await refocus();
    await again();
    await press(confirm);
    await waitFor(() => expect(posts(r)).toHaveLength(1));
  };

  it('Banco de horas: the report', async () => {
    const at = await screenOf(
      '/report/hour-bank',
      {
        '/report/hour-bank': {
          operatorId: OPERATOR,
          dateFrom: '2026-10-01',
          dateTo: '2026-10-31',
          asOfDate: '2026-10-27',
          completeness: 'Complete',
          periodOpeningHours: 0,
          attendanceContributionHours: 0,
          paymentHours: 0,
          adjustmentHours: 0,
          containsInProgress: false,
          entryCount: 0,
          entries: [],
          attendanceDays: [],
          missingInput: '',
        },
      },
      'hour-bank',
      `/gestao/funcionarios/${OPERATOR}/banco-de-horas`,
      OPERATOR,
    );
    await press('hours-new');
    await press('hours-kind-Adjustment');
    await type('hours-hours', '1');
    await type('hours-reason', 'Ajuste');
    await type('hours-evidence', 'Folha de ponto');
    await press('hours-form-submit');
    await screen.findByTestId('hours-dialog-confirm');
    await blocks(at, 'hours-dialog-confirm');
  });

  it.each(['/people/special-draw', '/people/special-draw-allocation'])(
    'Sorteios especiais: %s',
    async (broken) => {
      const at = await screenOf(broken, {}, 'special-draws', '/gestao/sorteios-especiais');
      await press('draws-new');
      await type('draws-name', 'Mega da Virada');
      await type('draws-modality', 'Mega-Sena');
      await type('draws-contest', '2955');
      await typeDate('draws-from', '01/12/2026');
      await typeDate('draws-to', '31/12/2026');
      await type('draws-prize', '0');
      await type('draws-reason', 'Novo sorteio');
      await type('draws-evidence', 'Circular');
      await press('draws-form-submit');
      await screen.findByTestId('draws-dialog-confirm');
      await blocks(at, 'draws-dialog-confirm');
    },
  );

  it('Comissão e categorias: the history of what is being registered', async () => {
    const at = await screenOf(
      '/people/pay-category',
      { [`/operator/${OPERATOR}`]: { id: OPERATOR, name: 'Ana' } },
      'pay-config',
      `/gestao/funcionarios/${OPERATOR}/remuneracao`,
      OPERATOR,
    );
    await press('config-category-new');
    await type('config-category-name', 'Bônus');
    await press('config-category-kind-Addition');
    await type('config-category-reason', 'Nova categoria');
    await type('config-category-evidence', 'Ata');
    await waitFor(() => expect(disabled('config-category-form-submit')).toBe(false));
    await blocks(at, 'config-category-form-submit');
  });

  it.each(['/report/employee-statement', '/people/pay-item'])(
    'Demonstrativo, a correction: %s',
    async (broken) => {
      const at = await screenOf(
        broken,
        { '/report/employee-statement': statement, '/people/pay-item': [item] },
        'employee-statement',
        `/gestao/funcionarios/${OPERATOR}/demonstrativo`,
        OPERATOR,
      );
      await press(`statement-item-revise-${item.id}`);
      await type('statement-revision-reason', 'Valor corrigido');
      await type('statement-revision-evidence', 'Recibo');
      // A correction to zero is not one: the server refuses it.
      await type('statement-revision-amount', '0');
      await screen.findByText(/^Falta informar: o novo valor/);
      await type('statement-revision-amount', '3000');
      await press('statement-revision-form-submit');
      await screen.findByTestId('statement-dialog-confirm');
      await blocks(at, 'statement-dialog-confirm');
    },
  );
});

describe('an answer that completes after the app learned its new access', () => {
  const bank = {
    operatorId: OPERATOR,
    dateFrom: '2026-10-01',
    dateTo: '2026-10-31',
    asOfDate: '2026-10-27',
    completeness: 'Complete',
    periodOpeningHours: 0,
    attendanceContributionHours: 0,
    paymentHours: 0,
    adjustmentHours: 0,
    containsInProgress: false,
    entryCount: 0,
    entries: [],
    attendanceDays: [],
    missingInput: '',
  };
  /** The hour bank with its read in flight, on a transport that ignores its cancellation. */
  const inFlight = async () => {
    const answer = deferred<Response>();
    const r = rig();
    r.role('Manager');
    r.intercept(async (path, init) => {
      if (path === '/report/hour-bank') return answer.promise;
      return path.startsWith('/people/') && (init.method ?? 'GET') === 'GET'
        ? response([])
        : undefined;
    });
    await r.ready();
    await r.engine.refresh({ selfContext: true });
    await mount(r, 'hour-bank', `/gestao/funcionarios/${OPERATOR}/banco-de-horas`, OPERATOR);
    await waitFor(() => expect(reads(r, '/report/hour-bank')).toBe(1));
    return { r, answer };
  };

  it('is shown while the access is the same', async () => {
    const { answer } = await inFlight();
    await act(async () => answer.resolve(response(bank)));
    await screen.findByTestId('hours-summary');
  });

  it.each(['Member', 'Admin'])('is not shown once the role is %s', async (role) => {
    const { r, answer } = await inFlight();
    r.role(role);
    await act(async () => {
      await r.engine.refresh({ selfContext: true });
    });
    expect(r.engine.getSnapshot().branch?.role).toBe(role);
    // Read again by whoever may still read it; that answer stays pending too.
    await act(async () => answer.resolve(response(bank)));
    if (role === 'Member') {
      await screen.findByText('Seu perfil não tem acesso a este destino.');
      expect(screen.queryByTestId('hours-summary')).toBeNull();
    } else {
      // The new access reads for itself: what is shown came from its own request.
      await waitFor(() => expect(reads(r, '/report/hour-bank')).toBe(2));
    }
  });
});

describe('Demonstrativo: an editor and its confirmation belong to the month they were opened in', () => {
  const category = {
    ...audit,
    id: '71000000-0000-4000-8000-000000000011',
    name: 'Comissão',
    kind: 'Addition',
    enabled: true,
    previousId: null,
  };
  const path = `/gestao/funcionarios/${OPERATOR}/demonstrativo`;
  /** The month's statement with a complete proposal of `amount` still to be registered. */
  const monthly = (
    month: number,
    amount: number,
    calculationId = `calculo-${month}-${amount}`,
  ) => ({
    ...statement,
    dateFrom: `2026-${String(month).padStart(2, '0')}-01`,
    dateTo: `2026-${month}-${month === 10 ? 31 : 30}`,
    asOfDate: `2026-${month}-27`,
    payItemCount: 0,
    payItems: [],
    commission: {
      ...statement.commission,
      completeness: 'Complete',
      knownBasis: 100,
      calculationId,
      proposedAmount: amount,
    },
  });
  type State = {
    /** Answers of the statement read, by month; a pending one keeps that month loading. */
    statements: Record<string, unknown>;
    held: Record<string, Promise<Response>>;
    /** Answers of the People lists, by path; none is an empty one. */
    lists: Record<string, unknown>;
    post: () => Response | Promise<Response>;
  };
  const screenOf = async () => {
    const state: State = {
      statements: { 9: monthly(9, 7), 10: monthly(10, 10) },
      held: {},
      lists: { '/people/pay-category': [category] },
      post: () => response({ id: 'novo' }, 201),
    };
    const r = await setup((at, method, url) => {
      if (method === 'POST' && at.startsWith('/people/')) return state.post();
      if (at === '/report/employee-statement/print') return state.held.print;
      if (at === '/report/employee-statement') {
        const month = url.searchParams.get('Month')!;
        return state.held[month] ?? response(state.statements[month]);
      }
      return at.startsWith('/people/') ? response(state.lists[at] ?? []) : undefined;
    });
    await mount(r, 'employee-statement', path, OPERATOR);
    await at(10);
    return { r, state };
  };
  const at = (month: number) => readdress({ id: OPERATOR, year: '2026', month: String(month) });
  const posts = (r: Rig) =>
    r.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/people/'));
  const fill = async () => {
    await press('statement-commission-register');
    await press('statement-commission-category');
    await press(`statement-commission-category-option-${category.id}`);
    await typeDate('statement-commission-source', '15/10/2026');
    await type('statement-commission-reason', 'Comissão do mês');
    await type('statement-commission-evidence', 'Relatório');
  };
  const refocus = async () => {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
  };

  it('the proposal of the month still on screen is not offered under the one being read', async () => {
    const { r, state } = await screenOf();
    await fill();
    const september = deferred<Response>();
    state.held[9] = september.promise;
    await at(9);
    await screen.findByTestId('statement-updating');
    // October is still on screen; nothing of it is registered, corrected or printed as September.
    expect(screen.queryByTestId('statement-commission-form')).toBeNull();
    expect(screen.queryByTestId('statement-commission-register')).toBeNull();
    expect(screen.queryByTestId('statement-item-new')).toBeNull();
    expect(disabled('statement-print-open')).toBe(true);
    expect(disabled('statement-print-share')).toBe(true);
    await act(async () => september.resolve(response(state.statements[9])));
    await waitFor(() => expect(disabled('statement-print-open')).toBe(false));
    expect(screen.queryByTestId('statement-commission-form')).toBeNull();
    // September's own proposal waits until October's open form is sent or given up.
    expect(screen.getByTestId('statement-elsewhere')).toBeTruthy();
    expect(screen.queryByTestId('statement-commission-register')).toBeNull();
    // Back on October, what was typed is still there.
    await at(10);
    await screen.findByTestId('statement-commission-form');
    expect(screen.getByTestId('statement-commission-reason').props.value).toBe('Comissão do mês');
    await press('statement-commission-form-submit');
    await press('statement-dialog-confirm');
    await waitFor(() => expect(posts(r)).toHaveLength(1));
    expect(posts(r)[0]!.body).toMatchObject({
      sourceMonth: '2026-10-01',
      commissionCalculationId: 'calculo-10-10',
      amount: 10,
    });
    // Once confirmed, its own editor is closed.
    await screen.findByText('Comissão registrada no servidor.');
    expect(screen.queryByTestId('statement-commission-form')).toBeNull();
  });

  it('an open confirmation is not shown, nor sent, over another month', async () => {
    const { r } = await screenOf();
    await fill();
    await press('statement-commission-form-submit');
    await screen.findByTestId('statement-dialog-confirm');
    await at(9);
    await waitFor(() => expect(screen.queryByTestId('statement-dialog-confirm')).toBeNull());
    await at(10);
    await screen.findByTestId('statement-commission-form');
    // It is not open again by itself.
    expect(screen.queryByTestId('statement-dialog-confirm')).toBeNull();
    expect(posts(r)).toHaveLength(0);
  });

  it.each([
    ['another calculation and amount', monthly(10, 12.5), '12,50', 'calculo-10-12.5'],
    ['another calculation of the same amount', monthly(10, 10, 'outro'), '10,00', 'outro'],
    [
      'the same calculation with another amount',
      monthly(10, 12.5, 'calculo-10-10'),
      '12,50',
      'calculo-10-10',
    ],
    ['another cutoff', { ...monthly(10, 10), asOfDate: '2026-10-28' }, '10,00', 'calculo-10-10'],
  ])(
    'a proposal that changes under an open confirmation is not sent: %s is confirmed on its own',
    async (_, changed, amount, calculation) => {
      const { r, state } = await screenOf();
      await fill();
      await press('statement-commission-form-submit');
      await screen.findByText('Comissão R$ 10,00');
      state.statements[10] = changed;
      await refocus();
      await screen.findByTestId('statement-dialog-stale');
      // It still shows what was opened, and sends nothing.
      expect(screen.getByText('Comissão R$ 10,00')).toBeTruthy();
      expect(disabled('statement-dialog-confirm')).toBe(true);
      await act(async () => screen.UNSAFE_getByType(ConfirmDialog).props.onConfirm());
      expect(posts(r)).toHaveLength(0);
      await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Voltar' })));
      await press('statement-commission-form-submit');
      await screen.findByText(`Comissão R$ ${amount}`);
      await press('statement-dialog-confirm');
      await waitFor(() => expect(posts(r)).toHaveLength(1));
      expect(posts(r)[0]!.body).toMatchObject({ commissionCalculationId: calculation });
    },
  );

  it('nothing is sent while another page of the same month is being read', async () => {
    const { r, state } = await screenOf();
    await fill();
    await press('statement-commission-form-submit');
    await screen.findByTestId('statement-dialog-confirm');
    const second = deferred<Response>();
    state.held[10] = second.promise;
    await readdress({ id: OPERATOR, year: '2026', month: '10', page: '2' });
    await waitFor(() => expect(disabled('statement-dialog-confirm')).toBe(true));
    await act(async () => screen.UNSAFE_getByType(ConfirmDialog).props.onConfirm());
    expect(posts(r)).toHaveLength(0);
    await act(async () => second.resolve(response(state.statements[10])));
    await press('statement-dialog-confirm');
    await waitFor(() => expect(posts(r)).toHaveLength(1));
  });

  it('a commission that can no longer be registered is not offered from its open editor', async () => {
    const { state } = await screenOf();
    await fill();
    await waitFor(() => expect(disabled('statement-commission-form-submit')).toBe(false));
    state.statements[10] = {
      ...monthly(10, 10),
      commission: { ...statement.commission, completeness: 'Incomplete' },
    };
    await refocus();
    await screen.findByText(/^Falta informar: .*a proposta completa do servidor/);
    expect(disabled('statement-commission-form-submit')).toBe(true);
  });

  it('a correction names the item’s own source month, whichever month lists it', async () => {
    const { r, state } = await screenOf();
    // Posted in October, of an August source.
    const late = { ...item, sourceMonth: '2026-08-01', sourceDate: '2026-08-20' };
    state.lists['/people/pay-item'] = [late];
    state.statements[10] = { ...monthly(10, 10), payItemCount: 1, payItems: [late] };
    await refocus();
    await press(`statement-item-cancel-${item.id}`);
    await type('statement-revision-reason', 'Lançado em dobro');
    await type('statement-revision-evidence', 'Recibo');
    await press('statement-revision-form-submit');
    await screen.findByText(/mês de origem agosto de 2026/);
    await press('statement-dialog-confirm');
    await waitFor(() => expect(posts(r)).toHaveLength(1));
    await screen.findByText(/Mês de origem: agosto de 2026/);
  });

  it.each(['another month', 'another screen'])(
    'a document that arrives after the person left for %s is not opened',
    async (where) => {
      const { r, state } = await screenOf();
      const print = Print.printAsync as jest.Mock;
      const document = deferred<Response>();
      state.held.print = document.promise;
      await press('statement-print-open');
      await waitFor(() => expect(reads(r, '/report/employee-statement/print')).toBe(1));
      if (where === 'another month') {
        await at(9);
        await waitFor(() => expect(disabled('statement-print-open')).toBe(false));
      } else screen.unmount();
      await act(async () =>
        document.resolve(
          new Response('<html></html>', {
            status: 200,
            headers: { 'content-type': 'text/html', date: 'Tue, 27 Oct 2026 12:00:00 GMT' },
          }),
        ),
      );
      expect(print).not.toHaveBeenCalled();
    },
  );

  it('a form open in another month is opened or given up before another starts', async () => {
    const { r } = await screenOf();
    await press('statement-item-new');
    await type('statement-item-reason', 'Motivo de outubro');
    await settle();
    await at(9);
    await screen.findByTestId('statement-commission');
    // September's forms would take October's place, on the screen and on the device.
    await screen.findByText(/aberto em outubro de 2026/);
    expect(screen.queryByTestId('statement-item-new')).toBeNull();
    expect(screen.queryByTestId('statement-commission-register')).toBeNull();
    await press('statement-elsewhere-open');
    expect(mockRouter.setParams).toHaveBeenCalledWith(
      expect.objectContaining({ year: '2026', month: '10' }),
    );
    await at(10);
    expect((await screen.findByTestId('statement-item-reason')).props.value).toBe(
      'Motivo de outubro',
    );
    expect(screen.queryByTestId('statement-elsewhere')).toBeNull();
    await at(9);
    await press('statement-elsewhere-discard');
    await settle();
    expect(await keptTexts()).toEqual([]);
    await press('statement-item-new');
    expect(screen.getByTestId('statement-item-reason').props.value).toBe('');
    expect(posts(r)).toHaveLength(0);
  });

  it('a late confirmation names its month, and only then another month’s form starts', async () => {
    const { r, state } = await screenOf();
    await fill();
    const answer = deferred<Response>();
    state.post = () => answer.promise;
    await press('statement-commission-form-submit');
    await press('statement-dialog-confirm');
    await waitFor(() => expect(posts(r)).toHaveLength(1));
    await at(9);
    await screen.findByTestId('statement-elsewhere');
    // Refused, October's form would be corrected: nothing takes its place meanwhile.
    expect(screen.queryByTestId('statement-item-new')).toBeNull();
    expect(disabled('statement-elsewhere-discard')).toBe(true);
    await act(async () => answer.resolve(response({ id: 'novo' }, 201)));
    await screen.findByText('Comissão registrada no servidor.');
    await screen.findByText(/Mês de origem: outubro de 2026/);
    await press('statement-item-new');
    await type('statement-item-reason', 'Outro registro');
    // October's own editor is closed: what it held was registered.
    await at(10);
    await screen.findByTestId('statement-commission');
    expect(screen.queryByTestId('statement-commission-form')).toBeNull();
  });

  it('a refusal that arrives under another month keeps its form', async () => {
    const { r, state } = await screenOf();
    await fill();
    const answer = deferred<Response>();
    state.post = () => answer.promise;
    await press('statement-commission-form-submit');
    await press('statement-dialog-confirm');
    await waitFor(() => expect(posts(r)).toHaveLength(1));
    await at(9);
    await screen.findByTestId('statement-elsewhere');
    await act(async () => answer.resolve(response({ errorMessages: ['Recusado.'] }, 400)));
    await settle();
    await at(10);
    await screen.findByText('Recusado.');
    expect(screen.getByTestId('statement-commission-reason').props.value).toBe('Comissão do mês');
  });
});

/* Moments an editor must get through ------------------------------------------------------------ */

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
const refocused = async () => {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
};
const unavailable = () => response({ errorMessages: ['Indisponível.'] }, 500);
const keptTexts = async () => {
  const keys = (await nativeDeviceStore.getAllKeys()).filter((k) => k.startsWith('loto.draft.'));
  return Promise.all(keys.map(async (key) => (await nativeDeviceStore.getItem(key)) ?? ''));
};
const sent = (r: Rig) =>
  r.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/people/'));
const bankOf = (entries: readonly object[] = [], entryCount = entries.length) => ({
  operatorId: OPERATOR,
  dateFrom: '2026-10-01',
  dateTo: '2026-10-31',
  asOfDate: '2026-10-27',
  completeness: 'Complete',
  periodOpeningHours: 0,
  attendanceContributionHours: 0,
  paymentHours: 0,
  adjustmentHours: 0,
  containsInProgress: false,
  entryCount,
  entries,
  attendanceDays: [],
  missingInput: '',
});
const payCategory = {
  ...audit,
  id: '71000000-0000-4000-8000-000000000011',
  name: 'Bônus',
  kind: 'Addition',
  enabled: true,
  previousId: null,
};
const hourEntry = {
  ...audit,
  id: '71000000-0000-4000-8000-000000000020',
  operatorId: OPERATOR,
  kind: 'Adjustment',
  sourceDate: '2026-10-10',
  signedHours: 1,
  signedContribution: 1,
  externalIdentity: '',
  previousId: null,
  cancelled: false,
};
const rule = {
  ...audit,
  id: '71000000-0000-4000-8000-000000000030',
  operatorId: OPERATOR,
  effectiveFrom: '2026-10-01',
  effectiveTo: '2026-12-31',
  ratePercent: 5,
  includeBolaoFee: true,
  includeSpecialFee: false,
  includeExplicitSources: false,
  enabled: true,
  previousId: null,
};
const drawRow = {
  ...audit,
  id: '71000000-0000-4000-8000-000000000040',
  name: 'Mega da Virada',
  modality: 'Mega-Sena',
  contest: '2955',
  periodFrom: '2026-12-01',
  periodTo: '2026-12-31',
  prize: 0,
  enabled: true,
  previousId: null,
};
const allocationRow = {
  ...audit,
  id: '71000000-0000-4000-8000-000000000041',
  drawId: drawRow.id,
  sessionId: '71000000-0000-4000-8000-000000000042',
  sessionFieldEffectId: '71000000-0000-4000-8000-000000000043',
  sourceRevision: 1,
  sourceDate: '2026-10-20',
  sourceValue: 100,
  amount: 40,
  signedContribution: 40,
  previousId: null,
  cancelled: false,
};
/** The four People screens with one record of each kind, as a server that answers what it is told. */
const people = () => {
  const state = {
    lists: {
      '/people/pay-item': [item],
      '/people/pay-category': [payCategory],
      '/people/commission-rule': [rule],
      '/people/hour-bank-entry': [hourEntry],
      '/people/special-draw': [drawRow],
      '/people/special-draw-allocation': [allocationRow],
    } as Record<string, object[]>,
    reports: {
      '/report/employee-statement': statement as object,
      '/report/hour-bank': bankOf([hourEntry]) as object,
    } as Record<string, object>,
    readable: true,
    /** Holds the person's access check, as a slow network does. */
    checked: null as Promise<void> | null,
    post: (): Response | Promise<Response> => response({ id: 'novo', version: 1 }, 201),
  };
  const open = () =>
    setup((at, method) => {
      if (at === '/user/profile' && state.checked)
        return state.checked.then(() => undefined as unknown as Response);
      if (method === 'POST' && at.startsWith('/people/')) return state.post();
      if (at in state.reports) return state.readable ? response(state.reports[at]) : unavailable();
      if (at === '/operator')
        return response({
          operators: [{ id: OPERATOR, name: 'Ana', active: true, accounts: [] }],
        });
      if (at === `/operator/${OPERATOR}`) return response({ id: OPERATOR, name: 'Ana' });
      return at.startsWith('/people/') ? response(state.lists[at] ?? []) : undefined;
    });
  return { state, open };
};
/** Every People editor: where it is, how it opens, what it types and what it rests on. */
const editors = [
  {
    name: 'a new pay item',
    destination: 'employee-statement',
    path: `/gestao/funcionarios/${OPERATOR}/demonstrativo`,
    start: 'statement-item-new',
    form: 'statement-item-form',
    field: 'statement-item-reason',
    other: 'statement-item-evidence',
    kept: 'statement-kept',
    list: null,
    record: null,
    typed: [],
    left: [],
  },
  {
    name: 'a pay item correction',
    destination: 'employee-statement',
    path: `/gestao/funcionarios/${OPERATOR}/demonstrativo`,
    start: `statement-item-revise-${item.id}`,
    form: 'statement-revision-form',
    field: 'statement-revision-reason',
    other: 'statement-revision-evidence',
    kept: 'statement-kept',
    list: '/people/pay-item',
    record: item,
    typed: [['statement-revision-amount', '77,00']],
    left: ['Valor: R$ 77,00'],
  },
  {
    name: 'a new hour movement',
    destination: 'hour-bank',
    path: `/gestao/funcionarios/${OPERATOR}/banco-de-horas`,
    start: 'hours-new',
    form: 'hours-form',
    field: 'hours-reason',
    other: 'hours-evidence',
    kept: 'hours-kept',
    list: null,
    record: null,
    typed: [],
    left: [],
  },
  {
    name: 'an hour movement correction',
    destination: 'hour-bank',
    path: `/gestao/funcionarios/${OPERATOR}/banco-de-horas`,
    start: `hours-entry-revise-${hourEntry.id}`,
    form: 'hours-form',
    field: 'hours-reason',
    other: 'hours-evidence',
    kept: 'hours-kept',
    list: '/people/hour-bank-entry',
    record: hourEntry,
    typed: [
      ['hours-hours', '2'],
      ['hours-minutes', '30'],
    ],
    left: ['Horas: 2h30'],
  },
  {
    name: 'a new category',
    destination: 'pay-config',
    path: `/gestao/funcionarios/${OPERATOR}/remuneracao`,
    start: 'config-category-new',
    form: 'config-category-form',
    field: 'config-category-reason',
    other: 'config-category-evidence',
    kept: 'config-kept',
    list: null,
    record: null,
    typed: [],
    left: [],
  },
  {
    name: 'a commission rule revision',
    destination: 'pay-config',
    path: `/gestao/funcionarios/${OPERATOR}/remuneracao`,
    start: `config-rule-revise-${rule.id}`,
    form: 'config-rule-form',
    field: 'config-rule-reason',
    other: 'config-rule-evidence',
    kept: 'config-kept',
    list: '/people/commission-rule',
    record: rule,
    typed: [['config-rule-rate', '7,5']],
    left: ['Taxa: 7,5%', 'Vigência: 01/10/2026 a 31/12/2026'],
  },
  {
    name: 'a special draw revision',
    destination: 'special-draws',
    path: '/gestao/sorteios-especiais',
    start: `draws-revise-${drawRow.id}`,
    form: 'draws-form',
    field: 'draws-reason',
    other: 'draws-evidence',
    kept: 'draws-kept',
    list: '/people/special-draw',
    record: drawRow,
    typed: [['draws-name', 'Quina de São João']],
    left: ['Nome: Quina de São João', 'Concurso: 2955'],
  },
  {
    name: 'a draw distribution correction',
    destination: 'special-draws',
    path: '/gestao/sorteios-especiais',
    start: `draws-allocation-revise-${allocationRow.id}`,
    form: 'draws-allocation-form',
    field: 'draws-allocation-reason',
    other: 'draws-allocation-evidence',
    kept: 'draws-kept',
    list: '/people/special-draw-allocation',
    record: allocationRow,
    typed: [['draws-allocation-amount', '12,00']],
    left: ['Valor: R$ 12,00'],
  },
] as const;
type Case = (typeof editors)[number];
const openEditor = async (r: Rig, editor: Case) => {
  await mount(r, editor.destination, editor.path, OPERATOR);
  await press(editor.start);
};
const revisions = editors.filter((e) => e.record !== null);

describe('what is typed in a People editor stays on the device until it is registered or given up', () => {
  it.each(editors)('$name: restored only when asked, and never sent', async (editor) => {
    const { open } = people();
    const r = await open();
    await openEditor(r, editor);
    await type(editor.field, 'Motivo digitado');
    await settle();
    // Never a version, a calculation or a proposal.
    expect((await keptTexts()).join()).not.toMatch(/ersion|calculation|proposed/i);
    screen.unmount();
    await mount(r, editor.destination, editor.path, OPERATOR);
    await screen.findByTestId(editor.kept);
    expect(screen.queryByTestId(editor.form)).toBeNull();
    await press(`${editor.kept}-restore`);
    expect((await screen.findByTestId(editor.field)).props.value).toBe('Motivo digitado');
    expect(screen.getByTestId(editor.form)).toBeTruthy();
    expect(screen.queryByTestId(editor.kept)).toBeNull();
    await settle();
    expect(await keptTexts()).toHaveLength(1);
    expect(sent(r)).toHaveLength(0);
  });

  it.each(editors)('$name: cancelled, it is not offered again', async (editor) => {
    const { open } = people();
    const r = await open();
    await openEditor(r, editor);
    await type(editor.field, 'Motivo digitado');
    await settle();
    await press(`${editor.form}-cancel`);
    await settle();
    expect(await keptTexts()).toEqual([]);
    screen.unmount();
    await mount(r, editor.destination, editor.path, OPERATOR);
    await settle();
    expect(screen.queryByTestId(editor.kept)).toBeNull();
  });

  it.each(editors)('$name: discarded from the offer, it is gone', async (editor) => {
    const { open } = people();
    const r = await open();
    await openEditor(r, editor);
    await type(editor.field, 'Motivo digitado');
    await settle();
    screen.unmount();
    await mount(r, editor.destination, editor.path, OPERATOR);
    await press(`${editor.kept}-discard`);
    await settle();
    expect(await keptTexts()).toEqual([]);
    expect(screen.queryByTestId(editor.kept)).toBeNull();
  });

  it.each(editors)('$name: no other form starts over it before it is decided', async (editor) => {
    const { open } = people();
    const r = await open();
    await openEditor(r, editor);
    await type(editor.field, 'Motivo digitado');
    await settle();
    screen.unmount();
    await mount(r, editor.destination, editor.path, OPERATOR);
    await screen.findByTestId(editor.kept);
    for (const other of editors.filter((e) => e.destination === editor.destination))
      expect(screen.queryByTestId(other.start)).toBeNull();
    await press(`${editor.kept}-discard`);
    await screen.findByTestId(editor.start);
  });

  it.each(editors)(
    '$name: nothing starts over it while the access is still checked',
    async (editor) => {
      const { state, open } = people();
      const r = await open();
      const at = await visit(r, editor.destination, editor.path, OPERATOR);
      await press(editor.start);
      await type(editor.field, 'Motivo digitado');
      await settle();
      await at.leave();
      const checked = deferred<void>();
      state.checked = checked.promise;
      await at.back();
      await settle();
      for (const other of editors.filter((e) => e.destination === editor.destination))
        expect(screen.queryByTestId(other.start)).toBeNull();
      await act(async () => checked.resolve());
      await press(`${editor.kept}-restore`);
      expect((await screen.findByTestId(editor.field)).props.value).toBe('Motivo digitado');
    },
  );

  it.each(editors)(
    '$name: a return while it is still being kept finds the latest',
    async (editor) => {
      const { open } = people();
      const r = await open();
      const at = await visit(r, editor.destination, editor.path, OPERATOR);
      await press(editor.start);
      await type(editor.field, 'Motivo digitado');
      await settle();
      const mock = nativeDeviceStore.setItem as jest.Mock;
      const original = mock.getMockImplementation()!;
      const slow = deferred<void>();
      mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (key.startsWith('loto.draft.')) await slow.promise;
        return original(key, ...rest);
      });
      try {
        await type(editor.field, 'Motivo corrigido');
        await at.leave();
        await at.back();
        await settle();
        expect(screen.queryByTestId(editor.kept)).toBeNull();
        await act(async () => slow.resolve());
        await press(`${editor.kept}-restore`);
        expect((await screen.findByTestId(editor.field)).props.value).toBe('Motivo corrigido');
      } finally {
        mock.mockImplementation(original);
      }
    },
  );

  it('a registered item leaves nothing on the device', async () => {
    const { open } = people();
    const r = await open();
    await mount(r, 'hour-bank', editors[2].path, OPERATOR);
    await press('hours-new');
    await press('hours-kind-Adjustment');
    await type('hours-hours', '1');
    await type('hours-reason', 'Ajuste');
    await type('hours-evidence', 'Folha de ponto');
    await settle();
    expect(await keptTexts()).toHaveLength(1);
    await press('hours-form-submit');
    await press('hours-dialog-confirm');
    await screen.findByTestId('hours-receipt');
    await settle();
    expect(await keptTexts()).toEqual([]);
    expect(sent(r)).toHaveLength(1);
  });

  it('what an earlier visit left unknown is verified first, and then not offered again', async () => {
    const { state, open } = people();
    state.post = () => {
      throw new TypeError('Network request failed');
    };
    const r = await open();
    await mount(r, 'hour-bank', editors[2].path, OPERATOR);
    await press('hours-new');
    await press('hours-kind-Adjustment');
    await type('hours-hours', '1');
    await type('hours-reason', 'Ajuste');
    await type('hours-evidence', 'Folha de ponto');
    await press('hours-form-submit');
    await press('hours-dialog-confirm');
    await screen.findByTestId('hours-form-command-uncertain');
    await settle();
    screen.unmount();
    await mount(r, 'hour-bank', editors[2].path, OPERATOR);
    await screen.findByTestId('hours-pending-uncertain');
    await settle();
    // Restoring it now would be the same registration again.
    expect(screen.queryByTestId('hours-kept')).toBeNull();
    state.post = () => response({ id: 'novo', version: 1 }, 201);
    await press('hours-pending-retry');
    await screen.findByText('A operação pendente foi confirmada no servidor.');
    await settle();
    expect(screen.queryByTestId('hours-kept')).toBeNull();
    expect(await keptTexts()).toEqual([]);
    const keys = sent(r).map((c) => c.headers['idempotency-key']);
    expect(keys[0]).toBe(keys[1]);
  });

  it('what is verified and confirmed after the screen was left is not offered again', async () => {
    const { state, open } = people();
    state.post = () => {
      throw new TypeError('Network request failed');
    };
    const r = await open();
    const at = await visit(r, 'hour-bank', editors[2].path, OPERATOR);
    await press('hours-new');
    await press('hours-kind-Adjustment');
    await type('hours-hours', '1');
    await type('hours-reason', 'Ajuste');
    await type('hours-evidence', 'Folha de ponto');
    await press('hours-form-submit');
    await press('hours-dialog-confirm');
    await screen.findByTestId('hours-form-command-uncertain');
    await settle();
    await at.leave();
    await at.back();
    await screen.findByTestId('hours-pending-uncertain');
    await settle();
    const answer = deferred<Response>();
    state.post = () => answer.promise;
    await press('hours-pending-retry');
    await waitFor(() => expect(sent(r)).toHaveLength(2));
    await at.leave();
    await act(async () => answer.resolve(response({ id: 'novo', version: 1 }, 201)));
    await settle();
    expect(await keptTexts()).toEqual([]);
    await at.back();
    await screen.findByTestId('hours-new');
    expect(screen.queryByTestId('hours-kept')).toBeNull();
    expect(screen.queryByTestId('hours-pending-uncertain')).toBeNull();
  });

  it('the statement of another month says where its text is, and opens it', async () => {
    const { open } = people();
    const r = await open();
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await readdress({ id: OPERATOR, year: '2026', month: '10' });
    await press('statement-item-new');
    await type('statement-item-reason', 'Motivo de outubro');
    await settle();
    screen.unmount();
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await readdress({ id: OPERATOR, year: '2026', month: '9' });
    await screen.findByText(/Do demonstrativo de outubro de 2026/);
    expect(screen.queryByTestId('statement-kept-restore')).toBeNull();
    await press('statement-kept-open');
    expect(mockRouter.setParams).toHaveBeenCalledWith(
      expect.objectContaining({ year: '2026', month: '10', asOf: undefined }),
    );
    await readdress({ id: OPERATOR, year: '2026', month: '10' });
    await press('statement-kept-restore');
    expect((await screen.findByTestId('statement-item-reason')).props.value).toBe(
      'Motivo de outubro',
    );
  });

  it.each(revisions)(
    '$name: a text whose record is gone is shown, not applied to another one',
    async (editor) => {
      const { state, open } = people();
      const r = await open();
      await openEditor(r, editor);
      await type(editor.field, 'Motivo digitado');
      await type(editor.other, 'Documento digitado');
      for (const [field, value] of editor.typed) await type(field, value);
      await settle();
      screen.unmount();
      state.lists[editor.list!] = [];
      await mount(r, editor.destination, editor.path, OPERATOR);
      await press(`${editor.kept}-restore`);
      await screen.findByText('Motivo: Motivo digitado');
      await screen.findByText('Evidência: Documento digitado');
      for (const line of editor.left) await screen.findByText(line);
      expect(screen.queryByTestId(editor.form)).toBeNull();
      await settle();
      expect(await keptTexts()).toHaveLength(1);
      // No other form starts over it either, until it is given up.
      for (const other of editors.filter((e) => e.destination === editor.destination))
        expect(screen.queryByTestId(other.start)).toBeNull();
      await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
      await settle();
      expect(await keptTexts()).toEqual([]);
    },
  );
});

/** The fields of a form that still take a change. */
const openFields = (form: string) =>
  within(screen.getByTestId(form))
    .queryAllByTestId(/./)
    .filter(
      ({ props }) =>
        props.editable === true ||
        (['radio', 'checkbox', 'switch', 'combobox'].includes(props.accessibilityRole as string) &&
          props.accessibilityState?.disabled !== true),
    )
    .map(({ props }) => props.testID as string);

const typeEvidence = async (prefix: string) => {
  await type(`${prefix}-reason`, 'Motivo');
  await type(`${prefix}-evidence`, 'Documento');
};
/** One write of each People editor, as it is filled in and confirmed. */
const writing = [
  {
    name: 'a pay item correction',
    editor: editors[1],
    fill: async () => {
      await type('statement-revision-amount', '30,00');
      await typeEvidence('statement-revision');
    },
    dialog: 'statement-dialog',
  },
  {
    name: 'a new hour movement',
    editor: editors[2],
    fill: async () => {
      await press('hours-kind-Adjustment');
      await type('hours-hours', '1');
      await typeEvidence('hours');
    },
    dialog: 'hours-dialog',
  },
  {
    name: 'a new category',
    editor: editors[4],
    fill: async () => {
      await type('config-category-name', 'Vale');
      await press('config-category-kind-Addition');
      await typeEvidence('config-category');
    },
    dialog: null,
  },
  {
    name: 'a commission rule revision',
    editor: editors[5],
    fill: () => typeEvidence('config-rule'),
    dialog: null,
  },
  {
    name: 'a special draw revision',
    editor: editors[6],
    fill: () => typeEvidence('draws'),
    dialog: 'draws-dialog',
  },
  {
    name: 'a draw distribution correction',
    editor: editors[7],
    fill: async () => {
      await type('draws-allocation-amount', '12,00');
      await typeEvidence('draws-allocation');
    },
    dialog: 'draws-dialog',
  },
];

describe('a People editor whose write is unknown takes no other text', () => {
  // What is typed there would be dropped with the form once the write is confirmed.
  it.each(writing)('$name', async ({ editor, fill, dialog }) => {
    const { state, open } = people();
    state.post = () => {
      throw new TypeError('Network request failed');
    };
    const r = await open();
    await openEditor(r, editor);
    await fill();
    expect(openFields(editor.form).length).toBeGreaterThan(2);
    await press(`${editor.form}-submit`);
    if (dialog) await press(`${dialog}-confirm`);
    await screen.findByTestId(`${editor.form}-command-uncertain`);
    expect(openFields(editor.form)).toEqual([]);
  });

  it('nor the commission of the month, nor a new item', async () => {
    const { state, open } = people();
    state.reports['/report/employee-statement'] = {
      ...statement,
      commission: {
        ...statement.commission,
        completeness: 'Complete',
        knownBasis: 100,
        calculationId: 'calculo',
        proposedAmount: 10,
      },
    };
    state.post = () => {
      throw new TypeError('Network request failed');
    };
    const r = await open();
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await press('statement-commission-register');
    await press('statement-commission-category');
    await press(`statement-commission-category-option-${payCategory.id}`);
    await typeDate('statement-commission-source', '15/10/2026');
    await typeEvidence('statement-commission');
    await press('statement-commission-form-submit');
    await press('statement-dialog-confirm');
    await screen.findByTestId('statement-commission-form-command-uncertain');
    expect(openFields('statement-commission-form')).toEqual([]);
    screen.unmount();
    for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await press('statement-item-new');
    await press('statement-item-category');
    await press(`statement-item-category-option-${payCategory.id}`);
    await type('statement-item-amount', '10,00');
    await typeDate('statement-item-source', '15/10/2026');
    await typeEvidence('statement-item');
    await press('statement-item-form-submit');
    await press('statement-dialog-confirm');
    await screen.findByTestId('statement-item-form-command-uncertain');
    expect(openFields('statement-item-form')).toEqual([]);
  });
});

describe('a People write still on the way when its screen is left and opened again', () => {
  /** Sent with its answer held, its screen left, and opened again before the answer. */
  const returned = async ({ editor, fill, dialog }: (typeof writing)[number]) => {
    const answer = deferred<Response>();
    const { state, open } = people();
    state.post = () => answer.promise;
    const r = await open();
    const at = await visit(r, editor.destination, editor.path, OPERATOR);
    await press(editor.start);
    await fill();
    await press(`${editor.form}-submit`);
    if (dialog) await press(`${dialog}-confirm`);
    await waitFor(() => expect(sent(r)).toHaveLength(1));
    await settle();
    await at.leave();
    await at.back();
    await screen.findByText('A operação ainda está sendo enviada.');
    expect(screen.queryByText('Verificar e tentar novamente')).toBeNull();
    expect(screen.queryByTestId(editor.kept)).toBeNull();
    return { r, answer };
  };

  it.each(writing)('$name: its confirmation is said, and it is not offered again', async (w) => {
    const { r, answer } = await returned(w);
    await act(async () => answer.resolve(response({ id: 'novo', version: 2 }, 201)));
    await screen.findByText('A operação pendente foi confirmada no servidor.');
    await settle();
    expect(screen.queryByTestId(w.editor.kept)).toBeNull();
    expect(await keptTexts()).toEqual([]);
    expect(sent(r)).toHaveLength(1);
  });

  it.each(writing)('$name: its refusal is said, and what was typed is offered', async (w) => {
    const { r, answer } = await returned(w);
    await act(async () => answer.resolve(response({ errorMessages: ['Recusado agora.'] }, 400)));
    await screen.findByText('Recusado agora.');
    await press(`${w.editor.kept}-restore`);
    await screen.findByTestId(w.editor.form);
    // The refusal was about the earlier attempt: the restored form starts without it.
    expect(screen.queryByText('Recusado agora.')).toBeNull();
    expect(sent(r)).toHaveLength(1);
  });

  it.each(writing)('$name: a lost answer is verified, not offered again', async (w) => {
    const { answer } = await returned(w);
    await act(async () => answer.reject(new TypeError('Network request failed')));
    await screen.findByText('Verificar e tentar novamente');
    await settle();
    expect(screen.queryByTestId(w.editor.kept)).toBeNull();
  });

  describe('a new category, with any one step of the device stopped after the answer', () => {
    /** Device steps after the answer (measured): any kind (held), reads that find a copy (unreadable). */
    const STEPS = {
      refused: { hold: 3, slow: 3, corrupt: 2 },
      registered: { hold: 5, slow: 5, corrupt: 1 },
    } as const;
    const w = writing.find((each) => each.name === 'a new category')!;
    const pause = (ms: number) =>
      act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    /** The categories kept on the device: their names, and whether each is marked as sent. */
    const texts = async () =>
      (await keptTexts()).map((raw) => {
        const { input, sent } = JSON.parse(raw).value;
        return { name: input.input.name as string, sent: sent !== undefined };
      });
    const cases = (['refused', 'registered'] as const).flatMap((outcome) =>
      (['hold', 'slow', 'corrupt'] as Stop[]).flatMap((how) =>
        upTo(STEPS[outcome][how]).map((nth) => [outcome, how, nth] as const),
      ),
    );
    it.each(cases)(
      '%s, %s step %d: the sent text is not lost nor started over, and the device keeps what is typed next',
      async (outcome, how, nth) => {
        const { r, answer } = await returned(w);
        const device = deviceSteps();
        try {
          device.stop(nth, how);
          await act(async () =>
            answer.resolve(
              outcome === 'refused'
                ? response({ errorMessages: ['Recusado agora.'] }, 400)
                : response({ id: 'novo', version: 2 }, 201),
            ),
          );
          await pause(300);
          device.go();
          await pause(300);
        } finally {
          device.done();
        }
        // The stopped step came while the device was stopped: the case applied its fault.
        expect(device.applied).toBe(true);
        await settle();
        // What could not be read or validated is read again by the person.
        if (screen.queryByTestId(`${w.editor.kept}-reread`)) {
          await press(`${w.editor.kept}-reread`);
          await settle();
        }
        const left = await texts();
        if (outcome === 'refused' || left.length > 0) {
          // The sent text is still there: refused, it is not lost; registered, it is never offered as
          // unsent. Nothing starts over it until the person decides.
          expect(left.map((text) => text.name)).toEqual(['Vale']);
          if (outcome === 'registered') expect(left[0]!.sent).toBe(true);
          expect(screen.queryByTestId(w.editor.start)).toBeNull();
          expect(screen.queryByTestId(w.editor.form)).toBeNull();
          await press(
            screen.queryByTestId(`${w.editor.kept}-sent-discard`)
              ? `${w.editor.kept}-sent-discard`
              : `${w.editor.kept}-discard`,
          );
          await settle();
          expect(await texts()).toEqual([]);
        }
        // A new category: what is typed is what the device keeps.
        await press(w.editor.start);
        await type('config-category-name', 'Outra');
        await pause(300);
        expect(await texts()).toEqual([{ name: 'Outra', sent: false }]);
        expect(sent(r)).toHaveLength(1);
      },
    );
  });
});

describe('an open People editor whose reads or record change under it', () => {
  it.each(editors.filter((e) => ['employee-statement', 'hour-bank'].includes(e.destination)))(
    '$name: stays in view, with what was typed, when the report cannot be read again',
    async (editor) => {
      const { state, open } = people();
      const r = await open();
      await openEditor(r, editor);
      await type(editor.field, 'Digitando agora');
      const before = screen.getByTestId(editor.field);
      state.readable = false;
      await refocused();
      await screen.findByText(/^Não foi possível carregar o/);
      // The same field: it keeps the keyboard.
      expect(screen.getByTestId(editor.field)).toBe(before);
      expect(before.props.value).toBe('Digitando agora');
      expect(disabled(`${editor.form}-submit`)).toBe(true);
      state.readable = true;
      await refocused();
      await waitFor(() => expect(screen.queryByText(/^Não foi possível carregar o/)).toBeNull());
      expect(screen.getByTestId(editor.field)).toBe(before);
    },
  );

  it('an unknown outcome stays in view when its reread fails', async () => {
    const { state, open } = people();
    state.post = () => {
      throw new TypeError('Network request failed');
    };
    const r = await open();
    await mount(r, 'hour-bank', editors[2].path, OPERATOR);
    await press('hours-new');
    await press('hours-kind-Adjustment');
    await type('hours-hours', '1');
    await type('hours-reason', 'Ajuste');
    await type('hours-evidence', 'Folha de ponto');
    await press('hours-form-submit');
    await press('hours-dialog-confirm');
    await screen.findByTestId('hours-form-command-uncertain');
    state.readable = false;
    await press('hours-form-command-reread');
    await screen.findByTestId('hours-error');
    expect(screen.getByTestId('hours-form-command-uncertain')).toBeTruthy();
    expect(screen.getByTestId('hours-form-command-retry')).toBeTruthy();
    expect(sent(r)).toHaveLength(1);
  });

  it.each(revisions)(
    '$name: a record revised meanwhile is said, blocks the send, and can be adopted',
    async (editor) => {
      const { state, open } = people();
      const r = await open();
      await openEditor(r, editor);
      await type(editor.field, 'Motivo digitado');
      await type(editor.other, 'Documento digitado');
      const next = {
        ...editor.record!,
        id: '71000000-0000-4000-8000-000000000099',
        version: 2,
        reason: 'Revisado por outra pessoa',
        previousId: editor.record!.id,
      };
      state.lists[editor.list!] = [editor.record!, next];
      await refocused();
      await screen.findByTestId(`${editor.form}-moved`);
      await screen.findByText(/^Versão atual: /);
      expect(disabled(`${editor.form}-submit`)).toBe(true);
      await press(`${editor.form}-adopt`);
      await waitFor(() => expect(screen.queryByTestId(`${editor.form}-moved`)).toBeNull());
      expect(screen.getByTestId(editor.field).props.value).toBe('Motivo digitado');
      expect(sent(r)).toHaveLength(0);
    },
  );

  it('an adopted correction is sent on the version it was adopted from', async () => {
    const { state, open } = people();
    const r = await open();
    await mount(r, 'employee-statement', editors[1].path, OPERATOR);
    await press(`statement-item-revise-${item.id}`);
    await type('statement-revision-amount', '3000');
    await type('statement-revision-reason', 'Valor');
    await type('statement-revision-evidence', 'Recibo');
    await press('statement-revision-form-submit');
    await screen.findByTestId('statement-dialog-confirm');
    const next = {
      ...item,
      id: '71000000-0000-4000-8000-000000000099',
      version: 8,
      previousId: item.id,
    };
    state.lists['/people/pay-item'] = [item, next];
    await refocused();
    // The open confirmation ends: it is asked for again over the version it will be sent on.
    await waitFor(() => expect(screen.queryByTestId('statement-dialog-confirm')).toBeNull());
    await press('statement-revision-form-adopt');
    await press('statement-revision-form-submit');
    await press('statement-dialog-confirm');
    await waitFor(() => expect(sent(r)).toHaveLength(1));
    expect(sent(r)[0]!.path).toBe(`/people/pay-item/${next.id}/revision`);
    expect(sent(r)[0]!.headers['if-match']).toBe('"8"');
  });

  it('a category revised under an open item is asked for again', async () => {
    const { state, open } = people();
    const r = await open();
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await readdress({ id: OPERATOR, year: '2026', month: '10' });
    await press('statement-item-new');
    await press('statement-item-category');
    await press(`statement-item-category-option-${payCategory.id}`);
    await type('statement-item-amount', '1000');
    await typeDate('statement-item-source', '15/10/2026');
    await type('statement-item-reason', 'Motivo');
    await type('statement-item-evidence', 'Recibo');
    await press('statement-item-form-submit');
    await screen.findByTestId('statement-dialog-confirm');
    state.lists['/people/pay-category'] = [
      payCategory,
      {
        ...payCategory,
        id: '71000000-0000-4000-8000-000000000099',
        previousId: payCategory.id,
        enabled: false,
      },
    ];
    await refocused();
    await waitFor(() => expect(disabled('statement-dialog-confirm')).toBe(true));
    await act(async () => fireEvent.press(screen.getByTestId('statement-dialog-confirm')));
    expect(sent(r)).toHaveLength(0);
    await screen.findByText(/^Falta informar: a categoria/);
  });

  it('a text typed in this visit stays when an earlier visit’s write is confirmed', async () => {
    const { state, open } = people();
    state.post = () => {
      throw new TypeError('Network request failed');
    };
    const r = await open();
    await mount(r, 'employee-statement', editors[1].path, OPERATOR);
    await press(`statement-item-cancel-${item.id}`);
    await type('statement-revision-reason', 'Lançado em dobro');
    await type('statement-revision-evidence', 'Recibo');
    await press('statement-revision-form-submit');
    await press('statement-dialog-confirm');
    await screen.findByTestId('statement-revision-form-command-uncertain');
    await settle();
    screen.unmount();
    // Its text is not on this device any more: only the write itself waits to be verified.
    for (const key of await nativeDeviceStore.getAllKeys())
      if (key.startsWith('loto.draft.')) await nativeDeviceStore.removeItem(key);
    await mount(r, 'employee-statement', editors[1].path, OPERATOR);
    await screen.findByTestId('statement-pending-uncertain');
    const answer = deferred<Response>();
    state.post = () => answer.promise;
    await press('statement-pending-retry');
    await press('statement-item-new');
    // The fields wait for the verification; what they take after it is this visit's own.
    await act(async () => answer.resolve(response({ id: 'novo', version: 2 }, 201)));
    await screen.findByText('A operação pendente foi confirmada no servidor.');
    await type('statement-item-reason', 'Motivo novo');
    await settle();
    expect(screen.getByTestId('statement-item-reason').props.value).toBe('Motivo novo');
    expect((await keptTexts()).join()).toContain('Motivo novo');
  });
});

describe('People screens say what is there, page by page and row by row', () => {
  const OTHER = '71000000-0000-4000-8000-000000000077';

  it('a later page of the statement does not say that the month has no items', async () => {
    const { state, open } = people();
    state.reports['/report/employee-statement'] = {
      ...statement,
      page: 2,
      payItemCount: 3,
      payItems: [],
      sessionCount: 60,
    };
    const r = await open();
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await readdress({ id: OPERATOR, page: '2' });
    await screen.findByText('Nenhum item nesta página.');
    expect(screen.queryByText('Nenhum item registrado neste mês.')).toBeNull();
  });

  it('a page past the end of the hour bank says so and offers the way back', async () => {
    const { state, open } = people();
    state.reports['/report/hour-bank'] = bankOf([], 12);
    const r = await open();
    await mount(r, 'hour-bank', editors[2].path, OPERATOR);
    await readdress({ id: OPERATOR, page: '5' });
    await screen.findByTestId('hours-pager-first');
    await screen.findByText('Nenhuma movimentação nesta página.');
    expect(screen.queryByText('Nenhuma movimentação até este corte.')).toBeNull();
  });

  it('two effects of one source are two lines', async () => {
    const problems = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const entry = (sourceKind: string, sourceSignedAmount: number) => ({
      sourceKind,
      sourceId: '72000000-0000-4000-8000-000000000001',
      sessionId: '72000000-0000-4000-8000-000000000002',
      sourceDate: '2026-10-10',
      postedOn: '2026-10-12',
      sourceSignedAmount,
      operatorId: OPERATOR,
    });
    const { state, open } = people();
    state.reports['/report/employee-statement'] = {
      ...statement,
      differences: {
        totalCount: 2,
        people: [],
        entries: [
          entry('OpeningDiscrepancyAdjustment', -5),
          entry('OpeningDiscrepancyAdjustmentOffset', 5),
        ],
      },
    };
    const r = await open();
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await act(async () => fireEvent.press(await screen.findByText('Diferenças de caixa')));
    await screen.findByText(/−R\$/);
    const repeated = problems.mock.calls.filter((c) => String(c[0]).includes('same key'));
    problems.mockRestore();
    expect(repeated).toEqual([]);
  });

  it('a return to a row inside a disclosure finds it open', async () => {
    const session = '72000000-0000-4000-8000-000000000003';
    const { state, open } = people();
    state.reports['/report/employee-statement'] = {
      ...statement,
      sessionCount: 1,
      sessions: [
        {
          sessionId: session,
          sourceDate: '2026-10-10',
          status: 'Approved',
          recorderOperatorId: OPERATOR,
          submitterOperatorId: OPERATOR,
          historyComplete: true,
        },
      ],
    };
    const r = await open();
    await mount(r, 'employee-statement', editors[0].path, OPERATOR);
    await screen.findByTestId('statement-sessions');
    expect(screen.queryByTestId(`statement-session-${session}`)).toBeNull();
    screen.unmount();
    mockPath = editors[0].path;
    mockParams = { id: OPERATOR, focus: `session-${session}` };
    await provide(
      r,
      <ShellProvider>
        <ReportSurface destination="employee-statement" />
      </ShellProvider>,
    );
    await screen.findByTestId(`statement-session-${session}`);
  });

  it('a text of another person’s commission says whose it is, and opens it', async () => {
    const { open } = people();
    const r = await open();
    await openEditor(r, editors[5]);
    await type('config-rule-reason', 'Motivo da regra');
    await settle();
    screen.unmount();
    await mount(r, 'pay-config', `/gestao/funcionarios/${OTHER}/remuneracao`, OTHER);
    await screen.findByText(/De uma regra ou base da comissão de Ana/);
    expect(screen.queryByTestId('config-kept-restore')).toBeNull();
    expect(screen.queryByTestId('config-category-new')).toBeNull();
    expect(screen.queryByTestId('config-rule-new')).toBeNull();
    await press('config-kept-open');
    await waitFor(() =>
      expect(JSON.stringify(mockRouter.push.mock.calls)).toMatch(
        new RegExp(`(?=.*remuneracao)(?=.*${OPERATOR})`),
      ),
    );
    screen.unmount();
    await mount(r, 'pay-config', editors[5].path, OPERATOR);
    await press('config-kept-restore');
    expect((await screen.findByTestId('config-rule-reason')).props.value).toBe('Motivo da regra');
    screen.unmount();
    await mount(r, 'pay-config', `/gestao/funcionarios/${OTHER}/remuneracao`, OTHER);
    await press('config-kept-discard');
    await settle();
    expect(await keptTexts()).toEqual([]);
    await screen.findByTestId('config-rule-new');
  });

  it('a category’s text belongs to the branch: any person’s screen takes it back', async () => {
    const { open } = people();
    const r = await open();
    await openEditor(r, editors[4]);
    await type('config-category-name', 'Vale');
    await settle();
    screen.unmount();
    await mount(r, 'pay-config', `/gestao/funcionarios/${OTHER}/remuneracao`, OTHER);
    await press('config-kept-restore');
    expect((await screen.findByTestId('config-category-name')).props.value).toBe('Vale');
  });

  it('a category left unknown on one person’s screen is found on another’s', async () => {
    const { state, open } = people();
    state.post = () => {
      throw new TypeError('Network request failed');
    };
    const r = await open();
    await mount(r, 'pay-config', editors[4].path, OPERATOR);
    await press('config-category-new');
    await type('config-category-name', 'Vale');
    await press('config-category-kind-Addition');
    await type('config-category-reason', 'Nova');
    await type('config-category-evidence', 'Ata');
    await press('config-category-form-submit');
    await screen.findByTestId('config-category-form-command-uncertain');
    screen.unmount();
    await mount(r, 'pay-config', `/gestao/funcionarios/${OTHER}/remuneracao`, OTHER);
    await screen.findByTestId('config-pending-uncertain');
    expect(sent(r)).toHaveLength(1);
    // Confirmed from there, its text is not offered again on any person's screen.
    state.post = () => response({ id: 'novo', version: 1 }, 201);
    await press('config-pending-retry');
    await screen.findByText('A operação pendente foi confirmada no servidor.');
    await settle();
    expect(await keptTexts()).toEqual([]);
    screen.unmount();
    await mount(r, 'pay-config', editors[4].path, OPERATOR);
    await screen.findByTestId('config-category-new');
    expect(screen.queryByTestId('config-kept')).toBeNull();
  });
});

describe('a People text that was sent', () => {
  /** An hour movement typed and confirmed in the dialog, with what `fail` makes of the device. */
  const register = async (r: Rig) => {
    await mount(r, 'hour-bank', editors[2].path, OPERATOR);
    await press('hours-new');
    await press('hours-kind-Adjustment');
    await type('hours-hours', '1');
    await type('hours-reason', 'Ajuste');
    await type('hours-evidence', 'Folha de ponto');
    await settle();
    await press('hours-form-submit');
    await press('hours-dialog-confirm');
  };

  it('registered while its text cannot leave the device, is shown as sent, never as unsent', async () => {
    const { open } = people();
    const r = await open();
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const original = removal.getMockImplementation()!;
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device busy');
      return original(key, ...rest);
    });
    try {
      await register(r);
      await screen.findByTestId('hours-receipt');
      await settle();
    } finally {
      removal.mockImplementation(original);
    }
    expect(await keptTexts()).toHaveLength(1);
    screen.unmount();
    await mount(r, 'hour-bank', editors[2].path, OPERATOR);
    // Whether it was registered is known on the server: it goes back only once that was checked.
    await waitFor(() =>
      expect(
        screen.queryByTestId('hours-kept') ?? screen.queryByTestId('hours-kept-sent'),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId('hours-kept')).toBeNull();
    expect(disabled('hours-kept-sent-restore')).toBe(true);
    await press('hours-kept-sent-discard');
    await settle();
    expect(await keptTexts()).toEqual([]);
    expect(sent(r)).toHaveLength(1);
  });

  it('answered 201 without a body keeps its key, shows no receipt and is verified with it', async () => {
    const { state, open } = people();
    state.post = () => new Response('', { status: 201 });
    const r = await open();
    await register(r);
    await waitFor(() => expect(sent(r)).toHaveLength(1));
    await settle();
    // Without what it registered, the answer is no receipt: the key stays for the verification.
    const records = (await nativeDeviceStore.getAllKeys()).filter((k) =>
      k.startsWith('loto.operation.'),
    );
    expect(records).toHaveLength(1);
    expect(screen.queryByTestId('hours-receipt')).toBeNull();
    expect(screen.getByTestId('hours-form-command-uncertain')).toBeTruthy();
    state.post = () => response({ id: 'novo', version: 1 }, 201);
    await press('hours-form-command-retry');
    await screen.findByTestId('hours-receipt');
    const keys = sent(r).map((c) => c.headers['idempotency-key']);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('answered 2xx with a body that cannot be read stays unknown and is verified with its own key', async () => {
    const { state, open } = people();
    state.post = () => new Response('{', { status: 201 });
    const r = await open();
    await register(r);
    await waitFor(() =>
      expect(
        screen.queryByTestId('hours-form-command-uncertain') ??
          screen.queryByTestId('hours-form-command-error'),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId('hours-form-command-error')).toBeNull();
    expect(screen.queryByTestId('hours-kept')).toBeNull();
    const records = (await nativeDeviceStore.getAllKeys()).filter((k) =>
      k.startsWith('loto.operation.'),
    );
    expect(records).toHaveLength(1);
    state.post = () => response({ id: 'novo', version: 1 }, 201);
    await press('hours-form-command-retry');
    await screen.findByTestId('hours-receipt');
    const keys = sent(r).map((c) => c.headers['idempotency-key']);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });
});

/* Special fees --------------------------------------------------------------------------------- */

describe('Tarifa Especial: distributed from the statement that lists it', () => {
  const FEE = '71000000-0000-4000-8000-000000000051';
  const SESSION = '71000000-0000-4000-8000-000000000052';
  const fee = {
    sessionFieldEffectId: FEE,
    sessionId: SESSION,
    sourceDate: '2026-10-20T00:00:00',
    revision: 1,
    value: 12,
    official: true,
    allocatedAmount: 0,
    currentRevision: 1,
    currentValue: 12,
    currentOfficial: true,
    currentAllocatedAmount: 0,
  };
  const changed = { ...fee, currentRevision: 2, currentValue: 15 };
  const withFees = (...fees: object[]) => ({
    ...statement,
    specialDraws: { ...statement.specialDraws, fees },
  });
  const draw = { ...drawRow, periodFrom: '2026-10-01', periodTo: '2026-10-31' };
  const statementOf = async (fees: object[], draws: object[] = [draw]) => {
    const at = people();
    at.state.lists['/people/special-draw'] = draws;
    at.state.lists['/people/special-draw-allocation'] = [];
    at.state.reports['/report/employee-statement'] = withFees(...fees);
    const r = await at.open();
    await mount(
      r,
      'employee-statement',
      `/gestao/funcionarios/${OPERATOR}/demonstrativo`,
      OPERATOR,
    );
    await act(async () => fireEvent.press(await screen.findByText('Sorteios especiais')));
    return { ...at, r };
  };
  const ADDRESS = { feeId: FEE, operatorId: OPERATOR, year: '2026', month: '10' };
  /** The special draws opened from a fee of the October statement. */
  const drawsOf = async (shown: object, at = people()) => {
    at.state.lists['/people/special-draw'] = [draw];
    at.state.lists['/people/special-draw-allocation'] = [];
    at.state.reports['/report/employee-statement'] = withFees(shown);
    const r = await at.open();
    const arrive = async (params: Record<string, string> = ADDRESS) => {
      mockPath = '/gestao/sorteios-especiais';
      mockParams = params;
      await provide(
        r,
        <ShellProvider>
          <ReportSurface destination="special-draws" />
        </ShellProvider>,
      );
    };
    await arrive();
    return { ...at, r, arrive };
  };
  const fill = async (amount: string) => {
    await press('draws-allocation-draw');
    await press(`draws-allocation-draw-option-${draw.id}`);
    await type('draws-allocation-amount', amount);
    await type('draws-allocation-reason', 'Rateio');
    await type('draws-allocation-evidence', 'Circular');
  };
  const send = async () => {
    await press('draws-allocation-form-submit');
    await press('draws-dialog-confirm');
  };
  const bodyOf = (r: Rig, index = 0) => sent(r)[index]!.body;

  it('an unchanged fee shows one set of figures and opens its distribution', async () => {
    await statementOf([fee]);
    const row = within(await screen.findByTestId(`statement-fee-${FEE}`));
    expect(row.getByText('Sessão de 20/10/2026')).toBeTruthy();
    expect(row.getByText(/Tarifa publicada R\$\s12,00 · revisão 1/)).toBeTruthy();
    expect(row.getByText(/Distribuído R\$\s0,00/)).toBeTruthy();
    expect(row.getByText('Oficial')).toBeTruthy();
    expect(row.queryByText(/Atual/)).toBeNull();
    await press(`statement-fee-allocate-${FEE}`);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
    expect(mockRouter.push).toHaveBeenCalledWith(
      expect.objectContaining({
        pathname: '/gestao/sorteios-especiais',
        params: expect.objectContaining({
          feeId: FEE,
          operatorId: OPERATOR,
          year: '2026',
          month: '10',
        }),
      }),
    );
  });

  it('a fee changed after the statement date shows its present value beside the old one', async () => {
    await statementOf([changed]);
    const row = within(await screen.findByTestId(`statement-fee-${FEE}`));
    expect(row.getByText(/Tarifa publicada R\$\s12,00 · revisão 1/)).toBeTruthy();
    expect(row.getByText(/Atual: R\$\s15,00 · revisão 2/)).toBeTruthy();
  });

  it('a distribution posted after the statement date is shown as the present figure', async () => {
    await statementOf([{ ...fee, allocatedAmount: 0, currentAllocatedAmount: 5 }]);
    const row = within(await screen.findByTestId(`statement-fee-${FEE}`));
    expect(row.getByText(/Distribuído R\$\s0,00 · atual R\$\s5,00/)).toBeTruthy();
  });

  it.each([
    ['a zero fee', { ...fee, value: 0, currentValue: 0 }, 'Oficial'],
    [
      'a fee not official yet',
      { ...fee, official: false, currentOfficial: false },
      'Ainda não oficial',
    ],
    [
      'a fee wholly distributed',
      { ...fee, allocatedAmount: 12, currentAllocatedAmount: 12 },
      'Oficial',
    ],
  ])('%s offers its session, not a distribution', async (_name, shown, situation) => {
    await statementOf([shown]);
    const row = within(await screen.findByTestId(`statement-fee-${FEE}`));
    expect(row.getByText(situation)).toBeTruthy();
    expect(screen.queryByTestId(`statement-fee-allocate-${FEE}`)).toBeNull();
    await press(`statement-fee-session-${FEE}`);
    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith(
        expect.objectContaining({
          pathname: '/gestao/conferencia/[id]',
          params: expect.objectContaining({ id: SESSION }),
        }),
      ),
    );
  });

  it('without an active draw it says one must be registered first', async () => {
    await statementOf([fee], [{ ...draw, enabled: false }]);
    expect(await screen.findByTestId('statement-fees-no-draw')).toBeTruthy();
    expect(screen.queryByTestId(`statement-fee-allocate-${FEE}`)).toBeNull();
    expect(screen.getByTestId(`statement-fee-session-${FEE}`)).toBeTruthy();
  });

  it('the form targets the present fee: its value and revision are shown and sent', async () => {
    const { r } = await drawsOf(changed);
    expect(await screen.findByTestId('draws-allocation-form')).toBeTruthy();
    expect(
      screen.getByText(/Tarifa oficial R\$\s15,00 da sessão de 20\/10\/2026 \(revisão 2\)/),
    ).toBeTruthy();
    await fill('5,00');
    await send();
    await waitFor(() => expect(sent(r)).toHaveLength(1));
    expect(sent(r)[0]!.path).toBe('/people/special-draw-allocation');
    expect(bodyOf(r)).toMatchObject({
      drawId: draw.id,
      sessionId: SESSION,
      sessionFieldEffectId: FEE,
      sourceRevision: 2,
      sourceDate: '2026-10-20',
      amount: 5,
    });
    // Registered: the form closes and does not open again by itself.
    await screen.findByTestId('draws-receipt');
    expect(screen.queryByTestId('draws-allocation-form')).toBeNull();
    expect(screen.getByTestId('draws-fee')).toBeTruthy();
  });

  it('a distribution refused above the fee keeps the form and the server message', async () => {
    const at = people();
    at.state.post = () => response({ errorMessages: ['A soma passa da tarifa.'] }, 409);
    const { r } = await drawsOf(fee, at);
    await screen.findByTestId('draws-allocation-form');
    await fill('13,00');
    await send();
    await screen.findByText('A soma passa da tarifa.');
    expect(sent(r)).toHaveLength(1);
    expect(screen.getByTestId('draws-allocation-reason').props.value).toBe('Rateio');
  });

  it('a fee revised under the open form is compared before anything is sent', async () => {
    const { r, state } = await drawsOf(fee);
    await screen.findByTestId('draws-allocation-form');
    await fill('5,00');
    state.reports['/report/employee-statement'] = withFees(changed);
    await refocused();
    await screen.findByTestId('draws-allocation-form-moved');
    expect(disabled('draws-allocation-form-submit')).toBe(true);
    await press('draws-allocation-form-adopt');
    expect(screen.getByTestId('draws-allocation-reason').props.value).toBe('Rateio');
    await send();
    await waitFor(() => expect(sent(r)).toHaveLength(1));
    expect(bodyOf(r)).toMatchObject({ sourceRevision: 2, amount: 5 });
  });

  it('the text kept on the device is taken back over the fee read again, from any address', async () => {
    const { r, state, arrive } = await drawsOf(fee);
    await screen.findByTestId('draws-allocation-form');
    await fill('5,00');
    await settle();
    expect((await keptTexts()).join()).not.toMatch(/ersion|sourceValue|sourceRevision/i);
    screen.unmount();
    state.reports['/report/employee-statement'] = withFees(changed);
    await arrive({});
    await screen.findByTestId('draws-kept');
    expect(screen.queryByTestId('draws-allocation-form')).toBeNull();
    await press('draws-kept-restore');
    await screen.findByTestId('draws-allocation-form');
    expect(screen.getByTestId('draws-allocation-reason').props.value).toBe('Rateio');
    await send();
    await waitFor(() => expect(sent(r)).toHaveLength(1));
    expect(bodyOf(r)).toMatchObject({ sessionFieldEffectId: FEE, sourceRevision: 2, amount: 5 });
  });

  it('a fee that stopped being official opens no form and says so', async () => {
    await drawsOf({ ...fee, currentOfficial: false });
    const chosen = within(await screen.findByTestId('draws-fee'));
    expect(chosen.getByText('Ainda não oficial')).toBeTruthy();
    expect(screen.queryByTestId('draws-fee-allocate')).toBeNull();
    expect(screen.queryByTestId('draws-allocation-form')).toBeNull();
  });
});
