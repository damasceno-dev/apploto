'use client';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  postCardSettlementFeeEvidence,
  type RequestCardFeeEvidenceJson,
  type ResponseBankReceiptJson,
} from '@loto/api';
import { useGetBankReceiptReceiptId } from '@loto/api/queries';
import { formatBrlWire, formatSignedBrlWire, bankReceiptStatusLabels } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { OperationLink as ButtonLink } from './operational-navigation';
import { Notice } from '@/components/ui/notice';
import { AuditInstant } from '@/client/format/audit-instant';
import { MoneyExpression } from './money-expression';
import { emptyAmount, enteredAmount, PostingDates, TextField } from './command-fields';
import { useFinancialCommand } from './operation-feedback';

export function BankReceipt({ id, today }: { id: string; today: string }) {
  const { snapshot } = useSession();
  if (snapshot.branch?.role !== 'Manager' && snapshot.branch?.role !== 'Admin')
    return <Notice kind="neutral" title="Seu perfil não permite acessar esta página." />;
  return <ReceiptContent id={id} today={today} />;
}
function ReceiptContent({ id, today }: { id: string; today: string }) {
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const queries = useQueryClient();
  const read = useGetBankReceiptReceiptId(id, { request: { client } });
  const [fee, setFee] = useState(emptyAmount);
  const [observed, setObserved] = useState(false);
  const [net, setNet] = useState(emptyAmount);
  const [basis, setBasis] = useState('');
  const [evidence, setEvidence] = useState('');
  const [reason, setReason] = useState('');
  const [occurred, setOccurred] = useState(today);
  const [posted, setPosted] = useState(today);
  const operation = useFinancialCommand<RequestCardFeeEvidenceJson, ResponseBankReceiptJson>(
    `receipt-fee:${id}`,
    async (body, key, options) =>
      (await postCardSettlementFeeEvidence(body, { 'Idempotency-Key': key }, options)).data,
  );
  if (read.isError && !read.data && !operation.receipt)
    return (
      <Notice
        kind="danger"
        title="Não foi possível consultar este comprovante."
        messages={read.error.errorMessages}
        actions={<Button onClick={() => void read.refetch()}>Consultar novamente</Button>}
      />
    );
  const value = operation.receipt ?? read.data?.data;
  if (!value) return <p role="status">Carregando comprovante…</p>;
  const latest = read.data?.data;
  const blocked = writesPaused || operation.blocked || read.isError || read.isFetching || !latest;
  return (
    <div className="flex flex-col gap-stack-md">
      <h2 className="type-section-title">{bankReceiptStatusLabels[value.status]}</h2>
      <p>{value.isDebit ? 'Saída bancária' : 'Entrada bancária'}</p>
      <p>
        {value.bankAccountName} · {value.providerName ?? 'Movimento bancário'} · {value.brand}
      </p>
      <p>
        Data do evento {value.occurredOn.slice(0, 10)} · Lançado em {value.postedOn.slice(0, 10)} ·
        Previsão de chegada {value.plannedArrivalOn?.slice(0, 10) ?? 'não informada'}
      </p>
      <dl>
        {[
          ['Valor original', value.amount],
          ['Valor bruto alocado', value.grossAllocatedAmount],
          ['Taxa confirmada', value.feeUnknown ? null : value.confirmedFee],
          ['Valor esperado atual do comprovante', value.expectedAmount],
          ['Valor observado', value.observedNetAmount],
        ].map(([label, amount]) => (
          <div key={String(label)}>
            <dt>{label}</dt>
            <dd>{amount == null ? 'Não informado' : formatBrlWire(amount as number)}</dd>
          </div>
        ))}
      </dl>
      <p>
        Diferença sem conciliação:{' '}
        {value.unmatchedDifference == null
          ? 'não informada'
          : formatSignedBrlWire(value.unmatchedDifference)}
      </p>
      {read.isError && (
        <Notice
          kind="warning"
          title="A leitura atual falhou. O comprovante confirmado permanece disponível."
          messages={read.error.errorMessages}
          actions={<Button onClick={() => void read.refetch()}>Atualizar comprovante</Button>}
        />
      )}
      {operation.feedback}
      <h3 className="type-section-title">Origens e alocações</h3>
      {value.allocations.map((allocation, index) => (
        <p key={index}>
          <ButtonLink
            href={`/f/${snapshot.branch!.id}/transacoes/${allocation.transactionId}` as never}
          >
            Transação alocada · {formatBrlWire(allocation.amount)}
            {allocation.returnedByEventId ? ' · Devolvida' : ''}
          </ButtonLink>
        </p>
      ))}
      {value.sourceTransactionId && (
        <ButtonLink
          href={`/f/${snapshot.branch!.id}/transacoes/${value.sourceTransactionId}` as never}
        >
          Abrir movimento de origem
        </ButtonLink>
      )}
      <h3 className="type-section-title">Histórico da evidência da taxa</h3>
      {value.feeEvidenceHistory.map((item) => (
        <article key={item.id}>
          <p>
            {formatBrlWire(item.confirmedFee)} · {item.reason} · {item.basis} · {item.evidence}
          </p>
          <p>
            Data do evento {item.occurredOn.slice(0, 10)} · Lançado em {item.postedOn.slice(0, 10)}{' '}
            · <AuditInstant value={item.createdAt} />
          </p>
        </article>
      ))}
      {latest?.cardBatchId && (
        <section className="flex flex-col gap-stack-md">
          <h3 className="type-section-title">Conferir tarifa do lote</h3>
          <MoneyExpression
            label="Taxa explicitamente confirmada (incluindo zero)"
            value={fee}
            onChange={setFee}
            disabled={blocked}
          />
          <label>
            <input
              type="checkbox"
              checked={observed}
              onChange={(event) => setObserved(event.target.checked)}
              disabled={blocked}
            />
            Registrar nova observação do líquido
          </label>
          {observed && (
            <MoneyExpression
              label="Novo valor líquido observado"
              value={net}
              onChange={setNet}
              disabled={blocked}
            />
          )}
          <TextField
            label="Base da evidência"
            value={basis}
            onChange={setBasis}
            disabled={blocked}
          />
          <TextField label="Evidência" value={evidence} onChange={setEvidence} disabled={blocked} />
          <TextField
            label="Motivo da revisão"
            value={reason}
            onChange={setReason}
            disabled={blocked}
          />
          <PostingDates
            occurred={occurred}
            posted={posted}
            onOccurred={setOccurred}
            onPosted={setPosted}
            disabled={blocked}
          />
          <Button
            disabled={
              blocked ||
              enteredAmount(fee) === null ||
              !basis.trim() ||
              !evidence.trim() ||
              !reason.trim() ||
              (observed && enteredAmount(net) === null)
            }
            onClick={async () => {
              const confirmedFee = enteredAmount(fee);
              if (confirmedFee === null || !latest.cardBatchId) return;
              if (
                await operation.run({
                  batchId: latest.cardBatchId,
                  receiptVersion: latest.version,
                  expectedFeeEvidenceVersion: latest.feeEvidenceVersion,
                  confirmedFee,
                  observedNetAmount: observed ? enteredAmount(net) : undefined,
                  basis,
                  evidence,
                  reason,
                  occurredOn: occurred,
                  postedOn: posted,
                })
              )
                await queries.invalidateQueries();
            }}
          >
            Confirmar evidência da taxa
          </Button>
          <p>
            Esta revisão mantém o mesmo comprovante e invalida propostas anteriores de conciliação.
            A confirmação pelo extrato pertence à etapa de relatórios.
          </p>
        </section>
      )}
    </div>
  );
}
