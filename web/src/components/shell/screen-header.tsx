'use client';

import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { Crumb } from '@/components/ui/page-header';

// The shell renders one PageHeader per route (design/specs/components/page-header.md). A screen
// fills its own parts — the context line naming its scope, a status badge and its main actions —
// with `<ScreenHeader>`, which renders them into the header through portals, so they stay part of
// the screen's own React tree (its state, handlers and queries). A screen with a validated origin
// supplies it with `useScreenOrigin`, so the header's breadcrumb / **Voltar para** follows the
// screen's own navigation. Without them the shell's fallback context and catalog origin remain.

type Part = 'context' | 'actions' | 'status';

export interface ScreenOrigin {
  readonly crumbs: readonly Crumb[];
  readonly navigate: (href: string) => void;
}

interface Registry {
  readonly slots: Readonly<Record<Part, HTMLElement | null>>;
  readonly claim: (part: Part, delta: 1 | -1) => void;
  readonly setOrigin: (origin: ScreenOrigin | null) => void;
}

const ScreenHeaderContext = createContext<Registry | null>(null);

/** The shell's side: slots for the header and what the current screen claimed. */
export function useScreenHeaderHost() {
  const [claims, setClaims] = useState<Record<Part, number>>({
    context: 0,
    actions: 0,
    status: 0,
  });
  const [slots, setSlots] = useState<Record<Part, HTMLElement | null>>({
    context: null,
    actions: null,
    status: null,
  });
  const [origin, setOrigin] = useState<ScreenOrigin | null>(null);
  const claim = useCallback((part: Part, delta: 1 | -1) => {
    setClaims((current) => ({ ...current, [part]: Math.max(0, current[part] + delta) }));
  }, []);
  // One stable ref per part: a new ref function each render would detach and re-attach the slot.
  const refs = useMemo(() => {
    const ref = (part: Part) => (element: HTMLElement | null) =>
      setSlots((current) =>
        current[part] === element ? current : { ...current, [part]: element },
      );
    return { context: ref('context'), actions: ref('actions'), status: ref('status') };
  }, []);
  const registry = useMemo<Registry>(() => ({ slots, claim, setOrigin }), [slots, claim]);
  const slot = (part: Part) => <span ref={refs[part]} className="contents" />;
  return {
    registry,
    origin,
    context: (fallback: ReactNode) => (claims.context > 0 ? slot('context') : fallback),
    actions: claims.actions > 0 ? slot('actions') : undefined,
    status: claims.status > 0 ? slot('status') : undefined,
  };
}

export function ScreenHeaderProvider({
  registry,
  children,
}: {
  readonly registry: Registry;
  readonly children: ReactNode;
}) {
  return <ScreenHeaderContext.Provider value={registry}>{children}</ScreenHeaderContext.Provider>;
}

function useClaim(registry: Registry | null, part: Part, active: boolean) {
  useLayoutEffect(() => {
    if (!registry || !active) return;
    registry.claim(part, 1);
    return () => registry.claim(part, -1);
    // `claim` is stable; re-run only when presence changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry?.claim, part, active]);
}

/**
 * The screen's own header parts. `context` is the line naming this screen's scope (date, account,
 * period, status, mode) — not the branch or role, which the top bar shows; `actions` holds at most
 * one primary. Outside the shell (tests, styleguide) it renders the parts in place.
 */
export function ScreenHeader({
  context,
  actions,
  status,
}: {
  readonly context?: ReactNode;
  readonly actions?: ReactNode;
  readonly status?: ReactNode;
}) {
  const registry = useContext(ScreenHeaderContext);
  useClaim(registry, 'context', context != null && context !== false);
  useClaim(registry, 'actions', actions != null && actions !== false);
  useClaim(registry, 'status', status != null && status !== false);
  if (!registry)
    return (
      <div className="flex flex-col gap-stack-xs">
        {context ? <div className="type-body text-text-secondary">{context}</div> : null}
        {status}
        {actions ? <div className="flex flex-wrap gap-inline-md">{actions}</div> : null}
      </div>
    );
  const into = (node: ReactNode, part: Part) => {
    const target = registry.slots[part];
    return node != null && node !== false && target ? createPortal(node, target) : null;
  };
  return (
    <>
      {into(context, 'context')}
      {into(status, 'status')}
      {into(actions, 'actions')}
    </>
  );
}

/**
 * Supplies the header's origin from the screen's own validated navigation. `navigate` may change
 * identity every render; the latest one is always used.
 */
export function useScreenOrigin(crumbs: readonly Crumb[] | null, navigate: (href: string) => void) {
  const registry = useContext(ScreenHeaderContext);
  const latest = useRef(navigate);
  useLayoutEffect(() => {
    latest.current = navigate;
  });
  const key = crumbs ? JSON.stringify(crumbs) : '';
  const setOrigin = registry?.setOrigin;
  useLayoutEffect(() => {
    if (!setOrigin || !key) return;
    setOrigin({
      crumbs: JSON.parse(key) as Crumb[],
      navigate: (href) => latest.current(href),
    });
    return () => setOrigin(null);
  }, [setOrigin, key]);
}
