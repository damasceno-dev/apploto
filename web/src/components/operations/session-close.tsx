'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getSessionSessionIdReview,
  postSessionSessionIdConferir,
  postSessionSessionIdRecount,
  postSessionSessionIdSubmit,
  postSessionSessionIdRecall,
  postSessionSessionIdApprove,
  postSessionSessionIdReject,
  postSessionSessionIdReopen,
  putSessionSessionIdItems,
  toIfMatch,
  type RequestConferSessionCountJson,
  type ResponseConferSessionCountJson,
  type ResponseDailyCloseReviewJson,
  type ResponseDailyCloseJson,
  type SessionCloseField,
  type ResponseSessionCountAttemptJson,
} from '@loto/api';
import {
  useGetSessionSessionIdReview,
  useGetSessionSessionIdHistory,
  useGetProduct,
  useGetTransaction,
} from '@loto/api/queries';
import {
  formatSignedBrlWire,
  dailyCloseStatusLabels,
  sessionCandidateStateLabels,
  formatDate,
  parseCalendarDate,
  sessionCountAttemptKindLabels,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useDeviceDraft } from '@/client/drafts/use-device-draft';
import { useSession } from '@/client/session/session-provider';
import { ScreenHeader } from '@/components/shell/screen-header';
import { FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DetailList } from '@/components/ui/detail-list';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { SummaryStrip, SummaryStripItem } from '@/components/ui/summary-strip';
import { Table, TableBody, TableHead, TableScroll, Td, Th, Tr } from '@/components/ui/table';
import { useCompact } from '@/components/ui/use-media-query';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { Dialog } from '@/components/ui/dialog';
import { OpeningResponsibility } from './opening-responsibility';
import { FormField } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/input';
import { MoneyExpression } from './money-expression';
import {
  amountText,
  blankDeactivatedRows,
  closeFieldLabels,
  countDraft,
  countPayload,
  isCountDraft,
  isDeactivatedRow,
  unsupportedCount,
  type CountDraft,
} from './count-model';
import { useFinancialCommand, useSingleDispatch } from './operation-feedback';
import { SessionCustody } from './session-custody';
import { SessionLedger } from './session-ledger';
import { AuditInstant } from '@/client/format/audit-instant';

export function SessionClose({
  id,
  today,
  approval = false,
}: {
  id: string;
  today: string;
  approval?: boolean;
}) {
  const client = useScopedApiClient();
  const review = useGetSessionSessionIdReview(id, { request: { client } });
  const history = useGetSessionSessionIdHistory(id, { request: { client } });
  const products = useGetProduct({ request: { client } });
  if (review.isError && !review.data)
    return (
      <Notice
        kind="danger"
        title="Não foi possível ler este fechamento."
        messages={review.error.errorMessages}
        actions={
          <Button variant="secondary" onClick={() => void review.refetch()}>
            Tentar novamente
          </Button>
        }
      />
    );
  if (!review.data)
    return (
      <LoadingRegion
        loading
        label="Carregando fechamento…"
        skeleton={
          <div className="flex flex-col gap-stack-md">
            <Skeleton className="h-size-touch-target-comfortable w-full" />
            <Skeleton className="h-size-control-height w-full" />
          </div>
        }
      />
    );
  return (
    <>
      {review.isError && (
        <Notice
          kind="warning"
          title="Não foi possível atualizar o fechamento. As ações aguardam uma leitura válida."
          messages={review.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void review.refetch()}>
              Atualizar fechamento
            </Button>
          }
        />
      )}
      <CloseForm
        key={id}
        review={review.data.data}
        today={today}
        approval={approval}
        products={products.isError ? undefined : products.data?.data.items}
        refreshing={review.isError || review.isFetching || products.isFetching}
        historyKnown={
          !history.isError &&
          !history.isFetching &&
          history.data?.data.isHistoryComplete === true &&
          (!approval ||
            !review.data.data.count.submittedAttemptId ||
            !!history.data.data.countAttempts?.some(
              (attempt) => attempt.id === review.data.data.count.submittedAttemptId,
            ))
        }
        submittedAttempt={
          history.data?.data.countAttempts?.find(
            (attempt) => attempt.id === review.data.data.count.submittedAttemptId,
          ) ?? null
        }
        history={
          <>
            {history.isError ? (
              <Notice
                kind="warning"
                title="Não foi possível verificar o histórico."
                messages={history.error.errorMessages}
                actions={
                  <Button variant="secondary" onClick={() => void history.refetch()}>
                    Verificar histórico
                  </Button>
                }
              />
            ) : history.data ? (
              <section className="flex flex-col gap-stack-sm">
                <h2 className="type-section-title">Histórico oficial</h2>
                {!history.data.data.isHistoryComplete && (
                  <Notice
                    kind="warning"
                    title="Detalhes do histórico indisponíveis para este fechamento."
                  />
                )}
                {history.data.data.events.map((event) => (
                  <article key={event.id}>
                    <h3>
                      {event.type === 'Rejected' ? 'Rejeitado na conferência' : 'Abertura alterada'}
                    </h3>
                    <p>
                      <AuditInstant value={event.occurredAt} /> · {event.actorUserName}
                    </p>
                    <p>{event.rejectionReason}</p>
                    {event.items.length > 0 && (
                      <details>
                        <summary>Ver o que mudou</summary>
                        {event.items.map((item) => (
                          <p key={item.productId}>
                            {item.productName}: {amountText(item.beforeValue) || 'não informado'} →{' '}
                            {amountText(item.afterValue) || 'não informado'} · Alteração{' '}
                            {formatSignedBrlWire(item.change)}
                          </p>
                        ))}
                      </details>
                    )}
                  </article>
                ))}
                {[...(history.data.data.countAttempts ?? [])]
                  .sort((a, b) => a.attemptNumber - b.attemptNumber)
                  .map((attempt) => (
                    <article key={attempt.id} aria-label={`Conferência ${attempt.attemptNumber}`}>
                      <h3>
                        Conferência {attempt.attemptNumber} ·{' '}
                        {sessionCountAttemptKindLabels[attempt.kind]}{' '}
                        {attempt.id === review.data.data.count.submittedAttemptId
                          ? '· Enviada'
                          : ''}
                      </h3>
                      <p>
                        {attempt.conferredByName} · <AuditInstant value={attempt.conferredAt} />
                      </p>
                      <p>
                        Fechamento: {formatSignedBrlWire(attempt.totalClosing)} · Esperado:{' '}
                        {formatSignedBrlWire(attempt.expectedClosing)} · Diferença:{' '}
                        {formatSignedBrlWire(attempt.difference)}
                      </p>
                    </article>
                  ))}
              </section>
            ) : (
              <LoadingRegion
                loading
                label="Carregando histórico…"
                skeleton={<Skeleton className="h-size-control-height w-full" />}
              />
            )}
          </>
        }
      />
    </>
  );
}

function CloseForm({
  review,
  today,
  approval,
  products,
  refreshing,
  historyKnown,
  history,
  submittedAttempt,
}: {
  review: ResponseDailyCloseReviewJson;
  today: string;
  approval: boolean;
  products: Parameters<typeof unsupportedCount>[1];
  refreshing: boolean;
  historyKnown: boolean;
  history: React.ReactNode;
  submittedAttempt: ResponseSessionCountAttemptJson | null;
}) {
  const queries = useQueryClient();
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const branchId = snapshot.branch!.id;
  const base = `/f/${branchId}`;
  const [draft, setDraft] = useState(() => countDraft(review));
  const [baseline, setBaseline] = useState(() => JSON.stringify(countDraft(review)));
  const [version, setVersion] = useState(review.version);
  const [lastReadVersion, setLastReadVersion] = useState(review.version);
  const [conflict, setConflict] = useState(false);
  const [aaRefused, setAaRefused] = useState(false);
  const [stillObserved, setStillObserved] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<'single' | 'reject' | 'reopen' | null>(null);
  const [custodyPending, setCustodyPending] = useState(false);
  const save = useSingleDispatch();
  const action = useSingleDispatch();
  const savedInput = useDeviceDraft<CountDraft>(`session-count:${review.id}`, {
    authorityVerified: !refreshing,
  });
  const dirty = JSON.stringify(draft) !== baseline;
  if (!aaRefused && save.failure?.kind === 'rejected' && save.failure.status === 404)
    setAaRefused(true);
  const aa =
    aaRefused ||
    (save.failure?.kind === 'rejected' && save.failure.status === 404) ||
    unsupportedCount(review, products);
  const payload = countPayload(draft, review);
  const deactivatedRows = review.items.filter(isDeactivatedRow);
  const blankDeactivated = blankDeactivatedRows(draft, review);
  const count = review.count;
  const countIdentity = JSON.stringify([
    count.confirmationToken,
    count.countRevision,
    count.ledgerRevision,
    count.openingRevision,
  ]);
  const confer = useFinancialCommand<
    { version: number; body: RequestConferSessionCountJson },
    ResponseConferSessionCountJson
  >(
    `confer:${review.id}`,
    async (request, key, options) =>
      (
        await postSessionSessionIdConferir(
          review.id,
          request.body,
          { 'Idempotency-Key': key, 'If-Match': toIfMatch(request.version) },
          options,
        )
      ).data,
  );
  const recount = useFinancialCommand<
    { version: number; attemptId: string },
    ResponseDailyCloseJson
  >(
    `recount:${review.id}`,
    async (request, key, options) =>
      (
        await postSessionSessionIdRecount(
          review.id,
          { previousAttemptId: request.attemptId },
          { 'Idempotency-Key': key, 'If-Match': toIfMatch(request.version) },
          options,
        )
      ).data,
  );
  const approve = useFinancialCommand<
    { version: number; single: boolean; reason: string },
    ResponseDailyCloseJson
  >(
    `approve:${review.id}`,
    async (request, key, options) =>
      (
        await postSessionSessionIdApprove(
          review.id,
          {
            mode: request.single ? 'SingleActiveManager' : 'Independent',
            reason: request.reason || null,
          },
          { 'Idempotency-Key': key, 'If-Match': toIfMatch(request.version) },
          options,
        )
      ).data,
  );
  const otherBlocked =
    writesPaused ||
    refreshing ||
    save.blocked ||
    action.blocked ||
    confer.blocked ||
    recount.blocked ||
    approve.blocked ||
    conflict;
  const blocked = otherBlocked || custodyPending;
  const editable = review.allowedActions.canSaveCount && !approval && !aa;
  const drafts = useGetTransaction(
    {
      AccountId: review.accountId,
      DateFrom: review.date.slice(0, 10),
      DateTo: review.date.slice(0, 10),
      Status: 'Draft',
      Mine: false,
      PageSize: 1,
    },
    { request: { client } },
  );
  const draftCount = drafts.isError ? null : drafts.data?.data.totalCount;
  const latestDraft = useRef(draft);
  useEffect(() => {
    latestDraft.current = draft;
  }, [draft]);
  const saving = useRef(false);
  const persist = savedInput.save;
  const clear = savedInput.clear;
  useEffect(() => {
    if (dirty) persist(draft);
  }, [dirty, draft, persist]);
  if (lastReadVersion !== review.version) {
    setLastReadVersion(review.version);
    if (!dirty) {
      const fresh = {
        ...countDraft(review),
        ...(draft.repeatBefore ? { repeatBefore: draft.repeatBefore } : {}),
      };
      setDraft(fresh);
      setBaseline(JSON.stringify(fresh));
      setVersion(review.version);
    }
  }
  async function refresh() {
    await queries.invalidateQueries();
  }
  async function saveCount() {
    if (blocked || !editable || !payload || saving.current) return;
    saving.current = true;
    const sent = draft;
    const result = await save.run((options) =>
      putSessionSessionIdItems(review.id, payload, { 'If-Match': toIfMatch(version) }, options),
    );
    saving.current = false;
    if (result) {
      setVersion(result.data.dailyClose.version);
      setBaseline(JSON.stringify(sent));
      if (
        JSON.stringify(latestDraft.current) === JSON.stringify(sent) &&
        !Object.keys(sent.repeatBefore ?? {}).length
      )
        clear();
      await refresh();
    } else {
      // Never retry a stale/uncertain save with a fresh version attached to old input.
      setConflict(true);
      setAaRefused(unsupportedCount(review, products));
    }
  }
  const plainToday =
    review.date.slice(0, 10) === today &&
    review.status === 'Draft' &&
    !review.openingRecheckRequiredAt &&
    !review.rejectionReason;
  useEffect(() => {
    if (!dirty || !plainToday || blocked || !editable || !payload) return;
    const timer = setTimeout(() => void saveCount(), 900);
    return () => clearTimeout(timer);
    // Save uses the exact candidate/version rendered at this debounce boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty, plainToday, blocked, editable, version]);
  const attempt = approval ? submittedAttempt : count.confirmedAttempt;
  const currentResult = approval
    ? !!submittedAttempt
    : !dirty && (count.candidateState === 'Current' || count.candidateState === 'Unconfirmed');
  const omittedOpening =
    currentResult && attempt
      ? attempt.items.filter(
          (item) =>
            item.openingValue != null &&
            !review.items.some((row) => row.productId === item.productId),
        )
      : [];
  const officialVariance = review.items.find((row) => row.isCashVarianceProduct)?.closingValue;
  const explanationMismatch =
    currentResult &&
    attempt &&
    (omittedOpening.length > 0 ||
      (approval && officialVariance != null && officialVariance !== attempt.difference));
  const compact = useCompact();
  const approvalActions = approval ? (
    <div className="flex flex-wrap gap-inline-sm">
      <Button
        variant="primary"
        disabled={
          blocked ||
          !historyKnown ||
          drafts.isError ||
          drafts.isFetching ||
          !review.allowedActions.canApprove
        }
        onClick={async () => {
          if (await approve.run({ version, single: false, reason: '' })) await refresh();
        }}
      >
        Aprovar
      </Button>
      <Button
        variant="secondary"
        disabled={blocked || !historyKnown || !review.allowedActions.canApproveAsSingleManager}
        onClick={() => setDecision('single')}
      >
        Aprovar como único gestor
      </Button>
      <Button
        variant="danger"
        disabled={blocked || !historyKnown || !review.allowedActions.canReject}
        onClick={() => setDecision('reject')}
      >
        Rejeitar
      </Button>
      <Button
        variant="danger"
        disabled={blocked || !historyKnown || !review.allowedActions.canReopen}
        onClick={() => setDecision('reopen')}
      >
        Reabrir fechamento aprovado
      </Button>
    </div>
  ) : undefined;
  return (
    <div
      className={
        approval && compact ? 'flex flex-col gap-stack-lg pb-32' : 'flex flex-col gap-stack-lg'
      }
    >
      <ScreenHeader
        context={`${review.accountName} · ${formatDate(parseCalendarDate(review.date.slice(0, 10))!)} · ${dailyCloseStatusLabels[review.status]}`}
        status={<StatusBadge domain="daily-close-status" value={review.status} />}
        actions={!compact ? approvalActions : undefined}
      />
      {approval && review.allowedActions.approvalBlockedReason && (
        <Notice kind="warning" title={review.allowedActions.approvalBlockedReason} />
      )}
      <DetailList
        rows={[
          { label: 'Aberto por', value: review.openedByUserName },
          { label: 'Contado por', value: review.recordedByUserName ?? 'ainda não' },
          { label: 'Enviado por', value: review.submittedByUserName ?? 'ainda não' },
          {
            label: 'Responsável pelo caixa',
            value: review.custody.custodianOperatorName ?? 'Sem responsável identificado',
          },
        ]}
      />
      {(snapshot.branch?.role === 'Manager' || snapshot.branch?.role === 'Admin') &&
        review.status === 'Draft' &&
        (review.custody.custodyState === 'Finished' ||
          review.custody.custodyState === 'HandedOver') &&
        !review.custody.openingAcknowledged && (
          <div>
            <ButtonLink
              variant="secondary"
              href={`${base}/gestao/turnos/${review.id}/reposicionar` as never}
            >
              Reposicionar turno
            </ButtonLink>
          </div>
        )}
      {review.rejectionReason && (
        <Notice kind="warning" title="Observação da gerência">
          {review.rejectionReason}
        </Notice>
      )}
      {!aa && deactivatedRows.length > 0 && (
        <Notice kind="info" title="Produto desativado nesta contagem">
          {deactivatedRows.map((row) => row.productName).join(', ')}{' '}
          {deactivatedRows.length === 1 ? 'foi desativado' : 'foram desativados'} depois de contado.
          {editable
            ? ' Você pode corrigir o valor até a aprovação do fechamento; informe 0 se não houver mais. Os próximos fechamentos não mostram este produto.'
            : ' O valor salvo continua nesta contagem. Os próximos fechamentos não mostram este produto.'}
        </Notice>
      )}
      {aa && (
        <Notice kind="warning" title="Esta contagem contém produtos que precisam de revisão.">
          A contagem inteira está protegida. Os valores guardados serão preservados; peça à gerência
          para conferir o catálogo.
        </Notice>
      )}
      {savedInput.state.status === 'loaded' &&
        savedInput.state.result.status === 'found' &&
        !dirty &&
        isCountDraft(savedInput.state.result.data, review) && (
          <Notice kind="info" title="Há uma contagem guardada neste dispositivo.">
            <Button
              variant="secondary"
              disabled={!editable || blocked}
              onClick={() => {
                if (
                  savedInput.state.status === 'loaded' &&
                  savedInput.state.result.status === 'found' &&
                  isCountDraft(savedInput.state.result.data, review)
                )
                  setDraft(savedInput.state.result.data);
              }}
            >
              Restaurar para conferir
            </Button>
            <Button variant="text" onClick={clear}>
              Descartar contagem guardada
            </Button>
          </Notice>
        )}
      {conflict && (
        <Notice kind="warning" title="Recarregar e conferir">
          <p>
            Sua contagem permanece abaixo. Compare-a com a contagem atual antes de preparar um novo
            salvamento.
          </p>
          <Button variant="secondary" onClick={() => void refresh()}>
            Ler fechamento atual
          </Button>
          <details>
            <summary>Contagem atual no servidor</summary>
            {review.items.map((row) => (
              <p key={row.productId}>
                {row.productName}: {amountText(row.closingValue) || 'não informado'}
              </p>
            ))}
          </details>
          <Button
            variant="secondary"
            disabled={refreshing || writesPaused}
            onClick={async () => {
              await save.reconcile(async () => {
                const fresh = await getSessionSessionIdReview(review.id, { client });
                setVersion(fresh.data.version);
                setConflict(false);
                await refresh();
                return true;
              });
            }}
          >
            Conferi; manter meus valores para um novo salvamento
          </Button>
        </Notice>
      )}
      <section className="flex flex-col gap-stack-md border-t border-border-subtle pt-4">
        <h2 className="type-section-title">Contagem por produto</h2>
        {!compact ? (
          <TableScroll label="Contagem por produto, role horizontalmente">
            <Table caption="Contagem por produto">
              <TableHead>
                <tr>
                  <Th>Produto</Th>
                  <Th align="end">Abertura</Th>
                  <Th>Fechamento</Th>
                  {editable && (
                    <Th align="end" action>
                      Ação
                    </Th>
                  )}
                </tr>
              </TableHead>
              <TableBody>
                {review.items.map((row) => (
                  <Tr key={row.productId}>
                    <Td>
                      <span className="type-body-strong text-text-primary">{row.productName}</span>
                      {isDeactivatedRow(row) && (
                        <>
                          {' '}
                          <FeedbackBadge kind="neutral" context={row.productName}>
                            Desativado
                          </FeedbackBadge>
                        </>
                      )}
                    </Td>
                    <Td align="end">{amountText(row.openingValue) || 'não informada'}</Td>
                    <Td>
                      {row.isCashVarianceProduct ? (
                        <p className="tabular-nums">
                          {review.status === 'Draft'
                            ? 'em branco até o envio'
                            : amountText(row.closingValue)}
                        </p>
                      ) : editable ? (
                        <MoneyExpression
                          label={`Fechamento · ${row.productName}`}
                          value={draft.values[row.productId] ?? { text: '', accepted: false }}
                          requiredMessage={
                            isDeactivatedRow(row)
                              ? 'Produto desativado: informe o valor corrigido (0 se não houver mais).'
                              : undefined
                          }
                          disabled={blocked}
                          onChange={(value) =>
                            setDraft((previous) => ({
                              ...previous,
                              values: { ...previous.values, [row.productId]: value },
                            }))
                          }
                        />
                      ) : (
                        <p className="tabular-nums">
                          {amountText(row.closingValue) || 'não informado'}
                        </p>
                      )}
                    </Td>
                    {editable && (
                      <Td align="end" action>
                        {!row.isCashVarianceProduct && (
                          <Button
                            variant="text"
                            disabled={blocked || row.openingValue == null}
                            onClick={() =>
                              setDraft((previous) => {
                                const prior = previous.repeatBefore?.[row.productId];
                                const repeatBefore = { ...previous.repeatBefore };
                                if (prior) delete repeatBefore[row.productId];
                                else
                                  repeatBefore[row.productId] = previous.values[row.productId] ?? {
                                    text: '',
                                    accepted: false,
                                  };
                                return {
                                  ...previous,
                                  repeatBefore,
                                  values: {
                                    ...previous.values,
                                    [row.productId]: prior ?? {
                                      text: amountText(row.openingValue),
                                      accepted: true,
                                    },
                                  },
                                };
                              })
                            }
                          >
                            {draft.repeatBefore?.[row.productId]
                              ? 'Desfazer repetição'
                              : 'Repetir abertura'}
                          </Button>
                        )}
                      </Td>
                    )}
                  </Tr>
                ))}
              </TableBody>
            </Table>
          </TableScroll>
        ) : (
          <div className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
            {review.items.map((row) => (
              <article key={row.productId} className="flex flex-col gap-stack-sm py-3">
                <p className="type-body-strong text-text-primary">
                  {row.productName} · Abertura {amountText(row.openingValue) || 'não informada'}
                  {isDeactivatedRow(row) && (
                    <>
                      {' '}
                      <FeedbackBadge kind="neutral" context={row.productName}>
                        Desativado
                      </FeedbackBadge>
                    </>
                  )}
                </p>
                {row.isCashVarianceProduct ? (
                  <p>
                    {review.status === 'Draft'
                      ? 'em branco até o envio'
                      : amountText(row.closingValue)}
                  </p>
                ) : editable ? (
                  <>
                    <MoneyExpression
                      label={`Fechamento · ${row.productName}`}
                      value={draft.values[row.productId] ?? { text: '', accepted: false }}
                      requiredMessage={
                        isDeactivatedRow(row)
                          ? 'Produto desativado: informe o valor corrigido (0 se não houver mais).'
                          : undefined
                      }
                      disabled={blocked}
                      onChange={(value) =>
                        setDraft((previous) => ({
                          ...previous,
                          values: { ...previous.values, [row.productId]: value },
                        }))
                      }
                    />
                    <div>
                      <Button
                        variant="text"
                        disabled={blocked || row.openingValue == null}
                        onClick={() =>
                          setDraft((previous) => {
                            const prior = previous.repeatBefore?.[row.productId];
                            const repeatBefore = { ...previous.repeatBefore };
                            if (prior) delete repeatBefore[row.productId];
                            else
                              repeatBefore[row.productId] = previous.values[row.productId] ?? {
                                text: '',
                                accepted: false,
                              };
                            return {
                              ...previous,
                              repeatBefore,
                              values: {
                                ...previous.values,
                                [row.productId]: prior ?? {
                                  text: amountText(row.openingValue),
                                  accepted: true,
                                },
                              },
                            };
                          })
                        }
                      >
                        {draft.repeatBefore?.[row.productId]
                          ? 'Desfazer repetição'
                          : 'Repetir abertura'}
                      </Button>
                    </div>
                  </>
                ) : (
                  <p>Fechamento: {amountText(row.closingValue) || 'não informado'}</p>
                )}
              </article>
            ))}
          </div>
        )}
        {(Object.keys(closeFieldLabels) as SessionCloseField[]).map((field) => (
          <Fragment key={field}>
            {editable ? (
              <MoneyExpression
                key={field}
                label={closeFieldLabels[field]}
                value={draft.fields[field]}
                signed={field === 'TerminalReport'}
                disabled={blocked}
                onChange={(value) =>
                  setDraft((previous) => ({
                    ...previous,
                    fields: { ...previous.fields, [field]: value },
                  }))
                }
              />
            ) : (
              <p key={field}>
                {closeFieldLabels[field]}:{' '}
                {amountText(review.closeFields.find((x) => x.field === field)?.value ?? 0)}
              </p>
            )}
            {!!review.closeFields.find((row) => row.field === field)?.transactionId && (
              <ButtonLink
                variant="text"
                href={
                  `${base}/transacoes/${review.closeFields.find((row) => row.field === field)!.transactionId}` as never
                }
              >
                Automática · {closeFieldLabels[field]}
              </ButtonLink>
            )}
          </Fragment>
        ))}
        <FormField label="Observações">
          <Textarea
            value={draft.notes}
            maxLength={1000}
            disabled={!editable || blocked}
            onChange={(e) => setDraft((previous) => ({ ...previous, notes: e.target.value }))}
          />
        </FormField>
        {!approval && (
          <div className="flex flex-wrap items-center gap-inline-md">
            <p role="status" className="type-helper text-text-secondary">
              {editable && blankDeactivated.length > 0
                ? `Informe o valor de ${blankDeactivated.map((row) => row.productName).join(', ')} para salvar`
                : dirty
                  ? 'Alterações não salvas no servidor'
                  : 'Contagem sincronizada'}
            </p>
            <Button
              variant="secondary"
              disabled={
                !editable || blocked || !payload || (!dirty && !!review.itemsFirstRecordedAt)
              }
              onClick={() => void saveCount()}
            >
              Salvar
            </Button>
          </div>
        )}
      </section>
      {save.feedback}
      {!decision && action.feedback}
      {confer.feedback}
      {recount.feedback}
      {!decision && approve.feedback}
      <section className="flex flex-col gap-stack-md border-t border-border-subtle pt-4">
        <h2 className="type-section-title">Conferência</h2>
        <p>
          {dirty
            ? 'Alterações ainda não conferidas'
            : sessionCandidateStateLabels[count.candidateState]}
        </p>
        {explanationMismatch && (
          <Notice
            kind="warning"
            title="A conta exibida não confere com a diferença do servidor. Confira a abertura e o fechamento anterior com a gerência antes de enviar ou aprovar."
          >
            {omittedOpening.map((item) => (
              <p key={item.productId}>
                {item.productName} · Abertura no servidor {formatSignedBrlWire(item.openingValue!)}
              </p>
            ))}
          </Notice>
        )}
        {currentResult && attempt ? (
          <div className="flex flex-col gap-stack-sm">
            <h3 className="type-body-strong text-text-primary">
              {approval
                ? 'Conferência enviada'
                : count.candidateState === 'Unconfirmed'
                  ? 'Resultado anterior da conferência'
                  : 'Resultado da conferência'}{' '}
              {attempt.attemptNumber}
            </h3>
            <SummaryStrip label="Totais da conferência">
              <SummaryStripItem
                label="Total da abertura"
                value={formatSignedBrlWire(attempt.totalOpening)}
              />
              <SummaryStripItem label="Entradas" value={formatSignedBrlWire(attempt.totalIn)} />
              <SummaryStripItem label="Saídas" value={formatSignedBrlWire(attempt.totalOut)} />
              <SummaryStripItem
                label="Total do fechamento"
                value={formatSignedBrlWire(attempt.totalClosing)}
              />
              <SummaryStripItem label="Diferença" value={formatSignedBrlWire(attempt.difference)} />
            </SummaryStrip>
          </div>
        ) : approval ? (
          <Notice
            kind="info"
            title={
              count.submittedAttemptId
                ? 'Não foi possível conferir a tentativa enviada. Atualize o histórico antes de decidir.'
                : 'Este fechamento não possui uma conferência enviada registrada. Consulte os valores oficiais e o histórico.'
            }
          />
        ) : (
          <p>Conte o caixa, salve e confira. O resultado aparece depois de conferir.</p>
        )}
        {!approval && count.candidateState === 'Unconfirmed' && (
          <Notice kind="warning" title="O movimento mudou depois da conferência.">
            {count.unconfirmedRecalculation && (
              <section>
                <h3>Recalculado — não confirmado</h3>
                <p>
                  Total do fechamento{' '}
                  {formatSignedBrlWire(count.unconfirmedRecalculation.totalClosing)} · Fechamento
                  esperado {formatSignedBrlWire(count.unconfirmedRecalculation.expectedClosing)} ·
                  Diferença {formatSignedBrlWire(count.unconfirmedRecalculation.difference)}
                </p>
              </section>
            )}
            <label>
              <input
                type="checkbox"
                checked={stillObserved === countIdentity}
                onChange={(e) => setStillObserved(e.target.checked ? countIdentity : null)}
              />
              Confirmo que esta contagem ainda representa o caixa
            </label>
          </Notice>
        )}
        {!approval && (
          <div className="flex flex-wrap gap-inline-md">
            <Button
              variant={count.candidateState === 'Current' ? 'secondary' : 'primary'}
              disabled={
                blocked ||
                dirty ||
                aa ||
                !payload ||
                !review.allowedActions.canConferir ||
                (count.requiresStillObservedConfirmation && stillObserved !== countIdentity)
              }
              onClick={async () => {
                const result = await confer.run({
                  version,
                  body: {
                    confirmationToken: count.confirmationToken,
                    countRevision: count.countRevision,
                    ledgerRevision: count.ledgerRevision,
                    openingRevision: count.openingRevision,
                    confirmCountStillObserved: stillObserved === countIdentity,
                  },
                });
                if (result) await refresh();
              }}
            >
              Conferir
            </Button>
            <Button
              variant="secondary"
              disabled={
                blocked || dirty || !review.allowedActions.canRecount || !count.latestAttemptId
              }
              onClick={async () => {
                if (
                  count.latestAttemptId &&
                  (await recount.run({ version, attemptId: count.latestAttemptId }))
                )
                  await refresh();
              }}
            >
              Recontar
            </Button>
            <Button
              variant={count.candidateState === 'Current' ? 'primary' : 'secondary'}
              disabled={
                blocked ||
                dirty ||
                aa ||
                !payload ||
                drafts.isFetching ||
                draftCount !== 0 ||
                !review.allowedActions.canSubmit ||
                count.candidateState !== 'Current' ||
                !attempt
              }
              onClick={async () => {
                if (!attempt) return;
                const result = await action.run((options) =>
                  postSessionSessionIdSubmit(
                    review.id,
                    {
                      attemptId: attempt.id,
                      countRevision: count.countRevision,
                      ledgerRevision: count.ledgerRevision,
                      openingRevision: count.openingRevision,
                    },
                    { 'If-Match': toIfMatch(version) },
                    options,
                  ),
                );
                if (result) {
                  clear();
                  await refresh();
                }
              }}
            >
              Enviar para aprovação
            </Button>
            {review.allowedActions.canRecall && (
              <Button
                variant="secondary"
                disabled={blocked}
                onClick={async () => {
                  if (await action.run((options) => postSessionSessionIdRecall(review.id, options)))
                    await refresh();
                }}
              >
                Desfazer envio
              </Button>
            )}
          </div>
        )}
      </section>
      {approval && (
        <section className="flex flex-col gap-stack-md">
          <Dialog
            open={decision !== null}
            busy={approve.inFlight || action.inFlight}
            onDismiss={() => setDecision(null)}
            title={
              decision === 'single'
                ? 'Aprovar como único gestor'
                : decision === 'reject'
                  ? 'Rejeitar fechamento'
                  : 'Reabrir para correção'
            }
            description={
              decision === 'reopen'
                ? 'O fechamento retorna a rascunho e precisa ser enviado e aprovado novamente.'
                : 'Este motivo fica registrado e será visível na revisão do turno.'
            }
          >
            {action.feedback}
            {approve.feedback}
            {decision !== 'reopen' && (
              <FormField label="Motivo">
                <Textarea
                  value={reason}
                  maxLength={1000}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={writesPaused}
                />
              </FormField>
            )}
            <Button
              variant={decision === 'reject' || decision === 'reopen' ? 'danger' : 'primary'}
              disabled={
                blocked ||
                !historyKnown ||
                drafts.isError ||
                drafts.isFetching ||
                (decision !== 'reopen' && !reason.trim()) ||
                (decision === 'single'
                  ? !review.allowedActions.canApproveAsSingleManager
                  : decision === 'reject'
                    ? !review.allowedActions.canReject
                    : !review.allowedActions.canReopen)
              }
              onClick={async () => {
                let confirmed = false;
                if (decision === 'single')
                  confirmed = !!(await approve.run({ version, single: true, reason }));
                if (decision === 'reject')
                  confirmed = !!(await action.run((options) =>
                    postSessionSessionIdReject(review.id, { rejectionReason: reason }, options),
                  ));
                if (decision === 'reopen')
                  confirmed = !!(await action.run((options) =>
                    postSessionSessionIdReopen(review.id, options),
                  ));
                if (confirmed) {
                  setDecision(null);
                  await refresh();
                }
              }}
            >
              Confirmar decisão
            </Button>
          </Dialog>
          {review.openingDiscrepancy && (
            <OpeningResponsibility id={review.openingDiscrepancy.id} today={today} />
          )}
        </section>
      )}
      {draftCount == null ? (
        <Notice
          kind="warning"
          title="Não foi possível verificar os rascunhos que impedem o envio."
        />
      ) : draftCount > 0 ? (
        <Notice kind="warning" title={`${draftCount} movimentações em rascunho`}>
          <ButtonLink
            variant="secondary"
            href={
              `${base}/transacoes?conta=${review.accountId}&data=${review.date.slice(0, 10)}&status=Draft&mine=false` as never
            }
          >
            Finalizar movimentações
          </ButtonLink>
        </Notice>
      ) : null}
      <SessionLedger
        key={`${review.accountId}:${review.date}`}
        accountId={review.accountId}
        date={review.date.slice(0, 10)}
        base={base}
      />
      <SessionCustody
        today={today}
        review={review}
        stale={otherBlocked}
        onPending={setCustodyPending}
      />
      {history}
      {approval && compact && (
        <div
          data-testid="approval-sticky-bar"
          className="fixed inset-x-0 bottom-0 layer-raised border-t border-border-default bg-surface-default px-4 py-3 shadow-floating"
        >
          {approvalActions}
        </div>
      )}
    </div>
  );
}
