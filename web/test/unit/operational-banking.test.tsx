// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, type ApiRequestOptions, type ResponseBankReceiptJson } from '@loto/api';
import { BankReceipt } from '@/components/operations/bank-receipt';
import { BankingWorkspace } from '@/components/operations/banking-workspace';
import { SessionBatch } from '@/components/operations/session-batch';
import { installMatchMedia } from './support/format-double';

const fixture = vi.hoisted(() => ({
  role: 'Manager',
  receipt: null as ResponseBankReceiptJson | null,
  receiptRead: vi.fn(),
  approve: vi.fn(),
  fee: vi.fn(),
  review: vi.fn(),
  history: vi.fn(),
  movement: vi.fn(),
}));
vi.mock('@/client/session/session-provider', () => ({
  scopeExitEvent: 'operation-exit',
  useSession: () => ({
    snapshot: { branch: { id: 'branch', role: fixture.role }, user: { userId: 'manager' } },
    writesPaused: false,
  }),
}));
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));
vi.mock('@loto/api/queries', () => ({
  useGetBankReceiptReceiptId: () => {
    fixture.receiptRead();
    return { data: { data: fixture.receipt }, isError: false, isFetching: false };
  },
}));
vi.mock('@loto/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@loto/api')>()),
  getSessionSessionIdReview: (...args: unknown[]) => fixture.review(...args),
  getSessionSessionIdHistory: (...args: unknown[]) => fixture.history(...args),
  postSessionApproveDay: (...args: unknown[]) => fixture.approve(...args),
  postCardSettlementFeeEvidence: (...args: unknown[]) => fixture.fee(...args),
  postBankMovement: (...args: unknown[]) => fixture.movement(...args),
}));
vi.mock('@/client/mutations/use-idempotent-operation', () => ({
  useIdempotentOperation: <P, R>(config: {
    send: (payload: P, key: string, options: ApiRequestOptions) => Promise<R>;
  }) => ({
    ready: true,
    durable: true,
    record: null,
    storageProblem: null,
    discard: vi.fn(),
    submit: async (payload: P) => {
      try {
        return { kind: 'confirmed', result: await config.send(payload, 'original-key', {}) };
      } catch (error) {
        return {
          kind: 'failed',
          failure: { kind: 'conflict', messages: (error as ApiError).errorMessages },
          record: { everUncertain: false },
        };
      }
    },
  }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  fixture.role = 'Manager';
  installMatchMedia(false);
  fixture.receipt = {
    id: 'receipt',
    version: 33,
    bankAccountId: 'bank',
    bankAccountName: 'Banco',
    sourceKind: 'ProviderSettlement',
    status: 'Pending',
    occurredOn: '2026-11-14',
    postedOn: '2026-11-14',
    amount: 100,
    returnedAmount: 0,
    expectedAmount: 100,
    grossAllocatedAmount: 100,
    feeUnknown: true,
    feeEvidenceVersion: 4,
    feeEvidenceHistory: [],
    cardBatchId: 'batch',
    observedNetAmount: 97,
    isDebit: false,
    createdByUserId: 'manager',
    createdAt: '2026-11-14T10:00:00Z',
    allocations: [],
  };
  fixture.review.mockImplementation(async (id: string) => ({
    data: {
      id,
      version: id === 'one' ? 14 : 25,
      count: { submittedAttemptId: null },
      accountName: 'Caixa',
      recordedByUserName: 'Ana',
      submittedByUserName: 'Ana',
      allowedActions: { canApprove: true, canApproveAsSingleManager: false },
    },
  }));
  fixture.history.mockResolvedValue({
    data: { isHistoryComplete: true, isCustodyHistoryComplete: true },
  });
  fixture.approve.mockResolvedValue({ data: { sessions: [] } });
  fixture.fee.mockResolvedValue({
    data: {
      ...fixture.receipt,
      version: 34,
      confirmedFee: 0,
      feeUnknown: false,
      feeEvidenceVersion: 5,
    },
  });
});
afterEach(cleanup);
function mount(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

it('refuses banking and receipt reads before mounting management hooks for a Member', () => {
  fixture.role = 'Member';
  mount(
    <>
      <BankingWorkspace today="2026-11-14" />
      <BankReceipt id="receipt" today="2026-11-14" />
    </>,
  );
  expect(fixture.receiptRead).not.toHaveBeenCalled();
  expect(fixture.movement).not.toHaveBeenCalled();
  expect(screen.getAllByText('Seu perfil não permite acessar esta página.')).toHaveLength(2);
});
it('keeps unknown fees unknown and submits explicit zero evidence against the exact receipt chain', async () => {
  mount(<BankReceipt id="receipt" today="2026-11-14" />);
  const label = screen.getByText('Taxa confirmada', { exact: true });
  expect(label.nextElementSibling?.textContent).toBe('Não informado');
  fireEvent.change(screen.getByLabelText('Taxa explicitamente confirmada (incluindo zero)'), {
    target: { value: '0' },
  });
  for (const [label, value] of [
    ['Base da evidência', 'Extrato do provedor'],
    ['Evidência', 'Comprovante sintético'],
    ['Motivo da revisão', 'Taxa zero confirmada'],
  ])
    fireEvent.change(screen.getByLabelText(label!), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar evidência da taxa' }));
  await waitFor(() => expect(fixture.fee).toHaveBeenCalledTimes(1));
  expect(fixture.fee.mock.calls[0]![0]).toMatchObject({
    batchId: 'batch',
    receiptVersion: 33,
    expectedFeeEvidenceVersion: 4,
    confirmedFee: 0,
    observedNetAmount: undefined,
  });
  expect(fixture.movement).not.toHaveBeenCalled();
});
it('posts one atomic batch with the exact fetched session versions', async () => {
  mount(<SessionBatch ids={['one', 'two']} accountName="Caixa" />);
  fireEvent.click(screen.getByRole('button', { name: 'Aprovar dia do caixa' }));
  const confirm = await screen.findByRole('button', {
    name: 'Confirmar aprovação dos turnos exibidos',
  });
  await waitFor(() => expect(confirm.getAttribute('aria-disabled')).toBeNull());
  fireEvent.click(confirm);
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  expect(fixture.approve.mock.calls[0]![0]).toEqual({
    sessions: [
      { sessionId: 'one', version: 14 },
      { sessionId: 'two', version: 25 },
    ],
    mode: 'Independent',
    reason: null,
  });
  expect(fixture.approve.mock.calls[0]![1]).toEqual({ 'Idempotency-Key': 'original-key' });
});
it('disables the entire batch when any required history read is incomplete', async () => {
  fixture.history.mockResolvedValue({
    data: { isHistoryComplete: false, isCustodyHistoryComplete: false },
  });
  mount(<SessionBatch ids={['one', 'two']} accountName="Caixa" />);
  fireEvent.click(screen.getByRole('button', { name: 'Aprovar dia do caixa' }));
  await screen.findByText('Não foi possível verificar todos os turnos.');
  const confirm = screen.getByRole('button', { name: 'Confirmar aprovação dos turnos exibidos' });
  expect(confirm.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(confirm);
  expect(fixture.approve).not.toHaveBeenCalled();
});

it('refuses a batch when a submitted attempt cannot be found in its official history', async () => {
  fixture.review.mockImplementation(async (id: string) => ({
    data: {
      id,
      version: 20,
      accountName: 'Caixa',
      count: { submittedAttemptId: 'missing-attempt' },
      allowedActions: { canApprove: true },
    },
  }));
  mount(<SessionBatch ids={['one', 'two']} accountName="Caixa" />);
  fireEvent.click(screen.getByRole('button', { name: 'Aprovar dia do caixa' }));
  await screen.findByText('Não foi possível verificar todos os turnos.');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar aprovação dos turnos exibidos' }));
  expect(fixture.approve).not.toHaveBeenCalled();
});
