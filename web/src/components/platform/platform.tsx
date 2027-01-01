'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  getPlatformOnboardingRequestId,
  postPlatformOnboarding,
  postPlatformOnboardingRequestIdReissueOwnerInvitation,
  type RequestOperateBranchJson,
  type ResponseOperatedOnboardingJson,
  type ApiErrorCode,
} from '@loto/api';
import { useGetPlatformOnboarding } from '@loto/api/queries';
import { formatCnpj, formatPhone } from '@loto/core';
import { AuditInstant } from '@/client/format/audit-instant';
import {
  classifyMutationError,
  failureCode,
  type MutationFailure,
} from '@/client/mutations/classify';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import type { StoragePartition } from '@/client/storage/partition';
import { Pager } from '@/components/reports/report-kit';
import { StatusBadge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/choice';
import { DetailList } from '@/components/ui/detail-list';

import { FormField } from '@/components/ui/form-field';
import { IdentifierInput, Input } from '@/components/ui/input';
import { ErrorSummary, Notice } from '@/components/ui/notice';
import { Stepper, type StepStatus } from '@/components/ui/stepper';
import {
  clearSubmission,
  clearWizard,
  emptyWizard,
  forgetDeviceList,
  loadSubmission,
  loadWizard,
  platformPartition,
  saveSubmission,
  saveWizard,
  stepProblems,
  toRequest,
  type WizardInput,
} from './platform-store';

type View =
  | { readonly kind: 'home' }
  | { readonly kind: 'wizard' }
  | { readonly kind: 'result'; readonly onboarding: ResponseOperatedOnboardingJson };

const listPageSize = 20;
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A definite failure, phrased for this area; 403 means the platform access is gone. */
function FailureNotice({ failure }: { readonly failure: MutationFailure }) {
  if (failure.kind === 'uncertain') return null;
  if (failure.kind === 'not-sent')
    return (
      <ErrorSummary title="Nada foi enviado. Verifique a conexão e tente novamente." items={[]} />
    );
  if (failure.kind === 'rejected' && failure.status === 403)
    return (
      <Notice
        kind="danger"
        title="Esta área exige acesso de operador da plataforma."
        messages={failure.messages}
        actions={<ButtonLink href="/filiais">Voltar para escolher a filial</ButtonLink>}
      />
    );
  if (failure.kind === 'auth-refused')
    return (
      <Notice
        kind="danger"
        title="Sua sessão terminou."
        messages={failure.messages}
        actions={<ButtonLink href="/entrar">Entrar novamente</ButtonLink>}
      />
    );
  return (
    <Notice
      kind="danger"
      title={
        failure.kind === 'rate-limited' && failure.retryAfterSeconds
          ? `Muitas tentativas. Tente novamente em ${failure.retryAfterSeconds} s.`
          : 'Não foi possível concluir.'
      }
      messages={failure.messages}
    />
  );
}

/**
 * **Plataforma** (platform operators): Nova lotérica, Consultar por código and the server's paged
 * list of every onboarding, newest first (gap AB). It never opens tenant data.
 */
export function Platform() {
  const { snapshot } = useSession();
  const { userId, email } = snapshot.user ?? {};
  const [partition, setPartition] = useState<StoragePartition | null>(null);
  const [view, setView] = useState<View>({ kind: 'home' });
  useEffect(() => {
    if (!userId || !email) return;
    let live = true;
    void platformPartition(userId, email).then((value) => {
      if (!live) return;
      setPartition(value);
      // A submission still awaiting a definite answer reopens its wizard.
      if (loadSubmission(value)) setView({ kind: 'wizard' });
    });
    return () => {
      live = false;
    };
  }, [userId, email]);
  if (partition === null) return null;
  const go = (next: View) => {
    setView(next);
    requestAnimationFrame(() => document.getElementById('plataforma-view')?.focus());
  };
  return (
    <div className="flex flex-col gap-stack-lg">
      {view.kind === 'home' ? (
        <Home
          partition={partition}
          onNew={() => go({ kind: 'wizard' })}
          onOpen={(o) => go({ kind: 'result', onboarding: o })}
        />
      ) : view.kind === 'wizard' ? (
        <Wizard
          partition={partition}
          onCreated={(onboarding) => go({ kind: 'result', onboarding })}
          onLeave={() => go({ kind: 'home' })}
        />
      ) : (
        <OnboardingResult onboarding={view.onboarding} onBack={() => go({ kind: 'home' })} />
      )}
    </div>
  );
}

function Home({
  partition,
  onNew,
  onOpen,
}: {
  readonly partition: StoragePartition;
  readonly onNew: () => void;
  readonly onOpen: (onboarding: ResponseOperatedOnboardingJson) => void;
}) {
  const client = useScopedApiClient();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [failure, setFailure] = useState<MutationFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const list = useGetPlatformOnboarding(
    { Page: page, PageSize: listPageSize },
    { request: { client } },
  );
  const listed = list.data?.data;
  // Earlier builds kept a device-only list; the server's list replaces it.
  useEffect(() => {
    forgetDeviceList(partition);
  }, [partition]);
  const lookup = async (requestId: string) => {
    setBusy(true);
    setFailure(null);
    try {
      const read = await getPlatformOnboardingRequestId(requestId, { client });
      onOpen(read.data);
    } catch (error) {
      setFailure(classifyMutationError(error));
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = code.trim();
    if (!requestIdPattern.test(value)) {
      setCodeError('Informe o código do cadastro completo (36 caracteres).');
      return;
    }
    setCodeError(null);
    void lookup(value.toLowerCase());
  };
  return (
    <>
      <h2 id="plataforma-view" tabIndex={-1} className="type-section-title outline-none">
        Cadastros de lotéricas
      </h2>
      <div>
        <Button variant="primary" onClick={onNew}>
          Nova lotérica
        </Button>
      </div>
      <form noValidate onSubmit={submit} className="flex flex-wrap items-end gap-inline-md">
        <FormField
          label="Consultar por código"
          helper="O código do cadastro aparece no resultado e na linha de comando."
          error={codeError ?? undefined}
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </FormField>
        <Button type="submit" variant="secondary" loading={busy} loadingLabel="Consultando…">
          Consultar
        </Button>
      </form>
      {failure ? (
        failure.kind === 'uncertain' ? (
          <Notice
            kind="warning"
            title="Não foi possível ler o cadastro agora."
            messages={failure.messages}
          />
        ) : (
          <FailureNotice failure={failure} />
        )
      ) : null}
      <section className="flex flex-col gap-stack-sm" aria-labelledby="cadastros-servidor">
        <h3 id="cadastros-servidor" className="type-body-strong">
          Cadastros feitos
        </h3>
        <p className="type-helper text-text-secondary">
          Todos os cadastros de lotéricas, do mais recente para o mais antigo. Esta lista não dá
          acesso aos dados das lotéricas.
        </p>
        {list.isError ? (
          <Notice kind="danger" title="Não foi possível ler os cadastros." live="assertive">
            <Button variant="secondary" onClick={() => void list.refetch()}>
              Tentar ler de novo
            </Button>
          </Notice>
        ) : !listed ? (
          <p role="status" className="type-body">
            Carregando cadastros…
          </p>
        ) : listed.items.length === 0 ? (
          <p className="type-body">
            {listed.totalCount > 0 ? 'Nenhum cadastro nesta página.' : 'Nenhum cadastro ainda.'}
          </p>
        ) : (
          <>
            <ul className="flex flex-col gap-stack-sm" aria-label="Cadastros feitos">
              {listed.items.map((row) => (
                <li
                  key={row.requestId}
                  className="flex flex-wrap items-center justify-between gap-inline-md border-b border-border-subtle pb-stack-sm"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="type-body-strong">{row.branchName}</span>
                    <span className="type-helper text-text-secondary">
                      Criado em <AuditInstant value={row.createdAt} /> · Responsável:{' '}
                      <span className="break-all">{row.ownerEmail}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-inline-sm type-helper">
                      Convite do responsável:{' '}
                      <StatusBadge domain="invitation-status" value={row.ownerInvitationStatus} />
                    </span>
                  </span>
                  <Button
                    size="small"
                    variant="secondary"
                    aria-label={`Ver: ${row.branchName}`}
                    disabled={busy}
                    onClick={() => void lookup(row.requestId)}
                  >
                    Ver
                  </Button>
                </li>
              ))}
            </ul>
            {listed.totalCount > listed.pageSize ? (
              <Pager
                page={listed.page}
                pageSize={listed.pageSize}
                totalCount={listed.totalCount}
                totalPages={Math.ceil(listed.totalCount / listed.pageSize)}
                label="cadastros"
                busy={list.isFetching}
                onPage={setPage}
              />
            ) : null}
          </>
        )}
      </section>
    </>
  );
}

const steps = [
  'Lotérica',
  'Terminais',
  'Produtos adicionais',
  'Operadores',
  'Responsável e revisão',
];

function Wizard({
  partition,
  onCreated,
  onLeave,
}: {
  readonly partition: StoragePartition;
  readonly onCreated: (onboarding: ResponseOperatedOnboardingJson) => void;
  readonly onLeave: () => void;
}) {
  const client = useScopedApiClient();
  const [frozen, setFrozen] = useState<RequestOperateBranchJson | null>(() =>
    loadSubmission(partition),
  );
  const [input, setInput] = useState<WizardInput>(() => loadWizard(partition) ?? emptyWizard);
  const [step, setStep] = useState(frozen ? 4 : 0);
  const [visited, setVisited] = useState<Set<number>>(() => new Set(frozen ? [0, 1, 2, 3] : []));
  const [failure, setFailure] = useState<MutationFailure | null>(
    frozen ? { kind: 'uncertain', messages: [], reason: 'no-response' } : null,
  );
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(true);
  const sending = useRef(false);
  const problems = stepProblems(input);
  const locked = frozen !== null;

  const update = (next: WizardInput) => {
    if (locked) return;
    setInput(next);
    setKept(saveWizard(partition, next).ok);
  };
  const go = (next: number) => {
    setVisited((value) => new Set(value).add(step));
    setStep(next);
    requestAnimationFrame(() => document.getElementById('plataforma-view')?.focus());
  };
  const send = async () => {
    if (sending.current) return;
    if (Object.values(problems).some((list) => list.length > 0)) {
      setFailure(null);
      return;
    }
    // Frozen at the first submission; a resend uses the identical id and payload.
    const request = frozen ?? toRequest(crypto.randomUUID(), input);
    if (frozen === null) {
      saveSubmission(partition, request);
      setFrozen(request);
    }
    sending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await postPlatformOnboarding(request, { client });
      clearWizard(partition);
      onCreated(result.data);
    } catch (error) {
      const classified = classifyMutationError(error);
      setFailure(classified);
      if (
        classified.kind === 'rejected' ||
        classified.kind === 'not-sent' ||
        classified.kind === 'rate-limited' ||
        classified.kind === 'auth-refused' ||
        (classified.kind === 'conflict' && !isRequestConflict(classified))
      ) {
        // Nothing was created: the input becomes editable and the next send mints a new id.
        clearFrozen();
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const clearFrozen = () => {
    // Only the submission record: the typed input stays.
    setFrozen(null);
    clearSubmission(partition);
  };
  const restart = () => {
    clearWizard(partition);
    setFrozen(null);
    setInput(emptyWizard);
    setFailure(null);
    setVisited(new Set());
    go(0);
  };

  const status = (index: number): StepStatus =>
    index === step
      ? 'current'
      : (problems[index]?.length ?? 0) > 0 && visited.has(index)
        ? 'failed'
        : visited.has(index)
          ? 'done'
          : 'not-started';
  const nav = (
    <div className="flex flex-wrap gap-inline-md">
      {step > 0 ? (
        <Button variant="secondary" onClick={() => go(step - 1)}>
          Voltar
        </Button>
      ) : null}
      {step < 4 ? (
        <Button variant="primary" onClick={() => go(step + 1)}>
          Continuar
        </Button>
      ) : null}
      {locked ? null : (
        <Button variant="text" onClick={onLeave}>
          Sair e continuar depois
        </Button>
      )}
    </div>
  );

  return (
    <>
      <div className="grid gap-stack-lg medium:grid-cols-[minmax(12rem,16rem)_1fr]">
        <Stepper
          label="Passos de Nova lotérica"
          steps={steps.map((title, index) => ({
            title,
            status: status(index),
            action:
              index !== step && (visited.has(index) || index < step) ? (
                <Button size="small" variant="text" onClick={() => go(index)}>
                  Abrir
                </Button>
              ) : undefined,
          }))}
        />
        <section className="flex min-w-0 flex-col gap-stack-md" aria-labelledby="plataforma-view">
          <h2 id="plataforma-view" tabIndex={-1} className="type-section-title outline-none">
            {`Passo ${step + 1} de 5 · ${steps[step]}`}
          </h2>
          {kept ? null : (
            <Notice kind="warning" title="Não foi possível guardar neste dispositivo.">
              O que você digitou fica só nesta página até criar a lotérica.
            </Notice>
          )}
          {step === 0 ? (
            <fieldset className="flex flex-col gap-stack-md" disabled={locked}>
              <FormField label="Nome" required error={visited.has(0) ? problems[0]![0] : undefined}>
                <Input
                  autoComplete="off"
                  maxLength={255}
                  value={input.name}
                  onChange={(event) => update({ ...input, name: event.target.value })}
                />
              </FormField>
              <FormField label="CNPJ" optional>
                <IdentifierInput
                  kind="cnpj"
                  maxLength={18}
                  value={input.cnpj}
                  onValueChange={(cnpj) => update({ ...input, cnpj })}
                />
              </FormField>
              <FormField label="Endereço" optional>
                <Input
                  autoComplete="off"
                  maxLength={255}
                  value={input.address}
                  onChange={(event) => update({ ...input, address: event.target.value })}
                />
              </FormField>
              <FormField label="Telefone" optional>
                <IdentifierInput
                  kind="phone"
                  maxLength={20}
                  value={input.phone}
                  onValueChange={(phone) => update({ ...input, phone })}
                />
              </FormField>
            </fieldset>
          ) : step === 1 ? (
            <Rows
              locked={locked}
              label="terminal"
              items={input.terminals}
              limit={30}
              problems={problems[1]!}
              empty={{ name: '', pairedTabName: '' }}
              onChange={(terminals) =>
                update({
                  ...input,
                  terminals,
                  // A removed terminal leaves no dangling index behind.
                  operators: input.operators.map((row) => ({
                    ...row,
                    terminals: row.terminals.filter((index) => index < terminals.length),
                  })),
                })
              }
              render={(row, set, index) => (
                <>
                  <FormField label={`Nome do terminal ${index + 1}`} required>
                    <Input
                      autoComplete="off"
                      maxLength={255}
                      value={row.name}
                      onChange={(event) => set({ ...row, name: event.target.value })}
                    />
                  </FormField>
                  <FormField
                    label="Conta fiado pareada"
                    optional
                    helper="Cria uma conta fiado para este terminal."
                  >
                    <Input
                      autoComplete="off"
                      maxLength={255}
                      value={row.pairedTabName}
                      onChange={(event) => set({ ...row, pairedTabName: event.target.value })}
                    />
                  </FormField>
                </>
              )}
            />
          ) : step === 2 ? (
            <>
              <p className="type-body">Os produtos padrão são criados automaticamente.</p>
              <Rows
                locked={locked}
                label="produto"
                items={input.products}
                limit={30}
                problems={problems[2]!}
                empty=""
                onChange={(products) => update({ ...input, products })}
                render={(row, set, index) => (
                  <FormField label={`Produto ${index + 1}`} required>
                    <Input
                      autoComplete="off"
                      maxLength={255}
                      value={row}
                      onChange={(event) => set(event.target.value)}
                    />
                  </FormField>
                )}
              />
            </>
          ) : step === 3 ? (
            <Rows
              locked={locked}
              label="operador"
              items={input.operators}
              limit={50}
              problems={problems[3]!}
              empty={{ name: '', terminals: [] as readonly number[] }}
              onChange={(operators) => update({ ...input, operators })}
              render={(row, set, index) => (
                <>
                  <FormField label={`Nome do operador ${index + 1}`} required>
                    <Input
                      autoComplete="off"
                      maxLength={255}
                      value={row.name}
                      onChange={(event) => set({ ...row, name: event.target.value })}
                    />
                  </FormField>
                  {input.terminals.length > 0 ? (
                    <fieldset className="flex flex-col gap-stack-xs">
                      <legend className="type-label">Terminais</legend>
                      {input.terminals.map((terminal, at) => (
                        <Checkbox
                          key={at}
                          label={terminal.name || `Terminal ${at + 1}`}
                          checked={row.terminals.includes(at)}
                          onChange={(event) =>
                            set({
                              ...row,
                              terminals: event.target.checked
                                ? [...row.terminals, at].sort((a, b) => a - b)
                                : row.terminals.filter((value) => value !== at),
                            })
                          }
                        />
                      ))}
                    </fieldset>
                  ) : (
                    <p className="type-helper text-text-secondary">Nenhum terminal no passo 2.</p>
                  )}
                </>
              )}
            />
          ) : (
            <Review
              input={input}
              locked={locked}
              problems={problems}
              onEmail={(ownerEmail) => update({ ...input, ownerEmail })}
              onEdit={go}
            />
          )}
          {step === 4 ? (
            <div className="flex flex-col gap-stack-md">
              {failure?.kind === 'uncertain' && frozen ? (
                <Notice
                  kind="warning"
                  live="assertive"
                  title="Resultado não confirmado"
                  messages={failure.messages}
                  actions={
                    <Button
                      variant="secondary"
                      loading={busy}
                      loadingLabel="Criando…"
                      onClick={() => void send()}
                    >
                      Verificar e tentar novamente
                    </Button>
                  }
                >
                  <p>
                    O reenvio usa o mesmo código ({frozen.requestId}) e os mesmos dados: se a
                    lotérica já foi criada, ela é devolvida sem criar outra.
                  </p>
                </Notice>
              ) : null}
              {failure?.kind === 'conflict' && frozen && isRequestConflict(failure) ? (
                <Notice
                  kind="danger"
                  title="Este código de cadastro já foi usado com outros dados."
                  messages={failure.messages}
                  actions={
                    <Button variant="secondary" onClick={restart}>
                      Começar outro cadastro
                    </Button>
                  }
                />
              ) : failure && failure.kind !== 'uncertain' ? (
                <FailureNotice failure={failure} />
              ) : null}
              {failure?.kind === 'uncertain' && frozen ? null : (
                <div>
                  <Button
                    variant="primary"
                    loading={busy}
                    loadingLabel="Criando…"
                    disabled={Object.values(problems).some((list) => list.length > 0)}
                    disabledReason="Corrija os itens indicados na revisão."
                    onClick={() => void send()}
                  >
                    Criar lotérica
                  </Button>
                </div>
              )}
            </div>
          ) : null}
          {nav}
        </section>
      </div>
    </>
  );
}

/**
 * ONBOARDING_REQUEST_CONFLICT (spec §6.15): the one 409 that says this id is already used. Any other
 * 409 created nothing. The message shown stays the server's.
 */
const isRequestConflict = (failure: { readonly code?: string | null }) =>
  failureCode(failure) === ('ONBOARDING_REQUEST_CONFLICT' satisfies ApiErrorCode);

function Rows<T>({
  locked,
  label,
  items,
  limit,
  problems,
  empty,
  onChange,
  render,
}: {
  readonly locked: boolean;
  readonly label: string;
  readonly items: readonly T[];
  readonly limit: number;
  readonly problems: readonly string[];
  readonly empty: T;
  readonly onChange: (items: readonly T[]) => void;
  readonly render: (row: T, set: (row: T) => void, index: number) => ReactNode;
}) {
  return (
    <fieldset className="flex flex-col gap-stack-md" disabled={locked}>
      <legend className="sr-only">{`Lista de ${label}s`}</legend>
      {problems.length > 0 ? (
        <Notice kind="warning" title="Confira os itens abaixo." messages={problems} />
      ) : null}
      {items.length === 0 ? (
        <p className="type-body">Opcional: nenhum {label} adicionado.</p>
      ) : null}
      {items.map((row, index) => (
        <div
          key={index}
          className="flex flex-col gap-stack-sm rounded-panel border border-border-subtle p-inset-panel"
        >
          {render(
            row,
            (next) => onChange(items.map((item, at) => (at === index ? next : item))),
            index,
          )}
          <div>
            <Button
              size="small"
              variant="danger"
              aria-label={`Remover ${label} ${index + 1}`}
              onClick={() => onChange(items.filter((_, at) => at !== index))}
            >
              Remover
            </Button>
          </div>
        </div>
      ))}
      <div>
        <Button
          variant="secondary"
          disabled={items.length >= limit}
          disabledReason={`Até ${limit} itens.`}
          onClick={() => onChange([...items, empty])}
        >
          {`Adicionar ${label}`}
        </Button>
      </div>
    </fieldset>
  );
}

function Review({
  input,
  locked,
  problems,
  onEmail,
  onEdit,
}: {
  readonly input: WizardInput;
  readonly locked: boolean;
  readonly problems: Record<number, string[]>;
  readonly onEmail: (value: string) => void;
  readonly onEdit: (step: number) => void;
}) {
  const edit = (step: number) =>
    locked ? null : (
      <Button
        size="small"
        variant="text"
        aria-label={`Editar ${steps[step]}`}
        onClick={() => onEdit(step)}
      >
        Editar
      </Button>
    );
  const pending = [0, 1, 2, 3].flatMap((index) =>
    (problems[index] ?? []).map((message) => ({ message: `${steps[index]}: ${message}` })),
  );
  return (
    <div className="flex flex-col gap-stack-md">
      <FormField
        label="E-mail do responsável"
        required
        error={input.ownerEmail ? problems[4]![0] : undefined}
      >
        <Input
          type="email"
          autoComplete="off"
          readOnly={locked}
          value={input.ownerEmail}
          onChange={(event) => onEmail(event.target.value)}
        />
      </FormField>
      {pending.length > 0 ? <ErrorSummary title="Corrija antes de criar" items={pending} /> : null}
      <Card title="Lotérica" titleLevel={3} actions={edit(0)}>
        <DetailList
          rows={[
            { label: 'Nome', value: input.name || '—' },
            { label: 'CNPJ', value: input.cnpj ? formatCnpj(input.cnpj) : '—' },
            { label: 'Endereço', value: input.address || '—' },
            { label: 'Telefone', value: input.phone ? formatPhone(input.phone) : '—' },
          ]}
        />
      </Card>
      <Card title={`Terminais · ${input.terminals.length}`} titleLevel={3} actions={edit(1)}>
        <ul className="type-body">
          {input.terminals.map((row, index) => (
            <li key={index}>
              {row.name}
              {row.pairedTabName ? ` · conta fiado ${row.pairedTabName}` : ''}
            </li>
          ))}
        </ul>
      </Card>
      <Card
        title={`Produtos adicionais · ${input.products.length}`}
        titleLevel={3}
        actions={edit(2)}
      >
        <ul className="type-body">
          {input.products.map((row, index) => (
            <li key={index}>{row}</li>
          ))}
        </ul>
      </Card>
      <Card title={`Operadores · ${input.operators.length}`} titleLevel={3} actions={edit(3)}>
        <ul className="type-body">
          {input.operators.map((row, index) => (
            <li key={index}>
              {row.name}
              {row.terminals.length
                ? ` · ${row.terminals.map((at) => input.terminals[at]?.name ?? `Terminal ${at + 1}`).join(', ')}`
                : ''}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

export function OnboardingResult({
  onboarding: initial,
  onBack,
}: {
  readonly onboarding: ResponseOperatedOnboardingJson;
  readonly onBack: () => void;
}) {
  const client = useScopedApiClient();
  const [onboarding, setOnboarding] = useState(initial);
  const [failure, setFailure] = useState<MutationFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const erased = onboarding.recipientErased === true;
  const reissuable =
    !erased &&
    onboarding.ownerInvitationStatus !== 'Accepted' &&
    (onboarding.deliveryStatus === 'Failed' ||
      onboarding.ownerInvitationStatus === 'Expired' ||
      onboarding.ownerInvitationStatus === 'Declined');
  const reread = async () => {
    const read = await getPlatformOnboardingRequestId(onboarding.requestId, { client });
    setOnboarding(read.data);
    return read.data;
  };
  const refreshDelivery = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await reread();
    } catch (error) {
      setFailure(classifyMutationError(error));
    } finally {
      setBusy(false);
    }
  };
  const reissue = async () => {
    setBusy(true);
    setFailure(null);
    const before = onboarding;
    try {
      const result = await postPlatformOnboardingRequestIdReissueOwnerInvitation(
        onboarding.requestId,
        { client },
      );
      setOnboarding(result.data);
    } catch (error) {
      const classified = classifyMutationError(error);
      if (classified.kind === 'uncertain') {
        // Settled by reading: a new invitation has a different id or a later expiry.
        try {
          const after = await reread();
          if (
            after.ownerInvitationId !== before.ownerInvitationId ||
            after.expiresAt > before.expiresAt
          ) {
            setBusy(false);
            return;
          }
        } catch {
          // The reading failed: the outcome stays unknown.
        }
      }
      setFailure(classified);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2 id="plataforma-view" tabIndex={-1} className="type-section-title outline-none">
        {onboarding.branchName}
      </h2>
      <Card title="Lotérica criada" variant="section" accent="success">
        <DetailList
          rows={[
            { label: 'Lotérica', value: onboarding.branchName },
            { label: 'Responsável', value: onboarding.ownerEmail },
            {
              label: 'Convite',
              value: (
                <StatusBadge domain="invitation-status" value={onboarding.ownerInvitationStatus} />
              ),
            },
            {
              label: 'Envio',
              value: (
                <StatusBadge domain="mail-delivery-status" value={onboarding.deliveryStatus} />
              ),
            },
            { label: 'Válido até', value: <AuditInstant value={onboarding.expiresAt} /> },
            {
              label: 'Código do cadastro',
              value: (
                <span className="flex flex-wrap items-center gap-inline-sm">
                  <code className="break-all">{onboarding.requestId}</code>
                  <Button
                    size="small"
                    variant="text"
                    onClick={() =>
                      void navigator.clipboard
                        ?.writeText(onboarding.requestId)
                        .then(() => setCopied(true))
                        .catch(() => setCopied(false))
                    }
                  >
                    {copied ? 'Copiado' : 'Copiar código'}
                  </Button>
                </span>
              ),
            },
          ]}
        />
      </Card>
      {onboarding.ownerInvitationStatus === 'Accepted' ? (
        <Notice kind="success" title="O responsável já aceitou o convite." />
      ) : erased ? (
        <Notice kind="warning" title="Conta excluída. Este convite não pode ser reenviado." />
      ) : onboarding.deliveryStatus === 'Failed' ? (
        <Notice kind="warning" title="O servidor de e-mail não aceitou o convite. Reenvie." />
      ) : onboarding.deliveryStatus === 'Pending' ? (
        <Notice
          kind="info"
          title="O envio do convite está em andamento."
          actions={
            <Button
              size="small"
              variant="secondary"
              loading={busy}
              loadingLabel="Atualizando…"
              onClick={() => void refreshDelivery()}
            >
              Atualizar envio
            </Button>
          }
        >
          O sistema tenta novamente automaticamente caso o servidor de e-mail esteja instável.
        </Notice>
      ) : null}
      {failure ? (
        failure.kind === 'uncertain' ? (
          <Notice kind="warning" title="Resultado não confirmado" messages={failure.messages}>
            Leia o cadastro de novo antes de reenviar.
          </Notice>
        ) : (
          <FailureNotice failure={failure} />
        )
      ) : null}
      <div className="flex flex-wrap gap-inline-md">
        {reissuable ? (
          <Button
            variant="primary"
            loading={busy}
            loadingLabel="Reenviando…"
            onClick={() => void reissue()}
          >
            Reenviar convite do responsável
          </Button>
        ) : null}
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setFailure(null);
            void reread().catch((error: unknown) => setFailure(classifyMutationError(error)));
          }}
        >
          Atualizar
        </Button>
        <Button variant="text" onClick={onBack}>
          Voltar para Plataforma
        </Button>
      </div>
    </>
  );
}
