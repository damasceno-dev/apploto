import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { useEffect as mockEffect } from 'react';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider } from '../../src/shell/provider';
import { ToastProvider } from '../../src/ui';
import { ManagerSurface, type ManagerSurfaceKey } from '../../src/manager/surface';
import { nativeDeviceStore } from '../../src/storage/native';
import { branch, response, rig } from './support';
import { renderThemed } from './ui/support';

let mockPath = '/gestao/turnos/registrar';
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useIsFocused: () => true,
  usePathname: () => mockPath,
  useGlobalSearchParams: () => mockParams,
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({
    replace: jest.fn(),
    push: jest.fn(),
    back: jest.fn(),
    dismissTo: jest.fn(),
    setParams: jest.fn(),
    canGoBack: () => true,
    canDismiss: () => false,
  }),
  useFocusEffect: (cb: () => void | (() => void)) => mockEffect(cb, [cb]),
}));
jest.mock('../../src/probes/entry-tools', () => ({ DevelopmentTools: () => null }));
// The device store's email partition needs a hash jest has no native module for (as people-recovery).
let mockKey = 0;
jest.mock('../../src/storage/native', () => ({
  ...jest.requireActual('../../src/storage/native'),
  secureUuid: () => `50000000-0000-4000-8000-${String(++mockKey).padStart(12, '0')}`,
  emailPartitionKey: async (email: string) => 'hash:' + email,
}));

const sessionId = '50000000-0000-4000-8000-000000000001';
const accountId = '50000000-0000-4000-8000-000000000002';
// 17/02/2018 23:40 (first occurrence, −02:00) → 23:20 (second occurrence, −03:00), stored with seconds.
const storedStart = '2018-02-18T01:40:15.5Z';
const storedEnd = '2018-02-18T02:20:07Z';

function session(version: number, start = storedStart, end = storedEnd) {
  return {
    id: sessionId,
    version,
    date: '2018-02-17T00:00:00',
    status: 'Draft',
    accountId,
    accountName: 'Caixa N05',
    branchId: 'b',
    openedByUserId: 'u',
    openedByUserName: 'Gestor',
    createdAt: '2026-12-26T00:00:00Z',
    items: [],
    custody: {
      custodyState: 'Finished',
      custodianOperatorName: 'Operadora',
      sequence: 1,
      startedAt: start,
      endedAt: end,
      openingAcknowledged: false,
    },
  };
}

beforeEach(async () => {
  mockParams = {};
  jest
    .spyOn(jest.requireActual('react-native').AccessibilityInfo, 'isScreenReaderEnabled')
    .mockResolvedValue(false);
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
});

async function setup(zone: string | null, handle: (path: string, init: RequestInit) => unknown) {
  const r = rig();
  r.role('Manager');
  r.intercept(async (path, init) => {
    if (path === '/branch/current') {
      const date = '2026-10-27';
      return response({
        branch: { ...branch, role: 'Manager' },
        branchLocalDate: date,
        branchLocalDateTime: `${date}T09:00:00`,
        ...(zone ? { timeZone: zone } : {}),
      });
    }
    if (path === '/setting') return response({ lockDate: '2017-12-31T00:00:00' }, 200);
    if (path === '/session' && (init.method ?? 'GET') === 'GET')
      return response({ items: [], totalCount: 0, page: 1, pageSize: 50 });
    const special = handle(path, init);
    return (special as Response | undefined) ?? undefined;
  });
  await r.ready();
  return r;
}
const mount = (r: ReturnType<typeof rig>, destination: ManagerSurfaceKey) =>
  renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <ManagerSurface destination={destination} />
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
const typeTime = (testID: string, value: string) => {
  const field = screen.getByTestId(testID);
  fireEvent.changeText(field, value);
  fireEvent(field, 'blur');
};

describe('Reposicionar turno (v70)', () => {
  it('keeps the stored end instant, sends the version it was filled from and orders on instants', async () => {
    mockPath = `/gestao/turnos/${sessionId}/reposicionar`;
    mockParams = { id: sessionId };
    const sent: { body: unknown; ifMatch: string | null }[] = [];
    const r = await setup('America/Sao_Paulo', (path, init) => {
      if (path === `/session/${sessionId}` && (init.method ?? 'GET') === 'GET')
        return response(session(7), 200, { etag: '"7"' });
      if (path === `/session/${sessionId}/rearrange`) {
        sent.push({
          body: JSON.parse(String(init.body)),
          ifMatch: new Headers(init.headers).get('if-match'),
        });
        return response(
          {
            session: session(8, '2018-02-18T01:30:00Z'),
            movedTransactionIds: [],
            affectedSessions: [],
          },
          200,
        );
      }
      return undefined;
    });
    mount(r, 'past-shift-move');
    await screen.findByTestId('past-shift-move-form');
    expect(screen.getByTestId('past-shift-move-start').props.value).toBe('23:40');
    expect(screen.getByTestId('past-shift-move-end').props.value).toBe('23:20');
    // Only the start changes: 23:30 is converted; the end, left as shown, goes back as stored.
    typeTime('past-shift-move-start', '23:30');
    fireEvent.changeText(screen.getByTestId('past-shift-move-reason'), 'Horário corrigido');
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-move-submit')));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.ifMatch).toBe('"7"');
    expect(sent[0]!.body).toEqual({
      startedAt: '2018-02-18T01:30:00Z',
      endedAt: storedEnd,
      reason: 'Horário corrigido',
    });
    expect(await screen.findByText('Turno registrado no servidor.')).toBeTruthy();
  });

  it('refuses an end whose instant is not after the start, with nothing sent', async () => {
    mockPath = `/gestao/turnos/${sessionId}/reposicionar`;
    mockParams = { id: sessionId };
    const writes: unknown[] = [];
    const r = await setup('America/Sao_Paulo', (path, init) => {
      if (path === `/session/${sessionId}` && (init.method ?? 'GET') === 'GET')
        return response(session(7), 200, { etag: '"7"' });
      if (path.endsWith('/rearrange')) writes.push(init.body);
      return undefined;
    });
    mount(r, 'past-shift-move');
    await screen.findByTestId('past-shift-move-form');
    // 22:50 on 17/02/2018 has one instant (00:50Z), before the stored start (01:40Z).
    typeTime('past-shift-move-end', '22:50');
    fireEvent.changeText(screen.getByTestId('past-shift-move-reason'), 'x');
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-move-submit')));
    expect(await screen.findAllByText(/O fim precisa ser depois do início/)).not.toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('a stale version is shown as changed and leads to reading the shift again', async () => {
    mockPath = `/gestao/turnos/${sessionId}/reposicionar`;
    mockParams = { id: sessionId };
    let reads = 0;
    const r = await setup('America/Sao_Paulo', (path, init) => {
      if (path === `/session/${sessionId}` && (init.method ?? 'GET') === 'GET')
        return response(session(++reads === 1 ? 7 : 9), 200, { etag: reads === 1 ? '"7"' : '"9"' });
      if (path.endsWith('/rearrange'))
        return response(
          { errorMessages: ['O turno foi alterado.'], errorCode: 'SESSION_STALE_WRITE' },
          409,
        );
      return undefined;
    });
    mount(r, 'past-shift-move');
    await screen.findByTestId('past-shift-move-form');
    fireEvent.changeText(screen.getByTestId('past-shift-move-reason'), 'x');
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-move-submit')));
    expect(await screen.findByText('O turno mudou desde a sua leitura.')).toBeTruthy();
    expect(screen.getByText('O turno foi alterado.')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-move-reread')));
    await waitFor(() => expect(reads).toBeGreaterThan(1));
  });
});

describe('Reposicionar turno: only what is on screen is sent', () => {
  const moveRig = async (writes: unknown[]) => {
    mockPath = `/gestao/turnos/${sessionId}/reposicionar`;
    mockParams = { id: sessionId };
    const r = await setup('America/Sao_Paulo', (path, init) => {
      if (path === `/session/${sessionId}` && (init.method ?? 'GET') === 'GET')
        return response(session(7), 200, { etag: '"7"' });
      if (path.endsWith('/rearrange')) {
        writes.push(JSON.parse(String(init.body)));
        return response(
          { session: session(8), movedTransactionIds: [], affectedSessions: [] },
          200,
        );
      }
      return undefined;
    });
    mount(r, 'past-shift-move');
    await screen.findByTestId('past-shift-move-form');
  };
  const submit = async () => {
    fireEvent.changeText(screen.getByTestId('past-shift-move-reason'), 'Motivo');
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-move-submit')));
  };

  it('an invalid start after the stored one sends nothing', async () => {
    const writes: unknown[] = [];
    await moveRig(writes);
    typeTime('past-shift-move-start', '99:99');
    await submit();
    expect(await screen.findAllByText(/Hora inválida/)).not.toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('an invalid date after the stored one sends nothing', async () => {
    const writes: unknown[] = [];
    await moveRig(writes);
    typeTime('past-shift-move-date', '31/02/2018');
    await submit();
    expect(await screen.findAllByText(/Data inválida/)).not.toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('an unfinished or invalid edit typed without leaving the field sends nothing', async () => {
    const writes: unknown[] = [];
    await moveRig(writes);
    fireEvent.changeText(screen.getByTestId('past-shift-move-end'), '2');
    await submit();
    expect(await screen.findAllByText(/Hora inválida/)).not.toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('a valid edit typed without leaving the field is the one sent', async () => {
    const writes: unknown[] = [];
    await moveRig(writes);
    fireEvent.changeText(screen.getByTestId('past-shift-move-start'), '23:30');
    await submit();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      startedAt: '2018-02-18T01:30:00Z',
      endedAt: storedEnd,
      reason: 'Motivo',
    });
  });
});

describe('a calendar choice replaces what was typed', () => {
  const pick = async (field: string, day: string) => {
    await act(async () => fireEvent.press(screen.getByTestId(`${field}-calendar`)));
    await act(async () => fireEvent.press(await screen.findByTestId(`day-${day}`)));
  };
  const moveRig = async (writes: unknown[]) => {
    mockPath = `/gestao/turnos/${sessionId}/reposicionar`;
    mockParams = { id: sessionId };
    const r = await setup('America/Sao_Paulo', (path, init) => {
      if (path === `/session/${sessionId}` && (init.method ?? 'GET') === 'GET')
        return response(session(7), 200, { etag: '"7"' });
      if (path.endsWith('/rearrange')) {
        writes.push(JSON.parse(String(init.body)));
        return response(
          { session: session(8), movedTransactionIds: [], affectedSessions: [] },
          200,
        );
      }
      return undefined;
    });
    mount(r, 'past-shift-move');
    await screen.findByTestId('past-shift-move-form');
  };
  const submitMove = async () => {
    typeTime('past-shift-move-start', '20:00');
    typeTime('past-shift-move-end', '21:00');
    fireEvent.changeText(screen.getByTestId('past-shift-move-reason'), 'Motivo');
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-move-submit')));
  };

  // With a pending text the calendar opens on the shift's month; with none, on today's month.
  const pendingFeb = (field: string) =>
    fireEvent.changeText(screen.getByTestId(field), '16/02/2018');
  const invalid = (field: string) => typeTime(field, '31/02/2018');
  const cleared = (field: string) => typeTime(field, '');
  it.each([
    [
      'a date typed and not committed',
      pendingFeb,
      '2018-02-15',
      '15/02/2018',
      '2018-02-15T22:00:00Z',
      '2018-02-15T23:00:00Z',
    ],
    [
      'an invalid date',
      invalid,
      '2026-10-25',
      '25/10/2026',
      '2026-10-25T23:00:00Z',
      '2026-10-26T00:00:00Z',
    ],
    [
      'a cleared date',
      cleared,
      '2026-10-25',
      '25/10/2026',
      '2026-10-25T23:00:00Z',
      '2026-10-26T00:00:00Z',
    ],
  ] as const)(
    'Reposicionar turno sends the chosen date after %s',
    async (_name, before, day, shown, startedAt, endedAt) => {
      const writes: unknown[] = [];
      await moveRig(writes);
      before('past-shift-move-date');
      await pick('past-shift-move-date', day);
      expect(screen.getByTestId('past-shift-move-date').props.value).toBe(shown);
      await submitMove();
      await waitFor(() => expect(writes).toHaveLength(1));
      // 20:00 → 21:00 branch time: −02:00 in February 2018 (summer time), −03:00 in 2026.
      expect(writes[0]).toEqual({ startedAt, endedAt, reason: 'Motivo' });
    },
  );

  it.each([
    [
      'a date typed and not committed',
      (field: string) => fireEvent.changeText(screen.getByTestId(field), '20/10/2026'),
    ],
    ['an invalid date', (field: string) => typeTime(field, '31/02/2018')],
    ['a cleared date', (field: string) => typeTime(field, '')],
  ])('Registrar turno esquecido sends the chosen date after %s', async (_name, before) => {
    mockPath = '/gestao/turnos/registrar';
    mockParams = { accountId };
    const writes: unknown[] = [];
    const operatorId = '50000000-0000-4000-8000-000000000003';
    const r = await setup('America/Sao_Paulo', (path, init) => {
      if (path === '/account')
        return response({ accounts: [{ id: accountId, name: 'Caixa N05', type: 'Terminal' }] });
      if (path === '/operator')
        return response({ operators: [{ id: operatorId, name: 'Operadora' }] });
      if (path === '/session/declare') {
        writes.push(JSON.parse(String(init.body)));
        return response({ errorMessages: ['Recusado no teste.'] }, 422);
      }
      return undefined;
    });
    mount(r, 'past-shift-new');
    await screen.findByTestId('past-shift-new-form');
    // The form is ready once its cashbox (from the link) and operators are read.
    await screen.findByText('Caixa N05');
    await screen.findByTestId('past-shift-new-date');
    before('past-shift-new-date');
    await pick('past-shift-new-date', '2026-10-25');
    expect(screen.getByTestId('past-shift-new-date').props.value).toBe('25/10/2026');
    typeTime('past-shift-new-start', '09:00');
    typeTime('past-shift-new-end', '10:00');
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-new-custodian')));
    await act(async () =>
      fireEvent.press(await screen.findByTestId(`past-shift-new-custodian-option-${operatorId}`)),
    );
    fireEvent.changeText(screen.getByTestId('past-shift-new-reason'), 'Motivo');
    // The durable declare sends only after its recovery read for this session has finished.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    await act(async () => fireEvent.press(screen.getByTestId('past-shift-new-submit')));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      accountId,
      custodianOperatorId: operatorId,
      startedAt: '2026-10-25T12:00:00Z',
      endedAt: '2026-10-25T13:00:00Z',
      reason: 'Motivo',
    });
  });
});

describe('Registrar turno esquecido (v70)', () => {
  it('without a usable branch zone nothing is converted or sent', async () => {
    mockPath = '/gestao/turnos/registrar';
    const writes: unknown[] = [];
    const r = await setup(null, (path, init) => {
      if (path === '/account') return response({ accounts: [] });
      if (path === '/operator') return response({ operators: [] });
      if (path === '/session/declare') writes.push(init.body);
      return undefined;
    });
    mount(r, 'past-shift-new');
    expect(await screen.findByText('Não foi possível ler o fuso horário da filial.')).toBeTruthy();
    expect(screen.getByTestId('past-shift-new-submit').props.accessibilityState?.disabled).toBe(
      true,
    );
    expect(writes).toHaveLength(0);
  });
});
