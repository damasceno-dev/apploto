import 'server-only';
import { isIP } from 'node:net';
import { headers as requestHeaders } from 'next/headers';
import {
  ApiError,
  createApiClient,
  getBranchMyBranches,
  isApiError,
  getUserProfile,
  postBranchSession,
  postInvitationRegister,
  postUserChangePassword,
  postUserDeleteAccount,
  postUserGoogleChallenge,
  postUserGoogleSignIn,
  postUserLogin,
  postUserLogout,
  postUserRenewToken,
  putUserProfile,
  type ApiClient,
  type RequestChangePasswordJson,
  type RequestDeleteAccountJson,
  type RequestGoogleSignInJson,
  type RequestRegisterInvitationJson,
  type RequestUpdateProfileJson,
  type RequestUserLoginJson,
  type ResponseBranchSummaryJson,
  type ResponseCreateBranchSessionJson,
  type ResponseGoogleChallengeJson,
  type ResponseTokenJson,
  type ResponseUserProfileJson,
  type ResponseUserLoginJson,
} from '@loto/api';

export type BackendResult<T> =
  | { readonly ok: true; readonly data: T; readonly headers: Headers }
  | { readonly ok: false; readonly error: ApiError };

/** The session contracts the BFF itself calls. Every call uses a per-call client and one token. */
export interface AuthBackend {
  login(body: RequestUserLoginJson): Promise<BackendResult<ResponseUserLoginJson>>;
  renew(refreshToken: string): Promise<BackendResult<ResponseTokenJson>>;
  logout(identityToken: string, refreshToken: string): Promise<BackendResult<void>>;
  createBranchSession(
    identityToken: string,
    branchId: string,
  ): Promise<BackendResult<ResponseCreateBranchSessionJson>>;
  myBranches(identityToken: string): Promise<BackendResult<readonly ResponseBranchSummaryJson[]>>;
  /** Account and onboarding commands that start a session or end every session of the account. */
  googleChallenge(): Promise<BackendResult<ResponseGoogleChallengeJson>>;
  googleSignIn(body: RequestGoogleSignInJson): Promise<BackendResult<ResponseUserLoginJson>>;
  registerInvitation(
    body: RequestRegisterInvitationJson,
  ): Promise<BackendResult<ResponseUserLoginJson>>;
  deleteAccount(
    identityToken: string,
    body: RequestDeleteAccountJson,
  ): Promise<BackendResult<void>>;
  changePassword(
    identityToken: string,
    body: RequestChangePasswordJson,
  ): Promise<BackendResult<void>>;
  profile(identityToken: string): Promise<BackendResult<ResponseUserProfileJson>>;
  updateProfile(
    identityToken: string,
    body: RequestUpdateProfileJson,
  ): Promise<BackendResult<ResponseUserProfileJson>>;
}

export interface AuthBackendConfig {
  readonly baseUrl: string;
  readonly fetch?: typeof globalThis.fetch;
}

// Only enabled on the private Compose network. Caddy replaces this field with the
// socket peer. Never interpret a browser's forwarded chain or cache a visitor on the singleton.
export function forwardVisitor(source: Pick<Headers, 'get'>, target: Headers) {
  target.delete('x-forwarded-for');
  if (process.env.LOTO_CADDY_VISITOR !== '1') return;
  const peer = source.get('x-loto-visitor');
  if (peer && !peer.includes('%') && isIP(peer)) target.set('x-forwarded-for', peer);
}

export function createAuthBackend(config: AuthBackendConfig): AuthBackend {
  const client = (token: string | null): ApiClient =>
    createApiClient({
      baseUrl: config.baseUrl,
      getAccessToken: () => token,
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        if (process.env.LOTO_CADDY_VISITOR === '1') forwardVisitor(await requestHeaders(), headers);
        return (config.fetch ?? globalThis.fetch)(input, {
          ...init,
          headers,
          cache: 'no-store',
          redirect: 'manual',
        });
      },
    });

  return {
    login: (body) => settle(postUserLogin(body, { client: client(null) })),
    renew: (refreshToken) =>
      settle(postUserRenewToken({ value: refreshToken }, { client: client(null) })),
    logout: (identityToken, refreshToken) =>
      settle(postUserLogout({ refreshToken }, { client: client(identityToken) })),
    createBranchSession: (identityToken, branchId) =>
      settle(postBranchSession({ branchId }, { client: client(identityToken) })),
    myBranches: async (identityToken) => {
      const result = await settle(getBranchMyBranches({ client: client(identityToken) }));
      return result.ok ? { ...result, data: result.data.branches } : result;
    },
    googleChallenge: () => settle(postUserGoogleChallenge({ client: client(null) })),
    googleSignIn: (body) => settle(postUserGoogleSignIn(body, { client: client(null) })),
    registerInvitation: (body) => settle(postInvitationRegister(body, { client: client(null) })),
    deleteAccount: (identityToken, body) =>
      settle(postUserDeleteAccount(body, { client: client(identityToken) })),
    changePassword: (identityToken, body) =>
      settle(postUserChangePassword(body, { client: client(identityToken) })),
    profile: (identityToken) => settle(getUserProfile({ client: client(identityToken) })),
    updateProfile: (identityToken, body) =>
      settle(putUserProfile(body, { client: client(identityToken) })),
  };
}

async function settle<T>(
  pending: Promise<{ data: T; headers: Headers }>,
): Promise<BackendResult<T>> {
  try {
    const { data, headers } = await pending;
    return { ok: true, data, headers };
  } catch (error) {
    if (isApiError(error)) return { ok: false, error };
    throw error;
  }
}

/** A definite HTTP answer below 500: the server decided, so it is final for that token. */
export function isDefinitiveRefusal(error: ApiError): boolean {
  return error.kind === 'http' && error.status !== undefined && error.status < 500;
}
