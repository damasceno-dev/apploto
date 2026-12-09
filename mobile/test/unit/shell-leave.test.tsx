import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useEffect as mockEffect, useState, type ReactElement } from 'react';
import { Keyboard } from 'react-native';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider, useShell } from '../../src/shell/provider';
import { SessionMenu } from '../../src/shell/menu';
import { NavigationStack } from '../../src/shell/stack';
import { LEAVE_WAIT_MS, useClosing, useLeaveSource } from '../../src/shell/leave';
import { DISMISS_MS } from '../../src/ui/overlay';
import { emailPartitionKey, nativeDeviceStore } from '../../src/storage/native';
import { ScopedDeviceStore } from '../../src/storage/scoped';
import { branchId, deferred, otherBranch, rig } from './support';
import { renderThemed } from './ui/support';

let mockPath = '/gestao/fila';
const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  dismissAll: jest.fn(),
  setParams: jest.fn(),
  canDismiss: () => true,
  canGoBack: () => false,
};
/** What the app's native stack was last given. */
const mockStack: { options: Record<string, unknown> | null } = { options: null };
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  usePathname: () => mockPath,
  useGlobalSearchParams: () => ({}),
  useLocalSearchParams: () => ({}),
  useRouter: () => mockRouter,
  useFocusEffect: (callback: () => void | (() => void)) => mockEffect(callback, [callback]),
  Stack: ({ screenOptions }: { screenOptions: Record<string, unknown> }) => {
    mockStack.options = screenOptions;
    return null;
  },
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));

const LEAVE_WAITING = 'Guardando o texto digitado…';
const LEAVE_UNKEPT = 'Sair sem o texto digitado?';
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
/** The screen went: replaced, back to an origin, or under another one. */
const left = () =>
  mockRouter.replace.mock.calls.length +
  mockRouter.dismissTo.mock.calls.length +
  mockRouter.push.mock.calls.length;

/** One form, as the shell sees it: what the test says was typed and how its writes end. */
function form() {
  const state = {
    only: false,
    gaveUp: 0,
    settled: 0,
    writes: deferred<boolean>(),
    show: (_only: boolean): void => undefined,
  };
  function Form() {
    const [only, setOnly] = useState(false);
    mockEffect(() => {
      state.show = setOnly;
    }, []);
    useLeaveSource(
      {
        onlyHere: () => state.only,
        settle: async () => {
          state.settled += 1;
          if (await state.writes.promise) {
            state.only = false;
            state.show(false);
          }
        },
        giveUp: () => {
          state.gaveUp += 1;
          state.only = false;
          state.show(false);
        },
      },
      only,
    );
    return null;
  }
  return {
    state,
    Form,
    /** Something is typed: its write is on the way. */
    type: () =>
      act(async () => {
        state.only = true;
        state.writes = deferred<boolean>();
        state.show(true);
      }),
    /** Its writes end: on the device (`true`) or not. */
    written: (kept: boolean) => act(async () => state.writes.resolve(kept)),
  };
}

/** Holds the device's writes (`setItem`) or removals (`removeItem`) of the screen's place. */
function holdPlace(kind: 'setItem' | 'removeItem') {
  const gate = deferred<void>();
  const held: string[] = [];
  const mock = nativeDeviceStore[kind] as jest.Mock;
  const original = mock.getMockImplementation()!;
  mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.shell.navigation.v1:')) {
      held.push(key);
      await gate.promise;
    }
    return original(key, ...rest);
  });
  undo.push(() => mock.mockImplementation(original));
  return { held, release: () => act(async () => gate.resolve()) };
}
/** What a test changed in the device's mock, put back after it. */
const undo: (() => void)[] = [];
async function placeKey(r: Awaited<ReturnType<typeof mount>>) {
  const user = r.engine.getSnapshot().user!;
  return `loto.shell.navigation.v1:${user.userId}:${await emailPartitionKey(user.email)}:${branchId}`;
}

const shell: { current: ReturnType<typeof useShell> | null } = { current: null };
function Grab() {
  const value = useShell();
  mockEffect(() => {
    shell.current = value;
  });
  return null;
}

afterEach(() => {
  undo.splice(0).forEach((step) => step());
});

beforeEach(async () => {
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
  mockPath = '/gestao/fila';
  mockStack.options = null;
  shell.current = null;
  jest.clearAllMocks();
});

/** What `mount` rendered, rendered again (new elements) once another screen shows (`goTo`). */
const mounted: { view: ReturnType<typeof renderThemed> | null; tree: (() => ReactElement) | null } =
  { view: null, tree: null };
async function mount(...forms: readonly ReturnType<typeof form>[]) {
  const r = rig();
  r.role('Manager');
  await r.ready();
  const tree = () => (
    <SessionProvider engine={r.engine} lifecycle={false}>
      <ShellProvider>
        <Grab />
        {forms.map(({ Form }, index) => (
          <Form key={index} />
        ))}
        <SessionMenu />
        <NavigationStack />
      </ShellProvider>
    </SessionProvider>
  );
  mounted.tree = tree;
  mounted.view = renderThemed(tree());
  await waitFor(() => expect(shell.current).not.toBeNull());
  await wait(50);
  return r;
}
/** Another screen shows: the person went there, or the app took them there. */
async function goTo(path: string) {
  mockPath = path;
  mounted.view!.rerenderThemed(mounted.tree!());
  await wait(50);
}
/** Starts a way out without waiting for it; `done` once it ended (gone or not). */
function start(way: () => Promise<unknown>) {
  const state = { done: false };
  void way().then(() => {
    state.done = true;
  });
  return state;
}

describe('leaving a screen while something typed there is not on the device yet', () => {
  it('nothing typed is only on a screen: the way out goes at once, without a question', async () => {
    const a = form();
    await mount(a);
    await act(() => shell.current!.back());
    expect(left()).toBe(1);
    expect(a.state.settled).toBe(0);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
  });

  it('waits for the writes in silence, and goes once they are on the device', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const going = start(() => shell.current!.back());
    await wait(100);
    expect(left()).toBe(0);
    expect(going.done).toBe(false);
    await a.written(true);
    await waitFor(() => expect(going.done).toBe(true));
    expect(left()).toBe(1);
    expect(a.state.settled).toBe(1);
    expect(a.state.gaveUp).toBe(0);
    expect(screen.queryByText(LEAVE_WAITING)).toBeNull();
    expect(screen.queryByText(LEAVE_UNKEPT)).toBeNull();
  });

  it('a write that takes longer says so; once it is on the device the screen goes', async () => {
    const a = form();
    await mount(a);
    await a.type();
    start(() => shell.current!.back());
    await wait(LEAVE_WAIT_MS - 150);
    expect(screen.queryByText(LEAVE_WAITING)).toBeNull();
    await screen.findByText(LEAVE_WAITING);
    expect(left()).toBe(0);
    await a.written(true);
    await waitFor(() => expect(left()).toBe(1));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    expect(a.state.gaveUp).toBe(0);
  });

  it('while it waits, the person may give the text up and go', async () => {
    const a = form();
    await mount(a);
    await a.type();
    start(() => shell.current!.back());
    await screen.findByText(LEAVE_WAITING);
    fireEvent.press(screen.getByTestId('leave-discard'));
    await waitFor(() => expect(left()).toBe(1));
    expect(a.state.gaveUp).toBe(1);
  });

  it('writes that end without the text on the device ask; staying keeps the screen and gives nothing up', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const going = start(() => shell.current!.back());
    await screen.findByText(LEAVE_WAITING);
    await a.written(false);
    // The same question, now saying the text is not kept.
    await screen.findByText(LEAVE_UNKEPT);
    expect(screen.queryByText(LEAVE_WAITING)).toBeNull();
    fireEvent.press(screen.getByTestId('leave-stay'));
    await waitFor(() => expect(going.done).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    await wait(100);
    expect(left()).toBe(0);
    expect(a.state.gaveUp).toBe(0);
  });

  it.each([
    ['back', () => shell.current!.back()],
    ['a link', () => shell.current!.navigate('/relatorios/dashboard')],
    [
      'a link that keeps this screen under it',
      () => shell.current!.navigate('/relatorios/dashboard', true),
    ],
    [
      'a replacement that keeps the origins',
      () => shell.current!.replacePreservingOrigin('/relatorios/dashboard'),
    ],
    ['the branch switch', () => shell.current!.switchBranch()],
  ])('%s asks before it goes, and goes once the text is given up', async (_name, way) => {
    const a = form();
    const r = await mount(a);
    await a.type();
    const going = start(way);
    await a.written(false);
    await screen.findByText(LEAVE_UNKEPT);
    expect(left()).toBe(0);
    expect(going.done).toBe(false);
    expect(r.engine.getSnapshot().branch).not.toBeNull();
    fireEvent.press(screen.getByTestId('leave-discard'));
    await waitFor(() => expect(going.done).toBe(true));
    expect(left()).toBe(1);
    expect(a.state.gaveUp).toBe(1);
  });

  it('one question at a time: another way out asked meanwhile is not taken', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const going = start(() => shell.current!.back());
    await wait(50);
    const other = start(() => shell.current!.navigate('/relatorios/dashboard', true));
    await waitFor(() => expect(other.done).toBe(true));
    expect(left()).toBe(0);
    await a.written(true);
    await waitFor(() => expect(going.done).toBe(true));
    expect(left()).toBe(1);
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it('giving up gives up only what is not on the device', async () => {
    const a = form();
    const b = form();
    await mount(a, b);
    await a.type();
    start(() => shell.current!.back());
    await a.written(false);
    await screen.findByText(LEAVE_UNKEPT);
    fireEvent.press(screen.getByTestId('leave-discard'));
    await waitFor(() => expect(left()).toBe(1));
    expect(a.state.gaveUp).toBe(1);
    expect(b.state.gaveUp).toBe(0);
    // Nothing of b was only on the screen: it was not waited for either.
    expect(b.state.settled).toBe(0);
  });

  it('logging out closes the menu, asks once the menu is gone, and goes on when the text is kept or given up, the keyboard put away right before the session goes', async () => {
    const a = form();
    const r = await mount(a);
    const keyboard = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
    const ending = jest.spyOn(r.engine, 'logout');
    undo.push(
      () => keyboard.mockRestore(),
      () => ending.mockRestore(),
    );
    await a.type();
    fireEvent.press(screen.getByTestId('session-menu'));
    await screen.findByText('Sua conta');
    fireEvent.press(screen.getByTestId('logout'));
    await waitFor(() => expect(screen.queryByText('Sua conta')).toBeNull());
    // The menu is still closing (iOS presents one modal at a time): the question waits for it.
    await wait(LEAVE_WAIT_MS + 200);
    expect(screen.queryByText(LEAVE_WAITING)).toBeNull();
    await wait(DISMISS_MS - LEAVE_WAIT_MS);
    await screen.findByText(LEAVE_WAITING);
    fireEvent.press(screen.getByTestId('leave-stay'));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    await wait(100);
    expect(r.calls.filter((call) => call.path === '/user/logout')).toHaveLength(0);
    expect(r.engine.getSnapshot().status).toBe('branch');
    expect(screen.queryByText('Sua conta')).toBeNull();
    // Asked again, the text reaches the device: the menu comes back and the logout goes on.
    fireEvent.press(screen.getByTestId('session-menu'));
    await screen.findByText('Sua conta');
    fireEvent.press(screen.getByTestId('logout'));
    await waitFor(() => expect(screen.queryByText('Sua conta')).toBeNull());
    await a.written(true);
    await waitFor(() => expect(r.engine.getSnapshot().status).toBe('anonymous'));
    expect(r.calls.filter((call) => call.path === '/user/logout')).toHaveLength(1);
    expect(a.state.gaveUp).toBe(0);
    // Nothing typed after the last check reaches the screen: the keyboard goes right before the
    // session does.
    expect(ending).toHaveBeenCalledTimes(1);
    expect(keyboard.mock.invocationCallOrder).toContain(ending.mock.invocationCallOrder[0]! - 1);
  });

  it('after the question, the menu opens again only once the question is gone, to confirm the logout', async () => {
    const a = form();
    const r = await mount(a);
    // Work kept on the device: the logout is confirmed in the menu.
    const user = r.engine.getSnapshot().user!;
    await nativeDeviceStore.setItem(
      `loto.draft.v1:${user.userId}:${await emailPartitionKey(user.email)}:${branchId}:native-note`,
      '{}',
    );
    await a.type();
    fireEvent.press(screen.getByTestId('session-menu'));
    await screen.findByText('Sua conta');
    fireEvent.press(screen.getByTestId('logout'));
    await screen.findByText(LEAVE_WAITING);
    await a.written(true);
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    // The question is still closing (iOS presents one modal at a time): the menu waits for it.
    await wait(DISMISS_MS - 200);
    expect(screen.queryByText('Sua conta', { includeHiddenElements: true })).toBeNull();
    expect(screen.queryByText('Sair da conta?', { includeHiddenElements: true })).toBeNull();
    await screen.findByText('Sair da conta?');
    expect(r.calls.filter((call) => call.path === '/user/logout')).toHaveLength(0);
    fireEvent.press(screen.getByText('Sair e manter os dados'));
    await waitFor(() => expect(r.engine.getSnapshot().status).toBe('anonymous'));
    expect(a.state.gaveUp).toBe(0);
  });

  it('the iOS back swipe is off while something typed is only on a screen', async () => {
    const a = form();
    await mount(a);
    expect(mockStack.options).toMatchObject({ gestureEnabled: true });
    await a.type();
    await waitFor(() => expect(mockStack.options).toMatchObject({ gestureEnabled: false }));
    start(() => shell.current!.back());
    await a.written(true);
    await waitFor(() => expect(mockStack.options).toMatchObject({ gestureEnabled: true }));
  });

  it.each([
    ['back', () => shell.current!.back()],
    ['a link', () => shell.current!.navigate('/relatorios/dashboard')],
    [
      'a link that keeps this screen under it',
      () => shell.current!.navigate('/relatorios/dashboard', true),
    ],
    [
      'a replacement that keeps the origins',
      () => shell.current!.replacePreservingOrigin('/relatorios/dashboard'),
    ],
  ])(
    '%s changes the route right after the decision; the place is written after it',
    async (_name, way) => {
      const a = form();
      const r = await mount(a);
      const place = holdPlace('setItem');
      const going = start(way);
      // The screen goes while its place is still being written: nothing waits between the decision
      // and the route change, so nothing typed in between can go with the screen unasked.
      await waitFor(() => expect(left()).toBe(1));
      expect(place.held.length).toBeGreaterThan(0);
      await waitFor(() => expect(going.done).toBe(true));
      await place.release();
      await waitFor(async () =>
        expect(await nativeDeviceStore.getItem(await placeKey(r))).not.toBeNull(),
      );
    },
  );

  it('the branch switch asks about what was typed while it cleared the device, right before the branch goes; staying keeps the place', async () => {
    const a = form();
    const r = await mount(a);
    const key = await placeKey(r);
    await waitFor(async () => expect(await nativeDeviceStore.getItem(key)).not.toBeNull());
    const place = holdPlace('removeItem');
    const going = start(() => shell.current!.switchBranch());
    await waitFor(() => expect(place.held).toHaveLength(1));
    // Typed after the first decision, while the device is being cleared; its write fails.
    await a.type();
    await a.written(false);
    await place.release();
    await screen.findByText(LEAVE_UNKEPT);
    expect(r.engine.getSnapshot().branch).not.toBeNull();
    expect(left()).toBe(0);
    fireEvent.press(screen.getByTestId('leave-stay'));
    await waitFor(() => expect(going.done).toBe(true));
    await wait(100);
    expect(r.engine.getSnapshot().branch).not.toBeNull();
    expect(left()).toBe(0);
    expect(a.state.gaveUp).toBe(0);
    // The place the switch had cleared is written again.
    await waitFor(async () => expect(await nativeDeviceStore.getItem(key)).not.toBeNull());
  });

  it('the branch switch goes on once what was typed while it cleared the device is given up, the keyboard put away right before the branch goes', async () => {
    const a = form();
    const r = await mount(a);
    const keyboard = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => undefined);
    const selecting = jest.spyOn(r.engine, 'selectBranch');
    undo.push(
      () => keyboard.mockRestore(),
      () => selecting.mockRestore(),
    );
    const place = holdPlace('removeItem');
    const going = start(() => shell.current!.switchBranch());
    await waitFor(() => expect(place.held).toHaveLength(1));
    await a.type();
    await a.written(false);
    await place.release();
    await screen.findByText(LEAVE_UNKEPT);
    fireEvent.press(screen.getByTestId('leave-discard'));
    await waitFor(() => expect(going.done).toBe(true));
    expect(r.engine.getSnapshot().branch).toBeNull();
    expect(left()).toBe(1);
    expect(a.state.gaveUp).toBe(1);
    // Nothing typed after the last check reaches the screen: the keyboard goes right before the
    // branch does.
    expect(selecting).toHaveBeenCalledTimes(1);
    expect(keyboard.mock.invocationCallOrder).toContain(selecting.mock.invocationCallOrder[0]! - 1);
  });

  it('logging out asks about what was typed while the menu was open, right before the session goes', async () => {
    const a = form();
    const r = await mount(a);
    // Work kept on the device: the logout is confirmed in the menu.
    const user = r.engine.getSnapshot().user!;
    await nativeDeviceStore.setItem(
      `loto.draft.v1:${user.userId}:${await emailPartitionKey(user.email)}:${branchId}:native-note`,
      '{}',
    );
    fireEvent.press(screen.getByTestId('session-menu'));
    await screen.findByText('Sua conta');
    fireEvent.press(screen.getByTestId('logout'));
    await screen.findByText('Sair da conta?');
    // Typed under the menu; its write fails.
    await a.type();
    await a.written(false);
    fireEvent.press(screen.getByText('Sair e manter os dados'));
    await screen.findByText(LEAVE_UNKEPT, {}, { timeout: DISMISS_MS + 1000 });
    expect(r.calls.filter((call) => call.path === '/user/logout')).toHaveLength(0);
    expect(screen.queryByText('Sua conta', { includeHiddenElements: true })).toBeNull();
    fireEvent.press(screen.getByTestId('leave-stay'));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    await wait(DISMISS_MS + 200);
    expect(r.calls.filter((call) => call.path === '/user/logout')).toHaveLength(0);
    expect(r.engine.getSnapshot().status).toBe('branch');
    expect(a.state.gaveUp).toBe(0);
  });

  it('logging out asks again about what was typed while the question closed, before the menu opens again', async () => {
    const a = form();
    const r = await mount(a);
    const inspected = jest.spyOn(ScopedDeviceStore.prototype, 'inspectOwnWork');
    undo.push(() => inspected.mockRestore());
    await a.type();
    fireEvent.press(screen.getByTestId('session-menu'));
    await screen.findByText('Sua conta');
    fireEvent.press(screen.getByTestId('logout'));
    await screen.findByText(LEAVE_WAITING, {}, { timeout: DISMISS_MS + 1000 });
    fireEvent.press(screen.getByTestId('leave-discard'));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    // While the question is still closing, something else is typed; its write fails.
    await a.type();
    await a.written(false);
    await screen.findByText(LEAVE_UNKEPT, {}, { timeout: DISMISS_MS + 1000 });
    // Asked again with the menu still closed: nothing of the logout went on in between.
    expect(inspected).not.toHaveBeenCalled();
    expect(screen.queryByText('Sua conta', { includeHiddenElements: true })).toBeNull();
    fireEvent.press(screen.getByTestId('leave-stay'));
    await wait(DISMISS_MS + 200);
    expect(r.calls.filter((call) => call.path === '/user/logout')).toHaveLength(0);
    expect(r.engine.getSnapshot().status).toBe('branch');
    expect(a.state.gaveUp).toBe(1);
  });
});

describe('a way out of a screen asks only while the visit it was asked from shows', () => {
  /** Holds the session's answer to `path` once it is asked; `asked` says when it was. */
  function holdCheck(r: Awaited<ReturnType<typeof mount>>, path: string) {
    const state = { asked: false };
    const held = deferred<void>();
    r.intercept(async (asked) => {
      if (asked !== path) return undefined;
      state.asked = true;
      await held.promise;
      return undefined;
    });
    return { state, release: () => act(async () => held.resolve()) };
  }

  it.each([
    [
      'a place it asked to open',
      '/operator/self-context',
      () => shell.current!.navigate('/turno/hoje'),
    ],
    ['going back', '/branch/current', () => shell.current!.back()],
  ])(
    '%s, from a screen the person left while it waited for its check, asks nothing about what they typed where they went, gives nothing up there and changes no route',
    async (_name, checked, way) => {
      const a = form();
      const r = await mount(a);
      const check = holdCheck(r, checked);
      const going = start(way);
      await waitFor(() => expect(check.state.asked).toBe(true));
      // The person opens Clientes and types there: that text is not on the device.
      await goTo('/clientes');
      await a.type();
      await a.written(false);
      await check.release();
      await wait(LEAVE_WAIT_MS + 200);
      // Asked, the person would give the text up, as the question says.
      const question = screen.queryByTestId('leave-dialog');
      if (question) fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() => expect(going.done).toBe(true));
      expect(question).toBeNull();
      expect(a.state.gaveUp).toBe(0);
      expect(left()).toBe(0);
    },
  );

  it('a question shown for a screen the app then takes the person from goes at once, giving nothing up and changing no route', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const going = start(() => shell.current!.navigate('/relatorios/dashboard'));
    await a.written(false);
    await screen.findByText(LEAVE_UNKEPT);
    // Another screen shows while the question is up (an access change took the person there, say).
    await goTo('/clientes');
    await waitFor(() => expect(going.done).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    expect(a.state.gaveUp).toBe(0);
    expect(left()).toBe(0);
  });

  it('a way out whose screen the app takes the person from while its text is written ends there, and asks nothing once that write ends without it', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const going = start(() => shell.current!.navigate('/relatorios/dashboard'));
    await wait(50);
    await goTo('/clientes');
    await waitFor(() => expect(going.done).toBe(true));
    await a.written(false);
    await wait(LEAVE_WAIT_MS + 200);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    await waitFor(() => expect(going.done).toBe(true));
    expect(a.state.gaveUp).toBe(0);
    expect(left()).toBe(0);
  });

  it('a way out whose question waits for the menu to close asks nothing once another screen showed meanwhile', async () => {
    const a = form();
    await mount(a);
    await a.type();
    await a.written(false);
    fireEvent.press(screen.getByTestId('session-menu'));
    await screen.findByText('Sua conta');
    // Asked while the menu is open: the question waits for it to close.
    const going = start(() => shell.current!.navigate('/relatorios/dashboard'));
    await wait(LEAVE_WAIT_MS + 100);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    await goTo('/clientes');
    fireEvent.press(screen.getByLabelText('Fechar'));
    await waitFor(() => expect(screen.queryByText('Sua conta')).toBeNull());
    await wait(DISMISS_MS + 200);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    await waitFor(() => expect(going.done).toBe(true));
    expect(a.state.gaveUp).toBe(0);
    expect(left()).toBe(0);
  });

  it('leaving ends as a stay once the way out is no longer wanted, also when the text reached the device meanwhile', async () => {
    const a = form();
    await mount(a);
    await a.type();
    let wanted = true;
    let result: boolean | null = null;
    void shell
      .current!.mayLeave(() => wanted)
      .then((leave) => {
        result = leave;
      });
    await wait(50);
    wanted = false;
    await a.written(true);
    await waitFor(() => expect(result).not.toBeNull());
    expect(result).toBe(false);
    expect(a.state.gaveUp).toBe(0);
  });

  it('a way out asked where the app took the person is taken once the one they were taken from ended there', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const first = start(() => shell.current!.navigate('/relatorios/dashboard'));
    await wait(50);
    await goTo('/clientes');
    await waitFor(() => expect(first.done).toBe(true));
    // Asked there, a way out waits for that text too, then goes.
    let went: boolean | null = null;
    void shell.current!.navigate('/gestao/fila').then((done) => {
      went = done;
    });
    await wait(50);
    await a.written(true);
    await waitFor(() => expect(went).toBe(true));
    expect(left()).toBe(1);
  });

  it('a way out no longer wanted while its question waits for the menu to close asks nothing once it closed', async () => {
    const a = form();
    await mount(a);
    await a.type();
    await a.written(false);
    fireEvent.press(screen.getByTestId('session-menu'));
    await screen.findByText('Sua conta');
    let wanted = true;
    let result: boolean | null = null;
    void shell
      .current!.mayLeave(() => wanted)
      .then((leave) => {
        result = leave;
      });
    await wait(LEAVE_WAIT_MS + 100);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    wanted = false;
    fireEvent.press(screen.getByLabelText('Fechar'));
    await waitFor(() => expect(screen.queryByText('Sua conta')).toBeNull());
    await wait(DISMISS_MS + 200);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    await waitFor(() => expect(result).toBe(false));
    expect(a.state.gaveUp).toBe(0);
  });

  it('a way out no longer wanted when the person discards gives nothing up, and ends as a stay', async () => {
    const a = form();
    await mount(a);
    await a.type();
    await a.written(false);
    let wanted = true;
    let result: boolean | null = null;
    void shell
      .current!.mayLeave(() => wanted)
      .then((leave) => {
        result = leave;
      });
    await screen.findByText(LEAVE_UNKEPT);
    wanted = false;
    fireEvent.press(screen.getByTestId('leave-discard'));
    await waitFor(() => expect(result).toBe(false));
    expect(a.state.gaveUp).toBe(0);
  });

  it.each([
    ['nothing is typed', false],
    ['what is typed is not on the device', true],
  ])('a way out no longer wanted when it is asked ends as a stay, %s', async (_name, typed) => {
    const a = form();
    await mount(a);
    if (typed) {
      await a.type();
      await a.written(false);
    }
    let result: boolean | null = null;
    void shell
      .current!.mayLeave(() => false)
      .then((leave) => {
        result = leave;
      });
    await waitFor(() => expect(result).not.toBeNull());
    expect(result).toBe(false);
    await wait(LEAVE_WAIT_MS + 100);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    expect(a.state.gaveUp).toBe(0);
  });
});

describe('a question the person answered takes no other answer', () => {
  it('a discard handled after the person chose to stay, before the question went, gives nothing up and changes no route', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const going = start(() => shell.current!.navigate('/relatorios/dashboard'));
    await a.written(false);
    await screen.findByText(LEAVE_UNKEPT);
    const stay = screen.getByTestId('leave-stay');
    const discard = screen.getByTestId('leave-discard');
    // Both touches are handled in one turn, before React shows that the question went.
    act(() => {
      fireEvent.press(stay);
      fireEvent.press(discard);
    });
    await waitFor(() => expect(going.done).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    expect(a.state.gaveUp).toBe(0);
    expect(left()).toBe(0);
  });

  it('a discard handled in a later turn after the person chose to stay, before the question went, gives nothing up and changes no route', async () => {
    const a = form();
    await mount(a);
    await a.type();
    const going = start(() => shell.current!.navigate('/relatorios/dashboard'));
    await a.written(false);
    await screen.findByText(LEAVE_UNKEPT);
    const stay = screen.getByTestId('leave-stay');
    const discard = screen.getByTestId('leave-discard');
    // The discard comes in a later turn, and React still has not shown that the question went: the
    // dialog takes no answer before it rendered what the stay did.
    await act(async () => {
      fireEvent.press(stay);
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireEvent.press(discard);
    });
    await waitFor(() => expect(going.done).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
    expect(a.state.gaveUp).toBe(0);
    expect(left()).toBe(0);
  });

  it('the question itself refuses an answer once it ended: a discard after the stay gives nothing up and closes nothing', async () => {
    const giveUp = jest.fn();
    const source = { onlyHere: () => true, settle: async () => undefined, giveUp };
    const closing: { current: ReturnType<typeof useClosing> | null } = { current: null };
    function Sheet() {
      const value = useClosing(source);
      mockEffect(() => {
        closing.current = value;
      });
      return value.question;
    }
    renderThemed(<Sheet />);
    await waitFor(() => expect(closing.current).not.toBeNull());
    const closed = jest.fn();
    let ending: Promise<void> = Promise.resolve();
    act(() => {
      ending = closing.current!.close(closed);
    });
    await screen.findByText('Fechar sem o texto digitado?');
    // What the question's buttons call, answered twice before anything rendered (no dialog between).
    const ask = (closing.current!.question.props as { ask: { stay(): void; discard(): void } }).ask;
    act(() => {
      ask.stay();
      ask.discard();
    });
    await act(async () => {
      await ending;
    });
    expect(giveUp).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
  });
});

describe('a way out that waited while the session moved on goes no further', () => {
  /** Every route the app was sent to so far, as the router was given it. */
  const routes = () =>
    [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].map((call) =>
      JSON.stringify(call[0]),
    );
  /** Holds the first device removal of `key` (later ones go). */
  function holdFirstRemoval(key: (name: string) => boolean) {
    const gate = deferred<void>();
    let held = 0;
    const mock = nativeDeviceStore.removeItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    mock.mockImplementation(async (name: string, ...rest: unknown[]) => {
      if (key(name) && ++held === 1) await gate.promise;
      return original(name, ...rest);
    });
    undo.push(() => mock.mockImplementation(original));
    return { held: () => held, release: () => act(async () => gate.resolve()) };
  }
  /** The session moved on: another branch was chosen. */
  const another = (r: Awaited<ReturnType<typeof mount>>) =>
    act(() => r.engine.selectBranch(otherBranch));

  it('a branch switch held while it cleared the link, after another switch went through and another branch was chosen, does not clear that branch', async () => {
    const r = await mount();
    const link = holdFirstRemoval((name) => name === 'loto.navigation.intent.v1');
    const first = start(() => shell.current!.switchBranch());
    await waitFor(() => expect(link.held()).toBe(1));
    // Another switch goes through, keeping the link (removing it would wait behind the first removal).
    await act(() => shell.current!.switchBranch(true));
    expect(r.engine.getSnapshot().branch).toBeNull();
    await another(r);
    expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch);
    const before = routes().length;
    await link.release();
    await waitFor(() => expect(first.done).toBe(true));
    await wait(100);
    expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch);
    expect(routes().slice(before)).not.toContain(JSON.stringify('/filiais'));
  });

  it('a branch switch held while it cleared the screen’s place, after another branch was chosen, goes no further', async () => {
    const r = await mount();
    const key = await placeKey(r);
    await waitFor(async () => expect(await nativeDeviceStore.getItem(key)).not.toBeNull());
    const place = holdFirstRemoval((name) => name === key);
    const acknowledging = jest.spyOn(nativeDeviceStore, 'removeItem');
    const first = start(() => shell.current!.switchBranch());
    await waitFor(() => expect(place.held()).toBe(1));
    await another(r);
    const before = routes().length;
    await place.release();
    await waitFor(() => expect(first.done).toBe(true));
    await wait(100);
    expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch);
    expect(routes().slice(before)).not.toContain(JSON.stringify('/filiais'));
    // Nor does it clear the link the device keeps for the branch chosen since.
    expect(acknowledging.mock.calls.map(([name]) => name)).not.toContain(
      'loto.navigation.intent.v1',
    );
  });

  it('a branch switch still waiting for what was typed when the session moves on ends there, and the branch chosen stays', async () => {
    const a = form();
    const r = await mount(a);
    await a.type();
    const first = start(() => shell.current!.switchBranch());
    await wait(100);
    expect(first.done).toBe(false);
    await another(r);
    // The screens of the scope it waited in went, and what they waited for with them.
    await waitFor(() => expect(first.done).toBe(true));
    const before = routes().length;
    await a.written(true);
    await wait(100);
    expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch);
    expect(routes().slice(before)).not.toContain(JSON.stringify('/filiais'));
  });

  it('a branch switch asking about what was typed when the session moves on ends as a stay: the question goes, nothing is given up, and the branch chosen stays', async () => {
    const a = form();
    const r = await mount(a);
    const place = holdPlace('removeItem');
    const first = start(() => shell.current!.switchBranch());
    await waitFor(() => expect(place.held).toHaveLength(1));
    await a.type();
    await a.written(false);
    await place.release();
    await screen.findByText(LEAVE_UNKEPT);
    const before = routes().length;
    await another(r);
    await waitFor(() => expect(first.done).toBe(true));
    await wait(100);
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
    expect(a.state.gaveUp).toBe(0);
    expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch);
    expect(routes().slice(before)).not.toContain(JSON.stringify('/filiais'));
  });

  it('a mode switch held while the session was checked, after another branch was chosen, does not take that branch to the mode’s home', async () => {
    const r = await mount();
    const check = deferred<void>();
    let checks = 0;
    r.intercept(async (path) => {
      if (path === '/user/profile' && ++checks === 1) await check.promise;
      return undefined;
    });
    let switching = { done: false };
    await act(async () => {
      switching = start(() => shell.current!.switchMode('shift'));
    });
    await waitFor(() => expect(checks).toBe(1));
    await another(r);
    await wait(100);
    const before = routes().length;
    await act(async () => check.resolve());
    await waitFor(() => expect(switching.done).toBe(true));
    await wait(100);
    expect(
      routes()
        .slice(before)
        .some((route) => route.includes('/turno/hoje')),
    ).toBe(false);
    expect(shell.current!.mode).toBe('management');
  });
});

describe('the screen’s place is kept in the order the person moved', () => {
  it('a place written earlier never lands after a later one', async () => {
    const r = await mount();
    const key = await placeKey(r);
    await waitFor(async () => expect(await nativeDeviceStore.getItem(key)).not.toBeNull());
    await wait(100);
    // The write of the next place (Clientes) is held; the person moves on meanwhile.
    const gate = deferred<void>();
    let held = 0;
    const mock = nativeDeviceStore.setItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    mock.mockImplementation(async (name: string, ...rest: unknown[]) => {
      if (name === key && ++held === 1) await gate.promise;
      return original(name, ...rest);
    });
    undo.push(() => mock.mockImplementation(original));
    await act(() => shell.current!.navigate('/clientes'));
    await waitFor(() => expect(held).toBeGreaterThan(0));
    await act(() => shell.current!.navigate('/gestao/fila'));
    await wait(100);
    await act(async () => gate.resolve());
    await wait(100);
    expect(JSON.parse((await nativeDeviceStore.getItem(key))!).path).toBe('/gestao/fila');
  });
});
