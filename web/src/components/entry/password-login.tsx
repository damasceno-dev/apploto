'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, ButtonLink } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input, PasswordInput } from '@/components/ui/input';
import { ErrorSummary, Notice } from '@/components/ui/notice';
import { useSession } from '@/client/session/session-provider';
import type { GoogleProvider } from '@/client/account/google';
import { GoogleEntry } from '@/components/account/google-entry';
import { entryNotices, takeEntryNotice, type EntryNotice } from '@/components/account/entry-notice';
import type { SessionSnapshot } from '@/lib/bff-protocol';
import { landingFor } from '@/lib/route-policy';
import { sessionCopy } from '@/lib/session-copy';

/**
 * Login: e-mail and password, **Esqueci minha senha**, and **Continuar com Google** when this
 * deployment offers it. `embedded` (Convite → Já tenho conta) reports the signed-in snapshot to
 * the caller instead of navigating, and omits the recovery link and the first-access hint.
 */
export function PasswordLogin({
  google = null,
  embedded,
  submitLabel = 'Entrar',
}: {
  readonly google?: GoogleProvider;
  readonly embedded?: { readonly onSignedIn: (snapshot: SessionSnapshot) => void };
  readonly submitLabel?: string;
} = {}) {
  const session = useSession();
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [pending, setPending] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [messages, setMessages] = useState<readonly string[] | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [rateLimited, setRateLimited] = useState(false);

  const [logoutNotice, setLogoutNotice] = useState(false);
  const [entryNotice, setEntryNotice] = useState<EntryNotice | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [proof, setProof] = useState(false);
  useEffect(() => {
    if (embedded) return;
    const entry = takeEntryNotice();
    try {
      const notice = sessionStorage.getItem('loto-logout-notice');
      sessionStorage.removeItem('loto-logout-notice');
      requestAnimationFrame(() => {
        if (notice === 'unconfirmed') setLogoutNotice(true);
        setEntryNotice(entry);
      });
    } catch {
      /* Optional explanation only. */
    }
  }, [embedded]);

  const signedIn = (snapshot: SessionSnapshot) => {
    if (embedded) embedded.onSignedIn(snapshot);
    else window.location.assign(landingFor(snapshot));
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current || googleBusy) return;
    busy.current = true;
    setPending(true);
    setMessages(null);
    setUnconfirmed(false);
    setRateLimited(false);
    try {
      const result = await session.login(email.trim(), password);
      if (!alive.current) return;
      if (result.ok) {
        setPassword('');
        signedIn(result.snapshot);
        return;
      }
      setMessages(
        result.errorMessages.length > 0 ? result.errorMessages : [sessionCopy.noUsableErrorBody],
      );
      if (result.status >= 500) {
        setUnconfirmed(true);
        setMessages([sessionCopy.confirmationWarning, ...result.errorMessages]);
      }
      setRateLimited(result.status === 429);
    } catch {
      setUnconfirmed(true);
      setMessages([sessionCopy.confirmationWarning]);
    } finally {
      setPassword('');
      setAttempt((value) => value + 1);
      busy.current = false;
      setPending(false);
    }
  }

  const googleEntry =
    google === null ? null : (
      <GoogleEntry
        provider={google}
        disabled={pending}
        onBusy={setGoogleBusy}
        onSignedIn={signedIn}
        onProof={setProof}
      />
    );
  // The Google entry keeps one place in the tree, outside the password form: its proof step is a
  // form of its own, and moving it would remount it and lose the held challenge.
  return (
    <div className="flex flex-col gap-stack-md">
      {proof ? null : (
        <form
          onSubmit={(event) => void submit(event)}
          className="flex flex-col gap-stack-md"
          aria-busy={pending || googleBusy}
        >
          {entryNotice !== null ? (
            <Notice
              kind={entryNotice === 'password-unconfirmed' ? 'warning' : 'success'}
              title={entryNotices[entryNotice]}
            />
          ) : null}
          {logoutNotice ? <Notice kind="info" title={sessionCopy.logoutUnconfirmed} /> : null}
          {messages === null &&
          (session.snapshot.state === 'renewal-unconfirmed' || session.recovering) ? (
            <Notice
              kind="warning"
              title={sessionCopy.resultNotConfirmed}
              actions={
                <Button variant="secondary" onClick={() => void session.refresh()}>
                  Verificar sessão
                </Button>
              }
            >
              {sessionCopy.renewalFailed}
            </Notice>
          ) : null}
          {messages !== null ? (
            <ErrorSummary
              key={attempt}
              title={
                rateLimited
                  ? null
                  : unconfirmed
                    ? sessionCopy.resultNotConfirmed
                    : 'Não foi possível entrar'
              }
              items={messages.map((message) => ({ message }))}
            />
          ) : null}
          <FormField label="E-mail" required>
            <Input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              readOnly={pending}
            />
          </FormField>
          <FormField label="Senha" required>
            <PasswordInput
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              readOnly={pending}
            />
          </FormField>
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            loadingLabel="Entrando…"
            disabled={googleBusy}
          >
            {submitLabel}
          </Button>
          {embedded ? null : (
            <ButtonLink variant="text" href="/entrar/esqueci-senha">
              Esqueci minha senha
            </ButtonLink>
          )}
        </form>
      )}
      {googleEntry !== null ? (
        <>
          {proof ? null : (
            <div className="flex items-center gap-inline-md type-helper text-text-secondary">
              <span aria-hidden="true" className="h-px flex-1 bg-border-subtle" />
              ou
              <span aria-hidden="true" className="h-px flex-1 bg-border-subtle" />
            </div>
          )}
          {googleEntry}
        </>
      ) : null}
      {embedded || proof ? null : (
        <p className="type-helper text-text-secondary">
          Primeiro acesso? Abra o link do convite recebido por e-mail.
        </p>
      )}
    </div>
  );
}
