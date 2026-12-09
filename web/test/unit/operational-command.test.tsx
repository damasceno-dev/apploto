// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@loto/api';
import { useFinancialCommand, useSingleDispatch } from '@/components/operations/operation-feedback';

const state = vi.hoisted(() => ({
  paused: false,
  record: null as null | { payloadJson: string; everUncertain: boolean },
  submit: vi.fn(),
  retry: vi.fn(),
  discard: vi.fn(),
}));
vi.mock('@/client/session/session-provider', () => ({
  scopeExitEvent: 'operation-scope-exit',
  useSession: () => ({ writesPaused: state.paused }),
}));
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/client/mutations/use-idempotent-operation', () => ({
  useIdempotentOperation: () => ({
    ready: true,
    durable: true,
    record: state.record,
    storageProblem: null,
    submit: state.submit,
    verifyAndRetry: state.retry,
    discard: state.discard,
  }),
}));
beforeEach(() => {
  state.paused = false;
  state.record = null;
  vi.clearAllMocks();
});
afterEach(cleanup);

it('keeps a confirmed receipt across rerenders and does not mint a second intent for the same payload', async () => {
  state.submit.mockResolvedValue({ kind: 'confirmed', result: { id: 'receipt' } });
  const hook = renderHook(() => useFinancialCommand('create', vi.fn()));
  await act(async () => {
    await hook.result.current.run({ value: '12.50', version: 10 });
  });
  hook.rerender();
  expect(hook.result.current.receipt).toEqual({ id: 'receipt' });
  await act(async () => {
    await hook.result.current.run({ value: '12.50', version: 10 });
  });
  expect(state.submit).toHaveBeenCalledTimes(1);
  expect(state.discard).toHaveBeenCalledTimes(1);
});

it('keeps an uncertain idempotent intent and only retries through the explicit recovery path', async () => {
  state.submit.mockResolvedValue({
    kind: 'failed',
    failure: { kind: 'uncertain', messages: ['A', 'A'] },
  });
  state.retry.mockResolvedValue({ kind: 'confirmed', result: { id: 'original' } });
  const confirmed = vi.fn();
  const hook = renderHook(() => useFinancialCommand('create', vi.fn(), confirmed));
  await act(async () => {
    await hook.result.current.run({ value: '10' });
  });
  expect(confirmed).not.toHaveBeenCalled();
  expect(state.discard).not.toHaveBeenCalled();
  expect(state.retry).not.toHaveBeenCalled();
  await act(async () => {
    await hook.result.current.run();
  });
  expect(state.retry).toHaveBeenCalledTimes(1);
  expect(hook.result.current.receipt).toEqual({ id: 'original' });
  expect(confirmed).toHaveBeenCalledExactlyOnceWith({ id: 'original' });
});

it('allows a separate identical financial intent only after explicitly starting another operation', async () => {
  state.submit.mockResolvedValue({ kind: 'confirmed', result: { id: 'first' } });
  const hook = renderHook(() => useFinancialCommand('create', vi.fn()));
  await act(async () => {
    await hook.result.current.run({ value: '10' });
  });
  await act(async () => {
    await hook.result.current.run({ value: '10' });
  });
  expect(state.submit).toHaveBeenCalledTimes(1);
  act(() => {
    expect(hook.result.current.newIntent()).toBe(true);
  });
  state.submit.mockResolvedValue({ kind: 'confirmed', result: { id: 'second' } });
  await act(async () => {
    await hook.result.current.run({ value: '10' });
  });
  expect(state.submit).toHaveBeenCalledTimes(2);
  expect(hook.result.current.receipt).toEqual({ id: 'second' });
});

it('never repeats a non-idempotent decision after a lost response', async () => {
  const send = vi.fn().mockRejectedValue(
    new ApiError({
      kind: 'network',
      method: 'POST',
      path: '/session/id/reject',
      dispatched: true,
    }),
  );
  const hook = renderHook(useSingleDispatch);
  await act(async () => {
    await hook.result.current.run(send);
  });
  expect(hook.result.current.uncertain).toBe(true);
  expect(hook.result.current.blocked).toBe(true);
  await act(async () => {
    await hook.result.current.run(send);
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it('does not replace a retained uncertain intent with a new operation', () => {
  state.record = { payloadJson: '{"value":"10"}', everUncertain: true };
  const hook = renderHook(() => useFinancialCommand('create', vi.fn()));
  expect(hook.result.current.newIntent()).toBe(false);
  expect(state.discard).not.toHaveBeenCalled();
});

it('keeps a previously uncertain intent after a later definite refusal', async () => {
  state.submit.mockResolvedValue({
    kind: 'failed',
    failure: { kind: 'rejected', messages: ['Sem permissão'], status: 403 },
    record: { everUncertain: true },
  });
  const hook = renderHook(() => useFinancialCommand('create', vi.fn()));
  await act(async () => {
    await hook.result.current.run({ value: '10' });
  });
  expect(state.discard).not.toHaveBeenCalled();
});

it('refuses dispatch during renewal or after scope exit and suppresses late results', async () => {
  state.paused = true;
  const send = vi.fn().mockResolvedValue('done');
  const hook = renderHook(useSingleDispatch);
  await act(async () => {
    await hook.result.current.run(send);
  });
  expect(send).not.toHaveBeenCalled();
  state.paused = false;
  hook.rerender();
  let resolve!: (value: string) => void;
  send.mockImplementation(
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  );
  let result: Promise<string | null>;
  act(() => {
    result = hook.result.current.run(send);
  });
  act(() => {
    window.dispatchEvent(new Event('operation-scope-exit'));
  });
  await act(async () => {
    resolve('late');
    expect(await result!).toBeNull();
  });
  await act(async () => {
    await hook.result.current.run(send);
  });
  expect(send).toHaveBeenCalledTimes(1);
});

it('blocks financial commands while renewal pauses writes', async () => {
  const hook = renderHook(() => useFinancialCommand('create', vi.fn()));
  state.paused = true;
  hook.rerender();
  expect(hook.result.current.blocked).toBe(true);
  await act(async () => {
    expect(await hook.result.current.run({ value: '10' })).toBeNull();
  });
  expect(state.submit).not.toHaveBeenCalled();
});

it('serializes reconciliation and refuses to clear uncertainty if renewal starts during its read', async () => {
  const send = vi.fn().mockRejectedValue(
    new ApiError({
      kind: 'network',
      method: 'POST',
      path: '/session/id/reject',
      dispatched: true,
    }),
  );
  const hook = renderHook(useSingleDispatch);
  await act(async () => {
    await hook.result.current.run(send);
  });
  let resolve!: (value: boolean) => void;
  const verify = vi.fn(
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      }),
  );
  let reconciliation!: Promise<boolean>;
  act(() => {
    reconciliation = hook.result.current.reconcile(verify);
  });
  expect(hook.result.current.inFlight).toBe(true);
  await act(async () => {
    expect(await hook.result.current.reconcile(verify)).toBe(false);
    await hook.result.current.run(send);
  });
  expect(verify).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  state.paused = true;
  hook.rerender();
  await act(async () => {
    resolve(true);
    expect(await reconciliation).toBe(false);
  });
  expect(hook.result.current.uncertain).toBe(true);
  expect(hook.result.current.inFlight).toBe(false);
  state.paused = false;
  hook.rerender();
  await act(async () => {
    expect(await hook.result.current.reconcile(async () => true)).toBe(true);
  });
  expect(hook.result.current.uncertain).toBe(false);
});
