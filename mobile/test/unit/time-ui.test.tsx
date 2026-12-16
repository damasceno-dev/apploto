import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useEffect as mockEffect, useState } from 'react';
import { focusManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { getGetTimeentryTimeEntryIdQueryKey } from '@loto/api/queries';
import { DeviceDraftStore } from '../../src/storage/scoped';
import { SessionProvider } from '../../src/session/provider';
import { ShellNavigationStore } from '../../src/shell/navigation';
import { ShellProvider, useShell } from '../../src/shell/provider';
import { MobileScreen } from '../../src/shell/screen';
import { Button, ToastProvider } from '../../src/ui';
import { TimeSurface } from '../../src/time/surface';
import { nativeDeviceStore, emailPartitionKey } from '../../src/storage/native';
import { rig, response, deferred, userId, branchId, profile, otherBranch } from './support';
import { deviceSteps, upTo, type Stop } from './device-steps';
import { renderThemed } from './ui/support';
import type { DestinationKey } from '../../src/shell/policy';
import type { ResponseTimeEntryJson } from '@loto/api';
let mockPath = '/turno/ponto';
let mockParams: Record<string, string> = {};
const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  setParams: jest.fn(),
  canGoBack: () => true,
  canDismiss: () => false,
};
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  usePathname: () => mockPath,
  useGlobalSearchParams: () => mockParams,
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void | (() => void)) => mockEffect(cb, [cb]),
}));
let mockRevision = 0;
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  secureUuid: () => `40000000-0000-4000-8000-${String(++mockRevision).padStart(12, '0')}`,
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
const id = '30000000-0000-4000-8000-000000000001';
const segmentId = '40000000-0000-4000-8000-000000000001';
const current: ResponseTimeEntryJson = {
  id,
  operatorId: userId,
  operatorName: 'Pessoa teste',
  branchId,
  date: '2026-10-27',
  status: 'Present',
  totalHours: 1,
  balanceHours: -7,
  isInProgress: false,
  version: 1,
  active: true,
  createdAt: '2026-10-27T12:00:00Z',
  segments: [
    {
      id: segmentId,
      clockIn: '2026-10-27T08:00:00',
      clockOut: '2026-10-27T09:00:00',
      active: true,
      createdAt: '2026-10-27T12:00:00Z',
    },
  ],
};
const envelope = (items: unknown[]) => ({
  items,
  totalCount: items.length,
  totalPages: 1,
  hasNext: false,
  hasPrevious: false,
  page: 1,
  pageSize: 20,
});
beforeEach(async () => {
  mockPath = '/turno/ponto';
  mockParams = {};
  jest.clearAllMocks();
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
});
function mount(r: ReturnType<typeof rig>, destination?: DestinationKey) {
  return renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          {destination ? <TimeSurface destination={destination} /> : <MobileScreen />}
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
}
/** A time screen whose session provider stays mounted while the screen is left and opened again. */
function mountLeaving(r: ReturnType<typeof rig>, destination: DestinationKey) {
  let show: (shown: boolean) => void = () => undefined;
  const expose = (set: (shown: boolean) => void) => {
    show = set;
  };
  function Screen() {
    const [shown, setShown] = useState(true);
    useEffect(() => expose(setShown), []);
    return shown ? <TimeSurface destination={destination} /> : null;
  }
  renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <Screen />
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
  return {
    leave: () => act(async () => show(false)),
    back: () => act(async () => show(true)),
  };
}
async function readyClock(id = 'time-tap') {
  await screen.findByTestId(id);
  await waitFor(() => expect(screen.getByTestId(id).props.accessibilityState.disabled).toBe(false));
  return screen.getByTestId(id);
}
function setup(r: ReturnType<typeof rig>, items: unknown[] = []) {
  r.intercept(async (path, init) => {
    if (path === '/branch/my-branches')
      return response({ branches: [{ id: branchId, name: 'Filial', role: 'Member' }] });
    if (path === '/timeentry' && init.method === 'GET') return response(envelope(items));
    if (path === '/timeentry/' + id || (path === '/timeentry' && init.method === 'PUT'))
      return response(current);
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/operator')
      return response({ operators: [{ id: userId, name: 'Pessoa teste', branchId }] });
    return undefined;
  });
}
it.each(['Manager', 'Admin'])('forbids the %s tap before protected time reads', async (role) => {
  const r = rig();
  r.role(role);
  await r.ready();
  setup(r);
  mount(r);
  expect(await screen.findByText('Seu perfil não tem acesso a este destino.')).toBeTruthy();
  expect(r.calls.some((c) => c.path.startsWith('/timeentry'))).toBe(false);
});
it('cold entry with identity alone never dispatches branch time reads', async () => {
  const r = rig();
  await r.login();
  r.intercept(async (path) =>
    path === '/branch/my-branches' ? response({ branches: [] }) : undefined,
  );
  mount(r);
  await screen.findByText('Você ainda não tem acesso a uma lotérica.');
  expect(r.calls.some((c) => c.path.startsWith('/timeentry'))).toBe(false);
});
it('Member suppresses double pending taps and sends only the authoritative branch date/action', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const pending = deferred<Response>();
  setup(r);
  // Intercept writes while retaining the rig's real generated/client boundary.
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : pending.promise
      : undefined,
  );
  mount(r, 'clock');
  fireEvent.press(await readyClock());
  fireEvent.press(screen.getByTestId('time-tap'));
  await waitFor(() =>
    expect(r.calls.filter((c) => c.path === '/timeentry' && c.method === 'PUT')).toHaveLength(1),
  );
  expect(r.calls.find((c) => c.method === 'PUT')!.body).toEqual({
    operatorId: userId,
    date: '2026-10-27',
    status: 'Present',
    action: 'Open',
  });
  await act(async () => {
    pending.resolve(response(current));
  });
});
it('overnight choices use yesterday Close versus today Open', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const yesterday = { ...current, date: '2026-10-26', isInProgress: true };
  setup(r, [yesterday]);
  mount(r, 'clock');
  fireEvent.press(await readyClock('time-close-yesterday'));
  await waitFor(() =>
    expect(r.calls.find((c) => c.method === 'PUT')?.body).toMatchObject({
      date: '2026-10-26',
      action: 'Close',
    }),
  );
  expect(screen.queryByTestId('time-tap')).toBeNull();
  await waitFor(() =>
    expect(screen.getByTestId('time-close-yesterday').props.accessibilityState.busy).toBe(false),
  );
});
it('unknown tap outcome requires explicit reread and review without automatic retry', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : response({ errorMessages: ['Resultado indisponível.'] }, 503)
      : undefined,
  );
  mount(r, 'clock');
  fireEvent.press(await readyClock());
  const reread = await screen.findByText('Reler registros');
  fireEvent.press(screen.getByTestId('time-tap'));
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  await act(async () => fireEvent.press(reread));
  const reviewed = await screen.findByText('Revisei os registros; continuar');
  await act(async () => fireEvent.press(reviewed));
  await readyClock();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a tap confirmed, its screen left and opened again while its attempt is still being removed, asks nothing about it', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  setup(r);
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let removals = 0;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) {
      removals += 1;
      await gate.promise;
    }
    return removing(key, ...rest);
  });
  try {
    const app = mountLeaving(r, 'clock');
    fireEvent.press(await readyClock());
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    await waitFor(() => expect(removals).toBe(1));
    // Left and opened again while the confirmed tap's attempt is still being removed.
    await app.leave();
    await app.back();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText(/precisa de conferência/)).toBeNull();
    await act(async () => gate.resolve());
  } finally {
    removal.mockImplementation(removing);
  }
  await readyClock();
  expect(screen.queryByText(/precisa de conferência/)).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a tap reviewed, its screen left and opened again while its attempt is still being removed, asks nothing about it', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : response({ errorMessages: ['Resultado indisponível.'] }, 503)
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await act(async () => fireEvent.press(await screen.findByText('Reler registros')));
  const reviewed = await screen.findByText('Revisei os registros; continuar');
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let removals = 0;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) {
      removals += 1;
      await gate.promise;
    }
    return removing(key, ...rest);
  });
  try {
    await act(async () => fireEvent.press(reviewed));
    await waitFor(() => expect(removals).toBe(1));
    // Left and opened again while the reviewed tap's attempt is still being removed.
    await app.leave();
    await app.back();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText(/precisa de conferência/)).toBeNull();
    await act(async () => gate.resolve());
  } finally {
    removal.mockImplementation(removing);
  }
  await readyClock();
  expect(screen.queryByText(/precisa de conferência/)).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a tap whose attempt is still being kept, its screen left and opened again, offers no other tap there until it is answered', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined,
  );
  const write = nativeDeviceStore.setItem as jest.Mock;
  const writing = write.getMockImplementation()!;
  const gate = deferred<void>();
  let writes = 0;
  write.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) {
      writes += 1;
      await gate.promise;
    }
    return writing(key, ...rest);
  });
  try {
    const app = mountLeaving(r, 'clock');
    fireEvent.press(await readyClock());
    await waitFor(() => expect(writes).toBe(1));
    // Left and opened again while the tap's attempt is still being kept, before the tap is sent.
    await app.leave();
    await app.back();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.getByTestId('time-tap').props.accessibilityState.disabled).toBe(true);
    await act(async () => gate.resolve());
  } finally {
    write.mockImplementation(writing);
  }
  // Kept and sent: the screen says the tap is on its way, and offers neither a tap nor its review.
  expect(await screen.findByText('Um toque seu ainda está sendo enviado.')).toBeTruthy();
  expect(screen.queryByText('Reler registros')).toBeNull();
  expect(screen.getByTestId('time-tap').props.accessibilityState.disabled).toBe(true);
  await act(async () => answer.resolve(response(current)));
  // Answered and confirmed: a tap is offered again, and nothing asks about the one sent.
  await readyClock();
  expect(screen.queryByText(/precisa de conferência/)).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a tap on its way, its screen left and opened again, offers neither another tap nor the review that would clear it until it is answered', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  // Left and opened again while the tap's answer has not come back.
  await app.leave();
  await app.back();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(screen.queryByText('Reler registros')).toBeNull();
  expect(screen.queryByText('Revisei os registros; continuar')).toBeNull();
  expect(screen.getByText('Um toque seu ainda está sendo enviado.')).toBeTruthy();
  expect(screen.getByTestId('time-tap').props.accessibilityState.disabled).toBe(true);
  fireEvent.press(screen.getByTestId('time-tap'));
  await act(async () => answer.resolve(response(current)));
  await readyClock();
  expect(screen.queryByText('Um toque seu ainda está sendo enviado.')).toBeNull();
  expect(screen.queryByText(/precisa de conferência/)).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a tap on its way when its screen is opened again, whose outcome turns out unknown, is reviewed there, and a tap goes after that', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  let puts = 0;
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : ++puts === 1
          ? answer.promise
          : response(current)
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(puts).toBe(1));
  await app.leave();
  await app.back();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await act(async () =>
    answer.resolve(response({ errorMessages: ['Resultado indisponível.'] }, 503)),
  );
  // Its outcome is unknown: the screen opened meanwhile asks the person to check it, and a tap goes
  // only after that.
  expect(
    await screen.findByText(
      'Entrada de 27/10/2026 precisa de conferência. Nenhum toque será reenviado automaticamente.',
    ),
  ).toBeTruthy();
  await act(async () => fireEvent.press(await screen.findByText('Reler registros')));
  await act(async () =>
    fireEvent.press(await screen.findByText('Revisei os registros; continuar')),
  );
  fireEvent.press(await readyClock());
  await waitFor(() => expect(puts).toBe(2));
});
it('a tap confirmed while a screen opened again still reads its attempt is not brought back there by that read', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // The screen opened again reads the attempt kept on the device (read 1); the tap's removal reads it
  // (read 2); the read its landing asks there comes after the opening one (read 3). Reads 1 and 3 end
  // only when released.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const opening = deferred<void>();
  const landing = deferred<void>();
  let reads = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.includes('time-tap/')) {
      const n = ++reads;
      if (n === 1) await opening.promise;
      if (n === 3) await landing.promise;
    }
    return found;
  });
  try {
    await app.back();
    await waitFor(() => expect(reads).toBe(1));
    // Confirmed: its attempt is removed, and the tap lands.
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    // The opening read ends: it read the attempt before the tap landed, and shows nothing of it.
    await act(async () => opening.resolve());
    await waitFor(() => expect(reads).toBe(3));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(/precisa de conferência/)).toBeNull();
    expect(screen.getByText('Atualizando seus registros.')).toBeTruthy();
    await act(async () => landing.resolve());
  } finally {
    read.mockImplementation(reading);
  }
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(screen.queryByText(/precisa de conferência/)).toBeNull();
  expect(screen.queryByText('Reler registros')).toBeNull();
  await readyClock();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a read of the attempt that fails after a tap landed keeps its retry there, also once the opening read before it ends', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // The opening read (read 1) reads the attempt before the tap lands, and ends only when released;
  // the read the tap's landing asks (read 3) fails.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const opening = deferred<void>();
  let reads = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.includes('time-tap/')) {
      const n = ++reads;
      if (n === 1) await opening.promise;
      if (n === 3) throw new Error('O dispositivo não respondeu.');
    }
    return found;
  });
  try {
    await app.back();
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    await act(async () => opening.resolve());
    await waitFor(() => expect(reads).toBe(3));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    read.mockImplementation(reading);
  }
  // That failure is the last word: its retry stays, and no tap is offered until it is retried.
  expect(screen.queryByText(/precisa de conferência/)).toBeNull();
  const retry = screen.getByText('Conferir novamente');
  expect(screen.getByTestId('time-tap').props.accessibilityState.disabled).toBe(true);
  await act(async () => fireEvent.press(retry));
  await readyClock();
  expect(screen.queryByText('Atualizando seus registros.')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a read of the attempt that succeeds after an older read failed to read the device offers the tap again: no retry of that failure stays', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // The opening read (read 1) checks the access, then fails to read the device once released, after
  // the tap landed.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const opening = deferred<void>();
  let reads = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.includes('time-tap/') && ++reads === 1) {
      await opening.promise;
      throw new Error('O dispositivo não respondeu.');
    }
    return found;
  });
  try {
    await app.back();
    await waitFor(() => expect(reads).toBe(1));
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    await act(async () => opening.resolve());
    await waitFor(() => expect(reads).toBe(3));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    read.mockImplementation(reading);
  }
  // The read the landing asked found the attempt gone: the tap is offered, with nothing to retry.
  expect(screen.queryByText('Conferir novamente')).toBeNull();
  expect(screen.queryByText('Atualizando seus registros.')).toBeNull();
  expect(screen.getByTestId('time-tap').props.accessibilityState.disabled).toBe(false);
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a read of the attempt that finds a tap kept for review after an older read failed to read the device shows no error of that read', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // The opening read (read 1) checks the access, then fails to read the device once released, after
  // the tap's outcome came back unknown (its attempt stays for review).
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const opening = deferred<void>();
  let reads = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.includes('time-tap/') && ++reads === 1) {
      await opening.promise;
      throw new Error('O dispositivo não respondeu.');
    }
    return found;
  });
  try {
    await app.back();
    await waitFor(() => expect(reads).toBe(1));
    await act(async () =>
      answer.resolve(response({ errorMessages: ['Resultado indisponível.'] }, 503)),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    // The read that landing asks (read 2) waits for the opening read, which fails now.
    await act(async () => opening.resolve());
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    read.mockImplementation(reading);
  }
  // The read the landing asked found the tap kept for review: that is shown, with no error of the
  // older read.
  await screen.findByText('Reler registros');
  expect(screen.queryByText('Conferir novamente')).toBeNull();
  expect(screen.queryByText('Não foi possível conferir o registro.')).toBeNull();
  expect(screen.queryByText('O dispositivo não respondeu.')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a read of the attempt that ends while the access is checked again leaves the screen checking until that check ends', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  let again = false;
  let checking = false;
  const check = deferred<void>();
  r.intercept(async (path, init) => {
    if (path === '/timeentry')
      return init.method === 'GET' ? response(envelope([])) : answer.promise;
    if (again && path === '/operator/self-context') {
      checking = true;
      await check.promise;
    }
    return undefined;
  });
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // The opening read (read 1) fails to read the device before the tap's answer; the read its landing
  // asks (read 3) ends only when released.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const landing = deferred<void>();
  let reads = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.includes('time-tap/')) {
      const n = ++reads;
      if (n === 1) throw new Error('O dispositivo não respondeu.');
      if (n === 3) await landing.promise;
    }
    return found;
  });
  try {
    await app.back();
    await screen.findByText('Conferir novamente');
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(reads).toBe(3));
    // The person checks again while that read is held; the access check then waits.
    again = true;
    fireEvent.press(screen.getByText('Conferir novamente'));
    await act(async () => landing.resolve());
    await waitFor(() => expect(checking).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    // That read found the attempt gone, but the access is not confirmed yet: still checking.
    expect(screen.getByLabelText('Carregando registros…')).toBeTruthy();
    expect(screen.getByTestId('time-tap').props.accessibilityState.disabled).toBe(true);
    await act(async () => check.resolve());
  } finally {
    read.mockImplementation(reading);
  }
  await readyClock();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('an opening read that a tap landing followed shows nothing of what it found, an unreadable attempt included: once that landing is read, the tap is offered', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined,
  );
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // The opening read (read 1) cannot read the attempt, and ends only when released, after the tap
  // landed.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const opening = deferred<void>();
  let reads = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.includes('time-tap/') && ++reads === 1) {
      await opening.promise;
      return '{not json';
    }
    return found;
  });
  try {
    await app.back();
    await waitFor(() => expect(reads).toBe(1));
    // Confirmed: its attempt is removed, and the tap lands.
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    await act(async () => opening.resolve());
    await waitFor(() => expect(reads).toBe(3));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    read.mockImplementation(reading);
  }
  // What the read before the landing could not read is not said: the read after it is what stays.
  expect(screen.queryByText('Conferir novamente')).toBeNull();
  await readyClock();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a tap that lands while the screen opened again checks access is read by the read after that check: the tap is offered, with no read of it left to fail', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  // Once the screen is opened again, the access check its opening read asks waits until released.
  let holding = false;
  let checks = 0;
  const check = deferred<void>();
  r.intercept(async (path, init) => {
    if (path === '/operator/self-context' && holding && ++checks === 1) {
      await check.promise;
      return undefined;
    }
    return path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : answer.promise
      : undefined;
  });
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // Once the tap's attempt is removed, a read of it fails, other than the opening read (the first
  // one once its access check ended).
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  let removed = false;
  let checked = false;
  let opened = false;
  let failed = false;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const done = await removing(key, ...rest);
    if (key.includes('time-tap/')) removed = true;
    return done;
  });
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.includes('time-tap/') && removed) {
      if (checked && !opened) opened = true;
      else {
        failed = true;
        throw new Error('O dispositivo não respondeu.');
      }
    }
    return found;
  });
  try {
    holding = true;
    await app.back();
    await waitFor(() => expect(checks).toBe(1));
    // Confirmed: its attempt is removed, and the tap lands, while the opening read checks access.
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(removed).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    // The access check ends: the opening read reads the device, after that landing.
    checked = true;
    await act(async () => check.resolve());
    await waitFor(() => expect(opened).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText('Atualizando seus registros.')).toBeNull();
    expect(screen.queryByText('Conferir novamente')).toBeNull();
    expect(screen.queryByText(/precisa de conferência/)).toBeNull();
    await readyClock();
  } finally {
    read.mockImplementation(reading);
    removal.mockImplementation(removing);
  }
  // That read covered the landing: no other read of the attempt was asked for it.
  expect(failed).toBe(false);
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a tap answered while its screen was opened again says there that its records are being read again, and offers no tap until they are', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const answer = deferred<Response>();
  const listed = deferred<void>();
  let answered = false;
  let lists = 0;
  r.intercept(async (path, init) => {
    if (path !== '/timeentry') return undefined;
    if (init.method !== 'GET') return answer.promise;
    if (!answered) return response(envelope([]));
    lists += 1;
    return listed.promise.then(() => response(envelope([])));
  });
  const app = mountLeaving(r, 'clock');
  fireEvent.press(await readyClock());
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  await app.back();
  expect(await screen.findByText('Um toque seu ainda está sendo enviado.')).toBeTruthy();
  answered = true;
  await act(async () => answer.resolve(response(current)));
  // Confirmed and its attempt removed: the records are being read again.
  await waitFor(() => expect(lists).toBeGreaterThanOrEqual(1));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(screen.queryByText('Um toque seu ainda está sendo enviado.')).toBeNull();
  expect(screen.getByText('Atualizando seus registros.')).toBeTruthy();
  expect(screen.getByTestId('time-tap').props.accessibilityState.disabled).toBe(true);
  await act(async () => listed.resolve());
  await readyClock();
  expect(screen.queryByText('Atualizando seus registros.')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('fresh detail displays wall times, snapshot identity and confirmed granular removal', async () => {
  const r = rig();
  await r.ready();
  setup(r, [current]);
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  mount(r, 'time-detail');
  const input = await screen.findByTestId('segment-out');
  await waitFor(() => expect(input.props.editable).not.toBe(false));
  expect(screen.getByTestId('segment-in').props.accessibilityLabel).toContain('Entrada'); // persisted entrada is plain readonly text
  fireEvent.changeText(input, '2026-10-27T10:00:00');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  expect(r.calls.find((c) => c.method === 'PUT')!.body).toMatchObject({
    segments: [
      { id: segmentId, clockIn: current.segments[0]!.clockIn, clockOut: '2026-10-27T10:00:00' },
    ],
  });
  expect(r.calls.find((c) => c.method === 'PUT')!.headers).not.toHaveProperty('if-match');
  await screen.findByText('Registro salvo no servidor.');
});
it('locks the editor read-only and leaves retained typed input available for review', async () => {
  const r = rig();
  await r.ready();
  mockParams = { id };
  mockPath = '/gestao/ponto/' + id;
  r.intercept(async (path) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-10-31' })
        : undefined,
  );
  mount(r, 'time-detail');
  await screen.findByText('Dia bloqueado para alterações');
  fireEvent.press(screen.getByTestId('time-save-day'));
  expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
});
it.each(['my-transactions', 'my-hours'] as const)(
  'unlinked Member reaches %s empty API short-circuit',
  async (key) => {
    const r = rig();
    r.role('Member');
    r.intercept(async (path) =>
      path === '/operator/self-context'
        ? response({ operatorId: null, availableAccounts: [] })
        : path === '/report/operator-summary'
          ? response({
              totalTransactionCount: 0,
              generatedTransactionCount: 0,
              totalInValue: 0,
              generatedInValue: 0,
              totalOutValue: 0,
              generatedOutValue: 0,
              netValue: 0,
              byCategory: [],
            })
          : path === '/report/timeentry-balance'
            ? response({ dateFrom: '2026-10-01', dateTo: '2026-10-31', operators: [] })
            : undefined,
    );
    await r.ready();
    mockPath = key === 'my-hours' ? '/turno/banco-de-horas' : '/turno/minhas-transacoes';
    mount(r);
    expect(
      await screen.findByText(
        key === 'my-hours' ? 'Nenhum registro no período.' : 'Nenhuma transação no período.',
      ),
    ).toBeTruthy();
  },
);
it.each([
  ['the period of the hours', '/gestao/ponto/banco-de-horas', {}],
  ['the date of a new day', '/gestao/ponto', { section: 'new' }],
])('a renewal never closes %s while it is typed', async (_, path, params) => {
  const r = rig();
  await r.ready();
  const entered = deferred<void>();
  const release = deferred<void>();
  r.intercept(async (requested) => {
    if (requested === '/user/renew-token') {
      entered.resolve();
      await release.promise;
      return undefined;
    }
    return requested === '/report/timeentry-balance'
      ? response({ dateFrom: '2026-10-01', dateTo: '2026-10-31', operators: [] })
      : requested === '/operator'
        ? response({ operators: [{ id: userId, name: 'Pessoa teste', branchId }] })
        : undefined;
  });
  mockPath = path;
  mockParams = params;
  mount(r);
  const field = () =>
    path === '/gestao/ponto'
      ? screen.getByLabelText(/^Data/, { includeHiddenElements: true })
      : screen.getByTestId('time-period-to', { includeHiddenElements: true });
  await waitFor(() => expect(field().props.editable).not.toBe(false));
  let refreshing: Promise<void> | undefined;
  await act(async () => {
    r.expire();
    refreshing = r.engine.refresh();
    await entered.promise;
  });
  try {
    expect(screen.getByTestId('time-session-pause')).toBeTruthy();
    // A field that stopped being editable would lose the keyboard, and what is typed meanwhile.
    expect(field().props.editable).not.toBe(false);
  } finally {
    await act(async () => {
      release.resolve();
      await refreshing;
    });
  }
});
it('shows generated values as subsets with neutral financial copy and a source day period', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/operadores/' + userId + '/transacoes';
  mockParams = { id: userId, from: '2026-10-20', to: '2026-10-20' };
  r.intercept(async (path) =>
    path === '/report/operator-summary'
      ? response({
          operatorId: userId,
          operatorName: 'Pessoa teste',
          operatorActive: false,
          totalTransactionCount: 7,
          generatedTransactionCount: 2,
          totalInValue: 30,
          generatedInValue: 10,
          totalOutValue: 12,
          generatedOutValue: 5,
          netValue: 18,
          byCategory: [],
        })
      : undefined,
  );
  mount(r, 'operator-transactions');
  await screen.findByText('7 transações, 2 delas automáticas');
  expect(screen.getByText('Inativo')).toBeTruthy();
  expect(screen.getByText(/Entradas:.*30,00.*10,00 automáticas/)).toBeTruthy();
  const requested = jest
    .mocked(r.transport)
    .mock.calls.map(([url]) => new URL(String(url)))
    .find((url) => url.pathname === '/report/operator-summary')!;
  expect(requested.searchParams.get('DateFrom')).toBe('2026-10-20');
  expect(requested.searchParams.get('DateTo')).toBe('2026-10-20');
  expect(requested.searchParams.has('Mine')).toBe(false);
  fireEvent.press(screen.getByText('Ver transações'));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
  expect(mockRouter.push.mock.calls[0]![0]).toMatchObject({
    pathname: '/transacoes',
    params: { operatorId: userId, from: '2026-10-20', to: '2026-10-20' },
  });
});
it('team balance preserves zero-entry and inactive history; single operator alone gets exact missing dates and target', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/banco-de-horas';
  mockParams = { from: '2026-10-26', to: '2026-10-27', operatorId: userId };
  r.intercept(async (path) =>
    path === '/report/timeentry-balance'
      ? response({
          dateFrom: '2026-10-26',
          dateTo: '2026-10-27',
          operators: [
            {
              operatorId: userId,
              operatorName: 'Pessoa teste',
              operatorActive: false,
              totalHours: 28,
              totalBalanceHours: -2,
              presentDays: 1,
              absentDays: 0,
              owingDays: 1,
              abonadoDays: 0,
              containsInProgress: true,
              days: [
                {
                  date: '2026-10-27',
                  status: 'Present',
                  totalHours: 6,
                  balanceHours: -2,
                  isInProgress: true,
                },
              ],
            },
          ],
        })
      : undefined,
  );
  mount(r, 'hours');
  await screen.findByText('Há registros em andamento');
  expect(screen.getByText('Sem registro')).toBeTruthy();
  expect(screen.getByText(/Meta do dia: 8h 00min/)).toBeTruthy();
  expect(screen.getByText(/Horas: 28h 00min/)).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByText('Abrir ponto de 27/10/2026')));
  expect(mockRouter.setParams).toHaveBeenCalledWith({ row: '2026-10-27', focus: '2026-10-27' });
});

it('renders a real fractional branch wall clock without timezone conversion', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const open = {
    ...current,
    isInProgress: true,
    segments: [{ ...current.segments[0]!, clockIn: '2026-10-27T08:15:00.1234567', clockOut: null }],
  };
  r.intercept(async (path, init) =>
    path === '/timeentry' && init.method === 'GET'
      ? response(envelope([open]))
      : path === '/timeentry/' + id
        ? response(open)
        : undefined,
  );
  mount(r, 'clock');
  expect(await screen.findByText('Em andamento desde 08:15')).toBeTruthy();
  expect(screen.getByText('Entrada 08:15 · Saída Em andamento')).toBeTruthy();
});

it('refuses a stale manager snapshot without overwriting typed time', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  let changed = false;
  r.intercept(async (path) =>
    path === '/timeentry/' + id
      ? response(changed ? { ...current, updatedAt: '2026-10-27T13:00:00Z' } : current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : undefined,
  );
  mount(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:30');
  changed = true;
  fireEvent.press(screen.getByTestId('time-save-day'));
  expect(
    await screen.findByText(
      'O registro mudou. Confira a versão atual e seu texto antes de continuar.',
    ),
  ).toBeTruthy();
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 10:30');
  expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
  expect(
    (await nativeDeviceStore.getAllKeys()).some((key) => key.startsWith('loto.draft.v1:')),
  ).toBe(true);
});
it('requires exact segment confirmation and keeps day removal separate from status', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path, init) =>
    path === '/setting'
      ? response({ lockDate: '2026-09-30' })
      : path === '/timeentry/' + id
        ? response(current)
        : path === '/timeentry/segment/' + segmentId && init.method === 'DELETE'
          ? response({ ...current, segments: [] })
          : undefined,
  );
  mount(r, 'time-detail');
  // Removing stays disabled until the stored draft and the lock date have been read.
  await waitFor(() =>
    expect(screen.getByTestId('time-remove-segment-1').props.accessibilityState.disabled).toBe(
      false,
    ),
  );
  fireEvent.press(screen.getByText('Remover segmento 1'));
  await screen.findByText(
    'O segmento de 27/10/2026 08:00 a 27/10/2026 09:00 será removido. Essa ação não pode ser desfeita.',
  );
  expect(r.calls.some((c) => c.method === 'DELETE')).toBe(false);
  fireEvent.press(screen.getByText('Remover', { exact: true }));
  await screen.findByText('Registro salvo no servidor.');
  expect(r.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([
    '/timeentry/segment/' + segmentId,
  ]);
  await screen.findByRole('button', { name: 'Remover registro do dia', disabled: false });
  fireEvent.press(screen.getByText('Remover registro do dia'));
  expect(
    await screen.findByText(
      'O registro de 27/10/2026 de Pessoa teste será removido. O dia passa a contar como sem registro e sai do banco de horas. Essa ação não pode ser desfeita.',
    ),
  ).toBeTruthy();
});
it('unknown manager outcome blocks another snapshot and reconciles without replacing typed input', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? response({ errorMessages: ['Resposta perdida.'] }, 503)
          : undefined,
  );
  mount(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  fireEvent.press(await screen.findByText('Reler registro para reconciliar'));
  await screen.findByText('Registro atual para revisão');
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a day sent with an unknown outcome is shown as sent on the next visit, never as unsent', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? response({ errorMessages: ['Resposta perdida.'] }, 503)
          : undefined,
  );
  const first = mount(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await screen.findByText('Reler registro para reconciliar');
  first.unmount();
  mount(r, 'time-detail');
  // Whether it was registered is known on the server: it goes back only once that was checked.
  await waitFor(() =>
    expect(
      screen.queryByText('Há texto guardado neste dispositivo.') ??
        screen.queryByTestId('time-retained-sent'),
    ).toBeTruthy(),
  );
  expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it.each(['registered', 'refused'] as const)(
  'a day reopened while its save is on the way shows what the save left once it is %s',
  async (outcome) => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    const answer = deferred<Response>();
    r.intercept(async (path, init) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : path === '/timeentry' && init.method === 'PUT'
            ? answer.promise
            : undefined,
    );
    const app = mountLeaving(r, 'time-detail');
    const field = await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.changeText(field, '27/10/2026 10:00');
    fireEvent.press(screen.getByTestId('time-save-day'));
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    await app.leave();
    await app.back();
    await screen.findByTestId('time-retained-sent');
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    await act(async () =>
      answer.resolve(
        outcome === 'registered'
          ? response(current)
          : response({ errorMessages: ['Horário inválido.'] }, 400),
      ),
    );
    if (outcome === 'registered') {
      // Registered and gone from the device: nothing of it is offered any more.
      await waitFor(() => expect(screen.queryByTestId('time-retained-sent')).toBeNull());
      expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    } else {
      // Refused: it is the unsent text it is.
      await screen.findByText('Há texto guardado neste dispositivo.');
      expect(screen.queryByTestId('time-retained-sent')).toBeNull();
      // Taken back, it is this visit's text: what is changed in it is kept in its place.
      await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
      fireEvent.press(await screen.findByText('Revisei o texto; preparar alteração'));
      await waitFor(() =>
        expect(screen.getByTestId('segment-out').props.accessibilityState?.disabled).toBeFalsy(),
      );
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 12:00');
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
      const left = await Promise.all(
        (await nativeDeviceStore.getAllKeys())
          .filter((key) => key.startsWith('loto.draft.'))
          .map(async (key) => JSON.parse((await nativeDeviceStore.getItem(key))!).value),
      );
      expect(left).toHaveLength(1);
      expect('sent' in left[0]).toBe(false);
      expect(JSON.stringify(left[0].input)).toContain('12:00');
      expect(screen.queryByTestId('time-taken')).toBeNull();
    }
  },
);
it('a day reopened while its text is still being marked is not taken back there', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  // The typed day is on the device; the write that marks it as sent is held.
  const write = nativeDeviceStore.setItem as jest.Mock;
  const original = write.getMockImplementation()!;
  const gate = deferred<void>();
  write.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) await gate.promise;
    return original(key, ...rest);
  });
  try {
    fireEvent.press(screen.getByTestId('time-save-day'));
    await app.leave();
    await app.back();
    // The day reads the device only once the earlier visit's mark is written: nothing of the text
    // being marked is offered meanwhile.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    await act(async () => gate.resolve());
  } finally {
    write.mockImplementation(original);
  }
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  // Read once marked: it is held while the request is on the way.
  await screen.findByTestId('time-retained-sent');
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  await act(async () => answer.resolve(response(current)));
  await waitFor(() => expect(screen.queryByTestId('time-retained-sent')).toBeNull());
});
it('a registered day stays held on another visit until that visit read the device again', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByTestId('time-retained-sent');
  // Once what was sent is removed, the next read of the device is held.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const reread = deferred<void>();
  let removed = false;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) removed = true;
    return removing(key, ...rest);
  });
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (removed && key.startsWith('loto.draft.')) await reread.promise;
    return reading(key, ...rest);
  });
  try {
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(removed).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    // Registered and removed, but not read again here yet: nothing of it can be taken back.
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    await act(async () => reread.resolve());
  } finally {
    read.mockImplementation(reading);
    removal.mockImplementation(removing);
  }
  await waitFor(() => expect(screen.queryByTestId('time-retained-sent')).toBeNull());
});
it('a registered day is not brought back by a read of the device that began before it was removed', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  // The day is opened again: its first read of the device sees the text marked as sent, and its
  // answer is held.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const opening = deferred<void>();
  let held = false;
  let removed = false;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) removed = true;
    return removing(key, ...rest);
  });
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (held || !key.startsWith('loto.draft.')) return reading(key, ...rest);
    held = true;
    const seen = await reading(key, ...rest);
    await opening.promise;
    return seen;
  });
  try {
    await app.back();
    await waitFor(() => expect(held).toBe(true));
    // Registered and removed; then that first read comes back with what it saw before.
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(removed).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    await act(async () => opening.resolve());
  } finally {
    read.mockImplementation(reading);
    removal.mockImplementation(removing);
  }
  await act(async () => new Promise((resolve) => setTimeout(resolve, 200)));
  expect(screen.queryByTestId('time-retained-sent')).toBeNull();
  expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('what is typed on another visit while the day is being saved waits, and the refused text stays until given up', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  /** The clock-outs of the texts on the device, and whether each is marked as sent. */
  const kept = async () =>
    Promise.all(
      (await nativeDeviceStore.getAllKeys())
        .filter((key) => key.startsWith('loto.draft.'))
        .map(async (key) => {
          const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
          return {
            out: value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
            sent: Boolean(value.sent),
          };
        }),
    );
  const keptAs = async (expected: { out: (string | null)[]; sent: boolean }[]) => {
    for (let tries = 0; tries < 30; tries++) {
      if (JSON.stringify(await kept()) === JSON.stringify(expected)) return;
      await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    }
    expect(await kept()).toEqual(expected);
  };
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  const sent = (await kept())[0]!;
  expect(sent.sent).toBe(true);
  await app.leave();
  await app.back();
  await screen.findByTestId('time-retained-sent');
  // Typed while the earlier text is being saved: it waits on the screen, and that text stays.
  fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(await kept()).toEqual([sent]);
  await screen.findByTestId('time-taken');
  expect(await kept()).toEqual([sent]);
  await act(async () => answer.resolve(response({ errorMessages: ['Horário inválido.'] }, 400)));
  // Refused, it is the unsent text it is, still on the device: the person decides about it.
  await screen.findByText('Há texto guardado neste dispositivo.');
  await keptAs([{ ...sent, sent: false }]);
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 11:00');
  expect(screen.getByTestId('time-taken')).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
  // Given up: what was typed meanwhile is kept in its place.
  await waitFor(() => expect(screen.queryByTestId('time-taken')).toBeNull());
  const typed = await kept();
  expect(typed).toHaveLength(1);
  expect(typed[0]!.sent).toBe(false);
  expect(JSON.stringify(typed[0]!.out)).not.toBe(JSON.stringify(sent.out));
  expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a refused day stays held on another visit while the device cannot be read again, and is offered once it can', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByTestId('time-retained-sent');
  // Once what was sent is unsent again on the device, the device can no longer be read.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const write = nativeDeviceStore.setItem as jest.Mock;
  const writing = write.getMockImplementation()!;
  let unreadable = false;
  write.mockImplementation(async (key: string, value: string, ...rest: unknown[]) => {
    const done = await writing(key, value, ...rest);
    if (key.startsWith('loto.draft.') && !('sent' in JSON.parse(value).value)) unreadable = true;
    return done;
  });
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (unreadable && key.startsWith('loto.draft.')) throw new Error('device unavailable');
    return reading(key, ...rest);
  });
  try {
    await act(async () => answer.resolve(response({ errorMessages: ['Horário inválido.'] }, 400)));
    await waitFor(() => expect(unreadable).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    // Not read again: it stays held; nothing of it can be taken back.
    expect(screen.getByTestId('time-retained-sent')).toBeTruthy();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  } finally {
    read.mockImplementation(reading);
    write.mockImplementation(writing);
  }
  // The device read again on the next try: it is the unsent text it is.
  await screen.findByText('Há texto guardado neste dispositivo.');
  expect(screen.queryByTestId('time-retained-sent')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('what is typed last is the day the device keeps, even when the wait for an earlier visit ends while it is being written', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  /** The clock-outs of the texts on the device, and whether each is marked as sent. */
  const kept = async () =>
    Promise.all(
      (await nativeDeviceStore.getAllKeys())
        .filter((key) => key.startsWith('loto.draft.'))
        .map(async (key) => {
          const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
          return {
            out: value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
            sent: Boolean(value.sent),
          };
        }),
    );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByTestId('time-retained-sent');
  fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
  await screen.findByTestId('time-taken');
  // Once the earlier save is registered and its text gone, the device's answers are held: the read
  // that finds nothing there, and the check before what is typed next is written.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const removal = nativeDeviceStore.removeItem as jest.Mock;
  const removing = removal.getMockImplementation()!;
  const gate = deferred<void>();
  let gone = false;
  let held = 0;
  removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const done = await removing(key, ...rest);
    if (key.startsWith('loto.draft.')) gone = true;
    return done;
  });
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (!gone || !key.startsWith('loto.draft.')) return reading(key, ...rest);
    const seen = await reading(key, ...rest);
    held++;
    await gate.promise;
    return seen;
  });
  try {
    await act(async () => answer.resolve(response(current)));
    await waitFor(() => expect(held).toBeGreaterThanOrEqual(1));
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 12:00');
    await waitFor(() => expect(held).toBeGreaterThanOrEqual(2));
    await act(async () => gate.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
  } finally {
    read.mockImplementation(reading);
    removal.mockImplementation(removing);
  }
  // The device has what the screen has: the latest text typed, never the older one that waited.
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 12:00');
  expect(await kept()).toEqual([{ out: ['2026-10-27T12:00:00'], sent: false }]);
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a refused day the device then cannot validate is not written over, and goes only when it is discarded', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  /** The clock-outs of the texts on the device, and whether each is marked as sent. */
  const kept = async () =>
    Promise.all(
      (await nativeDeviceStore.getAllKeys())
        .filter((key) => key.startsWith('loto.draft.'))
        .map(async (key) => {
          const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
          return {
            out: value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
            sent: Boolean(value.sent),
          };
        }),
    );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByTestId('time-retained-sent');
  const sent = (await kept())[0]!;
  // Once what was sent is unsent again on the device, the device answers with what it cannot validate.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const write = nativeDeviceStore.setItem as jest.Mock;
  const writing = write.getMockImplementation()!;
  let corrupt = false;
  write.mockImplementation(async (key: string, value: string, ...rest: unknown[]) => {
    const done = await writing(key, value, ...rest);
    if (key.startsWith('loto.draft.') && !('sent' in JSON.parse(value).value)) corrupt = true;
    return done;
  });
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const raw = await reading(key, ...rest);
    return corrupt && raw !== null && key.startsWith('loto.draft.') ? '{not json' : raw;
  });
  /** What the device holds, not what it answers the app now. */
  const onDisk = async () =>
    Promise.all(
      (await nativeDeviceStore.getAllKeys())
        .filter((key) => key.startsWith('loto.draft.'))
        .map(async (key) => {
          const { value } = JSON.parse((await reading(key))!);
          return {
            out: value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
            sent: Boolean(value.sent),
          };
        }),
    );
  try {
    await act(async () => answer.resolve(response({ errorMessages: ['Horário inválido.'] }, 400)));
    await waitFor(() => expect(corrupt).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    // What is typed now stays on the screen: the copy that could not be validated is not written over.
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(await onDisk()).toEqual([{ ...sent, sent: false }]);
    expect(screen.getByTestId('time-unreadable')).toBeTruthy();
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    // Given up while it still cannot be read: it goes, and what was typed is kept in its place.
    await act(async () => fireEvent.press(screen.getByTestId('time-unreadable-discard')));
    await waitFor(() => expect(screen.queryByTestId('time-unreadable')).toBeNull());
  } finally {
    read.mockImplementation(reading);
    write.mockImplementation(writing);
  }
  await waitFor(async () =>
    expect(await kept()).toEqual([{ out: ['2026-10-27T11:00:00'], sent: false }]),
  );
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 11:00');
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a refused day the device then cannot validate is not offered, and says so until it is read again', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByTestId('time-retained-sent');
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const write = nativeDeviceStore.setItem as jest.Mock;
  const writing = write.getMockImplementation()!;
  let corrupt = false;
  write.mockImplementation(async (key: string, value: string, ...rest: unknown[]) => {
    const done = await writing(key, value, ...rest);
    if (key.startsWith('loto.draft.') && !('sent' in JSON.parse(value).value)) corrupt = true;
    return done;
  });
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const raw = await reading(key, ...rest);
    return corrupt && raw !== null && key.startsWith('loto.draft.') ? '{not json' : raw;
  });
  try {
    await act(async () => answer.resolve(response({ errorMessages: ['Horário inválido.'] }, 400)));
    await waitFor(() => expect(corrupt).toBe(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    // Nothing is typed: the screen says at once that the device holds what it cannot validate.
    expect(screen.getByTestId('time-unreadable')).toBeTruthy();
    expect(screen.queryByTestId('time-retained-sent')).toBeNull();
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  } finally {
    read.mockImplementation(reading);
    write.mockImplementation(writing);
  }
  // Given up once it reads again, it is not removed unseen: it is offered instead.
  await act(async () => fireEvent.press(screen.getByTestId('time-unreadable-discard')));
  await screen.findByText('Há texto guardado neste dispositivo.');
  expect(screen.queryByTestId('time-unreadable')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});
it('a kept day the device cannot validate when it opens is not written over, nor read again and again, and goes when discarded', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : undefined,
  );
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  let key: string | undefined;
  for (let tries = 0; tries < 30 && !key; tries++) {
    key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
    if (!key) await pause(100);
  }
  await app.leave();
  // Left, the device now holds what cannot be parsed in that day's place.
  await nativeDeviceStore.setItem(key!, '{not json');
  await app.back();
  await screen.findByTestId('time-unreadable');
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reads = () => read.mock.calls.filter(([asked]) => asked === key).length;
  const before = reads();
  fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
  await pause(500);
  // Not written over, and read only a few times while it waits.
  expect(await nativeDeviceStore.getItem(key!)).toBe('{not json');
  expect(reads() - before).toBeLessThan(10);
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 11:00');
  // Given up while it still cannot be read: it goes, and what was typed is kept in its place.
  await act(async () => fireEvent.press(screen.getByTestId('time-unreadable-discard')));
  await waitFor(async () =>
    expect(
      JSON.parse((await nativeDeviceStore.getItem(key!))!).value.input.segments.map(
        (s: { clockOut: string | null }) => s.clockOut,
      ),
    ).toEqual(['2026-10-27T11:00:00']),
  );
  expect(screen.queryByTestId('time-unreadable')).toBeNull();
});
it('a locked day says its kept text is there for review only while that text can be offered', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  let lockDate = '2026-09-30';
  r.intercept(async (path) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate })
        : undefined,
  );
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  let key: string | undefined;
  for (let tries = 0; tries < 30 && !key; tries++) {
    key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
    if (!key) await pause(100);
  }
  await app.leave();
  // The branch is locked since: what was kept is offered for review, and the lock notice says so.
  lockDate = '2026-10-31';
  await app.back();
  await screen.findByText('Dia bloqueado para alterações');
  await screen.findByText('Há texto guardado neste dispositivo.');
  expect(screen.getByText(/O texto guardado está disponível para revisão\./)).toBeTruthy();
  await app.leave();
  // What is there now cannot be read: it is not offered, and nothing says it is there for review.
  await nativeDeviceStore.setItem(key!, '{not json');
  await app.back();
  await screen.findByTestId('time-unreadable');
  expect(screen.getByText('Dia bloqueado para alterações')).toBeTruthy();
  expect(screen.queryByText(/disponível para revisão/)).toBeNull();
  expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
});
it('a day locked while its kept copy cannot be read does not say that copy is there for review', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  let lockDate = '2026-09-30';
  r.intercept(async (path) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate })
        : undefined,
  );
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  mount(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  let key: string | undefined;
  for (let tries = 0; tries < 30 && !key; tries++) {
    key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
    if (!key) await pause(100);
  }
  // What this visit kept is replaced by what cannot be read; the next change finds it.
  await nativeDeviceStore.setItem(key!, '{not json');
  fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
  await screen.findByTestId('time-unreadable');
  // The branch is locked meanwhile, and that is read on the next focus.
  lockDate = '2026-10-31';
  try {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await screen.findByText('Dia bloqueado para alterações');
  } finally {
    focusManager.setFocused(undefined);
  }
  expect(screen.getByTestId('time-unreadable')).toBeTruthy();
  expect(screen.queryByText(/disponível para revisão/)).toBeNull();
});
it.each(['given up', 'gone, and the device read again'] as const)(
  'a kept day is not offered beside the notice that the device cannot read it, nor once that copy is %s',
  async (then) => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : undefined,
    );
    const pause = (ms: number) =>
      act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const app = mountLeaving(r, 'time-detail');
    const field = await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.changeText(field, '27/10/2026 10:00');
    let key: string | undefined;
    for (let tries = 0; tries < 30 && !key; tries++) {
      key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
      if (!key) await pause(100);
    }
    await app.leave();
    await app.back();
    // The day kept by the earlier visit is offered.
    await screen.findByText('Restaurar para revisão');
    // From now on, that day's copy answers what cannot be parsed.
    const read = nativeDeviceStore.getItem as jest.Mock;
    const reading = read.getMockImplementation()!;
    read.mockImplementation(async (asked: string, ...rest: unknown[]) => {
      const raw = await reading(asked, ...rest);
      return asked === key && raw !== null ? '{not json' : raw;
    });
    try {
      fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
      await screen.findByTestId('time-unreadable');
      // What was offered before it could not be read is not offered beside the notice.
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      expect(screen.queryByTestId('time-retained-sent')).toBeNull();
      // Given up while it still cannot be read, it goes.
      if (then === 'given up') {
        await act(async () => fireEvent.press(screen.getByTestId('time-unreadable-discard')));
        await waitFor(() => expect(screen.queryByTestId('time-unreadable')).toBeNull());
      }
    } finally {
      read.mockImplementation(reading);
    }
    if (then !== 'given up') {
      // Gone from the device (another visit gave it up), and read again.
      await nativeDeviceStore.removeItem(key!);
      await act(async () => fireEvent.press(screen.getByTestId('time-unreadable-reread')));
      await waitFor(() => expect(screen.queryByTestId('time-unreadable')).toBeNull());
    }
    await pause(300);
    // Nothing read before it comes back, and what was typed is kept in its place.
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    await waitFor(async () =>
      expect(
        JSON.parse((await nativeDeviceStore.getItem(key!))!).value.input.segments.map(
          (s: { clockOut: string | null }) => s.clockOut,
        ),
      ).toEqual(['2026-10-27T11:00:00']),
    );
    expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 11:00');
  },
);
it('a refused day is not offered on another visit while it is being made unsent', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.changeText(field, '27/10/2026 10:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByTestId('time-retained-sent');
  // Refused, while the device is still making it unsent.
  const write = nativeDeviceStore.setItem as jest.Mock;
  const original = write.getMockImplementation()!;
  const gate = deferred<void>();
  write.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.')) await gate.promise;
    return original(key, ...rest);
  });
  try {
    await act(async () => answer.resolve(response({ errorMessages: ['Horário inválido.'] }, 400)));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    await act(async () => gate.resolve());
  } finally {
    write.mockImplementation(original);
  }
  await screen.findByText('Há texto guardado neste dispositivo.');
});
it('uses backend paging and ordering, preserves an applied operator and row on the detail hop', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto';
  mockParams = {
    from: '2026-10-01',
    to: '2026-10-31',
    page: '2',
    operatorId: userId,
    inProgress: 'true',
  };
  setup(r, [current]);
  mount(r, 'time');
  fireEvent.press(await screen.findByTestId('time-open-' + id));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
  const url = jest
    .mocked(r.transport)
    .mock.calls.map(([url]) => new URL(String(url)))
    .find((url) => url.pathname === '/timeentry')!;
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    Page: '2',
    OperatorId: userId,
    InProgressFirst: 'true',
    IsInProgress: 'true',
    DateFrom: '2026-10-01',
  });
  expect(mockRouter.setParams).toHaveBeenCalledWith({ row: id, focus: id });
});
it('team roll-up retains active zero-entry operators and inactive history without a global target', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/banco-de-horas';
  const operator = {
    operatorId: userId,
    operatorName: 'Operador sem entradas',
    operatorActive: true,
    totalHours: 0,
    totalBalanceHours: 0,
    presentDays: 0,
    absentDays: 0,
    owingDays: 0,
    abonadoDays: 0,
    containsInProgress: false,
    days: [],
  };
  r.intercept(async (path) =>
    path === '/report/timeentry-balance'
      ? response({
          dateFrom: '2026-10-01',
          dateTo: '2026-10-31',
          operators: [
            operator,
            {
              ...operator,
              operatorId: id,
              operatorName: 'Operador histórico',
              operatorActive: false,
            },
          ],
        })
      : undefined,
  );
  mount(r, 'hours');
  await screen.findByText('Operador sem entradas');
  await screen.findByText('Operador histórico');
  expect(screen.getByText('Inativo')).toBeTruthy();
  expect(screen.queryByText(/Meta do dia/)).toBeNull();
  expect(screen.queryByText('Sem registro')).toBeNull();
  const url = jest
    .mocked(r.transport)
    .mock.calls.map(([url]) => new URL(String(url)))
    .find((url) => url.pathname === '/report/timeentry-balance')!;
  expect(url.searchParams.has('Mine')).toBe(false);
  expect(url.searchParams.has('OperatorId')).toBe(false);
});
it('manager own hours sends Segments and no Member Action', async () => {
  const r = rig();
  r.role('Manager');
  await r.ready();
  mockPath = '/gestao/ponto';
  mockParams = { section: 'new', operatorId: userId };
  r.intercept(async (path, init) =>
    path === '/operator'
      ? response({ operators: [{ id: userId, name: 'Pessoa teste', branchId }] })
      : path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : path === '/timeentry'
            ? init.method === 'GET'
              ? response(envelope([]))
              : response(current)
            : undefined,
  );
  mount(r, 'time');
  await screen.findByTestId('time-prepare');
  await waitFor(() =>
    expect(screen.getByTestId('time-prepare').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-prepare'));
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  let outgoingButton = screen.getByTestId('time-save-day');
  while (typeof outgoingButton.props.onPress !== 'function')
    outgoingButton = outgoingButton.parent!;
  const outgoingSave = outgoingButton.props.onPress;
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() =>
    expect(mockRouter.replace).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: '/gestao/ponto/[id]' }),
    ),
  );
  expect(screen.queryByTestId('time-save-day')).toBeNull();
  expect(screen.queryByTestId('time-edit-segment-1')).toBeNull();
  await act(async () => outgoingSave());
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  const write = r.calls.find((c) => c.method === 'PUT')!;
  expect(write.body).toEqual({
    operatorId: userId,
    date: '2026-10-27',
    status: 'Present',
    segments: [],
  });
});
it('foreground loss pauses product writes and late old-scope reads cannot supply a new branch', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const pending = deferred<Response>();
  r.intercept(async (path) => (path === '/timeentry' ? pending.promise : undefined));
  mount(r, 'clock');
  await act(async () => {
    await r.engine.foreground(false);
  });
  expect(screen.queryByTestId('time-tap')).toBeNull();
  await act(async () => {
    pending.resolve(response(envelope([current])));
  });
  expect(screen.queryByText('Registros de hoje')).toBeNull();
  expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
});

function ReturnAction() {
  const shell = useShell();
  return (
    <Button
      label="Retornar ao contexto"
      disabled={!shell.ready}
      onPress={() => void shell.back()}
    />
  );
}
it.each([
  '/gestao/ponto?from=2026-10-27&to=2026-10-27&operatorId=' + userId + '&row=' + id,
  '/turno/banco-de-horas?from=2026-10-27&to=2026-10-27',
])(
  'returns to the freshly validated opener rather than an arbitrary native history entry: %s',
  async (origin) => {
    const r = rig();
    await r.ready();
    setup(r);
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    const store = new ShellNavigationStore(nativeDeviceStore, emailPartitionKey);
    await store.write(profile, branchId, {
      v: 1,
      path: mockPath,
      mode: 'management',
      origins: [origin],
    });
    renderThemed(
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <ReturnAction />
        </ShellProvider>
      </SessionProvider>,
    );
    const button = await screen.findByText('Retornar ao contexto');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Retornar ao contexto' }).props.accessibilityState
          .disabled,
      ).toBe(false),
    );
    fireEvent.press(button);
    await waitFor(() => expect(mockRouter.dismissTo).toHaveBeenCalled());
    expect(mockRouter.dismissTo.mock.calls[0]![0]).toMatchObject({
      pathname: origin.split('?')[0],
      params: { from: '2026-10-27', to: '2026-10-27', branchId },
    });
    expect(mockRouter.back).not.toHaveBeenCalled();
  },
);
it('uses the persisted audit precision after a confirmed granular write before the next snapshot', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  let persisted = { ...current };
  r.intercept(async (path, init) => {
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry/' + id) return response(persisted);
    if (path === '/timeentry/segment/' + segmentId && init.method === 'DELETE') {
      persisted = { ...persisted, segments: [], updatedAt: '2026-10-27T13:00:00.123457Z' };
      return response({ ...persisted, updatedAt: '2026-10-27T13:00:00.1234567Z' });
    }
    if (path === '/timeentry' && init.method === 'PUT') {
      persisted = { ...persisted, status: 'DayOff' };
      return response(persisted);
    }
    return undefined;
  });
  mount(r, 'time-detail');
  await waitFor(() =>
    expect(screen.getByTestId('time-remove-segment-1').props.accessibilityState.disabled).toBe(
      false,
    ),
  );
  fireEvent.press(screen.getByTestId('time-remove-segment-1'));
  fireEvent.press(await screen.findByText('Remover', { exact: true }));
  await screen.findByText('Registro salvo no servidor.');
  fireEvent.press(screen.getByTestId('time-status'));
  fireEvent.press(await screen.findByTestId('time-status-option-DayOff'));
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  expect(
    screen.queryByText('O registro mudou. Confira a versão atual e seu texto antes de continuar.'),
  ).toBeNull();
  await screen.findByText('Registro salvo no servidor.');
});

it('starting today keeps yesterday open and exposes today’s Saída without an automatic close', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const yesterday = {
    ...current,
    id: '60000000-0000-4000-8000-000000000001',
    date: '2026-10-26',
    isInProgress: true,
  };
  const today = {
    ...current,
    isInProgress: true,
    segments: [{ ...current.segments[0]!, clockOut: null }],
  };
  let started = false;
  r.intercept(async (path, init) => {
    if (path === '/timeentry' && init.method === 'GET')
      return response(envelope(started ? [yesterday, today] : [yesterday]));
    if (path === '/timeentry' && init.method === 'PUT') {
      started = true;
      return response(today);
    }
    if (path === '/timeentry/' + id) return response(today);
    return undefined;
  });
  mount(r, 'clock');
  fireEvent.press(await readyClock('time-open-today'));
  await screen.findByText('Saída', { exact: true });
  expect(screen.getByText('Seu turno de ontem ainda está aberto.')).toBeTruthy();
  expect(screen.queryByTestId('time-open-today')).toBeNull();
  expect(r.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([
    { operatorId: userId, date: '2026-10-27', status: 'Present', action: 'Open' },
  ]);
});
it('requires an observed time for a new segment instead of saving a guessed punch', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto';
  mockParams = { section: 'new', operatorId: userId };
  setup(r);
  mount(r, 'time');
  await screen.findByTestId('time-prepare');
  await waitFor(() =>
    expect(screen.getByTestId('time-prepare').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-prepare'));
  await waitFor(() =>
    expect(screen.getByTestId('time-add').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-add'));
  fireEvent.press(screen.getByTestId('time-save-day'));
  expect(
    await screen.findByText(
      'Confira a data e os horários dos segmentos. Use data e hora da filial.',
    ),
  ).toBeTruthy();
  expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
});

it('retains an uncertain yesterday tap through restart/rollover and rereads its original day without replay', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  const yesterday = { ...current, date: '2026-10-26', isInProgress: true };
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([yesterday]))
        : response({ errorMessages: ['Resposta perdida.'] }, 503)
      : path === '/timeentry/' + id
        ? response({ ...yesterday, segments: [] })
        : undefined,
  );
  const first = mount(r, 'clock');
  fireEvent.press(await readyClock('time-close-yesterday'));
  await screen.findByText('Reler registros');
  first.unmount();
  await act(async () => {
    r.date('2026-10-28');
    await r.engine.refresh();
  });
  mount(r, 'clock');
  expect(
    await screen.findByText(
      'Saída de 26/10/2026 precisa de conferência. Nenhum toque será reenviado automaticamente.',
    ),
  ).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByText('Reler registros')));
  await screen.findByText('Registro relido de 26/10/2026');
  const targetReads = jest
    .mocked(r.transport)
    .mock.calls.map(([url]) => new URL(String(url)))
    .filter(
      (url) =>
        url.pathname === '/timeentry' &&
        url.searchParams.get('DateFrom') === '2026-10-26' &&
        url.searchParams.get('DateTo') === '2026-10-26',
    );
  expect(targetReads.length).toBeGreaterThan(0);
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});

it('waits for a fresh canonical detail before exposing an editor, then accepts the first edit tap', async () => {
  const r = rig();
  r.role('Manager');
  await r.ready();
  const pending = deferred<Response>();
  let failReads = false;
  let client: QueryClient | undefined;
  function Capture() {
    const query = useQueryClient();
    useEffect(() => {
      client = query;
    }, [query]);
    return null;
  }
  function Host({ detail = false }: { detail?: boolean }) {
    return (
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ToastProvider>
          <ShellProvider>
            <Capture />
            {detail ? <TimeSurface destination="time-detail" /> : null}
          </ShellProvider>
        </ToastProvider>
      </SessionProvider>
    );
  }
  const view = renderThemed(<Host />);
  await waitFor(() => expect(client).toBeDefined());
  await act(async () => {
    client!.setQueryData(getGetTimeentryTimeEntryIdQueryKey(id), { data: current });
  });
  const corrected = {
    ...current,
    totalHours: 1.25,
    segments: [{ ...current.segments[0]!, clockIn: '2026-10-27T05:45:00' }],
  };
  r.intercept(async (path) =>
    path === '/timeentry/' + id
      ? failReads
        ? response({ errorMessages: ['Leitura temporariamente indisponível.'] }, 503)
        : pending.promise.then(() => response(corrected))
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : undefined,
  );
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  view.rerenderThemed(<Host detail />);
  expect(screen.queryByTestId('time-edit-segment-1')).toBeNull();
  await act(async () => pending.resolve(response(corrected)));
  await screen.findByTestId('time-resource-ready');
  await waitFor(() =>
    expect(screen.getByTestId('time-edit-segment-1').props.accessibilityState.disabled).toBe(false),
  );
  expect(screen.getByText('27/10/2026 05:45')).toBeTruthy();
  fireEvent.press(screen.getByTestId('time-edit-segment-1'));
  expect(screen.getByTestId('segment-edit-in').props.value).toBe('27/10/2026 05:45');
  fireEvent.changeText(screen.getByTestId('segment-edit-in'), '27/10/2026 05:30');
  failReads = true;
  await act(async () => {
    await client!.invalidateQueries({ queryKey: getGetTimeentryTimeEntryIdQueryKey(id) });
  });
  await screen.findByText('Leitura temporariamente indisponível.');
  expect(screen.getByTestId('segment-edit-in').props.value).toBe('27/10/2026 05:30');
  expect(screen.getByTestId('time-save-segment').props.accessibilityState.disabled).toBe(true);
  failReads = false;
  fireEvent.press(screen.getByText('Tentar novamente'));
  await waitFor(() =>
    expect(screen.getByTestId('time-save-segment').props.accessibilityState.disabled).toBe(false),
  );
  expect(screen.getByTestId('segment-edit-in').props.value).toBe('27/10/2026 05:30');
});

it('reports acknowledgement failure after a confirmed write as local reconciliation, never save failure or replay', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path) =>
    path === '/timeentry/' + id || path === '/timeentry'
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : undefined,
  );
  mount(r, 'time-detail');
  await screen.findByTestId('time-resource-ready');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  // The device fails to remove what was sent once the save is confirmed.
  const ack = jest
    .spyOn(DeviceDraftStore.prototype, 'forgetSent')
    .mockRejectedValueOnce(new Error('Armazenamento indisponível.'));
  try {
    fireEvent.press(screen.getByTestId('time-save-day'));
    await screen.findByText('Registro salvo no servidor. A conferência local não foi concluída.');
    expect(screen.queryByText('Não foi possível salvar.')).toBeNull();
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(true);
    fireEvent.press(screen.getByText('Reler registro para reconciliar'));
    await screen.findByText('Registro atual para revisão');
    expect(r.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  } finally {
    ack.mockRestore();
  }
});

it('keeps the created editor retired if navigation fails, and retries only opening the confirmed resource', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto';
  mockParams = { section: 'new', operatorId: userId };
  r.intercept(async (path, init) =>
    path === '/operator'
      ? response({ operators: [{ id: userId, name: 'Pessoa teste', branchId }] })
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry/' + id
          ? response(current)
          : path === '/timeentry'
            ? init.method === 'GET'
              ? response(envelope([]))
              : response(current)
            : undefined,
  );
  mockRouter.replace.mockImplementationOnce(() => {
    throw new Error('Navegação indisponível.');
  });
  mount(r, 'time');
  await waitFor(() =>
    expect(screen.getByTestId('time-prepare').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-prepare'));
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-save-day'));
  // The router's refusal is the shell's: the way out says no, and the screen says the record did not open.
  await screen.findByText(
    'O registro confirmado não foi aberto. Abra-o para conferir. Nenhuma gravação será repetida.',
  );
  expect(screen.queryByText('Não foi possível salvar.')).toBeNull();
  expect(screen.queryByTestId('time-edit-segment-1')).toBeNull();
  expect(screen.queryByTestId('time-save-day')).toBeNull();
  await act(async () => fireEvent.press(screen.getByTestId('time-open-confirmed')));
  expect(mockRouter.replace).toHaveBeenCalledTimes(2);
  expect(r.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
});

it("a day saved and answered once the person went elsewhere takes no other screen's place: back on Ponto, it says the record did not open, and opens it from there", async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto';
  mockParams = { section: 'new', operatorId: userId };
  // The save's answer is held.
  const answer = deferred<void>();
  let sent = false;
  r.intercept(async (path, init) => {
    if (path === '/operator')
      return response({ operators: [{ id: userId, name: 'Pessoa teste', branchId }] });
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry/' + id) return response(current);
    if (path !== '/timeentry') return undefined;
    if (init.method === 'GET') return response(envelope([]));
    sent = true;
    await answer.promise;
    return response(current);
  });
  // The router as the person moves; this screen stays mounted under it, with its own section.
  const to = (href: { pathname: string; params?: Record<string, string> }) => {
    const params: Record<string, string> = { ...href.params };
    delete params.branchId;
    mockPath = href.pathname.replace(
      /\[(\w+)\]/g,
      (part: string, name: string) => params[name] ?? part,
    );
    mockParams = { ...params, section: 'new', operatorId: userId };
  };
  mockRouter.push.mockImplementation(to);
  mockRouter.replace.mockImplementation(to);
  const shells: ReturnType<typeof useShell>[] = [];
  function Shell() {
    const shell = useShell();
    useEffect(() => {
      shells.push(shell);
    }, [shell]);
    return null;
  }
  const opened = () =>
    mockRouter.replace.mock.calls.filter(
      ([href]) => (href as { pathname: string }).pathname === '/gestao/ponto/[id]',
    );
  try {
    renderThemed(
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <TimeSurface destination="time" />
            <Shell />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('time-prepare').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.press(screen.getByTestId('time-prepare'));
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.press(screen.getByTestId('time-save-day'));
    await waitFor(() => expect(sent).toBe(true));
    // Meanwhile the person goes to Clientes.
    await act(async () => {
      await shells.at(-1)!.navigate('/clientes', true);
    });
    expect(mockPath).toBe('/clientes');
    await act(async () => answer.resolve());
    await screen.findByText(
      'O registro confirmado não foi aberto. Abra-o para conferir. Nenhuma gravação será repetida.',
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(mockPath).toBe('/clientes');
    expect(opened()).toHaveLength(0);
    // Back on Ponto, the confirmed record opens from there; nothing is saved again.
    await act(async () => {
      await shells.at(-1)!.navigate('/gestao/ponto?section=new&operatorId=' + userId, true);
    });
    expect(mockPath).toBe('/gestao/ponto');
    await act(async () => fireEvent.press(screen.getByTestId('time-open-confirmed')));
    expect(opened()).toHaveLength(1);
    expect(mockPath).toBe('/gestao/ponto/' + id);
    expect(r.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  } finally {
    mockRouter.push.mockReset();
    mockRouter.replace.mockReset();
  }
});

it('keeps a confirmed Member tap distinct from an acknowledgement failure and never repeats it', async () => {
  const r = rig();
  r.role('Member');
  await r.ready();
  r.intercept(async (path, init) =>
    path === '/timeentry'
      ? init.method === 'GET'
        ? response(envelope([]))
        : response(current)
      : undefined,
  );
  const ack = jest
    .spyOn(DeviceDraftStore.prototype, 'acknowledge')
    .mockRejectedValueOnce(new Error('Confirmação local indisponível.'));
  try {
    mount(r, 'clock');
    fireEvent.press(await readyClock());
    await screen.findByText('Ponto registrado no servidor. A conferência local não foi concluída.');
    expect(screen.queryByText('Não foi possível registrar o ponto.')).toBeNull();
    fireEvent.press(screen.getByText('Reler registros'));
    await screen.findByText('Registro relido de 27/10/2026');
    expect(r.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  } finally {
    ack.mockRestore();
  }
});

it('reconciles a failed reread after a successful snapshot without calling the write a failure', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  let written = false;
  r.intercept(async (path, init) => {
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry' && init.method === 'PUT') {
      written = true;
      return response(current);
    }
    if (path === '/timeentry/' + id)
      return written
        ? response({ errorMessages: ['Releitura indisponível.'] }, 503)
        : response(current);
    return undefined;
  });
  mount(r, 'time-detail');
  await screen.findByTestId('time-resource-ready');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-save-day'));
  await screen.findByText('Registro salvo no servidor. A conferência local não foi concluída.');
  expect(screen.getByText('Releitura indisponível.')).toBeTruthy();
  expect(screen.queryByText('Não foi possível salvar.')).toBeNull();
  expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(true);
  written = false;
  fireEvent.press(screen.getByText('Reler registro para reconciliar'));
  await screen.findByText('Registro atual para revisão');
  expect(r.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
});

it('reconciling twice shows the record read last, never an older one that ends after it', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const newer: ResponseTimeEntryJson = {
    ...current,
    totalHours: 3.5,
    segments: [{ ...current.segments[0]!, clockOut: '2026-10-27T11:30:00' }],
  };
  let written = false;
  let failing = true;
  let rereads = 0;
  const older = deferred<void>();
  r.intercept(async (path, init) => {
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry' && init.method === 'PUT') {
      written = true;
      return response(current);
    }
    if (path === '/timeentry/' + id) {
      if (!written) return response(current);
      if (failing) return response({ errorMessages: ['Releitura indisponível.'] }, 503);
      // The first reread answers late, with the record as it was before; the next one, the latest.
      rereads += 1;
      if (rereads === 1) return older.promise.then(() => response(current));
      return response(newer);
    }
    return undefined;
  });
  mount(r, 'time-detail');
  await screen.findByTestId('time-resource-ready');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-save-day'));
  await screen.findByText('Registro salvo no servidor. A conferência local não foi concluída.');
  failing = false;
  fireEvent.press(screen.getByText('Reler registro para reconciliar'));
  await waitFor(() => expect(rereads).toBe(1));
  fireEvent.press(screen.getByText('Reler registro para reconciliar'));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await act(async () => older.resolve());
  await waitFor(() => expect(rereads).toBe(2));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await screen.findByText('Registro atual para revisão');
  expect(screen.getByText(/→ 27\/10\/2026 11:30/)).toBeTruthy();
  expect(screen.queryByText(/→ 27\/10\/2026 09:00/)).toBeNull();
});
it('a reconcile that succeeds after an earlier one failed shows no error of that earlier one', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const newer: ResponseTimeEntryJson = {
    ...current,
    totalHours: 3.5,
    segments: [{ ...current.segments[0]!, clockOut: '2026-10-27T11:30:00' }],
  };
  let written = false;
  let failing = true;
  let rereads = 0;
  const first = deferred<void>();
  r.intercept(async (path, init) => {
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry' && init.method === 'PUT') {
      written = true;
      return response(current);
    }
    if (path === '/timeentry/' + id) {
      if (!written) return response(current);
      if (failing) return response({ errorMessages: ['Releitura indisponível.'] }, 503);
      // The first reconcile's read fails once released; the next one reads the latest record.
      rereads += 1;
      if (rereads === 1)
        return first.promise.then(() => response({ errorMessages: ['Releitura recusada.'] }, 503));
      return response(newer);
    }
    return undefined;
  });
  mount(r, 'time-detail');
  await screen.findByTestId('time-resource-ready');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  fireEvent.press(screen.getByTestId('time-save-day'));
  await screen.findByText('Registro salvo no servidor. A conferência local não foi concluída.');
  failing = false;
  fireEvent.press(screen.getByText('Reler registro para reconciliar'));
  await waitFor(() => expect(rereads).toBe(1));
  fireEvent.press(screen.getByText('Reler registro para reconciliar'));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await act(async () => first.resolve());
  await waitFor(() => expect(rereads).toBe(2));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await screen.findByText(/→ 27\/10\/2026 11:30/);
  expect(screen.queryByText('Confira os dados antes de continuar.')).toBeNull();
  expect(screen.queryByText('Releitura recusada.')).toBeNull();
});
it('a reconcile that succeeds takes back the failure of the opening read to read the day on the device', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path) => {
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry/' + id) return response(current);
    return undefined;
  });
  // The opening read's read of the day on the device (read 1) fails once released.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const opening = deferred<void>();
  let reads = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    const found = await reading(key, ...rest);
    if (key.startsWith('loto.draft.v1:') && key.includes(':time/') && ++reads === 1) {
      await opening.promise;
      throw new Error('O dispositivo não respondeu.');
    }
    return found;
  });
  try {
    mount(r, 'time-detail');
    await waitFor(() => expect(reads).toBe(1));
    await screen.findByTestId('time-resource-ready');
    // A reconcile is asked while that read is held (a segment's edit is cancelled); then the read
    // fails.
    fireEvent.press(await screen.findByText('Editar segmento 1'));
    fireEvent.press(await screen.findByText('Cancelar edição do segmento'));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await act(async () => opening.resolve());
    await waitFor(() => expect(reads).toBe(2));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    read.mockImplementation(reading);
  }
  await screen.findByText('Registro atual para revisão');
  expect(screen.queryByText('Confira os dados antes de continuar.')).toBeNull();
  expect(screen.queryByText('O dispositivo não respondeu.')).toBeNull();
});
it('a reconcile that succeeds takes back the failure of the opening read to read the record', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  let records = 0;
  const opening = deferred<void>();
  r.intercept(async (path) => {
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry/' + id) {
      // The opening read reads the record before the day on the device (read 2): that fails once
      // released.
      if (++records === 2) {
        await opening.promise;
        return response({ errorMessages: ['Registro indisponível.'] }, 503);
      }
      return response(current);
    }
    return undefined;
  });
  mount(r, 'time-detail');
  await screen.findByTestId('time-resource-ready');
  await waitFor(() => expect(records).toBe(2));
  // A reconcile is asked while that read is held (a segment's edit is cancelled).
  fireEvent.press(await screen.findByText('Editar segmento 1'));
  fireEvent.press(await screen.findByText('Cancelar edição do segmento'));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  await act(async () => opening.resolve());
  await waitFor(() => expect(records).toBe(3));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  // The reconcile read the record after it: that failure goes, as when the person rereads it.
  await screen.findByText('Registro atual para revisão');
  expect(screen.queryByText('Confira os dados antes de continuar.')).toBeNull();
  expect(screen.queryByText('Registro indisponível.')).toBeNull();
});
it('a reconcile that succeeds leaves the failure of another action that ended after it was asked', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path) => {
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry/' + id) return response(current);
    return undefined;
  });
  mount(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  // What the person types is being kept on the device: that write is held, and fails once released.
  const write = nativeDeviceStore.setItem as jest.Mock;
  const original = write.getMockImplementation()!;
  const gate = deferred<void>();
  let held = false;
  write.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (!key.startsWith('loto.draft.')) return original(key, ...rest);
    held = true;
    await gate.promise;
    throw new Error('O dispositivo não guardou o texto.');
  });
  try {
    fireEvent.changeText(field, '27/10/2026 10:00');
    await waitFor(() => expect(held).toBe(true));
    // A reconcile is asked meanwhile (a segment's edit is cancelled); then that write fails.
    fireEvent.press(await screen.findByText('Editar segmento 1'));
    fireEvent.press(await screen.findByText('Cancelar edição do segmento'));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await act(async () => gate.resolve());
    await screen.findByText('Registro atual para revisão');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  } finally {
    write.mockImplementation(original);
  }
  // That failure is not one of the reads the reconcile came after: it stays.
  expect(screen.getByText('Confira os dados antes de continuar.')).toBeTruthy();
  expect(screen.getByText('O dispositivo não guardou o texto.')).toBeTruthy();
});
it.each(['gone', 'unreadable'] as const)(
  'a kept day offered for restoration that is %s when the day is read again to reconcile is offered no more',
  async (now) => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : undefined,
    );
    const pause = (ms: number) =>
      act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const app = mountLeaving(r, 'time-detail');
    const field = await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.changeText(field, '27/10/2026 10:00');
    let key: string | undefined;
    for (let tries = 0; tries < 30 && !key; tries++) {
      key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
      if (!key) await pause(100);
    }
    await app.leave();
    await app.back();
    // The day kept by the earlier visit is offered.
    await screen.findByText('Restaurar para revisão');
    await waitFor(() =>
      expect(
        screen.getByTestId('time-edit-segment-1').props.accessibilityState?.disabled,
      ).toBeFalsy(),
    );
    // Then that copy goes from the device, or the device can no longer read it.
    const read = nativeDeviceStore.getItem as jest.Mock;
    const reading = read.getMockImplementation()!;
    if (now === 'gone') await nativeDeviceStore.removeItem(key!);
    else
      read.mockImplementation(async (asked: string, ...rest: unknown[]) => {
        const raw = await reading(asked, ...rest);
        return asked === key && raw !== null ? '{not json' : raw;
      });
    try {
      // A segment edit given up reads the day again to reconcile.
      fireEvent.press(screen.getByTestId('time-edit-segment-1'));
      await act(async () =>
        fireEvent.press(await screen.findByText('Cancelar edição do segmento')),
      );
      if (now === 'unreadable') await screen.findByTestId('time-unreadable');
      await pause(300);
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    } finally {
      read.mockImplementation(reading);
    }
  },
);
describe('reconciling refreshes what is offered for every outcome of its read of the device', () => {
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  /** The day's screen, with a change typed and kept there; returns the key it is kept under. */
  async function typed(r: ReturnType<typeof rig>) {
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : undefined,
    );
    const app = mountLeaving(r, 'time-detail');
    const field = await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.changeText(field, '27/10/2026 10:00');
    let key: string | undefined;
    for (let tries = 0; tries < 30 && !key; tries++) {
      key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
      if (!key) await pause(100);
    }
    await pause(100);
    return { app, key: key! };
  }
  const reconcile = async () => {
    await waitFor(() =>
      expect(
        screen.getByTestId('time-edit-segment-1').props.accessibilityState?.disabled,
      ).toBeFalsy(),
    );
    fireEvent.press(screen.getByTestId('time-edit-segment-1'));
    await act(async () => fireEvent.press(await screen.findByText('Cancelar edição do segmento')));
  };
  it('the text this visit kept is not offered back to it', async () => {
    const r = rig();
    await r.ready();
    await typed(r);
    await reconcile();
    await pause(300);
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  });
  it('a kept day that could not be read is offered again once it reads again, and that it could not be read is said no more', async () => {
    const r = rig();
    await r.ready();
    const { app, key } = await typed(r);
    await app.leave();
    await app.back();
    await screen.findByText('Restaurar para revisão');
    const read = nativeDeviceStore.getItem as jest.Mock;
    const reading = read.getMockImplementation()!;
    read.mockImplementation(async (asked: string, ...rest: unknown[]) => {
      const raw = await reading(asked, ...rest);
      return asked === key && raw !== null ? '{not json' : raw;
    });
    try {
      await reconcile();
      await screen.findByTestId('time-unreadable');
    } finally {
      read.mockImplementation(reading);
    }
    // It reads again; the record read is reviewed, and the day is read again to reconcile.
    fireEvent.press(await screen.findByText('Revisei o texto; preparar alteração'));
    await reconcile();
    await screen.findByText('Restaurar para revisão');
    expect(screen.queryByTestId('time-unreadable')).toBeNull();
  });
  it('a change typed while the text of another visit was in its place is kept once that text is found gone', async () => {
    const r = rig();
    await r.ready();
    const { app, key } = await typed(r);
    await app.leave();
    await app.back();
    await screen.findByText('Restaurar para revisão');
    // A change typed now waits on the screen: another visit's text is in its place.
    fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 10:30');
    await screen.findByTestId('time-taken');
    // That text goes from the device.
    await nativeDeviceStore.removeItem(key);
    await reconcile();
    // What waited is kept, and its notice goes.
    await waitFor(() => expect(screen.queryByTestId('time-taken')).toBeNull());
    await waitFor(async () =>
      expect(
        JSON.parse((await nativeDeviceStore.getItem(key))!).value.input.segments[0],
      ).toMatchObject({
        clockOut: '2026-10-27T10:30:00',
      }),
    );
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  });
});
describe('a day saved and left on the way, with any one step of the device stopped', () => {
  /** Device steps after the answer (measured): any kind (held), reads that find a copy (unreadable). */
  const STEPS = {
    refused: { hold: 5, slow: 5, corrupt: 4 },
    registered: { hold: 7, slow: 7, corrupt: 2 },
  } as const;
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  /** The clock-outs of the texts on the device, and whether each is marked as sent. */
  const kept = async () =>
    Promise.all(
      (await nativeDeviceStore.getAllKeys())
        .filter((key) => key.startsWith('loto.draft.'))
        .map(async (key) => {
          const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
          return {
            out: value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
            sent: Boolean(value.sent),
          };
        }),
    );
  const keptAs = async (expected: { out: (string | null)[]; sent: boolean }[]) => {
    for (let tries = 0; tries < 30; tries++) {
      if (JSON.stringify(await kept()) === JSON.stringify(expected)) return;
      await pause(100);
    }
    expect(await kept()).toEqual(expected);
  };
  const cases = (['refused', 'registered'] as const).flatMap((outcome) =>
    (['hold', 'slow', 'corrupt'] as Stop[]).flatMap((how) =>
      upTo(STEPS[outcome][how]).map((nth) => [outcome, how, nth] as const),
    ),
  );
  it.each(cases)(
    '%s, %s step %d: no text the person did not give up is lost, and the device keeps the latest one',
    async (outcome, how, nth) => {
      const r = rig();
      await r.ready();
      mockPath = '/gestao/ponto/' + id;
      mockParams = { id };
      const answer = deferred<Response>();
      r.intercept(async (path, init) =>
        path === '/timeentry/' + id
          ? response(current)
          : path === '/setting'
            ? response({ lockDate: '2026-09-30' })
            : path === '/timeentry' && init.method === 'PUT'
              ? answer.promise
              : undefined,
      );
      const app = mountLeaving(r, 'time-detail');
      const field = await screen.findByTestId('segment-out');
      await waitFor(() =>
        expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
      );
      fireEvent.changeText(field, '27/10/2026 10:00');
      fireEvent.press(screen.getByTestId('time-save-day'));
      await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      await app.leave();
      await app.back();
      await screen.findByTestId('time-retained-sent');
      fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
      await screen.findByTestId('time-taken');
      const device = deviceSteps();
      try {
        device.stop(nth, how);
        await act(async () =>
          answer.resolve(
            outcome === 'refused'
              ? response({ errorMessages: ['Horário inválido.'] }, 400)
              : response(current),
          ),
        );
        await pause(150);
        fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 12:00');
        await pause(150);
        device.go();
        await pause(300);
      } finally {
        device.done();
      }
      // The stopped step came while the device was stopped: the case applied its fault.
      expect(device.applied).toBe(true);
      // What could not be read or validated is read again by the person.
      await pause(150);
      if (screen.queryByTestId('time-unreadable-reread')) {
        await act(async () => fireEvent.press(screen.getByTestId('time-unreadable-reread')));
        await pause(300);
      }
      expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 12:00');
      const left = await kept();
      const latest = [{ out: ['2026-10-27T12:00:00'], sent: false }];
      if (outcome === 'refused' || JSON.stringify(left) !== JSON.stringify(latest)) {
        // The earlier text is still there: refused, it is not lost; registered, it is never offered as
        // unsent.
        expect(left.map((text) => text.out)).toEqual([['2026-10-27T10:00:00']]);
        if (outcome === 'registered') expect(left[0]!.sent).toBe(true);
        // What was typed waits on the screen, and says so, until that text is given up ...
        expect(screen.getByTestId('time-taken')).toBeTruthy();
        await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
      }
      // ... and then the device keeps the latest text typed, never an older one.
      await keptAs(latest);
      expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    },
  );
});

describe('a day typed beside another text of it, sent and refused', () => {
  it.each(['offered', 'unreadable'] as const)(
    'that text %s and then given up: what was typed is kept, and no notice of that text is left',
    async (state) => {
      const r = rig();
      await r.ready();
      mockPath = '/gestao/ponto/' + id;
      mockParams = { id };
      const answer = deferred<Response>();
      r.intercept(async (path, init) =>
        path === '/timeentry/' + id
          ? response(current)
          : path === '/setting'
            ? response({ lockDate: '2026-09-30' })
            : path === '/timeentry' && init.method === 'PUT'
              ? answer.promise
              : undefined,
      );
      const keys = async () =>
        (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
      /** The clock-outs of the texts on the device, and whether each is marked as sent. */
      const kept = async () =>
        Promise.all(
          (await keys()).map(async (key) => {
            const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
            return {
              out: JSON.stringify(
                value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
              ),
              sent: Boolean(value.sent),
            };
          }),
        );
      const app = mountLeaving(r, 'time-detail');
      const field = await screen.findByTestId('segment-out');
      await waitFor(() =>
        expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
      );
      // Another visit's text of this day, left on the device.
      fireEvent.changeText(field, '27/10/2026 10:00');
      await waitFor(async () => expect(await keys()).toHaveLength(1));
      await app.leave();
      if (state === 'unreadable') await nativeDeviceStore.setItem((await keys())[0]!, '{not json');
      await app.back();
      if (state === 'offered') await screen.findByText('Há texto guardado neste dispositivo.');
      else await screen.findByTestId('time-unreadable');
      // Typed beside it, and sent: it waits on the screen, and that text stays.
      fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
      if (state === 'offered') await screen.findByTestId('time-taken');
      await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
      fireEvent.press(screen.getByTestId('time-save-day'));
      await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      await act(async () =>
        answer.resolve(response({ errorMessages: ['Horário inválido.'] }, 400)),
      );
      await screen.findByText('Horário inválido.');
      expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 11:00');
      // That text is given up ...
      if (state === 'offered')
        await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
      else await act(async () => fireEvent.press(screen.getByTestId('time-unreadable-discard')));
      // ... and what was typed is kept in its place, unsent; nothing says another text is there.
      await waitFor(async () => {
        const left = await kept();
        expect(left).toHaveLength(1);
        expect(left[0]!.out).toContain('11:00');
        expect(left[0]!.sent).toBe(false);
      });
      await waitFor(() => expect(screen.queryByTestId('time-taken')).toBeNull());
      expect(screen.queryByTestId('time-unreadable')).toBeNull();
      expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
      expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    },
  );
});

it('a segment saved while another text of the day is in its place: the rest of what was typed stays on the screen, and is kept once that text is given up', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  let day = current;
  r.intercept(async (path, init) => {
    if (path === '/timeentry/' + id) return response(day);
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry/segment/' + segmentId && init.method === 'PUT') {
      day = {
        ...current,
        segments: [{ ...current.segments[0]!, clockOut: '2026-10-27T09:30:00' }],
      };
      return response(day);
    }
    return undefined;
  });
  const keys = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
  const kept = async () =>
    Promise.all(
      (await keys()).map(async (key) => {
        const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
        return {
          status: value.input.status as string,
          out: JSON.stringify(
            value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
          ),
          sent: Boolean(value.sent),
        };
      }),
    );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  // Another visit's text of this day, left on the device.
  fireEvent.changeText(field, '27/10/2026 10:00');
  await waitFor(async () => expect(await keys()).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByText('Há texto guardado neste dispositivo.');
  await waitFor(() =>
    expect(
      screen.getByTestId('time-edit-segment-1').props.accessibilityState?.disabled,
    ).toBeFalsy(),
  );
  // Typed beside it: another status, and the segment's clock-out, which is saved on its own.
  fireEvent.press(screen.getByTestId('time-status'));
  fireEvent.press(await screen.findByTestId('time-status-option-DayOff'));
  await screen.findByTestId('time-taken');
  fireEvent.press(screen.getByTestId('time-edit-segment-1'));
  fireEvent.changeText(await screen.findByTestId('segment-edit-out'), '27/10/2026 09:30');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
  fireEvent.press(screen.getByTestId('time-save-segment'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await waitFor(() => expect(screen.queryByTestId('time-save-segment')).toBeNull());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  // The segment registered; the status did not, and stays on the screen.
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 09:30');
  expect(screen.getByTestId('time-status').props.accessibilityLabel).toContain('Folga');
  expect(await kept()).toEqual([
    { status: 'Present', out: expect.stringContaining('10:00'), sent: false },
  ]);
  // That text is given up: what is on the screen is kept in its place.
  await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
  await waitFor(async () => {
    const left = await kept();
    expect(left).toHaveLength(1);
    expect(left[0]!.status).toBe('DayOff');
    expect(left[0]!.out).toContain('09:30');
    expect(left[0]!.sent).toBe(false);
  });
  await waitFor(() => expect(screen.queryByTestId('time-taken')).toBeNull());
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});

it('a kept text given up while an earlier job of the day waits, with another branch chosen meanwhile, writes nothing of the day there', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : undefined,
  );
  const keys = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  // Another visit's text of this day, left on the device.
  fireEvent.changeText(field, '27/10/2026 10:00');
  await waitFor(async () => expect(await keys()).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByText('Há texto guardado neste dispositivo.');
  await waitFor(() =>
    expect(
      screen.getByTestId('time-edit-segment-1').props.accessibilityState?.disabled,
    ).toBeFalsy(),
  );
  // Typed beside it: it waits on the screen.
  fireEvent.press(screen.getByTestId('time-status'));
  fireEvent.press(await screen.findByTestId('time-status-option-DayOff'));
  await screen.findByTestId('time-taken');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
  // The device's read for what is typed next waits for the test, and the day's next jobs behind it.
  const read = nativeDeviceStore.getItem as jest.Mock;
  const reading = read.getMockImplementation()!;
  const gate = deferred<void>();
  let held = 0;
  read.mockImplementation(async (key: string, ...rest: unknown[]) => {
    if (key.startsWith('loto.draft.') && ++held === 1) await gate.promise;
    return reading(key, ...rest);
  });
  try {
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:30');
    await waitFor(() => expect(held).toBe(1));
    // The other visit's text is given up while that read waits; another branch is chosen before
    // the discard runs.
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await act(async () => {
      await r.engine.selectBranch(otherBranch);
    });
    await act(async () => gate.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
  } finally {
    read.mockImplementation(reading);
  }
  expect((await keys()).filter((key) => key.includes(otherBranch))).toEqual([]);
});

it('a day saved beside another text of it: once that text is given up, nothing says it is there', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id || (path === '/timeentry' && init.method === 'PUT')
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : undefined,
  );
  const keys = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  // Another visit's text of this day, left on the device.
  fireEvent.changeText(field, '27/10/2026 10:00');
  await waitFor(async () => expect(await keys()).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByText('Há texto guardado neste dispositivo.');
  // Typed beside it, and saved: it waits on the screen, and registers.
  fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
  await screen.findByTestId('time-taken');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  expect(screen.getByTestId('time-taken')).toBeTruthy();
  // That text is given up: nothing waits any more, and nothing says another text is there.
  await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
  await waitFor(() => expect(screen.queryByTestId('time-taken')).toBeNull());
  expect(await keys()).toHaveLength(0);
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});

it('a day sent beside another text of it, whose outcome is unknown, is kept as sent once that text is given up', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  r.intercept(async (path, init) => {
    if (path === '/timeentry/' + id) return response(current);
    if (path === '/setting') return response({ lockDate: '2026-09-30' });
    if (path === '/timeentry' && init.method === 'PUT')
      throw new TypeError('response lost after commit');
    return undefined;
  });
  const keys = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
  const kept = async () =>
    Promise.all(
      (await keys()).map(async (key) => {
        const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
        return {
          out: JSON.stringify(
            value.input.segments.map((s: { clockOut: string | null }) => s.clockOut),
          ),
          sent: Boolean(value.sent),
        };
      }),
    );
  const app = mountLeaving(r, 'time-detail');
  const field = await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  // Another visit's text of this day, left on the device.
  fireEvent.changeText(field, '27/10/2026 10:00');
  await waitFor(async () => expect(await keys()).toHaveLength(1));
  await app.leave();
  await app.back();
  await screen.findByText('Há texto guardado neste dispositivo.');
  // Typed beside it and sent; whether it registered is not known.
  fireEvent.changeText(await screen.findByTestId('segment-out'), '27/10/2026 11:00');
  await screen.findByTestId('time-taken');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  // That text is given up: what was sent is kept in its place, as a text that was sent.
  await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
  await waitFor(async () => {
    const left = await kept();
    expect(left).toHaveLength(1);
    expect(left[0]!.out).toContain('11:00');
    expect(left[0]!.sent).toBe(true);
  });
  expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
});

describe('leaving a day while its newest text is not on the device', () => {
  const LEAVE_WAITING = 'Guardando o texto digitado…';
  const LEAVE_UNKEPT = 'Sair sem o texto digitado?';
  /** The screen went: replaced, back to an origin, or under another one. */
  const left = () =>
    mockRouter.replace.mock.calls.length +
    mockRouter.dismissTo.mock.calls.length +
    mockRouter.push.mock.calls.length;
  const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const kept = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
  async function open() {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : undefined,
    );
    renderThemed(
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <ReturnAction />
            <TimeSurface destination="time-detail" />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>,
    );
    await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Retornar ao contexto' }).props.accessibilityState
          .disabled,
      ).toBe(false),
    );
    return r;
  }
  /** The device's draft writes wait for the test, then do what it says. */
  const holdWrites = () => {
    const mock = nativeDeviceStore.setItem as jest.Mock;
    const original = mock.getMockImplementation()!;
    const device = deferred<'write' | 'fail'>();
    mock.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.') && (await device.promise) === 'fail')
        throw new Error('disk full');
      return original(key, ...rest);
    });
    return {
      decide: (outcome: 'write' | 'fail') => act(async () => device.resolve(outcome)),
      restore: () => mock.mockImplementation(original),
    };
  };
  const leave = () => fireEvent.press(screen.getByText('Retornar ao contexto'));

  it('cannot be written: asks; staying keeps the day as typed, giving it up leaves nothing kept', async () => {
    const r = await open();
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:00');
    await pause(100);
    expect(await kept()).toHaveLength(1);
    const writes = holdWrites();
    try {
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
      await pause(50);
      leave();
      await screen.findByText(LEAVE_WAITING);
      expect(left()).toBe(0);
      await writes.decide('fail');
      await screen.findByText(LEAVE_UNKEPT);
      fireEvent.press(screen.getByTestId('leave-stay'));
      await waitFor(() => expect(screen.queryByTestId('leave-dialog')).toBeNull());
      await pause(100);
      expect(left()).toBe(0);
      expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 11:00');
      leave();
      await screen.findByText(LEAVE_UNKEPT);
      fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() => expect(left()).toBe(1));
      await pause(100);
      // Given up: not even the text this visit kept before stays on the device.
      expect(await kept()).toHaveLength(0);
      expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    } finally {
      writes.restore();
    }
  });

  it('given up, then opened again while what it kept is still being removed, offers nothing of it', async () => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : undefined,
    );
    // Each visit is the day screen mounted again in the same session.
    const visit = (n: number) => (
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <ReturnAction />
            <TimeSurface key={n} destination="time-detail" />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>
    );
    const view = renderThemed(visit(1));
    await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Retornar ao contexto' }).props.accessibilityState
          .disabled,
      ).toBe(false),
    );
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:00');
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    const writes = holdWrites();
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const removing = removal.getMockImplementation()!;
    const gate = deferred<void>();
    let removals = 0;
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) {
        removals += 1;
        await gate.promise;
      }
      return removing(key, ...rest);
    });
    try {
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
      await pause(50);
      leave();
      await screen.findByText(LEAVE_WAITING);
      await writes.decide('fail');
      await screen.findByText(LEAVE_UNKEPT);
      fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() => expect(left()).toBe(1));
      await waitFor(() => expect(removals).toBeGreaterThan(0));
      // Opened again while the copy given up is still being removed.
      view.rerenderThemed(visit(2));
      await screen.findByTestId('segment-out');
      await pause(100);
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      await act(async () => gate.resolve());
    } finally {
      writes.restore();
      removal.mockImplementation(removing);
    }
    await waitFor(async () => expect(await kept()).toHaveLength(0));
    await pause(100);
    // Nothing of what was given up is offered, or goes back into the day.
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    expect(screen.getByTestId('segment-out').props.value).not.toBe('27/10/2026 10:00');
  });

  it('a kept day discarded, then opened again while it is still being removed, offers nothing of it', async () => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : undefined,
    );
    const visit = (n: number) => (
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <TimeSurface key={n} destination="time-detail" />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>
    );
    const view = renderThemed(visit(1));
    await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:00');
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    // Opened again: the text the first visit kept is offered.
    view.rerenderThemed(visit(2));
    await screen.findByText('Restaurar para revisão');
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const removing = removal.getMockImplementation()!;
    const gate = deferred<void>();
    let removals = 0;
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) {
        removals += 1;
        await gate.promise;
      }
      return removing(key, ...rest);
    });
    try {
      fireEvent.press(screen.getByText('Descartar texto guardado'));
      await waitFor(() => expect(removals).toBeGreaterThan(0));
      // Opened again while the copy discarded is still being removed.
      view.rerenderThemed(visit(3));
      await screen.findByTestId('segment-out');
      await pause(100);
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      await act(async () => gate.resolve());
    } finally {
      removal.mockImplementation(removing);
    }
    await waitFor(async () => expect(await kept()).toHaveLength(0));
    await pause(100);
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  });

  /** A day screen whose save is answered by `put`, mounted again as `visit(n)` in one session. */
  async function saving(put: () => Promise<Response>) {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path, init) =>
      path === '/timeentry/' + id && init.method === 'GET'
        ? response(current)
        : path.startsWith('/timeentry') && init.method === 'PUT'
          ? put()
          : path === '/setting'
            ? response({ lockDate: '2026-09-30' })
            : undefined,
    );
    const visit = (n: number) => (
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <ReturnAction />
            <TimeSurface key={n} destination="time-detail" />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>
    );
    const view = renderThemed(visit(1));
    await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:00');
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    return { r, again: () => view.rerenderThemed(visit(2)) };
  }

  it('a day registered, opened again while its sent text is still being removed, never shows it as sent', async () => {
    const { r, again } = await saving(async () => response(current));
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const removing = removal.getMockImplementation()!;
    const gate = deferred<void>();
    let removals = 0;
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) {
        removals += 1;
        await gate.promise;
      }
      return removing(key, ...rest);
    });
    try {
      fireEvent.press(screen.getByTestId('time-save-day'));
      await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      await waitFor(() => expect(removals).toBe(1));
      // Opened again while the registered text is still being removed.
      again();
      await screen.findByTestId('segment-out');
      await pause(100);
      expect(screen.queryByTestId('time-retained-sent')).toBeNull();
      await act(async () => gate.resolve());
    } finally {
      removal.mockImplementation(removing);
    }
    await waitFor(async () => expect(await kept()).toHaveLength(0));
    await pause(100);
    expect(screen.queryByTestId('time-retained-sent')).toBeNull();
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('a day refused, opened again while its text is still being unmarked, never shows it as sent', async () => {
    const { r, again } = await saving(async () =>
      response({ errorMessages: ['O registro foi alterado.'] }, 409),
    );
    // The device's next write of the day's text, once the save was answered, waits for the test.
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const gate = deferred<void>();
    let unmarks = 0;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.') && r.calls.some((c) => c.method === 'PUT')) {
        unmarks += 1;
        await gate.promise;
      }
      return writing(key, ...rest);
    });
    try {
      fireEvent.press(screen.getByTestId('time-save-day'));
      await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      await waitFor(() => expect(unmarks).toBe(1));
      // Opened again while the refused text is still being unmarked.
      again();
      await screen.findByTestId('segment-out');
      await pause(100);
      expect(screen.queryByTestId('time-retained-sent')).toBeNull();
      await act(async () => gate.resolve());
    } finally {
      write.mockImplementation(writing);
    }
    // It is offered as the unsent text it is.
    expect(await screen.findByText('Restaurar para revisão')).toBeTruthy();
    expect(screen.queryByTestId('time-retained-sent')).toBeNull();
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('a day registered in part, opened again while the rest of its text is still being unmarked, never shows it as sent', async () => {
    const registered = {
      ...current,
      segments: [{ ...current.segments[0]!, clockOut: '2026-10-27T09:30:00' }],
    };
    const { r, again } = await saving(async () => response(registered));
    // The segment's clock-out is saved on its own; the status typed beside it is not.
    fireEvent.press(screen.getByTestId('time-status'));
    fireEvent.press(await screen.findByTestId('time-status-option-DayOff'));
    await waitFor(() =>
      expect(
        screen.getByTestId('time-edit-segment-1').props.accessibilityState?.disabled,
      ).toBeFalsy(),
    );
    fireEvent.press(screen.getByTestId('time-edit-segment-1'));
    fireEvent.changeText(await screen.findByTestId('segment-edit-out'), '27/10/2026 09:30');
    await pause(150);
    // The device's next write of the day's text, once the save was answered, waits for the test.
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const gate = deferred<void>();
    let unmarks = 0;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.') && r.calls.some((c) => c.method === 'PUT')) {
        unmarks += 1;
        await gate.promise;
      }
      return writing(key, ...rest);
    });
    try {
      fireEvent.press(screen.getByTestId('time-save-segment'));
      await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
      await waitFor(() => expect(unmarks).toBe(1));
      // Opened again while what did not register is still being unmarked.
      again();
      await screen.findByTestId('segment-out');
      await pause(100);
      expect(screen.queryByTestId('time-retained-sent')).toBeNull();
      await act(async () => gate.resolve());
    } finally {
      write.mockImplementation(writing);
    }
    // It is offered as the unsent text it is.
    expect(await screen.findByText('Restaurar para revisão')).toBeTruthy();
    expect(screen.queryByTestId('time-retained-sent')).toBeNull();
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  it('a sent day restored, then opened again while it is still being unmarked, is offered as unsent', async () => {
    const r = rig();
    await r.ready();
    mockPath = '/gestao/ponto/' + id;
    mockParams = { id };
    r.intercept(async (path) =>
      path === '/timeentry/' + id
        ? response(current)
        : path === '/setting'
          ? response({ lockDate: '2026-09-30' })
          : undefined,
    );
    const visit = (n: number) => (
      <ToastProvider>
        <SessionProvider engine={r.engine} lifecycle={false}>
          <ShellProvider>
            <TimeSurface key={n} destination="time-detail" />
          </ShellProvider>
        </SessionProvider>
      </ToastProvider>
    );
    const view = renderThemed(visit(1));
    await screen.findByTestId('segment-out');
    await waitFor(() =>
      expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
    );
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:00');
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    // What a send whose outcome is unknown leaves: the copy kept, marked as sent.
    const key = (await kept())[0]!;
    const record = JSON.parse((await nativeDeviceStore.getItem(key))!);
    await nativeDeviceStore.setItem(
      key,
      JSON.stringify({ ...record, value: { ...record.value, sent: 'send-1' } }),
    );
    // Opened again, it is shown as sent; the person checked it was not registered and restores it.
    view.rerenderThemed(visit(2));
    await screen.findByTestId('time-retained-sent');
    fireEvent.press(screen.getByTestId('time-retained-sent-unregistered'));
    const unsealing = DeviceDraftStore.prototype.unseal;
    const gate = deferred<void>();
    let unseals = 0;
    const unseal = jest
      .spyOn(DeviceDraftStore.prototype, 'unseal')
      .mockImplementation(async function (this: DeviceDraftStore, ...args) {
        unseals += 1;
        await gate.promise;
        return unsealing.apply(this, args);
      });
    try {
      fireEvent.press(screen.getByTestId('time-retained-sent-restore'));
      await waitFor(() => expect(unseals).toBe(1));
      // Opened again while the restored text is still being unmarked: nothing of it is shown yet.
      view.rerenderThemed(visit(3));
      await screen.findByTestId('segment-out');
      await pause(100);
      expect(screen.queryByTestId('time-retained-sent')).toBeNull();
      await act(async () => gate.resolve());
    } finally {
      unseal.mockRestore();
    }
    // Unmarked, it is the unsent text it is: offered as such, never as sent.
    await screen.findByText('Há texto guardado neste dispositivo.');
    expect(screen.queryByTestId('time-retained-sent')).toBeNull();
    expect(JSON.parse((await nativeDeviceStore.getItem(key))!).value.sent).toBeUndefined();
  });

  /** The device's reads of this day's text wait until released. */
  const holdReads = () => {
    const read = nativeDeviceStore.getItem as jest.Mock;
    const reading = read.getMockImplementation()!;
    const gate = deferred<void>();
    let held = 0;
    read.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) {
        held += 1;
        await gate.promise;
      }
      return reading(key, ...rest);
    });
    return {
      held: () => held,
      release: async () => {
        read.mockImplementation(reading);
        await act(async () => gate.resolve());
      },
    };
  };
  /** Another visit's 10:00 of this day on the device, and this visit opened beside it. */
  const besideAnother = async () => {
    await open();
    fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:00');
    await waitFor(async () => expect(await kept()).toHaveLength(1));
    screen.unmount();
    const r = await open();
    await screen.findByText('Descartar texto guardado');
    return r;
  };
  /** Nothing of this day waits on the screen: leaving goes without a question. */
  const nothingWaits = async () => {
    const before = left();
    leave();
    await waitFor(() => expect(left()).toBe(before + 1));
    expect(screen.queryByTestId('leave-dialog')).toBeNull();
  };

  it('a change whose write finds that text late, given up when leaving, is not waited on nor kept later', async () => {
    const r = await besideAnother();
    const reads = holdReads();
    try {
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
      await waitFor(() => expect(reads.held()).toBeGreaterThan(0));
      leave();
      await screen.findByText(LEAVE_WAITING);
      fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() => expect(left()).toBe(1));
    } finally {
      await reads.release();
    }
    await pause(300);
    // Found late, beside what the person gave up: nothing waits on the screen.
    expect(screen.queryByTestId('time-taken')).toBeNull();
    // That text is given up later: nothing of what was given up is kept in its place.
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await pause(300);
    expect(await kept()).toHaveLength(0);
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    await nothingWaits();
  });

  it('a day saved beside that text, given up when leaving and refused, is not waited on nor kept later', async () => {
    const r = await besideAnother();
    r.intercept(async (path, init) =>
      path === '/timeentry' && init.method === 'PUT'
        ? response({ title: 'Recusado.', status: 422 }, 422)
        : path === '/timeentry/' + id
          ? response(current)
          : path === '/setting'
            ? response({ lockDate: '2026-09-30' })
            : undefined,
    );
    const reads = holdReads();
    try {
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
      await waitFor(() => expect(reads.held()).toBeGreaterThan(0));
      fireEvent.press(screen.getByTestId('time-save-day'));
      await pause(100);
      leave();
      await screen.findByText(LEAVE_WAITING);
      fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() => expect(left()).toBe(1));
    } finally {
      await reads.release();
    }
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    await pause(300);
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await pause(300);
    expect(await kept()).toHaveLength(0);
    await nothingWaits();
  });

  it('a change given up when leaving that the device then cannot write is not reported', async () => {
    const r = await open();
    const writes = holdWrites();
    try {
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
      await pause(50);
      leave();
      await screen.findByText(LEAVE_WAITING);
      fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() => expect(left()).toBe(1));
      // Its write fails after the person gave it up: nothing is said of it.
      await writes.decide('fail');
      await pause(300);
      expect(screen.queryByText('Confira os dados antes de continuar.')).toBeNull();
      expect(await kept()).toHaveLength(0);
      expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    } finally {
      writes.restore();
    }
    await nothingWaits();
  });

  it('a day whose write failed, given up when leaving, is no longer said to have failed', async () => {
    const r = await open();
    const writes = holdWrites();
    try {
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
      await pause(50);
      await writes.decide('fail');
      await screen.findByText('Confira os dados antes de continuar.');
      leave();
      await screen.findByText(LEAVE_UNKEPT);
      fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() => expect(left()).toBe(1));
      await pause(300);
      // Given up: nothing of it is missing from the device, so nothing says its write failed.
      expect(screen.queryByText('Confira os dados antes de continuar.')).toBeNull();
      expect(await kept()).toHaveLength(0);
      expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    } finally {
      writes.restore();
    }
  });

  it('written meanwhile: the screen goes without a question, the day kept as typed', async () => {
    await open();
    const writes = holdWrites();
    try {
      fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
      await pause(50);
      leave();
      await pause(100);
      expect(left()).toBe(0);
      await writes.decide('write');
      await waitFor(() => expect(left()).toBe(1));
      expect(screen.queryByText(LEAVE_UNKEPT)).toBeNull();
      const [key] = await kept();
      expect(await nativeDeviceStore.getItem(key!)).toContain('11:00');
    } finally {
      writes.restore();
    }
  });
});

it('a kept day is not restored while the save of this visit is on the way or its outcome is unknown', async () => {
  const r = rig();
  await r.ready();
  mockPath = '/gestao/ponto/' + id;
  mockParams = { id };
  const answer = deferred<Response>();
  r.intercept(async (path, init) =>
    path === '/timeentry/' + id
      ? response(current)
      : path === '/setting'
        ? response({ lockDate: '2026-09-30' })
        : path === '/timeentry' && init.method === 'PUT'
          ? answer.promise
          : undefined,
  );
  const app = mountLeaving(r, 'time-detail');
  await screen.findByTestId('segment-out');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  // An earlier visit left a text for this day.
  fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 10:00');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
  await app.leave();
  await app.back();
  const restore = () => screen.getByTestId('time-retained-restore');
  await screen.findByTestId('time-retained-restore');
  await waitFor(() =>
    expect(screen.getByTestId('time-save-day').props.accessibilityState.disabled).toBe(false),
  );
  expect(restore().props.accessibilityState?.disabled).toBeFalsy();
  // This visit sends another one.
  fireEvent.changeText(screen.getByTestId('segment-out'), '27/10/2026 11:00');
  fireEvent.press(screen.getByTestId('time-save-day'));
  await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
  // On the way: the kept text is not offered at all.
  await waitFor(() => expect(screen.queryByTestId('time-retained-restore')).toBeNull());
  await act(async () => answer.resolve(response({ errorMessages: ['Indisponível.'] }, 503)));
  await screen.findAllByText('Reler registro para reconciliar');
  // Its outcome unknown: offered again, but it does not replace what the day shows.
  await screen.findByTestId('time-retained-restore');
  expect(restore().props.accessibilityState?.disabled).toBe(true);
  await act(async () => fireEvent.press(restore()));
  expect(screen.getByTestId('segment-out').props.value).toBe('27/10/2026 11:00');
});
