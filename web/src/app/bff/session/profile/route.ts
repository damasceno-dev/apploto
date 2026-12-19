import type { NextRequest } from 'next/server';
import type { ResponseUserProfileJson } from '@loto/api';
import {
  admit,
  json,
  readJsonObject,
  runCommand,
  type BffRequest,
} from '@/server/bff/route-support';
import { commandResponse } from '@/server/bff/session-responses';
import { syncProfile } from '@/server/session/service';

/** Minha conta, read: the profile, with the session's display name brought in step. */
export async function GET(request: NextRequest) {
  const admitted = admit(request, false);
  if (admitted instanceof Response) return admitted;
  return profile(admitted, null, false);
}

/** Minha conta, Salvar nome: the shell of every tab shows the name the server answered. */
export async function PUT(request: NextRequest) {
  const admitted = admit(request, true);
  if (admitted instanceof Response) return admitted;
  const body = await readJsonObject(request);
  return profile(admitted, { name: typeof body.name === 'string' ? body.name : '' }, true);
}

async function profile(
  admitted: BffRequest,
  update: { readonly name: string } | null,
  compareScope: boolean,
) {
  const { context, cookies } = admitted;
  const answered: { profile: ResponseUserProfileJson | null } = { profile: null };
  const result = await runCommand(
    admitted,
    async () => {
      const outcome = await syncProfile(context, cookies, update);
      answered.profile = outcome.profile;
      return { snapshot: outcome.snapshot, writes: outcome.writes, error: outcome.error };
    },
    { compareScope },
  );
  if (result === 'superseded' || result.error !== undefined || answered.profile === null) {
    return commandResponse(context, cookies, result);
  }
  return json(
    context,
    cookies.meta,
    { profile: answered.profile, snapshot: result.snapshot },
    result.writes,
  );
}
