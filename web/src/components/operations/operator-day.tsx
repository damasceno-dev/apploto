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
import { Button } from '@/components/ui/button';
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
  if (!loaded) return <p role="status">Verificando terminal…</p>;
  return (
    <div className="flex flex-col gap-stack-lg">
      <p>{formatDate(parseCalendarDate(today)!)}</p>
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
        <p>Terminal · {accounts[0]?.accountName}</p>
      )}
      {selected &&
        (sessions.isError ? (
          <Notice
            kind="danger"
            title="Não foi possível verificar os fechamentos."
            actions={<Button onClick={() => void sessions.refetch()}>Tentar novamente</Button>}
          />
        ) : !sessions.data || sessions.isFetching ? (
          <p role="status">Verificando o próximo passo…</p>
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
  return (
    <div className="flex flex-col gap-stack-lg">
      <section className="rounded-panel border border-border-default p-4 flex flex-col gap-stack-sm">
        <h2 className="type-section-title">Próximo passo</h2>
        {!known ? (
          <Notice
            kind="warning"
            title="Não foi possível verificar todos os dados do próximo passo."
            actions={
              <Button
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
            <ButtonLink href={closeHref(correction.id, true) as never}>
              Corrigir fechamento
            </ButtonLink>
          </>
        ) : earlier ? (
          <>
            <p>
              Há um turno anterior ainda com custódia aberta. Confira este turno antes de iniciar
              outro.
            </p>
            <ButtonLink href={closeHref(earlier.id) as never}>Ver turno anterior</ButtonLink>
          </>
        ) : !current ? (
          <>
            <p>Dia ainda não aberto.</p>
            <ButtonLink href={`${base}/fechamentos/abrir?conta=${selected}` as never}>
              Conferir abertura e iniciar
            </ButtonLink>
          </>
        ) : current.status === 'Draft' && count! > 0 ? (
          <>
            <p>
              {count} movimentações em rascunho · {mine} suas · {count! - mine!} de outros
              operadores
            </p>
            <ButtonLink
              href={
                `${base}/transacoes?conta=${selected}&data=${today}&status=Draft&mine=${snapshot.branch?.role === 'Member' && mine! > 0}` as never
              }
            >
              {snapshot.branch?.role === 'Member' && mine === 0
                ? 'Ver pendências de outros operadores'
                : 'Resolver meus rascunhos'}
            </ButtonLink>
            <p>
              Todos os rascunhos deste caixa impedem o envio; permissões de edição continuam
              vinculadas ao registro.
            </p>
          </>
        ) : current.status === 'Draft' ? (
          <>
            <p>Dia aberto. Registre os movimentos e conte o caixa no fim do turno.</p>
            <ButtonLink href={closeHref(current.id) as never}>Fechar caixa</ButtonLink>
          </>
        ) : other ? (
          <ButtonLink href={closeHref(other.id) as never}>
            Ir para {other.accountName}, ainda aberto
          </ButtonLink>
        ) : current.status === 'Submitted' ? (
          <>
            <p>Aguardando aprovação do gerente.</p>
            <ButtonLink href={closeHref(current.id) as never}>Ver fechamento enviado</ButtonLink>
          </>
        ) : (
          <>
            <p>Dia encerrado.</p>
            <ButtonLink href={closeHref(current.id) as never}>Ver fechamento</ButtonLink>
          </>
        )}
      </section>
      {current && (
        <ButtonLink href={closeHref(current.id) as never}>Ver fechamento de hoje</ButtonLink>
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
      <ButtonLink href={`${base}/transacoes/nova?conta=${selected}` as never}>
        Nova transação
      </ButtonLink>
      <ButtonLink href={`${base}/transacoes/deposito-cofre?conta=${selected}` as never}>
        Depósito Dinheiro
      </ButtonLink>
      <section>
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
              <ButtonLink href={closeHref(row.id) as never}>
                {row.accountName} · {dailyCloseStatusLabels[row.status]}
              </ButtonLink>
            </p>
          ))}
      </section>
      {snapshot.branch?.role === 'Member' && (
        <section>
          <h2 className="type-section-title">Ponto</h2>
          {clock.isError ? (
            <Notice
              kind="warning"
              title="Não foi possível verificar o ponto."
              messages={clock.error.errorMessages}
            />
          ) : clock.data ? (
            <p>
              {clock.data.data.items.some((row) => row.isInProgress)
                ? 'Ponto em andamento'
                : 'Fora do ponto'}
            </p>
          ) : (
            <p>Verificando ponto…</p>
          )}
          <ButtonLink href={`${base}/turno/ponto` as never}>Abrir ponto</ButtonLink>
        </section>
      )}
      <section>
        <h2 className="type-section-title">Transações de hoje</h2>
        {ledger.isError ? (
          <Notice
            kind="warning"
            title="Não foi possível ler as transações de hoje."
            messages={ledger.error.errorMessages}
          />
        ) : ledger.data ? (
          ledger.data.data.items.map((row) => (
            <p key={row.id}>
              <ButtonLink href={`${base}/transacoes/${row.id}` as never}>
                {row.transactionTypeName} · {amountText(row.value)} ·{' '}
                {row.generationKind ? 'Automática · ' : ''}
                {row.status}
              </ButtonLink>
            </p>
          ))
        ) : (
          <p>Carregando transações…</p>
        )}
        <ButtonLink href={`${base}/transacoes?conta=${selected}&data=${today}&mine=false` as never}>
          Ver todas
        </ButtonLink>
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
  return (
    <div className="flex flex-col gap-stack-md">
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
        actions={<Button onClick={() => void proposal.refetch()}>Verificar abertura</Button>}
      />
    );
  if (!proposal.data) return <p role="status">Carregando abertura…</p>;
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
