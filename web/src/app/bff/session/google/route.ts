import type { NextRequest } from 'next/server';
import { admit, readJsonObject, runCommand } from '@/server/bff/route-support';
import { commandResponse } from '@/server/bff/session-responses';
import { googleSignIn } from '@/server/session/service';

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

/**
 * Continuar com Google through the BFF. The Google credential, an invitation code and a current
 * password are passed on once and never kept or logged; the answer starts a new identity.
 */
export async function POST(request: NextRequest) {
  const admitted = admit(request, true);
  if (admitted instanceof Response) return admitted;
  const { context, cookies } = admitted;
  const body = await readJsonObject(request);
  const result = await runCommand(admitted, () =>
    googleSignIn(context, cookies, {
      challengeId: text(body.challengeId) ?? '',
      state: text(body.state) ?? '',
      idToken: text(body.idToken) ?? '',
      invitationToken: text(body.invitationToken) ?? null,
      name: text(body.name) ?? null,
      currentPassword: text(body.currentPassword) ?? null,
    }),
  );
  return commandResponse(context, cookies, result, { newGeneration: true });
}
