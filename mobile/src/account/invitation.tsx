import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'expo-router';
import { Keyboard } from 'react-native';
import {
  getBranchMyBranches,
  postInvitationAccept,
  postInvitationDecline,
  postInvitationPreview,
  postInvitationRegister,
  postUserLogin,
  type ResponseInvitationPreviewJson,
} from '@loto/api';
import { formatInstant, parseInstant, roleLabels } from '@loto/core';
import { useSession, useScopedApiClient } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { isServerId } from '@/session/credentials';
import { UnreadableReceiptError } from '@/data/sent-text';
import { useShell } from '@/shell/provider';
import { IdentitySheet } from '@/shell/entry';
import { SessionMenu } from '@/shell/menu';
import {
  AppText,
  Button,
  ConfirmDialog,
  FormField,
  Notice,
  RuledSection,
  Skeleton,
  TextField,
} from '@/ui';
import { actionFailure, outcomeUnknown, type ActionFailure } from '@/data/failures';
import { AccountFailure, apiMessage, PasswordFields, useAccountAction } from './forms';
import { useGoogleSignIn } from './google';

const mismatchCopy = 'Entre com a conta correspondente ao e-mail do convite.';

export function Invitation({
  token,
  invalid,
  close,
  current,
  competingLink,
}: {
  token?: string;
  invalid: boolean;
  close: () => void;
  current: () => boolean;
  competingLink?: ReactNode;
}) {
  const { snapshot, engine, navigation } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const router = useRouter();
  const [preview, setPreview] = useState<ResponseInvitationPreviewJson | null>(null);
  const [readFailure, setReadFailure] = useState<ActionFailure | null>(null);
  const [reload, setReload] = useState(0);
  const [method, setMethod] = useState<'new' | 'existing' | 'google' | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [decline, setDecline] = useState(false);
  const [outcome, setOutcome] = useState<
    'declined' | 'joined' | 'uncertain' | 'decline-uncertain' | null
  >(null);
  const [mismatch, setMismatch] = useState(false);
  const action = useAccountAction();
  const closing = snapshot.status === 'closing';
  useEffect(() => {
    if (!token || closing) return;
    const controller = new AbortController();
    void postInvitationPreview({ token }, { client, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        if (
          !data?.branchName ||
          !Object.hasOwn(roleLabels, data.role) ||
          parseInstant(data.expiresAt) === null
        )
          throw new UnreadableReceiptError();
        setReadFailure(null);
        setPreview(data);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setReadFailure(actionFailure(error));
      });
    return () => controller.abort();
  }, [client, token, reload, closing]);
  function reopen() {
    setReadFailure(null);
    setReload((value) => value + 1);
  }
  function leave(destination?: '/filiais' | '/entrar') {
    close();
    if (destination) router.replace(destination);
    else if (router.canGoBack()) router.back();
    else router.replace('/');
  }
  async function showBranches() {
    if (engine.getSnapshot().user) await getBranchMyBranches({ client });
    if (current()) leave(engine.getSnapshot().user ? '/filiais' : '/entrar');
  }
  async function accept() {
    if (!token || !current()) return;
    const identity = engine.identityRevision();
    const scope = engine.getSnapshot().scope;
    const sameSession = () =>
      current() && identity === engine.identityRevision() && scope === engine.getSnapshot().scope;
    const { data } = await postInvitationAccept({ token }, { client });
    if (!sameSession()) return;
    if (!isServerId(data?.branchId) || !isServerId(data.branchUserId))
      throw new UnreadableReceiptError();
    setOutcome('joined');
    const { data: memberships } = await getBranchMyBranches({ client });
    if (
      !sameSession() ||
      !memberships.branches.some((membership) => membership.id === data.branchId)
    )
      return;
    await shell.resetBranchNavigation(data.branchId);
    await navigation.discardForeignBranch(data.branchId);
    if (sameSession()) {
      await engine.selectBranch(data.branchId);
      if (
        engine.getSnapshot().branch?.id === data.branchId &&
        current() &&
        identity === engine.identityRevision()
      ) {
        close();
        if (router.canDismiss()) router.dismissAll();
        router.replace('/');
      }
    }
  }
  const google = useGoogleSignIn(
    token
      ? {
          token,
          name: name.trim(),
          current,
          joined: () => leave('/filiais'),
          unknown: () => setOutcome('uncertain'),
        }
      : undefined,
  );
  const canAct =
    !action.pending &&
    !google.pending &&
    snapshot.online &&
    ['anonymous', 'identity', 'branch'].includes(snapshot.status);
  const authenticationInProgress = useRef(false);
  const invalidLink = invalid || !token || (readFailure?.kind === 'conflict' && !preview);
  const newInvitation = 'Peça um novo convite a quem administra a lotérica.';
  return (
    <IdentitySheet title="Convite">
      {competingLink}
      {invalid ? (
        <Notice kind="danger" title="Este link não pode ser usado." body={newInvitation} />
      ) : null}
      {!token && !invalid ? <AppText>Abra novamente o link recebido por e-mail.</AppText> : null}
      {readFailure ? (
        <>
          {invalidLink ? (
            <Notice
              kind="danger"
              title="Não foi possível abrir o convite"
              messages={readFailure.messages}
              body={newInvitation}
            />
          ) : (
            <AccountFailure failure={readFailure} title="Não foi possível abrir o convite" />
          )}
          <Button
            label={invalidLink ? 'Verificar se você já tem acesso' : 'Tentar abrir novamente'}
            variant="link"
            onPress={() => (invalidLink ? void action.run(showBranches) : reopen())}
          />
        </>
      ) : null}
      {token && !preview && !readFailure ? <Skeleton label="Carregando convite…" /> : null}
      {preview ? (
        <RuledSection
          title={`Você foi convidado para ${preview.branchName} como ${roleLabels[preview.role]}`}
        >
          <AppText>
            Válido até{' '}
            {formatInstant(preview.expiresAt, Intl.DateTimeFormat().resolvedOptions().timeZone)}
          </AppText>
          {preview.operatorName ? (
            <AppText>Operador associado: {preview.operatorName}</AppText>
          ) : null}
          <AppText>Use o e-mail que recebeu este convite.</AppText>
        </RuledSection>
      ) : null}
      {action.failure ? (
        <AccountFailure failure={action.failure} title="Não foi possível concluir a ação" />
      ) : null}
      {outcome === 'declined' ? <Notice kind="info" title="Convite recusado." /> : null}
      {outcome === 'decline-uncertain' ? (
        <Button
          label="Conferir situação do convite"
          loading={action.pending}
          onPress={() => {
            void action.run(async () => {
              if (!token || !current()) throw new SessionGateError();
              const { data } = await postInvitationPreview({ token }, { client });
              setPreview(data);
              setOutcome(null);
            });
          }}
        />
      ) : null}
      {outcome === 'joined' ? <Notice kind="success" title="Acesso à filial confirmado" /> : null}
      {outcome === 'uncertain' || outcome === 'joined' ? (
        <Button
          label="Verifique se você já tem acesso"
          loading={action.pending}
          onPress={() => void action.run(showBranches)}
        />
      ) : null}
      {token && preview && !outcome && !invalidLink ? (
        <>
          {snapshot.user ? (
            <>
              <AppText>Você entrou como {snapshot.user.email}</AppText>
              <Button
                label="Aceitar convite"
                testID="invitation-accept"
                loading={action.pending}
                disabled={!canAct || mismatch}
                onPress={() =>
                  void action.run(accept, (error) => {
                    if (outcomeUnknown(error)) setOutcome('uncertain');
                    if (apiMessage(error, 403, mismatchCopy)) setMismatch(true);
                  })
                }
              />
              <SessionMenu
                suspended={!canAct}
                switchIdentity={() => {
                  setMismatch(false);
                  setMethod('existing');
                  router.navigate('/invitation');
                }}
              />
            </>
          ) : google.form ? (
            google.form
          ) : (
            <>
              <Button
                label="Criar conta com senha"
                variant="secondary"
                disabled={!canAct}
                onPress={() => {
                  setPassword('');
                  setMethod('new');
                }}
              />
              <Button
                label="Já tenho conta"
                variant="secondary"
                disabled={!canAct}
                onPress={() => {
                  setPassword('');
                  setMethod('existing');
                }}
              />
              <Button
                label="Usar conta Google"
                variant="secondary"
                disabled={!canAct}
                onPress={() => {
                  setPassword('');
                  setMethod('google');
                }}
              />
              {method === 'google' ? (
                <>
                  <FormField label="Seu nome" required disabled={google.pending}>
                    <TextField
                      testID="invitation-google-name"
                      value={name}
                      onChangeText={setName}
                      returnKeyType="done"
                      onSubmitEditing={Keyboard.dismiss}
                    />
                  </FormField>
                  {google.button(!name.trim() || !canAct)}
                </>
              ) : method === 'new' ? (
                <>
                  <FormField label="Nome" required disabled={action.pending}>
                    <TextField testID="invitation-name" value={name} onChangeText={setName} />
                  </FormField>
                  <PasswordFields
                    label="Criar conta e entrar"
                    pending={action.pending}
                    disabled={!name.trim() || !canAct}
                    onSubmit={(newPassword) =>
                      void action.run(
                        async () => {
                          if (!current() || authenticationInProgress.current) return;
                          authenticationInProgress.current = true;
                          try {
                            await engine.authenticate(
                              async (anonymous) =>
                                (
                                  await postInvitationRegister(
                                    { token, name: name.trim(), password: newPassword },
                                    { client: anonymous },
                                  )
                                ).data,
                              current,
                            );
                            if (current() && engine.getSnapshot().user) leave('/filiais');
                          } finally {
                            authenticationInProgress.current = false;
                          }
                        },
                        (error) => {
                          if (outcomeUnknown(error)) setOutcome('uncertain');
                        },
                      )
                    }
                  />
                </>
              ) : method === 'existing' ? (
                <>
                  <FormField label="E-mail" required disabled={action.pending}>
                    <TextField
                      testID="invitation-login-email"
                      kind="email"
                      value={email}
                      onChangeText={setEmail}
                    />
                  </FormField>
                  <FormField label="Senha" required disabled={action.pending}>
                    <TextField
                      testID="invitation-login-password"
                      kind="password"
                      value={password}
                      onChangeText={setPassword}
                    />
                  </FormField>
                  <Button
                    label="Entrar e revisar convite"
                    testID="invitation-login-submit"
                    loading={action.pending}
                    disabled={!email.trim() || !password || !canAct}
                    onPress={() => {
                      const request = { email: email.trim(), password };
                      setPassword('');
                      void action.run(async () => {
                        await engine.authenticate(
                          async (anonymous) =>
                            (await postUserLogin(request, { client: anonymous })).data,
                          current,
                        );
                      });
                    }}
                  />
                </>
              ) : null}
            </>
          )}
          <Button
            label="Recusar convite"
            variant="danger"
            disabled={!canAct}
            onPress={() => setDecline(true)}
          />
        </>
      ) : null}
      <Button
        label={outcome === 'declined' ? 'Ir para entrar' : 'Voltar'}
        variant="link"
        disabled={action.pending}
        onPress={() => leave(outcome === 'declined' ? '/entrar' : undefined)}
      />
      <ConfirmDialog
        visible={decline}
        title="Recusar convite?"
        consequence="O convite deixará de valer."
        confirmLabel="Recusar convite"
        busy={action.pending}
        onDismiss={() => setDecline(false)}
        onConfirm={() =>
          void action.run(
            async () => {
              if (!token || !current() || !engine.getSnapshot().online)
                throw new SessionGateError();
              setDecline(false);
              await postInvitationDecline({ token }, { client });
              setOutcome('declined');
            },
            (error) => {
              if (outcomeUnknown(error)) setOutcome('decline-uncertain');
            },
          )
        }
      />
    </IdentitySheet>
  );
}
