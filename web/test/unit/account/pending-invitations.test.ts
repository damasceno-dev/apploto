// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readPendingInvitations, showsNewInvitation } from '@/components/team/pending-invitations';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@loto/api', () => ({ getInvitation: read }));
vi.mock('@/client/query/scoped-query-provider', () => ({ useScopedApiClient: () => ({}) }));

const row = (id: string, change: object = {}) =>
  ({ id, email: 'ana@example.invalid', role: 'Member', operatorId: 'op', ...change }) as never;
beforeEach(() => {
  read.mockReset();
});

describe('pending invitations', () => {
  it('reads every page, and only the pending ones', async () => {
    const all = Array.from({ length: 201 }, (_, index) => row(String(index)));
    read.mockImplementation(async ({ Page, PageSize }: { Page: number; PageSize: number }) => ({
      data: { items: all.slice((Page - 1) * PageSize, Page * PageSize), totalCount: all.length },
    }));
    expect(await readPendingInvitations({} as never)).toHaveLength(201);
    expect(read.mock.calls.map(([params]) => params)).toEqual(
      [1, 2, 3].map((Page) => ({ Status: 'Pending', Page, PageSize: 100 })),
    );
  });

  it('recognizes only a new invitation for the same e-mail, role and operator', () => {
    const sent = { email: ' Ana@Example.invalid', role: 'Member', operatorId: 'op' } as const;
    const shows = (rows: never[], known: string[] = []) =>
      showsNewInvitation(rows, new Set(known), sent);
    expect(shows([row('new')])).toBe(true);
    expect(shows([row('old')], ['old'])).toBe(false);
    expect(shows([row('new', { operatorId: null })])).toBe(false);
    expect(shows([row('new', { operatorId: 'other' })])).toBe(false);
    expect(shows([row('new', { role: 'Manager' })])).toBe(false);
    expect(shows([row('new', { email: 'bia@example.invalid' })])).toBe(false);
  });
});
