'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiRequestOptions } from '@loto/api';
import { useIdempotentOperation } from '@/client/mutations/use-idempotent-operation';
import { classifyMutationError, type MutationFailure } from '@/client/mutations/classify';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { scopeExitEvent, useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { Notice, ErrorSummary } from '@/components/ui/notice';

/** One durable intent. Confirmed receipts remain visible independently of subsequent reads. */
export function useFinancialCommand<P, R>(
  context: string,
  send: (payload: P, key: string, options: ApiRequestOptions) => Promise<R>,
  onConfirmed?: (receipt: R) => void,
) {
  const { writesPaused } = useSession();
  const queries = useQueryClient();
  const [receipt, setReceipt] = useState<R | null>(null);
  const [messages, setMessages] = useState<readonly string[]>([]);
  const [failed, setFailed] = useState(false);
  const [failureCount, setFailureCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const confirmedIntent = useRef<{ json: string; result: R } | null>(null);
  const operation = useIdempotentOperation<P, R>({ context, operation: context, send });
  async function run(payload?: P): Promise<R | null> {
    if (running.current || writesPaused) return null;
    const json = payload === undefined ? operation.record?.payloadJson : JSON.stringify(payload);
    if (json && confirmedIntent.current?.json === json) return confirmedIntent.current.result;
    running.current = true;
    setBusy(true);
    try {
      const result =
        payload === undefined ? await operation.verifyAndRetry() : await operation.submit(payload);
      if (result.kind === 'confirmed') {
        if (json) confirmedIntent.current = { json, result: result.result };
        setReceipt(result.result);
        onConfirmed?.(result.result);
        operation.discard();
        setMessages([]);
        setFailed(false);
        // Explicit recovery uses this same path, independently of the original
        // button callback. Preserve the receipt while authoritative reads refresh.
        void queries.invalidateQueries();
        return result.result;
      }
      if (result.kind === 'failed') {
        setFailureCount((value) => value + 1);
        setFailed(true);
        setMessages('messages' in result.failure ? result.failure.messages : []);
        if (result.failure.kind !== 'uncertain' && !result.record?.everUncertain)
          operation.discard();
      }
      return null;
    } catch {
      setFailureCount((value) => value + 1);
      setFailed(true);
      setMessages([]);
      return null;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return {
    run,
    newIntent() {
      if (
        running.current ||
        writesPaused ||
        !operation.ready ||
        operation.record ||
        operation.storageProblem
      )
        return false;
      confirmedIntent.current = null;
      setReceipt(null);
      setFailed(false);
      setMessages([]);
      return true;
    },
    inFlight: busy,
    receipt,
    blocked:
      busy ||
      writesPaused ||
      !operation.ready ||
      operation.record !== null ||
      operation.storageProblem !== null,
    feedback: (
      <>
        {receipt !== null && <Notice kind="success" title="Operação confirmada." />}
        {messages.length > 0 && (
          <ErrorSummary
            key={failureCount}
            title="Não foi possível concluir a ação."
            items={messages.map((message) => ({ message }))}
          />
        )}
        {failed && messages.length === 0 && !operation.record && (
          <ErrorSummary
            key={failureCount}
            items={[]}
            title="Não foi possível concluir a ação. Verifique a conexão e tente novamente."
          />
        )}
        {operation.record && (
          <Notice kind="warning" title="Resultado não confirmado">
            <p>
              Os dados da tentativa estão guardados. Verifique a operação original antes de
              registrar outra.
            </p>
            <Button variant="secondary" disabled={busy} onClick={() => void run()}>
              Verificar e tentar novamente
            </Button>
            <p>
              Enquanto o resultado da tentativa não for confirmado, este formulário não registra
              outra operação. Se a janela de recuperação não puder ser verificada, confira a origem
              com a gerência.
            </p>
          </Notice>
        )}
        {operation.storageProblem && (
          <Notice kind="warning" title="Não foi possível ler o registro de recuperação.">
            <Button variant="secondary" onClick={operation.retryStorage}>
              Verificar armazenamento
            </Button>
          </Notice>
        )}
        {!operation.durable && (
          <Notice
            kind="warning"
            title="O registro de recuperação não está salvo neste dispositivo."
          />
        )}
      </>
    ),
  };
}

/** Commands without an idempotency contract are never resent, including after a lost response. */
export function useSingleDispatch() {
  const session = useSession();
  const client = useScopedApiClient();
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const uncertainRef = useRef(false);
  const [confirmed, setConfirmed] = useState(false);
  const [failure, setFailure] = useState<MutationFailure | null>(null);
  const [failureCount, setFailureCount] = useState(0);
  const [messages, setMessages] = useState<readonly string[]>([]);
  const active = useRef(true);
  const running = useRef(false);
  const paused = useRef(session.writesPaused);
  useEffect(() => {
    paused.current = session.writesPaused;
  }, [session.writesPaused]);
  useEffect(() => {
    active.current = true;
    const exit = () => {
      active.current = false;
    };
    window.addEventListener(scopeExitEvent, exit);
    return () => {
      active.current = false;
      window.removeEventListener(scopeExitEvent, exit);
    };
  }, []);
  return {
    blocked: busy || uncertain || session.writesPaused,
    uncertain,
    inFlight: busy,
    failure,
    async reconcile(verify: () => Promise<boolean>): Promise<boolean> {
      if (!active.current || running.current || paused.current) return false;
      running.current = true;
      setBusy(true);
      try {
        if (!(await verify()) || !active.current || paused.current) return false;
        uncertainRef.current = false;
        setUncertain(false);
        setFailure(null);
        setMessages([]);
        return true;
      } catch {
        return false;
      } finally {
        running.current = false;
        if (active.current) setBusy(false);
      }
    },
    async run<R>(send: (options: ApiRequestOptions) => Promise<R>): Promise<R | null> {
      if (!active.current || running.current || uncertainRef.current || paused.current) return null;
      running.current = true;
      setBusy(true);
      setMessages([]);
      try {
        const result = await send({ client });
        if (active.current) {
          setConfirmed(true);
          setFailure(null);
        }
        return active.current ? result : null;
      } catch (error) {
        if (active.current) {
          const failure = classifyMutationError(error);
          setFailureCount((value) => value + 1);
          setFailure(failure);
          setMessages('messages' in failure ? failure.messages : []);
          setUncertain(failure.kind === 'uncertain');
          uncertainRef.current = failure.kind === 'uncertain';
        }
        return null;
      } finally {
        running.current = false;
        if (active.current) setBusy(false);
      }
    },
    feedback: (
      <>
        {confirmed && <Notice kind="success" title="Operação confirmada." />}
        {messages.length > 0 && (
          <ErrorSummary
            key={failureCount}
            title="A ação não foi confirmada."
            items={messages.map((message) => ({ message }))}
          />
        )}
        {failure && failure.kind !== 'uncertain' && messages.length === 0 && (
          <ErrorSummary
            key={failureCount}
            items={[]}
            title="Não foi possível concluir a ação. Verifique a conexão e tente novamente."
          />
        )}
        {uncertain && (
          <Notice kind="warning" title="Resultado não confirmado">
            <p>Esta ação não será repetida. Recarregue e confira o histórico antes de continuar.</p>
          </Notice>
        )}
      </>
    ),
  };
}
