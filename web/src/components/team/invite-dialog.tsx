'use client';

import { useState } from 'react';
import {
  getInvitationId,
  getOperator,
  postInvitation,
  postInvitationIdCancel,
  postInvitationIdReissue,
  putOperatorOperatorId,
  type ResponseInvitationJson,
  type Role,
} from '@loto/api';
import { useGetBranchUsers, useGetOperator } from '@loto/api/queries';
import { roleLabels } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { ConfirmCommand, EditorDialog, useAdminCommand } from '@/components/admin/admin-kit';
import { assignableRoles } from '@/components/admin/contracts';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { readPendingInvitations, sameEmail, showsNewInvitation } from './pending-invitations';

/**
 * **Convidar** (`POST /invitation`): e-mail, role by the role matrix (a Manager never offers
 * Administrador), and for a Member an optional operator the acceptance links. Sent once; an unknown
 * result is settled by reading the pending invitations: only one that was not there before, with the
 * same e-mail, role and operator, is this one. In Adicionar funcionário, someone who already belongs
 * to the lotérica is linked instead (**Vincular a {membro}**): the server refuses to invite them.
 */
export function InviteDialog({
  actor,
  operatorId: fixedOperator,
  onClose,
  onInvited,
}: {
  readonly actor: Role;
  /** Adicionar funcionário: the operator of this journey. */
  readonly operatorId?: string;
  readonly onClose: () => void;
  readonly onInvited?: (invitation: ResponseInvitationJson | null) => void;
}) {
  const client = useScopedApiClient();
  const command = useAdminCommand();
  const roles = assignableRoles(actor);
  const operators = useGetOperator({ request: { client } });
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('Member');
  const [operatorId, setOperatorId] = useState(fixedOperator ?? '');
  const free = (operators.data?.data.operators ?? []).filter((row) => !row.userId);
  const ready = email.trim().length > 0;
  const members = useGetBranchUsers({
    request: { client },
    query: { enabled: fixedOperator !== undefined },
  });
  const link = useAdminCommand();
  const [linking, setLinking] = useState(false);
  const journey = operators.data?.data.operators.find((row) => row.id === fixedOperator) ?? null;
  const member =
    members.data?.data.branchUsers.find((row) => row.active && sameEmail(row.email, email)) ?? null;
  const taken = operators.data?.data.operators.some((row) => row.userId === member?.userId);
  const invite = () => {
    const sent = {
      email: email.trim(),
      role,
      operatorId: role === 'Member' && operatorId ? operatorId : null,
    };
    let known: ReadonlySet<string> = new Set();
    setLinking(false);
    void command.run((options) => postInvitation(sent, options), {
      before: async (options) => {
        known = new Set((await readPendingInvitations(options)).map((row) => row.id));
      },
      verify: async (options) =>
        showsNewInvitation(await readPendingInvitations(options), known, sent),
      done: (result) => {
        onInvited?.(result?.data ?? null);
        onClose();
      },
    });
  };
  const linkMember = () => {
    if (journey === null || member === null) return;
    setLinking(true);
    void link.run(
      (options) =>
        putOperatorOperatorId(journey.id, { name: journey.name, userId: member.userId }, options),
      {
        verify: async (options) =>
          (await getOperator(options)).data.operators.some(
            (row) => row.id === journey.id && row.userId === member.userId,
          ),
        done: onClose,
      },
    );
  };
  return (
    <EditorDialog
      title="Convidar"
      description="A pessoa recebe por e-mail um link para entrar nesta lotérica."
      command={linking ? link : command}
      dirty={ready}
      saveLabel="Enviar convite"
      saveDisabledReason={ready ? undefined : 'Informe o e-mail.'}
      onClose={onClose}
      onSave={invite}
    >
      <FormField label="E-mail" required>
        <Input
          type="email"
          autoComplete="off"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          readOnly={command.inFlight || link.inFlight}
        />
      </FormField>
      {fixedOperator !== undefined && member !== null && operators.data !== undefined ? (
        <Notice
          kind="info"
          title={`${member.name} já faz parte desta lotérica.`}
          actions={
            taken || journey === null ? undefined : (
              <Button
                variant="secondary"
                disabled={command.blocked || link.blocked}
                onClick={linkMember}
              >
                {`Vincular a ${member.name}`}
              </Button>
            )
          }
        >
          {taken
            ? 'O login desta pessoa já está vinculado a um operador.'
            : 'Não é preciso convidar: vincule o login dela a este operador.'}
        </Notice>
      ) : null}
      <FormField label="Função" required>
        <NativeSelect
          value={role}
          onChange={(event) => setRole(event.target.value as Role)}
          options={roles.map((value) => ({ value, label: roleLabels[value] }))}
        />
      </FormField>
      {role === 'Member' ? (
        fixedOperator ? (
          <p className="type-body">O convite já vincula o login a este operador.</p>
        ) : (
          <FormField
            label="Operador"
            optional
            helper="Ao aceitar, o login fica vinculado a este operador."
          >
            <NativeSelect
              value={operatorId}
              onChange={(event) => setOperatorId(event.target.value)}
              options={[
                { value: '', label: 'Nenhum' },
                ...free.map((row) => ({ value: row.id, label: row.name })),
              ]}
            />
          </FormField>
        )
      ) : (
        <p className="type-body text-text-secondary">
          Depois que a pessoa aceitar, vincule o login em Operadores.
        </p>
      )}
    </EditorDialog>
  );
}

/** Whether this person may resend `invitation` (role matrix; an accepted one is final). */
export const canReissue = (actor: Role, invitation: ResponseInvitationJson) =>
  !invitation.recipientErased &&
  invitation.status !== 'Accepted' &&
  invitation.cancelledAt == null &&
  assignableRoles(actor).includes(invitation.role);

/** Gap AC: a pending invitation this person may send can be cancelled (the server decides again). */
export const canCancel = (actor: Role, invitation: ResponseInvitationJson) =>
  invitation.status === 'Pending' &&
  invitation.cancelledAt == null &&
  assignableRoles(actor).includes(invitation.role);

/** A cancelled invitation reads as Expired with its stamp; the screen names it for what it is. */
export const isCancelled = (invitation: ResponseInvitationJson) => invitation.cancelledAt != null;

/**
 * **Cancelar convite** (`POST /invitation/{id}/cancel`). The link stops working at once. Repeating it
 * changes nothing, so an unknown result is settled by reading the invitation again — never by sending
 * the cancel on its own. A refusal (already accepted, outside the role matrix) is shown verbatim.
 */
export function CancelInvitationConfirm({
  invitation,
  onClose,
  onDone,
}: {
  readonly invitation: ResponseInvitationJson;
  readonly onClose: () => void;
  readonly onDone?: (invitation: ResponseInvitationJson | null) => void;
}) {
  const command = useAdminCommand();
  return (
    <ConfirmCommand
      title="Cancelar convite?"
      consequence={`O link enviado para ${invitation.email} deixa de valer agora. Para dar acesso depois, envie um novo convite.`}
      confirmLabel="Cancelar convite"
      dismissLabel="Manter convite"
      destructive
      command={command}
      onClose={onClose}
      onConfirm={() =>
        // The issuance shown in this confirmation: if the invitation was reissued since, the server refuses
        // (`INVITATION_CHANGED`) instead of revoking a link this person never saw.
        void command.run(
          (options) =>
            postInvitationIdCancel(
              invitation.id,
              { issueRevision: invitation.issueRevision ?? null },
              options,
            ),
          {
            verify: async (options) =>
              (await getInvitationId(invitation.id, options)).data.cancelledAt != null,
            done: (result) => {
              onDone?.(result?.data ?? null);
              onClose();
            },
          },
        )
      }
    />
  );
}

/**
 * **Reenviar** (`POST /invitation/{id}/reissue`, no body: the operator is kept). A new link goes out
 * and the previous one stops working. The server keeps the same invitation and moves its validity
 * forward, which is what settles an unknown result.
 */
export function ReissueConfirm({
  invitation,
  onClose,
  onDone,
}: {
  readonly invitation: ResponseInvitationJson;
  readonly onClose: () => void;
  readonly onDone?: (invitation: ResponseInvitationJson | null) => void;
}) {
  const command = useAdminCommand();
  return (
    <ConfirmCommand
      title="Reenviar convite?"
      consequence={`Um novo link será enviado para ${invitation.email}. O link anterior deixa de valer.`}
      confirmLabel="Reenviar convite"
      command={command}
      onClose={onClose}
      onConfirm={() =>
        void command.run((options) => postInvitationIdReissue(invitation.id, undefined, options), {
          // Read by id (`GET /invitation/{id}`): a paged pending list could miss it.
          verify: async (options) => {
            const fresh = (await getInvitationId(invitation.id, options)).data;
            return (
              fresh.status === 'Pending' &&
              fresh.cancelledAt == null &&
              Date.parse(fresh.expiresAt) > Date.parse(invitation.expiresAt)
            );
          },
          done: (result) => {
            onDone?.(result?.data ?? null);
            onClose();
          },
        })
      }
    />
  );
}
