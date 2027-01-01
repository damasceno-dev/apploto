import { useEffect, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'expo-router';
import { postUserDeletionReceipt, isApiError } from '@loto/api';
import { useSession, useScopedApiClient } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { isServerId } from '@/session/credentials';
import { deletionReceipt } from '@/storage/native';

import { Button, Notice } from '@/ui';
import { capabilityLinks } from './capability';
import { AccountFailure, useAccountAction } from './forms';

type Ticket = { userId: string; receipt: string };
type Held = { checked?: boolean; ticket: Ticket; messages: readonly string[] };
let held: Held | null = null;
let sending = false;
const listeners = new Set<() => void>();
function publish(next: Held | null) {
  held = next;
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useHeldDeletion() {
  return useSyncExternalStore(subscribe, () => held);
}
export class InvalidDeletionReceipt extends Error {}
export async function restoreDeletion() {
  // A keychain error is transient. Only malformed bytes are irrecoverable.
  const raw = await deletionReceipt.read();
  if (raw === null) return;
  let ticket;
  try {
    ticket = JSON.parse(raw);
  } catch {
    throw new InvalidDeletionReceipt();
  }
  if (!isServerId(ticket?.receipt) || !isServerId(ticket?.userId))
    throw new InvalidDeletionReceipt();
  publish({ ticket, messages: [] });
}
export async function discardInvalidReceipt() {
  // Re-read before clearing so a recovered or replaced receipt is never lost.
  try {
    await restoreDeletion();
  } catch (error) {
    if (!(error instanceof InvalidDeletionReceipt)) throw error;
    await deletionReceipt.clear();
  }
}
export async function withReceipt(
  ticket: Ticket,
  send: () => Promise<void>,
  finish: () => Promise<void>,
) {
  if (sending || held) throw new Error('Verifique o resultado da exclusão anterior.');
  sending = true;
  try {
    await deletionReceipt.write(ticket);
    try {
      await send();
    } catch (error) {
      const refused =
        error instanceof SessionGateError ||
        (isApiError(error) &&
          (!error.dispatched ||
            (error.status !== undefined &&
              error.status !== null &&
              error.status >= 400 &&
              error.status < 500)));
      if (refused) {
        try {
          await deletionReceipt.clear();
        } catch {
          publish({ ticket, messages: isApiError(error) ? error.errorMessages : [] });
        }
      } else publish({ ticket, messages: isApiError(error) ? error.errorMessages : [] });
      throw error;
    }
    try {
      await finish();
      await deletionReceipt.clear();
    } catch {
      publish({
        ticket,
        messages: ['Confira a exclusão para concluir a limpeza deste dispositivo.'],
      });
    }
  } finally {
    sending = false;
  }
}
export function useFinishDeletion() {
  const { engine, navigation, store } = useSession();
  const router = useRouter();
  return async (userId: string) => {
    const current = engine.getSnapshot().user;
    if (!current || current.userId === userId) {
      if (!(await engine.endDeletedAccount(userId))) throw new Error();
      capabilityLinks.clear();
      await navigation.acknowledge();
      router.replace('/entrar');
    }
    await store.eraseDeletedUser(userId);
  };
}
export function useCooldown() {
  const [until, setUntil] = useState(0);
  useEffect(() => {
    if (!until) return;
    const tick = setTimeout(
      () => setUntil(0),
      Math.min(2147483647, Math.max(0, until - Date.now())),
    );
    return () => clearTimeout(tick);
  }, [until]);
  return {
    waiting: until !== 0,
    respect(error: unknown) {
      if (!isApiError(error) || error.status !== 429) return;
      const value = error.headers?.get('retry-after')?.trim();
      if (!value) return;
      const deadline = /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value);
      if (Number.isFinite(deadline)) setUntil(deadline);
    },
  };
}
export function DeletionRecovery({ record }: { record: Held }) {
  const client = useScopedApiClient();
  const finish = useFinishDeletion();
  const action = useAccountAction();
  const cooldown = useCooldown();
  const checked = record.checked;
  const router = useRouter();
  const { snapshot } = useSession();
  const { ticket } = record;
  return (
    <>
      <Notice
        kind="warning"
        title="Não foi possível confirmar se a conta foi excluída."
        messages={record.messages}
        body={
          (checked
            ? 'Ainda não há confirmação. Consulte seu e-mail ou verifique novamente. '
            : '') + 'A verificação não repete a exclusão.'
        }
      />
      {action.failure ? (
        <AccountFailure failure={action.failure} title="Não foi possível verificar a exclusão" />
      ) : null}
      <Button
        label="Verificar o resultado"
        testID="delete-check"
        loading={action.pending}
        disabled={
          cooldown.waiting || ['starting', 'recovering', 'closing'].includes(snapshot.status)
        }
        onPress={() =>
          void action.run(async () => {
            const { data } = await postUserDeletionReceipt({ receipt: ticket.receipt }, { client });
            if (data.confirmed !== true) {
              if (!checked) {
                publish({ ...record, checked: true });
                if (snapshot.user) router.replace('/conta/excluir');
              }
              return;
            }
            await finish(ticket.userId);
            await deletionReceipt.clear();
            publish(null);
          }, cooldown.respect)
        }
      />
    </>
  );
}
