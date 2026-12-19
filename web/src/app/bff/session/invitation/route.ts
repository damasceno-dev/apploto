import type { NextRequest } from 'next/server';
import { admit, readJsonObject, runCommand } from '@/server/bff/route-support';
import { commandResponse } from '@/server/bff/session-responses';
import { registerInvitation } from '@/server/session/service';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * Criar conta from an invitation. The invitation code and the password are passed on once and
 * never kept or logged; the answer starts a new identity, which then applies the membership rule.
 */
export async function POST(request: NextRequest) {
  const admitted = admit(request, true);
  if (admitted instanceof Response) return admitted;
  const { context, cookies } = admitted;
  const body = await readJsonObject(request);
  const result = await runCommand(admitted, () =>
    registerInvitation(context, cookies, {
      token: text(body.token),
      name: text(body.name),
      password: text(body.password),
    }),
  );
  return commandResponse(context, cookies, result, { newGeneration: true });
}
