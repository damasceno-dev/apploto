import { ScopedDeviceStore, DeviceDraftStore } from '../../src/storage/scoped';
import { assertDeviceSafe } from '../../src/storage/privacy';
import { NavigationIntentStore, safeDestination } from '../../src/data/navigation';
import { branchId, deferred, otherBranch, rig, userId } from './support';
import { MemoryDevice } from './device';
const stringInput = (value: unknown): value is { notes: string } =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { notes?: unknown }).notes === 'string';
it.each([
  { password: 'x' },
  { nested: { refreshToken: 'x' } },
  { url: '/invitation#token=secret' },
  { base: { version: 123 } },
  { value: Infinity },
])('refuses credential/version-like or non-JSON draft payloads', (value) => {
  expect(() => assertDeviceSafe(value)).toThrow();
});
it('device cleanup exposes counts only and explicitly removes quarantined inputs across owners, preserving credentials', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  const scope = await store.scope(r.engine.getSnapshot().scope);
  await store.write('draft', scope, 'form', { notes: 'private' });
  device.values.set('loto.operation.v1:other:email:branch:form', '{unreadable unresolved record');
  device.values.set('loto.navigation.intent.v1', '{}');
  device.values.set('loto.install.v1', '1');
  device.values.set('unrelated', 'keep');
  const review = await store.inspectRetainedData();
  expect(review).toEqual({ drafts: 1, operations: 1, intents: 1 });
  expect(JSON.stringify(review)).not.toContain('private');
  expect(await store.discardRetainedData(review, false)).toBe(false);
  expect(await store.discardRetainedData(review, true)).toBe(true);
  expect([...device.values.keys()]).toEqual(['loto.install.v1', 'unrelated']);
  expect(await store.discardRetainedData(review, true)).toBe(false);
});
it('cleanup refuses stale review and active financial work, and surfaces removal failures', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  const scope = await store.scope(r.engine.getSnapshot().scope);
  await store.write('draft', scope, 'form', { notes: 'first' });
  const old = await store.inspectRetainedData();
  await store.write('draft', scope, 'form', { notes: 'new edit' });
  await expect(store.discardRetainedData(old, true)).rejects.toThrow('mudaram');
  const review = await store.inspectRetainedData();
  const release = store.claimOperation('financial')!;
  await expect(store.discardRetainedData(review, true)).rejects.toThrow('andamento');
  release();
  jest.spyOn(device, 'removeItem').mockRejectedValueOnce(new Error('unavailable'));
  await expect(store.discardRetainedData(review, true)).rejects.toThrow('unavailable');
  expect(device.values.size).toBe(1);
});
it('anonymous navigation expires in memory, never survives restart, and rejects old null-time persisted records', async () => {
  const r = rig();
  const device = new MemoryDevice();
  let now = 0;
  const nav = new NavigationIntentStore(device, r.engine, () => now);
  await nav.hold('/transacoes');
  expect(device.values.size).toBe(0);
  await r.ready();
  expect(
    await new NavigationIntentStore(device, r.engine, () => now).resolve(async () => true),
  ).toBeNull();
  now = 1800000;
  expect(await nav.resolve(async () => true)).toBeNull();
  device.values.set(
    'loto.navigation.intent.v1',
    JSON.stringify({
      v: 1,
      userId: null,
      branchId: null,
      destination: '/transacoes',
      origin: [],
      serverCapturedAt: null,
    }),
  );
  expect(await nav.resolve(async () => true)).toBeNull();
  expect(device.values.size).toBe(0);
});
it('acknowledges only the saved draft snapshot and requires fresh resource access before restore', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  let revision = 0;
  const drafts = new DeviceDraftStore(store, () => `revision-${++revision}`);
  const scope = await store.scope(r.engine.getSnapshot().scope);
  const first = await drafts.save(scope, 'close:one', { notes: 'primeiro' }, { notes: 'servidor' });
  await drafts.save(scope, 'close:one', { notes: 'novo' }, { notes: 'servidor' });
  await drafts.acknowledge(scope, 'close:one', first.revision);
  const denied = jest.fn(async () => false);
  await expect(drafts.restore(scope, 'close:one', stringInput, denied)).rejects.toThrow();
  const found = await drafts.restore(scope, 'close:one', stringInput, async () => true);
  expect(found).toMatchObject({
    status: 'found',
    value: { input: { notes: 'novo' }, base: { notes: 'servidor' } },
  });
});
it('marks a text as sent before its write leaves, and unsends only that very text', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  let revision = 0;
  const drafts = new DeviceDraftStore(store, () => `revision-${++revision}`);
  const scope = await store.scope(r.engine.getSnapshot().scope);
  const read = () => drafts.restore(scope, 'form', stringInput, async () => true);
  await drafts.save(scope, 'form', { notes: 'digitado' }, null);
  const sealed = await drafts.seal(scope, 'form', { notes: 'enviado' }, null, 'send-1');
  expect(await read()).toMatchObject({
    status: 'found',
    value: { revision: sealed!.revision, input: { notes: 'enviado' }, sent: 'send-1' },
  });
  // Another text took its place: a late refusal of the sent one leaves it as it is.
  const later = await drafts.save(scope, 'form', { notes: 'outro' }, null);
  await drafts.unseal(scope, 'form', sealed!.revision);
  expect(await read()).toMatchObject({ status: 'found', value: { revision: later.revision } });
  // The sent one itself, refused, is unsent again.
  const again = await drafts.seal(scope, 'form', { notes: 'enviado' }, null, 'send-2');
  await drafts.unseal(scope, 'form', again!.revision);
  const unsent = await read();
  expect(unsent).toMatchObject({ status: 'found', value: { revision: again!.revision } });
  expect(unsent.status === 'found' && 'sent' in unsent.value).toBe(false);
  // A registered one goes; the same revision a second time is gone already.
  const registered = await drafts.seal(scope, 'form', { notes: 'enviado' }, null, 'send-3');
  expect(await drafts.acknowledge(scope, 'form', registered!.revision)).toBe(true);
  expect(await drafts.acknowledge(scope, 'form', registered!.revision)).toBe(false);
  expect(await read()).toEqual({ status: 'none' });
});
it('clears or unsends, for a request found registered or not, only the text that request marked', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  let revision = 0;
  const drafts = new DeviceDraftStore(store, () => `revision-${++revision}`);
  const scope = await store.scope(r.engine.getSnapshot().scope);
  const read = () => drafts.restore(scope, 'form', stringInput, async () => true);
  // The text of a later send (marked by it) is not the text of the earlier one.
  await drafts.seal(scope, 'form', { notes: 'R$ 200' }, null, 'send-later');
  expect(await drafts.forgetMarked(scope, 'form', 'send-earlier')).toBe(false);
  await drafts.unmarkMarked(scope, 'form', 'send-earlier');
  expect(await read()).toMatchObject({
    status: 'found',
    value: { input: { notes: 'R$ 200' }, sent: 'send-later' },
  });
  // Nor is an unsent text.
  await drafts.save(scope, 'form', { notes: 'R$ 300' }, null);
  expect(await drafts.forgetMarked(scope, 'form', 'send-later')).toBe(false);
  const kept = await read();
  expect(kept).toMatchObject({ status: 'found', value: { input: { notes: 'R$ 300' } } });
  expect(kept.status === 'found' && 'sent' in kept.value).toBe(false);
  // The text a send marked is unsent again when that send was found not registered...
  await drafts.seal(scope, 'form', { notes: 'R$ 400' }, null, 'send-own');
  await drafts.unmarkMarked(scope, 'form', 'send-own');
  const unmarked = await read();
  expect(unmarked).toMatchObject({ status: 'found', value: { input: { notes: 'R$ 400' } } });
  expect(unmarked.status === 'found' && 'sent' in unmarked.value).toBe(false);
  // ... and goes when it was.
  await drafts.seal(scope, 'form', { notes: 'R$ 400' }, null, 'send-own');
  expect(await drafts.forgetMarked(scope, 'form', 'send-own')).toBe(true);
  expect(await read()).toEqual({ status: 'none' });
});
it('writes the text of a visit only over nothing or its own, and a copy it cannot read goes only while it still cannot', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  let revision = 0;
  const drafts = new DeviceDraftStore(store, () => `revision-${++revision}`);
  const scope = await store.scope(r.engine.getSnapshot().scope);
  const key = store.key('draft', scope, 'form');
  const read = () => drafts.restore(scope, 'form', stringInput, async () => true);
  // A copy that cannot be read is not written over, by a change or by a send.
  device.values.set(key, '{not json');
  expect(await drafts.keepOver(scope, 'form', { notes: 'novo' }, null, null)).toEqual({
    status: 'taken',
  });
  expect(await drafts.sealOver(scope, 'form', { notes: 'novo' }, null, null, 'send')).toEqual({
    status: 'taken',
  });
  expect(device.values.get(key)).toBe('{not json');
  // Neither is one this form cannot validate, unless this visit wrote it.
  const other = await drafts.save(scope, 'form', { other: 1 }, null);
  expect(await read()).toEqual({ status: 'corrupt' });
  expect(await drafts.keepOver(scope, 'form', { notes: 'novo' }, null, null)).toEqual({
    status: 'taken',
  });
  expect(
    await drafts.keepOver(scope, 'form', { notes: 'novo' }, null, other.revision),
  ).toMatchObject({ status: 'kept' });
  // Discarded while it reads as a text of this form: it stays, to be offered.
  expect(await drafts.discardUnreadable(scope, 'form', stringInput)).toBe('readable');
  expect(await read()).toMatchObject({ status: 'found', value: { input: { notes: 'novo' } } });
  // Discarded while it still cannot be read: it goes; with nothing there, nothing goes.
  device.values.set(key, '{not json');
  expect(await drafts.discardUnreadable(scope, 'form', stringInput)).toBe('gone');
  expect(await read()).toEqual({ status: 'none' });
  expect(await drafts.discardUnreadable(scope, 'form', stringInput)).toBe('gone');
  // Over nothing, a text is written.
  expect(await drafts.keepOver(scope, 'form', { notes: 'outro' }, null, null)).toMatchObject({
    status: 'kept',
  });
});
it('leaves no unsent copy of a text the device may not keep before it is sent', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  const drafts = new DeviceDraftStore(store, () => 'revision');
  const scope = await store.scope(r.engine.getSnapshot().scope);
  await drafts.save(scope, 'form', { notes: 'https://x.test/a' }, null);
  // What is sent now carries what looks like an access code: it is not kept, and neither is the
  // older copy, which would otherwise be offered as the unsent text of this form.
  expect(
    await drafts.seal(scope, 'form', { notes: 'https://x.test/a?token=abc' }, null, 'send'),
  ).toBeNull();
  expect(device.values.size).toBe(0);
  // Neither kept nor removed: nothing may be sent.
  await drafts.save(scope, 'form', { notes: 'antes' }, null);
  device.fail = true;
  await expect(drafts.seal(scope, 'form', { notes: 'depois' }, null, 'send')).rejects.toThrow();
});
it('keeps branch partitions separate and fences writes from the switched-away scope', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  const drafts = new DeviceDraftStore(store, () => 'revision');
  const a = await store.scope(r.engine.getSnapshot().scope);
  await drafts.save(a, 'form', { notes: 'Alfa' }, {});
  await r.engine.selectBranch(otherBranch);
  const b = await store.scope(r.engine.getSnapshot().scope);
  expect(await drafts.restore(b, 'form', stringInput, async () => true)).toEqual({
    status: 'none',
  });
  await expect(drafts.save(a, 'form', { notes: 'late' }, {})).rejects.toThrow();
  await r.engine.selectBranch(branchId);
  const returned = await store.scope(r.engine.getSnapshot().scope);
  expect(await drafts.restore(returned, 'form', stringInput, async () => true)).toMatchObject({
    status: 'found',
    value: { input: { notes: 'Alfa' } },
  });
});
it('retains non-secret local edits while connectivity is down without authorizing financial writes', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  const scope = await store.scope(r.engine.getSnapshot().scope);
  await r.engine.connectivity(false);
  await new DeviceDraftStore(store, () => 'r').save(scope, 'form', { notes: 'sem rede' }, {});
  expect(r.engine.getSnapshot().writesPaused).toBe(true);
  expect(device.values.size).toBe(1);
});
it('reports unreadable/corrupt/foreign records rather than adopting their contents', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const store = new ScopedDeviceStore(device, r.engine, async () => 'email-hash');
  const scope = await store.scope(r.engine.getSnapshot().scope);
  const key = store.key('draft', scope, 'form');
  device.values.set(key, '{broken');
  expect(await store.read('draft', scope, 'form', stringInput)).toEqual({ status: 'corrupt' });
  device.values.set(
    key,
    JSON.stringify({
      v: 1,
      userId: 'foreign',
      emailKey: scope.emailKey,
      branchId: scope.branchId,
      resource: 'form',
      value: { notes: 'private' },
    }),
  );
  expect(await store.read('draft', scope, 'form', stringInput)).toEqual({ status: 'corrupt' });
  device.fail = true;
  await expect(store.read('draft', scope, 'form', stringInput)).rejects.toThrow('unavailable');
});
it.each([
  'https://evil.invalid/path',
  '//evil.invalid/path',
  '/invitation#token=secret',
  '/reset-password',
  '/conta/reset/secret',
  '/transacoes/eyJabcdef.abc.abc',
  '/conta/token/secret',
  '/transacoes?token=x',
  '/transacoes?focus=eyJabcdef.abc.abc',
  '/transacoes%0aevil',
  '/api/user',
  '/transacoes?focus=x#secret',
])('rejects unsafe or capability navigation destinations: %s', (path) => {
  expect(safeDestination(path)).toBeNull();
});
it('a link held while an earlier one is being checked is not written over by it, and is the one resumed next', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  expect(device.values.has('loto.navigation.intent.v1')).toBe(true);
  const checked = deferred<boolean>();
  const resolving = nav.resolve(() => checked.promise);
  await nav.hold('/clientes', branchId);
  checked.resolve(true);
  expect(await resolving).toBeNull();
  expect(JSON.parse(device.values.get('loto.navigation.intent.v1')!)).toMatchObject({
    destination: '/clientes',
  });
  expect(await nav.resolve(async () => true)).toMatchObject({ destination: '/clientes' });
});
it('a link acknowledged while it is being checked is not written back, nor resumed', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  const checked = deferred<boolean>();
  const resolving = nav.resolve(() => checked.promise);
  await nav.acknowledge();
  checked.resolve(true);
  expect(await resolving).toBeNull();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(false);
});
/** The device's reads of the link wait until released (what they read is taken when they are asked). */
const holdReads = (device: MemoryDevice) => {
  const read = deferred<void>();
  const getItem = device.getItem.bind(device);
  device.getItem = async (name: string) => {
    const raw = await getItem(name);
    await read.promise;
    return raw;
  };
  return {
    release: () => read.resolve(),
    restore: () => {
      device.getItem = getItem;
    },
  };
};
it('a link held while an earlier one fails its check is not removed for it, and is the one resumed next', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  const checked = deferred<boolean>();
  const resolving = nav.resolve(() => checked.promise);
  await nav.hold('/clientes', branchId);
  checked.resolve(false);
  expect(await resolving).toBeNull();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(true);
  expect(await nav.resolve(async () => true)).toMatchObject({ destination: '/clientes' });
});
it('a link held while an earlier one that cannot be read is being read is not removed for it', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  device.values.set('loto.navigation.intent.v1', '{not a link');
  const reads = holdReads(device);
  const resolving = nav.resolve(async () => true);
  // Held while the earlier one is read: its write lands after that read.
  const holding = nav.hold('/clientes', branchId);
  reads.release();
  await holding;
  expect(await resolving).toBeNull();
  reads.restore();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(true);
  expect(await nav.resolve(async () => true)).toMatchObject({ destination: '/clientes' });
});
it('a link held while one of another branch is being discarded is not removed for it', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', otherBranch);
  const reads = holdReads(device);
  const discarding = nav.discardForeignBranch(branchId);
  // Held while the earlier one is read: its write lands after that read.
  const holding = nav.hold('/clientes', branchId);
  reads.release();
  await holding;
  await discarding;
  reads.restore();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(true);
  expect(await nav.resolve(async () => true)).toMatchObject({ destination: '/clientes' });
});
it('a link whose write-back lands after a newer one was held is not resumed, and the newer one stays for the next check', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  // The device holds the next write: the write-back of the link being resumed.
  const setItem = device.setItem.bind(device);
  const asked = deferred<void>();
  const written = deferred<void>();
  let writes = 0;
  device.setItem = async (name: string, value: string) => {
    if (++writes === 1) {
      asked.resolve();
      await written.promise;
    }
    return setItem(name, value);
  };
  const resolving = nav.resolve(async () => true);
  await asked.promise;
  const holding = nav.hold('/clientes', branchId);
  written.resolve();
  await holding;
  device.setItem = setItem;
  expect(await resolving).toBeNull();
  expect(JSON.parse(device.values.get('loto.navigation.intent.v1')!)).toMatchObject({
    destination: '/clientes',
  });
  expect(await nav.resolve(async () => true)).toMatchObject({ destination: '/clientes' });
});
it('acknowledging the link resumed removes it only: one held since stays for the next check', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  const resumed = await nav.resolve(async () => true);
  expect(resumed).toMatchObject({ destination: '/transacoes' });
  await nav.hold('/clientes', branchId);
  await nav.acknowledge(resumed!, r.engine.getSnapshot().scope);
  expect(await nav.resolve(async () => true)).toMatchObject({ destination: '/clientes' });
});
it('a link held before the server time is known, acknowledged while the device still removes the older one, does not come back', async () => {
  const r = rig();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  // The device's removals wait until released.
  const removeItem = device.removeItem.bind(device);
  const removed = deferred<void>();
  device.removeItem = async (name: string) => {
    await removed.promise;
    return removeItem(name);
  };
  const holding = nav.hold('/transacoes?date=2026-10-27', branchId);
  const acknowledging = nav.acknowledge();
  removed.resolve();
  await holding;
  await acknowledging;
  device.removeItem = removeItem;
  await r.ready();
  expect(await nav.resolve(async () => true)).toBeNull();
});
it('a place captured again is another link: acknowledging the one resumed leaves the new one for the next check', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  const resumed = await nav.resolve(async () => true);
  expect(resumed).toMatchObject({ destination: '/transacoes' });
  // The same place captured again, before the server's time moved on.
  await nav.hold('/transacoes', branchId);
  const taken = await nav.acknowledge(resumed!, r.engine.getSnapshot().scope);
  expect(await nav.resolve(async () => true)).toMatchObject({ destination: '/transacoes' });
  // The one resumed was not the link held any more: nothing opens for it.
  expect(taken).toBe(false);
});
it('a link kept without its own identity (an earlier build) is removed, not resumed', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  device.values.set(
    'loto.navigation.intent.v1',
    JSON.stringify({
      v: 1,
      userId,
      branchId,
      destination: '/transacoes',
      origin: [],
      serverCapturedAt: r.engine.serverNow(),
    }),
  );
  const nav = new NavigationIntentStore(device, r.engine);
  expect(await nav.resolve(async () => true)).toBeNull();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(false);
});
/** The device holds its next write of the link until released. */
const holdNextWrite = (device: MemoryDevice) => {
  const setItem = device.setItem.bind(device);
  const asked = deferred<void>();
  const written = deferred<void>();
  let writes = 0;
  device.setItem = async (name: string, value: string) => {
    if (++writes === 1) {
      asked.resolve();
      await written.promise;
    }
    return setItem(name, value);
  };
  return {
    asked: asked.promise,
    release: () => written.resolve(),
    restore: () => {
      device.setItem = setItem;
    },
  };
};
it('the links cleared while the one being resumed is written back: it is not resumed, nor kept', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  const write = holdNextWrite(device);
  const resolving = nav.resolve(async () => true);
  await write.asked;
  const clearing = nav.acknowledge();
  write.release();
  await clearing;
  write.restore();
  expect(await resolving).toBeNull();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(false);
});
it('a link discarded for another branch while it is written back is not resumed, nor kept', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes', branchId);
  const write = holdNextWrite(device);
  const resolving = nav.resolve(async () => true);
  await write.asked;
  const discarding = nav.discardForeignBranch(otherBranch);
  write.release();
  await discarding;
  write.restore();
  expect(await resolving).toBeNull();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(false);
});
it.each([
  ['the first check writes it back first', ['first', 'again'] as const],
  ['the check started again writes it back first', ['again', 'first'] as const],
])(
  'a link checked again while it is being checked (its screen rendered again) is resumed by that check, and taken by its acknowledgement: %s',
  async (_, order) => {
    const r = rig();
    const device = new MemoryDevice();
    const nav = new NavigationIntentStore(device, r.engine, () => 0);
    // Held before the server's time is known: each check binds it to the time it is answered at.
    await nav.hold('/transacoes');
    await r.ready();
    const at = r.engine.serverNow()!;
    const first = deferred<boolean>();
    const again = deferred<boolean>();
    const checks = {
      first: { answer: first, done: nav.resolve(() => first.promise), at },
      again: { answer: again, done: nav.resolve(() => again.promise), at: at + 1000 },
    };
    const serverNow = r.engine.serverNow;
    try {
      for (const name of order) {
        const check = checks[name];
        r.engine.serverNow = () => check.at;
        check.answer.resolve(true);
        await check.done;
      }
    } finally {
      r.engine.serverNow = serverNow;
    }
    const resumed = await checks.again.done;
    expect(resumed).toMatchObject({ destination: '/transacoes', serverCapturedAt: at + 1000 });
    expect(await nav.acknowledge(resumed!, r.engine.getSnapshot().scope)).toBe(true);
    expect(device.values.has('loto.navigation.intent.v1')).toBe(false);
  },
);
it('a link whose check fails after another check of it wrote it back is removed, and not resumed', async () => {
  const r = rig();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine, () => 0);
  await nav.hold('/transacoes');
  await r.ready();
  const passed = deferred<boolean>();
  const failed = deferred<boolean>();
  const passing = nav.resolve(() => passed.promise);
  const failing = nav.resolve(() => failed.promise);
  passed.resolve(true);
  expect(await passing).toMatchObject({ destination: '/transacoes' });
  failed.resolve(false);
  expect(await failing).toBeNull();
  expect(device.values.has('loto.navigation.intent.v1')).toBe(false);
  expect(await nav.resolve(async () => true)).toBeNull();
});
/** A link captured before a branch was chosen, as kept on the device. */
const branchless = (r: ReturnType<typeof rig>) =>
  JSON.stringify({
    v: 1,
    id: 'capture-1',
    userId,
    branchId: null,
    destination: '/transacoes',
    origin: [],
    serverCapturedAt: r.engine.serverNow(),
  });
it('a check refused in a session scope the session moved on from removes nothing: the next scope checks the link for itself, and resumes it', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  device.values.set('loto.navigation.intent.v1', branchless(r));
  const nav = new NavigationIntentStore(device, r.engine);
  const refused = deferred<boolean>();
  const checking = nav.resolve(() => refused.promise);
  // Another branch is chosen, and checks the same link; its write-back waits.
  await r.engine.selectBranch(otherBranch);
  const write = holdNextWrite(device);
  const checkingAgain = nav.resolve(async () => true);
  await write.asked;
  // The first branch's check is refused while that write-back waits.
  refused.resolve(false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  write.release();
  write.restore();
  expect(await checking).toBeNull();
  const resumed = await checkingAgain;
  expect(resumed).toMatchObject({ destination: '/transacoes', branchId: otherBranch });
  expect(await nav.acknowledge(resumed!, r.engine.getSnapshot().scope)).toBe(true);
  expect(device.values.has('loto.navigation.intent.v1')).toBe(false);
});
it('a check whose write-back is reached after the session moved on writes nothing back, and resumes nothing', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  device.values.set('loto.navigation.intent.v1', branchless(r));
  const nav = new NavigationIntentStore(device, r.engine);
  // The write-back's own read of the link (the second read) waits until released.
  const getItem = device.getItem.bind(device);
  const asked = deferred<void>();
  const held = deferred<void>();
  let reads = 0;
  device.getItem = async (name: string) => {
    const raw = await getItem(name);
    if (++reads === 2) {
      asked.resolve();
      await held.promise;
    }
    return raw;
  };
  try {
    const checking = nav.resolve(async () => true);
    await asked.promise;
    await r.engine.selectBranch(otherBranch);
    held.resolve();
    expect(await checking).toBeNull();
  } finally {
    device.getItem = getItem;
  }
  // Not bound to the branch it was checked in: the branch chosen since checks it for itself.
  expect(JSON.parse(device.values.get('loto.navigation.intent.v1')!)).toMatchObject({
    branchId: null,
  });
  expect(await nav.resolve(async () => true)).toMatchObject({ branchId: otherBranch });
});
it('a link resumed in one session scope is not acknowledged once the session moved on from it', async () => {
  const r = rig();
  await r.ready();
  const device = new MemoryDevice();
  device.values.set('loto.navigation.intent.v1', branchless(r));
  const nav = new NavigationIntentStore(device, r.engine);
  const resumed = await nav.resolve(async () => true);
  const scope = r.engine.getSnapshot().scope;
  await r.engine.selectBranch(otherBranch);
  expect(await nav.acknowledge(resumed!, scope)).toBe(false);
  expect(device.values.has('loto.navigation.intent.v1')).toBe(true);
});
it('holds a validated link through the gate and checks every return origin before resuming', async () => {
  const r = rig();
  const device = new MemoryDevice();
  const nav = new NavigationIntentStore(device, r.engine);
  await nav.hold('/transacoes?date=2026-10-27', branchId, ['/turno/hoje']);
  expect(await nav.resolve(async () => true)).toBeNull();
  await r.ready();
  const checks = jest.fn(async () => true);
  expect(await nav.resolve(checks)).toMatchObject({
    branchId,
    destination: '/transacoes?date=2026-10-27',
    origin: ['/turno/hoje'],
  });
  expect(checks.mock.calls).toEqual([['/turno/hoje'], ['/transacoes?date=2026-10-27']]);
  await r.engine.selectBranch(otherBranch);
  expect(await nav.resolve(async () => true)).toBeNull();
});
