import { MemoryDevice } from './device';
import { FinancialOperation } from '../../src/data/operations';
import { postTransaction } from '@loto/api';
import { ScopedDeviceStore } from '../../src/storage/scoped';
import { expiryHint } from '../../src/session/expiry';
import { profile, deferred, branchId, otherBranch, rig, response, userId } from './support';
import { actionFailure } from '../../src/data/failures';

// Synthetic payload with only exp = 2026-10-27T12:01:00Z.
const expiring = 'e30.eyJleHAiOjE3OTMxMDI0NjB9.x';
function write(r: ReturnType<typeof rig>) {
  return postTransaction(
    { date: '2026-10-27', value: 1, accountId: branchId, transactionTypeId: branchId },
    { 'Idempotency-Key': 'test-key' },
    { client: r.engine.client() },
  );
}
async function shortSession() {
  const r = rig();
  r.intercept(async (path) =>
    path === '/branch/session'
      ? response({ token: expiring, branch: { id: branchId, name: 'Filial', role: 'Admin' } })
      : path === '/branch/current'
        ? response({
            branch: { id: branchId, name: 'Filial', role: 'Admin' },
            branchLocalDate: '2026-10-27',
            branchLocalDateTime: '2026-10-27T09:00:00',
          })
        : undefined,
  );
  await r.ready();
  r.intercept(async () => undefined);
  return r;
}
it('rotates before two concurrent writes and sends each once on the rebuilt authority', async () => {
  const r = await shortSession();
  r.advance(49000);
  await Promise.all([write(r), write(r)]);
  expect(r.calls.filter((c) => c.path === '/user/renew-token')).toHaveLength(1);
  expect(r.calls.filter((c) => c.path === '/transaction').map((c) => c.authorization)).toEqual([
    'Bearer branch-1b',
    'Bearer branch-1b',
  ]);
});
it('does not infer authority from malformed claims', () => {
  expect(expiryHint('header.not_a_payload.x')).toBeNull();
  expect(expiryHint(expiring)).toBe(Date.parse('2026-10-27T12:01:00Z'));
});
it('on failed rotation no transaction leaves', async () => {
  const r = await shortSession();
  r.advance(51000);
  r.intercept(async (p) => (p === '/user/renew-token' ? response({}, 503) : undefined));
  await expect(write(r)).rejects.toMatchObject({ dispatched: false });
  expect(r.calls.some((c) => c.path === '/transaction')).toBe(false);
  expect(r.engine.getSnapshot().status).toBe('renewal-unconfirmed');
});
it('a role change fences the waiting writer', async () => {
  const r = await shortSession();
  r.advance(51000);
  r.role('Member');
  await expect(write(r)).rejects.toMatchObject({ dispatched: false });
  expect(r.calls.some((c) => c.path === '/transaction')).toBe(false);
  expect(r.engine.getSnapshot().branch?.role).toBe('Member');
});
it('a definitive write refusal preserves server copy and calls for manual submission', async () => {
  const r = rig();
  await r.ready();
  r.intercept(async (p) =>
    p === '/transaction' ? response({ errorMessages: ['Recusado.'] }, 401) : undefined,
  );
  await expect(write(r).catch((error) => actionFailure(error))).resolves.toMatchObject({
    messages: ['Recusado.'],
    recovery: 'Nada foi salvo. Confira os dados e envie novamente.',
  });
  expect(r.calls.filter((c) => c.path === '/transaction')).toHaveLength(1);
});
it('reviews drafts, sent text and operations across branches, then erases only the deleted UUID', async () => {
  const r = rig();
  await r.ready();
  const data = new Map<string, string>();
  const store = new ScopedDeviceStore(
    {
      async getItem(k) {
        return data.get(k) ?? null;
      },
      async getAllKeys() {
        return [...data.keys()];
      },
      async setItem(k, v) {
        data.set(k, v);
      },
      async removeItem(k) {
        data.delete(k);
      },
    },
    r.engine,
    async () => 'hash',
  );
  const key = 'loto.draft.v1:' + userId + ':hash:' + otherBranch + ':ledger/create';
  const foreign = key.replace(userId, otherBranch);
  data.set(foreign, 'unrelated');
  data.set(key, JSON.stringify({ userId, value: { revision: '1' } }));
  expect(await store.reviewDeletion(userId)).toEqual({
    blocked: false,
    drafts: ['Nova transação'],
  });
  data.set(key, JSON.stringify({ userId, value: { revision: '1', sent: 'x' } }));
  expect((await store.reviewDeletion(userId)).blocked).toBe(true);
  data.delete(key);
  data.set(key.replace('draft', 'operation'), 'pending');
  expect((await store.reviewDeletion(userId)).blocked).toBe(true);
  data.set('loto.workstation.v1:' + userId + ':hash:' + branchId, 'desk');
  await store.eraseDeletedUser(userId);
  expect([...data.keys()]).toEqual([foreign]);
});

it('waits for a concurrent screen authority check during preflight, then sends once', async () => {
  const r = await shortSession();
  r.advance(49000);
  const release = deferred<void>();
  let entry: Promise<void> | undefined;
  let checking = false;
  r.intercept(async (path) => {
    if (path === '/operator/self-context' && !entry) {
      checking = true;
      entry = r.engine.verifyEntry({ selfContext: true });
    } else if (checking && path === '/user/profile') {
      await release.promise;
    }
    return undefined;
  });
  // The renewal's first profile read must succeed before starting the competing check.
  const active = r.engine.subscribe(() => {
    if (r.engine.getSnapshot().selfStatus === 'checking') {
      active();
      setTimeout(() => release.resolve(), 25);
    }
  });
  const result = write(r);
  await expect(result).resolves.toBeDefined();
  await entry;
  expect(r.calls.filter((c) => c.path === '/transaction')).toHaveLength(1);
});

it('rolls back the pending transaction and only its own draft mark when renewal changes role', async () => {
  const r = await shortSession();
  const store = new ScopedDeviceStore(new MemoryDevice(), r.engine, async () => 'hash');
  const scope = await store.scope(r.engine.getSnapshot().scope);
  const resource = 'ledger/create';
  const make = (at: typeof scope) =>
    new FinancialOperation(r.engine, store, at, resource, () => branchId);
  await store.write('draft', scope, resource, {
    revision: 'one',
    input: { amount: 1 },
    base: null,
    sent: userId,
  });
  r.advance(49000);
  let renewing = false;
  r.intercept(async (path) => {
    if (path === '/user/renew-token') {
      renewing = true;
      r.role('Member');
    }
    if (!renewing && path === '/branch/current')
      return response(
        {
          branch: { id: branchId, name: 'Filial', role: 'Admin' },
          branchLocalDate: '2026-10-27',
          branchLocalDateTime: '2026-10-27T09:00:49',
        },
        200,
        { date: 'Tue, 27 Oct 2026 12:00:49 GMT' },
      );
    if (!renewing && path === '/user/profile')
      return response(profile, 200, { date: 'Tue, 27 Oct 2026 12:00:49 GMT' });
    return undefined;
  });
  const result = await make(scope).submit({
    operation: 'transaction',
    payload: { date: '2026-10-27', value: 1, accountId: branchId, transactionTypeId: branchId },
    textId: userId,
  });
  expect(result.kind).toBe('cancelled');
  expect(renewing).toBe(true);
  expect(r.calls.some((c) => c.path === '/transaction')).toBe(false);
  const next = await store.scope(r.engine.getSnapshot().scope);
  expect(await make(next).inspect()).toEqual({ status: 'none' });
  expect(await store.reviewDeletion(userId)).toEqual({
    blocked: false,
    drafts: ['Nova transação'],
  });
});
