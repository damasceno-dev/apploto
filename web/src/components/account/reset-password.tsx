'use client';

import { useState, type FormEvent } from 'react';
import { postUserResetPassword, type ApiErrorCode } from '@loto/api';
import { failureCode } from '@/client/mutations/classify';
import { useCapability } from '@/client/account/capability';
import { useSession } from '@/client/session/session-provider';
import { Button, ButtonLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import {
  AccountFailureNotice,
  NewPasswordFields,
  isUncertain,
  passwordReady,
  useAccountAction,
} from './account-kit';
import { leaveEntryNotice } from './entry-notice';

/**
 * **Definir nova senha** (`/reset-password#token=…`). The capability is read once and stripped from
 * the address; there is no preview contract, so the screen says nothing about the account. A
 * success ends every session of that account and does not sign anyone in. When this browser is
 * signed in, its credentials are cleared at once (Sair), so every open tab leaves too — the reset
 * may have been for this very account, and the catalog clears the device that changed it.
 */
export function ResetPassword() {
  const capability = useCapability('/reset-password');
  const session = useSession();
  const action = useAccountAction();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (capability?.kind !== 'token' || !passwordReady(password, repeat) || action.pending) return;
    const result = await action.run((options) =>
      postUserResetPassword({ token: capability.token, newPassword: password }, options),
    );
    setPassword('');
    setRepeat('');
    if (result !== null) {
      setDone(true);
      if (session.snapshot.state !== 'anonymous') await session.logout().catch(() => null);
      leaveEntryNotice('password-defined');
      window.location.assign(new URL('/entrar', window.location.origin).href);
    }
  }

  if (capability === null)
    return (
      <LoadingRegion
        loading
        label="Abrindo o link…"
        skeleton={<Skeleton className="h-size-control-height w-full" />}
      />
    );
  if (capability.kind !== 'token')
    return (
      <div className="flex flex-col gap-stack-md">
        <Notice
          kind={capability.kind === 'missing' ? 'info' : 'danger'}
          title={
            capability.kind === 'missing'
              ? 'Abra novamente o link recebido por e-mail.'
              : 'Este endereço não é um link de redefinição válido.'
          }
        >
          {capability.kind === 'missing'
            ? 'Por segurança, o código do link não fica guardado depois que a página é aberta ou recarregada.'
            : 'Abra novamente o link recebido por e-mail, sem alterá-lo.'}
        </Notice>
        <ButtonLink href={'/entrar/esqueci-senha' as never} variant="primary">
          Pedir novo link
        </ButtonLink>
        <ButtonLink href="/entrar" variant="text">
          Voltar para entrar
        </ButtonLink>
      </div>
    );
  // SECURITY_TOKEN_INVALID (spec §6.15) is the unusable link; another 409 (a busy account) is shown as it is.
  const unusable =
    action.failure?.kind === 'conflict' &&
    failureCode(action.failure) === ('SECURITY_TOKEN_INVALID' satisfies ApiErrorCode);
  if (isUncertain(action.failure))
    return (
      <div className="flex flex-col gap-stack-md">
        <AccountFailureNotice
          failure={action.failure}
          attempt={action.attempt}
          uncertain={{
            body: 'A nova senha pode já ter sido definida. Tente entrar com ela; se o link for usado de novo e já tiver funcionado, ele aparecerá como inválido.',
          }}
        />
        <ButtonLink href="/entrar" variant="primary">
          Tente entrar com a nova senha
        </ButtonLink>
        <ButtonLink href={'/entrar/esqueci-senha' as never} variant="text">
          Pedir novo link
        </ButtonLink>
      </div>
    );
  if (unusable)
    return (
      <div className="flex flex-col gap-stack-md">
        <AccountFailureNotice
          failure={action.failure}
          attempt={action.attempt}
          title="Não foi possível usar este link."
        />
        <ButtonLink href={'/entrar/esqueci-senha' as never} variant="primary">
          Peça um novo link
        </ButtonLink>
        <ButtonLink href="/entrar" variant="text">
          Voltar para entrar
        </ButtonLink>
      </div>
    );
  return (
    <form
      noValidate
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-stack-md"
      aria-busy={action.pending || done}
    >
      <Notice kind="info" title="Todas as sessões desta conta serão encerradas.">
        Ao definir a nova senha, a conta sai de todos os aparelhos em que estiver aberta. Depois,
        entre com a nova senha.
      </Notice>
      <AccountFailureNotice failure={action.failure} attempt={action.attempt} />
      <NewPasswordFields
        password={password}
        repeat={repeat}
        onPassword={setPassword}
        onRepeat={setRepeat}
        disabled={action.pending || done}
      />
      <Button
        type="submit"
        variant="primary"
        loading={action.pending || done}
        loadingLabel="Salvando…"
        disabled={!passwordReady(password, repeat)}
      >
        Salvar nova senha
      </Button>
    </form>
  );
}
