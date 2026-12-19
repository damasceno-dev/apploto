'use client';

import { useRef, useState, type FormEvent } from 'react';
import { postUserForgotPassword } from '@loto/api';
import { Button, ButtonLink } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { AccountFailureNotice, isUncertain, useAccountAction } from './account-kit';

/** Copy §7.4: one confirmation, whatever happened to the address. */
export const forgotConfirmation =
  'Se houver uma conta ativa com este e-mail, enviaremos um link para definir uma nova senha. O link vale por tempo limitado.';
const forgotGuidance =
  'Se nada chegar em alguns minutos, confira o endereço digitado e a pasta de spam antes de pedir de novo.';

/**
 * **Recuperar acesso** (`POST /user/forgot-password`). From Login the e-mail is typed; from Minha
 * conta it is the account's own, read-only. The 202 never varies with the account, so the screen
 * never says whether one exists and never promises delivery. Sending again is always explicit.
 */
export function ForgotPassword({
  fixedEmail,
  back,
}: {
  /** Minha conta: the profile e-mail, shown read-only. */
  readonly fixedEmail?: string;
  /** Where **Voltar** goes: an address, or the embedding screen's own step back. */
  readonly back: { readonly label: string } & (
    | { readonly href: string; readonly onBack?: undefined }
    | { readonly onBack: () => void; readonly href?: undefined }
  );
}) {
  const backControl = (variant: 'primary' | 'text') =>
    back.onBack ? (
      <Button variant={variant === 'text' ? 'text' : 'primary'} onClick={back.onBack}>
        {back.label}
      </Button>
    ) : (
      <ButtonLink href={back.href as never} variant={variant}>
        {back.label}
      </ButtonLink>
    );
  const action = useAccountAction();
  const [email, setEmail] = useState(fixedEmail ?? '');
  const [sent, setSent] = useState<'confirmed' | 'unconfirmed' | null>(null);
  const [offline, setOffline] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  async function send(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (action.pending) return;
    setOffline(false);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setOffline(true);
      return;
    }
    const value = fixedEmail ?? email.trim();
    const result = await action.run((options) => postUserForgotPassword({ email: value }, options));
    if (result !== null) {
      setSent('confirmed');
      requestAnimationFrame(() => heading.current?.focus());
    }
  }
  const uncertain = isUncertain(action.failure);
  if (sent !== null || uncertain) {
    return (
      <div className="flex flex-col gap-stack-md" aria-busy={action.pending}>
        <h2 ref={heading} tabIndex={-1} className="type-section-title outline-none">
          {sent === 'confirmed' ? 'Pedido enviado' : 'Pedido não confirmado'}
        </h2>
        {uncertain ? (
          <AccountFailureNotice failure={action.failure} attempt={action.attempt} />
        ) : null}
        <p role="status" className="type-body">
          {forgotConfirmation}
        </p>
        <p className="type-helper text-text-muted">{forgotGuidance}</p>
        <AccountFailureNotice
          failure={uncertain ? null : action.failure}
          attempt={action.attempt}
        />
        <div className="flex flex-wrap gap-inline-md">
          {backControl('primary')}
          <Button
            variant="secondary"
            loading={action.pending}
            loadingLabel="Enviando…"
            onClick={() => void send()}
          >
            Enviar novamente
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form
      noValidate
      onSubmit={(event) => void send(event)}
      className="flex flex-col gap-stack-md"
      aria-busy={action.pending}
    >
      <p className="type-body">
        Informe o e-mail da sua conta. Enviaremos um link para você definir uma nova senha.
      </p>
      {offline ? (
        <Notice kind="warning" live="assertive" title="Sem conexão. Nada foi enviado.">
          Confira a conexão e tente novamente.
        </Notice>
      ) : null}
      <AccountFailureNotice failure={action.failure} attempt={action.attempt} />
      <FormField label="E-mail" required helper={fixedEmail ? 'O e-mail da sua conta.' : undefined}>
        <Input
          type="email"
          autoComplete="username"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          readOnly={fixedEmail !== undefined || action.pending}
        />
      </FormField>
      <div className="flex flex-wrap items-center gap-inline-md">
        <Button type="submit" variant="primary" loading={action.pending} loadingLabel="Enviando…">
          Enviar link
        </Button>
        {backControl('text')}
      </div>
    </form>
  );
}
