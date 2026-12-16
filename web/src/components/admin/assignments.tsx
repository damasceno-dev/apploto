'use client';

import { useState } from 'react';
import {
  deleteOperatorOperatorIdAccountsAccountId,
  getOperatorOperatorIdAccounts,
  postOperatorOperatorIdAccounts,
  putOperatorOperatorIdAccountsAccountIdPrimary,
  type ResponseAccountJson,
  type ResponseOperatorAccountJson,
  type ResponseOperatorJson,
} from '@loto/api';
import { useGetAccount, useGetOperator, useGetOperatorOperatorIdAccounts } from '@loto/api/queries';
import { accountTypeLabels } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import {
  ScrollTable,
  Section,
  Td,
  Th,
  useAddressState,
  useBase,
} from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { FeedbackBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormField, formMeasure } from '@/components/ui/form-field';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import {
  ConfirmAction,
  EditorDialog,
  focusHeading,
  ListRegion,
  NoRecords,
  RowAction,
  RowActions,
  useAdminCommand,
} from './admin-kit';
import { accountDetail, accountTitle, assignableAccounts, countLabel } from './contracts';

const heading = 'contas-atribuidas-heading';
export const fiadoGrantText =
  'A conta fiado é uma autorização separada; ela não vem junto com o terminal.';

export function Assignments() {
  const client = useScopedApiClient();
  const base = useBase();
  const request = { client };
  const [address, setAddress] = useAddressState({ operador: '' });
  const operators = useGetOperator({ request });
  const accounts = useGetAccount({ request });
  const rows = operators.data?.data.operators ?? [];
  const operator = rows.find((row) => row.id === address.operador) ?? null;
  return (
    <ListRegion
      reads={[operators, accounts]}
      loading="Carregando operadores e contas"
      failure="Não foi possível ler os operadores e as contas."
    >
      {() =>
        rows.length === 0 ? (
          <NoRecords
            statement="Nenhum operador cadastrado."
            explanation="As contas são atribuídas a um operador. Cadastre o primeiro em Operadores."
            action={
              <OperationLink href={`${base}/gestao/operadores` as never} variant="primary">
                Ir para Operadores
              </OperationLink>
            }
          />
        ) : (
          <>
            <div className={formMeasure}>
              <FormField label="Operador">
                <NativeSelect
                  value={operator?.id ?? ''}
                  onChange={(event) => setAddress({ operador: event.target.value })}
                  options={[
                    { value: '', label: 'Escolha…' },
                    ...rows.map((row) => ({ value: row.id, label: row.name })),
                  ]}
                />
              </FormField>
            </div>
            {operator ? (
              <AssignedAccounts
                key={operator.id}
                operator={operator}
                accounts={accounts.data!.data.accounts}
              />
            ) : (
              <>
                <ScreenHeader context="Escolha um operador" />
                {address.operador ? (
                  <Notice kind="warning" title="Este operador não está mais ativo nesta filial.">
                    Escolha outro operador na lista.
                  </Notice>
                ) : (
                  <p className="type-body text-text-secondary">
                    Escolha um operador para ver e mudar as contas que ele pode usar.
                  </p>
                )}
              </>
            )}
          </>
        )
      }
    </ListRegion>
  );
}

type Open =
  | { readonly kind: 'add' }
  | { readonly kind: 'primary' | 'remove'; readonly row: ResponseOperatorAccountJson };

function AssignedAccounts({
  operator,
  accounts,
}: {
  readonly operator: ResponseOperatorJson;
  readonly accounts: readonly ResponseAccountJson[];
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const assigned = useGetOperatorOperatorIdAccounts(operator.id, { request: { client } });
  const [open, setOpen] = useState<Open | null>(null);
  const rows = assigned.data?.data.operatorAccounts ?? [];
  const available = assigned.data ? assignableAccounts(accounts, rows) : [];
  // Compared with the whole directory: the other account of a pair may not be assigned here.
  const title = (row: ResponseOperatorAccountJson) =>
    accountTitle({ name: row.accountName, type: row.accountType }, accounts);
  const read = async (options: Parameters<typeof getOperatorOperatorIdAccounts>[1]) =>
    (await getOperatorOperatorIdAccounts(operator.id, options)).data.operatorAccounts;
  const add = (
    <Button
      id="adicionar-conta"
      variant="primary"
      disabled={!assigned.data || available.length === 0}
      disabledReason={
        assigned.data && available.length === 0
          ? 'Não há outra conta ativa para atribuir.'
          : undefined
      }
      onClick={() => setOpen({ kind: 'add' })}
    >
      Adicionar conta
    </Button>
  );
  return (
    <>
      <ScreenHeader
        context={
          assigned.data
            ? `${operator.name} · ${countLabel(rows.length, 'conta atribuída', 'contas atribuídas')}`
            : operator.name
        }
        actions={assigned.data && rows.length > 0 ? add : null}
      />
      <ListRegion
        reads={[assigned]}
        loading={`Carregando contas de ${operator.name}`}
        failure="Não foi possível ler as contas deste operador."
      >
        {() => (
          <Section id="contas-atribuidas" title={`Contas de ${operator.name}`}>
            {rows.length === 0 ? (
              <NoRecords
                statement="Este operador ainda não tem contas."
                explanation="Sem um terminal atribuído, ele não consegue registrar transações."
                action={add}
              />
            ) : (
              <>
                <p className="type-helper text-text-secondary">{fiadoGrantText}</p>
                <ScrollTable caption={`Contas de ${operator.name}`}>
                  <thead>
                    <tr>
                      <Th>Conta</Th>
                      <Th>Tipo</Th>
                      <Th>Instituição / Número</Th>
                      <Th action>Ações</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.accountId}>
                        <Td>
                          <span className="inline-flex flex-wrap items-center gap-inline-sm type-body-strong">
                            {row.accountName}
                            {row.isPrimary ? (
                              <FeedbackBadge kind="info">Principal</FeedbackBadge>
                            ) : null}
                          </span>
                        </Td>
                        <Td>{accountTypeLabels[row.accountType]}</Td>
                        <Td>{accountDetail(row.accountInstitution, row.accountNumber)}</Td>
                        <Td action>
                          <RowActions>
                            {row.isPrimary ? null : (
                              <RowAction
                                label="Definir como principal"
                                subject={title(row)}
                                onClick={() => setOpen({ kind: 'primary', row })}
                              />
                            )}
                            <RowAction
                              danger
                              label="Remover"
                              subject={title(row)}
                              onClick={() => setOpen({ kind: 'remove', row })}
                            />
                          </RowActions>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </ScrollTable>
              </>
            )}
            <div className="flex flex-wrap gap-inline-md">
              <OperationLink
                id="abrir-contas"
                href={`${base}/gestao/contas` as never}
                variant="text"
              >
                Cadastro de contas
              </OperationLink>
            </div>
          </Section>
        )}
      </ListRegion>
      {open?.kind === 'add' ? (
        <AddAccount
          operator={operator}
          available={available}
          accounts={accounts}
          assigned={rows}
          onClose={() => {
            setOpen(null);
            focusHeading(heading);
          }}
        />
      ) : null}
      {open?.kind === 'primary' ? (
        <ConfirmAction
          destructive={false}
          title={`Definir ${title(open.row)} como principal?`}
          consequence={`Cada operador tem uma conta principal. Se ${operator.name} já tiver outra, ela deixa de ser a principal e continua atribuída.`}
          confirmLabel="Definir como principal"
          send={(options) =>
            putOperatorOperatorIdAccountsAccountIdPrimary(operator.id, open.row.accountId, options)
          }
          verify={async (options) =>
            (await read(options)).some(
              (row) => row.accountId === open.row.accountId && row.isPrimary,
            )
          }
          success="Conta principal definida."
          headingId={heading}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'remove' ? (
        <ConfirmAction
          title={`Remover ${title(open.row)} de ${operator.name}?`}
          consequence="O operador deixa de acessar esta conta. A conta, as transações e os fechamentos já registrados continuam como estão."
          confirmLabel="Remover conta"
          send={(options) =>
            deleteOperatorOperatorIdAccountsAccountId(operator.id, open.row.accountId, options)
          }
          verify={async (options) =>
            !(await read(options)).some((row) => row.accountId === open.row.accountId)
          }
          success="Conta removida do operador."
          headingId={heading}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function AddAccount({
  operator,
  available,
  accounts,
  assigned,
  onClose,
}: {
  readonly operator: ResponseOperatorJson;
  readonly available: readonly ResponseAccountJson[];
  readonly accounts: readonly ResponseAccountJson[];
  readonly assigned: readonly ResponseOperatorAccountJson[];
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [accountId, setAccountId] = useState('');
  const account = available.find((row) => row.id === accountId);
  const pairedId = account?.type === 'Terminal' ? account.tabAccountId : null;
  const pairedTab = accounts.find((row) => row.id === pairedId);
  const missingTab =
    pairedTab && !assigned.some((row) => row.accountId === pairedTab.id) ? pairedTab : null;
  return (
    <EditorDialog
      title={`Adicionar conta a ${operator.name}`}
      description={fiadoGrantText}
      command={command}
      dirty={accountId !== ''}
      saveLabel="Adicionar conta"
      saveDisabledReason={accountId === '' ? 'Escolha a conta.' : undefined}
      onSave={() =>
        void command.run(
          (options) => postOperatorOperatorIdAccounts(operator.id, { accountId }, options),
          {
            verify: async (options) =>
              (
                await getOperatorOperatorIdAccounts(operator.id, options)
              ).data.operatorAccounts.some((row) => row.accountId === accountId),
            done: () => {
              toast.showSuccess('Conta adicionada ao operador.');
              onClose();
            },
          },
        )
      }
      onClose={onClose}
    >
      <FormField label="Conta" required>
        <NativeSelect
          value={accountId}
          onChange={(event) => setAccountId(event.target.value)}
          options={[
            { value: '', label: 'Escolha…' },
            ...available.map((row) => ({
              value: row.id,
              label: `${row.name} · ${accountTypeLabels[row.type]}`,
            })),
          ]}
        />
      </FormField>
      {missingTab ? (
        <Notice kind="info" title="Este terminal tem uma conta fiado pareada.">
          Para vender no fiado ou receber fiado, {operator.name} também precisa de{' '}
          {accountTitle(missingTab, accounts)}. Adicione essa conta separadamente.
        </Notice>
      ) : null}
      {account?.type === 'Safe' ? (
        <Notice kind="info" title="Cofre">
          O operador poderá depositar dinheiro neste cofre. O cofre não tem turno nem contagem.
        </Notice>
      ) : null}
    </EditorDialog>
  );
}
