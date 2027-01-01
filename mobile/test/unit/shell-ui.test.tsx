import {
  restoreDeletion,
  discardInvalidReceipt,
  InvalidDeletionReceipt,
} from '../../src/account/deletion-recovery';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useEffect as mockEffect, type ReactNode } from 'react';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider, useShell } from '../../src/shell/provider';
import { MobileScreen } from '../../src/shell/screen';
import { ShellNavigationStore } from '../../src/shell/navigation';
import { nativeDeviceStore, emailPartitionKey, deletionReceipt } from '../../src/storage/native';
import { ScopedDeviceStore } from '../../src/storage/scoped';
import { BranchPicker } from '../../src/shell/entry';
import { capabilityLinks } from '../../src/account/capability';
import { NavigationIntentStore } from '../../src/data/navigation';
import { managerServer } from './manager-server';
import { rig, branch, branchId, otherBranch, profile, response, deferred, userId } from './support';
import { renderThemed } from './ui/support';

let mockPath = '/';
let mockParams: Record<string, string> = {};
const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  setParams: jest.fn(),
  dismissAll: jest.fn(),
  canDismiss: () => true,
  canGoBack: () => false,
};
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  usePathname: () => mockPath,
  useGlobalSearchParams: () => mockParams,
  useLocalSearchParams: () => ({}),
  useRouter: () => mockRouter,
  useFocusEffect: (callback: () => void | (() => void)) => mockEffect(callback, [callback]),
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
beforeEach(async () => {
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
  mockPath = '/';
  mockParams = {};
  jest.clearAllMocks();
});
function mount(r: ReturnType<typeof rig>, ui = <MobileScreen />) {
  return renderThemed(
    <SessionProvider engine={r.engine} lifecycle={false}>
      <ShellProvider>{ui}</ShellProvider>
    </SessionProvider>,
  );
}
it('real Login composition keeps e-mail and clears password after a verbatim invalid-credentials response', async () => {
  const r = rig();
  r.intercept(async (path) =>
    path === '/user/login'
      ? response({ errorMessages: ['Credenciais inválidas.'] }, 401)
      : undefined,
  );
  mount(r);
  const email = await screen.findByLabelText('E-mail');
  fireEvent.changeText(email, 'fixture@example.invalid');
  fireEvent.changeText(screen.getByLabelText('Senha'), 'private');
  fireEvent.press(screen.getByTestId('login-submit'));
  expect(await screen.findByText('Credenciais inválidas.')).toBeTruthy();
  expect(screen.getByLabelText('E-mail').props.value).toBe('fixture@example.invalid');
  expect(screen.getByLabelText('Senha').props.value).toBe('');
  expect(r.calls.filter((c) => c.path === '/user/login')).toHaveLength(1);
  expect(r.calls.filter((c) => c.path === '/branch/current')).toHaveLength(0);
});
it('clears the refused current password and keeps the two new-password fields', async () => {
  const r = rig();
  await r.login();
  const refusal = 'A senha ou o e-mail estão incorretos';
  r.intercept(async (path) =>
    path === '/user/change-password' ? response({ errorMessages: [refusal] }, 401) : undefined,
  );
  mockPath = '/conta/senha';
  mount(r);
  await waitFor(() => expect(r.engine.getSnapshot().status).toBe('identity'));
  const current = 'account-current-password';
  const next = 'account-new-password';
  const repeat = 'account-repeat-password';
  fireEvent.changeText(await screen.findByTestId(current), 'wrong-fixture');
  fireEvent.changeText(screen.getByTestId(next), 'new-fixture');
  fireEvent.changeText(screen.getByTestId(repeat), 'new-fixture');
  fireEvent.press(screen.getByTestId('account-save-password'));

  expect(await screen.findByText(refusal)).toBeTruthy();
  expect(screen.getByTestId(current).props.value).toBe('');
  expect(screen.getByTestId(next).props.value).toBe('new-fixture');
  expect(screen.getByTestId(repeat).props.value).toBe('new-fixture');
  expect(r.calls.filter(({ path }) => path === '/user/change-password')).toHaveLength(1);
});
it('releases an abandoned reset so the next system invitation can open', async () => {
  jest.useFakeTimers();
  try {
    const r = rig();
    const token = 'a'.repeat(43);
    mockPath = '/reset-password';
    capabilityLinks.receive(`lotero://reset-password#token=${token}`, undefined, true);
    const view = mount(r);
    expect(await screen.findByText('Definir nova senha')).toBeTruthy();
    expect(screen.getByText('Voltar para entrar')).toBeTruthy();

    mockPath = '/entrar';
    view.rerenderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <MobileScreen />
        </ShellProvider>
      </SessionProvider>,
    );

    expect(capabilityLinks.get()).toEqual({ active: null, waiting: null });
    await act(async () => {
      await expect(capabilityLinks.receive(`lotero://invitation#token=${token}`)).resolves.toBe(
        '/invitation',
      );
    });
  } finally {
    act(() => capabilityLinks.clear());
    jest.useRealTimers();
  }
});
it.each([0, 1, 2])(
  'renders %i memberships and auto-opens only the single branch',
  async (count) => {
    const r = rig();
    await r.login();
    r.intercept(async (path) =>
      path === '/branch/my-branches'
        ? response({ branches: [branch, { ...branch, id: otherBranch }].slice(0, count) })
        : undefined,
    );
    mount(r, <BranchPicker menu={null} />);
    if (count === 0)
      expect(await screen.findByText('Você ainda não tem acesso a uma lotérica.')).toBeTruthy();
    if (count === 1) await waitFor(() => expect(r.engine.getSnapshot().status).toBe('branch'));
    if (count === 2) {
      expect(await screen.findAllByText('Filial de teste')).toHaveLength(2);
      expect(r.engine.getSnapshot().status).toBe('identity');
    }
    expect(r.calls.filter((c) => c.path === '/branch/session')).toHaveLength(count === 1 ? 1 : 0);
  },
);
it('suppresses competing branch rows while a selection is pending', async () => {
  const r = rig();
  await r.login();
  const delayed = deferred<Response>();
  r.intercept(async (path) =>
    path === '/branch/my-branches'
      ? response({ branches: [branch, { ...branch, id: otherBranch }] })
      : path === '/branch/session'
        ? delayed.promise
        : undefined,
  );
  mount(r, <BranchPicker menu={null} />);
  fireEvent.press(await screen.findByTestId('branch-' + branchId));
  fireEvent.press(screen.getByTestId('branch-' + otherBranch));
  await waitFor(() => expect(r.calls.filter((c) => c.path === '/branch/session')).toHaveLength(1));
  delayed.resolve(response({ token: 'branch-1', branch }));
  await waitFor(() => expect(r.engine.getSnapshot().status).toBe('branch'));
  expect(r.calls.filter((c) => c.path === '/branch/session')).toHaveLength(1);
});
it.each(['Member', 'Manager', 'Admin'])('guards real shell composition for %s', async (role) => {
  const r = rig();
  r.role(role);
  await r.ready();
  mockPath = role === 'Member' ? '/turno/hoje' : '/gestao/fila';
  mount(r);
  expect(await screen.findByTestId('navigation-menu')).toBeTruthy();
  fireEvent.press(screen.getByTestId('navigation-menu'));
  if (role === 'Member') expect(screen.queryByText('Fila de trabalho')).toBeNull();
  // The queue links to the Dashboard itself; the menu lists its own Dashboard entry beside it.
  else await waitFor(() => expect(screen.getAllByText('Dashboard')).toHaveLength(2));
});
it('keeps a missing link separate from a failed read and offers authorized setup destinations', async () => {
  const r = rig();
  await r.ready();
  r.intercept(async (path) =>
    path === '/operator/self-context'
      ? response({ operatorId: null, availableAccounts: [] })
      : undefined,
  );
  mockPath = '/turno/hoje';
  mount(r);
  expect(await screen.findByText('Seu login ainda não está vinculado a um operador.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Ir para Operadores' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Contas dos operadores' })).toBeTruthy();
});
it('renders a forbidden destination without exposing its future feature content', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  mockPath = '/relatorios/dashboard';
  mount(r);
  expect(await screen.findByText('Seu perfil não tem acesso a este destino.')).toBeTruthy();
  expect(
    screen.queryByText(
      'Os dados e as ações de dashboard ainda não estão disponíveis neste aplicativo.',
    ),
  ).toBeNull();
});
it('Session menu hides modes for Members and performs a real uncertain logout while preserving theme', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  mockPath = '/turno/hoje';
  r.intercept(async (path) =>
    path === '/branch/my-branches'
      ? response({ branches: [branch] })
      : path === '/user/logout'
        ? response({ errorMessages: ['Servidor indisponível.'] }, 503)
        : undefined,
  );
  const rendered = mount(r);
  await screen.findByTestId('session-menu');
  await waitFor(() => expect(r.engine.getSnapshot().selfStatus).toBe('ready'));
  fireEvent.press(screen.getByTestId('session-menu'));
  expect(await screen.findByText('Sua conta')).toBeTruthy();
  expect(screen.queryByText('Modo de trabalho')).toBeNull();
  fireEvent.press(screen.getByRole('radio', { name: 'Escuro' }));
  fireEvent.press(screen.getByTestId('logout'));
  await waitFor(() => expect(r.engine.getSnapshot().status).toBe('anonymous'));
  expect(r.calls.filter((c) => c.path === '/user/logout')).toHaveLength(1);
  expect(r.engine.getSnapshot().recovery).toContain('Não foi possível confirmar');
  expect(rendered.store.values.get('loto.theme-preference.v1')).toBe('dark');
});
it('keeps branch refusal messages after the real engine replaces the scope and permits manual recovery', async () => {
  const r = rig();
  await r.login();
  mockPath = '/filiais';
  let refused = true;
  r.intercept(async (path) =>
    path === '/branch/my-branches'
      ? response({ branches: [branch, { ...branch, id: otherBranch }] })
      : path === '/branch/session' && refused
        ? response({ errorMessages: ['Filial indisponível.'] }, 403)
        : undefined,
  );
  mount(r);
  fireEvent.press(await screen.findByTestId('branch-' + branchId));
  expect(await screen.findByText('Filial indisponível.')).toBeTruthy();
  expect(r.engine.getSnapshot().status).toBe('identity');
  refused = false;
  fireEvent.press(screen.getByTestId('branch-' + otherBranch));
  await waitFor(() => expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch));
});
it('restores an authorized shared destination in Meu turno without a competing default-home redirect', async () => {
  const r = rig();
  await r.ready();
  const nav = new ShellNavigationStore(nativeDeviceStore, emailPartitionKey);
  await nav.write(profile, branchId, {
    v: 1,
    path: '/transacoes',
    mode: 'shift',
    origins: ['/turno/hoje'],
  });
  mount(r);
  await waitFor(() =>
    expect(mockRouter.replace).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/transacoes' }),
    ),
  );
  expect(mockRouter.replace.mock.calls.some(([href]) => href?.pathname === '/gestao/fila')).toBe(
    false,
  );
});
it('a link checked in one branch, whose acknowledgement ends after another branch was chosen, opens nothing there', async () => {
  const r = rig();
  await r.ready();
  await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/transacoes', branchId);
  // The device holds the removal that acknowledges the link resumed.
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let removals = 0;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key === 'loto.navigation.intent.v1') {
      removals += 1;
      await gate.promise;
    }
    return removing(key, ...rest);
  });
  try {
    mount(r);
    await waitFor(() => expect(removals).toBe(1));
    await act(async () => {
      await r.engine.selectBranch(otherBranch);
    });
    await act(async () => gate.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    removal.mockImplementation(removing);
  }
  expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch);
  const opened = [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].filter(
    ([href]) => href?.pathname === '/transacoes',
  );
  expect(opened).toEqual([]);
});
it('a link whose acknowledgement ends after its screen rendered again is opened, and nothing replaces it', async () => {
  const r = rig();
  await r.ready();
  await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/transacoes', branchId);
  // The device holds the removal that acknowledges the link resumed.
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let removals = 0;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key === 'loto.navigation.intent.v1') {
      removals += 1;
      await gate.promise;
    }
    return removing(key, ...rest);
  });
  try {
    const view = mount(r);
    await waitFor(() => expect(removals).toBe(1));
    // The screen renders again, in the same session, while that link is being acknowledged.
    view.rerenderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <MobileScreen />
        </ShellProvider>
      </SessionProvider>,
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await act(async () => gate.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    removal.mockImplementation(removing);
  }
  const calls = [
    ...mockRouter.replace.mock.calls.map(([href], i) => ({
      href,
      at: mockRouter.replace.mock.invocationCallOrder[i]!,
    })),
    ...mockRouter.push.mock.calls.map(([href], i) => ({
      href,
      at: mockRouter.push.mock.invocationCallOrder[i]!,
    })),
  ].sort((a, b) => a.at - b.at);
  const opened = calls.findIndex(({ href }) => href?.pathname === '/transacoes');
  expect(calls[opened]?.href).toMatchObject({ params: { branchId } });
  // Nothing replaces it afterwards: neither the remembered place nor the home.
  expect(calls.slice(opened + 1)).toEqual([]);
});
it('a link whose acknowledgement ends after the person went elsewhere is not opened over where they went', async () => {
  const r = rig();
  await r.ready();
  await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/transacoes', branchId);
  // The device holds the removal that acknowledges the link resumed.
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let removals = 0;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key === 'loto.navigation.intent.v1') {
      removals += 1;
      await gate.promise;
    }
    return removing(key, ...rest);
  });
  try {
    const view = mount(r);
    await waitFor(() => expect(removals).toBe(1));
    // The person opens their account while that link is being acknowledged.
    mockPath = '/conta';
    view.rerenderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <MobileScreen />
        </ShellProvider>
      </SessionProvider>,
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await act(async () => gate.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    removal.mockImplementation(removing);
  }
  const opened = [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].filter(
    ([href]) => href?.pathname === '/transacoes',
  );
  expect(opened).toEqual([]);
});
/** Marks the link resumed as acknowledged once the device has removed it. */
function watchAcknowledgement() {
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const watch = { acknowledged: false, restore: () => removal.mockImplementation(removing) };
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const done = await removing(key, ...rest);
    if (key === 'loto.navigation.intent.v1') watch.acknowledged = true;
    return done;
  });
  return watch;
}
it('a link whose opening is refused (its shift check fails) leaves the landing for the remembered place or the home', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/turno/ponto', branchId);
  const watch = watchAcknowledgement();
  // Once the link is acknowledged, the shift check its opening asks fails.
  r.intercept(async (path) =>
    watch.acknowledged && path === '/operator/self-context'
      ? response({ errorMessages: ['Serviço indisponível.'] }, 503)
      : undefined,
  );
  try {
    mount(r);
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith(
        expect.objectContaining({ pathname: '/turno/hoje' }),
      ),
    );
  } finally {
    watch.restore();
  }
  expect(watch.acknowledged).toBe(true);
  expect(r.engine.getSnapshot().selfStatus).toBe('failed');
  const opened = [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].filter(
    ([href]) => href?.pathname === '/turno/ponto',
  );
  expect(opened).toEqual([]);
});
it('a link whose route cannot be dispatched leaves the landing for the remembered place or the home', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/turno/ponto', branchId);
  // The router refuses that route (as before its root layout is mounted).
  mockRouter.replace.mockImplementation((href?: { pathname?: string }) => {
    if (href?.pathname === '/turno/ponto')
      throw new Error('Attempted to navigate before mounting the Root Layout component.');
  });
  try {
    mount(r);
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith(
        expect.objectContaining({ pathname: '/turno/hoje' }),
      ),
    );
    expect(mockRouter.replace).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/turno/ponto' }),
    );
  } finally {
    mockRouter.replace.mockImplementation(() => undefined);
  }
});
it('a link checked again while it is being opened (its screen rendered again) is opened, and nothing replaces it', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/turno/ponto', branchId);
  const watch = watchAcknowledgement();
  // The shift check the link's opening asks waits until released.
  let asked = false;
  const held = deferred<void>();
  r.intercept(async (path) => {
    if (!watch.acknowledged || path !== '/operator/self-context') return undefined;
    asked = true;
    await held.promise;
    return undefined;
  });
  try {
    const view = mount(r);
    await waitFor(() => expect(asked).toBe(true));
    // The screen renders again, where it was, while that link is being opened.
    view.rerenderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <MobileScreen />
        </ShellProvider>
      </SessionProvider>,
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await act(async () => held.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    watch.restore();
  }
  // The link only: neither the remembered place nor the home, before it or after it.
  expect(
    [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].map(
      ([href]) => href?.pathname,
    ),
  ).toEqual(['/turno/ponto']);
});
it('a link whose shift check ends after the person went elsewhere is not opened over where they went', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/turno/ponto', branchId);
  const watch = watchAcknowledgement();
  // The shift check the link's opening asks waits until released.
  let asked = false;
  const held = deferred<void>();
  r.intercept(async (path) => {
    if (!watch.acknowledged || path !== '/operator/self-context') return undefined;
    asked = true;
    await held.promise;
    return undefined;
  });
  try {
    const view = mount(r);
    await waitFor(() => expect(asked).toBe(true));
    // The person opens their account while that check waits.
    mockPath = '/conta';
    view.rerenderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <MobileScreen />
        </ShellProvider>
      </SessionProvider>,
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await act(async () => held.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    watch.restore();
  }
  expect(watch.acknowledged).toBe(true);
  // Neither the link nor the home replaces the account screen.
  const routed = [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].filter(
    ([href]) => ['/turno/ponto', '/turno/hoje'].includes(href?.pathname),
  );
  expect(routed).toEqual([]);
});
it.each([
  [
    'a place it asked to open',
    '/operator/self-context',
    (shell: ReturnType<typeof useShell>) => shell.navigate('/turno/hoje'),
  ],
  [
    'another work mode',
    '/operator/self-context',
    (shell: ReturnType<typeof useShell>) => shell.switchMode('shift'),
  ],
  ['going back', '/branch/current', (shell: ReturnType<typeof useShell>) => shell.back()],
])(
  'a screen the person left while %s waited for its check changes no route',
  async (_, checked, ask) => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/fila';
    const shells: ReturnType<typeof useShell>[] = [];
    function Shell() {
      const shell = useShell();
      useEffect(() => {
        shells.push(shell);
      }, [shell]);
      return null;
    }
    const view = mount(r, <Shell />);
    await waitFor(() => expect(shells.length).toBeGreaterThan(0));
    const asked = deferred<void>();
    const held = deferred<void>();
    r.intercept(async (path) => {
      if (path !== checked) return undefined;
      asked.resolve();
      await held.promise;
      return undefined;
    });
    let going: Promise<unknown> = Promise.resolve();
    await act(async () => {
      going = ask(shells.at(-1)!);
      await asked.promise;
    });
    // The person goes elsewhere while it waits.
    mockPath = '/conta';
    view.rerenderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <Shell />
        </ShellProvider>
      </SessionProvider>,
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    mockRouter.replace.mockClear();
    mockRouter.push.mockClear();
    mockRouter.dismissAll.mockClear();
    await act(async () => {
      held.resolve();
      await going;
    });
    expect([
      ...mockRouter.replace.mock.calls,
      ...mockRouter.push.mock.calls,
      ...mockRouter.dismissAll.mock.calls,
    ]).toEqual([]);
  },
);
it('a place asked from a screen whose row changed while it waited for its check opens: that is still the screen it was asked from', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/fila';
  const first = '50000000-0000-4000-8000-000000000001';
  const second = '50000000-0000-4000-8000-000000000002';
  mockParams = { row: first, focus: first };
  const shells: ReturnType<typeof useShell>[] = [];
  function Shell() {
    const shell = useShell();
    useEffect(() => {
      shells.push(shell);
    }, [shell]);
    return null;
  }
  const view = mount(r, <Shell />);
  await waitFor(() => expect(shells.length).toBeGreaterThan(0));
  let asked = false;
  const held = deferred<void>();
  r.intercept(async (path) => {
    if (path !== '/operator/self-context') return undefined;
    asked = true;
    await held.promise;
    return undefined;
  });
  let going: Promise<unknown> = Promise.resolve();
  await act(async () => {
    going = shells.at(-1)!.navigate('/turno/hoje');
  });
  await waitFor(() => expect(asked).toBe(true));
  // Another row of that same screen is chosen while it waits.
  mockParams = { row: second, focus: second };
  view.rerenderThemed(
    <SessionProvider engine={r.engine} lifecycle={false}>
      <ShellProvider>
        <Shell />
      </ShellProvider>
    </SessionProvider>,
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  mockRouter.replace.mockClear();
  await act(async () => {
    held.resolve();
    await going;
  });
  expect(mockRouter.replace).toHaveBeenCalledWith(
    expect.objectContaining({ pathname: '/turno/hoje' }),
  );
});
it.each([
  [
    'a place it asked to open',
    '/operator/self-context',
    (shell: ReturnType<typeof useShell>) => shell.navigate('/turno/hoje'),
  ],
  [
    'another work mode',
    '/operator/self-context',
    (shell: ReturnType<typeof useShell>) => shell.switchMode('shift'),
  ],
  ['going back', '/branch/current', (shell: ReturnType<typeof useShell>) => shell.back()],
])(
  'a screen the person left and came back to while %s waited for its check changes no route: that is another visit of it',
  async (_, checked, ask) => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/fila';
    const shells: ReturnType<typeof useShell>[] = [];
    function Shell() {
      const shell = useShell();
      useEffect(() => {
        shells.push(shell);
      }, [shell]);
      return null;
    }
    const view = mount(r, <Shell />);
    await waitFor(() => expect(shells.length).toBeGreaterThan(0));
    let asked = false;
    const held = deferred<void>();
    r.intercept(async (path) => {
      if (path !== checked) return undefined;
      asked = true;
      await held.promise;
      return undefined;
    });
    let going: Promise<unknown> = Promise.resolve();
    await act(async () => {
      going = ask(shells.at(-1)!);
    });
    await waitFor(() => expect(asked).toBe(true));
    // The person goes elsewhere and comes back to that screen while it waits.
    for (const path of ['/conta', '/gestao/fila']) {
      mockPath = path;
      view.rerenderThemed(
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <Shell />
          </ShellProvider>
        </SessionProvider>,
      );
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    }
    mockRouter.replace.mockClear();
    mockRouter.push.mockClear();
    mockRouter.dismissAll.mockClear();
    await act(async () => {
      held.resolve();
      await going;
    });
    expect([
      ...mockRouter.replace.mock.calls,
      ...mockRouter.push.mock.calls,
      ...mockRouter.dismissAll.mock.calls,
    ]).toEqual([]);
  },
);
describe('another record on the screen shown is another visit', () => {
  const A = '60000000-0000-4000-8000-00000000000a';
  const B = '60000000-0000-4000-8000-00000000000b';
  /** The shell on a screen at `params`, and a way to show other params on that same screen. */
  async function onScreen(r: ReturnType<typeof rig>, path: string, params: Record<string, string>) {
    mockPath = path;
    mockParams = params;
    const shells: ReturnType<typeof useShell>[] = [];
    function Shell() {
      const shell = useShell();
      useEffect(() => {
        shells.push(shell);
      }, [shell]);
      return null;
    }
    const view = mount(r, <Shell />);
    await waitFor(() => expect(shells.length).toBeGreaterThan(0));
    return {
      shell: () => shells.at(-1)!,
      show: async (next: Record<string, string>) => {
        mockParams = next;
        view.rerenderThemed(
          <SessionProvider engine={r.engine} lifecycle={false}>
            <ShellProvider>
              <Shell />
            </ShellProvider>
          </SessionProvider>,
        );
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      },
    };
  }
  /** Holds the check at `path` until released; `asked` once it was asked. */
  function holdCheck(r: ReturnType<typeof rig>, path: string) {
    const state = { asked: false, held: deferred<void>() };
    r.intercept(async (asked) => {
      if (asked !== path) return undefined;
      state.asked = true;
      await state.held.promise;
      return undefined;
    });
    return state;
  }
  const routes = () => [
    ...mockRouter.replace.mock.calls,
    ...mockRouter.push.mock.calls,
    ...mockRouter.dismissAll.mock.calls,
  ];

  it.each([
    [
      'a place it asked to open',
      '/operator/self-context',
      (shell: ReturnType<typeof useShell>) => shell.navigate('/turno/hoje'),
    ],
    [
      'another work mode',
      '/operator/self-context',
      (shell: ReturnType<typeof useShell>) => shell.switchMode('shift'),
    ],
    ['going back', '/branch/current', (shell: ReturnType<typeof useShell>) => shell.back()],
  ])(
    'an import the person opened while %s waited for its check, on the screen of another one, changes no route: that is another visit',
    async (_, checked, ask) => {
      const r = rig();
      await r.ready();
      const statement = await onScreen(r, '/relatorios/conciliacao', { importId: A });
      const check = holdCheck(r, checked);
      let going: Promise<unknown> = Promise.resolve();
      await act(async () => {
        going = ask(statement.shell());
      });
      await waitFor(() => expect(check.asked).toBe(true));
      // Import B opens on that same screen while it waits.
      await statement.show({ importId: B });
      mockRouter.replace.mockClear();
      mockRouter.push.mockClear();
      mockRouter.dismissAll.mockClear();
      await act(async () => {
        check.held.resolve();
        await going;
      });
      expect(routes()).toEqual([]);
    },
  );

  it('the check of a visit says it still shows until another record shows there, and never again once it did', async () => {
    const r = rig();
    await r.ready();
    const statement = await onScreen(r, '/relatorios/conciliacao', { importId: A });
    const first = statement.shell().here();
    expect(first()).toBe(true);
    await statement.show({ importId: B });
    expect(first()).toBe(false);
    const second = statement.shell().here();
    expect(second()).toBe(true);
    // Import A again, after B: another visit for both checks.
    await statement.show({ importId: A });
    expect(first()).toBe(false);
    expect(second()).toBe(false);
    expect(statement.shell().here()()).toBe(true);
  });
  it('the check of a visit says no once the session moved on (another branch), on that same screen', async () => {
    const r = rig();
    await r.ready();
    const statement = await onScreen(r, '/relatorios/conciliacao', { importId: A });
    const shown = statement.shell().here();
    expect(shown()).toBe(true);
    await act(async () => {
      await r.engine.selectBranch(otherBranch);
    });
    expect(mockPath).toBe('/relatorios/conciliacao');
    expect(shown()).toBe(false);
  });

  it('a place asked while the page of the record shown changed opens: the same visit', async () => {
    const r = rig();
    await r.ready();
    const report = await onScreen(r, '/relatorios/a-receber', { clientId: A, page: '1' });
    const check = holdCheck(r, '/operator/self-context');
    let going: Promise<unknown> = Promise.resolve();
    await act(async () => {
      going = report.shell().navigate('/turno/hoje');
    });
    await waitFor(() => expect(check.asked).toBe(true));
    await report.show({ clientId: A, page: '2' });
    mockRouter.replace.mockClear();
    await act(async () => {
      check.held.resolve();
      await going;
    });
    expect(mockRouter.replace).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/turno/hoje' }),
    );
  });
});
describe('a screen the router could not open', () => {
  afterEach(() => {
    mockRouter.replace.mockReset();
    mockRouter.push.mockReset();
  });
  /** The shell on the screen at `path`. */
  async function shellAt(r: ReturnType<typeof rig>, path: string) {
    mockPath = path;
    mockParams = {};
    const shells: ReturnType<typeof useShell>[] = [];
    function Shell() {
      const shell = useShell();
      useEffect(() => {
        shells.push(shell);
      }, [shell]);
      return null;
    }
    mount(r, <Shell />);
    await waitFor(() => expect(shells.length).toBeGreaterThan(0));
    return () => shells.at(-1)!;
  }
  const refuse = () => {
    throw new Error('Navegação indisponível.');
  };
  it('a place asked that the router could not take opens nothing: it says so, and keeps the way back as it was', async () => {
    const r = rig();
    await r.ready();
    const shell = await shellAt(r, '/gestao/fila');
    mockRouter.push.mockImplementationOnce(refuse);
    let opened: boolean | undefined;
    await act(async () => {
      opened = await shell().navigate('/clientes', true);
    });
    expect(opened).toBe(false);
    await waitFor(() => expect(shell().notice).toBe('Não foi possível abrir a tela.'));
    expect(shell().origins).toEqual([]);
    // Asked again, it opens, with the way back to where it was asked from.
    await act(async () => {
      opened = await shell().navigate('/clientes', true);
    });
    expect(opened).toBe(true);
    await waitFor(() => expect(shell().origins).toEqual(['/gestao/fila']));
  });
  it('a way back that the router could not take says so and changes nothing', async () => {
    const r = rig();
    await r.ready();
    const shell = await shellAt(r, '/clientes');
    mockRouter.replace.mockImplementationOnce(refuse);
    await act(async () => {
      await shell().back();
    });
    await waitFor(() => expect(shell().notice).toBe('Não foi possível abrir a tela.'));
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(shell().origins).toEqual([]);
  });
});

describe('a landing that could not open where it goes', () => {
  const ROOT_NOT_MOUNTED = 'Attempted to navigate before mounting the Root Layout component.';
  /** The landing's routes the router took (`/turno/hoje`, a Member's home), and how many it refused. */
  function routerRefusingHome() {
    const state = { refuse: true, refused: 0, opened: 0 };
    mockRouter.replace.mockImplementation((href?: { pathname?: string }) => {
      if (href?.pathname !== '/turno/hoje') return;
      if (state.refuse) {
        state.refused += 1;
        throw new Error(ROOT_NOT_MOUNTED);
      }
      state.opened += 1;
    });
    return state;
  }
  afterEach(() => {
    mockRouter.replace.mockImplementation(() => undefined);
  });

  it('opens once the screen renders again', async () => {
    const r = rig();
    r.role('Member');
    await r.ready();
    const router = routerRefusingHome();
    const view = mount(r);
    await waitFor(() => expect(router.refused).toBe(1));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    // The router takes routes now; the screen renders again (the shell has news, say).
    router.refuse = false;
    view.rerenderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <MobileScreen />
        </ShellProvider>
      </SessionProvider>,
    );
    await waitFor(() => expect(router.opened).toBe(1));
  });

  it('says so, and opens once the person tries again', async () => {
    const r = rig();
    r.role('Member');
    await r.ready();
    const router = routerRefusingHome();
    mount(r);
    await screen.findByText('Não foi possível abrir a tela.');
    expect(router.opened).toBe(0);
    router.refuse = false;
    fireEvent.press(screen.getByTestId('landing-retry'));
    await waitFor(() => expect(router.opened).toBe(1));
  });

  it('at Entrar too: says so, and opens once the person tries again', async () => {
    const r = rig();
    r.role('Member');
    await r.ready();
    mockPath = '/entrar';
    const router = routerRefusingHome();
    mount(r);
    await screen.findByText('Não foi possível abrir a tela.');
    expect(screen.queryByText('Página não encontrada')).toBeNull();
    expect(router.opened).toBe(0);
    router.refuse = false;
    fireEvent.press(screen.getByTestId('landing-retry'));
    await waitFor(() => expect(router.opened).toBe(1));
  });

  it.each([
    ['read', 'getItem'],
    ['removed once taken', 'removeItem'],
  ] as const)(
    'a link that cannot be %s on the device leaves the landing for the remembered place or the home, saying it could not be restored',
    async (_, kind) => {
      const r = rig();
      r.role('Member');
      await r.ready();
      await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/turno/ponto', branchId);
      const device = nativeDeviceStore[kind] as jest.Mock;
      const original = device.getMockImplementation()!;
      device.mockImplementation(async (key: string, ...rest: unknown[]) => {
        if (key === 'loto.navigation.intent.v1') throw new Error('Armazenamento indisponível.');
        return original(key, ...rest);
      });
      const shells: ReturnType<typeof useShell>[] = [];
      function Shell() {
        const shell = useShell();
        useEffect(() => {
          shells.push(shell);
        }, [shell]);
        return null;
      }
      try {
        mount(
          r,
          <>
            <MobileScreen />
            <Shell />
          </>,
        );
        await waitFor(() =>
          expect(mockRouter.replace).toHaveBeenCalledWith(
            expect.objectContaining({ pathname: '/turno/hoje' }),
          ),
        );
        // The screen renders again meanwhile (for the notice, say), the device still failing: no
        // check of that scope dispatches anything more.
        await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
      } finally {
        device.mockImplementation(original);
      }
      await waitFor(() =>
        expect(shells.at(-1)!.notice).toBe(
          'Não foi possível guardar ou restaurar o destino solicitado.',
        ),
      );
      expect(
        [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].map(
          ([href]) => href?.pathname,
        ),
      ).toEqual(['/turno/hoje']);
    },
  );

  it('a check of the link that fails while the link taken is being opened changes nothing: that link opens', async () => {
    const r = rig();
    r.role('Member');
    await r.ready();
    await new NavigationIntentStore(nativeDeviceStore, r.engine).hold('/turno/ponto', branchId);
    const watch = watchAcknowledgement();
    // The shift check the link's opening asks waits until released.
    let asked = false;
    const held = deferred<void>();
    r.intercept(async (path) => {
      if (!watch.acknowledged || path !== '/operator/self-context') return undefined;
      asked = true;
      await held.promise;
      return undefined;
    });
    // From then on, reading the link on the device fails.
    const device = nativeDeviceStore.getItem as jest.Mock;
    const original = device.getMockImplementation()!;
    device.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (asked && key === 'loto.navigation.intent.v1')
        throw new Error('Armazenamento indisponível.');
      return original(key, ...rest);
    });
    try {
      const view = mount(r);
      await waitFor(() => expect(asked).toBe(true));
      // The screen renders again while the link is being opened: its check fails to read the link.
      view.rerenderThemed(
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <MobileScreen />
          </ShellProvider>
        </SessionProvider>,
      );
      await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
      await act(async () => held.resolve());
      await waitFor(() =>
        expect(mockRouter.replace).toHaveBeenCalledWith(
          expect.objectContaining({ pathname: '/turno/ponto' }),
        ),
      );
      await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    } finally {
      device.mockImplementation(original);
      watch.restore();
    }
    expect(
      [...mockRouter.replace.mock.calls, ...mockRouter.push.mock.calls].map(
        ([href]) => href?.pathname,
      ),
    ).toEqual(['/turno/ponto']);
  });
});
it('the shell of a session scope that moved on changes no route', async () => {
  const r = rig();
  await r.ready();
  const shells: ReturnType<typeof useShell>[] = [];
  function Shell() {
    const shell = useShell();
    useEffect(() => {
      shells.push(shell);
    }, [shell]);
    return null;
  }
  mount(r, <Shell />);
  await waitFor(() => expect(shells.length).toBeGreaterThan(0));
  const before = shells.at(-1)!;
  await act(async () => {
    await r.engine.selectBranch(otherBranch);
  });
  mockRouter.replace.mockClear();
  mockRouter.push.mockClear();
  mockRouter.dismissAll.mockClear();
  // A screen of the scope before, still finishing, asks it for a route: a place, back, another branch.
  await act(async () => {
    await before.navigate('/transacoes');
    await before.back();
    await before.switchBranch();
  });
  expect([
    ...mockRouter.replace.mock.calls,
    ...mockRouter.push.mock.calls,
    ...mockRouter.dismissAll.mock.calls,
  ]).toEqual([]);
  expect(r.engine.getSnapshot().branch?.id).toBe(otherBranch);
});
it('keeps a protected destination behind a fresh entry read before mounting its content', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/fila';
  const held = deferred<void>();
  const before = r.calls.filter((call) => call.path === '/branch/current').length;
  r.intercept(async (path) => {
    if (path === '/branch/current') {
      await held.promise;
      return response({
        branch,
        branchLocalDate: '2026-10-27',
        branchLocalDateTime: '2026-10-27T09:00:00',
      });
    }
    return undefined;
  });
  mount(r);
  await waitFor(() =>
    expect(r.calls.filter((call) => call.path === '/branch/current').length).toBeGreaterThan(
      before,
    ),
  );
  expect(screen.queryByTestId('manager-queue')).toBeNull();
  held.resolve();
  expect(await screen.findByTestId('manager-queue')).toBeTruthy();
});

it.each([false, true])('shows retained-work rail only for the caller (own=%s)', async (own) => {
  const r = rig();
  await r.ready();
  const user = r.engine.getSnapshot().user!;
  const emailKey = await emailPartitionKey(user.email);
  await nativeDeviceStore.setItem(
    `loto.draft.v1:${own ? user.userId : 'another-user'}:${emailKey}:${branchId}:native-note`,
    '{}',
  );
  const keys = jest.spyOn(ScopedDeviceStore.prototype, 'inspectOwnWork');
  mockPath = '/gestao/fila';
  mount(r);
  await screen.findByTestId('manager-queue');
  await waitFor(() => expect(keys).toHaveBeenCalled());
  const message = /Há alterações ou operações guardadas neste dispositivo/;
  if (own) expect(await screen.findByText(message)).toBeTruthy();
  else expect(screen.queryByText(message)).toBeNull();
  keys.mockRestore();
});

it('keeps a long branch name, address, CNPJ and live role in one complete accessible row', async () => {
  const r = rig();
  await r.login();
  const name =
    'Lotérica da Praça Central e Atendimento dos Bairros Jardim das Palmeiras e Vila Esperança';
  const address = 'Avenida das Palmeiras, 1234, loja 567, Jardim das Palmeiras, São Paulo';
  r.intercept(async (path) =>
    path === '/branch/my-branches'
      ? response({
          branches: [
            { ...branch, name, address, cnpj: '12345678000190', role: 'Manager' },
            { ...branch, id: otherBranch },
          ],
        })
      : undefined,
  );
  mount(r, <BranchPicker menu={null} />);
  expect(
    await screen.findByRole('button', {
      name: `${name} — Gerente, ${address}, 12.345.678/0001-90`,
    }),
  ).toBeTruthy();
  expect(screen.getByText(name)).toBeTruthy();
  expect(screen.getByText(address)).toBeTruthy();
  expect(r.calls.filter((call) => call.path === '/branch/session')).toHaveLength(0);
});

it('ordinary focus and clock refresh do not insert the session-verification rail item', async () => {
  const r = rig();
  // The home is the real queue now: answer its reads (an unmodelled 403 would force a re-verify).
  const queueServer = managerServer();
  r.intercept((path, init) => {
    if (path === '/account') return Promise.resolve(response({ accounts: [] }));
    if (path === '/operator') return Promise.resolve(response({ operators: [] }));
    if (path === '/transaction-type') return Promise.resolve(response({ items: [] }));
    if (path === '/branch/users') return Promise.resolve(response({ branchUsers: [] }));
    if (path === '/holiday' || path === '/invitation')
      return Promise.resolve(response({ items: [], totalCount: 0 }));
    return queueServer.handle(path, init, r.calls);
  });
  await r.ready();
  mockPath = '/gestao/fila';
  mount(r);
  await screen.findByTestId('manager-queue');
  const reads = r.calls.filter((call) => call.path === '/operator/self-context').length;
  // SessionProvider starts/recreates the engine; each real creation gets one context read.
  expect(reads).toBe(r.calls.filter((call) => call.path === '/branch/session').length);
  await act(async () => {
    await r.engine.refresh();
  });
  expect(r.calls.filter((call) => call.path === '/operator/self-context')).toHaveLength(reads);
  expect(screen.queryByText('Sua sessão está sendo verificada…')).toBeNull();
  expect(r.engine.getSnapshot().selfStatus).toBe('ready');
  expect(r.engine.getSnapshot().writesPaused).toBe(false);
});

it('menu opening refreshes self-context with a quiet internal write hold', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/fila';
  mount(r);
  await screen.findByTestId('manager-queue');
  const entered = deferred<void>();
  const wait = deferred<Response>();
  r.intercept(async (path) => {
    if (path === '/operator/self-context') {
      entered.resolve(undefined);
      return wait.promise;
    }
    return undefined;
  });
  await act(async () => {
    fireEvent.press(screen.getByTestId('session-menu'));
    await entered.promise;
  });
  expect(r.engine.getSnapshot()).toMatchObject({ selfStatus: 'ready', writesPaused: true });
  expect(screen.queryByText('Sua sessão está sendo verificada…')).toBeNull();
  expect(screen.queryByText('Verificando…')).toBeNull();
  await act(async () => {
    wait.resolve(response({ operatorId: userId, availableAccounts: [], primaryAccount: null }));
  });
  await waitFor(() => expect(r.engine.getSnapshot().writesPaused).toBe(false));
});
it('enables Meu turno after a Manager is linked mid-session and opens the menu again', async () => {
  const r = rig();
  r.role('Manager');
  let linked = false;
  r.intercept(async (path) =>
    path === '/operator/self-context'
      ? response({
          operatorId: linked ? userId : null,
          availableAccounts: [],
          primaryAccount: null,
        })
      : path === '/branch/my-branches'
        ? response({ branches: [{ ...branch, role: 'Manager' }] })
        : undefined,
  );
  await r.ready();
  mockPath = '/gestao/fila';
  mount(r);
  await screen.findByTestId('manager-queue');
  fireEvent.press(screen.getByTestId('session-menu'));
  expect(
    (await screen.findByRole('radio', { name: 'Meu turno' })).props.accessibilityState.disabled,
  ).toBe(true);
  await waitFor(() => expect(r.engine.getSnapshot().writesPaused).toBe(false));
  fireEvent.press(screen.getByRole('button', { name: 'Fechar' }));
  linked = true;
  fireEvent.press(screen.getByTestId('session-menu'));
  await waitFor(() => expect(r.engine.getSnapshot().selfContext?.operatorId).toBe(userId));
  // Changed authority replaces the scope and closes its old modal; reopen the verified menu.
  await screen.findByTestId('session-menu');
  fireEvent.press(screen.getByTestId('session-menu'));
  expect(
    (await screen.findByRole('radio', { name: 'Meu turno' })).props.accessibilityState.disabled,
  ).toBe(false);
});

describe('a route change the router shows later', () => {
  const A = '60000000-0000-4000-8000-00000000000a';
  afterEach(() => {
    mockRouter.replace.mockReset();
    mockRouter.push.mockReset();
    mockRouter.setParams.mockReset();
  });
  /** The shell on the screen at `path` (the router takes route changes and shows none of them). */
  async function shellOn(
    r: ReturnType<typeof rig>,
    path: string,
    params: Record<string, string> = {},
    ui: ReactNode = null,
  ) {
    mockPath = path;
    mockParams = params;
    const shells: ReturnType<typeof useShell>[] = [];
    function Shell() {
      const shell = useShell();
      useEffect(() => {
        shells.push(shell);
      }, [shell]);
      return null;
    }
    mount(
      r,
      <>
        <Shell />
        {ui}
      </>,
    );
    await waitFor(() => expect(shells.length).toBeGreaterThan(0));
    return () => shells.at(-1)!;
  }
  it('the check of a visit says no once the router took another screen, before that screen shows', async () => {
    const r = rig();
    await r.ready();
    const shell = await shellOn(r, '/gestao/fila');
    const shown = shell().here();
    await act(async () => {
      expect(await shell().navigate('/clientes', true)).toBe(true);
    });
    expect(mockPath).toBe('/gestao/fila');
    expect(shown()).toBe(false);
  });
  it('the check of a visit says no once the router took the way back, before the screen it goes to shows', async () => {
    const r = rig();
    await r.ready();
    const shell = await shellOn(r, '/clientes');
    const shown = shell().here();
    await act(async () => {
      await shell().back();
    });
    expect(mockRouter.replace).toHaveBeenCalledTimes(1);
    expect(mockPath).toBe('/clientes');
    expect(shown()).toBe(false);
  });
  it('another page of the records shown is the same visit: its check still says yes', async () => {
    const r = rig();
    await r.ready();
    const shell = await shellOn(r, '/relatorios/conciliacao', { importId: A });
    const shown = shell().here();
    // Another page of the records shown, then the place of a row: the same visit.
    await act(async () => {
      expect(
        await shell().navigate(`/relatorios/conciliacao?importId=${A}&page=2`, true, true),
      ).toBe(true);
    });
    expect(shown()).toBe(true);
  });
  it('the check of a visit says no once the router took a screen of the account menu', async () => {
    const r = rig();
    r.role('Member');
    r.intercept(async (path) =>
      path === '/branch/my-branches' ? response({ branches: [branch] }) : undefined,
    );
    await r.ready();
    const shell = await shellOn(r, '/turno/hoje', {}, <MobileScreen />);
    await screen.findByTestId('session-menu');
    await waitFor(() => expect(r.engine.getSnapshot().selfStatus).toBe('ready'));
    const shown = shell().here();
    fireEvent.press(screen.getByTestId('session-menu'));
    const account = await screen.findByText('Minha conta');
    await act(async () => fireEvent.press(account));
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockPath).toBe('/turno/hoje');
    expect(shown()).toBe(false);
  });
  it('a drill-down the router could not open leaves the row and focus of the screen as they were', async () => {
    const r = rig();
    await r.ready();
    const shell = await shellOn(r, '/clientes', { row: A, focus: A });
    const B = '60000000-0000-4000-8000-00000000000b';
    mockRouter.push.mockImplementationOnce(() => {
      throw new Error('Navegação indisponível.');
    });
    await act(async () => {
      expect(await shell().navigate(`/clientes/${B}/extrato`, true, false, B)).toBe(false);
    });
    expect(mockRouter.setParams.mock.calls).toEqual([
      [{ row: B, focus: B }],
      [{ row: A, focus: A }],
    ]);
    await waitFor(() => expect(shell().notice).toBe('Não foi possível abrir a tela.'));
  });
});

it('keeps only a receipt and UUID through a lost deletion, checks anonymously and never replays', async () => {
  const r = rig();
  await r.login();
  const write = jest.spyOn(deletionReceipt, 'write').mockResolvedValue();
  const clear = jest.spyOn(deletionReceipt, 'clear').mockResolvedValue();
  const outcomes = [
    response({ errorMessages: ['Recibo recusado.'] }, 401),
    response({ confirmed: false }),
    response({ confirmed: true }),
  ];
  r.intercept(async (path) => {
    if (path === '/user/delete-account') throw new TypeError('Network request failed');
    if (path === '/user/deletion-receipt') return outcomes.shift();
  });
  mockPath = '/conta/excluir';
  mount(r);
  const field = await screen.findByTestId('delete-password');
  await waitFor(() => expect(field.props.editable).not.toBe(false));
  fireEvent.changeText(field, 'memoria');
  fireEvent.press(screen.getByTestId('delete-continue'));
  fireEvent.press(await screen.findByTestId('delete-final'));
  fireEvent.press(await screen.findByTestId('delete-check'));
  expect(await screen.findByText('Recibo recusado.')).toBeTruthy();
  expect(screen.queryByText(/Nada foi salvo/)).toBeNull();
  expect(r.credentials.value).not.toBeNull();
  fireEvent.press(screen.getByTestId('delete-check'));
  expect(await screen.findByText(/Ainda não há confirmação/)).toBeTruthy();
  expect(clear).not.toHaveBeenCalled();
  expect(screen.queryByText(/Voltar sem confirmar/)).toBeNull();
  expect(screen.queryByTestId('delete-password')).toBeNull();
  fireEvent.press(screen.getByTestId('delete-check'));
  await waitFor(() => expect(clear).toHaveBeenCalledTimes(1));
  const requests = r.calls.filter((c) => c.path === '/user/delete-account');
  expect(requests).toHaveLength(1);
  const { receipt } = requests[0]!.body as { receipt: string };
  expect(write.mock.calls).toEqual([[{ userId, receipt }]]);
  expect(
    r.calls
      .filter((c) => c.path === '/user/deletion-receipt')
      .map((c) => [c.body, c.authorization]),
  ).toEqual(Array(3).fill([{ receipt }, null]));
  expect(r.credentials.value).toBeNull();
  expect(await screen.findByText('Conta excluída')).toBeTruthy();
  write.mockRestore();
  clear.mockRestore();
});

it('allows discarding malformed receipts only, even if a re-read fails', async () => {
  const read = jest.spyOn(deletionReceipt, 'read').mockResolvedValue('{');
  const clear = jest.spyOn(deletionReceipt, 'clear').mockResolvedValue();
  try {
    await expect(restoreDeletion()).rejects.toBeInstanceOf(InvalidDeletionReceipt);
    read.mockRejectedValueOnce(new Error('keychain'));
    await expect(discardInvalidReceipt()).rejects.toThrow('keychain');
    expect(clear).not.toHaveBeenCalled();
    read.mockResolvedValueOnce('{}');
    await discardInvalidReceipt();
    expect(clear).toHaveBeenCalledTimes(1);
  } finally {
    read.mockRestore();
    clear.mockRestore();
  }
});
