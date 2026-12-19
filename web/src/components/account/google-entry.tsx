'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SessionSnapshot } from '@/lib/bff-protocol';
import { googleCredential, type GoogleProvider } from '@/client/account/google';
import * as sessionClient from '@/client/session/session-client';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { PasswordInput } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { sessionCopy } from '@/lib/session-copy';
import { AccountFailureNotice, type AccountFailure } from './account-kit';

/** The server's own words for the first-link password proof (409; no separate code is exposed). */
export const linkProofRequired = 'Confirme a senha atual para vincular esta conta ao Google.';

interface Held {
  readonly challengeId: string;
  readonly state: string;
  readonly idToken: string;
  readonly expiresAt: number;
}

/**
 * **Continuar com Google** (Login and Convite). A fresh challenge per press; Google loads only then.
 * When the Google account matches a Lotero account with a password, the password proof step
 * replaces the caller's form: same unexpired challenge, manual retry only, password cleared after
 * each answer. Everything held (challenge, credential) lives in this component's memory.
 */
export function GoogleEntry({
  provider,
  disabled,
  onBusy,
  extra,
  onSignedIn,
  onProof,
  label = 'Continuar com Google',
  unconfirmed: lost,
  onRefused,
}: {
  readonly provider: Exclude<GoogleProvider, null>;
  /** The other sign-in method is running. */
  readonly disabled: boolean;
  readonly onBusy: (busy: boolean) => void;
  /** Invitation code and name for the invitation path; null when the path is not ready. */
  readonly extra?: () => {
    readonly invitationToken: string;
    readonly name: string | null;
  } | null;
  readonly onSignedIn: (snapshot: SessionSnapshot) => void;
  /** The proof step started (true) or ended (false): the caller hides its own form meanwhile. */
  readonly onProof?: (active: boolean) => void;
  readonly label?: string;
  /**
   * The caller's recovery after a lost answer (Convite: the next press must not send the invitation
   * again). Without it, signing in again is the recovery (Login).
   */
  readonly unconfirmed?: { readonly body: string; readonly onLost: () => void };
  /** The server answered with a refusal. */
  readonly onRefused?: () => void;
}) {
  const session = useSession();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<AccountFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(false);
  const [proof, setProof] = useState(false);
  const [password, setPassword] = useState('');
  const held = useRef<Held | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const proofTitle = useRef<HTMLHeadingElement>(null);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const titleId = useId();
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
      held.current = null;
    };
  }, []);

  const busy = (value: boolean) => {
    setPending(value);
    onBusy(value);
  };
  const refuse = (result: sessionClient.SessionCommandFailure) => {
    setFailure({
      kind: 'session-refused',
      status: result.status,
      messages: result.errorMessages,
      retryAfterSeconds: result.retryAfterSeconds,
    });
    setAttempt((value) => value + 1);
    onRefused?.();
  };
  const unconfirmed = () => {
    setFailure({
      kind: 'session-refused',
      status: 502,
      messages: [],
      retryAfterSeconds: null,
    });
    setAttempt((value) => value + 1);
    if (lost) {
      leaveProof();
      lost.onLost();
    }
  };
  const leaveProof = () => {
    held.current = null;
    setPassword('');
    setProof(false);
    onProof?.(false);
  };

  async function start() {
    if (pending || disabled) return;
    const additions = extra ? extra() : null;
    if (extra && additions === null) return;
    setFailure(null);
    setExpired(false);
    busy(true);
    const controller = new AbortController();
    abort.current?.abort();
    abort.current = controller;
    let sent = false;
    try {
      const challenge = await sessionClient.googleChallenge();
      if (!alive.current || controller.signal.aborted) return;
      if (!challenge.ok) {
        refuse(challenge);
        return;
      }
      const idToken = await googleCredential(
        provider,
        challenge.challenge.nonce,
        container.current,
        controller.signal,
      );
      if (!alive.current || controller.signal.aborted || idToken === null) return;
      const expiresAt = Date.parse(challenge.challenge.expiresAt);
      sent = true;
      const result = await session.googleSignIn({
        challengeId: challenge.challenge.challengeId,
        state: challenge.challenge.state,
        idToken,
        invitationToken: additions?.invitationToken ?? null,
        name: additions?.name ?? null,
      });
      if (!alive.current) return;
      if (result.ok) {
        onSignedIn(result.snapshot);
        return;
      }
      if (result.status === 409 && result.errorMessages.includes(linkProofRequired)) {
        held.current = {
          challengeId: challenge.challenge.challengeId,
          state: challenge.challenge.state,
          idToken,
          expiresAt,
        };
        setProof(true);
        onProof?.(true);
        requestAnimationFrame(() => proofTitle.current?.focus());
        return;
      }
      if (result.status >= 500 && result.bffError === null && result.errorMessages.length === 0)
        unconfirmed();
      else refuse(result);
    } catch {
      if (!alive.current || controller.signal.aborted) return;
      if (sent) unconfirmed();
      else {
        // The challenge or Google itself failed: no sign-in left this page.
        setFailure({ kind: 'not-sent', bffError: null });
        setAttempt((value) => value + 1);
      }
    } finally {
      if (alive.current && abort.current === controller) busy(false);
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const current = held.current;
    if (pending || current === null || password.length === 0) return;
    if (Date.now() >= current.expiresAt) {
      leaveProof();
      setExpired(true);
      return;
    }
    const additions = extra ? extra() : null;
    setFailure(null);
    busy(true);
    try {
      const result = await session.googleSignIn({
        challengeId: current.challengeId,
        state: current.state,
        idToken: current.idToken,
        invitationToken: additions?.invitationToken ?? null,
        name: additions?.name ?? null,
        currentPassword: password,
      });
      if (!alive.current) return;
      setPassword('');
      if (result.ok) {
        held.current = null;
        onSignedIn(result.snapshot);
        return;
      }
      if (result.status === 409 && result.errorMessages.includes(linkProofRequired)) {
        refuse(result);
        return;
      }
      if (result.status === 401) {
        // The challenge or the Google credential is no longer usable: start over.
        leaveProof();
        refuse(result);
        setExpired(true);
        return;
      }
      if (result.status >= 500 && result.bffError === null && result.errorMessages.length === 0)
        unconfirmed();
      else refuse(result);
    } catch {
      if (alive.current) {
        setPassword('');
        unconfirmed();
      }
    } finally {
      if (alive.current) busy(false);
    }
  }

  if (proof)
    return (
      <form
        noValidate
        onSubmit={(event) => void confirm(event)}
        className="flex flex-col gap-stack-md"
        aria-labelledby={titleId}
        aria-busy={pending}
      >
        <h2 id={titleId} ref={proofTitle} tabIndex={-1} className="type-section-title">
          Confirme sua senha do Lotero
        </h2>
        <p className="type-body">
          Esta conta Google corresponde a uma conta do Lotero que já tem senha. Digite a senha atual
          para vincular as duas.
        </p>
        <AccountFailureNotice
          failure={failure}
          attempt={attempt}
          uncertain={{ body: sessionCopy.confirmationWarning }}
        />
        <FormField label="Senha" required>
          <PasswordInput
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            readOnly={pending}
          />
        </FormField>
        <div className="flex flex-wrap items-center gap-inline-md">
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            loadingLabel="Confirmando…"
            disabled={password.length === 0}
          >
            Confirmar senha e vincular
          </Button>
          <Button
            variant="text"
            disabled={pending}
            onClick={() => {
              leaveProof();
              setFailure(null);
            }}
          >
            Cancelar
          </Button>
        </div>
      </form>
    );

  return (
    <div className="flex flex-col gap-stack-sm">
      <Button
        variant="secondary"
        loading={pending}
        loadingLabel="Entrando…"
        disabled={disabled}
        onClick={() => void start()}
        icon={<GoogleMark />}
      >
        {label}
      </Button>
      {provider.kind === 'gis' ? <div ref={container} className="flex justify-center" /> : null}
      {expired ? (
        <Notice
          kind="warning"
          title="A tentativa com Google expirou. Use Continuar com Google de novo."
        />
      ) : null}
      <AccountFailureNotice
        failure={failure}
        attempt={attempt}
        title="Não foi possível entrar com Google."
        uncertain={{ body: lost?.body ?? sessionCopy.confirmationWarning }}
      />
    </div>
  );
}

/** Google's "G" mark in its own colours, per its sign-in branding guidance (a static asset). */
function GoogleMark() {
  // eslint-disable-next-line @next/next/no-img-element -- an 18 px decorative brand mark
  return <img src="/brand/google-g.svg" alt="" width={18} height={18} className="shrink-0" />;
}
