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
import { AccountFailure, PasswordFields, refusedWith, useAccountAction } from './forms';
import { useGoogleSignIn } from './google';
import { invitationCompletion as completing } from './invitation-completion';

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
    'declined' | 'joined' | 'uncertain' | 'decline-uncertain' | 'absent' | 'sign-in' | null
  >(() =>
    token && completing.get(token, engine.getSnapshot().user?.userId ?? null)?.settleAfterSignIn
      ? 'sign-in'
      : null,
  );
  const [checking, setChecking] = useState(false);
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
        const known = completing.get(token, engine.getSnapshot().user?.userId ?? null);
        completing.set(
          token,
          {
            branchId: data.branchId,
            branchName: data.branchName,
            settleAfterSignIn: known?.branchId === data.branchId && known.settleAfterSignIn,
          },
          engine.getSnapshot().user?.userId ?? null,
        );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setReadFailure(actionFailure(error));
      });
    return () => controller.abort();
  }, [client, engine, token, reload, closing]);
  function reopen() {
    setReadFailure(null);
    setReload((value) => value + 1);
  }
  function leave(destination?: '/filiais' | '/entrar') {
    // Leaving the invitation (back, declined, the branch list) ends what was kept for it.
    if (token) completing.delete(token);
    close();
    if (destination) router.replace(destination);
    else if (router.canGoBack()) router.back();
    else router.replace('/');
  }
  async function showBranches() {
    if (engine.getSnapshot().user) await getBranchMyBranches({ client });
    if (current()) leave(engine.getSnapshot().user ? '/filiais' : '/entrar');
  }
  /**
   * The invited branch, from the preview or, once the link was used (a registration consumed it and
   * the screen opened again in the new session), from what this app session kept of that preview.
   */
  const kept = token ? completing.get(token, snapshot.user?.userId ?? null) : undefined;
  const invited = preview
    ? { branchId: preview.branchId, branchName: preview.branchName }
    : kept
      ? { branchId: kept.branchId, branchName: kept.branchName }
      : null;
  /** Opens exactly the invited branch, named by the preview's id; otherwise the picker. */
  async function openInvited(branchId: string) {
    const identity = engine.identityRevision();
    const scope = engine.getSnapshot().scope;
    const sameSession = () =>
      current() && identity === engine.identityRevision() && scope === engine.getSnapshot().scope;
    const { data: memberships } = await getBranchMyBranches({ client });
    if (!sameSession()) return;
    if (!memberships.branches.some((membership) => membership.id === branchId))
      return leave('/filiais');
    await shell.resetBranchNavigation(branchId);
    await navigation.discardForeignBranch(branchId);
    if (!sameSession()) return;
    await engine.selectBranch(branchId);
    if (
      engine.getSnapshot().branch?.id === branchId &&
      current() &&
      identity === engine.identityRevision()
    ) {
      if (token) completing.delete(token);
      close();
      if (router.canDismiss()) router.dismissAll();
      router.replace('/');
    }
  }
  /**
   * After a lost accept, registration or Google answer: is the invited branch, by its id, among this
   * identity's memberships now? Only that branch confirms the access; without a session the person
   * signs in first (a lost registration leaves no session) and the check runs after it.
   */
  async function checkAccess() {
    const branchId = invited?.branchId;
    if (!token || !invited || !branchId || !current()) return;
    if (!engine.getSnapshot().user) {
      completing.set(
        token,
        { ...invited, settleAfterSignIn: true },
        engine.getSnapshot().user?.userId ?? null,
      );
      setPassword('');
      setMethod('existing');
      setOutcome('sign-in');
      return;
    }
    const openWhenConfirmed = !!completing.get(token, engine.getSnapshot().user?.userId ?? null)
      ?.openWhenConfirmed;
    setChecking(true);
    let joined = false;
    try {
      const { data } = await getBranchMyBranches({ client });
      if (!current()) return;
      completing.set(
        token,
        { ...invited, settleAfterSignIn: false },
        engine.getSnapshot().user?.userId ?? null,
      );
      joined = data.branches.some((branch) => branch.id === branchId);
      setOutcome(joined ? 'joined' : 'absent');
    } finally {
      setChecking(false);
    }
    if (joined && openWhenConfirmed) await openInvited(branchId);
  }
  const signedInUser = snapshot.user?.userId;
  useEffect(() => {
    if (outcome !== 'sign-in' || !signedInUser || !token) return;
    void action.run(checkAccess);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once the awaited sign-in lands
  }, [outcome, signedInUser, token]);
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
        if (token) completing.delete(token);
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
          joined: () => void (invited ? openInvited(invited.branchId) : leave('/filiais')),
          unknown: () => setOutcome('uncertain'),
          // As the registration: the Google sign-in opens this screen again in the new session,
          // where the used link no longer reads, so the invited branch and the awaited sign-in are
          // kept before it is sent, and a definite failure removes the awaited sign-in.
          beforeSignIn: () => {
            if (invited)
              completing.set(
                token,
                { ...invited, settleAfterSignIn: true, openWhenConfirmed: true },
                engine.getSnapshot().user?.userId ?? null,
              );
          },
          signInFailed: (error) => {
            if (invited)
              completing.set(
                token,
                { ...invited, settleAfterSignIn: outcomeUnknown(error) },
                engine.getSnapshot().user?.userId ?? null,
              );
          },
        }
      : undefined,
  );
  const canAct =
    !action.pending &&
    !google.pending &&
    snapshot.online &&
    ['anonymous', 'identity', 'branch'].includes(snapshot.status);
  const authenticationInProgress = useRef(false);
  // The server refuses an unusable code (unknown, used, cancelled, replaced or expired) with exactly
  // this code; any other failure to read it is shown as it is, with a way to try again.
  const invalidLink =
    invalid || !token || (readFailure?.code === 'SECURITY_TOKEN_INVALID' && !preview);
  const newInvitation = 'Peça um novo convite a quem administra a lotérica.';
  return (
    <IdentitySheet title="Convite">
      {competingLink}
      {invalid ? (
        <Notice kind="danger" title="Este link não pode ser usado." body={newInvitation} />
      ) : null}
      {!token && !invalid ? <AppText>Abra novamente o link recebido por e-mail.</AppText> : null}
      {readFailure && !(kept && (outcome === 'joined' || outcome === 'sign-in')) ? (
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
      {outcome === 'joined' ? (
        <>
          <Notice
            kind="success"
            testID="invitation-joined"
            title="Acesso à filial confirmado"
            body={invited ? `Você tem acesso a ${invited.branchName}.` : undefined}
          />
          {invited ? (
            <Button
              label={`Abrir ${invited.branchName}`}
              testID="invitation-open-branch"
              loading={action.pending}
              onPress={() => void action.run(() => openInvited(invited.branchId))}
            />
          ) : null}
        </>
      ) : null}
      {outcome === 'uncertain' ? (
        <>
          <Notice
            kind="warning"
            testID="invitation-uncertain"
            title="Resultado não confirmado"
            body="A resposta não chegou. Nada é enviado de novo: confira se esta filial já aparece nos seus acessos."
          />
          <Button
            label="Verifique se você já tem acesso"
            testID="invitation-check-access"
            loading={action.pending || checking}
            onPress={() => void action.run(checkAccess)}
          />
        </>
      ) : null}
      {outcome === 'sign-in' ? (
        <Notice
          kind="info"
          testID="invitation-sign-in-to-check"
          title="Entre com sua conta para conferir o acesso"
          body="Se a conta foi criada, entre com o e-mail do convite e a senha que você definiu. Depois disso o aplicativo confere esta filial."
        />
      ) : null}
      {outcome === 'absent' ? (
        <Notice
          kind="warning"
          testID="invitation-absent"
          title={
            invited
              ? `Nenhum acesso a ${invited.branchName} foi encontrado.`
              : 'Nenhum acesso a esta filial foi encontrado.'
          }
          body="O convite pode não ter sido aceito. Você pode tentar aceitar de novo; o servidor recusa um convite que já foi usado."
          actions={
            <Button
              label="Tentar de novo"
              testID="invitation-retry-after-absent"
              onPress={() => setOutcome(null)}
            />
          }
        />
      ) : null}
      {token && preview && (!outcome || outcome === 'sign-in') && !invalidLink ? (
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
                    if (refusedWith(error, 'INVITATION_EMAIL_MISMATCH')) setMismatch(true);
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
                          // A registration signs in: the screen opens again in the new session,
                          // where the used link no longer reads. Kept before the request (the new
                          // screen may check access before this call returns): once the account is
                          // verified, access to the invited branch is confirmed by id and, the
                          // answer having arrived, that branch opens. A failed or lost answer
                          // removes the opening (the person is shown the access instead).
                          if (invited)
                            completing.set(
                              token,
                              {
                                ...invited,
                                settleAfterSignIn: true,
                                openWhenConfirmed: true,
                              },
                              engine.getSnapshot().user?.userId ?? null,
                            );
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
                            if (invited && current()) setOutcome('sign-in');
                          } catch (error) {
                            if (invited)
                              completing.set(
                                token,
                                {
                                  ...invited,
                                  settleAfterSignIn: outcomeUnknown(error),
                                },
                                engine.getSnapshot().user?.userId ?? null,
                              );
                            throw error;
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
              if (token) completing.delete(token);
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
