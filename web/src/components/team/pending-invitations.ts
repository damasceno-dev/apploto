import { getInvitation, type ApiRequestOptions, type ResponseInvitationJson } from '@loto/api';
import { useQuery } from '@tanstack/react-query';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';

const pageSize = 100;

/** Every pending invitation of the branch, whatever their number (a read only). */
export async function readPendingInvitations(
  options: ApiRequestOptions,
): Promise<readonly ResponseInvitationJson[]> {
  const found = new Map<string, ResponseInvitationJson>();
  for (let page = 1; ; page++) {
    const read = (
      await getInvitation({ Status: 'Pending', Page: page, PageSize: pageSize }, options)
    ).data;
    for (const row of read.items) found.set(row.id, row);
    if (read.items.length === 0 || page * pageSize >= read.totalCount) return [...found.values()];
  }
}

export function usePendingInvitations(enabled = true) {
  const client = useScopedApiClient();
  return useQuery({
    queryKey: ['pending-invitations-all'],
    enabled,
    queryFn: ({ signal }) => readPendingInvitations({ client, signal }),
  });
}

const normalize = (email: string) => email.trim().toLowerCase();
export const sameEmail = (a: string, b: string) => normalize(a) === normalize(b);

/**
 * Whether `rows` show the invitation just sent: a pending one that did not exist before the send
 * (`known`), for this e-mail, role and operator. One that was already there proves nothing.
 */
export const showsNewInvitation = (
  rows: readonly ResponseInvitationJson[],
  known: ReadonlySet<string>,
  sent: {
    readonly email: string;
    readonly role: ResponseInvitationJson['role'];
    readonly operatorId: string | null;
  },
) =>
  rows.some(
    (row) =>
      !known.has(row.id) &&
      sameEmail(row.email, sent.email) &&
      row.role === sent.role &&
      (row.operatorId ?? null) === sent.operatorId,
  );
