import type { ScopedDeviceStore } from '../storage/scoped';

/** What a visit on screen hears of the text it offers: gone from the device, or unsent again. */
export type News = 'gone' | 'unsent';

/**
 * One form's place on the device, shared by the visit on screen and those already left: their jobs on
 * the form's copy run one after another, in the order asked, and a read of the copy waits for them
 * (`settled`). A visit that reopens the form never reads what a visit before it was still removing or
 * writing.
 */
interface Slot {
  /** What is being kept or removed now. */
  job: Promise<void> | null;
  /** Tells the form on screen what became of the text it offers (by its revision). */
  readonly tell: Set<(news: News, revision: string) => void>;
}
const slots = new WeakMap<ScopedDeviceStore, Map<string, Slot>>();
export const slotOf = (store: ScopedDeviceStore, resource: string): Slot => {
  const all = slots.get(store) ?? new Map<string, Slot>();
  slots.set(store, all);
  const slot = all.get(resource) ?? { job: null, tell: new Set() };
  all.set(resource, slot);
  return slot;
};

/** Nothing of this form is being kept or removed any more: what is read next is the latest. */
export async function settled(store: ScopedDeviceStore, resource: string) {
  const slot = slotOf(store, resource);
  while (slot.job) await slot.job;
}

/** A visit's jobs on one form's copy, after every job asked before them for that form (`lineOf`). */
export interface Line {
  /** Runs `job` after every job asked before it for this form, by this visit or one already left. */
  queue<T>(job: () => Promise<T>): Promise<T>;
  /** Resolves once no job of this form is left, whichever way each one ended. */
  ended(): Promise<void>;
}
export function lineOf(store: ScopedDeviceStore, resource: string): Line {
  const slot = slotOf(store, resource);
  return {
    queue<T>(job: () => Promise<T>): Promise<T> {
      const run = (slot.job ?? Promise.resolve()).then(job);
      const done: Promise<void> = run.then(
        () => undefined,
        () => undefined,
      );
      slot.job = done;
      void done.then(() => {
        if (slot.job === done) slot.job = null;
      });
      return run;
    },
    ended: () => settled(store, resource),
  };
}
