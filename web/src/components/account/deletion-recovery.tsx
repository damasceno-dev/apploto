'use client';
import { clearDeletedRecords } from '@/client/storage/account-records';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { postUserDeletionReceipt } from '@loto/api';
import { announceDeletion, useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { failureMessages, useAccountAction } from './account-kit';
import { entryNotices, leaveEntryNotice } from './entry-notice';

// Entrar can be remounted when the session read retires the old query scope.
// Keep only the public result for this document, outside that scope. Never
// retain the credential, receipt or account identifier in the confirmation.
let confirmation: string | null = null;
const changed = 'loto:deletion-confirmed';
function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  return () => window.removeEventListener(changed, listener);
}
const key = 'loto-deletion-receipt';
export function keepReceipt(value: string | null, hash?: string) {
  try {
    if (value) {
      confirmation = null;
      sessionStorage.setItem(key, JSON.stringify({ receipt: value, hash }));
    } else sessionStorage.removeItem(key);
  } catch {
    return false;
  }
  return true;
}

export function deleted(hash: string) {
  announceDeletion(hash);
  const cleared = clearDeletedRecords(hash);
  keepReceipt(null);
  leaveEntryNotice(cleared ? 'account-deleted' : 'account-cleanup');
  window.location.replace('/entrar');
}

export function DeletionRecovery({
  receipt,
  hash,
  userId,
  messages = [],
}: {
  receipt: string;
  hash: string;
  userId?: string;
  messages?: readonly string[];
}) {
  const action = useAccountAction();
  const session = useSession();
  const [checked, setChecked] = useState(false);
  // The identity screen can be on its way to Entrar after a lost command.
  // Let the session read settle before starting a request on a departing page.
  const leaving = !!userId && (session.recovering || !session.snapshot.user);
  async function check() {
    const result = await action.run((options) => postUserDeletionReceipt({ receipt }, options));
    if (result?.data.confirmed) {
      if (!userId) {
        confirmation =
          entryNotices[clearDeletedRecords(hash) ? 'account-deleted' : 'account-cleanup'];
        keepReceipt(null);
        window.dispatchEvent(new Event(changed));
        announceDeletion(hash);
        return;
      }
      if (session.snapshot.user?.userId === userId) await session.logout().catch(() => null);
      else if (session.snapshot.user) {
        announceDeletion(hash);
        clearDeletedRecords(hash);
        keepReceipt(null);
        return;
      }
      deleted(hash);
    } else setChecked(true);
  }
  return (
    <Notice
      kind="warning"
      live="assertive"
      title="Resultado não confirmado"
      messages={[...messages, ...failureMessages(action.failure)]}
      actions={
        <Button
          variant="secondary"
          disabled={leaving}
          loading={action.pending}
          onClick={() => void check()}
        >
          Verificar o resultado
        </Button>
      }
    >
      <p>
        {checked
          ? 'Ainda não foi possível confirmar a exclusão. Consulte seu e-mail ou verifique novamente.'
          : 'Não foi possível confirmar se a conta foi excluída.'}{' '}
        A verificação não repete a exclusão.
      </p>
    </Notice>
  );
}

export function EntryDeletionRecovery() {
  const notice = useSyncExternalStore(
    subscribe,
    () => confirmation,
    () => null,
  );
  const [receipt, setReceipt] = useState<{ receipt: string; hash: string } | null>(null);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) {
        const data = JSON.parse(saved);
        if (typeof data?.receipt === 'string' && typeof data?.hash === 'string')
          queueMicrotask(() => setReceipt(data));
      }
    } catch {
      /* Storage unavailable. */
    }
  }, []);
  if (notice) return <Notice kind="success" live="polite" title={notice} />;
  return receipt ? <DeletionRecovery receipt={receipt.receipt} hash={receipt.hash} /> : null;
}
