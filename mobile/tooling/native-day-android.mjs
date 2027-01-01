// Runs a generated M5 journey (the same Maestro-style command list) on an explicit Android
// emulator through adb + UIAutomator. Maestro's Android search treats off-screen React Native
// nodes as visible and its fast search swipes do not move this scroll view; here visibility is the
// node's real on-screen bounds and scrolling uses slow drags. Never resets data or the device.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeEnvironment } from './native-environment.mjs';
import { nativeNodes } from './native-ui.mjs';
import { imeWindowVisible, keypadOverEditor, readImeDiagnostics } from './native-ime.mjs';
import { nativeAppId } from './native-app.mjs';
import { commandSpec } from './native-command-spec.mjs';
import { ascii, elementOf, hasOverlay, names, overlayScroll } from './native-android-target.mjs';
const [serial, flow, directory] = process.argv.slice(2);
const root = fileURLToPath(new URL('../../', import.meta.url));
if (
  !/^emulator-\d+$/.test(serial ?? '') ||
  !path.isAbsolute(flow ?? '') ||
  !path.isAbsolute(directory ?? '') ||
  path.resolve(directory).startsWith(root)
)
  throw new Error('Use an explicit emulator, a generated flow and an outside-checkout directory.');
const adb = path.join(nativeEnvironment().ANDROID_HOME, 'platform-tools/adb');
const source = await readFile(flow, 'utf8');
const app = JSON.parse(source.split('\n')[0]).appId;
if (app !== nativeAppId()) throw new Error('Foreign app refused.');
const commands = source
  .split('\n')
  .filter((line) => line.startsWith('- '))
  .map((line) => JSON.parse(line.slice(2)));
await mkdir(directory, { recursive: true });
// A device call that hangs (a UI dump that never sees an idle screen) is killed and throws, so the
// dump retry below or the case's own failure handles it instead of waiting forever.
const sh = (...args) =>
  execFileSync(adb, ['-s', serial, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 << 20,
    timeout: 60000,
  });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const devUrl =
  'exp+lotero://expo-development-client/?url=' +
  encodeURIComponent('http://127.0.0.1:' + (process.env.LOTO_METRO_PORT ?? '8083'));
const [width, height] = [...sh('shell', 'wm', 'size').matchAll(/(\d+)x(\d+)/g)]
  .at(-1)
  .slice(1)
  .map(Number);
const log = [];
const started = Date.now();
const say = (line) => {
  // Elapsed seconds since launch: the dev client reloads JS about three minutes after process start.
  const stamped = `[${Math.round((Date.now() - started) / 1000)}s] ${line}`;
  log.push(stamped);
  console.log(stamped);
};
const imeDiagnostics = () =>
  readImeDiagnostics(
    () => sh('shell', 'dumpsys', 'input_method'),
    () => spawnSync('sleep', ['0.5']),
  );
let bottom = 0;
// The last dump read (whether an overlay is open is judged from the dump that found the target).
let lastNodes = [];
function nodes(anrWaits = 5) {
  // An open keypad covers the lower screen: nothing under it counts as tappable.
  bottom = imeWindowVisible(imeDiagnostics()) ? height * 0.66 : height - 90;
  // uiautomator refuses to dump while the screen is still animating (cold start, caret blink), and a
  // "null root node" failure exits 0 without writing: the previous dump is removed first and only a
  // reported dump is read (a stale file would place taps where the screen used to be). Retry.
  let xml = '';
  for (let attempt = 1; ; attempt++) {
    try {
      const out = sh(
        'shell',
        'rm -f /sdcard/loto-m5.xml; uiautomator dump /sdcard/loto-m5.xml 2>&1',
      );
      if (!/dumped to/i.test(out)) throw new Error('UI dump failed: ' + out.trim());
      xml = sh('shell', 'cat', '/sdcard/loto-m5.xml');
      break;
    } catch (error) {
      if (attempt >= 6) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
  lastNodes = nativeNodes(xml).map((n) => {
    const b = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(n.bounds ?? '');
    return { ...n, box: b ? b.slice(1).map(Number) : null };
  });
  // A loaded emulator can show the system's "isn't responding" dialog over a busy app: wait for the
  // app (never close it) and read the screen again.
  if (lastNodes.some((n) => /isn.t responding/i.test(n.text ?? ''))) {
    const wait = lastNodes.find((n) => /^Wait$/i.test(n.text ?? '') && n.box);
    if (wait && anrWaits > 0) {
      tapNode(wait);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
      return nodes(anrWaits - 1);
    }
  }
  return lastNodes;
}
// The app header occupies the top; content below the gesture bar is not tappable.
// Header controls sit above it; scroll content must clear the header (no tap under the top bar).
const header = 340;
const onScreen = (n) =>
  !!n.box &&
  n.box[3] > n.box[1] &&
  n.box[2] > n.box[0] &&
  n.box[1] >= 60 &&
  n.box[3] <= bottom &&
  (hasOverlay(lastNodes) || n.box[1] >= header || n.box[3] <= header);
const matches = (n, selector) =>
  names(selector, { id: n['resource-id'], text: n.text, desc: n['content-desc'] });
const find = (selector, list = nodes()) => list.find((n) => matches(n, selector) && onScreen(n));
// A wait/assertion only needs part of the node on screen (a tall summary or card never fits whole);
// taps still require `find`, whose node lies entirely in the tappable area.
const partly = (n) =>
  !!n.box && n.box[3] > n.box[1] && n.box[2] > n.box[0] && n.box[3] > 60 && n.box[1] < bottom;
const findPartly = (selector, list = nodes()) =>
  list.find((n) => matches(n, selector) && partly(n));
function present(selector, list = nodes()) {
  if (selector.index === undefined) return list.some((node) => matches(node, selector) && node.box);
  const eligible = (node) => matches(node, selector) && partly(node);
  return outermost(list.filter(eligible))[selector.index] !== undefined;
}
const dragAt = (x, fromY, toY) =>
  // `input swipe` ignores fractional coordinates: always integers.
  sh(
    'shell',
    'input',
    'swipe',
    String(Math.round(x)),
    String(Math.round(fromY)),
    String(Math.round(x)),
    String(Math.round(toY)),
    '900',
  );
// The page drag runs along the left page margin: one starting on a text field is taken by the
// EditText instead of the scroll view.
const drag = (fromY, toY) => dragAt(width * 0.03, fromY, toY);
/** One reveal step; false when an open overlay has nothing to scroll. */
function revealDrag(list, down, low, high) {
  const inside = overlayScroll(list);
  if (inside === null) return false;
  if (inside) {
    const [left, top, , limit] = inside.box;
    const end = Math.min(limit, bottom);
    if (end - top <= 120) return false;
    const [a, b] = [top + (end - top) * 0.85, top + (end - top) * 0.15];
    dragAt(left + 12, down ? a : b, down ? b : a);
  } else if (down) drag(low, high);
  else drag(high, low);
  return true;
}
/**
 * Scrolls until the node lies fully in the tappable area. `absentLimit` ends a direction after that
 * many dumps in a row without the node anywhere in the tree (an optional search for a control that
 * a completed step already removed, such as a saved form's button).
 */
async function reveal(selector, budget = 60, absentLimit = Infinity, first = 'DOWN') {
  for (const direction of first === 'UP' ? ['up', 'down'] : ['down', 'up'])
    for (let i = 0, previous = '', repeats = 0, absent = 0; i < budget; i++) {
      const list = nodes();
      const hit = find(selector, list);
      if (process.env.DAY_DEBUG)
        console.log(
          direction,
          i,
          list
            .filter((n) => /calc$/.test(n['resource-id'] ?? ''))
            .map((n) => n['resource-id'].slice(12, 20) + n.bounds)
            .join(' '),
        );
      if (hit) return hit;
      // Reverse after repeated stationary frames at the edge of a scroll view.
      const frame = list.map((n) => [n['resource-id'], n.text, n.bounds].join('|')).join('\n');
      repeats = previous === frame ? repeats + 1 : 0;
      previous = frame;
      if (repeats >= 4) break;
      const off = list.find((n) => matches(n, selector) && n.box && n.box[3] > n.box[1]);
      absent = off ? 0 : absent + 1;
      if (absent >= absentLimit) break;
      // Move toward a known off-screen node; otherwise sweep in the current direction.
      const down = off ? off.box[1] > height / 2 : direction === 'down';
      // Drag in the band above an open keypad (which starts near 68% of the height).
      // LOTO_FAST_SCROLL=1 uses long drags for long review pages (default keeps the short M5 drags).
      const [near, far] = process.env.LOTO_FAST_SCROLL === '1' ? [0.82, 0.2] : [0.58, 0.3];
      // An open keypad takes drags that start on it: keep the long drags in the band above it.
      const low = Math.min(height * near, bottom - 60);
      const high = Math.min(height * far, low - 200);
      revealDrag(list, down, low, high);
      await sleep(700);
    }
  return null;
}
async function waitFor(selector, timeout, visible = true) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const seen = findPartly(selector);
    if (visible ? seen : !seen) return seen ?? true;
    await sleep(800);
  }
  return null;
}
async function revealPartly(selector, budget = 20) {
  for (const direction of ['down', 'up'])
    for (let i = 0, previous = '', repeats = 0; i < budget; i++) {
      const list = nodes();
      const seen = findPartly(selector, list);
      if (seen) return seen;
      // Reverse after repeated stationary frames at the edge of a scroll view.
      const frame = list.map((n) => [n['resource-id'], n.text, n.bounds].join('|')).join('\n');
      repeats = previous === frame ? repeats + 1 : 0;
      previous = frame;
      if (repeats >= 4) break;
      const off = list.find((n) => matches(n, selector) && n.box && n.box[3] > n.box[1]);
      const down = off ? off.box[1] > height / 2 : direction === 'down';
      const low = Math.min(height * 0.82, bottom - 60);
      revealDrag(list, down, low, height * 0.2);
      await sleep(700);
    }
  return null;
}
/** Drops a match nested inside another match (an RN button and its own label text). */
const outermost = (list) =>
  list.filter(
    (n, i) =>
      !list.some((m, j) => {
        if (j === i) return false;
        const inside =
          m.box[0] <= n.box[0] &&
          m.box[1] <= n.box[1] &&
          m.box[2] >= n.box[2] &&
          m.box[3] >= n.box[3];
        const same = m.box.every((v, k) => v === n.box[k]);
        return inside && (!same || j < i);
      }),
  );
const tapNode = (n) => {
  const at = [Math.round((n.box[0] + n.box[2]) / 2), Math.round((n.box[1] + n.box[3]) / 2)];
  sh('shell', 'input', 'tap', String(at[0]), String(at[1]));
  return at;
};

/** Taps only a position held by two reads; `found` is the first one when no drag followed it. */
async function settledTarget(read, found) {
  await sleep(900);
  let previous = found;
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = read();
    if (current && onScreen(current) && current.box.join() === previous?.box.join()) return current;
    previous = current && onScreen(current) ? current : undefined;
    await sleep(400);
  }
  throw new Error('Tap target did not hold a visible position.');
}
/** A long press where the element is: down, held, up, without moving. */
const holdNode = (n, ms) => {
  const at = [Math.round((n.box[0] + n.box[2]) / 2), Math.round((n.box[1] + n.box[3]) / 2)];
  sh('shell', 'input', 'swipe', ...[...at, ...at, ms].map(String));
  return at;
};
/**
 * The development build draws an error toast over the bottom of the screen after any console error.
 * It is not in the accessibility tree and takes every tap around it, beyond what it shows: it is
 * dismissed by its own × before a tap and the result counts it (the errors themselves are recorded
 * by the run's console listener). Recognized by its red mark, at this emulator's screen size.
 */
function errorToast() {
  const shot = execFileSync(adb, ['-s', serial, 'exec-out', 'screencap'], {
    maxBuffer: 64 << 20,
    timeout: 60000,
  });
  const [w, h] = [shot.readUInt32LE(0), shot.readUInt32LE(4)];
  const pixels = shot.length - w * h * 4;
  let red = 0;
  for (let y = h - 214; y < h - 170; y += 2)
    for (let x = 32; x < 78; x += 2) {
      const at = pixels + (y * w + x) * 4;
      const [r, g, b] = [shot[at], shot[at + 1], shot[at + 2]];
      if (r > 215 && g > 60 && g < 120 && b > 80 && b < 140) red++;
    }
  return red > 150 ? [w - 37, h - 192] : null;
}
async function dismissToasts() {
  let dismissed = 0;
  for (let toast = errorToast(); toast && dismissed < 5; toast = errorToast()) {
    if (hasOverlay(nodes())) break;
    sh('shell', 'input', 'tap', String(toast[0]), String(toast[1]));
    dismissed++;
    await sleep(700);
  }
  return dismissed;
}
/**
 * Types ASCII text. React Native's development build forwards every key-up inside a Modal to the
 * activity, whose double-R reload shortcut then fires on two R key-ups within 200 ms (the
 * activity's own focus is not the modal's text field), reloading the app mid-dialog. Each R goes
 * in its own burst, 300 ms after the previous one (a release build has no such shortcut).
 */
async function typeText(value) {
  const bursts = ascii(value).split(/(?=[rR])/);
  for (const [index, burst] of bursts.entries()) {
    if (index) await sleep(300);
    sh('shell', 'input', 'text', burst.replace(/ /g, '%s').replace(/([()&|;<>*'"\\$`])/g, '\\$1'));
  }
}
let step = 0;
/**
 * Every command's own result, top level and nested (`commands.json` beside the log): its order,
 * depth, when it began, the assertion `label` it carries, what it did (`ran`, in device terms and
 * only once done) and COMPLETED, SKIPPED (a condition not met), WARNED (an optional search that
 * found nothing) or FAILED, the way Maestro's command metadata reports them.
 */
const results = [];
async function run(list, depth = 0) {
  for (const command of list) {
    const [name, raw] = Object.entries(command)[0];
    // A command's `label` names the assertion it proves; it never changes what the command does.
    const tag = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.label : undefined;
    const arg =
      tag === undefined
        ? raw
        : Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'label'));
    const seq = ++step;
    // Text input and capability fragments stay out of the readable runner log.
    const shown =
      name === 'inputText'
        ? `<${String(arg).length} caracteres>`
        : JSON.stringify(
            name === 'openLink' ? { ...arg, link: arg.link.replace(/#.*$/, '#[privado]') } : arg,
          ).slice(0, 120);
    const label = `${String(seq).padStart(3, '0')} ${name} ${shown}`;
    const result = {
      seq,
      depth,
      command: name,
      // The exact command run (label aside): the verifier compares it with the flow's own.
      spec: commandSpec(command),
      ...(tag ? { label: tag } : {}),
      // As Maestro reports them: a condition may leave a command skipped, `optional` warned.
      optional: arg?.optional === true,
      conditional: (name === 'runFlow' && !!arg?.when) || (name === 'repeat' && !!arg?.while),
      at: new Date().toISOString(),
      status: 'RUNNING',
    };
    results.push(result);
    const begun = Date.now();
    try {
      switch (name) {
        case 'launchApp': {
          // Resume: a running app is brought forward as it is (opening the project URL again would
          // reload it and lose the state under test).
          let running = false;
          try {
            running = arg?.stopApp === false && sh('shell', 'pidof', app).trim() !== '';
          } catch {
            running = false;
          }
          // Already in front: left as it is (a launcher intent would flip the app's foreground state
          // and refetch the screen under test).
          if (
            running &&
            sh('shell', 'dumpsys', 'window')
              .match(/mCurrentFocus=[^\n]*/)?.[0]
              .includes(app)
          ) {
            result.ran = { launched: 'already in front' };
            break;
          }
          if (running) {
            try {
              sh('shell', 'monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1');
            } catch {
              // monkey can exit non-zero without bringing the app forward: start the launcher
              // activity instead, which only brings the running task to the front (no reload).
              const launcher = sh(
                'shell',
                'cmd',
                'package',
                'resolve-activity',
                '--brief',
                '-c',
                'android.intent.category.LAUNCHER',
                app,
              )
                .trim()
                .split('\n')
                .pop();
              sh(
                'shell',
                'am',
                'start',
                '-a',
                'android.intent.action.MAIN',
                '-c',
                'android.intent.category.LAUNCHER',
                '-n',
                launcher,
              );
            }
            await sleep(3000);
            result.ran = { launched: 'resumed' };
            break;
          }
          if (arg?.stopApp !== false) sh('shell', 'am', 'force-stop', app);
          // A development build opens its launcher; load the owned Metro project explicitly.
          sh('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', devUrl, app);
          await sleep(6000);
          await sleep(3000);
          result.ran = { launched: 'started' };
          break;
        }
        case 'stopApp':
          sh('shell', 'am', 'force-stop', app);
          result.ran = { stopped: true };
          break;
        case 'back':
          // The real system Back key (navigation), not the keypad-only Back of pressKey.
          sh('shell', 'input', 'keyevent', '4');
          await sleep(1200);
          result.ran = { key: 'Back', sent: true };
          break;
        case 'openLink':
          // One quoted remote argument: the device shell would split the query at `&`.
          sh(
            'shell',
            `am start -a android.intent.action.VIEW -d '${arg.link.replace(/'/g, '')}' ${app}`,
          );
          await sleep(2500);
          result.ran = { link: arg.link };
          break;
        case 'waitForAnimationToEnd': {
          const waited = Math.min(arg?.timeout ?? 1000, 1500);
          await sleep(waited);
          result.ran = { waited };
          break;
        }
        case 'extendedWaitUntil': {
          const target = arg.visible ?? arg.notVisible;
          const selector = typeof target === 'string' ? { text: target } : target;
          const total = arg.timeout ?? 30000;
          // A visible-wait target may be in the scroll content: look briefly, scroll to find it, and only
          // then spend the rest of the timeout waiting (a long idle wait would outlast the dev client).
          let ok = await waitFor(
            selector,
            arg.visible ? Math.min(total, 6000) : total,
            !!arg.visible,
          );
          if (!ok && arg.visible) ok = await revealPartly(selector, 45);
          if (!ok && arg.visible) ok = await waitFor(selector, total, true);
          if (!ok) throw new Error('Wait failed: ' + label);
          result.ran = arg.visible ? { seen: elementOf(selector, ok) } : { absent: true };
          break;
        }
        case 'assertNotVisible':
          if (present(typeof arg === 'string' ? { text: arg } : arg))
            throw new Error('Unexpectedly present: ' + label);
          result.ran = { absent: true };
          break;
        case 'tapOn': {
          const selector = arg.id ? { id: arg.id } : { text: arg.text };
          const dismissed = await dismissToasts();
          if (dismissed) result.toasts = dismissed;
          if (arg.index !== undefined) {
            // Maestro's index: the n-th match in screen-tree order, a button and its own label being
            // one match; that match itself is brought fully on screen (the on-screen order of matches
            // shifts with the scroll position).
            const nth = (list) =>
              outermost(list.filter((n) => matches(n, selector) && n.box && n.box[3] > n.box[1]))[
                arg.index
              ];
            let hit = null;
            for (let i = 0; i < 90 && !hit; i++) {
              const list = nodes();
              const node = nth(list);
              if (node && onScreen(node)) hit = node;
              else {
                const down = node ? node.box[1] > height / 2 : i < 45;
                revealDrag(list, down, Math.min(height * 0.82, bottom - 60), height * 0.2);
                await sleep(700);
              }
            }
            if (!hit) throw new Error('Tap index missing: ' + label);
            const pressed = await settledTarget(() => nth(nodes()));
            const at = tapNode(pressed);
            await sleep(900);
            result.ran = { tapped: { ...elementOf(selector, pressed), at } };
            break;
          }
          // An optional tap (a control that may already be gone) gives up after a short search.
          const hit = await reveal(selector, 60, arg.optional ? 3 : Infinity);
          if (!hit && arg.optional) {
            result.status = 'WARNED';
            result.ran = { missing: true };
            break;
          }
          if (!hit) throw new Error('Tap target missing: ' + label);
          // The development build's error toast can cover the lowest band: lift a target resting
          // there once (a fixed footer does not move and is tapped where it is). Never inside an open
          // overlay (sheet, dialog): it sits above the toast, and a drag that starts on its backdrop
          // is a backdrop press, which dismisses it.
          let found = hit;
          if (!hasOverlay(lastNodes) && (hit.box[1] + hit.box[3]) / 2 > height - 300) {
            drag(height * 0.6, height * 0.45);
            await sleep(700);
            found = undefined;
          }
          const target = await settledTarget(() => find(selector), found);
          const at = tapNode(target);
          await sleep(900);
          result.ran = { tapped: { ...elementOf(selector, target), at } };
          break;
        }
        case 'sleep':
          // An explicit idle (credential renewal windows); never a device clock change.
          await sleep(Number(arg));
          result.ran = { waited: Number(arg) };
          break;
        case 'longPressOn': {
          const selector = arg.id ? { id: arg.id } : { text: arg.text };
          const dismissed = await dismissToasts();
          if (dismissed) result.toasts = dismissed;
          const hit = await reveal(selector);
          if (!hit) throw new Error('Long press target missing: ' + label);
          const at = holdNode(hit, 800);
          await sleep(900);
          result.ran = { pressed: { ...elementOf(selector, hit), at, ms: 800 } };
          break;
        }
        case 'inputText':
          await typeText(arg);
          await sleep(500);
          result.ran = { typed: ascii(String(arg)).length };
          break;
        case 'eraseText':
          // From the end of the text (a tap leaves the cursor where it landed, possibly mid-text),
          // every requested character, in one device call.
          sh(
            'shell',
            'input',
            'keyevent',
            '123',
            ...Array(Math.max(0, Number(arg) || 0)).fill('67'),
          );
          result.ran = { erased: Math.max(0, Number(arg) || 0) };
          break;
        case 'pressKey': {
          let sent = true;
          if (arg === 'Enter') sh('shell', 'input', 'keyevent', '66');
          // Leaves the app in the background, as the launcher's own key does.
          else if (arg === 'Home') {
            sh('shell', 'input', 'keyevent', '3');
            await sleep(1200);
          }
          // The focused field's own text commands: one paste is one change event (a typed text is not).
          else if (arg === 'SelectAll') sh('shell', 'input', 'keycombination', '113', '29');
          else if (arg === 'Copy') sh('shell', 'input', 'keyevent', '278');
          else if (arg === 'Paste') sh('shell', 'input', 'keyevent', '279');
          // Back closes an open keypad first, so a dialog's confirm stays reachable without a drag.
          // Only while the keypad is actually shown: with no keypad, Back would navigate away.
          else if (arg === 'Back') {
            // Twice, a moment apart: a Back that reaches the app (no keypad over a focused field)
            // would close an editor or leave the screen.
            sent = false;
            if (keypadOverEditor(imeDiagnostics())) {
              await sleep(300);
              sent = keypadOverEditor(imeDiagnostics());
              if (sent) sh('shell', 'input', 'keyevent', '4');
            }
          } else throw new Error('Unsupported key ' + arg);
          result.ran = { key: arg, sent: !!sent };
          break;
        }
        case 'swipe': {
          // Generated content drags only (never edge gestures); executed slowly.
          const y = [arg.start, arg.end].map((at) =>
            Math.round((height * parseInt(at.split(',')[1])) / 100),
          );
          drag(y[0], y[1]);
          await sleep(700);
          result.ran = { y, height };
          break;
        }
        case 'scrollUntilVisible': {
          const hit = await reveal(arg.element, 60, arg.optional ? 6 : Infinity, arg.direction);
          if (!hit && !arg.optional) throw new Error('Not found: ' + label);
          if (!hit) result.status = 'WARNED';
          result.ran = hit ? { seen: elementOf(arg.element, hit) } : { missing: true };
          break;
        }
        case 'takeScreenshot':
          await writeFile(
            path.join(directory, arg + '.png'),
            execFileSync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], {
              maxBuffer: 64 << 20,
            }),
          );
          result.ran = { file: arg + '.png' };
          break;
        case 'hideKeyboard': {
          // Only while the keypad is open over a focused field: otherwise Back would navigate away.
          const open = keypadOverEditor(imeDiagnostics());
          if (open) sh('shell', 'input', 'keyevent', '4');
          result.ran = { hid: !!open };
          break;
        }
        case 'repeat':
          // Search loops are replaced by real on-screen reveal of their target; a counted repeat
          // (scroll to the top of a long page) runs its commands that many times.
          if (arg.while?.notVisible) {
            const hit = await reveal(arg.while.notVisible);
            result.ran = hit ? { seen: elementOf(arg.while.notVisible, hit) } : { missing: true };
          } else if (!arg.while && arg.times) {
            for (let i = 0; i < arg.times; i++) await run(arg.commands, depth + 1);
            result.ran = { times: Number(arg.times) };
          }
          break;
        case 'runFlow':
          // A condition is about visibility, like a wait (a tall card is partly on screen); the taps
          // inside still reveal their own target fully.
          if (arg.when?.visible) {
            const sel =
              typeof arg.when.visible === 'string' ? { text: arg.when.visible } : arg.when.visible;
            if (!findPartly(sel)) {
              result.status = 'SKIPPED';
              result.ran = { met: false };
              break;
            }
          }
          if (arg.when?.notVisible) {
            const sel =
              typeof arg.when.notVisible === 'string'
                ? { text: arg.when.notVisible }
                : arg.when.notVisible;
            if (findPartly(sel)) {
              result.status = 'SKIPPED';
              result.ran = { met: false };
              break;
            }
          }
          await run(arg.commands, depth + 1);
          result.ran = { met: true };
          break;
        default:
          throw new Error('Unsupported command ' + name);
      }
    } catch (error) {
      result.status = 'FAILED';
      throw error;
    } finally {
      result.ms = Date.now() - begun;
    }
    if (result.status === 'RUNNING') result.status = 'COMPLETED';
    say(label + (result.status === 'COMPLETED' ? ' ok' : ` ${result.status.toLowerCase()}`));
  }
}
try {
  await run(commands);
  say('PASS');
} catch (error) {
  say('FAIL ' + error.message);
  await writeFile(
    path.join(directory, 'failure.png'),
    execFileSync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 << 20 }),
  );
  process.exitCode = 1;
} finally {
  await writeFile(path.join(directory, 'run.log'), log.join('\n'), { mode: 0o600 });
  await writeFile(path.join(directory, 'commands.json'), JSON.stringify(results), { mode: 0o600 });
}
