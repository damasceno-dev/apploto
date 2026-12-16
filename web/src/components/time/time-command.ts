'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiRequestOptions } from '@loto/api';
import { classifyMutationError, type MutationFailure } from '@/client/mutations/classify';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { scopeExitEvent, useSession } from '@/client/session/session-provider';

export interface TimeCommandState {
  readonly blocked: boolean;
  readonly inFlight: boolean;
  readonly uncertain: boolean;
  readonly reconciling: boolean;
  readonly rereadError: readonly string[] | null;
  readonly confirmedMessage: string | null;
  readonly failure: MutationFailure | null;
  readonly failureMessages: readonly string[];
  readonly failureCount: number;
  readonly run: <R>(
    send: (options: ApiRequestOptions) => Promise<R>,
    onConfirmed?: (result: R) => string | void,
  ) => Promise<R | null>;
  readonly reconcile: (verify: () => Promise<boolean>) => Promise<boolean>;
  readonly clear: () => void;
}

/**
 * Non-idempotent write controller for Time Entry mutations (no Idempotency-Key or If-Match).
 * - Sync ref guard prevents duplicate dispatches on double click.
 * - Lost/uncertain responses are never resent; they require an explicit reread (`reconcile`).
 * - A failed reread keeps uncertainty active and surfaces its error for retry.
 * - Scope/branch changes and unmount ignore late answers.
 */
export function useTimeCommand(): TimeCommandState {
  const session = useSession();
  const client = useScopedApiClient();
  const scope = session.snapshot.scope;

  const [inFlight, setInFlight] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [rereadError, setRereadError] = useState<readonly string[] | null>(null);
  const [confirmedMessage, setConfirmedMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<MutationFailure | null>(null);
  const [failureMessages, setFailureMessages] = useState<readonly string[]>([]);
  const [failureCount, setFailureCount] = useState(0);

  const activeRef = useRef(true);
  const scopeRef = useRef(scope);
  const runningRef = useRef(false);
  const uncertainRef = useRef(false);
  const pausedRef = useRef(session.writesPaused);

  useEffect(() => {
    pausedRef.current = session.writesPaused;
  }, [session.writesPaused]);

  useEffect(() => {
    scopeRef.current = scope;
    activeRef.current = true;
    const onExit = () => {
      activeRef.current = false;
    };
    window.addEventListener(scopeExitEvent, onExit);
    return () => {
      activeRef.current = false;
      window.removeEventListener(scopeExitEvent, onExit);
    };
  }, [scope]);

  const clear = useCallback(() => {
    if (runningRef.current) return;
    uncertainRef.current = false;
    setUncertain(false);
    setRereadError(null);
    setConfirmedMessage(null);
    setFailure(null);
    setFailureMessages([]);
  }, []);

  const run = useCallback(
    async <R>(
      send: (options: ApiRequestOptions) => Promise<R>,
      onConfirmed?: (result: R) => string | void,
    ): Promise<R | null> => {
      if (!activeRef.current || runningRef.current || uncertainRef.current || pausedRef.current) {
        return null;
      }
      const startedScope = scopeRef.current;
      runningRef.current = true;
      setInFlight(true);
      setConfirmedMessage(null);
      setFailure(null);
      setFailureMessages([]);
      setRereadError(null);
      try {
        const result = await send({ client });
        if (!activeRef.current || scopeRef.current !== startedScope) return null;
        const message = onConfirmed?.(result);
        setConfirmedMessage(typeof message === 'string' ? message : 'Operação confirmada.');
        return result;
      } catch (error) {
        if (!activeRef.current || scopeRef.current !== startedScope) return null;
        const classified = classifyMutationError(error);
        setFailure(classified);
        setFailureCount((count) => count + 1);
        setFailureMessages('messages' in classified ? classified.messages : []);
        if (classified.kind === 'uncertain') {
          uncertainRef.current = true;
          setUncertain(true);
        }
        return null;
      } finally {
        runningRef.current = false;
        if (activeRef.current && scopeRef.current === startedScope) {
          setInFlight(false);
        }
      }
    },
    [client],
  );

  const reconcile = useCallback(async (verify: () => Promise<boolean>): Promise<boolean> => {
    if (!activeRef.current || runningRef.current || pausedRef.current) return false;
    const startedScope = scopeRef.current;
    runningRef.current = true;
    setReconciling(true);
    setRereadError(null);
    try {
      const ok = await verify();
      if (!activeRef.current || scopeRef.current !== startedScope || pausedRef.current) {
        return false;
      }
      if (!ok) {
        setRereadError(['Não foi possível reler os registros atuais. Tente novamente.']);
        return false;
      }
      uncertainRef.current = false;
      setUncertain(false);
      setFailure(null);
      setFailureMessages([]);
      setRereadError(null);
      return true;
    } catch (error) {
      if (activeRef.current && scopeRef.current === startedScope) {
        const classified = classifyMutationError(error);
        const msgs =
          'messages' in classified && classified.messages.length > 0
            ? classified.messages
            : ['Não foi possível reler os registros atuais. Tente novamente.'];
        setRereadError(msgs);
      }
      return false;
    } finally {
      runningRef.current = false;
      if (activeRef.current && scopeRef.current === startedScope) {
        setReconciling(false);
      }
    }
  }, []);

  return {
    blocked: inFlight || reconciling || uncertain || session.writesPaused,
    inFlight,
    uncertain,
    reconciling,
    rereadError,
    confirmedMessage,
    failure,
    failureMessages,
    failureCount,
    run,
    reconcile,
    clear,
  };
}
