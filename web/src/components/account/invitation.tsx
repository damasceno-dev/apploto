'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  getBranchMyBranches,
  postInvitationAccept,
  postInvitationDecline,
  postInvitationPreview,
  type ResponseAcceptInvitationJson,
  type ResponseInvitationPreviewJson,
} from '@loto/api';
import { roleLabels } from '@loto/core';
import { useCapability } from '@/client/account/capability';
import type { GoogleProvider } from '@/client/account/google';
import { useSession } from '@/client/session/session-provider';
import { AuditInstant } from '@/client/format/audit-instant';
import { PasswordLogin } from '@/components/entry/password-login';
import { Button, ButtonLink } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { Radio, RadioGroup } from '@/components/ui/choice';
import { Tabs } from '@/components/ui/tabs';
import { useCompact } from '@/components/ui/use-media-query';
import type { SessionSnapshot } from '@/lib/bff-protocol';
import { landingFor } from '@/lib/route-policy';
import {
  AccountFailureNotice,
  NewPasswordFields,
  failureMessages,
  isRateLimited,
  passwordReady,
  useAccountAction,
  type AccountFailure,
} from './account-kit';
import { GoogleEntry } from './google-entry';

type Path = 'password' | 'google' | 'login';

type Outcome =
  /**
   * The server answered that the person joined. `branchId` is the branch that answer identifies;
   * null sends them to the picker.
   */
  | { readonly kind: 'joined'; readonly branchId: string | null }
  /** The answer was lost, and no membership has the invited branch's name (yet). */
  | { readonly kind: 'absent' }
  /**
   * The answer was lost, and a membership has the invited branch's name. Names are not unique and
   * neither the preview nor the memberships say which branch the invitation is for, so this proves
   * nothing: no success, no branch to open.
   */
  | { readonly kind: 'unconfirmed' };

/** The picker as an explicit choice: it lists even a single branch instead of opening it. */
const pickerAddress = '/filiais?escolher=1';

/**
 * What this page knows about its invitation, in memory for this document only. Every new session
 * scope remounts the screen (Criar conta, Entrar e aceitar, Google, Sair), so the preview, the
 * result and the step that follows a sign-in live here, keyed by the code, instead of in the screen.
 */
interface Flow {
  readonly token: string;
  readonly summary: ResponseInvitationPreviewJson | null;
  /** Sent at most once per page; never reset, whatever the answer. */
  readonly previewed: boolean;
  readonly outcome: Outcome | null;
  readonly declined: boolean;
  /** After an identity change this screen caused: accept with the new session, or read memberships. */
  readonly next: 'accept' | 'settle' | null;
}
let flow: Flow | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function updateFlow(token: string, change: Partial<Omit<Flow, 'token'>>) {
  const base: Flow =
    flow?.token === token
      ? flow
      : { token, summary: null, previewed: false, outcome: null, declined: false, next: null };
  flow = { ...base, ...change };
  for (const listener of listeners) listener();
}
const noFlow = () => null;

const paths = [
  { id: 'password', label: 'Criar conta com senha' },
  { id: 'google', label: 'Continuar com Google' },
  { id: 'login', label: 'Já tenho conta' },
] as const;

/**
 * **Convite** (`/invitation#token=…`). The code is read once into memory and stripped from the
 * address; previewing, accepting, registering and declining each send it once. After a lost answer
 * memberships are read, never the command sent again; they can show that the access is missing, but
 * not that this invitation gave it, so only the command's own answer is reported as success.
 */
export function Invitation({ google }: { readonly google: GoogleProvider }) {
  const capability = useCapability('/invitation');
  // Leaving the route in the app forgets this invitation, as the capability read is forgotten.
  useEffect(
    () => () => {
      window.setTimeout(() => {
        if (window.location.pathname !== '/invitation') flow = null;
      }, 0);
    },
    [],
  );
  const session = useSession();
  const compact = useCompact();
  const preview = useAccountAction();
  const command = useAccountAction();
  const [path, setPath] = useState<Path>('password');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [googleName, setGoogleName] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleProof, setGoogleProof] = useState(false);
  /** While conferring with Google: the server refused that sign-in, so nothing was confirmed. */
  const [googleRefused, setGoogleRefused] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [checking, setChecking] = useState(false);
  /**
   * After a lost Criar conta or Continuar com Google, signing in (by either method) reads
   * memberships instead of sending the invitation again.
   */
  const [settleOnSignIn, setSettleOnSignIn] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const token = capability?.kind === 'token' ? capability.token : null;
  const signedIn = session.snapshot.user;
  const held = useSyncExternalStore(
    subscribe,
    () => (token !== null && flow?.token === token ? flow : null),
    noFlow,
  );
  const summary = held?.summary ?? null;
  const outcome = held?.outcome ?? null;
  const declined = held?.declined ?? false;
  const setOutcome = (next: Outcome) => {
    if (token !== null) updateFlow(token, { outcome: next, next: null });
  };

  // One preview per page: the code is not sent again on its own, nor by a remounted screen.
  useEffect(() => {
    if (token === null) return;
    const current = flow?.token === token ? flow : null;
    if (current?.previewed) return;
    updateFlow(token, { previewed: true });
    void preview
      .run((options) => postInvitationPreview({ token }, options))
      .then((result) => {
        if (result === null) return;
        updateFlow(token, { summary: result.data });
        requestAnimationFrame(() => heading.current?.focus());
      });
  }, [token, preview]);

  // A session change (Sair, another account in another tab) ends what was open; late answers of the
  // old session are ignored.
  const scope = useRef(session.snapshot.scope);
  useEffect(() => {
    if (scope.current === session.snapshot.scope) return;
    scope.current = session.snapshot.scope;
    command.detach();
    command.clear();
    setDeclining(false);
  }, [session.snapshot.scope, command]);

  // The step that follows a sign-in this screen caused, run once by the screen of the new session.
  const pendingNext = held?.next ?? null;
  useEffect(() => {
    if (token === null || signedIn === null || summary === null || outcome !== null) return;
    if (pendingNext === 'accept') void accept();
    else if (pendingNext === 'settle') {
      updateFlow(token, { next: null });
      void checkAccess();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the step or identity changes
  }, [pendingNext, signedIn, token, summary, outcome]);

  // After a lost answer: does this identity have any branch with the invited name now?
  async function checkAccess() {
    if (token === null || summary === null) return;
    setChecking(true);
    const read = await command.run((options) => getBranchMyBranches(options));
    setChecking(false);
    // The command's own answer, when it did arrive meanwhile, outranks this read.
    if (read === null || (flow?.token === token && flow.outcome !== null)) return;
    const sameName = read.data.branches.some((branch) => branch.name === summary.branchName);
    setOutcome({ kind: sameName ? 'unconfirmed' : 'absent' });
  }

  async function accept() {
    if (token === null) return;
    updateFlow(token, { next: null });
    const result = await command.run((options) => postInvitationAccept({ token }, options));
    if (result === null) return;
    const accepted: ResponseAcceptInvitationJson = result.data;
    setOutcome({ kind: 'joined', branchId: accepted.branchId });
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (token === null || name.trim() === '' || !passwordReady(password, repeat)) return;
    // The account is created and signed in at once, which remounts this screen. The answer is kept
    // for the page as soon as it arrives; if only the session arrived, the new screen reads
    // memberships instead.
    updateFlow(token, { next: 'settle' });
    const result = await command.run(async () => {
      const answer = await session.registerInvitation({ token, name: name.trim(), password });
      if (answer.ok) joined(answer.snapshot);
      return answer;
    });
    setPassword('');
    setRepeat('');
    if (result === null || result.ok) return;
    updateFlow(token, { next: null });
    command.fail(refusal(result));
  }

  // The server joined the invited branch and signed in. The session opens a branch by itself only
  // when it is the person's single membership, which is then the one just given; with several, the
  // answer does not say which, and the person chooses.
  function joined(snapshot: SessionSnapshot) {
    setOutcome({ kind: 'joined', branchId: snapshot.branch?.id ?? null });
  }

  async function decline() {
    if (token === null) return;
    const result = await command.run((options) => postInvitationDecline({ token }, options));
    setDeclining(false);
    if (result === null) return;
    updateFlow(token, { declined: true });
  }

  async function open(branchId: string | null) {
    setLeaving(true);
    if (branchId === null) {
      window.location.assign(new URL(pickerAddress, window.location.origin).href);
      return;
    }
    const result = await session.selectBranch(branchId);
    window.location.assign(
      result.ok ? landingFor(result.snapshot) : new URL(pickerAddress, window.location.origin).href,
    );
  }

  async function switchAccount() {
    setLeaving(true);
    await session.logout().catch(() => null);
    setLeaving(false);
  }

  if (capability === null || (token !== null && preview.pending && summary === null))
    return (
      <LoadingRegion
        loading
        label="Carregando o convite"
        skeleton={
          <div className="flex flex-col gap-stack-sm">
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        }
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
              : 'Este link de convite não é válido.'
          }
        >
          Peça um novo convite a quem administra a lotérica.
        </Notice>
        <ButtonLink href="/entrar">Ir para entrar</ButtonLink>
      </div>
    );
  if (declined)
    return (
      <div className="flex flex-col gap-stack-md">
        <Notice kind="success" title="Convite recusado." />
        <ButtonLink href="/entrar" variant="primary">
          Ir para entrar
        </ButtonLink>
      </div>
    );
  if (summary === null) {
    if (
      isRateLimited(preview.failure) ||
      preview.failure?.kind === 'not-sent' ||
      preview.failure?.kind === 'uncertain'
    )
      return (
        <div className="flex flex-col gap-stack-md">
          <AccountFailureNotice failure={preview.failure} attempt={preview.attempt} />
          <p className="type-body">
            O link continua guardado apenas nesta página. Para tentar de novo, abra o link do e-mail
            outra vez.
          </p>
        </div>
      );
    return (
      <div className="flex flex-col gap-stack-md">
        <Notice
          kind="danger"
          live="assertive"
          title={failureMessages(preview.failure)[0] ?? 'Este convite não pode mais ser usado.'}
          messages={failureMessages(preview.failure).slice(1)}
        >
          Peça um novo convite a quem administra a lotérica.
        </Notice>
        <ButtonLink href="/entrar">Ir para entrar</ButtonLink>
      </div>
    );
  }

  const role = roleLabels[summary.role] ?? summary.role;
  const summaryBlock = (
    <section aria-labelledby="convite-resumo" className="flex flex-col gap-stack-xs">
      <h2
        id="convite-resumo"
        ref={heading}
        tabIndex={-1}
        className="type-section-title outline-none"
      >
        Você foi convidado para {summary.branchName} como {role}.
      </h2>
      <p className="type-body">
        Válido até <AuditInstant value={summary.expiresAt} />
      </p>
      {summary.operatorName ? (
        <p className="type-body">Você será vinculado ao operador {summary.operatorName}.</p>
      ) : null}
      <p className="type-helper text-text-secondary">Use o e-mail que recebeu este convite.</p>
    </section>
  );

  if (outcome !== null)
    return (
      <div className="flex flex-col gap-stack-md">
        {summaryBlock}
        {outcome.kind === 'joined' ? (
          <>
            <Notice kind="success" title={`Você agora faz parte de ${summary.branchName}.`} />
            <div>
              <Button
                variant="primary"
                loading={leaving}
                onClick={() => void open(outcome.branchId)}
              >
                {outcome.branchId === null ? 'Escolher filial' : `Abrir ${summary.branchName}`}
              </Button>
            </div>
          </>
        ) : (
          <>
            {outcome.kind === 'absent' ? (
              <Notice kind="warning" title="Não encontramos este acesso ainda.">
                A resposta do servidor não chegou e a lotérica do convite não aparece entre as suas.
                Abra o link do e-mail outra vez para tentar novamente.
              </Notice>
            ) : (
              <Notice kind="warning" title="Não foi possível confirmar se o convite foi aceito.">
                A resposta do servidor não chegou. Você tem acesso a uma lotérica com o nome{' '}
                {summary.branchName}, mas ela pode não ser a do convite. Confira suas filiais antes
                de abrir. Se a do convite não estiver na lista, abra o link do e-mail outra vez.
              </Notice>
            )}
            <ButtonLink href={pickerAddress as never}>Ver minhas filiais</ButtonLink>
          </>
        )}
      </div>
    );

  // Signed in, memberships say whether the invitation was used. Signed out (a lost Criar conta),
  // signing in with the invited e-mail and the chosen password proves whether the account exists,
  // and then memberships are read: the invitation is never sent again.
  const uncertainAccess =
    signedIn !== null
      ? {
          body: 'O convite pode já ter sido usado. Verifique antes de tentar de novo.',
          actions: (
            <Button variant="secondary" loading={checking} onClick={() => void checkAccess()}>
              Verifique se você já tem acesso
            </Button>
          ),
        }
      : {
          body: 'A conta pode já ter sido criada. Entre com o e-mail do convite e a senha escolhida para conferir antes de tentar de novo.',
          actions: (
            <Button
              variant="secondary"
              onClick={() => {
                command.clear();
                setSettleOnSignIn(true);
                setPath('login');
              }}
            >
              Entrar para conferir
            </Button>
          ),
        };
  const mismatch =
    command.failure !== null &&
    failureMessages(command.failure).includes(
      'Entre com a conta correspondente ao e-mail do convite.',
    );
  const busy = command.pending || googleBusy || leaving;

  const footer = (
    <div className="border-t border-border-subtle pt-stack-md">
      <Button
        variant="text"
        className="text-feedback-danger-fg"
        disabled={busy}
        onClick={() => setDeclining(true)}
      >
        Recusar convite
      </Button>
      <ConfirmDialog
        open={declining}
        onDismiss={() => setDeclining(false)}
        onConfirm={() => void decline()}
        title="Recusar convite?"
        consequence="O convite deixará de valer."
        confirmLabel="Recusar convite"
        busyLabel="Recusando…"
        destructive
        busy={command.pending}
      />
    </div>
  );

  if (signedIn !== null)
    return (
      <div className="flex flex-col gap-stack-lg">
        {summaryBlock}
        <section aria-label="Sessão atual" className="flex flex-col gap-stack-md">
          <p className="type-body-strong">Você entrou como {signedIn.email}</p>
          <AccountFailureNotice
            failure={command.failure}
            attempt={command.attempt}
            uncertain={uncertainAccess}
          />
          <div className="flex flex-wrap gap-inline-md">
            {mismatch ? null : (
              <Button
                variant="primary"
                loading={command.pending}
                loadingLabel="Aceitando…"
                disabled={leaving}
                onClick={() => void accept()}
              >
                Aceitar convite
              </Button>
            )}
            <Button
              variant={mismatch ? 'primary' : 'secondary'}
              loading={leaving}
              disabled={command.pending}
              onClick={() => void switchAccount()}
            >
              Sair e usar outra conta
            </Button>
          </div>
        </section>
        {footer}
      </div>
    );

  const passwordPanel = (
    <form
      noValidate
      onSubmit={(event) => void register(event)}
      className="flex flex-col gap-stack-md"
      aria-busy={command.pending}
    >
      <AccountFailureNotice
        failure={command.failure}
        attempt={command.attempt}
        uncertain={uncertainAccess}
      />
      <FormField label="Nome" required>
        <Input
          autoComplete="name"
          maxLength={255}
          value={name}
          onChange={(event) => setName(event.target.value)}
          readOnly={busy}
        />
      </FormField>
      <NewPasswordFields
        password={password}
        repeat={repeat}
        onPassword={setPassword}
        onRepeat={setRepeat}
        disabled={busy}
        labels={{ password: 'Senha', repeat: 'Repita a senha' }}
      />
      <Button
        type="submit"
        variant="primary"
        loading={command.pending}
        loadingLabel="Criando conta…"
        disabled={name.trim() === '' || !passwordReady(password, repeat) || googleBusy}
      >
        Criar conta e entrar
      </Button>
    </form>
  );
  const googlePanel =
    google === null ? (
      <Notice kind="info" title="A entrada com Google não está disponível." />
    ) : (
      <div className="flex flex-col gap-stack-md">
        {googleProof || settleOnSignIn ? null : (
          <FormField
            label="Seu nome"
            helper="Usado se esta conta Google ainda não existir no Lotero."
          >
            <Input
              autoComplete="name"
              maxLength={255}
              value={googleName}
              onChange={(event) => setGoogleName(event.target.value)}
              readOnly={busy}
            />
          </FormField>
        )}
        {/* One place in the tree through every step: the entry holds the challenge being proved. */}
        <GoogleEntry
          provider={google}
          disabled={command.pending}
          label={settleOnSignIn ? 'Entrar com Google para conferir' : undefined}
          onBusy={(active) => {
            setGoogleBusy(active);
            if (!active || token === null) return;
            setGoogleRefused(false);
            // If only the session arrives, the new screen reads memberships (as in Criar conta).
            updateFlow(token, { next: 'settle' });
          }}
          extra={
            settleOnSignIn
              ? undefined
              : () => ({ invitationToken: token ?? '', name: googleName.trim() || null })
          }
          onSignedIn={(snapshot) => {
            if (!settleOnSignIn) joined(snapshot);
          }}
          onProof={setGoogleProof}
          unconfirmed={{
            body: 'O convite pode já ter sido usado. Entre com a mesma conta Google para conferir antes de tentar de novo; o convite não será enviado outra vez.',
            onLost: () => setSettleOnSignIn(true),
          }}
          onRefused={() => setGoogleRefused(true)}
        />
        {settleOnSignIn && googleRefused && !googleProof ? (
          <div className="flex flex-col gap-stack-sm">
            <p className="type-body">
              Não foi possível conferir com esta conta. Se ela ainda não existe no Lotero, tente o
              convite de novo.
            </p>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setGoogleRefused(false);
                setSettleOnSignIn(false);
              }}
            >
              Tentar o convite de novo
            </Button>
          </div>
        ) : null}
      </div>
    );
  const loginPanel = (
    <PasswordLogin
      submitLabel="Entrar e aceitar"
      embedded={{
        // Signing in is the first half of the press; accepting with that session is the second.
        onSignedIn: () => {
          if (token !== null) updateFlow(token, { next: settleOnSignIn ? 'settle' : 'accept' });
        },
      }}
    />
  );

  const panel = path === 'password' ? passwordPanel : path === 'google' ? googlePanel : loginPanel;
  const choosePath = (next: string) => {
    if (busy) return;
    command.clear();
    setPath(next as Path);
  };

  return (
    <div className="flex flex-col gap-stack-lg">
      {summaryBlock}
      {compact ? (
        // Compact: the three ways in are stacked choices, so no label is cut or scrolled away.
        <div className="flex flex-col gap-stack-md">
          {googleProof ? null : (
            <RadioGroup legend="Como você quer entrar" value={path} onValueChange={choosePath}>
              {paths.map((option) => (
                <Radio
                  key={option.id}
                  value={option.id}
                  label={option.label}
                  disabled={busy && option.id !== path}
                />
              ))}
            </RadioGroup>
          )}
          {panel}
        </div>
      ) : (
        <Tabs
          label="Como você quer entrar"
          items={paths}
          selected={path}
          onSelect={choosePath}
          panel={panel}
          panelOnly={googleProof}
        />
      )}
      {googleProof ? null : footer}
    </div>
  );
}

function refusal(result: {
  readonly status: number;
  readonly errorMessages: readonly string[];
  readonly retryAfterSeconds: number | null;
}): AccountFailure {
  return {
    kind: 'session-refused',
    status: result.status,
    messages: result.errorMessages,
    retryAfterSeconds: result.retryAfterSeconds,
  };
}
