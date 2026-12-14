import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getAccount,
  getBranchUsers,
  getHoliday,
  getInvitation,
  getOperator,
  getOperatorOperatorIdAccounts,
  getSessionOpeningProposal,
  getTransactionType,
} from '@loto/api';
import { formatCount, sessionOpeningSourceKindLabels } from '@loto/core';
import { useSession, useScopedApiClient } from '@/session/provider';
import { useShell } from '@/shell/provider';
import { nativeDeviceStore } from '@/storage/native';
import { useAdminReads } from '@/admin/common';
import { View } from 'react-native';
import { spacing } from '@/theme/style';
import { AppText, Button, Card, GroupedRow, Notice, RuledSection, SummaryStrip } from '@/ui';

type State = boolean | 'checking' | 'failed';
type Check = {
  title: string;
  completed: State;
  path: string;
  retry: () => void;
  unlocks: string;
  detail?: string;
};
const status = (value: boolean | undefined, error: unknown): State =>
  error ? 'failed' : (value ?? 'checking');
function ChecklistItem({ item, open }: { item: Check; open: (path: string) => void }) {
  return (
    <GroupedRow
      title={item.title}
      details={
        <>
          <AppText variant="helper" tone="secondary">
            {item.completed === 'failed'
              ? 'Não foi possível verificar'
              : item.completed === 'checking'
                ? 'Verificando…'
                : item.completed
                  ? 'Concluído'
                  : 'Pendente'}
          </AppText>
          <AppText variant="helper">{item.unlocks}</AppText>
          {item.detail ? <AppText variant="helper">{item.detail}</AppText> : null}
        </>
      }
      action={
        <Button
          label={`Abrir ${item.title.toLocaleLowerCase('pt-BR')}`}
          variant="link"
          onPress={() => open(item.path)}
        />
      }
    >
      {item.completed === 'failed' ? (
        <Button label="Verificar novamente" variant="link" onPress={item.retry} />
      ) : null}
    </GroupedRow>
  );
}

async function inBatches<T, R>(items: readonly T[], read: (item: T) => Promise<R>) {
  const result: R[] = [];
  for (let index = 0; index < items.length; index += 5)
    result.push(...(await Promise.all(items.slice(index, index + 5).map(read))));
  return result;
}

export function OwnerChecklist() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const enabled = useAdminReads();
  const localYear = snapshot.clock?.branchLocalDate.slice(0, 4) ?? '';
  const key = `loto.setup.hidden.v1:${snapshot.branch?.id}`;
  const [hidden, setHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [preferenceFailed, setPreferenceFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void nativeDeviceStore
      .getItem(key)
      .then((value) => {
        if (current) setHidden(value === '1');
      })
      .catch(() => {
        if (current) setPreferenceFailed(true);
      });
    return () => {
      current = false;
    };
  }, [key]);
  function hide(value: boolean) {
    setHidden(value);
    void nativeDeviceStore
      .setItem(key, value ? '1' : '0')
      .then(() => setPreferenceFailed(false))
      .catch(() => setPreferenceFailed(true));
  }
  const accounts = useQuery({
    queryKey: ['owner-setup', 'accounts'],
    enabled,
    queryFn: async ({ signal }) => (await getAccount({ client, signal })).data.accounts,
  });
  const operators = useQuery({
    queryKey: ['owner-setup', 'operators'],
    enabled,
    queryFn: async ({ signal }) => (await getOperator({ client, signal })).data.operators,
  });
  const people = operators.data;
  const checkedPeople = people?.slice(0, 50);
  const grants = useQuery({
    queryKey: ['owner-setup', 'grants', checkedPeople?.map((item) => item.id)],
    enabled: enabled && !!people,
    queryFn: ({ signal }) =>
      inBatches(checkedPeople ?? [], async (item) => ({
        item,
        grants: (await getOperatorOperatorIdAccounts(item.id, { client, signal })).data
          .operatorAccounts,
      })),
  });
  const fiado = useQuery({
    queryKey: ['owner-setup', 'fiado'],
    enabled,
    queryFn: async ({ signal }) =>
      (await getTransactionType({ client, signal })).data.items.some(
        (item) => item.active && !!item.fiadoPaymentKind,
      ),
  });
  const holidays = useQuery({
    queryKey: ['owner-setup', 'holidays', localYear],
    enabled: enabled && !!localYear,
    queryFn: async ({ signal }) =>
      (await getHoliday({ Year: localYear, PageSize: 1 }, { client, signal })).data.totalCount,
  });
  const members = useQuery({
    queryKey: ['owner-setup', 'members'],
    enabled,
    queryFn: async ({ signal }) =>
      (await getBranchUsers({ client, signal })).data.branchUsers.filter((m) => m.active).length,
  });
  const invitations = useQuery({
    queryKey: ['owner-setup', 'invites'],
    enabled,
    queryFn: async ({ signal }) =>
      (await getInvitation({ Status: 'Pending', PageSize: 1 }, { client, signal })).data.totalCount,
  });
  const terminals = accounts.data?.filter((item) => item.type === 'Terminal');
  const opening = useQuery({
    queryKey: ['owner-setup', 'opening', terminals?.map((item) => item.id)],
    enabled: enabled && !!terminals?.length,
    queryFn: ({ signal }) =>
      inBatches(terminals ?? [], async (account) => ({
        account,
        proposal: (await getSessionOpeningProposal({ accountId: account.id }, { client, signal }))
          .data,
      })),
  });
  const paired = terminals?.filter((item) => !item.tabAccountId) ?? [];
  const missing = grants.data?.filter(
    ({ grants: active }) => !active.some((item) => item.accountType === 'Terminal'),
  );
  const incomplete = (people?.length ?? 0) > 50;
  const required: Check[] = [
    {
      title: 'Terminais',
      completed: status(terminals && terminals.length > 0, accounts.error),
      unlocks: 'Permite abrir o dia de trabalho.',
      path: '/gestao/contas',
      retry: () => void accounts.refetch(),
    },
    {
      title: 'Operadores',
      completed: status(people && people.length > 0, operators.error),
      unlocks: 'Permite identificar quem trabalha na lotérica.',
      path: '/gestao/operadores',
      retry: () => void operators.refetch(),
    },
    {
      title: 'Terminal para cada operador',
      completed: status(
        people?.length === 0 ? false : grants.data && !incomplete && !missing?.length,
        operators.error ?? grants.error,
      ),
      unlocks: 'Permite que os operadores trabalhem nos terminais atribuídos.',
      detail: [
        incomplete ? `Até 50 de ${people?.length} operadores verificados por leitura.` : '',
        missing?.map(({ item }) => item.name).join(', '),
      ]
        .filter(Boolean)
        .join(' '),
      path: '/gestao/contas-dos-operadores',
      retry: () => void (operators.error || !people ? operators.refetch() : grants.refetch()),
    },
  ];
  const optional: Check[] = [
    {
      title: 'Forma de recebimento de fiado',
      completed: status(fiado.data, fiado.error),
      unlocks: 'Permite receber pagamentos de fiado.',
      path: '/gestao/categorias',
      retry: () => void fiado.refetch(),
    },
    {
      title: 'Conta fiado pareada',
      completed: status(terminals && terminals.length > 0 && paired.length === 0, accounts.error),
      unlocks: 'Permite registrar vendas a fiado no caixa pareado.',
      detail: paired.length
        ? `Sem conta fiado: ${paired.map((item) => item.name).join(', ')}. O pareamento não atribui acesso à conta.`
        : undefined,
      path: '/gestao/contas',
      retry: () => void accounts.refetch(),
    },
    {
      title: 'Cofre',
      completed: status(
        accounts.data?.some((item) => item.type === 'Safe'),
        accounts.error,
      ),
      unlocks: 'Permite registrar depósitos de dinheiro.',
      path: '/gestao/contas',
      retry: () => void accounts.refetch(),
    },
    {
      title: `Feriados de ${localYear}`,
      completed: status(
        holidays.data === undefined ? undefined : holidays.data > 0,
        holidays.error,
      ),
      unlocks: 'Permite conferir vencimentos e jornadas em feriados.',
      path: '/gestao/feriados',
      retry: () => void holidays.refetch(),
    },
  ];
  const done = required.every((item) => item.completed === true);
  const open = (path: string) => void shell.navigate(path, true);
  if (done && hidden && !expanded)
    return (
      <Button
        label="Mostrar configuração inicial"
        variant="link"
        onPress={() => {
          hide(false);
          setExpanded(true);
        }}
      />
    );
  const preferenceNotice = preferenceFailed ? (
    <Notice kind="info" title="Não foi possível guardar a preferência neste dispositivo." />
  ) : null;
  if (done && !expanded)
    return (
      <RuledSection title="Configuração inicial concluída" testID="owner-checklist">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
          <Button
            label="Ver configuração e equipe"
            variant="link"
            onPress={() => setExpanded(true)}
          />
          <Button label="Ocultar neste dispositivo" variant="link" onPress={() => hide(true)} />
        </View>
        {preferenceNotice}
      </RuledSection>
    );
  return (
    <Card title="Configuração inicial" testID="owner-checklist" variant="checklist">
      {required.map((item) => (
        <ChecklistItem key={item.title} item={item} open={open} />
      ))}
      <Button
        label="Adicionar funcionário"
        variant="link"
        onPress={() => open('/gestao/funcionarios/novo')}
      />
      <RuledSection title="Conforme o uso">
        {optional.map((item) => (
          <ChecklistItem key={item.title} item={item} open={open} />
        ))}
      </RuledSection>
      {terminals?.length ? (
        <RuledSection title="Abertura dos caixas">
          {opening.error ? (
            <>
              <Notice kind="warning" title="Não foi possível verificar a abertura dos caixas." />
              <Button
                label="Verificar aberturas"
                variant="link"
                onPress={() => void opening.refetch()}
              />
            </>
          ) : opening.data ? (
            opening.data.map(({ account, proposal }) => (
              <GroupedRow
                key={account.id}
                title={account.name}
                details={
                  <>
                    <AppText variant="helper">
                      {account.terminalId
                        ? 'Terminal vinculado'
                        : 'Terminal de referência pendente'}
                    </AppText>
                    <AppText variant="helper" tone="secondary">
                      {proposal.hasUnresolvedHistory
                        ? 'Há pendências no histórico da abertura'
                        : proposal.isMissing
                          ? 'Abertura não informada'
                          : proposal.sourceKind
                            ? sessionOpeningSourceKindLabels[proposal.sourceKind]
                            : 'Abertura disponível'}
                    </AppText>
                  </>
                }
                action={
                  <Button
                    label="Conferir abertura"
                    variant="link"
                    onPress={() => open(`/fechamentos/abrir?accountId=${account.id}`)}
                  />
                }
              />
            ))
          ) : (
            <AppText>Verificando aberturas…</AppText>
          )}
        </RuledSection>
      ) : null}
      <RuledSection title="Equipe">
        <SummaryStrip
          items={[
            {
              label: 'Membros ativos',
              value: members.error || members.data === undefined ? null : formatCount(members.data),
              caption: members.error
                ? 'Não foi possível verificar membros.'
                : members.data === undefined
                  ? 'Verificando…'
                  : undefined,
            },
            {
              label: 'Convites pendentes',
              value:
                invitations.error || invitations.data === undefined
                  ? null
                  : formatCount(invitations.data),
              caption: invitations.error
                ? 'Não foi possível verificar convites.'
                : invitations.data === undefined
                  ? 'Verificando…'
                  : undefined,
            },
          ]}
        />
        {members.error ? (
          <Button label="Verificar membros" variant="link" onPress={() => void members.refetch()} />
        ) : null}
        {invitations.error ? (
          <Button
            label="Verificar convites"
            variant="link"
            onPress={() => void invitations.refetch()}
          />
        ) : null}
        <Button label="Abrir membros" variant="link" onPress={() => open('/gestao/membros')} />
      </RuledSection>
      {done ? (
        <Button label="Recolher configuração" variant="link" onPress={() => setExpanded(false)} />
      ) : null}
      {preferenceNotice}
    </Card>
  );
}
