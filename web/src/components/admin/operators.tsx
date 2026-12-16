'use client';

import { useState } from 'react';
import {
  deleteOperatorOperatorId,
  getOperator,
  postOperator,
  putOperatorOperatorId,
  type ResponseBranchUserJson,
  type ResponseOperatorJson,
} from '@loto/api';
import {
  useGetBranchUsers,
  useGetOperator,
  useGetOperatorLinkRequest,
  useGetOperatorSelfContext,
} from '@loto/api/queries';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import { ScrollTable, Section, Td, Th, useBase } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { FeedbackBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import {
  ConfirmAction,
  EditorDialog,
  EmailText,
  focusHeading,
  ListRegion,
  NoRecords,
  RowAction,
  RowActions,
  useAdminCommand,
} from './admin-kit';
import { countLabel, linkableMembers, operatorLogin } from './contracts';

const heading = 'operadores-heading';
type Open =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit' | 'deactivate'; readonly operator: ResponseOperatorJson };

export function Operators({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const request = { client };
  const operators = useGetOperator({ request });
  const members = useGetBranchUsers({ request });
  const self = useGetOperatorSelfContext({ request });
  const requests = useGetOperatorLinkRequest(
    { Status: 'Pending', Page: 1, PageSize: 1 },
    { request },
  );
  const [open, setOpen] = useState<Open | null>(null);
  const rows = operators.data?.data.operators ?? [];
  const people = members.data?.data.branchUsers ?? [];
  const ready = operators.data !== undefined && members.data !== undefined;
  const pending = requests.data?.data.totalCount ?? 0;
  const create = (
    <Button
      id="novo-operador"
      variant="primary"
      disabled={!ready}
      onClick={() => setOpen({ kind: 'create' })}
    >
      Novo operador
    </Button>
  );
  return (
    <>
      <ScreenHeader
        context={
          ready
            ? countLabel(rows.length, 'operador ativo', 'operadores ativos')
            : 'Operadores ativos da filial'
        }
        actions={
          <>
            {ready && rows.length > 0 ? create : null}
            <OperationLink
              id="adicionar-funcionario"
              href={`${base}/gestao/funcionarios/novo` as never}
              variant="secondary"
            >
              Adicionar funcionário
            </OperationLink>
          </>
        }
      />
      {pending > 0 ? (
        <Notice
          kind="info"
          title={countLabel(
            pending,
            'solicitação de vínculo pendente',
            'solicitações de vínculo pendentes',
          )}
          actions={
            <OperationLink href={`${base}/gestao/fila` as never} variant="secondary">
              Ver na fila de trabalho
            </OperationLink>
          }
        >
          A resolução guiada estará disponível em uma próxima etapa. Vincular o login aqui não
          encerra a solicitação.
        </Notice>
      ) : null}
      <ListRegion
        reads={[operators, members]}
        loading="Carregando operadores"
        failure="Não foi possível ler os operadores."
      >
        {() => (
          <Section id="operadores" title="Operadores da filial">
            {rows.length === 0 ? (
              <NoRecords
                statement="Nenhum operador cadastrado."
                explanation="Cada pessoa que trabalha no caixa precisa de um operador, com ou sem login."
                action={create}
              />
            ) : (
              <ScrollTable caption="Operadores da filial">
                <thead>
                  <tr>
                    <Th>Nome</Th>
                    <Th>Login</Th>
                    <Th action>Ações</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((operator) => (
                    <tr key={operator.id}>
                      <Td>
                        <span className="inline-flex flex-wrap items-center gap-inline-sm type-body-strong">
                          {operator.name}
                          {self.data?.data.operatorId === operator.id ? (
                            <FeedbackBadge kind="info">você</FeedbackBadge>
                          ) : null}
                        </span>
                      </Td>
                      <Td>
                        <Login operator={operator} members={people} />
                      </Td>
                      <Td action>
                        <RowActions>
                          <RowAction
                            label="Editar"
                            subject={operator.name}
                            onClick={() => setOpen({ kind: 'edit', operator })}
                          />
                          <OperationLink
                            id={`contas-${operator.id}`}
                            size="small"
                            variant="secondary"
                            aria-label={`Contas: ${operator.name}`}
                            href={
                              `${base}/gestao/contas-dos-operadores?operador=${operator.id}` as never
                            }
                          >
                            Contas
                          </OperationLink>
                          <OperationLink
                            id={`transacoes-${operator.id}`}
                            size="small"
                            variant="secondary"
                            aria-label={`Transações: ${operator.name}`}
                            href={
                              `${base}/gestao/operadores/${operator.id}/transacoes?de=${today.slice(0, 8)}01&ate=${today}` as never
                            }
                          >
                            Transações
                          </OperationLink>
                          <OperationLink
                            id={`desligar-${operator.id}`}
                            size="small"
                            variant="secondary"
                            aria-label={`Desligar: ${operator.name}`}
                            href={`${base}/gestao/funcionarios/${operator.id}/desligar` as never}
                          >
                            Desligar
                          </OperationLink>
                          <RowAction
                            danger
                            label="Desativar"
                            subject={operator.name}
                            onClick={() => setOpen({ kind: 'deactivate', operator })}
                          />
                        </RowActions>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            )}
          </Section>
        )}
      </ListRegion>
      {open?.kind === 'create' || open?.kind === 'edit' ? (
        <OperatorEditor
          operator={open.kind === 'edit' ? open.operator : null}
          operators={rows}
          members={people}
          onClose={() => {
            setOpen(null);
            focusHeading(heading);
          }}
        />
      ) : null}
      {open?.kind === 'deactivate' ? (
        <ConfirmAction
          title={`Desativar ${open.operator.name}?`}
          consequence="O operador sai da lista de operadores ativos e as contas atribuídas a ele são removidas. Transações, fechamentos e registros de ponto continuam com o nome. O login e o acesso da pessoa à filial não mudam."
          confirmLabel="Desativar operador"
          send={(options) => deleteOperatorOperatorId(open.operator.id, options)}
          verify={async (options) =>
            !(await getOperator(options)).data.operators.some((row) => row.id === open.operator.id)
          }
          success="Operador desativado."
          headingId={heading}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function Login({
  operator,
  members,
}: {
  readonly operator: ResponseOperatorJson;
  readonly members: readonly ResponseBranchUserJson[];
}) {
  const login = operatorLogin(operator, members);
  if (login.kind === 'none') return <span className="text-text-secondary">Sem login</span>;
  if (login.kind === 'unresolved') return <>Login vinculado (pessoa fora da lista de membros)</>;
  return (
    <span className="flex min-w-0 flex-col">
      <span>{login.member.name}</span>
      <EmailText value={login.member.email} className="type-helper text-text-secondary" />
    </span>
  );
}

function OperatorEditor({
  operator,
  operators,
  members,
  onClose,
}: {
  readonly operator: ResponseOperatorJson | null;
  readonly operators: readonly ResponseOperatorJson[];
  readonly members: readonly ResponseBranchUserJson[];
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [name, setName] = useState(operator?.name ?? '');
  const [userId, setUserId] = useState(operator?.userId ?? '');
  const choices = linkableMembers(members, operators, operator?.id ?? null);
  const held = operator?.userId ?? '';
  const known = new Set(operators.map((row) => row.id));
  const save = () => {
    const payload = { name, userId: userId || null };
    const matches = (row: ResponseOperatorJson) =>
      row.name === name.trim() && (row.userId ?? null) === payload.userId;
    void command.run<unknown>(
      (options) =>
        operator
          ? putOperatorOperatorId(operator.id, payload, options)
          : postOperator(payload, options),
      {
        verify: async (options) =>
          (await getOperator(options)).data.operators.some(
            (row) => (operator ? row.id === operator.id : !known.has(row.id)) && matches(row),
          ),
        done: () => {
          toast.showSuccess(operator ? 'Operador salvo.' : 'Operador criado.');
          onClose();
        },
      },
    );
  };
  return (
    <EditorDialog
      title={operator ? `Editar ${operator.name}` : 'Novo operador'}
      description={
        operator
          ? undefined
          : 'O operador é a pessoa no caixa. O login é opcional e pode ser vinculado depois.'
      }
      command={command}
      dirty={name !== (operator?.name ?? '') || userId !== held}
      onSave={save}
      onClose={onClose}
    >
      <FormField label="Nome" required>
        <Input value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      </FormField>
      <FormField
        label="Login"
        optional
        helper="Só aparecem membros ativos da filial que ainda não estão vinculados a outro operador."
      >
        <NativeSelect
          value={userId}
          onChange={(event) => setUserId(event.target.value)}
          options={[
            { value: '', label: 'Sem login' },
            ...(held && !choices.some((row) => row.userId === held)
              ? [{ value: held, label: 'Login atual (fora da lista de membros)' }]
              : []),
            ...choices.map((row) => ({ value: row.userId, label: `${row.name} · ${row.email}` })),
          ]}
        />
      </FormField>
      {held && userId === '' ? (
        <Notice kind="info" title="O login será removido deste operador.">
          Isso desfaz somente o vínculo. O funcionário, o histórico, as contas atribuídas e o acesso
          da pessoa à filial continuam como estão.
        </Notice>
      ) : null}
    </EditorDialog>
  );
}
