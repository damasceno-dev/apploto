import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from '@/ui/button';
import { Overlay, whenNoModal } from '@/ui/overlay';

/**
 * What a form that keeps its text on the device says about leaving its screen. Every way out of a
 * screen the app takes (back, **Voltar**, a link, the menu, the mode or branch switch, logging out)
 * asks first; the iOS back swipe is off while something typed is only on a screen.
 */
export interface LeaveSource {
  /**
   * What was typed last is only on this screen: its write on the device is not done, it waits behind
   * another visit's text, or it could not be written.
   */
  readonly onlyHere: () => boolean;
  /** Resolves once the writes asked so far are done, whichever way they ended. */
  readonly settle: () => Promise<void>;
  /** The person gave up what is only on this screen: nothing of what this visit typed stays kept. */
  readonly giveUp: () => void;
}

interface Leaving {
  readonly add: (source: LeaveSource) => () => void;
  /** A source's `onlyHere` may have changed. */
  readonly changed: () => void;
  /**
   * Leaving may go on: nothing typed is only on a screen, its writes ended kept, or the person gave it
   * up. False: the person stays, or another way out is already being asked. `still` says whether the
   * way out is still wanted (a screen's way out: while the visit it was asked from shows): once it is
   * not, nothing is asked, nothing is given up, and it ends as a stay.
   */
  readonly mayLeave: (still?: () => boolean) => Promise<boolean>;
  /** Something typed is only on a screen (as of the last render). */
  readonly blocking: boolean;
  /**
   * Something typed is only on a screen at this moment. A way out that waits for anything after
   * `mayLeave()` checks this right before it goes: what was typed meanwhile is asked about too.
   */
  readonly onlyNow: () => boolean;
  /**
   * The way out being asked ends now, as a stay, if it is no longer wanted (its `still`): the shell
   * asks this once another visit shows. Its question, if up, goes, and nothing is given up.
   */
  readonly recheck: () => void;
}
const LeavingContext = createContext<Leaving | null>(null);
const nowhere: Leaving = {
  add: () => () => undefined,
  changed: () => undefined,
  mayLeave: async () => true,
  blocking: false,
  onlyNow: () => false,
  recheck: () => undefined,
};

/** How long leaving waits for a write in silence before it says so. */
export const LEAVE_WAIT_MS = 300;
/** What the question says when a screen is left, and when a form's sheet or dialog is closed. */
const COPY = {
  screen: {
    unkeptTitle: 'Sair sem o texto digitado?',
    unkeptBody:
      'O que você digitou nesta tela não está guardado neste dispositivo: ao sair, ele se perde. Continue nesta tela para revisá-lo, ou descarte-o e saia.',
    waitingBody:
      'A tela muda assim que o que você digitou estiver guardado neste dispositivo. Você também pode descartá-lo e sair agora.',
    stay: 'Continuar nesta tela',
    discard: 'Descartar o texto e sair',
  },
  sheet: {
    unkeptTitle: 'Fechar sem o texto digitado?',
    unkeptBody:
      'O que você digitou neste formulário não está guardado neste dispositivo: ao fechar, ele se perde. Continue no formulário para revisá-lo, ou descarte-o e feche.',
    waitingBody:
      'O formulário fecha assim que o que você digitou estiver guardado neste dispositivo. Você também pode descartá-lo e fechar agora.',
    stay: 'Continuar no formulário',
    discard: 'Descartar o texto e fechar',
  },
} as const;
const WAITING_TITLE = 'Guardando o texto digitado…';

type Ask = { readonly waiting: boolean; readonly stay: () => void; readonly discard: () => void };

/** One way out being decided: whose text counts, and where the question shows. */
interface Asking {
  /** The sources whose text is only on a screen now. */
  readonly only: () => readonly LeaveSource[];
  /** A source's `onlyHere` may have changed (one gave its text up). */
  readonly changed: () => void;
  /** Shows the question (null: none). */
  readonly show: (ask: Ask | null) => void;
  /** What the question waits for before it shows. */
  readonly before: () => Promise<void>;
  readonly alive: () => boolean;
  /**
   * The way out is still wanted (see `mayLeave`): checked before asking, before the question shows,
   * when the person discards and once the writes end.
   */
  readonly still?: () => boolean;
  /** Ends the question being asked (false: the person stays). */
  readonly asking: { current: ((leave: boolean) => void) | null };
  /** The `still` of the way out being asked, while it is (see `recheck`). */
  readonly wanted?: { current: (() => boolean) | null };
}

/**
 * True once nothing typed is only on a screen: its writes ended kept (after `LEAVE_WAIT_MS` in
 * silence, then saying so), or the person gave it up. False: the person stays, or another question
 * is being asked.
 */
function askToLeave(a: Asking): Promise<boolean> {
  const still = a.still ?? (() => true);
  // One question at a time: another way out asked meanwhile is not taken.
  if (a.asking.current) return Promise.resolve(false);
  // A way out no longer wanted (the person went elsewhere while it waited) asks about nothing typed
  // where they are now.
  if (!still()) return Promise.resolve(false);
  if (a.only().length === 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    /** What the question says now: a write is still on its way, or what was typed is not kept. */
    let waiting = true;
    let shown = false;
    const finish = (leave: boolean) => {
      if (a.asking.current !== finish) return;
      a.asking.current = null;
      if (a.wanted) a.wanted.current = null;
      clearTimeout(timer);
      if (a.alive()) a.show(null);
      resolve(leave);
    };
    a.asking.current = finish;
    if (a.wanted) a.wanted.current = still;
    const decide = {
      stay: () => finish(false),
      discard: () => {
        // An answer to a question that ended (the person chose to stay, say, and this touch was handled
        // before the question went from the screen) gives nothing up.
        if (a.asking.current !== finish) return;
        // Given up only for a way out still wanted: once it is not, nothing is given up.
        if (!still()) return finish(false);
        a.only().forEach((source) => source.giveUp());
        a.changed();
        finish(true);
      },
    };
    const show = () => {
      // A question already up says what it says now (its writes ended); once it is no longer wanted it
      // ends at `recheck` or at `discard`.
      if (shown) {
        if (a.alive()) a.show({ waiting, ...decide });
        return;
      }
      void a.before().then(() => {
        if (a.asking.current !== finish) return;
        if (!a.alive() || !still()) return finish(false);
        shown = true;
        a.show({ waiting, ...decide });
      });
    };
    // A write takes moments: the question shows only when it takes longer.
    const timer = setTimeout(() => {
      if (a.asking.current === finish) show();
    }, LEAVE_WAIT_MS);
    void Promise.all(a.only().map((source) => source.settle().catch(() => undefined))).then(() => {
      if (a.asking.current !== finish) return;
      clearTimeout(timer);
      if (a.only().length === 0) return finish(still());
      waiting = false;
      show();
    });
  });
}

/** The question: on leaving a screen, or (`sheet`) on closing a form's sheet or dialog. */
function LeaveQuestion({ ask, sheet = false }: { ask: Ask | null; sheet?: boolean }) {
  const copy = sheet ? COPY.sheet : COPY.screen;
  return (
    <Overlay
      visible={!!ask}
      title={ask?.waiting ? WAITING_TITLE : copy.unkeptTitle}
      description={ask?.waiting ? copy.waitingBody : copy.unkeptBody}
      variant="confirmation"
      onDismiss={() => ask?.stay()}
      testID="leave-dialog"
      footer={
        <>
          <Button
            label={copy.stay}
            testID="leave-stay"
            variant="primary"
            onPress={() => ask?.stay()}
            fullWidth
          />
          <Button
            label={copy.discard}
            testID="leave-discard"
            variant="danger"
            onPress={() => ask?.discard()}
            fullWidth
          />
        </>
      }
    />
  );
}

/** The way out of every screen: it waits for what is typed to be kept, or asks the person. */
export function LeaveProvider({ children }: { children: ReactNode }) {
  const sources = useRef(new Set<LeaveSource>());
  const [blocking, setBlocking] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  /** Ends the question being asked (false: the person stays). */
  const asking = useRef<((leave: boolean) => void) | null>(null);
  const wanted = useRef<(() => boolean) | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // The question still asked at unmount ends as a stay (`askToLeave` sets this ref, not React).
      // eslint-disable-next-line react-hooks/exhaustive-deps
      asking.current?.(false);
    };
  }, []);
  const only = useCallback(() => [...sources.current].filter((source) => source.onlyHere()), []);
  const changed = useCallback(() => {
    if (alive.current) setBlocking(only().length > 0);
  }, [only]);
  const add = useCallback(
    (source: LeaveSource) => {
      sources.current.add(source);
      changed();
      return () => {
        sources.current.delete(source);
        changed();
      };
    },
    [changed],
  );
  const mayLeave = useCallback(
    (still?: () => boolean) =>
      askToLeave({
        only,
        changed,
        show: setAsk,
        // One modal at a time (iOS): it waits for a menu or dialog still on screen or closing.
        before: whenNoModal,
        alive: () => alive.current,
        still,
        asking,
        wanted,
      }),
    [only, changed],
  );
  const onlyNow = useCallback(() => only().length > 0, [only]);
  const recheck = useCallback(() => {
    if (asking.current && wanted.current && !wanted.current()) asking.current(false);
  }, []);
  const value = useMemo(
    () => ({ add, changed, mayLeave, blocking, onlyNow, recheck }),
    [add, changed, mayLeave, blocking, onlyNow, recheck],
  );
  return (
    <LeavingContext.Provider value={value}>
      {children}
      <LeaveQuestion ask={ask} />
    </LeavingContext.Provider>
  );
}

/** The shell's way out (no question outside a configured shell). */
export function useLeaving(): Leaving {
  return useContext(LeavingContext) ?? nowhere;
}

/** Tells the shell about one form's text while the form is mounted; the source, as registered. */
export function useLeaveSource(source: LeaveSource, onlyHere: boolean): LeaveSource {
  const { add, changed } = useLeaving();
  const latest = useRef(source);
  useLayoutEffect(() => {
    latest.current = source;
  });
  const registered = useMemo<LeaveSource>(
    () => ({
      onlyHere: () => latest.current.onlyHere(),
      settle: () => latest.current.settle(),
      giveUp: () => latest.current.giveUp(),
    }),
    [],
  );
  useEffect(() => add(registered), [add, registered]);
  useEffect(() => {
    changed();
  }, [changed, onlyHere]);
  return registered;
}

/**
 * Closing a form's sheet or dialog without the person discarding its text (the backdrop, Android's
 * back, the close button, the sheet's swipe) is leaving it: it waits for what is typed there to be
 * kept, or asks (for this form only). `question` is rendered inside the sheet, which it covers. What is
 * kept stays on the device, offered when the form opens again; an explicit discard (**Cancelar**)
 * is the form's own.
 */
export function useClosing(source: LeaveSource) {
  const { changed } = useLeaving();
  const [ask, setAsk] = useState<Ask | null>(null);
  const asking = useRef<((leave: boolean) => void) | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // The question still asked at unmount ends as a stay (`askToLeave` sets this ref, not React).
      // eslint-disable-next-line react-hooks/exhaustive-deps
      asking.current?.(false);
    };
  }, []);
  /**
   * Runs `then` once nothing typed in this form is only on the screen (see `mayLeave`). It ends once
   * that ran, or once the person stays: the sheet's dismissal is under way until then (see `Overlay`).
   */
  const close = useCallback(
    (then: () => void): Promise<void> =>
      askToLeave({
        only: () => (source.onlyHere() ? [source] : []),
        changed,
        show: setAsk,
        // Shown inside the sheet: no other modal to wait for.
        before: async () => undefined,
        alive: () => alive.current,
        asking,
      }).then((go) => {
        if (go) then();
      }),
    [source, changed],
  );
  return { close, question: <LeaveQuestion ask={ask} sheet /> };
}
