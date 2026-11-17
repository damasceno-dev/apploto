// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ResponseDailyCloseReviewJson, ResponseSessionHandoverJson } from '@loto/api';
import { SessionCustody } from '@/components/operations/session-custody';

const fixture = vi.hoisted(() => ({
  role: 'Member',
  complete: true,
  run: vi.fn(),
  handovers: [] as ResponseSessionHandoverJson[],
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/client/session/session-provider', () => ({
  useSession: () => ({
    snapshot: { branch: { id: 'branch', role: fixture.role } },
    writesPaused: false,
  }),
}));
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));
vi.mock('@/components/operations/operation-feedback', () => ({
  useSingleDispatch: () => ({ blocked: false, feedback: null, uncertain: false, run: fixture.run }),
  useFinancialCommand: () => ({ blocked: false, feedback: null, receipt: null, run: fixture.run }),
}));
vi.mock('@loto/api/queries', () => ({
  useGetSessionSessionIdHistory: () => ({
    data: { data: { isCustodyHistoryComplete: fixture.complete, handovers: fixture.handovers } },
    isError: false,
    isFetching: false,
  }),
  useGetOperatorSelfContext: () => ({
    data: { data: { operatorId: 'incoming' } },
    isError: false,
    isFetching: false,
  }),
  useGetOperator: () => ({ data: { data: { operators: [] } }, isError: false, isFetching: false }),
}));
const review = () =>
  ({
    id: 'session',
    date: '2026-11-14',
    version: 7,
    status: 'Submitted',
    custody: {
      custodyHistoryComplete: true,
      custodyState: 'Active',
      custodianOperatorId: 'outgoing',
      countRevision: 2,
    },
    items: [{ productId: 'cash', productName: 'Dinheiro' }],
  }) as ResponseDailyCloseReviewJson;
const view = (value = review()) => (
  <SessionCustody review={value} today="2026-11-14" stale={false} onPending={() => {}} />
);
beforeEach(() => {
  vi.clearAllMocks();
  fixture.role = 'Member';
  fixture.complete = true;
  fixture.handovers = [
    {
      id: 'offer',
      version: 10,
      state: 'Offered',
      intendedIncomingOperatorId: 'incoming',
      intendedIncomingOperatorName: 'Ana',
      items: [{ productId: 'cash', value: 0 }],
    } as ResponseSessionHandoverJson,
  ];
});
afterEach(cleanup);
const disabled = (name: string) =>
  screen.getByRole('button', { name }).getAttribute('aria-disabled') === 'true';

it('invalidates explicit zero acceptance when the offered immutable vector revision changes', () => {
  const mounted = render(view());
  expect(disabled('Receber caixa')).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: /Conferi a abertura em zero/ }));
  expect(disabled('Receber caixa')).toBe(false);
  fixture.handovers = [{ ...fixture.handovers[0]!, version: 11 }];
  mounted.rerender(view());
  expect(disabled('Receber caixa')).toBe(true);
  expect(
    (screen.getByRole('checkbox', { name: /Conferi a abertura em zero/ }) as HTMLInputElement)
      .checked,
  ).toBe(false);
});

it('offers the real management exception for active custody after same-day approval', () => {
  fixture.role = 'Manager';
  fixture.handovers = [];
  render(view({ ...review(), status: 'Approved' }));
  expect(disabled('Encerrar custódia com motivo')).toBe(true);
  fireEvent.change(screen.getByLabelText('Motivo da passagem ou do encerramento'), {
    target: { value: 'Encerramento conferido pelo gestor' },
  });
  expect(disabled('Encerrar custódia com motivo')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Encerrar custódia com motivo' }));
  expect(fixture.run).toHaveBeenCalledWith({
    kind: 'exception',
    version: 7,
    reason: 'Encerramento conferido pelo gestor',
  });
});

it('blocks management custody exceptions while its required history is incomplete', () => {
  fixture.role = 'Manager';
  fixture.handovers = [];
  fixture.complete = false;
  render(view({ ...review(), status: 'Approved' }));
  fireEvent.change(screen.getByLabelText('Motivo da passagem ou do encerramento'), {
    target: { value: 'Um motivo não substitui o histórico' },
  });
  expect(disabled('Encerrar custódia com motivo')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Encerrar custódia com motivo' }));
  expect(fixture.run).not.toHaveBeenCalled();
});
