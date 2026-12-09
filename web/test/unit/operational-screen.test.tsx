// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ResponseDailyCloseReviewJson, ResponseSessionCountAttemptJson } from '@loto/api';
import { SessionClose } from '@/components/operations/session-close';

const fixture = vi.hoisted(() => ({
  review: null as ResponseDailyCloseReviewJson | null,
  paused: false,
  save: vi.fn(),
  clear: vi.fn(),
  ledger: vi.fn(),
  attempts: [] as ResponseSessionCountAttemptJson[],
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));
vi.mock('@/client/session/session-provider', () => ({
  scopeExitEvent: 'scope-exit',
  useSession: () => ({
    snapshot: { branch: { id: 'branch', role: 'Member' } },
    writesPaused: fixture.paused,
  }),
}));
vi.mock('@/client/drafts/use-device-draft', () => ({
  useDeviceDraft: () => ({
    state: { status: 'loaded', result: { status: 'empty' } },
    save: fixture.save,
    clear: fixture.clear,
  }),
}));
vi.mock('@/client/mutations/use-idempotent-operation', () => ({
  useIdempotentOperation: () => ({
    ready: true,
    record: null,
    durable: true,
    storageProblem: null,
    submit: vi.fn(),
    discard: vi.fn(),
  }),
}));
vi.mock('@/components/operations/session-custody', () => ({ SessionCustody: () => null }));
vi.mock('@loto/api/queries', () => ({
  useGetSessionSessionIdReview: () => ({
    data: { data: fixture.review },
    isError: false,
    isFetching: false,
  }),
  useGetSessionSessionIdHistory: () => ({
    data: { data: { isHistoryComplete: true, events: [], countAttempts: fixture.attempts } },
    isError: false,
    isFetching: false,
  }),
  useGetProduct: () => ({
    data: { data: { items: [{ id: 'cash', active: true }] } },
    isError: false,
    isFetching: false,
  }),
  useGetTransaction: (params: unknown) => {
    fixture.ledger(params);
    return {
      data: { data: { totalCount: 0, items: [] } },
      isError: false,
      isFetching: false,
    };
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  fixture.paused = false;
  fixture.attempts = [];
  fixture.review = {
    id: 'session',
    version: 20,
    date: '2026-11-14T00:00:00',
    status: 'Draft',
    accountId: 'cashbox',
    accountName: 'Caixa',
    branchId: 'branch',
    openedByUserId: 'opener',
    openedByUserName: 'Ana',
    createdAt: '2026-11-14T10:00:00Z',
    itemsFirstRecordedAt: '2026-11-14T10:00:00Z',
    custody: {
      mappingState: 'Ready',
      origin: 'Started',
      countRevision: 1,
      ledgerRevision: 1,
      openingRevision: 1,
      openingAcknowledged: true,
      custodyHistoryComplete: true,
    },
    count: {
      confirmationToken: 'opaque',
      countRevision: 1,
      ledgerRevision: 1,
      openingRevision: 1,
      candidateState: 'NotConferred',
      requiresStillObservedConfirmation: false,
    },
    allowedActions: {
      canSaveCount: true,
      canConferir: true,
      canRecount: false,
      canSubmit: false,
      canRecall: false,
      canApprove: false,
      canApproveAsSingleManager: false,
      canReject: false,
      canReopen: false,
    },
    closeFields: [],
    items: [
      {
        productId: 'cash',
        productName: 'Dinheiro',
        displayOrder: 1,
        openingValue: 20,
        closingValue: 10,
        isCashVarianceProduct: false,
      },
    ],
  };
});
afterEach(cleanup);

it('keeps the count blind and disables submission before a server-confirmed attempt', () => {
  render(<SessionClose id="session" today="2026-11-14" />);
  expect(screen.queryByText(/Resultado da conferência/)).toBeNull();
  expect(screen.queryByText('Diferença')).toBeNull();
  expect(
    (
      screen.getByRole('button', { name: 'Enviar para aprovação' }) as HTMLButtonElement
    ).getAttribute('aria-disabled'),
  ).toBe('true');
  expect(
    (screen.getByRole('button', { name: 'Conferir' }) as HTMLButtonElement).getAttribute(
      'aria-disabled',
    ),
  ).toBeNull();
});

it('shows close-field generated sources and reads day rows from every recorder without a net total', () => {
  fixture.review!.closeFields = [
    { field: 'BolaoFee', value: 2, revision: 1, transactionId: 'generated-fee' },
  ];
  render(<SessionClose id="session" today="2026-11-14" />);
  expect(screen.getByRole('link', { name: /Automática · Tarifa Bolão/ }).getAttribute('href')).toBe(
    '/f/branch/transacoes/generated-fee',
  );
  expect(fixture.ledger).toHaveBeenCalledWith(
    expect.objectContaining({
      AccountId: 'cashbox',
      DateFrom: '2026-11-14',
      DateTo: '2026-11-14',
      Mine: false,
      Page: 1,
      PageSize: 20,
    }),
  );
  expect(screen.queryByText(/Saldo esperado|Total líquido/)).toBeNull();
});

it('approves against the exact submitted historical attempt and refuses decisions if that attempt is missing', () => {
  const submitted: ResponseSessionCountAttemptJson = {
    id: 'submitted-attempt',
    sessionId: 'session',
    attemptNumber: 1,
    kind: 'Initial',
    countRevision: 1,
    ledgerRevision: 1,
    openingRevision: 1,
    totalOpening: 20,
    totalIn: 0,
    totalOut: 0,
    expectedClosing: 20,
    totalClosing: 10,
    difference: -10,
    conferredByUserId: 'recorder',
    conferredByName: 'Ana',
    conferredAt: '2026-11-14T10:00:00Z',
    items: [],
  };
  fixture.review!.status = 'Submitted';
  fixture.review!.count = {
    ...fixture.review!.count,
    candidateState: 'Current',
    submittedAttemptId: submitted.id,
    confirmedAttempt: {
      ...submitted,
      id: 'different-latest-attempt',
      attemptNumber: 2,
      difference: 99,
    },
  };
  fixture.review!.allowedActions.canApprove = true;
  fixture.attempts = [submitted];
  const mounted = render(<SessionClose id="session" today="2026-11-14" approval />);
  expect(screen.getByRole('heading', { name: 'Conferência enviada 1' })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Conferência enviada 2' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Aprovar' }).getAttribute('aria-disabled')).toBeNull();
  fixture.attempts = [];
  mounted.rerender(<SessionClose id="session" today="2026-11-14" approval />);
  expect(
    screen.getByText(
      'Não foi possível conferir a tentativa enviada. Atualize o histórico antes de decidir.',
    ),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Aprovar' }).getAttribute('aria-disabled')).toBe(
    'true',
  );
});

it('binds still-observed acknowledgment to the exact displayed token and revisions', () => {
  fixture.review!.count.candidateState = 'Unconfirmed';
  fixture.review!.count.requiresStillObservedConfirmation = true;
  const view = render(<SessionClose id="session" today="2026-11-14" />);
  const confer = () => screen.getByRole('button', { name: 'Conferir' }) as HTMLButtonElement;
  expect(confer().getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(
    screen.getByRole('checkbox', { name: 'Confirmo que esta contagem ainda representa o caixa' }),
  );
  expect(confer().getAttribute('aria-disabled')).toBeNull();
  fixture.review = {
    ...fixture.review!,
    count: { ...fixture.review!.count, confirmationToken: 'new-ledger-token', ledgerRevision: 2 },
  };
  view.rerender(<SessionClose id="session" today="2026-11-14" />);
  expect(confer().getAttribute('aria-disabled')).toBe('true');
});

it('preserves the typed buffer during same-authority renewal while disabling writes', () => {
  const view = render(<SessionClose id="session" today="2026-11-14" />);
  fireEvent.change(screen.getByLabelText('Fechamento · Dinheiro'), { target: { value: '20 +' } });
  fixture.paused = true;
  view.rerender(<SessionClose id="session" today="2026-11-14" />);
  expect((screen.getByLabelText('Fechamento · Dinheiro') as HTMLInputElement).value).toBe('20 +');
  expect(
    (screen.getByRole('button', { name: 'Conferir' }) as HTMLButtonElement).getAttribute(
      'aria-disabled',
    ),
  ).toBe('true');
  fixture.paused = false;
  view.rerender(<SessionClose id="session" today="2026-11-14" />);
  expect(
    (screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement).getAttribute(
      'aria-disabled',
    ),
  ).toBe('true');
});
