// Mobile M8 native journeys: each case returns a plan of native-touch flows and API hooks for the
// selected OS. Flow commands use the Maestro command format that the Android UIAutomator runner
// (native-day-android.mjs) also executes. Hooks use the distinct synthetic API identity "ana",
// which never signs in on a device, for setup, concurrency and persisted readbacks.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  must,
  startPastHost,
  client as apiClient,
  tokens as apiTokens,
} from './native-report-lib.mjs';

// The development launcher lists the Metro the run uses (native-report-run.mjs reads the same URL).
const METRO_PORT = new URL(process.env.LOTO_METRO_URL ?? 'http://127.0.0.1:8083').port;

/* Expected-text helpers (tooling only; the app formats through @loto/core) --------------------- */

const NBSP = ' ';
const MINUS = '−';
export function brl(value, signed = false) {
  const cents = Math.round(Math.abs(value) * 100);
  const whole = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const text = `R$${NBSP}${whole},${String(cents % 100).padStart(2, '0')}`;
  if (value < 0) return MINUS + text;
  return signed && value > 0 ? '+' + text : text;
}
export const day = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const esc = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const T = (value) => '.*' + esc(value) + '.*';
/** An assertion's command carries its id as its label: the runner reports that command's result. */
const labelled = (assertId) => (assertId ? { label: assertId } : {});

/* Flow builder --------------------------------------------------------------------------------- */

/** Confirms whose dialog closes once answered (no refusal expected to keep it open). */
const REPRESSED =
  /^(approve|reject|reopen|hours|movement|settlement|receipt-fee|draws)-dialog-confirm$/;
class Flow {
  constructor(os, state) {
    this.os = os;
    this.state = state;
    this.commands = [];
    this.asserts = [];
  }
  add(...commands) {
    this.commands.push(...commands);
    return this;
  }
  settle(ms = 2500) {
    return this.add({ waitForAnimationToEnd: { timeout: ms } });
  }
  link(route) {
    const url =
      'lotero://' +
      route +
      (route.includes('?') ? '&' : '?') +
      'branchId=' +
      this.state.branches.alfa;
    return this.add({ openLink: { link: url } }, { waitForAnimationToEnd: { timeout: 4000 } });
  }
  /** A deep link into another branch the signed-in user belongs to. */
  linkIn(branchId, route) {
    const url = 'lotero://' + route + (route.includes('?') ? '&' : '?') + 'branchId=' + branchId;
    return this.add({ openLink: { link: url } }, { waitForAnimationToEnd: { timeout: 4000 } });
  }
  /** A branch-date change while the app stays open pauses writes until it is acknowledged. */
  ackDay() {
    return this.optional('.*A data da filial mudou.*', [
      { tapOn: { text: 'Entendi' } },
      { waitForAnimationToEnd: { timeout: 1500 } },
    ]);
  }
  /** After an access change the shell holds writes until the change is acknowledged. */
  ack() {
    return this.optional('.*Entendi a mudança de acesso.*', [
      { tapOn: { text: '.*Entendi a mudança de acesso.*' } },
    ]);
  }
  optional(visible, commands) {
    return this.add({ runFlow: { when: { visible }, commands } });
  }
  /**
   * A text an earlier, failed attempt of a case left in this form is given up, so that the form
   * starts clean: no other text starts while one is kept. The offer appears once the app has read it
   * and checked the access again; its button may be above or below what is on screen.
   */
  decided(id) {
    const discard = { id: `${id}-discard` };
    this.add({ waitForAnimationToEnd: { timeout: 3000 } });
    if (this.os === 'android')
      return this.add(
        { tapOn: { ...discard, optional: true } },
        { waitForAnimationToEnd: { timeout: 2000 } },
      );
    return this.optional({ id }, [
      ...this.searchCommands(discard, { tap: true, budget: 20 }),
      { waitForAnimationToEnd: { timeout: 2000 } },
      { tapOn: discard },
      { waitForAnimationToEnd: { timeout: 2000 } },
    ]);
  }
  /**
   * iOS only: bring a node fully on screen with Maestro's own bounded scroll search (a fully
   * visible node returns at once; `up` searches upward first). Android's runner reveals real
   * on-screen bounds by itself.
   */
  reach(selector, options = {}) {
    return this.add(...this.searchCommands(selector, options));
  }
  /** The bounded two-direction search behind `reach` (none on Android). */
  searchCommands(
    selector,
    {
      up = false,
      budget = 30,
      percent = 100,
      speed = 40,
      center = false,
      tap = false,
      asFound = false,
    } = {},
  ) {
    if (this.os === 'android') return [];
    // `center`: settle the node mid-screen, clear of the sticky header and the bottom inset.
    // `tap`: a tap target found scrolling down is settled above the bottom 30% of the screen
    // (Maestro's downward centring; a node already higher, like the header's, stays where it is).
    // Maestro reports a node fully visible while it straddles the content's bottom edge, over the
    // home-indicator inset, and a tap at its centre never reaches the control.
    // `asFound`: the menu's list starts under its own title, where that centring can leave an item
    // and a tap lands on the title: the item is tapped where the search first finds it.
    const search = (direction, timeout) => ({
      scrollUntilVisible: {
        element: selector,
        direction,
        timeout,
        speed,
        visibilityPercentage: percent,
        ...(center || (tap && !asFound && direction === 'DOWN') ? { centerElement: true } : {}),
        optional: true,
      },
    });
    // The content scrolls under the sticky header, where Maestro still reports a node visible and a
    // tap lands on the header instead: a node whose top is above the content area is brought down.
    const node = typeof selector === 'string' ? { text: selector } : selector;
    const underHeader = {
      runFlow: {
        when: { visible: { ...node, above: { id: 'branch-content' } } },
        commands: [
          { swipe: { start: '50%, 40%', end: '50%, 65%', duration: 500 } },
          { waitForAnimationToEnd: { timeout: 2000 } },
        ],
      },
    };
    return [
      search(up ? 'UP' : 'DOWN', budget * 1000),
      search(up ? 'DOWN' : 'UP', budget * 1500),
      underHeader,
    ];
  }
  waitId(id, assertId, timeout = 60000, options = {}) {
    // `now`: a transient state at the top of the screen (an error before an automatic re-read).
    // A presence check settles on a partly shown node: a result card or a report section can be
    // taller than the screen and never 100% visible. Taps still bring their control fully on screen.
    if (!options.now) this.reach({ id }, { percent: 10, ...options });
    this.add({ extendedWaitUntil: { visible: { id }, timeout, ...labelled(assertId) } });
    if (assertId) this.asserts.push(assertId);
    return this;
  }
  see(text, assertId, timeout = 30000, options = {}) {
    // `now`: inside a bottom sheet, where a downward search swipe would dismiss the sheet.
    if (!options.now) this.reach(T(text), options);
    this.add({ extendedWaitUntil: { visible: T(text), timeout, ...labelled(assertId) } });
    if (assertId) this.asserts.push(assertId);
    return this;
  }
  seeRegex(regex, assertId, timeout = 30000) {
    this.reach(regex);
    this.add({ extendedWaitUntil: { visible: regex, timeout, ...labelled(assertId) } });
    if (assertId) this.asserts.push(assertId);
    return this;
  }
  absent(text, assertId) {
    this.add({ assertNotVisible: { text: T(text), ...labelled(assertId) } });
    if (assertId) this.asserts.push(assertId);
    return this;
  }
  absentId(id, assertId) {
    this.add({ assertNotVisible: { id, ...labelled(assertId) } });
    if (assertId) this.asserts.push(assertId);
    return this;
  }
  /** Waits until a node is gone (a sheet closed, a busy button replaced by its receipt). */
  goneId(id, assertId, timeout = 30000) {
    this.add({ extendedWaitUntil: { notVisible: { id }, timeout, ...labelled(assertId) } });
    if (assertId) this.asserts.push(assertId);
    return this;
  }
  /** A control inside a modal dialog: no page sweeps (they would land behind or dismiss it). */
  dlg(id) {
    this.add(
      { extendedWaitUntil: { visible: { id }, timeout: 20000 } },
      { waitForAnimationToEnd: { timeout: 2000 } },
      { tapOn: { id } },
      { waitForAnimationToEnd: { timeout: 2500 } },
    );
    // A confirm that closes its dialog once answered, still open and idle, never received the press
    // (a busy dialog ignores another press): press once more. Not for dialogs that stay open after an
    // expected refusal, nor for the lock's acknowledgment checkbox.
    if (REPRESSED.test(id))
      this.add({
        runFlow: {
          when: { visible: { id } },
          commands: [
            { waitForAnimationToEnd: { timeout: 3000 } },
            {
              runFlow: {
                when: { visible: { id } },
                commands: [{ tapOn: { id } }, { waitForAnimationToEnd: { timeout: 2500 } }],
              },
            },
          ],
        },
      });
    return this;
  }
  /** Types into a sheet field and commits it with Return. */
  sheetType(id, value) {
    return this.add(
      { extendedWaitUntil: { visible: { id }, timeout: 20000 } },
      { tapOn: { id } },
      { waitForAnimationToEnd: { timeout: 1500 } },
      { eraseText: 30 },
      { inputText: value },
      // Return commits a date field and blurs it, closing the keypad (on Android a Back while the
      // keypad is still closing would dismiss the sheet itself).
      { pressKey: 'Enter' },
      { waitForAnimationToEnd: { timeout: 1500 } },
    );
  }
  /** Types into a dialog/sheet text field (keypad closed with the platform's own control). */
  dlgType(id, value) {
    this.add(
      { extendedWaitUntil: { visible: { id }, timeout: 20000 } },
      { tapOn: { id } },
      { waitForAnimationToEnd: { timeout: 1500 } },
      { eraseText: 40 },
      { inputText: value },
    );
    // No keyboard dismissal: with no software keyboard shown, Maestro's hideKeyboard falls back to a
    // drag that closes the dialog (iOS), and Android's Back closes the dialog itself once the keypad
    // has gone; the confirm stays reachable above an open keypad either way.
    return this.add({ waitForAnimationToEnd: { timeout: 1000 } });
  }
  tap(id, options = {}) {
    this.reach({ id }, { ...options, tap: true });
    // iOS: a tap that lands while a scroll still decelerates only stops it (a field never gets
    // focus and typed text is lost), so the screen settles first.
    return this.add(
      { waitForAnimationToEnd: { timeout: 2000 } },
      { tapOn: { id } },
      { waitForAnimationToEnd: { timeout: 2000 } },
    );
  }
  /**
   * A radio choice confirmed by the text it reveals: a tap that lands while the form re-renders
   * (a new editor, a reset form) or under the sticky header (a radio reached scrolling up) is
   * swallowed, so tap once more, centred on screen, while that text is absent.
   */
  pick(id, evidence) {
    this.tap(id);
    this.add(
      { waitForAnimationToEnd: { timeout: 2000 } },
      {
        runFlow: {
          when: { notVisible: T(evidence) },
          commands: [
            ...this.searchCommands({ id }, { budget: 15, center: true }),
            { waitForAnimationToEnd: { timeout: 2000 } },
            { tapOn: { id } },
            { waitForAnimationToEnd: { timeout: 2000 } },
          ],
        },
      },
    );
    return this.see(evidence, undefined, 20000);
  }
  /**
   * Taps a control that opens something in its place (an editor) or over it (a review dialog,
   * whose window then hides the page from the screen tree). Android: a press that lands while the
   * page re-renders (a credential renewal) opens nothing, so while the control is still on screen it
   * is pressed again — checked once more after the wait, since a press landing on an open dialog's
   * backdrop would close it. Only for controls that merely open something (never a write).
   */
  /**
   * A link that leaves the screen, on either platform: pressed once more if the screen did not
   * change (a press swallowed by a list that was still settling after a re-read).
   */
  tapAway(id) {
    // Centred first on iOS: a row link resting in the bottom band (the home indicator's area)
    // takes the tap without acting, and so would the second press below.
    this.tap(id, { center: true });
    const still = { visible: { id } };
    return this.add({
      runFlow: {
        when: still,
        commands: [
          { waitForAnimationToEnd: { timeout: 3000 } },
          {
            runFlow: {
              when: still,
              commands: [{ tapOn: { id } }, { waitForAnimationToEnd: { timeout: 2500 } }],
            },
          },
        ],
      },
    });
  }
  /**
   * A press that should open an editor or dialog (`opened`, when given) is repeated only while its
   * control is still there and what it opens is not (a dump can still list the screen under a dialog
   * that did open).
   */
  tapOpen(id, opened, options = {}) {
    this.tap(id, options);
    const still = opened ? { visible: { id }, notVisible: { id: opened } } : { visible: { id } };
    // Up to three more presses (one on iOS, whose runner waits longer to see that none is needed), a
    // few seconds apart (a control can be briefly disabled while the screen re-reads after a renewal).
    for (let attempt = 0; attempt < (this.os === 'android' ? 3 : 1); attempt++)
      this.add({
        runFlow: {
          when: still,
          commands: [
            { waitForAnimationToEnd: { timeout: 3000 } },
            {
              runFlow: {
                when: still,
                commands: [{ tapOn: { id } }, { waitForAnimationToEnd: { timeout: 2500 } }],
              },
            },
          ],
        },
      });
    return this;
  }

  /**
   * R14's explicit commission recording: a fresh registration, or — when an earlier run's
   * cancelled recording is still the chain head — the revision the statement offers instead.
   */
  commission(revise, categoryId, assertId) {
    if (revise) this.tap('statement-commission-revise');
    else
      this.tap('statement-commission-register')
        .choose('statement-commission-category', categoryId)
        .fill('statement-commission-source', '27/10/2026');
    this.type('statement-commission-reason', 'Comissão de outubro conferida')
      .type('statement-commission-evidence', 'Demonstrativo de outubro (sintético)')
      .tapOpen('statement-commission-form-submit', 'statement-dialog-confirm');
    return this.dlg('statement-dialog-confirm').see(
      revise ? 'Comissão revisada no servidor.' : 'Comissão registrada no servidor.',
      assertId,
      60000,
      // The receipt is drawn at the top of the statement, above the form that was just submitted.
      { up: true },
    );
  }
  /** iOS: fast downward flings (momentum) carry a very long screen back to its top. */
  toTop() {
    if (this.os === 'android')
      return this.add(
        {
          repeat: {
            times: 25,
            commands: [{ swipe: { start: '50%, 25%', end: '50%, 85%', duration: 300 } }],
          },
        },
        { waitForAnimationToEnd: { timeout: 2000 } },
      );
    return this.add(
      {
        repeat: {
          times: 30,
          commands: [{ swipe: { start: '50%, 25%', end: '50%, 95%', duration: 120 } }],
        },
      },
      { waitForAnimationToEnd: { timeout: 3000 } },
    );
  }
  /**
   * iOS: fast upward flings carry a very long screen to its end (toTop's mirror). The queue's setup
   * checklist lists every cashbox of the stack above the groups; a row below it is searched upward.
   */
  toEnd() {
    if (this.os === 'android') return this;
    return this.add(
      {
        repeat: {
          times: 30,
          commands: [{ swipe: { start: '50%, 75%', end: '50%, 5%', duration: 120 } }],
        },
      },
      { waitForAnimationToEnd: { timeout: 3000 } },
    );
  }
  /** iOS: a control resting on the bottom edge is clipped by the safe area; lift it, then tap. */
  tapLifted(id, options = {}) {
    if (this.os === 'ios')
      this.reach({ id }, options).add(
        { swipe: { start: '50%, 70%', end: '50%, 45%', duration: 500 } },
        { waitForAnimationToEnd: { timeout: 2000 } },
      );
    return this.tap(id, options);
  }
  tapText(text, options = {}) {
    this.reach(T(text), { ...options, tap: true });
    return this.add(
      { waitForAnimationToEnd: { timeout: 2000 } },
      { tapOn: { text: T(text) } },
      { waitForAnimationToEnd: { timeout: 2000 } },
    );
  }
  type(id, value) {
    this.tap(id);
    this.add({ eraseText: 40 }, { inputText: value });
    return this.hide();
  }
  hide() {
    return this.os === 'android'
      ? this.add({ pressKey: 'Back' }, { waitForAnimationToEnd: { timeout: 1500 } })
      : this.add(
          { swipe: { start: '50%, 30%', end: '50%, 90%', duration: 700 } },
          { waitForAnimationToEnd: { timeout: 1500 } },
        );
  }
  /** Native back: the Android system Back key; iOS's edge-swipe back gesture. */
  back() {
    return this.os === 'android'
      ? this.add({ back: {} }, { waitForAnimationToEnd: { timeout: 3000 } })
      : this.add(
          { swipe: { start: '1%, 50%', end: '80%, 50%', duration: 400 } },
          { waitForAnimationToEnd: { timeout: 3000 } },
        );
  }
  /**
   * Returns to the screen a deep link was opened from: iOS pops back to it, while Android's Back
   * leaves a deep-linked screen for its origin (the area's home), so Android opens it by its link.
   */
  returnTo(route) {
    return this.os === 'android' ? this.link(route) : this.back();
  }
  /** Closes the topmost sheet: its own Fechar control on iOS, the system back on Android. */
  closeSheet() {
    return this.os === 'android'
      ? this.back()
      : this.add({ tapOn: { text: 'Fechar' } }, { waitForAnimationToEnd: { timeout: 2000 } });
  }
  shot(name) {
    return this.add({ takeScreenshot: `${this.os}-${name}` });
  }
  /** A Select: open it, then tap the exact option (never a wrapper a platform may flatten). */
  choose(select, value) {
    this.tap(select);
    // A tap that lands while the screen still moves (an editor that just opened scrolls itself)
    // or under the sticky header opens nothing: tap the control once more, centred, while its
    // sheet is not open. Android's tree omits the sheet's own root view, so the option stands in.
    const open =
      this.os === 'android' ? { id: `${select}-option-${value}` } : { id: `${select}-sheet` };
    this.add({
      runFlow: {
        when: { notVisible: open },
        commands: [
          { waitForAnimationToEnd: { timeout: 2000 } },
          ...this.searchCommands({ id: select }, { budget: 15, center: true }),
          { tapOn: { id: select } },
          { waitForAnimationToEnd: { timeout: 2500 } },
        ],
      },
    });
    return this.add(
      { extendedWaitUntil: { visible: { id: `${select}-option-${value}` }, timeout: 15000 } },
      { tapOn: { id: `${select}-option-${value}` } },
      { waitForAnimationToEnd: { timeout: 2500 } },
    );
  }
  /** Inside a bottom sheet: no search drags (a downward drag dismisses the sheet). */
  sheetTap(id) {
    return this.add(
      { waitForAnimationToEnd: { timeout: 3000 } },
      { tapOn: { id } },
      { waitForAnimationToEnd: { timeout: 3000 } },
    );
  }
  sheetChoose(select, value) {
    return this.sheetTap(select).add(
      { extendedWaitUntil: { visible: { id: `${select}-option-${value}` }, timeout: 15000 } },
      { tapOn: { id: `${select}-option-${value}` } },
      { waitForAnimationToEnd: { timeout: 2500 } },
    );
  }
  /** Searchable select: narrow with the sheet's search box, then tap the option. */
  search(select, query, value) {
    this.tap(select);
    return this.add(
      { extendedWaitUntil: { visible: { id: `${select}-search` }, timeout: 15000 } },
      { tapOn: { id: `${select}-search` } },
      { inputText: query },
      { extendedWaitUntil: { visible: { id: `${select}-option-${value}` }, timeout: 15000 } },
      { tapOn: { id: `${select}-option-${value}` } },
      { waitForAnimationToEnd: { timeout: 2500 } },
    );
  }
  /** A money/number field: digits typed into the exact control, keypad closed afterwards. */
  fill(id, value) {
    this.tap(id);
    this.add({ eraseText: 30 }, { inputText: value });
    return this.hide();
  }
  /**
   * `fill`, confirmed by the text the value produces: a tap that lands while the page still moves
   * never focuses the field and the typed digits are lost, so type once more when it is absent.
   */
  fillUntil(id, value, evidence) {
    this.fill(id, value);
    const hideKeypad =
      this.os === 'android'
        ? [{ pressKey: 'Back' }]
        : [{ swipe: { start: '50%, 30%', end: '50%, 90%', duration: 700 } }];
    return this.add({
      runFlow: {
        when: { notVisible: T(evidence) },
        commands: [
          ...this.searchCommands({ id }, { budget: 15 }),
          { waitForAnimationToEnd: { timeout: 2000 } },
          { tapOn: { id } },
          { waitForAnimationToEnd: { timeout: 2000 } },
          { eraseText: 30 },
          { inputText: value },
          ...hideKeypad,
          { waitForAnimationToEnd: { timeout: 1500 } },
        ],
      },
    });
  }
  /** A text field inside a sheet or dialog (no dismiss drag afterwards). */
  write(id, value) {
    return this.add(
      { tapOn: { id } },
      { waitForAnimationToEnd: { timeout: 1500 } },
      { eraseText: 40 },
      { inputText: value },
    );
  }
  /**
   * The last control of a long form. iOS reaches it with fixed end-of-page swipes and taps its
   * visible label (off-screen nodes are listed as visible there); Android reveals its real bounds.
   */
  atBottom(id, label) {
    if (this.os === 'android') return this.tap(id);
    const toBottom = {
      repeat: {
        times: 8,
        commands: [{ swipe: { start: '50%, 85%', end: '50%, 15%', duration: 700 } }],
      },
    };
    return this.add(
      toBottom,
      { waitForAnimationToEnd: { timeout: 3000 } },
      toBottom,
      { waitForAnimationToEnd: { timeout: 3000 } },
      { tapOn: { text: esc(label) } },
      { waitForAnimationToEnd: { timeout: 3000 } },
    );
  }
  /** Waits in place (renewal windows), never a device clock change. */
  idle(seconds) {
    if (this.os === 'android') return this.add({ sleep: seconds * 1000 });
    // Maestro has no sleep: an optional wait for text that never appears holds for the timeout.
    return this.add({
      extendedWaitUntil: {
        visible: '__loto_idle_never__',
        timeout: seconds * 1000,
        optional: true,
      },
    });
  }
  /** The n-th match of a text (0-based, in screen order). */
  tapIndex(text, index) {
    this.reach(T(text), { tap: true });
    return this.add(
      { tapOn: { text: T(text), index } },
      { waitForAnimationToEnd: { timeout: 2000 } },
    );
  }
  /**
   * The platform document picker opened by the app: the synthetic statement placed in the
   * device's own local storage is chosen by its name (iOS Files "On My iPhone"; Android Downloads).
   */
  pickFile(name) {
    const file = T(name);
    if (this.os === 'android')
      return this.add(
        { extendedWaitUntil: { visible: file, timeout: 30000 } },
        { tapOn: { text: file } },
        { waitForAnimationToEnd: { timeout: 3000 } },
      );
    // iOS Files: the file cell's own identifier ("<name>, <type>") selects it; its label does not.
    const cell = { id: `${esc(name)}, ${esc(name.split('.').pop())}` };
    return this.add(
      { waitForAnimationToEnd: { timeout: 4000 } },
      {
        runFlow: {
          when: { notVisible: cell },
          commands: [
            { tapOn: { text: 'Browse', optional: true } },
            { waitForAnimationToEnd: { timeout: 2000 } },
            { tapOn: { text: 'On My iPhone', optional: true } },
            { waitForAnimationToEnd: { timeout: 2000 } },
          ],
        },
      },
      { extendedWaitUntil: { visible: cell, timeout: 30000 } },
      { tapOn: cell },
      { waitForAnimationToEnd: { timeout: 3000 } },
    );
  }
  /** Signs in as one synthetic user (after signing out whoever is signed in). */
  /** The Expo development client may open its developer menu over the app at launch: close it. */
  devMenu() {
    return this.optional('Runtime version.*', [
      this.os === 'android' ? { back: {} } : { tapOn: { id: 'xmark' } },
      { waitForAnimationToEnd: { timeout: 2000 } },
    ]);
  }
  login(userKey) {
    const user = this.state.users[userKey];
    if (!user) throw new Error(`Unknown synthetic user ${userKey}`);
    this.add(
      { launchApp: { stopApp: true } },
      { extendedWaitUntil: { visible: { id: 'login-email|session-menu' }, timeout: 90000 } },
      { waitForAnimationToEnd: { timeout: 5000 } },
    );
    this.devMenu();
    // A stored session the app could not renew at launch must be verified before anything else.
    this.optional('Verificar sessão', [
      { tapOn: { text: 'Verificar sessão' } },
      { waitForAnimationToEnd: { timeout: 5000 } },
      { waitForAnimationToEnd: { timeout: 5000 } },
    ]);
    // A restored client editor (see below) would cover Conta: discard it before signing out.
    this.optional('Novo cliente', [
      { tapOn: { text: 'Cancelar' } },
      { waitForAnimationToEnd: { timeout: 2500 } },
    ]);
    this.optional({ id: 'session-menu' }, [
      { tapOn: { id: 'session-menu' } },
      { waitForAnimationToEnd: { timeout: 5000 } },
      // At accessibility text sizes the account sheet scrolls: upward drags reveal Sair (a
      // downward drag would dismiss the sheet).
      {
        repeat: {
          while: { notVisible: { id: 'logout' } },
          times: 6,
          commands: [{ swipe: { start: '50%, 80%', end: '50%, 50%', duration: 600 } }],
        },
      },
      // A session whose renewal was just revoked signs itself out meanwhile: Sair may be gone.
      { runFlow: { when: { visible: { id: 'logout' } }, commands: [{ tapOn: { id: 'logout' } }] } },
      {
        runFlow: {
          when: { visible: 'Sair da conta\\?' },
          commands: [{ tapOn: { text: 'Sair e manter os dados' } }],
        },
      },
    ]);
    // A stored session that fails to renew at launch re-renders the sign-in form a moment later:
    // let it settle before typing.
    const email = [
      // iOS: the field may still hold the last e-mail, longer than it shows: a tap mid-text would
      // erase only what precedes the caret, so the caret goes to the right end first.
      this.os === 'android'
        ? { tapOn: { id: 'login-email' } }
        : { tapOn: { id: 'login-email', point: '97%,50%' } },
      ...(this.os === 'android'
        ? [{ longPressOn: { id: 'login-email' } }, { eraseText: 1 }]
        : [{ eraseText: 100 }]),
      { inputText: user.email },
      // Android: close the keypad, so the password field below is not under it.
      ...(this.os === 'android' ? [{ pressKey: 'Back' }] : []),
    ];
    const password = [
      { tapOn: { id: 'login-password' } },
      ...(this.os === 'android' ? [] : [{ eraseText: 100 }]),
      { inputText: user.password },
    ];
    const signIn = [
      // iOS: notices above the form (a session that failed to renew) can push the password field
      // under the open keypad, where a tap never focuses it: the lower field is typed first.
      ...(this.os === 'android' ? [...email, ...password] : [...password, ...email]),
      // With a hardware keyboard attached iOS shows no software keyboard to hide.
      this.os === 'android' ? { pressKey: 'Enter' } : { hideKeyboard: { optional: true } },
      {
        runFlow: {
          when: { visible: 'Save Password\\?' },
          commands: [{ tapOn: { text: 'Not Now' } }],
        },
      },
      {
        runFlow: {
          when: { visible: { id: 'login-submit' } },
          commands: [{ tapOn: { id: 'login-submit' } }],
        },
      },
      { waitForAnimationToEnd: { timeout: 5000 } },
      // iOS may offer to save the password only after the sign-in is sent.
      {
        runFlow: {
          when: { visible: 'Save Password\\?' },
          commands: [{ tapOn: { text: 'Not Now' } }],
        },
      },
    ];
    this.add(
      { extendedWaitUntil: { visible: { id: 'login-email' }, timeout: 60000 } },
      { waitForAnimationToEnd: { timeout: 5000 } },
      ...signIn,
    );
    // A form re-rendered mid-typing keeps only part of the e-mail: still on the form, sign in again.
    this.optional({ id: 'login-email' }, signIn);
    // Signing in restores the user's last screen, including an unsent client draft from an earlier,
    // interrupted run, whose editor reopens over the menu: discard it with its own Cancelar.
    this.optional('Novo cliente', [
      { tapOn: { text: 'Cancelar' } },
      { waitForAnimationToEnd: { timeout: 2500 } },
    ]);
    this.optional('Save Password\\?', [{ tapOn: { text: 'Not Now' } }]);
    // A branch that failed to open (a dropped connection) offers its own retry: take it once.
    this.optional('Tentar abrir novamente', [
      { tapOn: { text: 'Tentar abrir novamente' } },
      { waitForAnimationToEnd: { timeout: 5000 } },
    ]);
    return this.add({ extendedWaitUntil: { visible: { id: 'navigation-menu' }, timeout: 90000 } });
  }
  /** Continues the signed-in app (secure-store session) without a new login. */
  resume() {
    this.add(
      { launchApp: { stopApp: false } },
      { extendedWaitUntil: { visible: { id: 'navigation-menu' }, timeout: 90000 } },
    );
    return this.devMenu().ackDay();
  }
  done(name) {
    return { flow: this.commands, asserts: this.asserts, name };
  }
}
const flow = (c) => new Flow(c.os, c.state);
/**
 * A step run against the owned API. `expects` names the exchanges its API assertions rely on —
 * `[proxy ]METHOD /path/{param}[ status]` (status: 404, 4xx; 2xx when omitted) — and the portable
 * manifest carries them, so the verifier requires each in the hook's recorded exchanges, with a
 * readback value it returned.
 */
const hook = (name, fn, expects = []) => ({ hook: fn, name, expects });
/** A hook that runs even after an earlier failure (restores authority or device settings). */
const cleanup = (name, fn, expects = []) => ({ hook: fn, name, always: true, expects });
/** An existing M5/M6/M7 generator's journey, run on the same native runner. */
const generated = (script, journey, asserts, env) => ({
  generator: { script, journey, env },
  asserts,
  name: `${script} ${journey}`,
});

/* Synthetic people ------------------------------------------------------------------------------ */

const person = (c, role) => c.state.day.os[c.os].people[role].key;
const operator = (c, role) => c.state.day.os[c.os].operators[role];
const R = (c) => c.state.report.os[c.os];
const today = async (c) => (await c.get('/branch/current')).branchLocalDate;
/** Year and month of a date, as the routes name them. */
const ym = (date) => ({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) });
/** The same month in the routes' own query. */
const ymQuery = ({ year, month }) => `year=${year}&month=${month}`;
/** The month after. */
const nextMonth = ({ year, month }) =>
  month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
/** The month before. */
const previousMonth = ({ year, month }) =>
  month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
/** The month of the reports' own data, as the fixture chose it (see native-report-fixture). */
const dataMonthOf = (c) => {
  const day = c.state.report.shared.today;
  if (Number(day.slice(8, 10)) > 7) return day.slice(0, 7);
  const d = new Date(`${day.slice(0, 8)}01T12:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 7);
};
/** A per-OS Admin, invited through the ordinary invitation flow and local Mailpit capture. */
async function ensureAdmin(c) {
  const r = R(c);
  if (r.admin) return r.admin;
  const key = `reportAdmin${c.os === 'ios' ? 'iOS' : 'Android'}`;
  const user = {
    email: `${key.toLowerCase()}@example.invalid`,
    password: randomBytes(12).toString('base64url'),
  };
  must('invite', await c.call('POST', '/invitation', { email: user.email, role: 'Admin' }));
  let token = null;
  for (let attempt = 0; attempt < 40 && !token; attempt++) {
    const search = await (
      await fetch(
        `${c.state.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${user.email}"`)}`,
      )
    ).json();
    for (const message of search.messages) {
      const full = await (await fetch(`${c.state.mailUrl}/api/v1/message/${message.ID}`)).json();
      token = /#token=([A-Za-z0-9%._~-]+)/.exec(`${full.Text}\n${full.HTML}`)?.[1] ?? token;
    }
    if (!token) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!token) throw new Error('Admin invitation not captured.');
  must(
    'register',
    await c.api('POST', '/invitation/register', {
      token: decodeURIComponent(token),
      name: `Admin Relatórios ${c.os === 'ios' ? 'iOS' : 'Android'}`,
      password: user.password,
    }),
  );
  c.state.users[key] = user;
  r.admin = key;
  await c.save();
  return key;
}
async function setRole(c, userKey, role) {
  const users = (await c.get('/branch/users')).branchUsers;
  const member = users.find((u) => u.email === c.state.users[userKey].email);
  if (!member) throw new Error('Member not found');
  return must('role', await c.call('PUT', `/branch/users/${member.id}/role`, { role }));
}

/**
 * Brings a fixture turno back to Submitted, whatever an earlier case left it at (R05 rejects,
 * corrects and approves the platform's October 20 close; R06 approves it in its review): an
 * approved one is reopened by the runner's Admin (October is never locked), then counted with the
 * fixture's figures, conferred and submitted again through the same supported commands the device
 * sends, before any device login in the case. A Rejected close is corrected by Member A, whose
 * window the rejection opens. A Draft (a reopened past day) has no Member window, so the runner's
 * Admin — never the manager who approves it in a journey — records, confers and submits it: a
 * manager records for any custodian, and the approver stays independent of the submitter.
 */
async function submitAgain(ctx, c, id) {
  let s = await ctx.get(`/session/${id}`);
  const found = s.status;
  if (s.status === 'Approved') {
    const read = await ctx.call('GET', `/session/${id}`);
    must(
      'reopen',
      await ctx.call('POST', `/session/${id}/reopen`, undefined, {
        'If-Match': read.etag,
        ...ctx.key(),
      }),
    );
    s = await ctx.get(`/session/${id}`);
  }
  if (s.status === 'Rejected' || s.status === 'Draft') {
    const token = await ctx.tokenOf(s.status === 'Rejected' ? person(c, 'memberA') : 'ana');
    const read = async () =>
      must('session', await ctx.api('GET', `/session/${id}`, undefined, token));
    let current = await read();
    must(
      'items',
      await ctx.api(
        'PUT',
        `/session/${id}/items`,
        { items: countBody(c, 100), notes: 'Contagem sintética dos relatórios.' },
        token,
        { 'If-Match': current.etag },
      ),
    );
    current = await read();
    let k = current.body.count;
    must(
      'conferir',
      await ctx.api(
        'POST',
        `/session/${id}/conferir`,
        {
          confirmationToken: k.confirmationToken,
          countRevision: k.countRevision,
          ledgerRevision: k.ledgerRevision,
          openingRevision: k.openingRevision,
        },
        token,
        { ...ctx.key(), 'If-Match': current.etag },
      ),
    );
    current = await read();
    k = current.body.count;
    must(
      'submit',
      await ctx.api(
        'POST',
        `/session/${id}/submit`,
        {
          attemptId: k.confirmedAttempt.id,
          countRevision: k.countRevision,
          ledgerRevision: k.ledgerRevision,
          openingRevision: k.openingRevision,
        },
        token,
        { 'If-Match': current.etag },
      ),
    );
    s = await ctx.get(`/session/${id}`);
  }
  return { found, status: s.status };
}

/* Journeys ------------------------------------------------------------------------------------- */

export const journeys = {
  /** R01 — entry by Manager/Admin/unlinked Manager; Member denied before any protected read; role reduction while a dialog is open. */
  async R01(c) {
    const admin = await ensureAdmin(c);
    const member = person(c, 'memberA');
    let since = '';
    return [
      // The window opens after the Member's sign-in: the app may first restore the previous
      // user's session (and its reads) at launch.
      flow(c).login(member).done('member signed in'),
      hook('mark', async () => {
        since = new Date().toISOString();
        return {};
      }),
      flow(c)
        .link('relatorios/dashboard')
        .see('Seu perfil não tem acesso a este destino.', 'R01.member-dashboard-denied')
        .shot('r01-member-denied')
        .link(`gestao/funcionarios/${operator(c, 'memberA')}/demonstrativo`)
        .see('Seu perfil não tem acesso a este destino.', 'R01.member-statement-denied')
        .link('relatorios/conciliacao')
        .see('Seu perfil não tem acesso a este destino.', 'R01.member-banking-denied')
        .done('member denied'),
      hook(
        'no protected read by the Member',
        async (ctx) => {
          const requests = await ctx.proxy.requests(since);
          const protectedReads = requests.filter((r) =>
            /^\/(report\/(management-overview|employee-statement|daily-ledger)|bank-statement|bank-receipt|people)/i.test(
              r.path,
            ),
          );
          return {
            readbacks: {
              lastRequest: requests.at(-1)?.path ?? null,
              derived: { memberWindowRequests: requests.length },
            },
            asserts: { 'R01.no-protected-read': protectedReads.length === 0 || protectedReads },
          };
        },
        ['proxy GET /requests'],
      ),
      flow(c)
        .login(person(c, 'unlinked'))
        .link('relatorios/dashboard')
        .waitId('dashboard-queue', 'R01.unlinked-manager-dashboard', 90000)
        .shot('r01-unlinked-dashboard')
        .done('unlinked manager'),
      flow(c)
        .login(admin)
        .link('relatorios/resultado')
        .waitId('result-summary', 'R01.admin-result', 90000)
        .done('admin'),
      flow(c)
        .login(person(c, 'manager'))
        .link(`relatorios/fechamento-mensal/2026/10`)
        .waitId('month-close-title', 'R01.manager-month-close', 90000)
        .link('relatorios/dashboard')
        .waitId('dashboard-queue')
        .done('manager open'),
      hook('reduce role to Member', async (ctx) => {
        await setRole(ctx, person(c, 'manager'), 'Member');
        return {};
      }),
      flow(c)
        .resume()
        // Renewal (1-minute tokens) or the next authority read applies the reduced role.
        .seeRegex(
          '.*(Entendi a mudança de acesso|Seu acesso nesta filial mudou|Seu perfil não tem acesso).*',
          'R01.role-reduction-detected',
          150000,
        )
        .absent('Pendências de hoje', 'R01.dashboard-content-gone')
        .shot('r01-role-reduced')
        .done('role reduced'),
      cleanup(
        'restore role',
        async (ctx) => {
          await setRole(ctx, person(c, 'manager'), 'Manager');
          const email = ctx.state.users[person(c, 'manager')].email;
          const role =
            (await ctx.get('/branch/users')).branchUsers.find((u) => u.email === email)?.role ??
            null;
          return {
            readbacks: { role },
            asserts: { 'R01.role-restored': role === 'Manager' || role },
          };
        },
        ['GET /branch/users'],
      ),
    ];
  },

  /** R02 — daily ledger: two pages with constant whole-window totals, drill-down and return, inactive account. */
  async R02(c) {
    const shared = c.state.report.shared;
    const from = '2026-11-01';
    const to = c.state.report.shared.today;
    const q = (page) =>
      `/report/daily-ledger?AccountId=${shared.bankPaged}&DateFrom=${from}&DateTo=${to}&Page=${page}&PageSize=50`;
    const [p1, p2] = [await c.get(q(1)), await c.get(q(2))];
    const target = p2.items[2];
    const closing = brl(p1.closingBalance);
    return [
      flow(c)
        .login(person(c, 'manager'))
        .link(`relatorios/movimento?accountId=${shared.bankPaged}&from=${from}&to=${to}`)
        .waitId('ledger-summary', 'R02.summary-visible', 90000)
        .see(`Saldo final: ${closing}`, 'R02.page1-closing-from-server')
        .see(`Movimentos no período: ${p1.totalCount}`, 'R02.page1-count-from-server')
        .shot('r02-page1')
        // The pager sits under the page's 50 rows, past what a downward search reaches in its
        // budget on iOS: the page is carried to its end and the pager searched upward from there.
        .toEnd()
        .tapText('Próxima página', { up: true, budget: 60 })
        .see('Página 2 de 2', 'R02.page2', 30000, { budget: 90 })
        .see(`Saldo final: ${closing}`, 'R02.page2-same-whole-window-total')
        .shot('r02-page2')
        .tap(`ledger-open-${target.id}`)
        .waitId('detail-summary', 'R02.drilldown-transaction', 60000)
        .see(target.description ?? target.transactionTypeName, 'R02.drilldown-identity')
        .back()
        .see('Página 2 de 2', 'R02.return-same-page', 30000, { budget: 90 })
        .waitId(`ledger-row-${target.id}`, 'R02.return-same-row')
        .shot('r02-return')
        .link(`relatorios/movimento?accountId=${shared.bankInactive}&from=${from}&to=${to}`)
        .see('Inativa', 'R02.inactive-account-readable', 30000, { up: true })
        .shot('r02-inactive')
        .done('ledger pages and drill-down'),
      hook(
        'ledger readback',
        async (ctx) => {
          // Both pages read again after the flow: the whole-window totals the screen showed on each
          // page are the server's, and equal on both.
          const [a, b] = [await ctx.get(q(1)), await ctx.get(q(2))];
          return {
            readbacks: {
              totalCount: a.totalCount,
              closing: a.closingBalance,
              page2Closing: b.closingBalance,
            },
            asserts: {
              'R02.server-totals-page-independent':
                (a.closingBalance === b.closingBalance &&
                  a.totalIn === b.totalIn &&
                  a.totalOut === b.totalOut &&
                  a.closingBalance === p1.closingBalance) ||
                'totals differ by page',
              'R02.two-pages': a.totalPages === 2 || a.totalPages,
            },
          };
        },
        ['GET /report/daily-ledger'],
      ),
    ];
  },

  /** R08 — Dashboard sections and links; atomic read failure; queue stays the Gestão home. */
  async R08(c) {
    const facts = {};
    const sections = [
      'queue',
      'recent',
      'variance',
      'reconciliation',
      'fiado',
      'cheques',
      'upcoming',
      'accounts',
      'operators',
      'hours',
      'financial',
    ];
    const f = flow(c).login(person(c, 'manager'));
    // Login may restore the last validated destination; the Gestão home is opened explicitly.
    f.link('gestao/fila');
    f.waitId('queue-day-stepper', 'R08.queue-is-home', 90000);
    f.tap('queue-open-dashboard');
    // Each section's scope line: a whole section can be taller than the screen (the recent
    // closes list grows with the fixture), and a search only settles on a fully visible node.
    // The accounts section lists every cashbox: a long page, so longer bounded searches.
    for (const s of sections)
      f.waitId(`dashboard-${s}-scope`, `R08.section-${s}`, 60000, { budget: 60 });
    f.shot('r08-dashboard');
    f.tap('dashboard-open-upcoming', { budget: 60 })
      .waitId('upcoming-summary', 'R08.upcoming-from-dashboard', 60000)
      .see('Vencimentos de', 'R08.upcoming-window');
    // The native back (iOS edge swipe, Android system Back) returns to the Dashboard and spends its
    // shell origin: the Dashboard then offers the return to the queue, not to itself.
    const toDashboard = () => f.back();
    toDashboard().waitId('dashboard-upcoming-scope', 'R08.back-to-dashboard', 60000, {
      budget: 60,
    });
    // The financial section is the last one, below every cashbox and operator card.
    f.tap('dashboard-open-financial', { budget: 120, speed: 80 }).waitId(
      'month-financial-summary',
      'R08.financial-from-dashboard',
      60000,
    );
    toDashboard().waitId('dashboard-financial-scope', 'R08.back-to-dashboard-2', 60000, {
      budget: 120,
      speed: 80,
    });
    // The Dashboard is a separate overview: its return goes to the queue, still the Gestão home.
    f.toTop();
    f.tapText('Voltar para Fila de trabalho', { up: true, budget: 60, speed: 80 }).waitId(
      'queue-day-stepper',
      'R08.dashboard-returns-to-queue',
      60000,
    );
    return [
      f.done('dashboard'),
      hook('arm dashboard read failure', async (ctx) => {
        facts.armedAt = new Date().toISOString();
        await ctx.proxy.arm('fail-read', 'GET', '^/report/management-overview$');
        return {};
      }),
      flow(c)
        .resume()
        .link('relatorios/dashboard')
        .waitId('dashboard-error', 'R08.atomic-read-failure', 30000, { now: true })
        .absent('Pendências de hoje', 'R08.no-partial-sections')
        .shot('r08-dashboard-error')
        .add({ tapOn: { id: 'dashboard-retry' } })
        .waitId('dashboard-queue-scope', 'R08.retry-recovers', 60000)
        .done('dashboard failure and retry'),
      // The proof requires the dashboard's own requests as ordered records (the first read since
      // the arm failed, a later one was served) in the proxy log read here and in the app traffic
      // of the failure-and-retry flow.
      hook(
        'one failed overview read, then the retry read the server',
        async (ctx) => {
          await ctx.proxy.disarm();
          const reads = (await ctx.proxy.requests(facts.armedAt)).filter(
            (x) => x.method === 'GET' && x.path === '/report/management-overview',
          );
          const overview = await ctx.get('/report/management-overview');
          return {
            readbacks: {
              reads: reads.map((x) => ({
                method: x.method,
                path: x.path,
                status: x.status,
                fault: x.fault,
                at: x.at,
              })),
              asOfDate: overview.asOfDate,
              derived: { overview: Object.keys(overview) },
            },
            asserts: {
              'R08.api-failed-read-then-retry':
                (reads[0]?.status >= 500 && reads.slice(1).some((x) => x.status === 200)) || reads,
              'R08.api-overview-served':
                (typeof overview === 'object' && Object.keys(overview).length > 0) || overview,
            },
          };
        },
        [
          'proxy GET /requests: GET /report/management-overview 5xx > 200',
          'GET /report/management-overview',
        ],
      ),
    ];
  },

  /** R17 — destinations through the real shell menu, a cold deep link and an unresolved id. */
  async R17(c) {
    const f = flow(c).login(person(c, 'manager'));
    // Login may restore the last validated area (a linked manager's Meu turno): the menu is read
    // from the Gestão home.
    f.link('gestao/fila').waitId('queue-day-stepper', undefined, 90000);
    for (const [title, id] of [
      ['Resultado por classe', 'result-summary'],
      ['Diferenças por pessoa', 'personal-threshold'],
      ['Conciliação de extrato', 'statement-evidence-note'],
      ['Lotes de cartão e PIX', 'settlement-providers'],
      ['Recolhimento e banco', 'movement-form'],
      ['Sorteios especiais', 'draws-catalog'],
    ]) {
      f.tap('navigation-menu')
        .tapText(title, { asFound: true })
        .waitId(id, `R17.menu-${id}`, 60000);
    }
    f.shot('r17-menu');
    // Cold deep link: the app is stopped, then opened straight into a report with its filters.
    // A development build first shows its launcher on a cold link (a release build opens the app
    // directly); choosing the project loads it and the app then routes to the pending link.
    f.add({ stopApp: {} })
      .link(`relatorios/cheques?basis=Occurred`)
      .add({
        extendedWaitUntil: { visible: `.*(:${METRO_PORT}|Cheques em aberto).*`, timeout: 60000 },
      })
      .optional(`.*:${METRO_PORT}.*`, [{ tapOn: { text: `.*:${METRO_PORT}.*` } }])
      .waitId('cheques-scope', 'R17.cold-deep-link', 90000)
      .see('Por data do evento', 'R17.deep-link-filter-retained');
    f.link(`relatorios/recebimentos/00000000-0000-4000-8000-000000000000`).waitId(
      'receipt-error',
      'R17.unresolved-id-honest',
      60000,
    );
    f.shot('r17-unresolved');
    // A known OFX import reopens by its exact id from a fresh reconciliation screen; a malformed id
    // cannot be sent and an unknown one is answered honestly.
    const importId = R(c).r11?.importId;
    if (!importId) throw new Error('R17 reopens the OFX import of R11: run R11 on this OS first.');
    f.link('relatorios/conciliacao')
      .waitId('statement-open-import', undefined, 60000)
      .type('import-by-id-input', 'extrato-m8')
      .see('Este não é um identificador válido.', 'R17.import-id-malformed-refused')
      .type('import-by-id-input', '00000000-0000-4000-8000-000000000000')
      .tap('import-by-id-open')
      .waitId('statement-read-error', 'R17.import-id-unknown-honest', 60000);
    // The field still holds the unknown id, longer than the field shows: a tap lands mid-text, so
    // iOS clears it from its right end (twice), and the exact id is pasted, as the field asks.
    // Android's runner erases from the end of the text by itself.
    if (c.os === 'ios')
      f.waitId('import-by-id-input')
        .add(
          { tapOn: { id: 'import-by-id-input', point: '97%,50%' } },
          { eraseText: 40 },
          { tapOn: { id: 'import-by-id-input', point: '97%,50%' } },
          { eraseText: 40 },
          { setClipboard: importId },
          'pasteText',
        )
        .hide();
    else f.type('import-by-id-input', importId);
    f.tap('import-by-id-open')
      .waitId('statement-title', 'R17.import-reopened-by-id', 60000)
      .shot('r17-import-by-id');
    return [
      f.done('menu, cold link, unresolved ids, import by id'),
      hook(
        'the unresolved ids are absent and the import exists on the server',
        async (ctx) => {
          // The honest errors above must match the server: no receipt or import has that id here.
          const read = await ctx.call('GET', '/bank-receipt/00000000-0000-4000-8000-000000000000');
          const unknown = await ctx.call(
            'GET',
            '/bank-statement/00000000-0000-4000-8000-000000000000',
          );
          const known = await ctx.call('GET', `/bank-statement/${importId}`);
          return {
            readbacks: {
              unresolvedStatus: read.status,
              unknownImportStatus: unknown.status,
              importId: known.body?.id ?? null,
              derived: { importLines: known.body?.lines?.length ?? null },
            },
            asserts: {
              'R17.api-unresolved-id-absent': read.status === 404 || read.status,
              'R17.api-unknown-import-absent': unknown.status === 404 || unknown.status,
              'R17.api-import-readable': known.status === 200 || known.status,
            },
          };
        },
        ['GET /bank-receipt/{id} 404', 'GET /bank-statement/{id} 404', 'GET /bank-statement/{id}'],
      ),
    ];
  },
};

/* Shared journey helpers ------------------------------------------------------------------------ */

const dayOf = (c) => c.state.day.os[c.os];
const product = (c, name) => c.state.day.products.find((p) => p.name === name).id;
/** "280,00" — the amount part of a pt-BR money text (positive values). */
const num = (value) => brl(value).replace(/^.*R\$ /, '');
const dmy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const addDays = (iso, days) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
/**
 * The cockpit reads every page of today's sessions (50 per page, newest first), and a Member reads
 * only the cashboxes granted to them. This OS's Member A holds its second cashbox today; newer
 * turnos that Member B holds on extra cashboxes of the same terminal, also granted to Member A,
 * push that row past the first page of Member A's own list (Outros caixas still lists only Member
 * A's turnos). Idempotent across runs: extra cashboxes an earlier run left count first.
 * `revokePadding` takes Member A's grants to them back once the cockpit was read.
 */
const PADDING = 'Caixa P';
async function pushSecondCashboxPastFirstPage(c, flow) {
  const day = await today(c);
  const mine = flow.state.day.os[flow.os];
  const memberA = mine.operators.memberA;
  await ensureSession(c, mine.second, memberA, mine.people.memberA.key);
  const token = await c.tokenOf(mine.people.memberA.key);
  const route = (page) => `/session?DateFrom=${day}&DateTo=${day}&Page=${page}&PageSize=50`;
  const memberPage = async (page) =>
    must('member list', await c.api('GET', route(page), undefined, token)).body;
  const granted = new Set(
    must('grants', await c.call('GET', `/operator/${memberA}/accounts`)).body.operatorAccounts.map(
      (g) => g.accountId,
    ),
  );
  const grant = async (accountId) => {
    if (granted.has(accountId)) return;
    must('grant', await c.call('POST', `/operator/${memberA}/accounts`, { accountId }));
    granted.add(accountId);
  };
  for (let page = 1; ; page++) {
    const body = await c.get(route(page));
    for (const row of body.items)
      if (
        row.accountName.startsWith(PADDING) &&
        row.custody.custodianOperatorId === mine.operators.memberB
      )
        await grant(row.accountId);
    if (!body.hasNext) break;
  }
  let created = 0;
  let rows = (await memberPage(1)).items;
  while (rows.some((row) => row.accountId === mine.second) && created < 120) {
    const account = must(
      'cashbox',
      await c.call('POST', '/account/terminal', {
        name: `${PADDING}${Date.now() % 1000000}-${created}`,
        createTabAccount: true,
        terminalId: mine.terminal,
      }),
    ).body;
    must(
      'grant',
      await c.call('POST', `/operator/${mine.operators.memberB}/accounts`, {
        accountId: account.id,
      }),
    );
    await grant(account.id);
    await ensureSession(c, account.id, mine.operators.memberB, mine.people.memberB.key);
    created++;
    if (created % 5 === 0 || created > 45) rows = (await memberPage(1)).items;
  }
  rows = (await memberPage(1)).items;
  const all = [];
  for (let page = 1; ; page++) {
    const body = await memberPage(page);
    all.push(...body.items);
    if (!body.hasNext) break;
  }
  const second = all.find((row) => row.accountId === mine.second);
  return {
    created,
    memberToday: all.length,
    secondOnFirstPage: rows.some((row) => row.accountId === mine.second),
    secondName: second?.accountName ?? null,
  };
}
/** Takes back Member A's grants to the extra cashboxes (their turnos stay with Member B). */
async function revokePadding(c, flow) {
  const memberA = flow.state.day.os[flow.os].operators.memberA;
  const grants = must('grants', await c.call('GET', `/operator/${memberA}/accounts`)).body
    .operatorAccounts;
  let revoked = 0;
  for (const g of grants.filter((x) => x.accountName.startsWith(PADDING))) {
    must('revoke', await c.call('DELETE', `/operator/${memberA}/accounts/${g.accountId}`));
    revoked++;
  }
  return revoked;
}
/** One active turno today on a cashbox for its Member custodian (supported start command). */
async function ensureSession(c, accountId, operatorId, memberKey) {
  let proposal = await c.get(`/session/opening-proposal?accountId=${accountId}`);
  if (proposal.activeSessionId) {
    const active = await c.get(`/session/${proposal.activeSessionId}`);
    if (active.date.slice(0, 10) >= (await today(c))) return proposal.activeSessionId;
    // A proof that spans midnight finds the Member's turno from an earlier day still open: today's
    // rows cannot enter it, so the Member counts, confers, sends and finishes it first.
    await closeEarlierTurno(c, proposal.activeSessionId, memberKey);
    proposal = await c.get(`/session/opening-proposal?accountId=${accountId}`);
  }
  const opening = proposal.isMissing
    ? { explicitZero: true, reason: 'Abertura sintética do caixa', custodianOperatorId: operatorId }
    : {
        custodianOperatorId: operatorId,
        sourceKind: proposal.sourceKind,
        sourceId: proposal.sourceId,
        sourceRevision: proposal.sourceRevision,
        // The proposed opening is acknowledged product by product, exactly as proposed.
        items: (proposal.items ?? [])
          .filter((item) => item.value !== null && item.value !== undefined)
          .map((item) => ({ productId: item.productId, value: item.value })),
      };
  // The Member starts their own turno (a Member's API login happens before their device login).
  const token = await c.tokenOf(memberKey);
  const started = must(
    'session start',
    await c.api('POST', '/session/start', { accountId, opening }, token, c.key()),
  ).body;
  return started.id ?? started.session?.id;
}
/**
 * With 1-minute tokens a write that meets expiry is refused once and never replayed (by design).
 * Before a flow that starts with a write, wait for the device's next token renewal (its own traffic
 * through the loopback fault proxy), so the write goes out on a fresh token.
 */
// The app renews only when a poll meets an expired token (every 60–105 s at 1-minute tokens, one
// poll each 45 s): wait long enough to see one, so the following write meets a fresh token.
async function awaitFreshToken(c, maxMs = 150000) {
  const started = Date.now();
  const since = new Date(started - 500).toISOString();
  while (Date.now() - started < maxMs) {
    const renewed = (await c.proxy.requests(since)).find(
      (x) =>
        x.method === 'POST' &&
        ['/user/renew-token', '/user/login'].includes(x.path) &&
        x.status === 200,
    );
    if (renewed) return renewed.at;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The app renewed no token in ${maxMs / 1000} s.`);
}
/**
 * The report on screen reads itself again right after a renewal: waits until that read was answered,
 * so a fault armed next meets the read that comes after it.
 */
async function awaitReread(c, path, since, maxMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < maxMs) {
    const read = (await c.proxy.requests(since)).some(
      (x) => x.method === 'GET' && x.path === path && x.status === 200 && x.answeredAt,
    );
    if (read) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`The screen did not read ${path} again in ${maxMs / 1000} s.`);
}
/**
 * Closes an earlier day's open turno as the server requires: a Member may only confer the same
 * day's count, so the distinct Admin identity counts, confers and sends it (as a manager resolves a
 * leftover Draft) and the Member, its custodian, finishes it.
 */
async function closeEarlierTurno(c, id, memberKey) {
  const read = async () => must('session', await c.call('GET', `/session/${id}`));
  let current = await read();
  must(
    'items',
    await c.call(
      'PUT',
      `/session/${id}/items`,
      { items: countBody(c, 100), notes: 'Fechamento sintético do dia anterior.' },
      { 'If-Match': current.etag },
    ),
  );
  current = await read();
  let k = current.body.count;
  must(
    'conferir',
    await c.call(
      'POST',
      `/session/${id}/conferir`,
      {
        confirmationToken: k.confirmationToken,
        countRevision: k.countRevision,
        ledgerRevision: k.ledgerRevision,
        openingRevision: k.openingRevision,
      },
      { ...c.key(), 'If-Match': current.etag },
    ),
  );
  current = await read();
  k = current.body.count;
  must(
    'submit',
    await c.call(
      'POST',
      `/session/${id}/submit`,
      {
        attemptId: k.confirmedAttempt.id,
        countRevision: k.countRevision,
        ledgerRevision: k.ledgerRevision,
        openingRevision: k.openingRevision,
      },
      { 'If-Match': current.etag },
    ),
  );
  const token = await c.tokenOf(memberKey);
  current = must('session', await c.api('GET', `/session/${id}`, undefined, token));
  must(
    'finish',
    await c.api('POST', `/session/${id}/finish`, {}, token, {
      ...c.key(),
      'If-Match': current.etag,
    }),
  );
}
/** The first month after the current lock date (June when never locked), with its readiness. */
async function nextLockMonth(c) {
  const setting = await c.get('/setting');
  const lock = setting.lockDate.slice(0, 10);
  let year = 2026;
  let month = 6;
  if (!lock.startsWith('0001')) {
    year = Number(lock.slice(0, 4));
    month = Number(lock.slice(5, 7)) + 1;
    if (month === 13) {
      year++;
      month = 1;
    }
  }
  const report = await c.get(`/report/monthly-reconciliation/${year}/${month}`);
  return {
    year,
    month,
    ready: report.lockReady,
    lockDate: setting.lockDate,
    version: setting.version,
    report,
  };
}

/* Journeys (continued) ------------------------------------------------------------------------- */

Object.assign(journeys, {
  /** R03 — fiado debt/credit/aging/FIFO, statement → PIX and cash payments, refreshed report; empty vs failure. */
  async R03(c) {
    const r = R(c);
    const o = dayOf(c);
    const T = c.state.day.types;
    const facts = {};
    return [
      hook('turno for the cash leg and balances before', async (ctx) => {
        facts.session = await ensureSession(
          ctx,
          o.cashbox,
          o.operators.memberA,
          person(c, 'memberA'),
        );
        facts.today = await today(ctx);
        const balance = await ctx.get(`/report/fiado/balance?AsOfDate=${facts.today}`);
        const statement = await ctx.get(
          `/client/${r.clientDebt}/fiado-statement?Page=1&PageSize=1`,
        );
        Object.assign(facts, {
          totalDebt: balance.totalDebt,
          totalCredit: balance.totalCredit,
          outstanding: statement.outstandingTotal,
        });
        return { readbacks: { before: { ...facts } } };
      }),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link('relatorios/saldo-fiado')
          .waitId('fiado-summary', 'R03.summary', 90000)
          .see(brl(facts.totalDebt), 'R03.total-debt-from-server', 30000, { up: true })
          .see(brl(facts.totalCredit), 'R03.total-credit-separate', 30000, { up: true })
          .waitId(`fiado-row-${r.clientDebt}`, 'R03.debtor-row')
          .shot('r03-debts')
          .tapText('Saldo crédito')
          // A tab change re-reads and returns the report to its top a moment after the tap.
          .settle(3000)
          .waitId(`fiado-row-${r.clientCredit}`, 'R03.creditor-row')
          .shot('r03-credits')
          .tapText('Dívidas em aberto')
          .settle(3000)
          .waitId(`fiado-row-${r.clientDebt}`)
          .tapAway(`fiado-aging-${r.clientDebt}`)
          .waitId('aging-summary', 'R03.aging-opened', 60000)
          .waitId(`aging-row-${r.history.jun10.rows.fiado}`, 'R03.aging-fifo-oldest-remaining')
          .shot('r03-aging')
          .back()
          .waitId(`fiado-row-${r.clientDebt}`, 'R03.aging-return-row')
          .tapAway(`fiado-statement-${r.clientDebt}`)
          .waitId('statement-outstanding', 'R03.statement-opened', 60000)
          .see(`${num(facts.outstanding)} · em aberto`, 'R03.statement-balance')
          .tap('statement-receive')
          .waitId('payment-balance', 'R03.payment-form', 60000)
          .choose('payment-account', o.tab)
          .fill('payment-value', '1000')
          .tap(`payment-method-${T.fiadoPix}`)
          .atBottom('payment-confirm', 'Confirmar pagamento')
          .waitId('payment-after-balance', 'R03.pix-receipt', 60000)
          .see(`${num(facts.outstanding - 10)} · em aberto`, 'R03.pix-balance-reread')
          .shot('r03-pix')
          .done('report, aging, statement and PIX payment'),
      hook(
        'PIX payment readback',
        async (ctx) => {
          const st = await ctx.get(`/client/${r.clientDebt}/fiado-statement?Page=1&PageSize=1`);
          const tx = st.items[0];
          return {
            readbacks: { afterPix: st.outstandingTotal, pixRow: tx },
            asserts: {
              'R03.api-pix-balance':
                st.outstandingTotal === facts.outstanding - 10 || st.outstandingTotal,
              'R03.api-pix-leg':
                (tx.direction === 'In' && tx.value === 10 && tx.accountId === o.tab) || tx,
            },
          };
        },
        ['GET /client/{id}/fiado-statement'],
      ),
      () =>
        flow(c)
          .login(person(c, 'memberA'))
          .link(`clientes/${r.clientDebt}/extrato`)
          .waitId('statement-outstanding', 'R03.member-statement', 60000)
          .tap('statement-receive')
          .waitId('payment-balance', undefined, 60000)
          .choose('payment-account', o.tab)
          .fill('payment-value', '500')
          .tap(`payment-method-${T.fiadoCash}`)
          .atBottom('payment-confirm', 'Confirmar pagamento')
          .waitId('payment-after-balance', 'R03.cash-receipt', 60000)
          .see(`${num(facts.outstanding - 15)} · em aberto`, 'R03.cash-balance-reread')
          .shot('r03-cash')
          .done('member cash payment'),
      hook(
        'cash payment legs',
        async (ctx) => {
          const st = await ctx.get(`/client/${r.clientDebt}/fiado-statement?Page=1&PageSize=1`);
          const rows = (
            await ctx.get(
              `/transaction?AccountId=${o.cashbox}&DateFrom=${facts.today}&DateTo=${facts.today}&PageSize=100`,
            )
          ).items;
          const leg = rows.find(
            (t) => t.value === 5 && t.direction === 'In' && t.status === 'Active',
          );
          const balance = await ctx.get(`/report/fiado/balance?AsOfDate=${facts.today}`);
          facts.totalAfter = balance.totalDebt;
          return {
            readbacks: {
              afterCash: st.outstandingTotal,
              cashLeg: leg?.id ?? null,
              totalAfter: balance.totalDebt,
            },
            asserts: {
              'R03.api-cash-balance':
                st.outstandingTotal === facts.outstanding - 15 || st.outstandingTotal,
              'R03.api-cash-leg-in-cashbox': !!leg || 'no cashbox entrada of 5,00',
              'R03.api-total-debt-moved':
                balance.totalDebt === facts.totalDebt - 15 || balance.totalDebt,
            },
          };
        },
        ['GET /client/{id}/fiado-statement', 'GET /transaction', 'GET /report/fiado/balance'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link('relatorios/saldo-fiado')
          .waitId('fiado-summary', undefined, 90000)
          .see(brl(facts.totalAfter), 'R03.report-refreshed-from-server', 30000, { up: true })
          .link('relatorios/saldo-fiado?asOf=2026-05-31')
          .waitId('fiado-empty-debt', 'R03.empty-before-history', 60000)
          .shot('r03-empty')
          .done('refreshed and empty'),
      hook('arm fiado read failure', async (ctx) => {
        await ctx.proxy.arm('fail-read', 'GET', '^/report/fiado/balance$');
        return {};
      }),
      flow(c)
        .link('relatorios/saldo-fiado?asOf=2026-05-30')
        .waitId('fiado-error', 'R03.read-failure-not-empty', 30000, { now: true })
        .absent('Nenhum cliente com dívida em aberto.', 'R03.failure-is-not-empty-state')
        .shot('r03-failure')
        .add({ tapOn: { id: 'fiado-retry' } })
        .waitId('fiado-empty-debt', 'R03.retry-recovers', 60000)
        .done('failure and retry'),
    ];
  },

  /** R04 — cheque aging (plan + standalone), basis/cutoff, upcoming; receipt → return → re-present → conversion. */
  async R04(c) {
    const r = R(c);
    const o = dayOf(c);
    const oct = r.history.oct08.rows;
    const plan = r.history.aug12.rows.plan.installments;
    const planOrigin = plan[0].id;
    const facts = {};
    return [
      hook(
        'cheque facts before',
        async (ctx) => {
          facts.today = await today(ctx);
          const aging = await ctx.get(
            `/report/cheques/open-aging?AsOfDate=${facts.today}&Page=1&PageSize=50`,
          );
          const rec = await ctx.get(`/receivable/${oct.chequeC}`);
          const st = await ctx.get(`/client/${rec.clientId}/fiado-statement?Page=1&PageSize=1`);
          // The plan's first installment: A receber opens on a window reaching its due date (the
          // fixture dates the plan on the 25th of the coming months, beyond the default 14 days).
          const first = await ctx.get(`/receivable/${planOrigin}`);
          Object.assign(facts, {
            outstanding: aging.outstandingTotal,
            chequeValue: rec.value,
            client: rec.clientId,
            fiado: st.outstandingTotal,
            state: rec.chequeState,
            firstDue: String(first.dueDate ?? '').slice(0, 10),
          });
          return {
            readbacks: {
              before: {
                outstanding: facts.outstanding,
                chequeValue: facts.chequeValue,
                client: facts.client,
                fiado: facts.fiado,
                state: facts.state,
              },
              derived: { today: facts.today, firstDue: facts.firstDue },
            },
            asserts: {
              'R04.cheque-c-deposited': rec.chequeState === 'Deposited' || rec.chequeState,
            },
          };
        },
        [
          'GET /report/cheques/open-aging',
          'GET /receivable/{id}',
          'GET /client/{id}/fiado-statement',
        ],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link('relatorios/cheques')
          .waitId('cheques-summary', 'R04.summary', 90000)
          .see(brl(facts.outstanding), 'R04.total-from-server', 30000, { up: true })
          .waitId(`cheques-group-${planOrigin}`, 'R04.plan-group')
          .waitId(`cheques-group-${oct.cheque}`, 'R04.standalone-group')
          .shot('r04-aging')
          .link('relatorios/cheques?asOf=2026-08-31')
          .see('Posição em 31/08/2026', 'R04.cutoff-applied', 60000, { up: true })
          .absentId(`cheques-group-${oct.cheque}`, 'R04.cutoff-excludes-later-cheque')
          .link(`relatorios/cheques?basis=Occurred&asOf=${facts.today}`)
          .see('Por data do evento', 'R04.basis-occurred', 60000, { up: true })
          .link(`relatorios/a-receber?instrument=Cheque&from=${facts.today}&to=${facts.firstDue}`)
          .waitId('upcoming-summary', 'R04.upcoming-opened', 60000)
          .waitId(`upcoming-row-${planOrigin}`, 'R04.upcoming-installment')
          .shot('r04-upcoming')
          .link(`relatorios/recebimentos/${r.banking.chequeDepositC}`)
          .waitId('receipt-facts', 'R04.deposit-receipt', 60000)
          .tap(`receipt-allocation-${oct.chequeC}`)
          .waitId('cheque-card', 'R04.cheque-from-receipt', 60000)
          .atBottom('cheque-action-return', 'Registrar devolução')
          // The deposited cheque already names its client: the sheet shows it read-only.
          .see('O cliente já foi identificado neste cheque.', 'R04.client-kept-from-cheque')
          .sheetType('cheque-sheet-next', dmy(addDays(facts.today, 3)))
          .sheetTap('cheque-sheet-confirm')
          .see('Devolvido', 'R04.returned', 60000)
          .shot('r04-returned')
          .done('aging, cutoff, upcoming and return from the receipt'),
      hook(
        'return readback',
        async (ctx) => {
          const rec = await ctx.get(`/receivable/${oct.chequeC}`);
          const receipt = await ctx.get(`/bank-receipt/${r.banking.chequeDepositC}`);
          const aging = await ctx.get(
            `/report/cheques/open-aging?AsOfDate=${facts.today}&Page=1&PageSize=50`,
          );
          return {
            readbacks: {
              returned: rec.chequeState,
              receiptReturned: receipt.returnedAmount,
              agingAfterReturn: aging.outstandingTotal,
            },
            asserts: {
              'R04.api-returned': rec.chequeState === 'Returned' || rec.chequeState,
              'R04.api-receipt-returned-not-credited':
                (receipt.returnedAmount === facts.chequeValue && receipt.status !== 'Confirmed') ||
                receipt,
              'R04.api-single-liability':
                aging.outstandingTotal === facts.outstanding + facts.chequeValue ||
                aging.outstandingTotal,
            },
          };
        },
        ['GET /receivable/{id}', 'GET /bank-receipt/{id}', 'GET /report/cheques/open-aging'],
      ),
      () =>
        flow(c)
          .link('relatorios/cheques')
          .waitId(`cheques-group-${oct.chequeC}`, 'R04.returned-cheque-in-aging', 60000)
          .tap(`cheques-open-${oct.chequeC}`)
          .waitId('cheque-card', undefined, 60000)
          .atBottom('cheque-action-represent', 'Reapresentar')
          .sheetTap('cheque-sheet-confirm')
          .see('Reapresentado', 'R04.represented', 60000)
          .back()
          .waitId(`cheques-group-${oct.chequeC}`, 'R04.return-to-report-row', 60000)
          .tap(`cheques-open-${oct.chequeC}`)
          .waitId('cheque-card', undefined, 60000)
          .atBottom('cheque-action-convert', 'Converter em fiado')
          .sheetChoose('cheque-sheet-account', o.tab)
          .sheetTap('cheque-sheet-confirm')
          .see('Convertido em fiado', 'R04.converted', 60000)
          .shot('r04-converted')
          .back()
          .waitId('cheques-summary', undefined, 60000)
          .absentId(`cheques-group-${oct.chequeC}`, 'R04.converted-leaves-aging')
          .done('re-present and convert from the report'),
      hook(
        'conversion readback',
        async (ctx) => {
          const rec = await ctx.get(`/receivable/${oct.chequeC}`);
          const aging = await ctx.get(
            `/report/cheques/open-aging?AsOfDate=${facts.today}&Page=1&PageSize=50`,
          );
          const st = await ctx.get(`/client/${facts.client}/fiado-statement?Page=1&PageSize=1`);
          return {
            readbacks: {
              converted: rec.chequeState,
              agingAfter: aging.outstandingTotal,
              fiadoAfter: st.outstandingTotal,
            },
            asserts: {
              'R04.api-converted': rec.chequeState === 'ConvertedToFiado' || rec.chequeState,
              'R04.api-aging-back-to-before':
                aging.outstandingTotal === facts.outstanding || aging.outstandingTotal,
              'R04.api-one-fiado-debt':
                st.outstandingTotal === facts.fiado + facts.chequeValue || st.outstandingTotal,
            },
          };
        },
        [
          'GET /receivable/{id}',
          'GET /report/cheques/open-aging',
          'GET /client/{id}/fiado-statement',
        ],
      ),
    ];
  },

  /** R05 + G01 — variance → official attempt → reject → Member correct/Conferir/resubmit → approve. */
  async R05(c) {
    const r = R(c);
    const id = r.history.oct20.session;
    const raspa = product(c, 'Raspadinha');
    const window = 'from=2026-10-01&to=2026-10-31';
    const facts = {};
    return [
      hook(
        'session before',
        async (ctx) => {
          const { found, status } = await submitAgain(ctx, c, id);
          const s = { status };
          facts.status = s.status;
          return {
            readbacks: { before: s.status, foundBeforeRun: found },
            asserts: { 'R05.submitted-before': s.status === 'Submitted' || s.status },
          };
        },
        ['GET /session/{id}'],
      ),
      flow(c)
        .login(person(c, 'manager'))
        .link(`relatorios/diferencas?${window}`)
        .waitId('variance-summary', 'R05.variance-report', 90000)
        .waitId(`variance-row-${id}`, 'R05.variance-row')
        .tap(`variance-open-${id}`)
        .waitId('review-people', 'R05.official-session-opened', 60000)
        .waitId('review-recorder', 'R05.recorder-shown')
        .waitId('review-submitter', 'R05.submitter-shown')
        .waitId('review-custodian', 'R05.custodian-shown')
        .waitId('review-official-difference', 'R05.official-vs-calculated')
        .shot('r05-review')
        .tap('review-reject')
        .dlgType('reject-reason', 'Conferir Raspadinha com a gerência')
        .dlg('reject-dialog-confirm')
        .see('Fechamento reprovado', 'G01.rejected', 60000)
        .back()
        .waitId(`variance-row-${id}`, 'R05.return-to-variance-row', 60000)
        .shot('r05-after-reject')
        .done('variance → review → reject'),
      hook(
        'rejected readback',
        async (ctx) => {
          const s = await ctx.get(`/session/${id}`);
          return {
            readbacks: { status: s.status, reason: s.rejectionReason ?? null },
            asserts: {
              'G01.api-rejected':
                (s.status === 'Rejected' && /Raspadinha/.test(s.rejectionReason ?? '')) || s.status,
            },
          };
        },
        ['GET /session/{id}'],
      ),
      flow(c)
        .login(person(c, 'memberA'))
        .link(`fechamentos/${id}/correcao`)
        .waitId('close-context', 'G01.member-correction-opened', 90000)
        .see('Conferir Raspadinha com a gerência', 'G01.rejection-reason-shown')
        .type(`close-input-${raspa}`, '1200')
        .tap('close-save')
        // A tap that lands while the page still settles after the keypad closes sends nothing; the
        // form then still says its changes are unsaved, so tap Salvar once more.
        .add(
          { waitForAnimationToEnd: { timeout: 3000 } },
          {
            runFlow: {
              when: { visible: '.*Alterações não salvas no servidor.*' },
              commands: [
                { waitForAnimationToEnd: { timeout: 2000 } },
                { tapOn: { id: 'close-save' } },
                { waitForAnimationToEnd: { timeout: 2000 } },
              ],
            },
          },
        )
        .see('Salvo às', 'G01.saved', 60000)
        .tap('close-conferir-button')
        .see('Resultado da conferência', 'G01.conferido', 60000)
        // The result card sits above every count field; the submit button is at the page end.
        .tap('close-submit-button', { budget: 60 })
        .goneId('close-submit-button', 'G01.resubmitted', 60000)
        .shot('g01-resubmitted')
        .done('member correction and resubmission'),
      hook(
        'resubmitted readback',
        async (ctx) => {
          const s = await ctx.get(`/session/${id}`);
          const history = await ctx.get(`/session/${id}/history`);
          return {
            readbacks: {
              status: s.status,
              lastAttempt: history.countAttempts?.at(-1)?.id ?? null,
              derived: { attempts: history.countAttempts?.length },
            },
            asserts: {
              'G01.api-resubmitted': s.status === 'Submitted' || s.status,
              'G01.api-two-attempts':
                (history.countAttempts?.length ?? 0) >= 2 || history.countAttempts?.length,
            },
          };
        },
        ['GET /session/{id}', 'GET /session/{id}/history'],
      ),
      flow(c)
        .login(person(c, 'manager'))
        .link(`relatorios/diferencas?${window}`)
        .waitId(`variance-row-${id}`, undefined, 90000)
        .tap(`variance-open-${id}`)
        .waitId('review-approve', 'G01.resubmitted-review', 60000)
        .absent('Motivo da reprovação', 'G01.no-stale-rejection-label')
        .tap('review-approve')
        .dlg('approve-dialog-confirm')
        .see('Fechamento aprovado no servidor.', 'G01.approved-receipt', 60000)
        .shot('g01-approved')
        .back()
        .waitId(`variance-row-${id}`, 'R05.report-return-after-approval', 60000)
        .done('approve the resubmitted session'),
      hook(
        'approved readback',
        async (ctx) => {
          const s = await ctx.get(`/session/${id}`);
          const v = await ctx.get(
            '/report/cash-variance?DateFrom=2026-10-01&DateTo=2026-10-31&Page=1&PageSize=50',
          );
          const row = v.items.find((x) => x.dailyCloseId === id);
          return {
            readbacks: { status: s.status, varianceRow: row },
            asserts: {
              'G01.api-approved': s.status === 'Approved' || s.status,
              'R05.api-variance-official': row?.dailyCloseStatus === 'Approved' || row,
              'R05.recorder-submitter-custodian-distinct-fields':
                !!(s.recordedByOperatorId !== undefined && s.submittedByOperatorId !== undefined) ||
                s,
            },
          };
        },
        ['GET /session/{id}', 'GET /report/cash-variance'],
      ),
    ];
  },

  /** R06 — blocked month → Draft, correction and approval resolvers → same blocker; one resolved in its resolver; current/future refusal; ready month explicit lock; rejected write. */
  async R06(c) {
    const r = R(c);
    const facts = {};
    return [
      hook(
        'months before',
        async (ctx) => {
          // The Submitted blocker resolved in the review: the platform's October 20 close, which
          // R05 (G01) may already have approved.
          await submitAgain(ctx, c, r.history.oct20.session);
          const oct = await ctx.get('/report/monthly-reconciliation/2026/10');
          const keyOf = (b) => `${b.type}-${b.day}-${b.dailyCloseId ?? b.accountId ?? 'day'}`;
          const blocker =
            oct.blockers.find((b) => b.dailyCloseId === r.history.oct21.session) ?? oct.blockers[0];
          facts.key = keyOf(blocker);
          // The Draft close (oct21) opens Fechar dia; the Rejected one (oct22) its correction; the
          // Submitted one (oct20) the manager's review, where it is resolved.
          const rejected = oct.blockers.find((b) => b.dailyCloseId === r.history.oct22.session);
          const submitted = oct.blockers.find((b) => b.dailyCloseId === r.history.oct20.session);
          facts.rejected = rejected && keyOf(rejected);
          facts.submitted = submitted && keyOf(submitted);
          facts.before = oct.blockers.length;
          facts.next = await nextLockMonth(ctx);
          facts.current = ym(await today(ctx));
          facts.future = nextMonth(facts.current);
          return {
            readbacks: {
              submittedClose: submitted?.dailyCloseId ?? null,
              lockDate: facts.next.lockDate,
              derived: {
                octBlockers: oct.blockers.length,
                lockMonth: `${facts.next.month}/${facts.next.year}`,
              },
            },
            asserts: {
              'R06.october-blocked': oct.blockers.length > 0 || 'no blockers',
              'R06.three-resolver-kinds':
                (!!facts.rejected && !!facts.submitted) || oct.blockers.map((b) => b.closeStatus),
              'R06.next-month-ready': facts.next.ready === true || facts.next,
            },
          };
        },
        ['GET /report/monthly-reconciliation/{year}/{month}', 'GET /setting'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link('relatorios/fechamento-mensal/2026/10')
          .waitId('month-close-state', 'R06.month-opened', 90000)
          .waitId(`month-close-blocker-${facts.key}`, 'R06.blocker-row')
          .shot('r06-blocked')
          .tap(`month-close-resolve-${facts.key}`)
          .waitId('close-context', 'R06.resolver-opened', 60000)
          .back()
          .waitId(`month-close-blocker-${facts.key}`, 'R06.return-same-blocker', 60000)
          .tap(`month-close-resolve-${facts.rejected}`)
          .waitId('close-context', 'R06.correction-resolver-opened', 60000)
          .back()
          .waitId(
            `month-close-blocker-${facts.rejected}`,
            'R06.return-same-correction-blocker',
            60000,
          )
          .tap(`month-close-resolve-${facts.submitted}`)
          .waitId('review-approve', 'R06.approval-resolver-opened', 60000)
          // Resolved where it is resolved: the manager approves the close in its review.
          .tap('review-approve')
          .dlg('approve-dialog-confirm')
          .see('Fechamento aprovado no servidor.', 'R06.blocker-resolved-in-resolver', 60000)
          .shot('r06-resolved')
          .back()
          .waitId('month-close-state', 'R06.return-to-month', 60000)
          // A fresh read of the month: the resolved blocker is gone, the others remain.
          .link('relatorios/fechamento-mensal/2026/10')
          .waitId(`month-close-blocker-${facts.rejected}`, 'R06.unresolved-blockers-remain', 90000)
          .absentId(`month-close-blocker-${facts.submitted}`, 'R06.resolved-blocker-gone')
          .shot('r06-after-resolution')
          .link(`relatorios/fechamento-mensal/${facts.current.year}/${facts.current.month}`)
          .see('O mês atual não pode ser bloqueado.', 'R06.current-month-refused', 60000)
          .absentId('month-close-lock', 'R06.no-lock-for-current')
          .link(`relatorios/fechamento-mensal/${facts.future.year}/${facts.future.month}`)
          .see('Mês futuro', 'R06.future-month-shown', 60000)
          .absentId('month-close-lock', 'R06.no-lock-for-future')
          .link(`relatorios/fechamento-mensal/${facts.next.year}/${facts.next.month}`)
          .see('Pronto para bloquear.', 'R06.ready-month', 60000)
          .tap('month-close-lock')
          .waitId('month-lock-evidence', 'R06.fresh-read-evidence', 60000)
          .dlg('month-lock-acknowledge')
          .dlg('month-lock-dialog-confirm')
          .waitId('month-close-receipt', 'R06.locked-receipt', 60000)
          .see(
            `Dados bloqueados até ${dmy(lastDay(facts.next.year, facts.next.month))}`,
            'R06.lock-boundary-shown',
          )
          .shot('r06-locked')
          .done('blocked month, refusals and explicit lock'),
      hook(
        'lock persisted and a write refused',
        async (ctx) => {
          const setting = await ctx.get('/setting');
          const oct = await ctx.get('/report/monthly-reconciliation/2026/10');
          const approvedClose = await ctx.get(`/session/${r.history.oct20.session}`);
          const expected = lastDay(facts.next.year, facts.next.month);
          const approved = facts.next.report.days
            .flatMap((d) => d.closes)
            .find((x) => x.status === 'Approved');
          let refusal = 'no approved session in the month';
          let reopenStatus = null;
          if (approved) {
            const read = await ctx.call('GET', `/session/${approved.dailyCloseId}`);
            const attempt = await ctx.call(
              'POST',
              `/session/${approved.dailyCloseId}/reopen`,
              undefined,
              { 'If-Match': read.etag, ...ctx.key() },
            );
            reopenStatus = attempt.status;
            refusal =
              attempt.status >= 400 &&
              attempt.status < 500 &&
              /bloque/i.test(JSON.stringify(attempt.body))
                ? true
                : { status: attempt.status, body: attempt.body };
          }
          facts.approved = approved?.dailyCloseId;
          return {
            readbacks: {
              lockDate: setting.lockDate,
              reopenStatus,
              approvedStatus: approvedClose.status,
              octBlockers: oct.blockers.map((b) => b.dailyCloseId ?? b.accountId ?? b.type),
              derived: { refusedSession: approved?.dailyCloseId },
            },
            asserts: {
              'R06.api-lock-date': setting.lockDate.slice(0, 10) === expected || setting.lockDate,
              'R06.api-resolved-close-approved':
                approvedClose.status === 'Approved' || approvedClose.status,
              'R06.api-resolved-blocker-gone': (!oct.blockers.some(
                (b) => b.dailyCloseId === r.history.oct20.session,
              ) &&
                oct.blockers.length === facts.before - 1) || {
                before: facts.before,
                after: oct.blockers.length,
              },
              'R06.api-locked-write-refused': refusal,
            },
          };
        },
        [
          'GET /setting',
          'GET /report/monthly-reconciliation/{year}/{month}',
          'GET /session/{id}',
          'POST /session/{id}/reopen 4xx',
        ],
      ),
      () =>
        flow(c)
          .link(`gestao/conferencia/${facts.approved}`)
          .waitId('review-people', 'R06.locked-session-readable', 60000)
          .absentId('review-reopen', 'R06.no-reopen-in-locked-month')
          .link(`relatorios/fechamento-mensal/${facts.next.year}/${facts.next.month}`)
          .see('Este mês já está bloqueado.', 'R06.locked-month-read-only', 60000)
          .shot('r06-read-only')
          .done('locked month is read-only'),
    ];
  },

  /** R07 — a concurrent settings change refuses the lock; a lost response is reread, never resent. */
  async R07(c) {
    const facts = {};
    let since = '';
    return [
      hook(
        'next ready month',
        async (ctx) => {
          facts.next = await nextLockMonth(ctx);
          return {
            readbacks: {
              reportMonth: facts.next.report.month,
              lockDate: facts.next.lockDate,
              derived: { month: `${facts.next.month}/${facts.next.year}` },
            },
            asserts: { 'R07.month-ready': facts.next.ready === true || facts.next },
          };
        },
        ['GET /report/monthly-reconciliation/{year}/{month}', 'GET /setting'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`relatorios/fechamento-mensal/${facts.next.year}/${facts.next.month}`)
          .see('Pronto para bloquear.', 'R07.ready-displayed', 90000)
          .tap('month-close-lock')
          .waitId('month-lock-evidence', 'R07.dialog-with-evidence', 60000)
          .shot('r07-dialog')
          .done('dialog open on displayed readiness'),
      hook('concurrent settings change', async (ctx) => {
        const read = await ctx.call('GET', '/setting');
        const next = Number(read.body.personalShortageThreshold ?? 0) + 7;
        must(
          'setting',
          await ctx.call(
            'PUT',
            '/setting',
            { personalShortageThreshold: String(next) },
            { 'If-Match': read.etag },
          ),
        );
        facts.threshold = next;
        return { readbacks: { threshold: next } };
      }),
      flow(c)
        .dlg('month-lock-acknowledge')
        .dlg('month-lock-dialog-confirm')
        .waitId('month-close-refused', 'R07.concurrent-change-refused', 60000)
        .shot('r07-refused')
        .done('confirm after the concurrent change'),
      hook(
        'no lock after refusal; arm lost response',
        async (ctx) => {
          const setting = await ctx.get('/setting');
          await ctx.proxy.arm('lose', 'POST', '^/setting/lock-month$');
          since = new Date().toISOString();
          return {
            readbacks: { lockDate: setting.lockDate },
            asserts: {
              'R07.api-not-locked-after-refusal':
                setting.lockDate === facts.next.lockDate || setting.lockDate,
            },
          };
        },
        ['GET /setting'],
      ),
      flow(c)
        .tap('month-close-refused-reread')
        .see('Pronto para bloquear.', undefined, 60000)
        .tap('month-close-lock')
        .waitId('month-lock-evidence', undefined, 60000)
        .dlg('month-lock-acknowledge')
        .dlg('month-lock-dialog-confirm')
        .waitId('month-close-unknown', 'R07.unknown-outcome', 90000)
        .shot('r07-unknown')
        .tap('month-close-unknown-reread')
        .see('Este mês já está bloqueado.', 'R07.reread-shows-persisted-lock', 60000)
        .shot('r07-reread')
        .done('lost response, then reread'),
      hook(
        'single command and persisted lock',
        async (ctx) => {
          const requests = await ctx.proxy.requests(since);
          const posts = requests.filter(
            (x) => x.method === 'POST' && x.path === '/setting/lock-month',
          );
          const setting = await ctx.get('/setting');
          return {
            readbacks: {
              lockPaths: posts.map((x) => x.path),
              lockDate: setting.lockDate,
              derived: { lockPosts: posts.length },
            },
            asserts: {
              'R07.one-lock-command': posts.length === 1 || posts.length,
              'R07.api-persisted-lock':
                setting.lockDate.slice(0, 10) === lastDay(facts.next.year, facts.next.month) ||
                setting.lockDate,
            },
          };
        },
        ['proxy GET /requests', 'GET /setting'],
      ),
    ];
  },
});

/* OFX evidence for API-side setup (synthetic BRL OFX 1.02 SGML, same shape as the fixture) ------ */

export function ofxText(os, lines, { from, to }) {
  const account = os === 'ios' ? '1001-1' : '2002-2';
  const stamp = (d) => d.replaceAll('-', '');
  const body = lines
    .map(
      (l) =>
        `<STMTTRN>\n<TRNTYPE>${l.type}\n<DTPOSTED>${stamp(l.date)}120000[-3:BRT]\n<TRNAMT>${l.amount}\n${l.fitid ? `<FITID>${l.fitid}\n` : ''}<NAME>${l.name}\n<MEMO>${l.memo}\n</STMTTRN>`,
    )
    .join('\n');
  return [
    'OFXHEADER:100',
    'DATA:OFXSGML',
    'VERSION:102',
    'SECURITY:NONE',
    'ENCODING:UTF-8',
    'CHARSET:UTF-8',
    'COMPRESSION:NONE',
    'OLDFILEUID:NONE',
    'NEWFILEUID:NONE',
    '',
    '<OFX>',
    '<SIGNONMSGSRSV1>',
    '<SONRS>',
    '<STATUS>',
    '<CODE>0',
    '<SEVERITY>INFO',
    '</STATUS>',
    `<DTSERVER>${stamp(to)}120000[-3:BRT]`,
    '<LANGUAGE>POR',
    '</SONRS>',
    '</SIGNONMSGSRSV1>',
    '<BANKMSGSRSV1>',
    '<STMTTRNRS>',
    '<TRNUID>1',
    '<STATUS>',
    '<CODE>0',
    '<SEVERITY>INFO',
    '</STATUS>',
    '<STMTRS>',
    '<CURDEF>BRL',
    '<BANKACCTFROM>',
    '<BANKID>0341',
    `<ACCTID>${account}`,
    '<ACCTTYPE>CHECKING',
    '</BANKACCTFROM>',
    '<BANKTRANLIST>',
    `<DTSTART>${stamp(from)}`,
    `<DTEND>${stamp(to)}`,
    body,
    '</BANKTRANLIST>',
    '<LEDGERBAL>',
    '<BALAMT>0.00',
    `<DTASOF>${stamp(to)}`,
    '</LEDGERBAL>',
    '</STMTRS>',
    '</STMTTRNRS>',
    '</BANKMSGSRSV1>',
    '</OFX>',
    '',
  ].join('\n');
}
/** Supported import → propose → confirm of exactly the proposals a predicate picks (API setup). */
async function apiMatch(c, binding, text, pick, postedOn) {
  const imported = must(
    'import',
    await c.call(
      'POST',
      '/bank-statement/import',
      {
        accountBindingId: binding.id,
        bankAccountId: binding.bankAccountId,
        bankIdentity: binding.bankIdentity,
        accountIdentity: binding.accountIdentity,
        contentBase64: Buffer.from(text, 'utf8').toString('base64'),
      },
      c.key(),
    ),
  ).body;
  const proposals = must(
    'propose',
    await c.call('POST', '/bank-statement/propose', { importId: imported.id }, c.key()),
  ).body;
  const chosen = proposals.proposals.filter(pick);
  if (!chosen.length) return { imported, proposals, confirmed: null };
  const confirmed = must(
    'confirm',
    await c.call(
      'POST',
      '/bank-statement/confirm',
      {
        postedOn,
        items: chosen.map((p) => ({
          proposalId: p.id,
          lineId: p.lineId,
          lineVersion: p.lineVersion,
          receiptId: p.receiptId,
          receiptVersion: p.receiptVersion,
          amount: p.amount,
          expectationFingerprint: p.expectationFingerprint,
        })),
      },
      c.key(),
    ),
  ).body;
  return { imported, proposals, confirmed };
}
const resultPage = async (c, year, month, page = 1, extra = '') =>
  c.get(`/report/financial-result?Year=${year}&Month=${month}&Page=${page}&PageSize=50${extra}`);
async function findResultEntry(c, year, month, sourceId, extra = '') {
  for (let page = 1; page < 20; page++) {
    const r = await resultPage(c, year, month, page, extra);
    const hits = r.entries.filter((e) => e.sourceId === sourceId);
    if (hits.length) return { page, hits, report: r };
    if (page * r.pageSize >= r.totalCount) return { page: null, hits: [], report: r };
  }
  return { page: null, hits: [] };
}

Object.assign(journeys, {
  /** R09 — financial result: class/month/cutoff/page, provenance, notices, late posting over a locked month, no duplicate after a match. */
  async R09(c) {
    const r = R(c);
    const o = dayOf(c);
    const T = c.state.report.shared.types;
    const facts = {};
    return [
      hook(
        'late bank fee over a locked month, unknown-fee batch and facts before',
        async (ctx) => {
          facts.today = await today(ctx);
          const setting = await ctx.get('/setting');
          if (setting.lockDate.startsWith('0001'))
            throw new Error('No locked month yet: run R06 first.');
          r.r09 ??= {};
          if (!r.r09.fee) {
            const movement = must(
              'late bank fee',
              await ctx.call(
                'POST',
                '/bank-movement',
                {
                  kind: 'BankFee',
                  bankAccountId: r.bank,
                  bankTransactionTypeId: T.bankFee,
                  recordedByOperatorId: o.operators.manager,
                  amount: '12.34',
                  occurredOn: '2026-06-20',
                  postedOn: facts.today,
                  observedBankMovement: true,
                  evidence: `Tarifa de junho vista só agora no extrato (${c.os})`,
                },
                ctx.key(),
              ),
            ).body;
            r.r09.fee = {
              id: movement.id,
              transaction: movement.bankTransactionId,
              receipt: movement.bankReceipt.id,
            };
            await ctx.save();
          }
          if (!r.r09.batch) {
            const id = r.current.rows.pix2;
            const [rec, tx] = [
              await ctx.get(`/receivable/${id}`),
              await ctx.get(`/transaction/${id}`),
            ];
            const batch = must(
              'unknown-fee batch',
              await ctx.call(
                'POST',
                '/card-settlement',
                {
                  providerId: r.providerPix.id,
                  providerVersion: r.providerPix.version,
                  externalIdentity: `m8-${c.os}-pix-taxa-desconhecida`,
                  occurredOn: facts.today,
                  planningBasisOn: facts.today,
                  items: [
                    {
                      transactionId: id,
                      transactionVersion: tx.version,
                      expectedVersion: rec.version,
                      grossAmount: rec.outstandingValue,
                    },
                  ],
                },
                ctx.key(),
              ),
            ).body;
            r.r09.batch = { id: batch.id, receipt: batch.bankReceipt.id };
            await ctx.save();
          }
          // What is posted today lands in the open month; the cutoff is read in the month of the
          // reports' own data (the previous one in a month's first week), on its 10th or, when that
          // is still to come, today: the server refuses a cutoff after today.
          facts.open = ym(facts.today);
          const data = dataMonthOf(c);
          const cutoffDay = facts.today.startsWith(data)
            ? Math.min(10, Number(facts.today.slice(8, 10)))
            : 10;
          facts.data = { ...ym(data), cutoff: `${data}-${String(cutoffDay).padStart(2, '0')}` };
          const { year, month } = facts.open;
          const open = await findResultEntry(ctx, year, month, r.r09.fee.transaction);
          const jun = await findResultEntry(ctx, 2026, 6, r.r09.fee.transaction);
          const whole = await resultPage(ctx, year, month);
          const aug = await resultPage(ctx, 2026, 8);
          const cutoff = await resultPage(
            ctx,
            facts.data.year,
            facts.data.month,
            1,
            `&AsOfDate=${facts.data.cutoff}`,
          );
          const hit = open.hits[0];
          facts.focus = hit ? `${hit.sourceKind}-${hit.sourceId}-${hit.postedOn.slice(0, 10)}` : '';
          Object.assign(facts, {
            page: open.page,
            entry: open.hits[0],
            own: whole.knownOwnResult,
            cutoffOwn: cutoff.knownOwnResult,
            augPending: aug.classificationComplete === false,
            feeIncomplete: whole.feeAmountsComplete === false,
            bankIncomplete: whole.bankPositionComplete === false,
          });
          return {
            readbacks: {
              own: whole.knownOwnResult,
              cutoffOwn: cutoff.knownOwnResult,
              lockDate: setting.lockDate,
              derived: { fee: r.r09.fee, page: open.page },
            },
            asserts: {
              'R09.api-late-posting-in-open-month':
                (open.hits.length === 1 &&
                  open.hits[0].sourceDate.startsWith('2026-06-20') &&
                  open.hits[0].postedOn.startsWith(facts.today)) ||
                open.hits,
              'R09.api-locked-month-not-rewritten': jun.hits.length === 0 || jun.hits,
              'R09.api-unknown-fee-flagged': facts.feeIncomplete || 'fees complete',
              'R09.api-classification-pending-august': facts.augPending || 'august complete',
              'R09.api-bank-position-incomplete': facts.bankIncomplete || 'bank position complete',
            },
          };
        },
        ['GET /setting', 'GET /report/financial-result'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`relatorios/resultado?${ymQuery(facts.open)}`)
          .waitId('result-summary', 'R09.summary', 90000)
          .see(brl(facts.own), 'R09.known-own-result-from-server', 30000, { up: true })
          .waitId('result-fee-unknown', 'R09.unknown-fee-notice')
          .waitId('result-bank-position', 'R09.bank-position-notice')
          .shot('r09-open-month')
          .link(
            `relatorios/resultado?${ymQuery(facts.open)}&page=${facts.page}&focus=${facts.focus}`,
          )
          .waitId(`result-row-${r.r09.fee.transaction}`, 'R09.late-posting-row', 60000)
          .see('Lançamento em mês diferente da origem.', 'R09.late-posting-flagged')
          .see('20/06/2026', 'R09.original-date-shown')
          .tap(`result-row-${r.r09.fee.transaction}-details`)
          .see('Como foi classificado', 'R09.provenance-in-details', 20000, { now: true })
          .shot('r09-late-row')
          .closeSheet()
          .link(`relatorios/resultado?${ymQuery(facts.open)}&class=OperatingExpenseAndLoss`)
          .see('Despesas', 'R09.class-filter', 60000, { up: true, budget: 60 })
          .link(`relatorios/resultado?${ymQuery(facts.data)}&asOf=${facts.data.cutoff}`)
          .see(brl(facts.cutoffOwn), 'R09.cutoff-result-from-server', 60000, {
            up: true,
            budget: 60,
          })
          .link('relatorios/resultado?year=2026&month=8')
          .waitId('result-classification-pending', 'R09.classification-pending-notice', 60000)
          .shot('r09-august')
          .done('result filters, notices and late posting'),
      hook(
        'confirm the late fee match; no duplicate',
        async (ctx) => {
          const binding = r.binding;
          const text = ofxText(
            c.os,
            [
              {
                type: 'DEBIT',
                date: facts.today,
                amount: '-12.34',
                fitid: `${c.os}-tarifa-junho-${Date.now()}`,
                name: 'TARIFA JUNHO',
                memo: 'Tarifa de junho',
              },
            ],
            { from: facts.today, to: facts.today },
          );
          const match = await apiMatch(
            ctx,
            binding,
            text,
            (p) => p.receiptId === r.r09.fee.receipt,
            facts.today,
          );
          const { year, month } = facts.open;
          const open = await findResultEntry(ctx, year, month, r.r09.fee.transaction);
          const whole = await resultPage(ctx, year, month);
          const receipt = await ctx.get(`/bank-receipt/${r.r09.fee.receipt}`);
          facts.ownAfter = whole.knownOwnResult;
          return {
            readbacks: {
              matched: match.confirmed?.matchIds ?? null,
              ownAfter: whole.knownOwnResult,
              receiptStatus: receipt.status,
            },
            asserts: {
              'R09.api-match-confirmed': receipt.status === 'Confirmed' || receipt.status,
              'R09.api-single-entry-after-match': open.hits.length === 1 || open.hits.length,
              'R09.api-result-unchanged-by-match': whole.knownOwnResult === facts.own || {
                before: facts.own,
                after: whole.knownOwnResult,
              },
            },
          };
        },
        ['POST /bank-statement/confirm', 'GET /report/financial-result', 'GET /bank-receipt/{id}'],
      ),
      () =>
        flow(c)
          .link(
            `relatorios/resultado?${ymQuery(facts.open)}&page=${facts.page}&focus=${facts.focus}`,
          )
          .waitId(`result-row-${r.r09.fee.transaction}`, 'R09.row-still-single-after-match', 60000)
          .link(`relatorios/resultado?${ymQuery(facts.open)}`)
          .see(brl(facts.ownAfter), 'R09.own-result-unchanged-after-match', 60000, {
            up: true,
            budget: 90,
            speed: 80,
          })
          .done('result after the receipt match'),
    ];
  },

  /** R10 + G04 — personal differences: threshold, unattributed, failed-read refusal, locked-source adjustment posted open. */
  async R10(c) {
    const r = R(c);
    const discrepancy = r.history.jun12.discrepancy;
    const session = r.history.jun12.second;
    const facts = {};
    return [
      hook(
        'threshold and facts before',
        async (ctx) => {
          facts.today = await today(ctx);
          const read = await ctx.call('GET', '/setting');
          if (read.body.personalShortageThreshold === null)
            must(
              'threshold',
              await ctx.call(
                'PUT',
                '/setting',
                { personalShortageThreshold: '50' },
                { 'If-Match': read.etag },
              ),
            );
          const setting = await ctx.get('/setting');
          const june = await ctx.get(
            '/report/personal-differences?Year=2026&Month=6&Page=1&PageSize=50',
          );
          facts.open = ym(facts.today);
          const finance = await resultPage(ctx, facts.open.year, facts.open.month);
          const responsibility = await ctx.get(
            `/session/opening-discrepancy/${discrepancy}/responsibility`,
          );
          Object.assign(facts, {
            threshold: setting.personalShortageThreshold,
            unassigned: june.unassignedSourceCount,
            own: finance.knownOwnResult,
            adjustments: responsibility.adjustments?.length ?? 0,
            locked: responsibility.sourceLocked,
          });
          return {
            readbacks: {
              threshold: facts.threshold,
              derived: { before: { ...facts } },
              discrepancyVersion: responsibility.discrepancy?.version ?? null,
            },
            asserts: { 'G04.api-source-locked': facts.locked === true || responsibility },
          };
        },
        ['GET /setting', 'GET /session/opening-discrepancy/{id}/responsibility'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link('relatorios/diferencas-por-pessoa?year=2026&month=6')
          .waitId('personal-threshold', 'R10.report', 90000)
          .see(`Limite de faltas atual: ${brl(facts.threshold)}.`, 'R10.threshold-config')
          .see('Informativo. Não há desconto automático em folha.', 'R10.no-payroll-deduction')
          .see(
            `Sem atribuição pessoal: ${facts.unassigned} ${facts.unassigned === 1 ? 'origem' : 'origens'}.`,
            'R10.unattributed-separate',
          )
          .waitId(`personal-source-OpeningDiscrepancy-${discrepancy}`, 'R10.discrepancy-source-row')
          .shot('r10-june')
          .done('personal differences for June'),
      hook('arm responsibility read failure', async (ctx) => {
        await ctx.proxy.arm(
          'fail-read',
          'GET',
          '^/session/opening-discrepancy/[^/]+/responsibility$',
        );
        return {};
      }),
      () =>
        flow(c)
          .tap(`personal-open-OpeningDiscrepancy-${discrepancy}`)
          .waitId('discrepancy-panel', 'G04.discrepancy-opened', 60000)
          .see(
            'Não foi possível ler a responsabilidade.',
            'G04.failed-read-blocks-attribution',
            30000,
          )
          .absentId('discrepancy-submit', 'G04.no-submit-without-read')
          .shot('g04-read-failed')
          .tapText('Tentar novamente')
          .waitId('discrepancy-source-date', 'G04.fresh-responsibility', 60000)
          .see('(período bloqueado)', 'G04.locked-source-shown')
          .tap('discrepancy-target-Incoming')
          .type('discrepancy-reason', 'Ajuste tardio: recebimento conferido depois do bloqueio')
          .tap('discrepancy-submit')
          .see(
            'Ajuste de responsabilidade registrado no servidor.',
            'G04.adjustment-receipt',
            60000,
          )
          .see(`lançado em ${dmy(facts.today)}`, 'G04.adjustment-history-open-posting', 30000)
          .shot('g04-adjusted')
          .back()
          .waitId(
            `personal-source-OpeningDiscrepancy-${discrepancy}`,
            'R10.return-to-report-row',
            60000,
          )
          .link(`relatorios/diferencas-por-pessoa?${ymQuery(facts.open)}`)
          // The same report keeps its scroll position: back to its top line.
          .toTop()
          .waitId('personal-threshold', undefined, 60000)
          .see('Ajuste de responsabilidade', 'R10.late-adjustment-in-open-month', 30000)
          .see('Origem em 12/06/2026', 'R10.adjustment-keeps-locked-origin')
          .shot('r10-open-month')
          .done('locked-source adjustment and report'),
      hook(
        'person effects only',
        async (ctx) => {
          const responsibility = await ctx.get(
            `/session/opening-discrepancy/${discrepancy}/responsibility`,
          );
          const open = await ctx.get(
            `/report/personal-differences?Year=${facts.open.year}&Month=${facts.open.month}&Page=1&PageSize=100`,
          );
          const june = await ctx.get(
            '/report/personal-differences?Year=2026&Month=6&Page=1&PageSize=50',
          );
          const finance = await resultPage(ctx, facts.open.year, facts.open.month);
          const effect = open.entries.filter(
            (e) => e.sessionId === session && e.sourceKind !== 'OfficialSessionVariance',
          );
          return {
            readbacks: {
              latestAdjustment: responsibility.latestAdjustment?.id ?? null,
              own: finance.knownOwnResult,
              effects: effect.map((e) => ({
                kind: e.sourceKind,
                operatorId: e.operatorId,
                postedOn: e.postedOn,
                amount: e.sourceSignedAmount,
              })),
              derived: { adjustments: responsibility.adjustments?.length },
            },
            asserts: {
              'G04.api-adjustment-appended':
                (responsibility.adjustments?.length ?? 0) === facts.adjustments + 1 ||
                responsibility.adjustments,
              'R10.api-person-effect-posted-open':
                (effect.length > 0 && effect.every((e) => e.postedOn.startsWith(facts.today))) ||
                effect,
              'R10.api-locked-month-unchanged':
                june.unassignedSourceCount === facts.unassigned || june.unassignedSourceCount,
              'R10.api-no-finance-effect': finance.knownOwnResult === facts.own || {
                before: facts.own,
                after: finance.knownOwnResult,
              },
              'R10.api-no-payroll-deduction':
                open.automaticPayrollDeduction === false || open.automaticPayrollDeduction,
            },
          };
        },
        [
          'GET /session/opening-discrepancy/{id}/responsibility',
          'GET /report/personal-differences',
          'GET /report/financial-result',
        ],
      ),
    ];
  },
});

/* Synthetic files in the device's own local storage (picked through the system picker) --------- */

function placeFile(c, name, text) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loto-m8-file-'));
  const local = path.join(dir, name);
  writeFileSync(local, text, { mode: 0o600 });
  try {
    if (c.os === 'ios') {
      const groups = execFileSync(
        'xcrun',
        ['simctl', 'get_app_container', c.device, 'com.apple.DocumentsApp', 'groups'],
        { encoding: 'utf8' },
      );
      const storage = /group\.com\.apple\.FileProvider\.LocalStorage\s+(\S.*)$/m.exec(groups)?.[1];
      if (!storage) throw new Error('Files local storage not found on the simulator.');
      const target = path.join(storage.trim(), 'File Provider Storage');
      execFileSync('mkdir', ['-p', target]);
      execFileSync('cp', [local, path.join(target, name)]);
    } else {
      execFileSync(c.adb, ['-s', c.device, 'push', local, `/sdcard/Download/${name}`]);
      execFileSync(c.adb, [
        '-s',
        c.device,
        'shell',
        'am',
        'broadcast',
        '-a',
        'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
        '-d',
        `file:///sdcard/Download/${name}`,
      ]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const base64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const ledgerFacts = async (c, account, to) => {
  const l = await c.get(
    `/report/daily-ledger?AccountId=${account}&DateFrom=2026-11-01&DateTo=${to}&Page=1&PageSize=25`,
  );
  return {
    count: l.totalCount,
    closing: l.closingBalance,
    totalIn: l.totalIn,
    totalOut: l.totalOut,
  };
};

Object.assign(journeys, {
  /** R11 — OFX: binding identity, native file pick/import, no-FITID blocked, alternatives, exact match, duplicate, malformed. */
  async R11(c) {
    const r = R(c);
    const name = `extrato-m8-${c.os}.ofx`;
    const bad = `extrato-invalido-${c.os}.ofx`;
    const facts = {};
    return [
      hook(
        'statement files on the device; bank facts before',
        async (ctx) => {
          facts.today = await today(ctx);
          placeFile(ctx, name, r.banking.ofx);
          placeFile(ctx, bad, r.banking.ofxMalformed);
          facts.ledger = await ledgerFacts(ctx, r.bank, facts.today);
          const statuses = [];
          for (const k of ['collection1', 'collection2'])
            statuses.push((await ctx.get(`/bank-receipt/${r.banking[k].receipt}`)).status);
          // The alternative chosen explicitly: the second collection, by its own returned identity
          // (amount, event day and version are what its radio shows).
          const alt = await ctx.get(`/bank-receipt/${r.banking.collection2.receipt}`);
          facts.alternative = `esperado ${brl(alt.expectedAmount)} · evento ${dmy(alt.occurredOn)} · versão ${alt.version}`;
          return {
            readbacks: { ledger: facts.ledger, statuses },
            asserts: {
              'R11.collections-pending-before': statuses.every((x) => x === 'Pending') || statuses,
            },
          };
        },
        ['GET /report/daily-ledger', 'GET /bank-receipt/{id}'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`relatorios/conciliacao?accountId=${r.bank}`)
          .waitId('statement-binding', 'R11.binding-identity', 90000)
          .see(`Conta (ACCTID): ${c.os === 'ios' ? '1001-1' : '2002-2'}`, 'R11.binding-values')
          .see('Importar o extrato não cria movimentações.', 'R11.import-creates-nothing', 30000, {
            up: true,
          })
          .tap('statement-pick')
          .pickFile(name)
          .waitId('statement-picked', 'R11.file-selected-natively', 60000)
          .see(name, 'R11.file-name-shown')
          .tap('statement-import')
          .waitId('statement-title', 'R11.imported', 90000)
          .see('Extrato importado · 5 lançamentos', 'R11.lines-from-server')
          .see('Identidade bancária ambígua', 'R11.no-fitid-blocked')
          .shot('r11-imported')
          .tap('statement-propose')
          // A successful request shows its result beside each line (no separate receipt notice).
          .see('Com propostas do servidor', 'R11.proposals-received', 60000)
          .tapText(facts.alternative)
          .waitId('statement-review', 'R11.explicit-alternative-selected')
          .shot('r11-selected')
          .tapLifted('statement-confirm')
          .dlg('statement-confirm-dialog-confirm')
          .waitId('statement-matched', 'R11.match-confirmed', 90000)
          .shot('r11-matched')
          .tap('statement-new')
          .tap('statement-pick')
          .pickFile(name)
          .tap('statement-import')
          .waitId('statement-duplicate', 'R11.duplicate-import-same-statement', 90000)
          .shot('r11-duplicate')
          .tap('statement-new')
          .tap('statement-pick')
          .pickFile(bad)
          .tap('statement-import')
          .waitId('statement-import-command-error', 'R11.malformed-refused', 60000)
          .shot('r11-malformed')
          .done('pick, import, propose, confirm, duplicate and malformed'),
      hook(
        'one exact receipt confirmed; no new money',
        async (ctx) => {
          const statuses = {};
          for (const k of ['collection1', 'collection2'])
            statuses[k] = (await ctx.get(`/bank-receipt/${r.banking[k].receipt}`)).status;
          const after = await ledgerFacts(ctx, r.bank, facts.today);
          const dup = must(
            'duplicate read',
            await ctx.call(
              'POST',
              '/bank-statement/import',
              {
                accountBindingId: r.binding.id,
                bankAccountId: r.bank,
                bankIdentity: r.binding.bankIdentity,
                accountIdentity: r.binding.accountIdentity,
                contentBase64: base64(r.banking.ofx),
              },
              ctx.key(),
            ),
          ).body;
          r.r11 = { importId: dup.id };
          await ctx.save();
          const confirmed = Object.values(statuses).filter((x) => x === 'Confirmed').length;
          return {
            readbacks: { statuses, ledgerAfter: after, importId: dup.id },
            asserts: {
              'R11.api-exactly-one-alternative-confirmed': confirmed === 1 || statuses,
              'R11.api-no-new-bank-money': (after.count === facts.ledger.count &&
                after.closing === facts.ledger.closing) || { before: facts.ledger, after },
              'R11.api-import-is-duplicate': dup.duplicateImport === true || dup.duplicateImport,
              'R11.api-line-matched': dup.lines.filter((l) => l.matched).length >= 1 || dup.lines,
            },
          };
        },
        ['GET /bank-receipt/{id}', 'GET /report/daily-ledger', 'POST /bank-statement/import'],
      ),
    ];
  },

  /** R12 — one fee-revised selection refuses every pair; the stale review stays readable; only fresh proposals continue. */
  async R12(c) {
    const r = R(c);
    const facts = {};
    const cardReceipt = r.banking.debitBatch.receipt;
    const chequeReceipt = r.banking.chequeDeposit;
    return [
      hook(
        'import and receipts before',
        async (ctx) => {
          facts.today = await today(ctx);
          if (!r.r11?.importId)
            throw new Error('Run R11 first (its import is reviewed again here).');
          const [card, cheque] = [
            await ctx.get(`/bank-receipt/${cardReceipt}`),
            await ctx.get(`/bank-receipt/${chequeReceipt}`),
          ];
          facts.card = {
            version: card.version,
            evidence: card.feeEvidenceVersion,
            expected: card.expectedAmount,
          };
          facts.ledger = await ledgerFacts(ctx, r.bank, facts.today);
          return {
            readbacks: { card: facts.card },
            asserts: {
              'R12.both-pending-before': (card.status === 'Pending' &&
                cheque.status === 'Pending') || [card.status, cheque.status],
            },
          };
        },
        ['GET /bank-receipt/{id}'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`relatorios/conciliacao?accountId=${r.bank}&importId=${r.r11.importId}`)
          .waitId('statement-title', 'R12.import-reopened', 90000)
          .tap('statement-propose')
          .see('Com propostas do servidor', undefined, 60000)
          .tapText(`esperado ${brl(200)}`)
          .tapText(`esperado ${brl(facts.card.expected)}`)
          .waitId('statement-review', 'R12.two-pairs-selected')
          .shot('r12-selected')
          .tapText('Abrir recebimento proposto', { center: true })
          .waitId('receipt-facts', 'R12.proposed-receipt-opened', 60000)
          .back()
          .waitId('statement-title', undefined, 60000)
          .waitId('statement-review', 'R12.selection-kept-on-return', 60000)
          .see(`(${brl(200, true)}`, 'R12.selected-pair-readable-on-return')
          .shot('r12-returned')
          .done('two pairs selected, kept across their source'),
      hook('concurrent fee evidence revision', async (ctx) => {
        const card = await ctx.get(`/bank-receipt/${cardReceipt}`);
        must(
          'fee evidence',
          await ctx.call(
            'POST',
            '/card-settlement/fee-evidence',
            {
              batchId: card.cardBatchId,
              receiptVersion: card.version,
              expectedFeeEvidenceVersion: card.feeEvidenceVersion,
              confirmedFee: 2,
              basis: 'Contrato de débito revisado',
              evidence: 'Extrato do provedor revisado (sintético)',
              reason: 'Taxa corrigida pelo provedor',
              occurredOn: facts.today,
            },
            ctx.key(),
          ),
        );
        return {};
      }),
      flow(c)
        .tapLifted('statement-confirm')
        .dlg('statement-confirm-dialog-confirm')
        .waitId('statement-stale', 'R12.one-stale-refuses-all', 90000)
        .see(`(${brl(200, true)}`, 'R12.stale-selection-readable')
        .shot('r12-stale')
        .done('confirm refused as a whole'),
      hook(
        'nothing confirmed',
        async (ctx) => {
          const [card, cheque] = [
            await ctx.get(`/bank-receipt/${cardReceipt}`),
            await ctx.get(`/bank-receipt/${chequeReceipt}`),
          ];
          facts.newExpected = card.expectedAmount;
          return {
            readbacks: {
              cardAfter: {
                version: card.version,
                evidence: card.feeEvidenceVersion,
                expected: card.expectedAmount,
              },
            },
            asserts: {
              'R12.api-cheque-pair-not-confirmed': cheque.status === 'Pending' || cheque.status,
              'R12.api-card-evidence-revised':
                card.feeEvidenceVersion === facts.card.evidence + 1 || card.feeEvidenceVersion,
            },
          };
        },
        ['GET /bank-receipt/{id}'],
      ),
      () =>
        flow(c)
          .tap('statement-propose')
          // The stale notice sits under the button and clears only when fresh proposals arrive.
          .goneId('statement-stale', 'R12.stale-cleared-by-fresh-proposals', 60000)
          .see('Com propostas do servidor', 'R12.fresh-proposals', 60000)
          .absent(`esperado ${brl(facts.card.expected)}`, 'R12.no-silent-replacement')
          .tapText(`esperado ${brl(200)}`)
          .tapLifted('statement-confirm')
          .dlg('statement-confirm-dialog-confirm')
          .waitId('statement-matched', 'R12.fresh-match-confirmed', 90000)
          .shot('r12-fresh-confirmed')
          .done('fresh proposals, explicit confirm'),
      hook(
        'readback',
        async (ctx) => {
          const [card, cheque] = [
            await ctx.get(`/bank-receipt/${cardReceipt}`),
            await ctx.get(`/bank-receipt/${chequeReceipt}`),
          ];
          const after = await ledgerFacts(ctx, r.bank, facts.today);
          return {
            readbacks: { card: card.status, cheque: cheque.status, ledger: after },
            asserts: {
              'R12.api-cheque-confirmed-after-fresh':
                cheque.status === 'Confirmed' || cheque.status,
              'R12.api-card-left-pending': card.status === 'Pending' || card.status,
              'R12.api-no-new-bank-money': (after.count === facts.ledger.count &&
                after.closing === facts.ledger.closing) || { before: facts.ledger, after },
            },
          };
        },
        ['GET /bank-receipt/{id}', 'GET /report/daily-ledger'],
      ),
    ];
  },

  /** R13 — partial PIX batch, unknown → explicit zero fee evidence → match; known fee history; Recolhimento and observed movement. */
  async R13(c) {
    const r = R(c);
    const o = dayOf(c);
    const T = c.state.report.shared.types;
    const pix = r.current.rows.pix;
    const facts = {};
    return [
      hook(
        'claim before',
        async (ctx) => {
          facts.today = await today(ctx);
          const rec = await ctx.get(`/receivable/${pix}`);
          const cents = Math.round(rec.outstandingValue * 100);
          facts.outstanding = rec.outstandingValue;
          facts.partialCents = Math.floor(cents / 2);
          facts.partial = facts.partialCents / 100;
          facts.identity = `m8-${c.os}-pix-parcial-${Date.now() % 1000000}`;
          facts.bank = await ledgerFacts(ctx, r.bank, facts.today);
          facts.safe = await ledgerFacts(ctx, c.state.day.safe, facts.today);
          return {
            readbacks: { outstanding: rec.outstandingValue },
            asserts: { 'R13.claim-open': rec.outstandingValue > 0 || rec },
          };
        },
        ['GET /receivable/{id}'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link('relatorios/lotes')
          .waitId(
            `settlement-provider-${r.providerPix.id}`,
            'R13.configured-provider-identity',
            90000,
          )
          .decided('settlement-kept')
          .choose('settlement-provider', r.providerPix.id)
          .waitId(`settlement-claim-${pix}`, 'R13.claim-listed', 60000)
          .tap(`settlement-select-${pix}`)
          .waitId(`settlement-gross-${pix}`, 'R13.claim-versions-read', 60000)
          .fill(`settlement-gross-${pix}`, String(facts.partialCents))
          .see(
            `neste lote ${brl(facts.partial)} de ${brl(facts.outstanding)} em aberto`,
            'R13.partial-amount-in-review',
          )
          .shot('r13-partial')
          .tapAway(`settlement-open-${pix}`)
          .waitId('detail-summary', 'R13.claim-source-opened', 60000)
          .back()
          .waitId('settlement-kept', 'R13.batch-kept-on-return', 60000)
          .tap('settlement-kept-restore')
          .waitId(`settlement-gross-${pix}`, 'R13.batch-restored-on-versions-read', 60000)
          .see(`neste lote ${brl(facts.partial)} de ${brl(facts.outstanding)} em aberto`)
          .type('settlement-identity', facts.identity)
          .waitId('settlement-fee-unknown-note', 'R13.fee-unknown-by-default')
          .atBottom('settlement-submit', 'Liquidar lote')
          .dlg('settlement-dialog-confirm')
          .waitId('settlement-result', 'R13.partial-batch-registered', 90000)
          .see('Taxa confirmada: taxa não informada', 'R13.unknown-fee-never-zero', 30000, {
            up: true,
          })
          .shot('r13-batch')
          .tap('settlement-result-open')
          .waitId('receipt-fee-unknown', 'R13.receipt-blocked-by-unknown-fee', 60000)
          .tap('receipt-fee-start')
          .fill('receipt-fee-value', '0')
          .type('receipt-fee-basis', 'Contrato PIX sem tarifa')
          .type('receipt-fee-evidence', 'Extrato do provedor PIX (sintético)')
          .type('receipt-fee-reason', 'Taxa conferida: zero')
          .atBottom('receipt-fee-submit', 'Registrar evidência de taxa')
          .dlg('receipt-fee-dialog-confirm')
          .waitId('receipt-evidence-saved', 'R13.explicit-zero-evidence', 60000)
          .see('Histórico de evidência de taxa (1)', 'R13.fee-history-version-1')
          .shot('r13-zero-fee')
          .link(`relatorios/recebimentos/${r.banking.debitBatch.receipt}`)
          .waitId('receipt-facts', 'R13.known-fee-receipt', 60000)
          .see('Histórico de evidência de taxa', 'R13.known-fee-history')
          .done('partial batch and explicit zero fee'),
      hook(
        'receipt versions; match through the statement',
        async (ctx) => {
          const batchReceipt = (await ctx.get(`/receivable/${pix}`)).events.at(-1)?.bankReceiptId;
          const receipt = await ctx.get(`/bank-receipt/${batchReceipt}`);
          const text = ofxText(
            c.os,
            [
              {
                type: 'CREDIT',
                date: facts.today,
                amount: facts.partial.toFixed(2),
                fitid: `${facts.identity}-ofx`,
                name: 'REPASSE PIX',
                memo: 'Repasse parcial PIX',
              },
            ],
            { from: facts.today, to: facts.today },
          );
          const match = await apiMatch(
            ctx,
            r.binding,
            text,
            (p) => p.receiptId === receipt.id,
            facts.today,
          );
          const after = await ctx.get(`/bank-receipt/${receipt.id}`);
          const rec = await ctx.get(`/receivable/${pix}`);
          return {
            readbacks: {
              receipt: receipt.id,
              evidenceVersion: receipt.feeEvidenceVersion,
              outstandingAfter: rec.outstandingValue,
              matchIds: match.confirmed?.matchIds ?? null,
              derived: { history: receipt.feeEvidenceHistory.length },
            },
            asserts: {
              'R13.api-gross-partial':
                receipt.grossAllocatedAmount === facts.partial || receipt.grossAllocatedAmount,
              'R13.api-zero-fee-recorded':
                (receipt.feeUnknown === false &&
                  receipt.confirmedFee === 0 &&
                  receipt.feeEvidenceVersion === 1) ||
                receipt,
              'R13.api-matched-after-evidence':
                (match.confirmed && after.status === 'Confirmed') || after.status,
              'R13.api-claim-partially-open':
                Math.abs(rec.outstandingValue - (facts.outstanding - facts.partial)) < 0.005 ||
                rec.outstandingValue,
            },
          };
        },
        ['GET /receivable/{id}', 'GET /bank-receipt/{id}', 'POST /bank-statement/confirm'],
      ),
      () =>
        flow(c)
          .link('relatorios/movimentos-bancarios')
          .decided('movement-kept')
          .waitId('movement-form', 'R13.movement-form', 60000)
          .pick('movement-kind-SafeCollection', 'O recolhimento registra os dois lados')
          .choose('movement-safe', c.state.day.safe)
          .choose('movement-bank', r.bank)
          .choose('movement-source-type', T.collectionOut)
          .choose('movement-bank-type', T.collectionIn)
          .choose('movement-operator', o.operators.manager)
          .fill('movement-amount', '30000')
          .type('movement-evidence', 'Recolhimento do cofre para o banco (sintético)')
          .atBottom('movement-submit', 'Registrar recolhimento')
          .dlg('movement-dialog-confirm')
          .waitId('movement-result', 'R13.recolhimento-registered', 90000)
          .shot('r13-recolhimento')
          // The reset link ends the result card (bottom edge); the form stays disabled until it
          // registers, so tap it once more while the result is still there.
          .tapLifted('movement-again')
          .add({
            runFlow: {
              when: { visible: { id: 'movement-again' } },
              commands: [
                { swipe: { start: '50%, 70%', end: '50%, 45%', duration: 500 } },
                { waitForAnimationToEnd: { timeout: 2000 } },
                { tapOn: { id: 'movement-again' } },
                { waitForAnimationToEnd: { timeout: 2000 } },
              ],
            },
          })
          // The reset form keeps its scroll position: the kind radios are back at the top.
          .toTop()
          .pick(
            'movement-kind-CaixaPrizeReimbursement',
            'Use só para um ressarcimento de prêmios já observado no banco',
          )
          .choose('movement-bank', r.bank)
          .choose('movement-bank-type', T.reimbursement)
          .choose('movement-operator', o.operators.manager)
          .fill('movement-amount', '4500')
          .type('movement-evidence', 'Reembolso de prêmio visto no extrato (sintético)')
          .tap('movement-observed')
          .atBottom('movement-submit', 'Registrar movimento')
          .dlg('movement-dialog-confirm')
          .waitId('movement-result', 'R13.observed-movement-registered', 90000)
          .shot('r13-observed')
          .done('recolhimento and observed bank movement'),
      hook(
        'movement source readbacks',
        async (ctx) => {
          const bank = await ledgerFacts(ctx, r.bank, facts.today);
          const safe = await ledgerFacts(ctx, c.state.day.safe, facts.today);
          return {
            readbacks: { bank, safe },
            asserts: {
              'R13.api-bank-legs': (bank.count === facts.bank.count + 2 &&
                Math.abs(bank.totalIn - facts.bank.totalIn - 345) < 0.005) || {
                before: facts.bank,
                after: bank,
              },
              'R13.api-safe-outflow': (safe.count === facts.safe.count + 1 &&
                Math.abs(safe.totalOut - facts.safe.totalOut - 300) < 0.005) || {
                before: facts.safe,
                after: safe,
              },
            },
          };
        },
        ['GET /report/daily-ledger'],
      ),
    ];
  },
});

const statementOf = (c, op, month) =>
  c.get(`/report/employee-statement?OperatorId=${op}&Year=2026&Month=${month}&Page=1&PageSize=25`);

Object.assign(journeys, {
  /**
   * R14 — employee statement: rule anchor and complete commission, explicit registration, pay item,
   * special-draw allocation revision and return; an open reclassification diverges from the
   * published basis (blocked, resubmit link), reopen → the manager resubmits → a second manager
   * approves → October keeps its recorded commission and the open month shows the correction.
   */
  async R14(c) {
    const r = R(c);
    const o = dayOf(c);
    const P = c.state.report.shared.people;
    // A month's commission is recorded once per operator: on a reused stack this case runs again
    // with the synthetic Member the fixture's optional rerun-statement stage seeded.
    const rerun = r.statementRerun;
    const op = rerun ? rerun.operator : o.operators.memberA;
    const d = rerun ?? r.divergence;
    const day = d.date ?? '2026-10-27';
    const statementPath = `gestao/funcionarios/${op}/demonstrativo?year=2026&month=10`;
    const facts = {};
    return [
      hook(
        'statement before',
        async (ctx) => {
          if (!d?.steps?.approve) throw new Error('Seed the divergence stage first.');
          facts.today = await today(ctx);
          const s = await statementOf(ctx, op, 10);
          facts.proposal = s.commission.proposedAmount;
          // Pay items are listed by posting month (today), not by source month: count the operator's.
          facts.items = (await ctx.get('/people/pay-item')).filter(
            (i) => i.operatorId === op,
          ).length;
          // The allocation's current revision (an interrupted earlier run may have revised it).
          const allocations = await ctx.get('/people/special-draw-allocation');
          facts.allocation = r.people.allocation;
          for (let next; (next = allocations.find((a) => a.previousId === facts.allocation));)
            facts.allocation = next.id;
          // The revision always changes the amount (a rerun starts from the R$ 5,00 revision).
          const head = allocations.find((a) => a.id === facts.allocation);
          facts.allocationAmount = head?.amount === 5 ? 6 : 5;
          return {
            readbacks: {
              proposal: s.commission.proposedAmount,
              completeness: s.commission.completeness,
              derived: { allocation: facts.allocation },
            },
            asserts: {
              // A month's commission is recorded once: the server refuses a second recording and
              // any revision of a cancelled one, so this case runs once per operator.
              'R14.complete-unrecorded-before':
                (s.commission.completeness === 'Complete' && !s.commission.recordedPayItemId) ||
                s.commission,
            },
          };
        },
        ['GET /report/employee-statement'],
      ),
      hook('before printing', async () => {
        facts.printFrom = new Date().toISOString();
        return {};
      }),
      // The system's own dialogs, closed without printing or sending anything.
      flow(c)
        .login(person(c, 'manager'))
        .link(statementPath)
        .waitId('statement-commission', undefined, 90000)
        .tap('statement-print-open')
        .seeRegex('.*Page 1 of [0-9]+.*', 'R14.print-dialog-with-the-document', 60000)
        .shot('r14-print-dialog')
        .add(c.os === 'android' ? { back: {} } : { tapOn: { text: 'Close' } }, {
          waitForAnimationToEnd: { timeout: 3000 },
        })
        // iOS tells the app that the dialog was closed unprinted; Android only that it was opened.
        .seeRegex(
          '.*Diálogo de impressão (aberto com o demonstrativo do servidor|fechado sem imprimir)[.].*',
          'R14.print-outcome-said',
          30000,
        )
        .shot('r14-print-closed')
        .tap('statement-print-share')
        .seeRegex('.*(PDF Document|[.]pdf).*', 'R14.share-sheet-with-the-pdf', 60000)
        .shot('r14-share-sheet')
        .add(c.os === 'android' ? { back: {} } : { tapOn: { id: 'PopoverDismissRegion' } }, {
          waitForAnimationToEnd: { timeout: 3000 },
        })
        .see('PDF do demonstrativo gerado a partir do servidor.', 'R14.share-outcome-said', 30000)
        .done('print and share the server document'),
      hook(
        'the printed and the shared document came from the server',
        async (ctx) => {
          const documents = (await ctx.proxy.requests(facts.printFrom)).filter(
            (x) =>
              x.method === 'GET' &&
              x.path === '/report/employee-statement/print' &&
              x.status === 200,
          );
          return {
            readbacks: {
              documents: documents.map((x) => ({ path: x.path, query: x.query, status: x.status })),
            },
            asserts: { 'R14.api-document-from-the-server': documents.length === 2 || documents },
          };
        },
        ['proxy GET /requests'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(statementPath)
          .waitId('statement-summary', undefined, 90000)
          .decided('statement-kept')
          .decided('statement-kept-elsewhere')
          .waitId('statement-commission', 'R14.statement-opened', 90000)
          .see(`Proposta: ${brl(facts.proposal)}`, 'R14.complete-commission-proposal')
          .see(`Regra ${dmy(d.ruleFrom ?? '2026-06-01')} a 31/12/2026`, 'R14.rule-anchor')
          // The repeatable writes come first; the commission (recorded once per operator) is last.
          .tap('statement-item-new')
          .choose('statement-item-category', P.addition)
          .fill('statement-item-amount', '2500')
          .fill('statement-item-source', '15/10/2026')
          .type('statement-item-reason', 'Bonificação de outubro')
          .type('statement-item-evidence', 'Acordo registrado (sintético)')
          .tap('statement-item-form-submit')
          .dlg('statement-dialog-confirm')
          .see('Item registrado no servidor.', 'R14.pay-item-recorded', 60000, { up: true })
          .shot('r14-item')
          .link('gestao/sorteios-especiais')
          .waitId('draws-catalog', undefined, 60000)
          .decided('draws-kept')
          .waitId(`draws-allocation-${facts.allocation}`, 'R14.allocation-listed', 60000)
          .tap(`draws-allocation-revise-${facts.allocation}`)
          .fill('draws-allocation-amount', String(facts.allocationAmount * 100))
          .type(
            'draws-allocation-reason',
            `Distribuição corrigida para ${brl(facts.allocationAmount)}`,
          )
          .type('draws-allocation-evidence', 'Planilha do sorteio (sintética)')
          .tap('draws-allocation-form-submit')
          .dlg('draws-dialog-confirm')
          .see('Distribuição corrigida no servidor.', 'R14.allocation-revised', 60000, { up: true })
          .shot('r14-allocation')
          .returnTo(statementPath)
          .waitId('statement-commission', 'R14.return-to-statement', 60000)
          .commission(false, P.commissionCategory, 'R14.commission-recorded')
          .see(
            `Registrado no mês de origem: ${brl(facts.proposal)}`,
            'R14.recorded-source-month-amount',
          )
          .shot('r14-recorded')
          .done('pay item, allocation revision and commission registration'),
      hook(
        'recorded identities; explicit open reclassification',
        async (ctx) => {
          const s = await statementOf(ctx, op, 10);
          const items = (await ctx.get('/people/pay-item')).filter((i) => i.operatorId === op);
          const allocations = await ctx.get('/people/special-draw-allocation');
          const revised = allocations.find((a) => a.previousId === facts.allocation);
          facts.recorded = s.commission.recordedPayItemId;
          // The custom fee type stops being a Bolão fee; the October posting is reclassified explicitly.
          const type = await ctx.get(`/transaction-type/${c.state.report.shared.divergence.type}`);
          if (type.monthlyFinancialRole === 'BolaoServiceFee')
            must(
              'type update',
              await ctx.call('PUT', `/transaction-type/${type.id}`, {
                name: type.name,
                settlementRule: type.settlementRule,
                requiresTabAccountAndClient: type.requiresTabAccountAndClient,
                fiadoPaymentKind: type.fiadoPaymentKind,
                settlementInstrument: type.settlementInstrument,
                monthlyFinancialRole: 'None',
                financialClass: type.financialClass,
              }),
            );
          const candidates = await ctx.get(
            `/transaction-type/${type.id}/reclassification-candidates?DateFrom=${day}&DateTo=${day}`,
          );
          // The server reclassifies the window's exact candidate set: every posting of the type on
          // that day (on a state seeded before the platforms' days were split, the other
          // platform's October posting shares it).
          if (candidates.rows.some((x) => x.transactionId === d.transaction))
            must(
              'reclassify',
              await ctx.call(
                'POST',
                `/transaction-type/${type.id}/reclassify`,
                {
                  dateFrom: day,
                  dateTo: day,
                  reason: `Tarifa avulsa não é tarifa de bolão (${c.os})`,
                  rows: candidates.rows.map((x) => ({
                    transactionId: x.transactionId,
                    version: x.version,
                  })),
                },
                ctx.key(),
              ),
            );
          const after = await statementOf(ctx, op, 10);
          return {
            readbacks: {
              recordedPayItem: s.commission.recordedPayItemId,
              payItemIds: items.map((i) => i.id),
              allocationHead: revised?.id ?? null,
              missing: after.commission.missingInputs,
              derived: { payItems: items.length },
            },
            asserts: {
              'R14.api-commission-recorded-with-calculation':
                (!!s.commission.recordedPayItemId &&
                  s.commission.recordedCalculationId === s.commission.calculationId) ||
                s.commission,
              'R14.api-pay-item-count': items.length === facts.items + 2 || items.length,
              'R14.api-allocation-revision-chained':
                (!!revised && revised.amount === facts.allocationAmount) ||
                (revised ?? 'no revision'),
              'R14.api-divergence-blocks-commission':
                (after.commission.completeness === 'Incomplete' &&
                  after.commission.proposedAmount == null &&
                  after.commission.missingInputs.some((m) => m.includes(d.session))) ||
                after.commission,
            },
          };
        },
        [
          'GET /report/employee-statement',
          'GET /people/pay-item',
          'GET /people/special-draw-allocation',
        ],
      ),
      flow(c)
        .link(statementPath)
        // A link back to an open statement may reuse it: its own refresh reads the server again.
        .tap('statement-refresh')
        .waitId('statement-commission-missing', 'R14.incomplete-commission-shown', 60000)
        .see('Proposta não calculada enquanto faltam dados.', 'R14.no-proposal-while-divergent')
        .absentId('statement-commission-revise', 'R14.no-revision-while-divergent')
        .shot('r14-divergent')
        .tap(`statement-resubmit-${d.session}`)
        .waitId('review-reopen', 'R14.resubmit-link-opens-session', 60000)
        .tap('review-reopen')
        .dlg('reopen-dialog-confirm')
        .see('Fechamento reaberto para correção no servidor.', 'R14.session-reopened', 60000)
        .done('divergent commission → reopen'),
      // A past day's close is no longer its Member's to edit (the server keeps that to the same
      // day): the manager resubmits the reopened close, whose conferred count is still current.
      flow(c)
        .link(`fechamentos/${d.session}/correcao`)
        .waitId('close-context', 'R14.correction-opened', 90000)
        .see('Resultado da conferência', 'R14.conferred-count-current', 60000)
        .tap('close-submit-button', { budget: 60 })
        .goneId('close-submit-button', 'R14.manager-resubmitted', 60000)
        .shot('r14-resubmitted')
        .done('manager resubmits the reopened close'),
      // The submitter cannot approve: a second manager approves. The resubmission posts the
      // reclassified fee as a correction on its own business day (with its October source date):
      // the published October keeps its recorded commission and the open month carries the change.
      flow(c)
        .login('managerLinked')
        .link(`gestao/conferencia/${d.session}`)
        .waitId('review-approve', undefined, 90000)
        .tap('review-approve')
        .dlg('approve-dialog-confirm')
        .see('Fechamento aprovado no servidor.', 'R14.resubmission-approved', 60000)
        .shot('r14-approved')
        .done('second manager approves the resubmission'),
      hook(
        'published month kept; the correction in the open month',
        async (ctx) => {
          const oct = await statementOf(ctx, op, 10);
          facts.openMonth = Number(facts.today.slice(5, 7));
          const open = await statementOf(ctx, op, facts.openMonth);
          facts.openProposal = open.commission.proposedAmount;
          const correction = open.commission.basis.find((b) => b.transactionId === d.transaction);
          return {
            readbacks: {
              october: {
                proposal: oct.commission.proposedAmount,
                recorded: oct.commission.recordedSourceMonthAmount,
              },
              openMonth: { proposal: facts.openProposal, correction: correction ?? null },
            },
            asserts: {
              'R14.api-complete-after-publication':
                oct.commission.completeness === 'Complete' || oct.commission,
              'R14.api-published-month-unchanged':
                (oct.commission.proposedAmount === facts.proposal &&
                  oct.commission.recordedSourceMonthAmount === facts.proposal) ||
                oct.commission,
              'R14.api-no-reconciliation-left':
                oct.commission.requiresReconciliation === false || oct.commission,
              'R14.api-correction-posted-in-open-month':
                (!!correction &&
                  correction.signedAmount === -50 &&
                  correction.sourceDate.startsWith(day) &&
                  correction.postedOn.startsWith(facts.today)) ||
                open.commission.basis,
              'R14.api-never-payment': oct.representsPayment === false || oct.representsPayment,
            },
          };
        },
        ['GET /report/employee-statement'],
      ),
      () =>
        flow(c)
          .link(statementPath)
          .tap('statement-refresh')
          .waitId('statement-commission', undefined, 60000)
          .see(`Registrado no mês de origem: ${brl(facts.proposal)}`, 'R14.published-month-kept')
          .absentId('statement-commission-revise', 'R14.no-reconciliation-in-published-month')
          .link(`gestao/funcionarios/${op}/demonstrativo?year=2026&month=${facts.openMonth}`)
          .tap('statement-refresh')
          .waitId('statement-commission', undefined, 60000)
          .see(`Proposta: ${brl(facts.openProposal)}`, 'R14.correction-in-posting-month', 60000)
          .shot('r14-correction')
          .done('published month kept; correction in the open month'),
    ];
  },

  /** R15 — hour bank: lifetime vs attendance, Pagamento and Ajuste, stale-version refusal, locked-source correction. */
  async R15(c) {
    const r = R(c);
    const o = dayOf(c);
    const op = o.operators.memberA;
    const opening = r.people.opening;
    const { year, month } = ym(await today(c));
    const bankPath = `gestao/funcionarios/${op}/banco-de-horas?year=${year}&month=${month}`;
    const bankReport = `/report/hour-bank?OperatorId=${op}&Year=${year}&Month=${month}`;
    const facts = {};
    const entries = async (ctx) =>
      (await ctx.get('/people/hour-bank-entry')).filter((e) => e.operatorId === op);
    return [
      hook('hour bank before', async (ctx) => {
        facts.today = await today(ctx);
        const bank = await ctx.get(bankReport);
        const list = await entries(ctx);
        facts.closing = bank.closingBalanceHours;
        facts.attendance = bank.attendanceContributionHours;
        facts.count = list.length;
        // The opening as it is now: an earlier run on this stack may have corrected it already.
        facts.opening = opening;
        for (let next; (next = list.find((e) => e.previousId === facts.opening));)
          facts.opening = next.id;
        facts.times =
          (await ctx.get(`/timeentry?OperatorId=${op}&DateFrom=2026-11-01&DateTo=${facts.today}`))
            .items?.length ?? null;
        return {
          readbacks: {
            closing: bank.closingBalanceHours,
            attendance: bank.attendanceContributionHours,
            completeness: bank.completeness,
          },
        };
      }),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(bankPath)
          .waitId('hours-summary', 'R15.hour-bank-opened', 90000)
          .decided('hours-kept')
          .see('Frequência do período', 'R15.attendance-shown-apart')
          .see(
            'o saldo da frequência do período é outro número',
            'R15.lifetime-vs-attendance-explained',
          )
          .tap('hours-new')
          // Payment is chosen only when its fixed-sign note replaces the negative checkbox.
          .pick('hours-kind-Payment', 'Pagamento de horas sempre reduz o banco')
          .fill('hours-hours', '1')
          .fillUntil('hours-minutes', '30', 'Será registrado: −1h 30min')
          .waitId('hours-preview', undefined, 30000, { budget: 60 })
          .see('Será registrado: −1h 30min', 'R15.payment-preview-exact', 30000, { now: true })
          .fill('hours-source', dmy(facts.today))
          .type('hours-reason', 'Pagamento de horas combinado')
          .type('hours-evidence', 'Acordo de pagamento (sintético)')
          .tap('hours-form-submit')
          .dlg('hours-dialog-confirm')
          .see('registrad', 'R15.payment-recorded', 60000)
          .tap('hours-new')
          .tap('hours-kind-Adjustment')
          .fill('hours-hours', '0')
          .fillUntil('hours-minutes', '45', 'Será registrado: +0h 45min')
          .waitId('hours-preview', undefined, 30000, { budget: 60 })
          .see('Será registrado: +0h 45min', 'R15.adjustment-preview-exact', 30000, { now: true })
          .fill('hours-source', dmy(facts.today))
          .type('hours-reason', 'Ajuste de saldo conferido')
          .type('hours-evidence', 'Conferência do banco de horas (sintética)')
          .tap('hours-form-submit')
          .dlg('hours-dialog-confirm')
          .see('registrad', 'R15.adjustment-recorded', 60000)
          .shot('r15-recorded')
          .done('Pagamento and Ajuste'),
      hook(
        'entries recorded',
        async (ctx) => {
          const list = await entries(ctx);
          const fresh = list.filter((e) => e.createdAt && !e.previousId).slice(-2);
          const payment = list.find(
            (e) => e.kind === 'Payment' && Math.abs(e.signedHours + 1.5) < 1e-9,
          );
          facts.adjustment = list
            .filter((e) => e.kind === 'Adjustment' && Math.abs(e.signedHours - 0.75) < 1e-9)
            .at(-1);
          const bank = await ctx.get(bankReport);
          return {
            readbacks: {
              payment: payment?.id,
              adjustment: facts.adjustment?.id,
              closing: bank.closingBalanceHours,
              derived: { created: fresh.length },
            },
            asserts: {
              'R15.api-payment-negative': !!payment || 'no -1.5 h payment',
              'R15.api-adjustment-recorded': !!facts.adjustment || 'no +0.75 h adjustment',
              'R15.api-closing-moves-by-entries': Math.abs(
                bank.closingBalanceHours - (facts.closing - 1.5 + 0.75),
              ) < 1e-9 || { before: facts.closing, after: bank.closingBalanceHours },
              'R15.api-attendance-untouched':
                Math.abs(bank.attendanceContributionHours - facts.attendance) < 1e-9 ||
                bank.attendanceContributionHours,
            },
          };
        },
        ['GET /people/hour-bank-entry', 'GET /report/hour-bank'],
      ),
      () =>
        flow(c)
          .tap(`hours-entry-revise-${facts.adjustment.id}`)
          .fill('hours-hours', '1')
          .fill('hours-minutes', '0')
          .type('hours-reason', 'Ajuste revisto')
          .type('hours-evidence', 'Nova conferência (sintética)')
          .done('revision editor open on the current version'),
      hook('concurrent revision of the same entry', async (ctx) => {
        const read = await ctx.call('GET', `/people/hour-bank-entry/${facts.adjustment.id}`);
        must(
          'concurrent revision',
          await ctx.call(
            'POST',
            `/people/hour-bank-entry/${facts.adjustment.id}/revision`,
            {
              operatorId: op,
              kind: 'Adjustment',
              sourceDate: facts.adjustment.sourceDate,
              signedHours: '0.9',
              cancelled: false,
              externalIdentity: facts.adjustment.externalIdentity ?? null,
              previousId: facts.adjustment.id,
              postedOn: facts.today,
              reason: 'Revisão concorrente (outro gestor)',
              evidence: 'Conferência paralela (sintética)',
            },
            { ...ctx.key(), 'If-Match': read.etag ?? `"${read.body.version}"` },
          ),
        );
        return {};
      }),
      () =>
        flow(c)
          .tap('hours-form-submit')
          .dlg('hours-dialog-confirm')
          .waitId('hours-form-command-error', 'R15.stale-version-refused', 60000)
          .shot('r15-stale')
          .tap('hours-form-cancel')
          .link(bankPath)
          // An editor still open hides every revise control: close it if the cancel did not take.
          .optional({ id: 'hours-form-cancel' }, [
            { tapOn: { id: 'hours-form-cancel' } },
            { waitForAnimationToEnd: { timeout: 2000 } },
          ])
          .tap(`hours-entry-revise-${facts.opening}`)
          .fill('hours-hours', '10')
          .fill('hours-minutes', '30')
          .type('hours-reason', 'Saldo inicial comprovado corrigido')
          .type('hours-evidence', 'Documento do saldo inicial (sintético)')
          .tap('hours-form-submit')
          .dlg('hours-dialog-confirm')
          .see('registrad', 'R15.locked-source-correction-recorded', 60000)
          .shot('r15-opening-corrected')
          .done('stale refusal and locked-source correction'),
      hook(
        'correction posted open; attendance not rewritten',
        async (ctx) => {
          const list = await entries(ctx);
          const correction = list.find((e) => e.previousId === facts.opening);
          const listed = await ctx.get(
            `/timeentry?OperatorId=${op}&DateFrom=2026-11-01&DateTo=${facts.today}`,
          );
          const times = listed.items?.length ?? null;
          return {
            readbacks: {
              correction: correction
                ? {
                    id: correction.id,
                    postedOn: correction.postedOn,
                    sourceDate: correction.sourceDate,
                  }
                : null,
              timeEntries: listed.totalCount,
            },
            asserts: {
              'R15.api-opening-correction-chained':
                (!!correction &&
                  correction.sourceDate.startsWith('2026-06-01') &&
                  correction.postedOn.startsWith(facts.today)) ||
                (correction ?? 'none'),
              'R15.api-attendance-entries-unchanged': times === facts.times || {
                before: facts.times,
                after: times,
              },
            },
          };
        },
        ['GET /people/hour-bank-entry', 'GET /timeentry'],
      ),
    ];
  },
});

/** A branch token for one user in a named branch (a login here revokes that user's device session). */
async function tokenIn(c, userKey, branchId) {
  const identity = must('login', await c.api('POST', '/user/login', c.state.users[userKey])).body
    .responseToken.token;
  return must('branch session', await c.api('POST', '/branch/session', { branchId }, identity)).body
    .token;
}
/** Invites a new user with a role and captures the invitation from the local Mailpit (no registration). */
async function inviteToken(c, token, role, key) {
  const user = {
    email: `${key.toLowerCase()}@example.invalid`,
    password: randomBytes(12).toString('base64url'),
  };
  must('invite', await c.api('POST', '/invitation', { email: user.email, role }, token));
  let found = null;
  for (let attempt = 0; attempt < 40 && !found; attempt++) {
    const search = await (
      await fetch(
        `${c.state.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${user.email}"`)}`,
      )
    ).json();
    for (const message of search.messages) {
      const full = await (await fetch(`${c.state.mailUrl}/api/v1/message/${message.ID}`)).json();
      found = /#token=([A-Za-z0-9%._~-]+)/.exec(`${full.Text}\n${full.HTML}`)?.[1] ?? found;
    }
    if (!found) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!found) throw new Error('Invitation not captured.');
  return { key, user, token: decodeURIComponent(found) };
}
/** Accepts a captured invitation (anonymous registration) and keeps its credentials private. */
async function registerInvite(c, invite) {
  must(
    'register',
    await c.api('POST', '/invitation/register', {
      token: invite.token,
      name: invite.key,
      password: invite.user.password,
    }),
  );
  c.state.users[invite.key] = invite.user;
  await c.save();
  return invite.key;
}
/** Runs an M7 seed action as a separate process, then re-reads the private state it wrote. */
async function seed(c, action, extra = []) {
  const run = execFileSync(
    process.execPath,
    [
      path.join(path.dirname(new URL(import.meta.url).pathname), 'native-manager-seed.mjs'),
      action,
      c.os,
      c.statePath,
      ...extra,
    ],
    { encoding: 'utf8' },
  );
  await c.reload();
  return JSON.parse(run.trim().split('\n').at(-1));
}
const countBody = (c, value) =>
  c.state.day.products
    .filter((p) => !/Diferença/i.test(p.name))
    .map((p) => ({ productId: p.id, value }));

Object.assign(journeys, {
  /**
   * G02 — single-manager reason path (the only active Manager/Admin of a branch counted the turno);
   * the typed reason survives same-authority renewal; a changed authority refuses the dispatch;
   * then role reduction with an open reject dialog blocks its dispatch.
   */
  async G02(c) {
    const gama = c.state.branches.gama;
    const label = c.os === 'ios' ? 'iOS' : 'Android';
    const g = (R(c).g02 ??= {});
    const facts = {};
    return [
      hook(
        'a turno counted and submitted by the only Admin of the branch',
        async (ctx) => {
          const t = await tokenIn(ctx, 'bia', gama);
          const call = (method, route, body, headers) => ctx.api(method, route, body, t, headers);
          const users = must('users', await call('GET', '/branch/users')).body.branchUsers;
          const bia = users.find((u) => u.email === c.state.users.bia.email);
          facts.managers = users.filter(
            (u) => ['Manager', 'Admin'].includes(u.role) && u.active !== false,
          ).length;
          // A rerun after an approval needs a new submitted turno (on a new cashbox: the approved
          // one keeps its custody).
          if (g.session) {
            const prior = must('prior', await call('GET', `/session/${g.session}`)).body;
            if (prior.status !== 'Submitted') {
              (g.earlier ??= []).push(g.session);
              delete g.session;
              delete g.box;
            }
          }
          const shared = (c.state.report.shared.g02 ??= {});
          if (!shared.operator) {
            const ops = must('operators', await call('GET', '/operator')).body.operators;
            shared.operator =
              ops.find((o) => o.userId === bia.userId)?.id ??
              must(
                'operator',
                await call('POST', '/operator', { name: 'Bia Gestora E2E', userId: bia.userId }),
              ).body.id;
            await ctx.save();
          }
          if (!g.box) {
            const terminal = must(
              'terminal',
              await call('POST', '/terminal', {
                name: `Terminal G ${label}${g.earlier ? ` ${g.earlier.length}` : ''}`,
              }),
            ).body;
            const box = must(
              'cashbox',
              await call('POST', '/account/terminal', {
                name: `Caixa G ${label}${g.earlier ? ` ${g.earlier.length}` : ''}`,
                createTabAccount: true,
                terminalId: terminal.id,
              }),
            ).body;
            must(
              'grant',
              await call('POST', `/operator/${shared.operator}/accounts`, { accountId: box.id }),
            );
            g.box = box.id;
            await ctx.save();
          }
          if (!g.session) {
            const proposal = must(
              'proposal',
              await call('GET', `/session/opening-proposal?accountId=${g.box}`),
            ).body;
            const started = must(
              'start',
              await call(
                'POST',
                '/session/start',
                {
                  accountId: g.box,
                  opening: {
                    explicitZero: true,
                    reason: 'Abertura sintética',
                    custodianOperatorId: shared.operator,
                  },
                },
                ctx.key(),
              ),
            ).body;
            g.session = started.id ?? started.session?.id ?? proposal.activeSessionId;
            await ctx.save();
            const products = must('products', await call('GET', '/product')).body.items.filter(
              (p) => !/Diferença/i.test(p.name),
            );
            let read = must('read', await call('GET', `/session/${g.session}`));
            must(
              'items',
              await call(
                'PUT',
                `/session/${g.session}/items`,
                {
                  items: products.map((p) => ({ productId: p.id, value: 100 })),
                  notes: 'Contagem da gestora',
                },
                { 'If-Match': read.etag },
              ),
            );
            read = must('read', await call('GET', `/session/${g.session}`));
            const k = read.body.count;
            must(
              'conferir',
              await call(
                'POST',
                `/session/${g.session}/conferir`,
                {
                  confirmationToken: k.confirmationToken,
                  countRevision: k.countRevision,
                  ledgerRevision: k.ledgerRevision,
                  openingRevision: k.openingRevision,
                },
                { ...ctx.key(), 'If-Match': read.etag },
              ),
            );
            read = must('read', await call('GET', `/session/${g.session}`));
            const k2 = read.body.count;
            must(
              'submit',
              await call(
                'POST',
                `/session/${g.session}/submit`,
                {
                  attemptId: k2.confirmedAttempt.id,
                  countRevision: k2.countRevision,
                  ledgerRevision: k2.ledgerRevision,
                  openingRevision: k2.openingRevision,
                },
                { 'If-Match': read.etag },
              ),
            );
            await ctx.save();
          }
          const review = must('review', await call('GET', `/session/${g.session}/review`)).body;
          // The authority change is prepared now, before bia signs in on the device: an invitation
          // for a second manager, accepted later with no sign-in of bia (an API sign-in of the same
          // user would end the device session's renewal).
          facts.invite = await inviteToken(
            ctx,
            t,
            'Manager',
            `gestor2gama${c.os}${Date.now() % 1000000}`,
          );
          return {
            readbacks: {
              session: g.session,
              adminRole: bia?.role ?? null,
              reviewed: review.id,
              derived: { managers: facts.managers },
            },
            asserts: {
              'G02.api-single-active-manager': facts.managers === 1 || facts.managers,
              'G02.api-single-manager-offered':
                (review.allowedActions.canApproveAsSingleManager &&
                  !review.allowedActions.canApprove) ||
                review.allowedActions,
            },
          };
        },
        ['GET /branch/users', 'GET /session/{id}/review'],
      ),
      () =>
        flow(c)
          .login('bia')
          .linkIn(gama, `gestao/conferencia/${g.session}`)
          .waitId('approve-reason', 'G02.reason-required', 90000)
          .see('Aprovar como gestor único', 'G02.single-manager-action')
          .type('approve-reason', 'Sou a única gestora ativa nesta filial')
          .done('single-manager reason typed'),
      hook('the reason is typed', async () => {
        facts.reasonTypedAt = new Date().toISOString();
        return {};
      }),
      () =>
        flow(c)
          .resume()
          .idle(110)
          .shot('g02-after-idle')
          .see('Sou a única gestora ativa nesta filial', 'G02.reason-survives-renewal', 30000)
          .shot('g02-reason-after-renewal')
          .done('single-manager reason across renewal'),
      // A text that "survives a renewal" proves it only if the app renewed its token meanwhile.
      hook(
        'the token was renewed with the text on screen',
        async (ctx) => {
          const renewals = (await ctx.proxy.requests(facts.reasonTypedAt)).filter(
            (x) => x.method === 'POST' && x.path === '/user/renew-token' && x.status === 200,
          );
          return {
            readbacks: {
              renewals: renewals.map((x) => ({ path: x.path, status: x.status, at: x.at })),
            },
            asserts: { 'G02.api-renewed-while-typed': renewals.length > 0 || renewals },
          };
        },
        ['proxy GET /requests'],
      ),
      hook('authority changes: a second manager joins', async (ctx) => {
        // The dispatch that follows must meet the changed authority, not an expired token.
        await awaitFreshToken(ctx);
        const key = await registerInvite(ctx, facts.invite);
        const t = await tokenIn(ctx, key, gama);
        const users = must('users', await ctx.api('GET', '/branch/users', undefined, t)).body
          .branchUsers;
        const second = users.find((u) => u.email === c.state.users[key].email);
        g.second = key;
        g.secondBranchUser = second.id;
        await ctx.save();
        return { readbacks: { second: { role: second.role, active: second.active } } };
      }),
      flow(c)
        // The changed authority refuses the approval either before the dispatch (the app has
        // already re-read it: Aprovar is disabled with its reason) or at the server (the dialog
        // was confirmed first). A refused decision keeps the confirm dialog open over the review,
        // where the refusal is shown: let the request settle and close the dialog before reading.
        .tap('review-approve')
        .add(
          { waitForAnimationToEnd: { timeout: 3000 } },
          {
            runFlow: {
              when: { visible: { id: 'approve-dialog-confirm' } },
              commands: [
                { tapOn: { id: 'approve-dialog-confirm' } },
                { waitForAnimationToEnd: { timeout: 2500 } },
                { extendedWaitUntil: { notVisible: '.*Aprovando….*', timeout: 120000 } },
                { tapOn: { text: 'Voltar' } },
                { waitForAnimationToEnd: { timeout: 2500 } },
              ],
            },
          },
        )
        .seeRegex(
          '.*(O servidor não aceitou a ação|não pode ser aprovad|não está disponível).*',
          'G02.changed-authority-refuses-dispatch',
          60000,
        )
        .shot('g02-refused')
        .done('dispatch after the authority change'),
      cleanup(
        'single manager again (second manager demoted)',
        async (ctx) => {
          const t = await tokenIn(ctx, 'bia', gama);
          const read = must(
            'review',
            await ctx.api('GET', `/session/${g.session}`, undefined, t),
          ).body;
          if (g.secondBranchUser)
            must(
              'demote',
              await ctx.api(
                'PUT',
                `/branch/users/${g.secondBranchUser}/role`,
                { role: 'Member' },
                t,
              ),
            );
          return {
            readbacks: { status: read.status },
            asserts: {
              'G02.api-not-approved-while-two-managers': read.status === 'Submitted' || read.status,
            },
          };
        },
        ['GET /session/{id}'],
      ),
      // The demotion above needed bia's own authority (an API sign-in), which ended her device
      // session's renewal: she signs in again for the approval. (Built when it runs: the first hook
      // creates this run's session.)
      () =>
        flow(c)
          .login('bia')
          .linkIn(gama, `gestao/conferencia/${g.session}`)
          .waitId('approve-reason', undefined, 90000)
          .type('approve-reason', 'Sou a única gestora ativa nesta filial')
          .tap('review-approve')
          .dlg('approve-dialog-confirm')
          // With 1-minute tokens a write that meets expiry is refused once and never replayed: the
          // dialog stays open and the manager confirms again (an explicit, identical retry).
          .add(
            { waitForAnimationToEnd: { timeout: 5000 } },
            { waitForAnimationToEnd: { timeout: 5000 } },
            {
              runFlow: {
                when: { visible: { id: 'approve-dialog-confirm' } },
                commands: [
                  { tapOn: { id: 'approve-dialog-confirm' } },
                  { waitForAnimationToEnd: { timeout: 3000 } },
                ],
              },
            },
          )
          .see('Fechamento aprovado no servidor.', 'G02.single-manager-approved', 60000)
          .shot('g02-approved')
          .done('single-manager approval with reason'),
      hook(
        'approved as the single manager',
        async (ctx) => {
          const t = await tokenIn(ctx, 'bia', gama);
          const s = must('read', await ctx.api('GET', `/session/${g.session}`, undefined, t)).body;
          return {
            readbacks: { status: s.status },
            asserts: { 'G02.api-approved': s.status === 'Approved' || s.status },
          };
        },
        ['GET /session/{id}'],
      ),
      hook(
        'a Member-submitted turno in this branch for the role reduction',
        async (ctx) => {
          // A cashbox of its own per run: an earlier run's session there is already submitted.
          const key = `g02role${Date.now() % 1000000}`;
          const out = await seed(ctx, 'sixth', [key]);
          // The seed ran in its own process: the session is read back through the runner's API.
          const s = await ctx.get(`/session/${out[key]}`);
          facts.roleSession = s.id;
          return { readbacks: { roleSession: s.id, status: s.status } };
        },
        ['GET /session/{id}'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`gestao/conferencia/${facts.roleSession}`)
          .waitId('review-reject', 'G02.manager-review', 90000)
          .tap('review-reject')
          .dlgType('reject-reason', 'Rever a contagem com a gerência')
          .shot('g02-dialog-open')
          .done('reject dialog open with a typed reason'),
      hook('reduce the manager to Member', async (ctx) => {
        await setRole(ctx, person(c, 'manager'), 'Member');
        return {};
      }),
      flow(c)
        .idle(70)
        .seeRegex(
          '.*(Entendi a mudança de acesso|Seu acesso nesta filial mudou|Seu perfil não tem acesso).*',
          'G02.role-reduction-detected',
          120000,
        )
        .shot('g02-role-reduced')
        .done('role reduction while the dialog was open'),
      cleanup(
        'restore the manager; nothing dispatched',
        async (ctx) => {
          await setRole(ctx, person(c, 'manager'), 'Manager');
          if (!facts.roleSession) return {};
          const s = await ctx.get(`/session/${facts.roleSession}`);
          return {
            readbacks: { status: s.status },
            asserts: {
              'G02.api-reject-not-dispatched-after-reduction': s.status === 'Submitted' || s.status,
            },
          };
        },
        ['GET /session/{id}'],
      ),
    ];
  },

  /** G03 — lost approve response → explicit identical retry with failed reread; stale batch refused whole; paged responsibility; a comparison that omits an attempt product is flagged. */
  async G03(c) {
    const r = R(c);
    const facts = {};
    let since = '';
    return [
      hook('M7 seeds: one submitted turno and a two-session batch', async (ctx) => {
        // The responsibility paging below adjusts June's opening discrepancy, which the server
        // accepts only once June is locked: R06 locks it on this OS.
        const june = await ctx.get(
          `/session/opening-discrepancy/${r.history.jun12.discrepancy}/responsibility?AfterSequence=0&PageSize=1`,
        );
        if (june.sourceLocked !== true)
          throw new Error('G03 adjusts the locked June discrepancy: run R06 on this OS first.');
        if (!dayOf(c).third) await seed(ctx, 'prepare');
        // A rerun finds the previous run's turnos still open on these cashboxes (approved or
        // refused, never finished): each custodian finishes theirs — the ordinary end of a turno —
        // so the seeds start fresh ones instead of editing a closed count.
        const finished = [];
        for (const box of [dayOf(c).fourth, dayOf(c).fifth].filter(Boolean))
          for (const who of ['memberA', 'memberB']) {
            const token = await ctx.tokenOf(person(c, who));
            const p = await ctx.api(
              'GET',
              `/session/opening-proposal?accountId=${box}`,
              undefined,
              token,
            );
            const open = p.status < 300 ? p.body.activeSessionId : null;
            if (!open) continue;
            const read = await ctx.api('GET', `/session/${open}`, undefined, token);
            if (read.status >= 300 || read.body.status === 'Draft') continue;
            const done = await ctx.api('POST', `/session/${open}/finish`, {}, token, {
              ...ctx.key(),
              'If-Match': read.etag,
            });
            if (done.status < 300) finished.push(open);
          }
        facts.finished = finished;
        // An approved turno cannot be finished ("Envie o turno antes de encerrá-lo."): when the
        // single-turno cashbox is still held by one, the seed gets a fresh synthetic cashbox.
        const o = dayOf(c);
        const holder = await ctx.api(
          'GET',
          `/session/opening-proposal?accountId=${o.fourth}`,
          undefined,
          await ctx.tokenOf(person(c, 'memberA')),
        );
        if (holder.status < 300 && holder.body.activeSessionId) {
          const box = must(
            'account',
            await ctx.call('POST', '/account/terminal', {
              name: `Caixa G03 ${c.os} ${Date.now() % 1000000}`,
              createTabAccount: true,
              terminalId: o.terminal,
            }),
          ).body;
          for (const k of ['memberA', 'memberB', 'manager'])
            must(
              'grant',
              await ctx.call('POST', `/operator/${o.operators[k]}/accounts`, { accountId: box.id }),
            );
          o.fourth = box.id;
          await ctx.save();
          facts.freshBox = box.id;
        }
        // Likewise a rejected batch turno cannot be finished: when the batch cashbox is still held,
        // the seed creates a fresh synthetic one (with its grants) for the batch.
        if (o.fifth) {
          const held = await ctx.api(
            'GET',
            `/session/opening-proposal?accountId=${o.fifth}`,
            undefined,
            await ctx.tokenOf(person(c, 'memberA')),
          );
          if (held.status < 300 && held.body.activeSessionId) {
            facts.heldBatchBox = o.fifth;
            delete o.fifth;
            await ctx.save();
          }
        }
        facts.single = (await seed(ctx, 'single')).single;
        const batch = (await seed(ctx, 'batch2')).batch2;
        facts.batch = batch;
        facts.fifth = dayOf(c).fifth;
        return {
          readbacks: {
            single: facts.single,
            batch,
            finishedFromEarlierRun: finished,
            freshCashbox: facts.freshBox ?? null,
            replacedBatchCashbox: facts.heldBatchBox ?? null,
          },
        };
      }),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`gestao/conferencia/${facts.single}`)
          .waitId('review-approve', 'G03.review-opened', 90000)
          .done('review open'),
      hook('arm a lost approve response', async (ctx) => {
        await ctx.proxy.arm('lose', 'POST', '^/session/[^/]+/approve$');
        since = new Date().toISOString();
        return {};
      }),
      flow(c)
        .tap('review-approve')
        .dlg('approve-dialog-confirm')
        // An unknown outcome keeps the confirm dialog open (Aprovar disabled) over the review, whose
        // notice offers the explicit verification: let the request settle, close the dialog.
        .add(
          { extendedWaitUntil: { notVisible: '.*Aprovando….*', timeout: 120000 } },
          { tapOn: { text: 'Voltar' } },
          { waitForAnimationToEnd: { timeout: 2500 } },
        )
        .waitId('approve-uncertain', 'G03.unknown-outcome-shown', 90000)
        .shot('g03-unknown')
        .done('approve with the response lost'),
      hook(
        'the server applied it once; arm a failed reread',
        async (ctx) => {
          const s = await ctx.get(`/session/${facts.single}`);
          facts.approvedAt = s.approvedAt;
          facts.version = s.version;
          await ctx.proxy.arm('fail-read', 'GET', '^/session/[^/]+/review$', { count: 3 });
          return {
            readbacks: { status: s.status, approvedAt: s.approvedAt },
            asserts: {
              'G03.api-applied-before-retry':
                (s.status === 'Approved' && !!s.approvedAt) || s.status,
            },
          };
        },
        ['GET /session/{id}'],
      ),
      flow(c)
        .tap('approve-retry')
        .see('Fechamento aprovado no servidor.', 'G03.identical-retry-confirms', 60000)
        // The reread after the confirmed approval fails: its warning appears and the confirmed
        // receipt stays beside it.
        .waitId('review-error', undefined, 60000, { up: true })
        .waitId('review-receipt', 'G03.receipt-survives-failed-reread', 30000, { up: true })
        .shot('g03-receipt-failed-reread')
        .done('explicit identical retry'),
      hook(
        'one approval, no second effect',
        async (ctx) => {
          await ctx.proxy.disarm();
          const requests = await ctx.proxy.requests(since);
          const posts = requests.filter((x) => x.method === 'POST' && /\/approve$/.test(x.path));
          const s = await ctx.get(`/session/${facts.single}`);
          const [first, retry] = posts;
          return {
            readbacks: {
              approvePaths: posts.map((x) => x.path),
              approvedAt: s.approvedAt,
              derived: { approvePosts: posts.length },
            },
            asserts: {
              'G03.only-explicit-retry-sent': posts.length === 2 || posts.length,
              'G03.retry-same-key-body-and-if-match':
                (!!first?.keyDigest &&
                  first.keyDigest === retry?.keyDigest &&
                  first.bodyDigest === retry?.bodyDigest &&
                  first.ifMatch === retry?.ifMatch) ||
                posts.map((x) => ({ key: x.keyDigest?.slice(0, 8), ifMatch: x.ifMatch })),
              // The identical retry replayed the stored outcome: no second approval write.
              'G03.api-no-second-approval': (s.approvedAt === facts.approvedAt &&
                s.version === facts.version) || { before: facts.approvedAt, after: s.approvedAt },
            },
          };
        },
        ['proxy GET /requests', 'GET /session/{id}'],
      ),
      () =>
        flow(c)
          .link('gestao/fila')
          // The batch sits below the setup checklist, which lists every cashbox of the stack.
          .toEnd()
          .waitId(`batch-open-${facts.fifth}`, 'G03.batch-offered', 90000, { up: true, budget: 60 })
          .tap(`batch-open-${facts.fifth}`)
          .waitId('batch-dialog-confirm', 'G03.batch-dialog', 60000)
          .shot('g03-batch-dialog')
          .done('batch dialog open'),
      hook('one session of the batch changes concurrently', async (ctx) => {
        must(
          'reject',
          await ctx.call('POST', `/session/${facts.batch.b}/reject`, {
            rejectionReason: 'Mudança concorrente (sintética)',
          }),
        );
        return {};
      }),
      flow(c)
        .dlg('batch-dialog-confirm')
        .see('não pode ser aprovado', 'G03.stale-batch-refused-whole', 60000)
        .shot('g03-batch-refused')
        .done('stale batch refused'),
      hook(
        'nothing in the batch approved; many responsibility adjustments',
        async (ctx) => {
          const a = await ctx.get(`/session/${facts.batch.a}`);
          const disc = r.history.jun12.discrepancy;
          for (let i = 0; i < 21; i++) {
            const resp = await ctx.get(
              `/session/opening-discrepancy/${disc}/responsibility?AfterSequence=0&PageSize=1`,
            );
            const latest = resp.latestAdjustment;
            must(
              'adjustment',
              await ctx.call(
                'POST',
                '/session/opening-discrepancy-adjustment',
                {
                  discrepancyId: disc,
                  expectedVersion: resp.discrepancy.version,
                  comparisonRevision: resp.discrepancy.currentRevision,
                  expectedAdjustmentSequence: latest?.sequence ?? 0,
                  previousAdjustmentId: latest?.id ?? null,
                  priorAttributionId: resp.latestAttributionId ?? null,
                  target: (latest?.target ?? 'Incoming') === 'Incoming' ? 'Outgoing' : 'Incoming',
                  postedOn: await today(ctx),
                  reason: `Ajuste sintético ${i + 1} para paginação`,
                },
                ctx.key(),
              ),
            );
          }
          const total = await ctx.get(
            `/session/opening-discrepancy/${disc}/responsibility?AfterSequence=0&PageSize=20`,
          );
          return {
            readbacks: { nextAfterSequence: total.nextAfterSequence, batchStatus: a.status },
            asserts: {
              'G03.api-batch-other-still-submitted': a.status === 'Submitted' || a.status,
              'G03.api-more-than-one-page': total.nextAfterSequence != null || total,
            },
          };
        },
        ['GET /session/{id}', 'GET /session/opening-discrepancy/{id}/responsibility'],
      ),
      () =>
        flow(c)
          .link(
            `gestao/conferencia/${r.history.jun12.second}?section=discrepancy&row=${r.history.jun12.discrepancy}`,
          )
          .waitId('adjustments-more', 'G03.older-adjustments-offered', 90000)
          .tap('adjustments-more')
          .see('Ajuste 1 ·', 'G03.older-page-read', 60000)
          .shot('g03-paged')
          .done('responsibility paging'),
      hook(
        'a comparison that omits one of the submitted attempt’s opening products',
        async (ctx) => {
          // An approved October close whose submitted attempt carries its counted opening.
          const id = r.history.oct08.session;
          const s = await ctx.get(`/session/${id}`);
          const review = await ctx.get(`/session/${id}/review`);
          const history = await ctx.get(`/session/${id}/history`);
          const attempt =
            history.countAttempts?.find((a) => a.id === s.count.submittedAttemptId) ??
            s.count.confirmedAttempt;
          const cash = review.items.find((i) => i.isCashVarianceProduct)?.productId;
          const omitted = (attempt?.items ?? []).find(
            (i) => i.openingValue !== null && i.openingValue !== undefined && i.productId !== cash,
          );
          facts.omitted = omitted ? { id: omitted.productId, name: omitted.productName } : null;
          facts.omitFrom = new Date().toISOString();
          // The server never omits it: the proxy drops that one row from the review's comparison.
          if (omitted)
            await ctx.proxy.arm('omit-item', 'GET', `^/session/${id}/review$`, {
              count: 10,
              field: 'productId',
              value: omitted.productId,
            });
          return {
            readbacks: { omitted: facts.omitted },
            asserts: { 'G03.api-attempt-opening-product': !!omitted || 'no opening product' },
          };
        },
        ['GET /session/{id}/history'],
      ),
      () =>
        flow(c)
          .link(`gestao/conferencia/${r.history.oct08.session}`)
          .waitId('review-explanation-differs', 'G03.identity-omission-warned', 90000)
          .see(`Abertura não exibida: ${facts.omitted?.name}`, 'G03.omitted-opening-named')
          .shot('g03-identity-omission')
          .done('a comparison row omitted'),
      hook(
        'the review was answered without that row',
        async (ctx) => {
          const rows = (await ctx.proxy.requests(facts.omitFrom)).filter(
            (x) => x.fault === 'omit-item' && (x.omitted ?? 0) > 0,
          );
          await ctx.proxy.disarm();
          return {
            readbacks: {
              omittedPaths: rows.map((x) => x.path),
              derived: { omittedReads: rows.length },
            },
            asserts: { 'G03.api-row-omitted-from-review': rows.length > 0 || 'no omitted row' },
          };
        },
        ['proxy GET /requests'],
      ),
    ];
  },

  /** G05 — queue custody/Draft links → actual M5/M6 resolvers → back to the same row/date; no blind difference. */
  async G05(c) {
    const r = R(c);
    const live = r.current.session;
    const date = c.state.report.shared.today;
    const facts = {};
    return [
      hook(
        'queue before',
        async (ctx) => {
          const q = await ctx.get(`/report/manager-queue?Date=${date}`);
          facts.notSubmitted = q.notSubmitted.length;
          facts.drafts = q.unlockedDraftTransactionCount;
          return {
            readbacks: {
              drafts: facts.drafts,
              listed: q.notSubmitted.map((x) => x.dailyCloseId),
              derived: { notSubmitted: facts.notSubmitted },
            },
            asserts: {
              'G05.live-session-listed':
                q.notSubmitted.some((x) => x.dailyCloseId === live) || q.notSubmitted,
            },
          };
        },
        ['GET /report/manager-queue'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`gestao/fila?date=${date}`)
          .toEnd()
          .waitId('queue-group-not-submitted', 'G05.queue', 90000, { up: true, budget: 60 })
          .see(dmy(date), 'G05.queue-date', 30000, { up: true, budget: 60 })
          // The custody row sits below the setup checklist and every not-submitted row.
          .toEnd()
          .waitId(`queue-missing-${live}`, 'G05.custody-row', 60000, { up: true, budget: 60 })
          .tap(`queue-missing-open-${live}`)
          .waitId('close-context', 'G05.m5-resolver', 60000)
          .absent('Diferença calculada pelo servidor', 'G05.no-blind-difference-leak')
          .shot('g05-resolver')
          .back()
          .toEnd()
          .waitId(`queue-missing-${live}`, 'G05.back-to-same-row', 60000, { up: true, budget: 60 })
          .see(dmy(date), 'G05.same-date-after-return', 30000, { up: true, budget: 60 })
          .toEnd()
          .tap('queue-open-drafts', { up: true, budget: 60 })
          .waitId(`list-row-${r.current.rows.draft}`, 'G05.m6-draft-resolver', 60000)
          .back()
          .toEnd()
          .waitId('queue-group-drafts', 'G05.back-to-drafts-group', 60000, { up: true, budget: 60 })
          .done('queue resolvers and return'),
      hook(
        'same counts after the round trips',
        async (ctx) => {
          const q = await ctx.get(`/report/manager-queue?Date=${date}`);
          return {
            readbacks: {
              listed: q.notSubmitted.map((x) => x.dailyCloseId),
              drafts: q.unlockedDraftTransactionCount,
            },
            asserts: {
              'G05.api-same-counts': (q.notSubmitted.length === facts.notSubmitted &&
                q.unlockedDraftTransactionCount === facts.drafts) || {
                notSubmitted: q.notSubmitted.length,
                drafts: q.unlockedDraftTransactionCount,
              },
            },
          };
        },
        ['GET /report/manager-queue'],
      ),
    ];
  },

  /** G06 — M6 fiado sale → PIX and Dinheiro repayments → cheque plan below the fold → schedule → Draft → finalize. */
  async G06(c) {
    const o = dayOf(c);
    const label = c.os === 'ios' ? 'iOS' : 'Android';
    return [
      hook('member turno today', async (ctx) => {
        const id = await ensureSession(ctx, o.cashbox, o.operators.memberA, person(c, 'memberA'));
        // On a used stack a later case (G07) may have sent today's turno for approval, which
        // freezes its movements: the manager's recall (the Admin's) returns it to Draft, so the
        // sale can enter it.
        if ((await ctx.get(`/session/${id}`)).status === 'Submitted')
          must('recall', await ctx.call('POST', `/session/${id}/recall`));
        return {};
      }),
      generated('native-ledger-flow.mjs', 'ledger-fiado', ['G06.fiado-sale-with-inline-client']),
      generated('native-ledger-flow.mjs', 'ledger-pay', ['G06.pix-and-cash-repayments']),
      generated('native-ledger-flow.mjs', 'ledger-cheque', [
        'G06.plan-schedule-draft-finalize-and-cheque-lifecycle',
      ]),
      hook(
        'readbacks',
        async (ctx) => {
          const clients = (await ctx.get('/client')).clients
            .filter((x) => x.name.startsWith(`Cliente M6 ${label} `))
            .sort((a, b) => a.name.localeCompare(b.name));
          const client = clients.at(-1);
          const st = await ctx.get(`/client/${client.id}/fiado-statement?Page=1&PageSize=10`);
          const legs = st.items
            .filter((i) => i.direction === 'In')
            .map((i) => i.transactionTypeName);
          return {
            readbacks: { client: client.id, outstanding: st.outstandingTotal, legs },
            asserts: {
              'G06.api-balance-after-repayments': st.outstandingTotal === 25 || st.outstandingTotal,
              'G06.api-two-repayment-kinds': legs.length >= 2 || legs,
            },
          };
        },
        ['GET /client', 'GET /client/{id}/fiado-statement'],
      ),
    ];
  },

  /**
   * G07 — M5/M6 correction regressions on the final source: a retired product locks the whole count;
   * the cockpit reads every page of today's sessions; a signed paste in Relatório do terminal; a lost
   * Conferir retried with its own key, body and If-Match; the still-observed confirmation bound to
   * the presented revisions; an open calculation blocks Conferir; a failed history read is unknown
   * custody; a cheque receipt survives a failed reread and no further action is offered. (An
   * authority change with a dialog already open: G02 and R01.)
   */
  async G07(c) {
    const r = R(c);
    const o = dayOf(c);
    const oct22 = r.history.oct22.session;
    const cheque = r.history.oct08.rows.cheque;
    const raspa = product(c, 'Raspadinha');
    const pix = c.state.day.types.pix;
    const memberA = person(c, 'memberA');
    const facts = {};
    const session = () => facts.session;
    const writes = async (ctx, since, pattern) =>
      (await ctx.proxy.requests(since)).filter(
        (x) => x.method !== 'GET' && new RegExp(pattern).test(x.path),
      );
    // A paste is one change event (typed characters are not). iOS pastes the simulator's own
    // pasteboard (set by the hook before; Maestro's clipboard is not the device's) from the edit
    // menu, which opens only on the caret: the value is right-aligned, so the press is at the end.
    // Android copies the text from the notes field and pastes it with the field's own command.
    // Android: the amount is typed into the focused notes field, selected and copied there at
    // once, erased, and pasted into the money field with the field's own command. The keypad is
    // closed before each next tap: a field under it is never a tap target.
    const androidCopyPaste = [
      { eraseText: 300 },
      { inputText: '-12,34' },
      { pressKey: 'SelectAll' },
      { pressKey: 'Copy' },
      { eraseText: 20 },
      { pressKey: 'Back' },
      { waitForAnimationToEnd: { timeout: 2000 } },
      { tapOn: { id: 'close-field-TerminalReport' } },
      { pressKey: 'Paste' },
      { waitForAnimationToEnd: { timeout: 2000 } },
      { pressKey: 'Back' },
      { waitForAnimationToEnd: { timeout: 1500 } },
    ];
    const paste = (f) =>
      c.os === 'ios'
        ? f
            .tap('close-field-TerminalReport')
            .add(
              { longPressOn: { id: 'close-field-TerminalReport', point: '97%,50%' } },
              { extendedWaitUntil: { visible: 'Paste', timeout: 10000 } },
              { tapOn: 'Paste' },
              { waitForAnimationToEnd: { timeout: 2000 } },
            )
            .hide()
        : f
            .tap('close-notes')
            .add(...androidCopyPaste)
            // A copy that caught no selection leaves nothing to paste: copy and paste again (twice
            // at most) while the field does not show the pasted amount.
            .add(
              ...[1, 2].map(() => ({
                runFlow: {
                  when: { notVisible: { text: '12,34' } },
                  commands: [{ tapOn: { id: 'close-notes' } }, ...androidCopyPaste],
                },
              })),
            );
    return [
      hook(
        'retired product, today’s saved count and a list longer than one page',
        async (ctx) => {
          const memberToken = await ctx.tokenOf(memberA);
          const created = must(
            'product',
            await ctx.call('POST', '/product', {
              // One product per run: a rerun never collides with an earlier retired name.
              name: `Produto retirado ${c.os} ${Date.now() % 1000000}`,
              displayOrder: 90,
            }),
          ).body;
          let read = must(
            'read',
            await ctx.api('GET', `/session/${oct22}`, undefined, memberToken),
          );
          must(
            'items',
            await ctx.api(
              'PUT',
              `/session/${oct22}/items`,
              {
                items: [...countBody(c, 100), { productId: created.id, value: 7 }],
                notes: 'Contagem com produto antigo',
              },
              memberToken,
              { 'If-Match': read.etag },
            ),
          );
          must('retire', await ctx.call('DELETE', `/product/${created.id}`));
          facts.product = created.id;
          // The setup count itself is the last write on this turno; the device must add none.
          const locked = await ctx.get(`/session/${oct22}`);
          facts.locked = { status: locked.status, revision: locked.count.countRevision };
          facts.paging = await pushSecondCashboxPastFirstPage(ctx, c);
          facts.session = await ensureSession(ctx, o.cashbox, o.operators.memberA, memberA);
          // An earlier run sent this turno for approval: the manager's recall (the Admin's) returns
          // it to Draft, so its count can be edited again.
          if ((await ctx.get(`/session/${session()}`)).status === 'Submitted')
            must('recall', await ctx.call('POST', `/session/${session()}/recall`));
          // Two saves, so the count is always edited after an earlier run's Conferir (Outdated,
          // never Unconfirmed): this run's first Conferir goes out without a still-observed
          // confirmation. An earlier run's paste is cleared too: the saved value must come from
          // this run's paste.
          for (const [value, closeFields] of [
            [101, []],
            [100, [{ field: 'TerminalReport', value: 0 }]],
          ]) {
            read = must(
              'read',
              await ctx.api('GET', `/session/${session()}`, undefined, memberToken),
            );
            must(
              'today count',
              await ctx.api(
                'PUT',
                `/session/${session()}/items`,
                {
                  items: countBody(c, value),
                  notes: 'Contagem sintética da regressão M5.',
                  closeFields,
                },
                memberToken,
                { 'If-Match': read.etag },
              ),
            );
          }
          const prepared = await ctx.get(`/session/${session()}`);
          facts.prepared = prepared.count.candidateState;
          if (facts.prepared === 'Unconfirmed') throw new Error('today’s count stayed Unconfirmed');
          if (c.os === 'ios') {
            // The text the device pasteboard held is put back after the paste.
            facts.pasteboard = execFileSync('xcrun', ['simctl', 'pbpaste', c.device], {
              encoding: 'utf8',
            });
            execFileSync('xcrun', ['simctl', 'pbcopy', c.device], { input: '-12,34' });
          }
          facts.flowFrom = new Date().toISOString();
          return {
            readbacks: {
              secondName: facts.paging.secondName,
              derived: {
                product: created.id,
                locked: facts.locked,
                paging: facts.paging,
                preparedCandidate: facts.prepared,
              },
            },
            asserts: {
              'G07.api-second-cashbox-past-first-page':
                facts.paging.secondOnFirstPage === false || facts.paging,
            },
          };
        },
        ['GET /session'],
      ),
      () =>
        paste(
          flow(c)
            .login(memberA)
            .link(`fechamentos/${oct22}/correcao`)
            .waitId('close-unsupported', 'G07.retired-product-locks-whole-count', 90000)
            .see('Esta contagem tem um valor de um produto desativado.', 'G07.lock-explained')
            .shot('g07-retired')
            .link('turno/hoje')
            .optional({ id: `cockpit-choose-${o.cashbox}` }, [
              { tapOn: { id: `cockpit-choose-${o.cashbox}` } },
              { waitForAnimationToEnd: { timeout: 3000 } },
            ])
            .waitId('cockpit-others', 'G07.cockpit-reads-every-page', 90000)
            .see(facts.paging.secondName, 'G07.second-cashbox-from-a-later-page')
            .shot('g07-cockpit-others')
            .link(`fechamentos/${session()}`)
            .waitId('close-context', 'G07.today-count', 90000),
        )
          .shot('g07-signed-paste')
          .tap('close-save')
          .see('Salvo às', 'G07.signed-paste-saved', 60000)
          .done('lock, every page, signed paste'),
      hook(
        'the paste kept its sign; the cockpit read page 2; a lost Conferir',
        async (ctx) => {
          if (c.os === 'ios')
            execFileSync('xcrun', ['simctl', 'pbcopy', c.device], {
              input: facts.pasteboard ?? '',
            });
          const s = await ctx.get(`/session/${session()}`);
          const terminal = (s.closeFields ?? []).find(
            (f) => f.field === 'TerminalReport' || f.field === 1,
          );
          const pages = (await ctx.proxy.requests(facts.flowFrom)).filter(
            (x) =>
              x.method === 'GET' && x.path === '/session' && /[?&]Page=2(&|$)/.test(x.query ?? ''),
          );
          const revoked = await revokePadding(ctx, c);
          await ctx.proxy.arm('lose', 'POST', `^/session/${session()}/conferir$`);
          facts.conferFrom = new Date().toISOString();
          return {
            readbacks: {
              terminalReport: terminal?.value ?? null,
              page2Queries: pages.map((x) => x.query),
              derived: { page2Reads: pages.length, revokedPaddingGrants: revoked },
            },
            asserts: {
              'G07.api-signed-paste-negative': terminal?.value === -12.34 || (terminal ?? 'none'),
              'G07.api-cockpit-read-page-2': pages.length > 0 || 'no Page=2 read',
            },
          };
        },
        ['GET /session/{id}', 'proxy GET /requests'],
      ),
      flow(c)
        .tap('close-conferir-button')
        .waitId('close-conferir-uncertain', 'G07.conferir-unknown', 90000)
        .shot('g07-conferir-unknown')
        .tap('close-conferir-retry')
        .see('Resultado da conferência', 'G07.identical-retry-confirms', 60000)
        .done('lost Conferir, explicit identical retry'),
      hook(
        'the retry repeated key, body and If-Match; another movement',
        async (ctx) => {
          const [first, retry, ...more] = await writes(
            ctx,
            facts.conferFrom,
            `^/session/${session()}/conferir$`,
          );
          // The movement is the runner's Admin's (a manager may post into the Member's custody): an
          // API sign-in as Member A would revoke the refresh token of the Member A signed in on the device.
          must(
            'movement',
            await ctx.call(
              'POST',
              '/transaction',
              {
                date: await today(ctx),
                value: 7,
                transactionTypeId: pix,
                accountId: o.cashbox,
                // Recorded for the custodian's operator, as a manager records on someone's behalf.
                recordedByOperatorId: o.operators.memberA,
              },
              ctx.key(),
            ),
          );
          return {
            readbacks: { conferirKeys: [first, retry].map((x) => x?.keyDigest ?? null) },
            asserts: {
              'G07.retry-same-key-body-and-if-match':
                (!!first?.keyDigest &&
                  more.length === 0 &&
                  first.keyDigest === retry?.keyDigest &&
                  first.bodyDigest === retry?.bodyDigest &&
                  first.ifMatch === retry?.ifMatch) ||
                [first, retry, ...more].map(
                  (x) => x && { key: x.keyDigest?.slice(0, 8), ifMatch: x.ifMatch },
                ),
            },
          };
        },
        ['proxy GET /requests'],
      ),
      () =>
        flow(c)
          // An open close screen keeps the turno it read: leave it with its own Voltar (which
          // closes it) and open the turno again, which reads it afresh.
          .tap('close-back')
          .add({ extendedWaitUntil: { notVisible: { id: 'close-context' }, timeout: 30000 } })
          .link(`fechamentos/${session()}`)
          .see('Recalculado — não confirmado', 'G07.unconfirmed-after-movement', 90000)
          .tap('close-still-observed')
          .shot('g07-still-observed-checked')
          .done('still observed, confirmed for the presented revisions'),
      hook('another movement after the confirmation was given', async (ctx) => {
        // The runner's Admin again: the device's Member A keeps its refresh token.
        must(
          'movement',
          await ctx.call(
            'POST',
            '/transaction',
            {
              date: await today(ctx),
              value: 5,
              transactionTypeId: pix,
              accountId: o.cashbox,
              // Recorded for the custodian's operator, as a manager records on someone's behalf.
              recordedByOperatorId: o.operators.memberA,
            },
            ctx.key(),
          ),
        );
        facts.staleFrom = new Date().toISOString();
        return {};
      }),
      flow(c)
        // The confirmation was given for revisions that changed since: the server refuses it.
        .tap('close-conferir-button')
        .waitId('close-conferir-error', 'G07.stale-confirmation-refused', 60000)
        // Centred: the notice's button can sit in the bottom inset, where a tap is swallowed.
        .tapText('Reler e conferir', { center: true })
        // The reread clears the refusal only once the new revisions are read (the recalculation
        // label was already shown before it).
        .goneId('close-conferir-error', undefined, 60000)
        .see('Recalculado — não confirmado', 'G07.new-revisions-read', 60000)
        // The new revisions reset the confirmation: Conferir sends nothing until it is given again.
        .tap('close-conferir-button')
        .settle(5000)
        .shot('g07-confirmation-reset')
        .done('stale confirmation refused, then reset'),
      hook(
        'one refused Conferir, nothing sent after the reset',
        async (ctx) => {
          const sent = await writes(ctx, facts.staleFrom, `^/session/${session()}/conferir$`);
          const s = await ctx.get(`/session/${session()}`);
          return {
            readbacks: {
              conferirAfterChange: sent.map((x) => x.status),
              candidate: s.count.candidateState,
            },
            asserts: {
              'G07.api-confirmation-reset-sends-nothing':
                (sent.length === 1 && sent[0].status >= 400) || sent.map((x) => x.status),
              'G07.api-still-unconfirmed': s.count.candidateState === 'Unconfirmed' || s.count,
            },
          };
        },
        ['proxy GET /requests', 'GET /session/{id}'],
      ),
      flow(c)
        .tap('close-still-observed', { center: true })
        .tap('close-conferir-button', { center: true })
        .see('Resultado da conferência', 'G07.still-observed-confirmed', 60000)
        .done('still observed, confirmed again for the current revisions'),
      hook(
        'confirmed for the current revisions; arm a failed history read',
        async (ctx) => {
          const s = await ctx.get(`/session/${session()}`);
          facts.revision = s.count.countRevision;
          await ctx.proxy.arm('fail-read', 'GET', `^/session/${session()}/history$`, {
            count: 4,
            after: { method: 'POST', pattern: `^/session/${session()}/submit$` },
          });
          return {
            readbacks: {
              candidate: s.count.candidateState,
              ledgerRevision: s.count.ledgerRevision,
            },
            asserts: {
              'G07.api-still-observed-current':
                s.count.candidateState === 'Current' || s.count.candidateState,
            },
          };
        },
        ['GET /session/{id}'],
      ),
      flow(c)
        .tap(`close-input-${raspa}-calc`, { center: true, budget: 15 })
        .waitId(`close-input-${raspa}-expression`, 'G07.calculator-open', 30000)
        .add({ tapOn: { id: `close-input-${raspa}-expression` } }, { inputText: '10' })
        .add({ tapOn: { id: `close-input-${raspa}-key-mais` } })
        .see(
          'Use ou descarte as contas abertas',
          'G07.open-arithmetic-blocks-conferir-and-save',
          30000,
        )
        .shot('g07-open-arithmetic')
        .tap(`close-input-${raspa}-discard`)
        .tap('close-submit-button', { center: true })
        .waitId('close-custody-unknown', 'G07.failed-history-read-is-unknown-custody', 90000)
        .absentId('close-finish-button', 'G07.no-custody-action-while-unknown')
        .shot('g07-custody-unknown')
        .done('open calculation, submit, unknown custody'),
      hook(
        'nothing saved while locked or calculating; the history read failed',
        async (ctx) => {
          const failed = (await ctx.proxy.requests(facts.staleFrom)).filter(
            (x) => x.fault === 'fail-read' && /\/history$/.test(x.path),
          );
          await ctx.proxy.disarm();
          const s = await ctx.get(`/session/${oct22}`);
          const t = await ctx.get(`/session/${session()}`);
          // The cheque goes to a safe it is not in: on a used stack it moves on to a second
          // synthetic safe (a cheque in a safe may move to another one, never to the same).
          const held = (await ctx.get(`/receivable/${cheque}`)).custodyAccountId;
          if (held === c.state.day.safe && !c.state.day.secondSafe) {
            c.state.day.secondSafe = must(
              'safe',
              await ctx.call('POST', '/account/safe', { name: 'Cofre G07 E2E' }),
            ).body.id;
            await ctx.save();
          }
          facts.safe = held === c.state.day.safe ? c.state.day.secondSafe : c.state.day.safe;
          facts.custodyFrom = new Date().toISOString();
          await ctx.proxy.arm('fail-read', 'GET', `^/receivable/${cheque}$`, {
            count: 4,
            after: { method: 'POST', pattern: '^/cheque/custody$' },
          });
          return {
            readbacks: {
              failedPaths: failed.map((x) => x.path),
              submitted: t.status,
              derived: {
                failedHistoryReads: failed.length,
                chequeFrom: held,
                chequeTo: facts.safe,
              },
            },
            asserts: {
              'G07.api-locked-count-unchanged': (s.status === facts.locked.status &&
                s.count.countRevision === facts.locked.revision) || {
                before: facts.locked,
                after: { status: s.status, revision: s.count.countRevision },
              },
              'G07.api-open-calculation-not-saved': t.count.countRevision === facts.revision || {
                before: facts.revision,
                after: t.count.countRevision,
              },
              'G07.api-history-read-failed': failed.length > 0 || 'no failed history read',
            },
          };
        },
        ['proxy GET /requests', 'GET /session/{id}'],
      ),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(`transacoes/${cheque}`)
          .waitId('cheque-card', 'G07.cheque-open', 90000)
          .atBottom('cheque-action-custody', 'Levar ao cofre')
          .sheetChoose('cheque-sheet-account', facts.safe)
          .sheetTap('cheque-sheet-confirm')
          .waitId('cheque-result', 'G07.cheque-receipt', 60000)
          .waitId('cheque-error', 'G07.cheque-receipt-survives-failed-reread', 60000)
          .absentId('cheque-action-deposit', 'G07.no-cheque-action-without-a-read')
          .shot('g07-cheque-receipt')
          .done('cheque receipt with a failed reread'),
      hook(
        'one custody command; the cheque is in the safe',
        async (ctx) => {
          const sent = await writes(ctx, facts.custodyFrom, '^/cheque/custody$');
          await ctx.proxy.disarm();
          const rec = await ctx.get(`/receivable/${cheque}`);
          return {
            readbacks: {
              custodyPaths: sent.map((x) => x.path),
              chequeState: rec.chequeState,
              derived: { custodyPosts: sent.length },
            },
            asserts: {
              'G07.api-one-custody-command': sent.length === 1 || sent.length,
              'G07.api-cheque-in-safe': rec.chequeState === 'InSafe' || rec.chequeState,
            },
          };
        },
        ['proxy GET /requests', 'GET /receivable/{id}'],
      ),
    ];
  },
});

/* Display settings for R18 (captured first, restored exactly afterwards) ------------------------ */

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
function readDisplay(c) {
  if (c.os === 'ios') {
    let reduce = null;
    try {
      reduce = sh('xcrun', [
        'simctl',
        'spawn',
        c.device,
        'defaults',
        'read',
        'com.apple.Accessibility',
        'ReduceMotionEnabled',
      ]);
    } catch {
      reduce = null;
    }
    return {
      appearance: sh('xcrun', ['simctl', 'ui', c.device, 'appearance']),
      contentSize: sh('xcrun', ['simctl', 'ui', c.device, 'content_size']),
      reduceMotion: reduce,
    };
  }
  const adb = (...a) => sh(c.adb, ['-s', c.device, 'shell', ...a]);
  return {
    night: /yes/.test(adb('cmd', 'uimode', 'night')) ? 'yes' : 'no',
    fontScale: adb('settings', 'get', 'system', 'font_scale'),
    animator: adb('settings', 'get', 'global', 'animator_duration_scale'),
    transition: adb('settings', 'get', 'global', 'transition_animation_scale'),
    window: adb('settings', 'get', 'global', 'window_animation_scale'),
    density: /Override density: (\d+)/.exec(adb('wm', 'density'))?.[1] ?? null,
    width: Number(/(\d+)x\d+/.exec(adb('wm', 'size'))[1]),
  };
}
/** The device's width in the app's own units (points, dp), under the display settings in force. */
function deviceWidth(c) {
  if (c.os === 'ios') {
    const list = (what) => JSON.parse(sh('xcrun', ['simctl', 'list', what, '-j']))[what];
    const device = Object.values(list('devices'))
      .flat()
      .find((d) => d.udid === c.device);
    const type = list('devicetypes').find((d) => d.identifier === device.deviceTypeIdentifier);
    const profile = path.join(type.bundlePath, 'Contents/Resources/profile.plist');
    const read = (key) => Number(sh('plutil', ['-extract', key, 'raw', '-o', '-', profile]));
    return Math.round(read('mainScreenWidth') / read('mainScreenScale'));
  }
  const adb = (...a) => sh(c.adb, ['-s', c.device, 'shell', ...a]);
  const density = adb('wm', 'density');
  const inForce = /Override density: (\d+)/.exec(density) ?? /density: (\d+)/.exec(density);
  return Math.round((Number(/(\d+)x\d+/.exec(adb('wm', 'size'))[1]) * 160) / Number(inForce[1]));
}
function applyDisplay(c, original) {
  if (c.os === 'ios') {
    sh('xcrun', ['simctl', 'ui', c.device, 'appearance', 'dark']);
    sh('xcrun', ['simctl', 'ui', c.device, 'content_size', 'accessibility-extra-large']);
    sh('xcrun', [
      'simctl',
      'spawn',
      c.device,
      'defaults',
      'write',
      'com.apple.Accessibility',
      'ReduceMotionEnabled',
      '-bool',
      'true',
    ]);
    return;
  }
  const adb = (...a) => sh(c.adb, ['-s', c.device, 'shell', ...a]);
  adb('cmd', 'uimode', 'night', 'yes');
  adb('settings', 'put', 'system', 'font_scale', '1.3');
  for (const k of [
    'animator_duration_scale',
    'transition_animation_scale',
    'window_animation_scale',
  ])
    adb('settings', 'put', 'global', k, '0');
  // 375 dp wide: density = width px × 160 / 375.
  adb('wm', 'density', String(Math.round((original.width * 160) / 375)));
}
function restoreDisplay(c, original) {
  if (!original) return;
  if (c.os === 'ios') {
    sh('xcrun', ['simctl', 'ui', c.device, 'appearance', original.appearance]);
    sh('xcrun', ['simctl', 'ui', c.device, 'content_size', original.contentSize]);
    if (original.reduceMotion === null)
      try {
        sh('xcrun', [
          'simctl',
          'spawn',
          c.device,
          'defaults',
          'delete',
          'com.apple.Accessibility',
          'ReduceMotionEnabled',
        ]);
      } catch {
        /* already absent */
      }
    else
      sh('xcrun', [
        'simctl',
        'spawn',
        c.device,
        'defaults',
        'write',
        'com.apple.Accessibility',
        'ReduceMotionEnabled',
        '-bool',
        original.reduceMotion === '1' ? 'true' : 'false',
      ]);
    return;
  }
  const adb = (...a) => sh(c.adb, ['-s', c.device, 'shell', ...a]);
  adb('cmd', 'uimode', 'night', original.night);
  const put = (ns, k, v) =>
    v === 'null' || v === '' ? adb('settings', 'delete', ns, k) : adb('settings', 'put', ns, k, v);
  put('system', 'font_scale', original.fontScale);
  put('global', 'animator_duration_scale', original.animator);
  put('global', 'transition_animation_scale', original.transition);
  put('global', 'window_animation_scale', original.window);
  if (original.density) adb('wm', 'density', original.density);
  else adb('wm', 'density', 'reset');
}

/**
 * At 1-minute tokens the app renews at most 105 s after the last renewal. Its answer is held long
 * enough for a runner to start: the screen is covered meanwhile.
 */
async function holdRenewal(ctx, facts) {
  facts.heldFrom = new Date().toISOString();
  await ctx.proxy.arm('delay', 'POST', '^/user/renew-token$', { ms: 40000 });
  for (const until = Date.now() + 120000; Date.now() < until;) {
    const held = (await ctx.proxy.requests(facts.heldFrom)).find((x) => x.fault === 'delay');
    if (held) return { readbacks: { renewalHeldAt: held.at } };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('The app renewed no token in 120 s.');
}
/**
 * The held renewal as it was when the text had been typed, once its answer was let through. What is
 * typed "during a renewal" proves it only if the renewal was still unanswered then.
 */
async function heldRenewal(ctx, facts) {
  const heldNow = async () =>
    (await ctx.proxy.requests(facts.heldFrom)).filter((x) => x.fault === 'delay');
  const held = await heldNow();
  for (const until = Date.now() + 60000; Date.now() < until;) {
    if ((await heldNow())[0]?.answeredAt) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return held;
}

Object.assign(journeys, {
  /** R16 — typed editor across same-authority renewal; failed reread after a confirmed write; lost response; role fence. */
  async R16(c) {
    const o = dayOf(c);
    const op = o.operators.memberA;
    // The month of this run's own entries, and another one for the read held later.
    const current = ym(await today(c));
    const bankPath = `gestao/funcionarios/${op}/banco-de-horas?${ymQuery(current)}`;
    const otherPath = `gestao/funcionarios/${op}/banco-de-horas?${ymQuery(previousMonth(current))}`;
    const entries = async (ctx) =>
      (await ctx.get('/people/hour-bank-entry')).filter((e) => e.operatorId === op);
    const facts = {};
    /** The adjustments of this run whose response was lost. */
    const written = (list) =>
      list.filter((e) => e.reason === 'Ajuste com resposta perdida' && !facts.known.has(e.id));
    let since = '';
    return [
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(bankPath)
          .waitId('hours-summary', undefined, 90000)
          // A write an earlier, interrupted run left unresolved on this device is verified first
          // with its identical request, so this run starts from a settled screen.
          .optional({ id: 'hours-pending-retry' }, [
            { tapOn: { id: 'hours-pending-retry' } },
            { waitForAnimationToEnd: { timeout: 5000 } },
            { waitForAnimationToEnd: { timeout: 5000 } },
          ])
          .done('no unresolved write left on the device'),
      hook('entries before', async (ctx) => {
        facts.today = await today(ctx);
        const list = await entries(ctx);
        facts.count = list.length;
        // An earlier, interrupted run may have left its own lost-response adjustment.
        facts.known = new Set(list.map((e) => e.id));
        return { readbacks: { entries: facts.count } };
      }),
      () =>
        flow(c)
          .login(person(c, 'manager'))
          .link(bankPath)
          .waitId('hours-summary', 'R16.report-open', 90000)
          .decided('hours-kept')
          // Below every row of the month: each run leaves more of them.
          .tapOpen('hours-new', 'hours-kind', { budget: 90 })
          // A press that meets a renewal reaches nothing, by design: at 1-minute tokens, press again.
          .tap('hours-kind-Adjustment')
          .tap('hours-kind-Adjustment')
          .fill('hours-hours', '0')
          .fillUntil('hours-minutes', '30', 'Será registrado: +0h 30min')
          .fill('hours-source', dmy(facts.today))
          .type('hours-reason', 'Ajuste digitado antes da renovação')
          .done('editor with typed text'),
      hook('the text is typed', async () => {
        facts.typedAt = new Date().toISOString();
        return {};
      }),
      flow(c).resume().tap('hours-evidence').done('the next field in focus'),
      hook('the next renewal, its answer held', (ctx) => holdRenewal(ctx, facts)),
      flow(c)
        .add({ inputText: 'Conferência do banco (sintética)' })
        .shot('r16-typed-under-cover')
        .done('typed while the session is renewed'),
      hook(
        'the renewal was still unanswered when the text had been typed',
        async (ctx) => {
          const held = await heldRenewal(ctx, facts);
          return {
            readbacks: {
              renewal: held.map((x) => ({ at: x.at, releasedAt: x.releasedAt ?? null })),
            },
            asserts: {
              'R16.api-renewal-unanswered-while-typing':
                (held.length === 1 && !held[0].releasedAt && !held[0].droppedAt) || held,
            },
          };
        },
        ['proxy GET /requests'],
      ),
      flow(c)
        .hide()
        .see('Ajuste digitado antes da renovação', 'R16.typed-editor-survives-renewal', 60000)
        .see('Conferência do banco (sintética)', 'R16.typed-during-renewal-kept')
        .shot('r16-after-renewal')
        .done('editor across a same-authority renewal'),
      // A text that "survives a renewal" proves it only if the app renewed its token meanwhile.
      hook(
        'the token was renewed with the text on screen',
        async (ctx) => {
          const renewals = (await ctx.proxy.requests(facts.typedAt)).filter(
            (x) => x.method === 'POST' && x.path === '/user/renew-token' && x.status === 200,
          );
          return {
            readbacks: {
              renewals: renewals.map((x) => ({ path: x.path, status: x.status, at: x.at })),
            },
            asserts: { 'R16.api-renewed-while-typed': renewals.length > 0 || renewals },
          };
        },
        ['proxy GET /requests'],
      ),
      // The same in a dialog: the filter sheet, with its date field in use.
      flow(c)
        .resume()
        .toTop()
        .tap('hours-filters-open')
        .add(
          { extendedWaitUntil: { visible: { id: 'hours-cutoff' }, timeout: 20000 } },
          { tapOn: { id: 'hours-cutoff' } },
          { waitForAnimationToEnd: { timeout: 2000 } },
        )
        .done('the filter sheet open, its date field in focus'),
      hook('the next renewal, its answer held under the sheet', (ctx) => holdRenewal(ctx, facts)),
      flow(c)
        .add({ inputText: '27/10/2026' })
        .shot('r16-typed-under-sheet-cover')
        .done('typed in the sheet while the session is renewed'),
      hook(
        'the renewal was still unanswered when the date had been typed',
        async (ctx) => {
          const held = await heldRenewal(ctx, facts);
          return {
            readbacks: {
              renewal: held.map((x) => ({ at: x.at, releasedAt: x.releasedAt ?? null })),
            },
            asserts: {
              'R16.api-renewal-unanswered-while-typing-in-a-dialog':
                (held.length === 1 && !held[0].releasedAt && !held[0].droppedAt) || held,
            },
          };
        },
        ['proxy GET /requests'],
      ),
      flow(c)
        .see('27/10/2026', 'R16.typed-in-a-dialog-during-renewal-kept', 60000, { now: true })
        .shot('r16-sheet-after-renewal')
        .add(...(c.os === 'android' ? [{ pressKey: 'Back' }] : []))
        .closeSheet()
        .goneId('hours-cutoff', 'R16.sheet-closed')
        .waitId('hours-form-submit', undefined, 60000, { budget: 90 })
        .done('the dialog across a same-authority renewal'),
      hook('arm a failed reread after the write', async (ctx) => {
        await awaitFreshToken(ctx);
        // Only the rereads after the write fail: the app's own rereads after each renewal come first.
        await ctx.proxy.arm('fail-read', 'GET', '^/report/hour-bank$', {
          count: 2,
          after: { method: 'POST', pattern: '^/people/hour-bank-entry$' },
        });
        return {};
      }),
      flow(c)
        .tapOpen('hours-form-submit', 'hours-dialog-confirm')
        .dlg('hours-dialog-confirm')
        .waitId('hours-receipt', 'R16.write-receipt', 60000)
        .waitId('hours-error', 'R16.failed-reread-shown-not-old-data', 60000)
        .shot('r16-failed-reread')
        .done('confirmed write with a failed reread'),
      hook(
        'one entry written',
        async (ctx) => {
          await ctx.proxy.disarm();
          const list = await entries(ctx);
          return {
            readbacks: { entries: list.map((e) => e.id) },
            asserts: {
              'R16.api-one-entry-after-failed-reread':
                list.length === facts.count + 1 || list.length,
            },
          };
        },
        ['GET /people/hour-bank-entry'],
      ),
      () =>
        flow(c)
          // The report may already have re-read on its own once reads succeed again.
          .optional({ id: 'hours-retry' }, [
            { tapOn: { id: 'hours-retry', optional: true } },
            { waitForAnimationToEnd: { timeout: 2000 } },
          ])
          .waitId('hours-summary', 'R16.reread-recovers', 60000)
          // Below every row of the month: each run leaves more of them.
          .tapOpen('hours-new', 'hours-kind', { budget: 90 })
          .tap('hours-kind-Adjustment')
          .tap('hours-kind-Adjustment')
          .fill('hours-hours', '0')
          .fillUntil('hours-minutes', '15', 'Será registrado: +0h 15min')
          .fill('hours-source', dmy(facts.today))
          .type('hours-reason', 'Ajuste com resposta perdida')
          .type('hours-evidence', 'Conferência do banco (sintética)')
          .tapOpen('hours-form-submit', 'hours-dialog-confirm')
          .waitId('hours-dialog-confirm', undefined, 20000)
          .done('the next adjustment typed, confirmation open'),
      hook('fresh token; arm a lost response', async (ctx) => {
        // The write whose response is lost must meet a fresh token (an expired one is refused once
        // and never replayed, by design): it is confirmed right after the app's next renewal.
        await awaitFreshToken(ctx);
        await ctx.proxy.arm('lose', 'POST', '^/people/hour-bank-entry$');
        since = new Date().toISOString();
        return {};
      }),
      flow(c)
        .dlg('hours-dialog-confirm')
        .waitId('hours-form-command-uncertain', 'R16.lost-response-unknown', 90000)
        .see('Ajuste com resposta perdida', 'R16.buffer-retained-while-unknown')
        .shot('r16-unknown')
        .done('lost response'),
      hook(
        'the server wrote it once; arm a failed reread',
        async (ctx) => {
          const list = await entries(ctx);
          facts.rereadFrom = new Date().toISOString();
          await ctx.proxy.arm('fail-read', 'GET', '^/report/hour-bank$', { count: 3 });
          const lost = written(list);
          return {
            readbacks: { lostIds: lost.map((e) => e.id), derived: { lost: lost.length } },
            asserts: { 'R16.api-written-before-retry': lost.length === 1 || lost.length },
          };
        },
        ['GET /people/hour-bank-entry'],
      ),
      flow(c)
        // The reread fails: the report says so. Its rows wait for a good read; the open editor and its
        // unknown outcome do not.
        .tap('hours-form-command-reread')
        .waitId('hours-error', 'R16.failed-reread-shown', 60000)
        .waitId('hours-form-command-retry', 'R16.unknown-stays-while-the-reread-fails', 30000)
        .shot('r16-reread-failed')
        .done('the reread after the lost response fails'),
      hook(
        'the reread failed; reads succeed again',
        async (ctx) => {
          const failed = (await ctx.proxy.requests(facts.rereadFrom)).filter(
            (x) => x.fault === 'fail-read' && x.path === '/report/hour-bank',
          );
          await ctx.proxy.disarm();
          return {
            readbacks: {
              failedPaths: failed.map((x) => x.path),
              derived: { failedReads: failed.length },
            },
            asserts: { 'R16.reread-failed': failed.length > 0 || 'no failed reread' },
          };
        },
        ['proxy GET /requests'],
      ),
      flow(c)
        // A good read brings the editor back with the same unresolved request: nothing was released.
        // (The report may already have re-read on its own once reads succeed again.)
        .optional({ id: 'hours-retry' }, [
          { tapOn: { id: 'hours-retry', optional: true } },
          { waitForAnimationToEnd: { timeout: 2000 } },
        ])
        .waitId('hours-form-command-uncertain', 'R16.failed-reread-keeps-unknown', 60000)
        .see('Ajuste com resposta perdida', 'R16.buffer-kept-after-failed-reread')
        .shot('r16-reread-kept')
        // The app is stopped and reopened: the recreated screen finds the same unresolved request.
        .add({ stopApp: {} })
        .resume()
        .link(bankPath)
        .waitId('hours-pending-uncertain', 'R16.recreated-screen-finds-unknown', 90000)
        .shot('r16-recreated')
        .tap('hours-pending-retry')
        .waitId('hours-receipt', 'R16.reconciled-by-identical-retry', 60000)
        .done('the recreated screen verifies with the identical request'),
      hook(
        'exactly one entry for the lost response',
        async (ctx) => {
          const list = await entries(ctx);
          const posts = (await ctx.proxy.requests(since)).filter(
            (x) => x.method === 'POST' && x.path === '/people/hour-bank-entry',
          );
          const lost = written(list);
          const [first, retry] = posts;
          return {
            readbacks: {
              postPaths: posts.map((x) => x.path),
              lostIds: lost.map((e) => e.id),
              derived: { posts: posts.length, lost: lost.length },
            },
            asserts: {
              'R16.api-no-duplicate-after-retry': lost.length === 1 || lost.length,
              'R16.only-explicit-retry-resent': posts.length === 2 || posts.length,
              'R16.retry-same-key-and-body':
                (!!first?.keyDigest &&
                  first.keyDigest === retry?.keyDigest &&
                  first.bodyDigest === retry?.bodyDigest) ||
                posts.map((x) => ({
                  key: x.keyDigest?.slice(0, 8),
                  body: x.bodyDigest?.slice(0, 8),
                })),
            },
          };
        },
        ['GET /people/hour-bank-entry', 'proxy GET /requests'],
      ),
      // What is typed stays on the device when the app is closed, and is sent only by the person.
      () =>
        flow(c)
          .link(bankPath)
          .waitId('hours-summary', undefined, 60000)
          .absentId('hours-kept', 'R16.registered-text-not-offered')
          .tapOpen('hours-new', 'hours-kind', { budget: 90 })
          .type('hours-reason', 'Texto guardado no aparelho')
          .add({ stopApp: {} })
          .resume()
          .link(bankPath)
          .waitId('hours-kept', 'R16.typed-text-offered-after-restart', 90000)
          .absentId('hours-form', 'R16.kept-text-fills-nothing-by-itself')
          .shot('r16-kept')
          .tap('hours-kept-restore')
          .see('Texto guardado no aparelho', 'R16.kept-text-restored-for-review', 60000)
          .shot('r16-restored')
          .tap('hours-form-cancel')
          .link(bankPath)
          .waitId('hours-summary', undefined, 60000)
          .add({ waitForAnimationToEnd: { timeout: 3000 } })
          .absentId('hours-kept', 'R16.given-up-text-not-offered')
          .done('a typed text across the closing of the app'),
      hook(
        'nothing of the kept text was sent',
        async (ctx) => {
          const list = await entries(ctx);
          const sentOnItsOwn = list.filter((e) => e.reason === 'Texto guardado no aparelho');
          return {
            readbacks: { entries: list.map((e) => e.id), derived: { sent: sentOnItsOwn.length } },
            asserts: {
              'R16.api-kept-text-never-sent': sentOnItsOwn.length === 0 || sentOnItsOwn.length,
            },
          };
        },
        ['GET /people/hour-bank-entry'],
      ),
      hook('fresh token; hold the next answer', async (ctx) => {
        const renewedAt = await awaitFreshToken(ctx);
        await awaitReread(ctx, '/report/hour-bank', renewedAt);
        facts.lateFrom = new Date().toISOString();
        // Held past the app's return to the front below, and under iOS's own 60 s request limit.
        await ctx.proxy.arm('delay', 'GET', '^/report/hour-bank$', { ms: 50000 });
        return {};
      }),
      // Another month: the screen has no answer for it yet, so it must read.
      flow(c).link(otherPath).done('a report read in flight (its answer held)'),
      hook(
        'the role changes while the read is in flight',
        async (ctx) => {
          // The app first verifies its session (a link brings it to the front): the role changes as
          // soon as its read is being held.
          let held = [];
          for (const until = Date.now() + 60000; !held.length && Date.now() < until;) {
            held = (await ctx.proxy.requests(facts.lateFrom)).filter((x) => x.fault === 'delay');
            if (!held.length) await new Promise((resolve) => setTimeout(resolve, 500));
          }
          await setRole(ctx, person(c, 'manager'), 'Member');
          facts.roleChangedAt = new Date().toISOString();
          return {
            readbacks: { heldPaths: held.map((x) => x.path) },
            asserts: {
              'R16.api-read-in-flight-at-role-change':
                (held.length === 1 && !held[0].releasedAt && !held[0].droppedAt) || held,
            },
          };
        },
        ['proxy GET /requests'],
      ),
      flow(c)
        // Away and back: the app reads its access again at once, with that answer still held.
        .add({ pressKey: 'Home' }, { launchApp: { stopApp: false } })
        .seeRegex(
          '.*(Entendi a mudança de acesso|Seu acesso nesta filial mudou|Seu perfil não tem acesso).*',
          'R16.fence-after-role-change',
          120000,
        )
        .idle(60)
        .absentId('hours-summary', 'R16.held-report-not-shown')
        .shot('r16-fenced')
        .done('the held read is fenced by the role change'),
      // The app cancels what it was reading once it has read its new access: the answer is never
      // delivered. (An answer that completes all the same is covered by the component tests: the
      // transport of a device honours the cancellation.)
      hook(
        'the app dropped the held read once it had its new access',
        async (ctx) => {
          const requests = await ctx.proxy.requests(facts.lateFrom);
          const held = requests.find((x) => x.fault === 'delay');
          const access = requests.find(
            (x) =>
              x.method === 'GET' &&
              x.path === '/branch/current' &&
              x.status === 200 &&
              x.at > facts.roleChangedAt &&
              x.answeredAt,
          );
          const cancelled =
            !!access &&
            !!held?.droppedAt &&
            !!held.releasedAt &&
            access.answeredAt <= held.droppedAt &&
            held.droppedAt < held.releasedAt &&
            !held.answeredAt;
          return {
            readbacks: {
              accessAnsweredAt: access?.answeredAt ?? null,
              heldDroppedAt: held?.droppedAt ?? null,
              heldReleasedAt: held?.releasedAt ?? null,
            },
            asserts: {
              'R16.api-held-read-cancelled-on-new-access': cancelled || {
                access: access?.answeredAt ?? null,
                dropped: held?.droppedAt ?? null,
                released: held?.releasedAt ?? null,
                answered: held?.answeredAt ?? null,
              },
            },
          };
        },
        ['proxy GET /requests'],
      ),
      cleanup(
        'restore the role',
        async (ctx) => {
          await ctx.proxy.disarm();
          await setRole(ctx, person(c, 'manager'), 'Manager');
          const email = ctx.state.users[person(c, 'manager')].email;
          const role =
            (await ctx.get('/branch/users')).branchUsers.find((u) => u.email === email)?.role ??
            null;
          return {
            readbacks: { role },
            asserts: { 'R16.role-restored': role === 'Manager' || role },
          };
        },
        ['GET /branch/users'],
      ),
    ];
  },

  /** R18 — long report, OFX comparison, employee editor with keyboard and lock dialog in dark, large text, reduced motion, at 375 points/dp (a compact iPhone simulator; the emulator's density on Android). */
  async R18(c) {
    const r = R(c);
    // Text this large makes every screen several times taller: longer bounded searches.
    const big = { budget: 60 };
    const op = dayOf(c).operators.memberA;
    const facts = {};
    return [
      hook(
        'next ready month and the imported statement to compare',
        async (ctx) => {
          facts.next = await nextLockMonth(ctx);
          // The comparison is R11's imported statement line by line — never the binding screen.
          const imported = r.r11?.importId
            ? await ctx.get(`/bank-statement/${r.r11.importId}`)
            : null;
          facts.line = imported?.lines?.[0]?.id ?? null;
          return {
            readbacks: {
              line: facts.line,
              reportMonth: facts.next.report.month,
              lockDate: facts.next.lockDate,
              derived: {
                month: `${facts.next.month}/${facts.next.year}`,
                importedLines: imported?.lines?.length ?? 0,
              },
            },
            asserts: {
              'R18.ready-month-for-dialog': facts.next.ready === true || facts.next,
              'R18.api-statement-to-compare':
                !!facts.line || 'no imported statement (run R11 first)',
            },
          };
        },
        [
          'GET /report/monthly-reconciliation/{year}/{month}',
          'GET /setting',
          'GET /bank-statement/{id}',
        ],
      ),
      // Signed in with the default display, so the account flow is not part of this check.
      flow(c).login(person(c, 'manager')).link('gestao/fila').done('signed in'),
      hook('capture and change display settings', async (ctx) => {
        r.displayRestore ??= readDisplay(ctx);
        await ctx.save();
        applyDisplay(ctx, r.displayRestore);
        // The compact width is the emulator's density on Android and a compact iPhone on iOS.
        const width = deviceWidth(ctx);
        // Device settings, not API facts.
        return {
          device: { original: r.displayRestore, width },
          deviceAsserts: { 'R18.compact-width': width === 375 || width },
        };
      }),
      () =>
        flow(c)
          .resume()
          .link(
            `relatorios/movimento?accountId=${c.state.report.shared.bankPaged}&from=2026-11-01&to=${c.state.report.shared.today}`,
          )
          .waitId('ledger-summary', 'R18.long-report', 90000, big)
          .shot('r18-ledger')
          .link(`relatorios/conciliacao?accountId=${r.bank}&importId=${r.r11?.importId}`)
          .waitId('statement-title', undefined, 90000, big)
          .waitId(`statement-line-${facts.line}`, 'R18.ofx-comparison', 90000, big)
          .shot('r18-ofx')
          .link(`gestao/funcionarios/${op}/banco-de-horas?year=2026&month=11`)
          .waitId('hours-summary', 'R18.employee-screen', 90000, big)
          .decided('hours-kept')
          .tap('hours-new', big)
          .tap('hours-kind-Adjustment', big)
          .tap('hours-reason', big)
          .add({ inputText: 'Texto com o teclado aberto' })
          .see('Texto com o teclado aberto', 'R18.editor-with-keyboard-open', 30000, big)
          .shot('r18-editor-keyboard')
          .hide()
          .tap('hours-form-cancel', big)
          .link(`relatorios/fechamento-mensal/${facts.next.year}/${facts.next.month}`)
          .see('Pronto para bloquear.', 'R18.month-ready', 60000, big)
          .tap('month-close-lock', big)
          .waitId('month-lock-evidence', 'R18.lock-dialog', 60000, big)
          .shot('r18-lock-dialog')
          .waitId('month-lock-acknowledge', 'R18.lock-acknowledgement-reachable', 30000, big)
          .waitId('month-lock-dialog-confirm', 'R18.lock-confirm-reachable', 30000, big)
          .shot('r18-lock-dialog-end')
          .tapText('Voltar', big)
          .goneId('month-lock-evidence', 'R18.dialog-dismissed', 30000)
          .done('representative screens in the changed display'),
      hook(
        'nothing locked by the dismissed dialog',
        async (ctx) => {
          const setting = await ctx.get('/setting');
          return {
            readbacks: { lockDate: setting.lockDate },
            asserts: {
              'R18.api-no-lock-sent': setting.lockDate === facts.next.lockDate || setting.lockDate,
            },
          };
        },
        ['GET /setting'],
      ),
      cleanup('restore the display settings changed here', async (ctx) => {
        restoreDisplay(ctx, r.displayRestore);
        const now = readDisplay(ctx);
        const same =
          c.os === 'ios'
            ? now.appearance === r.displayRestore.appearance &&
              now.contentSize === r.displayRestore.contentSize
            : now.night === r.displayRestore.night &&
              now.fontScale === r.displayRestore.fontScale &&
              now.density === r.displayRestore.density;
        if (same) delete r.displayRestore;
        await ctx.save();
        return {
          device: { restored: now },
          deviceAsserts: { 'R18.settings-restored': same || now },
        };
      }),
    ];
  },
});

Object.assign(journeys, {
  /**
   * R19 — special fees of the employee statement (month detail, and the same month as of an earlier
   * date): an unchanged fee is distributed from its row after the server refused more than the fee;
   * a fee changed after the statement date shows both values and its form targets the present one;
   * a zero fee and one that is not official offer
   * no distribution and open their session instead.
   */
  async R19(c) {
    const op = dayOf(c).operators.memberB;
    const { draw } = c.state.report.shared.people;
    const turnos = R(c).fees?.turnos ?? {};
    const month = `gestao/funcionarios/${op}/demonstrativo?year=2026&month=11`;
    const cutoff = turnos.changed?.date;
    const facts = {};
    const read = async (ctx, asOf) => {
      const s = await ctx.get(
        `/report/employee-statement?OperatorId=${op}&Year=2026&Month=11&Page=1&PageSize=25${asOf ? `&AsOfDate=${asOf}` : ''}`,
      );
      const of = (slot) =>
        s.specialDraws.fees.find((fee) => fee.sessionId === turnos[slot].session) ?? null;
      return {
        unchanged: of('unchanged'),
        changed: of('changed'),
        zero: of('zero'),
        unofficial: of('unofficial'),
      };
    };
    const fees = (f) =>
      f.waitId('statement-summary', undefined, 90000).tap('statement-special-draws');
    return [
      hook(
        'the four fees as the server lists them',
        async (ctx) => {
          if (!turnos.unofficial?.steps?.count) throw new Error('Seed the fees stage first.');
          facts.now = await read(ctx);
          facts.then = await read(ctx, cutoff);
          const { unchanged, changed, zero, unofficial } = facts.now;
          facts.allocations = (await ctx.get('/people/special-draw-allocation')).length;
          return {
            readbacks: { now: facts.now, then: facts.then.changed },
            asserts: {
              'R19.api-unchanged-official':
                (unchanged.currentOfficial && unchanged.currentValue === 12) || unchanged,
              'R19.api-changed-after-the-date':
                (facts.then.changed.value === 10 &&
                  facts.then.changed.currentValue === 14 &&
                  facts.then.changed.currentRevision > facts.then.changed.revision &&
                  changed.value === 14) ||
                facts.then.changed,
              'R19.api-zero-fee': zero.value === 0 || zero,
              'R19.api-not-official': unofficial.currentOfficial === false || unofficial,
            },
          };
        },
        ['GET /report/employee-statement'],
      ),
      () => {
        const { unchanged, zero, unofficial } = facts.now;
        const id = unchanged.sessionFieldEffectId;
        return fees(
          flow(c)
            .login(person(c, 'manager'))
            .link(month)
            .waitId('statement-summary', undefined, 90000)
            .decided('statement-kept')
            .decided('statement-kept-elsewhere'),
        )
          .waitId(`statement-fee-${id}`, 'R19.unchanged-fee-listed')
          .see(`Tarifa publicada ${brl(12)} · revisão ${unchanged.revision}`, 'R19.unchanged-value')
          .shot('r19-fees')
          .waitId(`statement-fee-session-${zero.sessionFieldEffectId}`, 'R19.zero-fee-listed')
          .absentId(
            `statement-fee-allocate-${zero.sessionFieldEffectId}`,
            'R19.zero-fee-not-distributed',
          )
          .see('Ainda não oficial', 'R19.not-official-said')
          .waitId(`statement-fee-session-${unofficial.sessionFieldEffectId}`)
          .absentId(
            `statement-fee-allocate-${unofficial.sessionFieldEffectId}`,
            'R19.not-official-not-distributed',
          )
          .shot('r19-zero-and-not-official')
          .tapAway(`statement-fee-session-${zero.sessionFieldEffectId}`)
          .waitId('review-context', 'R19.session-opened', 60000)
          .back()
          .tap(`statement-fee-allocate-${id}`, { up: true })
          .waitId('draws-allocation-form', 'R19.form-open-from-the-statement', 60000)
          .see(
            `Tarifa oficial ${brl(12)} da sessão de ${day(turnos.unchanged.date)} (revisão ${unchanged.currentRevision})`,
            'R19.form-names-the-fee',
          )
          .shot('r19-form')
          .choose('draws-allocation-draw', draw)
          .fill('draws-allocation-amount', '9900')
          .type('draws-allocation-reason', 'Rateio da tarifa de novembro')
          .type('draws-allocation-evidence', 'Planilha do sorteio (sintética)')
          .tap('draws-allocation-form-submit')
          .dlg('draws-dialog-confirm')
          .waitId('draws-allocation-form-command-error', 'R19.above-the-fee-refused', 60000)
          .shot('r19-refused')
          .done('fees of the month; a distribution above the fee is refused');
      },
      hook(
        'nothing recorded by the refused distribution',
        async (ctx) => {
          const { unchanged } = await read(ctx);
          const allocations = await ctx.get('/people/special-draw-allocation');
          const count = allocations.length;
          return {
            // The allocations as the server lists them (a count alone is no value it returned).
            readbacks: {
              allocated: unchanged.currentAllocatedAmount,
              allocations: allocations.map((x) => ({ id: x.id, version: x.version })),
              derived: { count },
            },
            asserts: {
              'R19.api-refusal-recorded-nothing':
                (count === facts.allocations &&
                  unchanged.currentAllocatedAmount ===
                    facts.now.unchanged.currentAllocatedAmount) ||
                unchanged,
            },
          };
        },
        ['GET /report/employee-statement', 'GET /people/special-draw-allocation'],
      ),
      () => {
        const before = facts.now.unchanged.currentAllocatedAmount;
        const id = facts.now.unchanged.sessionFieldEffectId;
        return flow(c)
          .resume()
          .fill('draws-allocation-amount', '100')
          .tap('draws-allocation-form-submit')
          .dlg('draws-dialog-confirm')
          .waitId('draws-receipt', 'R19.distribution-recorded', 60000)
          .shot('r19-recorded')
          .back()
          .waitId(`statement-fee-${id}`, 'R19.back-on-the-statement', 60000)
          .see(
            // Posted today, after November closed: only the present figure counts it.
            `Distribuído ${brl(0)} · atual ${brl(before + 1)}`,
            'R19.statement-read-again',
            60000,
          )
          .shot('r19-returned')
          .done('a distribution within the fee, and back to the statement');
      },
      () => {
        const fee = facts.then.changed;
        const id = fee.sessionFieldEffectId;
        return fees(flow(c).resume().link(`${month}&asOf=${cutoff}`))
          .waitId(`statement-fee-${id}`, 'R19.changed-fee-listed', 60000)
          .see(`Tarifa publicada ${brl(10)} · revisão ${fee.revision}`, 'R19.value-at-the-date')
          .see(`Atual: ${brl(14)} · revisão ${fee.currentRevision}`, 'R19.present-value')
          .shot('r19-changed')
          .tap(`statement-fee-allocate-${id}`)
          .waitId('draws-allocation-form', undefined, 60000)
          .see(
            `Tarifa oficial ${brl(14)} da sessão de ${day(turnos.changed.date)} (revisão ${fee.currentRevision})`,
            'R19.form-targets-the-present-fee',
          )
          .shot('r19-changed-form')
          .choose('draws-allocation-draw', draw)
          .fill('draws-allocation-amount', '100')
          .type('draws-allocation-reason', 'Rateio da tarifa corrigida')
          .type('draws-allocation-evidence', 'Planilha do sorteio (sintética)')
          .tap('draws-allocation-form-submit')
          .dlg('draws-dialog-confirm')
          .waitId('draws-receipt', 'R19.changed-fee-distributed', 60000)
          .done('a fee changed after the statement date');
      },
      hook(
        'both distributions on the present fees',
        async (ctx) => {
          const { unchanged, changed } = await read(ctx);
          const rows = (await ctx.get('/people/special-draw-allocation')).filter((a) =>
            [unchanged.sessionFieldEffectId, changed.sessionFieldEffectId].includes(
              a.sessionFieldEffectId,
            ),
          );
          const last = rows.filter((a) => a.sessionFieldEffectId === changed.sessionFieldEffectId);
          return {
            readbacks: {
              unchanged: unchanged.currentAllocatedAmount,
              changed: changed.currentAllocatedAmount,
              revisions: last.map((a) => a.sourceRevision),
            },
            asserts: {
              'R19.api-distributed-once-each': (unchanged.currentAllocatedAmount ===
                facts.now.unchanged.currentAllocatedAmount + 1 &&
                changed.currentAllocatedAmount ===
                  facts.now.changed.currentAllocatedAmount + 1) || {
                unchanged,
                changed,
              },
              'R19.api-present-revision-sent':
                (last.length > 0 &&
                  last.every((a) => a.sourceRevision === changed.currentRevision)) ||
                last,
            },
          };
        },
        ['GET /report/employee-statement', 'GET /people/special-draw-allocation'],
      ),
    ];
  },
});

export { apiClient, apiTokens, startPastHost, Flow };
