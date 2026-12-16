'use client';

import { useState } from 'react';
import {
  deleteAccountAccountId,
  deleteAccountTerminalTerminalAccountIdTab,
  getAccount,
  postAccountBank,
  postAccountPairTab,
  postAccountSafe,
  postAccountTab,
  postAccountTerminal,
  putAccountAccountId,
  putTerminalCashboxAccountId,
  type ApiRequestOptions,
  type ResponseAccountJson,
  type ResponseTerminalJson,
} from '@loto/api';
import { useGetAccount, useGetTerminal } from '@loto/api/queries';
import { accountTypeLabels } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import { ScrollTable, Section, Td, Th, useBase } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Button } from '@/components/ui/button';
import { Radio, RadioGroup } from '@/components/ui/choice';
import { FormField, FormGrid, ReadOnlyField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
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
import {
  accountDetail,
  accountTitle,
  blankToNull,
  countLabel,
  emptyAccount,
  pairedAccountId,
  terminalAccountPayload,
  unpairedCashboxes,
  unpairedTabs,
  type AccountInput,
  type AccountKind,
  type CashboxPairing,
} from './contracts';

const heading = 'contas-heading';
const pairingGrantsNothing =
  'O pareamento não libera a conta para ninguém: atribua o caixa e a conta fiado separadamente em Contas dos operadores.';
type Open =
  | { readonly kind: 'create' }
  | {
      readonly kind: 'edit' | 'tab' | 'pair' | 'unpair' | 'terminal' | 'deactivate';
      readonly account: ResponseAccountJson;
    };
const readAccounts = async (options: ApiRequestOptions) =>
  (await getAccount(options)).data.accounts;

export function Accounts() {
  const client = useScopedApiClient();
  const base = useBase();
  const request = { client };
  const accounts = useGetAccount({ request });
  const terminals = useGetTerminal({ request });
  const [open, setOpen] = useState<Open | null>(null);
  const rows = accounts.data?.data.accounts ?? [];
  const machines = terminals.data?.data ?? [];
  const ready = accounts.data !== undefined && terminals.data !== undefined;
  const title = (account: ResponseAccountJson) => accountTitle(account, rows);
  const name = (id: string | null) => {
    const account = rows.find((row) => row.id === id);
    return account ? title(account) : 'outra conta';
  };
  const close = () => setOpen(null);
  const create = (
    <Button
      id="adicionar-conta"
      variant="primary"
      disabled={!ready}
      onClick={() => setOpen({ kind: 'create' })}
    >
      Adicionar conta
    </Button>
  );
  return (
    <>
      <ScreenHeader
        context={
          ready
            ? countLabel(rows.length, 'conta ativa', 'contas ativas')
            : 'Caixas, contas fiado, contas bancárias e cofres'
        }
        actions={
          <>
            {ready && rows.length > 0 ? create : null}
            <OperationLink
              id="contas-dos-operadores"
              href={`${base}/gestao/contas-dos-operadores` as never}
              variant="secondary"
            >
              Contas dos operadores
            </OperationLink>
          </>
        }
      />
      <ListRegion
        reads={[accounts, terminals]}
        loading="Carregando contas"
        failure="Não foi possível ler as contas."
      >
        {() => (
          <Section id="contas" title="Contas da filial">
            {rows.length === 0 ? (
              <NoRecords
                statement="Nenhuma conta cadastrada."
                explanation="Comece pelo caixa: ele nasce com a própria conta fiado, se você não escolher outra opção."
                action={create}
              />
            ) : (
              <ScrollTable caption="Contas da filial">
                <thead>
                  <tr>
                    <Th>Nome</Th>
                    <Th>Tipo</Th>
                    <Th>Instituição / Número</Th>
                    <Th>Pareamento</Th>
                    <Th action>Ações</Th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((account) => {
                    const paired = pairedAccountId(account);
                    const pairable = account.type === 'Terminal' || account.type === 'Tab';
                    const partners =
                      account.type === 'Terminal' ? unpairedTabs(rows) : unpairedCashboxes(rows);
                    return (
                      <tr key={account.id}>
                        <Td>
                          <span className="type-body-strong">{account.name}</span>
                        </Td>
                        <Td>{accountTypeLabels[account.type]}</Td>
                        <Td>{accountDetail(account.institution, account.number)}</Td>
                        <Td>
                          <span className="flex flex-col">
                            <span>
                              {!pairable
                                ? '—'
                                : paired
                                  ? `Pareado com ${name(paired)}`
                                  : account.type === 'Terminal'
                                    ? 'Sem conta fiado'
                                    : 'Sem caixa pareado'}
                            </span>
                            {account.type === 'Terminal' ? (
                              <span className="type-helper text-text-secondary">
                                Terminal CAIXA: {machineName(machines, account.terminalId)}
                              </span>
                            ) : null}
                          </span>
                        </Td>
                        <Td action>
                          <RowActions>
                            <RowAction
                              label="Editar"
                              subject={title(account)}
                              onClick={() => setOpen({ kind: 'edit', account })}
                            />
                            {account.type === 'Terminal' && !paired ? (
                              <RowAction
                                label="Criar conta fiado"
                                subject={title(account)}
                                onClick={() => setOpen({ kind: 'tab', account })}
                              />
                            ) : null}
                            {pairable && !paired && partners.length > 0 ? (
                              <RowAction
                                label="Parear"
                                subject={title(account)}
                                onClick={() => setOpen({ kind: 'pair', account })}
                              />
                            ) : null}
                            {paired ? (
                              <RowAction
                                label="Desfazer pareamento"
                                subject={title(account)}
                                onClick={() => setOpen({ kind: 'unpair', account })}
                              />
                            ) : null}
                            {account.type === 'Terminal' &&
                            machines.some((row) => row.active && row.id !== account.terminalId) ? (
                              <RowAction
                                label="Trocar terminal CAIXA"
                                subject={title(account)}
                                onClick={() => setOpen({ kind: 'terminal', account })}
                              />
                            ) : null}
                            {account.type === 'BankAccount' ? (
                              <OperationLink
                                id={`extrato-${account.id}`}
                                size="small"
                                variant="secondary"
                                aria-label={`Identidade do extrato OFX: ${title(account)}`}
                                href={
                                  `${base}/gestao/conferencia-extrato?conta=${account.id}` as never
                                }
                              >
                                Identidade do extrato OFX
                              </OperationLink>
                            ) : null}
                            <RowAction
                              danger
                              label="Desativar"
                              subject={title(account)}
                              onClick={() => setOpen({ kind: 'deactivate', account })}
                            />
                          </RowActions>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </ScrollTable>
            )}
          </Section>
        )}
      </ListRegion>
      {open?.kind === 'create' ? (
        <AccountCreate
          accounts={rows}
          terminals={machines}
          onClose={() => {
            close();
            focusHeading(heading);
          }}
        />
      ) : null}
      {open?.kind === 'edit' ? (
        <AccountEdit account={open.account} title={title(open.account)} onClose={close} />
      ) : null}
      {open?.kind === 'pair' || open?.kind === 'terminal' ? (
        <AccountChoice
          kind={open.kind}
          account={open.account}
          accounts={rows}
          terminals={machines}
          onClose={() => {
            close();
            focusHeading(heading);
          }}
        />
      ) : null}
      {open?.kind === 'tab' ? (
        <ConfirmAction
          destructive={false}
          title={`Criar conta fiado para ${title(open.account)}?`}
          consequence={`Uma conta fiado nova nasce pareada a ${title(open.account)}. ${pairingGrantsNothing}`}
          confirmLabel="Criar conta fiado"
          send={(options) => postAccountTab({ terminalAccountId: open.account.id }, options)}
          verify={async (options) =>
            Boolean(
              (await readAccounts(options)).find((row) => row.id === open.account.id)?.tabAccountId,
            )
          }
          success="Conta fiado criada e pareada."
          headingId={heading}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'unpair' ? (
        <ConfirmAction
          title={`Desfazer o pareamento de ${title(open.account)}?`}
          consequence={unpairConsequence(
            open.account.type,
            title(open.account),
            name(pairedAccountId(open.account)),
          )}
          confirmLabel="Desfazer pareamento"
          send={(options) =>
            deleteAccountTerminalTerminalAccountIdTab(
              open.account.type === 'Terminal' ? open.account.id : open.account.terminalAccountId!,
              options,
            )
          }
          verify={async (options) => {
            const row = (await readAccounts(options)).find((item) => item.id === open.account.id);
            return row !== undefined && pairedAccountId(row) === null;
          }}
          success="Pareamento desfeito."
          headingId={heading}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'deactivate' ? (
        <ConfirmAction
          title={`Desativar ${title(open.account)}?`}
          consequence={deactivationConsequence(
            open.account,
            pairedAccountId(open.account) ? name(pairedAccountId(open.account)) : null,
          )}
          confirmLabel="Desativar conta"
          send={(options) => deleteAccountAccountId(open.account.id, options)}
          verify={async (options) =>
            !(await readAccounts(options)).some((row) => row.id === open.account.id)
          }
          success="Conta desativada."
          headingId={heading}
          onClose={close}
        />
      ) : null}
    </>
  );
}

const machineName = (terminals: readonly ResponseTerminalJson[], id: string | null | undefined) =>
  id ? (terminals.find((row) => row.id === id)?.name ?? 'fora da lista atual') : 'não informado';
function unpairConsequence(type: ResponseAccountJson['type'], own: string, other: string) {
  const [cashbox, tab] = type === 'Terminal' ? [own, other] : [other, own];
  return `${cashbox} deixa de ter conta fiado e não pode vender no fiado até ser pareado de novo. ${tab} continua ativa, com o saldo e o histórico, e pode ser pareada a outro caixa.`;
}
function deactivationConsequence(account: ResponseAccountJson, other: string | null) {
  const released = !other
    ? ''
    : account.type === 'Terminal'
      ? ` O pareamento é desfeito na mesma ação: ${other} fica livre para outro caixa.`
      : ` O pareamento é desfeito na mesma ação: ${other} fica sem conta fiado.`;
  const custody =
    account.type === 'Terminal'
      ? ' Com um turno aberto ou uma passagem pendente neste caixa, a desativação é recusada.'
      : '';
  return `A conta sai da lista de contas ativas e deixa de estar atribuída aos operadores.${released}${custody} O histórico de movimentos continua registrado.`;
}

const kinds: readonly { value: AccountKind; label: string; description: string }[] = [
  {
    value: 'Terminal',
    label: 'Caixa',
    description: 'O ponto de atendimento: tem turno, contagem e conta fiado.',
  },
  { value: 'BankAccount', label: 'Conta bancária', description: 'Recebe depósitos e liquidações.' },
  {
    value: 'Safe',
    label: 'Cofre',
    description: 'Guarda dinheiro e cheques. Não tem turno, contagem nem conta fiado.',
  },
];

function AccountCreate({
  accounts,
  terminals,
  onClose,
}: {
  readonly accounts: readonly ResponseAccountJson[];
  readonly terminals: readonly ResponseTerminalJson[];
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [input, setInput] = useState<AccountInput>(emptyAccount);
  const set = (next: Partial<AccountInput>) => setInput((value) => ({ ...value, ...next }));
  const tabs = unpairedTabs(accounts);
  const cashbox = input.kind === 'Terminal';
  const missingTab = cashbox && input.pairing === 'existing' && input.tabAccountId === '';
  const known = new Set(accounts.map((row) => row.id));
  const save = () => {
    const plain = {
      name: input.name,
      institution: blankToNull(input.institution),
      number: blankToNull(input.number),
    };
    void command.run<unknown>(
      (options) =>
        cashbox
          ? postAccountTerminal(terminalAccountPayload(input), options)
          : input.kind === 'Safe'
            ? postAccountSafe(plain, options)
            : postAccountBank(plain, options),
      {
        verify: async (options) =>
          (await readAccounts(options)).some(
            (row) =>
              !known.has(row.id) && row.type === input.kind && row.name === input.name.trim(),
          ),
        done: () => {
          toast.showSuccess('Conta criada.');
          onClose();
        },
      },
    );
  };
  return (
    <EditorDialog
      title="Adicionar conta"
      command={command}
      dirty={JSON.stringify(input) !== JSON.stringify(emptyAccount)}
      saveLabel="Criar conta"
      saveDisabledReason={missingTab ? 'Escolha a conta fiado existente.' : undefined}
      onSave={save}
      onClose={onClose}
    >
      <RadioGroup
        legend="Tipo de conta"
        helper="O tipo não pode ser mudado depois."
        value={input.kind}
        onValueChange={(value) => set({ kind: value as AccountKind })}
      >
        {kinds.map((kind) => (
          <Radio key={kind.value} {...kind} />
        ))}
      </RadioGroup>
      <FormField label="Nome" required>
        <Input
          value={input.name}
          autoComplete="off"
          onChange={(event) => set({ name: event.target.value })}
        />
      </FormField>
      <AccountDetails input={input} onChange={set} />
      {cashbox ? (
        <>
          <RadioGroup
            legend="Conta fiado"
            helper={pairingGrantsNothing}
            value={input.pairing}
            onValueChange={(value) => set({ pairing: value as CashboxPairing, tabAccountId: '' })}
          >
            <Radio value="new" label="Criar conta fiado nova" />
            <Radio
              value="existing"
              label="Usar uma conta fiado existente"
              disabled={tabs.length === 0}
              description={tabs.length === 0 ? 'Nenhuma conta fiado está sem caixa.' : undefined}
            />
            <Radio
              value="none"
              label="Sem conta fiado"
              description="O caixa não vende no fiado até ser pareado."
            />
          </RadioGroup>
          {input.pairing === 'existing' ? (
            <FormField label="Conta fiado existente" required>
              <NativeSelect
                value={input.tabAccountId}
                onChange={(event) => set({ tabAccountId: event.target.value })}
                options={[
                  { value: '', label: 'Escolha…' },
                  ...tabs.map((row) => ({ value: row.id, label: row.name })),
                ]}
              />
            </FormField>
          ) : null}
          <FormField
            label="Terminal CAIXA"
            helper="O equipamento da CAIXA usado neste ponto. Ele identifica os relatórios do terminal."
          >
            <NativeSelect
              value={input.terminalId}
              onChange={(event) => set({ terminalId: event.target.value })}
              options={[
                { value: '', label: 'Criar a referência com o nome deste caixa' },
                ...terminals
                  .filter((row) => row.active)
                  .map((row) => ({ value: row.id, label: row.name })),
              ]}
            />
          </FormField>
        </>
      ) : null}
    </EditorDialog>
  );
}

function AccountDetails({
  input,
  onChange,
}: {
  readonly input: { readonly institution: string; readonly number: string };
  readonly onChange: (next: { institution?: string; number?: string }) => void;
}) {
  return (
    <FormGrid>
      <FormField label="Instituição" optional>
        <Input
          value={input.institution}
          autoComplete="off"
          onChange={(event) => onChange({ institution: event.target.value })}
        />
      </FormField>
      <FormField label="Número" optional>
        <Input
          value={input.number}
          autoComplete="off"
          onChange={(event) => onChange({ number: event.target.value })}
        />
      </FormField>
    </FormGrid>
  );
}

function AccountEdit({
  account,
  title,
  onClose,
}: {
  readonly account: ResponseAccountJson;
  readonly title: string;
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const initial = {
    name: account.name,
    institution: account.institution ?? '',
    number: account.number ?? '',
  };
  const [input, setInput] = useState(initial);
  const save = () => {
    const payload = {
      name: input.name,
      institution: blankToNull(input.institution),
      number: blankToNull(input.number),
    };
    void command.run((options) => putAccountAccountId(account.id, payload, options), {
      verify: async (options) => {
        const row = (await readAccounts(options)).find((item) => item.id === account.id);
        return (
          row !== undefined &&
          row.name === payload.name.trim() &&
          (row.institution || null) === (payload.institution?.trim() ?? null) &&
          (row.number || null) === (payload.number?.trim() ?? null)
        );
      },
      done: () => {
        toast.showSuccess('Conta salva.');
        onClose();
        focusHeading(heading);
      },
    });
  };
  return (
    <EditorDialog
      title={`Editar ${title}`}
      command={command}
      dirty={JSON.stringify(input) !== JSON.stringify(initial)}
      onSave={save}
      onClose={onClose}
    >
      <FormField label="Nome" required>
        <Input
          value={input.name}
          autoComplete="off"
          onChange={(event) => setInput({ ...input, name: event.target.value })}
        />
      </FormField>
      <AccountDetails
        input={input}
        onChange={(next) => setInput((value) => ({ ...value, ...next }))}
      />
      <ReadOnlyField
        label="Tipo"
        value={accountTypeLabels[account.type]}
        reason="O tipo não pode ser mudado. Para outro tipo, crie outra conta."
      />
    </EditorDialog>
  );
}

/** Pairing an existing conta fiado, or moving a caixa to another Terminal CAIXA. */
function AccountChoice({
  kind,
  account,
  accounts,
  terminals,
  onClose,
}: {
  readonly kind: 'pair' | 'terminal';
  readonly account: ResponseAccountJson;
  readonly accounts: readonly ResponseAccountJson[];
  readonly terminals: readonly ResponseTerminalJson[];
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [choice, setChoice] = useState('');
  const cashbox = account.type === 'Terminal';
  const pair = kind === 'pair';
  const label = !pair ? 'Terminal CAIXA' : cashbox ? 'Conta fiado' : 'Caixa';
  const options = !pair
    ? terminals.filter((row) => row.active && row.id !== account.terminalId)
    : cashbox
      ? unpairedTabs(accounts)
      : unpairedCashboxes(accounts);
  const save = () => {
    const [terminalAccountId, tabAccountId] = cashbox ? [account.id, choice] : [choice, account.id];
    void command.run<unknown>(
      (request) =>
        pair
          ? postAccountPairTab({ terminalAccountId, tabAccountId }, request)
          : putTerminalCashboxAccountId(account.id, { terminalId: choice }, request),
      {
        verify: async (request) => {
          const row = (await readAccounts(request)).find((item) => item.id === account.id);
          return pair
            ? row !== undefined && pairedAccountId(row) === choice
            : row?.terminalId === choice;
        },
        done: () => {
          toast.showSuccess(pair ? 'Contas pareadas.' : 'Terminal CAIXA trocado.');
          onClose();
        },
      },
    );
  };
  return (
    <EditorDialog
      title={
        pair
          ? `Parear ${accountTitle(account, accounts)}`
          : `Trocar o terminal CAIXA de ${accountTitle(account, accounts)}`
      }
      description={
        pair
          ? pairingGrantsNothing
          : `Terminal atual: ${machineName(terminals, account.terminalId)}. Os turnos anteriores mantêm o terminal em que foram registrados. Com um turno aberto ou uma passagem pendente neste caixa, a troca é recusada.`
      }
      command={command}
      dirty={choice !== ''}
      saveLabel={pair ? 'Parear' : 'Trocar terminal'}
      saveDisabledReason={choice === '' ? `Escolha: ${label}.` : undefined}
      onSave={save}
      onClose={onClose}
    >
      <FormField label={label} required>
        <NativeSelect
          value={choice}
          onChange={(event) => setChoice(event.target.value)}
          options={[
            { value: '', label: 'Escolha…' },
            ...options.map((row) => ({ value: row.id, label: row.name })),
          ]}
        />
      </FormField>
    </EditorDialog>
  );
}
