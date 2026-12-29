import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import {
  postUserGoogleChallenge,
  postUserGoogleSignIn,
  type ResponseGoogleChallengeJson,
} from '@loto/api';
import { useSession, useScopedApiClient } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { AppText, Button, FormField, Notice, TextField } from '@/ui';
import { outcomeUnknown } from '@/data/failures';
import { AccountFailure, refusedStatus, refusedWith, useAccountAction } from './forms';
import { googleProvider } from './google-provider';

type Attempt = { challenge: ResponseGoogleChallengeJson; idToken: string; deadline: number };

export function useGoogleSignIn(invitation?: {
  token: string;
  name: string;
  current: () => boolean;
  joined: () => void;
  unknown: () => void;
  /** Right before the sign-in is sent (the screen may open again in the new session first). */
  beforeSignIn?: () => void;
  /** The sign-in failed: whether it may have gone through is the caller's to keep. */
  signInFailed?: (error: unknown) => void;
}) {
  const { engine, snapshot } = useSession();
  const client = useScopedApiClient();
  const router = useRouter();
  const action = useAccountAction();
  const [proof, setProof] = useState<Attempt | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  useEffect(() => {
    if (!proof) return;
    const expiry = setTimeout(
      () => {
        setProof(null);
        setPassword('');
        setMessage('A tentativa expirou. Toque em Continuar com Google para começar de novo.');
      },
      Math.max(0, proof.deadline - performance.now()),
    );
    return () => clearTimeout(expiry);
  }, [proof]);
  const active = () => action.mounted.current && (!invitation || invitation.current());
  function report(error: unknown, attempt?: Attempt) {
    if (
      refusedWith(error, 'GOOGLE_LINK_PROOF_REQUIRED') &&
      attempt &&
      performance.now() < attempt.deadline
    )
      setProof(attempt);
    // The spent or expired attempt is the sign-in's only definite 401 (it carries no code).
    else if (refusedStatus(error, 401)) {
      setProof(null);
      setMessage('A tentativa expirou. Toque em Continuar com Google para começar de novo.');
    } else if (outcomeUnknown(error)) {
      setProof(null);
      invitation?.unknown();
    }
  }
  async function submit(attempt: Attempt, currentPassword?: string) {
    if (!active()) return;
    if (performance.now() >= attempt.deadline) {
      setProof(null);
      setMessage('A tentativa expirou. Toque em Continuar com Google para começar de novo.');
      return;
    }
    const selected = invitation;
    selected?.beforeSignIn?.();
    try {
      await engine.authenticate(
        async (anonymous) =>
          (
            await postUserGoogleSignIn(
              {
                challengeId: attempt.challenge.challengeId,
                state: attempt.challenge.state,
                idToken: attempt.idToken,
                ...(selected ? { invitationToken: selected.token, name: selected.name } : {}),
                ...(currentPassword ? { currentPassword } : {}),
              },
              { client: anonymous },
            )
          ).data,
        active,
      );
    } catch (error) {
      selected?.signInFailed?.(error);
      throw error;
    }
    if (!engine.getSnapshot().user) return;
    if (invitation) {
      if (invitation.current()) invitation.joined();
    } else router.replace('/filiais');
  }
  function start() {
    setMessage(null);
    setProof(null);
    setPassword('');
    action.setFailure(null);
    if (!googleProvider.configured()) {
      setMessage('A entrada com Google ainda não está configurada neste aplicativo.');
      return;
    }
    let attempt: Attempt | undefined;
    void action.run(
      async () => {
        if (!engine.getSnapshot().online) throw new SessionGateError();
        const { data: challenge, headers } = await postUserGoogleChallenge({ client });
        if (!active()) return;
        const serverTime = Date.parse(headers.get('date') ?? '');
        const expires = Date.parse(challenge.expiresAt);
        const remaining =
          Number.isFinite(serverTime) && Number.isFinite(expires)
            ? Math.max(0, Math.min(300_000, expires - serverTime))
            : 300_000;
        const deadline = performance.now() + remaining;
        const authorization = await googleProvider.authorize(challenge.nonce);
        if (!active() || authorization.kind === 'cancelled') return;
        if (authorization.kind !== 'authorized') {
          setMessage(
            authorization.kind === 'unavailable'
              ? 'A entrada com Google está indisponível neste dispositivo.'
              : 'Não foi possível confirmar a entrada com Google.',
          );
          return;
        }
        attempt = { challenge, idToken: authorization.idToken, deadline };
        await submit(attempt);
      },
      (error) => report(error, attempt),
    );
  }
  const failure = action.failure ? (
    <AccountFailure failure={action.failure} title="Não foi possível entrar com Google" />
  ) : null;
  const feedback = message ? <Notice kind="info" title={message} /> : null;
  const form = proof ? (
    <>
      <AppText variant="section-title">Confirme sua senha do Lotero</AppText>
      <AppText>
        Esta conta Google corresponde a uma conta do Lotero. Confirme sua senha para vinculá-las.
      </AppText>
      {failure}
      <FormField label="Senha" required disabled={action.pending}>
        <TextField
          testID="google-proof-password"
          kind="password"
          value={password}
          onChangeText={setPassword}
        />
      </FormField>
      <Button
        label="Confirmar senha e vincular"
        testID="google-proof-submit"
        loading={action.pending}
        disabled={!password || !snapshot.online}
        onPress={() => {
          const entered = password;
          setPassword('');
          void action.run(
            () => submit(proof, entered),
            (error) => report(error, proof),
          );
        }}
      />
      <Button
        label="Cancelar"
        variant="link"
        disabled={action.pending}
        onPress={() => {
          setProof(null);
          setPassword('');
          setMessage(null);
          action.setFailure(null);
        }}
      />
    </>
  ) : null;
  return {
    pending: action.pending,
    form,
    button(disabled = false) {
      return (
        <>
          <Button
            label="Continuar com Google"
            testID="google-sign-in"
            variant="secondary"
            loading={action.pending}
            disabled={disabled}
            onPress={start}
          />
          {failure}
          {feedback}
        </>
      );
    },
  };
}
