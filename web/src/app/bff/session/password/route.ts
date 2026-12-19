import type { NextRequest } from 'next/server';
import { admit, readJsonObject, runCommand } from '@/server/bff/route-support';
import { commandResponse } from '@/server/bff/session-responses';
import { changePassword } from '@/server/session/service';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * Alterar senha. Both passwords are passed on once and never kept or logged. Success ends every
 * session of the account: this browser's cookies are cleared, as Sair does.
 */
export async function POST(request: NextRequest) {
  const admitted = admit(request, true);
  if (admitted instanceof Response) return admitted;
  const { context, cookies } = admitted;
  const body = await readJsonObject(request);
  const result = await runCommand(admitted, () =>
    changePassword(context, cookies, {
      currentPassword: text(body.currentPassword),
      newPassword: text(body.newPassword),
    }),
  );
  return commandResponse(context, cookies, result, { newGeneration: true });
}
