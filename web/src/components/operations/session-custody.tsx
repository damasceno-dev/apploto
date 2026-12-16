'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getSessionSessionIdHistory,
  postSessionSessionIdFinish,
  postSessionSessionIdCustodyException,
  postSessionSessionIdHandover,
  postSessionHandoverHandoverIdAccept,
  postSessionHandoverHandoverIdDispute,
  postSessionHandoverHandoverIdWithdraw,
  toIfMatch,
  type ResponseDailyCloseReviewJson,
  type ResponseDailyCloseJson,
  type ResponseSessionHandoverJson,
  type ResponseAcceptSessionHandoverJson,
  type RequestAcceptSessionHandoverJson,
} from '@loto/api';
import {
  useGetSessionSessionIdHistory,
  useGetOperator,
  useGetOperatorSelfContext,
} from '@loto/api/queries';
import {
  formatSignedBrlWire,
  evaluateMoneyExpression,
  wireFromCents,
  sessionHandoverStateLabels,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { OperationLink as ButtonLink } from './operational-navigation';
import { FormField } from '@/components/ui/form-field';
import { NativeSelect } from '@/components/ui/select';
import { Textarea } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { useFinancialCommand, useSingleDispatch } from './operation-feedback';
import { MoneyExpression, type CountInput } from './money-expression';
import { amountText } from './count-model';

type CustodyCommand =
  | { kind: 'finish'; version: number; reason: string }
  | { kind: 'exception'; version: number; reason: string }
  | {
      kind: 'offer';
      version: number;
      countRevision: number;
      incomingOperatorId: string;
      reason: string;
    }
  | { kind: 'withdraw'; id: string; version: number; reason: string }
  | { kind: 'dispute'; id: string; version: number; reason: string }
  | { kind: 'accept'; id: string; version: number; body: RequestAcceptSessionHandoverJson };

export function SessionCustody({
  review,
  stale,
  onPending,
  today,
}: {
  review: ResponseDailyCloseReviewJson;
  stale: boolean;
  today: string;
  onPending: (pending: boolean) => void;
}) {
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const manager = snapshot.branch?.role === 'Manager' || snapshot.branch?.role === 'Admin';
  const history = useGetSessionSessionIdHistory(review.id, { request: { client } });
  const self = useGetOperatorSelfContext({ request: { client } });
  const directory = useGetOperator({ query: { enabled: manager }, request: { client } });
  const queries = useQueryClient();
  const [incoming, setIncoming] = useState('');
  const [reason, setReason] = useState('');
  const [different, setDifferent] = useState(false);
  const [observed, setObserved] = useState<Record<string, CountInput>>({});
  const [zero, setZero] = useState<string | null>(null);
  const resolution = useSingleDispatch();
  const [resolving, setResolving] = useState<Extract<
    CustodyCommand,
    { kind: 'withdraw' | 'dispute' }
  > | null>(null);
  const operation = useFinancialCommand<
    Exclude<CustodyCommand, { kind: 'withdraw' | 'dispute' }>,
    ResponseDailyCloseJson | ResponseSessionHandoverJson | ResponseAcceptSessionHandoverJson
  >(`custody:${review.id}`, async (request, key, options) => {
    const headers = { 'Idempotency-Key': key, 'If-Match': toIfMatch(request.version) };
    switch (request.kind) {
      case 'finish':
        return (
          await postSessionSessionIdFinish(
            review.id,
            { reason: request.reason || null },
            headers,
            options,
          )
        ).data;
      case 'exception':
        return (
          await postSessionSessionIdCustodyException(
            review.id,
            { action: 'Finish', reason: request.reason },
            headers,
            options,
          )
        ).data.outgoingSession;
      case 'offer':
        return (
          await postSessionSessionIdHandover(
            review.id,
            {
              incomingOperatorId: request.incomingOperatorId,
              countRevision: request.countRevision,
              reason: request.reason || null,
            },
            headers,
            options,
          )
        ).data;
      case 'accept':
        return (
          await postSessionHandoverHandoverIdAccept(request.id, request.body, headers, options)
        ).data;
    }
  });
  useEffect(() => {
    onPending(operation.blocked || resolution.blocked);
  }, [operation.blocked, resolution.blocked, onPending]);
  const known =
    !history.isError &&
    !history.isFetching &&
    history.data?.data.isCustodyHistoryComplete === true &&
    review.custody.custodyHistoryComplete &&
    !self.isError &&
    !self.isFetching &&
    !!self.data;
  const pending = history.data?.data.handovers.find(
    (x) => x.state === 'Offered' || x.state === 'Disputed',
  );
  const own =
    !!self.data?.data.operatorId &&
    self.data.data.operatorId === review.custody.custodianOperatorId;
  const incomingOwn =
    !!self.data?.data.operatorId &&
    self.data.data.operatorId === pending?.intendedIncomingOperatorId;
  const blocked = stale || writesPaused || operation.blocked || resolution.blocked || !known;
  const canEnd =
    !blocked &&
    !pending &&
    review.custody.custodyState === 'Active' &&
    review.status === 'Submitted' &&
    (own || (manager && !!reason.trim()));
  async function run(command: CustodyCommand) {
    if (command.kind === 'withdraw' || command.kind === 'dispute') {
      setResolving(command);
      const result = await resolution.run(async (options) => {
        const send =
          command.kind === 'dispute'
            ? postSessionHandoverHandoverIdDispute
            : postSessionHandoverHandoverIdWithdraw;
        return (
          await send(
            command.id,
            { reason: command.reason },
            { 'If-Match': toIfMatch(command.version) },
            options,
          )
        ).data;
      });
      if (result) await queries.invalidateQueries();
    } else if (await operation.run(command)) await queries.invalidateQueries();
  }
  const vector = pending?.items.map((row) => {
    const input = different
      ? (observed[row.productId] ?? { text: amountText(row.value), accepted: false })
      : { text: amountText(row.value), accepted: false };
    const result = evaluateMoneyExpression(input.text);
    return result.status === 'ok' && (!result.expression || input.accepted)
      ? { productId: row.productId, value: wireFromCents(result.cents) }
      : null;
  });
  const allZero = !!vector && vector.every((row) => row?.value === 0);
  const observation = JSON.stringify([pending?.id, pending?.version, vector]);
  const zeroConfirmed = allZero && zero === observation;
  return (
    <section className="flex flex-col gap-stack-md">
      <h2 className="type-section-title">Custódia do caixa</h2>
      <p>
        {review.custody.custodianOperatorName ?? 'Responsável indisponível'} ·{' '}
        {review.custody.endedAt ? 'Turno encerrado' : 'Custódia em andamento'}
      </p>
      {!known && (
        <Notice
          kind="warning"
          title="Não foi possível verificar se há uma passagem pendente."
          actions={
            <Button variant="secondary" onClick={() => void history.refetch()}>
              Verificar histórico da custódia
            </Button>
          }
        />
      )}
      <FormField label="Motivo da passagem ou do encerramento">
        <Textarea
          value={reason}
          maxLength={1000}
          disabled={operation.blocked}
          onChange={(e) => setReason(e.target.value)}
        />
      </FormField>
      {operation.feedback}
      {resolution.feedback}
      {resolution.uncertain && resolving && (
        <Button
          variant="secondary"
          onClick={() =>
            void resolution.reconcile(async () => {
              const current = (await getSessionSessionIdHistory(review.id, { client })).data;
              const row = current.handovers.find((item) => item.id === resolving.id);
              if (
                !current.isCustodyHistoryComplete ||
                row?.state !== (resolving.kind === 'dispute' ? 'Disputed' : 'Withdrawn') ||
                row.version === resolving.version ||
                row.resolvedByUserId !== snapshot.user?.userId ||
                row.reason !== resolving.reason
              )
                return false;
              await queries.invalidateQueries();
              return true;
            })
          }
        >
          Verificar resultado da passagem sem repetir a ação
        </Button>
      )}
      {manager &&
        !pending &&
        review.custody.custodyState === 'Active' &&
        (review.date.slice(0, 10) < today || review.status !== 'Submitted') && (
          <>
            <Notice
              kind="warning"
              title={
                review.date.slice(0, 10) < today
                  ? 'Este turno continua com custódia aberta em um dia anterior.'
                  : 'A custódia deste turno continua aberta.'
              }
            />
            <Button
              variant="secondary"
              disabled={blocked || !reason.trim()}
              onClick={() => void run({ kind: 'exception', version: review.version, reason })}
            >
              {review.date.slice(0, 10) < today
                ? 'Encerrar custódia anterior com motivo'
                : 'Encerrar custódia com motivo'}
            </Button>
          </>
        )}
      {operation.receipt && 'incoming' in operation.receipt && operation.receipt.incoming && (
        <ButtonLink
          variant="text"
          href={
            `/f/${snapshot.branch!.id}/fechamentos/${operation.receipt.incoming.session.id}` as never
          }
        >
          Abrir turno recebido
        </ButtonLink>
      )}
      {pending ? (
        <article className="flex flex-col gap-stack-sm">
          <h3>
            Passagem para {pending.intendedIncomingOperatorName} ·{' '}
            {sessionHandoverStateLabels[pending.state]}
          </h3>
          <label>
            <input
              type="checkbox"
              checked={different}
              onChange={(e) => setDifferent(e.target.checked)}
              disabled={blocked}
            />
            Abertura diferente
          </label>
          {pending.items.map((row) => (
            <div key={row.productId}>
              {different ? (
                <MoneyExpression
                  label={
                    review.items.find((x) => x.productId === row.productId)?.productName ??
                    'Produto do turno'
                  }
                  value={
                    observed[row.productId] ?? { text: amountText(row.value), accepted: false }
                  }
                  onChange={(value) =>
                    setObserved((previous) => ({ ...previous, [row.productId]: value }))
                  }
                  disabled={blocked}
                />
              ) : (
                <p>
                  {review.items.find((x) => x.productId === row.productId)?.productName ??
                    'Produto do turno'}{' '}
                  · {formatSignedBrlWire(row.value)}
                </p>
              )}
            </div>
          ))}
          {allZero && (
            <label>
              <input
                type="checkbox"
                checked={zeroConfirmed}
                onChange={(e) => setZero(e.target.checked ? observation : null)}
                disabled={blocked}
              />
              Conferi a abertura em zero, quando todos os valores são zero.
            </label>
          )}
          <div className="flex flex-wrap gap-inline-md">
            <Button
              variant="primary"
              disabled={
                blocked ||
                pending.state !== 'Offered' ||
                !(incomingOwn || manager) ||
                !vector ||
                vector.some((x) => x === null) ||
                (allZero && !zeroConfirmed) ||
                (different && !reason.trim()) ||
                (manager && !incomingOwn && !reason.trim())
              }
              onClick={() =>
                void run({
                  kind: 'accept',
                  id: pending.id,
                  version: pending.version,
                  body: {
                    items: vector?.filter((x) => x !== null),
                    explicitZero: zeroConfirmed,
                    reason: reason || null,
                  },
                })
              }
            >
              Receber caixa
            </Button>
            <Button
              variant="danger"
              disabled={
                blocked ||
                pending.state !== 'Offered' ||
                !(incomingOwn || manager) ||
                !reason.trim()
              }
              onClick={() =>
                void run({ kind: 'dispute', id: pending.id, version: pending.version, reason })
              }
            >
              Contestar passagem
            </Button>
            <Button
              variant="secondary"
              disabled={blocked || !(own || manager) || !reason.trim()}
              onClick={() =>
                void run({ kind: 'withdraw', id: pending.id, version: pending.version, reason })
              }
            >
              Retirar oferta
            </Button>
          </div>
        </article>
      ) : (
        <>
          <Button
            variant="secondary"
            disabled={!canEnd}
            onClick={() => void run({ kind: 'finish', version: review.version, reason })}
          >
            Encerrar turno
          </Button>
          {manager ? (
            <>
              <FormField label="Próximo responsável">
                <NativeSelect
                  value={incoming}
                  options={[
                    { value: '', label: 'Escolha…' },
                    ...(directory.data?.data.operators ?? [])
                      .filter((x) => x.id !== review.custody.custodianOperatorId)
                      .map((x) => ({ value: x.id, label: x.name })),
                  ]}
                  onChange={(e) => setIncoming(e.target.value)}
                />
              </FormField>
              <Button
                variant="secondary"
                disabled={!canEnd || directory.isError || directory.isFetching || !incoming}
                onClick={() =>
                  void run({
                    kind: 'offer',
                    version: review.version,
                    countRevision: review.custody.countRevision,
                    incomingOperatorId: incoming,
                    reason,
                  })
                }
              >
                Passar o caixa
              </Button>
            </>
          ) : (
            <Notice kind="info" title="Peça à gerência para indicar quem receberá o caixa.">
              Seu perfil não permite consultar a lista de operadores. Você ainda pode encerrar o
              próprio turno quando permitido.
            </Notice>
          )}
        </>
      )}
    </section>
  );
}
