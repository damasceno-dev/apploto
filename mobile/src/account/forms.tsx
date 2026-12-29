import { useEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';
import { hasApiErrorCode, isApiError, type ApiErrorCode } from '@loto/api';
import { actionFailure, type ActionFailure } from '@/data/failures';
import { Button, FormField, Notice, TextField, type InputHandle } from '@/ui';

export const recoveryCopy =
  'Se houver uma conta ativa com este e-mail, enviaremos um link para definir uma nova senha. O link vale por tempo limitado.';
export const passwordConsequence =
  'Ao alterar a senha, todas as sessões desta conta são encerradas, inclusive neste dispositivo.';

export function AccountFailure({
  failure,
  title,
  guidance,
}: {
  failure: ActionFailure;
  title: string;
  guidance?: string;
}) {
  const body = [
    failure.kind === 'not-sent' ? 'A solicitação não foi enviada.' : failure.recovery,
    failure.retryAfter
      ? `Tente novamente após o prazo informado pelo servidor (${failure.retryAfter}).`
      : '',
    guidance,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Notice
      kind={failure.kind === 'uncertain' ? 'warning' : 'danger'}
      title={failure.kind === 'uncertain' ? 'Resultado não confirmado' : title}
      messages={failure.messages}
      body={body || undefined}
    />
  );
}

export function useAccountAction() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run(action: () => Promise<void>, onFailure?: (error: unknown) => void) {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setFailure(null);
    Keyboard.dismiss();
    try {
      await action();
    } catch (error) {
      if (mounted.current) {
        setFailure(actionFailure(error));
        onFailure?.(error);
      }
    } finally {
      running.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return { pending, failure, setFailure, run, mounted };
}

/**
 * A refusal the screen acts on, read from the server's stable code (`ErrorCode`, spec §6.15), never
 * from its text; the text is still shown verbatim.
 */
export function refusedWith(error: unknown, ...codes: readonly ApiErrorCode[]) {
  return hasApiErrorCode(error, ...codes);
}
/** A definite refusal of this status, for refusals the server gives no code (a wrong password). */
export function refusedStatus(error: unknown, status: number) {
  return isApiError(error) && error.dispatched && error.status === status;
}

export function PasswordFields({
  currentRequired,
  label,
  pending,
  disabled,
  focusOnFailure,
  onSubmit,
}: {
  currentRequired?: boolean;
  label: string;
  pending: boolean;
  disabled?: boolean;
  focusOnFailure?: ActionFailure | null;
  onSubmit: (password: string, current: string) => void | Promise<boolean>;
}) {
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [attempted, setAttempted] = useState(false);
  const currentField = useRef<InputHandle>(null);
  const passwordField = useRef<InputHandle>(null);
  const repeatField = useRef<InputHandle>(null);
  useEffect(() => {
    if (focusOnFailure && !pending && !disabled)
      (currentRequired ? currentField : passwordField).current?.focus();
  }, [focusOnFailure, currentRequired, pending, disabled]);
  const currentError =
    attempted && currentRequired && !current ? 'Informe sua senha atual.' : undefined;
  const passwordError =
    attempted && password.length < 8 ? 'Informe uma senha de pelo menos 8 caracteres.' : undefined;
  const repeatError =
    attempted && password !== repeat ? 'As senhas precisam ser iguais.' : undefined;
  const submit = () => {
    if (pending || disabled) return;
    setAttempted(true);
    if (currentRequired && !current) return currentField.current?.focus();
    if (password.length < 8) return passwordField.current?.focus();
    if (password !== repeat) return repeatField.current?.focus();
    const submitted = onSubmit(password, current);
    setCurrent('');
    setAttempted(false);
    const clearNewPassword = () => {
      setPassword('');
      setRepeat('');
    };
    if (submitted)
      void submitted.then((currentRefused) => {
        if (!currentRefused) clearNewPassword();
      });
    else clearNewPassword();
  };
  return (
    <>
      {currentRequired ? (
        <FormField label="Senha atual" required error={currentError} disabled={pending || disabled}>
          <TextField
            ref={currentField}
            testID="account-current-password"
            kind="password"
            value={current}
            onChangeText={setCurrent}
            autoComplete="current-password"
            returnKeyType="next"
            onSubmitEditing={() => passwordField.current?.focus()}
          />
        </FormField>
      ) : null}
      <FormField label="Nova senha" required error={passwordError} disabled={pending || disabled}>
        <TextField
          ref={passwordField}
          testID="account-new-password"
          kind="password"
          value={password}
          onChangeText={setPassword}
          autoComplete="new-password"
          returnKeyType="next"
          onSubmitEditing={() => repeatField.current?.focus()}
        />
      </FormField>
      <FormField
        label="Repita a nova senha"
        required
        error={repeatError}
        disabled={pending || disabled}
      >
        <TextField
          ref={repeatField}
          testID="account-repeat-password"
          kind="password"
          value={repeat}
          onChangeText={setRepeat}
          autoComplete="new-password"
          returnKeyType="go"
          onSubmitEditing={submit}
        />
      </FormField>
      <Button
        label={label}
        testID="account-save-password"
        loading={pending}
        disabled={disabled}
        onPress={submit}
      />
    </>
  );
}
