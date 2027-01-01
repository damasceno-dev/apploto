import { useState, type ReactNode } from 'react';
import { useRouter } from 'expo-router';
import {
  postUserChangePassword,
  postUserForgotPassword,
  postUserResetPassword,
  putUserProfile,
  getUserProfile,
} from '@loto/api';
import { useScopedApiClient, useSession } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { useShell, nativeHref } from '@/shell/provider';
import { AppText, Button, DetailList, FormField, Notice, RuledSection, TextField } from '@/ui';
import { PublicLinks } from './public-links';
import { IdentitySheet } from '@/shell/entry';
import { outcomeUnknown } from '@/data/failures';
import { UnreadableReceiptError } from '@/data/sent-text';
import {
  AccountFailure,
  refusedStatus,
  refusedWith,
  PasswordFields,
  passwordConsequence,
  recoveryCopy,
  useAccountAction,
} from './forms';

export function ForgotPassword({ fromProfile }: { fromProfile: boolean }) {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const router = useRouter();
  const profileEmail = fromProfile ? snapshot.user?.email : undefined;
  const [draft, setDraft] = useState('');
  const [sent, setSent] = useState(false);
  const [editing, setEditing] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const action = useAccountAction();
  const email = profileEmail ?? draft;
  function submit() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void action.run(
      async () => {
        if (!engine.getSnapshot().online) throw new SessionGateError();
        await postUserForgotPassword({ email: email.trim() }, { client });
        setSent(true);
        setEditing(false);
      },
      (error) => {
        if (outcomeUnknown(error)) setEditing(false);
      },
    );
  }
  return (
    <IdentitySheet title="Recuperar acesso">
      {editing ? (
        <AppText>Informe o e-mail da sua conta para pedir um link de recuperação.</AppText>
      ) : null}
      {action.failure ? (
        <AccountFailure
          failure={action.failure}
          title="Não foi possível solicitar o link"
          guidance={action.failure.kind === 'uncertain' ? recoveryCopy : undefined}
        />
      ) : null}
      {sent && !editing && !action.failure ? (
        <Notice kind="info" title="Solicitação recebida" body={recoveryCopy} />
      ) : null}
      {editing ? (
        <FormField
          label="E-mail"
          required
          readOnly={!!profileEmail}
          disabled={action.pending}
          error={invalid ? 'Informe um e-mail válido.' : undefined}
        >
          <TextField
            kind="email"
            testID="recovery-email"
            value={email}
            onChangeText={setDraft}
            returnKeyType="go"
            onSubmitEditing={submit}
          />
        </FormField>
      ) : null}
      <Button
        label={editing ? 'Enviar link' : 'Enviar novamente'}
        testID="recovery-submit"
        loading={action.pending}
        loadingLabel="Enviando…"
        onPress={submit}
      />
      <Button
        label={profileEmail ? 'Voltar para minha conta' : 'Voltar para entrar'}
        variant="link"
        onPress={() => {
          if (router.canGoBack()) router.back();
          else router.replace(profileEmail ? '/conta' : '/entrar');
        }}
      />
    </IdentitySheet>
  );
}

export function Profile() {
  const { engine, snapshot } = useSession();
  const client = useScopedApiClient();
  const { leaving } = useShell();
  const router = useRouter();
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [checking, setChecking] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const action = useAccountAction();
  const user = snapshot.user;
  if (!user) return null;
  const name = draft ?? user.name;
  const unchanged = name.trim() === user.name;
  const writable =
    ['identity', 'branch'].includes(snapshot.status) && snapshot.online && snapshot.foreground;
  const uncertain = action.failure?.kind === 'uncertain';
  const needsRead = uncertain || action.failure?.kind === 'conflict';
  return (
    <>
      <RuledSection title="Dados da conta">
        <DetailList
          rows={[
            { label: 'E-mail', value: user.email },
            {
              label: 'Forma de entrada',
              value: user.hasPassword
                ? 'Senha definida'
                : 'Sem senha — esta conta entra com Google',
            },
          ]}
        />
        {user.isPlatformOperator ? <AppText variant="label">Operador da plataforma</AppText> : null}
      </RuledSection>
      <RuledSection title="Nome">
        {readFailed ? (
          <Notice kind="warning" title="Não foi possível conferir o nome no servidor." />
        ) : null}
        {saved ? <Notice kind="success" title="Nome atualizado" /> : null}
        {action.failure && action.failure.kind !== 'rejected' ? (
          <AccountFailure failure={action.failure} title="Não foi possível atualizar o nome" />
        ) : null}
        <FormField
          label="Nome"
          required
          disabled={action.pending || checking || !writable}
          error={
            action.failure?.kind === 'rejected' ? action.failure.messages.join(' ') : undefined
          }
        >
          <TextField
            testID="profile-name"
            value={name}
            onChangeText={(value) => {
              setSaved(false);
              setDraft(value);
            }}
          />
        </FormField>
        {needsRead ? (
          <Button
            label="Conferir nome no servidor"
            loading={checking}
            disabled={!writable}
            onPress={() => {
              setChecking(true);
              setReadFailed(false);
              void getUserProfile({ client })
                .then(({ data }) => {
                  engine.updateVerifiedProfile(data, snapshot.scope);
                  action.setFailure(null);
                  if (data.name === name.trim()) {
                    setSaved(true);
                    setDraft(null);
                  }
                })
                .catch(() => setReadFailed(true))
                .finally(() => setChecking(false));
            }}
          />
        ) : (
          <Button
            label="Salvar"
            testID="profile-save"
            loading={action.pending}
            disabled={unchanged || !name.trim() || !writable}
            disabledReason={unchanged ? 'O nome ainda não foi alterado.' : undefined}
            onPress={() =>
              void action.run(async () => {
                const { data } = await putUserProfile({ name: name.trim() }, { client });
                if (
                  !data ||
                  data.userId !== user.userId ||
                  data.email !== user.email ||
                  typeof data.name !== 'string' ||
                  typeof data.hasPassword !== 'boolean' ||
                  typeof data.isPlatformOperator !== 'boolean'
                )
                  throw new UnreadableReceiptError();
                engine.updateVerifiedProfile(data, snapshot.scope);
                setDraft(null);
                setSaved(true);
              })
            }
          />
        )}
      </RuledSection>
      <RuledSection title="Senha">
        <AppText>
          {user.hasPassword
            ? passwordConsequence
            : 'Enviaremos um link para o e-mail da sua conta. Ao criar uma senha, será preciso entrar novamente.'}
        </AppText>
        <Button
          label={user.hasPassword ? 'Alterar senha' : 'Receber link para criar senha'}
          variant="link"
          disabled={!writable || action.pending}
          onPress={() => {
            const path = user.hasPassword ? '/conta/senha' : '/entrar/esqueci-senha?section=conta';
            router.push(nativeHref(path));
            leaving(path);
          }}
        />
      </RuledSection>
      <RuledSection title="Privacidade e suporte">
        <PublicLinks />
        <Button
          label="Excluir conta"
          variant="danger"
          testID="profile-delete"
          disabled={action.pending || checking || needsRead || !unchanged || !writable}
          disabledReason={
            !unchanged
              ? 'Salve ou descarte a alteração do nome antes de excluir a conta.'
              : needsRead
                ? 'Confira o resultado da alteração do nome.'
                : undefined
          }
          onPress={() => {
            router.push(nativeHref('/conta/excluir'));
            leaving('/conta/excluir');
          }}
        />
      </RuledSection>
    </>
  );
}

export function ChangePassword({ goBack }: { goBack: () => void }) {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const router = useRouter();
  const action = useAccountAction();
  const blocked = action.failure?.kind === 'uncertain';
  const disabled =
    !['identity', 'branch'].includes(snapshot.status) || !snapshot.online || !snapshot.foreground;
  async function goToLogin(message: string, identity = engine.identityRevision()) {
    const closed = await engine.endAfterPassword(message, identity);
    if (!closed) return;
    if (router.canDismiss()) router.dismissAll();
    router.replace('/entrar');
  }
  if (!snapshot.user?.hasPassword)
    return (
      <Notice
        kind="info"
        title="Esta conta ainda não tem senha"
        actions={<Button label="Voltar para minha conta" onPress={goBack} />}
      />
    );
  return (
    <>
      <Notice kind="info" title="Sessões serão encerradas" body={passwordConsequence} />
      {action.failure ? (
        <AccountFailure failure={action.failure} title="Não foi possível alterar a senha" />
      ) : null}
      {blocked ? (
        <Button
          label="Entrar novamente"
          onPress={() => void goToLogin('Confira se consegue entrar com a nova senha.')}
        />
      ) : (
        <PasswordFields
          currentRequired
          focusOnFailure={action.failure}
          label="Alterar senha"
          pending={action.pending}
          disabled={disabled}
          onSubmit={async (newPassword, currentPassword) => {
            const identity = engine.identityRevision();
            let currentRefused = false;
            await action.run(async () => {
              try {
                await postUserChangePassword({ currentPassword, newPassword }, { client });
              } catch (error) {
                // A wrong current password is the change's only definite 401 (it carries no code).
                currentRefused = refusedStatus(error, 401);
                if (!outcomeUnknown(error)) throw error;
                await goToLogin(
                  'Não foi possível confirmar a alteração. Tente entrar com a nova senha.',
                  identity,
                );
                return;
              }
              await goToLogin('Senha alterada. Entre novamente com a nova senha.', identity);
            });
            return currentRefused;
          }}
        />
      )}
      <Button
        label="Cancelar"
        variant="link"
        disabled={action.pending || blocked}
        onPress={goBack}
      />
    </>
  );
}

export function ResetPassword({
  token,
  done,
  invalid,
  current,
  competingLink,
}: {
  token?: string;
  done: () => void;
  invalid: boolean;
  current: () => boolean;
  competingLink?: ReactNode;
}) {
  const { engine } = useSession();
  const client = useScopedApiClient();
  const router = useRouter();
  const action = useAccountAction();
  const [unusable, setUnusable] = useState(false);
  const unknown = action.failure?.kind === 'uncertain';
  function route(path: '/entrar' | '/entrar/esqueci-senha') {
    done();
    if (router.canDismiss()) router.dismissAll();
    router.replace(path);
  }
  return (
    <IdentitySheet title="Definir nova senha">
      {competingLink}
      {invalid ? <Notice kind="danger" title="Este link não pode ser usado." /> : null}
      {action.failure ? (
        <AccountFailure failure={action.failure} title="Não foi possível definir a senha" />
      ) : null}
      {!token || unusable ? (
        <>
          <AppText>
            {unusable ? 'Peça um novo link.' : 'Abra novamente o link recebido por e-mail.'}
          </AppText>
          <Button label="Pedir novo link" onPress={() => route('/entrar/esqueci-senha')} />
        </>
      ) : unknown ? (
        <Button
          label="Tente entrar com a nova senha"
          onPress={() => {
            void engine
              .endAfterPassword(
                'Confira se consegue entrar com a nova senha.',
                engine.identityRevision(),
              )
              .then(() => route('/entrar'));
          }}
        />
      ) : (
        <>
          <AppText>{passwordConsequence}</AppText>
          <PasswordFields
            label="Salvar nova senha"
            pending={action.pending}
            onSubmit={(newPassword) => {
              const identity = engine.identityRevision();
              void action.run(
                async () => {
                  if (!current() || !engine.getSnapshot().online) throw new SessionGateError();
                  await postUserResetPassword({ token, newPassword }, { client });
                  // The reset response intentionally omits the identity. Locally sign out before use of a new password.
                  await engine.endAfterPassword(
                    'Senha definida. Entre com a nova senha.',
                    identity,
                  );
                  if (current()) route('/entrar');
                },
                (error) => {
                  if (refusedWith(error, 'SECURITY_TOKEN_INVALID')) setUnusable(true);
                },
              );
            }}
          />
        </>
      )}
      <Button
        label="Voltar para entrar"
        variant="link"
        disabled={action.pending}
        onPress={() => route('/entrar')}
      />
    </IdentitySheet>
  );
}
