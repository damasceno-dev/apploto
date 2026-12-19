import type { NextRequest } from 'next/server';
import { admit, json, respond } from '@/server/bff/route-support';
import { noStoreHeaders } from '@/server/bff/responses';

/**
 * A fresh Google challenge (`POST /user/google/challenge`). It changes no cookie: the browser keeps
 * the challenge in memory for the one sign-in it starts, and every Continuar com Google asks anew.
 */
export async function POST(request: NextRequest) {
  const admitted = admit(request, true);
  if (admitted instanceof Response) return admitted;
  const { context, cookies } = admitted;
  const result = await context.backend.googleChallenge();
  if (result.ok) {
    const { challengeId, nonce, state, expiresAt } = result.data;
    return json(context, cookies.meta, { challengeId, nonce, state, expiresAt }, []);
  }
  const { error } = result;
  if (error.kind !== 'http' || error.status === undefined) {
    return respond(
      context,
      cookies.meta,
      new Response(null, { status: 502, headers: noStoreHeaders }),
      [],
    );
  }
  const retryAfter = error.headers?.get('Retry-After') ?? null;
  return json(
    context,
    cookies.meta,
    { errorMessages: error.errorMessages },
    [],
    error.status,
    retryAfter === null ? {} : { 'retry-after': retryAfter },
  );
}
