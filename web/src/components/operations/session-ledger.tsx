'use client';

import { useState } from 'react';
import { useGetTransaction } from '@loto/api/queries';
import { formatSignedBrlWire } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { AuditInstant } from '@/client/format/audit-instant';
import { GeneratedMarker, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { OperationLink } from './operational-navigation';

/** Account/day rows from every recorder. No subtotal can reveal an expected blind count. */
export function SessionLedger({
  accountId,
  date,
  base,
}: {
  accountId: string;
  date: string;
  base: string;
}) {
  const client = useScopedApiClient();
  const [page, setPage] = useState(1);
  const rows = useGetTransaction(
    { AccountId: accountId, DateFrom: date, DateTo: date, Mine: false, Page: page, PageSize: 20 },
    { request: { client } },
  );
  return (
    <section className="flex flex-col gap-stack-md border-t border-border-subtle pt-4">
      <h2 className="type-section-title">Transações do dia</h2>
      {rows.isError && (
        <Notice
          kind="warning"
          title="Não foi possível atualizar as transações deste dia."
          messages={rows.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void rows.refetch()}>
              Verificar transações do dia
            </Button>
          }
        />
      )}
      {!rows.data ? (
        <LoadingRegion
          loading
          label="Carregando transações do dia…"
          skeleton={
            <div className="flex flex-col gap-stack-xs">
              <Skeleton className="h-size-control-height w-full" />
              <Skeleton className="h-size-control-height w-full" />
            </div>
          }
        />
      ) : (
        <>
          <ul
            className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle"
            aria-label="Movimentações de todos os operadores"
          >
            {(rows.data.data.items ?? []).map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-inline-md py-3"
              >
                <div className="flex flex-col gap-stack-xs">
                  <OperationLink
                    id={`transaction-${row.id}`}
                    variant="text"
                    href={`${base}/transacoes/${row.id}` as never}
                  >
                    {row.transactionTypeName} ·{' '}
                    {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
                  </OperationLink>
                  <p className="type-helper text-text-secondary">
                    Registrada em <AuditInstant value={row.createdAt} />
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-inline-xs">
                  <StatusBadge domain="transaction-status" value={row.status} />
                  {row.generationKind ? <GeneratedMarker /> : null}
                </div>
              </li>
            ))}
          </ul>
          {rows.data.data.totalCount === 0 && (
            <p className="type-body text-text-secondary">Nenhuma movimentação neste caixa e dia.</p>
          )}
          <div className="flex flex-wrap gap-inline-md">
            <Button
              variant="secondary"
              disabled={rows.isFetching || !rows.data.data.hasPrevious}
              onClick={() => setPage(page - 1)}
            >
              Página anterior de movimentações
            </Button>
            <Button
              variant="secondary"
              disabled={rows.isFetching || !rows.data.data.hasNext}
              onClick={() => setPage(page + 1)}
            >
              Próxima página de movimentações
            </Button>
          </div>
        </>
      )}
      <div>
        <OperationLink
          variant="text"
          href={`${base}/transacoes?conta=${accountId}&data=${date}&mine=false` as never}
        >
          Abrir lista completa de transações do dia
        </OperationLink>
      </div>
    </section>
  );
}
