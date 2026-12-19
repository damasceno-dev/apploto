import { describe, expect, it } from 'vitest';
import {
  compareCommandScope,
  createSessionRegistry,
  serializeDevice,
  unreceivedAnswerMs,
} from '@/server/session/registry';

const now = 10_000_000;

describe('compareCommandScope', () => {
  it('runs when the tab, its cookies and the last commit agree, or on cookies a fresh process has not seen', () => {
    expect(
      compareCommandScope({ current: 'X', touched: now - 1, declared: 'X', cookie: 'X', now }),
    ).toEqual({ kind: 'run' });
    expect(
      compareCommandScope({ current: undefined, touched: 0, declared: null, cookie: null, now }),
    ).toEqual({ kind: 'run' });
  });

  it('supersedes a tab whose view is older than its cookies (another tab signed in)', () => {
    expect(
      compareCommandScope({ current: 'X', touched: now - 1, declared: null, cookie: 'X', now }),
    ).toEqual({ kind: 'superseded' });
    expect(
      compareCommandScope({
        current: 'X',
        touched: now - unreceivedAnswerMs * 10,
        declared: null,
        cookie: 'X',
        now,
      }),
    ).toEqual({ kind: 'superseded' });
  });

  it('keeps fencing while a committed answer may still be on its way', () => {
    expect(
      compareCommandScope({
        current: 'X',
        touched: now - unreceivedAnswerMs + 1,
        declared: null,
        cookie: null,
        now,
      }),
    ).toEqual({ kind: 'superseded' });
  });

  it('follows the cookies at once when the tab names the very command whose answer it lost', () => {
    const lost = { current: 'X', touched: now - 1, declared: null, cookie: null, now };
    expect(compareCommandScope({ ...lost, committedBy: 'k1', unanswered: ['k0', 'k1'] })).toEqual({
      kind: 'unreceived',
      unreceived: 'X',
    });
    // Another command's loss, no report, or a commit that named no command: the fence stands.
    for (const other of [
      { committedBy: 'k2', unanswered: ['k1'] },
      { committedBy: 'k1', unanswered: [] },
      { committedBy: null, unanswered: ['k1'] },
    ])
      expect(compareCommandScope({ ...lost, ...other })).toEqual({ kind: 'superseded' });
    // The cookies did arrive: a stale tab stays superseded whatever it reports.
    expect(
      compareCommandScope({ ...lost, cookie: 'X', committedBy: 'k1', unanswered: ['k1'] }),
    ).toEqual({ kind: 'superseded' });
  });

  it('keeps the id of the command that left the scope, not of one that left none', async () => {
    const registry = createSessionRegistry(() => now);
    const seen: (string | null)[] = [];
    const run = (scope: string | null | undefined, id: string | null) =>
      serializeDevice(
        registry,
        'device',
        async (_current, _touched, committedBy) => {
          seen.push(committedBy);
          return { value: null, scope };
        },
        id,
      );
    await run('X', 'k1');
    await run(undefined, 'k2');
    await run('Y', null);
    await run(undefined, 'k3');
    expect(seen).toEqual([null, 'k1', 'k1', null]);
  });

  it('after that, follows the cookies and names the unreceived scope to end', () => {
    expect(
      compareCommandScope({
        current: 'X',
        touched: now - unreceivedAnswerMs,
        declared: null,
        cookie: null,
        now,
      }),
    ).toEqual({ kind: 'unreceived', unreceived: 'X' });
    expect(
      compareCommandScope({
        current: null,
        touched: now - unreceivedAnswerMs,
        declared: 'X',
        cookie: 'X',
        now,
      }),
    ).toEqual({ kind: 'unreceived', unreceived: null });
  });
});
