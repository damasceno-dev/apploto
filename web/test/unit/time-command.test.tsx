// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@loto/api';
import { useTimeCommand } from '@/components/time/time-command';

const sessionState = vi.hoisted(() => ({
  paused: false,
  scope: 'id-1.branch-1',
}));

vi.mock('@/client/session/session-provider', () => ({
  scopeExitEvent: 'operation-scope-exit',
  useSession: () => ({
    writesPaused: sessionState.paused,
    snapshot: { scope: sessionState.scope },
  }),
}));

vi.mock('@/client/query/scoped-query-provider', () => ({
  useScopedApiClient: () => ({}),
}));

beforeEach(() => {
  sessionState.paused = false;
  sessionState.scope = 'id-1.branch-1';
  vi.clearAllMocks();
});
afterEach(cleanup);

it('suppresses duplicate concurrent dispatches (double click sends one command)', async () => {
  let resolve!: (value: string) => void;
  const send = vi.fn(
    () =>
      new Promise<string>((r) => {
        resolve = r;
      }),
  );
  const hook = renderHook(() => useTimeCommand());

  let first!: Promise<string | null>;
  let second!: Promise<string | null>;
  act(() => {
    first = hook.result.current.run(send, () => 'Salvo');
    second = hook.result.current.run(send, () => 'Salvo');
  });

  expect(send).toHaveBeenCalledTimes(1);
  expect(hook.result.current.inFlight).toBe(true);
  expect(await second).toBeNull();

  await act(async () => {
    resolve('ok');
    await first;
  });

  expect(hook.result.current.inFlight).toBe(false);
  expect(hook.result.current.confirmedMessage).toBe('Salvo');
});

it('marks lost response uncertain, blocks further sends, keeps uncertainty on failed reread, and clears on reread success', async () => {
  const hook = renderHook(() => useTimeCommand());
  const networkErr = new ApiError({
    kind: 'network',
    status: 0,
    method: 'PUT',
    path: '/timeentry',
    errorMessages: [],
    dispatched: true,
    cause: new TypeError('Failed to fetch'),
  });

  const send = vi.fn().mockRejectedValue(networkErr);
  await act(async () => {
    await hook.result.current.run(send);
  });

  expect(hook.result.current.uncertain).toBe(true);
  expect(hook.result.current.blocked).toBe(true);

  // Never resends while uncertain
  await act(async () => {
    const blockedResult = await hook.result.current.run(send);
    expect(blockedResult).toBeNull();
  });
  expect(send).toHaveBeenCalledTimes(1);

  // Failed reread keeps uncertainty
  await act(async () => {
    const ok = await hook.result.current.reconcile(async () => false);
    expect(ok).toBe(false);
  });
  expect(hook.result.current.uncertain).toBe(true);
  expect(hook.result.current.rereadError?.length).toBeGreaterThan(0);

  // Successful reread clears uncertainty
  await act(async () => {
    const ok = await hook.result.current.reconcile(async () => true);
    expect(ok).toBe(true);
  });
  expect(hook.result.current.uncertain).toBe(false);
  expect(hook.result.current.rereadError).toBeNull();
});

it('ignores late responses after a scope exit (branch/role change)', async () => {
  let resolve!: (value: string) => void;
  const send = vi.fn(
    () =>
      new Promise<string>((r) => {
        resolve = r;
      }),
  );
  const onConfirmed = vi.fn();
  const hook = renderHook(() => useTimeCommand());

  let pending!: Promise<string | null>;
  act(() => {
    pending = hook.result.current.run(send, onConfirmed);
  });

  act(() => {
    window.dispatchEvent(new Event('operation-scope-exit'));
  });

  await act(async () => {
    resolve('late');
    const result = await pending;
    expect(result).toBeNull();
  });

  expect(onConfirmed).not.toHaveBeenCalled();
  expect(hook.result.current.confirmedMessage).toBeNull();
});
