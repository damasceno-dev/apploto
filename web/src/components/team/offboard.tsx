'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  deleteBranchUsersBranchUserId,
  deleteOperatorOperatorId,
  deleteOperatorOperatorIdAccountsAccountId,
  getBranchUsers,
  getOperator,
  getOperatorOperatorIdAccounts,
  type ResponseInvitationJson,
  type Role,
} from '@loto/api';
import {
  useGetBranchUsers,
  useGetOperator,
  useGetOperatorOperatorIdAccounts,
} from '@loto/api/queries';
import { roleLabels } from '@loto/core';
import { AuditInstant } from '@/client/format/audit-instant';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { ConfirmCommand, useAdminCommand } from '@/components/admin/admin-kit';
import { memberProtection } from '@/components/admin/contracts';
import { OperationLink } from '@/components/operations/operational-navigation';
import { useBase } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Button } from '@/components/ui/button';
import { DetailList } from '@/components/ui/detail-list';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { Stepper, type StepStatus } from '@/components/ui/stepper';
import { useToast } from '@/components/ui/toast';
import { VisuallyHidden } from '@/components/ui/visually-hidden';
import { canCancel, CancelInvitationConfirm } from './invite-dialog';
import { usePendingInvitations } from './pending-invitations';

type StepKey = 'access' | 'invitations' | 'accounts' | 'operator' | 'summary';
const order: readonly StepKey[] = ['access', 'invitations', 'accounts', 'operator', 'summary'];
const titles: Record<StepKey, string> = {
  access: 'Acesso',
  invitations: 'Convites pendentes',
  accounts: 'Contas atribuídas',
  operator: 'Operador',
  summary: 'Resumo',
};

interface Retained {
  readonly membershipId: string | null;
  readonly userId: string | null;
  readonly email: string | null;
  readonly operatorId: string | null;
  readonly name: string;
}

/**
 * **Desligar funcionário** from an operator (`/gestao/funcionarios/{id}/desligar`) or a membership
 * (`/gestao/membros/{id}/desligar`). The membership and the operator are resolved once from reads
 * and retained by id; every step then re-reads its own resource. Pending invitations can be
 * cancelled under the sending role matrix (gap AC). Nothing is ever inferred from a name.
 */
export function Offboard() {
  const client = useScopedApiClient();
  const pathname = usePathname();
  const { snapshot } = useSession();
  const fromMember = pathname.includes('/gestao/membros/');
  const id = pathname.split('/').at(-2) ?? '';
  const members = useGetBranchUsers({ request: { client } });
  const operators = useGetOperator({ request: { client } });
  const [retained, setRetained] = useState<Retained | null>(null);
  const [step, setStep] = useState<StepKey>('access');
  const [done, setDone] = useState<Partial<Record<StepKey, 'done' | 'skipped'>>>({});

  useEffect(() => {
    if (retained || !members.data || !operators.data) return;
    const people = members.data.data.branchUsers;
    const ops = operators.data.data.operators;
    const membership = fromMember
      ? (people.find((row) => row.id === id) ?? null)
      : (() => {
          const op = ops.find((row) => row.id === id);
          return op?.userId ? (people.find((row) => row.userId === op.userId) ?? null) : null;
        })();
    const operator = fromMember
      ? membership
        ? (ops.find((row) => row.userId === membership.userId) ?? null)
        : null
      : (ops.find((row) => row.id === id) ?? null);
    if (!membership && !operator) return;
    const frame = requestAnimationFrame(() =>
      setRetained({
        membershipId: membership?.id ?? null,
        userId: membership?.userId ?? operator?.userId ?? null,
        email: membership?.email ?? null,
        operatorId: operator?.id ?? null,
        name: membership?.name ?? operator?.name ?? '',
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [retained, members.data, operators.data, fromMember, id]);

  if (members.isError || operators.isError)
    return (
      <Notice
        kind="warning"
        title="Não foi possível ler os dados desta pessoa."
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              void members.refetch();
              void operators.refetch();
            }}
          >
            Tentar novamente
          </Button>
        }
      />
    );
  if (!retained) {
    if (members.data && operators.data)
      return (
        <Notice kind="warning" title="Esta pessoa não foi encontrada entre os ativos da filial." />
      );
    return (
      <LoadingRegion
        loading
        label="Carregando"
        skeleton={<Skeleton className="h-size-control-height w-full" />}
      />
    );
  }
  const status = (key: StepKey): StepStatus =>
    key === step ? 'current' : (done[key] ?? 'not-started');
  const finish = (key: StepKey, result: 'done' | 'skipped') => {
    setDone((value) => ({ ...value, [key]: result }));
    const next = order[order.indexOf(key) + 1] ?? 'summary';
    setStep(next);
    requestAnimationFrame(() => document.getElementById(`passo-${next}`)?.focus());
  };
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={retained.name} />
      <div className="grid gap-stack-lg medium:grid-cols-[minmax(12rem,16rem)_1fr]">
        <Stepper
          label="Passos de Desligar funcionário"
          steps={order.map((key) => ({ title: titles[key], status: status(key) }))}
        />
        <section className="flex min-w-0 flex-col gap-stack-md" aria-labelledby={`passo-${step}`}>
          <h2 id={`passo-${step}`} tabIndex={-1} className="type-section-title outline-none">
            {`Passo ${order.indexOf(step) + 1} de 5 · ${titles[step]}`}
          </h2>
          {step === 'access' ? (
            <AccessStep
              retained={retained}
              actor={snapshot.branch!.role}
              actorUserId={snapshot.user?.userId}
              onDone={(result) => finish('access', result)}
            />
          ) : step === 'invitations' ? (
            <InvitationsStep
              retained={retained}
              actor={snapshot.branch!.role}
              onNext={() => finish('invitations', 'done')}
            />
          ) : step === 'accounts' ? (
            <AccountsStep retained={retained} onDone={(result) => finish('accounts', result)} />
          ) : step === 'operator' ? (
            <OperatorStep retained={retained} onDone={(result) => finish('operator', result)} />
          ) : (
            <Summary retained={retained} />
          )}
          {step === 'summary' ? null : <Leave />}
        </section>
      </div>
    </div>
  );
}

function Leave() {
  const base = useBase();
  return (
    <div>
      <OperationLink href={`${base}/gestao/operadores` as never} variant="text">
        Concluir depois
      </OperationLink>
    </div>
  );
}

function AccessStep({
  retained,
  actor,
  actorUserId,
  onDone,
}: {
  readonly retained: Retained;
  readonly actor: Parameters<typeof memberProtection>[0];
  readonly actorUserId: string | undefined;
  readonly onDone: (result: 'done' | 'skipped') => void;
}) {
  const client = useScopedApiClient();
  const members = useGetBranchUsers({ request: { client } });
  const command = useAdminCommand();
  const [confirming, setConfirming] = useState(false);
  if (retained.membershipId === null)
    return (
      <div className="flex flex-col gap-stack-md">
        <p className="type-body">Sem login nesta lotérica.</p>
        <div>
          <Button variant="primary" onClick={() => onDone('skipped')}>
            Continuar
          </Button>
        </div>
      </div>
    );
  const rows = members.data?.data.branchUsers ?? [];
  const member = rows.find((row) => row.id === retained.membershipId) ?? null;
  if (members.isPending) return null;
  if (member === null || !member.active)
    return (
      <div className="flex flex-col gap-stack-md">
        <Notice kind="success" title="Acesso removido." />
        <div>
          <Button variant="primary" onClick={() => onDone('done')}>
            Continuar
          </Button>
        </div>
      </div>
    );
  const reason = memberProtection(actor, actorUserId, member, rows);
  return (
    <div className="flex flex-col gap-stack-md">
      <DetailList
        rows={[
          { label: 'Nome', value: member.name },
          { label: 'E-mail', value: member.email },
          { label: 'Função', value: roleLabels[member.role] },
        ]}
      />
      <div className="flex flex-wrap gap-inline-md">
        <Button
          variant="danger"
          disabled={reason !== null}
          disabledReason={reason ?? undefined}
          onClick={() => setConfirming(true)}
        >
          Remover acesso
        </Button>
        <Button variant="secondary" onClick={() => onDone('skipped')}>
          Manter acesso
        </Button>
      </div>
      {confirming ? (
        <ConfirmCommand
          title={`Remover o acesso de ${member.name}?`}
          consequence="A pessoa deixará de acessar esta lotérica. O histórico registrado continua disponível."
          confirmLabel="Remover acesso"
          destructive
          command={command}
          onClose={() => setConfirming(false)}
          onConfirm={() =>
            void command.run((options) => deleteBranchUsersBranchUserId(member.id, options), {
              verify: async (options) =>
                !(await getBranchUsers(options)).data.branchUsers.some(
                  (row) => row.id === member.id && row.active,
                ),
              done: () => {
                setConfirming(false);
                onDone('done');
              },
            })
          }
        />
      ) : null}
    </div>
  );
}

/** Pending invitations by the retained operator id or membership e-mail, deduplicated by id. */
function usePendingFor(retained: Retained) {
  const read = usePendingInvitations();
  const email = retained.email?.toLowerCase() ?? null;
  const items = new Map<string, ResponseInvitationJson>();
  for (const row of read.data ?? []) {
    if (
      (retained.operatorId !== null && row.operatorId === retained.operatorId) ||
      (email !== null && row.email.toLowerCase() === email)
    )
      items.set(row.id, row);
  }
  return { read, items: [...items.values()] };
}

function InvitationsStep({
  retained,
  actor,
  onNext,
}: {
  readonly retained: Retained;
  readonly actor: Role;
  readonly onNext: () => void;
}) {
  const { read, items } = usePendingFor(retained);
  const [cancelling, setCancelling] = useState<ResponseInvitationJson | null>(null);
  const toast = useToast();
  return (
    <div className="flex flex-col gap-stack-md">
      {read.isError ? (
        <Notice kind="warning" title="Não foi possível verificar convites." />
      ) : items.length === 0 ? (
        <p className="type-body">Nenhum convite pendente para esta pessoa.</p>
      ) : (
        <>
          <ul className="flex flex-col gap-stack-sm">
            {items.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-inline-sm">
                {/* A long e-mail wraps instead of widening the page (375 px at 200% text). */}
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {row.email} · {roleLabels[row.role]} · válido até{' '}
                  <AuditInstant value={row.expiresAt} />
                </span>
                {canCancel(actor, row) ? (
                  <Button variant="secondary" onClick={() => setCancelling(row)}>
                    Cancelar convite<VisuallyHidden> para {row.email}</VisuallyHidden>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="type-body text-text-secondary">
            Enquanto valer, um convite ainda dá acesso a esta pessoa. Cancelar convite faz o link
            deixar de valer agora.
          </p>
        </>
      )}
      {cancelling ? (
        <CancelInvitationConfirm
          invitation={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => toast.showSuccess(`Convite para ${cancelling.email} cancelado.`)}
        />
      ) : null}
      <div>
        <Button variant="primary" onClick={onNext}>
          Continuar
        </Button>
      </div>
    </div>
  );
}

function AccountsStep({
  retained,
  onDone,
}: {
  readonly retained: Retained;
  readonly onDone: (result: 'done' | 'skipped') => void;
}) {
  const client = useScopedApiClient();
  const operatorId = retained.operatorId;
  const assigned = useGetOperatorOperatorIdAccounts(operatorId ?? '', {
    request: { client },
    query: { enabled: operatorId !== null },
  });
  const command = useAdminCommand();
  if (operatorId === null)
    return (
      <div className="flex flex-col gap-stack-md">
        <p className="type-body">Sem operador associado.</p>
        <div>
          <Button variant="primary" onClick={() => onDone('skipped')}>
            Continuar
          </Button>
        </div>
      </div>
    );
  const rows = assigned.data?.data.operatorAccounts ?? [];
  return (
    <div className="flex flex-col gap-stack-md">
      {assigned.isError ? (
        <Notice kind="warning" title="Não foi possível ler as contas atribuídas." />
      ) : rows.length === 0 && !assigned.isPending ? (
        <p className="type-body">Nenhuma conta atribuída.</p>
      ) : (
        <ul className="flex flex-col gap-stack-sm">
          {rows.map((row) => (
            <li key={row.accountId} className="flex flex-wrap items-center gap-inline-md">
              <span>{row.accountName}</span>
              <Button
                size="small"
                variant="danger"
                aria-label={`Remover: ${row.accountName}`}
                disabled={command.blocked}
                onClick={() =>
                  void command.run(
                    (options) =>
                      deleteOperatorOperatorIdAccountsAccountId(operatorId, row.accountId, options),
                    {
                      verify: async (options) =>
                        !(
                          await getOperatorOperatorIdAccounts(operatorId, options)
                        ).data.operatorAccounts.some((item) => item.accountId === row.accountId),
                      done: () => undefined,
                    },
                  )
                }
              >
                Remover
              </Button>
            </li>
          ))}
        </ul>
      )}
      {command.feedback}
      <div className="flex flex-wrap gap-inline-md">
        <Button variant="primary" onClick={() => onDone(rows.length === 0 ? 'done' : 'skipped')}>
          {rows.length === 0 ? 'Continuar' : 'Manter contas'}
        </Button>
      </div>
    </div>
  );
}

function OperatorStep({
  retained,
  onDone,
}: {
  readonly retained: Retained;
  readonly onDone: (result: 'done' | 'skipped') => void;
}) {
  const command = useAdminCommand();
  const [confirming, setConfirming] = useState(false);
  const operatorId = retained.operatorId;
  if (operatorId === null)
    return (
      <div className="flex flex-col gap-stack-md">
        <p className="type-body">Sem operador associado.</p>
        <div>
          <Button variant="primary" onClick={() => onDone('skipped')}>
            Continuar
          </Button>
        </div>
      </div>
    );
  return (
    <div className="flex flex-col gap-stack-md">
      <p className="type-body">
        Desativar tira o operador das listas de trabalho. O histórico continua com o nome dele.
      </p>
      <div className="flex flex-wrap gap-inline-md">
        <Button variant="danger" onClick={() => setConfirming(true)}>
          Desativar operador
        </Button>
        <Button variant="secondary" onClick={() => onDone('skipped')}>
          Manter operador
        </Button>
      </div>
      {confirming ? (
        <ConfirmCommand
          title={`Desativar o operador ${retained.name}?`}
          consequence="O operador deixa de aparecer para novos registros. O histórico mantém o nome."
          confirmLabel="Desativar operador"
          destructive
          command={command}
          onClose={() => setConfirming(false)}
          onConfirm={() =>
            void command.run((options) => deleteOperatorOperatorId(operatorId, options), {
              verify: async (options) =>
                !(await getOperator(options)).data.operators.some((row) => row.id === operatorId),
              done: () => {
                setConfirming(false);
                onDone('done');
              },
            })
          }
        />
      ) : null}
    </div>
  );
}

/** Every line comes from a fresh read; a failed read never establishes completion. */
function Summary({ retained }: { readonly retained: Retained }) {
  const client = useScopedApiClient();
  const base = useBase();
  const members = useGetBranchUsers({ request: { client }, query: { refetchOnMount: 'always' } });
  const operators = useGetOperator({ request: { client }, query: { refetchOnMount: 'always' } });
  const { read, items } = usePendingFor(retained);
  const member = members.data?.data.branchUsers.find((row) => row.id === retained.membershipId);
  const operatorActive = operators.data?.data.operators.some(
    (row) => row.id === retained.operatorId,
  );
  return (
    <div className="flex flex-col gap-stack-md">
      <ul className="flex flex-col gap-stack-sm">
        <li>
          {retained.membershipId === null
            ? 'Sem login nesta lotérica.'
            : members.isError
              ? 'Não foi possível verificar o acesso.'
              : members.isPending
                ? 'Verificando o acesso…'
                : member?.active
                  ? 'Acesso mantido.'
                  : 'Acesso removido.'}
        </li>
        <li>
          {retained.operatorId === null
            ? 'Sem operador associado.'
            : operators.isError
              ? 'Não foi possível verificar o operador.'
              : operators.isPending
                ? 'Verificando o operador…'
                : operatorActive
                  ? 'Operador mantido.'
                  : 'Operador desativado.'}
        </li>
        {read.isError ? (
          <li>Não foi possível verificar convites.</li>
        ) : (
          items.map((row) => (
            <li key={row.id}>
              {row.operatorId === retained.operatorId && operatorActive === false ? (
                <>Convite impedido: operador desativado ({row.email})</>
              ) : (
                <>
                  Acesso ainda possível por convite até <AuditInstant value={row.expiresAt} /> (
                  {row.email})
                </>
              )}
            </li>
          ))
        )}
      </ul>
      <div>
        <OperationLink href={`${base}/gestao/operadores` as never} variant="primary">
          Voltar para Operadores
        </OperationLink>
      </div>
    </div>
  );
}
