'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  deleteOperatorOperatorIdAccountsAccountId,
  getOperator,
  getOperatorOperatorIdAccounts,
  postOperator,
  postOperatorOperatorIdAccounts,
  putOperatorOperatorIdAccountsAccountIdPrimary,
  type ResponseAccountJson,
  type ResponseInvitationJson,
  type ResponseOperatorJson,
} from '@loto/api';
import { useGetAccount, useGetOperator, useGetOperatorOperatorIdAccounts } from '@loto/api/queries';
import { accountTypeLabels } from '@loto/core';
import { AuditInstant } from '@/client/format/audit-instant';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { useAdminCommand } from '@/components/admin/admin-kit';
import { countLabel } from '@/components/admin/contracts';
import { OperationLink } from '@/components/operations/operational-navigation';
import { useBase } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox, Radio, RadioGroup } from '@/components/ui/choice';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { Stepper, type StepStatus } from '@/components/ui/stepper';
import { canReissue, InviteDialog, ReissueConfirm } from './invite-dialog';
import { usePendingInvitations } from './pending-invitations';

type StepKey = 'employee' | 'accounts' | 'access' | 'summary';
const order: readonly StepKey[] = ['employee', 'accounts', 'access', 'summary'];
const titles: Record<StepKey, string> = {
  employee: 'Funcionário',
  accounts: 'Terminais e contas',
  access: 'Acesso ao sistema',
  summary: 'Resumo',
};
const accountOrder: Record<string, number> = { Terminal: 0, Tab: 1, BankAccount: 2 };

/**
 * **Adicionar funcionário** (committed steps). Each step writes when the person presses its button
 * and shows only what the server confirmed; nothing is undone or replayed by the flow. **Concluir
 * depois** leaves at any step; `?operador={id}` (from Operadores) re-enters for that operator and
 * every status is derived again from reads.
 */
export function AddEmployee() {
  const client = useScopedApiClient();
  const base = useBase();
  const params = useSearchParams();
  const { snapshot } = useSession();
  const actor = snapshot.branch!.role;
  const operators = useGetOperator({ request: { client } });
  const [operatorId, setOperatorId] = useState<string | null>(params.get('operador'));
  const [step, setStep] = useState<StepKey>(operatorId ? 'accounts' : 'employee');
  const operator = operators.data?.data.operators.find((row) => row.id === operatorId) ?? null;
  const assigned = useGetOperatorOperatorIdAccounts(operatorId ?? '', {
    request: { client },
    query: { enabled: operatorId !== null },
  });
  const invitations = usePendingInvitations(operatorId !== null);
  const mine = (invitations.data ?? []).filter((row) => row.operatorId === operatorId);
  const assignedRows = assigned.data?.data.operatorAccounts ?? [];

  const status = (key: StepKey): StepStatus => {
    if (key === step) return 'current';
    if (key === 'employee') return operator ? 'done' : 'not-started';
    if (key === 'accounts')
      return operator === null ? 'not-started' : assignedRows.length > 0 ? 'done' : 'skipped';
    if (key === 'access')
      return operator === null
        ? 'not-started'
        : operator.userId || mine.length > 0
          ? 'done'
          : 'skipped';
    return 'not-started';
  };
  const go = (key: StepKey) => {
    setStep(key);
    requestAnimationFrame(() => document.getElementById(`passo-${key}`)?.focus());
  };
  const next = () => go(order[order.indexOf(step) + 1] ?? 'summary');
  const later = (
    <OperationLink href={`${base}/gestao/operadores` as never} variant="text">
      Concluir depois
    </OperationLink>
  );

  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context="Cada passo é salvo quando você continua; o que já foi feito fica registrado." />
      <div className="grid gap-stack-lg medium:grid-cols-[minmax(12rem,16rem)_1fr]">
        <Stepper
          label="Passos de Adicionar funcionário"
          steps={order.map((key) => ({
            title: titles[key],
            status: status(key),
            action:
              key !== step &&
              (key === 'employee' || operator !== null) &&
              !(key === 'employee' && operator) ? (
                <Button size="small" variant="text" onClick={() => go(key)}>
                  Abrir
                </Button>
              ) : undefined,
          }))}
        />
        <section className="flex min-w-0 flex-col gap-stack-md" aria-labelledby={`passo-${step}`}>
          <h2 id={`passo-${step}`} tabIndex={-1} className="type-section-title outline-none">
            {`Passo ${order.indexOf(step) + 1} de 4 · ${titles[step]}`}
          </h2>
          {step === 'employee' ? (
            <EmployeeStep
              operators={operators.data?.data.operators ?? null}
              chosen={operator}
              onChosen={(id) => {
                setOperatorId(id);
                go('accounts');
              }}
            />
          ) : operator === null &&
            (operators.isPending || operators.isFetching) ? null : operator === null ? (
            <Notice kind="warning" title="Operador não encontrado nesta filial.">
              Volte ao primeiro passo para escolher ou criar o operador.
            </Notice>
          ) : step === 'accounts' ? (
            <AccountsStep operator={operator} onNext={next} />
          ) : step === 'access' ? (
            <AccessStep operator={operator} actor={actor} invitations={mine} onNext={next} />
          ) : (
            <Summary
              operator={operator}
              assigned={assignedRows.length}
              terminals={assignedRows.filter((row) => row.accountType === 'Terminal').length}
              accountsFailed={assigned.isError}
              invitations={mine}
              invitationsFailed={invitations.isError}
              actor={actor}
              onOpen={go}
            />
          )}
          <div>{later}</div>
        </section>
      </div>
    </div>
  );
}

function EmployeeStep({
  operators,
  chosen,
  onChosen,
}: {
  readonly operators: readonly ResponseOperatorJson[] | null;
  readonly chosen: ResponseOperatorJson | null;
  readonly onChosen: (id: string) => void;
}) {
  const command = useAdminCommand();
  const [how, setHow] = useState<'new' | 'existing'>('new');
  const [name, setName] = useState('');
  const [existing, setExisting] = useState('');
  /** After a lost create: more than one new operator has this name, so none is picked. */
  const [ambiguous, setAmbiguous] = useState(false);
  const free = (operators ?? []).filter((row) => !row.userId);
  if (chosen)
    return (
      <div className="flex flex-col gap-stack-md">
        <Notice kind="success" title={`Operador selecionado: ${chosen.name}`} />
        <div>
          <Button variant="primary" onClick={() => onChosen(chosen.id)}>
            Continuar
          </Button>
        </div>
      </div>
    );
  return (
    <form
      noValidate
      className="flex flex-col gap-stack-md"
      onSubmit={(event) => {
        event.preventDefault();
        if (how === 'existing') {
          if (existing) onChosen(existing);
          return;
        }
        const trimmed = name.trim();
        if (!trimmed) return;
        setAmbiguous(false);
        // Operator names are not unique: after a lost answer, only one that did not exist just
        // before the send can be the one created here.
        let known: ReadonlySet<string> = new Set();
        let found: readonly ResponseOperatorJson[] = [];
        void command.run((options) => postOperator({ name: trimmed }, options), {
          before: async (options) => {
            known = new Set((await getOperator(options)).data.operators.map((row) => row.id));
          },
          verify: async (options) => {
            found = (await getOperator(options)).data.operators.filter(
              (row) => !known.has(row.id) && row.name === trimmed && !row.userId,
            );
            return found.length > 0;
          },
          done: (result) => {
            const id = result?.data.id ?? (found.length === 1 ? found[0]!.id : null);
            if (id !== null) onChosen(id);
            else setAmbiguous(true);
          },
        });
      }}
    >
      <RadioGroup
        legend="Funcionário"
        value={how}
        onValueChange={(value) => setHow(value as 'new' | 'existing')}
      >
        <Radio value="new" label="Novo operador" />
        <Radio
          value="existing"
          label="Operador existente sem login"
          disabled={free.length === 0}
          description={free.length === 0 ? 'Todos os operadores já têm login.' : undefined}
        />
      </RadioGroup>
      {how === 'new' ? (
        <FormField label="Nome" required>
          <Input
            autoComplete="off"
            maxLength={255}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setAmbiguous(false);
            }}
            readOnly={command.inFlight}
          />
        </FormField>
      ) : (
        <FormField label="Operador" required>
          <NativeSelect
            value={existing}
            onChange={(event) => setExisting(event.target.value)}
            options={[
              { value: '', label: 'Escolha…' },
              ...free.map((row) => ({ value: row.id, label: row.name })),
            ]}
          />
        </FormField>
      )}
      {command.feedback}
      {ambiguous ? (
        <Notice kind="warning" title="Há mais de um operador novo com este nome.">
          Não foi possível saber qual foi criado agora. Use Concluir depois e confira a lista de
          Operadores antes de continuar.
        </Notice>
      ) : null}
      <div>
        <Button
          type="submit"
          variant="primary"
          loading={command.inFlight}
          loadingLabel="Salvando…"
          disabled={command.blocked || ambiguous || (how === 'new' ? !name.trim() : !existing)}
        >
          Continuar
        </Button>
      </div>
    </form>
  );
}

function AccountsStep({
  operator,
  onNext,
}: {
  readonly operator: ResponseOperatorJson;
  readonly onNext: () => void;
}) {
  const client = useScopedApiClient();
  const accounts = useGetAccount({ request: { client } });
  const assigned = useGetOperatorOperatorIdAccounts(operator.id, { request: { client } });
  const command = useAdminCommand();
  const rows = (accounts.data?.data.accounts ?? [])
    .filter((row: ResponseAccountJson) => row.type !== 'Safe')
    .sort(
      (a, b) =>
        (accountOrder[a.type] ?? 9) - (accountOrder[b.type] ?? 9) || a.name.localeCompare(b.name),
    );
  const held = assigned.data?.data.operatorAccounts ?? [];
  const holds = (id: string) => held.find((row) => row.accountId === id) ?? null;
  const toggle = (account: ResponseAccountJson) => {
    const current = holds(account.id);
    void command.run(
      (options): Promise<unknown> =>
        current
          ? deleteOperatorOperatorIdAccountsAccountId(operator.id, account.id, options)
          : postOperatorOperatorIdAccounts(operator.id, { accountId: account.id }, options),
      {
        verify: async (options) =>
          (await getOperatorOperatorIdAccounts(operator.id, options)).data.operatorAccounts.some(
            (row) => row.accountId === account.id,
          ) !== Boolean(current),
        done: () => undefined,
      },
    );
  };
  const primary = held.find((row) => row.isPrimary)?.accountId ?? '';
  if (accounts.isError || assigned.isError)
    return (
      <Notice
        kind="warning"
        title="Não foi possível ler as contas."
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              void accounts.refetch();
              void assigned.refetch();
            }}
          >
            Tentar novamente
          </Button>
        }
      />
    );
  return (
    <div className="flex flex-col gap-stack-md">
      <p className="type-body">
        Cada marcação atribui ou remove a conta na hora. A conta fiado é uma permissão separada do
        terminal.
      </p>
      <fieldset className="flex flex-col gap-stack-sm">
        <legend className="type-body-strong">Contas de {operator.name}</legend>
        {rows.map((account) => (
          <Checkbox
            key={account.id}
            label={`${account.name} · ${accountTypeLabels[account.type]}`}
            description={holds(account.id) ? 'Atribuída' : undefined}
            checked={holds(account.id) !== null}
            disabled={command.blocked || assigned.isFetching}
            onChange={() => toggle(account)}
          />
        ))}
      </fieldset>
      {held.length > 1 ? (
        <RadioGroup
          legend="Principal"
          value={primary}
          onValueChange={(accountId) =>
            void command.run(
              (options) =>
                putOperatorOperatorIdAccountsAccountIdPrimary(operator.id, accountId, options),
              {
                verify: async (options) =>
                  (
                    await getOperatorOperatorIdAccounts(operator.id, options)
                  ).data.operatorAccounts.some(
                    (row) => row.accountId === accountId && row.isPrimary,
                  ),
                done: () => undefined,
              },
            )
          }
        >
          {held.map((row) => (
            <Radio key={row.accountId} value={row.accountId} label={row.accountName} />
          ))}
        </RadioGroup>
      ) : null}
      {command.feedback}
      <div>
        <Button variant="primary" disabled={command.inFlight} onClick={onNext}>
          Continuar
        </Button>
      </div>
    </div>
  );
}

function AccessStep({
  operator,
  actor,
  invitations,
  onNext,
}: {
  readonly operator: ResponseOperatorJson;
  readonly actor: Parameters<typeof InviteDialog>[0]['actor'];
  readonly invitations: readonly ResponseInvitationJson[];
  readonly onNext: () => void;
}) {
  const [inviting, setInviting] = useState(false);
  const pending = invitations[0] ?? null;
  return (
    <div className="flex flex-col gap-stack-md">
      {operator.userId ? (
        <Notice kind="success" title={`${operator.name} já tem login vinculado.`} />
      ) : pending ? (
        <Notice kind="info" title={`Convite pendente para ${pending.email}`}>
          Válido até <AuditInstant value={pending.expiresAt} />.
        </Notice>
      ) : (
        <p className="type-body">
          Opcional: envie um convite para a pessoa entrar no sistema com o próprio login.
        </p>
      )}
      <div className="flex flex-wrap gap-inline-md">
        {operator.userId || pending ? null : (
          <Button variant="primary" onClick={() => setInviting(true)}>
            Enviar convite
          </Button>
        )}
        <Button variant={operator.userId || pending ? 'primary' : 'secondary'} onClick={onNext}>
          {operator.userId || pending ? 'Continuar' : 'Pular este passo'}
        </Button>
      </div>
      {inviting ? (
        <InviteDialog actor={actor} operatorId={operator.id} onClose={() => setInviting(false)} />
      ) : null}
    </div>
  );
}

function Summary({
  operator,
  assigned,
  terminals,
  accountsFailed,
  invitations,
  invitationsFailed,
  actor,
  onOpen,
}: {
  readonly operator: ResponseOperatorJson;
  readonly assigned: number;
  readonly terminals: number;
  readonly accountsFailed: boolean;
  readonly invitations: readonly ResponseInvitationJson[];
  readonly invitationsFailed: boolean;
  readonly actor: Parameters<typeof InviteDialog>[0]['actor'];
  readonly onOpen: (key: StepKey) => void;
}) {
  const [reissuing, setReissuing] = useState<ResponseInvitationJson | null>(null);
  const failed = invitations.find(
    (row) => row.deliveryStatus === 'Failed' && canReissue(actor, row),
  );
  return (
    <div className="flex flex-col gap-stack-md">
      <ul className="flex flex-col gap-stack-sm">
        <li>Operador: {operator.name}</li>
        <li>
          {accountsFailed ? (
            'Não foi possível verificar as contas.'
          ) : terminals > 0 ? (
            countLabel(assigned, 'conta atribuída', 'contas atribuídas')
          ) : (
            <>
              {assigned > 0
                ? `${countLabel(assigned, 'conta atribuída', 'contas atribuídas')} · `
                : null}
              Sem terminal atribuído ·{' '}
              <Button size="small" variant="text" onClick={() => onOpen('accounts')}>
                Atribuir contas
              </Button>
            </>
          )}
        </li>
        <li>
          {operator.userId
            ? 'Login vinculado'
            : invitationsFailed
              ? 'Não foi possível verificar convites.'
              : invitations.length > 0
                ? invitations.map((row) => (
                    <span key={row.id} className="inline-flex flex-wrap items-center gap-inline-sm">
                      <span>
                        Convite pendente até <AuditInstant value={row.expiresAt} /> ({row.email})
                      </span>
                      <StatusBadge domain="mail-delivery-status" value={row.deliveryStatus} />
                    </span>
                  ))
                : 'Vincular login depois'}
        </li>
      </ul>
      {failed ? (
        <Notice
          kind="warning"
          title="Envio do convite falhou"
          actions={
            <Button variant="secondary" onClick={() => setReissuing(failed)}>
              Reenviar convite
            </Button>
          }
        />
      ) : null}
      {reissuing ? (
        <ReissueConfirm invitation={reissuing} onClose={() => setReissuing(null)} />
      ) : null}
    </div>
  );
}
