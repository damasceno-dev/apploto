'use client';

import { useState } from 'react';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import {
  getSetting,
  postSettingLockMonth,
  toIfMatch,
  type ResponseMonthlyReconciliationBlockerJson,
} from '@loto/api';
import { useGetReportMonthlyReconciliationYearMonth, useGetSetting } from '@loto/api/queries';
import { dailyCloseStatusLabels, monthlyReconciliationBlockerTypeLabels } from '@loto/core';
import { ScreenHeader } from '@/components/shell/screen-header';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/notice';
import { FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import { useSingleDispatch } from '@/components/operations/operation-feedback';
import {
  closeHref,
  day,
  Figure,
  Figures,
  Loading,
  ManagementOnly,
  monthEnd,
  monthLabel,
  ReadFailure,
  ScrollTable,
  Section,
  SourceLink,
  Td,
  Th,
  UpdatingNote,
  useBase,
  signedMoneyOf,
  lockDateText,
} from './report-kit';

export function MonthClose({
  year,
  month,
  today,
}: {
  readonly year: number;
  readonly month: number;
  readonly today: string;
}) {
  return (
    <ManagementOnly>
      <MonthCloseContent key={`${year}-${month}`} year={year} month={month} today={today} />
    </ManagementOnly>
  );
}

function shift(year: number, month: number, delta: number) {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}
const two = (value: number) => String(value).padStart(2, '0');

export function blockerSentence(
  blocker: ResponseMonthlyReconciliationBlockerJson,
  year: number,
  month: number,
) {
  const date = `${two(blocker.day)}/${two(month)}/${year}`;
  switch (blocker.type) {
    case 'UnapprovedClose':
      return `${monthlyReconciliationBlockerTypeLabels.UnapprovedClose}: ${blocker.accountName ?? 'conta'} em ${date}${blocker.closeStatus ? ` (${dailyCloseStatusLabels[blocker.closeStatus]})` : ''}.`;
    case 'DraftTransactions':
      return `${monthlyReconciliationBlockerTypeLabels.DraftTransactions}: ${blocker.draftTransactionCount ?? 0} em ${date}${blocker.accountName ? ` · ${blocker.accountName}` : ''}.`;
    case 'MissingExpectedClose':
      return `${monthlyReconciliationBlockerTypeLabels.MissingExpectedClose}: ${blocker.accountName ?? 'terminal'} em ${date}.`;
    default:
      return `Bloqueio em ${date}.`;
  }
}

function MonthCloseContent({
  year,
  month,
  today,
}: {
  readonly year: number;
  readonly month: number;
  readonly today: string;
}) {
  const client = useScopedApiClient();
  const base = useBase();
  const queries = useQueryClient();
  const { writesPaused } = useSession();
  const report = useGetReportMonthlyReconciliationYearMonth(year, month, {
    query: { placeholderData: keepPreviousData },
    request: { client },
  });
  const setting = useGetSetting({ request: { client } });
  const [confirming, setConfirming] = useState(false);
  /** The Setting version and readiness the manager reviewed; the dialog is valid only while both stay current. */
  const [reviewed, setReviewed] = useState<{ version: number } | null>(null);
  const [staleReview, setStaleReview] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [earlier, setEarlier] = useState<{ year: number; month: number } | null>(null);
  const [locked, setLocked] = useState<string | null>(null);
  const [reconciled, setReconciled] = useState<string | null>(null);
  const lock = useSingleDispatch();
  const data = report.data?.data;
  const previous = shift(year, month, -1);
  const next = shift(year, month, 1);
  const href = (target: { year: number; month: number }) =>
    `${base}/relatorios/fechamento-mensal/${target.year}/${target.month}`;
  const lastDay = monthEnd(year, month);
  const lockDate = setting.data?.data.lockDate?.slice(0, 10);
  const firstUnlocked =
    lockDate && lockDate > '0001-01-01'
      ? shift(Number(lockDate.slice(0, 4)), Number(lockDate.slice(5, 7)), 1)
      : null;
  async function prepare() {
    // Fresh authority, readiness and Setting version immediately before the explicit confirmation.
    setPreparing(true);
    try {
      setStaleReview(false);
      const [fresh, settings] = await Promise.all([report.refetch(), setting.refetch()]);
      // A failed refresh keeps cached data in the query; only two successful reads may open it.
      if (
        fresh.isSuccess &&
        !fresh.isError &&
        settings.isSuccess &&
        !settings.isError &&
        fresh.data.data.lockReady &&
        !fresh.data.data.isMonthLocked
      ) {
        setReviewed({ version: settings.data.data.version });
        setConfirming(true);
      }
    } finally {
      setPreparing(false);
    }
  }
  async function send() {
    if (!reviewed || !reviewStillValid) return;
    const result = await lock.run((options) =>
      postSettingLockMonth({ year, month }, { 'If-Match': toIfMatch(reviewed.version) }, options),
    );
    if (result) {
      setLocked(result.data.lockDate.slice(0, 10));
      setConfirming(false);
      setReviewed(null);
      await queries.invalidateQueries();
      return;
    }
    const message = lock.failure && 'messages' in lock.failure ? lock.failure.messages : [];
    void message;
  }
  const failureMessages =
    lock.failure && 'messages' in lock.failure ? lock.failure.messages : ([] as readonly string[]);
  const named = failureMessages
    .map((message) => /\b(\d{2})\/(\d{4})\b/.exec(message))
    .find((match) => match !== null);
  if (named && !earlier) {
    const target = { month: Number(named[1]), year: Number(named[2]) };
    if (target.month >= 1 && target.month <= 12 && (target.year !== year || target.month !== month))
      setEarlier(target);
  }
  async function verifyUnknown() {
    // A lost response is reconciled from the authoritative setting: the command is never resent.
    await lock.reconcile(async () => {
      const fresh = (await getSetting({ client })).data;
      await queries.invalidateQueries();
      if (fresh.lockDate.slice(0, 10) >= lastDay) setLocked(fresh.lockDate.slice(0, 10));
      setReconciled(
        fresh.lockDate.slice(0, 10) >= lastDay
          ? 'O bloqueio foi confirmado pela leitura atual das configurações.'
          : 'O mês continua desbloqueado. Confira a prontidão antes de tentar novamente.',
      );
      return true;
    });
  }
  // The reviewed context stays valid only while both reads are successful and unchanged.
  const reviewStillValid =
    !!reviewed &&
    !report.isError &&
    !setting.isError &&
    !!data?.lockReady &&
    !data.isMonthLocked &&
    setting.data?.data.version === reviewed.version;
  const dialogOpen = confirming && (reviewStillValid || lock.inFlight);
  if (confirming && !dialogOpen) {
    setConfirming(false);
    setReviewed(null);
    setStaleReview(true);
  }
  const state = data
    ? data.isMonthLocked
      ? 'Bloqueado'
      : !data.isMonthElapsed
        ? 'Em andamento'
        : 'Encerrado, não bloqueado'
    : null;
  const lockable = !!data && data.isMonthElapsed && !data.isMonthLocked;
  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader
        context={
          data ? (
            <span data-testid="lock-context">{lockDateText(data.lockDate)}</span>
          ) : (
            `${two(month)}/${year}`
          )
        }
        status={
          data ? (
            <FeedbackBadge kind={data.isMonthLocked ? 'success' : 'neutral'}>{state}</FeedbackBadge>
          ) : null
        }
        actions={
          <nav
            aria-label="Navegação entre meses"
            className="flex flex-wrap items-center gap-inline-md"
          >
            <SourceLink href={href(previous)}>Mês anterior</SourceLink>
            <strong data-testid="month-label">{`${two(month)}/${year}`}</strong>
            {next.year * 100 + next.month <=
            Number(today.slice(0, 4)) * 100 + Number(today.slice(5, 7)) ? (
              <SourceLink href={href(next)}>Próximo mês</SourceLink>
            ) : null}
            {firstUnlocked && (firstUnlocked.year !== year || firstUnlocked.month !== month) ? (
              <SourceLink href={href(firstUnlocked)}>
                Primeiro mês desbloqueado ({two(firstUnlocked.month)}/{firstUnlocked.year})
              </SourceLink>
            ) : null}
          </nav>
        }
      />
      {earlier ? (
        <Notice
          kind="warning"
          title={`Resolva primeiro ${two(earlier.month)}/${earlier.year}`}
          messages={failureMessages}
          actions={
            <SourceLink
              href={href(earlier)}
            >{`Ir para ${two(earlier.month)}/${earlier.year}`}</SourceLink>
          }
        />
      ) : null}
      {locked ? (
        <Notice kind="success" title="Mês bloqueado">
          Nova data de bloqueio: {day(locked)}. Transações, fechamentos e registros de ponto até
          essa data não podem mais ser alterados.
        </Notice>
      ) : null}
      {reconciled ? <Notice kind="info" title={reconciled} /> : null}
      {staleReview ? (
        <Notice
          kind="warning"
          title="A prontidão ou as configurações mudaram ou não puderam ser lidas. O mês não foi bloqueado; confira novamente."
        />
      ) : null}
      {report.isError && !data ? (
        <ReadFailure
          title="Não foi possível carregar o fechamento mensal."
          error={report.error}
          retry={() => void report.refetch()}
        />
      ) : !data ? (
        <Loading label="Carregando fechamento mensal…" />
      ) : (
        <>
          <UpdatingNote read={report} />
          <Section id="readiness" title="Prontidão">
            <div
              className="rounded-panel border border-border-default bg-surface-default p-4 flex flex-col gap-stack-sm"
              data-testid="readiness"
            >
              {data.isMonthLocked ? (
                <p>Este mês está bloqueado e somente leitura.</p>
              ) : !data.isMonthElapsed ? (
                <p>O mês atual não pode ser bloqueado.</p>
              ) : data.lockReady ? (
                <p className="text-feedback-success-fg">Pronto para bloquear</p>
              ) : (
                <p className="text-feedback-warning-fg">{data.blockers.length} bloqueios</p>
              )}
              <p className="type-helper text-text-secondary">
                A verificação final é feita no bloqueio.
              </p>
              {lockable ? (
                <Button
                  variant="primary"
                  disabled={
                    !data.lockReady || lock.blocked || writesPaused || preparing || !setting.data
                  }
                  loading={preparing}
                  onClick={() => void prepare()}
                >
                  Bloquear mês
                </Button>
              ) : null}
              {setting.isError ? (
                <ReadFailure
                  title="Não foi possível ler as configurações da filial."
                  error={setting.error}
                  retry={() => void setting.refetch()}
                />
              ) : null}
              {lock.feedback}
              {lock.uncertain ? (
                <Button variant="secondary" onClick={() => void verifyUnknown()}>
                  Verificar bloqueio
                </Button>
              ) : null}
              {lock.failure?.kind === 'conflict' ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    void report.refetch();
                    void setting.refetch();
                  }}
                >
                  Recarregar e conferir
                </Button>
              ) : null}
            </div>
          </Section>
          <Section id="blockers" title="Bloqueios">
            {data.blockers.length === 0 ? (
              <p>Nenhum bloqueio neste mês.</p>
            ) : (
              <ul className="flex flex-col gap-stack-sm">
                {data.blockers.map((blocker, index) => {
                  const date = `${year}-${two(month)}-${two(blocker.day)}`;
                  const target =
                    blocker.type === 'UnapprovedClose' &&
                    blocker.dailyCloseId &&
                    blocker.closeStatus
                      ? {
                          href: closeHref(base, blocker.dailyCloseId, blocker.closeStatus),
                          label:
                            blocker.closeStatus === 'Submitted'
                              ? 'Conferir fechamento'
                              : blocker.closeStatus === 'Rejected'
                                ? 'Corrigir e reenviar'
                                : 'Abrir fechamento',
                        }
                      : blocker.type === 'DraftTransactions'
                        ? {
                            href: `${base}/transacoes?status=Draft&de=${date}&ate=${date}${blocker.accountId ? `&conta=${blocker.accountId}` : ''}`,
                            label: 'Ver rascunhos',
                          }
                        : blocker.type === 'MissingExpectedClose' && blocker.accountId
                          ? {
                              href: `${base}/transacoes?status=Active&de=${date}&ate=${date}&conta=${blocker.accountId}`,
                              label: 'Ver lançamentos sem sessão',
                            }
                          : null;
                  return (
                    <li
                      key={index}
                      className="flex flex-wrap items-center gap-inline-md"
                      data-blocker={blocker.type}
                    >
                      <span>{blockerSentence(blocker, year, month)}</span>
                      {blocker.type === 'MissingExpectedClose' ? (
                        <span className="type-helper text-text-secondary">
                          Lançamentos ativos deste caixa sem sessão em {day(date)}. Nenhum comando
                          cria um fechamento para eles, e declarar uma sessão passada não os
                          incorpora: corrija ou cancele cada lançamento.
                        </span>
                      ) : null}
                      {target ? (
                        <SourceLink
                          id={`blocker-${blocker.type}-${date}-${blocker.accountId ?? blocker.dailyCloseId ?? index}`}
                          href={target.href}
                          label={`${target.label}: ${blockerSentence(blocker, year, month)}`}
                        >
                          {target.label}
                        </SourceLink>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
          <Section id="days" title="Dias do mês">
            <Figures label="Resumo do mês">
              <Figure
                label="Dias com movimento"
                value={String(
                  data.days.filter(
                    (d) =>
                      d.closes.length ||
                      d.activeTransactionCount ||
                      d.draftTransactionCount ||
                      d.cancelledTransactionCount,
                  ).length,
                )}
                caption="Contagem de exibição"
              />
            </Figures>
            <ScrollTable caption={`Dias de ${monthLabel(year, month)}`}>
              <thead>
                <tr>
                  <Th>Dia</Th>
                  <Th>Fechamentos</Th>
                  <Th end>Ativas</Th>
                  <Th end>Rascunhos</Th>
                  <Th end>Canceladas</Th>
                  <Th end>Diferença líquida</Th>
                </tr>
              </thead>
              <tbody>
                {data.days
                  .filter(
                    (row) =>
                      row.closes.length ||
                      row.activeTransactionCount ||
                      row.draftTransactionCount ||
                      row.cancelledTransactionCount,
                  )
                  .map((row) => (
                    <tr key={row.date} id={`day-${row.date.slice(0, 10)}`}>
                      <Td>{day(row.date)}</Td>
                      <Td>
                        <ul className="flex flex-col gap-stack-xs">
                          {row.closes.map((close) => (
                            <li
                              key={close.dailyCloseId}
                              className="flex flex-wrap items-center gap-inline-sm"
                            >
                              <span>{close.accountName}</span>
                              <StatusBadge domain="daily-close-status" value={close.status} />
                              <span>
                                {close.status === 'Draft'
                                  ? 'Sem diferença oficial'
                                  : signedMoneyOf(close, 'varianceValue')}
                              </span>
                              <SourceLink
                                id={`day-close-${close.dailyCloseId}`}
                                href={closeHref(base, close.dailyCloseId, close.status)}
                                label={`Ver fechamento de ${close.accountName}, ${day(row.date)}, ${dailyCloseStatusLabels[close.status]}`}
                              >
                                Ver
                              </SourceLink>
                            </li>
                          ))}
                        </ul>
                      </Td>
                      <Td end>{row.activeTransactionCount}</Td>
                      <Td end>{row.draftTransactionCount}</Td>
                      <Td end>{row.cancelledTransactionCount}</Td>
                      <Td end>{signedMoneyOf(row, 'netVariance')}</Td>
                    </tr>
                  ))}
              </tbody>
            </ScrollTable>
          </Section>
          <ConfirmDialog
            open={dialogOpen}
            onDismiss={() => {
              setConfirming(false);
              setReviewed(null);
            }}
            onConfirm={() => void send()}
            busy={lock.inFlight}
            title={`Bloquear ${monthLabel(year, month)}?`}
            consequence={`Depois do bloqueio, transações, fechamentos e registros de ponto até ${day(lastDay)} não podem mais ser alterados.`}
            confirmLabel="Bloquear mês"
            error={failureMessages.length ? failureMessages.join(' ') : undefined}
          />
        </>
      )}
    </div>
  );
}
