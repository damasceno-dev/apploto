'use client';

import { useEffect, useRef, useState } from 'react';
import type { RequestGoogleSignInJson } from '@loto/api';
import { useGetBranchMyBranches, useGetUserProfile } from '@loto/api/queries';
import { googleCredential, type GoogleProvider } from '@/client/account/google';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { googleChallenge, type SessionCommandFailure } from '@/client/session/session-client';
import { deletionRecords } from '@/client/storage/account-records';
import { beforeGateEvent, useSession } from '@/client/session/session-provider';
import { Button, ButtonLink } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { PasswordInput } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { AccountFailureNotice, failureMessages, useAccountAction } from './account-kit';
import { DeletionTerms } from './deletion-terms';
import { deleted, DeletionRecovery, keepReceipt } from './deletion-recovery';

export function DeleteAccount({ google }: { google: GoogleProvider }) {
  const session = useSession();
  const client = useScopedApiClient();
  const profile = useGetUserProfile({ request: { client }, query: { refetchOnMount: 'always' } });
  const action = useAccountAction();
  const [password, setPassword] = useState('');
  const [proof, setProof] = useState<RequestGoogleSignInJson | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [lost, setLost] = useState<{ receipt: string; userId: string; hash: string } | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [branchId, setBranchId] = useState<string>();
  const dispatching = useRef(false);
  const decision = useRef<HTMLHeadingElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (confirm) decision.current?.focus();
  }, [confirm]);
  const user = profile.data?.data;
  const code = action.failure?.kind === 'session-refused' ? action.failure.code : null;
  const branches = useGetBranchMyBranches({
    request: { client },
    query: { enabled: code === 'DELETE_LAST_ADMIN' },
  });
  const blockingBranch = branches.data?.data.branches.find((branch) => branch.id === branchId);
  function refuse(result: SessionCommandFailure) {
    setBranchId(result.resolutionBranchId);
    action.fail({
      kind: 'session-refused',
      status: result.status,
      messages: result.errorMessages,
      code: result.errorCode,
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
  function clear() {
    setPassword('');
    setProof(null);
    setConfirm(false);
  }
  async function identify() {
    if (!google || action.pending) return;
    const controller = new AbortController();
    abort.current = controller;
    await action.run(async () => {
      try {
        const result = await googleChallenge();
        if (!result.ok) {
          refuse(result);
          return;
        }
        const { challengeId, state, nonce } = result.challenge;
        const idToken = await googleCredential(google, nonce, slot.current, controller.signal);
        if (!idToken || controller.signal.aborted) return;
        setProof({ challengeId, state, idToken });
        setConfirm(true);
      } catch {
        if (!controller.signal.aborted) action.fail({ kind: 'not-sent', bffError: null });
      }
    });
  }
  async function remove() {
    if (
      !confirm ||
      action.pending ||
      session.writesPaused ||
      !user ||
      user.userId !== session.snapshot.user?.userId
    )
      return;
    if (dispatching.current || !session.snapshot.user) return;
    dispatching.current = true;
    window.dispatchEvent(new Event(beforeGateEvent));
    const local = await deletionRecords(session.snapshot.user).catch(() => null);
    if (!local || local.unresolved) {
      setBlocked(
        local
          ? 'Há uma operação sem resultado confirmado. Volte à operação e verifique o resultado antes de excluir a conta. Não refaça o lançamento.'
          : 'Não foi possível verificar os dados deste navegador. Entre novamente e confira as operações pendentes antes de excluir a conta.',
      );
      clear();
      dispatching.current = false;
      return;
    }
    setBlocked(null);
    const receipt = crypto.randomUUID();
    if (!keepReceipt(receipt, local.hash)) {
      setBlocked(
        'Não foi possível guardar o comprovante neste navegador. Permita o armazenamento local antes de excluir a conta.',
      );
      clear();
      dispatching.current = false;
      return;
    }
    const result = await action.run(() =>
      session.deleteAccount({ receipt, currentPassword: password, google: proof }),
    );
    dispatching.current = false;
    clear();
    if (result?.ok) {
      deleted(local.hash);
      return;
    }
    if (result) refuse(result);
    if (result === null || result.status >= 500)
      setLost({ receipt, userId: user.userId, hash: local.hash });
    else keepReceipt(null);
  }
  if (lost) return <DeletionRecovery {...lost} messages={failureMessages(action.failure)} />;
  if (profile.isPending)
    return (
      <LoadingRegion
        loading
        label="Carregando sua conta"
        skeleton={<Skeleton className="h-size-control-height" />}
      />
    );
  if (!user)
    return (
      <Notice
        kind="danger"
        title="Não foi possível ler sua conta."
        messages={profile.error?.errorMessages ?? []}
        actions={<Button onClick={() => void profile.refetch()}>Tentar novamente</Button>}
      />
    );
  return (
    <div className="flex flex-col gap-stack-md [overflow-wrap:anywhere]">
      <p className="type-body-strong">{user.email}</p>
      <DeletionTerms />
      {blocked ? <Notice kind="warning" live="assertive" title={blocked} /> : null}
      <AccountFailureNotice failure={action.failure} attempt={action.attempt} />
      {code === 'DELETE_LAST_ADMIN' && branchId ? (
        <ButtonLink
          prefetch={false}
          href={('/f/' + branchId + '/gestao/membros') as never}
          variant="secondary"
        >
          Abrir Membros{blockingBranch ? ' em ' + blockingBranch.name : ''}
        </ButtonLink>
      ) : null}
      {code === 'DELETE_CUSTODY' || code === 'DELETE_HANDOVER' ? (
        <ButtonLink prefetch={false} href={'/turno/hoje' as never} variant="secondary">
          Abrir Meu turno
        </ButtonLink>
      ) : null}
      {code === 'DELETE_LAST_PLATFORM_OPERATOR' ? (
        <ButtonLink href="/suporte" variant="secondary">
          Abrir Suporte
        </ButtonLink>
      ) : null}
      {confirm ? (
        <section className="flex flex-col gap-stack-sm border-t border-border-default pt-4">
          <h2 ref={decision} tabIndex={-1} className="type-section-title">
            Excluir sua conta definitivamente?
          </h2>
          <p>
            Ao confirmar, você descarta os rascunhos desta conta em todas as filiais neste
            navegador. Confira operações pendentes nos outros dispositivos antes de continuar.
          </p>
          <p>Não será possível desfazer a exclusão. Enviaremos uma confirmação para seu e-mail.</p>
          <div className="flex flex-wrap gap-stack-sm">
            <Button variant="secondary" disabled={action.pending} onClick={clear}>
              Cancelar
            </Button>
            <Button
              variant="danger-solid"
              disabled={session.writesPaused}
              loading={action.pending}
              onClick={() => void remove()}
            >
              Excluir definitivamente
            </Button>
          </div>
        </section>
      ) : (
        <>
          {user.hasPassword ? (
            <form
              className="flex flex-col gap-stack-sm"
              onSubmit={(event) => {
                event.preventDefault();
                if (password) {
                  action.clear();
                  setConfirm(true);
                }
              }}
            >
              <FormField label="Senha atual" required>
                <PasswordInput
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </FormField>
              <Button type="submit" disabled={!password}>
                Continuar
              </Button>
            </form>
          ) : google ? (
            <>
              <Button variant="secondary" loading={action.pending} onClick={() => void identify()}>
                Confirmar com Google
              </Button>
              <div ref={slot} />
            </>
          ) : (
            <Notice
              kind="warning"
              title="A confirmação com Google não está disponível neste momento."
            />
          )}
          <ButtonLink variant="text" href={'/conta' as never}>
            Voltar para Minha conta
          </ButtonLink>
        </>
      )}
    </div>
  );
}
