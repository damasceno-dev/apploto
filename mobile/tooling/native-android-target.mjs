// Shared by the Android runner (native-day-android.mjs) and the proof verifier: how a flow selector
// names an element on the device, and what a command must have recorded about what it did. The
// runner records `ran` only after doing it, in device terms (the element it found, the point it
// touched, the keys it sent), so a command's result is evidence of the action and not a copy of the
// flow's own line.

/** Text matching folds accents on both sides (`input text` types ASCII only). */
export const fold = (value) => value.normalize('NFD').replace(/[̀-ͯ]/g, '');
/** The characters a typed text becomes on the device. */
export const ascii = (value) =>
  fold(value)
    .replace(/[–—]/g, '-')
    .replace(/·/g, '.')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7e]/g, '');

const resource = (node) => node['resource-id'] ?? '';

export function hasOverlay(nodes) {
  return nodes.some(
    (node) => resource(node) === 'surface-content' || /-backdrop$/.test(resource(node)),
  );
}

/** Find the scroll viewport in the active Android modal window, including unnamed sheets. */
export function overlayScroll(nodes) {
  if (!hasOverlay(nodes)) return undefined;
  const backdrop = nodes.find((node) => /-backdrop$/.test(resource(node)));
  const surfaceId = backdrop ? resource(backdrop).replace(/-backdrop$/, '') : 'surface-content';
  const surface = nodes.find((node) => resource(node) === surfaceId && node.box);
  return (
    nodes.find(
      (node) =>
        node.scrollable === 'true' &&
        node.box &&
        node.box[3] - node.box[1] > 120 &&
        (!surface || (node.box[1] >= surface.box[1] && node.box[3] <= surface.box[3] + 1)),
    ) ?? null
  );
}
const plain = (selector) => (typeof selector === 'string' ? { text: selector } : (selector ?? {}));
/** Whether a selector names an element (its resource id, or its text or description in full). */
export function names(selector, element) {
  const { id, text } = plain(selector);
  if (id !== undefined) return new RegExp(`^(?:${id})$`).test(element.id ?? '');
  if (text === undefined) return false;
  const re = new RegExp(`^(?:${fold(text)})$`, 's');
  return re.test(fold(element.text ?? '')) || re.test(fold(element.desc ?? ''));
}
/**
 * What a result keeps of an element: only what the selector matched (never a field's own value,
 * which can be a typed e-mail), and where it was.
 */
export function elementOf(selector, node) {
  const { id, text } = plain(selector);
  const box = node.box;
  if (id !== undefined) return { id: node['resource-id'] ?? '', box };
  const re = new RegExp(`^(?:${fold(text)})$`, 's');
  return re.test(fold(node.text ?? ''))
    ? { text: node.text, box }
    : { desc: node['content-desc'] ?? '', box };
}
/** The touched point lies inside the element that was found. */
const inside = (e) =>
  Array.isArray(e?.box) &&
  Array.isArray(e.at) &&
  e.at[0] >= e.box[0] &&
  e.at[0] <= e.box[2] &&
  e.at[1] >= e.box[1] &&
  e.at[1] <= e.box[3];
/** The part of a command's argument that selects an element. */
const target = (arg) =>
  typeof arg === 'string'
    ? { text: arg }
    : arg.id !== undefined
      ? { id: arg.id }
      : { text: arg.text };
const percent = (text) => Number(/,\s*(\d+)%/.exec(text ?? '')?.[1]);
const near = (value, expected) => Math.abs(value - expected) <= 2;

/**
 * Whether what a result recorded is the flow command done: the element its selector names, with the
 * polarity it asserts, or the values it acts with. A skipped block recorded that its condition was
 * not met, and an optional search that found nothing recorded that.
 */
export function didCommand(command, result) {
  const [name] = typeof command === 'string' ? [command] : Object.keys(command);
  const arg = typeof command === 'string' ? undefined : command[name];
  const ran = result.ran;
  if (!ran || typeof ran !== 'object') return false;
  if (result.status === 'SKIPPED')
    return (name === 'runFlow' || name === 'repeat') && ran.met === false;
  if (result.status === 'WARNED') return arg?.optional === true && ran.missing === true;
  switch (name) {
    case 'tapOn':
      return names(target(arg), ran.tapped ?? {}) && inside(ran.tapped);
    case 'longPressOn':
      return names(target(arg), ran.pressed ?? {}) && inside(ran.pressed) && ran.pressed.ms >= 500;
    case 'extendedWaitUntil':
      return arg.visible !== undefined
        ? names(arg.visible, ran.seen ?? {})
        : arg.notVisible !== undefined && ran.absent === true && ran.seen === undefined;
    case 'assertNotVisible':
      return ran.absent === true && ran.seen === undefined;
    case 'scrollUntilVisible':
      return names(arg.element, ran.seen ?? {});
    case 'inputText':
      return ran.typed === ascii(String(arg)).length;
    case 'eraseText':
      return ran.erased === Math.max(0, Number(arg) || 0);
    case 'pressKey':
      return ran.key === arg && (ran.sent === true || (arg === 'Back' && ran.sent === false));
    case 'back':
      return ran.key === 'Back' && ran.sent === true;
    case 'swipe':
      return (
        Array.isArray(ran.y) &&
        near(ran.y[0], (ran.height * percent(arg.start)) / 100) &&
        near(ran.y[1], (ran.height * percent(arg.end)) / 100)
      );
    case 'openLink':
      return ran.link === (typeof arg === 'string' ? arg : arg.link);
    case 'launchApp':
      return arg?.stopApp === false
        ? ['resumed', 'already in front', 'started'].includes(ran.launched)
        : ran.launched === 'started';
    case 'stopApp':
      return ran.stopped === true;
    case 'takeScreenshot':
      return ran.file === `${typeof arg === 'string' ? arg : arg.path}.png`;
    case 'waitForAnimationToEnd':
    case 'sleep':
      return typeof ran.waited === 'number' && ran.waited > 0;
    case 'hideKeyboard':
      return typeof ran.hid === 'boolean';
    case 'runFlow':
      return ran.met === true;
    case 'repeat':
      // A conditional repeat is the runner's own on-screen search for its target; a counted one runs
      // its body that many times.
      return arg.while
        ? ran.missing === true || names(arg.while.notVisible, ran.seen ?? {})
        : ran.times === Number(arg.times);
    default:
      return false;
  }
}
