/** Only a public Sentry key and numeric project id are accepted. HTTP is for loopback tests. */
export function errorStore(dsn: string | undefined): string {
  if (!dsn?.trim()) return '';
  if (!URL.canParse(dsn)) throw new Error('WEB_SENTRY_DSN inválido.');
  const url = new URL(dsn);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    !/^[a-zA-Z0-9_-]+$/.test(url.username) ||
    url.password ||
    !/^\/[0-9]+$/.test(url.pathname) ||
    url.search ||
    url.hash
  ) {
    throw new Error('WEB_SENTRY_DSN inválido.');
  }
  return `${url.origin}/api${url.pathname}/store/?sentry_version=7&sentry_key=${url.username}`;
}

// One report per category per minute in this tab or server process.
const nextAllowed = new Map<string, number>();

// Do not inspect exceptions, events, requests, DOM, locations or arbitrary rejection values.
// Even error names, filenames and stack frames can contain user input or capabilities.
export async function reportFailure(
  store: string,
  kind: 'BrowserError' | 'UnhandledRejection' | 'ServerError',
) {
  const now = Date.now();
  if (!store || now < (nextAllowed.get(kind) ?? 0)) return;
  nextAllowed.set(kind, now + 60_000);
  try {
    await fetch(store, {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      keepalive: true,
      signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        event_id: crypto.randomUUID().replaceAll('-', ''),
        timestamp: new Date().toISOString(),
        platform: 'javascript',
        release: process.env.NEXT_PUBLIC_LOTO_RELEASE || 'local',
        environment: process.env.NEXT_PUBLIC_LOTO_ENVIRONMENT || 'Production',
        level: 'error',
        exception: { values: [{ type: kind, value: 'Erro inesperado' }] },
      }),
    });
  } catch {
    // Telemetry must never generate another unhandled failure.
  }
}
