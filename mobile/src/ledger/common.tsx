import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ApiError,
  getAccount,
  getCategory,
  getClient,
  getOperator,
  getTransactionType,
  type ResponseClientJson,
  type ResponseOperatorJson,
} from '@loto/api';
import { useSession, useScopedApiClient } from '@/session/provider';
import { statementAllowed } from '@/admin/clients';
import { secureUuid } from '@/storage/native';
import { FinancialOperation, type FinancialIntent, type OperationRecord } from '@/data/operations';
import type { ActionFailure } from '@/data/failures';
import { flight as formFlight, UnsealedError, type SentText } from '@/data/sent-text';
import { lineOf } from '@/data/draft-slot';
import type { ScopedDeviceStore, StorageScope } from '@/storage/scoped';
import { Button, Checkbox, Notice, RadioGroup, Radio, Skeleton, UncertainNotice } from '@/ui';
import { errorMessages, useTimeReadsAllowed } from '@/time/common';
import {
  branchAccounts,
  memberAccounts,
  withDirection,
  type AccountOption,
  type TypeWithDirection,
} from './contracts';

export { errorMessages };
/** Branch reads wait for verified authority, connection and foreground (same gate as M5/M9). */
export const useLedgerReads = useTimeReadsAllowed;
export const elevated = (role: string | undefined) => role === 'Manager' || role === 'Admin';

/* Lookups -------------------------------------------------------------------------------------- */

/** Types with their category direction (any branch role). */
export function useTypes() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const reads = useLedgerReads();
  return useQuery({
    queryKey: ['ledger', snapshot.scope, 'types'],
    queryFn: async ({ signal }) => {
      const [types, categories] = await Promise.all([
        getTransactionType({ client, signal }),
        getCategory({ client, signal }),
      ]);
      return withDirection(types.data.items, categories.data.items) as TypeWithDirection[];
    },
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
}
/**
 * Accounts the caller may name: a Member's explicit grants (self-context, re-read by the shell on
 * entry), Manager/Admin the branch accounts (`GET /account` is Manager/Admin only).
 */
export interface Lookup<T> {
  readonly status: 'pending' | 'error' | 'success';
  readonly data: T | undefined;
  readonly error: unknown;
  readonly refetch: () => unknown;
}
export function useAccounts(): Lookup<AccountOption[]> {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const reads = useLedgerReads();
  const manage = elevated(snapshot.branch?.role);
  const branch = useQuery({
    queryKey: ['ledger', snapshot.scope, 'accounts'],
    queryFn: async ({ signal }) =>
      branchAccounts((await getAccount({ client, signal })).data.accounts),
    enabled: reads && manage,
    retry: false,
    staleTime: 0,
  });
  if (manage)
    return {
      status: branch.status,
      data: branch.data,
      error: branch.error,
      refetch: branch.refetch,
    };
  return {
    status:
      snapshot.selfStatus === 'ready'
        ? 'success'
        : snapshot.selfStatus === 'failed'
          ? 'error'
          : 'pending',
    data: snapshot.selfStatus === 'ready' ? memberAccounts(snapshot.selfContext) : undefined,
    error: snapshot.selfStatus === 'failed' ? new Error(snapshot.selfMessages.join(' ')) : null,
    refetch: () => engine.recheckSelfContext(),
  };
}
export function useClients(enabled = true) {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const reads = useLedgerReads();
  return useQuery({
    queryKey: ['ledger', snapshot.scope, 'clients'],
    queryFn: async ({ signal }) =>
      (await getClient({ client, signal })).data.clients as ResponseClientJson[],
    enabled: reads && enabled,
    retry: false,
    staleTime: 0,
  });
}
/** `GET /operator` is Manager/Admin only: Members never ask for it. */
export function useOperators() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const reads = useLedgerReads();
  return useQuery({
    queryKey: ['ledger', snapshot.scope, 'operators'],
    queryFn: async ({ signal }) =>
      (await getOperator({ client, signal })).data.operators as ResponseOperatorJson[],
    enabled: reads && elevated(snapshot.branch?.role),
    retry: false,
    staleTime: 0,
  });
}

/* Durable financial intent ---------------------------------------------------------------------- */

export type IntentState =
  | { readonly phase: 'checking' }
  | { readonly phase: 'idle' }
  | { readonly phase: 'sending' }
  | { readonly phase: 'confirmed'; readonly data: unknown; readonly cleared: boolean }
  | { readonly phase: 'refused'; readonly failure: ActionFailure }
  | { readonly phase: 'uncertain'; readonly failure: ActionFailure | null }
  | { readonly phase: 'reconcile' }
  | { readonly phase: 'unresolved' }
  | { readonly phase: 'storage' }
  | { readonly phase: 'retained'; readonly record: OperationRecord };

type Outcome = Awaited<ReturnType<FinancialOperation['submit']>>;
/**
 * What becomes of the text a command was sent from: registered, it goes; refused or never sent, it is
 * unsent again; unknown (or another command of the form on the way, or the session changed after the
 * request left), it stays marked as sent. The same request as an unknown one stays marked too.
 */
function textAfter(text: SentText | undefined, outcome: Outcome) {
  if (!text) return;
  if (outcome.kind === 'confirmed') text.forget();
  else if (outcome.kind === 'failed') {
    if (outcome.failure.kind !== 'uncertain' && !outcome.record.everUncertain) text.unseal();
  } else if (!['in-flight', 'cancelled', 'reconcile'].includes(outcome.kind)) text.unseal();
}
/**
 * The commands still on the way, by form and session scope: a screen opened again before the answer
 * waits for that same answer. Called unknown meanwhile, a command that was then confirmed would leave
 * what was typed for it to be offered, and sent, once more.
 */
const onTheWay = new WeakMap<ScopedDeviceStore, Map<string, Promise<Outcome | null>>>();
const commandsOf = (store: ScopedDeviceStore) => {
  const commands = onTheWay.get(store) ?? new Map<string, Promise<Outcome | null>>();
  onTheWay.set(store, commands);
  return commands;
};
function shared(store: ScopedDeviceStore, owner: string, command: Promise<Outcome>) {
  const commands = commandsOf(store);
  const ending = command.catch(() => null);
  commands.set(owner, ending);
  void ending.then(() => {
    if (commands.get(owner) === ending) commands.delete(owner);
  });
  return command;
}

/**
 * One durable, contract-idempotent financial command per form resource (M2 `FinancialOperation`):
 * the exact request bytes, key and scope are persisted before dispatch; an unknown outcome is
 * verified only by an explicit identical retry inside the server's replay window; a changed
 * request is blocked until the earlier one is reconciled. Nothing here ever retries on its own.
 */
export function useFinancialIntent(
  resource: string,
  /** Runs once per confirmed outcome — from the first send or from an explicit verification. */
  onConfirmed?: (data: unknown) => void | Promise<void>,
  /** A screen that offers further commands (the cheque card) returns to idle after a confirmation. */
  repeatable = false,
) {
  const { engine, store, drafts, snapshot } = useSession();
  const confirmedHandler = useRef(onConfirmed);
  useEffect(() => {
    confirmedHandler.current = onConfirmed;
  }, [onConfirmed]);
  const scope = snapshot.scope;
  const owner = `${resource}:${scope}`;
  // The resource and scope the screen shows now: an outcome that arrives after it moved on (another
  // import, another record) is not its own. The device record keeps what its own resource needs.
  const shown = useRef(owner);
  useEffect(() => {
    shown.current = owner;
  }, [owner]);
  // State belongs to one resource and scope: anything else reads as still checking.
  const [stored, setStored] = useState<{ owner: string; state: IntentState }>({
    owner,
    state: { phase: 'checking' },
  });
  const state: IntentState = useMemo(
    () => (stored.owner === owner ? stored.state : { phase: 'checking' }),
    [stored, owner],
  );
  const setState = useCallback((next: IntentState) => setStored({ owner, state: next }), [owner]);
  /** The resource whose last command was held back: nothing of it left, and another's says nothing. */
  const [paused, setPaused] = useState<string | null>(null);
  const controller = useRef<FinancialOperation | null>(null);
  /** The resource whose command is being sent: a second press of the same one sends nothing. */
  const flight = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Where the form's operation and its text are kept on the device. */
  const storageRef = useRef<StorageScope | null>(null);
  /** What an earlier visit's command, still on the way when this one began, does once it ends. */
  const settling = useRef<(outcome: Outcome) => Promise<void>>(async () => undefined);
  useEffect(() => {
    let active = true;
    controller.current = null;
    void (async () => {
      const storage = await store.scope(scope);
      const operation = new FinancialOperation(engine, store, storage, resource, secureUuid);
      storageRef.current = storage;
      const going = commandsOf(store).get(owner);
      if (going && active) {
        setState({ phase: 'sending' });
        // One of this visit's own ends where it was sent.
        if (flight.current === owner) {
          controller.current = operation;
          return;
        }
        const outcome = await going;
        if (!active) return;
        if (outcome?.kind === 'confirmed' || outcome?.kind === 'failed') {
          controller.current = operation;
          await settling.current(outcome);
          return;
        }
      }
      const found = await operation.inspect();
      if (!active) return;
      controller.current = operation;
      if (found.status === 'corrupt') setState({ phase: 'storage' });
      else if (found.status === 'found')
        setState(
          found.unknown
            ? { phase: 'uncertain', failure: null }
            : { phase: 'retained', record: found.record },
        );
      else setState({ phase: 'idle' });
    })().catch(() => {
      if (active) setState({ phase: 'storage' });
    });
    return () => {
      active = false;
    };
  }, [engine, store, resource, scope, owner, setState, attempt]);
  const apply = useCallback(
    (outcome: Outcome, previous: IntentState) => {
      switch (outcome.kind) {
        case 'confirmed':
          return setState({
            phase: 'confirmed',
            data: outcome.data,
            cleared: outcome.deviceRecordCleared,
          });
        case 'failed':
          // Once its outcome was unknown, a refused verification proves nothing (the server can refuse
          // a retry, for its rate limit or the session, before it looks the key up): it stays unknown.
          return setState(
            outcome.failure.kind === 'uncertain' || outcome.record.everUncertain
              ? { phase: 'uncertain', failure: outcome.failure }
              : { phase: 'refused', failure: outcome.failure },
          );
        case 'paused':
          setPaused(owner);
          return setState(previous);
        case 'in-flight':
          return setState(previous);
        case 'nothing-to-retry':
          return setState({ phase: 'idle' });
        case 'storage-unreadable':
          return setState({ phase: 'storage' });
        case 'reconcile':
          return setState({ phase: 'reconcile' });
        case 'unresolved':
          return setState({ phase: 'unresolved' });
        case 'cancelled':
          return setState({ phase: 'idle' });
      }
    },
    [setState, owner],
  );
  const settle = useCallback(
    async (outcome: Outcome, previous: IntentState) => {
      apply(outcome, previous);
      if (outcome.kind !== 'confirmed') return;
      await confirmedHandler.current?.((outcome.data as { data: unknown }).data);
      if (repeatable && shown.current === owner) setState({ phase: 'idle' });
    },
    [apply, owner, repeatable, setState],
  );
  useEffect(() => {
    settling.current = (outcome) => settle(outcome, { phase: 'idle' });
  }, [settle]);
  const run = useCallback(
    async (intent: FinancialIntent | null, text?: SentText) => {
      const operation = controller.current;
      if (!operation) return null;
      const previous = state;
      if (previous.phase === 'sending' || previous.phase === 'confirmed') return null;
      if (flight.current === owner) return null;
      flight.current = owner;
      setPaused(null);
      setState({ phase: 'sending' });
      /** The text's request left: a later visit of the form waits for it until it comes back. */
      let departed = false;
      // Every request of the form, the first one or a verification, from any visit: on the way until
      // it is answered and the form's text is settled; another visit takes nothing of it back meanwhile.
      const form = formFlight(engine, resource);
      form.depart();
      try {
        // On the way from now until it is answered: another visit takes nothing of this form back.
        if (intent && text) {
          text.depart();
          departed = true;
        }
        // On the way for every other visit from its start, its text's mark included: a visit opened
        // meanwhile waits for it and sends nothing of its own until it ends.
        const outcome = await shared(
          store,
          owner,
          (async () => {
            // Nothing leaves while an unsent copy of what is sent could stay on the device.
            if (intent && text && !(await text.seal())) throw new UnsealedError();
            return intent
              ? operation.submit({ ...intent, textId: text?.id })
              : operation.verifyAndRetry();
          })(),
        );
        textAfter(intent ? text : undefined, outcome);
        // Registered, by this attempt or a verification: the form's text marked by this operation's
        // send goes; a text marked by another send, or not marked, stays.
        // On the form's line, asked now: a visit opened meanwhile reads the form after it. The answer
        // is shown without waiting for it, nor for what the line still writes before it.
        const storage = storageRef.current;
        const textId = outcome.kind === 'confirmed' ? outcome.textId : null;
        if (textId && storage)
          void lineOf(store, resource)
            .queue(() => drafts.forgetMarked(storage, resource, textId))
            .catch(() => undefined);
        if (engine.getSnapshot().scope !== scope || shown.current !== owner) return null;
        await settle(outcome, previous);
        return outcome;
      } catch (error) {
        // Thrown before the request left (its shape, or the device record); after it, only a session
        // change throws, and then the device keeps it marked.
        if (intent) text?.unseal();
        if (shown.current !== owner) return null;
        const reason = error instanceof Error ? error.message : 'Pedido inválido.';
        // A verification the device could not make sends nothing and proves nothing: the original
        // outcome stays unknown, and so does the way to verify it.
        if (!intent || ['uncertain', 'unresolved', 'reconcile'].includes(previous.phase)) {
          setState(
            previous.phase === 'unresolved' || previous.phase === 'reconcile'
              ? previous
              : {
                  phase: 'uncertain',
                  failure: {
                    kind: 'not-sent',
                    messages: [reason],
                    recovery: 'Nada foi enviado agora.',
                    retryAfter: null,
                  },
                },
          );
          return null;
        }
        // A request that fails structural/privacy validation, or whose text could not be marked, is
        // never sent.
        setState({
          phase: 'refused',
          failure: {
            kind: 'not-sent',
            messages: [reason],
            recovery:
              error instanceof UnsealedError
                ? 'O que você digitou continua na tela.'
                : 'Nada foi enviado.',
            retryAfter: null,
          },
        });
        return null;
      } finally {
        if (departed) text?.land();
        form.land();
        if (flight.current === owner) flight.current = null;
      }
    },
    [engine, store, drafts, resource, scope, owner, state, setState, settle],
  );
  return {
    state,
    paused: paused === owner,
    /** True while nothing may be sent: in flight, confirmed, unknown or awaiting reconciliation. */
    blocked:
      snapshot.writesPaused ||
      [
        'checking',
        'sending',
        'confirmed',
        'uncertain',
        'reconcile',
        'unresolved',
        'storage',
      ].includes(state.phase),
    /** Sends `intent`, typed as `text` (marked as sent on the device first, see `SentText`). */
    submit: (intent: FinancialIntent, text?: SentText) => run(intent, text),
    /** Explicit verification of an unknown outcome: the identical bytes and key, once. */
    retry: () => run(null),
    /** Reads the kept operation again after the device could not read it. */
    recheck: () => {
      setState({ phase: 'checking' });
      setAttempt((n) => n + 1);
    },
    /** Start a new operation after a confirmed one (the receipt stays with the caller). */
    reset: () => setState({ phase: 'idle' }),
    /**
     * Explicit discard after the person checked the outcome themselves (supported read or the
     * person's own confirmation). Never dispatches; refused while the record changed or in flight.
     */
    discard: async (outcome: 'confirmed' | 'not-executed') => {
      const operation = controller.current;
      if (!operation) return 'unresolved' as const;
      const form = formFlight(engine, resource);
      form.depart();
      let result: Awaited<ReturnType<typeof operation.discardAfterReconciliation>>;
      try {
        // The send whose mark the form's text carries, for the operation being discarded.
        const kept = await operation.inspect().catch(() => null);
        const textId = kept?.status === 'found' ? (kept.record.textId ?? null) : null;
        result = await operation.discardAfterReconciliation(async () => outcome, true);
        // What the person found decides the text marked by that send: registered, it goes; not
        // registered, it is unsent again.
        // On the form's line: a visit opened meanwhile reads the form after it.
        const storage = storageRef.current;
        if (result === 'discarded' && storage && textId)
          await lineOf(store, resource)
            .queue<unknown>(() =>
              outcome === 'confirmed'
                ? drafts.forgetMarked(storage, resource, textId)
                : drafts.unmarkMarked(storage, resource, textId),
            )
            .catch(() => undefined);
      } finally {
        form.land();
      }
      if (shown.current !== owner) return result;
      if (result === 'discarded' || result === 'nothing-to-discard') setState({ phase: 'idle' });
      return result;
    },
  };
}
export type Intent = ReturnType<typeof useFinancialIntent>;
/** True while a durable intent still owns the form (sent, unknown or awaiting reconciliation). */
export const intentBusy = (intent: Intent) =>
  intent.state.phase === 'sending' || intent.state.phase === 'checking';
/**
 * What closes the form's own fields: its command is on the way, or its outcome is not known. What
 * was typed meanwhile would be dropped with the form once the command is confirmed.
 */
export const intentLocked = (intent: Intent) =>
  intentBusy(intent) || ['uncertain', 'unresolved', 'reconcile'].includes(intent.state.phase);

/**
 * Verbatim refusal, unknown outcome, replay-window expiry and changed-input blocks for one durable
 * intent. A definite refusal keeps the typed input; an unknown one keeps the exact request.
 */
export function IntentNotices({
  intent,
  testID,
  verify,
  onDiscarded,
  blocked = false,
}: {
  intent: Intent;
  testID: string;
  /**
   * Nothing may be sent from where this operation belongs (its transaction's cancellation is on its
   * way or unknown, say): its verification, which sends it again, is closed too.
   */
  blocked?: boolean;
  /** The kept operation was discarded: what the person found on the server. */
  onDiscarded?: (found: 'confirmed' | 'not-executed') => void;
  /** Where the person can check the supported resource (list, statement, plan) themselves. */
  verify?: ReactNode;
}) {
  const [reconciled, setReconciled] = useState<'confirmed' | 'not-executed' | null>(null);
  const [checked, setChecked] = useState(false);
  const [discardState, setDiscardState] = useState<string | null>(null);
  const { state } = intent;
  const paused = intent.paused ? (
    <Notice kind="warning" title="Envios pausados até a sessão ser verificada. Nada foi enviado." />
  ) : null;
  if (state.phase === 'checking')
    return <Skeleton label="Conferindo operações guardadas neste dispositivo…" />;
  if (state.phase === 'storage')
    return (
      <Notice
        kind="danger"
        testID={`${testID}-storage`}
        title="Não foi possível ler a operação guardada neste dispositivo."
        body="Nada será enviado até a leitura funcionar."
        actions={
          <Button
            label="Ler de novo"
            variant="secondary"
            testID={`${testID}-storage-retry`}
            onPress={intent.recheck}
          />
        }
      />
    );
  if (state.phase === 'refused')
    return (
      <>
        {paused}
        <Notice
          kind="danger"
          testID={`${testID}-refused`}
          title={
            state.failure.kind === 'not-sent'
              ? 'Não foi enviado.'
              : state.failure.kind === 'conflict'
                ? 'O servidor recusou: os dados mudaram.'
                : 'O servidor não aceitou a operação.'
          }
          body={`${state.failure.recovery || 'O que você digitou continua na tela.'}${state.failure.retryAfter ? ` Tente de novo depois de ${state.failure.retryAfter} s.` : ''}`}
          messages={state.failure.messages}
        />
      </>
    );
  if (state.phase === 'uncertain')
    return (
      <>
        {paused}
        <UncertainNotice
          testID={`${testID}-uncertain`}
          messages={[
            ...(state.failure?.kind === 'not-sent'
              ? [
                  'A verificação não saiu deste dispositivo: nada foi enviado agora, e o resultado da operação original continua desconhecido.',
                ]
              : state.failure && state.failure.kind !== 'uncertain'
                ? [
                    'A verificação foi recusada; o resultado da operação original continua desconhecido.',
                  ]
                : []),
            ...(state.failure?.messages ?? []),
            ...(state.failure?.retryAfter
              ? [`Verifique de novo depois de ${state.failure.retryAfter} s.`]
              : []),
          ]}
          recovery={
            <>
              <Button
                label="Verificar e tentar novamente"
                testID={`${testID}-retry`}
                disabled={blocked}
                onPress={() => void intent.retry()}
              />
              {verify}
            </>
          }
        />
      </>
    );
  if (state.phase === 'unresolved' || state.phase === 'retained')
    return (
      <Notice
        kind="warning"
        testID={`${testID}-unresolved`}
        title={
          state.phase === 'unresolved'
            ? 'Há uma operação anterior sem confirmação para este formulário.'
            : 'Há uma operação recusada guardada para este formulário.'
        }
        body={
          state.phase === 'unresolved'
            ? 'Os dados mudaram desde o envio sem resposta. Verifique a operação anterior antes de enviar outra; nada novo foi enviado.'
            : 'Nada dela foi registrado. Envie os dados corrigidos para substituí-la.'
        }
        actions={
          state.phase === 'unresolved' ? (
            <Button
              label="Verificar a operação anterior"
              testID={`${testID}-verify-previous`}
              disabled={blocked}
              onPress={() => void intent.retry()}
            />
          ) : undefined
        }
      />
    );
  if (state.phase === 'reconcile')
    return (
      <Notice
        kind="warning"
        testID={`${testID}-reconcile`}
        title="A operação anterior não pode mais ser verificada automaticamente."
        body="O prazo de repetição segura passou ou o horário do servidor não pôde ser confirmado. Confira no servidor se ela foi registrada; nada será reenviado."
        actions={
          <>
            {verify}
            <RadioGroup
              accessibilityLabel="O que você conferiu?"
              value={reconciled}
              onValueChange={(value) => setReconciled(value as 'confirmed' | 'not-executed')}
            >
              <Radio value="confirmed" label="Ela foi registrada" />
              <Radio value="not-executed" label="Ela não foi registrada" />
            </RadioGroup>
            <Checkbox
              label="Conferi no servidor e quero descartar a operação guardada"
              checked={checked}
              onCheckedChange={setChecked}
            />
            <Button
              label="Descartar operação guardada"
              variant="secondary"
              testID={`${testID}-discard`}
              disabled={!checked || !reconciled}
              onPress={() =>
                void intent.discard(reconciled!).then((result) => {
                  setDiscardState(result);
                  if (result === 'discarded') onDiscarded?.(reconciled!);
                })
              }
            />
            {discardState && discardState !== 'discarded' ? (
              <Notice kind="warning" title="A operação guardada não pôde ser descartada agora." />
            ) : null}
          </>
        }
      />
    );
  return paused;
}

/** Why a read without server messages failed, in words (the server's own messages win). */
export function failureCause(error: unknown): string | undefined {
  if (!(error instanceof ApiError) || error.errorMessages.length) return undefined;
  switch (error.kind) {
    case 'network':
      return 'Sem conexão com o servidor.';
    case 'timeout':
      return 'O servidor demorou para responder.';
    case 'invalid-response':
      return 'O servidor respondeu de forma inesperada.';
    case 'invalid-request':
      return 'O pedido não pôde ser montado com estes dados.';
    case 'token-provider':
      return 'A sessão está sendo verificada.';
    case 'http':
      return `O servidor recusou (código ${error.status}).`;
    default:
      return undefined;
  }
}

/**
 * Statement/payment access (Manager/Admin or a Member's explicit Tab grant), decided from completed
 * authority reads only: while self-context is being re-checked the last decision stands, so an
 * in-flight operation's screen is not torn down and rebuilt mid-send. A completed check that
 * removes the grant still closes the screen. Null until the first decision.
 */
export function useStatementAccess(): boolean | null {
  const { snapshot } = useSession();
  const settled =
    snapshot.branch?.role !== 'Member' ||
    snapshot.selfStatus === 'ready' ||
    snapshot.selfStatus === 'failed';
  const decision = settled ? statementAllowed(snapshot) : null;
  const [last, setLast] = useState<boolean | null>(decision);
  if (decision !== null && decision !== last) setLast(decision);
  return decision ?? last;
}

/* Preview -------------------------------------------------------------------------------------- */

/**
 * A hypothetical server preview keyed by the immutable request signature: debounced, cancelled
 * when the signature changes, and never shown for another signature. It never blocks a write and
 * never saves anything; a failure shows no blocking state.
 */
export function usePreview<T>(
  kind: string,
  signature: string | null,
  send: (signal: AbortSignal) => Promise<T>,
  delayMs = 450,
) {
  const { snapshot } = useSession();
  const reads = useLedgerReads();
  const [settled, setSettled] = useState<string | null>(null);
  const latest = useRef(send);
  useEffect(() => {
    latest.current = send;
  }, [send]);
  useEffect(() => {
    if (signature === null) return;
    const timer = setTimeout(() => setSettled(signature), delayMs);
    return () => clearTimeout(timer);
  }, [signature, delayMs]);
  const query = useQuery({
    queryKey: ['ledger', snapshot.scope, 'preview', kind, settled],
    queryFn: ({ signal }) => latest.current(signal),
    enabled: reads && settled !== null && settled === signature,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const current = settled !== null && settled === signature;
  // A cancelled request (scope pause, re-check, focus change) or one that waited on a session
  // re-verification is not a failed preview: ask again for the same signature once reads resume.
  const cancelled =
    current &&
    ((query.error instanceof ApiError &&
      (query.error.kind === 'aborted' || query.error.kind === 'token-provider')) ||
      (query.error instanceof Error && query.error.name === 'AbortError'));
  const { refetch, isFetching } = query;
  useEffect(() => {
    if (cancelled && reads && !isFetching) void refetch();
  }, [cancelled, reads, isFetching, refetch]);
  return {
    pending: signature !== null && (!current || query.isFetching || cancelled),
    data: current ? query.data : undefined,
    error: current && !cancelled ? query.error : null,
  };
}
