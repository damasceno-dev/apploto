import { act, fireEvent, screen } from '@testing-library/react-native';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Dimensions, Modal, Platform, ScrollView, Text } from 'react-native';
import {
  Button,
  ConfirmDialog,
  FilterBar,
  FormField,
  Menu,
  Overlay,
  Select,
  SurfacePauseProvider,
  TextField,
  type SurfacePause,
} from '../../../src/ui';
import { DISMISS_MS, whenNoModal } from '../../../src/ui/overlay';
import { renderThemed, styleOf } from './support';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function DialogWithPicker({ onSave }: { onSave: () => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<string | null>(null);
  const trigger = useRef(null);
  return (
    <>
      <Button ref={trigger} label="Novo cliente" onPress={() => setOpen(true)} testID="open" />
      <Overlay
        visible={open}
        onDismiss={() => setOpen(false)}
        title="Novo cliente"
        returnFocus={trigger}
        testID="dialog"
        footer={<Button label="Salvar cliente" onPress={onSave} />}
      >
        <FormField label="Conta">
          <Select
            options={[
              { value: 'a', label: 'Terminal 1' },
              { value: 'b', label: 'Terminal 2' },
            ]}
            value={value}
            onValueChange={setValue}
            testID="pick"
          />
        </FormField>
      </Overlay>
    </>
  );
}

const modals = () => screen.UNSAFE_queryAllByType(Modal).filter((modal) => modal.props.visible);

test('a picker inside a dialog opens as an in-modal layer, never a second native modal', async () => {
  renderThemed(<DialogWithPicker onSave={jest.fn()} />);
  fireEvent.press(await screen.findByTestId('open'));
  expect(modals()).toHaveLength(1);
  fireEvent.press(screen.getByTestId('pick'));
  expect(modals()).toHaveLength(1);
  expect(screen.getByTestId('pick-option-b')).toBeTruthy();
  // Android back closes the topmost layer first, then the dialog.
  act(() => modals()[0]!.props.onRequestClose());
  expect(screen.queryByTestId('pick-option-b')).toBeNull();
  expect(modals()).toHaveLength(1);
  act(() => modals()[0]!.props.onRequestClose());
  expect(modals()).toHaveLength(0);
});

test('choosing inside the nested layer closes only the layer and keeps the dialog', async () => {
  renderThemed(<DialogWithPicker onSave={jest.fn()} />);
  fireEvent.press(await screen.findByTestId('open'));
  fireEvent.press(screen.getByTestId('pick'));
  fireEvent.press(screen.getByTestId('pick-option-b'));
  expect(modals()).toHaveLength(1);
  expect(screen.getByTestId('pick').props.accessibilityLabel).toBe('Conta, Terminal 2');
});

test('close button, backdrop and Android back use one dismissal path; focus returns to the trigger', async () => {
  const focus = jest
    .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
    .mockImplementation(() => undefined);
  // Focus is moved for screen-reader users only.
  const reader = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
  renderThemed(<DialogWithPicker onSave={jest.fn()} />);
  for (const dismiss of [
    () => fireEvent.press(screen.getByRole('button', { name: 'Fechar' })),
    () => fireEvent.press(screen.getByTestId('dialog-backdrop', { includeHiddenElements: true })),
    () => act(() => modals()[0]!.props.onRequestClose()),
  ]) {
    fireEvent.press(await screen.findByTestId('open'));
    expect(modals()).toHaveLength(1);
    focus.mockClear();
    dismiss();
    expect(modals()).toHaveLength(0);
    await act(async () => {
      jest.advanceTimersByTime(100);
    });
    // Let the screen-reader check resolve.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(focus).toHaveBeenCalled();
  }
  focus.mockRestore();
  reader.mockRestore();
});

test('a busy confirmation cannot be dismissed by back, backdrop or close; confirm names the object', async () => {
  const onDismiss = jest.fn();
  const onConfirm = jest.fn();
  renderThemed(
    <ConfirmDialog
      visible
      busy
      title="Cancelar esta transação?"
      consequence="A transação sai dos totais do dia."
      confirmLabel="Cancelar transação"
      busyLabel="Cancelando…"
      destructive
      onConfirm={onConfirm}
      onDismiss={onDismiss}
      testID="confirm"
    />,
  );
  expect(await screen.findByText('Cancelando…')).toBeTruthy();
  act(() => modals()[0]!.props.onRequestClose());
  fireEvent.press(screen.getByTestId('confirm-backdrop', { includeHiddenElements: true }));
  fireEvent.press(screen.getByRole('button', { name: 'Fechar' }));
  fireEvent.press(screen.getByRole('button', { name: 'Voltar' }));
  expect(onDismiss).not.toHaveBeenCalled();
  expect(onConfirm).not.toHaveBeenCalled();
  expect(screen.getByText('A transação sai dos totais do dia.')).toBeTruthy();
});

test('the first meaningful field receives focus on open', async () => {
  const focus = jest
    .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
    .mockImplementation(() => undefined);
  function Form() {
    const field = useRef(null);
    const [value, setValue] = useState('');
    return (
      <Overlay visible onDismiss={() => undefined} title="Motivo" initialFocus={field}>
        <FormField label="Motivo">
          <TextField ref={field} value={value} onChangeText={setValue} testID="reason" />
        </FormField>
      </Overlay>
    );
  }
  renderThemed(<Form />);
  await screen.findByTestId('reason');
  act(() => jest.advanceTimersByTime(100));
  // The target is the field's imperative handle (its own focus), not the dialog title, and no
  // accessibility event is sent to a non-host handle.
  expect(focus).not.toHaveBeenCalled();
  expect(screen.getByTestId('reason')).toBeTruthy();
  focus.mockRestore();
});

test('menu: mode items are radios, unavailable items stay readable with a reason, selection closes it', async () => {
  const onLeave = jest.fn();
  const onPlatform = jest.fn();
  renderThemed(
    <Menu
      testID="menu"
      triggerLabel="Ana"
      title="Conta"
      groups={[
        {
          heading: 'Modo',
          items: [{ key: 'g', label: 'Gestão', kind: 'radio', checked: true, onSelect: jest.fn() }],
        },
        {
          items: [
            {
              key: 'p',
              label: 'Plataforma',
              kind: 'link',
              unavailableReason: 'Disponível apenas para operadores da plataforma',
              onSelect: onPlatform,
            },
            { key: 's', label: 'Sair', onSelect: onLeave },
          ],
        },
      ]}
    />,
  );
  fireEvent.press(await screen.findByTestId('menu'));
  expect(screen.getByRole('radio', { name: 'Gestão' }).props.accessibilityState.checked).toBe(true);
  const platform = screen.getByRole('link', { name: 'Plataforma' });
  expect(platform.props.accessibilityHint).toBe('Disponível apenas para operadores da plataforma');
  fireEvent.press(platform);
  expect(onPlatform).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole('menuitem', { name: 'Sair' }));
  expect(onLeave).toHaveBeenCalled();
  expect(modals()).toHaveLength(0);
});

test('a filter bar inside a dialog renders its fields inline instead of a second sheet', async () => {
  renderThemed(
    <Overlay visible onDismiss={() => undefined} title="Filtros">
      <FilterBar
        title="Filtros de transações"
        appliedSummary={['padrão — hoje']}
        activeCount={0}
        onApply={jest.fn()}
      >
        <TextField
          value=""
          onChangeText={() => undefined}
          accessibilityLabel="Cliente"
          testID="inline-field"
        />
      </FilterBar>
    </Overlay>,
  );
  expect(await screen.findByTestId('inline-field')).toBeTruthy();
  expect(screen.queryByText(/Filtros \(/)).toBeNull();
  expect(modals()).toHaveLength(1);
});

describe('Overlay with an open keyboard', () => {
  test('a dialog fits in the space above a keyboard that is open', async () => {
    const { Keyboard } = jest.requireActual('react-native') as typeof import('react-native');
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
    const metrics = jest.spyOn(Keyboard, 'metrics').mockReturnValue(undefined);
    try {
      const first = renderThemed(<DialogWithPicker onSave={() => undefined} />);
      fireEvent.press(await screen.findByTestId('open'));
      const closed = styleOf(screen.getByTestId('dialog')).maxHeight as number;
      first.unmount();
      visible.mockReturnValue(true);
      metrics.mockReturnValue({ height: 320, width: 375, screenX: 0, screenY: 492 });
      renderThemed(<DialogWithPicker onSave={() => undefined} />);
      fireEvent.press(await screen.findByTestId('open'));
      // The keyboard replaces the bottom safe-area inset it covers (34 pt in the test frame).
      expect(styleOf(screen.getByTestId('dialog')).maxHeight).toBe(closed - 320 + 34);
    } finally {
      visible.mockRestore();
      metrics.mockRestore();
    }
  });
  test('a bottom sheet sits on top of an open keyboard, not behind it', async () => {
    const { Keyboard } = jest.requireActual('react-native') as typeof import('react-native');
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    const metrics = jest
      .spyOn(Keyboard, 'metrics')
      .mockReturnValue({ height: 320, width: 375, screenX: 0, screenY: 492 });
    try {
      renderThemed(
        <Overlay
          visible
          variant="bottom-sheet"
          title="Lista"
          testID="sheet"
          onDismiss={() => undefined}
        >
          <Text>Opção</Text>
        </Overlay>,
      );
      expect(styleOf(await screen.findByTestId('sheet')).bottom).toBe(320);
    } finally {
      visible.mockRestore();
      metrics.mockRestore();
    }
  });
});

describe('a surface with little room', () => {
  // A 375 × 667 window at a 2.643 text size leaves this frame 554 points: three lines of body text
  // are 24 × 2.643 × 3 = 190, so a title and actions taller than 364 do not stay fixed.
  const window = Dimensions.get('window');
  const compact = { width: 375, height: 667, scale: 2, fontScale: 2.643 };
  const resize = (next: typeof compact) => act(() => Dimensions.set({ window: next }));
  beforeEach(() => Dimensions.set({ window: compact }));
  afterEach(() => resize(window as typeof compact));

  const measured = (id: string, height: number) =>
    fireEvent(screen.getByTestId(id), 'layout', { nativeEvent: { layout: { height } } });
  const scroll = () => screen.UNSAFE_getByType(ScrollView);
  const scrolls = (text: string) => scroll().findAllByProps({ children: text }).length > 0;

  function Lock({ reason = false }: { reason?: boolean }) {
    const [note, setNote] = useState('');
    return (
      <ConfirmDialog
        visible
        title="Bloquear agosto de 2026?"
        consequence="Depois do bloqueio nada muda."
        confirmLabel="Bloquear mês"
        confirmDisabled={reason}
        confirmDisabledReason="Marque a confirmação."
        onConfirm={() => undefined}
        onDismiss={() => undefined}
        testID="lock"
      >
        <TextField value={note} onChangeText={setNote} testID="note" accessibilityLabel="Nota" />
      </ConfirmDialog>
    );
  }

  test('the title and the actions scroll with the body when they leave it less than three lines', async () => {
    renderThemed(<Lock />);
    await screen.findByTestId('lock');
    measured('lock-title', 222);
    expect(scrolls('Bloquear agosto de 2026?')).toBe(false);
    expect(scrolls('Voltar')).toBe(false);
    measured('lock-actions', 366);
    expect(scrolls('Bloquear agosto de 2026?')).toBe(true);
    expect(scrolls('Voltar')).toBe(true);
    // The same parts, once each, and still operable.
    expect(screen.getAllByText('Bloquear agosto de 2026?')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Voltar' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Fechar' })).toHaveLength(1);
  });

  test('they stay fixed while the body keeps its three lines', async () => {
    renderThemed(<Lock />);
    await screen.findByTestId('lock');
    measured('lock-title', 154);
    measured('lock-actions', 209);
    expect(scrolls('Bloquear agosto de 2026?')).toBe(false);
    expect(scrolls('Voltar')).toBe(false);
    expect(scrolls('Depois do bloqueio nada muda.')).toBe(true);
  });

  test('a field in the body keeps its text and is not rebuilt when the parts move', async () => {
    renderThemed(<Lock />);
    fireEvent.changeText(await screen.findByTestId('note'), 'conferido');
    const field = screen.getByTestId('note');
    measured('lock-title', 222);
    measured('lock-actions', 366);
    expect(scrolls('Voltar')).toBe(true);
    expect(screen.getByTestId('note')).toBe(field);
    expect(screen.getByTestId('note').props.value).toBe('conferido');
  });

  test('actions that get shorter do not move back under the person’s finger; another window decides again', async () => {
    const view = renderThemed(<Lock reason />);
    await screen.findByTestId('lock');
    measured('lock-title', 222);
    measured('lock-actions', 366);
    expect(scrolls('Voltar')).toBe(true);
    view.rerenderThemed(<Lock />);
    measured('lock-actions', 140);
    expect(scrolls('Voltar')).toBe(true);
    resize({ ...compact, fontScale: 1 });
    measured('lock-title', 80);
    measured('lock-actions', 140);
    expect(scrolls('Voltar')).toBe(false);
  });

  test('over an open keyboard the same rule applies to the room that is left', async () => {
    const { Keyboard } = jest.requireActual('react-native') as typeof import('react-native');
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    const metrics = jest
      .spyOn(Keyboard, 'metrics')
      .mockReturnValue({ height: 260, width: 375, screenX: 0, screenY: 407 });
    try {
      renderThemed(<Lock />);
      await screen.findByTestId('lock');
      measured('lock-title', 80);
      expect(scrolls('Voltar')).toBe(false);
      measured('lock-actions', 140);
      expect(scrolls('Voltar')).toBe(true);
    } finally {
      visible.mockRestore();
      metrics.mockRestore();
    }
  });

  test('the body keeps three lines, no fewer: two and a half are too few', async () => {
    renderThemed(<Lock />);
    await screen.findByTestId('lock');
    measured('lock-title', 200);
    measured('lock-actions', 195);
    expect(scrolls('Voltar')).toBe(true);
  });

  test('a search field above the list never moves (its keyboard would close) and takes its room', async () => {
    renderThemed(
      <Overlay
        visible
        variant="bottom-sheet"
        title="Produtos"
        testID="sheet"
        onDismiss={() => undefined}
        pinned={
          <TextField
            value=""
            onChangeText={() => undefined}
            testID="search"
            accessibilityLabel="Busca"
          />
        }
        footer={<Button label="Aplicar" onPress={() => undefined} />}
      >
        <Text>Opção</Text>
      </Overlay>,
    );
    // A sheet has nine tenths of the window, less the bottom inset: 566 points here.
    const field = await screen.findByTestId('search');
    measured('sheet-title', 150);
    measured('sheet-actions', 140);
    expect(scrolls('Aplicar')).toBe(false);
    measured('sheet-pinned', 90);
    expect(scrolls('Aplicar')).toBe(true);
    expect(scrolls('Produtos')).toBe(false);
    expect(screen.getByTestId('search')).toBe(field);
  });

  test('a sheet is measured against its own height, not the whole window', async () => {
    renderThemed(
      <Overlay
        visible
        variant="bottom-sheet"
        title="Filtros"
        testID="sheet"
        onDismiss={() => undefined}
        footer={<Button label="Aplicar" onPress={() => undefined} />}
      >
        <Text>Opção</Text>
      </Overlay>,
    );
    await screen.findByTestId('sheet');
    measured('sheet-title', 160);
    measured('sheet-actions', 230);
    expect(scrolls('Aplicar')).toBe(true);
  });

  test('a title that moved while the dialog was opening is the one a screen reader lands on; later it is not refocused', async () => {
    const focus = jest
      .spyOn(AccessibilityInfo, 'sendAccessibilityEvent')
      .mockImplementation(() => undefined);
    const reader = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
    const settle = async (ms: number) => {
      await act(async () => {
        jest.advanceTimersByTime(ms);
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    };
    try {
      renderThemed(<Lock />);
      await screen.findByTestId('lock');
      await settle(100);
      expect(focus).toHaveBeenCalledTimes(1);
      measured('lock-title', 222);
      measured('lock-actions', 366);
      await settle(100);
      expect(focus).toHaveBeenCalledTimes(2);
      screen.unmount();
      focus.mockClear();
      renderThemed(<Lock />);
      await screen.findByTestId('lock');
      await settle(1100);
      expect(focus).toHaveBeenCalledTimes(1);
      measured('lock-title', 222);
      measured('lock-actions', 366);
      await settle(1100);
      expect(scrolls('Voltar')).toBe(true);
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      focus.mockRestore();
      reader.mockRestore();
    }
  });
});

describe('a paused session', () => {
  let pause: (next: SurfacePause) => void = () => undefined;
  const dismissed = jest.fn();
  const saved = jest.fn();
  function Paused() {
    const [state, setState] = useState<SurfacePause>(null);
    useEffect(() => {
      pause = setState;
    }, []);
    const [name, setName] = useState('');
    const [open, setOpen] = useState(true);
    return (
      <SurfacePauseProvider value={state}>
        <Overlay
          visible={open}
          title="Novo cliente"
          testID="dialog"
          onDismiss={() => {
            dismissed();
            setOpen(false);
          }}
          footer={<Button label="Salvar cliente" onPress={saved} />}
        >
          <FormField label="Nome">
            <TextField testID="name" value={name} onChangeText={setName} />
          </FormField>
        </Overlay>
      </SurfacePauseProvider>
    );
  }
  const field = () => screen.getByTestId('name', { includeHiddenElements: true });
  beforeEach(() => {
    dismissed.mockClear();
    saved.mockClear();
  });

  it('that is only being verified keeps the dialog open under a cover, and its field', async () => {
    renderThemed(<Paused />);
    fireEvent.changeText(await screen.findByTestId('name'), 'Ana');
    const before = field();
    expect(screen.getByTestId('surface-content').props.collapsable).toBe(false);
    act(() => pause('verifying'));
    // The same field, still mounted and editable: it keeps the keyboard, and what is typed arrives.
    expect(field()).toBe(before);
    expect(field().props.editable ?? true).toBe(true);
    fireEvent.changeText(field(), 'Ana Maria');
    // Nothing of it is shown or reachable: not by touch, by a reader or by Android back.
    expect(modals()).toHaveLength(1);
    expect(screen.getByTestId('surface-session-pause')).toBeTruthy();
    expect(screen.queryByTestId('name')).toBeNull();
    expect(screen.queryByText('Salvar cliente')).toBeNull();
    // Hidden by itself too, not only by the cover being modal: Android reads the whole window.
    expect(
      screen.getByTestId('surface-content', { includeHiddenElements: true }).props,
    ).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
      // Its place in the native tree does not depend on that: moved, the field would lose the keyboard.
      collapsable: false,
    });
    expect(styleOf(screen.getByTestId('surface-session-pause'))).toMatchObject({
      position: 'absolute',
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
    });
    act(() => modals()[0]!.props.onRequestClose());
    expect(dismissed).not.toHaveBeenCalled();
    act(() => pause(null));
    expect(screen.queryByTestId('surface-session-pause')).toBeNull();
    expect(screen.getByTestId('name').props.value).toBe('Ana Maria');
    expect(saved).not.toHaveBeenCalled();
  });

  it('that waits for the person puts the dialog away, and brings it back as it was', async () => {
    renderThemed(<Paused />);
    fireEvent.changeText(await screen.findByTestId('name'), 'Ana');
    act(() => pause('waiting'));
    expect(modals()).toHaveLength(0);
    act(() => pause(null));
    expect(modals()).toHaveLength(1);
    expect(screen.getByTestId('name').props.value).toBe('Ana');
    expect(dismissed).not.toHaveBeenCalled();
  });
});

describe('a surface the app shows on its own waits for the modal on screen', () => {
  // A dialog shown again takes the reader's focus to its title (no reader here).
  let reader: jest.SpyInstance;
  beforeEach(() => {
    reader = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
  });
  afterEach(() => reader.mockRestore());
  function Sheet({ visible }: { visible: boolean }) {
    return (
      <Overlay visible={visible} title="Sua conta" testID="sheet" onDismiss={() => undefined}>
        <Text>Conta</Text>
      </Overlay>
    );
  }
  /** Whether nothing is on screen any more, as `whenNoModal` says. */
  const free = () => {
    const state = { done: false };
    void whenNoModal().then(() => {
      state.done = true;
    });
    return state;
  };
  const settle = () => act(async () => undefined);

  it('with none on screen: at once', async () => {
    const waiting = free();
    await settle();
    expect(waiting.done).toBe(true);
  });

  it('on iOS, until the modal hidden meanwhile says its dismissal ended', async () => {
    const view = renderThemed(<Sheet visible />);
    await screen.findByText('Conta');
    const waiting = free();
    await settle();
    expect(waiting.done).toBe(false);
    view.rerenderThemed(<Sheet visible={false} />);
    await act(async () => {
      jest.advanceTimersByTime(DISMISS_MS / 2);
    });
    expect(waiting.done).toBe(false);
    act(() => screen.UNSAFE_getByType(Modal).props.onDismiss());
    await settle();
    expect(waiting.done).toBe(true);
  });

  it('on iOS, a dismissal that never says it ended counts as ended after DISMISS_MS', async () => {
    const view = renderThemed(<Sheet visible />);
    await screen.findByText('Conta');
    const waiting = free();
    view.rerenderThemed(<Sheet visible={false} />);
    await act(async () => {
      jest.advanceTimersByTime(DISMISS_MS - 1);
    });
    expect(waiting.done).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    await settle();
    expect(waiting.done).toBe(true);
  });

  it('on iOS, a modal shown again before its dismissal ended is still on screen', async () => {
    const view = renderThemed(<Sheet visible />);
    await screen.findByText('Conta');
    view.rerenderThemed(<Sheet visible={false} />);
    view.rerenderThemed(<Sheet visible />);
    const waiting = free();
    // The first dismissal's end arrives late: it does not count for the modal shown again.
    act(() => screen.UNSAFE_getByType(Modal).props.onDismiss());
    await act(async () => {
      jest.advanceTimersByTime(DISMISS_MS * 2);
    });
    expect(waiting.done).toBe(false);
  });

  it('on Android, as soon as the modal is hidden', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      const view = renderThemed(<Sheet visible />);
      await screen.findByText('Conta');
      const waiting = free();
      await settle();
      expect(waiting.done).toBe(false);
      view.rerenderThemed(<Sheet visible={false} />);
      await settle();
      expect(waiting.done).toBe(true);
    } finally {
      os.restore();
    }
  });

  it('when the modal leaves the screen altogether', async () => {
    const view = renderThemed(<Sheet visible />);
    await screen.findByText('Conta');
    const waiting = free();
    view.unmount();
    await settle();
    expect(waiting.done).toBe(true);
  });
});

describe('a dialog or sheet takes one answer per state it showed', () => {
  /** A confirmation as a screen holds it: answered by a dismissal, it closes. */
  function Confirmation({ onConfirm }: { onConfirm: () => void }) {
    const [open, setOpen] = useState(true);
    return (
      <ConfirmDialog
        visible={open}
        title="Excluir este lançamento?"
        consequence="O lançamento sai dos totais do dia."
        confirmLabel="Excluir lançamento"
        destructive
        onConfirm={onConfirm}
        onDismiss={() => setOpen(false)}
        testID="confirm"
      />
    );
  }
  /** A confirmation whose confirm starts the write: it shows busy once React renders it. */
  function Writing({ onConfirm, onDismiss }: { onConfirm: () => void; onDismiss: () => void }) {
    const [busy, setBusy] = useState(false);
    return (
      <ConfirmDialog
        visible
        busy={busy}
        title="Excluir este lançamento?"
        consequence="O lançamento sai dos totais do dia."
        confirmLabel="Excluir lançamento"
        busyLabel="Excluindo…"
        destructive
        onConfirm={() => {
          onConfirm();
          setBusy(true);
        }}
        onDismiss={onDismiss}
        testID="confirm"
      />
    );
  }

  it.each([
    ['Voltar', () => fireEvent.press(screen.getByRole('button', { name: 'Voltar' }))],
    ['the close button', () => fireEvent.press(screen.getByRole('button', { name: 'Fechar' }))],
    [
      'the backdrop',
      () =>
        fireEvent.press(screen.getByTestId('confirm-backdrop', { includeHiddenElements: true })),
    ],
    ['Android back', () => modals()[0]!.props.onRequestClose()],
  ])(
    'a confirm handled after %s, before the confirmation went, confirms nothing',
    async (_, dismiss) => {
      const onConfirm = jest.fn();
      renderThemed(<Confirmation onConfirm={onConfirm} />);
      const confirm = await screen.findByTestId('confirm-confirm');
      // Both touches are handled in one turn, before React shows what the first one did.
      act(() => {
        dismiss();
        fireEvent.press(confirm);
      });
      expect(onConfirm).not.toHaveBeenCalled();
      expect(modals()).toHaveLength(0);
    },
  );

  it('a confirm handled twice in one turn confirms once', async () => {
    const onConfirm = jest.fn();
    renderThemed(<Writing onConfirm={onConfirm} onDismiss={jest.fn()} />);
    const confirm = await screen.findByTestId('confirm-confirm');
    act(() => {
      fireEvent.press(confirm);
      fireEvent.press(confirm);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Excluindo…')).toBeTruthy();
  });

  it('a dismissal handled after the confirm, before the confirmation showed the write, leaves it open and busy', async () => {
    const onConfirm = jest.fn();
    const onDismiss = jest.fn();
    renderThemed(<Writing onConfirm={onConfirm} onDismiss={onDismiss} />);
    const confirm = await screen.findByTestId('confirm-confirm');
    const back = screen.getByRole('button', { name: 'Voltar' });
    act(() => {
      fireEvent.press(confirm);
      fireEvent.press(back);
      modals()[0]!.props.onRequestClose();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(await screen.findByText('Excluindo…')).toBeTruthy();
  });

  it('a Salvar handled after Cancelar, before the sheet went, saves nothing', async () => {
    const onSave = jest.fn();
    function Editor() {
      const [open, setOpen] = useState(true);
      return (
        <Overlay
          visible={open}
          variant="bottom-sheet"
          title="Editar conta"
          onDismiss={() => setOpen(false)}
          testID="editor"
          footer={
            <>
              <Button label="Salvar" onPress={onSave} testID="editor-save" />
              <Button label="Cancelar" onPress={() => setOpen(false)} testID="editor-cancel" />
            </>
          }
        >
          <Text>Conta Terminal 1</Text>
        </Overlay>
      );
    }
    renderThemed(<Editor />);
    const save = await screen.findByTestId('editor-save');
    const cancel = screen.getByTestId('editor-cancel');
    act(() => {
      fireEvent.press(cancel);
      fireEvent.press(save);
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(modals()).toHaveLength(0);
  });

  it('once it showed what an answer did, it takes the next one: a confirm that failed can be confirmed again', async () => {
    const onConfirm = jest.fn();
    function Failing() {
      const [failed, setFailed] = useState(0);
      return (
        <ConfirmDialog
          visible
          title="Excluir este lançamento?"
          consequence="O lançamento sai dos totais do dia."
          confirmLabel="Excluir lançamento"
          onConfirm={() => {
            onConfirm();
            setFailed((times) => times + 1);
          }}
          onDismiss={jest.fn()}
          testID="confirm"
        >
          {failed ? <Text>Não foi possível excluir.</Text> : null}
        </ConfirmDialog>
      );
    }
    renderThemed(<Failing />);
    fireEvent.press(await screen.findByTestId('confirm-confirm'));
    expect(await screen.findByText('Não foi possível excluir.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('confirm-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('an answer that changes nothing on it leaves it taking the next: taking one renders it', async () => {
    const onConfirm = jest.fn();
    renderThemed(
      <ConfirmDialog
        visible
        title="Excluir este lançamento?"
        consequence="O lançamento sai dos totais do dia."
        confirmLabel="Excluir lançamento"
        onConfirm={onConfirm}
        onDismiss={jest.fn()}
        testID="confirm"
      />,
    );
    const confirm = await screen.findByTestId('confirm-confirm');
    // No timer runs between the two: the surface renders after the first answer, and takes the next.
    fireEvent.press(confirm);
    fireEvent.press(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  /** A sheet with a form's actions: Salvar, and Cancelar, which closes it. */
  function Editor({
    onSave,
    onDismiss,
  }: {
    onSave: () => void;
    onDismiss?: (close: () => void) => void | PromiseLike<unknown>;
  }) {
    const [open, setOpen] = useState(true);
    return (
      <Overlay
        visible={open}
        variant="bottom-sheet"
        title="Editar conta"
        onDismiss={() => (onDismiss ? onDismiss(() => setOpen(false)) : setOpen(false))}
        testID="editor"
        footer={
          <>
            <Button label="Salvar" onPress={onSave} testID="editor-save" />
            <Button label="Cancelar" onPress={() => setOpen(false)} testID="editor-cancel" />
          </>
        }
      >
        <Text>Conta Terminal 1</Text>
      </Overlay>
    );
  }
  const backdrop = () =>
    fireEvent.press(screen.getByTestId('editor-backdrop', { includeHiddenElements: true }));
  const unavailable = (testID: string) =>
    screen.getByTestId(testID).props.accessibilityState?.disabled === true;

  it('a Salvar handled in a later turn after Cancelar, before the sheet went, saves nothing', async () => {
    const onSave = jest.fn();
    renderThemed(<Editor onSave={onSave} />);
    const save = await screen.findByTestId('editor-save');
    const cancel = screen.getByTestId('editor-cancel');
    // The Salvar comes in a later turn (the timers due by then ran), and React still has not shown
    // that the sheet went.
    act(() => {
      fireEvent.press(cancel);
      jest.advanceTimersByTime(0);
      fireEvent.press(save);
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(modals()).toHaveLength(0);
  });

  it('a dismissal that waits takes no answer until it ended: its actions show as unavailable, and work again once the person stays', async () => {
    const onSave = jest.fn();
    let decide: ((close: boolean) => void) | null = null;
    renderThemed(
      <Editor
        onSave={onSave}
        // Closing waits (what is typed is being kept, or the person is asked).
        onDismiss={(close) =>
          new Promise<void>((resolve) => {
            decide = (closing) => {
              if (closing) close();
              resolve();
            };
          })
        }
      />,
    );
    const save = await screen.findByTestId('editor-save');
    // A Salvar in a later turn, before the sheet showed that it waits, is not taken.
    act(() => {
      backdrop();
      jest.advanceTimersByTime(0);
      fireEvent.press(save);
    });
    expect(decide).not.toBeNull();
    // Once it shows that it waits: Salvar and Cancelar are unavailable, and take nothing.
    expect(unavailable('editor-save')).toBe(true);
    expect(unavailable('editor-cancel')).toBe(true);
    fireEvent.press(screen.getByTestId('editor-save'));
    fireEvent.press(screen.getByTestId('editor-cancel'));
    backdrop();
    expect(onSave).not.toHaveBeenCalled();
    expect(modals()).toHaveLength(1);
    // The person stays: once it showed that, it takes answers again.
    await act(async () => decide!(false));
    expect(unavailable('editor-save')).toBe(false);
    fireEvent.press(screen.getByTestId('editor-save'));
    expect(onSave).toHaveBeenCalledTimes(1);
    // And a dismissal that ends closing it closes it.
    backdrop();
    await act(async () => decide!(true));
    expect(modals()).toHaveLength(0);
  });

  it('what its body holds is not an answer: two of its keys handled in one turn both count', async () => {
    function Keys() {
      const [typed, setTyped] = useState('');
      return (
        <Overlay
          visible
          title="Conta"
          onDismiss={jest.fn()}
          footer={<Button label="Usar" onPress={jest.fn()} />}
        >
          <Button label="1" onPress={() => setTyped((now) => now + '1')} testID="key-1" />
          <Button label="2" onPress={() => setTyped((now) => now + '2')} testID="key-2" />
          <Text testID="typed">{typed}</Text>
        </Overlay>
      );
    }
    renderThemed(<Keys />);
    const one = await screen.findByTestId('key-1');
    const two = screen.getByTestId('key-2');
    act(() => {
      fireEvent.press(one);
      fireEvent.press(two);
    });
    expect(screen.getByTestId('typed').props.children).toBe('12');
  });
});
