import { useEffect, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SessionProvider } from '../../src/session/provider';
import { CommandState, useDayCommand, type DurableCommand } from '../../src/day/common';
import { peopleResend } from '../../src/people/common';
import { nativeDeviceStore } from '../../src/storage/native';
import { branch, branchId, deferred, otherBranch, profile, response, rig, userId } from './support';
import { renderThemed } from './ui/support';

let mockKey = 0;
let mockUnnamed = false;
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  secureUuid: () => `50000000-0000-4000-8000-${String(++mockKey).padStart(12, '0')}`,
  emailPartitionKey: async (email: string) => {
    if (mockUnnamed) throw new Error('hash unavailable');
    return 'hash:' + email;
  },
}));

type Command = ReturnType<typeof useDayCommand>;
const handle: { current: Command | null } = { current: null };
beforeEach(() => {
  handle.current = null;
});
const payItem = {
  operatorId: '20000000-0000-4000-8000-000000000001',
  categoryId: '20000000-0000-4000-8000-000000000002',
  sourceMonth: '2026-10-01',
  amount: 12.34,
  sourceDate: '2026-10-15',
  postedOn: '2026-10-27',
  reason: 'Bonificação',
  evidence: 'Acordo',
};
const fingerprint = JSON.stringify(['pay-item', payItem]);
const category = {
  name: 'Bônus',
  postedOn: '2026-10-27',
  reason: 'Nova',
  evidence: 'Ata',
};
const categoryPrint = JSON.stringify(['category', null, null, category]);

function Harness({ durable }: { durable?: DurableCommand }) {
  const command = useDayCommand(durable);
  useEffect(() => {
    handle.current = command;
  });
  return null;
}
function Durable({ recovered }: { recovered: DurableCommand['recovered'] }) {
  return (
    <Harness
      durable={{
        resource: 'people/statement/test',
        resend: peopleResend(),
        recovered,
      }}
    />
  );
}

async function setup(outcome: () => Promise<Response | undefined>, path = '/people/pay-item') {
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
  const r = rig();
  r.role('Manager');
  await r.ready();
  r.intercept(async (at) => (at === path ? outcome() : undefined));
  const wrap = (child: ReactNode) => (
    <SessionProvider engine={r.engine} lifecycle={false}>
      {child}
    </SessionProvider>
  );
  return { r, wrap, posts: () => r.calls.filter((c) => c.path === path) };
}
const lost = async (): Promise<Response> => {
  throw new TypeError('Network request failed');
};
const send = (print: string) => peopleResend()(print)!;
/** A server that commits by key: a replayed key returns its original item, never a second one. */
function payItemServer() {
  const items = new Map<string, { id: string; version: number }>();
  const state = {
    mode: 'commit-then-lose' as 'commit-then-lose' | 'busy' | 'normal',
    items,
    answer: async (key: string): Promise<Response> => {
      // Refused before the original key is looked up (the server's month-boundary lock).
      if (state.mode === 'busy')
        return response({ errorMessages: ['Fechamento do mês em andamento.'] }, 409);
      const known = items.get(key);
      if (known) return response(known, 201);
      const item = {
        id: `20000000-0000-4000-8000-00000000010${items.size}`,
        version: 1,
      };
      items.set(key, item);
      if (state.mode === 'commit-then-lose') throw new TypeError('Network request failed');
      return response(item, 201);
    },
  };
  return state;
}
const keyOf = (init: RequestInit) => new Headers(init.headers).get('idempotency-key') ?? '';
const operationKeys = async () =>
  (await nativeDeviceStore.getAllKeys()).filter((key) => key.includes('operation'));
/** Reads of the saved operation stall until released (the mock's own implementation is kept). */
function stallOperationReads() {
  const mock = nativeDeviceStore.getItem as jest.Mock;
  const original = mock.getMockImplementation()!;
  const gate = deferred<void>();
  let hit = false;
  mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.includes('operation')) {
      hit = true;
      await gate.promise;
    }
    return original(key, ...rest);
  });
  return {
    stalled: () => hit,
    release: () => {
      mock.mockImplementation(original);
      gate.resolve();
    },
  };
}
/** Device writes stall until released (the AsyncStorage mock's own implementation is kept). */
function stallWrites() {
  const mock = nativeDeviceStore.setItem as jest.Mock;
  const original = mock.getMockImplementation()!;
  const before = mock.mock.calls.length;
  const gate = deferred<void>();
  mock.mockImplementation(async (...args: unknown[]) => {
    await gate.promise;
    return original(...args);
  });
  return {
    stalled: () => mock.mock.calls.length > before,
    release: () => {
      mock.mockImplementation(original);
      gate.resolve();
    },
  };
}

it('a fresh read never resolves an unknown outcome; only the identical verification does', async () => {
  const { wrap, posts } = await setup(lost);
  const mounted = render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.uncertain).toBe(true);
  const first = posts()[0]!.headers['idempotency-key'];
  // Rereading — even successfully — keeps the unresolved request and its key.
  await act(async () => {
    expect(await handle.current!.reconcile(async () => true)).toBe(true);
  });
  expect(handle.current!.uncertain).toBe(true);
  // Opening another editor settles nothing either, and a different request is refused.
  act(() => handle.current!.settle());
  await act(async () => {
    await handle.current!.run(
      '["pay-item",{"other":true}]',
      async () => 'sent',
      () => {},
    );
  });
  expect(handle.current!.uncertain).toBe(true);
  expect(posts()).toHaveLength(1);
  await act(async () => {
    await handle.current!.retry();
  });
  expect(posts()).toHaveLength(2);
  expect(posts()[1]!.headers['idempotency-key']).toBe(first);
  expect(posts()[1]!.body).toEqual(posts()[0]!.body);
  mounted.unmount();
});

it('a first refusal settles only after a read that succeeded', async () => {
  const { wrap } = await setup(async () =>
    response({ errorMessages: ['Categoria inativa.'] }, 409),
  );
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.error).not.toBeNull();
  expect(handle.current!.uncertain).toBe(false);
  await act(async () => {
    expect(await handle.current!.reconcile(async () => false)).toBe(false);
  });
  expect(handle.current!.error).not.toBeNull();
  await act(async () => {
    await handle.current!.reconcile(() => Promise.reject(new Error('read failed')));
  });
  expect(handle.current!.error).not.toBeNull();
  await act(async () => {
    expect(await handle.current!.reconcile(async () => true)).toBe(true);
  });
  expect(handle.current!.error).toBeNull();
});

it('a recreated screen finds its unresolved write and verifies it once, with the same key', async () => {
  let answer: () => Promise<Response | undefined> = lost;
  const { wrap, posts } = await setup(() => answer());
  const recovered = jest.fn();
  const first = render(wrap(<Durable recovered={recovered} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.uncertain).toBe(true);
  const key = posts()[0]!.headers['idempotency-key'];
  // The route is recreated: the in-memory intent is gone, the device record is not.
  first.unmount();
  handle.current = null;
  const second = render(wrap(<Durable recovered={recovered} />));
  await waitFor(() => expect(handle.current?.uncertain).toBe(true));
  expect(handle.current!.reconcileNeeded).toBe(false);
  // A new request cannot slip past the unresolved one.
  await act(async () => {
    await handle.current!.run(
      '["pay-item",{"other":true}]',
      async () => 'sent',
      () => {},
    );
  });
  expect(posts()).toHaveLength(1);
  answer = async () => response({ id: '20000000-0000-4000-8000-000000000009', version: 1 }, 201);
  await act(async () => {
    await handle.current!.retry();
  });
  expect(posts()).toHaveLength(2);
  expect(posts()[1]!.headers['idempotency-key']).toBe(key);
  expect(posts()[1]!.body).toEqual(payItem);
  expect(recovered).toHaveBeenCalledTimes(1);
  expect(handle.current!.uncertain).toBe(false);
  // Confirmed: nothing is found again on the next screen.
  second.unmount();
  handle.current = null;
  render(wrap(<Durable recovered={recovered} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(handle.current!.uncertain).toBe(false);
});

it('a restored retry is never sent once the branch changed while its record was being written', async () => {
  const { r, wrap, posts } = await setup(lost, '/people/pay-category');
  const first = render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(categoryPrint, send(categoryPrint), () => {});
  });
  expect(posts()).toHaveLength(1);
  first.unmount();
  handle.current = null;
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.uncertain).toBe(true));
  // Storage stalls while the verification records itself; meanwhile another branch is opened.
  const writes = stallWrites();
  let retry: Promise<void> | null = null;
  act(() => {
    retry = handle.current!.retry();
  });
  await waitFor(() => expect(writes.stalled()).toBe(true));
  await act(async () => {
    await r.engine.selectBranch(otherBranch);
  });
  await act(async () => {
    writes.release();
    await retry;
  });
  // Nothing went out after the switch, under either branch's token.
  expect(posts()).toHaveLength(1);
  expect(handle.current!.uncertain).toBe(false);
});

it('a new write is never sent under another branch when the scope changes before it leaves', async () => {
  const { r, wrap, posts } = await setup(
    async () => response({ id: '20000000-0000-4000-8000-000000000009', version: 1 }, 201),
    '/people/pay-category',
  );
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  const writes = stallWrites();
  let run: Promise<void> | null = null;
  act(() => {
    run = handle.current!.run(categoryPrint, send(categoryPrint), () => {});
  });
  await waitFor(() => expect(writes.stalled()).toBe(true));
  await act(async () => {
    await r.engine.selectBranch(otherBranch);
  });
  await act(async () => {
    writes.release();
    await run;
  });
  expect(posts()).toHaveLength(0);
  // Back in its own branch, it is not found as an outcome to verify: it never left.
  expect(await operationKeys()).toHaveLength(0);
});

it('a write that stopped before it left is said, leaves no record, and can be sent again', async () => {
  const { r, wrap, posts } = await setup(
    async () => response({ id: '20000000-0000-4000-8000-000000000009', version: 1 }, 201),
    '/people/pay-category',
  );
  const first = renderThemed(wrap(<Editor />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  const writes = stallWrites();
  let run: Promise<void> | null = null;
  act(() => {
    run = handle.current!.run(categoryPrint, send(categoryPrint), () => {});
  });
  await waitFor(() => expect(writes.stalled()).toBe(true));
  // The connection drops while the device is still writing the record.
  await act(async () => {
    await r.engine.connectivity(false);
  });
  await act(async () => {
    writes.release();
    await run;
  });
  expect(posts()).toHaveLength(0);
  await screen.findByTestId('state-stopped');
  expect(handle.current!.uncertain).toBe(false);
  expect(handle.current!.pending).toBe(false);
  expect(await operationKeys()).toHaveLength(0);
  await act(async () => {
    await r.engine.connectivity(true);
  });
  // Reopened, it finds no outcome to verify: nothing of it ever left.
  first.unmount();
  handle.current = null;
  renderThemed(wrap(<Editor />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  expect(handle.current!.uncertain).toBe(false);
  await act(async () => {
    await handle.current!.run(categoryPrint, send(categoryPrint), () => {});
  });
  expect(posts()).toHaveLength(1);
  expect(screen.queryByTestId('state-stopped')).toBeNull();
});

it('a verification that could not leave keeps its unknown outcome', async () => {
  const { r, wrap, posts } = await setup(lost, '/people/pay-category');
  renderThemed(wrap(<Editor />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(categoryPrint, send(categoryPrint), () => {});
  });
  expect(posts()).toHaveLength(1);
  const writes = stallWrites();
  let retry: Promise<void> | null = null;
  act(() => {
    retry = handle.current!.retry();
  });
  await waitFor(() => expect(writes.stalled()).toBe(true));
  await act(async () => {
    await r.engine.connectivity(false);
  });
  await act(async () => {
    writes.release();
    await retry;
  });
  expect(posts()).toHaveLength(1);
  expect(handle.current!.uncertain).toBe(true);
  expect(await operationKeys()).toHaveLength(1);
});

it('a refused verification keeps the unknown write: one item persists and no fresh key is sent', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  r.intercept(async (at, init) =>
    at === '/people/pay-item' ? server.answer(keyOf(init)) : undefined,
  );
  const first = render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.uncertain).toBe(true);
  expect(server.items.size).toBe(1);
  // The identical verification is refused before the server looks the key up.
  server.mode = 'busy';
  await act(async () => {
    await handle.current!.retry();
  });
  expect(handle.current!.error).not.toBeNull();
  expect(handle.current!.uncertain).toBe(true);
  // Neither a fresh submission of the same input nor a changed one goes out.
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  act(() => handle.current!.settle());
  await act(async () => {
    expect(await handle.current!.reconcile(async () => true)).toBe(true);
  });
  expect(handle.current!.uncertain).toBe(true);
  expect(posts()).toHaveLength(2);
  // The refusal did not release the device record either: a recreated screen still holds it.
  first.unmount();
  handle.current = null;
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.uncertain).toBe(true));
  server.mode = 'normal';
  await act(async () => {
    await handle.current!.retry();
  });
  expect(handle.current!.uncertain).toBe(false);
  expect(posts()).toHaveLength(3);
  expect(new Set(posts().map((p) => p.headers['idempotency-key'])).size).toBe(1);
  expect(server.items.size).toBe(1);
  expect(await operationKeys()).toHaveLength(0);
});

/** The server's own clock, which a test moves a day past the first send on every later response. */
function laterClock(r: ReturnType<typeof rig>, server: ReturnType<typeof payItemServer>) {
  const clock = { later: false };
  r.intercept(async (at, init) => {
    if (at === '/people/pay-item') return server.answer(keyOf(init));
    if (!clock.later) return undefined;
    const date = { date: 'Wed, 28 Oct 2026 12:30:00 GMT' };
    if (at === '/branch/current')
      return response(
        {
          branch: { ...branch, id: branchId, role: 'Manager' },
          branchLocalDate: '2026-10-27',
          branchLocalDateTime: '2026-10-27T09:00:00',
        },
        200,
        date,
      );
    if (at === '/user/profile') return response(profile, 200, date);
    if (at === '/operator/self-context')
      return response(
        { operatorId: userId, availableAccounts: [], primaryAccount: null },
        200,
        date,
      );
    return undefined;
  });
  return clock;
}

it('past the replay window an unresolved write is kept for reconciliation, never resent or replaced', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  const clock = laterClock(r, server);
  const first = render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.uncertain).toBe(true);
  first.unmount();
  handle.current = null;
  clock.later = true;
  await act(async () => {
    await r.engine.refresh();
  });
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.reconcileNeeded).toBe(true));
  server.mode = 'normal';
  // Neither a verification (its key may no longer replay) nor a new submission is sent.
  await act(async () => {
    await handle.current!.retry();
  });
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(posts()).toHaveLength(1);
  expect(await operationKeys()).toHaveLength(1);
  expect(handle.current!.blocked).toBe(true);
  // Discarding needs the person's own check and a history read that succeeded.
  await act(async () => {
    expect(await handle.current!.discard('confirmed', async () => false)).toBe('unresolved');
  });
  expect(await operationKeys()).toHaveLength(1);
  await act(async () => {
    expect(await handle.current!.discard('confirmed', async () => true)).toBe('confirmed');
  });
  expect(await operationKeys()).toHaveLength(0);
  expect(handle.current!.uncertain).toBe(false);
  expect(handle.current!.reconcileNeeded).toBe(false);
  expect(server.items.size).toBe(1);
});

it('a verification pressed after the window passed, with the screen still open, is not sent', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  const clock = laterClock(r, server);
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.uncertain).toBe(true);
  expect(handle.current!.reconcileNeeded).toBe(false);
  clock.later = true;
  server.mode = 'normal';
  await act(async () => {
    await handle.current!.retry();
  });
  expect(posts()).toHaveLength(1);
  expect(handle.current!.reconcileNeeded).toBe(true);
  expect(handle.current!.uncertain).toBe(true);
  expect(await operationKeys()).toHaveLength(1);
});

it('a verification inside the window refreshes the server time before it is sent', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  r.intercept(async (at, init) =>
    at === '/people/pay-item' ? server.answer(keyOf(init)) : undefined,
  );
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  server.mode = 'normal';
  const before = r.calls.length;
  await act(async () => {
    await handle.current!.retry();
  });
  const sequence = r.calls.slice(before).map((c) => c.path);
  expect(sequence.indexOf('/branch/current')).toBeGreaterThanOrEqual(0);
  expect(sequence.indexOf('/branch/current')).toBeLessThan(sequence.indexOf('/people/pay-item'));
  expect(posts()).toHaveLength(2);
  expect(server.items.size).toBe(1);
});

it('rebuilds each People request from its fingerprint and refuses anything else', async () => {
  const { r } = await setup(async () => undefined);
  const resend = peopleResend();
  r.intercept(async () => response({}, 201));
  const client = r.engine.client();
  await resend(
    JSON.stringify(['hour-entry-revision', '30000000-0000-4000-8000-000000000001', 3, { a: 1 }]),
  )!('key-1', client);
  const revision = r.calls.at(-1)!;
  expect(revision.path).toBe(
    '/people/hour-bank-entry/30000000-0000-4000-8000-000000000001/revision',
  );
  expect(revision.headers['idempotency-key']).toBe('key-1');
  expect(revision.headers['if-match']).toBe('"3"');
  expect(revision.body).toEqual({ a: 1 });
  await resend(JSON.stringify(['category', null, null, { name: 'Bônus' }]))!('key-2', client);
  expect(r.calls.at(-1)!.path).toBe('/people/pay-category');
  expect(resend('not json')).toBeNull();
  expect(resend(JSON.stringify(['unknown', { a: 1 }]))).toBeNull();
  expect(resend(JSON.stringify(['pay-item-revision', 'id', 'one', { a: 1 }]))).toBeNull();
  expect(resend(JSON.stringify(['pay-item', 'not-a-body']))).toBeNull();
});

it('the reconciliation notice discards only after an explicit choice, a check and a fresh read', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  let later = false;
  r.intercept(async (at, init) => {
    if (at === '/people/pay-item') return server.answer(keyOf(init));
    if (!later) return undefined;
    const date = { date: 'Wed, 28 Oct 2026 12:30:00 GMT' };
    if (at === '/branch/current')
      return response(
        {
          branch: { ...branch, id: branchId, role: 'Manager' },
          branchLocalDate: '2026-10-27',
          branchLocalDateTime: '2026-10-27T09:00:00',
        },
        200,
        date,
      );
    if (at === '/user/profile') return response(profile, 200, date);
    if (at === '/operator/self-context')
      return response(
        { operatorId: userId, availableAccounts: [], primaryAccount: null },
        200,
        date,
      );
    return undefined;
  });
  const history = jest.fn(async () => true);
  function Panel() {
    const command = useDayCommand({
      resource: 'people/statement/test',
      resend: peopleResend(),
      recovered: () => {},
    });
    useEffect(() => {
      handle.current = command;
    });
    return (
      <CommandState
        command={command}
        receipt="Item registrado no servidor."
        reread={() => {}}
        check={history}
        testID="panel"
      />
    );
  }
  const first = renderThemed(wrap(<Panel />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  await screen.findByTestId('panel-uncertain');
  first.unmount();
  handle.current = null;
  later = true;
  await act(async () => {
    await r.engine.refresh();
  });
  renderThemed(wrap(<Panel />));
  await screen.findByTestId('panel-reconcile');
  expect(screen.getByTestId('panel-discard').props.accessibilityState?.disabled).toBe(true);
  await act(async () => fireEvent.press(screen.getByTestId('panel-found-confirmed')));
  expect(screen.getByTestId('panel-discard').props.accessibilityState?.disabled).toBe(true);
  await act(async () => fireEvent.press(screen.getByTestId('panel-checked')));
  expect(screen.getByTestId('panel-discard').props.accessibilityState?.disabled).toBe(false);
  // The history read must succeed: a failed one keeps the stored write.
  history.mockResolvedValueOnce(false);
  await act(async () => fireEvent.press(screen.getByTestId('panel-discard')));
  await screen.findByText('A operação guardada não pôde ser descartada agora.');
  expect(await operationKeys()).toHaveLength(1);
  await act(async () => fireEvent.press(screen.getByTestId('panel-discard')));
  await screen.findByTestId('panel-discarded');
  expect(history).toHaveBeenCalledTimes(2);
  expect(await operationKeys()).toHaveLength(0);
  expect(posts()).toHaveLength(1);
  expect(server.items.size).toBe(1);
});

it('a reopened editor sends nothing new before its recovery read finishes: one POST', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  r.intercept(async (at, init) =>
    at === '/people/pay-item' ? server.answer(keyOf(init)) : undefined,
  );
  const first = render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.uncertain).toBe(true);
  expect(server.items.size).toBe(1);
  first.unmount();
  handle.current = null;
  // The saved operation is read slowly; the same pay item is submitted meanwhile.
  const reads = stallOperationReads();
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(reads.stalled()).toBe(true));
  await waitFor(() => expect(handle.current).not.toBeNull());
  expect(handle.current!.recovery).toBe('reading');
  expect(handle.current!.blocked).toBe(true);
  server.mode = 'normal';
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(posts()).toHaveLength(1);
  await act(async () => {
    reads.release();
  });
  await waitFor(() => expect(handle.current?.uncertain).toBe(true));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(posts()).toHaveLength(1);
  // Only the identical verification goes out, with the original key.
  await act(async () => {
    await handle.current!.retry();
  });
  expect(posts()).toHaveLength(2);
  expect(new Set(posts().map((p) => p.headers['idempotency-key'])).size).toBe(1);
  expect(server.items.size).toBe(1);
});

/** Writes of the saved operation fail until repaired (the mock's own implementation is kept). */
function breakOperationWrites() {
  const mock = nativeDeviceStore.setItem as jest.Mock;
  const original = mock.getMockImplementation()!;
  mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.includes('operation')) throw new Error('disk full');
    return original(key, ...rest);
  });
  return { repair: () => mock.mockImplementation(original) };
}
/** The command and its state as an editor shows it. */
function Editor() {
  const command = useDayCommand({
    resource: 'people/statement/test',
    resend: peopleResend(),
    recovered: () => {},
  });
  useEffect(() => {
    handle.current = command;
  });
  return <CommandState command={command} receipt="Registrado." reread={() => {}} testID="state" />;
}

it('nothing is sent while its record cannot be saved: no second pay item after a lost response', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  r.intercept(async (at, init) =>
    at === '/people/pay-item' ? server.answer(keyOf(init)) : undefined,
  );
  const storage = breakOperationWrites();
  try {
    const first = renderThemed(wrap(<Editor />));
    await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
    await act(async () => {
      await handle.current!.run(fingerprint, send(fingerprint), () => {});
    });
    // Without its record a lost response could not be recovered: the request never left.
    expect(posts()).toHaveLength(0);
    expect(handle.current!.uncertain).toBe(false);
    expect(handle.current!.pending).toBe(false);
    await screen.findByTestId('state-unsaved');
    await screen.findByText(/Nada foi enviado/);
    first.unmount();
    handle.current = null;
    renderThemed(wrap(<Editor />));
    await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
    await act(async () => {
      await handle.current!.run(fingerprint, send(fingerprint), () => {});
    });
    expect(posts()).toHaveLength(0);
  } finally {
    storage.repair();
  }
  // Once the device can keep it, the same submission goes out, once, with its record.
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(posts()).toHaveLength(1);
  expect(handle.current!.uncertain).toBe(true);
  expect(screen.queryByTestId('state-unsaved')).toBeNull();
  expect(await operationKeys()).toHaveLength(1);
  expect(server.items.size).toBe(1);
});

it('a verification is not sent either while its record cannot be saved, and stays unresolved', async () => {
  const server = payItemServer();
  const { r, wrap, posts } = await setup(lost);
  r.intercept(async (at, init) =>
    at === '/people/pay-item' ? server.answer(keyOf(init)) : undefined,
  );
  renderThemed(wrap(<Editor />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(handle.current!.uncertain).toBe(true);
  server.mode = 'normal';
  const storage = breakOperationWrites();
  try {
    await act(async () => {
      await handle.current!.retry();
    });
    expect(posts()).toHaveLength(1);
    expect(handle.current!.uncertain).toBe(true);
    expect(handle.current!.unsaved).toBeTruthy();
    // It stays the unresolved write it was, and says that nothing was sent now.
    await screen.findByTestId('state-uncertain');
    await screen.findByText(/não pôde ser guardada neste dispositivo.*Nada foi enviado/);
  } finally {
    storage.repair();
  }
  await act(async () => {
    await handle.current!.retry();
  });
  const keys = posts().map((c) => c.headers['idempotency-key']);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  expect(server.items.size).toBe(1);
  expect(handle.current!.uncertain).toBe(false);
});

it('nothing is sent when the device cannot tell whose record it would be', async () => {
  const { wrap, posts } = await setup(
    async () => response({ id: '20000000-0000-4000-8000-000000000009', version: 1 }, 201),
    '/people/pay-item',
  );
  renderThemed(wrap(<Editor />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  mockUnnamed = true;
  try {
    await act(async () => {
      await handle.current!.run(fingerprint, send(fingerprint), () => {});
    });
    expect(posts()).toHaveLength(0);
    await screen.findByTestId('state-unsaved');
  } finally {
    mockUnnamed = false;
  }
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(posts()).toHaveLength(1);
});

it('a text the device may not keep is not sent: it is said, and a corrected one goes out', async () => {
  const { wrap, posts } = await setup(
    async () => response({ id: '20000000-0000-4000-8000-000000000009', version: 1 }, 201),
    '/people/pay-item',
  );
  const linked = JSON.stringify([
    'pay-item',
    { ...payItem, evidence: 'https://banco.example/extrato?token=abc' },
  ]);
  renderThemed(wrap(<Editor />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(linked, send(linked), () => {});
  });
  expect(posts()).toHaveLength(0);
  await screen.findByTestId('state-unsaved');
  await screen.findByText(/senha|código de acesso/);
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(posts()).toHaveLength(1);
  expect(handle.current!.unsaved).toBeNull();
});

it('a confirmation that arrives after the role changed is not taken, and its record stays', async () => {
  const answer = deferred<Response>();
  const { r, wrap, posts } = await setup(() => answer.promise);
  const accepted = jest.fn();
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  let run: Promise<void> | null = null;
  act(() => {
    run = handle.current!.run(fingerprint, send(fingerprint), accepted);
  });
  await waitFor(() => expect(posts()).toHaveLength(1));
  r.role('Member');
  await act(async () => {
    await r.engine.refresh({ selfContext: true });
  });
  // The transport ignored the cancellation: the answer completes after the app knows its new role.
  await act(async () => {
    answer.resolve(response({ id: '20000000-0000-4000-8000-000000000009', version: 1 }, 201));
    await run;
  });
  // Its confirmation is not taken; what the new access finds is the unresolved write, to verify.
  expect(accepted).not.toHaveBeenCalled();
  expect(handle.current!.pending).toBe(false);
  expect(await operationKeys()).toHaveLength(1);
  await waitFor(() => expect(handle.current!.uncertain).toBe(true));
});

it('an unreadable saved operation blocks new writes until it is read', async () => {
  const { wrap, posts } = await setup(async () =>
    response({ id: '20000000-0000-4000-8000-000000000009', version: 1 }, 201),
  );
  const mock = nativeDeviceStore.getItem as jest.Mock;
  const original = mock.getMockImplementation()!;
  mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.includes('operation')) throw new Error('device storage failed');
    return original(key, ...rest);
  });
  try {
    render(wrap(<Durable recovered={() => {}} />));
    await waitFor(() => expect(handle.current?.recovery).toBe('unreadable'));
    expect(handle.current!.blocked).toBe(true);
    await act(async () => {
      await handle.current!.run(fingerprint, send(fingerprint), () => {});
    });
    expect(posts()).toHaveLength(0);
  } finally {
    mock.mockImplementation(original);
  }
  act(() => handle.current!.recoverAgain());
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  await act(async () => {
    await handle.current!.run(fingerprint, send(fingerprint), () => {});
  });
  expect(posts()).toHaveLength(1);
});

it('restores the durable editor after losing its scope before transport', async () => {
  const { r, wrap, posts } = await setup(lost);
  render(wrap(<Durable recovered={() => {}} />));
  await waitFor(() => expect(handle.current?.recovery).toBe('ready'));
  let recorded = false;
  await act(async () => {
    await handle.current!.run(
      fingerprint,
      async (key, client) => {
        recorded = (await operationKeys()).length === 1;
        r.role('Member');
        await r.engine.refresh();
        return send(fingerprint)(key, client);
      },
      () => {},
    );
  });
  expect(recorded).toBe(true);
  expect(r.engine.getSnapshot().branch?.role).toBe('Member');
  expect(posts()).toHaveLength(0);
  expect(await operationKeys()).toHaveLength(0);
});
