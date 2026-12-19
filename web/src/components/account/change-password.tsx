'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useGetUserProfile } from '@loto/api/queries';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button, ButtonLink } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { PasswordInput } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import {
  AccountFailureNotice,
  NewPasswordFields,
  passwordReady,
  useAccountAction,
  type AccountFailure,
} from './account-kit';
import { leaveEntryNotice } from './entry-notice';

/**
 * **Alterar senha** (`POST /user/change-password`, a BFF route): sent once. Success revokes every
 * session of the account — this browser's cookies are cleared at once and every open tab loses its
 * authority. A 401 is shown verbatim without claiming why; the current password is cleared and the
 * person submits again by hand. An unknown result offers to sign in again, which proves which
 * password works.
 */
export function ChangePassword() {
  const client = useScopedApiClient();
  const session = useSession();
  const profile = useGetUserProfile({ request: { client }, query: { refetchOnMount: 'always' } });
  const action = useAccountAction();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [refused401, setRefused401] = useState(0);
  const currentField = useRef<HTMLDivElement>(null);
  // A 401 clears Senha atual and moves focus there, for the person to type it and send again.
  useEffect(() => {
    if (refused401 > 0) currentField.current?.querySelector('input')?.focus();
  }, [refused401]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action.pending || current.length === 0 || !passwordReady(password, repeat)) return;
    const result = await action.run(() => session.changePassword(current, password));
    if (result === null) return;
    if (result.ok) {
      setCurrent('');
      setPassword('');
      setRepeat('');
      setLeaving(true);
      leaveEntryNotice('password-changed');
      window.location.assign(new URL('/entrar', window.location.origin).href);
      return;
    }
    const failure: AccountFailure = {
      kind: 'session-refused',
      status: result.status,
      messages: result.errorMessages,
      retryAfterSeconds: result.retryAfterSeconds,
    };
    if (result.status >= 500) {
      setCurrent('');
      setPassword('');
      setRepeat('');
      setUnconfirmed(true);
      action.fail(failure);
      return;
    }
    action.fail(failure);
    if (result.status === 401) {
      setCurrent('');
      setRefused401((count) => count + 1);
    }
  }
  async function signInAgain() {
    setLeaving(true);
    await session.logout().catch(() => null);
    leaveEntryNotice('password-unconfirmed');
    window.location.assign(new URL('/entrar', window.location.origin).href);
  }

  if (profile.isPending)
    return (
      <LoadingRegion loading skeleton={<Skeleton className="h-size-control-height w-full" />} />
    );
  if (profile.data && !profile.data.data.hasPassword)
    return (
      <div className="flex flex-col gap-stack-md">
        <Notice kind="info" title="Esta conta ainda não tem senha.">
          Para criar uma, peça o link em Minha conta.
        </Notice>
        <ButtonLink href={'/conta' as never} variant="primary">
          Ir para Minha conta
        </ButtonLink>
      </div>
    );
  if (unconfirmed)
    return (
      <div className="flex flex-col gap-stack-md">
        <AccountFailureNotice
          failure={action.failure}
          attempt={action.attempt}
          uncertain={{
            body: 'A senha pode ter sido alterada, e as sessões desta conta podem já ter sido encerradas. Entre novamente para saber qual senha vale agora.',
            actions: (
              <Button variant="primary" loading={leaving} onClick={() => void signInAgain()}>
                Entrar novamente
              </Button>
            ),
          }}
        />
      </div>
    );
  return (
    <form
      noValidate
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-stack-md"
      aria-busy={action.pending || leaving}
    >
      <Notice
        kind="info"
        title="Ao alterar a senha, todas as sessões desta conta são encerradas, inclusive neste dispositivo."
      />
      <AccountFailureNotice
        failure={action.failure}
        attempt={action.attempt}
        focusSummary={
          !(action.failure?.kind === 'session-refused' && action.failure.status === 401)
        }
      />
      <div ref={currentField}>
        <FormField label="Senha atual" required>
          <PasswordInput
            autoComplete="current-password"
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
            readOnly={action.pending || leaving}
          />
        </FormField>
      </div>
      <NewPasswordFields
        password={password}
        repeat={repeat}
        onPassword={setPassword}
        onRepeat={setRepeat}
        disabled={action.pending || leaving}
      />
      <div className="flex flex-wrap items-center gap-inline-md">
        <Button
          type="submit"
          variant="primary"
          loading={action.pending || leaving}
          loadingLabel="Alterando…"
          disabled={current.length === 0 || !passwordReady(password, repeat)}
        >
          Alterar senha
        </Button>
        <ButtonLink href={'/conta' as never} variant="text">
          Cancelar
        </ButtonLink>
      </div>
    </form>
  );
}
