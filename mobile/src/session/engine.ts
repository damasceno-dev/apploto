import { expiryHint } from './expiry';
import {
  createApiClient,
  getUserProfile,
  postUserLogin,
  postUserLogout,
  postUserRenewToken,
  postBranchSession,
  getBranchCurrent,
  getOperatorSelfContext,
  isApiError,
  ApiError,
  type ApiClient,
  type AuthTier,
  type RequestUserLoginJson,
  type ResponseUserProfileJson,
  type ResponseUserLoginJson,
  type ResponseGetCurrentBranchSummaryJson,
} from '@loto/api';
import { parseCalendarDate, formatWallDateTime } from '@loto/core';
import { requestTier } from '../data/request-tier';
import { isServerId } from './credentials';
import {
  SessionGateError,
  SessionSupersededError,
  type CredentialEnvelope,
  type CredentialStore,
  type SessionSnapshot,
} from './types';

export interface SessionEngineOptions {
  readonly baseUrl: string;
  readonly credentials: CredentialStore;
  readonly fetch: typeof fetch;
  readonly monotonicNow: () => number;
  readonly clearSelections: (userId: string, branchId: string) => Promise<void>;
}
const renewalCopy = 'Não foi possível renovar sua sessão. Entre novamente.';
const storageCopy =
  'Não foi possível guardar as alterações neste dispositivo. Mantenha esta tela aberta.';
const messagesOf = (error: unknown) => (isApiError(error) ? error.errorMessages : []);

/** One mobile identity and at most one branch. No credential is exposed in snapshots/cache. */
/** A branch write needs a server clock verified within this time. */
export const clockStaleMs = 60_000;
/**
 * How often the session is verified again. Well inside `clockStaleMs`: a check that answers later
 * than the one before it would otherwise find the clock already stale, and writes paused, until it
 * answers.
 */
export const clockRefreshMs = 45_000;

export class SessionEngine {
  private envelope: CredentialEnvelope | null = null;
  private profile: ResponseUserProfileJson | null = null;
  private profileRevision = 0;
  private identityGeneration = 0;
  private scopeGeneration = 0;
  private scopeAbort = new AbortController();
  private listeners = new Set<() => void>();
  private storageTail: Promise<unknown> = Promise.resolve();
  private renewal: Promise<boolean> | null = null;
  private verificationAttempts = 0;
  private commandActive = false;
  private closing = false;
  private lastClockAt: number | null = null;
  private baselineDate: string | null = null;
  private clockReadSequence = 0;
  private contextSequence = 0;
  private authorityChecks = new Set<symbol>();
  // Verified baselines survive transient failures and scoped session recreation.
  private selfBaselines = new Map<string, string>();
  private navigationSuppressed = false;
  private lastNavigationUser: string | null = null;
  private lastNavigationBranch: string | null = null;
  private observedAt = 0;
  private observedServerMs: number | null = null;
  private snapshot: SessionSnapshot = {
    status: 'starting',
    scope: 0,
    user: null,
    branch: null,
    clock: null,
    selfContext: null,
    accessChanged: false,
    selfStatus: 'idle',
    selfMessages: [],
    dayChanged: false,
    online: true,
    foreground: true,
    writesPaused: true,
    messages: [],
    recovery: null,
  };
  constructor(private readonly options: SessionEngineOptions) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  canSelectBranch = () => !this.commandActive && !this.closing;
  get baseUrl() {
    return this.options.baseUrl;
  }
  canCaptureNavigation = () => !this.navigationSuppressed;
  navigationBranch = () => this.snapshot.branch?.id ?? this.lastNavigationBranch;
  navigationOwner = () => this.snapshot.user?.userId ?? this.lastNavigationUser;
  incomingNavigation = () => {
    this.navigationSuppressed = false;
    if (!this.snapshot.user) {
      this.lastNavigationUser = null;
      this.lastNavigationBranch = null;
    }
  };
  identityRevision = () => this.identityGeneration;
  serverNow = () => this.observedServerMs;
  private publish(update: Partial<SessionSnapshot>) {
    const next = { ...this.snapshot, ...update, scope: this.scopeGeneration };
    next.writesPaused =
      next.status !== 'branch' ||
      next.selfStatus !== 'ready' ||
      this.authorityChecks.size > 0 ||
      next.dayChanged ||
      !next.online ||
      !next.foreground ||
      !next.clock ||
      this.lastClockAt === null ||
      this.options.monotonicNow() - this.lastClockAt > clockStaleMs ||
      this.closing ||
      !!this.renewal;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
  /** Keep verification quiet in presentation while fencing every branch write. */
  private holdAuthorityWrites() {
    const check = Symbol();
    this.authorityChecks.add(check);
    this.publish({});
    return () => {
      // A superseded scope's completion cannot release a newer scope's hold.
      if (this.authorityChecks.delete(check)) this.publish({});
    };
  }
  private boundary() {
    this.authorityChecks.clear();
    this.scopeAbort.abort();
    this.scopeAbort = new AbortController();
    this.scopeGeneration++;
    this.lastClockAt = null;
    this.contextSequence++;
    this.publish({
      clock: null,
      branch: null,
      dayChanged: false,
      selfContext: null,
      accessChanged: false,
      selfStatus: 'idle',
      selfMessages: [],
    });
  }
  private assertIdentity(generation: number) {
    if (generation !== this.identityGeneration) throw new SessionSupersededError();
  }
  private async durable(value: CredentialEnvelope | null, generation: number) {
    const job = this.storageTail
      .catch(() => undefined)
      .then(async () => {
        this.assertIdentity(generation);
        if (value) await this.options.credentials.write(value);
        else await this.options.credentials.clear();
        this.assertIdentity(generation);
      });
    this.storageTail = job;
    try {
      await job;
    } catch (error) {
      if (generation === this.identityGeneration)
        this.publish({ status: 'storage-error', recovery: storageCopy });
      throw error;
    }
  }
  private direct(token: string | null): ApiClient {
    return createApiClient({
      baseUrl: this.options.baseUrl,
      getAccessToken: () => token,
      fetch: async (input, init) => {
        const response = await this.options.fetch(input, init);
        this.observe(response);
        return response;
      },
    });
  }
  private observe(response: Response) {
    const date = response.headers.get('date');
    const value = date ? Date.parse(date) : NaN;
    if (Number.isFinite(value)) {
      this.observedServerMs = value;
      this.observedAt = this.options.monotonicNow();
    }
  }
  private dueForRenewal(token: string) {
    const expires = expiryHint(token);
    const now =
      this.observedServerMs === null
        ? Date.now()
        : this.observedServerMs + Math.max(0, this.options.monotonicNow() - this.observedAt);
    return expires !== null && expires <= now + 15000;
  }
  private async command<T>(action: () => Promise<T>): Promise<T> {
    if (this.commandActive || this.closing)
      throw new SessionGateError('Aguarde a verificação da sessão.');
    this.commandActive = true;
    try {
      return await action();
    } finally {
      this.commandActive = false;
      // Authentication can make the picker visible before the enclosing command settles.
      if (this.snapshot.status === 'identity') this.publish({});
    }
  }
  async start(): Promise<void> {
    return this.command(async () => {
      const generation = ++this.identityGeneration;
      this.lastNavigationBranch = null;
      this.boundary();
      this.publish({ status: 'starting', user: null, recovery: null, messages: [] });
      try {
        let value: CredentialEnvelope | null;
        try {
          value = await this.options.credentials.read();
        } catch {
          this.publish({ status: 'storage-error', user: null, recovery: storageCopy });
          return;
        }
        this.assertIdentity(generation);
        this.envelope = value;
        if (!value) {
          this.publish({ status: 'anonymous' });
          return;
        }
        if (!(await this.verifyIdentity(generation))) return;
        if (this.envelope?.branch) {
          // A new process has no in-memory authority baseline for persisted workstation state.
          await this.cleanupSelections(
            { userId: this.envelope.user.userId, branchId: this.envelope.branch.id },
            generation,
          );
          if (this.snapshot.status !== 'branch')
            await this.openBranch(this.envelope.branch.id, generation);
        }
      } catch (error) {
        await this.handleVerificationFailure(error, generation);
      }
    });
  }
  login(request: RequestUserLoginJson): Promise<void> {
    return this.authenticate(async (client) => (await postUserLogin(request, { client })).data);
  }
  /** Password, invitation registration and Google share one verified credential adoption path. */
  async authenticate(
    execute: (client: ApiClient) => Promise<ResponseUserLoginJson>,
    current?: () => boolean,
  ): Promise<void> {
    return this.command(async () => {
      // Alternate methods issue credentials only when the anonymous flow still owns the result.
      // Keep that flow mounted for refusals (including repeated Google password proof).
      if (current) {
        const generation = this.identityGeneration;
        if (this.snapshot.status !== 'anonymous' || !this.snapshot.online || !current())
          throw new SessionGateError();
        const data = await execute(this.direct(null));
        this.assertIdentity(generation);
        if (!current()) throw new SessionSupersededError();
        const adoption = ++this.identityGeneration;
        this.boundary();
        this.publish({ status: 'starting', messages: [], recovery: null });
        try {
          await this.adoptLogin(data, adoption);
        } catch (error) {
          await this.handleVerificationFailure(error, adoption);
          throw error;
        }
        return;
      }
      const previousSelection = this.envelope?.branch
        ? { userId: this.envelope.user.userId, branchId: this.envelope.branch.id }
        : null;
      const generation = ++this.identityGeneration;
      this.lastNavigationBranch = null;
      this.boundary();
      this.selfBaselines.clear();
      this.envelope = null;
      this.profile = null;
      this.baselineDate = null;
      this.publish({ status: 'starting', user: null, messages: [], recovery: null });
      await this.durable(null, generation);
      if (previousSelection) await this.cleanupSelections(previousSelection, generation);
      try {
        const data = await execute(this.direct(null));
        this.assertIdentity(generation);
        await this.adoptLogin(data, generation);
      } catch (error) {
        if (generation === this.identityGeneration && this.snapshot.status !== 'storage-error') {
          if (this.envelope) await this.handleVerificationFailure(error, generation);
          else
            this.publish({
              status: 'anonymous',
              messages: messagesOf(error),
              recovery: isApiError(error)
                ? null
                : 'Não foi possível concluir a ação. Verifique sua conexão e tente novamente.',
            });
        }
        throw error;
      }
    });
  }
  private async adoptLogin(data: ResponseUserLoginJson, generation: number) {
    if (
      !isServerId(data?.userId) ||
      !data.email ||
      !data.responseToken?.token ||
      !data.responseToken.refreshToken
    )
      throw new SessionGateError('A resposta de autenticação é inválida.');
    this.envelope = {
      v: 1,
      user: { userId: data.userId, name: data.name, email: data.email },
      tokens: data.responseToken,
      branch: null,
    };
    await this.durable(this.envelope, generation);
    await this.verifyIdentity(generation);
  }
  updateVerifiedProfile(profile: ResponseUserProfileJson, scope: number) {
    if (this.scopeGeneration !== scope || this.closing) throw new SessionSupersededError();
    if (profile.userId !== this.profile?.userId || profile.email !== this.profile.email)
      throw new SessionGateError('A resposta do perfil não corresponde à sua conta.');
    this.profileRevision++;
    this.profile = profile;
    this.publish({ user: profile });
  }
  async endDeletedAccount(userId: string) {
    if (this.envelope && this.envelope.user.userId !== userId) return false;
    this.lastNavigationUser = null;
    this.lastNavigationBranch = null;
    return this.endAfterPassword('Conta excluída', this.identityGeneration);
  }
  /** Password changes revoke refresh credentials at the API. Fence authorized UI immediately. */
  async endAfterPassword(recovery: string, identity: number) {
    if (identity !== this.identityGeneration || this.closing) return false;
    this.closing = true;
    this.navigationSuppressed = true;
    this.boundary();
    this.publish({ status: 'closing', user: null });
    try {
      await this.renewal?.catch(() => false);
      await this.clearIdentity([], recovery);
    } finally {
      this.closing = false;
    }
    this.publish({ status: 'anonymous' });
    return true;
  }
  private async verifyIdentity(generation: number) {
    if (!this.envelope) throw new SessionGateError();
    const revision = this.profileRevision;
    let profile;
    try {
      profile = (await getUserProfile({ client: this.direct(this.envelope.tokens.token) })).data;
    } catch (error) {
      if (!isApiError(error) || error.status !== 401) throw error;
      if (!(await this.renewIdentity())) return false;
      if (!this.envelope) throw new SessionGateError();
      profile = (await getUserProfile({ client: this.direct(this.envelope.tokens.token) })).data;
    }
    this.assertIdentity(generation);
    if (profile.userId !== this.envelope?.user.userId || profile.email !== this.envelope.user.email)
      throw new SessionGateError('A identidade guardada não corresponde à sessão verificada.');
    if (this.profileRevision === revision || !this.profile) this.profile = profile;
    this.lastNavigationUser = profile.userId;
    this.navigationSuppressed = false;
    const branchReady =
      this.envelope?.branch &&
      this.snapshot.branch &&
      this.snapshot.clock &&
      this.envelope.branch.id === this.snapshot.branch.id &&
      this.snapshot.clock.branch.id === this.snapshot.branch.id;
    if (!branchReady && (this.snapshot.branch || this.snapshot.clock)) this.boundary();
    this.publish({
      status: branchReady ? 'branch' : 'identity',
      user: this.profile,
      messages: [],
      recovery: null,
    });
    return true;
  }
  async selectBranch(id: string | null): Promise<void> {
    return this.command(async () => {
      if (!this.envelope || !this.profile) throw new SessionGateError();
      if (id !== null && !isServerId(id)) throw new SessionGateError('A filial é inválida.');
      const generation = this.identityGeneration;
      const previous = this.envelope.branch;
      if (previous || id === null) this.navigationSuppressed = true;
      this.boundary();
      this.baselineDate = null;
      this.publish({ status: 'recovering' });
      this.envelope = { ...this.envelope, branch: null };
      await this.durable(this.envelope, generation);
      if (previous) {
        try {
          await this.options.clearSelections(this.envelope.user.userId, previous.id);
        } catch (error) {
          this.publish({ status: 'storage-error', recovery: storageCopy });
          throw error;
        }
      }
      if (id && id !== previous?.id)
        await this.cleanupSelections(
          { userId: this.envelope.user.userId, branchId: id },
          generation,
        );
      if (!id) {
        this.publish({ status: 'identity', user: this.profile });
        return;
      }
      try {
        await this.openBranch(id, generation);
        this.navigationSuppressed = false;
      } catch (error) {
        await this.branchFailure(error, generation);
        throw error;
      }
    });
  }
  private async openBranch(id: string, generation: number, recover = true) {
    if (!this.envelope) throw new SessionGateError();
    let session;
    try {
      session = (
        await postBranchSession(
          { branchId: id },
          { client: this.direct(this.envelope.tokens.token) },
        )
      ).data;
    } catch (error) {
      if (!recover || !isApiError(error) || error.status !== 401 || !(await this.renewIdentity()))
        throw error;
      if (!this.envelope) throw new SessionGateError();
      session = (
        await postBranchSession(
          { branchId: id },
          { client: this.direct(this.envelope.tokens.token) },
        )
      ).data;
    }
    this.assertIdentity(generation);
    if (!this.envelope || session.branch.id !== id || !session.token)
      throw new SessionGateError('O contexto da filial é inválido.');
    this.envelope = { ...this.envelope, branch: { id, token: session.token } };
    await this.durable(this.envelope, generation);
    const scope = this.scopeGeneration;
    try {
      if (await this.readClock(generation, recover)) return;
    } catch (error) {
      // A concurrent poll may already have verified this same branch. Finish self
      // verification without abandoning the branch or repeating its session command.
      if (
        !(error instanceof SessionSupersededError) ||
        generation !== this.identityGeneration ||
        scope !== this.scopeGeneration ||
        this.closing ||
        this.snapshot.status !== 'branch' ||
        this.snapshot.branch?.id !== id ||
        this.snapshot.clock?.branch.id !== id ||
        this.lastClockAt === null ||
        this.options.monotonicNow() - this.lastClockAt > clockStaleMs
      )
        throw error;
    }
    await this.recheckSelfContext({ recover });
  }
  private async readClock(generation: number, recover = true) {
    const branch = this.envelope?.branch;
    const scope = this.scopeGeneration;
    const sequence = ++this.clockReadSequence;
    if (!branch) throw new SessionGateError();
    let data: ResponseGetCurrentBranchSummaryJson;
    try {
      data = (await getBranchCurrent({ client: this.direct(branch.token) })).data;
    } catch (error) {
      this.assertIdentity(generation);
      if (
        scope !== this.scopeGeneration ||
        sequence !== this.clockReadSequence ||
        this.envelope?.branch?.id !== branch.id
      )
        throw new SessionSupersededError();
      if (recover && isApiError(error) && error.status === 401 && (await this.renewIdentity()))
        return true;
      throw error;
    }
    this.assertIdentity(generation);
    if (
      sequence !== this.clockReadSequence ||
      scope !== this.scopeGeneration ||
      this.envelope?.branch?.id !== branch.id
    )
      throw new SessionSupersededError();
    this.validateClock(data, branch.id);
    const roleChanged = this.snapshot.branch && this.snapshot.branch.role !== data.branch.role;
    const dayChanged =
      this.snapshot.clock && this.snapshot.clock.branchLocalDate !== data.branchLocalDate;
    if ((roleChanged || dayChanged) && this.envelope) {
      try {
        await this.options.clearSelections(this.envelope.user.userId, branch.id);
        this.assertIdentity(generation);
        if (scope !== this.scopeGeneration) throw new SessionSupersededError();
      } catch (error) {
        if (generation === this.identityGeneration && !(error instanceof SessionSupersededError)) {
          this.lastClockAt = null;
          this.publish({ status: 'storage-error', recovery: storageCopy });
        }
        throw error;
      }
    }
    if (roleChanged) this.boundary();
    if (this.baselineDate === null) this.baselineDate = data.branchLocalDate;
    this.lastClockAt = this.options.monotonicNow();
    this.publish({
      status: 'branch',
      user: this.profile,
      branch: data.branch,
      clock: data,
      accessChanged: Boolean(roleChanged) || this.snapshot.accessChanged,
      dayChanged: this.baselineDate !== data.branchLocalDate,
      messages: [],
      recovery: null,
    });
    this.lastNavigationBranch = data.branch.id;
    return false;
  }
  /** Fresh self-context is authority for own work, never inferred from the navigation mode. */
  async recheckSelfContext({ background = false, recover = true } = {}): Promise<void> {
    const scope = this.scopeGeneration;
    const generation = this.identityGeneration;
    const branch = this.envelope?.branch;
    if (
      !branch ||
      this.snapshot.status !== 'branch' ||
      !this.snapshot.online ||
      !this.snapshot.foreground
    )
      return;
    const sequence = ++this.contextSequence;
    const owner = JSON.stringify([
      this.envelope!.user.userId,
      this.envelope!.user.email,
      branch.id,
    ]);
    const previous = this.selfBaselines.get(owner);
    const release = this.holdAuthorityWrites();
    if (!background) this.publish({ selfStatus: 'checking', selfMessages: [] });
    try {
      const { data } = await getOperatorSelfContext({
        client: this.direct(branch.token),
        signal: this.scopeAbort.signal,
      });
      this.assertIdentity(generation);
      if (scope !== this.scopeGeneration || sequence !== this.contextSequence) return;
      if (
        !Array.isArray(data.availableAccounts) ||
        (data.operatorId != null && !isServerId(data.operatorId))
      )
        throw new SessionGateError('Não foi possível verificar seu vínculo nesta filial.');
      const fingerprint = (value: typeof data) =>
        JSON.stringify([
          value.operatorId ?? null,
          value.primaryAccount?.accountId ?? null,
          value.availableAccounts
            .map((a) => [
              a.id,
              a.accountId,
              a.accountType,
              a.isPrimary,
              a.pairedTabAccountId ?? null,
            ])
            .sort(),
        ]);
      const nextFingerprint = fingerprint(data);
      if (previous !== undefined && previous !== nextFingerprint) {
        this.publish({ selfStatus: 'checking' });
        await this.options.clearSelections(this.envelope!.user.userId, branch.id);
        if (scope !== this.scopeGeneration || sequence !== this.contextSequence) return;
        // Cancel outstanding scoped work and detach late results, retaining verified branch/clock.
        this.authorityChecks.clear();
        this.scopeAbort.abort();
        this.scopeAbort = new AbortController();
        this.scopeGeneration++;
        this.publish({ accessChanged: true });
      }
      this.selfBaselines.set(owner, nextFingerprint);
      this.publish({ selfContext: data, selfStatus: 'ready', selfMessages: [] });
    } catch (error) {
      if (
        generation !== this.identityGeneration ||
        scope !== this.scopeGeneration ||
        sequence !== this.contextSequence
      )
        return;
      // An expired token renews once, as the clock read does: reopening the branch reads this link
      // again (without `recover`: a renewal never waits for itself).
      if (recover && isApiError(error) && error.status === 401 && (await this.renewIdentity()))
        return;
      if (
        generation !== this.identityGeneration ||
        scope !== this.scopeGeneration ||
        sequence !== this.contextSequence
      )
        return;
      this.publish({ selfContext: null, selfStatus: 'failed', selfMessages: messagesOf(error) });
    } finally {
      release();
    }
  }
  private validateClock(data: ResponseGetCurrentBranchSummaryJson, id: string) {
    if (
      data.branch.id !== id ||
      !['Admin', 'Manager', 'Member'].includes(data.branch.role) ||
      !parseCalendarDate(data.branchLocalDate) ||
      data.branchLocalDateTime.slice(0, 10) !== data.branchLocalDate
    )
      throw new SessionGateError('Não foi possível verificar o horário da filial.');
    formatWallDateTime(data.branchLocalDateTime);
  }
  acknowledgeAccessChange() {
    this.publish({ accessChanged: false });
  }
  acknowledgeDayChange() {
    if (this.snapshot.clock) this.baselineDate = this.snapshot.clock.branchLocalDate;
    this.publish({ dayChanged: false });
  }
  /** Entry/return is a fresh read boundary before any protected destination is mounted. */
  async verifyEntry({ selfContext = false } = {}): Promise<void> {
    await this.refresh({ selfContext, background: true });
  }
  /** Timers/events request fresh data; they never advance business time or submit a write. */
  async refresh({ selfContext = false, background = false } = {}): Promise<void> {
    if (
      this.closing ||
      (this.commandActive && background) ||
      !this.envelope ||
      !this.snapshot.online ||
      !this.snapshot.foreground ||
      ['storage-error', 'renewal-unconfirmed'].includes(this.snapshot.status)
    )
      return;
    const generation = this.identityGeneration;
    const scope = this.scopeGeneration;
    const accessToken = this.envelope.tokens.token;
    const release = selfContext ? this.holdAuthorityWrites() : null;
    try {
      if (!(await this.verifyIdentity(generation))) return;
      if (scope !== this.scopeGeneration || this.envelope?.tokens.token !== accessToken) return;
      if (this.envelope?.branch) {
        try {
          if (await this.readClock(generation)) return;
        } catch (error) {
          // A newer clock-only poll may win the clock read; it cannot satisfy this
          // foreground/reconnect check's mandatory self-context verification.
          if (
            !(error instanceof SessionSupersededError) ||
            !selfContext ||
            generation !== this.identityGeneration ||
            scope !== this.scopeGeneration
          )
            throw error;
        }
        if (selfContext || this.snapshot.selfStatus === 'idle')
          await this.recheckSelfContext({ background });
      }
    } catch (error) {
      await this.handleVerificationFailure(error, generation);
    } finally {
      release?.();
    }
  }
  async connectivity(online: boolean) {
    const release = online ? this.holdAuthorityWrites() : null;
    try {
      if (!online) this.lastClockAt = null;
      this.publish({ online });
      if (online) await this.refresh({ selfContext: true, background: true });
    } finally {
      release?.();
    }
  }
  async foreground(active: boolean) {
    const release = active ? this.holdAuthorityWrites() : null;
    try {
      if (!active) this.lastClockAt = null;
      this.publish({ foreground: active });
      if (active) await this.refresh({ selfContext: true, background: true });
    } finally {
      release?.();
    }
  }
  async recover() {
    if (this.snapshot.status === 'storage-error' && !this.envelope) {
      await this.start();
      return;
    }
    if (this.snapshot.status === 'storage-error' && this.envelope) {
      this.lastClockAt = null;
      await this.durable(this.envelope, this.identityGeneration);
      this.publish({ status: 'recovering' });
      await this.refresh({ selfContext: true });
      return;
    }
    if (this.snapshot.status === 'renewal-unconfirmed') {
      await this.renewIdentity(true);
      return;
    }
    await this.refresh({ selfContext: true });
  }
  private renewIdentity(verification = false, forLogout = false): Promise<boolean> {
    if (this.renewal) return this.renewal;
    if (
      !this.envelope ||
      (this.closing && !forLogout) ||
      (this.snapshot.status === 'renewal-unconfirmed' &&
        (!verification || this.verificationAttempts >= 2))
    )
      return Promise.resolve(false);
    const generation = this.identityGeneration;
    const old = this.envelope;
    this.verificationAttempts++;
    this.publish({ status: 'recovering', recovery: null });
    const job = (async () => {
      let rotated = false;
      let identityVerified = false;
      try {
        const { data } = await postUserRenewToken(
          { value: old.tokens.refreshToken },
          { client: this.direct(null) },
        );
        this.assertIdentity(generation);
        if (!data.token || !data.refreshToken)
          throw new SessionGateError('A resposta de renovação é inválida.');
        this.envelope = { ...old, tokens: data, branch: null };
        await this.durable(this.envelope, generation);
        this.verificationAttempts = 0;
        rotated = true;
        if (!this.closing) {
          this.profile = (await getUserProfile({ client: this.direct(data.token) })).data;
          this.assertIdentity(generation);
          if (this.profile.userId !== old.user.userId || this.profile.email !== old.user.email)
            throw new SessionGateError();
          identityVerified = true;
          if (old.branch) await this.openBranch(old.branch.id, generation, false);
          else
            this.publish({ status: 'identity', user: this.profile, messages: [], recovery: null });
        }
        return true;
      } catch (error) {
        if (generation !== this.identityGeneration) return false;
        if (
          rotated &&
          identityVerified &&
          old.branch &&
          isApiError(error) &&
          this.snapshot.status !== 'storage-error'
        ) {
          await this.branchFailure(error, generation);
          // Rotation/profile are confirmed. Only branch authority was refused/unavailable.
          return true;
        } else if (error instanceof SessionGateError && rotated) {
          await this.clearIdentity([], error.message);
        } else if (isApiError(error) && error.status === 401) {
          await this.clearIdentity(messagesOf(error), renewalCopy);
        } else if (rotated && this.snapshot.status !== 'storage-error') {
          this.lastClockAt = null;
          this.publish({
            status: 'offline',
            messages: messagesOf(error),
            recovery: 'Não foi possível concluir a ação. Verifique sua conexão e tente novamente.',
          });
        } else if (this.snapshot.status !== 'storage-error')
          this.publish({
            status: 'renewal-unconfirmed',
            messages: messagesOf(error),
            recovery:
              'Não foi possível confirmar a renovação da sessão. Entre novamente ou verifique sua conexão.',
          });
        return false;
      }
    })();
    this.renewal = job;
    void job
      .finally(() => {
        if (this.renewal === job) {
          this.renewal = null;
          this.publish({});
        }
      })
      .catch(() => undefined);
    return job;
  }
  private async cleanupSelections(
    selection: { userId: string; branchId: string },
    generation: number,
  ) {
    this.assertIdentity(generation);
    try {
      await this.options.clearSelections(selection.userId, selection.branchId);
      this.assertIdentity(generation);
    } catch (error) {
      if (generation === this.identityGeneration)
        this.publish({ status: 'storage-error', recovery: storageCopy });
      throw error;
    }
  }
  private async clearIdentity(
    messages: readonly string[] = [],
    recovery: string | null = null,
    selection: { userId: string; branchId: string } | null = this.envelope?.branch
      ? { userId: this.envelope.user.userId, branchId: this.envelope.branch.id }
      : null,
  ) {
    const generation = ++this.identityGeneration;
    this.boundary();
    this.selfBaselines.clear();
    this.envelope = null;
    this.profile = null;
    this.baselineDate = null;
    this.observedServerMs = null;
    this.publish({
      status: this.closing ? 'closing' : 'anonymous',
      user: null,
      messages,
      recovery,
    });
    await this.durable(null, generation);
    if (selection) await this.cleanupSelections(selection, generation);
  }
  private async branchFailure(error: unknown, generation: number) {
    this.assertIdentity(generation);
    if (['storage-error', 'renewal-unconfirmed', 'offline'].includes(this.snapshot.status)) return;
    const previous = this.envelope?.branch;
    this.boundary();
    if (previous && this.envelope) {
      try {
        await this.options.clearSelections(this.envelope.user.userId, previous.id);
      } catch (storageError) {
        this.publish({ status: 'storage-error', recovery: storageCopy });
        throw storageError;
      }
      this.assertIdentity(generation);
    }
    if (this.envelope) {
      this.envelope = { ...this.envelope, branch: null };
      await this.durable(this.envelope, generation);
    }
    this.publish({
      status: 'identity',
      user: this.profile,
      messages: messagesOf(error),
      recovery: 'Escolha novamente uma filial disponível.',
    });
  }
  private async handleVerificationFailure(error: unknown, generation: number) {
    if (generation !== this.identityGeneration || error instanceof SessionSupersededError) return;
    if (this.snapshot.status === 'storage-error' || this.snapshot.status === 'renewal-unconfirmed')
      return;
    if (isApiError(error) && error.status === 401) {
      await this.clearIdentity(messagesOf(error), renewalCopy);
      return;
    }
    if (isApiError(error) && [403, 404].includes(error.status ?? 0) && this.envelope?.branch) {
      await this.branchFailure(error, generation);
      return;
    }
    if (error instanceof SessionGateError) {
      await this.clearIdentity([], error.message);
      return;
    }
    this.lastClockAt = null;
    this.publish({
      status: 'offline',
      messages: messagesOf(error),
      recovery: 'Não foi possível concluir a ação. Verifique sua conexão e tente novamente.',
    });
  }
  async logout(): Promise<{ serverConfirmed: boolean; localCleared: boolean }> {
    if (this.closing) throw new SessionGateError('Aguarde o encerramento da sessão.');
    const previousSelection = this.envelope?.branch
      ? { userId: this.envelope.user.userId, branchId: this.envelope.branch.id }
      : null;
    this.navigationSuppressed = true;
    this.closing = true;
    this.boundary();
    this.publish({ status: 'closing', user: null });
    let serverConfirmed = false;
    let localCleared = false;
    try {
      // A completed in-flight rotation must be revoked with its NEW refresh token.
      await this.renewal?.catch(() => false);
      const current = this.envelope;
      if (current) {
        try {
          await postUserLogout(
            { refreshToken: current.tokens.refreshToken },
            { client: this.direct(current.tokens.token) },
          );
          serverConfirmed = true;
        } catch (error) {
          if (
            isApiError(error) &&
            error.status === 401 &&
            (await this.renewIdentity(false, true)) &&
            this.envelope
          ) {
            try {
              await postUserLogout(
                { refreshToken: this.envelope.tokens.refreshToken },
                { client: this.direct(this.envelope.tokens.token) },
              );
              serverConfirmed = true;
            } catch {
              serverConfirmed = false;
            }
          }
        }
      }
    } finally {
      try {
        await this.clearIdentity(
          [],
          serverConfirmed
            ? null
            : 'Você saiu deste dispositivo. Não foi possível confirmar o encerramento da sessão no servidor.',
          previousSelection,
        );
        localCleared = true;
      } finally {
        this.closing = false;
        this.publish(localCleared ? { status: 'anonymous' } : {});
      }
    }
    return { serverConfirmed, localCleared };
  }
  private tier(method: string, input: string): AuthTier | null {
    const url = new URL(input);
    const base = new URL(this.options.baseUrl);
    if (url.origin !== base.origin) return null;
    const prefix = base.pathname.replace(/\/$/, '');
    const pathname = url.pathname.slice(prefix.length);
    return requestTier(method, pathname);
  }
  /** Immutable scope + cancellation fences cover token wait, response headers AND response body. */
  client(): ApiClient {
    const scope = this.scopeGeneration;
    const signal = this.scopeAbort.signal;
    const guard = () => {
      if (scope !== this.scopeGeneration || signal.aborted || this.closing)
        throw new SessionSupersededError();
    };
    const guardWrite = (tier: AuthTier | null, method: string) => {
      if (
        tier === 'branch' &&
        method !== 'GET' &&
        (this.snapshot.writesPaused ||
          this.lastClockAt === null ||
          this.options.monotonicNow() - this.lastClockAt > clockStaleMs)
      )
        throw new SessionGateError();
    };
    const token = async (tier: AuthTier, method: string) => {
      guard();
      if (tier === 'anonymous') return null;
      let renewed = false;
      if (this.renewal) {
        renewed = true;
        if (!(await this.renewal) && method !== 'GET') throw new SessionGateError();
      } else if (
        method !== 'GET' &&
        this.envelope &&
        this.snapshot.foreground &&
        this.snapshot.online &&
        ['branch', 'identity'].includes(this.snapshot.status)
      ) {
        const access = tier === 'branch' ? this.envelope.branch?.token : this.envelope.tokens.token;
        if (access && this.dueForRenewal(access)) {
          if (!(await this.renewIdentity())) throw new SessionGateError();
          renewed = true;
        }
      }
      // Returning to the branch during renewal can trigger a focused screen's own
      // authority check. Let that check settle before evaluating the write gates.
      if (renewed && tier === 'branch' && method !== 'GET' && this.authorityChecks.size) {
        guard();
        await new Promise<void>((resolve) => {
          const stop = this.subscribe(() => {
            if (!this.authorityChecks.size || signal.aborted || this.closing) {
              stop();
              resolve();
            }
          });
        });
      }
      // Renewal rebuilds authority. Check the original scope and all gates again before dispatch.
      guard();
      if (
        !this.envelope ||
        !this.profile ||
        !['identity', 'branch'].includes(this.snapshot.status) ||
        !this.snapshot.online ||
        !this.snapshot.foreground
      )
        throw new SessionGateError();
      guardWrite(tier, method);
      if (tier === 'identity') return this.envelope.tokens.token;
      if (this.snapshot.status !== 'branch' || !this.envelope.branch || !this.snapshot.clock)
        throw new SessionGateError();
      return this.envelope.branch.token;
    };
    return createApiClient({
      baseUrl: this.options.baseUrl,
      getAccessToken: ({ authTier, method }) => token(authTier, method),
      fetch: async (input, init) => {
        guard();
        const method = init?.method?.toUpperCase() ?? 'GET';
        const url = String(input);
        const tier = this.tier(method, url);
        guardWrite(tier, method);
        const abort = new AbortController();
        const cancel = () => abort.abort();
        signal.addEventListener('abort', cancel, { once: true });
        init?.signal?.addEventListener('abort', cancel, { once: true });
        const cleanup = () => {
          signal.removeEventListener('abort', cancel);
          init?.signal?.removeEventListener('abort', cancel);
        };
        try {
          if (init?.signal?.aborted) abort.abort();
          let response = await this.options.fetch(input, { ...init, signal: abort.signal });
          guard();
          this.observe(response);
          if (response.status === 401 && tier && tier !== 'anonymous') {
            const recovered = await this.renewIdentity();
            guard();
            if (recovered && method === 'GET') {
              const headers = new Headers(init?.headers);
              const access = await token(tier, method);
              guard();
              if (access) headers.set('Authorization', `Bearer ${access}`);
              else headers.delete('Authorization');
              response = await this.options.fetch(input, {
                ...init,
                headers,
                signal: abort.signal,
              });
              guard();
              this.observe(response);
              if (response.status === 401) {
                const refusalBody = await response.text();
                guard();
                let body: unknown = null;
                try {
                  body = JSON.parse(refusalBody);
                } catch {
                  /* An unrecognized error body supplies no messages. */
                }
                const messages =
                  typeof body === 'object' &&
                  body !== null &&
                  'errorMessages' in body &&
                  Array.isArray(body.errorMessages) &&
                  body.errorMessages.every((value: unknown) => typeof value === 'string')
                    ? (body.errorMessages as string[])
                    : [];
                const refusal = new ApiError({
                  kind: 'http',
                  method,
                  path: new URL(url).pathname,
                  dispatched: true,
                  status: 401,
                  headers: response.headers,
                  errorMessages: messages,
                });
                if (tier === 'branch') await this.branchFailure(refusal, this.identityGeneration);
                else await this.clearIdentity(messages, renewalCopy);
                cleanup();
                // Preserve only the definitive rejected response across the deliberate auth boundary.
                return new Response(refusalBody, {
                  status: response.status,
                  headers: response.headers,
                });
              }
            }
          } else if (response.status === 403 && tier === 'branch') {
            this.lastClockAt = null;
            this.publish({ recovery: 'Seu acesso precisa ser verificado novamente.' });
            // No renewal or write replay on 403; recheck role/grants after the refused body is delivered.
          }
          return new Proxy(response, {
            get: (target, key) => {
              if (key === 'text')
                return async () => {
                  try {
                    guard();
                    const body = await target.text();
                    guard();
                    if (tier === 'branch' && [400, 403].includes(target.status)) {
                      queueMicrotask(() => {
                        if (scope === this.scopeGeneration && !this.closing)
                          void this.refresh({ selfContext: true, background: true });
                      });
                    }
                    return body;
                  } finally {
                    cleanup();
                  }
                };
              const value = Reflect.get(target, key, target);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
        } catch (error) {
          cleanup();
          throw error;
        }
      },
    });
  }
}
