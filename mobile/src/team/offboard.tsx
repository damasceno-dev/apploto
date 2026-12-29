import { useEffect, useMemo, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import {
  deleteBranchUsersBranchUserId,
  deleteOperatorOperatorId,
  deleteOperatorOperatorIdAccountsAccountId,
  getBranchUsers,
  getOperator,
  getOperatorOperatorIdAccounts,
  type ResponseBranchUserJson,
  type ResponseOperatorJson,
  type ResponseInvitationJson,
} from '@loto/api';
import { useGetOperatorOperatorIdAccounts } from '@loto/api/queries';
import { roleLabels } from '@loto/core';
import { useSession, useScopedApiClient } from '@/session/provider';
import type { SessionEngine } from '@/session/engine';
import { SessionGateError } from '@/session/types';
import { useShell } from '@/shell/provider';
import { isServerId } from '@/session/credentials';
import { AppText, Button, ConfirmDialog, DetailList, GroupedRow, Notice, RuledSection } from '@/ui';
import { usePageScope } from '@/ui/page-scope';
import { ReadState, useAdminReads } from '@/admin/common';
import { isLastActiveAdmin, LAST_ADMIN_REASON, memberRoleState } from '@/admin/contracts';
import { INVITATION_WITHDRAWAL } from '@/admin/members';
import { CancelInvitationDialog } from './cancel-invitation';
import {
  invitationExpiry,
  pendingInvitations,
  TeamCommandStatus,
  TeamSteps,
  useTeamCommand,
} from './common';

const titles = ['Acesso', 'Convites pendentes', 'Contas atribuídas', 'Operador', 'Resumo'];
type Subject = { member?: ResponseBranchUserJson; operator?: ResponseOperatorJson };
type Confirmation = { kind: 'access' | 'deactivate' } | { kind: 'grant'; id: string; name: string };
const subjects = new WeakMap<SessionEngine, Map<string, Subject>>();

export function OffboardEmployee({ byMember }: { byMember: boolean }) {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const target = typeof id === 'string' && isServerId(id) ? id : '';
  const { engine, snapshot } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const reads = useAdminReads();
  const command = useTeamCommand();
  const key = `${engine.identityRevision()}:${snapshot.branch?.id}:${byMember}:${target}`;
  const [retained, setSubject] = useState<Subject | null>(
    () => subjects.get(engine)?.get(key) ?? null,
  );
  const [step, setStep] = useState(0);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [accessRemoved, setAccessRemoved] = useState(false);
  const [removedGrants, setRemovedGrants] = useState<readonly string[]>([]);
  const [skipped, setSkipped] = useState<readonly number[]>([]);
  const [cancelling, setCancelling] = useState<ResponseInvitationJson | null>(null);

  async function freshPeople() {
    const [{ data: membership }, { data: people }] = await Promise.all([
      getBranchUsers({ client }),
      getOperator({ client }),
    ]);
    return { members: membership.branchUsers, operators: people.operators };
  }
  const people = useQuery({
    queryKey: ['team', 'offboard-people'],
    queryFn: freshPeople,
    enabled: reads && !!target,
    staleTime: 0,
  });
  const candidateMember = people.data?.members.find((item) => item.id === target);
  const candidateOperator = byMember
    ? people.data?.operators.find((item) => item.userId && item.userId === candidateMember?.userId)
    : people.data?.operators.find((item) => item.id === target);
  const candidate = byMember ? candidateMember : candidateOperator;
  const subject = useMemo(
    () =>
      retained ??
      (candidate
        ? {
            member: byMember
              ? candidateMember
              : people.data?.members.find(
                  (item) => item.active && item.userId === candidateOperator?.userId,
                ),
            operator: candidateOperator,
          }
        : null),
    [retained, candidate, byMember, candidateMember, people.data, candidateOperator],
  );
  useEffect(() => {
    if (!subject) return;
    const known = subjects.get(engine) ?? new Map<string, Subject>();
    const identity = `${engine.identityRevision()}:${snapshot.branch?.id}:`;
    for (const entry of known.keys()) if (!entry.startsWith(identity)) known.delete(entry);
    known.set(key, subject);
    subjects.set(engine, known);
  }, [engine, key, snapshot.branch?.id, subject]);
  const relevantInvites = useQuery({
    queryKey: ['team', 'offboard-invitations', key],
    queryFn: async ({ signal }) =>
      (await pendingInvitations(client, signal)).filter(
        (item) =>
          (!!subject?.operator && item.operatorId === subject.operator.id) ||
          (!!subject?.member && item.email === subject.member.email),
      ),
    enabled: reads && !!subject && step >= 1,
    staleTime: 0,
  });
  const operatorId = subject?.operator?.id ?? '';
  const memberId = subject?.member?.id ?? '';
  const activeMember = people.data?.members.find((item) => item.id === memberId && item.active);
  const activeOperator = people.data?.operators.find((item) => item.id === operatorId);
  const actor = snapshot.branch?.role ?? 'Member';
  function refusal(member: ResponseBranchUserJson, members: readonly ResponseBranchUserJson[]) {
    const access = memberRoleState(actor, snapshot.user?.userId, member);
    return access.kind !== 'allowed'
      ? access.reason
      : isLastActiveAdmin(member, members)
        ? LAST_ADMIN_REASON
        : '';
  }
  const reason = activeMember && people.data ? refusal(activeMember, people.data.members) : '';
  const grants = useGetOperatorOperatorIdAccounts(operatorId, {
    request: { client },
    query: { enabled: reads && !!activeOperator && step >= 2, staleTime: 0 },
  });
  const writable = reads && !!people.data && !people.error && !command.blocked;
  const blockedSubject = !!reason;

  function onward(next: number, skippedThis = false) {
    if (skippedThis) setSkipped((items) => [...items, step]);
    setStep(next);
    if (next === 4) {
      void people.refetch();
      void relevantInvites.refetch();
      if (activeOperator) void grants.refetch();
    }
  }
  async function reconcilePeople() {
    const { data } = await people.refetch({ throwOnError: true });
    if (data && memberId && !data.members.some((item) => item.id === memberId && item.active)) {
      setAccessRemoved(true);
      if (step === 0) setStep(1);
    }
    if (data && operatorId && !data.operators.some((item) => item.id === operatorId) && step === 3)
      onward(4);
  }
  async function operatorForRemoval() {
    const fresh = await freshPeople();
    const operator = fresh.operators.find((item) => item.id === operatorId);
    if (!operator) return null;
    const retainedUser = subject?.member?.userId;
    if (
      (operator.userId && operator.userId !== retainedUser) ||
      (retainedUser && fresh.members.some((item) => item.active && item.userId === retainedUser))
    )
      throw new SessionGateError();
    return operator;
  }
  function confirm() {
    const chosen = confirmation;
    if (!chosen || !subject) return;
    setSubject(subject);
    setConfirmation(null);
    if (chosen.kind === 'access') {
      void command.run(
        async () => {
          const fresh = await freshPeople();
          const member = fresh.members.find((item) => item.id === memberId && item.active);
          if (!member) return;
          if (refusal(member, fresh.members)) throw new SessionGateError();
          await deleteBranchUsersBranchUserId(member.id, { client });
        },
        reconcilePeople,
        reconcilePeople,
      );
    } else if (chosen.kind === 'grant') {
      const reconcileGrant = async () => {
        const { data } = await grants.refetch({ throwOnError: true });
        if (!data?.data.operatorAccounts.some((item) => item.accountId === chosen.id))
          setRemovedGrants((items) =>
            items.includes(chosen.name) ? items : [...items, chosen.name],
          );
        if (operatorId === snapshot.selfContext?.operatorId) await engine.recheckSelfContext();
      };
      void command.run(
        async () => {
          if (!(await operatorForRemoval())) throw new SessionGateError();
          const latest = (await getOperatorOperatorIdAccounts(operatorId, { client })).data;
          if (latest.operatorAccounts.some((item) => item.accountId === chosen.id))
            await deleteOperatorOperatorIdAccountsAccountId(operatorId, chosen.id, { client });
        },
        reconcileGrant,
        reconcileGrant,
      );
    } else {
      void command.run(
        async () => {
          if (await operatorForRemoval()) await deleteOperatorOperatorId(operatorId, { client });
        },
        async () => {
          await reconcilePeople();
          if (operatorId === snapshot.selfContext?.operatorId) await engine.recheckSelfContext();
        },
        reconcilePeople,
      );
    }
  }
  const label = subject?.member?.name ?? subject?.operator?.name;
  usePageScope(
    subject?.member ? roleLabels[subject.member.role] : undefined,
    undefined,
    label ? `Desligar funcionário — ${label}` : undefined,
  );
  const invitationRows = relevantInvites.data ?? [];
  const cancelDialog = cancelling ? (
    <CancelInvitationDialog
      invitation={cancelling}
      visible
      testID="offboard-cancel-dialog"
      onClose={() => setCancelling(null)}
      refetch={async () => {
        await relevantInvites.refetch({ throwOnError: true });
      }}
    />
  ) : null;
  return (
    <>
      {cancelDialog}
      <TeamSteps titles={titles} step={step} command={command} skipped={skipped} />
      <TeamCommandStatus command={command} />
      <ReadState
        pending={people.isPending && !!target}
        error={people.error}
        retry={() => void people.refetch()}
      />
      {!subject && (!target || (people.data && !people.error)) ? (
        <Notice kind="warning" title="Funcionário indisponível nesta filial." />
      ) : null}
      {step === 0 && subject && people.data && !people.error ? (
        <RuledSection title="Acesso">
          {activeMember ? (
            <>
              <DetailList
                rows={[
                  { label: 'E-mail', value: activeMember.email },
                  { label: 'Função', value: roleLabels[activeMember.role] },
                ]}
              />
              {reason ? <Notice kind="info" title={reason} /> : null}
              <Button
                label="Remover acesso"
                testID="offboard-remove-access"
                variant="danger"
                disabled={!writable || blockedSubject}
                onPress={() => setConfirmation({ kind: 'access' })}
              />
              {blockedSubject ? (
                <Button
                  label="Ver convites pendentes"
                  variant="secondary"
                  onPress={() => onward(1, true)}
                />
              ) : null}
            </>
          ) : (
            <>
              <AppText>
                {accessRemoved || memberId
                  ? 'Acesso removido nesta filial'
                  : 'Sem login nesta lotérica'}
              </AppText>
              <Button
                label="Continuar para convites"
                disabled={command.locked}
                onPress={() => onward(1, !memberId)}
              />
            </>
          )}
        </RuledSection>
      ) : null}
      {step === 1 || step === 4 ? (
        <RuledSection title="Convites pendentes">
          <AppText>{INVITATION_WITHDRAWAL}</AppText>
          <ReadState
            pending={relevantInvites.isPending}
            error={relevantInvites.error}
            retry={() => void relevantInvites.refetch()}
          />
          {relevantInvites.error ? <AppText>Não foi possível verificar convites.</AppText> : null}
          {relevantInvites.isSuccess && invitationRows.length === 0 ? (
            <AppText>
              {snapshot.branch?.role === 'Manager'
                ? 'Nenhum convite pendente encontrado entre os convites visíveis para gerentes.'
                : 'Nenhum convite pendente encontrado.'}
            </AppText>
          ) : null}
          {!relevantInvites.error
            ? invitationRows.map((item) => (
                <GroupedRow
                  key={item.id}
                  testID={`offboard-invitation-${item.id}`}
                  title={item.email}
                  action={
                    <Button
                      variant="link"
                      label="Cancelar convite"
                      accessibilityLabel={`Cancelar convite para ${item.email}`}
                      testID={`offboard-invitation-cancel-${item.id}`}
                      disabled={!reads || command.blocked}
                      onPress={() => setCancelling(item)}
                    />
                  }
                  details={
                    <>
                      <AppText variant="helper">Válido até {invitationExpiry(item)}</AppText>
                      {step === 4 ? (
                        <AppText>
                          {item.operatorId &&
                          item.operatorId === operatorId &&
                          !people.error &&
                          people.isSuccess &&
                          !activeOperator
                            ? 'Convite impedido: operador desativado'
                            : `Acesso ainda possível por convite até ${invitationExpiry(item)}`}
                        </AppText>
                      ) : null}
                    </>
                  }
                />
              ))
            : null}
          {step === 1 ? <Button label="Continuar para contas" onPress={() => onward(2)} /> : null}
        </RuledSection>
      ) : null}
      {step === 2 ? (
        <RuledSection title="Contas atribuídas">
          {activeOperator ? (
            <>
              <ReadState
                pending={grants.isPending}
                error={grants.error}
                retry={() => void grants.refetch()}
              />
              {!grants.error
                ? grants.data?.data.operatorAccounts.map((item) => (
                    <GroupedRow
                      key={item.id}
                      title={item.accountName}
                      action={
                        <Button
                          label="Remover conta"
                          variant="danger"
                          compact
                          testID={`offboard-grant-${item.accountId}`}
                          disabled={!writable || !!activeMember || blockedSubject}
                          onPress={() =>
                            setConfirmation({
                              kind: 'grant',
                              id: item.accountId,
                              name: item.accountName,
                            })
                          }
                        />
                      }
                    />
                  ))
                : null}
              <Button
                label="Manter contas e continuar"
                disabled={command.locked}
                onPress={() => onward(3, true)}
              />
            </>
          ) : (
            <>
              <AppText>{operatorId ? 'Operador indisponível' : 'Sem operador associado'}</AppText>
              <Button label="Continuar para operador" onPress={() => onward(3, true)} />
            </>
          )}
        </RuledSection>
      ) : null}
      {step === 3 ? (
        <RuledSection title="Operador">
          <AppText>
            {activeOperator?.name ??
              (operatorId ? 'Operador desativado' : 'Sem operador associado')}
          </AppText>
          {activeOperator ? (
            <Button
              label="Desativar operador"
              variant="danger"
              disabled={!writable || !!activeMember || blockedSubject}
              onPress={() => setConfirmation({ kind: 'deactivate' })}
            />
          ) : null}
          <Button
            label={activeOperator ? 'Manter operador' : 'Ver resumo'}
            variant="secondary"
            disabled={command.locked}
            onPress={() => onward(4, true)}
          />
        </RuledSection>
      ) : null}
      {step === 4 ? (
        <RuledSection title="Resumo">
          <AppText>
            {people.error || people.isFetching
              ? 'Não foi possível confirmar o acesso nesta leitura.'
              : activeMember
                ? 'Acesso à filial mantido'
                : memberId
                  ? 'Acesso à filial removido'
                  : 'Sem login nesta lotérica'}
          </AppText>
          <AppText>
            {people.error || people.isFetching
              ? 'Situação do operador por verificar'
              : activeOperator
                ? 'Operador ativo'
                : operatorId
                  ? 'Operador desativado'
                  : 'Sem operador associado'}
          </AppText>
          {removedGrants.length ? (
            <AppText>Contas removidas: {removedGrants.join(', ')}</AppText>
          ) : null}
          {activeOperator && grants.data && !grants.error && !grants.isFetching ? (
            <AppText>
              Contas mantidas:{' '}
              {grants.data.data.operatorAccounts.map((item) => item.accountName).join(', ') ||
                'nenhuma'}
            </AppText>
          ) : activeOperator ? (
            <AppText>Não foi possível verificar as contas mantidas.</AppText>
          ) : null}
          <AppText>O histórico registrado continua disponível.</AppText>
        </RuledSection>
      ) : null}
      <Button
        label={step === 4 ? 'Concluir' : 'Concluir depois'}
        variant="link"
        disabled={command.pending}
        onPress={() => void shell.back()}
      />
      <ConfirmDialog
        visible={!!confirmation}
        title={
          confirmation?.kind === 'access'
            ? 'Remover acesso?'
            : confirmation?.kind === 'grant'
              ? 'Remover conta atribuída?'
              : 'Desativar operador?'
        }
        consequence={
          confirmation?.kind === 'access'
            ? 'A pessoa deixará de acessar esta lotérica. O histórico registrado continua disponível.'
            : confirmation?.kind === 'grant'
              ? 'O operador deixará de usar esta conta.'
              : 'O histórico mantém o nome do operador. As contas ainda atribuídas serão desativadas para ele.'
        }
        confirmLabel="Confirmar"
        busy={command.pending}
        onDismiss={() => setConfirmation(null)}
        onConfirm={confirm}
      />
    </>
  );
}
