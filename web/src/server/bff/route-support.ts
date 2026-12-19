import 'server-only';
import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { serverEnv } from '@/config/server-env';
import {
  branchHeader,
  commandHeader,
  parseScope,
  scopeHeader,
  unansweredHeader,
} from '@/lib/bff-protocol';
import { isBranchId } from '@/lib/branch-route';
import { createAuthBackend, type AuthBackend } from '../session/backend';
import {
  deviceCookieName,
  readSessionCookies,
  type CookieWrite,
  type SessionCookies,
} from '../session/cookies';
import {
  compareCommandScope,
  endScope,
  serializeDevice,
  sessionRegistry,
} from '../session/registry';
import {
  fenceWrites,
  scopeAfter,
  type SessionCommandResult,
  type SessionContext,
} from '../session/service';
import { allowedOriginFor, checkBffRequest } from './policy';
import { applyCookieWrites, bffErrorResponse, jsonResponse } from './responses';

let backend: AuthBackend | undefined;

/** Device cookies minted for a request, written with its response whatever the fence decides. */
const mintedDevices = new WeakMap<SessionContext, CookieWrite>();

/**
 * A fresh context per request: shared registry and stateless backend, a unique owner, and this
 * browser's device id (minted, and set on the response, when the browser has none yet).
 */
export function requestContext(cookies: SessionCookies): SessionContext {
  backend ??= createAuthBackend({ baseUrl: serverEnv.apiBaseUrl });
  const device = cookies.device ?? randomUUID();
  const context: SessionContext = {
    registry: sessionRegistry(),
    backend,
    owner: {},
    device,
    fixtures: serverEnv.e2eFixtures,
  };
  if (cookies.device === null)
    mintedDevices.set(context, { name: deviceCookieName, value: device });
  return context;
}

/** The device-cookie write this request owes the browser, if any. */
export function deviceWrites(context: SessionContext): CookieWrite[] {
  const write = mintedDevices.get(context);
  return write ? [write] : [];
}

export interface BffRequest {
  readonly context: SessionContext;
  readonly cookies: SessionCookies;
  readonly allowedOrigin: string;
  /** The scope the browser acted on (`x-loto-scope`; null when it held none). */
  readonly declaredScope: string | null;
  /** The branch the tab works in (`x-loto-branch`; null outside a branch route). */
  readonly declaredBranch: string | null;
  /** This command's id, and the tab's earlier commands that got no answer (ids; well formed only). */
  readonly command: string | null;
  readonly unanswered: readonly string[];
}

const commandId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const commandIds = (value: string | null) =>
  (value ?? '')
    .slice(0, 400)
    .split(',')
    .filter((id) => commandId.test(id));

/** Applies the shared request policy; returns the refusal response, or the request's inputs. */
export function admit(request: NextRequest, stateChanging: boolean): BffRequest | Response {
  const allowedOrigin = allowedOriginFor(request, serverEnv.webOrigin);
  const refusal = checkBffRequest(request, allowedOrigin, stateChanging);
  if (refusal !== null) return bffErrorResponse(refusal);
  if (stateChanging && !isJson(request) && request.method !== 'DELETE') {
    return bffErrorResponse('unsupported-media-type');
  }
  const declaredBranch = request.headers.get(branchHeader);
  if (declaredBranch !== null && !isBranchId(declaredBranch)) {
    return bffErrorResponse('invalid-branch');
  }
  const cookies = readSessionCookies(request.cookies);
  return {
    context: requestContext(cookies),
    cookies,
    allowedOrigin,
    declaredScope: request.headers.get(scopeHeader),
    declaredBranch,
    command: commandIds(request.headers.get(commandHeader))[0] ?? null,
    unanswered: commandIds(request.headers.get(unansweredHeader)),
  };
}

/**
 * Runs one session command for this browser, serialized with its other session commands and
 * applied only to the authority it was issued against: the identity scope the browser declared
 * (the part of a tab's scope before its branch generation) must be the scope its last committed
 * command left (or, if this process has not seen it, the scope its cookies hold). Otherwise the
 * command is `superseded` and changes nothing — a late login cannot restore a session a later
 * logout ended, and a late logout cannot end a newer login. An answer the browser never received
 * (see `compareCommandScope`) is ended rather than left to fence the browser, and the cookies' scope
 * takes its place even when the command is then refused (a mistyped password). Branch choices never
 * change this scope: each tab's branch lives in its own route.
 */
export function runCommand(
  admitted: BffRequest,
  command: () => Promise<SessionCommandResult>,
  options: { readonly compareScope: boolean } = { compareScope: true },
): Promise<SessionCommandResult | 'superseded'> {
  const { context, cookies } = admitted;
  const declaredScope =
    admitted.declaredScope === null ? null : (parseScope(admitted.declaredScope)?.identity ?? '');
  const cookieScope = cookies.meta?.scope ?? null;
  return serializeDevice<SessionCommandResult | 'superseded'>(
    context.registry,
    context.device ?? randomUUID(),
    async (current, touched, committedBy) => {
      let adopted: string | null | undefined;
      if (options.compareScope) {
        const verdict = compareCommandScope({
          current,
          touched,
          declared: declaredScope,
          cookie: cookieScope,
          now: context.registry.now(),
          committedBy,
          unanswered: admitted.unanswered,
        });
        if (verdict.kind === 'superseded')
          return { value: 'superseded' as const, scope: undefined };
        if (verdict.kind === 'unreceived') {
          if (verdict.unreceived !== null)
            endScope(context.registry, verdict.unreceived, context.owner);
          adopted = cookieScope;
        }
      }
      // A read is serialized but not compared: cookies of an ended generation never authorize.
      const result = await command();
      const left = scopeAfter(result.writes);
      return { value: result, scope: left === undefined ? adopted : left };
    },
    admitted.command,
  );
}

/** Converts a core response and applies fenced cookie writes (`base` null: a new generation). */
export function respond(
  context: SessionContext,
  base: SessionCookies['meta'],
  response: Response,
  writes: readonly CookieWrite[],
): NextResponse {
  const next = new NextResponse(response.body, {
    status: response.status,
    headers: response.headers,
  });
  applyCookieWrites(next.cookies, [
    ...deviceWrites(context),
    ...fenceWrites(context, base, writes),
  ]);
  return next;
}

export function json(
  context: SessionContext,
  base: SessionCookies['meta'],
  body: unknown,
  writes: readonly CookieWrite[],
  status = 200,
  headers: HeadersInit = {},
): NextResponse {
  return respond(context, base, jsonResponse(body, status, headers), writes);
}

/** Reads a small JSON object body; anything else yields an empty object for the API to validate. */
export async function readJsonObject(request: NextRequest): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json();
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function isJson(request: NextRequest): boolean {
  return (request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json');
}
