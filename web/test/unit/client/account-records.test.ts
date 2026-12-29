import { describe, expect, it } from 'vitest';
import {
  migrateRecords,
  clearDeletedRecords,
  deletionRecords,
} from '@/client/storage/account-records';
import { saveDraft } from '@/client/drafts/draft-store';
import { retirePartition } from '@/client/storage/partition';
import { storeOperation, newOperation } from '@/client/mutations/operation-store';
import { principalKey, sha256Hex } from '@/client/storage/partition';
import { MemoryStorage } from '../support/memory-storage';

const owner = {
  userId: 'original',
  email: 'owner@example.invalid',
  name: 'Pessoa',
  legacyDeviceOwner: true,
};
describe('account deletion on a shared device', () => {
  it('moves older input only for the original account and blocks an uncertain operation in another shop', async () => {
    const storage = new MemoryStorage();
    const old = await sha256Hex(owner.email);
    const current = await principalKey(owner.userId, owner.email);
    const draft = 'loto:draft:v1:' + old + ':a:form';
    const op = 'loto:op:v1:' + old + ':b:close';
    const other = 'loto:draft:v1:other:a:form';
    storage.setItem(other, 'other');
    storage.setItem(draft, 'draft');
    storage.setItem(
      op,
      JSON.stringify({
        ...newOperation('close', {}),
        status: 'uncertain',
        everUncertain: true,
        dispatches: 1,
        firstDispatchAfterMs: 1,
      }),
    );
    const replacement = { ...owner, userId: 'new', legacyDeviceOwner: false };
    expect((await deletionRecords(replacement, storage)).unresolved).toBe(false);
    expect(storage.getItem(draft)).toBe('draft');
    expect(await deletionRecords(owner, storage)).toEqual({ hash: current, unresolved: true });
    expect(storage.getItem(draft)).toBeNull();
    expect(storage.getItem(draft.replace(old, current))).toBe('draft');
    storage.removeItem(op.replace(old, current));
    expect((await deletionRecords(owner, storage)).unresolved).toBe(false);
    expect(clearDeletedRecords(current, storage)).toBe(true);
    expect(storage.keys()).toEqual([other]);
  });
  it('preserves conflicting legacy data and refuses deletion until reconciled', async () => {
    const storage = new MemoryStorage();
    const key = 'loto:draft:v1:' + (await sha256Hex(owner.email)) + ':a:form';
    storage.setItem(key, 'older');
    storage.failWrites = true;
    await expect(migrateRecords(owner, storage)).rejects.toThrow();
    storage.failWrites = false;
    const current = 'loto:draft:v1:' + (await principalKey(owner.userId, owner.email)) + ':a:form';
    storage.setItem(current, 'newer');
    await expect(deletionRecords(owner, storage)).rejects.toThrow();
    expect(storage.getItem(key)).toBe('older');
    expect(storage.getItem(current)).toBe('newer');
  });
  it('requires a decision about platform submission before deleting', async () => {
    const storage = new MemoryStorage();
    const key =
      'loto:draft:v1:' +
      (await principalKey(owner.userId, owner.email)) +
      ':plataforma:platform/submission';
    storage.setItem(key, '{}');
    expect((await deletionRecords(owner, storage)).unresolved).toBe(true);
  });
});

it('prevents a signing-out tab from flushing a delayed save after confirmed deletion', () => {
  const storage = new MemoryStorage();
  const partition = { userKey: 'f'.repeat(64), branchId: 'shop' };
  retirePartition(partition.userKey);
  expect(saveDraft(storage, partition, 'form', {}).ok).toBe(false);
  expect(storeOperation(storage, partition, 'form', newOperation('form', {}))).toBe(false);
  expect(storage.length).toBe(0);
});
