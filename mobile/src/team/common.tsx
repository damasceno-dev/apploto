import { useRef, useState } from 'react';
import { getInvitation, type ApiClient, type ResponseInvitationJson } from '@loto/api';
import { formatInstant } from '@loto/core';
import type { SentText } from '@/data/sent-text';
import { useAdminCommand, CommandNotices } from '@/admin/common';
import { Button, Notice, Stepper } from '@/ui';

export async function pendingInvitations(client: ApiClient, signal?: AbortSignal) {
  const invitations = new Map<string, ResponseInvitationJson>();
  for (let page = 1; ; page++) {
    const { data } = await getInvitation(
      { Status: 'Pending', Page: page, PageSize: 100 },
      { client, signal },
    );
    for (const invitation of data.items) invitations.set(invitation.id, invitation);
    if (data.page * data.pageSize >= data.totalCount) return [...invitations.values()];
    if (!data.items.length) throw new Error('Não foi possível conferir todos os convites.');
  }
}

export function invitationExpiry(invitation: ResponseInvitationJson) {
  return formatInstant(invitation.expiresAt, Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export function useTeamCommand() {
  const command = useAdminCommand();
  const reconcile = useRef<(() => Promise<void>) | null>(null);
  const [checking, setChecking] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const readLock = useRef(false);
  async function run<T>(
    send: () => Promise<T>,
    accept: (value: T) => Promise<void> | void,
    read: () => Promise<void>,
    text?: SentText,
  ) {
    if (command.blocked || readLock.current) return;
    await command.run(
      async () => {
        reconcile.current = read;
        setReadFailed(false);
        return send();
      },
      accept,
      text,
    );
  }
  async function reread() {
    if (readLock.current || !reconcile.current) return;
    readLock.current = true;
    setChecking(true);
    setReadFailed(false);
    try {
      await reconcile.current();
      command.clear();
    } catch {
      setReadFailed(true);
    } finally {
      readLock.current = false;
      setChecking(false);
    }
  }
  return {
    ...command,
    base: command,
    run,
    checking,
    readFailed,
    reread,
    blocked: command.blocked || checking,
  };
}
export type TeamCommand = ReturnType<typeof useTeamCommand>;

export function TeamCommandStatus({ command }: { command: TeamCommand }) {
  return (
    <>
      <CommandNotices
        command={command.base}
        receipt="Alteração confirmada."
        reconcile={() => void command.reread()}
      />
      {command.readFailed ? (
        <Notice
          kind="warning"
          title="Não foi possível verificar o resultado"
          actions={
            <Button
              label="Conferir novamente"
              loading={command.checking}
              onPress={() => void command.reread()}
            />
          }
        />
      ) : null}
    </>
  );
}

export function TeamSteps({
  titles,
  step,
  command,
  skipped = [],
}: {
  titles: readonly string[];
  step: number;
  command: TeamCommand;
  skipped?: readonly number[];
}) {
  return (
    <Stepper
      steps={titles.map((title, index) => ({
        title,
        status:
          index < step
            ? skipped.includes(index)
              ? 'skipped'
              : 'done'
            : index > step
              ? 'not-started'
              : command.pending
                ? 'saving'
                : command.uncertain
                  ? 'uncertain'
                  : 'current',
      }))}
    />
  );
}
