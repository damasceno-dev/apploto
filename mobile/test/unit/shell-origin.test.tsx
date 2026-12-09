import { useEffect, type ReactNode } from 'react';
import { Stack, router } from 'expo-router';
import { renderRouter, screen, waitFor, act } from 'expo-router/testing-library';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider, useShell } from '../../src/shell/provider';
import { MobileScreen } from '../../src/shell/screen';
import { sameAddress, visitOf } from '../../src/shell/navigation';
import { ToastProvider } from '../../src/ui';
import { ThemeProvider } from '../../src/theme/provider';
import { FakeAppearance, FakePlatform, MemoryPreferenceStore } from './ui/support';
import { nativeDeviceStore } from '../../src/storage/native';
import { rig } from './support';

jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
afterEach(() => jest.useRealTimers());
const metrics = {
  frame: { x: 0, y: 0, width: 375, height: 812 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

// The shell under test, as the last committed render saw it.
const handle: { current: ReturnType<typeof useShell> | null } = { current: null };
function Grab() {
  const shell = useShell();
  useEffect(() => {
    handle.current = shell;
  });
  return null;
}

async function mountAt(
  initialUrl: string,
  {
    pending = (path: string) => path.startsWith('/report/'),
    ready = () => screen.findByRole('link', { name: 'Voltar para Fila de trabalho' }),
  }: { pending?: (path: string) => boolean; ready?: () => Promise<unknown> } = {},
) {
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
  const r = rig();
  r.role('Manager');
  await r.ready();
  // The reports' own reads are not under test: they stay pending (never an authority answer).
  r.intercept((path) =>
    pending(path) ? new Promise<Response>(() => {}) : Promise.resolve(undefined),
  );
  function Layout() {
    return (
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <Grab />
          <Stack screenOptions={{ headerShown: false }} />
        </ShellProvider>
      </SessionProvider>
    );
  }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SafeAreaProvider initialMetrics={metrics}>
      <ThemeProvider
        store={new MemoryPreferenceStore()}
        appearance={new FakeAppearance()}
        platform={new FakePlatform()}
      >
        <ToastProvider>{children}</ToastProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
  // The shell of this mount only (one from a test before is gone).
  handle.current = null;
  const mounted = renderRouter(
    {
      _layout: Layout,
      index: MobileScreen,
      'gestao/fila': MobileScreen,
      'relatorios/dashboard': MobileScreen,
      'relatorios/a-receber': MobileScreen,
      'relatorios/movimento': MobileScreen,
      transacoes: MobileScreen,
    },
    { initialUrl, wrapper },
  );
  jest.useRealTimers();
  // The Dashboard opened directly has no recorded origin: its link leads to the area's home.
  await ready();
  return { r, mounted };
}
const backLink = (title: string) => screen.findByRole('link', { name: `Voltar para ${title}` });

it('compares navigation addresses by path and query in any order', () => {
  expect(
    sameAddress(
      '/relatorios/a-receber?from=2026-11-01&to=2026-11-30',
      '/relatorios/a-receber?to=2026-11-30&from=2026-11-01',
    ),
  ).toBe(true);
  expect(
    sameAddress('/relatorios/dashboard?row=a&focus=a', '/relatorios/dashboard?focus=a&row=a'),
  ).toBe(true);
  expect(sameAddress('/relatorios/dashboard', '/relatorios/a-receber')).toBe(false);
  expect(
    sameAddress('/relatorios/a-receber?from=2026-11-01', '/relatorios/a-receber?from=2026-10-01'),
  ).toBe(false);
});

it('a visit is the screen and the record it shows: a record named by its id, never how it is shown', () => {
  const A = '60000000-0000-4000-8000-00000000000a';
  const B = '60000000-0000-4000-8000-00000000000b';
  expect(visitOf(`/relatorios/conciliacao?importId=${A}&focus=x&page=2`)).toBe(
    visitOf(`/relatorios/conciliacao?page=1&importId=${A}`),
  );
  expect(visitOf(`/relatorios/conciliacao?importId=${A}`)).not.toBe(
    visitOf(`/relatorios/conciliacao?importId=${B}`),
  );
  expect(visitOf(`/relatorios/a-receber?clientId=${A}&accountId=${B}`)).toBe(
    visitOf(`/relatorios/a-receber?accountId=${B}&clientId=${A}&from=2026-11-01`),
  );
  expect(visitOf(`/transacoes/nova?copyOf=${A}`)).not.toBe(visitOf('/transacoes/nova'));
  expect(visitOf('/gestao/fila?accountId=')).toBe(visitOf('/gestao/fila'));
  expect(visitOf('/relatorios/dashboard?row=a&focus=a&month=2026-11')).toBe(
    visitOf('/relatorios/dashboard'),
  );
});

it('a native back to another record of the same screen spends the origin it returns to', async () => {
  const A = '60000000-0000-4000-8000-00000000000a';
  const B = '60000000-0000-4000-8000-00000000000b';
  await mountAt(`/relatorios/a-receber?clientId=${A}`);
  await act(async () => {
    await handle.current!.navigate(`/relatorios/a-receber?clientId=${B}`, true);
  });
  await waitFor(() => expect(handle.current!.origins).toHaveLength(1));
  expect(sameAddress(handle.current!.origins[0]!, `/relatorios/a-receber?clientId=${A}`)).toBe(
    true,
  );
  // The native stack pops on its own, back to the first client's report.
  act(() => router.back());
  await waitFor(() => expect(handle.current!.origins).toEqual([]));
  expect(screen.getByRole('link', { name: 'Voltar para Fila de trabalho' })).toBeTruthy();
});

it('a native back (the iOS edge swipe) spends the origin it returns to', async () => {
  await mountAt('/relatorios/dashboard');
  await act(async () => {
    await handle.current!.navigate('/relatorios/a-receber', true);
  });
  await backLink('Dashboard');
  expect(handle.current!.origins).toEqual(['/relatorios/dashboard']);
  // The native stack pops on its own, without the shell's back (the gesture's path).
  act(() => router.back());
  await waitFor(() => expect(handle.current!.origins).toEqual([]));
  expect(screen.getByRole('link', { name: 'Voltar para Fila de trabalho' })).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Voltar para Dashboard' })).toBeNull();
});

it('the in-app back and a drill-down row spend each origin once', async () => {
  await mountAt('/relatorios/dashboard');
  await act(async () => {
    await handle.current!.navigate('/relatorios/a-receber', true);
  });
  await backLink('Dashboard');
  // A drill-down marks its row on the opener before leaving it (a parameter change, not a return).
  await act(async () => {
    await handle.current!.navigate('/relatorios/movimento', true, false, 'row-1');
  });
  await backLink('A receber');
  expect(handle.current!.origins).toHaveLength(2);
  expect(
    sameAddress(handle.current!.origins[1]!, '/relatorios/a-receber?row=row-1&focus=row-1'),
  ).toBe(true);
  await act(async () => {
    await handle.current!.back();
  });
  await backLink('Dashboard');
  expect(handle.current!.origins).toEqual(['/relatorios/dashboard']);
  // And the native pop from there spends the last one.
  act(() => router.back());
  await waitFor(() => expect(handle.current!.origins).toEqual([]));
  expect(screen.getByRole('link', { name: 'Voltar para Fila de trabalho' })).toBeTruthy();
});

it('back to a transaction list filtered by a type returns to it with its filters', async () => {
  const T = '60000000-0000-4000-8000-0000000000aa';
  const query = (address: string) =>
    Object.fromEntries(new URL(address, 'https://navigation.invalid').searchParams);
  const filters = { from: '2026-11-01', to: '2026-11-30', typeId: T };
  const { mounted } = await mountAt(`/transacoes?from=2026-11-01&to=2026-11-30&typeId=${T}`, {
    // The list's own reads are not under test either.
    pending: (path) => !/^\/(user|branch)\//.test(path) && path !== '/operator/self-context',
    ready: () => waitFor(() => expect(handle.current?.ready).toBe(true)),
  });
  await act(async () => {
    await handle.current!.navigate('/relatorios/dashboard', true);
  });
  await waitFor(() => expect(handle.current!.origins).toHaveLength(1));
  expect(query(handle.current!.origins[0]!)).toMatchObject(filters);
  await act(async () => {
    await handle.current!.back();
  });
  await waitFor(() => expect(handle.current!.origins).toEqual([]));
  expect(mounted.getPathname()).toBe('/transacoes');
  expect(mounted.getSearchParams()).toMatchObject(filters);
});
