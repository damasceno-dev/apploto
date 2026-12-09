import { useSyncExternalStore } from 'react';

/**
 * What a command does with its form's text on the device around one write (`DeviceDraft.sent`):
 * marked as sent right before the request first leaves, unsent again when it is refused or never
 * left, and forgotten once it is registered. An unknown outcome leaves it marked: what may have been
 * registered is never offered again as a text that was not sent. While the request is on the way, a
 * later visit of the form waits for it before the text can be taken back.
 */
export interface SentText {
  /** The send's id: its mark on the device carries it, and so does the request's record. */
  readonly id: string;
  /**
   * Right before the request first leaves. False: nothing may be sent (the text could neither be
   * marked nor removed, or the session moved on since the command began).
   */
  readonly seal: () => Promise<boolean>;
  /** The request is leaving, the first time or as a verification. */
  readonly depart: () => void;
  /** The request came back, whatever its outcome. */
  readonly land: () => void;
  /** The request was refused, or never left: the text is unsent again. */
  readonly unseal: () => void;
  /** The request was registered: the text goes (it stays marked as sent if it cannot go). */
  readonly forget: () => void;
}

/** Why a request was not sent: its text could not be marked as sent on the device. */
export const UNSEALED =
  'Nada foi enviado: este dispositivo não conseguiu marcar o texto como enviado. Tente de novo.';

/** A request held back before it left because its text could not be marked as sent. */
export class UnsealedError extends Error {
  constructor() {
    super(UNSEALED);
    this.name = 'UnsealedError';
  }
}

/**
 * A 2xx answer without the body the contract returns (only a 204 has none): the write may have been
 * applied, and what it registered cannot be read, so its outcome is unknown and its key is kept.
 */
export class UnreadableReceiptError extends Error {
  constructor() {
    super(
      'O servidor respondeu sem o comprovante. O resultado da operação não pôde ser confirmado.',
    );
    this.name = 'UnreadableReceiptError';
  }
}
/** True when an API answer carries what it registered (or is a 204, which carries nothing). */
export function readableReceipt(response: unknown): boolean {
  if (typeof response !== 'object' || response === null || !('status' in response)) return true;
  const { status, data } = response as { status: unknown; data?: unknown };
  return status === 204 || (data !== undefined && data !== null);
}

/* Requests on the way, in this app session -------------------------------------------------------- */

/** What knows the session: who and which branch a form's request belongs to. */
interface Sessioned {
  getSnapshot(): {
    readonly user: { readonly userId: string } | null;
    readonly branch: { readonly id: string } | null;
  };
}
/** By session engine, then person, branch and form: how many of its requests are on the way now. */
const flights = new WeakMap<object, Map<string, number>>();
/** By session engine, then person, branch and form: how many of its requests came back so far. */
const landings = new WeakMap<object, Map<string, number>>();
/** By session engine, then person, branch and form: how many of its requests on the way were answered. */
const answers = new WeakMap<object, Map<string, number>>();
const answersOf = (engine: object) => {
  const all = answers.get(engine) ?? new Map<string, number>();
  answers.set(engine, all);
  return all;
};
const watchers = new Set<() => void>();
const flightsOf = (engine: object) => {
  const all = flights.get(engine) ?? new Map<string, number>();
  flights.set(engine, all);
  return all;
};
const keyOf = (engine: Sessioned, resource: string) => {
  const { user, branch } = engine.getSnapshot();
  return `${user?.userId ?? ''}:${branch?.id ?? ''}:${resource}`;
};
const tell = () => watchers.forEach((watch) => watch());

/**
 * One request of a form leaves: `answer` once its answer came (what follows it is still under way),
 * `land` once it came back and what follows is done. Twice changes nothing.
 */
function departing(engine: object, key: string) {
  const all = flightsOf(engine);
  all.set(key, (all.get(key) ?? 0) + 1);
  tell();
  let answered = false;
  let landed = false;
  return {
    answer: () => {
      if (answered || landed) return;
      answered = true;
      const told = answersOf(engine);
      told.set(key, (told.get(key) ?? 0) + 1);
      tell();
    },
    land: () => {
      if (landed) return;
      landed = true;
      const left = (all.get(key) ?? 1) - 1;
      if (left > 0) all.set(key, left);
      else all.delete(key);
      if (answered) {
        const told = answersOf(engine);
        const unlanded = (told.get(key) ?? 1) - 1;
        if (unlanded > 0) told.set(key, unlanded);
        else told.delete(key);
      }
      const back = landings.get(engine) ?? new Map<string, number>();
      landings.set(engine, back);
      back.set(key, (back.get(key) ?? 0) + 1);
      tell();
    },
  };
}
/** How many requests of this form came back so far: a screen reads the device again after each. */
export function landingsOf(engine: Sessioned, resource: string) {
  return landings.get(engine)?.get(keyOf(engine, resource)) ?? 0;
}
/** Whether a request of this form (for the person and branch now in session) is on the way now. */
export function onTheWay(engine: Sessioned, resource: string) {
  return (flights.get(engine)?.get(keyOf(engine, resource)) ?? 0) > 0;
}
const subscribe = (watch: () => void) => {
  watchers.add(watch);
  return () => {
    watchers.delete(watch);
  };
};
/** Whether every request of this form on the way now was answered: only what follows is left. */
export function answeredAll(engine: Sessioned, resource: string) {
  const key = keyOf(engine, resource);
  const away = flights.get(engine)?.get(key) ?? 0;
  return away > 0 && (answers.get(engine)?.get(key) ?? 0) >= away;
}
/** `answeredAll`, followed by a screen. */
export function useAnswered(engine: Sessioned, resource: string) {
  return useSyncExternalStore(subscribe, () => answeredAll(engine, resource));
}
/** `onTheWay`, followed by a screen. */
export function useOnTheWay(engine: Sessioned, resource: string) {
  return useSyncExternalStore(subscribe, () => onTheWay(engine, resource));
}
/** `landingsOf`, followed by a screen. */
export function useLandings(engine: Sessioned, resource: string) {
  return useSyncExternalStore(subscribe, () => landingsOf(engine, resource));
}
/**
 * A handle's departures and landings, paired, for the person and branch in session when it was made:
 * what it sent and did not see come back yet.
 */
export function flight(engine: Sessioned, resource: string) {
  const key = keyOf(engine, resource);
  const away: ReturnType<typeof departing>[] = [];
  return {
    depart: () => {
      away.push(departing(engine, key));
    },
    /** The oldest of its requests on the way was answered: what follows the answer is under way. */
    answer: () => {
      away[0]?.answer();
    },
    land: () => {
      away.shift()?.land();
    },
  };
}
