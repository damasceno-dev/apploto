'use client';

import { useState } from 'react';
import { useGetTransaction } from '@loto/api/queries';
import { formatSignedBrlWire, transactionStatusLabels } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { AuditInstant } from '@/client/format/audit-instant';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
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
    <section className="flex flex-col gap-stack-md">
      <h2 className="type-section-title">Transações do dia</h2>
      {rows.isError && (
        <Notice
          kind="warning"
          title="Não foi possível atualizar as transações deste dia."
          messages={rows.error.errorMessages}
          actions={<Button onClick={() => void rows.refetch()}>Verificar transações do dia</Button>}
        />
      )}
      {!rows.data ? (
        <p role="status">Carregando transações do dia…</p>
      ) : (
        <>
          <ul
            className="flex flex-col gap-stack-sm"
            aria-label="Movimentações de todos os operadores"
          >
            {(rows.data.data.items ?? []).map((row) => (
              <li key={row.id} className="rounded-panel border border-border-default p-4">
                <OperationLink
                  id={`transaction-${row.id}`}
                  href={`${base}/transacoes/${row.id}` as never}
                >
                  {row.transactionTypeName} ·{' '}
                  {formatSignedBrlWire(row.direction === 'Out' ? -row.value : row.value)}
                </OperationLink>
                <p>
                  {transactionStatusLabels[row.status]} {row.generationKind ? '· Automática' : ''}
                </p>
                <p>
                  Registrada em <AuditInstant value={row.createdAt} />
                </p>
              </li>
            ))}
          </ul>
          {rows.data.data.totalCount === 0 && <p>Nenhuma movimentação neste caixa e dia.</p>}
          <div className="flex flex-wrap gap-inline-md">
            <Button
              disabled={rows.isFetching || !rows.data.data.hasPrevious}
              onClick={() => setPage(page - 1)}
            >
              Página anterior de movimentações
            </Button>
            <Button
              disabled={rows.isFetching || !rows.data.data.hasNext}
              onClick={() => setPage(page + 1)}
            >
              Próxima página de movimentações
            </Button>
          </div>
        </>
      )}
      <OperationLink
        href={`${base}/transacoes?conta=${accountId}&data=${date}&mine=false` as never}
      >
        Abrir lista completa de transações do dia
      </OperationLink>
    </section>
  );
}
