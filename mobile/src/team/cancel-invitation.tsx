import { useState } from 'react';
import {
  getInvitationId,
  hasApiErrorCode,
  postInvitationIdCancel,
  type ResponseInvitationJson,
} from '@loto/api';
import { UnreadableReceiptError, readableReceipt } from '@/data/sent-text';
import { useScopedApiClient, useSession } from '@/session/provider';
import { Button, ConfirmDialog, Notice, UncertainNotice, useToast } from '@/ui';
import { errorMessages, useAdminCommand } from '@/admin/common';

/** A cancelled invitation is stored `Expired` with `cancelledAt` (v70): it reads **Cancelado**. */
export const isCancelledInvitation = (invitation: Pick<ResponseInvitationJson, 'cancelledAt'>) =>
  !!invitation.cancelledAt;

/** What a read of the invitation says about a cancel whose answer was lost. */
export type CancelReading =
  | 'cancelled-by-me'
  | 'cancelled-by-other'
  | 'still-pending'
  | 'reissued'
  | 'accepted'
  | 'not-pending';

/**
 * Settles a lost cancel from `GET /invitation/{id}` (spec §6.16): only a cancellation stamped by this
 * user is this attempt's; one by someone else, a reissue, an acceptance or another ending is reported
 * as such, and a pending invitation at the revision shown means the cancel did not land.
 */
export function readCancel(
  shown: Pick<ResponseInvitationJson, 'issueRevision'>,
  fresh: ResponseInvitationJson,
  userId: string | null | undefined,
): CancelReading {
  if (fresh.cancelledAt)
    return userId && fresh.cancelledByUserId === userId ? 'cancelled-by-me' : 'cancelled-by-other';
  if (fresh.status === 'Accepted') return 'accepted';
  if (fresh.status === 'Pending')
    return (fresh.issueRevision ?? null) === (shown.issueRevision ?? null)
      ? 'still-pending'
      : 'reissued';
  return 'not-pending';
}

const readings: Record<CancelReading, { kind: 'success' | 'info' | 'warning'; title: string }> = {
  'cancelled-by-me': { kind: 'success', title: 'Convite cancelado no servidor.' },
  'cancelled-by-other': {
    kind: 'info',
    title: 'O convite foi cancelado por outra pessoa da filial.',
  },
  'still-pending': {
    kind: 'warning',
    title: 'O cancelamento não chegou ao servidor: o convite continua pendente.',
  },
  reissued: {
    kind: 'warning',
    title: 'O convite foi reenviado desde a sua leitura e continua pendente.',
  },
  accepted: { kind: 'info', title: 'O convite já foi aceito.' },
  'not-pending': { kind: 'info', title: 'O convite não está mais pendente.' },
};

/**
 * **Cancelar convite** (`POST /invitation/{id}/cancel`, v70) for the invitation on screen. It sends
 * the `issueRevision` displayed, so a link reissued meanwhile is never revoked (`INVITATION_CHANGED`).
 * Sent once and never resent on its own; a lost answer is settled by reading the invitation again.
 */
export function CancelInvitationDialog({
  invitation,
  visible,
  onClose,
  refetch,
  testID = 'invitation-cancel-dialog',
}: {
  invitation: ResponseInvitationJson;
  visible: boolean;
  onClose: () => void;
  refetch: () => Promise<void>;
  testID?: string;
}) {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const toast = useToast();
  const command = useAdminCommand();
  const [reading, setReading] = useState<CancelReading | null>(null);
  const [checking, setChecking] = useState(false);
  const [readError, setReadError] = useState<unknown>(null);
  const finished = reading !== null && reading !== 'still-pending';
  const refused = !!command.error && !command.uncertain;
  const changed = hasApiErrorCode(
    command.error,
    'INVITATION_CHANGED',
    'INVITATION_ALREADY_ACCEPTED',
    'INVITATION_NOT_PENDING',
  );
  const send = () => {
    if (command.blocked || finished) return;
    setReading(null);
    void command.run(
      async () => {
        const response = await postInvitationIdCancel(
          invitation.id,
          { issueRevision: invitation.issueRevision ?? null },
          { client },
        );
        if (!readableReceipt(response) || !response.data?.cancelledAt)
          throw new UnreadableReceiptError();
        return response.data;
      },
      async () => {
        setReading('cancelled-by-me');
        toast.show('Convite cancelado.');
        await refetch().catch(() => undefined);
      },
    );
  };
  const check = async () => {
    setChecking(true);
    setReadError(null);
    try {
      const fresh = (await getInvitationId(invitation.id, { client })).data;
      command.clear();
      setReading(readCancel(invitation, fresh, snapshot.user?.userId));
      await refetch().catch(() => undefined);
    } catch (error) {
      setReadError(error);
    } finally {
      setChecking(false);
    }
  };
  const notice = reading ? readings[reading] : null;
  return (
    <ConfirmDialog
      visible={visible}
      title={`Cancelar convite para ${invitation.email}?`}
      destructive
      busy={command.pending || checking}
      busyLabel={checking ? 'Lendo o convite…' : 'Cancelando…'}
      confirmLabel={finished ? 'Fechar' : 'Cancelar convite'}
      confirmDisabled={(command.uncertain || changed) && !finished}
      confirmDisabledReason={
        command.uncertain
          ? 'Leia o convite antes de decidir.'
          : changed
            ? 'Releia os convites antes de decidir.'
            : undefined
      }
      consequence="O link enviado deixa de valer e quem recebeu não consegue mais entrar por ele. Um novo convite para este e-mail pode ser enviado depois."
      onDismiss={onClose}
      onConfirm={() => (finished ? onClose() : send())}
      testID={testID}
    >
      {notice ? (
        <Notice kind={notice.kind} title={notice.title} testID={`${testID}-result`} />
      ) : null}
      {command.uncertain ? (
        <UncertainNotice
          testID={`${testID}-uncertain`}
          messages={errorMessages(command.error)}
          recovery={
            <Button
              label="Ler o convite"
              testID={`${testID}-check`}
              loading={checking}
              onPress={() => void check()}
            />
          }
        />
      ) : null}
      {readError ? (
        <Notice
          kind="warning"
          title="Não foi possível ler o convite agora."
          messages={errorMessages(readError)}
          actions={<Button label="Tentar ler de novo" onPress={() => void check()} />}
        />
      ) : null}
      {refused ? (
        <Notice
          kind="danger"
          testID={`${testID}-refused`}
          title="O convite não foi cancelado."
          messages={errorMessages(command.error)}
          actions={
            changed ? (
              <Button
                label="Reler convites"
                testID={`${testID}-reread`}
                onPress={() =>
                  void refetch()
                    .then(onClose)
                    .catch(() => undefined)
                }
              />
            ) : undefined
          }
        />
      ) : null}
      {command.postWriteError ? (
        <Notice
          kind="warning"
          title="Convite cancelado no servidor. A releitura da lista não foi concluída."
          messages={errorMessages(command.postWriteError)}
        />
      ) : null}
    </ConfirmDialog>
  );
}
