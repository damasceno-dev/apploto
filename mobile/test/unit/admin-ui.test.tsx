import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { useEffect, useEffect as mockEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Modal } from 'react-native';
import { LEAVE_WAIT_MS } from '../../src/shell/leave';
import { SessionProvider } from '../../src/session/provider';
import { ShellProvider } from '../../src/shell/provider';
import { MobileScreen } from '../../src/shell/screen';
import { Button, ToastProvider } from '../../src/ui';
import { OwnerChecklist } from '../../src/team/checklist';
import { nativeDeviceStore } from '../../src/storage/native';
import { rig, response, deferred, userId, branchId } from './support';
import { deviceSteps, upTo, type Stop } from './device-steps';
import { renderThemed } from './ui/support';

let mockPath = '/clientes';
let mockParams: Record<string, string> = {};
const mockRouter = {
  replace: jest.fn(),
  push: jest.fn(),
  back: jest.fn(),
  dismissTo: jest.fn(),
  setParams: jest.fn((values: Record<string, string>) => {
    mockParams = { ...mockParams, ...values };
  }),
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
// Some shared-route entries pass through a quiet session re-verification before mounting.
configure({ asyncUtilTimeout: 10000 });

const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const client = (n: number, name: string, cpf: string | null = null) => ({
  id: id(n),
  name,
  phone: '61912345678',
  cpf,
  branchId,
});
const otherUser = '10000000-0000-4000-8000-000000000002';
const thirdUser = '10000000-0000-4000-8000-000000000003';
const members = [
  {
    id: 'm1',
    userId,
    name: 'Pessoa de teste',
    email: 'fixture@example.invalid',
    role: 'Admin',
    active: true,
  },
  {
    id: 'm2',
    userId: otherUser,
    name: 'Bia',
    email: 'bia@example.invalid',
    role: 'Member',
    active: true,
  },
  {
    id: 'm3',
    userId: thirdUser,
    name: 'Caio',
    email: 'caio@example.invalid',
    role: 'Member',
    active: true,
  },
];
const product = (n: number, name: string, displayOrder: number) => ({
  id: id(n),
  name,
  displayOrder,
  branchId,
  createdAt: '2026-10-01T00:00:00Z',
  active: true,
});
const setting = (version: number, dailyTargetHours = 8) => ({
  id: id(90),
  version,
  lockDate: '0001-01-01T00:00:00',
  dailyTargetHours,
  lunchDeductionOver6H: 1,
  lunchDeductionOver4H: 0.25,
  branchId,
  createdAt: '2026-01-01T00:00:00Z',
  active: true,
});
const envelope = (items: unknown[]) => ({
  items,
  page: 1,
  pageSize: 20,
  totalCount: items.length,
  totalPages: items.length ? 1 : 0,
  hasNext: false,
  hasPrevious: false,
});

beforeEach(async () => {
  mockPath = '/clientes';
  mockParams = {};
  jest.clearAllMocks();
  for (const key of await nativeDeviceStore.getAllKeys()) await nativeDeviceStore.removeItem(key);
});
function mount(r: ReturnType<typeof rig>) {
  return renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <MobileScreen />
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
}
type Handler = (
  path: string,
  init: RequestInit,
  url: URL,
) => Promise<Response | undefined> | Response | undefined;
function serve(r: ReturnType<typeof rig>, handler: Handler, role = 'Admin', tab = false) {
  r.intercept(async (path, raw) => {
    const init = { ...raw, method: raw.method ?? 'GET' };
    if (path === '/branch/my-branches')
      return response({ branches: [{ id: branchId, name: 'Filial', role }] });
    if (path === '/operator/self-context')
      return response({
        operatorId: userId,
        availableAccounts: tab
          ? [
              {
                id: 'x',
                operatorId: userId,
                accountId: id(70),
                accountName: 'Fiado',
                accountType: 'Tab',
                isPrimary: false,
              },
            ]
          : [],
        primaryAccount: null,
      });
    const last = r.calls.at(-1)!;
    return handler(path, init, new URL(last.url));
  });
}
/** Polls a synchronous query, letting React flush between attempts (session re-verification). */
async function until<T>(probe: () => T, ms = 4000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return probe();
    } catch (error) {
      if (Date.now() > end) throw error;
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    }
  }
}
/** Mounts and lets the guarded entry finish verification and its first reads inside act. */
/** The app with its session provider mounted, and a screen that can be left and opened again. */
function mountLeaving(r: ReturnType<typeof rig>) {
  let show: (shown: boolean) => void = () => undefined;
  const expose = (set: (shown: boolean) => void) => {
    show = set;
  };
  function Screen() {
    const [shown, setShown] = useState(true);
    useEffect(() => expose(setShown), []);
    return shown ? <MobileScreen /> : null;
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
async function open(r: ReturnType<typeof rig>) {
  const view = mount(r);
  await until(() => {
    if (screen.queryAllByText(/^(Verificando|Abrindo|Carregando)/).length)
      throw new Error('loading');
  });
  return view;
}
const writes = (r: ReturnType<typeof rig>, path: string, method?: string) =>
  r.calls.filter((c) => c.path === path && (method ? c.method === method : c.method !== 'GET'));

describe('role, mode and direct-entry guards', () => {
  it.each(['/gestao/operadores', '/gestao/produtos', '/gestao/feriados', '/gestao/configuracoes'])(
    'Member direct entry to %s is refused before any admin read',
    async (path) => {
      mockPath = path;
      const r = rig();
      r.role('Member');
      await r.ready();
      serve(r, () => undefined, 'Member');
      mount(r);
      expect(await screen.findByText('Seu perfil não tem acesso a este destino.')).toBeTruthy();
      expect(
        r.calls.some((c) =>
          ['/operator', '/product', '/holiday', '/setting', '/branch/users'].includes(c.path),
        ),
      ).toBe(false);
    },
  );
  it.each(['Manager', 'Admin'])(
    '%s opens each management admin surface with real reads',
    async (role) => {
      const r = rig();
      r.role(role);
      await r.ready();
      serve(
        r,
        (path) =>
          path === '/operator'
            ? response({ operators: [] })
            : path === '/branch/users'
              ? response({ branchUsers: members })
              : path === '/product'
                ? response({ items: [] })
                : path === '/holiday'
                  ? response(envelope([]))
                  : path === '/setting'
                    ? response(setting(3), 200, { etag: '"3"' })
                    : undefined,
        role,
      );
      for (const [path, text] of [
        ['/gestao/operadores', 'Nenhum operador ativo.'],
        ['/gestao/produtos', 'Nenhum produto cadastrado.'],
        ['/gestao/feriados', 'Nenhum feriado em 2026.'],
        ['/gestao/configuracoes', 'Nunca bloqueado'],
      ] as const) {
        mockPath = path;
        const view = mount(r);
        expect(await screen.findByText(text)).toBeTruthy();
        view.unmount();
      }
    },
  );
  it('a role revocation re-guards the admin surface without new reads', async () => {
    mockPath = '/gestao/produtos';
    const r = rig();
    await r.ready();
    serve(r, (path) =>
      path === '/product' ? response({ items: [product(1, 'Telesena', 10)] }) : undefined,
    );
    await open(r);
    await screen.findByText('1. Telesena');
    r.role('Member');
    await act(async () => {
      await r.engine.refresh({ selfContext: true });
    });
    const before = r.calls.filter((c) => c.path === '/product').length;
    expect(await screen.findByText('Seu perfil não tem acesso a este destino.')).toBeTruthy();
    expect(r.calls.filter((c) => c.path === '/product').length).toBe(before);
  });
});

describe('Clients', () => {
  it('Member creates a client in Meu turno with CPF digits and no deactivate action', async () => {
    const r = rig();
    r.role('Member');
    await r.ready();
    const created = client(3, 'Nova Cliente', '52998224725');
    serve(
      r,
      (path, init) =>
        path === '/client'
          ? init.method === 'POST'
            ? response(created, 201)
            : response({ clients: [client(1, 'Ana'), client(2, 'Bruno')] })
          : undefined,
      'Member',
    );
    await open(r);
    await screen.findByText('Ana');
    expect(screen.queryByText('Desativar Ana')).toBeNull();
    expect(screen.getByText(/O extrato de fiado exige uma conta fiado/)).toBeTruthy();
    expect(screen.queryByLabelText('Ver extrato de Ana')).toBeNull();
    fireEvent.press(screen.getByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova Cliente');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    fireEvent.changeText(screen.getByTestId('client-cpf'), '52998224725');
    expect(screen.getByTestId('client-cpf').props.value).toBe('529.982.247-25');
    await act(async () => {
      fireEvent.press(screen.getByTestId('client-save'));
      fireEvent.press(screen.getByTestId('client-save'));
    });
    await waitFor(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    expect(writes(r, '/client', 'POST')[0]!.body).toEqual({
      name: 'Nova Cliente',
      phone: '(61) 91234-5678',
      cpf: '52998224725',
      cep: null,
      address: null,
      phoneSecondary: null,
      email: null,
      notes: null,
    });
    expect(await screen.findByText('Cliente Nova Cliente salvo no servidor.')).toBeTruthy();
  });
  it('local search filters the complete list and states the result count', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path) =>
      path === '/client'
        ? response({ clients: [client(1, 'José'), client(2, 'Josefa'), client(3, 'Maria')] })
        : undefined,
    );
    await open(r);
    await screen.findByText('3 clientes');
    fireEvent.changeText(screen.getByTestId('client-search'), 'jose');
    expect(screen.getByTestId('client-count').props.children).toBe('2 clientes encontrados');
    expect(screen.queryByText('Maria')).toBeNull();
    expect(r.calls.filter((c) => c.path === '/client')).toHaveLength(1);
  });
  it('Manager deactivates only after confirmation; Member Tab holder sees the statement link', async () => {
    const r = rig();
    r.role('Manager');
    await r.ready();
    serve(
      r,
      (path, init) =>
        path === '/client'
          ? response({ clients: [client(1, 'Ana')] })
          : path === `/client/${id(1)}` && init.method === 'DELETE'
            ? response(client(1, 'Ana'))
            : undefined,
      'Manager',
    );
    await open(r);
    fireEvent.press(await until(() => screen.getByTestId(`client-deactivate-${id(1)}`)));
    expect(writes(r, `/client/${id(1)}`)).toHaveLength(0);
    await act(async () => fireEvent.press(screen.getByText('Desativar cliente')));
    await waitFor(() => expect(writes(r, `/client/${id(1)}`, 'DELETE')).toHaveLength(1));
  });
  it('a confirmed deactivation keeps its receipt and recovery when the slow reread fails', async () => {
    const r = rig();
    r.role('Manager');
    await r.ready();
    const slow = deferred<Response>();
    let lists = 0;
    serve(
      r,
      (path, init) =>
        path === '/client'
          ? ++lists === 1
            ? response({ clients: [client(1, 'Ana')] })
            : slow.promise
          : path === `/client/${id(1)}` && init.method === 'DELETE'
            ? response(client(1, 'Ana'))
            : undefined,
      'Manager',
    );
    await open(r);
    fireEvent.press(await until(() => screen.getByTestId(`client-deactivate-${id(1)}`)));
    await act(async () => fireEvent.press(screen.getByText('Desativar cliente')));
    await waitFor(() => expect(writes(r, `/client/${id(1)}`, 'DELETE')).toHaveLength(1));
    // Still open (busy) while the reread is pending.
    expect(screen.getByText('Desativar Ana')).toBeTruthy();
    expect(screen.getAllByLabelText('Desativar Ana').length).toBeGreaterThan(0);
    expect(screen.getByText('Desativando…')).toBeTruthy();
    await act(async () =>
      slow.resolve(response({ errorMessages: ['Leitura indisponível.'] }, 503)),
    );
    expect(
      await screen.findByText(
        'Cliente desativado no servidor. A conferência local não foi concluída.',
      ),
    ).toBeTruthy();
    fireEvent.press(screen.getByText('Desativar cliente'));
    expect(writes(r, `/client/${id(1)}`, 'DELETE')).toHaveLength(1);
    expect(screen.getByText('Reler dados para conferir')).toBeTruthy();
  });
  it('a known success followed by a reread failure keeps the receipt and never resends', async () => {
    const r = rig();
    await r.ready();
    let lists = 0;
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'GET')
        return ++lists === 1
          ? response({ clients: [client(1, 'Ana')] })
          : response({ errorMessages: ['Leitura indisponível.'] }, 503);
      if (path === `/client/${id(1)}` && init.method === 'PUT')
        return response(client(1, 'Ana Maria'));
      return undefined;
    });
    await open(r);
    fireEvent.press(await screen.findByTestId(`client-edit-${id(1)}`));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Ana Maria');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    expect(
      await screen.findByText('Cliente salvo no servidor. A conferência local não foi concluída.'),
    ).toBeTruthy();
    expect(screen.queryByText('Não foi possível salvar.')).toBeNull();
    fireEvent.press(screen.getByTestId('client-save'));
    expect(writes(r, `/client/${id(1)}`, 'PUT')).toHaveLength(1);
  });
  it('an unknown create outcome blocks saving until an explicit reread shows the current list', async () => {
    const r = rig();
    await r.ready();
    let lists = 0;
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST')
        return response({ errorMessages: ['Tempo esgotado.'] }, 504);
      if (path === '/client')
        return response({
          clients: ++lists > 2 ? [client(1, 'Ana'), client(5, 'Nova')] : [client(1, 'Ana')],
        });
      return undefined;
    });
    await open(r);
    await screen.findByText('Ana');
    fireEvent.press(screen.getByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await screen.findByText('Reler dados para conferir');
    expect(screen.getByTestId('client-save').props.accessibilityState.disabled).toBe(true);
    await act(async () => fireEvent.press(screen.getByText('Reler dados para conferir')));
    expect(
      await screen.findByText(
        'Resultado não confirmado: 1 cliente com estes dados apareceu depois do envio.',
      ),
    ).toBeTruthy();
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a CPF conflict renders verbatim and keeps the typed input', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path, init) =>
      path === '/client'
        ? init.method === 'POST'
          ? response(
              { errorMessages: ['Já existe um cliente ativo com este CPF nesta filial'] },
              409,
            )
          : response({ clients: [] })
        : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Duplicada');
    fireEvent.changeText(screen.getByTestId('client-phone'), '6133334444');
    fireEvent.changeText(screen.getByTestId('client-cpf'), '52998224725');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    expect(
      await screen.findByText('Já existe um cliente ativo com este CPF nesta filial'),
    ).toBeTruthy();
    expect(screen.getByTestId('client-name').props.value).toBe('Duplicada');
    expect(screen.getByTestId('client-save').props.accessibilityState.disabled).toBe(false);
  });
  it('retained editor input is offered after a fresh check and restoring never submits', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path) => (path === '/client' ? response({ clients: [] }) : undefined));
    const first = mount(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Guardada');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    first.unmount();
    await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    {
      const target = await screen.findByText('Restaurar para revisão');
      await act(async () => fireEvent.press(target));
    }
    expect(screen.getByTestId('client-name').props.value).toBe('Guardada');
    expect(writes(r, '/client', 'POST')).toHaveLength(0);
  });
  describe('a kept text does not go into a form whose save is on the way or its outcome unknown', () => {
    const restoring = () => screen.getByRole('button', { name: 'Restaurar para revisão' });
    /** Another visit left `left` in the new-client form; this one sends Nova, and its outcome is lost. */
    async function lostOver(
      left: (r: ReturnType<typeof rig>) => Promise<void>,
      offered: () => Promise<void> = async () => undefined,
    ) {
      const r = rig();
      await r.ready();
      let lose = true;
      serve(r, (path, init) => {
        if (path === '/client' && init.method === 'POST' && lose)
          return response({ errorMessages: ['Tempo esgotado.'] }, 504);
        if (path === '/client') return response({ clients: [] });
        return undefined;
      });
      await left(r);
      lose = true;
      await open(r);
      fireEvent.press(await screen.findByTestId('client-new'));
      await screen.findByText('Restaurar para revisão');
      await offered();
      fireEvent.changeText(screen.getByTestId('client-name'), 'Nova');
      fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
      await act(async () => fireEvent.press(screen.getByTestId('client-save')));
      await screen.findByText('Reler dados para conferir');
      return r;
    }
    it('a text never sent', async () => {
      await lostOver(async (r) => {
        const first = mount(r);
        fireEvent.press(await screen.findByTestId('client-new'));
        fireEvent.changeText(await screen.findByTestId('client-name'), 'Guardada');
        await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
        first.unmount();
      });
      expect(restoring().props.accessibilityState?.disabled).toBe(true);
      await act(async () => fireEvent.press(restoring()));
      expect(screen.getByTestId('client-name').props.value).toBe('Nova');
      // Checked, the fields open again, and so does restoring.
      await act(async () => fireEvent.press(screen.getByText('Reler dados para conferir')));
      await waitFor(() => expect(restoring().props.accessibilityState?.disabled).toBe(false));
      await act(async () => fireEvent.press(restoring()));
      expect(screen.getByTestId('client-name').props.value).toBe('Guardada');
    });
    it('a text sent by another visit, checked as not registered before this one was sent', async () => {
      await lostOver(
        async (r) => {
          const first = await open(r);
          fireEvent.press(await screen.findByTestId('client-new'));
          fireEvent.changeText(await screen.findByTestId('client-name'), 'Enviada');
          fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
          await act(async () => fireEvent.press(screen.getByTestId('client-save')));
          await screen.findByText('Reler dados para conferir');
          first.unmount();
        },
        async () => {
          await act(async () =>
            fireEvent.press(screen.getByText('Conferi: ele não foi registrado')),
          );
          await waitFor(() => expect(restoring().props.accessibilityState?.disabled).toBe(false));
        },
      );
      expect(restoring().props.accessibilityState?.disabled).toBe(true);
      await act(async () => fireEvent.press(restoring()));
      expect(screen.getByTestId('client-name').props.value).toBe('Nova');
      await act(async () => fireEvent.press(screen.getByText('Reler dados para conferir')));
      await waitFor(() => expect(restoring().props.accessibilityState?.disabled).toBe(false));
      await act(async () => fireEvent.press(restoring()));
      expect(screen.getByTestId('client-name').props.value).toBe('Enviada');
    });
  });
  it('a create whose outcome is unknown is offered again only as sent, after a check', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST')
        return response({ errorMessages: ['Tempo esgotado.'] }, 504);
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const first = await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await screen.findByText('Reler dados para conferir');
    first.unmount();
    await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    // Whether it was registered is known on the server: it goes back only once that was checked.
    await waitFor(() =>
      expect(
        screen.queryByText('Há texto guardado neste dispositivo.') ??
          screen.queryByText('Este texto guardado já foi enviado ao servidor.'),
      ).toBeTruthy(),
    );
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
    expect(screen.getByTestId('client-name').props.value).toBe('');
    await act(async () => fireEvent.press(screen.getByText('Conferi: ele não foi registrado')));
    await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
    expect(screen.getByTestId('client-name').props.value).toBe('Nova');
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
    // Taken back as not registered, it is an unsent text from then on.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    screen.unmount();
    await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Há texto guardado neste dispositivo.');
    expect(screen.queryByText('Este texto guardado já foi enviado ao servidor.')).toBeNull();
  });
  it('a create still on the way is not taken back on another visit until its answer arrives', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    // The list has no such client yet, and it is not taken back: its create has not answered.
    await waitFor(() =>
      expect(
        screen.queryByText('Há texto guardado neste dispositivo.') ??
          screen.queryByText('Um envio deste formulário ainda não terminou.') ??
          screen.queryByText('Este texto guardado já foi enviado ao servidor.'),
      ).toBeTruthy(),
    );
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeTruthy();
    // Registered meanwhile, it is gone, and nothing of it is offered.
    await act(async () => answer.resolve(response(client(5, 'Nova'), 201)));
    await waitFor(() =>
      expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeNull(),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText('Este texto guardado já foi enviado ao servidor.')).toBeNull();
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(
      (await nativeDeviceStore.getAllKeys()).filter((k) => k.startsWith('loto.draft.')),
    ).toEqual([]);
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a create whose text is still being marked is not taken back on another visit', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    // The text typed is on the device; the write that marks it as sent is held.
    const write = nativeDeviceStore.setItem as jest.Mock;
    const original = write.getMockImplementation()!;
    const gate = deferred<void>();
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) await gate.promise;
      return original(key, ...rest);
    });
    try {
      await act(async () => fireEvent.press(screen.getByTestId('client-save')));
      await app.leave();
      await app.back();
      fireEvent.press(await screen.findByTestId('client-new'));
      // The editor reads the device only once the earlier visit's mark is written: nothing of the
      // text being marked is offered meanwhile.
      await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
      await act(async () => gate.resolve());
    } finally {
      write.mockImplementation(original);
    }
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    // Read once marked: it is held, and while the first create is unanswered nothing of it is taken back.
    await screen.findByText('Um envio deste formulário ainda não terminou.');
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    await act(async () => answer.resolve(response(client(5, 'Nova'), 201)));
    await waitFor(() =>
      expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeNull(),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a registered create is not offered on another visit while its text is being removed', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Um envio deste formulário ainda não terminou.');
    // Registered, while the device is still removing what was sent.
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const original = removal.getMockImplementation()!;
    const gate = deferred<void>();
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) await gate.promise;
      return original(key, ...rest);
    });
    try {
      await act(async () => answer.resolve(response(client(5, 'Nova'), 201)));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      expect(screen.getByText('Um envio deste formulário ainda não terminou.')).toBeTruthy();
      await act(async () => gate.resolve());
    } finally {
      removal.mockImplementation(original);
    }
    await waitFor(() =>
      expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeNull(),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a registered create stays held on another visit until that visit read the device again', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    // The editor is opened again while the mark is being written: it holds the earlier copy.
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const marking = deferred<void>();
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) await marking.promise;
      return writing(key, ...rest);
    });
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
      await act(async () => fireEvent.press(screen.getByTestId('client-save')));
      await app.leave();
      await app.back();
      fireEvent.press(await screen.findByTestId('client-new'));
      // It reads the device once the earlier visit's mark is written, and is held from then on.
      await act(async () => marking.resolve());
      await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
      await screen.findByText('Um envio deste formulário ainda não terminou.');
      await act(async () => answer.resolve(response(client(5, 'Nova'), 201)));
      await until(() => expect(removed).toBe(true));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
      // Registered and removed, but not read again here yet: nothing of it can be taken back.
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      await act(async () => reread.resolve());
    } finally {
      write.mockImplementation(writing);
      read.mockImplementation(reading);
      removal.mockImplementation(removing);
    }
    await waitFor(() =>
      expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeNull(),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a create still on the way that is refused is offered on another visit as unsent', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Um envio deste formulário ainda não terminou.');
    await act(async () => answer.resolve(response({ errorMessages: ['Telefone inválido.'] }, 400)));
    // Refused, it was not registered: it is the unsent text it is, restored without a check.
    await screen.findByText('Há texto guardado neste dispositivo.');
    expect(screen.queryByText('Este texto guardado já foi enviado ao servidor.')).toBeNull();
    await act(async () => fireEvent.press(screen.getByText('Restaurar para revisão')));
    expect(screen.getByTestId('client-name').props.value).toBe('Nova');
    // Taken back, it is this visit's text: what is changed in it is kept in its place.
    fireEvent.changeText(screen.getByTestId('client-name'), 'Nova Silva');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    const left = await Promise.all(
      (await nativeDeviceStore.getAllKeys())
        .filter((key) => key.startsWith('loto.draft.'))
        .map(async (key) => JSON.parse((await nativeDeviceStore.getItem(key))!).value),
    );
    expect(left.map((value) => [value.input.name, 'sent' in value])).toEqual([
      ['Nova Silva', false],
    ]);
    expect(screen.queryByText(/texto guardado de outra visita/)).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  });
  it.each(['refused', 'registered'] as const)(
    'what is typed on another visit while a create is on the way waits, and is kept once that text is %s and gone',
    async (outcome) => {
      const r = rig();
      await r.ready();
      const answer = deferred<Response>();
      serve(r, (path, init) => {
        if (path === '/client' && init.method === 'POST') return answer.promise;
        if (path === '/client') return response({ clients: [client(1, 'Ana')] });
        return undefined;
      });
      const kept = async () =>
        Promise.all(
          (await nativeDeviceStore.getAllKeys())
            .filter((key) => key.startsWith('loto.draft.'))
            .map(async (key) => {
              const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
              return { name: value.input.name, sent: Boolean(value.sent) };
            }),
        );
      const keptAs = async (expected: { name: string; sent: boolean }[]) => {
        for (let tries = 0; tries < 30; tries++) {
          if (JSON.stringify(await kept()) === JSON.stringify(expected)) return;
          await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
        }
        expect(await kept()).toEqual(expected);
      };
      const TAKEN = /texto guardado de outra visita deste formulário/;
      const app = mountLeaving(r);
      fireEvent.press(await screen.findByTestId('client-new'));
      fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
      fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
      await act(async () => fireEvent.press(screen.getByTestId('client-save')));
      await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
      await app.leave();
      await app.back();
      fireEvent.press(await screen.findByTestId('client-new'));
      await screen.findByText('Um envio deste formulário ainda não terminou.');
      // Typed while the earlier text is on its way: it waits on the screen, and that text stays.
      fireEvent.changeText(await screen.findByTestId('client-name'), 'Outra');
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
      expect(await kept()).toEqual([{ name: 'Nova', sent: true }]);
      await screen.findByText(TAKEN);
      expect(await kept()).toEqual([{ name: 'Nova', sent: true }]);
      if (outcome === 'refused') {
        await act(async () =>
          answer.resolve(response({ errorMessages: ['Telefone inválido.'] }, 400)),
        );
        // Refused, it is the unsent text it is, still on the device: the person decides about it.
        await screen.findByText('Há texto guardado neste dispositivo.');
        await keptAs([{ name: 'Nova', sent: false }]);
        expect(screen.getByTestId('client-name').props.value).toBe('Outra');
        expect(screen.getByText(TAKEN)).toBeTruthy();
        await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
      } else {
        await act(async () => answer.resolve(response(client(5, 'Nova'), 201)));
      }
      // Given up or registered, it is gone: what was typed meanwhile is kept in its place.
      await keptAs([{ name: 'Outra', sent: false }]);
      await waitFor(() => expect(screen.queryByText(TAKEN)).toBeNull());
      expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
      expect(screen.getByTestId('client-name').props.value).toBe('Outra');
      expect(writes(r, '/client', 'POST')).toHaveLength(1);
    },
  );
  it('a create refused on another visit stays held while the device cannot be read again, and is offered once it can', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Um envio deste formulário ainda não terminou.');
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
      await act(async () =>
        answer.resolve(response({ errorMessages: ['Telefone inválido.'] }, 400)),
      );
      await until(() => expect(unreadable).toBe(true));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
      // Not read again: it stays held, and says so; nothing of it can be taken back.
      expect(screen.getByText('Um envio deste formulário ainda não terminou.')).toBeTruthy();
      expect(screen.getByText(/Não foi possível ler de novo o texto guardado/)).toBeTruthy();
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    } finally {
      read.mockImplementation(reading);
      write.mockImplementation(writing);
    }
    // The device read again on the next try: it is the unsent text it is.
    await screen.findByText('Há texto guardado neste dispositivo.');
    expect(screen.queryByText(/Não foi possível ler de novo o texto guardado/)).toBeNull();
    expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeNull();
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it.each(['given up', 'gone, and the device read again'] as const)(
    'a client offered before the device could no longer read it is not offered again once that copy is %s',
    async (then) => {
      const r = rig();
      await r.ready();
      serve(r, (path) =>
        path === '/client' ? response({ clients: [client(1, 'Ana')] }) : undefined,
      );
      const names = async () =>
        Promise.all(
          (await nativeDeviceStore.getAllKeys())
            .filter((key) => key.startsWith('loto.draft.'))
            .map(
              async (key) => JSON.parse((await nativeDeviceStore.getItem(key))!).value.input.name,
            ),
        );
      const app = mountLeaving(r);
      fireEvent.press(await screen.findByTestId('client-new'));
      fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
      await waitFor(async () => expect(await names()).toEqual(['Nova']));
      await app.leave();
      await app.back();
      fireEvent.press(await screen.findByTestId('client-new'));
      // The client kept by the earlier visit is offered.
      await screen.findByText('Restaurar para revisão');
      // From now on, this form's copy answers what cannot be parsed.
      const read = nativeDeviceStore.getItem as jest.Mock;
      const reading = read.getMockImplementation()!;
      read.mockImplementation(async (key: string, ...rest: unknown[]) => {
        const raw = await reading(key, ...rest);
        return key.startsWith('loto.draft.') && raw !== null ? '{not json' : raw;
      });
      try {
        fireEvent.changeText(screen.getByTestId('client-name'), 'Outra');
        await screen.findByText('Ler de novo');
        expect(screen.queryByText('Restaurar para revisão')).toBeNull();
        // Given up while it still cannot be read, it goes.
        if (then === 'given up') {
          await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
          await until(() => expect(screen.queryByText('Ler de novo')).toBeNull());
        }
      } finally {
        read.mockImplementation(reading);
      }
      if (then !== 'given up') {
        // Gone from the device (another visit gave it up), and read again.
        for (const key of await nativeDeviceStore.getAllKeys())
          if (key.startsWith('loto.draft.')) await nativeDeviceStore.removeItem(key);
        await act(async () => fireEvent.press(screen.getByText('Ler de novo')));
        await until(() => expect(screen.queryByText('Ler de novo')).toBeNull());
      }
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
      // Nothing read before it comes back, and what was typed is kept in its place.
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
      await waitFor(async () => expect(await names()).toEqual(['Outra']));
      expect(screen.getByTestId('client-name').props.value).toBe('Outra');
    },
  );
  it('what is typed last is what the device keeps, even when the wait for an earlier visit ends while it is being written', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const names = async () =>
      Promise.all(
        (await nativeDeviceStore.getAllKeys())
          .filter((key) => key.startsWith('loto.draft.'))
          .map(async (key) => JSON.parse((await nativeDeviceStore.getItem(key))!).value.input.name),
      );
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Um envio deste formulário ainda não terminou.');
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Outra');
    await screen.findByText(/texto guardado de outra visita deste formulário/);
    // Once the earlier create is registered and its text gone, the device's answers are held: the read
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
      await act(async () => answer.resolve(response(client(5, 'Nova'), 201)));
      await until(() => expect(held).toBeGreaterThanOrEqual(1));
      fireEvent.changeText(screen.getByTestId('client-name'), 'Mais recente');
      await until(() => expect(held).toBeGreaterThanOrEqual(2));
      await act(async () => gate.resolve());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    } finally {
      read.mockImplementation(reading);
      removal.mockImplementation(removing);
    }
    // The device has what the screen has: the latest text typed, never the older one that waited.
    expect(screen.getByTestId('client-name').props.value).toBe('Mais recente');
    expect(await names()).toEqual(['Mais recente']);
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a refused create the device then cannot validate is not written over, and is offered once it is read again', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const kept = async () =>
      Promise.all(
        (await nativeDeviceStore.getAllKeys())
          .filter((key) => key.startsWith('loto.draft.'))
          .map(async (key) => {
            const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
            return { name: value.input.name, sent: Boolean(value.sent) };
          }),
      );
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Um envio deste formulário ainda não terminou.');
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
    try {
      await act(async () =>
        answer.resolve(response({ errorMessages: ['Telefone inválido.'] }, 400)),
      );
      await until(() => expect(corrupt).toBe(true));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
      // What is typed now stays on the screen: the copy that could not be validated is not written over.
      fireEvent.changeText(screen.getByTestId('client-name'), 'Outra');
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    } finally {
      read.mockImplementation(reading);
      write.mockImplementation(writing);
    }
    expect(await kept()).toEqual([{ name: 'Nova', sent: false }]);
    expect(screen.getByTestId('client-name').props.value).toBe('Outra');
    expect(screen.getByText(/não pôde ser lido ou validado/)).toBeTruthy();
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    // Read again, it is the refused text, offered; what was typed still waits for that decision.
    await act(async () => fireEvent.press(screen.getByText('Ler de novo')));
    await screen.findByText('Há texto guardado neste dispositivo.');
    expect(screen.queryByText(/não pôde ser lido ou validado/)).toBeNull();
    expect(screen.getByText(/texto guardado de outra visita deste formulário/)).toBeTruthy();
    expect(await kept()).toEqual([{ name: 'Nova', sent: false }]);
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a refused create the device then cannot validate is not offered, and says so until it is read again', async () => {
    const r = rig();
    await r.ready();
    const answer = deferred<Response>();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return answer.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Um envio deste formulário ainda não terminou.');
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
      await act(async () =>
        answer.resolve(response({ errorMessages: ['Telefone inválido.'] }, 400)),
      );
      await until(() => expect(corrupt).toBe(true));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
      // Nothing is typed: the screen says at once that the device holds what it cannot validate.
      expect(screen.getByText(/não pôde ser lido ou validado/)).toBeTruthy();
      expect(screen.queryByText('Um envio deste formulário ainda não terminou.')).toBeNull();
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    } finally {
      read.mockImplementation(reading);
      write.mockImplementation(writing);
    }
    // Given up once it reads again, it is not removed unseen: it is offered instead.
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await screen.findByText('Há texto guardado neste dispositivo.');
    expect(screen.queryByText(/não pôde ser lido ou validado/)).toBeNull();
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('a kept text the device cannot validate when the editor opens is not written over, nor read again and again, and goes when discarded', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path) =>
      path === '/client' ? response({ clients: [client(1, 'Ana')] }) : undefined,
    );
    const pause = (ms: number) =>
      act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    let key: string | undefined;
    for (let tries = 0; tries < 30 && !key; tries++) {
      key = (await nativeDeviceStore.getAllKeys()).find((k) => k.startsWith('loto.draft.'));
      if (!key) await pause(100);
    }
    await app.leave();
    // Left, the device now holds what cannot be parsed in that text's place.
    await nativeDeviceStore.setItem(key!, '{not json');
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText(/não pôde ser lido ou validado/);
    const read = nativeDeviceStore.getItem as jest.Mock;
    const reads = () => read.mock.calls.filter(([asked]) => asked === key).length;
    const before = reads();
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Outra');
    await pause(500);
    // Not written over, and read only a few times while it waits.
    expect(await nativeDeviceStore.getItem(key!)).toBe('{not json');
    expect(reads() - before).toBeLessThan(10);
    expect(screen.getByTestId('client-name').props.value).toBe('Outra');
    // Given up while it still cannot be read: it goes, and what was typed is kept in its place.
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await waitFor(async () =>
      expect(JSON.parse((await nativeDeviceStore.getItem(key!))!).value.input.name).toBe('Outra'),
    );
    expect(screen.queryByText(/não pôde ser lido ou validado/)).toBeNull();
  });
  it('a create saved on another visit while an earlier one is on the way leaves from the screen only, and the earlier text stays', async () => {
    const r = rig();
    await r.ready();
    const first = deferred<Response>();
    const second = deferred<Response>();
    let posts = 0;
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST')
        return ++posts === 1 ? first.promise : second.promise;
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    const kept = async () =>
      Promise.all(
        (await nativeDeviceStore.getAllKeys())
          .filter((key) => key.startsWith('loto.draft.'))
          .map(async (key) => {
            const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
            return { name: value.input.name, sent: Boolean(value.sent) };
          }),
      );
    const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    const app = mountLeaving(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Um envio deste formulário ainda não terminou.');
    // Another client, typed and saved on the reopened editor while Nova is on the way: it leaves
    // from the screen, and Nova's text stays as it is.
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Outra');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345679');
    await settle();
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(2));
    await settle();
    expect(await kept()).toEqual([{ name: 'Nova', sent: true }]);
    // Outra registered: nothing of it is written. Nova refused: it is the unsent text it is.
    await act(async () => second.resolve(response(client(6, 'Outra'), 201)));
    await settle();
    expect(await kept()).toEqual([{ name: 'Nova', sent: true }]);
    await act(async () => first.resolve(response({ errorMessages: ['Telefone inválido.'] }, 400)));
    await settle();
    expect(await kept()).toEqual([{ name: 'Nova', sent: false }]);
    // Given up on a later visit, nothing of Outra comes back in its place.
    await app.leave();
    await app.back();
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByText('Há texto guardado neste dispositivo.');
    await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
    await settle();
    expect(await kept()).toEqual([]);
    expect(screen.queryByText(/texto guardado de outra visita/)).toBeNull();
    expect(writes(r, '/client', 'POST')).toHaveLength(2);
  });
  it('a create the server refused is offered again as the unsent text it is', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path, init) =>
      path === '/client'
        ? init.method === 'POST'
          ? response(
              { errorMessages: ['Já existe um cliente ativo com este CPF nesta filial'] },
              409,
            )
          : response({ clients: [] })
        : undefined,
    );
    const first = await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Duplicada');
    fireEvent.changeText(screen.getByTestId('client-phone'), '6133334444');
    fireEvent.changeText(screen.getByTestId('client-cpf'), '52998224725');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await screen.findByText('Já existe um cliente ativo com este CPF nesta filial');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    first.unmount();
    await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    await waitFor(() =>
      expect(
        screen.queryByText('Há texto guardado neste dispositivo.') ??
          screen.queryByText('Este texto guardado já foi enviado ao servidor.'),
      ).toBeTruthy(),
    );
    expect(screen.queryByText('Este texto guardado já foi enviado ao servidor.')).toBeNull();
  });
  it('a create answered 2xx with a body that cannot be read is not called refused', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path, init) => {
      if (path === '/client' && init.method === 'POST') return new Response('{', { status: 201 });
      if (path === '/client') return response({ clients: [client(1, 'Ana')] });
      return undefined;
    });
    await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
    fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
    await act(async () => fireEvent.press(screen.getByTestId('client-save')));
    await waitFor(() =>
      expect(
        screen.queryByText('Reler dados para conferir') ??
          screen.queryByText('Não foi possível salvar.'),
      ).toBeTruthy(),
    );
    expect(screen.queryByText('Não foi possível salvar.')).toBeNull();
    expect(screen.getByTestId('client-save').props.accessibilityState.disabled).toBe(true);
    expect(writes(r, '/client', 'POST')).toHaveLength(1);
  });
  it('an explicit cancel removes the unsent device copy', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path) => (path === '/client' ? response({ clients: [] }) : undefined));
    const first = await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Abandonado');
    await act(async () => fireEvent.press(screen.getByText('Cancelar')));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    first.unmount();
    await open(r);
    fireEvent.press(await screen.findByTestId('client-new'));
    await screen.findByTestId('client-name');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
  });
  it('the statement route is guarded for a Member without a Tab grant before any statement read', async () => {
    mockPath = `/clientes/${id(1)}/extrato`;
    const r = rig();
    r.role('Member');
    await r.ready();
    serve(r, () => undefined, 'Member');
    await open(r);
    expect(await screen.findByText('Extrato de fiado indisponível para seu perfil.')).toBeTruthy();
    expect(r.calls.some((c) => c.path.includes('fiado-statement'))).toBe(false);
  });
  it('a Member with a Tab grant reaches the statement destination', async () => {
    const r = rig();
    r.role('Member');
    await r.ready();
    serve(
      r,
      (path) => (path === '/client' ? response({ clients: [client(1, 'Ana')] }) : undefined),
      'Member',
      true,
    );
    await open(r);
    fireEvent.press(await screen.findByLabelText('Ver extrato de Ana'));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(mockRouter.push.mock.calls.at(-1)![0]).toMatchObject({
      pathname: '/clientes/[id]/extrato',
      params: { id: id(1) },
    });
  });
});

describe('renewal and retained work', () => {
  it('an open client editor survives same-authority renewal without dispatch or replay', async () => {
    const r = rig();
    await r.ready();
    const entered = deferred<void>();
    const release = deferred<void>();
    let holding = false;
    r.intercept(async (path) => {
      if (path === '/user/renew-token' && holding) {
        entered.resolve();
        await release.promise;
        return undefined;
      }
      if (path === '/branch/my-branches')
        return response({ branches: [{ id: branchId, name: 'Filial', role: 'Admin' }] });
      if (path === '/client') return response({ clients: [] });
      return undefined;
    });
    await open(r);
    fireEvent.press(await until(() => screen.getByTestId('client-new')));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Durante renovação');
    holding = true;
    let refreshing: Promise<void> | undefined;
    await act(async () => {
      r.expire();
      refreshing = r.engine.refresh();
      await entered.promise;
    });
    expect(r.engine.getSnapshot().status).toBe('recovering');
    expect(screen.getByTestId('time-session-pause')).toBeTruthy();
    expect(screen.queryByTestId('client-name')).toBeNull();
    await act(async () => {
      release.resolve();
      await refreshing;
    });
    holding = false;
    expect((await screen.findByTestId('client-name')).props.value).toBe('Durante renovação');
    expect(writes(r, '/client', 'POST')).toHaveLength(0);
  });
  it.each([
    ['/clientes', 'client-new', 'client-name', 1],
    ['/gestao/operadores', `operator-edit-${id(2)}`, 'operator-name', 1],
    ['/gestao/produtos', 'product-new', 'product-name', 1],
    ['/gestao/feriados', 'holiday-add', 'holiday-description', 1],
    ['/gestao/configuracoes', null, 'setting-dailyTargetHours-hours', 0],
  ] as const)(
    '%s: what is typed while the session is renewed arrives in the field',
    async (path, opener, name, dialogs) => {
      mockPath = path;
      const r = rig();
      await r.ready();
      const entered = deferred<void>();
      const release = deferred<void>();
      let holding = false;
      serve(r, async (at) => {
        if (at === '/user/renew-token' && holding) {
          entered.resolve();
          await release.promise;
          return undefined;
        }
        if (at === '/client') return response({ clients: [] });
        if (at === '/operator')
          return response({
            operators: [{ id: id(2), name: 'Sem login', branchId, userId: null }],
          });
        if (at === '/branch/users') return response({ branchUsers: members });
        if (at === '/product') return response({ items: [] });
        if (at === '/holiday') return response(envelope([]));
        if (at === '/setting') return response(setting(3), 200, { etag: '"3"' });
        return undefined;
      });
      await open(r);
      if (opener) fireEvent.press(await until(() => screen.getByTestId(opener)));
      fireEvent.changeText(await screen.findByTestId(name), '7');
      const typed = () => screen.getByTestId(name, { includeHiddenElements: true });
      const before = typed();
      holding = true;
      let refreshing: Promise<void> | undefined;
      await act(async () => {
        r.expire();
        refreshing = r.engine.refresh();
        await entered.promise;
      });
      expect(r.engine.getSnapshot().status).toBe('recovering');
      // Covered: nothing of it can be read or reached. It is the same field, and it still takes text.
      expect(screen.queryByTestId(name)).toBeNull();
      expect(
        screen.queryAllByTestId('surface-session-pause', { includeHiddenElements: true }),
      ).toHaveLength(dialogs);
      expect(typed()).toBe(before);
      expect(typed().props.editable ?? true).toBe(true);
      await act(async () => fireEvent.changeText(typed(), '78'));
      await act(async () => {
        release.resolve();
        await refreshing;
      });
      holding = false;
      expect((await screen.findByTestId(name)).props.value).toBe('78');
      expect(r.calls.some((c) => c.method !== 'GET' && !/^\/(user|branch)/.test(c.path))).toBe(
        false,
      );
    },
  );
  it('an editor whose session waits for the person is put away, and comes back with its text', async () => {
    const r = rig();
    await r.ready();
    serve(r, (path) => (path === '/client' ? response({ clients: [] }) : undefined));
    await open(r);
    fireEvent.press(await until(() => screen.getByTestId('client-new')));
    fireEvent.changeText(await screen.findByTestId('client-name'), 'Sem conexão');
    await act(async () => {
      await r.engine.connectivity(false);
    });
    // The dialog does not stand over the button that verifies the session.
    expect(await screen.findByText('Verificar sessão')).toBeTruthy();
    expect(screen.queryByTestId('client-editor')).toBeNull();
    await act(async () => {
      await r.engine.connectivity(true);
    });
    expect((await screen.findByTestId('client-name')).props.value).toBe('Sem conexão');
    expect(writes(r, '/client', 'POST')).toHaveLength(0);
  });
});

describe('Operators', () => {
  const operator = (n: number, name: string, user: string | null) => ({
    id: n === 0 ? userId : id(n),
    name,
    branchId,
    userId: user,
  });
  function operatorServer(r: ReturnType<typeof rig>, extra?: Handler) {
    serve(r, async (path, init, url) => {
      const special = await extra?.(path, init, url);
      if (special) return special;
      if (path === '/operator')
        return response({
          operators: [
            operator(0, 'Eu mesmo', userId),
            operator(1, 'Bia operadora', otherUser),
            operator(2, 'Sem login', null),
          ],
        });
      if (path === '/branch/users') return response({ branchUsers: members });
      return undefined;
    });
  }
  it('shows linked identities, none, and você from the self-context operator id', async () => {
    mockPath = '/gestao/operadores';
    const r = rig();
    await r.ready();
    operatorServer(r);
    await open(r);
    expect(await screen.findByText('você')).toBeTruthy();
    expect(screen.getAllByText('você')).toHaveLength(1);
    expect(screen.getByTestId(`operator-login-${id(1)}`).props.children).toBe(
      'Login: Bia · bia@example.invalid · Membro',
    );
    expect(screen.getByTestId(`operator-login-${id(2)}`).props.children).toBe('Login: Sem login');
  });
  it('a link conflict renders verbatim, keeps input and sends only contracted fields', async () => {
    mockPath = '/gestao/operadores';
    const r = rig();
    await r.ready();
    operatorServer(r, (path, init) =>
      path === `/operator/${id(2)}` && init.method === 'PUT'
        ? response(
            {
              errorMessages: ['Este usuário já está vinculado a outro operador ativo nesta filial'],
            },
            409,
          )
        : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId(`operator-edit-${id(2)}`));
    fireEvent.press(await screen.findByTestId('operator-login'));
    fireEvent.press(await screen.findByText('Caio · caio@example.invalid · Membro'));
    await act(async () => fireEvent.press(screen.getByTestId('operator-save')));
    expect(
      await screen.findByText('Este usuário já está vinculado a outro operador ativo nesta filial'),
    ).toBeTruthy();
    expect(writes(r, `/operator/${id(2)}`, 'PUT')[0]!.body).toEqual({
      name: 'Sem login',
      userId: thirdUser,
    });
    expect(screen.getByTestId('operator-name').props.value).toBe('Sem login');
  });
  it('unlinking the caller requires confirmation, sends null and re-reads self-context', async () => {
    mockPath = '/gestao/operadores';
    const r = rig();
    await r.ready();
    operatorServer(r, (path, init) =>
      path === `/operator/${userId}` && init.method === 'PUT'
        ? response({ id: userId, name: 'Eu mesmo', branchId, userId: null })
        : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId(`operator-edit-${userId}`));
    fireEvent.press(await screen.findByTestId('operator-unlink'));
    expect(screen.getAllByText(/Remover o login desfaz somente o vínculo/).length).toBeGreaterThan(
      0,
    );
    fireEvent.press(screen.getByTestId('operator-save'));
    expect(writes(r, `/operator/${userId}`, 'PUT')).toHaveLength(0);
    const before = r.calls.filter((c) => c.path === '/operator/self-context').length;
    {
      const target = await screen.findByText('Remover login e salvar');
      await act(async () => fireEvent.press(target));
    }
    await waitFor(() => expect(writes(r, `/operator/${userId}`, 'PUT')).toHaveLength(1));
    expect(writes(r, `/operator/${userId}`, 'PUT')[0]!.body).toEqual({
      name: 'Eu mesmo',
      userId: null,
    });
    await waitFor(() =>
      expect(r.calls.filter((c) => c.path === '/operator/self-context').length).toBeGreaterThan(
        before,
      ),
    );
    expect(
      await screen.findByText('Seu vínculo de operador nesta filial foi atualizado no servidor.'),
    ).toBeTruthy();
  });
  it('a row opens the real M9 operator summary with the row as its return focus', async () => {
    mockPath = '/gestao/operadores';
    const r = rig();
    await r.ready();
    operatorServer(r);
    await open(r);
    {
      const target = await screen.findByTestId(`operator-summary-${id(1)}`);
      await act(async () => fireEvent.press(target));
    }
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalled());
    expect(mockRouter.push.mock.calls.at(-1)![0]).toMatchObject({
      pathname: '/gestao/operadores/[id]/transacoes',
      params: { id: id(1) },
    });
    expect(mockRouter.setParams).toHaveBeenCalledWith({ row: id(1), focus: id(1) });
  });
  it('opening guided employee setup displays the first step without creating an operator', async () => {
    mockPath = '/gestao/funcionarios/novo';
    const r = rig();
    await r.ready();
    operatorServer(r);
    await open(r);
    expect(await screen.findByTestId('team-operator-name')).toBeTruthy();
    expect(screen.getByTestId('team-create-operator').props.accessibilityState.disabled).toBe(true);
    expect(r.calls.some((c) => c.path === '/operator' && c.method === 'POST')).toBe(false);
  });
  it.each([false, true])(
    'retains a guided self-link through scope replacement (lost response %s)',
    async (lost) => {
      mockPath = '/gestao/funcionarios/novo';
      const r = rig();
      let linked = false;
      const selected = () => operator(2, 'Operador sem conta', linked ? userId : null);
      operatorServer(r, (path, init) => {
        if (path === '/operator/self-context')
          return response({
            operatorId: linked ? id(2) : null,
            availableAccounts: [],
            primaryAccount: null,
          });
        if (path === '/operator') return response({ operators: [selected()] });
        if (path === '/account') return response({ accounts: [] });
        if (path === '/invitation') return response(envelope([]));
        if (path === `/operator/${id(2)}/accounts`) return response({ operatorAccounts: [] });
        if (path === `/operator/${id(2)}`) {
          if (init.method === 'PUT') {
            linked = true;
            if (lost) throw new TypeError('connection lost after commit');
          }
          return response(selected());
        }
        return undefined;
      });
      await r.ready();
      const before = r.engine.getSnapshot().scope;
      await open(r);
      fireEvent.press(await screen.findByText('Operador existente sem login'));
      fireEvent.press(await screen.findByRole('combobox', { name: /^Operador, Escolha/ }));
      fireEvent.press(await screen.findByText('Operador sem conta'));
      fireEvent.press(await screen.findByText('Continuar'));
      fireEvent.press(await screen.findByText('Continuar para acesso'));
      fireEvent.press(
        await screen.findByRole('combobox', { name: /^Membro ativo para vincular, Escolha/ }),
      );
      fireEvent.press(await screen.findByText('Pessoa de teste · fixture@example.invalid'));
      fireEvent.press(await screen.findByText('Vincular membro'));
      if (lost) fireEvent.press(await screen.findByText('Reler dados para conferir'));
      expect(
        await screen.findByText('Seu vínculo de operador nesta filial foi atualizado no servidor.'),
      ).toBeTruthy();
      expect(await screen.findByText('Login vinculado')).toBeTruthy();
      expect(r.engine.getSnapshot().scope).not.toBe(before);
      expect(writes(r, `/operator/${id(2)}`, 'PUT')).toHaveLength(1);
      expect(screen.queryByTestId('team-operator-name')).toBeNull();
    },
  );
  it('creates an operator for a link request and carries the exact operator into assignment', async () => {
    mockPath = '/gestao/operadores';
    mockParams = { section: 'solicitacoes', focus: id(8) };
    const r = rig();
    let created = false;
    let resolved = false;
    const request = {
      id: id(8),
      userId: otherUser,
      userName: 'Bia',
      status: 'Pending',
      createdAt: '2026-10-27T10:00:00Z',
      operatorId: null,
      hasUsableAccount: false,
    };
    operatorServer(r, (path, init) => {
      if (path === '/operator' && init.method === 'POST') {
        created = true;
        return response(operator(2, 'Bia', otherUser), 201);
      }
      if (path === '/operator')
        return response({ operators: created ? [operator(2, 'Bia', otherUser)] : [] });
      if (path === '/operator-link-request')
        return response(
          envelope(resolved ? [] : [{ ...request, operatorId: created ? id(2) : null }]),
        );
      if (path === `/operator-link-request/${id(8)}/resolve`) {
        resolved = true;
        return response({ ...request, status: 'Resolved', operatorId: id(2) });
      }
      return undefined;
    });
    await r.ready();
    await open(r);
    fireEvent.press(await screen.findByText('Criar operador para Bia'));
    expect(await screen.findByText('Operador vinculado: Bia')).toBeTruthy();
    fireEvent.press(await screen.findByTestId('operator-link-resolve'));
    expect(await screen.findByText('Solicitação resolvida.')).toBeTruthy();
    fireEvent.press(await screen.findByText('Atribuir terminal'));
    await waitFor(() =>
      expect(mockRouter.push).toHaveBeenCalledWith(
        expect.objectContaining({
          pathname: '/gestao/contas-dos-operadores',
          params: expect.objectContaining({ operatorId: id(2) }),
        }),
      ),
    );
    expect(writes(r, '/operator', 'POST')).toHaveLength(1);
  });
  it.each([
    [
      'answer lost',
      'lost',
      'Resultado não confirmado: 1 operador com estes dados apareceu depois do envio.',
    ],
    ['never arrived', 'dropped', 'A releitura não mostra nada com estes dados.'],
    [
      'colleague created it',
      'colleague',
      'Resultado não confirmado: 1 operador com estes dados apareceu depois do envio.',
    ],
  ] as const)(
    'a lost link-request create (%s) is described from the reread, never confirmed or resent',
    async (_name, mode, title) => {
      mockPath = '/gestao/operadores';
      mockParams = { section: 'solicitacoes', focus: id(8) };
      const r = rig();
      let existing: ReturnType<typeof operator>[] = [];
      const request = {
        id: id(8),
        userId: otherUser,
        userName: 'Bia',
        status: 'Pending',
        createdAt: '2026-10-27T10:00:00Z',
        operatorId: null,
        hasUsableAccount: false,
      };
      operatorServer(r, (path, init) => {
        if (path === '/operator' && init.method === 'POST') {
          if (mode === 'lost') existing = [operator(2, 'Bia', otherUser)];
          // A colleague links the same person to a differently named operator meanwhile.
          if (mode === 'colleague') existing = [operator(3, 'Bia Silva', otherUser)];
          throw new TypeError('connection lost');
        }
        if (path === '/operator') return response({ operators: existing });
        if (path === '/operator-link-request') return response(envelope([request]));
        return undefined;
      });
      await r.ready();
      await open(r);
      fireEvent.press(await screen.findByText('Criar operador para Bia'));
      fireEvent.press(await screen.findByText('Reler dados para conferir'));
      expect(await screen.findByText(title)).toBeTruthy();
      expect(screen.queryByText('Vínculo criado. Confirme a resolução da solicitação.')).toBeNull();
      expect(screen.queryByText('Solicitação resolvida.')).toBeNull();
      expect(writes(r, '/operator', 'POST')).toHaveLength(1);
      expect(writes(r, `/operator-link-request/${id(8)}/resolve`, 'POST')).toHaveLength(0);
    },
  );
});

it('reports a checklist read as loading and keeps completed setup collapsed during refresh', async () => {
  const r = rig();
  const first = deferred<void>();
  const refresh = deferred<void>();
  let accountReads = 0;
  serve(r, async (path) => {
    if (path === '/account') {
      await (++accountReads === 1 ? first : refresh).promise;
      return response({ accounts: [{ id: id(1), name: 'Caixa', type: 'Terminal' }] });
    }
    if (path === '/operator') return response({ operators: [{ id: id(2), name: 'Bia' }] });
    if (path === `/operator/${id(2)}/accounts`)
      return response({ operatorAccounts: [{ accountType: 'Terminal' }] });
    if (path === '/transaction-type') return response(envelope([]));
    if (path === '/holiday' || path === '/invitation') return response(envelope([]));
    if (path === '/branch/users') return response({ branchUsers: [] });
    if (path === '/session/opening-proposal') return response({ isMissing: true });
    return undefined;
  });
  function Checklist() {
    const query = useQueryClient();
    return (
      <>
        <Button
          label="Atualizar leituras"
          onPress={() => void query.refetchQueries({ queryKey: ['owner-setup', 'accounts'] })}
        />
        <OwnerChecklist />
      </>
    );
  }
  await r.ready();
  renderThemed(
    <ToastProvider>
      <SessionProvider engine={r.engine} lifecycle={false}>
        <ShellProvider>
          <Checklist />
        </ShellProvider>
      </SessionProvider>
    </ToastProvider>,
  );
  expect((await screen.findAllByText('Verificando…')).length).toBeGreaterThan(0);
  expect(screen.queryByText('Não foi possível verificar')).toBeNull();
  await act(async () => first.resolve());
  expect(await screen.findByText('Configuração inicial concluída')).toBeTruthy();
  fireEvent.press(screen.getByText('Atualizar leituras'));
  await waitFor(() => expect(accountReads).toBe(2));
  expect(screen.getByText('Configuração inicial concluída')).toBeTruthy();
  expect(screen.queryByText('Não foi possível verificar')).toBeNull();
  await act(async () => refresh.resolve());
});

describe('Products', () => {
  const list = [
    product(1, 'Telesena', 10),
    product(2, 'Raspadinha', 20),
    product(3, 'Diferença Caixa', 30),
  ];
  it('the reserved row explains its protection and cannot be deactivated', async () => {
    mockPath = '/gestao/produtos';
    const r = rig();
    await r.ready();
    serve(r, (path) => (path === '/product' ? response({ items: list }) : undefined));
    await open(r);
    await screen.findByText('3. Diferença Caixa');
    expect(screen.getByText(/Produto do sistema: o nome é reservado/)).toBeTruthy();
    expect(
      screen.getByTestId(`product-deactivate-${id(3)}`).props.accessibilityState.disabled,
    ).toBe(true);
    expect(screen.getByTestId(`product-up-${id(3)}`).props.accessibilityState.disabled).toBe(false);
  });
  it('a partial reorder reports per-product outcomes and invents no rollback', async () => {
    mockPath = '/gestao/produtos';
    const r = rig();
    await r.ready();
    serve(r, (path, init) => {
      if (path === '/product') return response({ items: list });
      if (path === `/product/${id(2)}` && init.method === 'PUT')
        return response({ ...list[1], displayOrder: 10 });
      if (path === `/product/${id(1)}` && init.method === 'PUT')
        return response({ errorMessages: ['Já existe um produto ativo com este nome'] }, 409);
      return undefined;
    });
    await open(r);
    {
      const target = await screen.findByTestId(`product-up-${id(2)}`);
      await act(async () => fireEvent.press(target));
    }
    expect(await screen.findByText('A nova ordem não foi concluída.')).toBeTruthy();
    expect(screen.getByText('Raspadinha: ordem 20 → 10 · salvo')).toBeTruthy();
    expect(screen.getByText('Telesena: ordem 10 → 20 · recusado')).toBeTruthy();
    expect(r.calls.filter((c) => c.method === 'PUT').map((c) => [c.path, c.body])).toEqual([
      [`/product/${id(2)}`, { name: 'Raspadinha', displayOrder: 10 }],
      [`/product/${id(1)}`, { name: 'Telesena', displayOrder: 20 }],
    ]);
  });
  it('an unknown reorder step blocks further steps until the list is reread', async () => {
    mockPath = '/gestao/produtos';
    const r = rig();
    await r.ready();
    serve(r, (path, init) => {
      if (path === '/product') return response({ items: list });
      if (init.method === 'PUT') return response({ errorMessages: [] }, 502);
      return undefined;
    });
    await open(r);
    {
      const target = await screen.findByTestId(`product-down-${id(1)}`);
      await act(async () => fireEvent.press(target));
    }
    expect(
      await screen.findByText('Raspadinha: ordem 20 → 10 · resultado não confirmado'),
    ).toBeTruthy();
    expect(screen.getByText('Concluir esta ordem').parent).toBeTruthy();
    fireEvent.press(screen.getByText('Concluir esta ordem'));
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    await act(async () => fireEvent.press(screen.getByText('Reler lista de produtos')));
    await act(async () => fireEvent.press(screen.getByText('Concluir esta ordem')));
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
  });
  it('a list that changed since it was shown sends nothing and requires a reread', async () => {
    mockPath = '/gestao/produtos';
    const r = rig();
    await r.ready();
    let reads = 0;
    const added = product(4, 'Novo concorrente', 15);
    serve(r, (path) =>
      path === '/product'
        ? response({ items: ++reads === 1 ? list : [...list, added] })
        : undefined,
    );
    await open(r);
    const up = await until(() => screen.getByTestId(`product-up-${id(2)}`));
    await act(async () => fireEvent.press(up));
    expect(await screen.findByTestId('product-list-changed')).toBeTruthy();
    expect(screen.queryByText('Ordem de contagem salva no servidor.')).toBeNull();
    expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(screen.getByTestId(`product-up-${id(1)}`).props.accessibilityState.disabled).toBe(true);
    await act(async () => fireEvent.press(screen.getByText('Reler lista de produtos')));
    await waitFor(() =>
      expect(screen.getByTestId(`product-up-${id(2)}`).props.accessibilityState.disabled).toBe(
        false,
      ),
    );
    expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
  });
  it('deactivation promises only shipped consequences', async () => {
    mockPath = '/gestao/produtos';
    const r = rig();
    await r.ready();
    serve(r, (path, init) =>
      path === '/product'
        ? response({ items: list })
        : path === `/product/${id(1)}/usage`
          ? response({
              productId: id(1),
              productName: 'P1',
              unapprovedCloseCount: 1,
              unapprovedCloses: [
                {
                  dailyCloseId: id(90),
                  date: '2026-10-30T00:00:00',
                  accountId: id(91),
                  accountName: 'Caixa 1',
                  status: 'Rejected',
                  value: 12.5,
                },
              ],
            })
          : init.method === 'DELETE'
            ? response(null, 204)
            : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId(`product-deactivate-${id(1)}`));
    const text = await screen.findByText(/O produto sai da lista de produtos/);
    expect(text.props.children).not.toMatch(/editáve|reativ.*poss|histórico continua editável/);
    // The unapproved closes that still count the product are named before the confirmation (v70).
    expect(
      await screen.findByText('1 fechamento ainda não aprovado conta este produto:'),
    ).toBeTruthy();
    expect(screen.getByText(/30\/10\/2026 · Caixa 1 · Rejeitado · R\$/)).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByText('Desativar produto')));
    await waitFor(() => expect(writes(r, `/product/${id(1)}`, 'DELETE')).toHaveLength(1));
  });
});

describe('Holidays', () => {
  const preview = (source: string, alreadyExists = false) => ({
    year: 2026,
    includesOptionalFederal: false,
    source,
    items: [
      {
        date: '2026-11-20',
        description: 'Consciência Negra',
        type: 'National',
        alreadyExists,
        source: 'Canonical',
      },
    ],
  });
  it('defaults the year from the branch date and pages through the server envelope', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    r.date('2026-10-31');
    await r.ready();
    serve(r, (path) =>
      path === '/holiday'
        ? response({
            ...envelope([
              {
                id: id(1),
                date: '2026-11-02T00:00:00',
                description: null,
                branchId,
                createdAt: '2026-01-01T00:00:00Z',
                active: true,
              },
            ]),
            totalCount: 25,
            totalPages: 2,
            hasNext: true,
          })
        : undefined,
    );
    await open(r);
    await screen.findByText('25 feriados em 2026');
    const query = new URL(r.calls.find((c) => c.path === '/holiday')!.url).searchParams;
    expect([query.get('Year'), query.get('Page'), query.get('PageSize')]).toEqual([
      '2026',
      '1',
      '20',
    ]);
    expect(screen.getByText('Sem descrição')).toBeTruthy();
    expect(screen.queryByText(/Fonte/)).toBeNull();
  });
  it('a changed option discards the preview; import uses the confirmed options and shows results', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    await r.ready();
    const late = deferred<Response>();
    serve(r, (path, init, url) => {
      if (path === '/holiday') return response(envelope([]));
      if (path === '/holiday/import-br/2026/preview')
        return url.searchParams.get('source') === 'BrasilApi'
          ? late.promise
          : response(preview(url.searchParams.get('source')!));
      if (path === '/holiday/import-br/2026' && init.method === 'POST')
        return response({
          ...preview('Canonical'),
          items: [
            {
              date: '2026-11-20',
              description: 'Consciência Negra',
              type: 'National',
              status: 'Imported',
              source: 'Canonical',
            },
          ],
          importedCount: 1,
          skippedCount: 0,
        });
      return undefined;
    });
    await open(r);
    fireEvent.press(await screen.findByTestId('holiday-import'));
    fireEvent.press(await screen.findByTestId('holiday-source-BrasilApi'));
    fireEvent.press(screen.getByTestId('holiday-preview'));
    fireEvent.press(screen.getByTestId('holiday-source-Canonical'));
    await act(async () => late.resolve(response(preview('BrasilApi'))));
    expect(screen.queryByTestId('holiday-preview-list')).toBeNull();
    await act(async () => fireEvent.press(screen.getByTestId('holiday-preview')));
    expect(
      await screen.findByText('2026 · Fonte: Calendário nacional · sem pontos facultativos'),
    ).toBeTruthy();
    fireEvent.press(screen.getByTestId('holiday-optional'));
    expect(screen.queryByTestId('holiday-preview-list')).toBeNull();
    fireEvent.press(screen.getByTestId('holiday-optional'));
    await act(async () => fireEvent.press(screen.getByTestId('holiday-preview')));
    fireEvent.press(await screen.findByTestId('holiday-import-confirm'));
    {
      const target = await screen.findByText('Importar feriados');
      await act(async () => fireEvent.press(target));
    }
    expect(await screen.findByText('1 importados · 0 ignorados')).toBeTruthy();
    const post = r.calls.find((c) => c.method === 'POST' && c.path === '/holiday/import-br/2026')!;
    expect(Object.fromEntries(new URL(post.url).searchParams)).toEqual({
      includeOptionalFederal: 'false',
      source: 'Canonical',
    });
    expect(
      screen.getByText(/Consciência Negra · Nacional · Calendário nacional · Importado/),
    ).toBeTruthy();
  });
  it('a single-source outage renders verbatim and retries only on request', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    await r.ready();
    serve(r, (path) =>
      path === '/holiday'
        ? response(envelope([]))
        : path === '/holiday/import-br/2026/preview'
          ? response(
              { errorMessages: ['Não foi possível consultar a fonte externa de feriados'] },
              502,
            )
          : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId('holiday-import'));
    fireEvent.press(await screen.findByTestId('holiday-source-Nager'));
    await act(async () => fireEvent.press(screen.getByTestId('holiday-preview')));
    expect(
      await screen.findByText('Não foi possível consultar a fonte externa de feriados'),
    ).toBeTruthy();
    expect(r.calls.filter((c) => c.path.endsWith('/preview'))).toHaveLength(1);
    await act(async () => fireEvent.press(screen.getByText('Tentar a prévia de novo')));
    expect(r.calls.filter((c) => c.path.endsWith('/preview'))).toHaveLength(2);
  });
  it('the import options and preview are closed while the import is on the way or its outcome is unknown', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    await r.ready();
    serve(r, (path, init) =>
      path === '/holiday/import-br/2026' && init.method === 'POST'
        ? response({ errorMessages: ['Indisponível.'] }, 503)
        : path === '/holiday/import-br/2026/preview'
          ? response(preview('Composite'))
          : path === '/holiday'
            ? response(envelope([]))
            : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId('holiday-import'));
    await act(async () => fireEvent.press(await screen.findByTestId('holiday-preview')));
    fireEvent.press(await screen.findByTestId('holiday-import-confirm'));
    await act(async () => fireEvent.press(await screen.findByText('Importar feriados')));
    // Its outcome is unknown; the confirmation stays open over the dialog until it is put away.
    await waitFor(() =>
      expect(
        screen.getByText('Reler feriados e pedir nova prévia', { includeHiddenElements: true }),
      ).toBeTruthy(),
    );
    await act(async () => fireEvent.press(screen.getByText('Voltar')));
    const reconcile = await screen.findByText('Reler feriados e pedir nova prévia');
    // What the import sends, and the preview it confirms, stay as they were until it is checked.
    const closed = (testID: string) =>
      screen.getByTestId(testID).props.accessibilityState?.disabled;
    expect(closed('holiday-source-BrasilApi')).toBe(true);
    expect(closed('holiday-optional')).toBe(true);
    expect(closed('holiday-preview')).toBe(true);
    await act(async () => fireEvent.press(reconcile));
    await waitFor(() => expect(closed('holiday-preview')).toBe(false));
    expect(closed('holiday-source-BrasilApi')).toBe(false);
    expect(closed('holiday-optional')).toBe(false);
    expect(
      r.calls.filter((c) => c.method === 'POST' && c.path === '/holiday/import-br/2026'),
    ).toHaveLength(1);
  });
  it('the preview retry is closed too while the import is on the way or its outcome is unknown', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    await r.ready();
    let previews = 0;
    serve(r, (path, init) =>
      path === '/holiday/import-br/2026' && init.method === 'POST'
        ? response({ errorMessages: ['Indisponível.'] }, 503)
        : path === '/holiday/import-br/2026/preview'
          ? ++previews === 2
            ? response({ errorMessages: ['Fonte indisponível.'] }, 502)
            : response(preview('Composite'))
          : path === '/holiday'
            ? response(envelope([]))
            : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId('holiday-import'));
    await act(async () => fireEvent.press(await screen.findByTestId('holiday-preview')));
    await screen.findByTestId('holiday-preview-list');
    // Asked again, the preview cannot be read: the one shown stays, beside the way to ask again.
    await act(async () => fireEvent.press(screen.getByTestId('holiday-preview')));
    await screen.findByText('Tentar a prévia de novo');
    fireEvent.press(await screen.findByTestId('holiday-import-confirm'));
    await act(async () => fireEvent.press(await screen.findByText('Importar feriados')));
    await waitFor(() =>
      expect(
        screen.getByText('Reler feriados e pedir nova prévia', { includeHiddenElements: true }),
      ).toBeTruthy(),
    );
    await act(async () => fireEvent.press(screen.getByText('Voltar')));
    await screen.findByText('Reler feriados e pedir nova prévia');
    // The preview the import confirmed is not replaced until its outcome is checked.
    const retry = screen.getByRole('button', { name: 'Tentar a prévia de novo' });
    expect(retry.props.accessibilityState?.disabled).toBe(true);
    await act(async () => fireEvent.press(retry));
    expect(r.calls.filter((c) => c.path.endsWith('/preview'))).toHaveLength(2);
    expect(screen.getByTestId('holiday-preview-list')).toBeTruthy();
  });
  it('a preview still on its way when the import starts does not replace the one the import confirmed; once it is checked, another can be asked', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    await r.ready();
    let previews = 0;
    const second = deferred<Response>();
    serve(r, (path, init) =>
      path === '/holiday/import-br/2026' && init.method === 'POST'
        ? response({ errorMessages: ['Indisponível.'] }, 503)
        : path === '/holiday/import-br/2026/preview'
          ? ++previews === 2
            ? second.promise
            : response(preview('Composite'))
          : path === '/holiday'
            ? response(envelope([]))
            : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId('holiday-import'));
    await act(async () => fireEvent.press(await screen.findByTestId('holiday-preview')));
    await screen.findByText(/Consciência Negra/);
    // Asked again: this preview is still on its way when the import is confirmed.
    await act(async () => fireEvent.press(screen.getByTestId('holiday-preview')));
    expect(previews).toBe(2);
    fireEvent.press(await screen.findByTestId('holiday-import-confirm'));
    await act(async () => fireEvent.press(await screen.findByText('Importar feriados')));
    await waitFor(() =>
      expect(
        screen.getByText('Reler feriados e pedir nova prévia', { includeHiddenElements: true }),
      ).toBeTruthy(),
    );
    // It lands, with another list, while the import's outcome is unknown.
    const other = preview('Composite');
    other.items[0]!.description = 'Outro feriado';
    await act(async () => second.resolve(response(other)));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    await act(async () => fireEvent.press(screen.getByText('Voltar')));
    await screen.findByText('Reler feriados e pedir nova prévia');
    // The list the import confirmed stays.
    expect(screen.getByText(/Consciência Negra/)).toBeTruthy();
    expect(screen.queryByText(/Outro feriado/)).toBeNull();
    expect(
      r.calls.filter((c) => c.method === 'POST' && c.path === '/holiday/import-br/2026'),
    ).toHaveLength(1);
    // Once the outcome is checked, a preview can be asked again: none is left on its way.
    await act(async () => fireEvent.press(screen.getByText('Reler feriados e pedir nova prévia')));
    await waitFor(() => expect(screen.queryByText(/Consciência Negra/)).toBeNull());
    await act(async () => fireEvent.press(screen.getByTestId('holiday-preview')));
    await screen.findByText(/Consciência Negra/);
    expect(previews).toBe(3);
  });
  it('the description is closed while its save outcome is unknown, until it is checked', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    await r.ready();
    const row = {
      id: id(1),
      date: '2026-12-08T00:00:00',
      description: 'Padroeira',
      branchId,
      createdAt: '2026-01-01T00:00:00Z',
      active: true,
    };
    serve(r, (path, init) =>
      path === `/holiday/${row.id}` && init.method === 'PUT'
        ? response({ errorMessages: ['Indisponível.'] }, 503)
        : path === '/holiday'
          ? response(envelope([row]))
          : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId(`holiday-edit-${row.id}`));
    fireEvent.changeText(await screen.findByTestId('holiday-description-edit'), 'Padroeira local');
    await act(async () => fireEvent.press(screen.getByTestId('holiday-description-save')));
    await screen.findByText('Resultado não confirmado');
    // A retry sends what was sent: nothing is typed meanwhile.
    const field = () => screen.getByTestId('holiday-description-edit');
    expect(field().props.editable).toBe(false);
    await act(async () => fireEvent.press(screen.getByText('Reler dados para conferir')));
    await waitFor(() => expect(field().props.editable).toBe(true));
    expect(field().props.value).toBe('Padroeira local');
    expect(
      r.calls.filter((c) => c.method === 'PUT' && c.path === `/holiday/${row.id}`),
    ).toHaveLength(1);
  });
  it('manual batch posts every row once and explains the immutable date on edit', async () => {
    mockPath = '/gestao/feriados';
    const r = rig();
    await r.ready();
    const row = {
      id: id(1),
      date: '2026-12-08T00:00:00',
      description: 'Padroeira',
      branchId,
      createdAt: '2026-01-01T00:00:00Z',
      active: true,
    };
    serve(r, (path, init) =>
      path === '/holiday'
        ? init.method === 'POST'
          ? response({ items: [row] }, 201)
          : response(envelope([row]))
        : undefined,
    );
    await open(r);
    fireEvent.press(await screen.findByTestId('holiday-add'));
    const date = await screen.findByTestId('holiday-date');
    fireEvent.changeText(date, '08/12/2026');
    fireEvent(date, 'blur');
    fireEvent.changeText(screen.getByTestId('holiday-description'), 'Padroeira');
    await act(async () => fireEvent.press(screen.getByTestId('holiday-batch-save')));
    await waitFor(() => expect(writes(r, '/holiday', 'POST')).toHaveLength(1));
    expect(writes(r, '/holiday', 'POST')[0]!.body).toEqual({
      holidays: [{ date: '2026-12-08', description: 'Padroeira' }],
    });
    expect(await screen.findByText('1 feriado salvo no servidor.')).toBeTruthy();
    fireEvent.press(screen.getByText('Fechar'));
    fireEvent.press(await screen.findByTestId(`holiday-edit-${id(1)}`));
    expect(await screen.findByText('Para mudar a data, desative e crie de novo.')).toBeTruthy();
  });
});

describe('Settings', () => {
  function settingsServer(
    r: ReturnType<typeof rig>,
    put: (init: RequestInit) => Response | Promise<Response>,
  ) {
    let version = 7;
    serve(r, (path, init) => {
      if (path !== '/setting') return undefined;
      if (init.method === 'PUT') return put(init);
      return response(setting(version), 200, { etag: `"${version}"` });
    });
    return { bump: () => (version += 1) };
  }
  const type = (field: string, hours: string, minutes: string) => {
    fireEvent.changeText(screen.getByTestId(`setting-${field}-hours`), hours);
    fireEvent.changeText(screen.getByTestId(`setting-${field}-minutes`), minutes);
  };
  it('a value-identical form sends nothing and LockDate is read-only', async () => {
    mockPath = '/gestao/configuracoes';
    const r = rig();
    await r.ready();
    settingsServer(r, () => response({}, 500));
    await open(r);
    await screen.findByText('Nunca bloqueado');
    type('dailyTargetHours', '8', '00');
    expect(screen.getByText('Nenhuma alteração para salvar.')).toBeTruthy();
    expect(screen.getByTestId('setting-save').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText('Ir para fechamento mensal')).toBeTruthy();
    expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
  });
  it('a target change confirms with branch date and old/new values, then sends strong If-Match', async () => {
    mockPath = '/gestao/configuracoes';
    const r = rig();
    r.date('2026-10-31');
    await r.ready();
    settingsServer(r, () => response({ ...setting(8, 7.5) }, 200, { etag: '"8"' }));
    await open(r);
    await screen.findByText('Nunca bloqueado');
    type('dailyTargetHours', '7', '30');
    await act(async () => fireEvent.press(screen.getByTestId('setting-save')));
    expect(await screen.findByText('Confirmar alteração de meta?')).toBeTruthy();
    expect(
      screen.getByText(
        'A nova meta de 7h 30min será aplicada a partir de hoje, 31/10/2026. Os dias anteriores deste mês permanecerão calculados sob a meta anterior (8h 00min).',
      ),
    ).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByTestId('setting-confirm')));
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1));
    const put = r.calls.find((c) => c.method === 'PUT')!;
    expect(put.headers['if-match']).toBe('"7"');
    expect(put.body).toEqual({ dailyTargetHours: '7.50' });
    expect(
      (await screen.findAllByText('Configurações salvas no servidor.')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/Valem a partir de 31\/10\/2026/)).toBeTruthy();
  });
  it('a lunch-only change uses its own confirmation', async () => {
    mockPath = '/gestao/configuracoes';
    const r = rig();
    await r.ready();
    settingsServer(r, () => response(setting(8), 200, { etag: '"8"' }));
    await open(r);
    await screen.findByText('Nunca bloqueado');
    type('lunchDeductionOver6H', '0', '45');
    await act(async () => fireEvent.press(screen.getByTestId('setting-save')));
    expect(await screen.findByText('Confirmar alteração das regras de jornada?')).toBeTruthy();
    expect(
      screen.getByText(/As novas regras de jornada valem a partir de hoje, 27\/10\/2026/),
    ).toBeTruthy();
  });
  it('a stale ETag keeps the candidate and reconciles explicitly without replay', async () => {
    mockPath = '/gestao/configuracoes';
    const r = rig();
    await r.ready();
    let puts = 0;
    const server = settingsServer(r, () =>
      ++puts === 1
        ? response(
            {
              errorMessages: [
                'As configurações foram alteradas por outra operação; recarregue antes de salvar',
              ],
              errorCode: 'SETTING_STALE_WRITE',
            },
            409,
          )
        : response(setting(9, 7.5), 200, { etag: '"9"' }),
    );
    await open(r);
    await screen.findByText('Nunca bloqueado');
    type('dailyTargetHours', '7', '30');
    await act(async () => fireEvent.press(screen.getByTestId('setting-save')));
    {
      const target = await screen.findByTestId('setting-confirm');
      await act(async () => fireEvent.press(target));
    }
    expect(
      await screen.findByText(
        'As configurações foram alteradas por outra operação; recarregue antes de salvar',
      ),
    ).toBeTruthy();
    expect(screen.getByTestId('setting-dailyTargetHours-minutes').props.value).toBe('30');
    expect(screen.getByTestId('setting-save').props.accessibilityState.disabled).toBe(true);
    server.bump();
    await act(async () => fireEvent.press(screen.getByTestId('setting-reload')));
    await screen.findByTestId('setting-fresh');
    expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
    await act(async () => fireEvent.press(screen.getByTestId('setting-adopt')));
    await act(async () => fireEvent.press(screen.getByTestId('setting-save')));
    {
      const target = await screen.findByTestId('setting-confirm');
      await act(async () => fireEvent.press(target));
    }
    await waitFor(() => expect(r.calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    expect(r.calls.filter((c) => c.method === 'PUT')[1]!.headers['if-match']).toBe('"8"');
  });
  it('a branch-day rollover before dispatch re-confirms the new effective date first', async () => {
    mockPath = '/gestao/configuracoes';
    const r = rig();
    r.date('2026-10-31');
    await r.ready();
    settingsServer(r, () => response(setting(8, 7.5), 200, { etag: '"8"' }));
    await open(r);
    await screen.findByText('Nunca bloqueado');
    type('dailyTargetHours', '7', '30');
    await act(async () => fireEvent.press(screen.getByTestId('setting-save')));
    await screen.findByText(/a partir de hoje, 31\/10\/2026/);
    r.date('2026-11-01');
    await act(async () => fireEvent.press(screen.getByTestId('setting-confirm')));
    expect(await screen.findByText('A data da filial mudou para 01/11/2026.')).toBeTruthy();
    expect(screen.getByText(/a partir de hoje, 01\/11\/2026/)).toBeTruthy();
    expect(r.calls.some((c) => c.method === 'PUT')).toBe(false);
  });
  it('an unsupported precision is refused locally instead of rounded', async () => {
    mockPath = '/gestao/configuracoes';
    const r = rig();
    await r.ready();
    settingsServer(r, () => response({}, 500));
    await open(r);
    await screen.findByText('Nunca bloqueado');
    type('dailyTargetHours', '7', '20');
    expect(screen.getByText(/Use minutos divisíveis por 3/)).toBeTruthy();
    expect(screen.getByTestId('setting-save').props.accessibilityState.disabled).toBe(true);
  });
});

describe('a client create left on the way, with any one step of the device stopped', () => {
  /** Device steps after the answer (measured): any kind (held), reads that find a copy (unreadable). */
  const STEPS = {
    refused: { hold: 5, slow: 5, corrupt: 4 },
    registered: { hold: 7, slow: 7, corrupt: 2 },
  } as const;
  const TAKEN_TEXT = /texto guardado de outra visita deste formulário/;
  const pause = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  const kept = async () =>
    Promise.all(
      (await nativeDeviceStore.getAllKeys())
        .filter((key) => key.startsWith('loto.draft.'))
        .map(async (key) => {
          const { value } = JSON.parse((await nativeDeviceStore.getItem(key))!);
          return { name: value.input.name as string, sent: Boolean(value.sent) };
        }),
    );
  const keptAs = async (expected: { name: string; sent: boolean }[]) => {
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
      const answer = deferred<Response>();
      serve(r, (path, init) => {
        if (path === '/client' && init.method === 'POST') return answer.promise;
        if (path === '/client') return response({ clients: [client(1, 'Ana')] });
        return undefined;
      });
      const app = mountLeaving(r);
      fireEvent.press(await screen.findByTestId('client-new'));
      fireEvent.changeText(await screen.findByTestId('client-name'), 'Nova');
      fireEvent.changeText(screen.getByTestId('client-phone'), '61912345678');
      await act(async () => fireEvent.press(screen.getByTestId('client-save')));
      await until(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
      await app.leave();
      await app.back();
      fireEvent.press(await screen.findByTestId('client-new'));
      await screen.findByText('Um envio deste formulário ainda não terminou.');
      fireEvent.changeText(await screen.findByTestId('client-name'), 'Outra');
      await screen.findByText(TAKEN_TEXT);
      const device = deviceSteps();
      try {
        device.stop(nth, how);
        await act(async () =>
          answer.resolve(
            outcome === 'refused'
              ? response({ errorMessages: ['Telefone inválido.'] }, 400)
              : response(client(5, 'Nova'), 201),
          ),
        );
        await pause(150);
        fireEvent.changeText(screen.getByTestId('client-name'), 'Mais recente');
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
      const again = screen.queryByText('Ler de novo');
      if (again) {
        await act(async () => fireEvent.press(again));
        await pause(300);
      }
      expect(screen.getByTestId('client-name').props.value).toBe('Mais recente');
      const left = await kept();
      const latest = [{ name: 'Mais recente', sent: false }];
      if (outcome === 'refused' || JSON.stringify(left) !== JSON.stringify(latest)) {
        // The earlier text is still there: refused, it is not lost; registered, it is never offered as
        // unsent.
        expect(left.map((text) => text.name)).toEqual(['Nova']);
        if (outcome === 'registered') expect(left[0]!.sent).toBe(true);
        // What was typed waits on the screen, and says so, until that text is given up ...
        expect(screen.getByText(TAKEN_TEXT)).toBeTruthy();
        await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
      }
      // ... and then the device keeps the latest text typed, never an older one.
      await keptAs(latest);
      expect(writes(r, '/client', 'POST')).toHaveLength(1);
    },
  );
});

describe('an editor cannot be typed in while its save is on the way', () => {
  it.each([
    ['a client', '/clientes', 'client-new', 'client-name', 'client-save', 'POST', '/client'],
    [
      'an operator',
      '/gestao/operadores',
      `operator-edit-${id(2)}`,
      'operator-name',
      'operator-save',
      'PUT',
      `/operator/${id(2)}`,
    ],
    [
      'a product',
      '/gestao/produtos',
      'product-new',
      'product-name',
      'product-save',
      'POST',
      '/product',
    ],
    [
      'a holiday',
      '/gestao/feriados',
      'holiday-add',
      'holiday-description',
      'holiday-batch-save',
      'POST',
      '/holiday',
    ],
  ] as const)('%s', async (_, path, opener, field, save, method, at) => {
    mockPath = path;
    const r = rig();
    await r.ready();
    const gate = deferred<void>();
    serve(r, async (where, init) => {
      if (where === at && init.method === method) {
        await gate.promise;
        return response({ errorMessages: ['Recusado.'] }, 422);
      }
      if (where === '/client') return response({ clients: [] });
      if (where === '/operator')
        return response({
          operators: [{ id: id(2), name: 'Sem login', branchId, userId: null }],
        });
      if (where === '/branch/users') return response({ branchUsers: members });
      if (where === '/product') return response({ items: [] });
      if (where === '/holiday') return response(envelope([]));
      return undefined;
    });
    await open(r);
    fireEvent.press(await until(() => screen.getByTestId(opener)));
    if (opener === 'holiday-add') {
      const date = await screen.findByTestId('holiday-date');
      fireEvent.changeText(date, '08/12/2026');
      fireEvent(date, 'blur');
    }
    fireEvent.changeText(await screen.findByTestId(field), 'Outro nome');
    await act(async () => fireEvent.press(screen.getByTestId(save)));
    await waitFor(() => expect(writes(r, at, method)).toHaveLength(1));
    // On the way: what would be typed now would go with the editor once it is answered.
    expect(screen.getByTestId(field).props.editable).toBe(false);
    await act(async () => gate.resolve());
    expect((await screen.findAllByText('Recusado.')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByTestId(field).props.editable).toBe(true));
  });
});

it('a holiday list whose save outcome is unknown stays as it was sent, its rows included, until it is checked', async () => {
  mockPath = '/gestao/feriados';
  const r = rig();
  await r.ready();
  serve(r, (where, init) => {
    if (where === '/holiday' && init.method === 'POST')
      return response({ errorMessages: ['Indisponível.'] }, 503);
    if (where === '/holiday') return response(envelope([]));
    return undefined;
  });
  await open(r);
  fireEvent.press(await until(() => screen.getByTestId('holiday-add')));
  const first = await screen.findByTestId('holiday-date');
  fireEvent.changeText(first, '08/12/2026');
  fireEvent(first, 'blur');
  await act(async () => fireEvent.press(screen.getByLabelText('Adicionar outra data')));
  const second = await screen.findByTestId('holiday-date-2');
  fireEvent.changeText(second, '25/12/2026');
  fireEvent(second, 'blur');
  await act(async () => fireEvent.press(screen.getByTestId('holiday-batch-save')));
  await screen.findByText('Reler dados para conferir');
  expect(writes(r, '/holiday', 'POST')).toHaveLength(1);
  const closed = (label: string) => screen.getByLabelText(label).props.accessibilityState?.disabled;
  // Its outcome is unknown: neither its fields nor its rows change.
  expect(screen.getByTestId('holiday-description').props.editable).toBe(false);
  expect(closed('Adicionar outra data')).toBe(true);
  expect(closed('Remover feriado 1 da lista')).toBe(true);
  expect(closed('Remover feriado 2 da lista')).toBe(true);
  await act(async () => fireEvent.press(screen.getByLabelText('Adicionar outra data')));
  await act(async () => fireEvent.press(screen.getByLabelText('Remover feriado 1 da lista')));
  expect(screen.getByTestId('holiday-date').props.value).toBe('08/12/2026');
  expect(screen.getByTestId('holiday-date-2').props.value).toBe('25/12/2026');
  expect(screen.queryByTestId('holiday-date-3')).toBeNull();
  // Checked: they open again.
  await act(async () => fireEvent.press(screen.getByText('Reler dados para conferir')));
  await waitFor(() => expect(closed('Adicionar outra data')).toBe(false));
  expect(closed('Remover feriado 1 da lista')).toBe(false);
  expect(screen.getByTestId('holiday-description').props.editable).toBe(true);
  expect(writes(r, '/holiday', 'POST')).toHaveLength(1);
});

it("an edit saved beside another visit's text: once that text is given up, nothing says it is there", async () => {
  mockPath = '/gestao/produtos';
  const r = rig();
  await r.ready();
  const row = product(3, 'Raspadinha', 10);
  serve(r, (path, init) => {
    if (path === `/product/${id(3)}` && init.method === 'PUT')
      return response({ ...row, name: 'Segunda' });
    if (path === `/product/${id(3)}`) return response(row);
    if (path === '/product') return response({ items: [row] });
    return undefined;
  });
  const TAKEN = /texto guardado de outra visita deste formulário/;
  const copies = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
  // Another visit's text of this product, left on the device.
  const first = await open(r);
  fireEvent.press(await until(() => screen.getByTestId(`product-edit-${id(3)}`)));
  fireEvent.changeText(await screen.findByTestId('product-name'), 'Primeira');
  await waitFor(async () => expect(await copies()).toHaveLength(1));
  first.unmount();
  await open(r);
  fireEvent.press(await until(() => screen.getByTestId(`product-edit-${id(3)}`)));
  await screen.findByText('Restaurar para revisão');
  // Typed beside it, and saved: it waits on the screen, and registers.
  fireEvent.changeText(screen.getByTestId('product-name'), 'Segunda');
  await screen.findByText(TAKEN);
  await act(async () => fireEvent.press(screen.getByTestId('product-save')));
  await waitFor(() => expect(writes(r, `/product/${id(3)}`, 'PUT')).toHaveLength(1));
  await screen.findAllByText('Produto salvo no servidor.');
  expect(screen.getByText(TAKEN)).toBeTruthy();
  // That text is given up: nothing waits any more, and nothing says another text is there.
  await act(async () => fireEvent.press(screen.getByText('Descartar texto guardado')));
  await waitFor(() => expect(screen.queryByText(TAKEN)).toBeNull());
  expect(await copies()).toHaveLength(0);
  expect(writes(r, `/product/${id(3)}`, 'PUT')).toHaveLength(1);
});

describe('closing an editor without Cancelar (its backdrop, Android back) is leaving it', () => {
  const ASKED = 'Fechar sem o texto digitado?';
  const WAITING = 'Guardando o texto digitado…';
  const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  const copies = async () =>
    (await nativeDeviceStore.getAllKeys()).filter((key) => key.startsWith('loto.draft.'));
  /** The device's draft writes fail until restored. */
  const failDrafts = () => {
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    let attempts = 0;
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (!key.startsWith('loto.draft.')) return writing(key, ...rest);
      attempts += 1;
      throw new Error('device full');
    });
    return { attempts: () => attempts, restore: () => write.mockImplementation(writing) };
  };
  const backdrop = (editor: string) =>
    fireEvent.press(screen.getByTestId(`${editor}-backdrop`, { includeHiddenElements: true }));
  const androidBack = (editor: string) => {
    const modal = screen
      .UNSAFE_getAllByType(Modal)
      .find(
        (m) => m.props.visible && within(m).queryByTestId(editor, { includeHiddenElements: true }),
      );
    act(() => modal!.props.onRequestClose());
  };
  async function openEditor(path: string, opener: string, field: string) {
    mockPath = path;
    const r = rig();
    await r.ready();
    serve(r, (at) => {
      if (at === '/client') return response({ clients: [] });
      if (at === '/operator')
        return response({
          operators: [{ id: id(2), name: 'Sem login', branchId, userId: null }],
        });
      if (at === `/operator/${id(2)}`)
        return response({ id: id(2), name: 'Sem login', branchId, userId: null });
      if (at === '/branch/users') return response({ branchUsers: members });
      if (at === '/product') return response({ items: [] });
      if (at === '/holiday') return response(envelope([]));
      return undefined;
    });
    await open(r);
    fireEvent.press(await until(() => screen.getByTestId(opener)));
    await screen.findByTestId(field);
    return r;
  }
  const editors = [
    ['the client editor', '/clientes', 'client-new', 'client-editor', 'client-name'],
    [
      'the operator editor',
      '/gestao/operadores',
      `operator-edit-${id(2)}`,
      'operator-editor',
      'operator-name',
    ],
    ['the product editor', '/gestao/produtos', 'product-new', 'product-editor', 'product-name'],
    [
      'the holiday editor',
      '/gestao/feriados',
      'holiday-add',
      'holiday-batch',
      'holiday-description',
    ],
  ] as const;

  it.each(editors)(
    '%s: what is typed and not kept is asked about inside it; staying keeps it, giving it up closes it with nothing kept',
    async (_name, path, opener, editor, field) => {
      await openEditor(path, opener, field);
      fireEvent.changeText(screen.getByTestId(field), 'Primeiro');
      await waitFor(async () => expect(await copies()).toHaveLength(1));
      const failing = failDrafts();
      try {
        fireEvent.changeText(screen.getByTestId(field), 'Segundo');
        await waitFor(() => expect(failing.attempts()).toBeGreaterThan(0));
        await wait(50);
        backdrop(editor);
        await screen.findByText(ASKED);
        fireEvent.press(screen.getByTestId('leave-stay'));
        await waitFor(() => expect(screen.queryByText(ASKED)).toBeNull());
        expect(screen.getByTestId(field).props.value).toBe('Segundo');
        androidBack(editor);
        await screen.findByText(ASKED);
        fireEvent.press(screen.getByTestId('leave-discard'));
        await waitFor(() =>
          expect(screen.queryByTestId(editor, { includeHiddenElements: true })).toBeNull(),
        );
      } finally {
        failing.restore();
      }
      // Given up: not even the text this visit kept before stays on the device.
      await waitFor(async () => expect(await copies()).toHaveLength(0));
    },
  );

  /** Holds the device's removals of a kept text until released. */
  const holdRemovals = () => {
    const removal = nativeDeviceStore.removeItem as jest.Mock;
    const removing = removal.getMockImplementation()!;
    const gate = deferred<void>();
    let asked = 0;
    removal.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) {
        asked += 1;
        await gate.promise;
      }
      return removing(key, ...rest);
    });
    return {
      asked: () => asked,
      release: () => act(async () => gate.resolve()),
      restore: () => removal.mockImplementation(removing),
    };
  };

  it.each(editors)(
    '%s: given up, then opened again while what it kept is still being removed, offers nothing of it',
    async (_name, path, opener, editor, field) => {
      await openEditor(path, opener, field);
      fireEvent.changeText(screen.getByTestId(field), 'Primeiro');
      await waitFor(async () => expect(await copies()).toHaveLength(1));
      const failing = failDrafts();
      const removals = holdRemovals();
      try {
        fireEvent.changeText(screen.getByTestId(field), 'Segundo');
        await waitFor(() => expect(failing.attempts()).toBeGreaterThan(0));
        await wait(50);
        backdrop(editor);
        await screen.findByText(ASKED);
        fireEvent.press(screen.getByTestId('leave-discard'));
        await waitFor(() =>
          expect(screen.queryByTestId(editor, { includeHiddenElements: true })).toBeNull(),
        );
        await waitFor(() => expect(removals.asked()).toBeGreaterThan(0));
        // Opened again while the copy given up is still being removed.
        fireEvent.press(await until(() => screen.getByTestId(opener)));
        await screen.findByTestId(field);
        await wait(100);
        expect(screen.queryByText('Restaurar para revisão')).toBeNull();
        await removals.release();
      } finally {
        failing.restore();
        removals.restore();
      }
      await waitFor(async () => expect(await copies()).toHaveLength(0));
      await wait(100);
      // Nothing of what was given up is offered, or goes back into the form.
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
      expect(screen.getByTestId(field).props.value).not.toBe('Primeiro');
    },
  );

  it('the client editor: cancelled, then opened again while what it kept is still being removed, offers nothing of it', async () => {
    await openEditor('/clientes', 'client-new', 'client-name');
    fireEvent.changeText(screen.getByTestId('client-name'), 'Primeiro');
    await waitFor(async () => expect(await copies()).toHaveLength(1));
    const removals = holdRemovals();
    try {
      fireEvent.press(screen.getByText('Cancelar'));
      await waitFor(() =>
        expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
      );
      await waitFor(() => expect(removals.asked()).toBeGreaterThan(0));
      fireEvent.press(await until(() => screen.getByTestId('client-new')));
      await screen.findByTestId('client-name');
      await wait(100);
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      await removals.release();
    } finally {
      removals.restore();
    }
    await waitFor(async () => expect(await copies()).toHaveLength(0));
    await wait(100);
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  });

  it('the client editor: a kept text discarded, then the editor opened again while it is still being removed, offers nothing of it', async () => {
    await openEditor('/clientes', 'client-new', 'client-name');
    fireEvent.changeText(screen.getByTestId('client-name'), 'Primeiro');
    await waitFor(async () => expect(await copies()).toHaveLength(1));
    // Closed keeping the text: it is offered when the editor opens again.
    backdrop('client-editor');
    await waitFor(() =>
      expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
    );
    fireEvent.press(await until(() => screen.getByTestId('client-new')));
    await screen.findByText('Restaurar para revisão');
    const removals = holdRemovals();
    try {
      fireEvent.press(screen.getByText('Descartar texto guardado'));
      await waitFor(() => expect(removals.asked()).toBeGreaterThan(0));
      // Closed and opened again while the copy discarded is still being removed.
      backdrop('client-editor');
      await waitFor(() =>
        expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
      );
      fireEvent.press(await until(() => screen.getByTestId('client-new')));
      await screen.findByTestId('client-name');
      await wait(100);
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      await removals.release();
    } finally {
      removals.restore();
    }
    await waitFor(async () => expect(await copies()).toHaveLength(0));
    await wait(100);
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    expect(screen.queryByText('Há texto guardado neste dispositivo.')).toBeNull();
  });

  it('the client editor: given up, then opened again and typed in while what it kept is still being removed, keeps what is typed once that is gone', async () => {
    const TAKEN = /texto guardado de outra visita deste formulário/;
    await openEditor('/clientes', 'client-new', 'client-name');
    fireEvent.changeText(screen.getByTestId('client-name'), 'Primeiro');
    await waitFor(async () => expect(await copies()).toHaveLength(1));
    const failing = failDrafts();
    const removals = holdRemovals();
    try {
      fireEvent.changeText(screen.getByTestId('client-name'), 'Segundo');
      await waitFor(() => expect(failing.attempts()).toBeGreaterThan(0));
      await wait(50);
      backdrop('client-editor');
      await screen.findByText(ASKED);
      fireEvent.press(screen.getByTestId('leave-discard'));
      await waitFor(() =>
        expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
      );
      await waitFor(() => expect(removals.asked()).toBeGreaterThan(0));
      failing.restore();
      // Opened again, and typed in, while the copy given up is still being removed.
      fireEvent.press(await until(() => screen.getByTestId('client-new')));
      fireEvent.changeText(await screen.findByTestId('client-name'), 'Terceiro');
      await wait(100);
      expect(screen.queryByText(TAKEN)).toBeNull();
      expect(screen.queryByText('Restaurar para revisão')).toBeNull();
      await removals.release();
    } finally {
      failing.restore();
      removals.restore();
    }
    await wait(200);
    expect(screen.queryByText(TAKEN)).toBeNull();
    expect(screen.queryByText('Restaurar para revisão')).toBeNull();
    const left = await copies();
    expect(left).toHaveLength(1);
    expect(await nativeDeviceStore.getItem(left[0]!)).toContain('Terceiro');
  });

  it.each(editors)(
    '%s: what is typed and kept closes it at once, and is offered when it opens again',
    async (_name, path, opener, editor, field) => {
      await openEditor(path, opener, field);
      fireEvent.changeText(screen.getByTestId(field), 'Primeiro');
      await waitFor(async () => expect(await copies()).toHaveLength(1));
      androidBack(editor);
      await waitFor(() =>
        expect(screen.queryByTestId(editor, { includeHiddenElements: true })).toBeNull(),
      );
      expect(screen.queryByText(ASKED)).toBeNull();
      await wait(200);
      expect(await copies()).toHaveLength(1);
      fireEvent.press(await until(() => screen.getByTestId(opener)));
      await screen.findByText('Restaurar para revisão');
    },
  );

  it('the client editor: closed while what is typed is being written, it waits, says so, and closes once it is kept', async () => {
    await openEditor('/clientes', 'client-new', 'client-name');
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const device = deferred<void>();
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) await device.promise;
      return writing(key, ...rest);
    });
    try {
      fireEvent.changeText(screen.getByTestId('client-name'), 'Nova');
      backdrop('client-editor');
      await wait(LEAVE_WAIT_MS - 150);
      expect(screen.queryByText(WAITING)).toBeNull();
      await screen.findByText(WAITING);
      expect(screen.getByTestId('client-editor', { includeHiddenElements: true })).toBeTruthy();
      await act(async () => device.resolve());
      await waitFor(() =>
        expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
      );
    } finally {
      write.mockImplementation(writing);
    }
    expect(screen.queryByText(ASKED)).toBeNull();
    expect(await copies()).toHaveLength(1);
  });

  it('the client editor: a Salvar handled after Cancelar, before the editor went, creates no client', async () => {
    const r = await openEditor('/clientes', 'client-new', 'client-name');
    fireEvent.changeText(screen.getByTestId('client-name'), 'Nova cliente');
    await waitFor(async () => expect(await copies()).toHaveLength(1));
    const cancel = within(screen.getByTestId('client-editor')).getByText('Cancelar');
    const save = screen.getByTestId('client-save');
    // Both touches are handled in one turn, before React shows that the editor went.
    act(() => {
      fireEvent.press(cancel);
      fireEvent.press(save);
    });
    await waitFor(() =>
      expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
    );
    await wait(200);
    expect(r.calls.filter((c) => c.method === 'POST' && c.path === '/client')).toHaveLength(0);
    await waitFor(async () => expect(await copies()).toHaveLength(0));
  });

  /** The device's draft writes wait until released. */
  const holdDrafts = () => {
    const write = nativeDeviceStore.setItem as jest.Mock;
    const writing = write.getMockImplementation()!;
    const device = deferred<void>();
    write.mockImplementation(async (key: string, ...rest: unknown[]) => {
      if (key.startsWith('loto.draft.')) await device.promise;
      return writing(key, ...rest);
    });
    return {
      release: () => act(async () => device.resolve()),
      restore: () => write.mockImplementation(writing),
    };
  };
  /** Also under the question that covers it. */
  const unavailable = (testID: string) =>
    screen.getByTestId(testID, { includeHiddenElements: true }).props.accessibilityState
      ?.disabled === true;
  const sent = (r: ReturnType<typeof rig>) =>
    r.calls.filter((c) => c.method !== 'GET' && !/^\/(user|branch)\//.test(c.path));

  it('the client editor: a Salvar while closing waits for what is typed to be kept creates no client', async () => {
    const r = await openEditor('/clientes', 'client-new', 'client-name');
    const device = holdDrafts();
    try {
      fireEvent.changeText(screen.getByTestId('client-name'), 'Nova');
      backdrop('client-editor');
      // Closing waits for the write: a Salvar handled now, or later while it waits, creates nothing;
      // nor once it is closed again meanwhile (the backdrop, Android back).
      fireEvent.press(screen.getByTestId('client-save'));
      await wait(50);
      fireEvent.press(screen.getByTestId('client-save'));
      backdrop('client-editor');
      androidBack('client-editor');
      await wait(50);
      fireEvent.press(screen.getByTestId('client-save'));
      await device.release();
      await waitFor(() =>
        expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
      );
    } finally {
      device.restore();
    }
    await wait(200);
    expect(writes(r, '/client', 'POST')).toHaveLength(0);
    expect(await copies()).toHaveLength(1);
  });

  it('the client editor: a Salvar handled in a later turn after Cancelar, before the editor went, creates no client', async () => {
    const r = await openEditor('/clientes', 'client-new', 'client-name');
    fireEvent.changeText(screen.getByTestId('client-name'), 'Nova cliente');
    await waitFor(async () => expect(await copies()).toHaveLength(1));
    const cancel = within(screen.getByTestId('client-editor')).getByText('Cancelar');
    const save = screen.getByTestId('client-save');
    // The Salvar comes in a later turn, and React still has not shown that the editor went.
    await act(async () => {
      fireEvent.press(cancel);
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireEvent.press(save);
    });
    await waitFor(() =>
      expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
    );
    await wait(200);
    expect(writes(r, '/client', 'POST')).toHaveLength(0);
    await waitFor(async () => expect(await copies()).toHaveLength(0));
  });

  it('the client editor: once the person stays while closing waits, Salvar saves again', async () => {
    const r = await openEditor('/clientes', 'client-new', 'client-name');
    const device = holdDrafts();
    try {
      fireEvent.changeText(screen.getByTestId('client-name'), 'Nova');
      backdrop('client-editor');
      await screen.findByText(WAITING);
      expect(unavailable('client-save')).toBe(true);
      fireEvent.press(screen.getByTestId('leave-stay'));
      await waitFor(() => expect(screen.queryByText(WAITING)).toBeNull());
      await waitFor(() => expect(unavailable('client-save')).toBe(false));
      fireEvent.press(screen.getByTestId('client-save'));
      await device.release();
    } finally {
      device.restore();
    }
    await waitFor(() => expect(writes(r, '/client', 'POST')).toHaveLength(1));
  });

  it.each(editors.filter(([, , , editor]) => editor !== 'product-editor'))(
    '%s: while closing waits for what is typed, its actions are unavailable and send nothing',
    async (_, path, opener, editor, field) => {
      const save = `${editor === 'holiday-batch' ? 'holiday-batch' : editor.replace('-editor', '')}-save`;
      const r = await openEditor(path, opener, field);
      fireEvent.changeText(screen.getByTestId(field), 'Novo texto');
      expect(unavailable(save)).toBe(false);
      const before = sent(r).length;
      const device = holdDrafts();
      try {
        fireEvent.changeText(screen.getByTestId(field), 'Novo texto 2');
        backdrop(editor);
        await wait(50);
        expect(unavailable(save)).toBe(true);
        fireEvent.press(screen.getByTestId(save));
        await device.release();
        await waitFor(() =>
          expect(screen.queryByTestId(editor, { includeHiddenElements: true })).toBeNull(),
        );
      } finally {
        device.restore();
      }
      await wait(200);
      expect(sent(r).slice(before)).toEqual([]);
    },
  );

  it('the client editor: Cancelar discards what is typed and closes at once, even when it is not kept', async () => {
    await openEditor('/clientes', 'client-new', 'client-name');
    fireEvent.changeText(screen.getByTestId('client-name'), 'Primeiro');
    await waitFor(async () => expect(await copies()).toHaveLength(1));
    const failing = failDrafts();
    try {
      fireEvent.changeText(screen.getByTestId('client-name'), 'Segundo');
      await waitFor(() => expect(failing.attempts()).toBeGreaterThan(0));
      fireEvent.press(within(screen.getByTestId('client-editor')).getByText('Cancelar'));
      await waitFor(() =>
        expect(screen.queryByTestId('client-editor', { includeHiddenElements: true })).toBeNull(),
      );
      expect(screen.queryByText(ASKED)).toBeNull();
    } finally {
      failing.restore();
    }
    await waitFor(async () => expect(await copies()).toHaveLength(0));
  });
});
