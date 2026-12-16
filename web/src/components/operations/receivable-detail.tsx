'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  postChequeCustody,
  postChequeDeposit,
  postChequeTransactionIdReturn,
  postChequeTransactionIdRepresent,
  postChequeTransactionIdConvertToFiado,
  type RequestChequeReturnJson,
  type RequestChequeConvertToFiadoJson,
  type ResponseChequeOperationJson,
} from '@loto/api';
import { useGetReceivableTransactionId, useGetClient } from '@loto/api/queries';
import {
  formatBrlWire,
  chequeLifecycleStateLabels,
  settlementEventKindLabels,
  receivableSettlementStatusLabels,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Notice } from '@/components/ui/notice';
import { Button } from '@/components/ui/button';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { SummaryStrip, SummaryStripItem } from '@/components/ui/summary-strip';
import { OperationLink as ButtonLink } from './operational-navigation';
import { useOperationalAccounts } from './use-operational-accounts';
import { ChoiceField, PostingDates, TextField } from './command-fields';
import { useFinancialCommand } from './operation-feedback';

type ChequeCommand =
  | {
      kind: 'custody' | 'deposit';
      transactionId: string;
      version: number;
      destination: string;
      occurredOn: string;
      postedOn: string;
    }
  | { kind: 'return'; transactionId: string; body: RequestChequeReturnJson }
  | {
      kind: 'represent';
      transactionId: string;
      version: number;
      occurredOn: string;
      postedOn: string;
    }
  | { kind: 'convert'; transactionId: string; body: RequestChequeConvertToFiadoJson };

function ReceivableContent({
  transactionId,
  today,
  enabled = true,
}: {
  transactionId: string;
  today: string;
  enabled?: boolean;
}) {
  const client = useScopedApiClient();
  const { snapshot, writesPaused } = useSession();
  const queries = useQueryClient();
  const receivable = useGetReceivableTransactionId(transactionId, undefined, {
    query: { enabled },
    request: { client },
  });
  const accounts = useOperationalAccounts();
  const clients = useGetClient({ query: { enabled }, request: { client } });
  const [destination, setDestination] = useState('');
  const [clientId, setClientId] = useState('');
  const [tab, setTab] = useState('');
  const [occurred, setOccurred] = useState(today);
  const [posted, setPosted] = useState(today);
  const [nextDeposit, setNextDeposit] = useState(today);
  const [reason, setReason] = useState('');
  const command = useFinancialCommand<ChequeCommand, ResponseChequeOperationJson>(
    `cheque:${transactionId}`,
    async (request, key, options) => {
      const headers = { 'Idempotency-Key': key };
      switch (request.kind) {
        case 'custody':
          return (
            await postChequeCustody(
              {
                safeAccountId: request.destination,
                occurredOn: request.occurredOn,
                postedOn: request.postedOn,
                items: [{ transactionId: request.transactionId, expectedVersion: request.version }],
              },
              headers,
              options,
            )
          ).data;
        case 'deposit':
          return (
            await postChequeDeposit(
              {
                bankAccountId: request.destination,
                occurredOn: request.occurredOn,
                postedOn: request.postedOn,
                items: [{ transactionId: request.transactionId, expectedVersion: request.version }],
              },
              headers,
              options,
            )
          ).data;
        case 'return':
          return (
            await postChequeTransactionIdReturn(
              request.transactionId,
              request.body,
              headers,
              options,
            )
          ).data;
        case 'represent':
          return (
            await postChequeTransactionIdRepresent(
              request.transactionId,
              {
                expectedVersion: request.version,
                occurredOn: request.occurredOn,
                postedOn: request.postedOn,
              },
              headers,
              options,
            )
          ).data;
        case 'convert':
          return (
            await postChequeTransactionIdConvertToFiado(
              request.transactionId,
              request.body,
              headers,
              options,
            )
          ).data;
      }
    },
  );
  async function run(request: ChequeCommand) {
    if (await command.run(request)) await queries.invalidateQueries();
  }
  if (!enabled) return null;
  if (receivable.isError && !receivable.data)
    return (
      <Notice
        kind="warning"
        title="Não foi possível verificar os recebíveis desta transação."
        messages={receivable.error.errorMessages}
        actions={
          <Button variant="secondary" onClick={() => void receivable.refetch()}>
            Verificar recebível
          </Button>
        }
      />
    );
  if (!receivable.data)
    return (
      <LoadingRegion
        loading
        label="Carregando recebível…"
        skeleton={<Skeleton className="h-size-control-height w-full" />}
      />
    );
  const value = receivable.data.data;
  const blocked =
    writesPaused ||
    command.blocked ||
    receivable.isError ||
    receivable.isFetching ||
    accounts.isError ||
    accounts.isPending;
  const outgoing =
    value.chequeState === 'Received' ||
    value.chequeState === 'InSafe' ||
    value.chequeState === 'AwaitingRedeposit';
  const base = `/f/${snapshot.branch!.id}`;
  return (
    <section className="flex flex-col gap-stack-md border-t border-border-subtle pt-4">
      <h2 className="type-section-title">
        Recebível · {receivableSettlementStatusLabels[value.status]}
      </h2>
      <SummaryStrip label="Totais do recebível">
        <SummaryStripItem label="Valor original" value={formatBrlWire(value.value)} />
        <SummaryStripItem label="Em aberto" value={formatBrlWire(value.outstandingValue)} />
        <SummaryStripItem label="Liquidado" value={formatBrlWire(value.settledValue)} />
      </SummaryStrip>
      {value.isCheque && (
        <p>
          {chequeLifecycleStateLabels[value.chequeState]} · {value.depositAttempts} apresentações
        </p>
      )}
      {receivable.isError && (
        <Notice
          kind="warning"
          title="Leitura desatualizada. As ações aguardam uma verificação válida."
          messages={receivable.error.errorMessages}
          actions={
            <Button variant="secondary" onClick={() => void receivable.refetch()}>
              Atualizar recebível
            </Button>
          }
        />
      )}
      {command.feedback}
      {command.receipt?.bankReceipt && (
        <ButtonLink
          variant="text"
          href={`${base}/liquidacoes/comprovantes/${command.receipt.bankReceipt.id}` as never}
        >
          Abrir comprovante do depósito
        </ButtonLink>
      )}
      {command.receipt?.returnBankReceipt && (
        <ButtonLink
          variant="text"
          href={`${base}/liquidacoes/comprovantes/${command.receipt.returnBankReceipt.id}` as never}
        >
          Abrir comprovante da devolução
        </ButtonLink>
      )}
      {command.receipt?.convertedTransactionId && (
        <ButtonLink
          variant="text"
          href={`${base}/transacoes/${command.receipt.convertedTransactionId}` as never}
        >
          Abrir conversão em fiado
        </ButtonLink>
      )}
      {value.isCheque && (
        <>
          <PostingDates
            occurred={occurred}
            posted={posted}
            onOccurred={setOccurred}
            onPosted={setPosted}
            disabled={command.blocked}
          />
          <ChoiceField
            label="Destino do cheque"
            value={destination}
            onChange={setDestination}
            options={accounts.options.filter(
              (row) => row.type === 'Safe' || row.type === 'BankAccount',
            )}
            disabled={command.blocked}
          />
          <div className="flex flex-wrap gap-inline-md">
            <Button
              variant="secondary"
              disabled={
                blocked ||
                value.chequeState !== 'Received' ||
                !accounts.options.some((row) => row.value === destination && row.type === 'Safe')
              }
              onClick={() =>
                void run({
                  kind: 'custody',
                  transactionId,
                  version: value.version,
                  destination,
                  occurredOn: occurred,
                  postedOn: posted,
                })
              }
            >
              Levar ao cofre
            </Button>
            <Button
              variant="secondary"
              disabled={
                blocked ||
                !outgoing ||
                !accounts.options.some(
                  (row) => row.value === destination && row.type === 'BankAccount',
                )
              }
              onClick={() =>
                void run({
                  kind: 'deposit',
                  transactionId,
                  version: value.version,
                  destination,
                  occurredOn: occurred,
                  postedOn: posted,
                })
              }
            >
              Depositar cheque inteiro
            </Button>
          </div>
          <ChoiceField
            label="Cliente responsável pela devolução"
            value={clientId || value.clientId || ''}
            onChange={setClientId}
            options={(clients.data?.data.clients ?? []).map((row) => ({
              value: row.id,
              label: row.name,
            }))}
            disabled={command.blocked || clients.isError}
          />
          <TextField
            label="Motivo da devolução"
            value={reason}
            onChange={setReason}
            disabled={command.blocked}
          />
          <TextField
            label="Próxima apresentação prevista (AAAA-MM-DD)"
            value={nextDeposit}
            onChange={setNextDeposit}
            disabled={command.blocked}
          />
          <Button
            variant="secondary"
            disabled={
              blocked ||
              value.chequeState !== 'Deposited' ||
              !value.currentDepositEventId ||
              !(clientId || value.clientId) ||
              !reason.trim()
            }
            onClick={() => {
              if (value.currentDepositEventId)
                void run({
                  kind: 'return',
                  transactionId,
                  body: {
                    depositEventId: value.currentDepositEventId,
                    expectedVersion: value.version,
                    clientId: clientId || value.clientId!,
                    occurredOn: occurred,
                    postedOn: posted,
                    nextExpectedDepositDate: nextDeposit,
                    returnReason: reason,
                  },
                });
            }}
          >
            Cheque devolvido
          </Button>
          <Button
            variant="secondary"
            disabled={blocked || value.chequeState !== 'Returned'}
            onClick={() =>
              void run({
                kind: 'represent',
                transactionId,
                version: value.version,
                occurredOn: occurred,
                postedOn: posted,
              })
            }
          >
            Reapresentar
          </Button>
          <ChoiceField
            label="Conta fiado para conversão"
            value={tab}
            onChange={setTab}
            options={accounts.options.filter((row) => row.type === 'Tab')}
            disabled={command.blocked}
          />
          <Button
            variant="secondary"
            disabled={
              blocked || value.chequeState !== 'Returned' || !tab || !(clientId || value.clientId)
            }
            onClick={() =>
              void run({
                kind: 'convert',
                transactionId,
                body: {
                  expectedVersion: value.version,
                  clientId: clientId || value.clientId!,
                  tabAccountId: tab,
                  occurredOn: occurred,
                  postedOn: posted,
                  description: reason || null,
                },
              })
            }
          >
            Converter em fiado
          </Button>
        </>
      )}
      <h3 className="type-section-title">Histórico do recebível</h3>
      {value.events.map((event) => (
        <article key={event.id}>
          <p>
            {settlementEventKindLabels[event.kind]} · {formatBrlWire(event.amount)} · Data do evento{' '}
            {event.occurredOn.slice(0, 10)} · Lançado em {event.postedOn.slice(0, 10)}
          </p>
          {event.bankReceiptId && (
            <ButtonLink
              variant="text"
              href={`${base}/liquidacoes/comprovantes/${event.bankReceiptId}` as never}
            >
              Ver comprovante
            </ButtonLink>
          )}
          {event.convertedTransactionId && (
            <ButtonLink
              variant="text"
              href={`${base}/transacoes/${event.convertedTransactionId}` as never}
            >
              Ver operação de conversão
            </ButtonLink>
          )}
        </article>
      ))}
    </section>
  );
}

export function ReceivableDetail(props: {
  transactionId: string;
  today: string;
  enabled?: boolean;
}) {
  const { snapshot } = useSession();
  if (props.enabled === false) return null;
  if (snapshot.branch?.role !== 'Manager' && snapshot.branch?.role !== 'Admin')
    return (
      <Notice kind="info" title="A custódia e liquidação de recebíveis são feitas pela gerência." />
    );
  return <ReceivableContent {...props} />;
}
