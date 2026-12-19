'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getOperatorOperatorIdAccounts } from '@loto/api';
import {
  useGetAccount,
  useGetBranchUsers,
  useGetHoliday,
  useGetInvitation,
  useGetOperator,
  useGetTransactionType,
} from '@loto/api/queries';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { deviceStorage } from '@/client/storage/partition';
import { OperationLink } from '@/components/operations/operational-navigation';
import { useBase } from '@/components/reports/report-kit';
import { Button } from '@/components/ui/button';
import { Card, ChecklistItem } from '@/components/ui/card';

type State = 'done' | 'pending' | 'unknown' | 'loading';
const stateText: Record<State, string> = {
  done: 'Concluído',
  pending: 'Pendente',
  unknown: 'Não foi possível verificar',
  loading: 'Verificando…',
};
const verifyLimit = 50;
const parallel = 6;

interface Read {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly refetch: () => unknown;
}
const stateOf = (read: Read, done: () => boolean): State =>
  read.isError ? 'unknown' : read.isPending ? 'loading' : done() ? 'done' : 'pending';

/**
 * Owner setup checklist (Fila de trabalho, Manager/Admin), composed only from delivered reads: there
 * is no readiness endpoint and nothing here is a completion flag. Each item fails and retries on its
 * own. It shows while a required item is pending; otherwise one line, which this device may hide
 * for this branch.
 */
export function SetupChecklist({ year }: { readonly year: number }) {
  const client = useScopedApiClient();
  const base = useBase();
  const { snapshot } = useSession();
  const request = { client };
  const accounts = useGetAccount({ request });
  const operators = useGetOperator({ request });
  const types = useGetTransactionType({ request });
  const holidays = useGetHoliday({ Year: year, Page: 1, PageSize: 1 }, { request });
  const members = useGetBranchUsers({ request });
  const invitations = useGetInvitation({ Status: 'Pending', Page: 1, PageSize: 1 }, { request });
  const operatorRows = operators.data?.data.operators ?? [];
  const checked = operatorRows.slice(0, verifyLimit);
  const assignments = useQuery({
    queryKey: ['setup-checklist-terminals', checked.map((row) => row.id)],
    enabled: operators.data !== undefined && checked.length > 0,
    queryFn: async ({ signal }) => {
      const missing: string[] = [];
      for (let index = 0; index < checked.length; index += parallel) {
        const slice = checked.slice(index, index + parallel);
        const reads = await Promise.all(
          slice.map((row) => getOperatorOperatorIdAccounts(row.id, { client, signal })),
        );
        reads.forEach((read, at) => {
          if (!read.data.operatorAccounts.some((item) => item.accountType === 'Terminal'))
            missing.push(slice[at]!.name);
        });
      }
      return missing;
    },
  });

  const rows = accounts.data?.data.accounts ?? [];
  const terminals = rows.filter((row) => row.type === 'Terminal');
  const unpaired = terminals.filter((row) => !row.tabAccountId);
  const required: State[] = [
    stateOf(accounts, () => terminals.length > 0),
    stateOf(operators, () => operatorRows.length > 0),
    operators.isError
      ? 'unknown'
      : operators.isPending
        ? 'loading'
        : operatorRows.length === 0
          ? 'pending'
          : assignments.isError
            ? 'unknown'
            : assignments.isPending
              ? 'loading'
              : assignments.data.length === 0 && operatorRows.length <= verifyLimit
                ? 'done'
                : 'pending',
  ];
  const complete = required.every((state) => state === 'done');
  const hideKey = snapshot.branch ? `loto:setup-hidden:${snapshot.branch.id}` : null;
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!hideKey) return;
    const value = deviceStorage()?.getItem(hideKey) === '1';
    const frame = requestAnimationFrame(() => setHidden(value));
    return () => cancelAnimationFrame(frame);
  }, [hideKey]);
  if (complete && hidden) return null;

  const link = (path: string, label: string) => (
    <OperationLink size="small" variant="secondary" href={`${base}${path}` as never}>
      {label}
    </OperationLink>
  );
  const retry = (...reads: Read[]) => (
    <Button
      size="small"
      variant="secondary"
      onClick={() => reads.forEach((read) => void read.refetch())}
    >
      Tentar novamente
    </Button>
  );
  const item = (
    label: string,
    state: State,
    unlocks: ReactNode,
    action: ReactNode,
    reads: Read[],
  ) => (
    <ChecklistItem
      key={label}
      label={label}
      status={
        <>
          {stateText[state]} · {unlocks}
        </>
      }
      action={state === 'unknown' ? retry(...reads) : state === 'done' ? null : action}
    />
  );
  const items = (
    <>
      <ul aria-label="Itens necessários">
        {item(
          'Terminais',
          required[0]!,
          'sem um terminal nenhum dia pode ser aberto.',
          link('/gestao/contas', 'Abrir Contas'),
          [accounts],
        )}
        {item(
          'Operadores',
          required[1]!,
          'quem registra o turno precisa de um operador.',
          link('/gestao/funcionarios/novo', 'Adicionar funcionário'),
          [operators],
        )}
        {item(
          'Terminal para cada operador',
          required[2]!,
          assignments.data && assignments.data.length > 0
            ? `sem terminal: ${assignments.data.join(', ')}.`
            : operatorRows.length > verifyLimit
              ? `${verifyLimit} de ${operatorRows.length} operadores verificados.`
              : 'um funcionário sem terminal não consegue trabalhar.',
          link('/gestao/contas-dos-operadores', 'Atribuir contas'),
          [operators, assignments],
        )}
      </ul>
      <h3 className="type-body-strong">Conforme o uso</h3>
      <ul aria-label="Itens conforme o uso">
        {item(
          'Forma de recebimento de fiado',
          stateOf(types, () =>
            (types.data?.data.items ?? []).some((row) => row.active && row.fiadoPaymentKind),
          ),
          'sem uma forma, Receber pagamento não pode ser usado.',
          link('/gestao/categorias', 'Abrir Categorias e tipos'),
          [types],
        )}
        {item(
          'Conta fiado pareada',
          stateOf(accounts, () => terminals.length > 0 && unpaired.length === 0),
          unpaired.length > 0
            ? `caixas sem conta fiado: ${unpaired.map((row) => row.name).join(', ')}.`
            : terminals.length === 0
              ? 'cadastre um terminal e a conta fiado dele.'
              : 'cada venda fiado lança a saída no caixa pareado.',
          link('/gestao/contas', 'Abrir Contas'),
          [accounts],
        )}
        {item(
          'Cofre',
          stateOf(accounts, () => rows.some((row) => row.type === 'Safe')),
          'sem cofre, Depósito Dinheiro não pode ser registrado.',
          link('/gestao/contas', 'Abrir Contas'),
          [accounts],
        )}
        {item(
          `Feriados de ${year}`,
          stateOf(holidays, () => (holidays.data?.data.totalCount ?? 0) > 0),
          'feriados movem vencimentos e o ponto.',
          link('/gestao/feriados', 'Abrir Feriados'),
          [holidays],
        )}
      </ul>
      <h3 className="type-body-strong">Equipe</h3>
      <p className="flex flex-wrap items-center gap-inline-md type-body">
        <span>
          {members.isError || invitations.isError
            ? 'Não foi possível verificar a equipe.'
            : members.isPending || invitations.isPending
              ? 'Verificando…'
              : `${members.data!.data.branchUsers.filter((row) => row.active).length} com acesso · ${invitations.data!.data.totalCount} convites pendentes`}
        </span>
        {members.isError || invitations.isError
          ? retry(members, invitations)
          : link('/gestao/membros', 'Abrir Membros da filial')}
      </p>
    </>
  );
  if (complete)
    return (
      <Card variant="checklist">
        <div className="flex flex-wrap items-center gap-inline-md">
          <span className="type-body">Configuração inicial concluída</span>
          <Button size="small" variant="text" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Ocultar itens opcionais' : 'Ver itens opcionais'}
          </Button>
          <Button
            size="small"
            variant="text"
            onClick={() => {
              if (hideKey) deviceStorage()?.setItem(hideKey, '1');
              setHidden(true);
            }}
          >
            Ocultar
          </Button>
        </div>
        {open ? items : null}
      </Card>
    );
  return (
    // Its own heading, not the Card title: the Fila's screen header stays the page's only <header>.
    <Card variant="checklist">
      <h2 className="type-section-title text-text-primary">Configuração inicial da lotérica</h2>
      {items}
    </Card>
  );
}
