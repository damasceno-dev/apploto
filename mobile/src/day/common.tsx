import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '@loto/api';
import { formatDate, formatInstantTime, formatInstant, parseCalendarDate } from '@loto/core';
import { outcomeUnknown } from '@/data/failures';
import {
  flight as formFlight,
  readableReceipt,
  UnreadableReceiptError,
  UnsealedError,
  type SentText,
} from '@/data/sent-text';
import { useSession } from '@/session/provider';
import { SessionGateError } from '@/session/types';
import { secureUuid } from '@/storage/native';
import { DevicePrivacyError } from '@/storage/privacy';
import type { ScopedDeviceStore, StorageScope } from '@/storage/scoped';
import { Button, Checkbox, Notice, Radio, RadioGroup, UncertainNotice } from '@/ui';
import { errorMessages } from '@/time/common';
import { deviceZone } from './contracts';

export { errorMessages };
export { useTimeReadsAllowed as useDayReads } from '@/time/common';

export const businessDate = (date: string) =>
  parseCalendarDate(date.slice(0, 10)) ? formatDate(date.slice(0, 10) as never) : date;
export const auditTime = (instant: string | null | undefined) =>
  instant ? formatInstantTime(instant, deviceZone()) : null;
export const auditInstant = (instant: string | null | undefined) =>
  instant ? formatInstant(instant, deviceZone()) : null;

/** A command's request, sent with a client bound to the authority its intent belongs to. */
export type CommandSend<T = unknown> = (key: string, client: ApiClient) => Promise<T>;

/**
 * Opt-in durability for an editor's unresolved write (the People editors). The unconfirmed
 * request's fingerprint and key are kept in scoped device storage, so a recreated screen finds the
 * same intent again and verifies it with the identical request and key instead of a new one.
 */
export interface DurableCommand {
  /** Scoped device-storage resource of this editor's unresolved write. */
  readonly resource: string;
  /** Rebuilds the identical request from a stored fingerprint; null when it is not this editor's. */
  readonly resend: (fingerprint: string) => CommandSend | null;
  /** What a verification confirmed after the screen was recreated does (reread, receipt). */
  readonly recovered: (value: unknown, fingerprint: string) => Promise<void> | void;
}
/**
 * A durable write's device record: written before its first send (nothing is sent without it) and
 * removed only by a confirmed response, by a first attempt the server refused outright, or by an
 * explicit reconciliation.
 */
interface HeldRecord {
  readonly fingerprint: string;
  readonly key: string;
  /** The server's time when the request was first sent (null or absent: not known). */
  readonly firstServerMs?: number | null;
}
const isHeldRecord = (value: unknown): value is HeldRecord =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as HeldRecord).fingerprint === 'string' &&
  typeof (value as HeldRecord).key === 'string' &&
  ((value as HeldRecord).firstServerMs === undefined ||
    (value as HeldRecord).firstServerMs === null ||
    Number.isFinite((value as HeldRecord).firstServerMs));
/**
 * The server replays an idempotency key for 24 hours. A verification goes out only while the first
 * send is less than 23 hours old by the server's own clock; later, or without that time, a resend
 * could be applied as a new write, so only an explicit reconciliation can end the write.
 */
const REPLAY_WINDOW_MS = 23 * 60 * 60 * 1000;
const outsideReplayWindow = (first: number | null, now: number | null) =>
  first === null || now === null || now < first || now - first >= REPLAY_WINDOW_MS;
interface Intent {
  readonly fingerprint: string;
  readonly key: string;
  /** Null: a stored request this screen cannot rebuild (only a reconciliation can end it). */
  readonly send: CommandSend | null;
  readonly accept: (value: unknown) => Promise<void> | void;
  /** The session scope (user, branch and role) the intent belongs to; it is never sent in another. */
  readonly scope: number;
  /** Where a durable intent's device record lives. */
  readonly storage: StorageScope | null;
  /** Once its outcome was unknown, only a confirmed response or a reconciliation ends it. */
  readonly everUncertain: boolean;
  readonly firstServerMs: number | null;
  /** The text it was sent from, on the device (see `SentText`): absent when the form keeps none. */
  readonly text?: SentText;
}
/** How a durable write ended. `other`: nothing was sent, or its outcome is not known. */
type Ended =
  | { readonly kind: 'confirmed'; readonly value: unknown; readonly fingerprint: string }
  | { readonly kind: 'refused'; readonly failure: unknown }
  | { readonly kind: 'other' };
/**
 * The durable writes still on the way, by editor and session scope: a screen opened again before the
 * answer waits for that same answer instead of calling the outcome unknown.
 */
const onTheWay = new WeakMap<ScopedDeviceStore, Map<string, Promise<Ended>>>();
const writesOf = (store: ScopedDeviceStore) => {
  const writes = onTheWay.get(store) ?? new Map<string, Promise<Ended>>();
  onTheWay.set(store, writes);
  return writes;
};
/** What the person found in the history before discarding an unresolved write. */
export type Reconciled = 'confirmed' | 'not-executed';

/**
 * One session command (Start, Conferir, Recontar, Submit, Passar o caixa, …). Never replayed on its
 * own. Idempotent endpoints get one key per logical intent, held in memory (and, with `durable`, in
 * scoped device storage): an explicit retry after an unconfirmed outcome resends the identical
 * request and key; any different request while that outcome is unknown is refused. An intent
 * belongs to the session scope it was created in: it is sent only with a client bound to that
 * scope before anything asynchronous, and the scope is checked again right before the request
 * leaves. A fresh read never resolves an unknown outcome — only the identical verification does —
 * while it does settle a refusal or a confirmed write whose local check failed. A confirmed result
 * is kept even if the follow-up read fails, and the same command is not sendable again. A write
 * stays unresolved through a refused verification (the server can refuse a retry before it looks the
 * key up); a durable one also outside the replay window, where only an explicit reconciliation ends
 * it. A
 * durable request whose record the device could not keep is not sent (`unsaved`), nor is a request
 * whose text could not be marked as sent on the device.
 */
export function useDayCommand(durable?: DurableCommand) {
  const { engine, snapshot, store } = useSession();
  const flight = useRef(false);
  const held = useRef<Intent | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [uncertain, setUncertainState] = useState(false);
  const unresolved = useRef(false);
  const setUncertain = useCallback((value: boolean) => {
    unresolved.current = value;
    setUncertainState(value);
  }, []);
  const [reconcileNeeded, setReconcileState] = useState(false);
  const reconciling = useRef(false);
  const setReconcile = useCallback((value: boolean) => {
    reconciling.current = value;
    setReconcileState(value);
  }, []);
  const [postWriteError, setPostWriteError] = useState<unknown>(null);
  /** Why the last durable request was not sent: the device could not keep its record. */
  const [unsaved, setUnsaved] = useState<unknown>(null);
  /** The session paused after the record was kept and before the request left: nothing was sent. */
  const [stopped, setStopped] = useState(false);
  /** A write an earlier visit of this editor sent: still on the way, or refused since. */
  const [earlier, setEarlier] = useState<'on-the-way' | 'refused' | null>(null);
  const scope = snapshot.scope;
  // A durable editor sends nothing until the scoped recovery read for the current scope has
  // finished: a write left unresolved by an earlier screen must be found before a new one can go.
  type Recovery = {
    readonly scope: number;
    readonly attempt: number;
    readonly state: 'reading' | 'ready' | 'unreadable';
  };
  // The ref gates sending (read synchronously by `run`); the state only drives what is shown, and
  // reads as `reading` until it belongs to the current scope and attempt.
  const recoveryRef = useRef<Recovery>({ scope, attempt: 0, state: durable ? 'reading' : 'ready' });
  const [recovery, setRecovery] = useState<Recovery>(() => ({
    scope,
    attempt: 0,
    state: durable ? 'reading' : 'ready',
  }));
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const durableRef = useRef(durable);
  useEffect(() => {
    durableRef.current = durable;
  });
  const resource = durable?.resource ?? null;
  // Device records belong to a verified user and branch; nothing is read or written before that.
  const storable =
    ['branch', 'offline', 'recovering', 'renewal-unconfirmed', 'storage-error'].includes(
      snapshot.status,
    ) &&
    !!snapshot.user &&
    !!snapshot.branch;
  // An intent belongs to the authority that created it: after a scope change it is no longer this
  // screen's to send. Its device record stays with that scope and is found again there.
  useEffect(() => {
    if (!held.current || held.current.scope === scope) return;
    held.current = null;
    setUncertain(false);
    setReconcile(false);
    setError(null);
    setPostWriteError(null);
    setUnsaved(null);
    setStopped(false);
    setEarlier(null);
    setPending(false);
  }, [scope, setUncertain, setReconcile]);
  /** Keeps a durable request's record; returns why the device could not, or null once it is kept. */
  const write = useCallback(
    async (storage: StorageScope, record: HeldRecord): Promise<unknown> => {
      if (!resource) return null;
      try {
        await store.exclusive(() => store.write('operation', storage, resource, record));
        return null;
      } catch (failure) {
        return failure ?? new SessionGateError();
      }
    },
    [store, resource],
  );
  const forget = useCallback(
    async (storage: StorageScope | null) => {
      if (!resource || !storage) return;
      try {
        await store.exclusive(async () => {
          store.assert(storage);
          await store.storage.removeItem(store.key('operation', storage, resource));
        });
      } catch {
        // A leftover record is verified with its own key next time (a replay, never a new write).
      }
    },
    [store, resource],
  );
  /**
   * A first attempt that never left is not an unknown outcome: its record goes with it, whatever the
   * session is now (a leftover one is verified with its own key: a replay, never a second write).
   */
  const unsend = useCallback(
    async (storage: StorageScope) => {
      if (!resource) return;
      try {
        await store.exclusive(() =>
          store.storage.removeItem(store.key('operation', storage, resource)),
        );
      } catch {
        // The safe reading stays: an outcome to verify.
      }
    },
    [store, resource],
  );
  // A recreated screen finds its unresolved write again. An unresolved record is never dropped on
  // its own: past the replay window, or when it cannot be rebuilt, it waits for a reconciliation.
  useEffect(() => {
    if (!resource) return;
    const at = engine.getSnapshot().scope;
    const attempt = recoveryAttempt;
    recoveryRef.current = { scope: at, attempt, state: 'reading' };
    if (!storable) return;
    let active = true;
    const finish = (state: 'ready' | 'unreadable') => {
      const next = { scope: at, attempt, state };
      recoveryRef.current = next;
      setRecovery(next);
    };
    void (async () => {
      try {
        const storage = await store.scope(at);
        if (!active) return;
        // One of this visit's own ends where it was sent.
        const going = flight.current ? undefined : writesOf(store).get(`${resource}:${at}`);
        if (going) {
          setEarlier('on-the-way');
          const ended = await going;
          if (!active || engine.getSnapshot().scope !== at) return;
          setEarlier(ended.kind === 'refused' ? 'refused' : null);
          if (ended.kind === 'refused') setError(ended.failure);
          if (ended.kind !== 'other') finish('ready');
          if (ended.kind === 'confirmed')
            try {
              await durableRef.current?.recovered(ended.value, ended.fingerprint);
            } catch (failure) {
              if (active) setPostWriteError(failure);
            }
          if (ended.kind !== 'other') return;
        }
        const found = await store.read('operation', storage, resource, isHeldRecord);
        if (!active || engine.getSnapshot().scope !== at) return;
        if (held.current || found.status === 'none') {
          finish('ready');
          return;
        }
        const record = found.status === 'found' ? found.value : null;
        const send = record ? (durableRef.current?.resend(record.fingerprint) ?? null) : null;
        const intent: Intent = {
          fingerprint: record?.fingerprint ?? '',
          key: record?.key ?? '',
          send,
          accept: (value) => durableRef.current?.recovered(value, record?.fingerprint ?? ''),
          scope: at,
          storage,
          everUncertain: true,
          firstServerMs: typeof record?.firstServerMs === 'number' ? record.firstServerMs : null,
        };
        held.current = intent;
        setUncertain(true);
        setReconcile(!send || outsideReplayWindow(intent.firstServerMs, engine.serverNow()));
        finish('ready');
      } catch {
        // An unreadable store may hide an unresolved write: nothing new is sent until it is read.
        if (active && engine.getSnapshot().scope === at) finish('unreadable');
      }
    })();
    return () => {
      active = false;
    };
  }, [engine, store, resource, scope, storable, recoveryAttempt, setUncertain, setReconcile]);
  /** Whether this editor's recovery read finished for the current scope (always, without one). */
  const recovered = () =>
    !resource ||
    (recoveryRef.current.scope === engine.getSnapshot().scope &&
      recoveryRef.current.state === 'ready');
  const dispatch = useCallback(
    async (intent: Intent) => {
      // Bound before anything asynchronous: the scope the intent belongs to, and a client for
      // exactly that authority (its requests refuse to start once the scope has moved on).
      const at = engine.getSnapshot().scope;
      const send = intent.send;
      if (intent.scope !== at || !send) return;
      const client = engine.client();
      const current = () => engine.getSnapshot().scope === at;
      flight.current = true;
      setPending(true);
      setError(null);
      setPostWriteError(null);
      setUnsaved(null);
      setStopped(false);
      setEarlier(null);
      held.current = intent;
      let sent = intent;
      let confirmed = false;
      /** The request is leaving: from here on its text stays marked as sent unless it is refused. */
      let leaving = false;
      /** Its text's request left: a later visit of the form waits for it until it comes back. */
      let departed = false;
      let ended: Ended = { kind: 'other' };
      let end: (how: Ended) => void = () => undefined;
      const ending = new Promise<Ended>((resolve) => {
        end = resolve;
      });
      const key = `${resource}:${at}`;
      if (resource) writesOf(store).set(key, ending);
      // A durable editor's every request, the first one or a verification, from any visit: on the way
      // until it is answered; another visit takes nothing of its text back meanwhile.
      const form = resource ? formFlight(engine, resource) : null;
      form?.depart();
      try {
        // On the way from now until it is answered: another visit takes nothing of this form back.
        if (intent.text) {
          intent.text.depart();
          departed = true;
        }
        // Nothing leaves while an unsent copy of what is sent could stay on the device.
        if (!intent.everUncertain && intent.text && !(await intent.text.seal())) {
          if (current()) {
            held.current = null;
            setUnsaved(new UnsealedError());
          }
          return;
        }
        if (resource) {
          let storage = intent.storage;
          if (!storage)
            try {
              storage = await store.scope(at);
            } catch {
              storage = null;
            }
          if (!current() || (storage && storage.generation !== at)) return;
          let first = intent.firstServerMs;
          if (intent.everUncertain) {
            // A verification goes out only inside the replay window, judged on a fresh server time.
            await engine.refresh();
            if (!current()) return;
            if (outsideReplayWindow(first, engine.serverNow())) {
              setReconcile(true);
              return;
            }
          } else first = engine.serverNow();
          sent = { ...intent, storage, firstServerMs: first };
          held.current = sent;
          // Nothing leaves without its record on the device: after a lost response, that record is
          // what tells the same write from a new one. The typed input stays for another attempt.
          const failure = storage
            ? await write(storage, {
                fingerprint: sent.fingerprint,
                key: sent.key,
                firstServerMs: first,
              })
            : new SessionGateError();
          if (failure && current()) {
            if (!sent.everUncertain) {
              held.current = null;
              // A write the device reported as failed may still have been made.
              if (storage) await unsend(storage);
            }
            setUnsaved(failure);
            return;
          }
        }
        // Checked again right before the request leaves, after everything it waited for (its text
        // marked as sent, its record kept): nothing goes out under another scope, or while paused.
        if (!current() || engine.getSnapshot().writesPaused) {
          if (!sent.everUncertain) {
            if (current()) {
              held.current = null;
              setStopped(true);
            }
            if (resource && sent.storage) await unsend(sent.storage);
          }
          return;
        }
        leaving = true;
        const value = await send(sent.key, client);
        // A 2xx without what it registered is not a receipt: the outcome stays unknown, with its key.
        if (!readableReceipt(value)) throw new UnreadableReceiptError();
        confirmed = true;
        ended = { kind: 'confirmed', value, fingerprint: sent.fingerprint };
        held.current = null;
        setUncertain(false);
        setReconcile(false);
        void forget(sent.storage);
        sent.text?.forget();
        if (current()) await sent.accept(value);
      } catch (failure) {
        if (!confirmed && !outcomeUnknown(failure) && !sent.everUncertain)
          ended = { kind: 'refused', failure };
        // Refused outright, a first attempt was not applied: its text is unsent again.
        if (leaving && ended.kind === 'refused') sent.text?.unseal();
        if (
          leaving &&
          !sent.everUncertain &&
          sent.storage &&
          resource &&
          failure instanceof ApiError &&
          !failure.dispatched
        ) {
          await store
            .rollbackUnsent(sent.storage, resource, sent.key, null, sent.text?.id)
            .catch(() => undefined);
        }
        if (!current()) return;
        if (confirmed) setPostWriteError(failure);
        else {
          setError(failure);
          if (outcomeUnknown(failure) || sent.everUncertain) {
            // Once an outcome was unknown, a refusal of its verification proves nothing (the server
            // can refuse a retry before it looks the key up): the write stays unresolved.
            held.current = { ...sent, everUncertain: true };
            setUncertain(true);
          } else {
            // A first attempt refused outright was not applied: a corrected request is a new one.
            held.current = null;
            setUncertain(false);
            void forget(sent.storage);
          }
        }
      } finally {
        if (departed) sent.text?.land();
        form?.land();
        // A first attempt that never left (no record, paused, another session): its text is unsent.
        if (!leaving && !intent.everUncertain) intent.text?.unseal();
        flight.current = false;
        if (writesOf(store).get(key) === ending) writesOf(store).delete(key);
        end(ended);
        if (current()) setPending(false);
      }
    },
    [engine, store, resource, write, forget, unsend, setUncertain, setReconcile],
  );
  const allowed = () =>
    !flight.current && engine.getSnapshot().scope === scope && !engine.getSnapshot().writesPaused;
  /** Clears a refusal or a confirmed write's failed local check; an unknown outcome stays held. */
  const settle = () => {
    if (unresolved.current) return;
    held.current = null;
    setError(null);
    setPostWriteError(null);
    setUnsaved(null);
    setStopped(false);
    setEarlier((now) => (now === 'refused' ? null : now));
  };
  const recoveryState: Recovery['state'] = !resource
    ? 'ready'
    : recovery.scope === scope && recovery.attempt === recoveryAttempt
      ? recovery.state
      : 'reading';
  const locked =
    pending || uncertain || reconcileNeeded || recoveryState !== 'ready' || !!postWriteError;
  return {
    pending,
    error,
    uncertain,
    /** An unresolved durable write past the replay window (or not rebuildable): never resent. */
    reconcileNeeded,
    /** The durable recovery read: nothing new is sent while it is `reading` or `unreadable`. */
    recovery: recoveryState,
    /** A write sent by an earlier visit of this editor: still on the way, or refused since. */
    earlier,
    /** What an earlier visit left is shown also while no form of this editor is open. */
    left: uncertain || recoveryState === 'unreadable' || earlier !== null,
    /** Reads the device record again after it could not be read. */
    recoverAgain: () => setRecoveryAttempt((n) => n + 1),
    postWriteError,
    /** Why the last request was not sent: the device could not keep its record (null otherwise). */
    unsaved,
    /** The session paused before the last request left: nothing was sent, and it can be sent again. */
    stopped,
    /**
     * What closes the command's own fields. A paused session holds its buttons only: a field that
     * stopped being editable would lose the keyboard, and what is typed meanwhile.
     */
    locked,
    blocked: locked || snapshot.writesPaused,
    /**
     * Drop every state, an unknown outcome included (M5–M7 session screens' explicit reset). A
     * durable write whose outcome was ever unknown survives it: only its confirmation or an
     * explicit reconciliation ends it.
     */
    clear: () => {
      const intent = held.current;
      if (resource && intent?.everUncertain) return;
      held.current = null;
      setError(null);
      setUncertain(false);
      setReconcile(false);
      setPostWriteError(null);
      setUnsaved(null);
      setStopped(false);
      void forget(intent?.storage ?? null);
    },
    settle,
    /**
     * An explicit fresh read: only a read that actually succeeded settles a refusal or a confirmed
     * write's failed check. It never resolves an unknown outcome, which keeps its request and key.
     */
    reconcile: async (read: () => Promise<boolean>) => {
      let ok = false;
      try {
        ok = await read();
      } catch {
        ok = false;
      }
      if (ok && engine.getSnapshot().scope === scope) settle();
      return ok;
    },
    /**
     * Start a new intent: refused while another intent's outcome is unknown or unreconciled. `text`
     * is what the request was typed as, marked as sent on the device before it leaves.
     */
    run: async <T,>(
      fingerprint: string,
      send: CommandSend<T>,
      accept: (value: T) => Promise<void> | void,
      text?: SentText,
    ) => {
      if (!allowed() || postWriteError || reconciling.current || !recovered()) return;
      if (held.current && (unresolved.current || held.current.everUncertain)) return;
      await dispatch({
        fingerprint,
        key: secureUuid(),
        send: send as CommandSend,
        accept: accept as (value: unknown) => void,
        scope: engine.getSnapshot().scope,
        storage: null,
        everUncertain: false,
        firstServerMs: null,
        text,
      });
    },
    /** Explicit verification of an unconfirmed outcome: the identical request and key, once. */
    retry: async () => {
      const intent = held.current;
      if (!intent || !unresolved.current || reconciling.current || !allowed()) return;
      if (!intent.send) {
        setReconcile(true);
        return;
      }
      await dispatch(intent);
    },
    /**
     * Explicit discard of an unresolved durable write the replay window no longer covers, after the
     * person checked the history themselves. The history is read again first and must succeed;
     * nothing is ever sent. A new request is possible only afterwards.
     */
    discard: async (outcome: Reconciled, check: () => Promise<boolean>) => {
      const intent = held.current;
      const at = engine.getSnapshot().scope;
      if (!resource || !intent || flight.current || !reconciling.current || intent.scope !== at)
        return 'unresolved' as const;
      flight.current = true;
      try {
        let ok = false;
        try {
          ok = await check();
        } catch {
          ok = false;
        }
        if (!ok || engine.getSnapshot().scope !== at || held.current !== intent)
          return 'unresolved' as const;
        const storage = intent.storage ?? (await store.scope(at));
        const removed = await store.exclusive(async () => {
          const stored = await store.read('operation', storage, resource, isHeldRecord);
          if (stored.status === 'found' && stored.value.key !== intent.key) return false;
          await store.storage.removeItem(store.key('operation', storage, resource));
          return true;
        });
        if (!removed || engine.getSnapshot().scope !== at) return 'unresolved' as const;
        held.current = null;
        setUncertain(false);
        setReconcile(false);
        setError(null);
        return outcome;
      } catch {
        return 'unresolved' as const;
      } finally {
        flight.current = false;
      }
    },
    /** Whether a request with this fingerprint is the unresolved one (a changed input is not). */
    holds: (fingerprint: string) => held.current?.fingerprint === fingerprint,
  };
}
export type DayCommand = ReturnType<typeof useDayCommand>;

const REFUSED_VERIFICATION =
  'A verificação foi recusada; o resultado da operação original continua desconhecido.';
const UNSAVED_VERIFICATION =
  'A verificação não pôde ser guardada neste dispositivo. Nada foi enviado agora; tente de novo.';

/** Verbatim refusal, unknown outcome, reconciliation and receipt notices for one command. */
export function CommandState({
  command,
  receipt,
  reread,
  rereadLabel = 'Reler e conferir',
  check,
  onDiscarded,
  testID,
}: {
  command: DayCommand;
  receipt: string;
  /** A fresh read of what the command rests on; a command that has nothing to read again has none. */
  reread?: () => void;
  rereadLabel?: string;
  /** A fresh read of the history an unresolved durable write is reconciled against. */
  check?: () => Promise<boolean>;
  /** The unresolved write was discarded: what the person found in the history. */
  onDiscarded?: (found: Reconciled) => void;
  testID?: string;
}) {
  const [found, setFound] = useState<Reconciled | null>(null);
  const [confirmedCheck, setConfirmedCheck] = useState(false);
  const [discard, setDiscard] = useState<Reconciled | 'unresolved' | null>(null);
  const id = (suffix: string) => (testID ? `${testID}-${suffix}` : undefined);
  if (command.postWriteError)
    return (
      <Notice
        kind="warning"
        testID={id('post-write')}
        title={`${receipt} A conferência local não foi concluída.`}
        body="Nada será enviado de novo. Releia os dados para continuar."
        messages={errorMessages(command.postWriteError)}
        actions={
          <Button label={reread ? rereadLabel : 'Continuar'} onPress={reread ?? command.settle} />
        }
      />
    );
  if (command.earlier === 'on-the-way')
    return (
      <Notice
        kind="info"
        testID={id('on-the-way')}
        title="A operação ainda está sendo enviada."
        body="A resposta do servidor ainda não chegou. Nada novo é enviado até ela chegar."
      />
    );
  if (command.recovery === 'unreadable')
    return (
      <Notice
        kind="danger"
        testID={id('storage')}
        title="Não foi possível ler a operação guardada neste dispositivo."
        body="Nada será enviado até a leitura funcionar."
        actions={
          <Button
            label="Ler de novo"
            variant="secondary"
            testID={id('storage-retry')}
            onPress={command.recoverAgain}
          />
        }
      />
    );
  if (command.reconcileNeeded)
    return (
      <Notice
        kind="warning"
        testID={id('reconcile')}
        title="A operação pendente não pode mais ser verificada automaticamente."
        body="O prazo de repetição segura passou ou o horário do servidor não pôde ser confirmado. Confira no histórico se ela foi registrada; nada será reenviado."
        messages={errorMessages(command.error)}
        actions={
          <>
            {reread ? (
              <Button
                label={rereadLabel}
                variant="secondary"
                testID={id('reread')}
                onPress={reread}
              />
            ) : null}
            {check ? (
              <>
                <RadioGroup
                  accessibilityLabel="O que você conferiu no histórico?"
                  value={found}
                  onValueChange={(value) => setFound(value as Reconciled)}
                >
                  <Radio
                    value="confirmed"
                    label="Ela foi registrada"
                    testID={id('found-confirmed')}
                  />
                  <Radio
                    value="not-executed"
                    label="Ela não foi registrada"
                    testID={id('found-not-executed')}
                  />
                </RadioGroup>
                <Checkbox
                  label="Conferi no histórico e quero descartar a operação guardada"
                  checked={confirmedCheck}
                  onCheckedChange={setConfirmedCheck}
                  testID={id('checked')}
                />
                <Button
                  label="Descartar operação guardada"
                  variant="secondary"
                  testID={id('discard')}
                  disabled={!confirmedCheck || !found}
                  onPress={() =>
                    void command.discard(found!, check).then((outcome) => {
                      setDiscard(outcome);
                      if (outcome !== 'unresolved') onDiscarded?.(outcome);
                    })
                  }
                />
                {discard === 'unresolved' ? (
                  <Notice
                    kind="warning"
                    title="A operação guardada não pôde ser descartada agora."
                    body="O histórico precisa ser relido com sucesso antes do descarte."
                  />
                ) : null}
              </>
            ) : null}
          </>
        }
      />
    );
  if (command.uncertain)
    return (
      <UncertainNotice
        testID={id('uncertain')}
        messages={[
          ...(command.unsaved ? [UNSAVED_VERIFICATION] : []),
          ...(command.error && !outcomeUnknown(command.error) ? [REFUSED_VERIFICATION] : []),
          ...errorMessages(command.error),
        ]}
        recovery={
          <>
            <Button
              label="Verificar e tentar novamente"
              testID={id('retry')}
              onPress={() => void command.retry()}
            />
            {/* A read never settles an unknown outcome: it is offered where there is one to look at. */}
            {reread ? (
              <Button
                label={rereadLabel}
                variant="secondary"
                testID={id('reread')}
                onPress={reread}
              />
            ) : null}
          </>
        }
      />
    );
  if (command.unsaved)
    return command.unsaved instanceof UnsealedError ? (
      <Notice
        kind="danger"
        testID={id('unsaved')}
        title="Não foi possível marcar neste dispositivo o texto como enviado. Nada foi enviado."
        body="Sem essa marca, o texto poderia ser oferecido de novo como se não tivesse sido enviado. O que você digitou continua na tela: tente de novo."
      />
    ) : command.unsaved instanceof DevicePrivacyError ? (
      <Notice
        kind="danger"
        testID={id('unsaved')}
        title="Um texto digitado não pode ser guardado neste dispositivo. Nada foi enviado."
        body="Ele parece ter um link com senha ou código de acesso. Retire esse trecho e tente de novo."
      />
    ) : (
      <Notice
        kind="danger"
        testID={id('unsaved')}
        title="Não foi possível guardar esta operação neste dispositivo. Nada foi enviado."
        body="Esse registro evita um lançamento repetido se a resposta se perder. O que você digitou continua na tela: tente de novo."
      />
    );
  if (command.stopped)
    return (
      <Notice
        kind="warning"
        testID={id('stopped')}
        title="A sessão precisou ser verificada antes do envio. Nada foi enviado."
        body="O que você digitou continua na tela: confira e envie de novo."
      />
    );
  if (command.error)
    return (
      <Notice
        kind="danger"
        testID={id('error')}
        title="O servidor não aceitou a ação."
        body="O que você digitou continua na tela."
        messages={errorMessages(command.error)}
        actions={
          <Button
            label={reread ? rereadLabel : 'Dispensar aviso'}
            variant="secondary"
            onPress={reread ?? command.settle}
          />
        }
      />
    );
  if (discard === 'confirmed' || discard === 'not-executed')
    return (
      <Notice
        kind="info"
        testID={id('discarded')}
        title="A operação guardada foi descartada. Nada foi reenviado."
        body={
          discard === 'confirmed'
            ? 'Ela já está no histórico.'
            : 'Registre de novo se ainda for preciso.'
        }
      />
    );
  return null;
}

export const httpStatus = (error: unknown) => (error instanceof ApiError ? error.status : null);
