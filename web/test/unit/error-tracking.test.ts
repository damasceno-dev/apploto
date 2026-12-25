import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, expect, test, vi } from 'vitest';
import { errorStore } from '@/config/error-tracking';
import { onRequestError } from '@/instrumentation';
import config from '../../next.config';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function csp() {
  const routes = await config('production').headers!();
  return routes[0]!.headers.find((header) => header.key === 'Content-Security-Policy')!.value;
}

test('empty DSN has no listeners, outbound calls or receiver in CSP', async () => {
  vi.stubEnv('WEB_SENTRY_DSN', '');
  vi.stubEnv('NEXT_PUBLIC_LOTO_ERROR_STORE', '');
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  await import('@/instrumentation-client');
  await onRequestError();
  expect(send).not.toHaveBeenCalled();
  expect(await csp()).toContain("connect-src 'self' https://accounts.google.com/gsi/;");
  expect(() => errorStore('https://key:secret@receiver.invalid/1')).toThrow();
  expect(() => errorStore('http://key@receiver.invalid/1')).toThrow();
});

test('loopback receiver gets only fixed categories and generated metadata', async () => {
  const captured: string[] = [];
  const receiver = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    captured.push(JSON.stringify({ url: req.url, headers: req.headers, body }));
    res.writeHead(200).end();
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    const address = receiver.address();
    if (!address || typeof address === 'string') throw new Error('Missing receiver');
    const origin = `http://127.0.0.1:${address.port}`;
    const dsn = `http://public@127.0.0.1:${address.port}/1`;
    vi.stubEnv('WEB_SENTRY_DSN', dsn);
    vi.stubEnv('NEXT_PUBLIC_LOTO_ERROR_STORE', errorStore(dsn));
    expect(await csp()).toContain(`connect-src 'self' https://accounts.google.com/gsi/ ${origin};`);
    const browser = new EventTarget();
    vi.stubGlobal('window', browser);
    await import('@/instrumentation-client');
    const secret =
      '52998224725 password=sentinel /reset#token=demo /invitation?code=private cookie=typed';
    for (const type of ['error', 'error', 'unhandledrejection', 'unhandledrejection']) {
      browser.dispatchEvent(Object.assign(new Event(type), { message: secret, reason: secret }));
    }
    await Reflect.apply(onRequestError, undefined, [new Error(secret), { path: secret }]);
    await vi.waitFor(() => expect(captured).toHaveLength(3));
    const categories = captured.map((record) => {
      const { url, headers, body } = JSON.parse(record);
      expect(url).toBe('/api/1/store/?sentry_version=7&sentry_key=public');
      expect(headers.cookie).toBeUndefined();
      expect(headers.referer).toBeUndefined();
      expect(record).not.toMatch(/52998224725|sentinel|reset|token=|invitation|private|typed/);
      const event = JSON.parse(body);
      expect(event).toEqual({
        event_id: expect.stringMatching(/^[a-f0-9]{32}$/),
        timestamp: expect.any(String),
        level: 'error',
        platform: 'javascript',
        release: 'local',
        environment: 'Production',
        exception: { values: [{ type: expect.any(String), value: 'Erro inesperado' }] },
      });
      return event.exception.values[0].type;
    });
    expect(categories.sort()).toEqual(['BrowserError', 'ServerError', 'UnhandledRejection']);
  } finally {
    receiver.close();
    receiver.closeAllConnections();
  }
});
