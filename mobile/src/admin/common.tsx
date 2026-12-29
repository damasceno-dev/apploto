import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from '@/session/provider';
import { serverStateRefusal } from '@/data/failures';
import { ApiError } from '@loto/api';
import { Button, Notice, RESTORE_LOCKED, SentTextNotice, UncertainNotice } from '@/ui';
import { flight, useLandings, useOnTheWay, type SentText } from '@/data/sent-text';
import { lineOf, settled } from '@/data/draft-slot';
import { secureUuid } from '@/storage/native';
import type { DeviceDraft, StorageScope } from '@/storage/scoped';
import { SessionSupersededError } from '@/session/types';
import { errorMessages, useTimeCommand, useTimeReadsAllowed } from '@/time/common';
import { useClosing, useLeaveSource } from '@/shell/leave';

export { ReadState, errorMessages } from '@/time/common';
/** Branch reads wait for verified authority, connection and foreground (same gate as M9). */
export const useAdminReads = useTimeReadsAllowed;
/**
 * Single-flight, scope-fenced, never-replayed admin write. An uncertain outcome or a failure after
 * a confirmed write blocks every later command until the screen explicitly reconciles.
 */
export const useAdminCommand = useTimeCommand;
export type AdminCommand = ReturnType<typeof useAdminCommand>;

/** Verbatim refusal, unknown outcome and confirmed-receipt states for one admin command. */
export function CommandNotices({
  command,
  receipt,
  reconcile,
  reconcileLabel = 'Reler dados para conferir',
}: {
  command: AdminCommand;
  receipt: string;
  reconcile: () => void;
  reconcileLabel?: string;
}) {
  if (command.postWriteError)
    return (
      <Notice
        kind="warning"
        title={`${receipt} A conferência local não foi concluída.`}
        body="Nada será enviado de novo. Releia os dados para continuar."
        messages={errorMessages(command.postWriteError)}
        actions={<Button label={reconcileLabel} onPress={reconcile} />}
      />
    );
  if (command.uncertain)
    return (
      <UncertainNotice
        messages={errorMessages(command.error)}
        recovery={<Button label={reconcileLabel} onPress={reconcile} />}
      />
    );
  if (command.error)
    return (
      <Notice
        kind="danger"
        title="Não foi possível salvar."
        body="Seu texto continua no formulário."
        messages={errorMessages(command.error)}
      />
    );
  return null;
}

const UNKEPT = 'Não foi possível guardar o texto neste dispositivo. Mantenha esta tela aberta.';
const UNREAD =
  'Não foi possível ler de novo o texto guardado neste dispositivo. Ele fica retido; tentando de novo.';
/** How soon a read of the device that failed is tried again. */
export const REREAD_MS = 1000;
/** What is typed while another visit's text of this form is on the device: it is not written over it. */
export const TAKEN =
  'Há neste dispositivo um texto guardado de outra visita deste formulário: o que você digita agora fica só na tela até você restaurar ou descartar esse texto.';
/** A copy of this form's text on the device that cannot be read or validated: it is not written over. */
export const UNREADABLE =
  'O texto guardado neste dispositivo não pôde ser lido ou validado. Ele fica guardado até você ler de novo ou descartá-lo; o que você digitar até lá fica só na tela.';
/**
 * Scoped device retention for one admin editor. Restoration needs a fresh, feature-owned check
 * (role, branch and resource) and never submits; storage failure keeps the in-memory candidate. Every
 * job on the device belongs to the session scope it was asked in: one that runs after the scope moved
 * on writes nothing. A text a command sends is marked as sent first (`sending`): until its refusal is
 * known it is never offered as unsent, even when it cannot be removed from the device once it is
 * registered; a change made after the text was taken is newer, and is never written over. A visit writes
 * only over nothing or over its own text: another visit's text found on the device is offered (after
 * the check) and stays until the person restores or discards it, and a copy that cannot be read or
 * validated stays until it is read again or discarded; what is typed meanwhile waits on the screen,
 * and what is kept then is the latest text typed, never an older copy of it.
 */
export function useAdminDraft<T>(
  resource: string,
  validate: (value: unknown) => value is T,
  recheck: () => Promise<boolean>,
) {
  const { store, drafts, engine } = useSession();
  const [retained, setRetained] = useState<DeviceDraft<T> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const revision = useRef<string | null>(null);
  const kept = useRef<{ scope: StorageScope; revision: string } | null>(null);
  /** The latest text asked to be kept: what is kept later is this one, never an older copy. */
  const latest = useRef<{ input: T; base: unknown } | null>(null);
  /** What was typed waits on the screen: another visit's text, or one that cannot be read, is in its place. */
  const waiting = useRef(false);
  /** What was typed last could not be written to the device. */
  const unkept = useRef(false);
  /** Writes of what was typed that are not done yet: until each one is, what it writes is only here. */
  const writing = useRef(0);
  /** Which changes those writes are (by the count of changes asked when each was asked). */
  const inFlight = useRef(new Set<number>());
  /** The change whose write failed last (`unkept`). */
  const unkeptAt = useRef(0);
  /** The changes asked up to this count were given up by the person when leaving the screen. */
  const gaveUp = useRef(0);
  /**
   * What was typed last is only on this screen: its write is not done (`writing`), it waits
   * (`waiting`) or it could not be written (`unkept`). A screen that replaces its form once an answer
   * is in keeps the form while this holds.
   */
  const [aside, setAside] = useState(false);
  /** Keeps the latest text (`latest`) if it waits, once nothing of another visit is in its place. */
  const flush = useRef<() => void>(() => undefined);
  /** The device holds a copy of this form's text that could not be read or validated: it stays. */
  const [unreadable, setUnreadable] = useState(false);
  /** What this visit sent, as typed, and where it is on the device, until its refusal is known. */
  const sent = useRef<{
    json: string;
    scope: StorageScope;
    revision: string | null;
    /** The send that marked it. */
    id: string;
  } | null>(null);
  /** How many changes were asked for, the last of them that is on the device, and its values. */
  const asked = useRef(0);
  const landed = useRef(0);
  const landedJson = useRef<string | null>(null);
  // Saves and an explicit discard run in order, so a late save cannot resurrect a discarded draft: after
  // every job any visit of this form asked before them (one that closed while removing what the person
  // discarded, too), and reads of the device wait for them (`settled`).
  const chain = useMemo(() => lineOf(store, resource), [store, resource]);
  const closed = useRef(false);
  const alive = useRef(true);
  /**
   * What was typed and not given up is only on this screen: its write is not done, it waits, or it
   * could not be written. Leaving the screen waits for it, or asks the person (`useLeaveSource`).
   */
  const onlyHere = useCallback(
    () =>
      !closed.current &&
      ([...inFlight.current].some((at) => at > gaveUp.current) ||
        waiting.current ||
        (unkept.current && unkeptAt.current > gaveUp.current)),
    [],
  );
  const [leaving, setLeaving] = useState(false);
  /** `aside` follows what is known now of the latest text typed, from the moment it is typed. */
  const settleAside = useCallback(() => {
    if (!alive.current) return;
    setAside(writing.current > 0 || waiting.current || unkept.current);
    setLeaving(onlyHere());
  }, [onlyHere]);
  const check = useRef(recheck);
  const flying = useOnTheWay(engine, resource);
  useEffect(() => {
    check.current = recheck;
  }, [recheck]);
  // Reads of the device run in order: the last one's result is what stays.
  const reading = useRef<Promise<unknown>>(Promise.resolve());
  const landings = useLandings(engine, resource);
  /** Tries again to read the device after a read that failed. */
  const [retry, setRetry] = useState(0);
  /** The count of landings after which what is offered here was last read from the device. */
  const [readAt, setReadAt] = useState(landings);
  // A request of this form came back: what is offered here is read again from the device, where the
  // request left it (registered and gone, refused and unsent, or unknown and marked as sent), and it
  // stays held until that read is in.
  useEffect(() => {
    if (flying || readAt === landings) return;
    const at = landings;
    const asked = engine.getSnapshot().scope;
    let active = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    reading.current = reading.current.then(async () => {
      let found: DeviceDraft<T> | null = null;
      let corrupt = false;
      try {
        await settled(store, resource);
        const scope = await store.scope(asked);
        const read = await drafts.restore(scope, resource, validate, async () => true);
        found = read.status === 'found' ? read.value : null;
        corrupt = read.status === 'corrupt';
      } catch {
        // Not read again: what is offered stays held, and the device is read again shortly.
        if (!active) return;
        setProblem(UNREAD);
        again = setTimeout(() => setRetry((n) => n + 1), REREAD_MS);
        return;
      }
      if (!active) return;
      setProblem((now) => (now === UNREAD ? null : now));
      if (corrupt) {
        // What is there could not be read or validated: it is not offered, and it stays until it is read
        // again or discarded.
        setRetained(null);
        setUnreadable(true);
        setReadAt(at);
        return;
      }
      setUnreadable(false);
      // This visit's own text is not offered back to it; nothing of another visit left: what waits is kept.
      const left = found && found.revision !== revision.current ? found : null;
      setRetained((now) => (now === null ? now : left));
      if (!left) flush.current();
      setReadAt(at);
    });
    return () => {
      active = false;
      clearTimeout(again);
    };
    // The validator is a stable module function.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flying, landings, readAt, retry, store, drafts, resource, engine]);
  /** A request of this form is on the way, or came back and the device was not read again here. */
  const held = flying || readAt !== landings;
  useEffect(() => {
    alive.current = true;
    let active = true;
    revision.current = null;
    const asked = engine.getSnapshot().scope;
    reading.current = (async () => {
      // What a visit before this one is still writing or removing is done first (it closed while the
      // person's discard was on its way, say): nothing it removes is offered here.
      await settled(store, resource);
      const scope = await store.scope(asked);
      const found = await drafts.restore(scope, resource, validate, async () => {
        await engine.verifyEntry();
        return check.current();
      });
      if (!active) return;
      if (found.status === 'found' && found.value.revision !== revision.current)
        setRetained(found.value);
      // One that cannot be read or validated stays, protected, until it is read again or discarded.
      if (found.status === 'corrupt') setUnreadable(true);
      if (found.status === 'none') flush.current();
    })().catch(() => {
      if (active) setProblem(null);
    });
    return () => {
      active = false;
      alive.current = false;
    };
    // The validator is a stable module function; restoration runs once per resource (the reads after
    // a landing come after it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resource, store, drafts, engine]);
  /** The device scope of the session the job was asked in; null once the session moved on. */
  const scopeOf = useCallback(
    (generation: number) =>
      store.scope(generation).catch((error: unknown) => {
        if (error instanceof SessionSupersededError) return null;
        throw error;
      }),
    [store],
  );
  /**
   * Another visit's text was found where this visit writes: it is offered once the access is checked
   * again, as on opening. Nothing of another visit there any more: what waits is kept.
   */
  const offerFound = useCallback(() => {
    const asked = engine.getSnapshot().scope;
    reading.current = reading.current.then(async () => {
      try {
        await settled(store, resource);
        const scope = await store.scope(asked);
        const found = await drafts.restore(scope, resource, validate, async () => {
          await engine.verifyEntry();
          return check.current();
        });
        if (!alive.current) return;
        if (found.status === 'corrupt') {
          // It cannot be read or validated: it stays until it is read again or discarded.
          setUnreadable(true);
          return;
        }
        setUnreadable(false);
        if (found.status === 'found' && found.value.revision !== revision.current)
          setRetained(found.value);
        else {
          // Nothing of another visit is there now: an offer read before goes, and what waits is kept.
          setRetained(null);
          flush.current();
        }
      } catch {
        // Not offered: what was typed waits on the screen.
      }
    });
  }, [store, drafts, engine, resource, validate]);
  const keep = useCallback(
    (input: T, base: unknown) => {
      const generation = engine.getSnapshot().scope;
      const at = ++asked.current;
      latest.current = { input, base };
      // From the moment it is typed until its write is done, what was typed is only on this screen.
      writing.current += 1;
      inFlight.current.add(at);
      settleAside();
      return chain.queue(async () => {
        try {
          if (closed.current) return null;
          // What was typed in another session is not written into this one.
          const scope = await scopeOf(generation);
          if (!scope) return null;
          // The very text that was sent, kept again (an effect, a re-render), is still a sent one.
          const was = sent.current;
          const same = was?.json === JSON.stringify(input);
          const done = await drafts.keepOver(
            scope,
            resource,
            input,
            base,
            revision.current,
            same ? was!.id : undefined,
          );
          if (done.status === 'taken') {
            // Another visit's text is in its place and stays. A change the person gave up when
            // leaving (while this was on its way) is not waited on, nor kept later.
            if (at <= gaveUp.current) return null;
            // This waits on the screen, and that text is offered.
            waiting.current = true;
            if (alive.current) {
              setProblem(TAKEN);
              offerFound();
            }
            return null;
          }
          const { draft } = done;
          waiting.current = false;
          unkept.current = false;
          revision.current = draft.revision;
          kept.current = { scope, revision: draft.revision };
          landed.current = Math.max(landed.current, at);
          landedJson.current = JSON.stringify(input);
          if (same) sent.current = { ...was!, scope, revision: draft.revision };
          if (alive.current) setProblem(null);
          return { scope, revision: draft.revision };
        } catch {
          // What the person gave up when leaving is not missing from the device.
          if (at > gaveUp.current) {
            unkept.current = true;
            unkeptAt.current = at;
            if (alive.current) setProblem(UNKEPT);
          }
          return null;
        } finally {
          writing.current -= 1;
          inFlight.current.delete(at);
          settleAside();
        }
      });
    },
    [engine, scopeOf, drafts, resource, offerFound, settleAside, chain],
  );
  useEffect(() => {
    flush.current = () => {
      const was = waiting.current;
      const last = latest.current;
      waiting.current = false;
      // What is kept now is the latest text typed, never an older copy of it. (Only a change typed
      // after the person gave up what was typed sets `waiting`: the latest text is never one given up.)
      if (was && last && !closed.current) void keep(last.input, last.base);
      // Nothing waits, and no other visit's text is in its place any more: its notice goes.
      else if (alive.current) setProblem((now) => (now === TAKEN ? null : now));
    };
  }, [keep]);
  /** Explicit cancel: the person abandons this unsent input, so its device copy is removed. */
  const discard = useCallback(() => {
    closed.current = true;
    waiting.current = false;
    unkept.current = false;
    settleAside();
    return chain.queue(async () => {
      const last = kept.current;
      if (last)
        await drafts.acknowledge(last.scope, resource, last.revision).catch(() => undefined);
    });
  }, [drafts, resource, settleAside, chain]);
  /**
   * The screen stays after its command was confirmed, or after the person gave up the edit: this visit's
   * own copy goes, and what is typed from then on is kept again (`discard` ends the visit's keeping).
   */
  const clearKept = useCallback(() => {
    return chain.queue(async () => {
      const last = kept.current;
      if (!last) return;
      try {
        await drafts.acknowledge(last.scope, resource, last.revision);
      } catch {
        // It stays, as this visit's own: the next text typed is written over it.
        return;
      }
      if (kept.current === last) kept.current = null;
      if (revision.current === last.revision) revision.current = null;
    });
  }, [drafts, resource, chain]);
  /** A job on the device after the ones asked before it; a failure says the text is not as it should be. */
  const after = useCallback(
    (job: () => Promise<void>) => {
      void chain.queue(job).catch(() => {
        // Unless everything typed here was given up when leaving: nothing of it is missing then.
        if (alive.current && asked.current > gaveUp.current) setProblem(UNKEPT);
      });
    },
    [chain],
  );
  /** What this visit sent was refused, never left, or was found not applied: it is unsent again. */
  const unsealSent = useCallback(
    () =>
      after(async () => {
        const was = sent.current;
        sent.current = null;
        if (was?.revision) await drafts.unseal(was.scope, resource, was.revision);
      }),
    [after, drafts, resource],
  );
  /**
   * What a command does with `input` on the device around the write it sends (see `SentText`). Taken
   * when called, in the session scope of that moment: a change made after it is newer than what is
   * sent, and a session that moved on since sends nothing.
   */
  const sending = useCallback(
    (input: T, base: unknown): SentText => {
      const generation = engine.getSnapshot().scope;
      const at = asked.current;
      const id = secureUuid();
      return {
        id,
        seal: () =>
          chain.queue(async () => {
            try {
              const scope = await scopeOf(generation);
              if (!scope) return false;
              const json = JSON.stringify(input);
              // A change made after the text was taken is on the device: it is newer, and it stays,
              // unless its values are the ones sent (typed back after another change): then it is
              // the text sent, and it is marked.
              if (landed.current > at && landedJson.current !== json) {
                sent.current = { json, scope, revision: null, id };
                return true;
              }
              const done = await drafts.sealOver(
                scope,
                resource,
                input,
                base,
                revision.current,
                id,
              );
              if (done.status === 'taken') {
                // Another visit's text is in its place and stays: what is sent is on the screen only,
                // and so is what was typed last. It waits, and is kept once that text is gone, unless it
                // is what registers (`forget`), or the person gave it up when leaving.
                sent.current = { json, scope, revision: null, id };
                if (asked.current > gaveUp.current) {
                  waiting.current = true;
                  settleAside();
                  if (alive.current) {
                    setProblem(TAKEN);
                    offerFound();
                  }
                }
                return true;
              }
              const { draft } = done;
              sent.current = { json, scope, revision: draft?.revision ?? null, id };
              // Not kept, and nothing of this form is on the device: the screen has the only copy,
              // unless the person gave it up when leaving.
              kept.current = draft ? { scope, revision: draft.revision } : null;
              if (draft) revision.current = draft.revision;
              else if (at > gaveUp.current) {
                unkept.current = true;
                unkeptAt.current = at;
                settleAside();
              }
              if (alive.current && (draft || at > gaveUp.current))
                setProblem(draft ? null : UNKEPT);
              return true;
            } catch {
              // Nothing is sent (the command says so). What the person gave up when leaving is not
              // missing from the device: nothing is said of it.
              if (alive.current && at > gaveUp.current) setProblem(UNKEPT);
              return false;
            }
          }),
        ...(() => {
          const flown = flight(engine, resource);
          // It lands once what it left on the device is settled: an open visit reads that.
          return { depart: flown.depart, land: () => after(async () => flown.land()) };
        })(),
        unseal: unsealSent,
        // Registered: it goes. One that cannot go stays marked, and so does the same text kept again.
        forget: () =>
          after(async () => {
            const was = sent.current;
            // What was typed last is what registered: it is not kept later as a text never sent, and
            // nothing of it is left only on the screen.
            if (was && JSON.stringify(latest.current?.input) === was.json) {
              waiting.current = false;
              unkept.current = false;
              settleAside();
            }
            if (was)
              await drafts.forgetSent(was.scope, resource, {
                revision: was.revision,
                input: was.json,
              });
            sent.current = null;
            if (was?.revision && revision.current === was.revision) revision.current = null;
          }),
      };
    },
    [engine, after, unsealSent, scopeOf, drafts, resource, offerFound, settleAside, chain],
  );
  /** The person gave up what an earlier visit left (sent or not): it goes from the device. */
  const discardRetained = useCallback(() => {
    const offered = retained;
    const generation = engine.getSnapshot().scope;
    setRetained(null);
    if (!offered) return;
    void chain.queue(async () => {
      try {
        const scope = await scopeOf(generation);
        if (scope) await drafts.acknowledge(scope, resource, offered.revision);
      } catch {
        if (alive.current)
          setProblem('Não foi possível descartar o texto guardado neste dispositivo.');
      }
    });
    // Given up: what was typed meanwhile is kept in its place.
    flush.current();
  }, [retained, engine, scopeOf, drafts, resource, chain]);
  const acknowledge = useCallback(
    async (kept: Awaited<ReturnType<typeof keep>>) => {
      if (!kept) return;
      // On the form's line: a visit opened meanwhile reads the form after it.
      await chain.queue(() => drafts.acknowledge(kept.scope, resource, kept.revision));
      if (revision.current === kept.revision) revision.current = null;
    },
    [drafts, resource, chain],
  );
  /**
   * What an earlier visit left was taken into the form. One that was sent, the person checked was not
   * registered: it is an unsent text again.
   */
  const dismissRetained = useCallback(() => {
    const offered = retained;
    const generation = engine.getSnapshot().scope;
    setRetained(null);
    // Taken into the form, it is this visit's text now; what was typed before it is replaced by it.
    if (offered) revision.current = offered.revision;
    waiting.current = false;
    settleAside();
    setProblem((now) => (now === TAKEN ? null : now));
    if (offered?.sent)
      after(async () => {
        const scope = await scopeOf(generation);
        if (scope) await drafts.unseal(scope, resource, offered.revision);
      });
  }, [retained, engine, after, scopeOf, drafts, resource, settleAside]);
  /**
   * The person gave up the copy that could not be read or validated: it goes, unless what is there now
   * reads as a text of this form, which is offered instead. Then what waits is kept.
   */
  const discardUnreadable = useCallback(() => {
    const generation = engine.getSnapshot().scope;
    void chain.queue(async () => {
      try {
        const scope = await scopeOf(generation);
        if (!scope) return;
        const left = await drafts.discardUnreadable(scope, resource, validate);
        if (!alive.current) return;
        if (left === 'readable') return offerFound();
        setRetained(null);
        setUnreadable(false);
        flush.current();
      } catch {
        if (alive.current)
          setProblem('Não foi possível descartar o texto guardado neste dispositivo.');
      }
    });
  }, [engine, scopeOf, drafts, resource, validate, offerFound, chain]);
  const leaveSource = useLeaveSource(
    {
      onlyHere,
      // The writes asked so far end, whichever way.
      settle: async () => {
        for (let turns = 0; writing.current > 0 && turns < 1000; turns++) await chain.ended();
      },
      // Given up when leaving: nothing of what this visit typed stays kept, and what is still being
      // written goes once it is written. What is typed later (the screen stays under another) is kept.
      giveUp: () => {
        gaveUp.current = asked.current;
        waiting.current = false;
        unkept.current = false;
        settleAside();
        // Nothing given up is missing from the device: a warning that it was not kept goes.
        if (alive.current) setProblem((now) => (now === UNKEPT ? null : now));
        void clearKept().catch(() => undefined);
      },
    },
    leaving,
  );
  const closing = useClosing(leaveSource);
  return {
    retained,
    /** The revision of this form's text that this visit kept last, if any (`null` when none). */
    mine: () => revision.current,
    dismissRetained,
    discardRetained,
    /** The device holds a copy of this form's text that could not be read or validated. */
    unreadable,
    /** Reads the device again (after the same check as on opening). */
    rereadDevice: offerFound,
    discardUnreadable,
    // What is typed waits on the screen: with an unreadable copy in its place, its notice says so.
    problem: unreadable && problem === TAKEN ? null : problem,
    keep,
    acknowledge,
    discard,
    clearKept,
    /**
     * What was typed last is only on this screen (its write is not done, it waits, or it could not be
     * written): a screen keeps its form, and what is typed in it, while this holds, an answer's receipt
     * included.
     */
    aside,
    /** Nothing of this form can be taken back now: a request is on the way, or its outcome is not read here yet. */
    held,
    sending,
    unsealSent,
    /**
     * Closes the form's sheet or dialog without discarding its text (its backdrop, Android's back, the
     * close button): `close` runs once nothing typed is only on the screen (see `useClosing`).
     */
    leave: closing.close,
    /** Rendered inside the form's sheet or dialog: the question `leave` asks. */
    leaveQuestion: closing.question,
  };
}
export type AdminDraft<T> = ReturnType<typeof useAdminDraft<T>>;

/**
 * Restore offer for a retained candidate: restoring fills the form for review, never submits. A sent
 * one is restored only once the person checked it was not registered, never while its request is
 * still on the way, and can be discarded.
 */
export function RetainedNotice<T>({
  draft,
  visible,
  locked,
  onRestore,
  testID,
}: {
  draft: Pick<
    AdminDraft<T>,
    'retained' | 'held' | 'discardRetained' | 'unreadable' | 'rereadDevice' | 'discardUnreadable'
  >;
  visible: boolean;
  /**
   * What closes the form's fields (its command on the way or its outcome unknown): restoring changes
   * the form's content, so it is closed then too. A form whose fields stay open passes `false`.
   */
  locked: boolean;
  onRestore: () => void;
  testID?: string;
}) {
  // A copy that cannot be read or validated: never written over, read again or discarded by the person.
  if (draft.unreadable)
    return (
      <Notice
        testID={testID ? `${testID}-unreadable` : undefined}
        kind="warning"
        title={UNREADABLE}
        actions={
          <>
            <Button
              label="Ler de novo"
              testID={testID ? `${testID}-unreadable-reread` : undefined}
              onPress={draft.rereadDevice}
            />
            <Button
              label="Descartar texto guardado"
              variant="secondary"
              testID={testID ? `${testID}-unreadable-discard` : undefined}
              onPress={draft.discardUnreadable}
            />
          </>
        }
      />
    );
  // Sent, or kept while a request of the form is on the way: taken back only after the answer.
  if (visible && (draft.held || draft.retained?.sent))
    return (
      <SentTextNotice
        testID={testID ? `${testID}-sent` : undefined}
        waiting={draft.held}
        locked={locked}
        onRestore={onRestore}
        onDiscard={draft.discardRetained}
      />
    );
  return visible ? (
    <Notice
      testID={testID}
      kind="warning"
      title="Há texto guardado neste dispositivo."
      body="Confira os dados atuais antes de restaurar. Restaurar não salva no servidor."
      actions={
        <>
          <Button
            label="Restaurar para revisão"
            testID={testID ? `${testID}-restore` : undefined}
            disabled={locked}
            disabledReason={RESTORE_LOCKED}
            onPress={onRestore}
          />
          <Button
            label="Descartar texto guardado"
            variant="secondary"
            testID={testID ? `${testID}-discard` : undefined}
            onPress={draft.discardRetained}
          />
        </>
      }
    />
  ) : null;
}

/**
 * A refusal that means the screen's picture is stale (conflict, coordination busy, missing
 * resource): the next command of this kind waits for an explicit fresh read.
 */
export function needsFreshRead(error: unknown): boolean {
  // A busy coordination or a locked period is not a stale picture (codes, spec §6.15).
  return error instanceof ApiError && (error.status === 404 || serverStateRefusal(error));
}

/**
 * One confirmed write per admin dialog. The server's confirmation is recorded before any reread,
 * so recovering from a failed reread never re-enables the same (non-idempotent) command; the
 * dialog closes once a reread succeeds, from the follow-up or from recovery.
 */
export function useConfirmedWrite(command: AdminCommand, onClose: () => void) {
  const [confirmed, setConfirmed] = useState(false);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (settled && !command.postWriteError) onClose();
  }, [settled, command.postWriteError, onClose]);
  return {
    confirmed,
    /** The server confirmed the write: call first in the follow-up, before acknowledging or rereading. */
    confirm: () => setConfirmed(true),
    /** A reread succeeded after the confirmation. */
    settle: () => setSettled(true),
    /** A recovery reread succeeded: a confirmed write closes instead of becoming sendable again. */
    recovered: () => {
      if (confirmed) setSettled(true);
    },
  };
}
export type ConfirmedWrite = ReturnType<typeof useConfirmedWrite>;

/** Shared state for a paired admin dialog: blocks after a stale refusal until the reread succeeds. */
export function useFreshGate(
  refetch: () => Promise<void>,
  command: AdminCommand,
  written?: ConfirmedWrite,
) {
  const [rereading, setRereading] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  return {
    // The refusal stays on the command until the reread clears it, so the gate derives from it.
    stale: needsFreshRead(command.error) || command.uncertain || !!command.postWriteError,
    rereading,
    failed,
    reread: async () => {
      setRereading(true);
      setFailed(null);
      try {
        await refetch();
        command.clear();
        written?.recovered();
      } catch (error) {
        setFailed(error);
      } finally {
        setRereading(false);
      }
    },
  };
}
