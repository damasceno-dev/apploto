'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  getTransactionTypeIdReclassificationCandidates,
  postTransactionTypeIdReclassify,
  type ResponseTransactionTypeJson,
} from '@loto/api';
import {
  useGetSetting,
  useGetTransactionTypeIdReclassificationCandidates,
} from '@loto/api/queries';
import {
  financialClassLabels,
  monthlyFinancialRoleLabels,
  settlementInstrumentLabels,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import {
  DateInput,
  day,
  lockDateText,
  ReadFailure,
  ScrollTable,
  signedMoney,
  Td,
  Th,
  validDate,
} from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { FormField, FormGrid, formMeasure } from '@/components/ui/form-field';
import { Textarea } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/cn';
import { ListLoading, useAdminCommand } from './admin-kit';
import { countLabel } from './contracts';

const maxRows = 500;

/** The three report classifications, each named: they are independent of one another. */
export function Classification({
  type,
}: {
  readonly type: Pick<
    ResponseTransactionTypeJson,
    'financialClass' | 'settlementInstrument' | 'monthlyFinancialRole'
  >;
}) {
  const row = (label: string, value: ReactNode) => (
    <span>
      <span className="type-helper text-text-secondary">{label}:</span> {value}
    </span>
  );
  return (
    <span className="flex flex-col gap-stack-xs">
      {row('Classe financeira', financialClassLabels[type.financialClass])}
      {row(
        'Recebível',
        type.settlementInstrument === 'None' ? (
          settlementInstrumentLabels.None
        ) : (
          <StatusBadge domain="settlement-instrument" value={type.settlementInstrument} />
        ),
      )}
      {row(
        'Relatório mensal',
        type.monthlyFinancialRole === 'None' ? (
          monthlyFinancialRoleLabels.None
        ) : (
          <StatusBadge domain="monthly-financial-role" value={type.monthlyFinancialRole} />
        ),
      )}
    </span>
  );
}

/**
 * The one audited way a posted row's classification changes: an open window, the exact rows the
 * server lists for it, and a reason. The type's current classification is the only target.
 */
export function Reclassification({
  type,
  today,
  onClose,
}: {
  readonly type: ResponseTransactionTypeJson;
  readonly today: string;
  readonly onClose: () => void;
}) {
  const client = useScopedApiClient();
  const command = useAdminCommand();
  const toast = useToast();
  const title = useRef<HTMLHeadingElement>(null);
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [window, setWindow] = useState<{ DateFrom: string; DateTo: string } | null>(null);
  const [reason, setReason] = useState('');
  const setting = useGetSetting({ request: { client } });
  const candidates = useGetTransactionTypeIdReclassificationCandidates(
    type.id,
    window ?? { DateFrom: from, DateTo: to },
    {
      query: { enabled: window !== null, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false },
      request: { client },
    },
  );
  useEffect(() => title.current?.focus(), []);
  const rows = window ? (candidates.data?.data.rows ?? []) : [];
  // The search skips locked dates without saying so, and the write refuses a window that has them.
  const lockDate = candidates.data?.data.lockDate?.slice(0, 10) ?? '';
  const locked = window !== null && window.DateFrom <= lockDate;
  const changed = window !== null && (window.DateFrom !== from || window.DateTo !== to);
  const problem =
    !validDate(from) || !validDate(to)
      ? 'Informe as duas datas.'
      : to < from
        ? 'A data final não pode ser anterior à inicial.'
        : undefined;
  const apply = () => {
    if (!window) return;
    const sent = rows.map((row) => row.transactionId);
    void command.run(
      (options) =>
        postTransactionTypeIdReclassify(
          type.id,
          {
            dateFrom: window.DateFrom,
            dateTo: window.DateTo,
            reason,
            rows: rows.map((row) => ({ transactionId: row.transactionId, version: row.version })),
          },
          options,
        ),
      {
        // Applied rows match the type again, so the server no longer lists any of them.
        verify: async (options) => {
          const left = (
            await getTransactionTypeIdReclassificationCandidates(type.id, window, options)
          ).data.rows;
          return !left.some((row) => sent.includes(row.transactionId));
        },
        done: () => {
          toast.showSuccess(
            countLabel(sent.length, 'transação reclassificada.', 'transações reclassificadas.'),
          );
          onClose();
        },
      },
    );
  };
  return (
    <section aria-labelledby="reclassificacao-heading" className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={`Reclassificar período aberto · ${type.name}`}
        actions={
          <Button variant="secondary" disabled={command.inFlight} onClick={onClose}>
            Voltar para os tipos
          </Button>
        }
      />
      <div className="flex flex-col gap-stack-sm">
        <h2
          ref={title}
          id="reclassificacao-heading"
          tabIndex={-1}
          className="type-section-title outline-none"
        >
          Reclassificar período aberto: {type.name}
        </h2>
        <p className="type-body text-text-secondary">
          Aplica a classificação atual do tipo às transações já lançadas no período. Valores, datas,
          saldos e fechamentos não mudam. Meses bloqueados não podem ser reclassificados.
        </p>
        {setting.data ? (
          <p className="type-helper text-text-secondary">
            {lockDateText(setting.data.data.lockDate)}
          </p>
        ) : null}
        <div className="type-body">
          <p className="type-label text-text-secondary">Classificação atual do tipo</p>
          <Classification type={type} />
        </div>
      </div>
      <div className={cn(formMeasure, 'flex flex-col gap-stack-md')}>
        <FormGrid>
          <DateInput label="De" value={from} onChange={setFrom} today={today} />
          <DateInput label="Até" value={to} onChange={setTo} today={today} />
        </FormGrid>
        <div>
          <Button
            variant={window && !changed ? 'secondary' : 'primary'}
            disabled={Boolean(problem) || command.blocked}
            disabledReason={problem}
            loading={candidates.isFetching && window !== null}
            loadingLabel="Buscando…"
            onClick={() => {
              command.dismiss();
              if (window && !changed) void candidates.refetch();
              else setWindow({ DateFrom: from, DateTo: to });
            }}
          >
            Buscar transações
          </Button>
        </div>
      </div>
      {locked && !candidates.isError ? (
        <Notice kind="warning" title={`O período inclui datas bloqueadas até ${day(lockDate)}.`}>
          Os lançamentos dessas datas não aparecem nesta busca e não podem ser reclassificados.
          Busque de novo a partir de uma data posterior.
        </Notice>
      ) : null}
      {window === null ? null : candidates.isError ? (
        <ReadFailure
          title="Não foi possível ler as transações do período."
          error={candidates.error}
          retry={() => void candidates.refetch()}
        />
      ) : !candidates.data ? (
        <ListLoading label="Buscando transações" />
      ) : rows.length === 0 ? (
        <EmptyState
          kind="all-clear"
          statement={`Nenhuma transação a reclassificar de ${day(window.DateFrom)} a ${day(window.DateTo)}.`}
          explanation={
            locked
              ? 'A busca considerou só as datas abertas do período.'
              : 'Todas já têm a classificação atual do tipo, ou já têm eventos de liquidação que não permitem a mudança.'
          }
        />
      ) : (
        <div className="flex flex-col gap-stack-md">
          <h3 className="type-section-title">
            {countLabel(rows.length, 'transação será alterada', 'transações serão alteradas')} ·{' '}
            {day(window.DateFrom)} a {day(window.DateTo)}
          </h3>
          <ScrollTable caption="Transações a reclassificar">
            <thead>
              <tr>
                <Th>Data</Th>
                <Th end>Valor</Th>
                <Th>Classificação gravada</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.transactionId}>
                  <Td>{day(row.date)}</Td>
                  <Td end>
                    {signedMoney(row.direction === 'Out' ? -Math.abs(row.value) : row.value)}
                  </Td>
                  <Td>
                    {row.classification ? (
                      <Classification type={row.classification} />
                    ) : (
                      'Sem classificação gravada'
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </ScrollTable>
          {rows.length > maxRows ? (
            <Notice kind="warning" title={`O período tem mais de ${maxRows} transações.`}>
              Escolha um período menor e repita a busca.
            </Notice>
          ) : (
            <div className={cn(formMeasure, 'flex flex-col gap-stack-md')}>
              <FormField
                label="Motivo"
                required
                helper="Fica registrado com seu nome em cada transação."
              >
                <Textarea
                  value={reason}
                  maxLength={500}
                  onChange={(event) => setReason(event.target.value)}
                />
              </FormField>
              <div>
                <Button
                  variant="primary"
                  disabled={command.blocked || changed || reason.trim() === ''}
                  disabledReason={
                    changed
                      ? 'As datas mudaram. Busque as transações de novo.'
                      : reason.trim() === ''
                        ? 'Informe o motivo.'
                        : undefined
                  }
                  loading={command.inFlight}
                  loadingLabel="Reclassificando…"
                  onClick={apply}
                >
                  Reclassificar {countLabel(rows.length, 'transação', 'transações')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {/* Outside the list: an applied change empties it, and the result must stay checkable. */}
      <div className={formMeasure}>{command.feedback}</div>
    </section>
  );
}
