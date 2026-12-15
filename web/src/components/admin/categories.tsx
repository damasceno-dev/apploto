'use client';

import { useState, type ReactNode } from 'react';
import {
  deleteCategoryCategoryId,
  deleteTransactionTypeTransactionTypeId,
  Direction,
  FiadoPaymentKind,
  FinancialClass,
  getCategory,
  getTransactionType,
  MonthlyFinancialRole,
  postCategory,
  postTransactionType,
  putCategoryCategoryId,
  putTransactionTypeTransactionTypeId,
  SettlementInstrument,
  SettlementRule,
  type ResponseCategoryJson,
  type ResponseTransactionTypeJson,
  type TransactionTypeSystemRole,
} from '@loto/api';
import { useGetCategory, useGetTransactionType } from '@loto/api/queries';
import {
  directionLabels,
  fiadoPaymentKindLabels,
  financialClassLabels,
  monthlyFinancialRoleLabels,
  settlementInstrumentLabels,
  settlementRuleLabels,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { ScrollTable, Section, Td, Th, useAddressState } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { GeneratedMarker } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/choice';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField, formMeasure, ReadOnlyField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import {
  ConfirmAction,
  EditorDialog,
  focusHeading,
  ListRegion,
  NoRecords,
  useSelectedTabInView,
  RowAction,
  RowActions,
  useAdminCommand,
} from './admin-kit';
import {
  countLabel,
  fiadoKindAllowed,
  hostsSystemType,
  isSystemCategory,
  monthlyRoleAllowed,
  reclassifies,
  sameType,
  typeCreatePayload,
  typeInput,
  typePayload,
  type FiadoKindChoice,
  type TypeInput,
} from './contracts';
import { Classification, Reclassification } from './reclassification';

const heading = 'classificacao-heading';
/** Why a system type is read-only: the command that writes it. */
const systemRoleReasons: Readonly<Record<TransactionTypeSystemRole, string>> = {
  FiadoSaleCounterpart: 'Escrito pela venda no fiado feita no balcão, no caixa pareado.',
  FiadoCashRepaymentCounterpart: 'Escrito pelo recebimento de fiado em dinheiro.',
  TerminalReportIn: 'Escrito só pelo campo Relatório do terminal do fechamento.',
  TerminalReportOut: 'Escrito só pelo campo Relatório do terminal do fechamento, quando negativo.',
  BolaoFee: 'Escrito só pelo campo Tarifa Bolão do fechamento.',
  SpecialFee: 'Escrito só pelo campo Tarifa Especial do fechamento.',
  SafeDepositOut: 'Escrito só pelo depósito de dinheiro no cofre (saída do caixa).',
  SafeDepositIn: 'Escrito só pelo depósito de dinheiro no cofre (entrada no cofre).',
  ChequeFiadoConversion: 'Escrito pela conversão de cheque em fiado, sem movimento no caixa.',
};

type Open =
  | { readonly kind: 'category-new' | 'type-new' }
  | { readonly kind: 'category-edit' | 'category-off'; readonly category: ResponseCategoryJson }
  | {
      readonly kind: 'type-edit' | 'type-off' | 'reclassify';
      readonly type: ResponseTransactionTypeJson;
    };

export function Categories({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const request = { client };
  const [address, setAddress] = useAddressState({ aba: 'categorias', categoria: '' });
  const categories = useGetCategory({ request });
  const types = useGetTransactionType({ request });
  const [open, setOpen] = useState<Open | null>(null);
  const categoryRows = categories.data?.data.items ?? [];
  const typeRows = types.data?.data.items ?? [];
  const ready = categories.data !== undefined && types.data !== undefined;
  const tab = address.aba === 'tipos' ? 'tipos' : 'categorias';
  useSelectedTabInView(tab, ready && open === null);
  const close = () => {
    setOpen(null);
    focusHeading(heading);
  };
  const available = categoryRows.filter((row) => !isSystemCategory(row.id, typeRows));
  const newCategory = (
    <Button
      id="nova-categoria"
      variant="primary"
      disabled={!ready}
      onClick={() => setOpen({ kind: 'category-new' })}
    >
      Nova categoria
    </Button>
  );
  const newType = (
    <Button
      id="novo-tipo"
      variant="primary"
      disabled={!ready || available.length === 0}
      disabledReason={ready && available.length === 0 ? 'Crie uma categoria primeiro.' : undefined}
      onClick={() => setOpen({ kind: 'type-new' })}
    >
      Novo tipo
    </Button>
  );
  if (open?.kind === 'reclassify')
    return (
      <Reclassification
        type={typeRows.find((row) => row.id === open.type.id) ?? open.type}
        today={today}
        onClose={() => {
          const id = `reclassificar-${open.type.id}`;
          setOpen(null);
          requestAnimationFrame(() => document.getElementById(id)?.focus());
        }}
      />
    );
  const rows = tab === 'categorias' ? categoryRows : typeRows;
  return (
    <>
      <ScreenHeader
        context={
          ready
            ? `${countLabel(categoryRows.length, 'categoria', 'categorias')} · ${countLabel(typeRows.length, 'tipo de transação', 'tipos de transação')}`
            : 'Classificação das transações'
        }
        actions={ready && rows.length > 0 ? (tab === 'categorias' ? newCategory : newType) : null}
      />
      <ListRegion
        reads={[categories, types]}
        loading="Carregando categorias e tipos"
        failure="Não foi possível ler as categorias e os tipos."
      >
        {() => (
          <Tabs
            label="Categorias e tipos"
            selected={tab}
            onSelect={(aba) => setAddress({ aba })}
            items={[
              { id: 'categorias', label: 'Categorias', count: String(categoryRows.length) },
              { id: 'tipos', label: 'Tipos de transação', count: String(typeRows.length) },
            ]}
            panel={
              tab === 'categorias' ? (
                <Section id="classificacao" title="Categorias">
                  <CategoryList
                    rows={categoryRows}
                    types={typeRows}
                    action={newCategory}
                    onOpen={setOpen}
                  />
                </Section>
              ) : (
                <Section id="classificacao" title="Tipos de transação">
                  <TypeList
                    rows={typeRows}
                    categories={categoryRows}
                    filter={
                      categoryRows.some((row) => row.id === address.categoria)
                        ? address.categoria
                        : ''
                    }
                    onFilter={(categoria) => setAddress({ categoria })}
                    action={newType}
                    onOpen={setOpen}
                  />
                </Section>
              )
            }
          />
        )}
      </ListRegion>
      {open?.kind === 'category-new' || open?.kind === 'category-edit' ? (
        <CategoryEditor
          category={open.kind === 'category-edit' ? open.category : null}
          categories={categoryRows}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'type-new' || open?.kind === 'type-edit' ? (
        <TypeEditor
          type={open.kind === 'type-edit' ? open.type : null}
          types={typeRows}
          categories={categoryRows}
          available={available}
          initialCategory={
            available.some((row) => row.id === address.categoria) ? address.categoria : ''
          }
          onClose={close}
        />
      ) : null}
      {open?.kind === 'category-off' ? (
        <ConfirmAction
          title={`Desativar ${open.category.name}?`}
          consequence={`A categoria e os tipos ativos dela (${typeRows.filter((row) => row.categoryId === open.category.id).length}) saem das listas de escolha na mesma ação. As transações já registradas continuam. Esta tela não oferece reativação.`}
          confirmLabel="Desativar categoria"
          send={(options) => deleteCategoryCategoryId(open.category.id, options)}
          verify={async (options) =>
            !(await getCategory(options)).data.items.some((row) => row.id === open.category.id)
          }
          success="Categoria desativada."
          headingId={heading}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.kind === 'type-off' ? (
        <ConfirmAction
          title={`Desativar ${open.type.name}?`}
          consequence="O tipo sai das listas de escolha. As transações já registradas continuam, com a classificação gravada em cada uma. Esta tela não oferece reativação."
          confirmLabel="Desativar tipo"
          send={(options) => deleteTransactionTypeTransactionTypeId(open.type.id, options)}
          verify={async (options) =>
            !(await getTransactionType(options)).data.items.some((row) => row.id === open.type.id)
          }
          success="Tipo desativado."
          headingId={heading}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function CategoryList({
  rows,
  types,
  action,
  onOpen,
}: {
  readonly rows: readonly ResponseCategoryJson[];
  readonly types: readonly ResponseTransactionTypeJson[];
  readonly action: ReactNode;
  readonly onOpen: (open: Open) => void;
}) {
  if (rows.length === 0)
    return (
      <NoRecords
        statement="Nenhuma categoria cadastrada."
        explanation="A categoria define se os tipos dela são entrada ou saída."
        action={action}
      />
    );
  return (
    <ScrollTable caption="Categorias">
      <thead>
        <tr>
          <Th>Nome</Th>
          <Th>Direção padrão</Th>
          <Th>Tipos ativos</Th>
          <Th action>Ações</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((category) => {
          const system = hostsSystemType(category.id, types);
          return (
            <tr key={category.id}>
              <Td>
                <span className="flex flex-col">
                  <span className="inline-flex flex-wrap items-center gap-inline-sm type-body-strong">
                    {category.name}
                    {isSystemCategory(category.id, types) ? <GeneratedMarker /> : null}
                  </span>
                  {system ? (
                    <span className="type-helper text-text-secondary">
                      Contém tipo automático: não pode ser desativada.
                    </span>
                  ) : null}
                </span>
              </Td>
              <Td>{directionLabels[category.defaultDirection]}</Td>
              <Td>{types.filter((type) => type.categoryId === category.id).length}</Td>
              <Td action>
                <RowActions>
                  <RowAction
                    label="Editar nome"
                    subject={category.name}
                    onClick={() => onOpen({ kind: 'category-edit', category })}
                  />
                  {system ? null : (
                    <RowAction
                      danger
                      label="Desativar"
                      subject={category.name}
                      onClick={() => onOpen({ kind: 'category-off', category })}
                    />
                  )}
                </RowActions>
              </Td>
            </tr>
          );
        })}
      </tbody>
    </ScrollTable>
  );
}

function TypeList({
  rows,
  categories,
  filter,
  onFilter,
  action,
  onOpen,
}: {
  readonly rows: readonly ResponseTransactionTypeJson[];
  readonly categories: readonly ResponseCategoryJson[];
  readonly filter: string;
  readonly onFilter: (category: string) => void;
  readonly action: ReactNode;
  readonly onOpen: (open: Open) => void;
}) {
  if (rows.length === 0)
    return (
      <NoRecords
        statement="Nenhum tipo de transação cadastrado."
        explanation="O tipo define o vencimento, a exigência de fiado e a classificação nos relatórios."
        action={action}
      />
    );
  const shown = filter ? rows.filter((row) => row.categoryId === filter) : rows;
  return (
    <>
      <div className={formMeasure}>
        <FormField label="Categoria">
          <NativeSelect
            value={filter}
            onChange={(event) => onFilter(event.target.value)}
            options={[
              { value: '', label: 'Todas as categorias' },
              ...categories.map((row) => ({
                value: row.id,
                label: `${row.name} · ${directionLabels[row.defaultDirection]}`,
              })),
            ]}
          />
        </FormField>
      </div>
      {shown.length === 0 ? (
        <EmptyState
          kind="no-matches"
          statement="Nenhum tipo nesta categoria."
          secondaryAction={
            <Button variant="secondary" onClick={() => onFilter('')}>
              Ver todas as categorias
            </Button>
          }
        />
      ) : (
        <ScrollTable caption="Tipos de transação">
          <thead>
            <tr>
              <Th>Tipo</Th>
              <Th>Vencimento</Th>
              <Th>Fiado</Th>
              <Th>Classificação</Th>
              <Th action>Ações</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((type) => (
              <tr key={type.id}>
                <Td>
                  <span className="flex max-w-[36ch] flex-col whitespace-normal">
                    <span className="inline-flex flex-wrap items-center gap-inline-sm type-body-strong">
                      {type.name}
                      {type.systemRole ? <GeneratedMarker /> : null}
                    </span>
                    <span className="type-helper text-text-secondary">{type.categoryName}</span>
                    {type.systemRole ? (
                      <span className="type-helper text-text-secondary">
                        {systemRoleReasons[type.systemRole] ??
                          'Escrito por um comando próprio do sistema.'}
                      </span>
                    ) : null}
                  </span>
                </Td>
                <Td>{settlementRuleLabels[type.settlementRule]}</Td>
                <Td>
                  <span className="flex flex-col">
                    <span>
                      {type.requiresTabAccountAndClient ? 'Exige conta fiado e cliente' : '—'}
                    </span>
                    {type.fiadoPaymentKind ? (
                      <span className="type-helper text-text-secondary">
                        {fiadoPaymentKindLabels[type.fiadoPaymentKind]}
                      </span>
                    ) : null}
                  </span>
                </Td>
                <Td>
                  <Classification type={type} />
                </Td>
                <Td action>
                  <RowActions>
                    {type.systemRole ? (
                      <span className="type-helper text-text-secondary">Somente leitura</span>
                    ) : (
                      <RowAction
                        label="Editar"
                        subject={type.name}
                        onClick={() => onOpen({ kind: 'type-edit', type })}
                      />
                    )}
                    <RowAction
                      id={`reclassificar-${type.id}`}
                      label="Reclassificar período"
                      subject={type.name}
                      onClick={() => onOpen({ kind: 'reclassify', type })}
                    />
                    {type.systemRole ? null : (
                      <RowAction
                        danger
                        label="Desativar"
                        subject={type.name}
                        onClick={() => onOpen({ kind: 'type-off', type })}
                      />
                    )}
                  </RowActions>
                </Td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      )}
    </>
  );
}

function CategoryEditor({
  category,
  categories,
  onClose,
}: {
  readonly category: ResponseCategoryJson | null;
  readonly categories: readonly ResponseCategoryJson[];
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [name, setName] = useState(category?.name ?? '');
  const [direction, setDirection] = useState<Direction | ''>('');
  const known = new Set(categories.map((row) => row.id));
  const save = () =>
    void command.run<unknown>(
      (options) =>
        category
          ? putCategoryCategoryId(category.id, { name }, options)
          : postCategory({ name, defaultDirection: direction as Direction }, options),
      {
        verify: async (options) =>
          (await getCategory(options)).data.items.some((row) =>
            category
              ? row.id === category.id && row.name === name.trim()
              : !known.has(row.id) &&
                row.name === name.trim() &&
                row.defaultDirection === direction,
          ),
        done: () => {
          toast.showSuccess(category ? 'Categoria salva.' : 'Categoria criada.');
          onClose();
        },
      },
    );
  return (
    <EditorDialog
      title={category ? `Editar ${category.name}` : 'Nova categoria'}
      command={command}
      dirty={name !== (category?.name ?? '') || direction !== ''}
      saveDisabledReason={!category && direction === '' ? 'Escolha a direção padrão.' : undefined}
      onSave={save}
      onClose={onClose}
    >
      <FormField label="Nome" required>
        <Input value={name} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      </FormField>
      {category ? (
        <ReadOnlyField
          label="Direção padrão"
          value={directionLabels[category.defaultDirection]}
          reason="A direção não pode ser mudada: ela já está gravada nas transações."
        />
      ) : (
        <FormField
          label="Direção padrão"
          required
          helper="Vale para todos os tipos da categoria e não pode ser mudada depois."
        >
          <NativeSelect
            value={direction}
            onChange={(event) => setDirection(event.target.value as Direction | '')}
            options={[
              { value: '', label: 'Escolha…' },
              ...Object.values(Direction).map((value) => ({
                value,
                label: directionLabels[value],
              })),
            ]}
          />
        </FormField>
      )}
    </EditorDialog>
  );
}

const monthlyRoleHelp =
  'Tarifa de bolão e Tarifa especial só valem em categoria de entrada; Sobra, só em categoria de saída.';

function TypeEditor({
  type,
  types,
  categories,
  available,
  initialCategory,
  onClose,
}: {
  readonly type: ResponseTransactionTypeJson | null;
  readonly types: readonly ResponseTransactionTypeJson[];
  readonly categories: readonly ResponseCategoryJson[];
  readonly available: readonly ResponseCategoryJson[];
  readonly initialCategory: string;
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [initial] = useState<TypeInput>(() => typeInput(type, initialCategory));
  const [input, setInput] = useState(initial);
  const set = (next: Partial<TypeInput>) => setInput((value) => ({ ...value, ...next }));
  const direction = categories.find((row) => row.id === input.categoryId)?.defaultDirection;
  const kindAllowed = fiadoKindAllowed(direction, input.requiresTabAccountAndClient);
  // A condition that stops holding clears the dependent choice instead of sending it.
  const roles = Object.values(MonthlyFinancialRole).filter((role) =>
    monthlyRoleAllowed(role, direction),
  );
  const sent: TypeInput = {
    ...input,
    fiadoPaymentKind: kindAllowed ? input.fiadoPaymentKind : 'none',
    monthlyFinancialRole: roles.includes(input.monthlyFinancialRole)
      ? input.monthlyFinancialRole
      : 'None',
  };
  const missing =
    sent.categoryId === ''
      ? 'Escolha a categoria.'
      : sent.settlementRule === ''
        ? 'Escolha a regra de vencimento.'
        : sent.fiadoPaymentKind === ''
          ? 'Diga se este tipo é uma forma de recebimento de fiado.'
          : undefined;
  const known = new Set(types.map((row) => row.id));
  const save = () => {
    const payload = typePayload(sent);
    void command.run<unknown>(
      (options) =>
        type
          ? putTransactionTypeTransactionTypeId(type.id, payload, options)
          : postTransactionType(typeCreatePayload(sent), options),
      {
        verify: async (options) =>
          (await getTransactionType(options)).data.items.some(
            (row) =>
              (type
                ? row.id === type.id
                : !known.has(row.id) && row.categoryId === sent.categoryId) &&
              sameType(row, payload),
          ),
        done: () => {
          toast.showSuccess(type ? 'Tipo salvo.' : 'Tipo criado.');
          onClose();
        },
      },
    );
  };
  return (
    <EditorDialog
      title={type ? `Editar ${type.name}` : 'Novo tipo de transação'}
      command={command}
      dirty={JSON.stringify(input) !== JSON.stringify(initial)}
      saveDisabledReason={missing}
      onSave={save}
      onClose={onClose}
    >
      {type ? (
        <ReadOnlyField
          label="Categoria"
          value={`${type.categoryName}${direction ? ` · ${directionLabels[direction]}` : ''}`}
          reason="A categoria de um tipo não pode ser mudada."
        />
      ) : (
        <FormField
          label="Categoria"
          required
          helper="Define se o tipo é entrada ou saída e não pode ser mudada depois."
        >
          <NativeSelect
            value={input.categoryId}
            onChange={(event) => set({ categoryId: event.target.value })}
            options={[
              { value: '', label: 'Escolha…' },
              ...available.map((row) => ({
                value: row.id,
                label: `${row.name} · ${directionLabels[row.defaultDirection]}`,
              })),
            ]}
          />
        </FormField>
      )}
      <FormField label="Nome" required>
        <Input
          value={input.name}
          autoComplete="off"
          onChange={(event) => set({ name: event.target.value })}
        />
      </FormField>
      <FormField label="Regra de vencimento" required>
        <NativeSelect
          value={input.settlementRule}
          onChange={(event) => set({ settlementRule: event.target.value as SettlementRule | '' })}
          options={[
            ...(type ? [] : [{ value: '', label: 'Escolha…' }]),
            ...Object.values(SettlementRule).map((value) => ({
              value,
              label: settlementRuleLabels[value],
            })),
          ]}
        />
      </FormField>
      <Checkbox
        label="Exige conta fiado e cliente"
        description="A transação só pode ser registrada em uma conta fiado, com o cliente informado."
        checked={input.requiresTabAccountAndClient}
        onChange={(event) => set({ requiresTabAccountAndClient: event.target.checked })}
      />
      <FormField
        label="Forma de recebimento de fiado"
        disabledReason={
          kindAllowed
            ? undefined
            : 'Disponível só para um tipo de entrada que exige conta fiado e cliente.'
        }
        helper="Diz se o dinheiro recebido entra na contagem do caixa."
      >
        <NativeSelect
          value={sent.fiadoPaymentKind}
          onChange={(event) => set({ fiadoPaymentKind: event.target.value as FiadoKindChoice })}
          options={[
            ...(sent.fiadoPaymentKind === '' ? [{ value: '', label: 'Escolha…' }] : []),
            { value: 'none', label: 'Não é recebimento de fiado' },
            ...Object.values(FiadoPaymentKind).map((value) => ({
              value,
              label: fiadoPaymentKindLabels[value],
            })),
          ]}
        />
      </FormField>
      <FormField label="Classe financeira" helper="Onde a transação entra no Resultado por classe.">
        <NativeSelect
          value={input.financialClass}
          onChange={(event) => set({ financialClass: event.target.value as FinancialClass })}
          options={Object.values(FinancialClass).map((value) => ({
            value,
            label: financialClassLabels[value],
          }))}
        />
      </FormField>
      <FormField label="Recebível" helper="Não depende da regra de vencimento.">
        <NativeSelect
          value={input.settlementInstrument}
          onChange={(event) =>
            set({ settlementInstrument: event.target.value as SettlementInstrument })
          }
          options={Object.values(SettlementInstrument).map((value) => ({
            value,
            label: settlementInstrumentLabels[value],
          }))}
        />
      </FormField>
      <FormField label="Relatório financeiro mensal" helper={monthlyRoleHelp}>
        <NativeSelect
          value={sent.monthlyFinancialRole}
          onChange={(event) =>
            set({ monthlyFinancialRole: event.target.value as MonthlyFinancialRole })
          }
          options={roles.map((value) => ({ value, label: monthlyFinancialRoleLabels[value] }))}
        />
      </FormField>
      <Notice
        kind={type && reclassifies(initial, sent) ? 'warning' : 'info'}
        title="A classificação vale para os próximos lançamentos."
      >
        Ela é gravada em cada transação no momento do lançamento. Mudar o tipo não altera
        transações, relatórios ou meses já registrados. Para corrigir lançamentos de um período
        aberto, use <strong>Reclassificar período</strong> na lista de tipos.
      </Notice>
    </EditorDialog>
  );
}
