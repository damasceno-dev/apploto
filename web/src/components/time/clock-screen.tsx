'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getBranchCurrent, putTimeentry, type ResponseSelfContextJson } from '@loto/api';
import { useGetTimeentry, useGetTimeentryTimeEntryId } from '@loto/api/queries';
import {
  addDays,
  formatDate,
  formatDuration,
  formatSignedDuration,
  formatWallDateTime,
  formatWallTime,
} from '@loto/core';
import { useBranchClock } from '@/client/clock/use-branch-clock';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSession } from '@/client/session/session-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import { ScreenHeader } from '@/components/shell/screen-header';
import { DomainText, FeedbackBadge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorSummary, Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { SummaryStrip, SummaryStripItem } from '@/components/ui/summary-strip';
import { ReadFailure, Section, useBase } from '@/components/reports/report-kit';
import { useTimeCommand } from './time-command';
import { datePart, memberTapPayload, wallMilliseconds } from './time-contracts';

function balanceTone(value: number): 'positive' | 'negative' | 'zero' {
  if (value > 0) return 'positive';
  if (value < 0) return 'negative';
  return 'zero';
}

/**
 * Display-only running duration that updates once per minute.
 * Deliberately renders without aria-live / role="status" so screen readers never announce ticks.
 */
function RunningDuration({
  clockIn,
  branchLocalDateTime,
}: {
  readonly clockIn: string;
  readonly branchLocalDateTime: string;
}) {
  const [ticks, setTicks] = useState(0);
  useEffect(() => {
    const reset = requestAnimationFrame(() => setTicks(0));
    const timer = setInterval(() => setTicks((count) => count + 1), 60_000);
    return () => {
      cancelAnimationFrame(reset);
      clearInterval(timer);
    };
  }, [clockIn, branchLocalDateTime]);

  const startMs = wallMilliseconds(clockIn);
  const baseNowMs = wallMilliseconds(branchLocalDateTime);
  if (startMs === null || baseNowMs === null) return null;
  const elapsedHours = Math.max(0, baseNowMs - startMs + ticks * 60_000) / 3_600_000;
  return (
    <p className="type-body text-text-secondary" data-testid="clock-running-duration">
      Tempo decorrido: {formatDuration(elapsedHours)}
    </p>
  );
}

/** Member-only Ponto screen (`/turno/ponto`). Managers/Admins never see the Member tap. */
export function ClockScreen({
  today: fallbackToday,
  self,
}: {
  readonly today: string;
  readonly self: ResponseSelfContextJson | null;
}) {
  const { snapshot } = useSession();
  const role = snapshot.branch?.role;
  if (role !== 'Member') {
    return (
      <Notice
        kind="neutral"
        title="O registro de ponto por toque está disponível apenas para membros."
      >
        Gestores e administradores registram e corrigem horas em Gestão de ponto.
      </Notice>
    );
  }
  return <MemberClockContent fallbackToday={fallbackToday} self={self} />;
}

function MemberClockContent({
  fallbackToday,
  self,
}: {
  readonly fallbackToday: string;
  readonly self: ResponseSelfContextJson | null;
}) {
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const base = useBase();
  const clock = useBranchClock();
  const command = useTimeCommand();

  const liveClock = clock.state.status === 'ready' ? clock.state.clock : null;
  const today = datePart(liveClock?.branchLocalDate ?? fallbackToday)!;
  const yesterday = addDays(today, -1);
  const branchLocalDateTime = liveClock?.branchLocalDateTime ?? `${today}T00:00:00`;
  const operatorId = self?.operatorId ?? null;
  const operatorName = self?.operatorName ?? null;
  const allowed = Boolean(operatorId);

  const list = useGetTimeentry(
    { Mine: true, DateFrom: yesterday, DateTo: today, Page: 1, PageSize: 10 },
    { query: { enabled: allowed, staleTime: 0 }, request: { client } },
  );

  const todayItem = list.data?.data.items.find((item) => datePart(item.date) === today) ?? null;
  const yesterdayOpen =
    list.data?.data.items.find((item) => datePart(item.date) === yesterday && item.isInProgress) ??
    null;

  const detail = useGetTimeentryTimeEntryId(todayItem?.id ?? '', {
    query: { enabled: allowed && Boolean(todayItem?.id), staleTime: 0 },
    request: { client },
  });

  // When the branch day changes while the page is open, refresh today's & yesterday's records.
  const previousDay = useRef(today);
  useEffect(() => {
    if (previousDay.current === today) return;
    previousDay.current = today;
    if (allowed) {
      void list.refetch();
      if (todayItem?.id) void detail.refetch();
    }
  }, [today, allowed, list, detail, todayItem?.id]);

  const entry = detail.data?.data ?? null;
  const activeSegments = entry ? entry.segments.filter((segment) => segment.active) : [];
  const openSegment = activeSegments.find((segment) => !segment.clockOut) ?? null;

  const loadingToday = allowed && (list.isPending || (Boolean(todayItem) && detail.isPending));
  const blocked =
    command.blocked ||
    !operatorId ||
    list.isPending ||
    list.isError ||
    (Boolean(todayItem) && (detail.isPending || detail.isError));

  async function tap(targetDate: typeof today, action: 'Open' | 'Close', isTodayTap = false) {
    if (!operatorId || blocked) return;
    let effectiveDate = targetDate;
    const result = await command.run(
      async (options) => {
        if (isTodayTap && action === 'Open') {
          const currentBranch = await getBranchCurrent(options);
          const freshToday = datePart(currentBranch.data.branchLocalDate);
          if (freshToday && freshToday !== targetDate) {
            effectiveDate = freshToday;
            void clock.refresh();
          }
        }
        return putTimeentry(
          memberTapPayload(operatorId, effectiveDate, action),
          undefined,
          options,
        );
      },
      () =>
        action === 'Open'
          ? `Entrada registrada em ${formatDate(effectiveDate)}.`
          : `Saída registrada em ${formatDate(effectiveDate)}.`,
    );
    if (result) {
      await queries.invalidateQueries({ queryKey: ['/timeentry'] });
      await list.refetch();
      if (todayItem?.id) {
        await detail.refetch();
      }
    }
  }

  async function rereadAfterUncertain() {
    await command.reconcile(async () => {
      const listResult = await list.refetch();
      if (listResult.isError) return false;
      const refreshedToday = listResult.data?.data.items.find(
        (item) => datePart(item.date) === today,
      );
      if (refreshedToday?.id) {
        const detailResult = await detail.refetch();
        if (detailResult.isError) return false;
      }
      return true;
    });
  }

  const scope = `${formatDate(today)} · ${operatorName ?? 'Operador sem vínculo'}`;

  return (
    <div className="flex flex-col gap-stack-lg">
      <ScreenHeader context={scope} />

      {!operatorId ? (
        <EmptyState
          kind="setup"
          statement="Seu login ainda não está vinculado a um operador."
          explanation="Peça à administração da filial para vincular seu usuário a um operador antes de registrar o ponto."
        />
      ) : (
        <>
          {command.uncertain ? (
            <Notice
              kind="warning"
              title="Resultado não confirmado"
              actions={
                <Button
                  variant="secondary"
                  loading={command.reconciling}
                  onClick={() => void rereadAfterUncertain()}
                >
                  Reler registros
                </Button>
              }
            >
              <p>
                Não recebemos a confirmação do servidor. O toque não será reenviado automaticamente.
                Releia os registros para conferir o estado atual antes de continuar.
              </p>
              {command.rereadError ? (
                <ErrorSummary
                  title="Não foi possível reler os registros."
                  items={command.rereadError.map((message) => ({ message }))}
                />
              ) : null}
            </Notice>
          ) : null}

          {!command.uncertain && command.confirmedMessage ? (
            <Notice kind="success" title={command.confirmedMessage} />
          ) : null}

          {!command.uncertain && command.failureMessages.length > 0 ? (
            <ErrorSummary
              key={command.failureCount}
              title="Não foi possível registrar o ponto."
              items={command.failureMessages.map((message) => ({ message }))}
            />
          ) : !command.uncertain && command.failure ? (
            <ErrorSummary
              key={command.failureCount}
              title="Não foi possível registrar o ponto. Verifique a conexão e tente novamente."
              items={[]}
            />
          ) : null}

          {list.isError && !list.data ? (
            <ReadFailure
              title="Não foi possível carregar seu ponto de hoje."
              error={list.error}
              retry={() => void list.refetch()}
            />
          ) : detail.isError && todayItem && !detail.data ? (
            <ReadFailure
              title="Não foi possível carregar os segmentos de hoje."
              error={detail.error}
              retry={() => void detail.refetch()}
            />
          ) : loadingToday ? (
            <LoadingRegion
              loading
              label="Carregando ponto de hoje…"
              skeleton={
                <div className="flex flex-col gap-stack-md">
                  <Skeleton className="h-size-touch-target-comfortable w-full" />
                  <Skeleton className="h-size-control-height w-full" />
                </div>
              }
            />
          ) : (
            <>
              {yesterdayOpen ? (
                <Card
                  accent="warning"
                  title="Seu turno de ontem ainda está aberto."
                  region
                  actions={
                    <>
                      <Button
                        variant="primary"
                        data-testid="clock-close-yesterday"
                        disabled={blocked}
                        loading={command.inFlight}
                        onClick={() => void tap(yesterday, 'Close')}
                      >
                        {command.inFlight ? 'Registrando…' : 'Encerrar o turno de ontem'}
                      </Button>
                      {!openSegment ? (
                        <Button
                          variant="secondary"
                          data-testid="clock-open-today"
                          disabled={blocked}
                          onClick={() => void tap(today, 'Open', true)}
                        >
                          Começar o dia de hoje
                        </Button>
                      ) : null}
                    </>
                  }
                >
                  <p className="type-body text-text-secondary">
                    Há uma entrada aberta em {formatDate(yesterday)}. Escolha se deseja encerrar o
                    turno de ontem ou iniciar o dia de hoje separadamente.
                  </p>
                </Card>
              ) : null}

              <Section id="estado-hoje" title="Estado de hoje">
                <div className="flex flex-col gap-stack-md">
                  <div className="flex flex-wrap items-center gap-inline-md">
                    <p
                      className="type-next-action text-text-primary"
                      data-testid="clock-today-status"
                    >
                      {openSegment
                        ? `Em andamento desde ${formatWallTime(openSegment.clockIn.slice(11, 16))}`
                        : activeSegments.length > 0 || (todayItem && todayItem.status !== 'Present')
                          ? 'Dia encerrado'
                          : 'Fora do ponto'}
                    </p>
                    {todayItem ? (
                      <StatusBadge domain="time-entry-status" value={todayItem.status} />
                    ) : null}
                    {openSegment ? <FeedbackBadge kind="info">Em andamento</FeedbackBadge> : null}
                  </div>

                  {openSegment ? (
                    <RunningDuration
                      clockIn={openSegment.clockIn}
                      branchLocalDateTime={branchLocalDateTime}
                    />
                  ) : null}

                  <div>
                    <Button
                      variant="primary"
                      data-testid="clock-tap-button"
                      className="min-h-size-touch-target-comfortable w-full medium:w-auto"
                      disabled={blocked}
                      loading={command.inFlight}
                      onClick={() => void tap(today, openSegment ? 'Close' : 'Open', true)}
                    >
                      {command.inFlight ? 'Registrando…' : openSegment ? 'Saída' : 'Entrada'}
                    </Button>
                  </div>
                </div>
              </Section>

              <Section id="registros-hoje" title="Registros de hoje">
                <SummaryStrip label="Totais de hoje">
                  <SummaryStripItem
                    label="Horas hoje"
                    value={formatDuration(entry?.totalHours ?? todayItem?.totalHours ?? 0)}
                    data-testid="clock-total-hours"
                  />
                  <SummaryStripItem
                    label="Saldo do dia"
                    value={
                      <DomainText
                        domain="hour-balance"
                        value={balanceTone(entry?.balanceHours ?? todayItem?.balanceHours ?? 0)}
                      >
                        {formatSignedDuration(entry?.balanceHours ?? todayItem?.balanceHours ?? 0)}
                      </DomainText>
                    }
                    data-testid="clock-balance-hours"
                  />
                </SummaryStrip>

                {activeSegments.length === 0 ? (
                  <p className="type-body text-text-secondary">Nenhum segmento registrado hoje.</p>
                ) : (
                  <ul
                    className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle"
                    data-testid="clock-segments-list"
                  >
                    {activeSegments.map((segment, index) => (
                      <li
                        key={segment.id}
                        className="flex flex-wrap items-center justify-between gap-inline-md py-stack-sm"
                      >
                        <span className="type-body-strong text-text-primary">
                          Segmento {index + 1}
                        </span>
                        <span className="type-body text-text-primary">
                          {formatWallDateTime(segment.clockIn)} →{' '}
                          {segment.clockOut ? formatWallDateTime(segment.clockOut) : 'Em andamento'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                <div>
                  <OperationLink
                    id="clock-my-hours-link"
                    variant="text"
                    href={`${base}/turno/banco-de-horas` as never}
                  >
                    Meu banco de horas
                  </OperationLink>
                </div>
              </Section>
            </>
          )}
        </>
      )}
    </div>
  );
}
