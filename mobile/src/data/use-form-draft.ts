import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '../session/provider';
import { secureUuid } from '../storage/native';
import { DevicePrivacyError } from '../storage/privacy';
import { flight, useLandings, useOnTheWay, type SentText } from './sent-text';
import { settled, slotOf, type News } from './draft-slot';
import { useLeaveSource } from '../shell/leave';
import { SessionSupersededError } from '../session/types';
import type {
  DeviceDraft,
  DeviceDraftStore,
  ScopedDeviceStore,
  StorageScope,
} from '../storage/scoped';

const UNKEPT =
  'Não foi possível guardar as alterações neste dispositivo. Mantenha esta tela aberta.';
const INVALID = 'O texto guardado neste dispositivo não pôde ser validado.';
const UNREAD = 'Não foi possível ler o que está guardado neste dispositivo.';

/** What is known of a form's device copy: being read, read, not readable now, or not this form's text. */
type Device = 'reading' | 'read' | 'unread' | 'invalid';
/** Nothing is offered any more. */
const none = { offered: null, sent: false, revision: null } as const;

export interface FormDraft<T> {
  /** What an earlier visit left, offered once this person's access was checked again. */
  readonly offered: T | null;
  /**
   * What is offered was sent, and whether it was registered is known on the server, not here: it is
   * taken back only once the person checked it was not.
   */
  readonly sent: boolean;
  /** The device is being read, or the access to what it holds is being checked. */
  readonly reading: boolean;
  /**
   * What an earlier visit left is not known yet, waits for the person, or could not be read: a form
   * that started now would be kept over it.
   */
  readonly undecided: boolean;
  /** Why what is typed is not on the device, or what is there was not read, in words (null: neither). */
  readonly problem: string | null;
  /** Reads the device again after it could not be read or validated (null: it was read). */
  readonly reread: (() => void) | null;
  /** What is there could not be validated as a text of this form: it stays until read again or discarded. */
  readonly invalid: boolean;
  /**
   * The person gave up the copy that could not be validated: it goes, unless what is there now reads as
   * a text of this form, which is offered instead.
   */
  readonly discardUnreadable: () => void;
  /** Keeps what is typed now (by `owner`, when a screen has several forms), as it changes. */
  readonly keep: (input: T, owner?: object | null) => void;
  /** The form was given up: what this visit kept is forgotten. */
  readonly drop: () => void;
  /** It was registered, or the person gave the kept text up: whatever is on the device is forgotten. */
  readonly forget: () => void;
  /**
   * The write of `owner` was confirmed (null: one that an earlier visit left unknown). Its text is
   * forgotten, and so is an earlier visit's; what another form of this visit typed meanwhile stays.
   */
  readonly registered: (owner: object | null) => void;
  /** The offer was taken into the form. */
  readonly taken: () => void;
  /** Nothing of this form can be taken back now: a request is on the way, or its outcome is not read here yet. */
  readonly held: boolean;
  /**
   * What a command does with `input` (typed by `owner`) on the device around the write it sends.
   * Taken when called: a change made after it is newer than what is sent.
   */
  readonly sending: (input: T, owner?: object | null) => SentText;
}

const isDraft = (value: unknown): value is DeviceDraft<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as DeviceDraft<unknown>).revision === 'string';

/** What a form asked of its device copy, done in the order asked. */
type Job<T> =
  | { readonly kind: 'keep'; readonly input: T; readonly at: number }
  | {
      readonly kind: 'seal';
      readonly input: T;
      /** The last change asked for when the request's text was taken. */
      readonly at: number;
      /** The send's id, which its mark carries. */
      readonly id: string;
      readonly done: (sealed: boolean) => void;
    }
  | { readonly kind: 'remove'; what: 'kept' | 'any' }
  /** What could not be read or validated goes, unless it reads as a text of this form now. */
  | { readonly kind: 'drop-unreadable'; readonly readable: (value: unknown) => boolean }
  | { readonly kind: 'unseal' | 'sent-gone' }
  /** Runs once everything asked before it was done (or dropped with its session). */
  | { readonly kind: 'then'; readonly run: () => void };

/**
 * One form's device copy in one session scope: one job at a time, in the order asked, the latest input
 * of a run of changes, and a removal never undone by a late save, so no text that was registered or
 * given up comes back. What it was asked to keep is kept even after the screen was left. A text sent
 * from it is marked as sent first (and nothing is sent if it cannot be): until its refusal is known it
 * is never offered as unsent, even when what is on the device cannot be removed once it is registered.
 * A change made after the text was taken is newer than it, and is never written over.
 */
class DraftQueue<T> {
  private jobs: Job<T>[] = [];
  private kept: string | null = null;
  /** How many changes were asked for, the last of them that is on the device, and its values. */
  private asked = 0;
  private landed = 0;
  private landedJson: string | null = null;
  /** What this visit sent, as typed, until its refusal is known: kept again, it stays marked as sent. */
  private sent: string | null = null;
  /** The id of the send that marked it. */
  private sentId: string | null = null;
  /** The revision that holds it on the device (null: none). */
  private sealed: string | null = null;
  /** Whose text this visit put on the device (null: none of it, what is there is an earlier visit's). */
  private owner: object | null = null;
  private running = false;
  private left = false;
  /** The text an earlier visit left, as this one found it. */
  private found: string | null = null;
  /** The last change whose keep ran (kept or failed), and the last one that could not be kept. */
  private done = 0;
  private failedAt = 0;
  /** The changes asked up to this count were registered, removed or given up. */
  private settledAt = 0;
  /** The last change asked when the text being sent was taken. */
  private sentAt = 0;
  private report: (problem: string | null) => void = () => undefined;
  private watcher: () => void = () => undefined;
  constructor(
    private readonly store: ScopedDeviceStore,
    private readonly drafts: DeviceDraftStore,
    private readonly resource: string,
    private readonly scope: number,
  ) {}
  /** Who hears whether the device kept the input, while the form is on screen. */
  listen(report: (problem: string | null) => void) {
    this.report = report;
    this.left = false;
    return () => {
      this.report = () => undefined;
      this.left = true;
    };
  }
  finds(revision: string) {
    this.found = revision;
  }
  /** Who hears when what is only on the screen may have changed (`onlyHere`). */
  watch(hear: () => void) {
    this.watcher = hear;
    hear();
    return () => {
      this.watcher = () => undefined;
    };
  }
  /**
   * What was typed last and was not registered, removed or given up is only on the screen: its keep is
   * still to run, or it could not be kept (and nothing typed after it was).
   */
  onlyHere() {
    return (
      this.asked > Math.max(this.done, this.settledAt) ||
      this.failedAt > Math.max(this.landed, this.settledAt)
    );
  }
  /** The person gave up what is only on the screen when leaving it: what this visit kept goes too. */
  giveUp() {
    this.remove('kept');
  }
  /** Drops the changes still waiting: a later job supersedes them. */
  private trim() {
    while (this.jobs.at(-1)?.kind === 'keep') this.jobs.pop();
  }
  keep(input: T, owner: object | null = null) {
    this.owner = owner ?? this;
    this.trim();
    this.jobs.push({ kind: 'keep', input, at: ++this.asked });
    this.watcher();
    this.pump();
  }
  /** Where a request's text is taken: what is asked for after it is newer. */
  taking() {
    return this.asked;
  }
  /**
   * `kept`: only what this visit kept. `any`: the text this visit kept or found or, while it is on
   * screen, whatever text of this form is there. A copy that cannot be read or validated stays.
   */
  remove(what: 'kept' | 'any') {
    this.owner = null;
    // What was asked so far was registered or given up: none of it is missing from the device.
    this.settledAt = this.asked;
    this.trim();
    const last = this.jobs.at(-1);
    if (last?.kind === 'remove') last.what = last.what === 'any' ? 'any' : what;
    else this.jobs.push({ kind: 'remove', what });
    this.pump();
  }
  /** The person gave up a copy that could not be read or validated (see `discardUnreadable`). */
  dropUnreadable(readable: (value: unknown) => boolean) {
    this.owner = null;
    this.jobs.push({ kind: 'drop-unreadable', readable });
    this.pump();
  }
  registered(owner: object | null) {
    const others = this.owner !== null && this.owner !== owner;
    if (!others) this.remove('any');
    return !others;
  }
  /**
   * Right before `input` (taken at `at`) is sent; false: it could not be marked, and nothing may be
   * sent. What is still waiting to be kept goes first, in order: it is this text, or another one.
   */
  seal(input: T, owner: object | null, at: number, id: string): Promise<boolean> {
    this.owner = owner ?? this;
    return new Promise((done) => {
      this.jobs.push({ kind: 'seal', input, at, id, done });
      this.pump();
    });
  }
  /** What was sent was refused, or never left: it is unsent again. */
  unseal() {
    this.jobs.push({ kind: 'unseal' });
    this.pump();
  }
  /** What was sent was registered: it goes from the device, unless another text took its place. */
  sentGone() {
    this.jobs.push({ kind: 'sent-gone' });
    this.pump();
  }
  /** `run`, after everything asked before it. */
  then(run: () => void) {
    this.jobs.push({ kind: 'then', run });
    this.pump();
  }
  private pump() {
    if (this.running) return;
    this.running = true;
    // After what an earlier visit of the same form is still keeping, never over it.
    const slot = slotOf(this.store, this.resource);
    const job: Promise<void> = this.drain(slot.job).then(() => {
      if (slot.job === job) slot.job = null;
    });
    slot.job = job;
  }
  private async drain(earlier: Promise<void> | null) {
    await earlier;
    for (let job = this.jobs.shift(); job; job = this.jobs.shift()) {
      if (job.kind === 'then') {
        job.run();
        continue;
      }
      try {
        // Only in the session it was typed in (`store.scope`): what was typed in another session is
        // not written into this one, nor sent from it.
        const storage = await this.store.scope(this.scope).catch((error: unknown) => {
          if (error instanceof SessionSupersededError) return null;
          throw error;
        });
        if (!storage) {
          for (const left of [job, ...this.jobs]) {
            if (left.kind === 'seal') left.done(false);
            if (left.kind === 'then') left.run();
          }
          this.jobs = [];
          // What was typed in that session stays out of every other one, by design.
          this.settledAt = this.asked;
          this.watcher();
          break;
        }
        this.report(await this.run(storage, job));
        if (job.kind === 'keep') this.done = Math.max(this.done, job.at);
      } catch (error) {
        if (job.kind === 'seal') job.done(false);
        // What the person gave up when leaving (or what registered since) is not missing from the
        // device: nothing is said of it (a send that cannot go says so itself). A copy the person asked
        // to discard that could not go is said.
        const givenUp =
          job.kind === 'keep' || job.kind === 'seal'
            ? job.at <= this.settledAt
            : job.kind !== 'drop-unreadable' && this.asked <= this.settledAt;
        if (job.kind === 'keep') {
          this.done = Math.max(this.done, job.at);
          if (!givenUp) this.failedAt = job.at;
        }
        // What the person gave up when leaving is not missing from the device.
        if (!givenUp) this.report(error instanceof DevicePrivacyError ? error.message : UNKEPT);
      }
      this.watcher();
    }
    this.running = false;
  }
  /** Does one job; what the person should know of it, in words (null: it was done). */
  private async run(storage: StorageScope, job: Job<T>): Promise<string | null> {
    const tell = (news: News, revision: string) =>
      slotOf(this.store, this.resource).tell.forEach((hear) => hear(news, revision));
    switch (job.kind) {
      case 'keep': {
        // The very text that was sent, kept again (an effect, a re-render), is still a sent one.
        const sent = this.sent !== null && JSON.stringify(job.input) === this.sent;
        const draft = await this.drafts.save(
          storage,
          this.resource,
          job.input,
          null,
          sent ? (this.sentId ?? undefined) : undefined,
        );
        this.kept = draft.revision;
        this.landed = Math.max(this.landed, job.at);
        this.landedJson = JSON.stringify(job.input);
        if (sent) this.sealed = draft.revision;
        return null;
      }
      case 'seal': {
        this.sent = JSON.stringify(job.input);
        this.sentId = job.id;
        this.sentAt = job.at;
        // A change made after the text was taken is on the device: it is newer, and it stays, unless
        // its values are the ones sent (typed back after another change): then it is the text sent.
        if (this.landed > job.at && this.landedJson !== this.sent) {
          this.sealed = null;
          job.done(true);
          return null;
        }
        const draft = await this.drafts.seal(storage, this.resource, job.input, null, job.id);
        this.kept = draft?.revision ?? null;
        this.sealed = draft?.revision ?? null;
        // Not kept, and nothing of this form is on the device: what is on screen is the only copy,
        // unless the person gave it up when leaving.
        if (!draft) this.failedAt = Math.max(this.failedAt, job.at);
        job.done(true);
        return draft || job.at <= this.settledAt ? null : UNKEPT;
      }
      case 'unseal': {
        const sealed = this.sealed;
        if (sealed) await this.drafts.unseal(storage, this.resource, sealed);
        this.sent = null;
        this.sealed = null;
        if (sealed) tell('unsent', sealed);
        return null;
      }
      case 'sent-gone': {
        // It was registered: what was typed up to it is not missing from the device.
        this.settledAt = Math.max(this.settledAt, this.sentAt);
        const sealed = this.sealed;
        const gone = this.sent
          ? await this.drafts.forgetSent(storage, this.resource, {
              revision: sealed,
              input: this.sent,
            })
          : false;
        if (gone) tell('gone', sealed ?? '');
        this.sent = null;
        this.sealed = null;
        return null;
      }
      case 'remove':
        await this.clear(storage, job.what);
        this.sent = null;
        this.sealed = null;
        return null;
      case 'drop-unreadable':
        if ((await this.drafts.discardUnreadable(storage, this.resource, job.readable)) === 'gone')
          this.kept = null;
        return null;
      case 'then':
        job.run();
        return null;
    }
  }
  private async clear(storage: StorageScope, what: 'kept' | 'any') {
    const found = await this.store.read('draft', storage, this.resource, isDraft);
    if (found.status === 'found') {
      const { revision } = found.value;
      // A visit already left (its write was confirmed late) removes its own text, never a later one's.
      const own = revision === this.kept || revision === this.found;
      if (
        (what === 'kept' ? revision === this.kept : own || !this.left) &&
        (await this.drafts.acknowledge(storage, this.resource, revision))
      )
        slotOf(this.store, this.resource).tell.forEach((hear) => hear('gone', revision));
    }
    // What cannot be read or validated stays: whose text it is cannot be known, so it is not removed
    // here. A visit that reads it holds it, and only the person discards it (`discardUnreadable`).
    this.kept = null;
  }
}

/**
 * One form's typed input, kept on the device as it changes (for the verified person, branch and
 * form), so that neither leaving the screen nor the app being closed loses it. A form opened later
 * offers it for review; the person decides, and nothing is sent by restoring.
 */
export function useFormDraft<T>(
  resource: string,
  validate: (value: unknown) => value is T,
  allowed: () => boolean,
): FormDraft<T> {
  const { store, drafts, engine, snapshot } = useSession();
  const scope = snapshot.scope;
  const owner = `${resource}:${scope}`;
  type State = {
    readonly owner: string;
    readonly device: Device;
    readonly offered: T | null;
    /** The offered text was sent; `revision` is where it is on the device. */
    readonly sent: boolean;
    readonly revision: string | null;
    readonly problem: string | null;
  };
  const [state, setState] = useState<State>({
    owner,
    device: 'reading',
    offered: null,
    sent: false,
    revision: null,
    problem: null,
  });
  const [attempt, setAttempt] = useState(0);
  // What belongs to another form or session, and only arrives now, changes nothing of this one.
  const shown = useRef(owner);
  useEffect(() => {
    shown.current = owner;
  }, [owner]);
  const permitted = useRef(allowed);
  useEffect(() => {
    permitted.current = allowed;
  }, [allowed]);
  const patch = useCallback(
    (next: Partial<Omit<State, 'owner'>> | ((now: State) => Partial<Omit<State, 'owner'>>)) => {
      if (shown.current !== owner) return;
      setState((was) => {
        const now: State =
          was.owner === owner
            ? was
            : {
                owner,
                device: 'reading',
                offered: null,
                sent: false,
                revision: null,
                problem: null,
              };
        return { ...now, ...(typeof next === 'function' ? next(now) : next) };
      });
    },
    [owner],
  );

  const queue = useMemo(
    () => new DraftQueue<T>(store, drafts, resource, scope),
    [store, drafts, resource, scope],
  );
  useEffect(() => queue.listen((problem) => patch({ problem })), [queue, patch]);
  // Leaving the screen waits for what is typed to be kept, or asks the person (`useLeaveSource`).
  const [leaving, setLeaving] = useState(false);
  useEffect(() => queue.watch(() => setLeaving(queue.onlyHere())), [queue]);
  useLeaveSource(
    {
      onlyHere: () => queue.onlyHere(),
      settle: () => settled(store, resource),
      giveUp: () => {
        queue.giveUp();
        // Nothing given up is missing from the device: a warning that it was not kept goes.
        patch((now) => (now.problem === UNKEPT ? { problem: null } : {}));
      },
    },
    leaving,
  );
  useEffect(() => {
    const { tell } = slotOf(store, resource);
    const hear = (news: News, revision: string) =>
      // What an earlier visit sent and was refused since is offered as the unsent text it is.
      patch((now) => (news === 'gone' ? none : now.revision === revision ? { sent: false } : {}));
    tell.add(hear);
    return () => {
      tell.delete(hear);
    };
  }, [store, resource, patch]);
  // Reads of the device run in order: the last one's result is what stays.
  const reading = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let active = true;
    reading.current = (async () => {
      await settled(store, resource);
      const storage = await store.scope(scope);
      // Nothing kept, nothing to check: the access is verified again only to offer what there is.
      const found = await store.read('draft', storage, resource, isDraft);
      if (!active) return;
      if (found.status === 'none') {
        patch({ device: 'read' });
        return;
      }
      const restored = await drafts.restore(storage, resource, validate, async () => {
        await engine.verifyEntry();
        return engine.getSnapshot().scope === storage.generation && permitted.current();
      });
      if (!active) return;
      if (restored.status === 'found') {
        const { revision, input, sent } = restored.value;
        queue.finds(revision);
        patch({ device: 'read', offered: input, sent: sent !== undefined, revision });
      }
      if (restored.status === 'corrupt') patch({ device: 'invalid', problem: INVALID });
      if (restored.status === 'none') patch({ device: 'read' });
    })().catch(() => {
      if (active) patch({ device: 'unread', problem: UNREAD });
    });
    return () => {
      active = false;
    };
    // The validator is a stable module function; what there is gets offered once per form and scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, drafts, engine, queue, resource, scope, attempt]);
  const current = state.owner === owner;
  const offered = current ? state.offered : null;
  const flying = useOnTheWay(engine, resource);
  const landings = useLandings(engine, resource);
  /** The count of landings after which what is offered here was last read from the device. */
  const [readAt, setReadAt] = useState(landings);
  // A request of this form came back: what is offered here is read again from the device, where the
  // request left it, and it stays held until that read is in.
  useEffect(() => {
    if (flying || readAt === landings) return;
    const at = landings;
    let active = true;
    reading.current = reading.current.then(async () => {
      let found: DeviceDraft<T> | null = null;
      let unread = false;
      let corrupt = false;
      try {
        await settled(store, resource);
        const storage = await store.scope(scope);
        const read = await drafts.restore(storage, resource, validate, async () => true);
        found = read.status === 'found' ? read.value : null;
        corrupt = read.status === 'corrupt';
      } catch {
        unread = true;
      }
      if (!active) return;
      if (found) queue.finds(found.revision);
      patch((now) =>
        now.offered === null
          ? {}
          : unread
            ? // Not read again: what it offered is not offered, and nothing starts over it until
              // the device is read ("Ler de novo").
              { device: 'unread', problem: UNREAD, ...none }
            : corrupt
              ? // Read, but not as a text of this form: nothing starts over it until it is read
                // again or the person discards it.
                { device: 'invalid', problem: INVALID, ...none }
              : found
                ? { offered: found.input, sent: found.sent !== undefined, revision: found.revision }
                : none,
      );
      setReadAt(at);
    });
    return () => {
      active = false;
    };
    // The validator is a stable module function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flying, landings, readAt, store, drafts, queue, resource, patch, scope]);
  const device = current ? state.device : 'reading';
  const reread = useCallback(() => {
    patch({ device: 'reading', problem: null });
    setAttempt((n) => n + 1);
  }, [patch]);
  return {
    offered,
    sent: offered !== null && state.sent,
    reading: device === 'reading',
    undecided: device !== 'read' || offered !== null,
    problem: current ? state.problem : null,
    reread: device === 'unread' || device === 'invalid' ? reread : null,
    invalid: device === 'invalid',
    discardUnreadable: useCallback(() => {
      patch({ device: 'reading', problem: null, ...none });
      queue.dropUnreadable(validate);
      // Then what is there is read again: nothing, or a text of this form, offered.
      queue.then(() => setAttempt((n) => n + 1));
    }, [queue, patch, validate]),
    keep: useCallback((input: T, owner?: object | null) => queue.keep(input, owner), [queue]),
    drop: useCallback(() => queue.remove('kept'), [queue]),
    forget: useCallback(() => {
      patch({ device: 'read', problem: null, ...none });
      queue.remove('any');
    }, [queue, patch]),
    registered: useCallback(
      (owner: object | null) => {
        if (queue.registered(owner)) patch(none);
      },
      [queue, patch],
    ),
    taken: useCallback(() => patch(none), [patch]),
    held: flying || readAt !== landings,
    sending: useCallback(
      (input: T, owner?: object | null): SentText => {
        const at = queue.taking();
        const flown = flight(engine, resource);
        const id = secureUuid();
        return {
          id,
          seal: () => queue.seal(input, owner ?? null, at, id),
          depart: flown.depart,
          // It lands once what it left on the device is settled: an open visit reads that.
          land: () => queue.then(flown.land),
          unseal: () => queue.unseal(),
          forget: () => queue.sentGone(),
        };
      },
      [queue, engine, resource],
    ),
  };
}

/**
 * Form state whose latest value is at hand outside a render, so that what is kept on the device is
 * exactly what the person sees, however many changes a single event makes.
 */
export function useLatestState<T>(
  initial: T | (() => T),
): readonly [T, (update: T | ((now: T) => T)) => T] {
  const [value, setValue] = useState(initial);
  const latest = useRef(value);
  const set = useCallback((update: T | ((now: T) => T)) => {
    const next = typeof update === 'function' ? (update as (now: T) => T)(latest.current) : update;
    latest.current = next;
    setValue(next);
    return next;
  }, []);
  return [value, set] as const;
}
