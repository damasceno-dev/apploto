'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  deleteProductProductId,
  getProduct,
  postProduct,
  putProductProductId,
  type ResponseProductJson,
} from '@loto/api';
import { useGetProduct, useGetProductProductIdUsage } from '@loto/api/queries';
import { classifyMutationError } from '@/client/mutations/classify';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { scopeExitEvent, useSession } from '@/client/session/session-provider';
import { ScrollTable, Section, Td, Th } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { FeedbackBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { FormField, ReadOnlyField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { useToast } from '@/components/ui/toast';
import {
  ConfirmAction,
  EditorDialog,
  focusHeading,
  ListRegion,
  NoRecords,
  refreshLists,
  RowAction,
  RowActions,
  useAdminCommand,
} from './admin-kit';
import { dailyCloseStatusLabels, formatBrlWire, formatDate, parseCalendarDate } from '@loto/core';
import { countingOrder, countLabel, isSystemProduct, moveTarget, reorderPlan } from './contracts';

const heading = 'produtos-heading';
type Open =
  | { readonly kind: 'create' }
  | { readonly kind: 'edit' | 'deactivate'; readonly product: ResponseProductJson };

export function Products() {
  const client = useScopedApiClient();
  const products = useGetProduct({ request: { client } });
  const [open, setOpen] = useState<Open | null>(null);
  const rows = countingOrder(products.data?.data.items ?? []);
  const reorder = useReorder();
  const create = (
    <Button
      id="adicionar-produto"
      variant="primary"
      disabled={!products.data}
      onClick={() => setOpen({ kind: 'create' })}
    >
      Adicionar produto
    </Button>
  );
  const move = (product: ResponseProductJson, direction: -1 | 1) => {
    const target = moveTarget(rows, product.id, direction);
    if (target)
      void reorder.apply(target, {
        id: product.id,
        name: product.name,
        button: `mover-${direction < 0 ? 'acima' : 'abaixo'}-${product.id}`,
      });
  };
  return (
    <>
      <ScreenHeader
        context={
          products.data
            ? `${countLabel(rows.length, 'produto', 'produtos')} na ordem da contagem`
            : 'Produtos na ordem da contagem'
        }
        actions={products.data && rows.length > 0 ? create : null}
      />
      {reorder.feedback}
      <ListRegion
        reads={[products]}
        loading="Carregando produtos"
        failure="Não foi possível ler os produtos."
      >
        {() => (
          <Section id="produtos" title="Ordem da contagem">
            {rows.length === 0 ? (
              <NoRecords
                statement="Nenhum produto cadastrado."
                explanation="Os produtos são as linhas da contagem no fechamento do caixa."
                action={create}
              />
            ) : (
              <>
                <p className="type-helper text-text-secondary">
                  As próximas contagens seguem esta ordem. Deixe-a igual à ordem em que a gaveta é
                  contada.
                </p>
                <ScrollTable caption="Produtos na ordem da contagem">
                  <thead>
                    <tr>
                      <Th>Posição</Th>
                      <Th>Nome</Th>
                      <Th>Ordem</Th>
                      <Th action>Ações</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((product, index) => {
                      const system = isSystemProduct(product);
                      return (
                        <tr key={product.id}>
                          <Td>{index + 1}</Td>
                          <Td>
                            <span className="flex flex-col">
                              <span className="inline-flex flex-wrap items-center gap-inline-sm type-body-strong">
                                {product.name}
                                {system ? (
                                  <FeedbackBadge kind="neutral">Produto do sistema</FeedbackBadge>
                                ) : null}
                              </span>
                              {system ? (
                                <span className="type-helper text-text-secondary">
                                  Nome reservado: não pode ser renomeado nem desativado.
                                </span>
                              ) : null}
                            </span>
                          </Td>
                          <Td>{product.displayOrder}</Td>
                          <Td action>
                            <RowActions>
                              <RowAction
                                id={`mover-acima-${product.id}`}
                                label="Mover para cima"
                                subject={product.name}
                                disabled={reorder.blocked || index === 0}
                                onClick={() => move(product, -1)}
                              />
                              <RowAction
                                id={`mover-abaixo-${product.id}`}
                                label="Mover para baixo"
                                subject={product.name}
                                disabled={reorder.blocked || index === rows.length - 1}
                                onClick={() => move(product, 1)}
                              />
                              <RowAction
                                label="Editar"
                                subject={product.name}
                                onClick={() => setOpen({ kind: 'edit', product })}
                              />
                              {system ? null : (
                                <RowAction
                                  danger
                                  label="Desativar"
                                  subject={product.name}
                                  onClick={() => setOpen({ kind: 'deactivate', product })}
                                />
                              )}
                            </RowActions>
                          </Td>
                        </tr>
                      );
                    })}
                  </tbody>
                </ScrollTable>
              </>
            )}
          </Section>
        )}
      </ListRegion>
      {open?.kind === 'create' || open?.kind === 'edit' ? (
        <ProductEditor
          product={open.kind === 'edit' ? open.product : null}
          products={rows}
          onClose={() => {
            setOpen(null);
            focusHeading(heading);
          }}
        />
      ) : null}
      {open?.kind === 'deactivate' ? (
        <DeactivateProduct product={open.product} onClose={() => setOpen(null)} />
      ) : null}
    </>
  );
}

/**
 * Gap AA: before deactivating, the server names every unapproved close that still counts the product.
 * Those closes keep the count and can correct it until approved; new closes never show the product.
 * The confirmation waits for that reading.
 */
function DeactivateProduct({
  product,
  onClose,
}: {
  readonly product: ResponseProductJson;
  readonly onClose: () => void;
}) {
  const client = useScopedApiClient();
  const usage = useGetProductProductIdUsage(product.id, { request: { client } });
  const closes = usage.data?.data.unapprovedCloses ?? [];
  const count = usage.data?.data.unapprovedCloseCount ?? 0;
  return (
    <ConfirmAction
      title={`Desativar ${product.name}?`}
      consequence="O produto sai da lista de produtos e das próximas contagens do fechamento. Esta tela não oferece reativação."
      confirmLabel="Desativar produto"
      send={(options) => deleteProductProductId(product.id, options)}
      verify={async (options) =>
        !(await getProduct(options)).data.items.some((row) => row.id === product.id)
      }
      success="Produto desativado."
      headingId={heading}
      onClose={onClose}
      confirmDisabled={!usage.data}
    >
      <section aria-labelledby="uso-produto" className="flex flex-col gap-stack-sm">
        <h3 id="uso-produto" className="type-body-strong">
          Fechamentos não aprovados que contam este produto
        </h3>
        {usage.isError ? (
          <Notice kind="danger" title="Não foi possível verificar os fechamentos." live="assertive">
            <Button variant="secondary" onClick={() => void usage.refetch()}>
              Tentar ler de novo
            </Button>
          </Notice>
        ) : !usage.data ? (
          <p role="status" className="type-body">
            Verificando os fechamentos…
          </p>
        ) : count === 0 ? (
          <p className="type-body">Nenhum fechamento não aprovado conta este produto.</p>
        ) : (
          <>
            <p className="type-body">
              {count === 1
                ? '1 fechamento não aprovado conta este produto. Ele mantém o valor salvo e ainda pode corrigi-lo até a aprovação.'
                : `${count} fechamentos não aprovados contam este produto. Eles mantêm o valor salvo e ainda podem corrigi-lo até a aprovação.`}
            </p>
            <ul className="flex flex-col gap-stack-xs type-body">
              {closes.map((close) => (
                <li key={close.dailyCloseId}>
                  {close.accountName} · {formatDate(parseCalendarDate(close.date.slice(0, 10))!)} ·{' '}
                  {dailyCloseStatusLabels[close.status]} · {formatBrlWire(close.value)}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </ConfirmAction>
  );
}

interface Moved {
  readonly id: string;
  readonly name: string;
  readonly button: string;
}
type ReorderState =
  | { readonly kind: 'idle' | 'changed' }
  | { readonly kind: 'saving' }
  | {
      readonly kind: 'partial' | 'refused' | 'unknown' | 'unread';
      readonly target: readonly string[];
      readonly moved: Moved;
      readonly saved: readonly string[];
      readonly messages: readonly string[];
    };

/**
 * A new counting order is one `PUT` per product whose value changes. Each is sent once; when one
 * fails, the screen says which products were saved and finishing is the person's own decision,
 * planned again from a fresh reading.
 */
function useReorder() {
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const toast = useToast();
  const { writesPaused } = useSession();
  const paused = useRef(writesPaused);
  const alive = useRef(true);
  const running = useRef(false);
  const [state, setState] = useState<ReorderState>({ kind: 'idle' });
  useEffect(() => {
    paused.current = writesPaused;
  }, [writesPaused]);
  useEffect(() => {
    alive.current = true;
    const exit = () => {
      alive.current = false;
    };
    window.addEventListener(scopeExitEvent, exit);
    return () => {
      alive.current = false;
      window.removeEventListener(scopeExitEvent, exit);
    };
  }, []);

  async function apply(target: readonly string[], moved: Moved) {
    if (running.current || paused.current || !alive.current) return;
    running.current = true;
    setState({ kind: 'saving' });
    const saved: string[] = [];
    const stop = async (
      kind: 'partial' | 'refused' | 'unknown' | 'unread',
      messages: readonly string[],
    ) => {
      if (!alive.current) return;
      await refreshLists(queries);
      if (alive.current) setState({ kind, target, moved, saved, messages });
    };
    try {
      let plan;
      try {
        plan = reorderPlan((await getProduct({ client })).data.items, target);
      } catch {
        return await stop('unread', []);
      }
      if (!alive.current) return;
      if (plan === null) {
        await refreshLists(queries);
        if (alive.current) setState({ kind: 'changed' });
        return;
      }
      for (const step of plan) {
        if (!alive.current) return;
        if (paused.current) return await stop(saved.length ? 'partial' : 'refused', []);
        try {
          await putProductProductId(
            step.id,
            { name: step.name, displayOrder: step.to },
            { client },
          );
          saved.push(step.name);
        } catch (error) {
          const failure = classifyMutationError(error);
          const messages = 'messages' in failure ? failure.messages : [];
          return await stop(
            failure.kind === 'uncertain' ? 'unknown' : saved.length ? 'partial' : 'refused',
            messages,
          );
        }
      }
      await refreshLists(queries);
      if (!alive.current) return;
      setState({ kind: 'idle' });
      toast.showSuccess(`${moved.name} agora é o ${target.indexOf(moved.id) + 1}º da contagem.`);
      // Reordered rows move in the document, which drops focus: give it back to the same control.
      requestAnimationFrame(() => document.getElementById(moved.button)?.focus());
    } finally {
      running.current = false;
    }
  }
  /** Reads only: says whether the intended order is already there. */
  async function verify(target: readonly string[], moved: Moved) {
    if (running.current || !alive.current) return;
    running.current = true;
    try {
      const plan = reorderPlan((await getProduct({ client })).data.items, target);
      await refreshLists(queries);
      if (!alive.current) return;
      if (plan === null) setState({ kind: 'changed' });
      else if (plan.length === 0) {
        setState({ kind: 'idle' });
        toast.showSuccess('A nova ordem está salva.');
        requestAnimationFrame(() => document.getElementById(moved.button)?.focus());
      } else setState({ kind: 'partial', target, moved, saved: [], messages: [] });
    } catch {
      if (alive.current) setState({ kind: 'unread', target, moved, saved: [], messages: [] });
    } finally {
      running.current = false;
    }
  }
  const finish =
    state.kind === 'partial' || state.kind === 'refused' ? (
      <>
        <Button variant="secondary" onClick={() => void apply(state.target, state.moved)}>
          {state.kind === 'partial' ? 'Concluir a nova ordem' : 'Tentar de novo'}
        </Button>
        <Button variant="text" onClick={() => setState({ kind: 'idle' })}>
          Manter a ordem atual
        </Button>
      </>
    ) : null;
  return {
    blocked: state.kind === 'saving' || state.kind === 'unknown' || writesPaused,
    apply,
    feedback:
      state.kind === 'saving' ? (
        <p role="status" className="type-helper text-text-secondary">
          Salvando a nova ordem…
        </p>
      ) : state.kind === 'changed' ? (
        <Notice
          kind="warning"
          title="A lista de produtos mudou. Nada foi reordenado."
          actions={
            <Button variant="secondary" onClick={() => setState({ kind: 'idle' })}>
              Entendi
            </Button>
          }
        >
          Outra pessoa adicionou ou desativou um produto. Confira a ordem atual e mova de novo.
        </Notice>
      ) : state.kind === 'partial' ? (
        <Notice
          kind="warning"
          live="assertive"
          title="A nova ordem foi salva só em parte."
          messages={state.messages}
          actions={finish}
        >
          {state.saved.length
            ? `Já atualizado: ${state.saved.join(', ')}. `
            : 'A leitura atual mostra uma ordem diferente da pedida. '}
          A lista abaixo mostra a ordem que está no sistema agora.
        </Notice>
      ) : state.kind === 'refused' ? (
        <Notice
          kind="danger"
          title="A ordem não foi alterada."
          messages={state.messages}
          actions={finish}
        />
      ) : state.kind === 'unknown' ? (
        <Notice
          kind="warning"
          live="assertive"
          title="Resultado não confirmado"
          messages={state.messages}
          actions={
            <Button variant="secondary" onClick={() => void verify(state.target, state.moved)}>
              Verificar a ordem
            </Button>
          }
        >
          O envio foi feito uma vez e não será repetido. A verificação apenas lê a lista.
        </Notice>
      ) : state.kind === 'unread' ? (
        <Notice
          kind="danger"
          title="Não foi possível ler a lista de produtos agora."
          actions={
            <Button variant="secondary" onClick={() => void verify(state.target, state.moved)}>
              Verificar a ordem
            </Button>
          }
        >
          Verifique a conexão. A verificação apenas lê a lista.
        </Notice>
      ) : null,
  };
}

function ProductEditor({
  product,
  products,
  onClose,
}: {
  readonly product: ResponseProductJson | null;
  readonly products: readonly ResponseProductJson[];
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const system = product !== null && isSystemProduct(product);
  const [initial] = useState(() => ({
    name: product?.name ?? '',
    // A new product goes after the last one unless another value is typed.
    order: String(
      product?.displayOrder ??
        (products.length ? Math.max(...products.map((row) => row.displayOrder)) + 10 : 10),
    ),
  }));
  const [name, setName] = useState(initial.name);
  const [order, setOrder] = useState(initial.order);
  const valid = /^\d{1,9}$/.test(order.trim());
  const known = new Set(products.map((row) => row.id));
  const save = () => {
    const payload = { name, displayOrder: Number(order.trim()) };
    void command.run<unknown>(
      (options) =>
        product ? putProductProductId(product.id, payload, options) : postProduct(payload, options),
      {
        verify: async (options) =>
          (await getProduct(options)).data.items.some(
            (row) =>
              (product ? row.id === product.id : !known.has(row.id)) &&
              row.name === name.trim() &&
              row.displayOrder === payload.displayOrder,
          ),
        done: () => {
          toast.showSuccess(product ? 'Produto salvo.' : 'Produto adicionado.');
          onClose();
        },
      },
    );
  };
  return (
    <EditorDialog
      title={product ? `Editar ${product.name}` : 'Adicionar produto'}
      command={command}
      dirty={name !== initial.name || order !== initial.order}
      saveDisabledReason={valid ? undefined : 'Informe a ordem com um número inteiro.'}
      onSave={save}
      onClose={onClose}
    >
      {system ? (
        <ReadOnlyField
          label="Nome"
          value={product.name}
          reason="Produto do sistema: o nome é reservado. Só a ordem pode mudar."
        />
      ) : (
        <FormField label="Nome" required>
          <Input
            value={name}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
      )}
      <FormField
        label="Ordem"
        required
        helper="Números menores vêm primeiro na contagem."
        error={valid ? undefined : 'Use um número inteiro, a partir de 0.'}
      >
        <Input
          value={order}
          inputMode="numeric"
          autoComplete="off"
          onChange={(event) => setOrder(event.target.value)}
        />
      </FormField>
    </EditorDialog>
  );
}
