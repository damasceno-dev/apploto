'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  getSession,
  getSessionSessionId,
  postSessionStart,
  type ResponseListDailyCloseItemJson,
  type RequestStartSessionJson,
  type RequestSessionOpeningAcknowledgmentJson,
  type ResponseStartSessionJson,
  type ResponseSelfContextJson,
} from '@loto/api';
import {
  useGetSessionOpeningProposal,
  useGetAccount,
  useGetSetting,
  useGetTransaction,
  useGetTimeentry,
  useGetOperator,
  useGetOperatorSelfContext,
} from '@loto/api/queries';
import {
  dailyCloseStatusLabels,
  formatDate,
  parseCalendarDate,
  evaluateMoneyExpression,
  wireFromCents,
} from '@loto/core';
import { useSession } from '@/client/session/session-provider';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { MoneyExpression, type CountInput } from './money-expression';
import { amountText } from './count-model';
import { useFinancialCommand } from './operation-feedback';

/** Required cockpit reads finish every page before any next-action decision is made. */
export function useAllSessions(mine: boolean) {
  const client = useScopedApiClient();
  return useQuery({
    queryKey: ['operator-sessions-all', mine],
    queryFn: async ({ signal }) => {
      const items: ResponseListDailyCloseItemJson[] = [];
      let page = 1;
      for (;;) {
        const result = await getSession(
          { Mine: mine, Page: page, PageSize: 100 },
          { client, signal },
        );
        items.push(...result.data.items);
        if (!result.data.hasNext) return items;
        if (result.data.page !== page || result.data.items.length === 0)
          throw new Error('Paginação incompleta');
        page++;
      }
    },
  });
}

export function OperatorDay({
  today,
  self,
}: {
  today: string;
  self: ResponseSelfContextJson | null;
}) {
  const { snapshot } = useSession();
  const accounts = self?.availableAccounts.filter((x) => x.accountType === 'Terminal') ?? [];
  const [selected, setSelected] = useState('');
  const [loaded, setLoaded] = useState(false);
  const key = `loto-workstation:${snapshot.user?.userId}:${snapshot.branch!.id}:${today}`;
  useEffect(() => {
    let candidate = '';
    try {
      candidate = localStorage.getItem(key) ?? '';
    } catch {
      /* Choice remains usable in memory. */
    }
    const frame = requestAnimationFrame(() => {
      setSelected(
        accounts.some((x) => x.accountId === candidate)
          ? candidate
          : accounts.length === 1
            ? accounts[0]!.accountId
            : '',
      );
      setLoaded(true);
    });
    return () => cancelAnimationFrame(frame);
    // The day/account identity, not a new response object, invalidates the choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, accounts.map((x) => x.accountId).join('|')]);
  const sessions = useAllSessions(false);
  if (!self) return <Notice kind="warning" title="Não foi possível verificar seu vínculo." />;
  if (!self.operatorId)
    return (
      <Notice kind="info" title="Seu login ainda não está vinculado a um operador desta filial.">
        Peça à administração para conferir seu vínculo. A solicitação pelo aplicativo estará
        disponível na etapa de cadastro.
      </Notice>
    );
  if (!accounts.length)
    return <Notice kind="info" title="Você ainda não tem um terminal atribuído." />;
  if (!loaded)
    return (
      <LoadingRegion
        loading
        label="Verificando terminal…"
        skeleton={<Skeleton className="h-size-control-height w-full" />}
      />
    );
  const selectedAccount = accounts.find((x) => x.accountId === selected) ?? null;
  const scope = `${formatDate(parseCalendarDate(today)!)}${selectedAccount ? ` · ${selectedAccount.accountName}` : ''}`;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={scope} />
      {accounts.length > 1 ? (
        <FormField label="Em qual terminal você vai operar hoje?">
          <NativeSelect
            value={selected}
            options={[
              { value: '', label: 'Escolha um terminal' },
              ...accounts.map((x) => ({ value: x.accountId, label: x.accountName })),
            ]}
            onChange={(e) => {
              setSelected(e.target.value);
              try {
                localStorage.setItem(key, e.target.value);
              } catch {
                /* Optional device preference. */
              }
            }}
          />
        </FormField>
      ) : (
        <p className="type-helper text-text-secondary">Terminal · {accounts[0]?.accountName}</p>
      )}
      {selected &&
        (sessions.isError ? (
          <Notice
            kind="danger"
            title="Não foi possível verificar os fechamentos."
            actions={
              <Button variant="secondary" onClick={() => void sessions.refetch()}>
                Tentar novamente
              </Button>
            }
          />
        ) : !sessions.data || sessions.isFetching ? (
          <LoadingRegion
            loading
            label="Verificando o próximo passo…"
            skeleton={
              <div className="flex flex-col gap-stack-md">
                <Skeleton className="h-size-touch-target-comfortable w-full" />
                <Skeleton className="h-size-control-height w-full" />
              </div>
            }
          />
        ) : (
          <CockpitWork today={today} selected={selected} self={self} all={sessions.data} />
        ))}
    </div>
  );
}

function CockpitWork({
  today,
  selected,
  self,
  all,
}: {
  today: string;
  selected: string;
  self: ResponseSelfContextJson;
  all: readonly ResponseListDailyCloseItemJson[];
}) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const base = `/f/${snapshot.branch!.id}`;
  const accounts = new Set(
    self.availableAccounts
      .filter((row) => row.accountType === 'Terminal')
      .map((row) => row.accountId),
  );
  const rows = all.filter((row) => accounts.has(row.accountId));
  const settings = useGetSetting({ request: { client } });
  const lockDate = settings.data?.data.lockDate.slice(0, 10);
  const candidates = rows.filter(
    (row) =>
      row.recordedByOperatorId === self.operatorId &&
      (row.status === 'Draft' || row.status === 'Rejected') &&
      !!lockDate &&
      row.date.slice(0, 10) > lockDate &&
      row.date.slice(0, 10) <= today,
  );
  const details = useQuery({
    queryKey: ['cockpit-corrections', candidates.map((row) => [row.id, row.status]), lockDate],
    enabled: !!lockDate,
    queryFn: async ({ signal }) =>
      Promise.all(
        candidates.map(async (row) => (await getSessionSessionId(row.id, { client, signal })).data),
      ),
  });
  const drafts = useGetTransaction(
    {
      AccountId: selected,
      DateFrom: today,
      DateTo: today,
      Status: 'Draft',
      PageSize: 1,
      Mine: false,
    },
    { request: { client } },
  );
  const ownDrafts = useGetTransaction(
    {
      AccountId: selected,
      DateFrom: today,
      DateTo: today,
      Status: 'Draft',
      PageSize: 1,
      Mine: true,
    },
    { request: { client } },
  );
  const ledger = useGetTransaction(
    { AccountId: selected, DateFrom: today, DateTo: today, PageSize: 10, Mine: false },
    { request: { client } },
  );
  const clock = useGetTimeentry(
    { DateFrom: today, DateTo: today, Mine: true },
    { query: { enabled: snapshot.branch?.role === 'Member' }, request: { client } },
  );
  const currentRows = rows.filter(
    (row) => row.accountId === selected && row.date.slice(0, 10) === today,
  );
  const current =
    currentRows.find((row) => row.custody.custodyState === 'Active') ?? currentRows[0];
  const correction = details.data?.find(
    (row) => row.status === 'Rejected' || row.openingRecheckRequiredAt || row.rejectionReason,
  );
  const earlier = rows.find(
    (row) =>
      row.accountId === selected &&
      row.date.slice(0, 10) < today &&
      row.custody.custodyState === 'Active',
  );
  const other = rows.find(
    (row) =>
      row.accountId !== selected &&
      row.date.slice(0, 10) === today &&
      row.status === 'Draft' &&
      (!row.recordedByOperatorId || row.recordedByOperatorId === self.operatorId),
  );
  const known =
    !settings.isError &&
    !!settings.data &&
    !settings.isFetching &&
    !details.isError &&
    !!details.data &&
    !details.isFetching &&
    !drafts.isError &&
    !!drafts.data &&
    !drafts.isFetching &&
    !ownDrafts.isError &&
    !!ownDrafts.data &&
    !ownDrafts.isFetching;
  const count = drafts.data?.data.totalCount;
  const mine = ownDrafts.data?.data.totalCount;
  const closeHref = (id: string, rejected = false) =>
    `${base}/fechamentos/${id}${rejected ? '/correcao' : ''}`;
  const isMember = snapshot.branch?.role === 'Member';
  return (
    <div className="grid grid-cols-1 gap-stack-lg wide:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] wide:items-start">
      <div className="flex min-w-0 flex-col gap-stack-lg wide:col-start-1 wide:row-start-1">
        <Card variant="next-action" title="Próximo passo">
          {!known ? (
            <Notice
              kind="warning"
              title="Não foi possível verificar todos os dados do próximo passo."
              actions={
                <Button
                  variant="secondary"
                  onClick={() => {
                    void settings.refetch();
                    void details.refetch();
                    void drafts.refetch();
                    void ownDrafts.refetch();
                  }}
                >
                  Verificar próximo passo
                </Button>
              }
            />
          ) : correction ? (
            <>
              <p>Fechamento de {correction.date.slice(0, 10)} precisa de correção.</p>
              <p>
                {correction.rejectionReason ?? 'O fechamento anterior foi corrigido; reconte este.'}
              </p>
              <div>
                <ButtonLink variant="primary" href={closeHref(correction.id, true) as never}>
                  Corrigir fechamento
                </ButtonLink>
              </div>
            </>
          ) : earlier ? (
            <>
              <p>
                Há um turno anterior ainda com custódia aberta. Confira este turno antes de iniciar
                outro.
              </p>
              <div>
                <ButtonLink variant="primary" href={closeHref(earlier.id) as never}>
                  Ver turno anterior
                </ButtonLink>
              </div>
            </>
          ) : !current ? (
            <>
              <p>Dia ainda não aberto.</p>
              <div>
                <ButtonLink
                  variant="primary"
                  href={`${base}/fechamentos/abrir?conta=${selected}` as never}
                >
                  Conferir abertura e iniciar
                </ButtonLink>
              </div>
            </>
          ) : current.status === 'Draft' && count! > 0 ? (
            <>
              <p>
                {count} movimentações em rascunho · {mine} suas · {count! - mine!} de outros
                operadores
              </p>
              <div>
                <ButtonLink
                  variant="primary"
                  href={
                    `${base}/transacoes?conta=${selected}&data=${today}&status=Draft&mine=${snapshot.branch?.role === 'Member' && mine! > 0}` as never
                  }
                >
                  {snapshot.branch?.role === 'Member' && mine === 0
                    ? 'Ver pendências de outros operadores'
                    : 'Resolver meus rascunhos'}
                </ButtonLink>
              </div>
              <p className="type-helper text-text-secondary">
                Todos os rascunhos deste caixa impedem o envio; permissões de edição continuam
                vinculadas ao registro.
              </p>
            </>
          ) : current.status === 'Draft' ? (
            <>
              <p>Dia aberto. Registre os movimentos e conte o caixa no fim do turno.</p>
              <div>
                <ButtonLink variant="primary" href={closeHref(current.id) as never}>
                  Fechar caixa
                </ButtonLink>
              </div>
            </>
          ) : other ? (
            <div>
              <ButtonLink variant="primary" href={closeHref(other.id) as never}>
                Ir para {other.accountName}, ainda aberto
              </ButtonLink>
            </div>
          ) : current.status === 'Submitted' ? (
            <>
              <p>Aguardando aprovação do gerente.</p>
              <div>
                <ButtonLink variant="secondary" href={closeHref(current.id) as never}>
                  Ver fechamento enviado
                </ButtonLink>
              </div>
            </>
          ) : (
            <>
              <p>Dia encerrado.</p>
              <div>
                <ButtonLink variant="text" href={closeHref(current.id) as never}>
                  Ver fechamento
                </ButtonLink>
              </div>
            </>
          )}
        </Card>

        {current && (
          <div className="flex flex-wrap items-center gap-inline-md border-t border-border-subtle pt-4">
            <ButtonLink variant="text" href={closeHref(current.id) as never}>
              Ver fechamento de hoje
            </ButtonLink>
          </div>
        )}
        {current?.custody.custodianOperatorId &&
          current.custody.custodianOperatorId !== self.operatorId && (
            <Notice
              kind="info"
              title={`Custódia com ${current.custody.custodianOperatorName ?? 'outro operador'}.`}
            >
              Receba a passagem antes de registrar movimentos neste caixa.
            </Notice>
          )}

        <div className="flex flex-wrap gap-inline-md">
          <ButtonLink
            variant="secondary"
            href={`${base}/transacoes/nova?conta=${selected}` as never}
          >
            Nova transação
          </ButtonLink>
          <ButtonLink
            variant="secondary"
            href={`${base}/transacoes/deposito-cofre?conta=${selected}` as never}
          >
            Depósito Dinheiro
          </ButtonLink>
        </div>
      </div>

      <section className="flex min-w-0 flex-col gap-stack-sm border-t border-border-subtle pt-4 wide:col-start-2 wide:row-start-1 wide:border-t-0 wide:pt-0">
        <h2 className="type-section-title">Outros caixas abertos</h2>
        {rows
          .filter(
            (row) =>
              row.accountId !== selected &&
              row.date.slice(0, 10) === today &&
              (row.status === 'Draft' || row.custody.custodyState === 'Active'),
          )
          .map((row) => (
            <p key={row.id}>
              <ButtonLink variant="text" href={closeHref(row.id) as never}>
                {row.accountName} · {dailyCloseStatusLabels[row.status]}
              </ButtonLink>
            </p>
          ))}
      </section>

      {isMember && (
        <section className="flex min-w-0 flex-col gap-stack-sm border-t border-border-subtle pt-4 wide:col-start-2 wide:row-start-2">
          <h2 className="type-section-title">Ponto</h2>
          {clock.isError ? (
            <Notice
              kind="warning"
              title="Não foi possível verificar o ponto."
              messages={clock.error.errorMessages}
            />
          ) : clock.data ? (
            <p className="type-body text-text-primary">
              {clock.data.data.items.some((row) => row.isInProgress)
                ? 'Ponto em andamento'
                : 'Fora do ponto'}
            </p>
          ) : (
            <LoadingRegion
              loading
              label="Verificando ponto…"
              skeleton={<Skeleton className="h-size-control-height w-full" />}
            />
          )}
          <div>
            <ButtonLink variant="secondary" href={`${base}/turno/ponto` as never}>
              Abrir ponto
            </ButtonLink>
          </div>
        </section>
      )}

      <section className="flex min-w-0 flex-col gap-stack-sm border-t border-border-subtle pt-4 wide:col-start-1 wide:row-start-2 wide:row-span-2">
        <h2 className="type-section-title">Transações de hoje</h2>
        {ledger.isError ? (
          <Notice
            kind="warning"
            title="Não foi possível ler as transações de hoje."
            messages={ledger.error.errorMessages}
          />
        ) : ledger.data ? (
          <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
            {ledger.data.data.items.map((row) => (
              <li key={row.id} className="py-2">
                <ButtonLink variant="text" href={`${base}/transacoes/${row.id}` as never}>
                  {row.transactionTypeName} · {amountText(row.value)} ·{' '}
                  {row.generationKind ? 'Automática · ' : ''}
                  {row.status}
                </ButtonLink>
              </li>
            ))}
          </ul>
        ) : (
          <LoadingRegion
            loading
            label="Carregando transações…"
            skeleton={<Skeleton className="h-size-control-height w-full" />}
          />
        )}
        <div>
          <ButtonLink
            variant="text"
            href={`${base}/transacoes?conta=${selected}&data=${today}&mine=false` as never}
          >
            Ver todas
          </ButtonLink>
        </div>
      </section>

      <section
        className={`flex min-w-0 flex-col gap-stack-sm border-t border-border-subtle pt-4 wide:col-start-2 ${isMember ? 'wide:row-start-3' : 'wide:row-start-2'}`}
      >
        <h2 className="type-section-title">Meus números</h2>
        <div className="flex flex-col items-start gap-stack-xs">
          <ButtonLink variant="text" href={`${base}/turno/minhas-transacoes` as never}>
            Minhas transações
          </ButtonLink>
          <ButtonLink variant="text" href={`${base}/turno/banco-de-horas` as never}>
            Meu banco de horas
          </ButtonLink>
        </div>
      </section>
    </div>
  );
}

export function SessionOpen({
  self,
  requestedAccount,
}: {
  self: ResponseSelfContextJson | null;
  requestedAccount: string;
}) {
  const router = useRouter();
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const manager = snapshot.branch?.role !== 'Member';
  const directory = useGetAccount({ query: { enabled: manager }, request: { client } });
  const choices = manager
    ? (directory.data?.data.accounts
        .filter((x) => x.type === 'Terminal')
        .map((x) => ({ value: x.id, label: x.name })) ?? [])
    : (self?.availableAccounts
        .filter((x) => x.accountType === 'Terminal')
        .map((x) => ({ value: x.accountId, label: x.accountName })) ?? []);
  const [selected, setSelected] = useState(requestedAccount);
  const selectedValid = choices.some((x) => x.value === selected);
  const selectedChoice = choices.find((x) => x.value === selected);
  return (
    <div className="flex flex-col gap-stack-md">
      <ScreenHeader
        context={selectedChoice ? `Caixa ${selectedChoice.label}` : 'Escolha o caixa'}
      />
      {directory.isError && manager && (
        <Notice
          kind="danger"
          title="Não foi possível ler as contas."
          messages={directory.error.errorMessages}
        />
      )}
      <FormField label="Caixa">
        <NativeSelect
          value={selectedValid ? selected : ''}
          options={[{ value: '', label: 'Escolha…' }, ...choices]}
          onChange={(e) => setSelected(e.target.value)}
        />
      </FormField>
      {selectedValid && (
        <OpeningAcknowledgment
          key={selected}
          accountId={selected}
          disabled={writesPaused}
          accepted={(receipt) => {
            router.push(`/f/${snapshot.branch!.id}/fechamentos/${receipt.session.id}` as never);
          }}
        />
      )}
    </div>
  );
}

export function OpeningAcknowledgment({
  accountId,
  disabled,
  accepted,
  prepare,
}: {
  accountId: string;
  disabled: boolean;
  accepted?: (receipt: ResponseStartSessionJson) => void;
  prepare?: (candidate: RequestSessionOpeningAcknowledgmentJson) => void;
}) {
  const client = useScopedApiClient();
  const { snapshot } = useSession();
  const manager = snapshot.branch?.role !== 'Member';
  const self = useGetOperatorSelfContext({ request: { client } });
  const directory = useGetOperator({ query: { enabled: manager }, request: { client } });
  const [custodian, setCustodian] = useState('');
  const selectedCustodian = custodian || self.data?.data.operatorId || '';
  const onBehalf = !!selectedCustodian && selectedCustodian !== self.data?.data.operatorId;
  const proposal = useGetSessionOpeningProposal({ accountId }, { request: { client } });
  const [different, setDifferent] = useState(false);
  const [observed, setObserved] = useState<Record<string, CountInput>>({});
  const [reason, setReason] = useState('');
  const [zero, setZero] = useState<string | null>(null);
  const command = useFinancialCommand<RequestStartSessionJson, ResponseStartSessionJson>(
    `session-start:${accountId}`,
    async (body, key, options) =>
      (await postSessionStart(body, { 'Idempotency-Key': key }, options)).data,
  );
  if (proposal.isError)
    return (
      <Notice
        kind="danger"
        title="Não foi possível verificar a abertura."
        messages={proposal.error.errorMessages}
        actions={
          <Button variant="secondary" onClick={() => void proposal.refetch()}>
            Verificar abertura
          </Button>
        }
      />
    );
  if (!proposal.data)
    return (
      <LoadingRegion
        loading
        label="Carregando abertura…"
        skeleton={<Skeleton className="h-size-control-height w-full" />}
      />
    );
  const value = proposal.data.data;
  const vector = value.items.map((row) => {
    const input = (different ? observed[row.productId] : undefined) ?? {
      text: amountText(row.value) || '0',
      accepted: false,
    };
    const result = evaluateMoneyExpression(input.text);
    return result.status === 'ok' && (!result.expression || input.accepted)
      ? { productId: row.productId, value: wireFromCents(result.cents) }
      : null;
  });
  const allZero = vector.every((x) => x?.value === 0);
  const openingIdentity = JSON.stringify([
    value.sourceKind,
    value.sourceId,
    value.sourceRevision,
    vector,
  ]);
  const zeroConfirmed = zero === openingIdentity && allZero;
  const blocked =
    disabled ||
    command.blocked ||
    proposal.isFetching ||
    !value.canStart ||
    value.hasUnresolvedHistory ||
    vector.some((x) => x === null) ||
    (value.isMissing && !allZero) ||
    (allZero && !zeroConfirmed) ||
    ((different || onBehalf) && !reason.trim()) ||
    self.isError ||
    !self.data ||
    !selectedCustodian ||
    (manager && !!custodian && (directory.isError || directory.isFetching));
  return (
    <section className="flex flex-col gap-stack-md">
      <h2 className="type-section-title">Conferir abertura · {value.accountName}</h2>
      {value.hasUnresolvedHistory && (
        <Notice kind="warning" title="O histórico precisa ser esclarecido antes de iniciar." />
      )}
      {!value.canStart && (
        <Notice kind="info" title="Este caixa não pode iniciar outro turno agora." />
      )}
      {manager && (
        <FormField label="Responsável que recebe o caixa">
          <NativeSelect
            value={selectedCustodian}
            options={[
              { value: '', label: 'Escolha…' },
              ...(directory.data?.data.operators ?? []).map((row) => ({
                value: row.id,
                label: row.name,
              })),
            ]}
            onChange={(event) => setCustodian(event.target.value)}
            disabled={command.blocked || directory.isError}
          />
        </FormField>
      )}
      <label>
        <input
          type="checkbox"
          checked={different}
          disabled={command.blocked}
          onChange={(e) => setDifferent(e.target.checked)}
        />
        Abertura diferente
      </label>
      {value.items.map((row) =>
        different ? (
          <MoneyExpression
            key={row.productId}
            label={row.productName}
            value={
              observed[row.productId] ?? { text: amountText(row.value) || '0', accepted: false }
            }
            disabled={command.blocked}
            onChange={(input) =>
              setObserved((previous) => ({ ...previous, [row.productId]: input }))
            }
          />
        ) : (
          <p key={row.productId}>
            {row.productName}: {amountText(row.value) || 'não informada'}
          </p>
        ),
      )}
      {(value.isMissing || allZero) && (
        <label>
          <input
            type="checkbox"
            checked={zeroConfirmed}
            disabled={command.blocked || !allZero}
            onChange={(e) => setZero(e.target.checked ? openingIdentity : null)}
          />
          Conferi e confirmo a abertura em zero.
        </label>
      )}
      {(different || onBehalf) && (
        <FormField label="Motivo da abertura diferente ou em nome de outro operador">
          <Textarea value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
        </FormField>
      )}
      {command.feedback}
      <Button
        variant="primary"
        disabled={blocked}
        onClick={async () => {
          const opening: RequestSessionOpeningAcknowledgmentJson = {
            custodianOperatorId: selectedCustodian,
            sourceKind: value.sourceKind,
            sourceId: value.sourceId,
            sourceRevision: value.sourceRevision,
            explicitZero: zeroConfirmed,
            items: vector.filter((x) => x !== null),
            reason: reason || null,
          };
          if (prepare) {
            prepare(opening);
            return;
          }
          const result = await command.run({ accountId, opening });
          if (result) accepted?.(result);
        }}
      >
        {prepare ? 'Conferir abertura para a primeira operação' : 'Conferir abertura e iniciar'}
      </Button>
    </section>
  );
}
