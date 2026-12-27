import type { NextRequest } from 'next/server';
import { admit, readJsonObject, runCommand } from '@/server/bff/route-support';
import { commandResponse } from '@/server/bff/session-responses';
import { deleteAccount } from '@/server/session/service';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export async function POST(request: NextRequest) {
  const admitted = admit(request, true);
  if (admitted instanceof Response) return admitted;
  const { context, cookies } = admitted;
  const body = await readJsonObject(request);
  const proof =
    body.google && typeof body.google === 'object'
      ? (body.google as Record<string, unknown>)
      : null;
  const result = await runCommand(admitted, () =>
    deleteAccount(context, cookies, {
      receipt: text(body.receipt),
      currentPassword: text(body.currentPassword),
      google: proof
        ? {
            challengeId: text(proof.challengeId),
            state: text(proof.state),
            idToken: text(proof.idToken),
          }
        : null,
    }),
  );
  return commandResponse(context, cookies, result, { newGeneration: true });
}
