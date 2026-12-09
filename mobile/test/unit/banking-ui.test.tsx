import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useEffect as mockEffect, useState, useSyncExternalStore as mockStore } from 'react';
import { focusManager } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { deleteAsync, readAsStringAsync } from 'expo-file-system/legacy';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider, useShell } from '../../src/shell/provider';
import { ConfirmDialog, ToastProvider } from '../../src/ui';
import { ReportSurface, type ReportSurfaceKey } from '../../src/reports/surface';
import { nativeDeviceStore } from '../../src/storage/native';
import { deferred, rig, response, userId } from './support';
import { deviceSteps, upTo, type Stop } from './device-steps';
import { renderThemed } from './ui/support';

// Full banking screens load cold in a fresh worker; behavior is unchanged.
configure({ asyncUtilTimeout: 10000 });
jest.setTimeout(20000);

let mockPath = '/relatorios/lotes';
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
  useLocalSearchParams: () => mockStore(mockSubscribe, () => mockParams),
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void | (() => void)) => mockEffect(cb, [cb]),
}));
let mockKey = 0;
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  secureUuid: () => `60000000-0000-4000-8000-${String(++mockKey).padStart(12, '0')}`,
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///app/cache/',
  readAsStringAsync: jest.fn(async () => 'T0ZY'),
  deleteAsync: jest.fn(async () => undefined),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
});

/** The shell of the surface under test, as its last render saw it. */
const shellHandle: { current: ReturnType<typeof useShell> | null } = { current: null };
function GrabShell() {
  const value = useShell();
  mockEffect(() => {
    shellHandle.current = value;
  });
  return null;
}

type Rig = ReturnType<typeof rig>;
type Answer = Response | undefined | Promise<Response>;
async function setup(handle: (path: string, init: RequestInit, url: URL) => Answer) {
  const r = rig();
  r.role('Manager');
  // The rig records each request before asking the interceptor: its last call is this one.
  r.intercept(async (path, init) => handle(path, init, new URL(r.calls.at(-1)!.url)));
  await r.ready();
  await r.engine.refresh({ selfContext: true });
  return r;
}
async function mount(
  r: Rig,
  destination: ReportSurfaceKey,
  path: string,
  params: Record<string, string> = {},
) {
  // A shell of an earlier test is never the one this test drives.
  shellHandle.current = null;
  mockPath = path;
  mockParams = params;
  const statuses: string[] = [];
  const unsubscribe = r.engine.subscribe(() => statuses.push(r.engine.getSnapshot().status));
  renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <GrabShell />
          <ReportSurface destination={destination} />
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
  await waitFor(() => {
    expect(statuses).toContain('starting');
    expect(r.engine.getSnapshot()).toMatchObject({ status: 'branch', writesPaused: false });
  });
  unsubscribe();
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
const type = async (testID: string, text: string) => {
  const node = await screen.findByTestId(testID);
  await act(async () => fireEvent.changeText(node, text));
};
/** Dates commit on blur, like the native keyboard's Done. */
const typeDate = async (testID: string, text: string) => {
  const node = await screen.findByTestId(testID);
  await act(async () => fireEvent.changeText(node, text));
  await act(async () => fireEvent(node, 'blur'));
};
const disabled = (testID: string) =>
  screen.getByTestId(testID).props.accessibilityState?.disabled === true;
const writes = (r: Rig, path: string) =>
  r.calls.filter((c) => c.method !== 'GET' && c.path === path) as {
    body: Record<string, unknown>;
  }[];

/* Recebimento bancário: fee evidence ---------------------------------------------------------- */

const RECEIPT = '61000000-0000-4000-8000-000000000001';
const BATCH = '61000000-0000-4000-8000-000000000002';
const evidence = (version: number) => ({
  id: `62000000-0000-4000-8000-00000000000${version}`,
  version,
  confirmedFee: 0.8,
  observedNetAmount: null,
  basis: 'Contrato do provedor',
  evidence: 'Extrato do provedor',
  reason: 'Conferência de outro gestor',
  occurredOn: '2026-10-27',
  postedOn: '2026-10-27',
  createdByUserId: '10000000-0000-4000-8000-000000000009',
  createdAt: '2026-10-27T11:00:00Z',
});
const receiptAt = (version: number, feeEvidenceVersion: number) => ({
  id: RECEIPT,
  version,
  feeEvidenceVersion,
  feeEvidenceHistory: Array.from({ length: feeEvidenceVersion }, (_, i) => evidence(i + 1)),
  cardBatchId: BATCH,
  providerId: '61000000-0000-4000-8000-000000000003',
  providerName: 'PIX Teste',
  brand: 'PIX',
  grossAllocatedAmount: 100,
  confirmedFee: feeEvidenceVersion > 0 ? 0.8 : null,
  feeUnknown: feeEvidenceVersion === 0,
  observedNetAmount: null,
  unmatchedDifference: null,
  plannedArrivalOn: '2026-10-28',
  isDebit: false,
  bankAccountId: '61000000-0000-4000-8000-000000000004',
  bankAccountName: 'Banco Teste',
  sourceKind: 'ProviderSettlement',
  status: 'Pending',
  occurredOn: '2026-10-27',
  postedOn: '2026-10-27',
  amount: 100,
  returnedAmount: 0,
  expectedAmount: 100,
  description: null,
  createdByUserId: userId,
  createdAt: '2026-10-27T10:00:00Z',
  allocations: [],
});
async function openFeeEditor(r: Rig) {
  await mount(r, 'bank-receipt', `/relatorios/recebimentos/${RECEIPT}`, { id: RECEIPT });
  await press('receipt-fee-start');
  await type('receipt-fee-value', '1,50');
  await type('receipt-fee-basis', 'Contrato PIX');
  await type('receipt-fee-evidence', 'Extrato do provedor');
  await type('receipt-fee-reason', 'Taxa conferida');
}

describe('Recebimento bancário fee evidence', () => {
  it('a refresh with newer evidence blocks the submit; only a reviewed rebase sends the current versions', async () => {
    let current = receiptAt(3, 1);
    const r = await setup((path, init) => {
      if (path === `/bank-receipt/${RECEIPT}`) return response(current);
      if (path === '/card-settlement/fee-evidence' && init.method === 'POST')
        return response(receiptAt(3, 3), 201);
      return undefined;
    });
    await openFeeEditor(r);
    expect(screen.queryByTestId('receipt-fee-moved')).toBeNull();
    // Another manager appends evidence; the receipt query refreshes under the open edit.
    current = receiptAt(3, 2);
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByTestId('receipt-fee-moved');
    expect(disabled('receipt-fee-submit')).toBe(true);
    // The typed fee is kept, and nothing was sent with either version.
    expect(screen.getByTestId('receipt-fee-basis').props.value).toBe('Contrato PIX');
    expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(0);
    await press('receipt-fee-rebase');
    await waitFor(() => expect(screen.queryByTestId('receipt-fee-moved')).toBeNull());
    await press('receipt-fee-submit');
    await press('receipt-fee-dialog-confirm');
    await waitFor(() => expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(1));
    expect(writes(r, '/card-settlement/fee-evidence')[0]!.body).toMatchObject({
      batchId: BATCH,
      receiptVersion: 3,
      expectedFeeEvidenceVersion: 2,
      confirmedFee: 1.5,
    });
  });

  it('without a refresh the request carries the versions the edit began with and the stale refusal shows', async () => {
    const r = await setup((path, init) => {
      if (path === `/bank-receipt/${RECEIPT}`) return response(receiptAt(3, 1));
      if (path === '/card-settlement/fee-evidence' && init.method === 'POST')
        return response({ errorMessages: ['A evidência de taxa mudou.'] }, 409);
      return undefined;
    });
    await openFeeEditor(r);
    await press('receipt-fee-submit');
    await press('receipt-fee-dialog-confirm');
    await screen.findByText('A evidência de taxa mudou.');
    const sent = writes(r, '/card-settlement/fee-evidence');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ receiptVersion: 3, expectedFeeEvidenceVersion: 1 });
  });

  it('newer evidence under an open confirmation ends it: it is asked for again after the review', async () => {
    let current = receiptAt(3, 1);
    const r = await setup((path) =>
      path === `/bank-receipt/${RECEIPT}` ? response(current) : undefined,
    );
    await openFeeEditor(r);
    await press('receipt-fee-submit');
    await screen.findByTestId('receipt-fee-dialog-confirm');
    current = receiptAt(3, 2);
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByTestId('receipt-fee-moved');
    expect(screen.queryByTestId('receipt-fee-dialog-confirm')).toBeNull();
    await press('receipt-fee-rebase');
    await waitFor(() => expect(screen.queryByTestId('receipt-fee-moved')).toBeNull());
    expect(screen.queryByTestId('receipt-fee-dialog-confirm')).toBeNull();
    expect(disabled('receipt-fee-submit')).toBe(false);
    expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(0);
  });
});

/* Lotes de cartão e PIX: claim picker --------------------------------------------------------- */

const PROVIDER = '63000000-0000-4000-8000-000000000001';
const claim = (n: number, dueDate: string) => ({
  transactionId: `64000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  originTransactionId: null,
  date: '2026-10-20T00:00:00',
  dueDate,
  value: 10 + n,
  outstandingValue: 10 + n,
  instrument: 'Pix',
  transactionTypeId: '63000000-0000-4000-8000-000000000002',
  transactionTypeName: 'PIX',
  accountId: '63000000-0000-4000-8000-000000000003',
  accountName: 'PIX Caixa',
  clientId: null,
  clientName: null,
});
const envelope = (items: ReturnType<typeof claim>[], page: number, totalCount: number) => ({
  postedReports: {},
  asOfDate: '2026-10-27',
  isConfigured: true,
  dueDateFrom: '',
  dueDateTo: '',
  totalCount,
  totalValue: 0,
  byInstrument: [],
  overdueCount: 0,
  overdueValue: 0,
  items,
  totalPages: Math.ceil(totalCount / 200),
  hasNext: page * 200 < totalCount,
  hasPrevious: page > 1,
});

describe('Lotes de cartão e PIX claim picker', () => {
  it("reads the manager's own due-date window page by page and selects a claim from a later page", async () => {
    const late = claim(201, '2026-11-20T00:00:00');
    const old = claim(900, '2025-06-15T00:00:00');
    const r = await setup((path, _init, url) => {
      if (path === '/card-provider')
        return response([
          {
            id: PROVIDER,
            version: 1,
            name: 'PIX Teste',
            externalIdentity: 'pix-teste',
            bankAccountId: '63000000-0000-4000-8000-000000000004',
            instrument: 'Pix',
            brand: 'PIX',
            delayDays: 1,
            businessDays: true,
          },
        ]);
      if (path === '/report/upcoming-settlements') {
        if (url.searchParams.get('DueDateFrom') === '2025-06-01')
          return response(envelope([old], 1, 1));
        return url.searchParams.get('Page') === '2'
          ? response(envelope([late], 2, 201))
          : response(envelope([claim(1, '2026-10-30T00:00:00')], 1, 201));
      }
      if (path.startsWith('/receivable/'))
        return response({ version: 4, outstandingValue: path.endsWith('201') ? 211 : 910 });
      if (path.startsWith('/transaction/')) return response({ version: 7 });
      return undefined;
    });
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await press('settlement-provider');
    await press(`settlement-provider-option-${PROVIDER}`);
    await screen.findByTestId(`settlement-claim-${claim(1, '').transactionId}`);
    const reads = () =>
      r.calls
        .filter((c) => c.path === '/report/upcoming-settlements')
        .map((c) => Object.fromEntries(new URL(c.url).searchParams));
    expect(reads().at(-1)).toMatchObject({
      DueDateFrom: '2025-12-31',
      DueDateTo: '2026-12-26',
      Instrument: 'Pix',
      Page: '1',
      PageSize: '200',
    });
    // The next page is read, and a claim on it is selectable with its exact versions.
    await act(async () => fireEvent.press(screen.getByLabelText('Próxima página')));
    await screen.findByTestId(`settlement-claim-${late.transactionId}`);
    expect(reads().at(-1)).toMatchObject({ Page: '2' });
    await press(`settlement-select-${late.transactionId}`);
    await screen.findByTestId(`settlement-gross-${late.transactionId}`);
    expect(r.calls.some((c) => c.path === `/receivable/${late.transactionId}`)).toBe(true);
    // A window beyond the report's cap reads nothing and says so; a valid older window is read.
    const before = reads().length;
    await typeDate('settlement-window-from', '01/06/2025');
    await screen.findByTestId('settlement-window-problem');
    expect(reads()).toHaveLength(before);
    await typeDate('settlement-window-to', '30/06/2025');
    await screen.findByTestId(`settlement-claim-${old.transactionId}`);
    expect(reads().at(-1)).toMatchObject({
      DueDateFrom: '2025-06-01',
      DueDateTo: '2025-06-30',
      Page: '1',
    });
  });
});

describe('Lotes de cartão e PIX selection', () => {
  it('a claim being read belongs to its provider: another one cannot be chosen meanwhile', async () => {
    const provider = (n: number) => ({
      id: `63000000-0000-4000-8000-00000000000${n}`,
      version: 1,
      name: `PIX ${n}`,
      externalIdentity: `pix-${n}`,
      bankAccountId: '63000000-0000-4000-8000-000000000004',
      instrument: 'Pix',
      brand: 'PIX',
      delayDays: 1,
      businessDays: true,
    });
    const row = claim(1, '2026-10-30T00:00:00');
    const versions = deferred<Response>();
    const r = await setup((path) => {
      if (path === '/card-provider') return response([provider(1), provider(2)]);
      if (path === '/report/upcoming-settlements') return response(envelope([row], 1, 1));
      if (path.startsWith('/receivable/')) return versions.promise;
      if (path.startsWith('/transaction/')) return response({ version: 7 });
      return undefined;
    });
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await press('settlement-provider');
    await press(`settlement-provider-option-${provider(1).id}`);
    await press(`settlement-select-${row.transactionId}`);
    await waitFor(() => expect(disabled('settlement-provider')).toBe(true));
    await act(async () => versions.resolve(response({ version: 4, outstandingValue: 11 })));
    await screen.findByTestId(`settlement-gross-${row.transactionId}`);
    expect(disabled('settlement-provider')).toBe(false);
  });
});

/* Conciliação de extrato ------------------------------------------------------------------------ */

const ACCOUNT = '65000000-0000-4000-8000-000000000001';
const importOf = (n: number) => `65000000-0000-4000-8000-0000000001${n}0`;
const lineOf = (n: number) => `65000000-0000-4000-8000-0000000002${n}0`;
const proposalOf = (n: number) => `65000000-0000-4000-8000-0000000003${n}0`;
const statementOf = (n: number) => ({
  id: importOf(n),
  accountBindingId: '65000000-0000-4000-8000-000000000002',
  bankAccountId: ACCOUNT,
  duplicateImport: false,
  lines: [
    {
      id: lineOf(n),
      version: 1,
      bankIdentity: `FIT-${n}`,
      postedOn: '2026-10-27T00:00:00',
      amount: 100,
      name: `Lançamento ${n}`,
      memo: null,
      ambiguousIdentity: false,
      matched: false,
    },
  ],
});
const proposalsOf = (n: number) => ({
  importId: importOf(n),
  proposals: [
    {
      id: proposalOf(n),
      lineId: lineOf(n),
      lineVersion: 1,
      receiptId: RECEIPT,
      receiptVersion: 3,
      amount: 100,
      expectationFingerprint: 'f'.repeat(64),
    },
  ],
  unmatchedLineIds: [],
});
const binding = {
  id: '65000000-0000-4000-8000-000000000002',
  version: 1,
  bankAccountId: ACCOUNT,
  bankIdentity: '341',
  accountIdentity: '12345',
  currency: 'BRL',
  createdByUserId: userId,
  createdAt: '2026-10-27T10:00:00Z',
};
/** The reads of the reconciliation screen, with the proposals and confirmation as given. */
const reconciliation =
  (propose: () => Answer, confirmed: () => Answer = () => undefined) =>
  (path: string, init: RequestInit): Answer => {
    for (const n of [1, 2])
      if (path === `/bank-statement/${importOf(n)}`) return response(statementOf(n));
    if (path === '/bank-statement/account-binding') return response([binding]);
    if (path === '/account')
      return response({ accounts: [{ id: ACCOUNT, name: 'Banco', type: 'BankAccount' }] });
    if (path === `/bank-receipt/${RECEIPT}`) return response(receiptAt(3, 1));
    if (path === '/bank-statement/propose' && init.method === 'POST') return propose();
    if (path === '/bank-statement/confirm' && init.method === 'POST') return confirmed();
    return undefined;
  };
/** The address the screen shows changes under it, as a deep link changes it. */
const readdress = async (params: Record<string, string>) => {
  mockParams = params;
  await act(async () => mockListeners.forEach((listener) => listener()));
};

describe('Conciliação de extrato', () => {
  it('the chosen statement is read from the picker copy, and the copy is not kept', async () => {
    const pick = DocumentPicker.getDocumentAsync as jest.Mock;
    const r = await setup(reconciliation(() => undefined));
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { accountId: ACCOUNT });
    const copy = 'file:///app/cache/DocumentPicker/extrato.ofx';
    pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: copy, name: 'extrato.ofx', size: 3 }],
    });
    await press('statement-pick');
    await screen.findByTestId('statement-picked');
    expect(readAsStringAsync).toHaveBeenCalledWith(copy, { encoding: 'base64' });
    await waitFor(() => expect(deleteAsync).toHaveBeenCalledWith(copy, { idempotent: true }));
    // A file refused for its size leaves no copy either; a file outside the cache is never removed.
    (deleteAsync as jest.Mock).mockClear();
    pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: copy, name: 'grande.ofx', size: 3 * 1024 * 1024 }],
    });
    await press('statement-pick');
    await screen.findByTestId('statement-pick-error');
    await waitFor(() => expect(deleteAsync).toHaveBeenCalledTimes(1));
    (deleteAsync as jest.Mock).mockClear();
    pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///storage/Downloads/extrato.ofx', name: 'outro.ofx', size: 3 }],
    });
    await press('statement-pick');
    await screen.findByText(/^outro\.ofx/);
    expect(deleteAsync).not.toHaveBeenCalled();
  });

  it('proposals and the selection belong to their import: another address starts without them', async () => {
    const late = deferred<Response>();
    const answers: Answer[] = [response(proposalsOf(1)), late.promise];
    const r = await setup(reconciliation(() => answers.shift()));
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { importId: importOf(1) });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
    await screen.findByTestId('statement-review');
    await readdress({ importId: importOf(2) });
    await screen.findByTestId(`statement-line-${lineOf(2)}`);
    expect(screen.queryByTestId('statement-review')).toBeNull();
    // Nothing was proposed for this import yet, and its line does not claim otherwise.
    await screen.findByText(/Propostas ainda não pedidas/);
    // Proposals asked for one import that arrive under another are not shown there: the import opened
    // again has its own proposals and the pair chosen from them.
    await press('statement-propose');
    await readdress({ importId: importOf(1) });
    await screen.findByTestId(`statement-line-${lineOf(1)}`);
    await screen.findByTestId(`statement-selected-${proposalOf(1)}`);
    await act(async () => late.resolve(response(proposalsOf(2))));
    expect(screen.getByTestId(`statement-selected-${proposalOf(1)}`)).toBeTruthy();
    expect(screen.queryByTestId(`statement-proposal-${proposalOf(2)}`)).toBeNull();
  });

  it('new proposals never end a confirmation whose outcome is unknown', async () => {
    const r = await setup(
      reconciliation(
        () => response(proposalsOf(1)),
        () => {
          throw new TypeError('Network request failed');
        },
      ),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { importId: importOf(1) });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
    await press('statement-confirm');
    await press('statement-confirm-dialog-confirm');
    await screen.findByTestId('statement-confirm-intent-uncertain');
    await press('statement-propose');
    await waitFor(() => expect(screen.queryByTestId('statement-review')).toBeNull());
    expect(screen.getByTestId('statement-confirm-intent-uncertain')).toBeTruthy();
    expect(writes(r, '/bank-statement/confirm')).toHaveLength(1);
  });
});

describe('a late confirmation belongs to the import it was sent for', () => {
  const answered = () => response({ matchIds: ['66000000-0000-4000-8000-000000000001'] });
  /** Import 1 with a chosen pair, its confirmation sent and its answer held. */
  const pending = async () => {
    const held = deferred<Response>();
    const r = await setup(
      reconciliation(
        () => response(proposalsOf(1)),
        () => held.promise,
      ),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { importId: importOf(1) });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
    await press('statement-confirm');
    await press('statement-confirm-dialog-confirm');
    await waitFor(() => expect(writes(r, '/bank-statement/confirm')).toHaveLength(1));
    return { r, held };
  };

  it('another import shows neither its receipt nor its state', async () => {
    const { held } = await pending();
    await readdress({ importId: importOf(2) });
    await screen.findByTestId(`statement-line-${lineOf(2)}`);
    await act(async () => held.resolve(answered()));
    await screen.findByTestId(`statement-line-${lineOf(2)}`);
    expect(screen.queryByTestId('statement-matched')).toBeNull();
    // Its own command is free: the other import's outcome did not take its place.
    await waitFor(() =>
      expect(screen.queryByText('Conferindo operações guardadas neste dispositivo…')).toBeNull(),
    );
    expect(screen.queryByTestId('statement-confirm-intent-uncertain')).toBeNull();
  });

  it('its own import shows it', async () => {
    const { held } = await pending();
    await act(async () => held.resolve(answered()));
    await screen.findByTestId('statement-matched');
  });

  it('a lost answer is found again on its own import only', async () => {
    const { held } = await pending();
    await readdress({ importId: importOf(2) });
    await screen.findByTestId(`statement-line-${lineOf(2)}`);
    await act(async () => held.reject(new TypeError('Network request failed')));
    expect(screen.queryByTestId('statement-confirm-intent-uncertain')).toBeNull();
    await readdress({ importId: importOf(1) });
    await screen.findByTestId('statement-confirm-intent-uncertain');
  });

  it('a record that could not be saved is said on its own import only', async () => {
    const answers = [response(proposalsOf(1)), response(proposalsOf(2))];
    const r = await setup(reconciliation(() => answers.shift()));
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { importId: importOf(1) });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
    await press('statement-confirm');
    // The device stalls on the confirmation's record, and refuses it once another import is shown.
    const mock = nativeDeviceStore.setItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    const gate = deferred<void>();
    mock.mockImplementation(async (key: string, ...rest: unknown[]) =>
      key.includes('operation') ? gate.promise : original(key, ...rest),
    );
    try {
      await press('statement-confirm-dialog-confirm');
      await readdress({ importId: importOf(2) });
      await screen.findByTestId(`statement-line-${lineOf(2)}`);
      await act(async () => gate.reject(new Error('disk full')));
    } finally {
      mock.mockImplementation(original);
    }
    expect(writes(r, '/bank-statement/confirm')).toHaveLength(0);
    // The import on screen is neither refused nor left checking: its own pairs can be confirmed.
    expect(screen.queryByText('Nada foi enviado.')).toBeNull();
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(2)}`);
    await press('statement-confirm');
    await screen.findByTestId('statement-confirm-dialog-confirm');
  });

  it('an import answered after another one was opened does not take the screen to itself', async () => {
    const held = deferred<Response>();
    const pick = DocumentPicker.getDocumentAsync as jest.Mock;
    const r = await setup((path, init, url) =>
      path === '/bank-statement/import' && init.method === 'POST'
        ? held.promise
        : (reconciliation(() => undefined)(path, init) ?? (url ? undefined : undefined)),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { accountId: ACCOUNT });
    pick.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///app/cache/x.ofx', name: 'extrato.ofx', size: 3 }],
    });
    await press('statement-pick');
    await press('statement-import');
    await waitFor(() => expect(writes(r, '/bank-statement/import')).toHaveLength(1));
    await readdress({ importId: importOf(2) });
    await screen.findByTestId(`statement-line-${lineOf(2)}`);
    mockRouter.setParams.mockClear();
    await act(async () => held.resolve(response(statementOf(1), 201)));
    // The import happened: it is said, and opened only when asked for.
    await screen.findByTestId('statement-imported-elsewhere');
    expect(mockRouter.setParams).not.toHaveBeenCalled();
    await screen.findByTestId(`statement-line-${lineOf(2)}`);
    await press('statement-imported-elsewhere-open');
    expect(mockRouter.setParams).toHaveBeenCalledWith(
      expect.objectContaining({ importId: importOf(1) }),
    );
  });
});

describe('what was typed, chosen or sent for one account stays with it', () => {
  const OTHER = '65000000-0000-4000-8000-000000000099';
  const accounts = (bound: readonly string[]) => (path: string, init: RequestInit, url: URL) => {
    if (path === '/account')
      return response({
        accounts: [
          { id: ACCOUNT, name: 'Banco', type: 'BankAccount' },
          { id: OTHER, name: 'Outro banco', type: 'BankAccount' },
        ],
      });
    if (path === '/bank-statement/account-binding' && (init.method ?? 'GET') === 'GET') {
      const id = url.searchParams.get('BankAccountId')!;
      return response(bound.includes(id) ? [{ ...binding, bankAccountId: id }] : []);
    }
    return undefined;
  };
  const picked = async (name: string) => {
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: `file:///app/cache/${name}`, name, size: 3 }],
    });
    await press('statement-pick');
    await screen.findByText(new RegExp(name.replace('.', '\\.')));
  };

  it('an import answered after another account was chosen, and the file picked for that one', async () => {
    const held = deferred<Response>();
    const base = accounts([ACCOUNT, OTHER]);
    const r = await setup((path, init, url) =>
      path === '/bank-statement/import' && init.method === 'POST'
        ? held.promise
        : base(path, init, url),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { accountId: ACCOUNT });
    await picked('primeira.ofx');
    await press('statement-import');
    await waitFor(() => expect(writes(r, '/bank-statement/import')).toHaveLength(1));
    await readdress({ accountId: OTHER });
    await picked('segunda.ofx');
    mockRouter.setParams.mockClear();
    await act(async () => held.resolve(response(statementOf(1), 201)));
    await screen.findByTestId('statement-imported-elsewhere');
    expect(mockRouter.setParams).not.toHaveBeenCalled();
    expect(screen.getByTestId('statement-picked')).toHaveTextContent(/segunda\.ofx/);
  });

  it('a bank identity typed for one account is not offered to another', async () => {
    const r = await setup(accounts([]));
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { accountId: ACCOUNT });
    await type('statement-bankid', '341');
    await type('statement-acctid', '12345');
    expect(disabled('statement-binding-submit')).toBe(false);
    await readdress({ accountId: OTHER });
    await screen.findByTestId('statement-binding-form');
    expect(screen.getByTestId('statement-bankid').props.value).toBe('');
    expect(screen.getByTestId('statement-acctid').props.value).toBe('');
    expect(disabled('statement-binding-submit')).toBe(true);
  });

  it('an identity registered late leaves another account’s kept text offered', async () => {
    const held = deferred<Response>();
    const base = accounts([]);
    const r = await setup((path, init, url) =>
      path === '/bank-statement/account-binding' && init.method === 'POST'
        ? held.promise
        : base(path, init, url),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { accountId: OTHER });
    await type('statement-bankid', '237');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await readdress({ accountId: ACCOUNT });
    await waitFor(() => expect(screen.getByTestId('statement-bankid').props.value).toBe(''));
    await type('statement-bankid', '341');
    await type('statement-acctid', '12345');
    await press('statement-binding-submit');
    await readdress({ accountId: OTHER });
    await screen.findByTestId('statement-identity-kept');
    await act(async () => held.resolve(response(binding, 201)));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await press('statement-identity-kept-restore');
    expect(screen.getByTestId('statement-bankid').props.value).toBe('237');
  });

  it('a posting date typed for one import is not used for another', async () => {
    const answers = [response(proposalsOf(1)), response(proposalsOf(2))];
    const r = await setup(reconciliation(() => answers.shift()));
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { importId: importOf(1) });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
    const today = screen.getByTestId('statement-posted-on').props.value;
    await typeDate('statement-posted-on', '05/10/2026');
    expect(screen.getByTestId('statement-posted-on').props.value).toBe('05/10/2026');
    await readdress({ importId: importOf(2) });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(2)}`);
    expect(screen.getByTestId('statement-posted-on').props.value).toBe(today);
  });
});

describe('an open confirmation sends nothing once what it shows could not be read again', () => {
  const unreadable = () => response({ errorMessages: ['Indisponível.'] }, 500);
  const refocus = async () => {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
  };

  it('the fee evidence of a receipt', async () => {
    let readable = true;
    const r = await setup((path, init) => {
      if (path === `/bank-receipt/${RECEIPT}`)
        return readable ? response(receiptAt(3, 1)) : unreadable();
      if (path === '/card-settlement/fee-evidence' && init.method === 'POST')
        return response(receiptAt(3, 2), 201);
      return undefined;
    });
    await openFeeEditor(r);
    await press('receipt-fee-submit');
    await screen.findByTestId('receipt-fee-dialog-confirm');
    readable = false;
    await refocus();
    await waitFor(() => expect(disabled('receipt-fee-dialog-confirm')).toBe(true));
    await act(async () => fireEvent.press(screen.getByTestId('receipt-fee-dialog-confirm')));
    expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(0);
    // Read again, the same dialog may send.
    readable = true;
    await refocus();
    await press('receipt-fee-dialog-confirm');
    await waitFor(() => expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(1));
  });

  it.each(['the statement', 'a chosen receipt'])('the pairs of a statement: %s', async (what) => {
    let readable = true;
    const base = reconciliation(
      () => response(proposalsOf(1)),
      () => response({ matchIds: ['66000000-0000-4000-8000-000000000001'] }),
    );
    const broken =
      what === 'the statement' ? `/bank-statement/${importOf(1)}` : `/bank-receipt/${RECEIPT}`;
    const r = await setup((path, init) =>
      !readable && path === broken ? unreadable() : base(path, init),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { importId: importOf(1) });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
    await press('statement-confirm');
    await screen.findByTestId('statement-confirm-dialog-confirm');
    readable = false;
    await refocus();
    await waitFor(() => expect(disabled('statement-confirm-dialog-confirm')).toBe(true));
    await act(async () => fireEvent.press(screen.getByTestId('statement-confirm-dialog-confirm')));
    expect(writes(r, '/bank-statement/confirm')).toHaveLength(0);
    readable = true;
    await refocus();
    await press('statement-confirm-dialog-confirm');
    await waitFor(() => expect(writes(r, '/bank-statement/confirm')).toHaveLength(1));
  });

  it.each(['the providers', 'the claims'])('a provider batch: %s', async (what) => {
    let readable = true;
    const provider = {
      id: PROVIDER,
      version: 1,
      name: 'PIX Teste',
      externalIdentity: 'pix-teste',
      bankAccountId: '63000000-0000-4000-8000-000000000004',
      instrument: 'Pix',
      brand: 'PIX',
      delayDays: 1,
      businessDays: true,
    };
    const row = claim(1, '2026-10-30T00:00:00');
    const broken = what === 'the providers' ? '/card-provider' : '/report/upcoming-settlements';
    const r = await setup((path, init) => {
      if (!readable && path === broken) return unreadable();
      if (path === '/card-provider') return response([provider]);
      if (path === '/report/upcoming-settlements') return response(envelope([row], 1, 1));
      if (path.startsWith('/receivable/')) return response({ version: 4, outstandingValue: 11 });
      if (path.startsWith('/transaction/')) return response({ version: 7 });
      if (path === '/card-settlement' && init.method === 'POST')
        return response({ errorMessages: ['Recusado.'] }, 400);
      return undefined;
    });
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await press('settlement-provider');
    await press(`settlement-provider-option-${PROVIDER}`);
    await press(`settlement-select-${row.transactionId}`);
    await type('settlement-identity', 'LOTE-1');
    await press('settlement-submit');
    await screen.findByTestId('settlement-dialog-confirm');
    readable = false;
    await refocus();
    await waitFor(() => expect(disabled('settlement-dialog-confirm')).toBe(true));
    await act(async () => fireEvent.press(screen.getByTestId('settlement-dialog-confirm')));
    expect(writes(r, '/card-settlement')).toHaveLength(0);
    readable = true;
    await refocus();
    await press('settlement-dialog-confirm');
    await waitFor(() => expect(writes(r, '/card-settlement')).toHaveLength(1));
  });

  const lists: Readonly<Record<string, unknown>> = {
    '/account': {
      accounts: [
        { id: ACCOUNT, name: 'Banco', type: 'BankAccount' },
        { id: '67000000-0000-4000-8000-000000000001', name: 'Cofre', type: 'Safe' },
      ],
    },
    '/operator': { operators: [{ id: userId, name: 'Ana' }] },
    '/transaction-type': {
      items: [
        {
          id: '67000000-0000-4000-8000-000000000002',
          name: 'Tarifa',
          active: true,
          categoryId: '67000000-0000-4000-8000-000000000003',
          systemRole: null,
          financialClass: 'OperatingExpenseAndLoss',
          settlementInstrument: 'None',
          monthlyFinancialRole: 'None',
          requiresTabAccountAndClient: false,
        },
      ],
    },
    '/category': {
      items: [
        { id: '67000000-0000-4000-8000-000000000003', name: 'Saídas', defaultDirection: 'Out' },
      ],
    },
  };
  it.each(Object.keys(lists))('a bank movement: %s', async (broken) => {
    let readable = true;
    const r = await setup((path, init) => {
      if (!readable && path === broken) return unreadable();
      if (path === '/bank-movement' && init.method === 'POST')
        return response({ errorMessages: ['Recusado.'] }, 400);
      return path in lists ? response(lists[path]) : undefined;
    });
    await mount(r, 'bank-movement', '/relatorios/movimentos-bancarios');
    await press('movement-kind-BankFee');
    await press('movement-bank');
    await press(`movement-bank-option-${ACCOUNT}`);
    await press('movement-bank-type');
    await press('movement-bank-type-option-67000000-0000-4000-8000-000000000002');
    await press('movement-operator');
    await press(`movement-operator-option-${userId}`);
    await type('movement-amount', '100');
    await type('movement-evidence', 'Extrato do dia');
    await press('movement-observed');
    await press('movement-submit');
    await screen.findByTestId('movement-dialog-confirm');
    readable = false;
    await refocus();
    await waitFor(() => expect(disabled('movement-dialog-confirm')).toBe(true));
    await act(async () => fireEvent.press(screen.getByTestId('movement-dialog-confirm')));
    expect(writes(r, '/bank-movement')).toHaveLength(0);
    readable = true;
    await refocus();
    await press('movement-dialog-confirm');
    await waitFor(() => expect(writes(r, '/bank-movement')).toHaveLength(1));
  });
});

/* Moments a screen must get through ------------------------------------------------------------- */

const unavailable = () => response({ errorMessages: ['Indisponível.'] }, 500);
const refocused = async () => {
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
};
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
const kept = async () =>
  (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
const keptValues = async () =>
  Promise.all((await kept()).map(async (key) => (await nativeDeviceStore.getItem(key)) ?? ''));

describe('a fee evidence that was refused, moved or finished', () => {
  const answering = (status: number, current: () => unknown = () => receiptAt(3, 1)) =>
    setup((path, init) => {
      if (path === `/bank-receipt/${RECEIPT}`) return response(current());
      if (path === '/card-settlement/fee-evidence' && init.method === 'POST')
        return status === 201
          ? response(receiptAt(3, 2), 201)
          : response({ errorMessages: ['Período bloqueado.'] }, status);
      return undefined;
    });
  const send = async () => {
    await press('receipt-fee-submit');
    await press('receipt-fee-dialog-confirm');
  };

  it('can be started again after it was cancelled', async () => {
    const r = await answering(400);
    await openFeeEditor(r);
    await send();
    await screen.findByTestId('receipt-fee-refused');
    await act(async () => fireEvent.press(screen.getByText('Cancelar')));
    await press('receipt-fee-start');
    // What was refused is not said of the new edit.
    expect(screen.queryByTestId('receipt-fee-refused')).toBeNull();
    expect(screen.getByTestId('receipt-fee-basis').props.value).toBe('');
  });

  it('can be started again, and sent, when the screen is opened again', async () => {
    const r = await answering(400);
    await openFeeEditor(r);
    await send();
    await screen.findByTestId('receipt-fee-refused');
    screen.unmount();
    await mount(r, 'bank-receipt', `/relatorios/recebimentos/${RECEIPT}`, { id: RECEIPT });
    await screen.findByTestId('receipt-fee-unresolved');
    await press('receipt-fee-kept-restore');
    await send();
    await waitFor(() => expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(2));
  });

  it('refused because the receipt changed, reads it at once for the review', async () => {
    let current = receiptAt(3, 1);
    const r = await setup((path, init) => {
      if (path === `/bank-receipt/${RECEIPT}`) return response(current);
      if (path === '/card-settlement/fee-evidence' && init.method === 'POST') {
        current = receiptAt(4, 2);
        return response({ errorMessages: ['O recebimento mudou.'] }, 409);
      }
      return undefined;
    });
    await openFeeEditor(r);
    await send();
    await screen.findByTestId('receipt-fee-moved');
    expect(disabled('receipt-fee-submit')).toBe(true);
    await press('receipt-fee-rebase');
    await send();
    await waitFor(() => expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(2));
    expect(writes(r, '/card-settlement/fee-evidence')[1]!.body).toMatchObject({
      receiptVersion: 4,
      expectedFeeEvidenceVersion: 2,
    });
  });

  it('a receipt confirmed on the statement meanwhile takes no more evidence', async () => {
    let current: object = receiptAt(3, 1);
    const r = await answering(201, () => current);
    await openFeeEditor(r);
    await press('receipt-fee-submit');
    await screen.findByTestId('receipt-fee-dialog-confirm');
    current = { ...receiptAt(3, 1), status: 'Confirmed' };
    await refocused();
    await waitFor(() => expect(disabled('receipt-fee-dialog-confirm')).toBe(true));
    await act(async () => screen.UNSAFE_getByType(ConfirmDialog).props.onConfirm());
    expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(0);
  });

  it('another one can be recorded in the same visit', async () => {
    const r = await answering(201);
    await openFeeEditor(r);
    await send();
    await screen.findByTestId('receipt-evidence-saved');
    await press('receipt-fee-start');
    await type('receipt-fee-value', '2,00');
    await type('receipt-fee-basis', 'Contrato');
    await type('receipt-fee-evidence', 'Extrato');
    await type('receipt-fee-reason', 'Nova conferência');
    await send();
    await waitFor(() => expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(2));
  });
});

describe('a provider batch that was registered or refused', () => {
  const provider = (n: number) => ({
    id: `63000000-0000-4000-8000-00000000000${n}`,
    version: 1,
    name: `PIX ${n}`,
    externalIdentity: `pix-${n}`,
    bankAccountId: '63000000-0000-4000-8000-000000000004',
    instrument: 'Pix',
    brand: 'PIX',
    delayDays: 1,
    businessDays: true,
  });
  const rows = [claim(1, '2026-10-30T00:00:00'), claim(2, '2026-10-31T00:00:00')];
  const batchServer = () => {
    const state = {
      providers: () => response([provider(1), provider(2)]),
      version: 4,
      claim: (): Response => response({ version: state.version, outstandingValue: 11 }),
      send: (): Response =>
        response(
          {
            id: BATCH,
            externalIdentity: 'L1',
            grossAmount: 11,
            feeUnknown: true,
            plannedArrivalOn: '2026-10-28',
            receivables: [],
            bankReceipt: receiptAt(1, 0),
          },
          201,
        ),
    };
    const open = () =>
      setup((path, init) => {
        if (path === '/card-provider') return state.providers();
        if (path === '/report/upcoming-settlements') return response(envelope(rows, 1, 2));
        if (path.startsWith('/receivable/')) return state.claim();
        if (path.startsWith('/transaction/')) return response({ version: 7 });
        if (path === '/card-settlement' && init.method === 'POST') return state.send();
        return undefined;
      });
    return { state, open };
  };
  const fill = async (n: number) => {
    await press('settlement-provider');
    await press(`settlement-provider-option-${provider(n).id}`);
    await press(`settlement-select-${rows[0]!.transactionId}`);
    await type('settlement-identity', `L${n}`);
  };
  const send = async () => {
    await press('settlement-submit');
    await press('settlement-dialog-confirm');
  };

  it('another provider can be used after a batch was registered', async () => {
    const { open } = batchServer();
    const r = await open();
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await fill(1);
    await send();
    await screen.findByTestId('settlement-result');
    await fill(2);
    await send();
    await waitFor(() => expect(writes(r, '/card-settlement')).toHaveLength(2));
  });

  it('the provider chosen again keeps the claims; another one asks before they leave', async () => {
    const { open } = batchServer();
    const r = await open();
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await fill(1);
    await type(`settlement-gross-${rows[0]!.transactionId}`, '5,00');
    const gross = () => screen.queryByTestId(`settlement-gross-${rows[0]!.transactionId}`);
    await press('settlement-provider');
    await press(`settlement-provider-option-${provider(1).id}`);
    expect(gross()?.props.value).toBe('5,00');
    expect(screen.queryByTestId('settlement-provider-dialog-confirm')).toBeNull();
    await press('settlement-provider');
    await press(`settlement-provider-option-${provider(2).id}`);
    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Voltar' })));
    expect(gross()?.props.value).toBe('5,00');
    expect(screen.getByTestId('settlement-provider')).toHaveTextContent(/PIX 1/);
    await press('settlement-provider');
    await press(`settlement-provider-option-${provider(2).id}`);
    await press('settlement-provider-dialog-confirm');
    await waitFor(() => expect(gross()).toBeNull());
    expect(screen.getByTestId('settlement-provider')).toHaveTextContent(/PIX 2/);
    // What is not of the provider stays.
    expect(screen.getByTestId('settlement-identity').props.value).toBe('L1');
  });

  it('a conflict asks for the selection to be read again, keeping what was typed', async () => {
    const { state, open } = batchServer();
    state.send = () => response({ errorMessages: ['Um recebível mudou.'] }, 409);
    const r = await open();
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await fill(1);
    await type(`settlement-gross-${rows[0]!.transactionId}`, '5,00');
    await send();
    await screen.findByTestId('settlement-changed');
    expect(disabled('settlement-submit')).toBe(true);
    state.version = 9;
    await press('settlement-reload');
    await waitFor(() => expect(screen.queryByTestId('settlement-changed')).toBeNull());
    await send();
    await waitFor(() => expect(writes(r, '/card-settlement')).toHaveLength(2));
    expect(writes(r, '/card-settlement')[1]!.body.items).toEqual([
      expect.objectContaining({ expectedVersion: 9, grossAmount: 5 }),
    ]);
  });

  it('a claim taken out after a conflict, and another chosen, need no reading again', async () => {
    const { state, open } = batchServer();
    const accepted = state.send;
    state.send = () => response({ errorMessages: ['Um recebível mudou.'] }, 409);
    const r = await open();
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await fill(1);
    await send();
    await screen.findByTestId('settlement-changed');
    await press(`settlement-remove-${rows[0]!.transactionId}`);
    await waitFor(() => expect(screen.queryByTestId('settlement-changed')).toBeNull());
    await press(`settlement-select-${rows[1]!.transactionId}`);
    state.send = accepted;
    await send();
    await screen.findByTestId('settlement-result');
    expect(writes(r, '/card-settlement')[1]!.body.items).toEqual([
      expect.objectContaining({ transactionId: rows[1]!.transactionId }),
    ]);
  });

  it('a selection that could not be read again stays as it was, and nothing is sent', async () => {
    const { state, open } = batchServer();
    state.send = () => response({ errorMessages: ['Um recebível mudou.'] }, 409);
    const r = await open();
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await fill(1);
    await send();
    await screen.findByTestId('settlement-changed');
    state.claim = unavailable;
    await press('settlement-reload');
    await screen.findByTestId('settlement-item-error');
    expect(disabled('settlement-submit')).toBe(true);
    expect(screen.getByTestId('settlement-review')).toBeTruthy();
    // A claim that no longer enters is taken out from wherever it is listed.
    await press(`settlement-remove-${rows[0]!.transactionId}`);
    await waitFor(() => expect(screen.queryByTestId('settlement-review')).toBeNull());
  });

  it('providers that could not be read are not said to be none', async () => {
    const { state, open } = batchServer();
    state.providers = unavailable;
    const r = await open();
    await mount(r, 'card-settlement', '/relatorios/lotes');
    await screen.findByTestId('settlement-providers-error');
    await act(async () => fireEvent.press(screen.getByTestId('settlement-provider')));
    expect(screen.queryByText('Nenhum provedor configurado')).toBeNull();
  });
});

/** The screen under one continuing session: another screen covers it, and it comes back later. */
async function visit(
  r: Rig,
  destination: ReportSurfaceKey,
  path: string,
  params: Record<string, string>,
) {
  let show: (shown: boolean) => void = () => undefined;
  const expose = (set: (shown: boolean) => void) => {
    show = set;
  };
  function Visit() {
    const [shown, setShown] = useState(true);
    mockEffect(() => expose(setShown), []);
    return shown ? <ReportSurface destination={destination} /> : null;
  }
  // A shell of an earlier test is never the one this test drives.
  shellHandle.current = null;
  mockPath = path;
  mockParams = params;
  renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <Visit />
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
  await waitFor(() =>
    expect(r.engine.getSnapshot()).toMatchObject({ status: 'branch', writesPaused: false }),
  );
  return {
    leave: () => act(async () => show(false)),
    back: () => act(async () => show(true)),
  };
}

describe('a command pressed twice, or whose record the device could not read', () => {
  it('a second press while it is being sent sends nothing and does not end the wait', async () => {
    const answer = deferred<Response>();
    const r = await setup((path, init) => {
      if (path === `/bank-receipt/${RECEIPT}`) return response(receiptAt(3, 1));
      if (path === '/card-settlement/fee-evidence' && init.method === 'POST') return answer.promise;
      return undefined;
    });
    await openFeeEditor(r);
    await press('receipt-fee-submit');
    const confirm = await screen.findByTestId('receipt-fee-dialog-confirm');
    await act(async () => {
      fireEvent.press(confirm);
      fireEvent.press(confirm);
    });
    await waitFor(() => expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(1));
    await settle();
    expect(disabled('receipt-fee-submit')).toBe(true);
    expect(writes(r, '/card-settlement/fee-evidence')).toHaveLength(1);
    await act(async () => answer.resolve(response(receiptAt(3, 2), 201)));
    await screen.findByTestId('receipt-evidence-saved');
  });

  it('a kept operation the device could not read is read again when asked', async () => {
    const mock = nativeDeviceStore.getItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    let readable = false;
    mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (!readable && key.startsWith('loto.operation.')) throw new Error('device busy');
      return original(key, ...rest);
    });
    try {
      const r = await setup((path) =>
        path === `/bank-receipt/${RECEIPT}` ? response(receiptAt(3, 1)) : undefined,
      );
      await mount(r, 'bank-receipt', `/relatorios/recebimentos/${RECEIPT}`, { id: RECEIPT });
      await screen.findByTestId('receipt-fee-storage');
      expect(screen.queryByTestId('receipt-fee-start')).toBeNull();
      readable = true;
      await press('receipt-fee-storage-retry');
      await screen.findByTestId('receipt-fee-start');
      expect(screen.queryByTestId('receipt-fee-storage')).toBeNull();
    } finally {
      mock.mockImplementation(original);
    }
  });
});

describe('a command still on the way when its screen is left and opened again', () => {
  const movement = {
    id: '68000000-0000-4000-8000-000000000001',
    kind: 'BankFee',
    bankTransactionId: '68000000-0000-4000-8000-000000000002',
    sourceTransactionId: null,
    bankReceipt: receiptAt(1, 0),
  };
  const commands = [
    {
      name: 'a fee evidence',
      destination: 'bank-receipt',
      path: `/relatorios/recebimentos/${RECEIPT}`,
      params: { id: RECEIPT },
      endpoint: '/card-settlement/fee-evidence',
      fill: async () => {
        await press('receipt-fee-start');
        await type('receipt-fee-value', '1,50');
        await type('receipt-fee-basis', 'Contrato PIX');
        await type('receipt-fee-evidence', 'Extrato do provedor');
        await type('receipt-fee-reason', 'Taxa conferida');
        await press('receipt-fee-submit');
        await press('receipt-fee-dialog-confirm');
      },
      intent: 'receipt-fee',
      kept: 'receipt-fee-kept',
      confirmed: receiptAt(3, 2),
      done: 'receipt-evidence-saved',
    },
    {
      name: 'a bank movement',
      destination: 'bank-movement',
      path: '/relatorios/movimentos-bancarios',
      params: {},
      endpoint: '/bank-movement',
      fill: async () => {
        await press('movement-kind-BankFee');
        await press('movement-bank');
        await press(`movement-bank-option-${ACCOUNT}`);
        await press('movement-bank-type');
        await press('movement-bank-type-option-67000000-0000-4000-8000-000000000002');
        await press('movement-operator');
        await press(`movement-operator-option-${userId}`);
        await type('movement-amount', '100');
        await type('movement-evidence', 'Extrato do dia');
        await press('movement-observed');
        await press('movement-submit');
        await press('movement-dialog-confirm');
      },
      intent: 'movement-intent',
      kept: 'movement-kept',
      confirmed: movement,
      done: 'movement-result',
    },
    {
      name: 'a provider batch',
      destination: 'card-settlement',
      path: '/relatorios/lotes',
      params: {},
      endpoint: '/card-settlement',
      fill: async () => {
        await press('settlement-provider');
        await press(`settlement-provider-option-${PROVIDER}`);
        await press(`settlement-select-${claim(1, '').transactionId}`);
        await type('settlement-identity', 'LOTE-1');
        await press('settlement-submit');
        await press('settlement-dialog-confirm');
      },
      intent: 'settlement-intent',
      kept: 'settlement-kept',
      confirmed: {
        id: BATCH,
        externalIdentity: 'LOTE-1',
        grossAmount: 11,
        feeUnknown: true,
        plannedArrivalOn: '2026-10-28',
        receivables: [],
        bankReceipt: receiptAt(1, 0),
      },
      done: 'settlement-result',
    },
  ] as const;
  type Command = (typeof commands)[number];
  /** The command sent with its answer held. */
  const sending = async (command: Command) => {
    const answer = deferred<Response>();
    const lists: Readonly<Record<string, unknown>> = {
      '/account': {
        accounts: [
          { id: ACCOUNT, name: 'Banco', type: 'BankAccount' },
          { id: '67000000-0000-4000-8000-000000000001', name: 'Cofre', type: 'Safe' },
        ],
      },
      '/operator': { operators: [{ id: userId, name: 'Ana' }] },
      '/transaction-type': {
        items: [
          {
            id: '67000000-0000-4000-8000-000000000002',
            name: 'Tarifa',
            active: true,
            categoryId: '67000000-0000-4000-8000-000000000003',
            systemRole: null,
            financialClass: 'OperatingExpenseAndLoss',
            settlementInstrument: 'None',
            monthlyFinancialRole: 'None',
            requiresTabAccountAndClient: false,
          },
        ],
      },
      '/category': {
        items: [
          { id: '67000000-0000-4000-8000-000000000003', name: 'Saídas', defaultDirection: 'Out' },
        ],
      },
      '/card-provider': [
        {
          id: PROVIDER,
          version: 1,
          name: 'PIX Teste',
          externalIdentity: 'pix-teste',
          bankAccountId: ACCOUNT,
          instrument: 'Pix',
          brand: 'PIX',
          delayDays: 1,
          businessDays: true,
        },
      ],
      [`/bank-receipt/${RECEIPT}`]: receiptAt(3, 1),
    };
    const r = await setup((path, init) => {
      if (path === command.endpoint && init.method === 'POST') return answer.promise;
      if (path === '/report/upcoming-settlements')
        return response(envelope([claim(1, '2026-10-30T00:00:00')], 1, 1));
      if (path.startsWith('/receivable/')) return response({ version: 4, outstandingValue: 11 });
      if (path.startsWith('/transaction/')) return response({ version: 7 });
      return path in lists ? response(lists[path]) : undefined;
    });
    const at = await visit(r, command.destination, command.path, { ...command.params });
    await command.fill();
    await waitFor(() => expect(writes(r, command.endpoint)).toHaveLength(1));
    await settle();
    return { r, answer, at };
  };
  /** The command sent with its answer held, its screen left, and opened again before the answer. */
  const returned = async (command: Command) => {
    const { r, answer, at } = await sending(command);
    await at.leave();
    await at.back();
    await settle();
    // It is not said to be unknown, and nothing of it can be typed or sent again.
    expect(screen.queryByTestId(`${command.intent}-uncertain`)).toBeNull();
    expect(screen.queryByTestId(command.kept)).toBeNull();
    return { r, answer };
  };

  it.each(commands)(
    '$name: registered while its text cannot leave the device, it is shown as sent, never as unsent',
    async (c) => {
      const { r, answer, at } = await sending(c);
      const removal = nativeDeviceStore.removeItem as jest.Mock;
      const original = removal.getMockImplementation()!;
      removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (key.startsWith('loto.draft.')) throw new Error('device busy');
        return original(key, ...rest);
      });
      try {
        await act(async () => answer.resolve(response(c.confirmed, 201)));
        await screen.findByTestId(c.done);
        await settle();
      } finally {
        removal.mockImplementation(original);
      }
      expect(await kept()).toHaveLength(1);
      await at.leave();
      await at.back();
      await settle();
      // Whether it was registered is known on the server: it goes back only once that was checked.
      await waitFor(() =>
        expect(screen.queryByTestId(c.kept) ?? screen.queryByTestId(`${c.kept}-sent`)).toBeTruthy(),
      );
      expect(screen.queryByTestId(c.kept)).toBeNull();
      expect(disabled(`${c.kept}-sent-restore`)).toBe(true);
      await press(`${c.kept}-sent-unregistered`);
      expect(disabled(`${c.kept}-sent-restore`)).toBe(false);
      await press(`${c.kept}-sent-discard`);
      await settle();
      expect(await kept()).toEqual([]);
      expect(writes(r, c.endpoint)).toHaveLength(1);
    },
  );

  it('a bank movement whose text cannot be marked as sent is not sent', async () => {
    const lists: Readonly<Record<string, unknown>> = {
      '/account': { accounts: [{ id: ACCOUNT, name: 'Banco', type: 'BankAccount' }] },
      '/operator': { operators: [{ id: userId, name: 'Ana' }] },
      '/transaction-type': {
        items: [
          {
            id: '67000000-0000-4000-8000-000000000002',
            name: 'Tarifa',
            active: true,
            categoryId: '67000000-0000-4000-8000-000000000003',
            systemRole: null,
            financialClass: 'OperatingExpenseAndLoss',
            settlementInstrument: 'None',
            monthlyFinancialRole: 'None',
            requiresTabAccountAndClient: false,
          },
        ],
      },
      '/category': {
        items: [
          { id: '67000000-0000-4000-8000-000000000003', name: 'Saídas', defaultDirection: 'Out' },
        ],
      },
    };
    const r = await setup((path, init) => {
      if (path === '/bank-movement' && init.method === 'POST') return response(movement, 201);
      return path in lists ? response(lists[path]) : undefined;
    });
    await mount(r, 'bank-movement', '/relatorios/movimentos-bancarios');
    await press('movement-kind-BankFee');
    await press('movement-bank');
    await press(`movement-bank-option-${ACCOUNT}`);
    await press('movement-bank-type');
    await press('movement-bank-type-option-67000000-0000-4000-8000-000000000002');
    await press('movement-operator');
    await press(`movement-operator-option-${userId}`);
    await type('movement-amount', '100');
    await type('movement-evidence', 'Extrato do dia');
    await press('movement-observed');
    await settle();
    // The device can neither keep the text marked as sent nor let go of the copy it holds.
    const write = nativeDeviceStore.setItem as jest.Mock;
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const removing = removal.getMockImplementation()!;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device full');
      return writing(key, ...rest);
    });
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device full');
      return removing(key, ...rest);
    });
    try {
      await press('movement-submit');
      await press('movement-dialog-confirm');
      await waitFor(() =>
        expect(
          screen.queryByTestId('movement-intent-refused') ??
            screen.queryByTestId('movement-result'),
        ).toBeTruthy(),
      );
    } finally {
      write.mockImplementation(writing);
      removal.mockImplementation(removing);
    }
    expect(writes(r, '/bank-movement')).toHaveLength(0);
    await screen.findByText(/este dispositivo não conseguiu marcar o texto como enviado/);
    // Once the device works again, the same text is sent.
    await press('movement-submit');
    await press('movement-dialog-confirm');
    await screen.findByTestId('movement-result');
    expect(writes(r, '/bank-movement')).toHaveLength(1);
  });

  it.each(commands)('$name: its confirmation is shown, and it is not offered again', async (c) => {
    const { r, answer } = await returned(c);
    await act(async () => answer.resolve(response(c.confirmed, 201)));
    await screen.findByTestId(c.done);
    await settle();
    expect(screen.queryByTestId(c.kept)).toBeNull();
    expect(await kept()).toEqual([]);
    expect(writes(r, c.endpoint)).toHaveLength(1);
  });

  it.each(commands)('$name: its refusal is shown, and what was typed is offered', async (c) => {
    const { r, answer } = await returned(c);
    await act(async () => answer.resolve(response({ errorMessages: ['Recusado agora.'] }, 400)));
    await screen.findByText('Recusado agora.');
    await screen.findByTestId(c.kept);
    expect(writes(r, c.endpoint)).toHaveLength(1);
  });

  it('a bank movement whose verification is refused stays unknown, closed and not offered', async () => {
    const answers: Answer[] = [];
    const lists: Readonly<Record<string, unknown>> = {
      '/account': { accounts: [{ id: ACCOUNT, name: 'Banco', type: 'BankAccount' }] },
      '/operator': { operators: [{ id: userId, name: 'Ana' }] },
      '/transaction-type': {
        items: [
          {
            id: '67000000-0000-4000-8000-000000000002',
            name: 'Tarifa',
            active: true,
            categoryId: '67000000-0000-4000-8000-000000000003',
            systemRole: null,
            financialClass: 'OperatingExpenseAndLoss',
            settlementInstrument: 'None',
            monthlyFinancialRole: 'None',
            requiresTabAccountAndClient: false,
          },
        ],
      },
      '/category': {
        items: [
          { id: '67000000-0000-4000-8000-000000000003', name: 'Saídas', defaultDirection: 'Out' },
        ],
      },
    };
    const r = await setup((path, init) => {
      if (path === '/bank-movement' && init.method === 'POST') {
        const next = answers.shift();
        if (!next) throw new TypeError('Network request failed');
        return next;
      }
      return path in lists ? response(lists[path]) : undefined;
    });
    await mount(r, 'bank-movement', '/relatorios/movimentos-bancarios');
    await commands[1].fill();
    await screen.findByTestId('movement-intent-uncertain');
    answers.push(response({ errorMessages: ['Muitas tentativas.'] }, 429, { 'retry-after': '30' }));
    await press('movement-intent-retry');
    await screen.findByText(/A verificação foi recusada; o resultado da operação original/);
    await screen.findByText('Verifique de novo depois de 30 s.');
    expect(screen.queryByTestId('movement-intent-refused')).toBeNull();
    expect(screen.queryByTestId('movement-kept')).toBeNull();
    expect(screen.getByTestId('movement-evidence').props.editable).toBe(false);
    const keys = writes(r, '/bank-movement').map(
      (c) => (c as unknown as { headers: Record<string, string> }).headers['idempotency-key'],
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  /** A bank movement typed and confirmed in its dialog, whose POST answers come from `answers`. */
  const movementSent = async (answers: Answer[]) => {
    const lists: Readonly<Record<string, unknown>> = {
      '/account': { accounts: [{ id: ACCOUNT, name: 'Banco', type: 'BankAccount' }] },
      '/operator': { operators: [{ id: userId, name: 'Ana' }] },
      '/transaction-type': {
        items: [
          {
            id: '67000000-0000-4000-8000-000000000002',
            name: 'Tarifa',
            active: true,
            categoryId: '67000000-0000-4000-8000-000000000003',
            systemRole: null,
            financialClass: 'OperatingExpenseAndLoss',
            settlementInstrument: 'None',
            monthlyFinancialRole: 'None',
            requiresTabAccountAndClient: false,
          },
        ],
      },
      '/category': {
        items: [
          { id: '67000000-0000-4000-8000-000000000003', name: 'Saídas', defaultDirection: 'Out' },
        ],
      },
    };
    const r = await setup((path, init) => {
      if (path === '/bank-movement' && init.method === 'POST') {
        const next = answers.shift();
        if (!next) throw new TypeError('Network request failed');
        return next;
      }
      return path in lists ? response(lists[path]) : undefined;
    });
    await mount(r, 'bank-movement', '/relatorios/movimentos-bancarios');
    await commands[1].fill();
    return r;
  };
  const operationKeys = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((k) => k.startsWith('loto.operation.'));

  it('a verification the device cannot read leaves the movement unknown, with its verification', async () => {
    const r = await movementSent([]);
    await screen.findByTestId('movement-intent-uncertain');
    const read = nativeDeviceStore.getItem as jest.Mock;
    const original = read.getMockImplementation()!;
    read.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.operation.')) throw new Error('device busy');
      return original(key, ...rest);
    });
    try {
      await press('movement-intent-retry');
      await waitFor(() =>
        expect(
          screen.queryByText(/A verificação não saiu deste dispositivo/) ??
            screen.queryByTestId('movement-intent-refused'),
        ).toBeTruthy(),
      );
    } finally {
      read.mockImplementation(original);
    }
    expect(screen.queryByTestId('movement-intent-refused')).toBeNull();
    expect(screen.getByTestId('movement-intent-uncertain')).toBeTruthy();
    expect(screen.getByTestId('movement-intent-retry')).toBeTruthy();
    expect(writes(r, '/bank-movement')).toHaveLength(1);
    expect(await operationKeys()).toHaveLength(1);
  });

  it('a movement answered 201 without a body stays unknown, and is verified with its own key', async () => {
    const answers: Answer[] = [new Response('', { status: 201 })];
    const r = await movementSent(answers);
    await waitFor(() => expect(writes(r, '/bank-movement')).toHaveLength(1));
    await settle();
    // Without what it registered, the answer is no receipt: the key stays for the verification.
    expect(await operationKeys()).toHaveLength(1);
    expect(screen.getByTestId('movement-intent-uncertain')).toBeTruthy();
    answers.push(response(movement, 201));
    await press('movement-intent-retry');
    await screen.findByTestId('movement-result');
    const keys = writes(r, '/bank-movement').map(
      (c) => (c as unknown as { headers: Record<string, string> }).headers['idempotency-key'],
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it.each(commands)('$name: a lost answer is verified, not offered again', async (c) => {
    const { answer } = await returned(c);
    await act(async () => answer.reject(new TypeError('Network request failed')));
    await screen.findByTestId(`${c.intent}-uncertain`);
    await settle();
    expect(screen.queryByTestId(c.kept)).toBeNull();
  });

  it('the pairs of a statement: their confirmation is shown on the import opened again', async () => {
    const answer = deferred<Response>();
    const r = await setup(
      reconciliation(
        () => response(proposalsOf(1)),
        () => answer.promise,
      ),
    );
    const at = await visit(r, 'bank-statement', '/relatorios/conciliacao', {
      importId: importOf(1),
    });
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
    await press('statement-confirm');
    await press('statement-confirm-dialog-confirm');
    await waitFor(() => expect(writes(r, '/bank-statement/confirm')).toHaveLength(1));
    await at.leave();
    await at.back();
    await settle();
    expect(screen.queryByTestId('statement-confirm-intent-uncertain')).toBeNull();
    await act(async () =>
      answer.resolve(response({ matchIds: ['66000000-0000-4000-8000-000000000001'] })),
    );
    await screen.findByTestId('statement-matched');
    expect(screen.queryByTestId('statement-review')).toBeNull();
  });
});

describe('the decision over an imported statement', () => {
  const open = (r: Rig, params: Record<string, string> = {}) =>
    mount(r, 'bank-statement', '/relatorios/conciliacao', { importId: importOf(1), ...params });
  const choosePair = async () => {
    await press('statement-propose');
    await press(`statement-proposal-${proposalOf(1)}`);
  };

  it('is found again on the way back from a proposed receipt, on the line it was opened from', async () => {
    const r = await setup(reconciliation(() => response(proposalsOf(1))));
    const at = await visit(r, 'bank-statement', '/relatorios/conciliacao', {
      importId: importOf(1),
    });
    await choosePair();
    await typeDate('statement-posted-on', '05/10/2026');
    await press(`statement-open-receipt-${proposalOf(1)}`);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    // The address takes the line it was opened from; that is no receipt to read.
    expect(mockRouter.setParams).toHaveBeenCalledWith({ row: lineOf(1), focus: lineOf(1) });
    await at.leave();
    expect(screen.queryByTestId('statement-title')).toBeNull();
    await at.back();
    await screen.findByTestId(`statement-selected-${proposalOf(1)}`);
    expect(screen.getByTestId('statement-posted-on').props.value).toBe('05/10/2026');
    expect(writes(r, '/bank-statement/propose')).toHaveLength(1);
    expect(r.calls.filter((c) => c.path === `/bank-receipt/${lineOf(1)}`)).toHaveLength(0);
    expect(screen.queryByTestId('statement-context')).toBeNull();
    // Only in memory: no proposal, version or fingerprint is written to the device.
    expect((await keptValues()).join()).not.toContain('f'.repeat(64));
    await press('statement-confirm');
    await press('statement-confirm-dialog-confirm');
    await waitFor(() => expect(writes(r, '/bank-statement/confirm')).toHaveLength(1));
  });

  it.each([
    ['another statement to import', () => press('statement-new'), {}],
    [
      'another statement by its identifier',
      async () => {
        await type('import-by-id-input', importOf(2));
        await press('import-by-id-open');
      },
      { importId: importOf(2) },
    ],
  ] as const)('is found again after %s', async (_, leave, address) => {
    const r = await setup(reconciliation(() => response(proposalsOf(1))));
    await open(r);
    await choosePair();
    await screen.findByTestId('statement-review');
    // The address follows a moment later than the press, as the router changes it.
    mockRouter.setParams.mockImplementationOnce(() => undefined);
    await leave();
    await settle();
    await readdress({ ...address });
    await waitFor(() => expect(screen.queryByTestId('statement-review')).toBeNull());
    await readdress({ importId: importOf(1) });
    await screen.findByTestId(`statement-selected-${proposalOf(1)}`);
    expect(writes(r, '/bank-statement/propose')).toHaveLength(1);
  });

  it('opens over the receipt it was asked for, whatever line it returns to', async () => {
    const r = await setup(reconciliation(() => undefined));
    await open(r, { receiptId: RECEIPT, row: lineOf(1), focus: lineOf(1) });
    await screen.findByTestId('statement-context-receipt');
    expect(r.calls.some((c) => c.path === `/bank-receipt/${lineOf(1)}`)).toBe(false);
  });

  it('another role or branch does not find it', async () => {
    const r = await setup(reconciliation(() => response(proposalsOf(1))));
    const at = await visit(r, 'bank-statement', '/relatorios/conciliacao', {
      importId: importOf(1),
    });
    await choosePair();
    await at.leave();
    r.role('Admin');
    await act(async () => {
      await r.engine.refresh({ selfContext: true });
    });
    await screen.findByTestId(`statement-line-${lineOf(1)}`);
    await screen.findByText(/Propostas ainda não pedidas/);
    expect(screen.queryByTestId('statement-review')).toBeNull();
  });

  it('confirmed after the screen was left, is not offered again', async () => {
    const answer = deferred<Response>();
    const r = await setup(
      reconciliation(
        () => response(proposalsOf(1)),
        () => answer.promise,
      ),
    );
    const at = await visit(r, 'bank-statement', '/relatorios/conciliacao', {
      importId: importOf(1),
    });
    await choosePair();
    await press('statement-confirm');
    await press('statement-confirm-dialog-confirm');
    await waitFor(() => expect(writes(r, '/bank-statement/confirm')).toHaveLength(1));
    await at.leave();
    await act(async () =>
      answer.resolve(response({ matchIds: ['66000000-0000-4000-8000-000000000001'] })),
    );
    await settle();
    await at.back();
    await screen.findByTestId(`statement-line-${lineOf(1)}`);
    await settle();
    expect(screen.queryByTestId('statement-review')).toBeNull();
    expect(screen.queryByTestId('statement-confirm-intent-uncertain')).toBeNull();
  });

  it.each([
    ['its line was confirmed by someone else', 'line'],
    ['its receipt changed', 'receipt'],
  ])('is not sent once %s', async (_, what) => {
    let changed = false;
    const base = reconciliation(() => response(proposalsOf(1)));
    const r = await setup((path, init) => {
      if (changed && what === 'line' && path === `/bank-statement/${importOf(1)}`) {
        const now = statementOf(1);
        return response({ ...now, lines: [{ ...now.lines[0], matched: true }] });
      }
      if (changed && what === 'receipt' && path === `/bank-receipt/${RECEIPT}`)
        return response(receiptAt(4, 2));
      return base(path, init);
    });
    await open(r);
    await choosePair();
    await press('statement-confirm');
    await screen.findByTestId('statement-confirm-dialog-confirm');
    changed = true;
    await refocused();
    await screen.findByTestId('statement-overtaken');
    expect(disabled('statement-confirm-dialog-confirm')).toBe(true);
    await act(async () => screen.UNSAFE_getByType(ConfirmDialog).props.onConfirm());
    expect(writes(r, '/bank-statement/confirm')).toHaveLength(0);
    // The pair stays readable.
    expect(screen.getByTestId(`statement-selected-${proposalOf(1)}`)).toBeTruthy();
  });

  it.each([
    ['429', 429, false],
    ['403', 403, false],
    ['400 (a locked posting date)', 400, false],
    ['409', 409, true],
  ])('answered %s, says whether the pairs are out of date', async (_, status, stale) => {
    const r = await setup(
      reconciliation(
        () => response(proposalsOf(1)),
        () => response({ errorMessages: ['Recusado.'] }, status),
      ),
    );
    await open(r);
    await choosePair();
    await press('statement-confirm');
    await press('statement-confirm-dialog-confirm');
    await screen.findByTestId('statement-confirm-intent-refused');
    expect(screen.queryByTestId('statement-stale') !== null).toBe(stale);
    expect(screen.getByTestId(`statement-selected-${proposalOf(1)}`)).toBeTruthy();
  });

  it('a lost answer offers no reading that would settle nothing', async () => {
    const r = await setup(
      reconciliation(() => {
        throw new TypeError('Network request failed');
      }),
    );
    await open(r);
    await press('statement-propose');
    await screen.findByTestId('statement-propose-command-uncertain');
    expect(screen.queryByTestId('statement-propose-command-reread')).toBeNull();
    expect(screen.getByTestId('statement-propose-command-retry')).toBeTruthy();
  });

  it('a file is not imported over an identity that could not be read again', async () => {
    let readable = true;
    const base = reconciliation(() => undefined);
    const r = await setup((path, init) =>
      !readable && path === '/bank-statement/account-binding' ? unavailable() : base(path, init),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { accountId: ACCOUNT });
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///app/cache/x.ofx', name: 'x.ofx', size: 3 }],
    });
    await press('statement-pick');
    await screen.findByTestId('statement-picked');
    readable = false;
    await refocused();
    await screen.findByTestId('statement-binding-error');
    expect(disabled('statement-import')).toBe(true);
    readable = true;
    await refocused();
    await waitFor(() => expect(disabled('statement-import')).toBe(false));
  });

  it('an import answered after the screen was left changes no other screen’s address', async () => {
    const held = deferred<Response>();
    const r = await setup((path, init) =>
      path === '/bank-statement/import' && init.method === 'POST'
        ? held.promise
        : reconciliation(() => undefined)(path, init),
    );
    await mount(r, 'bank-statement', '/relatorios/conciliacao', { accountId: ACCOUNT });
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///app/cache/x.ofx', name: 'x.ofx', size: 3 }],
    });
    await press('statement-pick');
    await press('statement-import');
    await waitFor(() => expect(writes(r, '/bank-statement/import')).toHaveLength(1));
    screen.unmount();
    mockRouter.setParams.mockClear();
    await act(async () => held.resolve(response(statementOf(1), 201)));
    await settle();
    expect(mockRouter.setParams).not.toHaveBeenCalled();
  });
});

describe('what is typed stays on the device until it is registered or given up', () => {
  const accounts = {
    accounts: [
      { id: ACCOUNT, name: 'Banco', type: 'BankAccount' },
      { id: '67000000-0000-4000-8000-000000000001', name: 'Cofre', type: 'Safe' },
    ],
  };
  const lists: Readonly<Record<string, unknown>> = {
    '/account': accounts,
    '/operator': { operators: [{ id: userId, name: 'Ana' }] },
    '/transaction-type': { items: [] },
    '/category': { items: [] },
    [`/bank-receipt/${RECEIPT}`]: receiptAt(3, 1),
    '/card-provider': [],
    '/bank-statement/account-binding': [],
  };
  const forms = [
    {
      name: 'the fee evidence of a receipt',
      destination: 'bank-receipt',
      path: `/relatorios/recebimentos/${RECEIPT}`,
      params: { id: RECEIPT },
      start: 'receipt-fee-start',
      field: 'receipt-fee-reason',
      notice: 'receipt-fee-kept',
    },
    {
      name: 'a bank movement',
      destination: 'bank-movement',
      path: '/relatorios/movimentos-bancarios',
      params: {},
      start: null,
      field: 'movement-evidence',
      notice: 'movement-kept',
    },
    {
      name: 'a new provider',
      destination: 'card-settlement',
      path: '/relatorios/lotes',
      params: {},
      start: 'settlement-provider-new',
      field: 'provider-name',
      notice: 'settlement-provider-kept',
    },
    {
      name: 'the identity of a statement',
      destination: 'bank-statement',
      path: '/relatorios/conciliacao',
      params: { accountId: ACCOUNT },
      start: null,
      field: 'statement-bankid',
      notice: 'statement-identity-kept',
    },
  ] as const;
  const open = (r: Rig, form: (typeof forms)[number]) =>
    mount(r, form.destination, form.path, { ...form.params });
  const ready = () => setup((path) => (path in lists ? response(lists[path]) : undefined));

  it.each(forms)('$name: found again, restored only when asked, and never sent', async (form) => {
    const r = await ready();
    await open(r, form);
    if (form.start) await press(form.start);
    await type(form.field, 'Texto digitado');
    await settle();
    screen.unmount();
    await open(r, form);
    await screen.findByTestId(form.notice);
    // Nothing is filled in by itself.
    expect(screen.queryByTestId(form.field)?.props.value ?? '').toBe('');
    await press(`${form.notice}-restore`);
    expect((await screen.findByTestId(form.field)).props.value).toBe('Texto digitado');
    expect(screen.queryByTestId(form.notice)).toBeNull();
    // Still on the device: it is registered or given up later, not by being restored.
    await settle();
    expect(await kept()).toHaveLength(1);
    expect(r.calls.filter((c) => c.method !== 'GET' && !/^\/(user|branch)/.test(c.path))).toEqual(
      [],
    );
  });

  it.each(forms)('$name: given up, it is not offered again', async (form) => {
    const r = await ready();
    await open(r, form);
    if (form.start) await press(form.start);
    await type(form.field, 'Texto digitado');
    await settle();
    screen.unmount();
    await open(r, form);
    await press(`${form.notice}-discard`);
    await settle();
    expect(await kept()).toEqual([]);
    screen.unmount();
    await open(r, form);
    await settle();
    expect(screen.queryByTestId(form.notice)).toBeNull();
  });

  it.each(forms)('$name: another role is not offered it', async (form) => {
    const r = await ready();
    await open(r, form);
    if (form.start) await press(form.start);
    await type(form.field, 'Texto digitado');
    await settle();
    screen.unmount();
    r.role('Member');
    await r.engine.refresh({ selfContext: true });
    renderThemed(
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <ReportSurface destination={form.destination} />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>,
    );
    await screen.findByText('Seu perfil não tem acesso a este destino.');
    await settle();
    expect(screen.queryByTestId(form.notice)).toBeNull();
    expect(await kept()).toHaveLength(1);
  });

  it.each(forms)('$name: a device that cannot keep it says so', async (form) => {
    const r = await ready();
    await open(r, form);
    if (form.start) await press(form.start);
    const mock = nativeDeviceStore.setItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('disk full');
      return original(key, ...rest);
    });
    try {
      await type(form.field, 'Texto digitado');
      await screen.findByText(
        'Não foi possível guardar as alterações neste dispositivo. Mantenha esta tela aberta.',
      );
      expect(screen.getByTestId(form.field).props.value).toBe('Texto digitado');
    } finally {
      mock.mockImplementation(original);
    }
    // Once it can, the latest text is the one kept.
    await type(form.field, 'Texto corrigido');
    await settle();
    expect((await keptValues()).join()).toContain('Texto corrigido');
    expect(screen.queryByText(/Não foi possível guardar as alterações/)).toBeNull();
  });

  it.each(forms)('$name: no other text starts over it before it is decided', async (form) => {
    const r = await ready();
    await open(r, form);
    if (form.start) await press(form.start);
    await type(form.field, 'Texto digitado');
    await settle();
    screen.unmount();
    await open(r, form);
    await screen.findByTestId(form.notice);
    expect(screen.queryByTestId(form.start ?? form.field)).toBeNull();
    await press(`${form.notice}-discard`);
    await screen.findByTestId(form.start ?? form.field);
  });

  const LEAVE_WAITING = 'Guardando o texto digitado…';
  const LEAVE_UNKEPT = 'Sair sem o texto digitado?';
  /** The screen went: replaced, back to an origin, or under another one. */
  const left = () =>
    mockRouter.replace.mock.calls.length +
    mockRouter.dismissTo.mock.calls.length +
    mockRouter.push.mock.calls.length;
  /** The device's draft writes wait for the test, then do what it says. */
  const holdWrites = () => {
    const mock = nativeDeviceStore.setItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    const device = deferred<'write' | 'fail'>();
    mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.') && (await device.promise) === 'fail')
        throw new Error('disk full');
      return original(key, ...rest);
    });
    return {
      decide: (outcome: 'write' | 'fail') => act(async () => device.resolve(outcome)),
      restore: () => mock.mockImplementation(original),
    };
  };

  it.each(forms)(
    '$name: leaving while its newest text cannot be written asks; staying keeps it, giving it up leaves nothing kept',
    async (form) => {
      const r = await ready();
      await open(r, form);
      if (form.start) await press(form.start);
      await type(form.field, 'Texto');
      await settle();
      expect(await kept()).toHaveLength(1);
      const writes = holdWrites();
      try {
        await type(form.field, 'Texto digitado');
        await settle();
        void shellHandle.current!.back();
        await screen.findByText(LEAVE_WAITING);
        expect(left()).toBe(0);
        await writes.decide('fail');
        await screen.findByText(LEAVE_UNKEPT);
        await press('leave-stay');
        await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
        await settle();
        expect(left()).toBe(0);
        expect(screen.getByTestId(form.field).props.value).toBe('Texto digitado');
        void shellHandle.current!.back();
        await screen.findByText(LEAVE_UNKEPT);
        await press('leave-discard');
        await waitFor(() => expect(left()).toBe(1));
        await settle();
        // Given up: not even the text this visit kept before stays on the device.
        expect(await kept()).toEqual([]);
        expect(
          r.calls.filter((c) => c.method !== 'GET' && !/^\/(user|branch)/.test(c.path)),
        ).toEqual([]);
      } finally {
        writes.restore();
      }
    },
  );

  it.each(forms)(
    '$name: leaving waits for its newest text to be written, then goes without a question',
    async (form) => {
      const r = await ready();
      await open(r, form);
      if (form.start) await press(form.start);
      const writes = holdWrites();
      try {
        await type(form.field, 'Texto digitado');
        await settle();
        void shellHandle.current!.back();
        await settle();
        expect(left()).toBe(0);
        await writes.decide('write');
        await waitFor(() => expect(left()).toBe(1));
        expect(screen.queryByText(LEAVE_UNKEPT)).toBeNull();
        expect((await keptValues()).join()).toContain('Texto digitado');
      } finally {
        writes.restore();
      }
    },
  );

  /** Another screen covers the form with a text in it, under the same session. */
  const leftOpen = async (form: (typeof forms)[number], text = 'Texto digitado') => {
    const r = await ready();
    const at = await visit(r, form.destination, form.path, { ...form.params });
    if (form.start) await press(form.start);
    await type(form.field, text);
    return { r, at };
  };

  it.each(forms)(
    '$name: nothing starts over it while the access is still checked',
    async (form) => {
      const { r, at } = await leftOpen(form);
      await settle();
      await at.leave();
      const checked = deferred<void>();
      r.intercept(async (path) => {
        if (path === '/user/profile') await checked.promise;
        return path in lists ? response(lists[path]) : undefined;
      });
      await at.back();
      await settle();
      expect(screen.queryByTestId(form.start ?? form.field)).toBeNull();
      await act(async () => checked.resolve());
      await press(`${form.notice}-restore`);
      expect((await screen.findByTestId(form.field)).props.value).toBe('Texto digitado');
    },
  );

  it.each(forms)('$name: a return while it is still being kept finds the latest', async (form) => {
    const { at } = await leftOpen(form);
    await settle();
    const mock = nativeDeviceStore.setItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    const slow = deferred<void>();
    mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) await slow.promise;
      return original(key, ...rest);
    });
    try {
      await type(form.field, 'Texto corrigido');
      await at.leave();
      await at.back();
      await settle();
      expect(screen.queryByTestId(form.notice)).toBeNull();
      await act(async () => slow.resolve());
      await press(`${form.notice}-restore`);
      expect((await screen.findByTestId(form.field)).props.value).toBe('Texto corrigido');
    } finally {
      mock.mockImplementation(original);
    }
  });

  it.each(forms)('$name: a device that cannot read it says so, and reads again', async (form) => {
    const { at } = await leftOpen(form);
    await settle();
    await at.leave();
    const mock = nativeDeviceStore.getItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device busy');
      return original(key, ...rest);
    });
    try {
      await at.back();
      await screen.findByTestId(`${form.notice}-problem`);
      expect(screen.queryByTestId(form.start ?? form.field)).toBeNull();
    } finally {
      mock.mockImplementation(original);
    }
    await press(`${form.notice}-reread`);
    await press(`${form.notice}-restore`);
    expect((await screen.findByTestId(form.field)).props.value).toBe('Texto digitado');
  });

  it.each(forms)('$name: a copy that is not its text is said, and only discarded', async (form) => {
    const { at } = await leftOpen(form);
    await settle();
    await at.leave();
    const [key] = await kept();
    const stored = JSON.parse((await nativeDeviceStore.getItem(key!))!);
    stored.value.input = { another: 'form' };
    await nativeDeviceStore.setItem(key!, JSON.stringify(stored));
    await at.back();
    await screen.findByText('O texto guardado neste dispositivo não pôde ser validado.');
    expect(screen.queryByTestId(form.start ?? form.field)).toBeNull();
    expect(screen.queryByTestId(`${form.notice}-restore`)).toBeNull();
    await press(`${form.notice}-discard`);
    await screen.findByTestId(form.start ?? form.field);
    await settle();
    expect(await kept()).toEqual([]);
  });

  it('a provider whose verification is refused stays unknown, and is verified with its own key', async () => {
    const answers: Answer[] = [];
    const r = await setup((path, init) => {
      if (path === '/card-provider' && init.method === 'POST') {
        const next = answers.shift();
        if (!next) throw new TypeError('Network request failed');
        return next;
      }
      return path in lists ? response(lists[path]) : undefined;
    });
    await visit(r, 'card-settlement', '/relatorios/lotes', {});
    await press('settlement-provider-new');
    await type('provider-name', 'PIX Teste');
    await type('provider-identity', 'pix-teste');
    await type('provider-brand', 'PIX');
    await type('provider-delay', '1');
    await press('provider-instrument');
    await press('provider-instrument-option-Pix');
    await press('provider-bank');
    await press(`provider-bank-option-${ACCOUNT}`);
    await press('provider-submit');
    await screen.findByTestId('provider-command-uncertain');
    answers.push(response({ errorMessages: ['Muitas tentativas.'] }, 429));
    await press('provider-command-retry');
    await waitFor(() =>
      expect(
        screen.queryByText(/A verificação foi recusada/) ??
          screen.queryByTestId('provider-command-error'),
      ).toBeTruthy(),
    );
    // Refused before the server looked the key up, it says nothing of the first request.
    expect(screen.queryByTestId('provider-command-error')).toBeNull();
    expect(screen.getByTestId('provider-command-uncertain')).toBeTruthy();
    answers.push(response({ id: PROVIDER, version: 1, name: 'PIX Teste' }, 201));
    await press('provider-command-retry');
    await waitFor(() => expect(writes(r, '/card-provider')).toHaveLength(3));
    const keys = writes(r, '/card-provider').map(
      (c) => (c as unknown as { headers: Record<string, string> }).headers['idempotency-key'],
    );
    expect(new Set(keys).size).toBe(1);
  });

  const UNKEPT_TEXT =
    'Não foi possível guardar as alterações neste dispositivo. Mantenha esta tela aberta.';
  /** From now on the device writes (`setItem`) or removes (`removeItem`) none of the forms' texts. */
  const stopDevice = (kind: 'setItem' | 'removeItem') => {
    const mock = nativeDeviceStore[kind] as jest.Mock;
    const original = mock.getMockImplementation()!;
    mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) throw new Error('device full');
      return original(key, ...rest);
    });
    return () => mock.mockImplementation(original);
  };

  it.each(forms)(
    '$name: given up when leaving while it could not be kept, nothing says it is missing, even when what was kept cannot go',
    async (form) => {
      const r = await ready();
      await open(r, form);
      if (form.start) await press(form.start);
      await type(form.field, 'Texto');
      await settle();
      expect(await kept()).toHaveLength(1);
      const writing = stopDevice('setItem');
      let removing = () => undefined as void;
      try {
        await type(form.field, 'Texto digitado');
        await screen.findByText(UNKEPT_TEXT);
        void shellHandle.current!.back();
        await screen.findByText(LEAVE_UNKEPT);
        removing = stopDevice('removeItem');
        await press('leave-discard');
        await waitFor(() => expect(left()).toBe(1));
        await settle();
        expect(screen.queryByText(UNKEPT_TEXT)).toBeNull();
      } finally {
        writing();
        removing();
      }
    },
  );

  /** A new provider filled in on its screen; its create is answered with `answer`. */
  const fillProvider = async (answer: Promise<Response>) => {
    const r = await setup((path, init) => {
      if (path === '/card-provider' && init.method === 'POST') return answer;
      return path in lists ? response(lists[path]) : undefined;
    });
    await mount(r, 'card-settlement', '/relatorios/lotes', {});
    await press('settlement-provider-new');
    await type('provider-name', 'PIX Teste');
    await type('provider-identity', 'pix-teste');
    await type('provider-brand', 'PIX');
    await type('provider-delay', '1');
    await press('provider-instrument');
    await press('provider-instrument-option-Pix');
    await press('provider-bank');
    await press(`provider-bank-option-${ACCOUNT}`);
    await settle();
    return r;
  };
  /** What is typed next cannot be written; leaving asks, and the person gives it up. */
  const giveUpUnwritten = async () => {
    await type('provider-name', 'PIX Teste 2');
    await screen.findByText(UNKEPT_TEXT);
    void shellHandle.current!.back();
    await screen.findByText(LEAVE_UNKEPT);
    await press('leave-discard');
    await waitFor(() => expect(left()).toBe(1));
    await settle();
  };

  it('a new provider given up when leaving, sent from its screen while the device cannot mark it, is sent without saying it is missing', async () => {
    const answer = deferred<Response>();
    const r = await fillProvider(answer.promise);
    const writing = stopDevice('setItem');
    try {
      await giveUpUnwritten();
      await press('provider-submit');
      await waitFor(() => expect(writes(r, '/card-provider')).toHaveLength(1));
      await settle();
      expect(screen.queryByText(UNKEPT_TEXT)).toBeNull();
    } finally {
      writing();
    }
    await act(async () =>
      answer.resolve(response({ id: PROVIDER, version: 1, name: 'PIX Teste 2' }, 201)),
    );
    await settle();
  });

  it('a new provider given up when leaving, sent from its screen while the device can neither mark nor remove it, sends nothing and says only that', async () => {
    const answer = deferred<Response>();
    const r = await fillProvider(answer.promise);
    const writing = stopDevice('setItem');
    let removing = () => undefined as void;
    try {
      await giveUpUnwritten();
      removing = stopDevice('removeItem');
      await press('provider-submit');
      expect(await screen.findByTestId('provider-command-unsaved')).toHaveTextContent(
        /Nada foi enviado/,
      );
      await settle();
      expect(writes(r, '/card-provider')).toHaveLength(0);
      expect(screen.queryByText(UNKEPT_TEXT)).toBeNull();
    } finally {
      writing();
      removing();
    }
  });

  describe('a provider being created when its screen is left and opened again', () => {
    const creating = async () => {
      const answer = deferred<Response>();
      const r = await setup((path, init) => {
        if (path === '/card-provider' && init.method === 'POST') return answer.promise;
        return path in lists ? response(lists[path]) : undefined;
      });
      const at = await visit(r, 'card-settlement', '/relatorios/lotes', {});
      await press('settlement-provider-new');
      await type('provider-name', 'PIX Teste');
      await type('provider-identity', 'pix-teste');
      await type('provider-brand', 'PIX');
      await type('provider-delay', '1');
      await press('provider-instrument');
      await press('provider-instrument-option-Pix');
      await press('provider-bank');
      await press(`provider-bank-option-${ACCOUNT}`);
      await press('provider-submit');
      await waitFor(() => expect(writes(r, '/card-provider')).toHaveLength(1));
      await settle();
      await at.leave();
      await at.back();
      // It was sent and its answer has not arrived: whether it will be registered is not known yet,
      // so it is neither offered as unsent nor taken back, even after a check of the providers.
      await waitFor(() =>
        expect(
          screen.queryByTestId('settlement-provider-kept') ??
            screen.queryByTestId('settlement-provider-kept-sent'),
        ).toBeTruthy(),
      );
      expect(screen.queryByTestId('settlement-provider-kept')).toBeNull();
      expect(screen.queryByTestId('settlement-provider-kept-sent-restore')).toBeNull();
      expect(screen.getByTestId('settlement-provider-kept-sent')).toHaveTextContent(
        /Um envio deste formulário ainda não terminou/,
      );
      return { r, answer };
    };

    it('is not taken back while it is being sent, and not offered once it is registered', async () => {
      const { r, answer } = await creating();
      await act(async () =>
        answer.resolve(response({ id: PROVIDER, version: 1, name: 'PIX Teste' }, 201)),
      );
      await screen.findByTestId('settlement-provider-new');
      expect(screen.queryByTestId('settlement-provider-kept-sent')).toBeNull();
      await settle();
      expect(await kept()).toEqual([]);
      expect(writes(r, '/card-provider')).toHaveLength(1);
    });

    it('registered, it is not offered while what was sent is being removed', async () => {
      const { r, answer } = await creating();
      const removal = nativeDeviceStore.removeItem as jest.Mock;
      const original = removal.getMockImplementation()!;
      const gate = deferred<void>();
      removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (key.startsWith('loto.draft.')) await gate.promise;
        return original(key, ...rest);
      });
      try {
        await act(async () =>
          answer.resolve(response({ id: PROVIDER, version: 1, name: 'PIX Teste' }, 201)),
        );
        await settle();
        expect(screen.queryByTestId('settlement-provider-kept-sent-restore')).toBeNull();
        expect(screen.queryByTestId('settlement-provider-kept-restore')).toBeNull();
        await act(async () => gate.resolve());
      } finally {
        removal.mockImplementation(original);
      }
      await waitFor(() => expect(screen.queryByTestId('settlement-provider-kept-sent')).toBeNull());
      expect(writes(r, '/card-provider')).toHaveLength(1);
    });

    it('refused, it is offered again as the unsent text it is', async () => {
      const { answer } = await creating();
      await act(async () => answer.resolve(response({ errorMessages: ['Recusado.'] }, 400)));
      await screen.findByTestId('settlement-provider-kept-restore');
      expect(screen.queryByTestId('settlement-provider-kept-sent')).toBeNull();
    });

    it('refused, and then not read again, it stays protected until the device is read', async () => {
      const { r, answer } = await creating();
      // Once what was sent is unsent again on the device, the device can no longer be read.
      const read = nativeDeviceStore.getItem as jest.Mock;
      const reading = read.getMockImplementation()!;
      const write = nativeDeviceStore.setItem as jest.Mock;
      const writing = write.getMockImplementation()!;
      let unreadable = false;
      write.mockImplementation(async (key: string, value: string, ...rest: unknown[]) => {
        const done = await writing(key, value, ...rest);
        if (key.startsWith('loto.draft.') && !('sent' in JSON.parse(value).value))
          unreadable = true;
        return done;
      });
      read.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (unreadable && key.startsWith('loto.draft.')) throw new Error('device unavailable');
        return reading(key, ...rest);
      });
      try {
        await act(async () => answer.resolve(response({ errorMessages: ['Recusado.'] }, 400)));
        await screen.findByTestId('settlement-provider-kept-reread');
        expect(unreadable).toBe(true);
        await settle();
        // Nothing starts over the refused text while it could not be read.
        expect(screen.queryByTestId('settlement-provider-new')).toBeNull();
        expect(screen.queryByTestId('provider-name')).toBeNull();
        expect(screen.queryByTestId('settlement-provider-kept-restore')).toBeNull();
      } finally {
        read.mockImplementation(reading);
        write.mockImplementation(writing);
      }
      // It is still on the device, unsent, and offered once the device is read again.
      const values = await keptValues();
      expect(values).toHaveLength(1);
      const left = JSON.parse(values[0]!).value;
      expect(left).toMatchObject({ input: { name: 'PIX Teste' } });
      expect('sent' in left).toBe(false);
      await press('settlement-provider-kept-reread');
      await screen.findByTestId('settlement-provider-kept-restore');
      expect(writes(r, '/card-provider')).toHaveLength(1);
    });

    it.each(['read again', 'given up'] as const)(
      'refused, and then read as a text it cannot validate, it stays protected until it is %s',
      async (then) => {
        const { r, answer } = await creating();
        // Once what was sent is unsent again on the device, the device answers with what it cannot validate.
        const read = nativeDeviceStore.getItem as jest.Mock;
        const reading = read.getMockImplementation()!;
        const write = nativeDeviceStore.setItem as jest.Mock;
        const writing = write.getMockImplementation()!;
        let corrupt = false;
        write.mockImplementation(async (key: string, value: string, ...rest: unknown[]) => {
          const done = await writing(key, value, ...rest);
          if (key.startsWith('loto.draft.') && !('sent' in JSON.parse(value).value)) corrupt = true;
          return done;
        });
        read.mockImplementation(async (key: string, ...rest: unknown[]) => {
          const raw = await reading(key, ...rest);
          return corrupt && raw !== null && key.startsWith('loto.draft.') ? '{not json' : raw;
        });
        try {
          await act(async () => answer.resolve(response({ errorMessages: ['Recusado.'] }, 400)));
          await waitFor(() => expect(corrupt).toBe(true));
          await settle();
          await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
          // Nothing starts over the refused text while it could not be validated.
          expect(screen.queryByTestId('settlement-provider-new')).toBeNull();
          expect(screen.queryByTestId('provider-name')).toBeNull();
          expect(screen.queryByTestId('settlement-provider-kept-restore')).toBeNull();
          expect(screen.getByTestId('settlement-provider-kept-discard')).toBeTruthy();
        } finally {
          read.mockImplementation(reading);
          write.mockImplementation(writing);
        }
        // It is still on the device, unsent, and offered once the device is read again.
        const values = await keptValues();
        expect(values).toHaveLength(1);
        const left = JSON.parse(values[0]!).value;
        expect(left).toMatchObject({ input: { name: 'PIX Teste' } });
        expect('sent' in left).toBe(false);
        // Read again, or given up once it reads again (it is not removed unseen): it is offered.
        await press(
          then === 'read again'
            ? 'settlement-provider-kept-reread'
            : 'settlement-provider-kept-discard',
        );
        await screen.findByTestId('settlement-provider-kept-restore');
        expect(await keptValues()).toHaveLength(1);
        expect(writes(r, '/card-provider')).toHaveLength(1);
      },
    );

    // The reads of a copy after the answer (measured): each one, in turn, answers what cannot be parsed.
    it.each(upTo(3))(
      'registered after another provider was typed, it leaves that one, even when read %d of it cannot be parsed',
      async (nth) => {
        const answer = deferred<Response>();
        const r = await setup((path, init) => {
          if (path === '/card-provider' && init.method === 'POST') return answer.promise;
          return path in lists ? response(lists[path]) : undefined;
        });
        const names = async () =>
          (await keptValues()).map((value) => JSON.parse(value).value.input.name as string);
        const at = await visit(r, 'card-settlement', '/relatorios/lotes', {});
        await press('settlement-provider-new');
        await type('provider-name', 'PIX Teste');
        await type('provider-identity', 'pix-teste');
        await type('provider-brand', 'PIX');
        await type('provider-delay', '1');
        await press('provider-instrument');
        await press('provider-instrument-option-Pix');
        await press('provider-bank');
        await press(`provider-bank-option-${ACCOUNT}`);
        // The device cannot keep the text marked as sent: it is sent with no copy on the device.
        const write = nativeDeviceStore.setItem as jest.Mock;
        const writing = write.getMockImplementation()!;
        write.mockImplementation(async (key: string, value: string, ...rest: unknown[]) => {
          if (key.startsWith('loto.draft.') && 'sent' in JSON.parse(value).value)
            throw new Error('device full');
          return writing(key, value, ...rest);
        });
        try {
          await press('provider-submit');
          await waitFor(() => expect(writes(r, '/card-provider')).toHaveLength(1));
          await settle();
        } finally {
          write.mockImplementation(writing);
        }
        expect(await names()).toEqual([]);
        await at.leave();
        await at.back();
        // Another provider is typed, and kept on the device.
        await press('settlement-provider-new');
        await type('provider-name', 'Outro provedor');
        await waitFor(async () => expect(await names()).toEqual(['Outro provedor']));
        // The first one is registered, and one read of a copy answers what cannot be parsed.
        const device = deviceSteps();
        try {
          device.stop(nth, 'corrupt');
          await act(async () =>
            answer.resolve(response({ id: PROVIDER, version: 1, name: 'PIX Teste' }, 201)),
          );
          await settle();
          await settle();
        } finally {
          device.done();
        }
        expect(device.applied).toBe(true);
        await settle();
        // The provider typed after it is still on the device and on the screen.
        expect(await names()).toEqual(['Outro provedor']);
        expect(screen.getByTestId('provider-name').props.value).toBe('Outro provedor');
        expect(writes(r, '/card-provider')).toHaveLength(1);
      },
    );

    describe('with any one step of the device stopped after the answer', () => {
      /** Device steps after the answer (measured): any kind (held), reads that find a copy (unreadable). */
      const STEPS = {
        refused: { hold: 3, slow: 3, corrupt: 2 },
        registered: { hold: 4, slow: 4, corrupt: 1 },
      } as const;
      const pause = (ms: number) =>
        act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
      const texts = async () =>
        (await keptValues()).map((value) => {
          const { input, sent } = JSON.parse(value!).value;
          return { name: input.name as string, sent: sent !== undefined };
        });
      const cases = (['refused', 'registered'] as const).flatMap((outcome) =>
        (['hold', 'slow', 'corrupt'] as Stop[]).flatMap((how) =>
          upTo(STEPS[outcome][how]).map((nth) => [outcome, how, nth] as const),
        ),
      );
      it.each(cases)(
        '%s, %s step %d: the sent text is not lost nor started over, and the device keeps what is typed next',
        async (outcome, how, nth) => {
          const { r, answer } = await creating();
          const device = deviceSteps();
          try {
            device.stop(nth, how);
            await act(async () =>
              answer.resolve(
                outcome === 'refused'
                  ? response({ errorMessages: ['Recusado.'] }, 400)
                  : response({ id: PROVIDER, version: 1, name: 'PIX Teste' }, 201),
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
          if (screen.queryByTestId('settlement-provider-kept-reread')) {
            await press('settlement-provider-kept-reread');
            await settle();
          }
          const left = await texts();
          if (outcome === 'refused' || left.length > 0) {
            // The sent text is still there: refused, it is not lost; registered, it is never offered as
            // unsent. Nothing starts over it until the person decides.
            expect(left.map((text) => text.name)).toEqual(['PIX Teste']);
            if (outcome === 'registered') expect(left[0]!.sent).toBe(true);
            expect(screen.queryByTestId('settlement-provider-new')).toBeNull();
            expect(screen.queryByTestId('provider-name')).toBeNull();
            await press(
              screen.queryByTestId('settlement-provider-kept-sent-discard')
                ? 'settlement-provider-kept-sent-discard'
                : 'settlement-provider-kept-discard',
            );
            await settle();
            expect(await texts()).toEqual([]);
          }
          // A new provider: what is typed is what the device keeps.
          await press('settlement-provider-new');
          await type('provider-name', 'Outro');
          await pause(300);
          expect(await texts()).toEqual([{ name: 'Outro', sent: false }]);
          expect(writes(r, '/card-provider')).toHaveLength(1);
        },
      );
    });

    it('lost, it is shown as sent, and taken back only after the check', async () => {
      const { answer } = await creating();
      await act(async () => answer.reject(new TypeError('Network request failed')));
      await screen.findByTestId('settlement-provider-kept-sent-restore');
      expect(disabled('settlement-provider-kept-sent-restore')).toBe(true);
      await press('settlement-provider-kept-sent-unregistered');
      await press('settlement-provider-kept-sent-restore');
      await screen.findByTestId('provider-name');
    });
  });

  it('a fee evidence its receipt no longer takes is shown whole, and can be discarded', async () => {
    const r = await ready();
    await openFeeEditor(r);
    await settle();
    screen.unmount();
    r.intercept(async (path) =>
      path === `/bank-receipt/${RECEIPT}`
        ? response({ ...receiptAt(4, 1), status: 'Confirmed' })
        : undefined,
    );
    await mount(r, 'bank-receipt', `/relatorios/recebimentos/${RECEIPT}`, { id: RECEIPT });
    const left = await screen.findByTestId('receipt-fee-left');
    for (const typed of ['R$ 1,50', 'Contrato PIX', 'Extrato do provedor', 'Taxa conferida'])
      expect(left).toHaveTextContent(new RegExp(typed.replace('$', '\\$')));
    expect(screen.queryByTestId('receipt-fee-start')).toBeNull();
    await press('receipt-fee-left-discard');
    await settle();
    expect(await kept()).toEqual([]);
    expect(screen.queryByTestId('receipt-fee-left')).toBeNull();
  });

  it('an identity its account no longer takes is shown whole, and can be discarded', async () => {
    const r = await ready();
    await open(r, forms[3]);
    await type('statement-bankid', '341');
    await type('statement-acctid', '98765');
    await settle();
    screen.unmount();
    r.intercept(async (path) =>
      path === '/bank-statement/account-binding'
        ? response([binding])
        : path in lists
          ? response(lists[path])
          : undefined,
    );
    await open(r, forms[3]);
    const left = await screen.findByTestId('statement-identity-left');
    expect(left).toHaveTextContent(/341/);
    expect(left).toHaveTextContent(/98765/);
    await press('statement-identity-left-discard');
    await settle();
    expect(await kept()).toEqual([]);
  });

  it('the kind chosen again keeps what was typed, and another keeps what it also asks for', async () => {
    const r = await ready();
    await open(r, forms[1]);
    await press('movement-safe');
    await press('movement-safe-option-67000000-0000-4000-8000-000000000001');
    await press('movement-bank');
    await press(`movement-bank-option-${ACCOUNT}`);
    await type('movement-amount', '123,45');
    await type('movement-evidence', 'Malote 12');
    await press('movement-kind-SafeCollection');
    expect(screen.getByTestId('movement-amount').props.value).toBe('123,45');
    expect(screen.getByTestId('movement-evidence').props.value).toBe('Malote 12');
    expect(screen.getByTestId('movement-safe')).toHaveTextContent(/Cofre/);
    await press('movement-kind-BankFee');
    expect(screen.getByTestId('movement-amount').props.value).toBe('123,45');
    expect(screen.getByTestId('movement-evidence').props.value).toBe('Malote 12');
    expect(screen.getByTestId('movement-bank')).toHaveTextContent(/Banco/);
    // What only the other kind asks for, and what the person states of this one, start again.
    const observed = () =>
      screen.getByTestId('movement-observed').props.accessibilityState.checked as boolean;
    expect(observed()).toBe(false);
    await press('movement-observed');
    expect(observed()).toBe(true);
    await press('movement-kind-CaixaPrizeReimbursement');
    expect(observed()).toBe(false);
    expect(screen.getByTestId('movement-amount').props.value).toBe('123,45');
    await settle();
    expect(JSON.parse((await keptValues())[0]!).value.input).toMatchObject({
      kind: 'CaixaPrizeReimbursement',
      safeAccountId: null,
      bankTypeId: null,
      sourceTypeId: null,
      observed: false,
    });
  });

  it.each([
    {
      name: 'a fee evidence',
      fill: async (r: Rig) => {
        await openFeeEditor(r);
        await press('receipt-fee-submit');
        await press('receipt-fee-dialog-confirm');
        await screen.findByTestId('receipt-fee-uncertain');
      },
      fields: [
        'receipt-fee-value',
        'receipt-fee-basis',
        'receipt-fee-reason',
        'receipt-fee-occurred',
      ],
    },
    {
      name: 'a new provider',
      fill: async (r: Rig) => {
        await open(r, forms[2]);
        await press('settlement-provider-new');
        await type('provider-name', 'PIX Teste');
        await type('provider-identity', 'pix-teste');
        await type('provider-brand', 'PIX');
        await type('provider-delay', '1');
        await press('provider-instrument');
        await press('provider-instrument-option-Pix');
        await press('provider-bank');
        await press(`provider-bank-option-${ACCOUNT}`);
        await press('provider-submit');
        await screen.findByTestId('provider-command-uncertain');
      },
      fields: ['provider-name', 'provider-identity', 'provider-delay', 'provider-instrument'],
    },
    {
      name: 'the identity of a statement',
      fill: async (r: Rig) => {
        await open(r, forms[3]);
        await type('statement-bankid', '341');
        await type('statement-acctid', '12345');
        await press('statement-binding-submit');
        await screen.findByTestId('statement-binding-command-uncertain');
      },
      fields: ['statement-bankid', 'statement-acctid'],
    },
  ])('$name whose outcome is not known takes no other text', async ({ fill, fields }) => {
    const r = await setup((path, init) => {
      if (init.method === 'POST' && !/^\/(user|branch)\//.test(path))
        throw new TypeError('Network request failed');
      return path in lists ? response(lists[path]) : undefined;
    });
    await fill(r);
    // What is typed here would be dropped with the form once the write is confirmed.
    for (const field of fields) {
      const { editable, accessibilityState } = screen.getByTestId(field).props;
      expect(editable === false || accessibilityState?.disabled === true).toBe(true);
    }
  });

  it('a form put back to its start has nothing to keep', async () => {
    const r = await ready();
    await open(r, forms[1]);
    await press('movement-kind-BankFee');
    await settle();
    expect(await kept()).toEqual([]);
    await type('movement-evidence', 'Extrato');
    await settle();
    expect(await kept()).toHaveLength(1);
    await type('movement-evidence', '');
    await settle();
    expect(await kept()).toEqual([]);
  });

  it('a cancelled fee evidence leaves nothing on the device', async () => {
    const r = await ready();
    await openFeeEditor(r);
    await settle();
    expect(await kept()).toHaveLength(1);
    await act(async () => fireEvent.press(screen.getByText('Cancelar')));
    await settle();
    expect(await kept()).toEqual([]);
  });

  it('a registered fee evidence leaves nothing on the device', async () => {
    const r = await setup((path, init) => {
      if (path === `/bank-receipt/${RECEIPT}`) return response(receiptAt(3, 1));
      if (path === '/card-settlement/fee-evidence' && init.method === 'POST')
        return response(receiptAt(3, 2), 201);
      return undefined;
    });
    await openFeeEditor(r);
    await settle();
    // Never a version or an identifier of the batch: they are read again.
    expect((await keptValues()).join()).not.toMatch(/ersion|batchId/);
    await press('receipt-fee-submit');
    await press('receipt-fee-dialog-confirm');
    await screen.findByTestId('receipt-evidence-saved');
    await settle();
    expect(await kept()).toEqual([]);
  });

  describe('a batch being put together', () => {
    const provider = {
      id: PROVIDER,
      version: 1,
      name: 'PIX Teste',
      externalIdentity: 'pix-teste',
      bankAccountId: ACCOUNT,
      instrument: 'Pix',
      brand: 'PIX',
      delayDays: 1,
      businessDays: true,
    };
    const row = claim(1, '2026-10-30T00:00:00');
    const batch = async () => {
      const state = { version: 4, readable: true };
      const r = await setup((path, init) => {
        if (path === '/card-provider') return response([provider]);
        if (path === '/report/upcoming-settlements') return response(envelope([row], 1, 1));
        if (path.startsWith('/receivable/'))
          return state.readable
            ? response({ version: state.version, outstandingValue: 11 })
            : unavailable();
        if (path.startsWith('/transaction/')) return response({ version: 7 });
        if (path === '/card-settlement' && init.method === 'POST')
          return response({ errorMessages: ['Recusado.'] }, 400);
        return undefined;
      });
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await press('settlement-provider');
      await press(`settlement-provider-option-${PROVIDER}`);
      await press(`settlement-select-${row.transactionId}`);
      await type(`settlement-gross-${row.transactionId}`, '5,00');
      await type('settlement-identity', 'LOTE-1');
      await settle();
      screen.unmount();
      return { r, state };
    };

    it('a provider only looked at leaves nothing on the device', async () => {
      const r = await setup((path) => {
        if (path === '/card-provider') return response([provider]);
        if (path === '/report/upcoming-settlements') return response(envelope([row], 1, 1));
        return undefined;
      });
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await press('settlement-provider');
      await press(`settlement-provider-option-${PROVIDER}`);
      await screen.findByTestId(`settlement-claim-${row.transactionId}`);
      await settle();
      expect(await kept()).toEqual([]);
    });

    it('comes back with its claims read again, on the versions they have now', async () => {
      const { r, state } = await batch();
      expect((await keptValues()).join()).not.toMatch(/ersion/);
      state.version = 9;
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await press('settlement-kept-restore');
      await screen.findByTestId('settlement-review');
      expect(screen.getByTestId('settlement-identity').props.value).toBe('LOTE-1');
      await press('settlement-submit');
      await press('settlement-dialog-confirm');
      await waitFor(() => expect(writes(r, '/card-settlement')).toHaveLength(1));
      expect(writes(r, '/card-settlement')[0]!.body).toMatchObject({
        externalIdentity: 'LOTE-1',
        items: [{ transactionId: row.transactionId, expectedVersion: 9, grossAmount: 5 }],
      });
    });

    it('left unknown, is verified first and not offered again', async () => {
      const { r } = await batch();
      r.intercept(async (path, init) => {
        if (path === '/card-provider') return response([provider]);
        if (path === '/report/upcoming-settlements') return response(envelope([row], 1, 1));
        if (path.startsWith('/receivable/')) return response({ version: 4, outstandingValue: 11 });
        if (path.startsWith('/transaction/')) return response({ version: 7 });
        if (path === '/card-settlement' && init.method === 'POST')
          throw new TypeError('Network request failed');
        return undefined;
      });
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await press('settlement-kept-restore');
      await screen.findByTestId('settlement-review');
      await press('settlement-submit');
      await press('settlement-dialog-confirm');
      await screen.findByTestId('settlement-intent-uncertain');
      await settle();
      screen.unmount();
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await screen.findByTestId('settlement-intent-uncertain');
      await settle();
      expect(screen.queryByTestId('settlement-kept')).toBeNull();
    });

    it('nothing starts over it while the access is still checked', async () => {
      const { r } = await batch();
      const at = await visit(r, 'card-settlement', '/relatorios/lotes', {});
      await screen.findByTestId('settlement-kept');
      await at.leave();
      const checked = deferred<void>();
      r.intercept(async (path) => {
        if (path === '/user/profile') await checked.promise;
        if (path === '/card-provider') return response([provider]);
        if (path === '/report/upcoming-settlements') return response(envelope([row], 1, 1));
        if (path.startsWith('/receivable/')) return response({ version: 4, outstandingValue: 11 });
        if (path.startsWith('/transaction/')) return response({ version: 7 });
        return undefined;
      });
      await at.back();
      await screen.findByTestId(`settlement-provider-${PROVIDER}`);
      await settle();
      expect(screen.queryByTestId('settlement-provider')).toBeNull();
      await act(async () => checked.resolve());
      await press('settlement-kept-restore');
      await screen.findByTestId('settlement-review');
      expect(screen.getByTestId('settlement-identity').props.value).toBe('LOTE-1');
    });

    it('what is typed while its claims are read again keeps them on the device', async () => {
      const { r } = await batch();
      const answer = deferred<Response>();
      r.intercept(async (path) => {
        if (path === '/card-provider') return response([provider]);
        if (path === '/report/upcoming-settlements') return response(envelope([row], 1, 1));
        if (path.startsWith('/receivable/')) return answer.promise;
        if (path.startsWith('/transaction/')) return response({ version: 7 });
        return undefined;
      });
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await press('settlement-kept-restore');
      await type('settlement-identity', 'LOTE-2');
      await settle();
      const [text] = await keptValues();
      expect(text).toContain('LOTE-2');
      expect(text).toContain(row.transactionId);
      await act(async () => answer.resolve(response({ version: 4, outstandingValue: 11 })));
      await screen.findByTestId('settlement-review');
      expect(screen.queryByTestId('settlement-unread')).toBeNull();
    });

    it('is not sent while a claim of it has not been read, and takes it chosen by hand', async () => {
      const other = claim(2, '2026-10-31T00:00:00');
      const { r, state } = await batch();
      state.readable = false;
      const served = async (path: string) => {
        if (path === '/card-provider') return response([provider]);
        if (path === '/report/upcoming-settlements') return response(envelope([row, other], 1, 2));
        if (path.startsWith('/receivable/'))
          return state.readable || !path.endsWith(row.transactionId)
            ? response({ version: 4, outstandingValue: 11 })
            : unavailable();
        if (path.startsWith('/transaction/')) return response({ version: 7 });
        return undefined;
      };
      r.intercept(served);
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await press('settlement-kept-restore');
      await screen.findByTestId('settlement-unread');
      await press(`settlement-select-${other.transactionId}`);
      await screen.findByTestId(`settlement-gross-${other.transactionId}`);
      expect(disabled('settlement-submit')).toBe(true);
      // Chosen by hand, it comes with the amount that was typed for it, and only once.
      state.readable = true;
      await press(`settlement-select-${row.transactionId}`);
      const gross = await screen.findByTestId(`settlement-gross-${row.transactionId}`);
      expect(gross.props.value).toBe('5,00');
      expect(screen.queryByTestId('settlement-unread')).toBeNull();
      await settle();
      const text = JSON.parse((await keptValues())[0]!);
      expect(text.value.input.items).toHaveLength(2);
      expect(disabled('settlement-submit')).toBe(false);
    });

    it('a claim that could not be read waits, stays on the device, and is not sent', async () => {
      const { r, state } = await batch();
      state.readable = false;
      await mount(r, 'card-settlement', '/relatorios/lotes');
      await press('settlement-kept-restore');
      await screen.findByTestId('settlement-unread');
      expect(screen.queryByTestId('settlement-review')).toBeNull();
      expect(disabled('settlement-submit')).toBe(true);
      await type('settlement-identity', 'LOTE-2');
      await settle();
      expect((await keptValues()).join()).toContain(row.transactionId);
      state.readable = true;
      await press('settlement-unread-read');
      await screen.findByTestId('settlement-review');
      expect(screen.queryByTestId('settlement-unread')).toBeNull();
    });
  });
});
