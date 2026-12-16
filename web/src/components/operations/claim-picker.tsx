'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getTransactionTransactionId,
  getReceivableTransactionId,
  type RequestCardSettlementItemJson,
  type RequestChequeOperationItemJson,
} from '@loto/api';
import { formatBrlWire } from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { TextField, emptyAmount, enteredAmount } from './command-fields';
import { MoneyExpression } from './money-expression';

export interface SelectedClaim {
  item: RequestCardSettlementItemJson;
  label: string;
  cheque: boolean;
}
export function ClaimPicker({
  selected,
  onSelect,
  cheque = false,
  disabled = false,
}: {
  selected: readonly SelectedClaim[];
  onSelect: (value: SelectedClaim) => void;
  cheque?: boolean;
  disabled?: boolean;
}) {
  const client = useScopedApiClient();
  const [candidate, setCandidate] = useState('');
  const [id, setId] = useState('');
  const [amount, setAmount] = useState(emptyAmount);
  const read = useQuery({
    queryKey: ['settlement-claim', id],
    enabled: !!id,
    queryFn: async ({ signal }) => {
      const [transaction, receivable] = await Promise.all([
        getTransactionTransactionId(id, { client, signal }),
        getReceivableTransactionId(id, undefined, { client, signal }),
      ]);
      return { transaction: transaction.data, receivable: receivable.data };
    },
  });
  const value = read.data;
  const gross = cheque ? (value?.receivable.outstandingValue ?? null) : enteredAmount(amount);
  const eligible =
    value &&
    value.transaction.status === 'Active' &&
    value.receivable.isCheque === cheque &&
    value.receivable.outstandingValue > 0 &&
    (cheque ||
      ['CreditCard', 'DebitCard', 'Pix', 'MarketPlace'].includes(
        value.receivable.settlementInstrument,
      ));
  return (
    <section className="flex flex-col gap-stack-sm">
      <TextField
        label="Identificador da transação a selecionar"
        value={candidate}
        onChange={setCandidate}
        disabled={disabled}
      />
      <Button
        variant="secondary"
        disabled={disabled || !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(candidate)}
        onClick={() => {
          setId(candidate);
          void read.refetch();
        }}
      >
        Consultar transação
      </Button>
      {read.isError && (
        <Notice
          kind="danger"
          title="Não foi possível verificar esta transação."
          messages={'errorMessages' in read.error ? (read.error.errorMessages as string[]) : []}
        />
      )}
      {value && !read.isFetching && !read.isError && (
        <>
          <p>
            {value.transaction.date.slice(0, 10)} · Vencimento{' '}
            {value.receivable.dueDate.slice(0, 10)} · Em aberto{' '}
            {formatBrlWire(value.receivable.outstandingValue)}
          </p>
          {!cheque && (
            <MoneyExpression
              label="Valor bruto a liquidar desta transação"
              value={amount}
              onChange={setAmount}
              disabled={disabled}
            />
          )}
          <Button
            variant="secondary"
            disabled={
              disabled ||
              !eligible ||
              gross === null ||
              gross <= 0 ||
              selected.some((row) => row.item.transactionId === id)
            }
            onClick={() => {
              if (gross === null) return;
              onSelect({
                item: {
                  transactionId: id,
                  transactionVersion: value.transaction.version,
                  expectedVersion: value.receivable.version,
                  grossAmount: gross,
                },
                label: `${value.transaction.date.slice(0, 10)} · ${value.transaction.description ?? 'Transação'} · ${formatBrlWire(gross)}`,
                cheque,
              });
            }}
          >
            {cheque ? 'Selecionar cheque inteiro' : 'Selecionar valor para o lote'}
          </Button>
        </>
      )}
    </section>
  );
}
export function chequeItems(selected: readonly SelectedClaim[]): RequestChequeOperationItemJson[] {
  return selected.map((row) => ({
    transactionId: row.item.transactionId,
    expectedVersion: row.item.expectedVersion,
  }));
}
