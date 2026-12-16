'use client';

import { useState } from 'react';
import {
  deleteClientClientId,
  getClient,
  postClient,
  putClientClientId,
  type ResponseClientJson,
} from '@loto/api';
import { useGetClient, useGetOperatorSelfContext } from '@loto/api/queries';
import { formatCep, formatCpf, formatPhone } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import { ScrollTable, Section, Td, Th, useBase } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField, FormGrid, formMeasure } from '@/components/ui/form-field';
import { IdentifierInput, Input, SearchInput, Textarea } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { ToastProvider, useToast } from '@/components/ui/toast';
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
import {
  clientFields,
  clientInput,
  clientPayload,
  countLabel,
  searchClients,
  type ClientInput,
} from './contracts';

const heading = 'clientes-heading';
type Open =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit' | 'deactivate'; readonly row: ResponseClientJson };

export function Clients() {
  const client = useScopedApiClient();
  const base = useBase();
  const { snapshot } = useSession();
  const request = { client };
  const manages = snapshot.branch?.role === 'Manager' || snapshot.branch?.role === 'Admin';
  const clients = useGetClient({ request });
  const self = useGetOperatorSelfContext({ query: { enabled: !manages }, request });
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  const all = clients.data?.data.clients ?? [];
  const rows = searchClients(all, query);
  const found = countLabel(rows.length, 'cliente encontrado', 'clientes encontrados');
  // The statement's own gate: Manager/Admin, or a Member holding an active conta fiado.
  const statement =
    manages ||
    Boolean(self.data?.data.availableAccounts.some((account) => account.accountType === 'Tab'));
  const create = (
    <Button
      id="adicionar-cliente"
      variant="primary"
      disabled={!clients.data}
      onClick={() => setOpen({ kind: 'create' })}
    >
      Adicionar cliente
    </Button>
  );
  return (
    <>
      <ScreenHeader
        context={
          clients.data
            ? countLabel(all.length, 'cliente ativo', 'clientes ativos')
            : 'Clientes do fiado'
        }
        actions={clients.data && all.length > 0 ? create : null}
      />
      {!manages && self.data && !statement ? (
        <Notice kind="info" title="O extrato do cliente não está disponível para você.">
          Ele exige uma conta fiado atribuída ao seu operador. Peça à gerência para atribuí-la em
          Contas dos operadores.
        </Notice>
      ) : null}
      <ListRegion
        reads={[clients]}
        loading="Carregando clientes"
        failure="Não foi possível ler os clientes."
      >
        {() =>
          all.length === 0 ? (
            <NoRecords
              statement="Nenhum cliente cadastrado."
              explanation="Cadastre quem compra no fiado. Nome e telefone bastam para começar."
              action={create}
            />
          ) : (
            <Section id="clientes" title="Clientes da filial">
              <div className={formMeasure}>
                <FormField label="Buscar por nome">
                  <SearchInput
                    value={query}
                    onValueChange={setQuery}
                    resultsAnnouncement={query ? found : undefined}
                    autoComplete="off"
                  />
                </FormField>
              </div>
              {query ? <p className="type-helper text-text-secondary">{found}</p> : null}
              {rows.length === 0 ? (
                <EmptyState
                  kind="no-matches"
                  statement={`Nenhum cliente com “${query.trim()}” no nome.`}
                  secondaryAction={
                    <Button variant="secondary" onClick={() => setQuery('')}>
                      Limpar busca
                    </Button>
                  }
                />
              ) : (
                <ScrollTable caption="Clientes da filial">
                  <thead>
                    <tr>
                      <Th>Nome</Th>
                      <Th>Telefone</Th>
                      <Th>CPF</Th>
                      <Th action>Ações</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        <Td>
                          <span className="type-body-strong">{row.name}</span>
                        </Td>
                        <Td>{formatPhone(row.phone)}</Td>
                        <Td>{row.cpf ? formatCpf(row.cpf) : '—'}</Td>
                        <Td action>
                          <RowActions>
                            {statement ? (
                              <OperationLink
                                id={`extrato-${row.id}`}
                                size="small"
                                variant="secondary"
                                aria-label={`Ver extrato: ${row.name}`}
                                href={`${base}/clientes/${row.id}/extrato` as never}
                              >
                                Ver extrato
                              </OperationLink>
                            ) : null}
                            <RowAction
                              label="Editar"
                              subject={row.name}
                              onClick={() => setOpen({ kind: 'edit', row })}
                            />
                            {manages ? (
                              <RowAction
                                danger
                                label="Desativar"
                                subject={row.name}
                                onClick={() => setOpen({ kind: 'deactivate', row })}
                              />
                            ) : null}
                          </RowActions>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </ScrollTable>
              )}
            </Section>
          )
        }
      </ListRegion>
      {open?.kind === 'create' || open?.kind === 'edit' ? (
        <ClientEditor
          client={open.kind === 'edit' ? open.row : null}
          clients={all}
          onClose={() => {
            setOpen(null);
            focusHeading(heading);
          }}
        />
      ) : null}
      {open?.kind === 'deactivate' ? (
        <ConfirmAction
          title={`Desativar ${open.row.name}?`}
          consequence="O cliente sai da lista e não pode ser escolhido em novas vendas no fiado. As transações já registradas continuam no histórico."
          confirmLabel="Desativar cliente"
          send={(options) => deleteClientClientId(open.row.id, options)}
          verify={async (options) =>
            !(await getClient(options)).data.clients.some((row) => row.id === open.row.id)
          }
          success="Cliente desativado."
          headingId={heading}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

const normalized = (input: ClientInput) =>
  JSON.stringify(
    clientFields.map((key) => {
      const value = (input[key] ?? '').trim();
      return ['cpf', 'cep', 'phone', 'phoneSecondary'].includes(key)
        ? value.replace(/\D/g, '') || value
        : value;
    }),
  );

/**
 * One client's record. It is also the dialog Nova transação opens: `onSaved` then receives the
 * record the server confirmed (or showed on a later reading).
 */
export function ClientEditor({
  client,
  clients,
  onSaved,
  onClose,
}: {
  readonly client: ResponseClientJson | null;
  readonly clients: readonly ResponseClientJson[];
  readonly onSaved?: (row: ResponseClientJson) => void;
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const initial = clientInput(client);
  const [input, setInput] = useState<ClientInput>(() => ({
    ...initial,
    phone: initial.phone && formatPhone(initial.phone),
    phoneSecondary: initial.phoneSecondary && formatPhone(initial.phoneSecondary),
    cpf: initial.cpf && formatCpf(initial.cpf),
    cep: initial.cep && formatCep(initial.cep),
  }));
  const set = (key: keyof ClientInput) => (value: string) =>
    setInput((current) => ({ ...current, [key]: value }));
  const known = new Set(clients.map((row) => row.id));
  const save = () => {
    const payload = clientPayload(input);
    let shown: ResponseClientJson | undefined;
    void command.run<{ data: ResponseClientJson }>(
      (options) =>
        client ? putClientClientId(client.id, payload, options) : postClient(payload, options),
      {
        verify: async (options) => {
          shown = (await getClient(options)).data.clients.find(
            (item) =>
              (client ? item.id === client.id : !known.has(item.id)) &&
              normalized(clientInput(item)) === normalized(input),
          );
          return shown !== undefined;
        },
        done: (result) => {
          toast.showSuccess(client ? 'Cliente salvo.' : 'Cliente cadastrado.');
          const row = result?.data ?? shown;
          if (row) onSaved?.(row);
          onClose();
        },
      },
    );
  };
  return (
    <EditorDialog
      title={client ? `Editar ${client.name}` : 'Adicionar cliente'}
      command={command}
      dirty={normalized(input) !== normalized(initial)}
      onSave={save}
      onClose={onClose}
    >
      <FormField label="Nome" required>
        <Input
          value={input.name}
          autoComplete="off"
          onChange={(event) => set('name')(event.target.value)}
        />
      </FormField>
      <FormGrid>
        <FormField label="Telefone" required>
          <IdentifierInput kind="phone" value={input.phone} onValueChange={set('phone')} />
        </FormField>
        <FormField label="CPF" optional>
          <IdentifierInput kind="cpf" value={input.cpf} onValueChange={set('cpf')} />
        </FormField>
        <FormField label="CEP" optional>
          <IdentifierInput kind="cep" value={input.cep} onValueChange={set('cep')} />
        </FormField>
        <FormField label="Telefone 2" optional>
          <IdentifierInput
            kind="phone"
            value={input.phoneSecondary}
            onValueChange={set('phoneSecondary')}
          />
        </FormField>
      </FormGrid>
      <FormField label="Endereço" optional>
        <Input
          value={input.address}
          autoComplete="off"
          onChange={(event) => set('address')(event.target.value)}
        />
      </FormField>
      <FormField label="E-mail" optional>
        <Input
          type="email"
          value={input.email}
          autoComplete="off"
          onChange={(event) => set('email')(event.target.value)}
        />
      </FormField>
      <FormField label="Observações" optional>
        <Textarea value={input.notes} onChange={(event) => set('notes')(event.target.value)} />
      </FormField>
    </EditorDialog>
  );
}

/**
 * Nova transação's way to register the client mid-sale: the form behind keeps its values and the
 * new client comes back selected.
 */
export function NewClientForTransaction({
  clients,
  disabled,
  onCreated,
}: {
  readonly clients: readonly ResponseClientJson[];
  readonly disabled: boolean;
  readonly onCreated: (row: ResponseClientJson) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <ToastProvider>
      <div>
        <Button variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>
          Cadastrar cliente
        </Button>
      </div>
      {open ? (
        <ClientEditor
          client={null}
          clients={clients}
          onSaved={onCreated}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </ToastProvider>
  );
}
