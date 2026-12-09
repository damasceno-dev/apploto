import { useEffect, useMemo, useRef, useState } from 'react';
import { getTimeentry, getTimeentryTimeEntryId, type ResponseTimeEntryJson } from '@loto/api';
import { parseCalendarDate, type CalendarDate } from '@loto/core';
import { useScopedApiClient, useSession } from '@/session/provider';
import { isServerId } from '@/session/credentials';
import { lineOf, settled } from '@/data/draft-slot';
import {
  flight,
  landingsOf,
  onTheWay,
  useAnswered,
  useLandings,
  useOnTheWay,
} from '@/data/sent-text';
import type { DeviceDraft, StorageScope } from '@/storage/scoped';

interface ClockAttempt {
  operatorId: string;
  date: CalendarDate;
  action: 'Open' | 'Close';
}
export function isClockAttempt(value: unknown): value is ClockAttempt {
  if (!value || typeof value !== 'object') return false;
  const record = value as ClockAttempt;
  return (
    Object.keys(record).sort().join(',') === 'action,date,operatorId' &&
    isServerId(record.operatorId) &&
    typeof record.date === 'string' &&
    parseCalendarDate(record.date) !== null &&
    (record.action === 'Open' || record.action === 'Close')
  );
}
interface HeldAttempt {
  draft: DeviceDraft<ClockAttempt>;
  scope: StorageScope;
}
/**
 * A visit's reads of the attempt run one after another, in the order asked: what each one shows (the
 * attempt, the visit's status, its error) follows the device in that order, and no read ends after
 * one asked later. A read a landing asked reads nothing once an earlier one already read the device
 * after that landing.
 */
const inTurn = <T>(reads: { current: Promise<unknown> }, job: () => Promise<T>) => {
  const run = reads.current.then(job);
  reads.current = run.catch(() => undefined);
  return run;
};
/** Nonfinancial context only. Restoration and acknowledgement never dispatch/replay a tap. */
export function useClockAttempt(operatorId: string | null | undefined) {
  const { engine, store, drafts } = useSession();
  const client = useScopedApiClient();
  const resource = `time-tap/${operatorId ?? 'unlinked'}`;
  // Its jobs on the device, from every visit, run in the order asked, and the read on opening waits for
  // them: a visit opened while an earlier one still removes a confirmed tap's attempt asks nothing of it.
  const line = useMemo(() => lineOf(store, resource), [store, resource]);
  const [status, setStatus] = useState<'checking' | 'ready' | 'failed'>('checking');
  const [held, setHeld] = useState<HeldAttempt | null>(null);
  const [review, setReview] = useState<ResponseTimeEntryJson[] | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [check, setCheck] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // A tap is on the way from the moment it is asked until it was answered and what it left on the
  // device is settled, for every visit of this person's taps (`depart`): no visit offers another tap,
  // nor the review that would let one go, meanwhile. Once one lands, a visit that did not send it reads
  // the device again (confirmed and gone, or kept for review), and offers no tap until that read is in.
  const flying = useOnTheWay(engine, resource);
  /** The tap on the way was answered: what is left is reading the records again. */
  const answered = useAnswered(engine, resource);
  const landings = useLandings(engine, resource);
  /** The count of landings after which this visit last knew what is on the device. */
  const [readAt, setReadAt] = useState(landings);
  /** The same, as soon as a read of this visit knows it (before the screen renders it). */
  const known = useRef(landings);
  const knownAt = (at: number) => {
    known.current = at;
    setReadAt(at);
  };
  /** This visit's reads of the attempt (`inTurn`). */
  const reads = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * The visit's access was confirmed by its last opening read: a read of the device that succeeds
   * after it supersedes an earlier failure to read the device. A failed access check stays until the
   * access is checked again.
   */
  const allowed = useRef(false);
  useEffect(() => {
    if (flying || readAt === landings || !operatorId) return;
    const asked = engine.getSnapshot().scope;
    let active = true;
    void inTurn(reads, async () => {
      // An earlier read (the opening one) already read the device after every landing: nothing to read.
      if (!active || known.current === landingsOf(engine, resource)) return;
      await settled(store, resource);
      const scope = await store.scope(asked);
      let at = 0;
      // The landings it knows of are counted right before the device is read.
      const found = await drafts.restore(scope, resource, isClockAttempt, async () => {
        at = landingsOf(engine, resource);
        return true;
      });
      if (!active) return;
      if (
        found.status === 'corrupt' ||
        (found.status === 'found' && found.value.input.operatorId !== operatorId)
      )
        throw new Error('O contexto do toque guardado não pôde ser validado.');
      setHeld(found.status === 'found' ? { scope, draft: found.value } : null);
      setReview(null);
      knownAt(at);
      // It read the device after any read that failed to: that failure goes, and the visit is ready
      // again (its access was confirmed).
      if (allowed.current) {
        setError(null);
        setStatus('ready');
      }
    }).catch((failure) => {
      if (active) {
        setError(failure);
        setStatus('failed');
      }
    });
    return () => {
      active = false;
    };
  }, [flying, landings, readAt, operatorId, resource, store, drafts, engine, check]);
  useEffect(() => {
    let active = true;
    // Confirmed again by this read: until it is, no read of the device makes the visit ready.
    allowed.current = false;
    const asked = engine.getSnapshot().scope;
    void inTurn(reads, async () => {
      if (!active) return;
      if (!operatorId) {
        setStatus('ready');
        return;
      }
      await settled(store, resource);
      const scope = await store.scope(asked);
      let at = 0;
      const found = await drafts.restore(scope, resource, isClockAttempt, async () => {
        await engine.verifyEntry({ selfContext: true });
        const current = engine.getSnapshot();
        // The landings it knows of are counted once the access is checked, right before the device is
        // read.
        at = landingsOf(engine, resource);
        const ok =
          current.branch?.role === 'Member' &&
          current.selfContext?.operatorId === operatorId &&
          current.selfStatus === 'ready';
        if (active) allowed.current = ok;
        return ok;
      });
      if (!active) return;
      // A tap landed since it read the device: what it found is not shown (the read that landing asks
      // shows what is there); the access it checked holds.
      if (landingsOf(engine, resource) === at) {
        if (
          found.status === 'corrupt' ||
          (found.status === 'found' && found.value.input.operatorId !== operatorId)
        )
          throw new Error('O contexto do toque guardado não pôde ser validado.');
        setHeld(found.status === 'found' ? { scope, draft: found.value } : null);
        knownAt(at);
      }
      setStatus('ready');
    }).catch((failure) => {
      if (active) {
        setError(failure);
        setStatus('failed');
      }
    });
    return () => {
      active = false;
    };
  }, [operatorId, resource, store, drafts, engine, check]);
  /** A tap of this person is on the way, or came back and this visit did not read the device since. */
  const away = flying || readAt !== landings;
  return {
    status,
    held,
    review,
    reading,
    error,
    away,
    /** Away, and not answered yet (otherwise its records are being read again). */
    sending: flying && !answered,
    blocked: status !== 'ready' || held !== null || away,
    retryCheck: () => {
      allowed.current = false;
      setStatus('checking');
      setError(null);
      setCheck((value) => value + 1);
    },
    /**
     * A tap is asked: it is on the way for every visit until the returned `land` is called, once it
     * was answered and what it left on the device is settled (`answered` once its answer came). Null,
     * and nothing may leave, while another tap of this person is on the way.
     */
    depart: () => {
      if (onTheWay(engine, resource)) return null;
      const flown = flight(engine, resource);
      flown.depart();
      return {
        answered: () => flown.answer(),
        land: () => {
          flown.land();
          // This visit knows how its own tap ended: it does not read the device again for it.
          if (alive.current) knownAt(landingsOf(engine, resource));
        },
      };
    },
    begin: async (date: CalendarDate, action: 'Open' | 'Close') => {
      if (!operatorId || status !== 'ready' || held)
        throw new Error('Confira o toque anterior antes de continuar.');
      // Kept in the session scope it was asked in: once that moved on, nothing is kept, nor sent.
      const asked = engine.getSnapshot().scope;
      const holding = await line.queue(async () => {
        const scope = await store.scope(asked);
        const draft = await drafts.save(scope, resource, { operatorId, date, action }, null);
        return { scope, draft };
      });
      store.assert(holding.scope);
      setHeld(holding);
      setReview(null);
      setError(null);
      return holding;
    },
    confirmed: async (holding: HeldAttempt) => {
      await line.queue(() => drafts.acknowledge(holding.scope, resource, holding.draft.revision));
      store.assert(holding.scope);
      setHeld(null);
      setReview(null);
    },
    reread: async () => {
      if (!held || reading) return;
      setReading(true);
      setReview(null);
      setError(null);
      try {
        store.assert(held.scope);
        const date = held.draft.input.date;
        const rows = (
          await getTimeentry(
            { Mine: true, DateFrom: date, DateTo: date, Page: 1, PageSize: 10 },
            { client },
          )
        ).data.items;
        const details = await Promise.all(
          rows.map(async (row) => (await getTimeentryTimeEntryId(row.id, { client })).data),
        );
        store.assert(held.scope);
        setReview(details);
      } catch (failure) {
        if (engine.getSnapshot().scope === held.scope.generation) setError(failure);
      } finally {
        if (engine.getSnapshot().scope === held.scope.generation) setReading(false);
      }
    },
    reviewed: async () => {
      // Not while a tap is on the way: what is reviewed may still be answered.
      if (!held || review === null || onTheWay(engine, resource)) return false;
      try {
        await line.queue(() => drafts.acknowledge(held.scope, resource, held.draft.revision));
        store.assert(held.scope);
        setHeld(null);
        setReview(null);
        setError(null);
        return true;
      } catch (failure) {
        if (engine.getSnapshot().scope === held.scope.generation) setError(failure);
        return false;
      }
    },
  };
}
