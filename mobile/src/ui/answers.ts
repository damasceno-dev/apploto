import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

/**
 * A dialog or sheet takes one answer per state it showed: its actions (the footer) and its dismissal
 * (close button, backdrop, swipe, Android back). Two touches can be handled before React shows what the
 * first one did, in one turn or in a later one: the second then answers a surface the first one already
 * answered (a question the person already answered, a form already cancelled) and does nothing. Taking
 * an answer renders the surface again: once it rendered, it takes another.
 *
 * A dismissal can wait (a form closes once what is typed there is kept, or once the person decides):
 * until it ended, and the surface rendered after that, the surface takes no answer, and its actions
 * show as unavailable.
 */
export interface Answers {
  /**
   * True: this answer is taken. False: another one was taken first, or a dismissal is under way, and
   * this one does nothing.
   */
  readonly take: () => boolean;
  /** The dismissal just taken is under way until `pending` ends. */
  readonly hold: (pending: PromiseLike<unknown>) => void;
  /** A dismissal is under way. */
  readonly held: boolean;
}

const AnswersContext = createContext<Answers | null>(null);
/** Around a surface's actions only: what its body holds (fields, options, keys) is not an answer. */
export const AnswersProvider = AnswersContext.Provider;
/** The answers of the dialog or sheet whose action this is; null anywhere else. */
export const useSurfaceAnswers = () => useContext(AnswersContext);

/** A dismissal's result that says when it ends. */
export const isPending = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { then?: unknown }).then === 'function';

export function useOneAnswer(): Answers {
  const taken = useRef(false);
  /** The dismissal under way, while it is. */
  const waiting = useRef<PromiseLike<unknown> | null>(null);
  const [held, setHeld] = useState(false);
  const [, render] = useReducer((count: number) => count + 1, 0);
  // Rendered after the answer taken, and after the dismissal it started ended: the surface shows what
  // that answer did, and takes another.
  useLayoutEffect(() => {
    if (!waiting.current) taken.current = false;
  });
  const take = useCallback(() => {
    if (taken.current) return false;
    taken.current = true;
    // Whatever the answer does, the surface renders after it: an answer never keeps it from the next.
    render();
    return true;
  }, []);
  const hold = useCallback((pending: PromiseLike<unknown>) => {
    taken.current = true;
    waiting.current = pending;
    setHeld(true);
    const ended = () => {
      if (waiting.current !== pending) return;
      waiting.current = null;
      setHeld(false);
      // Taken again once the surface rendered after this: what the dismissal did shows first.
      render();
    };
    pending.then(ended, ended);
  }, []);
  return useMemo(() => ({ take, hold, held }), [take, hold, held]);
}
