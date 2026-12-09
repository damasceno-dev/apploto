import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/provider';
import { layer, radius, shadowStyle, spacing, textStyle } from '@/theme/style';
import { AnswersProvider, isPending, useOneAnswer, type Answers } from './answers';
import { Button } from './button';
import { Skeleton } from './layout';
import { useKeyboardHeight } from './screen';
import { AppText, Glyph, moveFocusTo } from './text';

export type OverlayVariant = 'dialog' | 'confirmation' | 'drawer' | 'bottom-sheet';

interface Layer {
  readonly element: ReactElement;
  readonly dismiss: () => void;
  readonly busy: boolean;
}

/**
 * Layers opened inside one native modal (a picker inside a dialog) render in that modal's outlet
 * instead of a second native modal, so there is one modal trap and Android back closes the topmost
 * layer first. The store lives outside React state: a nested layer updating itself re-renders only
 * the outlet, never the dialog that contains its trigger.
 */
class LayerStore {
  private layers: { id: string; layer: Layer }[] = [];
  private listeners = new Set<() => void>();
  private snapshot: readonly { id: string; layer: Layer }[] = [];
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  get = () => this.snapshot;
  set(id: string, value: Layer | null) {
    const index = this.layers.findIndex((entry) => entry.id === id);
    if (value === null) {
      if (index < 0) return;
      this.layers.splice(index, 1);
    } else if (index < 0) this.layers.push({ id, layer: value });
    else this.layers[index] = { id, layer: value };
    this.snapshot = [...this.layers];
    this.listeners.forEach((listener) => listener());
  }
  /** Android back / escape: the topmost layer first. Returns false when no layer is open. */
  dismissTop(): boolean {
    const top = this.layers.at(-1);
    if (!top) return false;
    if (!top.layer.busy) top.layer.dismiss();
    return true;
  }
}

const LayerHostContext = createContext<LayerStore | null>(null);

/**
 * What a paused session does to every open surface. While it is only being verified (a renewal) the
 * surface stays open under an opaque cover: closing it would take the keyboard from the field in
 * use, and what is typed meanwhile would be lost. A session that waits for the person puts the
 * surface away until it is verified: the button that does it is on the screen behind.
 */
export type SurfacePause = 'verifying' | 'waiting' | null;
const SurfacePauseContext = createContext<SurfacePause>(null);
export const SurfacePauseProvider = SurfacePauseContext.Provider;

/** Takes every touch and hides what the surface shows; the field in use keeps the keyboard. */
function SurfaceCover() {
  const { colors } = useTheme();
  return (
    <View
      testID="surface-session-pause"
      accessibilityViewIsModal
      aria-modal
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: layer.toast,
        backgroundColor: colors.sem.background,
        padding: spacing.inset.panel,
        gap: spacing.stack.md,
        justifyContent: 'center',
      }}
    >
      <AppText variant="section-title">Verificando sessão…</AppText>
      <Skeleton label="Verificando seu acesso…" />
    </View>
  );
}

/** True inside a dialog or sheet: pickers and menus then open as in-modal layers. */
export function useInsideOverlay() {
  return useContext(LayerHostContext) !== null;
}

function LayerOutlet({ store }: { readonly store: LayerStore }) {
  const layers = useSyncExternalStore(store.subscribe, store.get, store.get);
  return (
    <>
      {layers.map(({ id, layer: entry }, index) => (
        <View
          key={id}
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: layer.popover + index,
          }}
          // Only the topmost layer is reachable by assistive tech.
          importantForAccessibility={index === layers.length - 1 ? 'auto' : 'no-hide-descendants'}
          accessibilityElementsHidden={index !== layers.length - 1}
        >
          {entry.element}
        </View>
      ))}
    </>
  );
}

function HiddenWhileLayered({
  store,
  children,
}: {
  readonly store: LayerStore;
  readonly children: ReactNode;
}) {
  const layers = useSyncExternalStore(store.subscribe, store.get, store.get);
  const hidden = layers.length > 0;
  return (
    <View
      // Always a place of its own in the native tree (see `surface-content`).
      collapsable={false}
      style={{ flex: 1 }}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={hidden}
    >
      {children}
    </View>
  );
}

export interface OverlayProps {
  readonly visible: boolean;
  /**
   * Close button, backdrop tap, Android back and the sheet swipe all call this one path. A dismissal
   * that returns a promise is under way until it ends (a form closing once what is typed there is
   * kept): the surface takes no answer meanwhile, and its actions show as unavailable.
   */
  readonly onDismiss: () => void | PromiseLike<unknown>;
  readonly title: string;
  readonly variant?: OverlayVariant;
  /** A write is in flight: nothing dismisses the surface. */
  readonly busy?: boolean;
  /** Consequence text announced with the title (confirmations). */
  readonly description?: string;
  readonly footer?: ReactNode;
  /** Pinned above the scrolling body (a picker's search field). */
  readonly pinned?: ReactNode;
  readonly children?: ReactNode;
  /** First meaningful element (a form's first field); the title otherwise. */
  readonly initialFocus?: RefObject<{ focus?: () => void } | null>;
  /** The trigger; focus returns to it on close (or to `fallbackFocus` if it is gone). */
  readonly returnFocus?: RefObject<{ focus?: () => void } | null>;
  readonly testID?: string;
}

/** Dialog, confirmation, drawer and bottom sheet (modal-sheet.md). */
export function Overlay(props: OverlayProps) {
  const parent = useContext(LayerHostContext);
  const id = useId();
  const { visible, busy = false } = props;
  const wasVisible = useRef(false);
  const { returnFocus } = props;
  // One answer per state it showed (see `useOneAnswer`): its dismissal, whichever way it comes, and
  // the actions of its footer.
  const answers = useOneAnswer();
  const onDismiss = () => {
    if (!answers.take()) return;
    const ending: unknown = props.onDismiss();
    // A dismissal that waits takes every answer until it ended: none acts on a surface on its way out.
    if (isPending(ending)) answers.hold(ending);
  };

  useEffect(() => {
    const closed = wasVisible.current && !visible;
    wasVisible.current = visible;
    if (!closed) return undefined;
    // Restore focus to the trigger after the native modal has gone.
    const timer = setTimeout(() => moveFocusTo(returnFocus?.current), 50);
    return () => clearTimeout(timer);
  }, [visible, returnFocus]);

  if (parent !== null)
    return (
      <NestedLayer {...props} onDismiss={onDismiss} answers={answers} store={parent} id={id} />
    );
  return <TopLevelModal {...props} busy={busy} onDismiss={onDismiss} answers={answers} />;
}

/** What the surface of an overlay takes besides its props: the answers it takes (see `Overlay`). */
type SurfaceProps = OverlayProps & { readonly answers: Answers };

function NestedLayer({
  store,
  id,
  ...props
}: SurfaceProps & { readonly store: LayerStore; readonly id: string }) {
  const element = <Surface {...props} nested />;
  useLayoutEffect(() => {
    store.set(
      id,
      props.visible ? { element, dismiss: props.onDismiss, busy: props.busy ?? false } : null,
    );
  });
  useLayoutEffect(() => () => store.set(id, null), [store, id]);
  return null;
}

/**
 * Top-level modals on screen, each from when it is shown until its dismissal ended. iOS presents one
 * modal at a time from the app's root: one asked for while another is on screen or still closing does
 * not show.
 */
const onScreen = new Set<object>();
const noneOnScreen = new Set<() => void>();
const offScreen = (token: object) => {
  if (!onScreen.delete(token) || onScreen.size > 0) return;
  [...noneOnScreen].forEach((hear) => hear());
};
/** A dismissal that never reports its end (iOS `onDismiss`) counts as ended after this long. */
export const DISMISS_MS = 1000;
/**
 * Resolves once no top-level modal is on screen or closing: a surface that is not opened by a touch on
 * a screen (one the app shows on its own) waits for this before it is shown.
 */
export function whenNoModal(): Promise<void> {
  if (onScreen.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const hear = () => {
      noneOnScreen.delete(hear);
      resolve();
    };
    noneOnScreen.add(hear);
  });
}

function TopLevelModal(props: SurfaceProps & { readonly busy: boolean }) {
  const store = useMemo(() => new LayerStore(), []);
  const { reducedMotion } = useTheme();
  const pause = useContext(SurfacePauseContext);
  const covered = pause === 'verifying';
  const animation = reducedMotion ? 'none' : props.variant === 'bottom-sheet' ? 'slide' : 'fade';
  const shown = props.visible && pause !== 'waiting';
  const token = useMemo(() => ({}), []);
  const showing = useRef(shown);
  useEffect(() => {
    showing.current = shown;
    if (shown) {
      onScreen.add(token);
      return undefined;
    }
    if (!onScreen.has(token)) return undefined;
    // Android closes it at once; iOS ends its dismissal later and says so (`onDismiss`).
    if (Platform.OS !== 'ios') {
      offScreen(token);
      return undefined;
    }
    const timer = setTimeout(() => offScreen(token), DISMISS_MS);
    return () => clearTimeout(timer);
  }, [shown, token]);
  useEffect(() => () => offScreen(token), [token]);
  return (
    <Modal
      visible={shown}
      transparent
      animationType={animation}
      statusBarTranslucent
      navigationBarTranslucent
      onDismiss={() => {
        if (!showing.current) offScreen(token);
      }}
      onRequestClose={() => {
        if (covered || store.dismissTop()) return;
        if (!props.busy) props.onDismiss();
      }}
      supportedOrientations={['portrait', 'landscape']}
    >
      <LayerHostContext.Provider value={store}>
        {/* A view that hides its content from a reader is a place of its own in the native tree; one
            that hides nothing may have none. Moved from one to the other under the cover, the field in
            use loses the keyboard, and what is typed is lost: this view always has its place. */}
        <View
          testID="surface-content"
          collapsable={false}
          style={{ flex: 1 }}
          importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}
          accessibilityElementsHidden={covered}
        >
          <HiddenWhileLayered store={store}>
            <Surface {...props} />
          </HiddenWhileLayered>
          <LayerOutlet store={store} />
        </View>
        {covered ? <SurfaceCover /> : null}
      </LayerHostContext.Provider>
    </Modal>
  );
}

/** Lines of body text a surface keeps in view between its fixed title and actions. */
const BODY_LINES = 3;
/** While a surface opens, its title may still move (its parts have just been measured). */
const OPENING_MS = 1000;
type FixedPart = 'title' | 'pinned' | 'actions';

/**
 * True when the title and the actions must scroll with the body: at large text, in a small window
 * or over the keyboard, keeping them fixed would leave the body fewer lines than it needs to be
 * read and operated. Once it is so it stays so until the window or the text size changes, and the
 * body keeps its place in the tree either way: nothing moves or restarts under the person's hands.
 */
function useCrowded(room: number, shown: Readonly<Record<FixedPart, boolean>>) {
  const { width, height, fontScale } = useWindowDimensions();
  const [heights, setHeights] = useState<Readonly<Partial<Record<FixedPart, number>>>>({});
  const [since, setSince] = useState<string | null>(null);
  const window = `${width}×${height}×${fontScale}`;
  const taken = (['title', 'pinned', 'actions'] as const).reduce(
    (sum, part) => sum + (shown[part] ? (heights[part] ?? 0) : 0),
    0,
  );
  const crowded = room - taken < BODY_LINES * (textStyle('body').lineHeight ?? 0) * fontScale;
  if (crowded && since !== window) setSince(window);
  const measure = (part: FixedPart) => (event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.height;
    setHeights((now) => (now[part] === measured ? now : { ...now, [part]: measured }));
  };
  return { crowded: crowded || since === window, measure };
}

function Surface({
  onDismiss,
  title,
  variant = 'dialog',
  busy = false,
  description,
  footer,
  pinned,
  children,
  initialFocus,
  testID,
  answers,
  nested = false,
}: SurfaceProps & { readonly nested?: boolean }) {
  const { colors, scheme } = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // The keyboard-avoiding padding lifts the surface; its height must shrink by the same amount or
  // a tall dialog (or an in-dialog picker sheet) is pushed above the screen.
  const keyboard = useKeyboardHeight();
  const edge = spacing.page['inline-compact'];
  // The room inside the surface: what the keyboard and the safe areas leave of the window.
  const safeBottom = keyboard > 0 ? 0 : insets.bottom;
  const room =
    variant === 'bottom-sheet'
      ? (height - keyboard) * 0.9 - safeBottom
      : variant === 'drawer'
        ? height - insets.top - insets.bottom
        : height - keyboard - insets.top - safeBottom - edge * 2;
  const { crowded, measure } = useCrowded(room, {
    title: true,
    pinned: !!pinned,
    actions: !!footer,
  });
  const titleRef = useRef<{ focus?: () => void } | null>(null);
  const opening = useRef(true);
  useEffect(() => {
    const timer = setTimeout(() => {
      opening.current = false;
    }, OPENING_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    // A title that moved into the scroll area is another element: while opening, focus that one.
    if (!opening.current) return undefined;
    const timer = setTimeout(() => moveFocusTo(initialFocus?.current ?? titleRef.current), 80);
    return () => clearTimeout(timer);
  }, [initialFocus, crowded]);
  const dismiss = () => {
    if (!busy) onDismiss();
  };
  // Its dismissal is under way (see `Answers.held`): the close button shows as unavailable too.
  const unavailable = busy || answers.held;
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) => gesture.dy > 8,
        onPanResponderRelease: (_, gesture) => {
          if (gesture.dy > 64) dismiss();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [busy, onDismiss],
  );
  const backdropOpacity = colors.backdropOpacity;
  const surface: ViewStyle = {
    backgroundColor: colors.sem.surface.raised,
    ...shadowStyle(scheme, 'floating'),
    overflow: 'hidden',
  };
  const placement: ViewStyle =
    variant === 'bottom-sheet'
      ? {
          position: 'absolute',
          left: 0,
          right: 0,
          // Absolute placement ignores the keyboard-avoiding padding: sit on top of the keyboard,
          // or a sheet shortened by its own search (few results) ends up behind it.
          bottom: keyboard,
          maxHeight: (height - keyboard) * 0.9,
          paddingBottom: safeBottom,
        }
      : variant === 'drawer'
        ? {
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: Math.min(spacing.size['drawer-max'], width * 0.86),
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
          }
        : {
            alignSelf: 'center',
            width: Math.min(spacing.size['dialog-max'], width - edge * 2),
            maxHeight: room,
            borderRadius: radius.panel,
          };
  // A search field keeps its place (and the keyboard): the title above it then stays with it.
  const titleScrolls = crowded && !pinned;
  const titleRow = (
    <View
      testID={testID ? `${testID}-title` : undefined}
      onLayout={measure('title')}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.inline.md,
        paddingLeft: spacing.inset.dialog,
        paddingRight: spacing.inline.sm,
        paddingVertical: spacing.stack.sm,
      }}
    >
      <AppText
        ref={titleRef as never}
        variant="section-title"
        accessibilityRole="header"
        style={{ flex: 1 }}
      >
        {title}
      </AppText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Fechar"
        accessibilityState={{ disabled: unavailable }}
        onPress={dismiss}
        style={{
          minWidth: spacing.size['touch-target-comfortable'],
          minHeight: spacing.size['touch-target-comfortable'],
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Glyph
          name="close"
          color={unavailable ? colors.sem.text.disabled : colors.sem.text.secondary}
          size={18}
        />
      </Pressable>
    </View>
  );
  const actions = footer ? (
    <View
      testID={testID ? `${testID}-actions` : undefined}
      onLayout={measure('actions')}
      style={{
        borderTopWidth: spacing.size['border-width'],
        borderTopColor: colors.sem.border.default,
        padding: spacing.inset.panel,
        gap: spacing.stack.sm,
      }}
    >
      <AnswersProvider value={answers}>{footer}</AnswersProvider>
    </View>
  ) : null;
  return (
    <KeyboardAvoidingView
      // Android 15+ is edge to edge inside the modal too: the window does not resize, so pad.
      behavior="padding"
      style={{
        flex: 1,
        justifyContent: variant === 'dialog' || variant === 'confirmation' ? 'center' : 'flex-end',
        zIndex: nested ? layer.popover : layer.dialog,
      }}
    >
      <Pressable
        testID={testID ? `${testID}-backdrop` : undefined}
        accessible={false}
        importantForAccessibility="no"
        onPress={dismiss}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: colors.sem.overlay['backdrop-base'],
          opacity: backdropOpacity,
        }}
      />
      <View testID={testID} accessibilityViewIsModal aria-modal style={[surface, placement]}>
        {variant === 'bottom-sheet' ? (
          <View
            {...swipe.panHandlers}
            style={{ alignItems: 'center', paddingTop: spacing.stack.sm }}
          >
            <View
              style={{
                width: 40,
                height: 4,
                borderRadius: radius.full,
                backgroundColor: colors.sem.border.strong,
              }}
            />
          </View>
        ) : null}
        {titleScrolls ? null : titleRow}
        {pinned ? (
          <View
            testID={testID ? `${testID}-pinned` : undefined}
            onLayout={measure('pinned')}
            style={{ paddingHorizontal: spacing.inset.dialog, paddingBottom: spacing.stack.sm }}
          >
            {pinned}
          </View>
        ) : null}
        <ScrollView
          style={{ flexGrow: 0, flexShrink: 1 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          {titleScrolls ? titleRow : null}
          <View
            style={{
              paddingHorizontal: spacing.inset.dialog,
              paddingBottom: spacing.inset.dialog,
              gap: spacing.stack.md,
            }}
          >
            {description ? <AppText variant="body">{description}</AppText> : null}
            {children}
          </View>
          {crowded ? actions : null}
        </ScrollView>
        {crowded ? null : actions}
      </View>
    </KeyboardAvoidingView>
  );
}

/**
 * Confirmation of a consequential action: the title states the decision, the body the consequence;
 * confirm names the object and dismiss is **Voltar**. Busy keeps it open; errors stay inside.
 */
export function ConfirmDialog({
  visible,
  title,
  consequence,
  confirmLabel,
  busyLabel,
  destructive = false,
  busy = false,
  confirmDisabled = false,
  confirmDisabledReason,
  onConfirm,
  onDismiss,
  returnFocus,
  children,
  testID,
}: {
  readonly visible: boolean;
  readonly title: string;
  readonly consequence: string;
  readonly confirmLabel: string;
  readonly busyLabel?: string;
  readonly destructive?: boolean;
  readonly busy?: boolean;
  /** The decision cannot be confirmed right now (the reason is shown beside the button). */
  readonly confirmDisabled?: boolean;
  readonly confirmDisabledReason?: string;
  readonly onConfirm: () => void;
  readonly onDismiss: () => void;
  readonly returnFocus?: RefObject<{ focus?: () => void } | null>;
  readonly children?: ReactNode;
  readonly testID?: string;
}) {
  return (
    <Overlay
      visible={visible}
      title={title}
      variant="confirmation"
      description={consequence}
      busy={busy}
      onDismiss={onDismiss}
      returnFocus={returnFocus}
      testID={testID}
      footer={
        <>
          <Button
            label={confirmLabel}
            testID={testID ? `${testID}-confirm` : undefined}
            variant={destructive ? 'danger-solid' : 'primary'}
            loading={busy}
            loadingLabel={busyLabel}
            disabled={confirmDisabled}
            disabledReason={confirmDisabled ? confirmDisabledReason : undefined}
            onPress={onConfirm}
            fullWidth
          />
          <Button
            label="Voltar"
            variant="secondary"
            disabled={busy}
            onPress={onDismiss}
            fullWidth
          />
        </>
      }
    >
      {children}
    </Overlay>
  );
}
