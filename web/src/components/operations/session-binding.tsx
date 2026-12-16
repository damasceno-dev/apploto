'use client';
import { useState } from 'react';
import type { RequestSessionOpeningAcknowledgmentJson } from '@loto/api';
import { useGetSession } from '@loto/api/queries';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { Notice } from '@/components/ui/notice';
import { Button } from '@/components/ui/button';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { OpeningAcknowledgment } from './operator-day';

/** Today's active turno is resolved by the API. A request SessionId is reserved for historical management writes. */
export function useSessionBinding(accountId: string | null, date: string, disabled: boolean) {
  const client = useScopedApiClient();
  const sessions = useGetSession(
    { AccountId: accountId ?? '', CustodyState: 'Active', PageSize: 100 },
    { query: { enabled: !!accountId }, request: { client } },
  );
  const [opening, setOpening] = useState<{
    accountId: string;
    candidate: RequestSessionOpeningAcknowledgmentJson;
  } | null>(null);
  const active =
    !sessions.isError && !sessions.isFetching
      ? sessions.data?.data.items.find((row) => row.date.slice(0, 10) === date)
      : undefined;
  const acknowledgment = opening?.accountId === accountId ? opening.candidate : undefined;
  return {
    activeSessionId: active?.id,
    openingAcknowledgment: active ? undefined : acknowledgment,
    ready:
      !accountId ||
      (!sessions.isFetching &&
        !sessions.isError &&
        !!sessions.data &&
        (!!active || !!acknowledgment)),
    form: !accountId ? null : sessions.isError ? (
      <Notice
        kind="warning"
        title="Não foi possível verificar o turno."
        messages={sessions.error.errorMessages}
        actions={
          <Button variant="secondary" onClick={() => void sessions.refetch()}>
            Verificar turno
          </Button>
        }
      />
    ) : !sessions.data || sessions.isFetching ? (
      <LoadingRegion
        loading
        label="Verificando turno…"
        skeleton={<Skeleton className="h-size-control-height w-full" />}
      />
    ) : !active ? (
      <OpeningAcknowledgment
        key={accountId}
        accountId={accountId}
        disabled={disabled}
        prepare={(candidate) => setOpening({ accountId, candidate })}
      />
    ) : (
      <p>Esta operação pertence ao turno ativo deste caixa.</p>
    ),
  };
}
