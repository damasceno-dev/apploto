'use client';

import { useGetAccount, useGetOperatorSelfContext } from '@loto/api/queries';
import { useSession } from '@/client/session/session-provider';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';

/** The account directory is management-only. Member choices come from their scoped self context. */
export function useOperationalAccounts() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const manager = snapshot.branch?.role === 'Manager' || snapshot.branch?.role === 'Admin';
  const directory = useGetAccount({ query: { enabled: manager }, request: { client } });
  const self = useGetOperatorSelfContext({ query: { enabled: !manager }, request: { client } });
  const query = manager ? directory : self;
  return {
    options: manager
      ? (directory.data?.data.accounts.map((x) => ({
          value: x.id,
          label: x.name,
          type: x.type,
          cashboxId: x.type === 'Terminal' ? x.id : (x.terminalAccountId ?? null),
        })) ?? [])
      : (self.data?.data.availableAccounts.map((x) => ({
          value: x.accountId,
          label: x.accountName,
          type: x.accountType,
          cashboxId:
            x.accountType === 'Terminal'
              ? x.accountId
              : (self.data?.data.availableAccounts.find(
                  (terminal) => terminal.pairedTabAccountId === x.accountId,
                )?.accountId ?? null),
        })) ?? []),
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch,
  };
}
