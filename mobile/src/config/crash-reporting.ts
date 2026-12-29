// Crash reporting (mobile M12.5). Off unless `EXPO_PUBLIC_SENTRY_DSN` is set at build time: with no
// key nothing is installed and nothing is sent. When on, an uncaught JavaScript error is sent once
// to the Sentry envelope endpoint of that DSN, carrying only trusted values: the error's built-in
// class, the bundle file, line and column of each engine frame, and the build's identity. Nothing
// taken from the error's data leaves: not the message (it can echo what was typed, a CPF, an
// e-mail, a link or a token), not `error.name`, not function names, not other file names. No
// breadcrumbs, requests, headers, user or device identifiers are collected. Native crashes are not
// covered.
import { releaseIdentity, type ReleaseIdentity } from './release';

export interface Dsn {
  readonly key: string;
  readonly envelope: string;
  readonly raw: string;
}

/** A Sentry DSN `https://<key>@<host>/<project>`; anything else turns reporting off. */
export function parseDsn(value: unknown): Dsn | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const project = url.pathname.replace(/^\/+|\/+$/g, '');
  if (
    url.protocol !== 'https:' ||
    !/^[a-f0-9]{16,64}$/i.test(url.username) ||
    !/^\d+$/.test(project)
  )
    return null;
  return {
    key: url.username,
    envelope: `https://${url.host}/api/${project}/envelope/`,
    raw: `https://${url.username}@${url.host}/${project}`,
  };
}

/** Built-in error classes, most specific first: the reported type is a class, never `error.name`. */
const errorClasses: readonly (readonly [string, new (...args: never[]) => Error])[] = [
  ['TypeError', TypeError],
  ['RangeError', RangeError],
  ['ReferenceError', ReferenceError],
  ['SyntaxError', SyntaxError],
  ['URIError', URIError],
  ['EvalError', EvalError],
];

/** The error's built-in class name. `error.name` is assignable data, so it is never read. */
export function errorType(error: unknown): string {
  if (!(error instanceof Error)) return 'Error';
  return errorClasses.find(([, type]) => error instanceof type)?.[0] ?? 'Error';
}

/** Bundle files a frame may name; any other file name is reported as `?`. */
const BUNDLE_FILE = /^(?:index\.(?:android|ios)\.bundle|main\.jsbundle|InternalBytecode\.js)$/;

interface Frame {
  readonly filename: string;
  readonly lineno?: number;
  readonly colno?: number;
}

/**
 * The engine's frames after the error's own header. The header (`String(error)`) holds the
 * message, which may span lines and may contain text shaped like a frame: a stack that does not
 * start with that exact header has no frame read from it. Only a known bundle file name and the
 * line and column numbers leave; function names do not (a function can be named from data).
 */
export function framesOf(error: unknown): Frame[] {
  if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
  let header: string;
  try {
    header = String(error);
  } catch {
    return [];
  }
  if (!error.stack.startsWith(header)) return [];
  const frames: Frame[] = [];
  for (const line of error.stack.slice(header.length).split('\n').slice(0, 51)) {
    const match = /^\s*at\s+(?:.*?\s+\()?(?:address at\s+)?(.*?)(?::(\d+))?(?::(\d+))?\)?\s*$/.exec(
      line,
    );
    if (!match) continue;
    const file = (match[1] ?? '').replace(/^.*[/\\]/, '').replace(/\?.*$/, '');
    frames.push({
      filename: BUNDLE_FILE.test(file) ? file : '?',
      ...(match[2] ? { lineno: Number(match[2]) } : {}),
      ...(match[3] ? { colno: Number(match[3]) } : {}),
    });
  }
  return frames.reverse();
}

const hex = (bytes: number) =>
  Array.from({ length: bytes }, () =>
    Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0'),
  ).join('');

/** The envelope body for one uncaught error: type, frames and build identity only. */
export function crashEnvelope(
  error: unknown,
  dsn: Dsn,
  identity: ReleaseIdentity,
  platform: string,
  fatal: boolean,
  now = new Date(),
): string {
  const type = errorType(error);
  const eventId = hex(16);
  const event = {
    event_id: eventId,
    timestamp: now.toISOString(),
    platform: 'javascript',
    level: fatal ? 'fatal' : 'error',
    release: `lotero@${identity.version}${identity.build ? `+${identity.build}` : ''}`,
    environment: identity.environment,
    tags: { os: platform },
    exception: {
      values: [
        {
          type,
          value: 'Mensagem omitida no aparelho.',
          stacktrace: { frames: framesOf(error) },
          mechanism: { type: 'onerror', handled: false },
        },
      ],
    },
  };
  return [
    JSON.stringify({ event_id: eventId, sent_at: now.toISOString(), dsn: dsn.raw }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n');
}

interface GlobalErrorUtils {
  getGlobalHandler(): (error: unknown, fatal?: boolean) => void;
  setGlobalHandler(handler: (error: unknown, fatal?: boolean) => void): void;
}

let installed = false;

/**
 * Installs the uncaught-error reporter once, when a DSN is configured. Returns whether it is on.
 * The previous handler always runs (the red box in development, the native crash in release).
 */
export function installCrashReporting(
  dsnValue: unknown = process.env.EXPO_PUBLIC_SENTRY_DSN,
  platform = 'unknown',
  send: typeof fetch = fetch,
  utils: GlobalErrorUtils | undefined = (globalThis as { ErrorUtils?: GlobalErrorUtils })
    .ErrorUtils,
): boolean {
  const dsn = parseDsn(dsnValue);
  if (!dsn || !utils || installed) return false;
  installed = true;
  const previous = utils.getGlobalHandler();
  const identity = releaseIdentity();
  let sent = 0;
  utils.setGlobalHandler((error, fatal) => {
    if (sent < 5) {
      sent++;
      try {
        void send(dsn.envelope, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-sentry-envelope',
            'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=lotero-mobile/1`,
          },
          body: crashEnvelope(error, dsn, identity, platform, !!fatal),
        }).catch(() => undefined);
      } catch {
        // Reporting never changes what the crash does.
      }
    }
    previous(error, fatal);
  });
  return true;
}

/** Test-only reset of the one-time installation. */
export function resetCrashReportingForTests() {
  installed = false;
}
