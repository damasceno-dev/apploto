// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loginWithPassword, logout } from '@/client/session/session-client';
import { forgetUnanswered } from '@/client/session/unanswered';
import { anonymousSnapshot, commandHeader, unansweredHeader } from '@/lib/bff-protocol';

const fetchMock = vi.fn<typeof fetch>();
const sentHeaders = (call: number) => new Headers(fetchMock.mock.calls[call]?.[1]?.headers);
const login = () => loginWithPassword('a@example.invalid', 'x', null);
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('identity commands without an answer', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    sessionStorage.clear();
    forgetUnanswered();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('names dropped, unreadable and 5xx commands until one is answered', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('dropped'));
    await expect(login()).rejects.toThrow('dropped');
    fetchMock.mockResolvedValueOnce(answer({}));
    await expect(login()).rejects.toThrow('Invalid session response.');
    fetchMock.mockResolvedValueOnce(answer({}, 502));
    expect(await login()).toMatchObject({ ok: false, status: 502 });
    const ids = [0, 1, 2].map((call) => sentHeaders(call).get(commandHeader));
    expect(new Set(ids).size).toBe(3);

    // A refusal is an answer: it neither joins the list nor clears it.
    fetchMock.mockResolvedValueOnce(answer({ errorMessages: ['não'] }, 401));
    await login();
    expect(sentHeaders(3).get(unansweredHeader)).toBe(ids.join(','));
    fetchMock.mockResolvedValueOnce(answer({ ...anonymousSnapshot, serverConfirmed: true }));
    await logout(null);
    expect(sentHeaders(4).get(unansweredHeader)).toBe(ids.join(','));
    fetchMock.mockResolvedValueOnce(answer(anonymousSnapshot));
    await login();
    expect(sentHeaders(5).get(unansweredHeader)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('keeps only ids, and works without storage', async () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    fetchMock.mockRejectedValueOnce(new TypeError('dropped'));
    await expect(login()).rejects.toThrow();
    blocked.mockRestore();
    fetchMock.mockRejectedValueOnce(new TypeError('dropped'));
    await expect(login()).rejects.toThrow();
    expect(sentHeaders(1).get(unansweredHeader)).toBe(sentHeaders(0).get(commandHeader));
    expect(JSON.parse(sessionStorage.getItem('loto-unanswered-commands') ?? '')).toEqual([
      sentHeaders(0).get(commandHeader),
      sentHeaders(1).get(commandHeader),
    ]);
  });
});
