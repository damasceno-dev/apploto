import { useRef, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { formatInstant } from '@loto/core';
import {
  getBranchUsers,
  getOperator,
  getOperatorLinkRequest,
  getOperatorOperatorId,
  postOperator,
  postOperatorLinkRequest,
  postOperatorLinkRequestIdResolve,
  putOperatorOperatorId,
  type ResponseOperatorLinkRequestJson,
} from '@loto/api';
import {
  useGetOperator,
  useGetOperatorLinkRequest,
  useGetOperatorLinkRequestSelf,
} from '@loto/api/queries';
import { useSession, useScopedApiClient } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { isServerId } from '@/session/credentials';
import { UnreadableReceiptError } from '@/data/sent-text';
import {
  LostCreateNotice,
  matchingIds,
  readLostCreate,
  type LostCreateReading,
} from '@/data/lost-create';
import { useShell } from '@/shell/provider';
import { AppText, Button, FormField, GroupedRow, Notice, RuledSection, Select } from '@/ui';
import { usePageScope } from '@/ui/page-scope';
import { ReadState, useAdminReads } from '@/admin/common';
import { TeamCommandStatus, useTeamCommand } from './common';

const requestedAt = (date: string) =>
  formatInstant(date, Intl.DateTimeFormat().resolvedOptions().timeZone);

export function OwnOperatorLinkRequest() {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const reads = useAdminReads();
  const command = useTeamCommand();
  const request = useGetOperatorLinkRequestSelf({
    request: { client },
    query: { enabled: reads, staleTime: 0 },
  });
  const current = request.data?.data.request;
  async function refresh() {
    await request.refetch({ throwOnError: true });
    await engine.recheckSelfContext();
  }
  const usable = snapshot.selfContext?.availableAccounts.some(
    (account) => account.accountType === 'Terminal',
  );
  return (
    <RuledSection title="Vínculo de operador" testID="my-operator-link-request">
      <ReadState
        pending={request.isPending}
        error={request.error}
        retry={() => void request.refetch()}
      />
      <TeamCommandStatus command={command} />
      {!request.error && current ? (
        <AppText>
          {current.status === 'Pending' ? 'Solicitação pendente' : 'Solicitação resolvida'}
        </AppText>
      ) : null}
      {!request.error && current?.status === 'Pending' ? (
        <AppText>Solicitado em {requestedAt(current.createdAt)}</AppText>
      ) : null}
      {current?.operatorId ? (
        <AppText>
          {current.hasUsableAccount
            ? 'Operador vinculado e com conta disponível.'
            : 'Operador vinculado. Aguarde uma conta para trabalhar.'}
        </AppText>
      ) : null}
      {reads && request.isSuccess && current?.status !== 'Pending' && !usable ? (
        <Button
          label={current ? 'Solicitar novamente' : 'Solicitar vínculo de operador'}
          testID="operator-link-request-create"
          disabled={command.blocked}
          onPress={() =>
            void command.run(() => postOperatorLinkRequest({ client }), refresh, refresh)
          }
        />
      ) : null}
    </RuledSection>
  );
}

export function OperatorLinkRequests() {
  usePageScope('Solicitações pendentes');
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const router = useRouter();
  const shell = useShell();
  const params = useLocalSearchParams<{ focus?: string }>();
  const reads = useAdminReads();
  const [page, setPage] = useState(1);
  const size = 20;
  const list = useGetOperatorLinkRequest(
    { Status: 'Pending', Page: page, PageSize: size },
    {
      request: { client },
      query: { enabled: reads, staleTime: 0 },
    },
  );
  const focused = params.focus ?? '';
  const [selected, setSelected] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [lost, setLost] = useState<LostCreateReading | null>(null);
  const sentBaseline = useRef<ReadonlySet<string> | null>(null);
  const [assignment, setAssignment] = useState<string | null>(null);
  const command = useTeamCommand();
  const operators = useGetOperator({
    request: { client },
    query: { enabled: reads, staleTime: 0 },
  });
  const entries = list.data?.data.items ?? [];
  const target = entries.find((item) => item.id === focused);
  const linked = operators.data?.data.operators.find(
    (operator) => operator.userId === target?.userId && !!target,
  );
  async function refresh() {
    await Promise.all([
      list.refetch({ throwOnError: true }),
      operators.refetch({ throwOnError: true }),
    ]);
  }
  function choose(request: ResponseOperatorLinkRequestJson) {
    setSelected('');
    setReceipt(null);
    setLost(null);
    setAssignment(null);
    router.setParams({ focus: request.id });
  }
  async function freshRequest(expected: ResponseOperatorLinkRequestJson) {
    const { data } = await getOperatorLinkRequest(
      { Status: 'Pending', Page: page, PageSize: size },
      { client },
    );
    const item = data.items.find(
      (candidate) => candidate.id === expected.id && candidate.userId === expected.userId,
    );
    if (!item) throw new SessionGateError();
    const { data: members } = await getBranchUsers({ client });
    if (!members.branchUsers.some((member) => member.active && member.userId === item.userId))
      throw new SessionGateError();
    return item;
  }
  function link() {
    if (!target || !selected) return;
    void command.run(
      async () => {
        const item = await freshRequest(target);
        const { data: operator } = await getOperatorOperatorId(selected, { client });
        const { data } = await getOperator({ client });
        if (operator.userId || data.operators.some((candidate) => candidate.userId === item.userId))
          throw new SessionGateError();
        await putOperatorOperatorId(
          operator.id,
          { name: operator.name, userId: item.userId },
          { client },
        );
      },
      async () => {
        setReceipt('Vínculo de operador confirmado. Confirme a resolução da solicitação.');
        await refresh();
        if (target.userId === snapshot.user?.userId) await engine.recheckSelfContext();
      },
      refresh,
    );
  }
  function create() {
    if (!target) return;
    const userId = target.userId;
    const matches = (row: { userId?: string | null }) => row.userId === userId;
    setLost(null);
    sentBaseline.current = null;
    void command.run(
      async () => {
        const item = await freshRequest(target);
        const { data: list } = await getOperator({ client });
        if (list.operators.some(matches)) throw new SessionGateError();
        // Empty by the check above; kept so the reread can only describe what appeared after it.
        sentBaseline.current = matchingIds(list.operators, matches, (row) => row.id);
        const { data } = await postOperator({ name: item.userName, userId }, { client });
        if (
          !isServerId(data?.id) ||
          data.branchId !== snapshot.branch?.id ||
          data.userId !== userId
        )
          throw new UnreadableReceiptError();
      },
      async () => {
        setReceipt('Vínculo criado. Confirme a resolução da solicitação.');
        await refresh();
        if (userId === snapshot.user?.userId) await engine.recheckSelfContext();
      },
      // A lost answer: an operator linked to this person now is not evidence that this attempt
      // created it (a colleague may have). The reread is described, never confirmed or continued.
      async () => {
        const { data } = await getOperator({ client });
        setLost(
          readLostCreate(
            sentBaseline.current,
            data.operators,
            matches,
            (row) => row.id,
            (row) => row.name,
          ),
        );
        await refresh();
      },
    );
  }
  function resolve() {
    if (!target) return;
    void command.run(
      async () => {
        await freshRequest(target);
        return postOperatorLinkRequestIdResolve(target.id, { client });
      },
      async ({ data }) => {
        setReceipt('Solicitação resolvida.');
        setAssignment(
          !data.hasUsableAccount && isServerId(data.operatorId) ? data.operatorId : null,
        );
        await refresh();
      },
      refresh,
    );
  }
  const assignmentId = linked && target && !target.hasUsableAccount ? linked.id : assignment;
  return (
    <RuledSection title="Solicitações de vínculo" testID="operator-link-requests">
      <ReadState pending={list.isPending} error={list.error} retry={() => void list.refetch()} />
      <ReadState
        pending={operators.isPending}
        error={operators.error}
        retry={() => void operators.refetch()}
      />
      <TeamCommandStatus command={command} />
      {receipt ? <Notice kind="success" title={receipt} /> : null}
      <LostCreateNotice reading={lost} noun="operador" testID="link-request-reconciled" />
      {assignmentId ? (
        <Button
          label="Atribuir terminal"
          variant="link"
          onPress={() =>
            void shell.navigate(`/gestao/contas-dos-operadores?operatorId=${assignmentId}`, true)
          }
        />
      ) : null}
      {list.isSuccess && !entries.length ? <AppText>Nenhuma solicitação pendente.</AppText> : null}
      {!list.error
        ? entries.map((item) => (
            <GroupedRow
              key={item.id}
              title={item.userName}
              details={
                <AppText variant="helper" tone="secondary">
                  Solicitado em {requestedAt(item.createdAt)}
                </AppText>
              }
              action={
                <Button
                  label="Resolver"
                  accessibilityLabel={`Ver solicitação de ${item.userName}`}
                  testID={`link-request-${item.id}`}
                  variant="link"
                  disabled={command.locked}
                  onPress={() => choose(item)}
                />
              }
            />
          ))
        : null}
      {target && !list.error && !operators.error ? (
        <RuledSection title={target.userName}>
          <AppText>Solicitação pendente</AppText>
          {linked ? (
            <>
              <AppText>Operador vinculado: {linked.name}</AppText>
              <Button
                label="Resolver solicitação"
                testID="operator-link-resolve"
                disabled={command.blocked}
                onPress={resolve}
              />
            </>
          ) : (
            <>
              <AppText>
                Selecione o cadastro exato. O vínculo não muda a função nem atribui contas.
              </AppText>
              <FormField label="Operador sem login" disabled={command.locked}>
                <Select
                  value={selected || null}
                  onValueChange={setSelected}
                  options={(operators.data?.data.operators ?? [])
                    .filter((item) => !item.userId)
                    .map((item) => ({ label: item.name, value: item.id }))}
                />
              </FormField>
              <Button
                label="Vincular operador"
                disabled={!selected || command.blocked}
                onPress={link}
              />
              <Button
                label={`Criar operador para ${target.userName}`}
                variant="secondary"
                disabled={command.blocked || !reads}
                onPress={create}
              />
            </>
          )}
        </RuledSection>
      ) : null}
      {page > 1 ? (
        <Button
          label="Página anterior"
          variant="link"
          onPress={() => setPage((value) => value - 1)}
        />
      ) : null}
      {(list.data?.data.totalCount ?? 0) > page * size ? (
        <Button
          label="Próxima página"
          variant="link"
          onPress={() => setPage((value) => value + 1)}
        />
      ) : null}
    </RuledSection>
  );
}
