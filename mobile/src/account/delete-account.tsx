import { useEffect, useRef, useState } from 'react';
import type { Text } from 'react-native';
import { useRouter } from 'expo-router';
import {
  isApiError,
  postUserDeleteAccount,
  postUserGoogleChallenge,
  type RequestGoogleSignInJson,
} from '@loto/api';
import { useScopedApiClient, useSession } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { isServerId } from '@/session/credentials';
import { secureUuid } from '@/storage/native';
import { useShell } from '@/shell/provider';
import { AppText, Button, FormField, moveFocusTo, Notice, RuledSection, TextField } from '@/ui';
import { AccountFailure, useAccountAction } from './forms';
import { googleProvider } from './google-provider';
import { PublicLinks } from './public-links';
import { useCooldown, useFinishDeletion, withReceipt } from './deletion-recovery';

type Review = { blocked: boolean; drafts: string[] };
export function DeleteAccount({ goBack }: { goBack: () => void }) {
  const { engine, store, snapshot, navigation } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const router = useRouter();
  const finish = useFinishDeletion();
  const action = useAccountAction();
  const cooldown = useCooldown();
  const [password, setPassword] = useState('');
  const [google, setGoogle] = useState<RequestGoogleSignInJson | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [review, setReview] = useState<Review | null>(null);
  const [problem, setProblem] = useState('');
  const [branch, setBranch] = useState<string>();
  const decision = useRef<Text>(null);
  const user = snapshot.user;
  const owner = user?.userId;
  useEffect(() => {
    let active = true;
    if (owner)
      void store.reviewDeletion(owner).then(
        (r) => {
          if (active) setReview(r);
        },
        () => {
          if (active)
            setProblem(
              'Não foi possível conferir os dados deste dispositivo. Volte e tente novamente.',
            );
        },
      );
    return () => {
      active = false;
    };
  }, [owner, store]);
  useEffect(() => {
    if (confirm) moveFocusTo(decision.current);
  }, [confirm]);
  if (!user) return null;
  const { userId, hasPassword } = user;
  const code = action.failure?.code;
  const disabled =
    !review ||
    review.blocked ||
    cooldown.waiting ||
    action.pending ||
    !snapshot.online ||
    !snapshot.foreground ||
    !['identity', 'branch'].includes(snapshot.status);
  function clear() {
    setPassword('');
    setGoogle(null);
    setConfirm(false);
  }
  function refuse(error: unknown) {
    cooldown.respect(error);
    setBranch(isApiError(error) ? error.resolutionBranchId : undefined);
  }
  function begin() {
    if (disabled) return;
    setProblem('');
    void action.run(async () => {
      if (!hasPassword) {
        if (!googleProvider.configured()) {
          setProblem('A confirmação com Google não está configurada neste aplicativo.');
          return;
        }
        const { data } = await postUserGoogleChallenge({ client });
        if (!action.mounted.current) return;
        const result = await googleProvider.authorize(data.nonce);
        if (!action.mounted.current || result.kind === 'cancelled') return;
        if (result.kind !== 'authorized') {
          setProblem('Não foi possível confirmar sua conta com Google.');
          return;
        }
        setGoogle({ challengeId: data.challengeId, state: data.state, idToken: result.idToken });
      }
      setConfirm(true);
    }, refuse);
  }
  function remove() {
    if (!confirm || disabled || !(hasPassword ? password : google)) return;
    const proof = hasPassword ? { currentPassword: password } : { google };
    clear();
    void action.run(async () => {
      const now = await store.reviewDeletion(userId);
      if (!action.mounted.current) return;
      setReview(now);
      if (now.blocked || JSON.stringify(now.drafts) !== JSON.stringify(review?.drafts)) {
        setProblem('Os dados guardados mudaram. Confira novamente antes de excluir.');
        return;
      }
      const ticket = { receipt: secureUuid(), userId };
      await withReceipt(
        ticket,
        async () => {
          if (!action.mounted.current || engine.getSnapshot().scope !== snapshot.scope)
            throw new SessionGateError();
          const result = await postUserDeleteAccount(
            { receipt: ticket.receipt, ...proof },
            { client },
          );
          if (result.status !== 204) throw new Error();
        },
        () => finish(userId),
      );
    }, refuse);
  }
  async function members(id: string) {
    if (!isServerId(id)) return;
    const current = () =>
      engine.getSnapshot().scope === snapshot.scope && engine.getSnapshot().user?.userId === userId;
    if (!current()) return;
    await navigation.acknowledge();
    if (!current()) return;
    if (snapshot.branch?.id !== id) {
      await shell.resetBranchNavigation(id);
      if (!current()) return;
      await engine.selectBranch(id);
    }
    const active = engine.getSnapshot();
    if (active.status === 'branch' && active.user?.userId === userId && active.branch?.id === id) {
      if (router.canDismiss()) router.dismissAll();
      router.replace('/gestao/membros');
    }
  }
  return (
    <>
      <RuledSection title="O que será excluído">
        <AppText>{user.email}</AppText>
        <AppText>
          Você perderá o acesso a todas as filiais. Apagaremos seu nome de acesso, e-mail, senha e
          vínculo com o Google. Todas as sessões serão encerradas. Não será possível desfazer a
          exclusão.
        </AppText>
      </RuledSection>
      <RuledSection title="O que a lotérica mantém">
        <AppText>
          O cadastro de funcionário, os turnos, lançamentos e aprovações permanecem na lotérica para
          a folha de pagamento, a prestação de contas e a auditoria.
        </AppText>
      </RuledSection>
      {review?.drafts.length ? (
        <Notice
          kind="warning"
          title="Rascunhos que serão apagados neste dispositivo"
          messages={review.drafts}
        />
      ) : null}
      {review?.blocked ? (
        <Notice
          kind="warning"
          title="Há uma operação sem resultado confirmado."
          body="Volte à operação e verifique o resultado antes de excluir a conta. Não refaça o lançamento."
        />
      ) : null}
      {problem ? <Notice kind="warning" title={problem} /> : null}
      {action.failure ? (
        <AccountFailure title="Não foi possível excluir a conta" failure={action.failure} />
      ) : null}
      {code === 'DELETE_LAST_ADMIN' && branch ? (
        <Button label="Abrir Membros" onPress={() => void action.run(() => members(branch))} />
      ) : null}
      {code === 'DELETE_CUSTODY' || code === 'DELETE_HANDOVER' ? (
        <Button label="Abrir Meu turno" onPress={() => void shell.navigate('/turno/hoje')} />
      ) : null}
      {code === 'DELETE_LAST_PLATFORM_OPERATOR' ? <PublicLinks support /> : null}
      {confirm ? (
        <RuledSection title="Confirmação">
          <AppText ref={decision} accessibilityRole="header" variant="body-strong">
            Excluir sua conta definitivamente?
          </AppText>
          <AppText>
            Ao confirmar, você apaga os rascunhos de todas as filiais neste dispositivo. Confira as
            operações pendentes em outros dispositivos. Esta ação não pode ser desfeita.
          </AppText>
          <Button label="Cancelar" variant="secondary" onPress={clear} />
          <Button
            testID="delete-final"
            label="Excluir definitivamente"
            variant="danger-solid"
            disabled={disabled}
            onPress={remove}
          />
        </RuledSection>
      ) : (
        <>
          {!review?.blocked ? (
            <RuledSection title="Confirme sua identidade">
              {hasPassword ? (
                <FormField label="Senha atual" required disabled={disabled}>
                  <TextField
                    testID="delete-password"
                    kind="password"
                    value={password}
                    onChangeText={setPassword}
                    autoComplete="current-password"
                    returnKeyType="done"
                  />
                </FormField>
              ) : null}
              <Button
                label={hasPassword ? 'Continuar' : 'Confirmar com Google'}
                testID="delete-continue"
                disabled={disabled || (hasPassword && !password)}
                loading={action.pending}
                onPress={begin}
              />
            </RuledSection>
          ) : null}
          <Button
            label="Voltar para Minha conta"
            variant="link"
            disabled={action.pending}
            onPress={goBack}
          />
        </>
      )}
    </>
  );
}
