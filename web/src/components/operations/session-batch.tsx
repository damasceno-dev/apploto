'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getSessionSessionIdReview,
  getSessionSessionIdHistory,
  postSessionApproveDay,
  type RequestApproveSessionBatchJson,
  type ResponseApproveSessionBatchJson,
} from '@loto/api';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/notice';
import { TextField } from './command-fields';
import { useFinancialCommand } from './operation-feedback';

export function SessionBatch({
  ids,
  accountName,
  refreshing = false,
  onConfirmed,
}: {
  ids: readonly string[];
  accountName: string;
  refreshing?: boolean;
  onConfirmed?: (receipt: ResponseApproveSessionBatchJson) => void;
}) {
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const [single, setSingle] = useState(false);
  const [reason, setReason] = useState('');
  const read = useQuery({
    queryKey: ['approve-cashbox-day', ids],
    enabled: open,
    queryFn: async ({ signal }) =>
      Promise.all(
        ids.map(async (id) => {
          const [review, history] = await Promise.all([
            getSessionSessionIdReview(id, { client, signal }),
            getSessionSessionIdHistory(id, { client, signal }),
          ]);
          if (!history.data.isHistoryComplete || !history.data.isCustodyHistoryComplete)
            throw new Error('O histórico de um turno não pôde ser confirmado.');
          if (
            !review.data.count ||
            (review.data.count.submittedAttemptId &&
              !history.data.countAttempts?.some(
                (attempt) => attempt.id === review.data.count.submittedAttemptId,
              ))
          )
            throw new Error('A conferência enviada de um turno não pôde ser confirmada.');
          return review.data;
        }),
      ),
    staleTime: 0,
  });
  const operation = useFinancialCommand<
    RequestApproveSessionBatchJson,
    ResponseApproveSessionBatchJson
  >(
    `approve-cashbox:${ids.join(':')}`,
    async (body, key, options) =>
      (await postSessionApproveDay(body, { 'Idempotency-Key': key }, options)).data,
    onConfirmed,
  );
  const eligible = read.data?.every((row) =>
    single ? row.allowedActions.canApproveAsSingleManager : row.allowedActions.canApprove,
  );
  return (
    <section className="flex flex-col gap-stack-sm">
      <h3 className="type-body-strong">
        {accountName} · {ids.length} turnos
      </h3>
      <Button
        variant="secondary"
        disabled={refreshing}
        onClick={() => {
          setOpen(true);
          void read.refetch();
        }}
      >
        Aprovar dia do caixa
      </Button>
      {!open && operation.feedback}
      <Dialog
        open={open}
        onDismiss={() => setOpen(false)}
        title={`Aprovar dia do caixa · ${accountName}`}
        busy={operation.inFlight}
      >
        {operation.feedback}
        {read.isError && (
          <Notice
            kind="danger"
            title="Não foi possível verificar todos os turnos."
            messages={'errorMessages' in read.error ? (read.error.errorMessages as string[]) : []}
            actions={
              <Button variant="secondary" onClick={() => void read.refetch()}>
                Verificar turnos
              </Button>
            }
          />
        )}
        {read.isFetching && (
          <p role="status">Verificando versões e permissões de todos os turnos…</p>
        )}
        {read.data?.map((row) => (
          <article key={row.id}>
            <p>
              {row.accountName} · Contado por {row.recordedByUserName ?? 'indisponível'} · Enviado
              por {row.submittedByUserName ?? 'indisponível'}
            </p>
            {row.allowedActions.approvalBlockedReason && (
              <Notice kind="info" title={row.allowedActions.approvalBlockedReason} />
            )}
          </article>
        ))}
        <label>
          <input
            type="checkbox"
            checked={single}
            disabled={operation.blocked}
            onChange={(event) => setSingle(event.target.checked)}
          />
          Aprovar como único gestor
        </label>
        {single && (
          <TextField
            label="Motivo da exceção"
            value={reason}
            onChange={setReason}
            disabled={operation.blocked}
          />
        )}
        <p>
          A decisão se aplica a estes turnos como um lote. Se um deles estiver desatualizado, nenhum
          será aprovado.
        </p>
        <Button
          variant="primary"
          disabled={
            operation.blocked ||
            refreshing ||
            read.isFetching ||
            read.isError ||
            !eligible ||
            (single && !reason.trim())
          }
          onClick={async () => {
            if (!read.data) return;
            if (
              await operation.run({
                sessions: read.data.map((row) => ({ sessionId: row.id, version: row.version })),
                mode: single ? 'SingleActiveManager' : 'Independent',
                reason: single ? reason : null,
              })
            ) {
              setOpen(false);
              await queries.invalidateQueries();
            }
          }}
        >
          Confirmar aprovação dos turnos exibidos
        </Button>
      </Dialog>
    </section>
  );
}
