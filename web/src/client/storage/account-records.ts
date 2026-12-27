import { deviceStorage, principalKey, sha256Hex } from './partition';
import { isOperationRecord } from '../mutations/operation-store';
import type { SessionUser } from '@/lib/bff-protocol';

const prefixes = ['loto:op:v1:', 'loto:draft:v1:'];

function records(storage: Storage, hash: string) {
  return Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(
    (name): name is string =>
      name !== null && prefixes.some((prefix) => name.startsWith(prefix + hash + ':')),
  );
}

// The migration grants this flag only to pre-upgrade principals. A new account with
// the same address must never adopt, inspect or delete the previous person's input.
export async function migrateRecords(user: SessionUser, storage = deviceStorage()) {
  if (!storage || user.legacyDeviceOwner !== true) return;
  const old = await sha256Hex(user.email);
  const current = await principalKey(user.userId, user.email);
  for (const name of records(storage, old)) {
    const target = name.replace(old, current);
    const value = storage.getItem(name);
    if (value === null) continue;
    if (storage.getItem(target) === null) storage.setItem(target, value);
    if (storage.getItem(target) === value && storage.getItem(name) === value)
      storage.removeItem(name);
  }
}

export function unresolvedRecord(storage: Storage, key: string) {
  if (key.endsWith(':plataforma:platform/submission')) return true;
  if (!key.startsWith('loto:op:v1:')) return false;
  try {
    const value = JSON.parse(storage.getItem(key) ?? 'null');
    return (
      !isOperationRecord(value) ||
      value.status === 'uncertain' ||
      value.everUncertain === true ||
      (value.status === 'pending' && value.dispatches > 0)
    );
  } catch {
    return true;
  }
}

export async function deletionRecords(user: SessionUser, storage = deviceStorage()) {
  if (!storage) throw new Error('Storage unavailable');
  await migrateRecords(user, storage);
  if (user.legacyDeviceOwner !== false && records(storage, await sha256Hex(user.email)).length)
    throw new Error('Legacy records need reconciliation');
  const hash = await principalKey(user.userId, user.email);
  return { hash, unresolved: records(storage, hash).some((k) => unresolvedRecord(storage, k)) };
}

// Only a confirmed server disposition authorizes the cleanup.
export function clearDeletedRecords(hash: string, storage = deviceStorage()) {
  if (!storage || !/^[a-f0-9]{64}$/.test(hash)) return false;
  try {
    for (const name of records(storage, hash)) storage.removeItem(name);
    return true;
  } catch {
    return false;
  }
}
