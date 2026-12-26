'use client';

import { PublicLinks } from '@/components/account/public-links';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ResponseUserProfileJson, getUserProfile } from '@loto/api';
import { getGetUserProfileQueryKey, useGetUserProfile } from '@loto/api/queries';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button, ButtonLink } from '@/components/ui/button';
import { DetailList } from '@/components/ui/detail-list';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import {
  AccountFailureNotice,
  isUncertain,
  useAccountAction,
  type AccountFailure,
} from './account-kit';
import { ForgotPassword } from './forgot-password';

/**
 * **Minha conta** (`GET /user/profile`; the name through the BFF, which keeps the session's display
 * name in step so every tab's shell shows it). The name is the only editable value; e-mail,
 * sign-in method and the platform marker are read-only facts.
 */
export function Profile() {
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const session = useSession();
  const profile = useGetUserProfile({
    request: { client },
    query: { refetchOnMount: 'always', refetchOnWindowFocus: false },
  });
  const action = useAccountAction();
  const loaded = profile.data?.data ?? null;
  const [name, setName] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [askLink, setAskLink] = useState(false);
  const scope = useRef(session.snapshot.scope);
  // A session change under this screen ends what it was doing; a late answer is ignored.
  useEffect(() => {
    if (scope.current === session.snapshot.scope) return;
    scope.current = session.snapshot.scope;
    action.detach();
  }, [session.snapshot.scope, action]);

  const value = name ?? loaded?.name ?? '';
  const changed = loaded !== null && value.trim() !== loaded.name;
  const refused = (result: {
    status: number;
    errorMessages: readonly string[];
    retryAfterSeconds: number | null;
  }): AccountFailure => ({
    kind: 'session-refused',
    status: result.status,
    messages: result.errorMessages,
    retryAfterSeconds: result.retryAfterSeconds,
  });
  const keep = (next: ResponseUserProfileJson) =>
    queries.setQueryData<Awaited<ReturnType<typeof getUserProfile>>>(
      getGetUserProfileQueryKey(),
      (old) => (old === undefined ? old : { ...old, data: next }),
    );
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || action.pending) return;
    setSaved(false);
    const result = await action.run(() => session.profile(value.trim()));
    if (result === null) return;
    if (!result.ok) {
      action.fail(refused(result));
      return;
    }
    keep(result.profile);
    setName(null);
    setSaved(true);
  }
  // A lost answer is settled by reading what the server holds (which also brings the shell's name
  // in step), never by saving again on its own.
  async function verify() {
    const read = await action.run(() => session.profile());
    if (read === null || !read.ok) {
      if (read !== null && !read.ok) action.fail(refused(read));
      return;
    }
    keep(read.profile);
    if (read.profile.name === value.trim()) {
      setName(null);
      setSaved(true);
    }
  }

  if (profile.isPending)
    return (
      <LoadingRegion
        loading
        label="Carregando sua conta"
        skeleton={
          <div className="flex flex-col gap-stack-sm">
            <Skeleton className="h-size-control-height" />
            <Skeleton className="h-size-control-height" />
          </div>
        }
      />
    );
  if (loaded === null)
    return (
      <Notice
        kind="danger"
        title="Não foi possível ler sua conta."
        actions={
          <Button variant="secondary" onClick={() => void profile.refetch()}>
            Tentar novamente
          </Button>
        }
      />
    );
  return (
    <div className="flex flex-col gap-stack-lg">
      <DetailList
        rows={[
          { label: 'E-mail', value: loaded.email },
          {
            label: 'Forma de entrada',
            value: loaded.hasPassword
              ? 'Senha definida'
              : 'Sem senha — esta conta entra com Google',
          },
          ...(loaded.isPlatformOperator ? [{ label: 'Operador da plataforma', value: 'Sim' }] : []),
        ]}
      />
      <section aria-labelledby="perfil-nome" className="flex flex-col gap-stack-md">
        <h2 id="perfil-nome" className="type-section-title">
          Nome
        </h2>
        <form
          noValidate
          onSubmit={(event) => void save(event)}
          className="flex flex-col gap-stack-md"
          aria-busy={action.pending}
        >
          {saved ? <Notice kind="success" title="Nome atualizado" /> : null}
          <AccountFailureNotice
            failure={action.failure}
            attempt={action.attempt}
            uncertain={{
              body: 'O nome pode já ter sido alterado. Verifique antes de salvar de novo.',
              actions: (
                <Button variant="secondary" onClick={() => void verify()}>
                  Verificar o nome salvo
                </Button>
              ),
            }}
          />
          <FormField
            label="Nome"
            required
            helper={changed ? undefined : 'Altere o nome para poder salvar.'}
          >
            <Input
              autoComplete="name"
              maxLength={255}
              value={value}
              onChange={(event) => {
                setSaved(false);
                setName(event.target.value);
              }}
              readOnly={action.pending}
            />
          </FormField>
          <div>
            <Button
              type="submit"
              variant="primary"
              disabled={!changed || isUncertain(action.failure)}
              loading={action.pending}
              loadingLabel="Salvando…"
            >
              Salvar
            </Button>
          </div>
        </form>
      </section>
      <section aria-labelledby="perfil-senha" className="flex flex-col gap-stack-md">
        <h2 id="perfil-senha" className="type-section-title">
          Senha
        </h2>
        {loaded.hasPassword ? (
          <div>
            <ButtonLink href={'/conta/senha' as never} variant="secondary">
              Alterar senha
            </ButtonLink>
          </div>
        ) : askLink ? (
          <ForgotPassword
            fixedEmail={loaded.email}
            back={{ label: 'Voltar', onBack: () => setAskLink(false) }}
          />
        ) : (
          <>
            <p className="type-body text-text-secondary">
              Esta conta ainda não tem senha. Enviaremos ao seu e-mail um link para criar uma.
              Quando a senha for criada, todas as sessões desta conta serão encerradas.
            </p>
            <div>
              <Button variant="secondary" onClick={() => setAskLink(true)}>
                Receber link para criar senha
              </Button>
            </div>
          </>
        )}
      </section>
      <PublicLinks current="conta" />
      <div>
        <ButtonLink href={'/conta/excluir' as never} variant="danger">
          Excluir conta
        </ButtonLink>
      </div>
    </div>
  );
}
