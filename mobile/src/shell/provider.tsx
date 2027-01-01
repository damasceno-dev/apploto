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
import { Keyboard, Linking } from 'react-native';
import Constants from 'expo-constants';
import { capabilityLinks, parseSystemLink } from '@/account/capability';
// Expo Router's own queue of route changes (expo-router 57.0.29): `router.back()`, `push`, `replace`
// and the rest wait there until an effect after the next render dispatches them. No public API tells
// when one is asked; the router tests (`handoff-router.test.tsx`) cover this import.
import { routingQueue } from 'expo-router/build/global-state/routingQueue';
import {
  usePathname,
  useRouter,
  useGlobalSearchParams,
  useNavigationContainerRef,
  type Href,
} from 'expo-router';
import { useOptionalSession, useSession } from '@/session/provider';
import { validateResource } from '@/day/resources';
import { nativeDeviceStore, emailPartitionKey } from '@/storage/native';
import {
  destinations,
  defaultMode,
  destinationMode,
  homeKey,
  matchDestination,
  fallbackPath,
  type WorkMode,
} from './policy';
import { LeaveProvider, useLeaving } from './leave';
import {
  ShellNavigationStore,
  validateShellNavigation,
  navigationAddress,
  permittedPath,
  sameAddress,
  visitOf,
  type ShellNavigation,
} from './navigation';

export function nativeHref(path: string, branchId?: string): Href {
  if (path === '/') return '/';
  const [pathname, query = ''] = path.split('?');
  const destination = matchDestination(pathname!);
  const identityPaths = [
    '/entrar',
    '/filiais',
    '/conta',
    '/conta/senha',
    '/conta/excluir',
    '/plataforma',
    '/entrar/esqueci-senha',
    '/reset-password',
    '/invitation',
  ];
  if (!destination && !identityPaths.includes(pathname!))
    throw new Error('Invalid native destination');
  const params: Record<string, string> = Object.fromEntries(new URLSearchParams(query));
  if (destination && branchId) params.branchId = branchId;
  const parts = pathname!.split('/');
  const template = destination?.path ?? pathname!;
  template.split('/').forEach((part, index) => {
    if (part.startsWith(':')) params[part.slice(1)] = parts[index]!;
  });
  // One audited Router boundary: registry matching validates resource/calendar segments first.
  return { pathname: template.replace(/:(id|year|month)/g, '[$1]'), params } as Href;
}
/** The router's actions that take the person back: each one ends the visit shown (`leaving`). */
const BACK_ACTIONS: ReadonlySet<string> = new Set(['GO_BACK', 'POP', 'POP_TO', 'POP_TO_TOP']);
/**
 * The router's navigation container, whose actions the shell hears as they are taken (a test that
 * replaces the router module may have none).
 */
const containerOf: () => ReturnType<typeof useNavigationContainerRef> | null =
  typeof useNavigationContainerRef === 'function' ? useNavigationContainerRef : () => null;
function useShellState() {
  const { engine, snapshot, navigation } = useSession();
  // Mounted again with every session scope (`ScopeBoundary`): what it is asked once the session moved
  // on (a screen of that scope still finishing, a check still under way) changes no route.
  const [bound] = useState(() => engine.getSnapshot().scope);
  // Every way out of a screen first waits for what is typed there to be kept, or asks the person.
  // From the decision to the route change nothing is awaited: what is typed until the screen goes
  // counts (see `switchBranch` for the one way out that must wait).
  const { mayLeave, recheck } = useLeaving();
  const router = useRouter();
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const address = navigationAddress(pathname, params);
  const [mode, setMode] = useState<WorkMode>('management');
  const [origins, setOrigins] = useState<readonly string[]>([]);
  useEffect(() => capabilityLinks.guard(() => mayLeave()), [mayLeave]);
  useEffect(() => {
    const listener = Linking.addEventListener('url', ({ url }) => {
      if (parseSystemLink(url, Constants.expoConfig?.extra?.accountLinkHost).kind !== 'ordinary')
        return;
      engine.incomingNavigation();
      setOrigins([]);
    });
    return () => listener.remove();
  }, [engine]);
  const [ready, setReady] = useState(false);
  /** Bumped to write the screen's place again (a branch switch cleared it, then the person stayed). */
  const [placeAgain, setPlaceAgain] = useState(0);
  const [restored, setRestored] = useState<ShellNavigation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [logoutNotice, setLogoutNotice] = useState<string | null>(null);
  const retained = useMemo(
    () => new ShellNavigationStore(nativeDeviceStore, emailPartitionKey),
    [],
  );
  const restoredOwner = useRef<string | null>(null);
  const owner =
    snapshot.user && snapshot.branch
      ? `${snapshot.user.userId}:${snapshot.user.email}:${snapshot.branch.id}:${snapshot.branch.role}`
      : null;
  const currentDestination = matchDestination(pathname);
  const requestedMode =
    snapshot.branch && currentDestination
      ? destinationMode(currentDestination, snapshot.branch.role, mode)
      : snapshot.branch?.role === 'Member'
        ? 'shift'
        : mode;
  const effectiveMode =
    requestedMode === 'shift' &&
    snapshot.branch?.role !== 'Member' &&
    snapshot.selfStatus === 'ready' &&
    !snapshot.selfContext?.operatorId
      ? 'management'
      : requestedMode;
  /**
   * `visit` counts the visits of screens: one more each time another screen shows, or another record
   * on the screen shown (`visitOf`), coming back to one included. A row, page, period or tab changed
   * on the records shown is the same visit.
   */
  const live = useRef({ pathname: address, mode: effectiveMode, origins, visit: 0 });
  useLayoutEffect(() => {
    const before = live.current;
    const visit = before.visit + (visitOf(address) === visitOf(before.pathname) ? 0 : 1);
    live.current = { pathname: address, mode: effectiveMode, origins, visit };
    // A way out asked from the visit before ends here, as a stay (see `navigate`).
    if (visit !== before.visit) recheck();
  }, [address, effectiveMode, origins, recheck]);
  /**
   * A route change the router took for another visit ends the visit shown at once: the router may
   * show it only later (it queues the change), and what the visit shown began (a write still under
   * way, a way out being asked) takes no place from then on. A row, page, period or tab changed on
   * the records shown is the same visit.
   */
  const leaving = useCallback(
    (target: string | null) => {
      if (target !== null && visitOf(target) === visitOf(live.current.pathname)) return;
      live.current = { ...live.current, visit: live.current.visit + 1 };
      recheck();
    },
    [recheck],
  );
  /**
   * What a confirmed write still has to open, kept for the session scope: the screen that wrote it
   * may be gone (another screen covered it) and shows it again when it shows (`handoff`).
   */
  const handoffs = useRef(new Map<string, string>());
  /** What a screen leaves for its next visit in this session scope, read on demand (no re-render). */
  const [scoped] = useState(() => new Map<string, unknown>());
  /** Bumped with every change of `handoffs`: a screen shown again reads it again. */
  const [, setHandoffsChanged] = useState(0);
  // A way back taken outside the shell ends the visit shown as well, when the router takes it, not
  // when the screen it goes to shows: `router.back()` and the router's other ways back as they are
  // queued, and what the stack dispatches itself (the iOS edge swipe once the stack learns of it) as
  // it is dispatched.
  useEffect(
    () =>
      routingQueue.subscribe(() => {
        const asked = routingQueue.snapshot().at(-1);
        if (asked && BACK_ACTIONS.has(asked.type)) leaving(null);
      }),
    [leaving],
  );
  useEffect(() => {
    const container = containerOf();
    if (!container) return;
    return container.addListener('__unsafe_action__', (event) => {
      const { action, noop } = event.data;
      if (!noop && BACK_ACTIONS.has(action.type)) leaving(null);
    });
  }, [leaving]);
  // A native back (the iOS edge swipe, any stack pop outside `back()`) returns to the opener without
  // passing through `back()`: once another visit shows the latest origin's address, that origin is
  // spent, also when it is another record of the same screen. A row, page, period or tab changed on
  // the records shown (a drill-down's row and focus) never spends one.
  const shown = useRef(address);
  useEffect(() => {
    const previous = shown.current;
    shown.current = address;
    if (visitOf(previous) === visitOf(address)) return;
    setOrigins((list) => {
      const top = list.at(-1);
      return top !== undefined && sameAddress(top, address) ? list.slice(0, -1) : list;
    });
  }, [address]);
  useEffect(() => {
    const restoreKey = `${owner}:${snapshot.scope}`;
    if (restoredOwner.current === restoreKey) return;
    let alive = true;
    setReady(false);
    setOrigins([]);
    if (
      !owner ||
      !snapshot.branch ||
      !snapshot.user ||
      !['ready', 'failed'].includes(snapshot.selfStatus)
    )
      return;
    const user = snapshot.user,
      branch = snapshot.branch;
    const scope = snapshot.scope;
    void (async () => {
      const raw = await retained.read(user, branch.id);
      const candidate = await validateShellNavigation(
        raw,
        branch.role,
        Boolean(snapshot.selfContext?.operatorId),
        (path) => validateResource(engine, path),
      );
      if (!alive || engine.getSnapshot().scope !== scope) return;
      const accepted =
        candidate && (pathname === '/' || address === candidate.path) ? candidate : null;
      setRestored(accepted);
      const current = matchDestination(live.current.pathname.split('?')[0]!);
      const nextMode = current
        ? destinationMode(current, branch.role, accepted?.mode)
        : (accepted?.mode ?? defaultMode(branch.role));
      setMode(
        nextMode === 'shift' && branch.role !== 'Member' && !snapshot.selfContext?.operatorId
          ? 'management'
          : nextMode,
      );
      if (accepted) setOrigins(accepted.origins);
      restoredOwner.current = restoreKey;
      setReady(true);
    })().catch(() => {
      if (alive) {
        setMode(defaultMode(branch.role));
        setReady(true);
        setNotice('Não foi possível restaurar a navegação neste dispositivo.');
      }
    });
    return () => {
      alive = false;
    };
    // Reconcile once per authority/scope, never for every route or clock tick.
  }, [
    owner,
    snapshot.scope,
    snapshot.selfStatus,
    engine,
    retained,
    snapshot.user,
    snapshot.branch,
    snapshot.selfContext,
    pathname,
    address,
    router,
  ]);
  useEffect(() => {
    if (
      !ready ||
      !snapshot.user ||
      !snapshot.branch ||
      !permittedPath(address, snapshot.branch.role)
    )
      return;
    void retained
      .write(snapshot.user, snapshot.branch.id, {
        v: 1,
        path: address,
        mode: effectiveMode,
        origins,
      })
      .catch(() => setNotice('Não foi possível guardar a navegação neste dispositivo.'));
  }, [
    ready,
    snapshot.user,
    snapshot.branch,
    address,
    effectiveMode,
    origins,
    retained,
    placeAgain,
  ]);
  const navigate = useCallback(
    async (
      path: string,
      keepOrigin = false,
      replace = false,
      row?: string,
      preserveOrigins = false,
    ): Promise<boolean> => {
      // The visit it was asked from: once another screen or another record shows, or the same one
      // again after another (the person went elsewhere while it waited for the shift check or for what
      // is typed to be kept), it asks nothing, gives nothing up and changes no route.
      const visit = live.current.visit;
      const current = engine.getSnapshot();
      if (
        current.scope !== bound ||
        !current.user ||
        !current.branch ||
        current.status !== 'branch' ||
        !current.foreground ||
        !current.online
      )
        return false;
      const destination = matchDestination(path.split('?')[0]!);
      if (!destination || !permittedPath(path, current.branch.role)) {
        setNotice('Você não tem acesso a este destino.');
        return false;
      }
      const selectedMode = destinationMode(destination, current.branch.role, live.current.mode);
      if (selectedMode === 'shift') {
        await engine.recheckSelfContext();
        if (engine.getSnapshot().selfStatus !== 'ready') return false;
      }
      const branch = current.branch.id;
      const still = () => {
        const now = engine.getSnapshot();
        return (
          now.scope === current.scope && now.branch?.id === branch && live.current.visit === visit
        );
      };
      // Asked only while that visit shows: what is typed where the person went is not asked about.
      if (!(await mayLeave(still)) || !still()) return false;
      const fresh = engine.getSnapshot();
      const nextMode =
        selectedMode === 'shift' &&
        current.branch.role !== 'Member' &&
        !fresh.selfContext?.operatorId
          ? 'management'
          : selectedMode;
      const opener = new URL(live.current.pathname, 'https://navigation.invalid');
      // The row and focus of the screen shown, put back when the route change after them fails.
      const was = {
        row: opener.searchParams.get('row') ?? '',
        focus: opener.searchParams.get('focus') ?? '',
      };
      let marked = false;
      if (row) {
        opener.searchParams.set('row', row);
        opener.searchParams.set('focus', row);
      }
      const nextOrigins = preserveOrigins
        ? live.current.origins
        : keepOrigin
          ? [...live.current.origins, opener.pathname + opener.search].slice(-8)
          : [];
      const record: ShellNavigation = { v: 1, path, mode: nextMode, origins: nextOrigins };
      try {
        if (row) {
          router.setParams({ row, focus: row });
          marked = true;
        }
        if (replace || !keepOrigin) router.replace(nativeHref(path, current.branch.id));
        else router.push(nativeHref(path, current.branch.id));
      } catch {
        // The router could not take it: nothing changed here, and the way out says no. The row and
        // focus it marked go back to what they were.
        if (marked)
          try {
            router.setParams(was);
          } catch {
            // Nothing more to put back.
          }
        setNotice('Não foi possível abrir a tela.');
        return false;
      }
      leaving(path);
      setMode(nextMode);
      setOrigins(nextOrigins);
      // Kept after the route change (and again by the effect above, with every address).
      retained
        .write(current.user, current.branch.id, record)
        .catch(() => setNotice('Não foi possível guardar a navegação neste dispositivo.'));
      return true;
    },
    [engine, retained, router, mayLeave, bound, leaving],
  );
  /**
   * Returns to the validated origin. `result` carries only a resource the caller has just read
   * fresh (for example a created client); it is attached to a validated origin, never a fallback.
   */
  const back = useCallback(
    async (result?: { readonly clientId: string }) => {
      const before = engine.getSnapshot();
      if (before.scope !== bound) return;
      // The visit it was asked from (see `navigate`).
      const visit = live.current.visit;
      await engine.verifyEntry();
      const current = engine.getSnapshot();
      if (
        !current.branch ||
        !current.user ||
        current.status !== 'branch' ||
        current.scope !== before.scope ||
        current.branch.id !== before.branch?.id ||
        current.user.userId !== before.user?.userId
      )
        return;
      const destination = matchDestination(live.current.pathname.split('?')[0]!);
      const origin = live.current.origins.at(-1);
      const originDestination = origin ? matchDestination(origin.split('?')[0]!) : null;
      const originMode = originDestination
        ? destinationMode(originDestination, current.branch.role, live.current.mode)
        : live.current.mode;
      const candidate = origin
        ? await validateShellNavigation(
            { v: 1, path: origin, mode: originMode, origins: [] },
            current.branch.role,
            Boolean(current.selfContext?.operatorId),
            (path) => validateResource(engine, path),
          )
        : null;
      // A resource origin waits for its owning feature's fresh validator; no stored id proves access.
      let target =
        candidate?.path ??
        (destination
          ? fallbackPath(destination, live.current.mode)
          : destinations.find((d) => d.key === homeKey(defaultMode(current.branch!.role)))!.path);
      if (!permittedPath(target, current.branch.role))
        target = destinations.find(
          (d) => d.key === homeKey(defaultMode(current.branch!.role)),
        )!.path;
      if (result && candidate) {
        const url = new URL(target, 'https://navigation.invalid');
        url.searchParams.set('clientId', result.clientId);
        if (permittedPath(url.pathname + url.search, current.branch.role))
          target = url.pathname + url.search;
      }
      const still = () =>
        engine.getSnapshot().scope === current.scope && live.current.visit === visit;
      if (!(await mayLeave(still)) || !still()) return;
      const nextOrigins = candidate ? live.current.origins.slice(0, -1) : [];
      const nextMode = destinationMode(
        matchDestination(target.split('?')[0]!)!,
        current.branch.role,
        live.current.mode,
      );
      try {
        // Native history may contain repeated deep-link/resource entries. Return to the validated opener.
        if (candidate) router.dismissTo(nativeHref(target, current.branch.id));
        else router.replace(nativeHref(target, current.branch.id));
      } catch {
        // The router could not take it: nothing changed here (see `navigate`).
        setNotice('Não foi possível abrir a tela.');
        return;
      }
      leaving(target);
      setMode(nextMode);
      setOrigins(nextOrigins);
      // Kept after the route change (and again by the effect above, with every address).
      retained
        .write(current.user, current.branch.id, {
          v: 1,
          path: target,
          mode: nextMode,
          origins: nextOrigins,
        })
        .catch(() => setNotice('Não foi possível guardar a navegação neste dispositivo.'));
    },
    [engine, router, retained, mayLeave, bound, leaving],
  );
  /**
   * The visit shown now, as a check that it still shows. A way out taken after a wait (a write, a
   * read) checks the visit its action began in right before it goes: once the person went elsewhere
   * (another screen, another record, or this one again after another) or the session moved on, it
   * takes no other screen's place.
   */
  const here = useCallback(() => {
    const visit = live.current.visit;
    const scope = engine.getSnapshot().scope;
    return () => live.current.visit === visit && engine.getSnapshot().scope === scope;
  }, [engine]);

  return {
    mode: effectiveMode,
    origins,
    ready,
    restored,
    notice,
    setNotice,
    logoutNotice,
    setLogoutNotice,
    navigate,
    replacePreservingOrigin: (path: string) => navigate(path, false, true, undefined, true),
    back,
    here,
    /** A route change the router took outside the shell (the account menu): see `leaving`. */
    leaving,
    /** Kept for this session scope, read on demand: nothing re-renders when it changes. */
    scoped,
    /** What `key`'s confirmed write still has to open in this session scope, if anything. */
    handoff: (key: string) => handoffs.current.get(key) ?? null,
    /** Kept until it opens (`null`), across the screen's own remounts. */
    setHandoff: (key: string, value: string | null) => {
      if ((handoffs.current.get(key) ?? null) === value) return;
      if (value === null) handoffs.current.delete(key);
      else handoffs.current.set(key, value);
      setHandoffsChanged((n) => n + 1);
    },
    /** Logging out leaves the screen too: it waits for what is typed there, or asks (see `navigate`). */
    mayLeave,
    async switchMode(next: WorkMode) {
      // Bound to the session scope it started in (see `switchBranch`), and to the visit it was asked
      // from (see `navigate`).
      const start = engine.getSnapshot().scope;
      const visit = live.current.visit;
      await engine.refresh({ selfContext: true });
      const current = engine.getSnapshot();
      if (current.scope !== start || live.current.visit !== visit) return;
      if (current.selfStatus !== 'ready' || !current.branch) return;
      if (next === 'management' && current.branch.role === 'Member') return;
      if (next === 'shift' && current.branch.role !== 'Member' && !current.selfContext?.operatorId)
        return;
      const path = destinations.find((d) => d.key === homeKey(next))!.path;
      await navigate(path, false, true);
    },
    async resetBranchNavigation(branchId: string) {
      const current = engine.getSnapshot();
      if (current.user) await retained.clear(current.user, branchId);
    },
    async switchBranch(preserveIntent = false) {
      // The switch belongs to the session scope it started in: once the session moved on while the
      // device was being cleared (another switch went through, another branch was chosen), it goes no
      // further. A question still asked when the session moves on ends as a stay: the screens of a
      // scope, and what they ask, go with it.
      const start = engine.getSnapshot().scope;
      const moved = () => engine.getSnapshot().scope !== start;
      if (start !== bound) return;
      if (!(await mayLeave())) return;
      const current = engine.getSnapshot();
      if (current.user && current.branch) await retained.clear(current.user, current.branch.id);
      if (moved()) return;
      if (!preserveIntent) await navigation.acknowledge();
      if (moved()) return;
      // What was typed while the device was cleared counts too: asked again, right before the
      // branch goes. If the person stays, the screen's place is kept again.
      if (!(await mayLeave())) {
        setPlaceAgain((times) => times + 1);
        return;
      }
      // The branch's screens stay under a cover until the route changes: they take no more typing.
      Keyboard.dismiss();
      await engine.selectBranch(null);
      setOrigins([]);
      setReady(false);
      setMode('management');
      if (router.canDismiss()) router.dismissAll();
      router.replace(nativeHref('/filiais'));
    },
  };
}
type ShellState = ReturnType<typeof useShellState>;
const Context = createContext<ShellState | null>(null);
export function ShellProvider({ children }: { children: ReactNode }) {
  const session = useOptionalSession();
  return session ? <ConfiguredShellProvider>{children}</ConfiguredShellProvider> : children;
}
function ConfiguredShellProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const previous = useRef(pathname);
  useLayoutEffect(() => {
    if (previous.current === '/reset-password' && pathname !== previous.current) {
      capabilityLinks.clearPath(previous.current);
    }
    previous.current = pathname;
  }, [pathname]);
  return (
    <LeaveProvider>
      <ShellStateProvider>{children}</ShellStateProvider>
    </LeaveProvider>
  );
}
function ShellStateProvider({ children }: { children: ReactNode }) {
  const value = useShellState();
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useShell() {
  const value = useContext(Context);
  if (!value) throw new Error('ShellProvider is not configured.');
  return value;
}
