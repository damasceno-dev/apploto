// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ApiRequestOptions } from '@loto/api';
import { TransactionCreate } from '@/components/operations/transaction-ledger';

const fixture = vi.hoisted(() => ({
  active: true,
  create: vi.fn(),
  preview: vi.fn(),
  save: vi.fn(),
  clear: vi.fn(),
}));
vi.mock('@/client/session/session-provider', () => ({
  beforeGateEvent: 'before-gate',
  scopeExitEvent: 'scope-exit',
  useSession: () => ({
    snapshot: { branch: { id: 'branch', role: 'Member' }, user: { userId: 'user' } },
    writesPaused: false,
  }),
}));
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));
vi.mock('@/components/operations/use-operational-accounts', () => ({
  useOperationalAccounts: () => ({
    options: [{ value: 'cashbox', label: 'Caixa', type: 'Terminal', cashboxId: 'cashbox' }],
    isPending: false,
    isError: false,
  }),
}));
vi.mock('@/client/drafts/use-device-draft', () => ({
  useDeviceDraft: () => ({
    state: { status: 'loaded', result: { status: 'none' } },
    save: fixture.save,
    clear: fixture.clear,
  }),
}));
vi.mock('@loto/api/queries', () => ({
  useGetTransactionType: () => ({
    data: {
      data: {
        items: [
          {
            id: 'cash-type',
            name: 'Entrada',
            categoryName: 'Entradas',
            active: true,
            settlementInstrument: 'None',
          },
        ],
      },
    },
    isError: false,
    isPending: false,
  }),
  useGetClient: () => ({ data: { data: { clients: [] } }, isError: false }),
  useGetOperatorSelfContext: () => ({ data: { data: { operatorId: 'operator' } }, isError: false }),
  useGetOperator: () => ({ data: { data: { operators: [] } }, isError: false }),
  useGetSession: () => ({
    data: { data: { items: fixture.active ? [{ id: 'active-session', date: '2026-11-14' }] : [] } },
    isError: false,
    isFetching: false,
  }),
  useGetSessionOpeningProposal: () => ({
    data: {
      data: {
        accountId: 'cashbox',
        accountName: 'Caixa',
        isMissing: true,
        hasUnresolvedHistory: false,
        canStart: true,
        items: [{ productId: 'cash', productName: 'Dinheiro', value: null }],
      },
    },
    isError: false,
    isFetching: false,
  }),
}));
vi.mock('@loto/api', async (original) => ({
  ...(await original<typeof import('@loto/api')>()),
  postTransaction: (...args: unknown[]) => fixture.create(...args),
  postTransactionPreview: (...args: unknown[]) => fixture.preview(...args),
}));
vi.mock('@/client/mutations/use-idempotent-operation', () => ({
  useIdempotentOperation: <P, R>(config: {
    send: (body: P, key: string, options: ApiRequestOptions) => Promise<R>;
  }) => ({
    ready: true,
    durable: true,
    record: null,
    storageProblem: null,
    discard: vi.fn(),
    submit: async (body: P) => ({
      kind: 'confirmed',
      result: await config.send(body, 'original-key', {}),
    }),
  }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  fixture.active = true;
  fixture.save.mockReturnValue({ ok: true });
  fixture.create.mockResolvedValue({ data: { id: 'created', sessionId: 'active-session' } });
  fixture.preview.mockResolvedValue({
    data: { impact: { receivableImpact: { rowAppearsInOpenReceivables: false } }, warnings: [] },
  });
});
afterEach(cleanup);
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TransactionCreate today="2026-11-14" accountId="cashbox" />
    </QueryClientProvider>,
  );
}
function fill() {
  fireEvent.change(screen.getByLabelText('Tipo de transação'), { target: { value: 'cash-type' } });
  fireEvent.change(screen.getByLabelText('Valor', { exact: true }), { target: { value: '12,50' } });
}

it('lets the API bind a Member movement to active custody without sending a historical SessionId', async () => {
  mount();
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'Registrar transação' }));
  await waitFor(() => expect(fixture.create).toHaveBeenCalledTimes(1));
  expect(fixture.create.mock.calls[0]![0]).toMatchObject({
    accountId: 'cashbox',
    date: '2026-11-14',
    value: 12.5,
  });
  expect(JSON.parse(JSON.stringify(fixture.create.mock.calls[0]![0]))).not.toHaveProperty(
    'recordedByOperatorId',
  );
  expect(fixture.create.mock.calls[0]![0]).not.toHaveProperty('sessionId');
  expect(fixture.create.mock.calls[0]![0]).not.toHaveProperty('historicalReason');
});
it('requires an explicit opening before the first movement and sends it on the same create', async () => {
  fixture.active = false;
  mount();
  fill();
  const save = screen.getByRole('button', { name: 'Registrar transação' });
  expect(save.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Conferi e confirmo a abertura em zero.' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Conferir abertura para a primeira operação' }),
  );
  fireEvent.click(save);
  await waitFor(() => expect(fixture.create).toHaveBeenCalledTimes(1));
  expect(fixture.create.mock.calls[0]![0].openingAcknowledgment).toMatchObject({
    explicitZero: true,
    custodianOperatorId: 'operator',
    items: [{ productId: 'cash', value: 0 }],
  });
  expect(JSON.parse(JSON.stringify(fixture.create.mock.calls[0]![0]))).not.toHaveProperty(
    'recordedByOperatorId',
  );
  expect(fixture.create.mock.calls[0]![0]).not.toHaveProperty('sessionId');
});

it('keeps a confirmed entry locked until the operator deliberately prepares another transaction', async () => {
  mount();
  fill();
  const submit = screen.getByRole('button', { name: 'Registrar transação' });
  fireEvent.click(submit);
  await screen.findByRole('link', { name: 'Abrir transação confirmada' });
  expect(submit.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(submit);
  expect(fixture.create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Registrar outra transação' }));
  expect(screen.getByLabelText('Valor', { exact: true }).getAttribute('value')).toBe('');
  fireEvent.change(screen.getByLabelText('Valor', { exact: true }), { target: { value: '12,50' } });
  fireEvent.click(submit);
  await waitFor(() => expect(fixture.create).toHaveBeenCalledTimes(2));
});

it('focuses the failed-submit summary while preserving the entered financial value', async () => {
  fixture.create.mockRejectedValue(new Error('Transport failed'));
  mount();
  fill();
  fireEvent.click(screen.getByRole('button', { name: 'Registrar transação' }));
  const summary = await screen.findByRole('alert');
  await waitFor(() => expect(document.activeElement).toBe(summary));
  expect((screen.getByLabelText('Valor', { exact: true }) as HTMLInputElement).value).toBe('12,50');
});
