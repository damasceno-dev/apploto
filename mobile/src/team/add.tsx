import { useEffect, useRef, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import {
  getBranchUsers,
  getOperator,
  getOperatorOperatorId,
  getOperatorOperatorIdAccounts,
  postInvitation,
  postOperator,
  postOperatorOperatorIdAccounts,
  putOperatorOperatorId,
  putOperatorOperatorIdAccountsAccountIdPrimary,
  type ResponseInvitationJson,
  type ResponseOperatorJson,
  type Role,
} from '@loto/api';
import {
  useGetAccount,
  useGetBranchUsers,
  useGetOperator,
  useGetOperatorOperatorId,
  useGetOperatorOperatorIdAccounts,
} from '@loto/api/queries';
import { useQuery } from '@tanstack/react-query';
import { accountTypeLabels, roleLabels } from '@loto/core';
import { useSession, useScopedApiClient } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { useShell } from '@/shell/provider';
import { isServerId } from '@/session/credentials';
import { UnreadableReceiptError } from '@/data/sent-text';
import { actionFailure } from '@/data/failures';
import {
  LostCreateNotice,
  beforeSend,
  readLostCreate,
  matchingIds,
  type LostCreateReading,
} from '@/data/lost-create';
import {
  AppText,
  Button,
  FormField,
  GroupedRow,
  Notice,
  RuledSection,
  Select,
  TextField,
} from '@/ui';
import { usePageScope } from '@/ui/page-scope';
import { ReadState, RetainedNotice, useAdminDraft, useAdminReads } from '@/admin/common';
import { SEPARATE_GRANTS } from '@/admin/assignments';
import {
  assignableRoles,
  invitationPayload,
  isOperatorInput,
  linkableMembers,
} from '@/admin/contracts';
import { deliveryNotice } from '@/admin/members';
import {
  invitationExpiry,
  pendingInvitations,
  TeamCommandStatus,
  TeamSteps,
  useTeamCommand,
} from './common';

const titles = ['Funcionário', 'Terminais e contas', 'Acesso ao sistema', 'Resumo'];
const operatorBase = { name: '', userId: null };
const selfChanges = new WeakMap<
  object,
  {
    owner: string;
    scope: number;
    routeId: string;
    id: string;
    step: number;
    receipt: string;
  }
>();

export function AddEmployee() {
  const params = useLocalSearchParams<{ operatorId?: string }>();
  const routeId =
    typeof params.operatorId === 'string' && isServerId(params.operatorId) ? params.operatorId : '';
  const { engine, snapshot } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const reads = useAdminReads();
  const command = useTeamCommand();
  const owner = JSON.stringify([
    engine.identityRevision(),
    snapshot.user?.userId,
    snapshot.branch?.id,
  ]);
  const [resume] = useState(() => {
    const saved = selfChanges.get(engine);
    return saved?.owner === owner && saved.routeId === routeId && saved.scope !== snapshot.scope
      ? saved
      : undefined;
  });
  useEffect(() => {
    if (resume && selfChanges.get(engine) === resume) selfChanges.delete(engine);
  }, [engine, resume]);
  const [id, setId] = useState(resume?.id ?? routeId);
  const [step, setStep] = useState(resume?.step ?? (routeId ? 1 : 0));
  const [operatorMode, setOperatorMode] = useState<'new' | 'existing'>('new');
  const [selection, setSelection] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('Member');
  const [memberId, setMemberId] = useState('');
  const [receipt, setReceipt] = useState<ResponseInvitationJson | null>(null);
  const [inviteFound, setInviteFound] = useState<LostCreateReading | null>(null);
  const inviteBefore = useRef<ReadonlySet<string> | null>(null);
  const [linkSkipped, setLinkSkipped] = useState(false);
  const [createUnconfirmed, setCreateUnconfirmed] = useState(false);
  const [candidateIds, setCandidateIds] = useState<readonly string[] | null>(null);
  const [operatorNotice, setOperatorNotice] = useState(resume?.receipt ?? '');
  const operators = useGetOperator({
    request: { client },
    query: { enabled: reads, staleTime: 0 },
  });
  const members = useGetBranchUsers({
    request: { client },
    query: { enabled: reads && step >= 2, staleTime: 0 },
  });
  const operator = useGetOperatorOperatorId(id, {
    request: { client },
    query: { enabled: reads && !!id, staleTime: 0 },
  });
  const accounts = useGetAccount({
    request: { client },
    query: { enabled: reads && !!id, staleTime: 0 },
  });
  const grants = useGetOperatorOperatorIdAccounts(id, {
    request: { client },
    query: { enabled: reads && !!id, staleTime: 0 },
  });
  const invitationList = useQuery({
    queryKey: ['team', 'pending-invitations'],
    queryFn: ({ signal }) => pendingInvitations(client, signal),
    enabled: reads && step >= 2,
    staleTime: 0,
  });
  const beforeCreate = useRef<Set<string> | null>(null);
  const draft = useAdminDraft(
    'admin/employee/add-operator',
    isOperatorInput,
    async () => engine.getSnapshot().branch?.role !== 'Member',
  );
  const lockedCreate = draft.held || draft.unreadable || !!draft.retained || createUnconfirmed;
  const [grantErrors, setGrantErrors] = useState<Record<string, readonly string[]>>({});

  const roleOptions = assignableRoles(snapshot.branch?.role ?? 'Member');
  const canWrite = !command.blocked && reads;
  const operatorData = operator.data?.data;
  usePageScope(operatorData?.name);
  const allOperators = operators.data?.data.operators ?? [];
  const assigned = grants.data?.data.operatorAccounts ?? [];
  const matchingMembers = linkableMembers(members.data?.data.branchUsers ?? [], allOperators, id);
  const pendingForOperator = invitationList.data?.filter((item) => item.operatorId === id) ?? [];

  function takeOperator(item: ResponseOperatorJson, created: boolean) {
    if (!isServerId(item?.id) || item.branchId !== snapshot.branch?.id)
      throw new UnreadableReceiptError();
    if (!created) {
      if (draft.retained) void draft.discardRetained();
      else void draft.clearKept();
    }
    setId(item.id);
    setOperatorNotice((created ? 'Operador criado: ' : 'Operador selecionado: ') + item.name);
    setStep(1);
  }
  function resource(target: string) {
    return getOperatorOperatorId(target, { client }).then(({ data }) => {
      if (data.branchId !== snapshot.branch?.id || data.id !== target) throw new SessionGateError();
      return data;
    });
  }
  async function refreshOwnContext(nextStep: number, receipt: string) {
    if (engine.getSnapshot().scope !== snapshot.scope) return;
    const saved = { owner, scope: snapshot.scope, routeId, id, step: nextStep, receipt };
    setOperatorNotice(receipt);
    selfChanges.set(engine, saved);
    try {
      await engine.recheckSelfContext();
    } finally {
      if (engine.getSnapshot().scope === saved.scope && selfChanges.get(engine) === saved)
        selfChanges.delete(engine);
    }
  }
  function create() {
    const input = { name, userId: null };
    void command.run(
      async () => {
        const current = await beforeSend(() => getOperator({ client }));
        beforeCreate.current = new Set(
          current.data.operators.map(({ id: operatorId }) => operatorId),
        );
        const { data } = await postOperator({ name: input.name.trim() }, { client });
        if (!isServerId(data?.id) || data.branchId !== snapshot.branch?.id)
          throw new UnreadableReceiptError();
        return data;
      },
      (created) => takeOperator(created, true),
      async () => {
        const { data } = await operators.refetch({ throwOnError: true });
        const candidates = (data?.data.operators ?? [])
          .filter((item) => !beforeCreate.current?.has(item.id) && item.name === input.name.trim())
          .map((item) => item.id);
        setSelection('');
        setCandidateIds(candidates);
        setCreateUnconfirmed(true);
        setOperatorMode(candidates.length ? 'existing' : 'new');
      },
      draft.sending(input, operatorBase),
    );
  }
  const grant = (accountId: string, primary: boolean) => {
    void command.run(
      async () => {
        await resource(id);
        const current = await getOperatorOperatorIdAccounts(id, { client });
        const existing = current.data.operatorAccounts.find((item) => item.accountId === accountId);
        try {
          if (primary && existing && !existing.isPrimary)
            await putOperatorOperatorIdAccountsAccountIdPrimary(id, accountId, { client });
          else if (!primary && !existing)
            await postOperatorOperatorIdAccounts(id, { accountId }, { client });
          setGrantErrors((errors) => ({ ...errors, [accountId]: [] }));
        } catch (error) {
          if (engine.getSnapshot().scope === snapshot.scope) {
            const failure = actionFailure(error);
            setGrantErrors((errors) => ({
              ...errors,
              [accountId]: failure.messages.length ? failure.messages : [failure.recovery],
            }));
          }
          throw error;
        }
      },
      async () => {
        if (snapshot.selfContext?.operatorId === id) {
          await refreshOwnContext(1, 'As contas do seu operador foram atualizadas no servidor.');
          if (engine.getSnapshot().scope === snapshot.scope)
            await grants.refetch({ throwOnError: true });
          return;
        }
        await grants.refetch({ throwOnError: true });
      },
      async () => {
        const { data } = await grants.refetch({ throwOnError: true });
        if (
          snapshot.selfContext?.operatorId === id &&
          data?.data.operatorAccounts.some(
            (account) => account.accountId === accountId && (!primary || account.isPrimary),
          )
        )
          await refreshOwnContext(1, 'As contas do seu operador foram atualizadas no servidor.');
      },
    );
  };
  function invite() {
    const request = invitationPayload({ email, role, operatorId: id });
    void command.run(
      async () => {
        const selected = await resource(id);
        if (selected.userId || !roleOptions.includes(role)) throw new SessionGateError();
        inviteBefore.current = matchingIds(
          await beforeSend(() => pendingInvitations(client)),
          (item) => item.email === request.email.toLowerCase(),
          (item) => item.id,
        );
        setInviteFound(null);
        const { data } = await postInvitation(request, { client });
        if (
          !isServerId(data?.id) ||
          data.email !== request.email.toLowerCase() ||
          data.role !== request.role ||
          (data.operatorId ?? null) !== request.operatorId
        )
          throw new UnreadableReceiptError();
        return data;
      },
      async (invitation) => {
        setReceipt(invitation);
        setStep(3);
        await invitationList.refetch({ throwOnError: true });
      },
      async () => {
        const [{ data }, invitations] = await Promise.all([
          getBranchUsers({ client }),
          pendingInvitations(client),
        ]);
        // A pending invitation for this e-mail is never taken as this attempt's: it may be older,
        // or a colleague's. The read is described; the person decides how to go on.
        setInviteFound(
          readLostCreate(
            inviteBefore.current,
            invitations,
            (item) => item.email === request.email.toLowerCase(),
            (item) => item.id,
            (item) => item.email,
          ),
        );
        if (
          data.branchUsers.some(
            (member) => member.active && member.email === request.email.toLowerCase(),
          )
        ) {
          await members.refetch({ throwOnError: true });
        }
        await invitationList.refetch({ throwOnError: true });
      },
    );
  }
  function link() {
    let expectedUserId: string | null = null;
    void command.run(
      async () => {
        const selected = await resource(id);
        const [{ data: memberData }, { data: operatorList }] = await Promise.all([
          getBranchUsers({ client }),
          getOperator({ client }),
        ]);
        const target = linkableMembers(memberData.branchUsers, operatorList.operators, id).find(
          (candidate) => candidate.id === memberId,
        );
        if (!target || selected.userId) throw new SessionGateError();
        expectedUserId = target.userId;
        const { data } = await putOperatorOperatorId(
          id,
          { name: selected.name, userId: expectedUserId },
          { client },
        );
        if (
          data?.id !== id ||
          data.branchId !== selected.branchId ||
          data.userId !== expectedUserId
        )
          throw new UnreadableReceiptError();
        return expectedUserId;
      },
      async (linkedUserId) => {
        setStep(3);
        if (linkedUserId === snapshot.user?.userId) {
          await refreshOwnContext(
            3,
            'Seu vínculo de operador nesta filial foi atualizado no servidor.',
          );
          if (engine.getSnapshot().scope === snapshot.scope)
            await operator.refetch({ throwOnError: true });
          return;
        }
        await operator.refetch({ throwOnError: true });
      },
      async () => {
        const current = await operator.refetch({ throwOnError: true });
        if (expectedUserId && current.data?.data.userId === expectedUserId) {
          setStep(3);
          if (expectedUserId === snapshot.user?.userId)
            await refreshOwnContext(
              3,
              'Seu vínculo de operador nesta filial foi atualizado no servidor.',
            );
        }
      },
    );
  }
  const delivery = receipt ? deliveryNotice({ invitation: receipt, action: 'issue' }) : null;
  return (
    <>
      <TeamSteps step={step} titles={titles} command={command} skipped={linkSkipped ? [2] : []} />
      <TeamCommandStatus command={command} />
      {operatorNotice ? <Notice kind="success" title={operatorNotice} /> : null}
      {step === 0 ? (
        <RuledSection title="Funcionário">
          <RetainedNotice
            draft={draft}
            visible={!!draft.retained}
            locked={command.locked}
            onRestore={() => {
              if (!draft.retained) return;
              setName(draft.retained.input.name);
              setOperatorMode('new');
              draft.dismissRetained();
            }}
          />
          {draft.problem ? <Notice kind="warning" title={draft.problem} /> : null}
          {createUnconfirmed ? (
            <Notice
              kind="warning"
              testID="team-create-unconfirmed"
              title={
                candidateIds?.length
                  ? `Resultado não confirmado: ${candidateIds.length === 1 ? '1 operador com este nome apareceu' : `${candidateIds.length} operadores com este nome apareceram`} depois do envio.`
                  : 'A releitura não mostra operador novo com este nome.'
              }
              body={
                candidateIds?.length
                  ? 'Pode ser o deste envio ou um criado por outra pessoa; o aplicativo não tem como saber. Escolha um deles só se tiver certeza de que é o funcionário certo. Nada foi reenviado.'
                  : 'O envio provavelmente não chegou ao servidor. Confira o nome antes de tentar criar novamente.'
              }
              actions={
                candidateIds?.length === 0 ? (
                  <Button
                    label="Preparar nova tentativa"
                    onPress={() => {
                      draft.unsealSent();
                      setCandidateIds(null);
                      setCreateUnconfirmed(false);
                      setOperatorMode('new');
                    }}
                  />
                ) : undefined
              }
            />
          ) : null}
          <Button
            label="Novo operador"
            variant="secondary"
            disabled={command.locked || createUnconfirmed}
            onPress={() => setOperatorMode('new')}
          />
          <Button
            label="Operador existente sem login"
            variant="secondary"
            disabled={command.locked || candidateIds?.length === 0}
            onPress={() => setOperatorMode('existing')}
          />
          {operatorMode === 'new' ? (
            <>
              <FormField label="Nome" required disabled={command.locked}>
                <TextField
                  testID="team-operator-name"
                  value={name}
                  onChangeText={(value) => {
                    setName(value);
                    void draft.keep({ name: value, userId: null }, operatorBase);
                  }}
                />
              </FormField>
              <Button
                label="Continuar"
                testID="team-create-operator"
                loading={command.pending}
                disabled={!name.trim() || !canWrite || lockedCreate}
                onPress={create}
              />
            </>
          ) : (
            <>
              <ReadState
                pending={operators.isPending}
                error={operators.error}
                retry={() => void operators.refetch()}
              />
              <FormField label="Operador" required disabled={command.locked}>
                <Select
                  value={selection || null}
                  onValueChange={setSelection}
                  options={allOperators
                    .filter(
                      (item) =>
                        !item.userId && (candidateIds === null || candidateIds.includes(item.id)),
                    )
                    .map((item) => ({ value: item.id, label: item.name }))}
                />
              </FormField>
              <Button
                label="Continuar"
                disabled={!selection || !canWrite}
                onPress={() => {
                  void command.run(
                    async () => {
                      const selected = await resource(selection);
                      if (selected.userId) throw new SessionGateError();
                      return selected;
                    },
                    (selected) => takeOperator(selected, false),
                    async () => {
                      await operators.refetch({ throwOnError: true });
                    },
                  );
                }}
              />
            </>
          )}
        </RuledSection>
      ) : (
        <ReadState
          pending={operator.isPending}
          error={operator.error}
          retry={() => void operator.refetch()}
        />
      )}
      {step === 1 && operatorData ? (
        <RuledSection title={`Terminais e contas de ${operatorData.name}`}>
          <AppText>{SEPARATE_GRANTS}</AppText>
          <ReadState
            pending={accounts.isPending}
            error={accounts.error}
            retry={() => void accounts.refetch()}
          />
          <ReadState
            pending={grants.isPending}
            error={grants.error}
            retry={() => void grants.refetch()}
          />
          {accounts.data && grants.data && !accounts.error && !grants.error
            ? [...accounts.data.data.accounts]
                .sort(
                  (a, b) =>
                    ['Terminal', 'Tab', 'Safe', 'Bank'].indexOf(a.type) -
                    ['Terminal', 'Tab', 'Safe', 'Bank'].indexOf(b.type),
                )
                .map((account) => {
                  const assignment = assigned.find((item) => item.accountId === account.id);
                  return (
                    <GroupedRow
                      key={account.id}
                      title={account.name}
                      details={
                        <>
                          <AppText variant="helper" tone="secondary">
                            {accountTypeLabels[account.type]}
                          </AppText>
                          {assignment ? (
                            <AppText variant="helper">
                              {assignment.isPrimary ? 'Atribuída · Principal' : 'Atribuída'}
                            </AppText>
                          ) : null}
                        </>
                      }
                      action={
                        !assignment || !assignment.isPrimary ? (
                          <Button
                            label={assignment ? 'Definir como principal' : 'Atribuir conta'}
                            testID={`team-grant-${account.id}`}
                            variant="link"
                            disabled={!canWrite}
                            onPress={() => grant(account.id, !!assignment)}
                          />
                        ) : null
                      }
                    >
                      {grantErrors[account.id]?.length ? (
                        <Notice
                          kind="warning"
                          title="Atribuição por conferir"
                          messages={grantErrors[account.id]}
                        />
                      ) : null}
                    </GroupedRow>
                  );
                })
            : null}
          <Button
            label="Continuar para acesso"
            disabled={command.locked || !!grants.error || !grants.data}
            onPress={() => setStep(2)}
          />
        </RuledSection>
      ) : null}
      {step === 2 && operatorData ? (
        <RuledSection title="Acesso ao sistema">
          {operatorData.userId ? (
            <Notice kind="success" title="Este operador já está vinculado a um login." />
          ) : (
            <>
              <FormField label="E-mail" required disabled={command.locked}>
                <TextField
                  kind="email"
                  testID="team-invite-email"
                  value={email}
                  onChangeText={setEmail}
                />
              </FormField>
              <FormField label="Função" required disabled={command.locked}>
                <Select
                  value={role}
                  options={roleOptions.map((value) => ({ value, label: roleLabels[value] }))}
                  onValueChange={(value) => setRole(value as Role)}
                />
              </FormField>
              <AppText>
                {role === 'Member'
                  ? `O convite já vincula o login ao operador ${operatorData.name}.`
                  : 'Depois que a pessoa aceitar, vincule o login em Operadores.'}
              </AppText>
              <LostCreateNotice
                reading={inviteFound}
                noun="convite"
                testID="team-invite-unconfirmed"
              />
              {inviteFound && inviteFound.appeared > 0 ? (
                <Button
                  label="Ver o resumo com os convites do servidor"
                  variant="secondary"
                  testID="team-invite-continue"
                  onPress={() => {
                    setInviteFound(null);
                    setStep(3);
                  }}
                />
              ) : null}
              <Button
                label="Enviar convite"
                disabled={!email.trim() || !canWrite}
                onPress={invite}
              />
              <ReadState
                pending={members.isPending}
                error={members.error}
                retry={() => void members.refetch()}
              />
              {matchingMembers.length ? (
                <>
                  <FormField label="Membro ativo para vincular" disabled={command.locked}>
                    <Select
                      value={memberId || null}
                      onValueChange={setMemberId}
                      options={matchingMembers.map((member) => ({
                        value: member.id,
                        label: `${member.name} · ${member.email}`,
                      }))}
                    />
                  </FormField>
                  <Button
                    label="Vincular membro"
                    variant="secondary"
                    disabled={!memberId || !canWrite}
                    onPress={link}
                  />
                </>
              ) : null}
            </>
          )}
          <Button
            label="Continuar para resumo"
            variant="link"
            disabled={command.locked}
            onPress={() => {
              setLinkSkipped(!operatorData.userId && !receipt);
              setStep(3);
            }}
          />
        </RuledSection>
      ) : null}
      {step === 3 && operatorData ? (
        <RuledSection title="Resumo">
          <AppText>{operatorData.name}</AppText>
          <AppText>
            {assigned.length
              ? assigned.map((item) => item.accountName).join(', ')
              : 'Sem contas atribuídas'}
          </AppText>
          {!assigned.some((item) => item.accountType === 'Terminal') ? (
            <Button label="Sem terminal atribuído" variant="link" onPress={() => setStep(1)} />
          ) : null}
          {delivery ? (
            <Notice kind={delivery.kind} title={delivery.title} body={delivery.body} />
          ) : null}
          {operatorData.userId ? (
            <AppText>Login vinculado</AppText>
          ) : (
            <AppText>Vincular login depois</AppText>
          )}
          {invitationList.error ? (
            <Notice
              kind="warning"
              title="Não foi possível verificar convites"
              actions={
                <Button label="Conferir convites" onPress={() => void invitationList.refetch()} />
              }
            />
          ) : null}
          {[
            ...new Map(
              [...pendingForOperator, ...(receipt ? [receipt] : [])].map((item) => [item.id, item]),
            ).values(),
          ].map((invitation) => (
            <AppText key={invitation.id}>
              Convite de {invitation.email} · Válido até {invitationExpiry(invitation)}
            </AppText>
          ))}
          {receipt?.deliveryStatus === 'Failed' ? (
            <Button
              label="Reenviar convite"
              variant="link"
              onPress={() => void shell.navigate('/gestao/membros?section=convites', true)}
            />
          ) : null}
        </RuledSection>
      ) : null}
      <Button
        label={step === 3 ? 'Concluir' : 'Concluir depois'}
        variant="link"
        disabled={command.pending}
        onPress={() => void shell.back()}
      />
    </>
  );
}
