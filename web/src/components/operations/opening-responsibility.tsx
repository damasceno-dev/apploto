'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getSessionOpeningDiscrepancyDiscrepancyIdResponsibility,
  getSessionSessionIdReview,
  getSessionSessionIdHistory,
  postSessionOpeningDiscrepancyDiscrepancyIdAttribution,
  postSessionOpeningDiscrepancyAdjustment,
  toIfMatch,
  type RequestOpeningDiscrepancyAdjustmentJson,
  type RequestAttributeOpeningDiscrepancyJson,
  type ResponseOpeningDiscrepancyAdjustmentJson,
  type OpeningDiscrepancyAttribution,
} from '@loto/api';
import { openingDiscrepancyAttributionLabels, formatSignedBrlWire } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { ChoiceField, TextField } from './command-fields';
import { useSingleDispatch, useFinancialCommand } from './operation-feedback';

interface ResponsibilityProps {
  id: string;
  today: string;
  refreshing?: boolean;
  onConfirmed?: () => void;
}
export function OpeningResponsibility({ id, today, ...props }: ResponsibilityProps) {
  const { snapshot } = useSession();
  if (snapshot.branch?.role !== 'Manager' && snapshot.branch?.role !== 'Admin')
    return <Notice kind="neutral" title="Seu perfil não permite conferir esta responsabilidade." />;
  return <ResponsibilityContent id={id} today={today} {...props} />;
}
function ResponsibilityContent({
  id,
  today,
  refreshing = false,
  onConfirmed,
}: ResponsibilityProps) {
  const client = useScopedApiClient();
  const { writesPaused } = useSession();
  const queries = useQueryClient();
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [posted, setPosted] = useState(today);
  const read = useQuery({
    queryKey: ['opening-responsibility-complete', id],
    queryFn: async ({ signal }) => {
      const first = (
        await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
          id,
          { AfterSequence: 0, PageSize: 200 },
          { client, signal },
        )
      ).data;
      const history = [...first.adjustments];
      let after = first.nextAfterSequence;
      while (after != null) {
        const next = (
          await getSessionOpeningDiscrepancyDiscrepancyIdResponsibility(
            id,
            { AfterSequence: after, PageSize: 200 },
            { client, signal },
          )
        ).data;
        if (
          next.discrepancy.version !== first.discrepancy.version ||
          next.latestAdjustment?.id !== first.latestAdjustment?.id ||
          (next.nextAfterSequence != null && next.nextAfterSequence <= after)
        )
          throw new Error('O histórico mudou durante a leitura.');
        history.push(...next.adjustments);
        after = next.nextAfterSequence;
      }
      const [session, custody, predecessor] = await Promise.all([
        getSessionSessionIdReview(first.discrepancy.sessionId, { client, signal }),
        getSessionSessionIdHistory(first.discrepancy.sessionId, { client, signal }),
        first.discrepancy.predecessorSessionId
          ? getSessionSessionIdHistory(first.discrepancy.predecessorSessionId, { client, signal })
          : null,
      ]);
      return {
        context: first,
        history,
        known:
          custody.data.isCustodyHistoryComplete &&
          (!predecessor || predecessor.data.isCustodyHistoryComplete) &&
          session.data.openingDiscrepancy?.id === id &&
          session.data.openingDiscrepancy.currentRevision === first.discrepancy.currentRevision,
      };
    },
  });
  type Command =
    | { kind: 'current'; version: number; body: RequestAttributeOpeningDiscrepancyJson }
    | { kind: 'late'; body: RequestOpeningDiscrepancyAdjustmentJson };
  const currentCommand = useSingleDispatch();
  const operation = useFinancialCommand<
    RequestOpeningDiscrepancyAdjustmentJson,
    ResponseOpeningDiscrepancyAdjustmentJson
  >(
    `opening-adjustment:${id}`,
    async (body, key, options) =>
      (await postSessionOpeningDiscrepancyAdjustment(body, { 'Idempotency-Key': key }, options))
        .data,
    onConfirmed,
  );
  const value = read.data?.context;
  const discrepancy = value?.discrepancy;
  return (
    <section className="flex flex-col gap-stack-md">
      <h3 className="type-section-title">Conferir responsabilidade da abertura</h3>
      {read.isError && (
        <Notice
          kind="danger"
          title="Não foi possível verificar a comparação e seu histórico."
          messages={'errorMessages' in read.error ? (read.error.errorMessages as string[]) : []}
          actions={
            <Button variant="secondary" onClick={() => void read.refetch()}>
              Recarregar comparação
            </Button>
          }
        />
      )}
      {!value ? (
        <LoadingRegion
          loading
          label="Carregando comparação…"
          skeleton={<Skeleton className="h-size-control-height w-full" />}
        />
      ) : (
        <>
          <p>
            Data de origem {value.sourceDate.slice(0, 10)} · Diferença{' '}
            {formatSignedBrlWire(discrepancy!.currentTotalDelta)} ·{' '}
            {
              openingDiscrepancyAttributionLabels[
                value.latestAdjustment?.target ?? discrepancy!.attribution
              ]
            }
          </p>
          {!read.data?.known && (
            <Notice
              kind="warning"
              title="O histórico não permite confirmar a origem atual desta comparação."
            />
          )}
          <ChoiceField
            label="A quem atribuir esta diferença?"
            value={target}
            onChange={setTarget}
            options={discrepancy!.allowedTargets
              .filter((value) => value !== 'Unattributed')
              .map((value) => ({ value, label: openingDiscrepancyAttributionLabels[value] }))}
            disabled={operation.blocked}
          />
          <TextField
            label="Motivo da atribuição"
            value={reason}
            onChange={setReason}
            disabled={operation.blocked}
          />
          {value.sourceLocked && (
            <>
              <Notice
                kind="info"
                title="A origem está bloqueada. Esta decisão será um ajuste registrado em período aberto."
              />
              <TextField
                label="Lançado em (AAAA-MM-DD)"
                value={posted}
                onChange={setPosted}
                disabled={operation.blocked}
              />
            </>
          )}
          {operation.feedback}
          {currentCommand.feedback}
          {(currentCommand.uncertain || currentCommand.failure?.kind === 'conflict') && (
            <Button
              variant="secondary"
              disabled={refreshing || writesPaused || read.isFetching}
              onClick={() =>
                void currentCommand.reconcile(async () => {
                  const current = await read.refetch();
                  return !current.isError && current.data?.known === true;
                })
              }
            >
              Conferir responsabilidade atual sem repetir a decisão
            </Button>
          )}
          <Button
            variant="primary"
            disabled={
              writesPaused ||
              refreshing ||
              operation.blocked ||
              currentCommand.blocked ||
              read.isError ||
              read.isFetching ||
              !read.data?.known ||
              !reason.trim() ||
              !discrepancy!.allowedTargets.includes(target as OpeningDiscrepancyAttribution)
            }
            onClick={async () => {
              if (!discrepancy) return;
              const selected = target as OpeningDiscrepancyAttribution;
              const request: Command = value.sourceLocked
                ? {
                    kind: 'late',
                    body: {
                      discrepancyId: id,
                      expectedVersion: discrepancy.version,
                      comparisonRevision: discrepancy.currentRevision,
                      expectedAdjustmentSequence: value.latestAdjustment?.sequence ?? 0,
                      previousAdjustmentId: value.latestAdjustment?.id ?? null,
                      priorAttributionId: value.latestAttributionId ?? null,
                      target: selected,
                      postedOn: posted,
                      reason,
                    },
                  }
                : {
                    kind: 'current',
                    version: discrepancy.version,
                    body: {
                      discrepancyRevision: discrepancy.currentRevision,
                      target: selected,
                      reason,
                    },
                  };
              const result =
                request.kind === 'late'
                  ? await operation.run(request.body)
                  : await currentCommand.run((options) =>
                      postSessionOpeningDiscrepancyDiscrepancyIdAttribution(
                        id,
                        request.body,
                        { 'If-Match': toIfMatch(request.version) },
                        options,
                      ),
                    );
              if (result) {
                if (request.kind === 'current') onConfirmed?.();
                await queries.invalidateQueries();
              }
            }}
          >
            {value.sourceLocked
              ? 'Registrar ajuste de responsabilidade'
              : 'Confirmar responsabilidade'}
          </Button>
          <p>Esta decisão não cria movimento financeiro nem desconto em pagamento.</p>
          <h4 className="type-body-strong">Ajustes registrados</h4>
          {read.data?.history.map((item) => (
            <p key={item.id}>
              {item.sequence} · {item.postedOn.slice(0, 10)} ·{' '}
              {openingDiscrepancyAttributionLabels[item.target]} ·{' '}
              {formatSignedBrlWire(item.signedAmount)} · {item.reason}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
