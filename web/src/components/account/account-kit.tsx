'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isApiError, type ApiRequestOptions } from '@loto/api';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { classifyMutationError, type MutationFailure } from '@/client/mutations/classify';
import { FormField } from '@/components/ui/form-field';
import { PasswordInput } from '@/components/ui/input';
import { ErrorSummary, Notice, UncertainNotice } from '@/components/ui/notice';
import { sessionCopy } from '@/lib/session-copy';

// Shared pieces of the account screens. Their commands carry no replay key: each is sent once, a
// lost answer is reported as unconfirmed and settled by what the person does next (sign in, read
// memberships), never by sending it again on its own. Passwords live only in component state.

export type AccountFailure =
  | MutationFailure
  /** A session command refused by the BFF route (status and messages passed through). */
  | {
      readonly kind: 'session-refused';
      readonly status: number;
      readonly messages: readonly string[];
      readonly code?: string | null;
      readonly retryAfterSeconds: number | null;
    };

/** One dispatch at a time; a result arriving after the screen moved on is ignored. */
export function useAccountAction() {
  const client = useScopedApiClient();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<AccountFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const running = useRef(false);
  const alive = useRef(true);
  const epoch = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return {
    pending,
    failure,
    attempt,
    clear() {
      setFailure(null);
    },
    /** Ignores answers still in flight (a session, role or branch change). */
    detach() {
      epoch.current += 1;
      running.current = false;
      setPending(false);
    },
    fail(next: AccountFailure) {
      setFailure(next);
      setAttempt((value) => value + 1);
    },
    async run<R>(send: (options: ApiRequestOptions) => Promise<R>): Promise<R | null> {
      if (running.current) return null;
      running.current = true;
      const mine = ++epoch.current;
      setPending(true);
      setFailure(null);
      try {
        const result = await send({ client });
        return alive.current && epoch.current === mine ? result : null;
      } catch (error) {
        if (alive.current && epoch.current === mine) {
          // The generated client says whether a request left; a session command (plain BFF
          // fetch) that throws may have reached the server, so its result is unknown, never
          // "nothing was sent".
          setFailure(
            isApiError(error)
              ? classifyMutationError(error)
              : { kind: 'uncertain', messages: [], reason: 'no-response' },
          );
          setAttempt((value) => value + 1);
        }
        return null;
      } finally {
        if (epoch.current === mine) {
          running.current = false;
          if (alive.current) setPending(false);
        }
      }
    },
  };
}

export const failureMessages = (failure: AccountFailure | null): readonly string[] =>
  failure !== null && 'messages' in failure ? failure.messages : [];

export const isUncertain = (failure: AccountFailure | null) =>
  failure?.kind === 'uncertain' || (failure?.kind === 'session-refused' && failure.status >= 500);

export const isRateLimited = (failure: AccountFailure | null) =>
  failure?.kind === 'rate-limited' ||
  (failure?.kind === 'session-refused' && failure.status === 429);

const retryAfterOf = (failure: AccountFailure | null) =>
  failure?.kind === 'rate-limited' || failure?.kind === 'session-refused'
    ? failure.retryAfterSeconds
    : null;

/**
 * A refusal shown where it happened: verbatim messages; for 429 the advisory `Retry-After` as a
 * plain hint (no countdown, no automatic retry); for an unknown result the screen's own guidance.
 */
export function AccountFailureNotice({
  failure,
  attempt,
  title = 'Não foi possível concluir.',
  uncertain,
  focusSummary = true,
}: {
  readonly failure: AccountFailure | null;
  readonly attempt: number;
  readonly title?: string;
  /** False when the screen moves focus itself (Alterar senha's 401 focuses Senha atual). */
  readonly focusSummary?: boolean;
  /** What an unknown result means here and the one way forward the catalog allows. */
  readonly uncertain?: { readonly body: ReactNode; readonly actions?: ReactNode };
}) {
  if (failure === null) return null;
  const messages = failureMessages(failure);
  if (isUncertain(failure))
    return (
      <div key={attempt} className="flex flex-col gap-stack-sm">
        <UncertainNotice messages={messages} actions={uncertain?.actions} />
        {uncertain?.body ? <div className="type-body">{uncertain.body}</div> : null}
      </div>
    );
  if (failure.kind === 'not-sent')
    return (
      <Notice
        key={attempt}
        kind="danger"
        live="assertive"
        title="Nada foi enviado. Verifique a conexão e tente novamente."
      />
    );
  if (isRateLimited(failure)) {
    const seconds = retryAfterOf(failure);
    return (
      <Notice
        key={attempt}
        kind="warning"
        live="assertive"
        title={messages[0] ?? sessionCopy.noUsableErrorBody}
        messages={messages.slice(1)}
      >
        {seconds !== null ? (
          <p>O servidor sugere aguardar cerca de {seconds} segundos antes de tentar de novo.</p>
        ) : null}
      </Notice>
    );
  }
  return (
    <ErrorSummary
      key={attempt}
      focusOnMount={focusSummary}
      title={title}
      items={(messages.length ? messages : [sessionCopy.noUsableErrorBody]).map((message) => ({
        message,
      }))}
    />
  );
}

export const passwordCopy = Object.freeze({
  length: 'A senha deve conter no mínimo 8 caracteres',
  bytes: 'A senha deve ter até 72 bytes em UTF-8.',
  mismatch: 'As senhas não conferem.',
});

/** Client hints in the backend's own wording; the server checks everything again. */
export function passwordProblems(
  password: string,
  repeat: string,
): {
  readonly password: string | null;
  readonly repeat: string | null;
} {
  const bytes = new TextEncoder().encode(password).length;
  return {
    password:
      password.length === 0
        ? null
        : password.length < 8
          ? passwordCopy.length
          : bytes > 72
            ? passwordCopy.bytes
            : null,
    repeat: repeat.length > 0 && repeat !== password ? passwordCopy.mismatch : null,
  };
}

export const passwordReady = (password: string, repeat: string) => {
  const problems = passwordProblems(password, repeat);
  return (
    password.length >= 8 &&
    repeat === password &&
    problems.password === null &&
    problems.repeat === null
  );
};

/** **Nova senha** and its repeat, with inline hints after the person typed something. */
export function NewPasswordFields({
  password,
  repeat,
  onPassword,
  onRepeat,
  disabled,
  labels = { password: 'Nova senha', repeat: 'Repita a nova senha' },
}: {
  readonly password: string;
  readonly repeat: string;
  readonly onPassword: (value: string) => void;
  readonly onRepeat: (value: string) => void;
  readonly disabled?: boolean;
  readonly labels?: { readonly password: string; readonly repeat: string };
}) {
  const problems = passwordProblems(password, repeat);
  return (
    <>
      <FormField
        label={labels.password}
        required
        helper="Pelo menos 8 caracteres."
        error={problems.password ?? undefined}
      >
        <PasswordInput
          autoComplete="new-password"
          value={password}
          onChange={(event) => onPassword(event.target.value)}
          readOnly={disabled}
        />
      </FormField>
      <FormField label={labels.repeat} required error={problems.repeat ?? undefined}>
        <PasswordInput
          autoComplete="new-password"
          value={repeat}
          onChange={(event) => onRepeat(event.target.value)}
          readOnly={disabled}
        />
      </FormField>
    </>
  );
}
