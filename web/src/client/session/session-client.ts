import type {
  RequestDeleteAccountJson,
  ResponseGoogleChallengeJson,
  ResponseUserProfileJson,
} from '@loto/api';
import { validateIntentPath } from '@/lib/route-policy';
import {
  bffSessionPath,
  commandHeader,
  parseScope,
  unansweredHeader,
  type SessionSnapshot,
} from '@/lib/bff-protocol';
import { bffFetch } from '../bff-fetch';
import { forgetUnanswered, rememberUnanswered, unansweredCommands } from './unanswered';

/** A refused session command: the backend's status, verbatim messages and advisory `Retry-After`. */
export interface SessionCommandFailure {
  readonly ok: false;
  readonly status: number;
  readonly errorMessages: readonly string[];
  /** The server's stable refusal code (spec §6.15), or null; decisions read this, never the text. */
  readonly resolutionBranchId?: string;
  readonly errorCode: string | null;
  readonly retryAfterSeconds: number | null;
  /** The BFF refused it before forwarding (`x-loto-bff-error`), or null. */
  readonly bffError: string | null;
}

export type SessionCommandResult =
  { readonly ok: true; readonly snapshot: SessionSnapshot } | SessionCommandFailure;

export interface LogoutResult {
  readonly snapshot: SessionSnapshot;
  /** False when the server's revocation was not confirmed; local credentials are cleared anyway. */
  readonly serverConfirmed: boolean;
}

const jsonHeaders = { 'content-type': 'application/json' };

/**
 * The session as the server resolves it: identity level, or — with `branchId` — the tab's branch.
 * `branches` (Branch picker) also lists the identity's branches and applies the membership rule.
 */
export async function readSession(
  options: {
    readonly signal?: AbortSignal;
    readonly branchId?: string | null;
    readonly branches?: boolean;
  } = {},
): Promise<SessionCommandResult> {
  const path = options.branches === true ? `${bffSessionPath}?branches=1` : bffSessionPath;
  return settle(
    await bffFetch(path, { method: 'GET', signal: options.signal }, null, options.branchId ?? null),
  );
}

// Every command declares the scope it was issued against (`declared`, null when signed out). The
// BFF applies it only if that is still this browser's current scope; otherwise it is superseded.

/**
 * Sends one identity command once. It names itself and this tab's earlier commands that got no
 * answer; with no answer of its own (nothing readable, or a 5xx) it joins them.
 */
async function send<T extends { readonly ok: true } | LogoutResult>(
  path: string,
  init: { readonly method: string; readonly body: string; readonly signal?: AbortSignal },
  declared: string | null,
  read: (response: Response) => Promise<T>,
): Promise<T | SessionCommandFailure> {
  const id = crypto.randomUUID();
  const unanswered = unansweredCommands();
  const headers: Record<string, string> = { ...jsonHeaders, [commandHeader]: id };
  if (unanswered.length > 0) headers[unansweredHeader] = unanswered.join(',');
  try {
    const response = await bffFetch(`${bffSessionPath}${path}`, { ...init, headers }, declared);
    if (!response.ok) {
      if (response.status >= 500) rememberUnanswered(id);
      return await failure(response);
    }
    const result = await read(response);
    forgetUnanswered();
    return result;
  } catch (error) {
    rememberUnanswered(id);
    throw error;
  }
}

/** The password is sent once in this request body and is not retained by this module. */
export async function loginWithPassword(
  email: string,
  password: string,
  declared: string | null,
): Promise<SessionCommandResult> {
  return send(
    '/login',
    { method: 'POST', body: JSON.stringify({ email, password }) },
    declared,
    readSnapshot,
  );
}

export async function selectBranch(
  branchId: string,
  declared: string | null,
): Promise<SessionCommandResult> {
  return send(
    '/branch',
    { method: 'POST', body: JSON.stringify({ branchId }) },
    declared,
    readSnapshot,
  );
}

export async function logout(
  declared: string | null,
): Promise<LogoutResult | SessionCommandFailure> {
  return send('/logout', { method: 'POST', body: '{}' }, declared, async (response) => {
    const body = (await response.json()) as SessionSnapshot & { serverConfirmed: boolean };
    const { serverConfirmed, ...snapshot } = body;
    if (typeof serverConfirmed !== 'boolean' || !isSessionSnapshot(snapshot))
      throw new Error('Invalid session response.');
    return { snapshot, serverConfirmed };
  });
}

/** Continuar com Google, step one: a challenge kept in memory for the one sign-in it starts. */
export async function googleChallenge(): Promise<
  { readonly ok: true; readonly challenge: ResponseGoogleChallengeJson } | SessionCommandFailure
> {
  const response = await bffFetch(
    `${bffSessionPath}/google/challenge`,
    { method: 'POST', headers: jsonHeaders, body: '{}' },
    null,
  );
  if (!response.ok) return failure(response);
  const body = (await response.json()) as Partial<ResponseGoogleChallengeJson>;
  if (
    typeof body.challengeId !== 'string' ||
    typeof body.nonce !== 'string' ||
    typeof body.state !== 'string' ||
    typeof body.expiresAt !== 'string'
  )
    throw new Error('Invalid challenge response.');
  return { ok: true, challenge: body as ResponseGoogleChallengeJson };
}

export interface GoogleSignInInput {
  readonly challengeId: string;
  readonly state: string;
  readonly idToken: string;
  readonly invitationToken?: string | null;
  readonly name?: string | null;
  readonly currentPassword?: string | null;
}

/** The Google credential (and any current password) is sent once and not retained here. */
export async function googleSignIn(
  input: GoogleSignInInput,
  declared: string | null,
): Promise<SessionCommandResult> {
  return send('/google', { method: 'POST', body: JSON.stringify(input) }, declared, readSnapshot);
}

/** Criar conta from an invitation; the code and the password are sent once and not retained. */
export async function registerInvitation(
  input: { readonly token: string; readonly name: string; readonly password: string },
  declared: string | null,
): Promise<SessionCommandResult> {
  return send(
    '/invitation',
    { method: 'POST', body: JSON.stringify(input) },
    declared,
    readSnapshot,
  );
}

/** Alterar senha; success answers the signed-out state (every session of the account ended). */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
  declared: string | null,
): Promise<SessionCommandResult> {
  return send(
    '/password',
    { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) },
    declared,
    readSnapshot,
  );
}

export async function deleteAccount(
  body: RequestDeleteAccountJson,
  declared: string | null,
): Promise<SessionCommandResult> {
  return send(
    '/delete-account',
    { method: 'POST', body: JSON.stringify(body) },
    declared,
    readSnapshot,
  );
}

export type ProfileResult =
  | {
      readonly ok: true;
      readonly profile: ResponseUserProfileJson;
      readonly snapshot: SessionSnapshot;
    }
  | SessionCommandFailure;

/** Minha conta: the profile, read (`name` undefined) or with a new name. */
export async function profile(
  declared: string | null,
  name?: string,
  signal?: AbortSignal,
): Promise<ProfileResult> {
  if (name !== undefined) {
    const body = JSON.stringify({ name });
    return send('/profile', { method: 'PUT', body, signal }, declared, readProfile);
  }
  const response = await bffFetch(`${bffSessionPath}/profile`, { method: 'GET', signal }, declared);
  return response.ok ? readProfile(response) : failure(response);
}

async function readProfile(response: Response): Promise<Extract<ProfileResult, { ok: true }>> {
  const body = (await response.json()) as { profile?: unknown; snapshot?: unknown };
  const answered = body.profile as Partial<ResponseUserProfileJson> | undefined;
  if (
    !answered ||
    typeof answered.userId !== 'string' ||
    typeof answered.name !== 'string' ||
    typeof answered.email !== 'string' ||
    typeof answered.isPlatformOperator !== 'boolean' ||
    typeof answered.hasPassword !== 'boolean' ||
    !isSessionSnapshot(body.snapshot)
  )
    throw new Error('Invalid profile response.');
  return { ok: true, profile: answered as ResponseUserProfileJson, snapshot: body.snapshot };
}

async function settle(response: Response): Promise<SessionCommandResult> {
  return response.ok ? readSnapshot(response) : failure(response);
}

async function readSnapshot(
  response: Response,
): Promise<Extract<SessionCommandResult, { ok: true }>> {
  const snapshot: unknown = await response.json();
  if (!isSessionSnapshot(snapshot)) throw new Error('Invalid session response.');
  return { ok: true, snapshot };
}

async function failure(response: Response): Promise<SessionCommandFailure> {
  let errorMessages: readonly string[] = [];
  let resolutionBranchId: string | undefined;
  let errorCode: string | null = null;
  const text = await response.text();
  if (text.length > 0) {
    try {
      const parsed = JSON.parse(text) as {
        errorMessages?: unknown;
        errorCode?: unknown;
        resolutionBranchId?: unknown;
      };
      if (
        typeof parsed.resolutionBranchId === 'string' &&
        /^[a-f0-9-]{36}$/i.test(parsed.resolutionBranchId)
      )
        resolutionBranchId = parsed.resolutionBranchId;
      if (Array.isArray(parsed.errorMessages)) {
        errorMessages = parsed.errorMessages.filter(
          (message): message is string => typeof message === 'string',
        );
      }
      if (typeof parsed.errorCode === 'string' && parsed.errorCode.length > 0)
        errorCode = parsed.errorCode;
    } catch {
      errorMessages = [];
    }
  }
  const retryAfter = Number(response.headers.get('retry-after'));
  return {
    ok: false,
    status: response.status,
    errorMessages,
    errorCode,
    ...(resolutionBranchId ? { resolutionBranchId } : {}),
    retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    bffError: response.headers.get('x-loto-bff-error'),
  };
}

/** Session responses are a credential-free wire boundary; a malformed 2xx never confirms a command. */
export function isSessionSnapshot(value: unknown): value is SessionSnapshot {
  if (!value || typeof value !== 'object') return false;
  if (
    Object.keys(value).some(
      (key) =>
        !['state', 'scope', 'user', 'branch', 'branches', 'messages', 'resume'].includes(key),
    )
  )
    return false;
  const snapshot = value as SessionSnapshot;
  if (
    ![
      'anonymous',
      'no-memberships',
      'choose-branch',
      'branch-unavailable',
      'renewal-unconfirmed',
      'branch',
    ].includes(snapshot.state)
  )
    return false;
  if (
    snapshot.scope !== null &&
    (typeof snapshot.scope !== 'string' || parseScope(snapshot.scope) === null)
  )
    return false;
  if (
    snapshot.resume !== null &&
    validateIntentPath(snapshot.resume, { fixtures: true }) !== snapshot.resume
  )
    return false;
  if (
    !Array.isArray(snapshot.messages) ||
    !snapshot.messages.every((message) => typeof message === 'string')
  )
    return false;
  if (
    snapshot.user !== null &&
    (!snapshot.user ||
      typeof snapshot.user.userId !== 'string' ||
      typeof snapshot.user.name !== 'string' ||
      typeof snapshot.user.email !== 'string')
  )
    return false;
  const branchValid = (branch: SessionSnapshot['branch']) =>
    branch !== null &&
    typeof branch === 'object' &&
    typeof branch.id === 'string' &&
    branch.id.length > 0 &&
    typeof branch.name === 'string' &&
    ['Member', 'Manager', 'Admin'].includes(branch.role);
  if (snapshot.branch !== null && !branchValid(snapshot.branch)) return false;
  if (
    snapshot.branches !== null &&
    (!Array.isArray(snapshot.branches) || !snapshot.branches.every(branchValid))
  )
    return false;
  if (
    snapshot.state === 'branch' &&
    (snapshot.branch === null || snapshot.scope === null || snapshot.user === null)
  )
    return false;
  return true;
}
