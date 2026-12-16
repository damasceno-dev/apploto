'use client';

import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  putTransactionTransactionId,
  toIfMatch,
  type ResponseTransactionJson,
  postTransactionInstallmentPreview,
  postTransactionInstallment,
  postTransactionInstallmentOriginTransactionIdFinalize,
  getTransactionTransactionId,
  getTransactionInstallmentOriginTransactionId,
  type RequestCreateTransactionInstallmentJson,
  type ResponseCreateTransactionInstallmentJson,
} from '@loto/api';
import {
  useGetTransactionType,
  useGetClient,
  useGetOperatorSelfContext,
  useGetOperator,
  useGetTransactionInstallmentOriginTransactionId,
  useGetTransactionTransactionId,
  useGetSetting,
} from '@loto/api/queries';
import { formatBrlWire, installmentPlanStatusLabels } from '@loto/core';
import { useSession } from '@/client/session/session-provider';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { ScreenHeader } from '@/components/shell/screen-header';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { SummaryStrip, SummaryStripItem } from '@/components/ui/summary-strip';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { useOperationalAccounts } from './use-operational-accounts';
import { useFinancialCommand, useSingleDispatch } from './operation-feedback';
import { MoneyExpression, type CountInput } from './money-expression';
import { ChoiceField, TextField, emptyAmount, enteredAmount } from './command-fields';
import { useRetainedCandidate } from './use-retained-candidate';
import { useSessionBinding } from './session-binding';

export function ChequePlanCreate({ today }: { today: string }) {
  const queries = useQueryClient();
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const manager = snapshot.branch?.role !== 'Member';
  const base = `/f/${snapshot.branch!.id}`;
  const accounts = useOperationalAccounts();
  const types = useGetTransactionType({ request: { client } });
  const clients = useGetClient({ request: { client } });
  const self = useGetOperatorSelfContext({ request: { client } });
  const operators = useGetOperator({ query: { enabled: manager }, request: { client } });
  const [account, setAccount] = useState('');
  const [type, setType] = useState('');
  const [clientId, setClientId] = useState('');
  const [operator, setOperator] = useState('');
  const [amount, setAmount] = useState(emptyAmount);
  const [description, setDescription] = useState('');
  const [automatic, setAutomatic] = useState(false);
  const [firstDate, setFirstDate] = useState(today);
  const [count, setCount] = useState('2');
  const [rows, setRows] = useState<{ key: number; date: string; amount: CountInput }[]>([
    { key: 1, date: today, amount: emptyAmount },
    { key: 2, date: today, amount: emptyAmount },
  ]);
  const [accepted, setAccepted] = useState<string | null>(null);
  const command = useFinancialCommand<
    RequestCreateTransactionInstallmentJson,
    ResponseCreateTransactionInstallmentJson
  >(
    'cheque-plan-create',
    async (body, key, options) =>
      (await postTransactionInstallment(body, { 'Idempotency-Key': key }, options)).data,
  );
  const created = useGetTransactionTransactionId(command.receipt?.installments[0]?.id ?? '', {
    query: { enabled: !!command.receipt?.installments[0] },
    request: { client },
  });
  const selected = accounts.options.find((row) => row.value === account && row.type !== 'Tab');
  const binding = useSessionBinding(
    selected?.cashboxId ?? null,
    today,
    writesPaused || command.blocked,
  );
  const value = enteredAmount(amount);
  const manual = rows.map((row) => ({ dueDate: row.date, value: enteredAmount(row.amount) }));
  const body: RequestCreateTransactionInstallmentJson | null =
    selected && type && value !== null && (automatic || manual.every((row) => row.value !== null))
      ? {
          date: today,
          value,
          description,
          accountId: account,
          transactionTypeId: type,
          clientId: clientId || null,
          recordedByOperatorId: manager
            ? operator || self.data?.data.operatorId || null
            : undefined,
          autoGenerateInstallments: automatic,
          installmentCount: automatic ? count : undefined,
          dueDate: automatic ? firstDate : undefined,
          installments: automatic
            ? []
            : manual.map((row) => ({ dueDate: row.dueDate, value: row.value! })),
          openingAcknowledgment: binding.openingAcknowledgment,
        }
      : null;
  const signature = JSON.stringify(body);
  const preview = useQuery({
    queryKey: ['cheque-plan-preview', body],
    enabled: !!body && binding.ready,
    queryFn: async ({ signal }) =>
      (await postTransactionInstallmentPreview(body!, undefined, { client, signal })).data,
    retry: false,
  });
  const retainedValue = {
    account,
    type,
    clientId,
    operator,
    amount,
    description,
    automatic,
    firstDate,
    count,
    rows,
  };
  const initialCandidate = JSON.stringify({
    account: '',
    type: '',
    clientId: '',
    operator: '',
    amount: emptyAmount,
    description: '',
    automatic: false,
    firstDate: today,
    count: '2',
    rows: [
      { key: 1, date: today, amount: emptyAmount },
      { key: 2, date: today, amount: emptyAmount },
    ],
  });
  const retained = useRetainedCandidate(
    'cheque-plan-input',
    retainedValue,
    JSON.stringify(retainedValue) !== initialCandidate && !command.receipt,
    !accounts.isPending && !accounts.isError && !!types.data && !types.isError,
    (value) => {
      setAccount(value.account);
      setType(value.type);
      setClientId(value.clientId);
      setOperator(value.operator);
      setAmount(value.amount);
      setDescription(value.description);
      setAutomatic(value.automatic);
      setFirstDate(value.firstDate);
      setCount(value.count);
      setRows(value.rows);
    },
    (value): value is typeof retainedValue => {
      if (!value || typeof value !== 'object') return false;
      const input = value as typeof retainedValue;
      return (
        ['account', 'type', 'clientId', 'operator', 'description', 'firstDate', 'count'].every(
          (key) => typeof input[key as keyof typeof input] === 'string',
        ) &&
        typeof input.automatic === 'boolean' &&
        typeof input.amount?.text === 'string' &&
        typeof input.amount?.accepted === 'boolean' &&
        Array.isArray(input.rows) &&
        input.rows.length >= 2 &&
        input.rows.length <= 24 &&
        input.rows.every(
          (row) =>
            typeof row.key === 'number' &&
            typeof row.date === 'string' &&
            typeof row.amount?.text === 'string' &&
            typeof row.amount?.accepted === 'boolean',
        )
      );
    },
  );
  const clearRetained = retained.clear;
  useEffect(() => {
    if (command.receipt) {
      clearRetained();
      void queries.invalidateQueries();
    }
  }, [command.receipt, clearRetained, queries]);
  const blocked =
    command.receipt !== null ||
    writesPaused ||
    command.blocked ||
    accounts.isError ||
    types.isError ||
    accounts.isPending ||
    types.isPending;
  return (
    <div className="flex flex-col gap-stack-md">
      <ScreenHeader
        context={selected ? `${selected.label} · ${today}` : `Data da filial ${today}`}
      />
      {retained.feedback}
      <ChoiceField
        label="Tipo de cheque"
        value={type}
        onChange={setType}
        disabled={blocked}
        options={(types.data?.data.items ?? [])
          .filter(
            (row) =>
              row.active &&
              row.settlementRule === 'OperatorEnteredCheque' &&
              !row.requiresTabAccountAndClient &&
              !row.systemRole,
          )
          .map((row) => ({ value: row.id, label: row.name }))}
      />
      <MoneyExpression label="Valor total" value={amount} onChange={setAmount} disabled={blocked} />
      <ChoiceField
        label="Conta"
        value={account}
        onChange={setAccount}
        disabled={blocked}
        options={accounts.options.filter((row) => row.type !== 'Tab')}
      />
      <ChoiceField
        label="Cliente"
        value={clientId}
        onChange={setClientId}
        disabled={blocked || clients.isError}
        options={(clients.data?.data.clients ?? []).map((row) => ({
          value: row.id,
          label: row.name,
        }))}
      />
      {manager && (
        <ChoiceField
          label="Registrado por"
          value={operator || self.data?.data.operatorId || ''}
          onChange={setOperator}
          options={(operators.data?.data.operators ?? []).map((row) => ({
            value: row.id,
            label: row.name,
          }))}
          disabled={blocked || operators.isError}
        />
      )}
      <TextField
        label="Descrição"
        value={description}
        onChange={setDescription}
        disabled={blocked}
      />
      <label>
        <input
          type="checkbox"
          checked={automatic}
          disabled={blocked}
          onChange={(event) => setAutomatic(event.target.checked)}
        />
        Gerar parcelas automaticamente
      </label>
      {automatic ? (
        <>
          <TextField
            label="Vencimento da primeira parcela (AAAA-MM-DD)"
            value={firstDate}
            onChange={setFirstDate}
            disabled={blocked}
          />
          <TextField
            label="Quantidade de parcelas"
            value={count}
            onChange={setCount}
            disabled={blocked}
          />
        </>
      ) : (
        <>
          {rows.map((row, index) => (
            <article key={row.key} className="rounded-panel border border-border-default p-4">
              <TextField
                label={`Vencimento da parcela ${index + 1} (AAAA-MM-DD)`}
                value={row.date}
                onChange={(date) =>
                  setRows((previous) =>
                    previous.map((item) => (item.key === row.key ? { ...item, date } : item)),
                  )
                }
                disabled={blocked}
              />
              <MoneyExpression
                label={`Valor da parcela ${index + 1}`}
                value={row.amount}
                onChange={(amount) =>
                  setRows((previous) =>
                    previous.map((item) => (item.key === row.key ? { ...item, amount } : item)),
                  )
                }
                disabled={blocked}
              />
              <Button
                variant="text"
                disabled={blocked || rows.length <= 2}
                onClick={() =>
                  setRows((previous) => previous.filter((item) => item.key !== row.key))
                }
              >
                Remover parcela {index + 1}
              </Button>
            </article>
          ))}
          <Button
            variant="secondary"
            disabled={blocked || rows.length >= 24}
            onClick={() =>
              setRows((previous) => [
                ...previous,
                {
                  key: Math.max(...previous.map((row) => row.key)) + 1,
                  date: today,
                  amount: emptyAmount,
                },
              ])
            }
          >
            Adicionar parcela
          </Button>
        </>
      )}
      {binding.form}
      {preview.isError && (
        <Notice
          kind="danger"
          title="Não foi possível preparar as parcelas."
          messages={
            'errorMessages' in preview.error ? (preview.error.errorMessages as string[]) : []
          }
        />
      )}
      {preview.data && !preview.isFetching && (
        <section>
          <h2 className="type-section-title">Parcelas calculadas pelo servidor</h2>
          {preview.data.rows.map((row) => (
            <p key={row.index}>
              {row.description} · {row.dueDate.slice(0, 10)} · {formatBrlWire(row.value)}
            </p>
          ))}
          <label>
            <input
              type="checkbox"
              checked={accepted === signature}
              onChange={(event) => setAccepted(event.target.checked ? signature : null)}
            />
            Conferi e aceito este plano de parcelas.
          </label>
        </section>
      )}
      {command.feedback}
      {command.receipt && (
        <Button
          variant="secondary"
          disabled={command.blocked || writesPaused}
          onClick={() => {
            if (!command.newIntent()) return;
            setAmount(emptyAmount);
            setAccepted(null);
            setRows([
              { key: 1, date: today, amount: emptyAmount },
              { key: 2, date: today, amount: emptyAmount },
            ]);
            retained.clear();
          }}
        >
          Preparar outro plano
        </Button>
      )}
      {command.receipt?.installments[0] && (
        <ButtonLink
          variant="text"
          href={`${base}/transacoes/${command.receipt.installments[0].id}` as never}
        >
          Abrir parcela confirmada
        </ButtonLink>
      )}
      {created.data?.data.originTransactionId && (
        <ButtonLink
          variant="text"
          href={
            `${base}/transacoes/cheque-pre-datado/${created.data.data.originTransactionId}` as never
          }
        >
          Abrir plano salvo
        </ButtonLink>
      )}
      <div className="flex flex-wrap gap-inline-md">
        <Button
          variant="secondary"
          disabled={
            blocked ||
            !body ||
            !binding.ready ||
            preview.isFetching ||
            preview.isError ||
            !preview.data ||
            accepted !== signature
          }
          onClick={() => {
            if (body && preview.data)
              void command.run({
                ...body,
                autoGenerateInstallments: false,
                dueDate: undefined,
                installmentCount: undefined,
                installments: preview.data.rows.map((row) => ({
                  dueDate: row.dueDate,
                  value: row.value,
                })),
                saveAsDraft: true,
              });
          }}
        >
          Salvar plano como rascunho
        </Button>
        <Button
          variant="primary"
          disabled={
            blocked ||
            !body ||
            !binding.ready ||
            preview.isFetching ||
            preview.isError ||
            !preview.data ||
            accepted !== signature
          }
          onClick={() => {
            if (body && preview.data)
              void command.run({
                ...body,
                autoGenerateInstallments: false,
                dueDate: undefined,
                installmentCount: undefined,
                installments: preview.data.rows.map((row) => ({
                  dueDate: row.dueDate,
                  value: row.value,
                })),
                saveAsDraft: false,
              });
          }}
        >
          Salvar plano
        </Button>
      </div>
    </div>
  );
}

export function ChequePlan({ id, today }: { id: string; today: string }) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const queries = useQueryClient();
  const plan = useGetTransactionInstallmentOriginTransactionId(id, { request: { client } });
  const self = useGetOperatorSelfContext({ request: { client } });
  const settings = useGetSetting({ request: { client } });
  const manager = snapshot.branch?.role !== 'Member';
  const [dirtyRows, setDirtyRows] = useState<Record<string, boolean>>({});
  const onDirty = useCallback(
    (row: string, dirty: boolean) =>
      setDirtyRows((previous) =>
        previous[row] === dirty ? previous : { ...previous, [row]: dirty },
      ),
    [],
  );
  const action = useSingleDispatch();
  const [confirmedMixed, setConfirmedMixed] = useState<string | null>(null);
  if (plan.isError && !plan.data)
    return (
      <Notice
        kind="danger"
        title="Não foi possível ler o plano."
        messages={plan.error.errorMessages}
        actions={
          <Button variant="secondary" onClick={() => void plan.refetch()}>
            Recarregar plano
          </Button>
        }
      />
    );
  if (!plan.data)
    return (
      <LoadingRegion
        loading
        label="Carregando plano…"
        skeleton={
          <div className="flex flex-col gap-stack-md">
            <Skeleton className="h-size-touch-target-comfortable w-full" />
            <Skeleton className="h-size-control-height w-full" />
          </div>
        }
      />
    );
  const value = plan.data.data;
  const canMutate = (row: ResponseTransactionJson) =>
    !row.generationKind &&
    !row.goLiveOpeningId &&
    row.status !== 'Cancelled' &&
    !settings.isError &&
    !settings.isFetching &&
    !!settings.data &&
    row.date.slice(0, 10) > settings.data.data.lockDate.slice(0, 10) &&
    (manager ||
      (!self.isError &&
        !self.isFetching &&
        self.data?.data.operatorId === row.recordedByOperatorId &&
        row.date.slice(0, 10) === today &&
        !!self.data?.data.availableAccounts.some(
          (account) => account.accountId === row.accountId,
        )));
  const signature = JSON.stringify(value.installments.map((row) => [row.id, row.version]));
  return (
    <section className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={`${installmentPlanStatusLabels[value.status]} · ${formatBrlWire(value.totalValue)}`}
        status={<StatusBadge domain="installment-plan-status" value={value.status} />}
      />
      <SummaryStrip label="Resumo do plano">
        <SummaryStripItem label="Total do plano" value={formatBrlWire(value.totalValue)} />
        <SummaryStripItem label="Em rascunho" value={String(value.draftCount)} />
        <SummaryStripItem label="Ativas" value={String(value.activeCount)} />
        <SummaryStripItem label="Canceladas" value={String(value.cancelledCount)} />
      </SummaryStrip>
      {plan.isError && (
        <Notice
          kind="warning"
          title="O plano não pôde ser atualizado. As decisões aguardam uma leitura válida."
          messages={plan.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void plan.refetch()}>
              Atualizar plano
            </Button>
          }
        />
      )}
      <div className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
        {value.installments.map((row, index) => (
          <article key={row.id} className="flex flex-col gap-stack-sm py-4">
            <ButtonLink
              variant="text"
              href={`/f/${snapshot.branch!.id}/transacoes/${row.id}` as never}
            >
              Parcela {index + 1}: {row.dueDate.slice(0, 10)} · {formatBrlWire(row.value)} ·{' '}
              {row.status}
            </ButtonLink>
            <PlanRowEditor
              row={row}
              onDirty={onDirty}
              stale={plan.isError || plan.isFetching}
              permitted={canMutate(row)}
            />
          </article>
        ))}
      </div>
      {value.status === 'Mixed' && (
        <label>
          <input
            type="checkbox"
            checked={confirmedMixed === signature}
            onChange={(event) => setConfirmedMixed(event.target.checked ? signature : null)}
          />
          Confirmo a finalização de todas as parcelas restantes exibidas.
        </label>
      )}
      {action.feedback}
      {action.uncertain && (
        <Button
          variant="secondary"
          disabled={plan.isError || plan.isFetching}
          onClick={() =>
            void action.reconcile(async () => {
              const current = await getTransactionInstallmentOriginTransactionId(id, { client });
              queries.setQueryData(plan.queryKey, current);
              setConfirmedMixed(null);
              return true;
            })
          }
        >
          Conferir situação atual das parcelas sem repetir a finalização
        </Button>
      )}
      <div>
        <Button
          variant="primary"
          disabled={
            value.installments.some((row) => row.status === 'Draft' && !canMutate(row)) ||
            Object.values(dirtyRows).some(Boolean) ||
            plan.isError ||
            plan.isFetching ||
            action.blocked ||
            !value.draftCount ||
            (value.status === 'Mixed' && confirmedMixed !== signature)
          }
          onClick={async () => {
            if (
              await action.run((options) =>
                postTransactionInstallmentOriginTransactionIdFinalize(
                  id,
                  {
                    installments: value.installments
                      .filter((row) => row.status === 'Draft')
                      .map((row) => ({ transactionId: row.id, version: row.version })),
                    confirmMixedPlan: confirmedMixed === signature,
                  },
                  options,
                ),
              )
            )
              await queries.invalidateQueries();
          }}
        >
          Finalizar plano
        </Button>
      </div>
    </section>
  );
}

function PlanRowEditor({
  row,
  onDirty,
  stale,
  permitted,
}: {
  row: ResponseTransactionJson;
  onDirty: (id: string, dirty: boolean) => void;
  stale: boolean;
  permitted: boolean;
}) {
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const action = useSingleDispatch();
  const [draft, setDraft] = useState({
    description: row.description ?? '',
    dueDate: row.dueDate.slice(0, 10),
    clientId: row.clientId,
    transactionTime: row.transactionTime,
  });
  const [baseline, setBaseline] = useState(JSON.stringify(draft));
  const [version, setVersion] = useState(row.version);
  const [lastRead, setLastRead] = useState(row.version);
  const dirty = JSON.stringify(draft) !== baseline;
  useEffect(() => {
    onDirty(row.id, dirty || action.blocked);
  }, [row.id, dirty, action.blocked, onDirty]);
  if (lastRead !== row.version) {
    setLastRead(row.version);
    if (!dirty) {
      const fresh = {
        description: row.description ?? '',
        dueDate: row.dueDate.slice(0, 10),
        clientId: row.clientId,
        transactionTime: row.transactionTime,
      };
      setDraft(fresh);
      setBaseline(JSON.stringify(fresh));
      setVersion(row.version);
    }
  }
  return (
    <>
      <TextField
        label="Descrição desta parcela"
        value={draft.description}
        onChange={(description) => setDraft((previous) => ({ ...previous, description }))}
        disabled={stale || action.blocked || !permitted}
      />
      <TextField
        label="Vencimento desta parcela (AAAA-MM-DD)"
        value={draft.dueDate}
        onChange={(dueDate) => setDraft((previous) => ({ ...previous, dueDate }))}
        disabled={stale || action.blocked || !permitted}
      />
      {action.feedback}
      {(action.uncertain || action.failure?.kind === 'conflict') && (
        <Notice kind="warning" title="Confira a parcela antes de preparar outra correção.">
          <p>
            Servidor: {row.description ?? 'sem descrição'} · {row.dueDate.slice(0, 10)}
          </p>
          <p>
            Seus valores: {draft.description || 'sem descrição'} · {draft.dueDate}
          </p>
          <Button
            variant="secondary"
            disabled={stale || !permitted}
            onClick={() =>
              void action.reconcile(async () => {
                const current = await getTransactionTransactionId(row.id, { client });
                setVersion(current.data.version);
                await queries.invalidateQueries();
                return true;
              })
            }
          >
            Conferi os valores atuais; preparar nova correção da parcela
          </Button>
        </Notice>
      )}
      <div className="flex flex-wrap gap-inline-md">
        <Button
          variant="secondary"
          disabled={stale || action.blocked || !dirty || !permitted}
          onClick={async () => {
            const sent = draft;
            const result = await action.run((options) =>
              putTransactionTransactionId(
                row.id,
                sent,
                { 'If-Match': toIfMatch(version) },
                options,
              ),
            );
            if (result) {
              setVersion(result.data.version);
              setBaseline(JSON.stringify(sent));
              await queries.invalidateQueries();
            }
          }}
        >
          Salvar esta parcela
        </Button>
        <Button
          variant="text"
          disabled={action.blocked || !dirty}
          onClick={() => {
            setDraft(JSON.parse(baseline) as typeof draft);
          }}
        >
          Descartar alterações desta parcela
        </Button>
      </div>
    </>
  );
}
