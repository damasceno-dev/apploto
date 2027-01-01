import { isOperationRecord } from '../data/operations';
import { inOrder } from './in-order';
import type { SessionEngine } from '../session/engine';
import { SessionGateError, SessionSupersededError } from '../session/types';
import { assertDeviceSafe } from './privacy';
import type { DeviceStore } from './ports';

export interface StorageScope {
  readonly userId: string;
  readonly emailKey: string;
  readonly branchId: string;
  readonly generation: number;
}
export type Stored<T> = { status: 'none' } | { status: 'found'; value: T } | { status: 'corrupt' };
export interface RetainedDataReview {
  readonly drafts: number;
  readonly operations: number;
  readonly intents: number;
}
const retainedKind = (key: string) =>
  key === 'loto.navigation.intent.v1'
    ? 'intent'
    : /^loto\.(draft|operation|intent)\.v1:/.exec(key)?.[1];
export class ScopedDeviceStore {
  private tail: Promise<unknown> = Promise.resolve();
  private operationFlights = new Set<string>();
  private maintenance = false;
  private reviews = new WeakMap<
    RetainedDataReview,
    readonly (readonly [string, string | null])[]
  >();
  claimOperation(key: string): (() => void) | null {
    if (this.maintenance || this.operationFlights.has(key)) return null;
    this.operationFlights.add(key);
    return () => this.operationFlights.delete(key);
  }
  constructor(
    readonly storage: DeviceStore,
    private readonly engine: SessionEngine,
    private readonly hash: (email: string) => Promise<string>,
  ) {}
  /** Counts only for the currently verified identity; never lets another employee's input drive shell/logout UI. */
  inspectOwnWork(): Promise<{ readonly drafts: number; readonly operations: number }> {
    return this.exclusive(async () => {
      const user = this.engine.getSnapshot().user;
      if (!user) return { drafts: 0, operations: 0 };
      const emailKey = await this.hash(user.email);
      const keys = await this.storage.getAllKeys();
      const current = this.engine.getSnapshot().user;
      if (current?.userId !== user.userId || current.email !== user.email)
        throw new SessionSupersededError();
      return {
        drafts: keys.filter((key) => key.startsWith(`loto.draft.v1:${user.userId}:${emailKey}:`))
          .length,
        operations: keys.filter((key) =>
          key.startsWith(`loto.operation.v1:${user.userId}:${emailKey}:`),
        ).length,
      };
    });
  }
  /** Review every branch of the UUID, including copies kept under an earlier email hash. */
  reviewDeletion(userId: string) {
    return this.exclusive(async () => {
      const drafts: string[] = [];
      let blocked = this.operationFlights.size > 0;
      for (const key of await this.storage.getAllKeys()) {
        if (key.startsWith(`loto.operation.v1:${userId}:`)) {
          // A retained financial refusal can be edited. Unknown, unreadable and pending
          // records (including day commands) still have to be reconciled.
          try {
            const operation = JSON.parse((await this.storage.getItem(key)) ?? 'null');
            if (
              operation?.userId !== userId ||
              !isOperationRecord(operation.value) ||
              operation.value.everUncertain ||
              operation.value.status === 'pending'
            )
              blocked = true;
          } catch {
            blocked = true;
          }
          continue;
        }
        if (!key.startsWith(`loto.draft.v1:${userId}:`)) continue;
        const record = JSON.parse((await this.storage.getItem(key)) ?? 'null');
        if (
          record?.userId !== userId ||
          !isDeviceDraft(record.value) ||
          record.value.sent !== undefined
        )
          blocked = true;
        const [, , , , resource] = key.split(':');
        const [area, form] = (resource ?? '').split('/');
        const names: Record<string, string> = {
          'ledger/create': 'Nova transação',
          'ledger/plan': 'Plano de cheques',
          'ledger/edit': 'Correção de transação',
          'ledger/payment': 'Pagamento',
          'ledger/safe-deposit': 'Depósito no cofre',
          'admin/client': 'Clientes',
          'admin/operator': 'Operadores',
          'admin/invitation': 'Convites',
          'admin/product': 'Produtos',
          'admin/account': 'Contas',
          'admin/type': 'Tipos de transação',
          'admin/category': 'Categorias',
          'admin/settings': 'Configurações',
          'admin/holidays': 'Feriados',
          'admin/employee': 'Adicionar funcionário',
          'banking/card-provider': 'Credenciadora',
          'banking/card-settlement': 'Liquidação de cartões',
          'banking/fee-evidence': 'Taxas',
          'banking/statement-identity': 'Extrato bancário',
          'people/config': 'Configurações de pessoal',
          'people/hour-bank': 'Banco de horas',
          'people/statement': 'Demonstrativo',
          'people/special-draws': 'Sorteios especiais',
          'day/count': 'Fechamento',
          day: 'Meu turno',
          time: 'Ponto',
          'time-tap': 'Registro de ponto',
          admin: 'Cadastros',
          team: 'Equipe',
          people: 'Gestão de pessoas',
          banking: 'Movimento bancário',
          manager: 'Conferência',
        };
        drafts.push(names[area + '/' + form] ?? names[area ?? ''] ?? 'Formulário da filial');
      }
      if (this.engine.getSnapshot().user?.userId !== userId) throw new SessionSupersededError();
      return { drafts: drafts.sort(), blocked: blocked || this.operationFlights.size > 0 };
    });
  }

  async eraseDeletedUser(userId: string) {
    await Promise.all(
      ['loto.workstation', 'loto.shell.navigation', 'loto.report.ledger-account'].map((line) =>
        inOrder(this.storage, line, async () => undefined),
      ),
    );
    await this.exclusive(async () => {
      for (const key of await this.storage.getAllKeys()) {
        const [kind, owner] = key.split(':');
        if (
          owner === userId &&
          /^loto\.(draft|operation|intent|selection|workstation|shell\.navigation|report\.ledger-account)\.v1$/.test(
            kind ?? '',
          )
        )
          await this.storage.removeItem(key);
      }
    });
  }
  /** Counts only, including quarantined owners; never exposes another person's input. */
  inspectRetainedData(): Promise<RetainedDataReview> {
    return this.exclusive(async () => {
      const keys = (await this.storage.getAllKeys()).filter((key) => retainedKind(key)).sort();
      const entries = await Promise.all(
        keys.map(async (key) => [key, await this.storage.getItem(key)] as const),
      );
      const review = Object.freeze({
        drafts: keys.filter((key) => retainedKind(key) === 'draft').length,
        operations: keys.filter((key) => retainedKind(key) === 'operation').length,
        intents: keys.filter((key) => retainedKind(key) === 'intent').length,
      });
      this.reviews.set(review, entries);
      return review;
    });
  }
  /** Device-owner action: explicitly abandon retained input for ALL users/branches.
   * Operation outcomes are not cancelled/reconciled by erasure. Warn before confirmation;
   * use FinancialOperation.discardAfterReconciliation for ordinary form recovery instead.
   * No TTL silently destroys unresolved input. Credentials/installation markers are excluded.
   */
  discardRetainedData(review: RetainedDataReview, confirmLoss: boolean): Promise<boolean> {
    return this.exclusive(async () => {
      const entries = this.reviews.get(review);
      if (!confirmLoss || !entries) return false;
      if (this.operationFlights.size) throw new Error('Uma operação ainda está em andamento.');
      this.maintenance = true;
      try {
        const keys = (await this.storage.getAllKeys()).filter((key) => retainedKind(key)).sort();
        if (JSON.stringify(keys) !== JSON.stringify(entries.map(([key]) => key)))
          throw new Error('Os dados guardados mudaram. Confira novamente antes de apagar.');
        for (const [key, raw] of entries)
          if ((await this.storage.getItem(key)) !== raw)
            throw new Error('Os dados guardados mudaram. Confira novamente antes de apagar.');
        this.reviews.delete(review);
        for (const [key] of entries) await this.storage.removeItem(key);
        return true;
      } finally {
        this.maintenance = false;
      }
    });
  }
  /**
   * The device scope of the session scope `asked` names: the one current when the job was asked.
   * Refused (`SessionSupersededError`) once the session moved on from it, however long the job waited
   * to run: a job asked in one branch never reads or writes another branch's records.
   */
  async scope(asked: number): Promise<StorageScope> {
    const snapshot = this.engine.getSnapshot();
    if (snapshot.scope !== asked) throw new SessionSupersededError();
    if (
      !['branch', 'offline', 'recovering', 'renewal-unconfirmed', 'storage-error'].includes(
        snapshot.status,
      ) ||
      !snapshot.user ||
      !snapshot.branch
    )
      throw new SessionGateError();
    const emailKey = await this.hash(snapshot.user.email);
    if (this.engine.getSnapshot().scope !== snapshot.scope) throw new SessionSupersededError();
    return {
      userId: snapshot.user.userId,
      emailKey,
      branchId: snapshot.branch.id,
      generation: snapshot.scope,
    };
  }
  assert(scope: StorageScope) {
    const now = this.engine.getSnapshot();
    if (
      now.scope !== scope.generation ||
      !['branch', 'offline', 'recovering', 'renewal-unconfirmed', 'storage-error'].includes(
        now.status,
      ) ||
      now.user?.userId !== scope.userId ||
      now.branch?.id !== scope.branchId
    )
      throw new SessionSupersededError();
  }
  key(kind: 'draft' | 'operation' | 'intent', scope: StorageScope, resource: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9:/._-]{0,199}$/.test(resource) || resource.includes('..'))
      throw new RangeError('Invalid storage resource');
    return `loto.${kind}.v1:${scope.userId}:${scope.emailKey}:${scope.branchId}:${resource}`;
  }
  // A token-provider refusal can outlive its scope. Only undo this exact attempt,
  // never an operation or draft a newer visit has written in the meantime.
  rollbackUnsent(
    scope: StorageScope,
    resource: string,
    attempt: string | null,
    before: string | null,
    mark?: string | null,
  ) {
    return this.exclusive(async () => {
      if (attempt) {
        const operation = this.key('operation', scope, resource);
        const raw = await this.storage.getItem(operation);
        if (!raw || JSON.parse(raw)?.value?.key !== attempt) return;
        if (before === null) await this.storage.removeItem(operation);
        else await this.storage.setItem(operation, before);
      }
      if (!mark) return;
      const key = this.key('draft', scope, resource);
      const record = JSON.parse((await this.storage.getItem(key)) ?? 'null');
      if (
        record?.v !== 1 ||
        record.userId !== scope.userId ||
        record.emailKey !== scope.emailKey ||
        record.branchId !== scope.branchId ||
        record.resource !== resource ||
        !isDeviceDraft(record.value) ||
        record.value.sent !== mark
      )
        return;
      delete record.value.sent;
      await this.storage.setItem(key, JSON.stringify(record));
    });
  }
  /** Serialize read/modify/write and acknowledges; always fail before dispatch on storage error. */
  exclusive<T>(action: () => Promise<T>): Promise<T> {
    const job = this.tail.catch(() => undefined).then(action);
    this.tail = job;
    return job;
  }
  async read<T>(
    kind: 'draft' | 'operation' | 'intent',
    scope: StorageScope,
    resource: string,
    validate: (value: unknown) => value is T,
  ): Promise<Stored<T>> {
    this.assert(scope);
    const raw = await this.storage.getItem(this.key(kind, scope, resource));
    this.assert(scope);
    if (raw === null) return { status: 'none' };
    try {
      const record = JSON.parse(raw) as {
        v?: unknown;
        userId?: unknown;
        emailKey?: unknown;
        branchId?: unknown;
        resource?: unknown;
        value?: unknown;
      };
      if (
        record.v !== 1 ||
        record.userId !== scope.userId ||
        record.emailKey !== scope.emailKey ||
        record.branchId !== scope.branchId ||
        record.resource !== resource ||
        !validate(record.value)
      )
        return { status: 'corrupt' };
      assertDeviceSafe(record.value);
      return { status: 'found', value: record.value };
    } catch {
      return { status: 'corrupt' };
    }
  }
  async write(
    kind: 'draft' | 'operation' | 'intent',
    scope: StorageScope,
    resource: string,
    value: unknown,
  ) {
    this.assert(scope);
    assertDeviceSafe(value);
    await this.storage.setItem(
      this.key(kind, scope, resource),
      JSON.stringify({
        v: 1,
        userId: scope.userId,
        emailKey: scope.emailKey,
        branchId: scope.branchId,
        resource,
        value,
      }),
    );
    this.assert(scope);
  }
}
export interface DeviceDraft<T> {
  readonly revision: string;
  readonly input: T;
  readonly base: unknown;
  /**
   * The text was sent and is not known to be refused: whether the server registered it is known
   * there, not here, so it is never offered as unsent. Absent: never sent, or refused, or never left.
   */
  readonly sent?: string;
}
const isDeviceDraft = (value: unknown): value is DeviceDraft<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as DeviceDraft<unknown>).revision === 'string' &&
  ['undefined', 'string'].includes(typeof (value as DeviceDraft<unknown>).sent);
export class DeviceDraftStore {
  constructor(
    private readonly store: ScopedDeviceStore,
    private readonly uuid: () => string,
  ) {}
  async save<T>(
    scope: StorageScope,
    resource: string,
    input: T,
    base: unknown,
    sent?: string,
  ): Promise<DeviceDraft<T>> {
    const draft: DeviceDraft<T> = {
      revision: this.uuid(),
      input: JSON.parse(JSON.stringify(input)) as T,
      base,
      ...(sent ? { sent } : {}),
    };
    assertDeviceSafe(input);
    assertDeviceSafe(base);
    await this.store.exclusive(() => this.store.write('draft', scope, resource, draft));
    return draft;
  }
  /**
   * Right before a write leaves: its text is kept marked as sent by the send `sent` names or, when the
   * device may not keep it or could not write it, nothing of this form stays (null). Either way no
   * unsent copy of what is sent is left to be offered and sent again. It throws, and nothing may be
   * sent, when neither held.
   */
  async seal<T>(
    scope: StorageScope,
    resource: string,
    input: T,
    base: unknown,
    sent: string,
  ): Promise<DeviceDraft<T> | null> {
    try {
      return await this.save(scope, resource, input, base, sent);
    } catch {
      await this.store.exclusive(async () => {
        this.store.assert(scope);
        await this.store.storage.removeItem(this.store.key('draft', scope, resource));
        this.store.assert(scope);
      });
      return null;
    }
  }
  /**
   * A visit's text, written only over nothing or over `over` (what this visit itself wrote last):
   * another visit's text found in its place, or a copy that cannot be read or validated, stays as it is
   * ('taken'), until the person restores, reads again or discards it.
   */
  async keepOver<T>(
    scope: StorageScope,
    resource: string,
    input: T,
    base: unknown,
    over: string | null,
    sent?: string,
  ): Promise<{ status: 'kept'; draft: DeviceDraft<T> } | { status: 'taken' }> {
    const draft: DeviceDraft<T> = {
      revision: this.uuid(),
      input: JSON.parse(JSON.stringify(input)) as T,
      base,
      ...(sent ? { sent } : {}),
    };
    assertDeviceSafe(input);
    assertDeviceSafe(base);
    return this.store.exclusive(async () => {
      if (await this.another(scope, resource, over)) return { status: 'taken' as const };
      await this.store.write('draft', scope, resource, draft);
      return { status: 'kept' as const, draft };
    });
  }
  /**
   * `seal`, for a visit that writes only over its own text (`keepOver`): another visit's text in its
   * place stays as it is, and what is sent is kept on the screen only ('taken').
   */
  async sealOver<T>(
    scope: StorageScope,
    resource: string,
    input: T,
    base: unknown,
    over: string | null,
    sent: string,
  ): Promise<{ status: 'kept'; draft: DeviceDraft<T> | null } | { status: 'taken' }> {
    try {
      return await this.keepOver(scope, resource, input, base, over, sent);
    } catch {
      return this.store.exclusive(async () => {
        if (await this.another(scope, resource, over)) return { status: 'taken' as const };
        this.store.assert(scope);
        await this.store.storage.removeItem(this.store.key('draft', scope, resource));
        this.store.assert(scope);
        return { status: 'kept' as const, draft: null };
      });
    }
  }
  /**
   * Whether the device holds, for this form, a text this visit did not write (`over`). One that cannot
   * be read or validated counts: what is there is not known, so it is not written over.
   */
  private async another(scope: StorageScope, resource: string, over: string | null) {
    const found = await this.store.read('draft', scope, resource, isDeviceDraft);
    if (found.status === 'none') return false;
    return found.status === 'corrupt' || found.value.revision !== over;
  }
  /**
   * The person gave up a copy of this form's text that could not be read or validated: it goes, unless
   * what is there now reads as a text of this form ('readable', to be offered instead).
   */
  discardUnreadable(
    scope: StorageScope,
    resource: string,
    readable: (value: unknown) => boolean,
  ): Promise<'gone' | 'readable'> {
    return this.store.exclusive(async () => {
      const found = await this.store.read('draft', scope, resource, isDeviceDraft);
      if (found.status === 'none') return 'gone' as const;
      if (found.status === 'found' && readable(found.value.input) && 'base' in found.value)
        return 'readable' as const;
      this.store.assert(scope);
      await this.store.storage.removeItem(this.store.key('draft', scope, resource));
      this.store.assert(scope);
      return 'gone' as const;
    });
  }
  /**
   * The write was registered: its text goes, whether the device holds the revision marked as sent or a
   * copy with the same values (typed back after another change). True: it was there and is gone.
   */
  forgetSent(
    scope: StorageScope,
    resource: string,
    sent: { revision: string | null; input: string },
  ) {
    return this.store.exclusive(async () => {
      const found = await this.store.read('draft', scope, resource, isDeviceDraft);
      if (found.status !== 'found') return false;
      const { revision, input } = found.value;
      if (revision !== sent.revision && JSON.stringify(input) !== sent.input) return false;
      this.store.assert(scope);
      await this.store.storage.removeItem(this.store.key('draft', scope, resource));
      this.store.assert(scope);
      return true;
    });
  }
  /**
   * A form's operation was registered (by any attempt, from any visit): the text marked as sent by
   * that operation's send (`sent`) goes. A text marked by another send, or not marked, stays.
   */
  forgetMarked(scope: StorageScope, resource: string, sent: string) {
    return this.store.exclusive(async () => {
      const found = await this.store.read('draft', scope, resource, isDeviceDraft);
      if (found.status !== 'found' || found.value.sent !== sent) return false;
      this.store.assert(scope);
      await this.store.storage.removeItem(this.store.key('draft', scope, resource));
      this.store.assert(scope);
      return true;
    });
  }
  /** A form's operation was found not registered: the text its send marked is unsent again. */
  unmarkMarked(scope: StorageScope, resource: string, sent: string) {
    return this.store.exclusive(async () => {
      const found = await this.store.read('draft', scope, resource, isDeviceDraft);
      if (found.status !== 'found' || found.value.sent !== sent) return;
      const { revision, input, base } = found.value;
      await this.store.write('draft', scope, resource, { revision, input, base });
    });
  }
  /** The write was refused, or never left: its text is unsent again, unless another one took its place. */
  unseal(scope: StorageScope, resource: string, revision: string) {
    return this.store.exclusive(async () => {
      const found = await this.store.read('draft', scope, resource, isDeviceDraft);
      if (found.status !== 'found' || found.value.revision !== revision || !found.value.sent)
        return;
      const { revision: same, input, base } = found.value;
      await this.store.write('draft', scope, resource, { revision: same, input, base });
    });
  }
  async restore<T>(
    scope: StorageScope,
    resource: string,
    validate: (value: unknown) => value is T,
    recheck: () => Promise<boolean>,
  ): Promise<Stored<DeviceDraft<T>>> {
    this.store.assert(scope);
    if (!(await recheck()))
      throw new SessionGateError('Seu acesso a este registro precisa ser verificado novamente.');
    this.store.assert(scope);
    return this.store.read(
      'draft',
      scope,
      resource,
      (value): value is DeviceDraft<T> =>
        isDeviceDraft(value) && validate(value.input) && 'base' in value,
    );
  }
  /**
   * A saved older snapshot cannot delete input edited while that save was in flight. True: this
   * revision was on the device and is gone now.
   */
  acknowledge(scope: StorageScope, resource: string, revision: string) {
    return this.store.exclusive(async () => {
      const found = await this.store.read('draft', scope, resource, isDeviceDraft);
      if (found.status !== 'found' || found.value.revision !== revision) return false;
      this.store.assert(scope);
      await this.store.storage.removeItem(this.store.key('draft', scope, resource));
      this.store.assert(scope);
      return true;
    });
  }
}
