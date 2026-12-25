'use client';

import { useState } from 'react';
import {
  getBranchUsers,
  InvitationStatus,
  putBranchUsersBranchUserIdRole,
  type ResponseBranchUserJson,
  type ResponseInvitationJson,
  type Role,
} from '@loto/api';
import { useGetBranchUsers, useGetInvitation, useGetOperator } from '@loto/api/queries';
import { invitationStatusLabels, roleLabels } from '@loto/core';
import { AuditInstant } from '@/client/format/audit-instant';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import {
  Pager,
  positiveInt,
  ScrollTable,
  Section,
  Td,
  Th,
  useAddressState,
  useBase,
} from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import { Radio, RadioGroup } from '@/components/ui/choice';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField, formMeasure } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import {
  EditorDialog,
  EmailText,
  focusHeading,
  ListRegion,
  RowAction,
  PastLastPage,
  RowActions,
  useSelectedTabInView,
  useAdminCommand,
} from './admin-kit';
import { assignableRoles, countLabel, memberProtection } from './contracts';
import { Button } from '@/components/ui/button';
import {
  canCancel,
  canReissue,
  CancelInvitationConfirm,
  InviteDialog,
  isCancelled,
  ReissueConfirm,
} from '@/components/team/invite-dialog';

const heading = 'membros-heading';
const pageSize = 25;

export function Members() {
  const client = useScopedApiClient();
  const base = useBase();
  const { snapshot } = useSession();
  const [address, setAddress] = useAddressState({ aba: 'membros', status: 'Pending', pagina: '1' });
  const members = useGetBranchUsers({ request: { client } });
  const [editing, setEditing] = useState<ResponseBranchUserJson | null>(null);
  const rows = members.data?.data.branchUsers ?? [];
  const tab = address.aba === 'convites' ? 'convites' : 'membros';
  const role = snapshot.branch!.role;
  useSelectedTabInView(tab);
  return (
    <>
      <ScreenHeader
        context={
          members.data
            ? `${countLabel(rows.length, 'pessoa com acesso', 'pessoas com acesso')} · seu cargo: ${roleLabels[role]}`
            : 'Quem acessa esta filial'
        }
        actions={
          <OperationLink
            id="adicionar-funcionario"
            href={`${base}/gestao/funcionarios/novo` as never}
            variant="secondary"
          >
            Adicionar funcionário
          </OperationLink>
        }
      />
      <Tabs
        label="Membros e convites"
        selected={tab}
        onSelect={(aba) => setAddress({ aba, pagina: '1' })}
        items={[
          { id: 'membros', label: 'Membros' },
          { id: 'convites', label: 'Convites' },
        ]}
        panel={
          tab === 'membros' ? (
            <ListRegion
              reads={[members]}
              loading="Carregando membros"
              failure="Não foi possível ler os membros da filial."
            >
              {() => (
                <Section id="membros" title="Membros">
                  <ScrollTable caption="Membros da filial">
                    <thead>
                      <tr>
                        <Th>Nome</Th>
                        <Th>E-mail</Th>
                        <Th>Função</Th>
                        <Th>Situação</Th>
                        <Th action>Ações</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((member) => {
                        const reason = memberProtection(role, snapshot.user?.userId, member, rows);
                        const reasonId = `motivo-${member.id}`;
                        return (
                          <tr key={member.id}>
                            <Td>
                              <span className="inline-flex flex-wrap items-center gap-inline-sm type-body-strong">
                                {member.name}
                                {member.userId === snapshot.user?.userId ? (
                                  <FeedbackBadge kind="info">você</FeedbackBadge>
                                ) : null}
                              </span>
                            </Td>
                            <Td>
                              <EmailText value={member.email} />
                            </Td>
                            <Td>
                              <span className="flex max-w-[40ch] flex-col whitespace-normal">
                                <span>{roleLabels[member.role]}</span>
                                {reason ? (
                                  <span id={reasonId} className="type-helper text-text-secondary">
                                    {reason}
                                  </span>
                                ) : null}
                              </span>
                            </Td>
                            <Td>{member.active ? 'Ativo' : 'Inativo'}</Td>
                            <Td action>
                              <RowActions>
                                <RowAction
                                  label="Alterar função"
                                  subject={member.name}
                                  disabled={reason !== null}
                                  describedBy={reason ? reasonId : undefined}
                                  onClick={() => setEditing(member)}
                                />
                                {reason ? (
                                  <RowAction
                                    danger
                                    disabled
                                    label="Remover acesso"
                                    subject={member.name}
                                    describedBy={reasonId}
                                    onClick={() => undefined}
                                  />
                                ) : (
                                  <OperationLink
                                    id={`remover-${member.id}`}
                                    size="small"
                                    variant="secondary"
                                    aria-label={`Remover acesso: ${member.name}`}
                                    href={`${base}/gestao/membros/${member.id}/desligar` as never}
                                  >
                                    Remover acesso
                                  </OperationLink>
                                )}
                              </RowActions>
                            </Td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ScrollTable>
                  {rows.length === 1 ? (
                    <p className="type-body text-text-secondary">
                      Só você acessa esta filial por enquanto.
                    </p>
                  ) : null}
                </Section>
              )}
            </ListRegion>
          ) : (
            <Invitations
              actor={role}
              status={address.status}
              page={positiveInt(address.pagina, 1)}
              onChange={setAddress}
            />
          )
        }
      />
      {editing ? (
        <RoleEditor
          member={editing}
          roles={assignableRoles(role)}
          onClose={() => {
            setEditing(null);
            focusHeading(heading);
          }}
        />
      ) : null}
    </>
  );
}

const roleDescriptions: Readonly<Record<Role, string>> = {
  Admin: 'Todas as telas de Gestão e o cargo de qualquer pessoa.',
  Manager: 'Todas as telas de Gestão, menos o acesso de administradores.',
  Member: 'O próprio turno e o cadastro de clientes. Sem telas de Gestão.',
};

function RoleEditor({
  member,
  roles,
  onClose,
}: {
  readonly member: ResponseBranchUserJson;
  readonly roles: readonly Role[];
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [role, setRole] = useState<Role>(member.role);
  return (
    <EditorDialog
      title={`Alterar função de ${member.name}`}
      description="A mudança vale para esta filial assim que for salva. O vínculo com o operador e as contas atribuídas não mudam."
      command={command}
      dirty={role !== member.role}
      saveDisabledReason={role === member.role ? 'Escolha outra função.' : undefined}
      onSave={() =>
        void command.run(
          (options) => putBranchUsersBranchUserIdRole(member.id, { role }, options),
          {
            verify: async (options) =>
              (await getBranchUsers(options)).data.branchUsers.some(
                (row) => row.id === member.id && row.role === role,
              ),
            done: () => {
              toast.showSuccess(`${member.name} agora é ${roleLabels[role]}.`);
              onClose();
            },
          },
        )
      }
      onClose={onClose}
    >
      <RadioGroup legend="Função" value={role} onValueChange={(value) => setRole(value as Role)}>
        {roles.map((value) => (
          <Radio
            key={value}
            value={value}
            label={roleLabels[value]}
            description={roleDescriptions[value]}
          />
        ))}
      </RadioGroup>
    </EditorDialog>
  );
}

const statuses = Object.values(InvitationStatus);

function Invitations({
  actor,
  status,
  page,
  onChange,
}: {
  readonly actor: Role;
  readonly status: string;
  readonly page: number;
  readonly onChange: (next: { status?: string; pagina?: string }) => void;
}) {
  const client = useScopedApiClient();
  const chosen = statuses.find((value) => value === status);
  const invitations = useGetInvitation(
    { ...(chosen ? { Status: chosen } : {}), Page: page, PageSize: pageSize },
    { request: { client } },
  );
  const operators = useGetOperator({ request: { client } });
  const toast = useToast();
  const [inviting, setInviting] = useState(false);
  const [reissuing, setReissuing] = useState<ResponseInvitationJson | null>(null);
  const [cancelling, setCancelling] = useState<ResponseInvitationJson | null>(null);
  const data = invitations.data?.data;
  const operatorName = (id: string | null | undefined) =>
    id
      ? (operators.data?.data.operators.find((row) => row.id === id)?.name ??
        (operators.data
          ? 'Operador fora da lista de ativos'
          : operators.isError
            ? 'Operador não lido'
            : 'Carregando…'))
      : '—';
  return (
    <Section id="convites" title="Convites">
      <p className="type-body text-text-secondary">
        Um convite pendente vale até a data indicada. Reenviar manda um novo link e invalida o
        anterior; Cancelar convite faz o link deixar de valer agora.
      </p>
      <div>
        <Button variant="primary" onClick={() => setInviting(true)}>
          Convidar
        </Button>
      </div>
      {inviting ? (
        <InviteDialog
          actor={actor}
          onClose={() => setInviting(false)}
          onInvited={(invitation) =>
            toast.showSuccess(
              invitation ? `Convite enviado para ${invitation.email}.` : 'Convite enviado.',
            )
          }
        />
      ) : null}
      {reissuing ? (
        <ReissueConfirm
          invitation={reissuing}
          onClose={() => setReissuing(null)}
          onDone={() => toast.showSuccess(`Convite reenviado para ${reissuing.email}.`)}
        />
      ) : null}
      {cancelling ? (
        <CancelInvitationConfirm
          invitation={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => toast.showSuccess(`Convite para ${cancelling.email} cancelado.`)}
        />
      ) : null}
      <div className={formMeasure}>
        <FormField label="Situação">
          <NativeSelect
            value={chosen ?? 'todas'}
            onChange={(event) => onChange({ status: event.target.value, pagina: '1' })}
            options={[
              ...statuses.map((value) => ({ value, label: invitationStatusLabels[value] })),
              { value: 'todas', label: 'Todas' },
            ]}
          />
        </FormField>
      </div>
      <ListRegion
        reads={[invitations]}
        loading="Carregando convites"
        failure="Não foi possível ler os convites."
      >
        {() =>
          data!.items.length === 0 && data!.totalCount > 0 ? (
            <PastLastPage onFirst={() => onChange({ pagina: '1' })} />
          ) : data!.items.length === 0 ? (
            <EmptyState
              kind="no-matches"
              statement={
                chosen
                  ? `Nenhum convite com a situação ${invitationStatusLabels[chosen]}.`
                  : 'Nenhum convite nesta filial.'
              }
            />
          ) : (
            <>
              <ScrollTable caption="Convites da filial">
                <thead>
                  <tr>
                    <Th>E-mail</Th>
                    <Th>Função</Th>
                    <Th>Operador</Th>
                    <Th>Situação</Th>
                    <Th>Válido até</Th>
                    <Th>Envio</Th>
                    <Th>Ações</Th>
                  </tr>
                </thead>
                <tbody>
                  {data!.items.map((row) => (
                    <tr key={row.id}>
                      <Td>
                        <EmailText value={row.email} />
                      </Td>
                      <Td>{roleLabels[row.role]}</Td>
                      <Td>{operatorName(row.operatorId)}</Td>
                      <Td>
                        {isCancelled(row) ? (
                          <FeedbackBadge kind="neutral">Cancelado</FeedbackBadge>
                        ) : (
                          <StatusBadge domain="invitation-status" value={row.status} />
                        )}
                      </Td>
                      <Td>
                        <AuditInstant value={row.expiresAt} />
                      </Td>
                      <Td>
                        <StatusBadge domain="mail-delivery-status" value={row.deliveryStatus} />
                      </Td>
                      <Td>
                        {canReissue(actor, row) || canCancel(actor, row) ? (
                          <RowActions>
                            {canReissue(actor, row) ? (
                              <RowAction
                                label="Reenviar"
                                subject={row.email}
                                onClick={() => setReissuing(row)}
                              />
                            ) : null}
                            {canCancel(actor, row) ? (
                              <RowAction
                                label="Cancelar convite"
                                subject={row.email}
                                onClick={() => setCancelling(row)}
                              />
                            ) : null}
                          </RowActions>
                        ) : (
                          '—'
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
              {data!.totalCount > data!.pageSize ? (
                <Pager
                  page={data!.page}
                  pageSize={data!.pageSize}
                  totalCount={data!.totalCount}
                  totalPages={Math.ceil(data!.totalCount / data!.pageSize)}
                  label="convites"
                  busy={invitations.isFetching}
                  onPage={(next) => onChange({ pagina: String(next) })}
                />
              ) : null}
            </>
          )
        }
      </ListRegion>
    </Section>
  );
}
