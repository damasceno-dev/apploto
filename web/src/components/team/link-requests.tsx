'use client';

import { useState } from 'react';
import {
  getOperator,
  getOperatorLinkRequest,
  getOperatorLinkRequestSelf,
  postOperator,
  postOperatorLinkRequest,
  postOperatorLinkRequestIdResolve,
  putOperatorOperatorId,
  type ApiRequestOptions,
  type ResponseOperatorLinkRequestJson,
} from '@loto/api';
import {
  useGetOperator,
  useGetOperatorLinkRequest,
  useGetOperatorLinkRequestSelf,
} from '@loto/api/queries';
import { AuditInstant } from '@/client/format/audit-instant';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { ConfirmCommand, EditorDialog, useAdminCommand } from '@/components/admin/admin-kit';
import { OperationLink } from '@/components/operations/operational-navigation';
import { Section, useBase } from '@/components/reports/report-kit';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/choice';
import { FormField } from '@/components/ui/form-field';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';

/**
 * Hoje, Member without an operator: **Pedir vínculo** (`POST /operator-link-request`, idempotent on
 * the server: it answers the pending request when one exists). Sent once; an unknown result is
 * settled by reading the person's own request.
 */
export function OwnLinkRequest() {
  const client = useScopedApiClient();
  const own = useGetOperatorLinkRequestSelf({ request: { client } });
  const command = useAdminCommand();
  const request = own.data?.data.request ?? null;
  if (own.isPending) return null;
  if (own.isError)
    return (
      <Notice
        kind="warning"
        title="Não foi possível ler sua solicitação de vínculo."
        actions={
          <Button variant="secondary" onClick={() => void own.refetch()}>
            Tentar novamente
          </Button>
        }
      />
    );
  if (request?.status === 'Pending')
    return (
      <Notice kind="info" title="Solicitação de vínculo enviada.">
        Pedida em <AuditInstant value={request.createdAt} />. A gerência da filial vai vincular seu
        login a um operador; esta tela se atualiza quando isso acontecer.
      </Notice>
    );
  return (
    <div className="flex flex-col gap-stack-sm">
      <Notice kind="info" title="Seu login ainda não está vinculado a um operador desta filial.">
        Peça o vínculo à gerência da filial. Sem um operador, não é possível registrar o turno.
      </Notice>
      {command.feedback}
      <div>
        <Button
          variant="primary"
          loading={command.inFlight}
          loadingLabel="Enviando…"
          disabled={command.blocked}
          onClick={() =>
            void command.run((options) => postOperatorLinkRequest(options), {
              verify: async (options) =>
                (await getOperatorLinkRequestSelf(options)).data.request?.status === 'Pending',
              done: () => undefined,
            })
          }
        >
          Pedir vínculo
        </Button>
      </div>
    </div>
  );
}

/** Every pending request, whatever their number: one missing from a first page is still open. */
async function isRequestPending(id: string, options: ApiRequestOptions): Promise<boolean> {
  const pageSize = 50;
  for (let page = 1; ; page++) {
    const read = (
      await getOperatorLinkRequest({ Status: 'Pending', Page: page, PageSize: pageSize }, options)
    ).data;
    if (read.items.some((row) => row.id === id)) return true;
    if (read.items.length === 0 || page * pageSize >= read.totalCount) return false;
  }
}

/** Operadores: the pending link requests with **Resolver** (the Fila de trabalho has the same). */
export function LinkRequestsPanel() {
  const client = useScopedApiClient();
  const requests = useGetOperatorLinkRequest(
    { Status: 'Pending', Page: 1, PageSize: 50 },
    { request: { client } },
  );
  const items = requests.data?.data.items ?? [];
  const [open, setOpen] = useState<ResponseOperatorLinkRequestJson | null>(null);
  if (requests.isError)
    return (
      <Notice
        kind="warning"
        title="Não foi possível ler as solicitações de vínculo."
        actions={
          <Button variant="secondary" onClick={() => void requests.refetch()}>
            Tentar novamente
          </Button>
        }
      />
    );
  if (items.length === 0) return null;
  return (
    <Section id="solicitacoes-vinculo" title={`Solicitações de vínculo · ${items.length}`}>
      <ul className="flex flex-col gap-stack-sm">
        {items.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center justify-between gap-inline-md border-b border-border-subtle pb-stack-sm"
          >
            <span>
              <span className="type-body-strong">{row.userName}</span>
              <span className="type-helper text-text-secondary">
                {' '}
                · pedida em <AuditInstant value={row.createdAt} />
              </span>
            </span>
            <Button
              size="small"
              variant="secondary"
              aria-label={`Resolver: ${row.userName}`}
              onClick={() => setOpen(row)}
            >
              Resolver
            </Button>
          </li>
        ))}
      </ul>
      {open ? <ResolveDialog request={open} onClose={() => setOpen(null)} /> : null}
    </Section>
  );
}

/**
 * Resolving is two explicit commands: first the login gets an operator (a new one, or an existing
 * one without login), then **Concluir solicitação**. The server refuses to conclude while no
 * operator is linked; each step is sent once and settled by reading.
 */
export function ResolveDialog({
  request,
  onClose,
}: {
  readonly request: ResponseOperatorLinkRequestJson;
  readonly onClose: () => void;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const operators = useGetOperator({ request: { client } });
  const link = useAdminCommand();
  const resolve = useAdminCommand();
  const all = operators.data?.data.operators ?? [];
  const linked = all.find((row) => row.userId === request.userId) ?? null;
  const free = all.filter((row) => !row.userId);
  const [how, setHow] = useState<'create' | 'existing'>('create');
  const [chosen, setChosen] = useState('');
  const target = free.find((row) => row.id === chosen) ?? null;

  if (linked !== null)
    return (
      <ConfirmCommand
        title={`Concluir solicitação de ${request.userName}`}
        consequence={`O login já está vinculado ao operador ${linked.name}. Concluir avisa a pessoa e encerra a solicitação.`}
        confirmLabel="Concluir solicitação"
        command={resolve}
        onClose={onClose}
        onConfirm={() =>
          void resolve.run((options) => postOperatorLinkRequestIdResolve(request.id, options), {
            verify: async (options) => !(await isRequestPending(request.id, options)),
            done: () => onClose(),
          })
        }
      >
        {request.hasUsableAccount ? null : (
          <Notice kind="info" title="Este operador ainda não tem conta atribuída.">
            Depois de concluir, atribua um terminal em{' '}
            <OperationLink href={`${base}/gestao/contas-dos-operadores` as never} variant="text">
              Contas dos operadores
            </OperationLink>
            .
          </Notice>
        )}
      </ConfirmCommand>
    );

  return (
    <EditorDialog
      title={`Vincular ${request.userName} a um operador`}
      description="Escolha se a pessoa ganha um operador novo ou assume um operador sem login."
      command={link}
      dirty={how === 'existing' && chosen !== ''}
      saveLabel={how === 'create' ? 'Criar operador' : 'Vincular login'}
      saveDisabledReason={how === 'existing' && target === null ? 'Escolha o operador.' : undefined}
      onClose={onClose}
      onSave={() =>
        void link.run(
          async (options): Promise<unknown> =>
            how === 'create' || target === null
              ? postOperator({ name: request.userName, userId: request.userId }, options)
              : putOperatorOperatorId(
                  target.id,
                  { name: target.name, userId: request.userId },
                  options,
                ),
          {
            verify: async (options) =>
              (await getOperator(options)).data.operators.some(
                (row) => row.userId === request.userId,
              ),
            done: () => undefined,
          },
        )
      }
    >
      <RadioGroup
        legend="Operador"
        value={how}
        onValueChange={(value) => setHow(value as 'create' | 'existing')}
      >
        <Radio value="create" label={`Criar o operador ${request.userName}`} />
        <Radio
          value="existing"
          label="Usar um operador sem login"
          disabled={free.length === 0}
          description={free.length === 0 ? 'Não há operador sem login nesta filial.' : undefined}
        />
      </RadioGroup>
      {how === 'existing' ? (
        <FormField label="Operador sem login" required>
          <NativeSelect
            value={chosen}
            onChange={(event) => setChosen(event.target.value)}
            options={[
              { value: '', label: 'Escolha…' },
              ...free.map((row) => ({ value: row.id, label: row.name })),
            ]}
          />
        </FormField>
      ) : null}
    </EditorDialog>
  );
}
