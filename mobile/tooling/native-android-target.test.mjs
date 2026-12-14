import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ascii,
  didCommand,
  elementOf,
  hasOverlay,
  names,
  overlayScroll,
} from './native-android-target.mjs';

const done = (command, ran, status = 'COMPLETED') => didCommand(command, { status, ran });
const box = [0, 100, 200, 180];

test('unnamed modal sheets are recognized before a bottom-edge action is touched', () => {
  const sheet = { 'resource-id': 'surface-content', box: [0, 0, 1080, 2400] };
  const scroll = { scrollable: 'true', box: [0, 600, 1080, 2360] };
  assert.equal(hasOverlay([sheet, scroll]), true);
  assert.equal(overlayScroll([sheet, scroll]), scroll);
  assert.equal(overlayScroll([sheet]), null);
  assert.equal(overlayScroll([scroll]), undefined);
});
test('a selector names an element by its whole id, or its whole text or description', () => {
  assert.ok(names({ id: 'save' }, { id: 'save' }));
  assert.ok(!names({ id: 'save' }, { id: 'save-day' }));
  assert.ok(names({ id: 'login-email|session-menu' }, { id: 'session-menu' }));
  assert.ok(names('.*Saldo final.*', { desc: 'Saldo final: R$ 0,00' }));
  assert.ok(names({ text: '.*Pendências.*' }, { text: 'Pendencias de hoje' }));
  assert.ok(!names('Saldo', { text: 'Saldo final' }));
  assert.ok(!names({}, { text: 'x' }));
});
test('a result keeps what the selector matched, never the value a field holds', () => {
  const field = { 'resource-id': 'login-email', text: 'ana@example.test', 'content-desc': '', box };
  assert.deepEqual(elementOf({ id: 'login-email' }, field), { id: 'login-email', box });
  assert.deepEqual(elementOf('.*Próxima.*', { 'content-desc': 'Próxima página', text: '', box }), {
    desc: 'Próxima página',
    box,
  });
  assert.equal(ascii('Conferência — “ok” · 1'), 'Conferencia - "ok" . 1');
});
test('a tap touched the element it names, inside it', () => {
  const tap = { tapOn: { id: 'save' } };
  assert.ok(done(tap, { tapped: { id: 'save', box, at: [100, 140] } }));
  assert.ok(!done(tap, { tapped: { id: 'save', box, at: [100, 300] } }));
  assert.ok(!done(tap, { tapped: { id: 'other', box, at: [100, 140] } }));
  assert.ok(!done(tap, { tapped: { id: 'save', at: [100, 140] } }));
  assert.ok(!done(tap, undefined));
  assert.ok(!done(tap, { missing: true }, 'WARNED'));
  assert.ok(done({ tapOn: { id: 'save', optional: true } }, { missing: true }, 'WARNED'));
  assert.ok(done({ tapOn: 'Entendi' }, { tapped: { text: 'Entendi', box, at: [1, 101] } }));
});
test('a long press was held on its element', () => {
  const press = { longPressOn: { id: 'login-email' } };
  assert.ok(done(press, { pressed: { id: 'login-email', box, at: [100, 140], ms: 800 } }));
  assert.ok(!done(press, { pressed: { id: 'login-email', box, at: [100, 140], ms: 20 } }));
  assert.ok(!done(press, {}));
});
test('a wait and an absence keep their polarity and their target', () => {
  const wait = { extendedWaitUntil: { visible: { id: 'x' }, timeout: 1 } };
  assert.ok(done(wait, { seen: { id: 'x', box } }));
  assert.ok(!done(wait, { seen: { id: 'y', box } }));
  assert.ok(!done(wait, { absent: true }));
  const gone = { extendedWaitUntil: { notVisible: { id: 'x' }, timeout: 1 } };
  assert.ok(done(gone, { absent: true }));
  assert.ok(!done(gone, { seen: { id: 'x', box } }));
  assert.ok(done({ assertNotVisible: { text: 'x' } }, { absent: true }));
  assert.ok(!done({ assertNotVisible: { text: 'x' } }, { absent: true, seen: { text: 'x' } }));
  assert.ok(done({ scrollUntilVisible: { element: { id: 'x' } } }, { seen: { id: 'x', box } }));
});
test('typed text, keys, drags, links, launches and screenshots are the ones the command names', () => {
  assert.ok(done({ inputText: 'Conferência' }, { typed: 11 }));
  assert.ok(!done({ inputText: 'Conferência' }, { typed: 10 }));
  assert.ok(done({ eraseText: 30 }, { erased: 30 }));
  assert.ok(!done({ eraseText: 30 }, { erased: 3 }));
  assert.ok(done({ pressKey: 'Enter' }, { key: 'Enter', sent: true }));
  assert.ok(!done({ pressKey: 'Enter' }, { key: 'Enter', sent: false }));
  // Back closes a keypad; with none open it is not sent, and the result says so.
  assert.ok(done({ pressKey: 'Back' }, { key: 'Back', sent: false }));
  assert.ok(!done({ back: {} }, { key: 'Back', sent: false }));
  const swipe = { swipe: { start: '50%, 80%', end: '50%, 50%', duration: 600 } };
  assert.ok(done(swipe, { y: [1920, 1200], height: 2400 }));
  assert.ok(!done(swipe, { y: [1200, 1920], height: 2400 }));
  assert.ok(done({ openLink: { link: 'lotero://a' } }, { link: 'lotero://a' }));
  assert.ok(!done({ openLink: { link: 'lotero://a' } }, { link: 'lotero://b' }));
  assert.ok(done({ launchApp: { stopApp: true } }, { launched: 'started' }));
  assert.ok(!done({ launchApp: { stopApp: true } }, { launched: 'resumed' }));
  assert.ok(done({ launchApp: { stopApp: false } }, { launched: 'already in front' }));
  assert.ok(done({ takeScreenshot: 'android-r08' }, { file: 'android-r08.png' }));
  assert.ok(!done({ takeScreenshot: 'android-r08' }, { file: 'other.png' }));
  assert.ok(done({ waitForAnimationToEnd: { timeout: 1000 } }, { waited: 1000 }));
  assert.ok(!done({ sleep: 5000 }, {}));
});
test('a block recorded the condition it evaluated, a search what it found', () => {
  const block = { runFlow: { when: { visible: { id: 'x' } }, commands: [] } };
  assert.ok(done(block, { met: true }));
  assert.ok(done(block, { met: false }, 'SKIPPED'));
  assert.ok(!done(block, { met: true }, 'SKIPPED'));
  assert.ok(!done(block, { met: false }));
  const search = { repeat: { while: { notVisible: { id: 'x' } }, times: 5, commands: [] } };
  assert.ok(done(search, { seen: { id: 'x', box } }));
  assert.ok(done(search, { missing: true }));
  assert.ok(!done(search, { seen: { id: 'y', box } }));
  assert.ok(done({ repeat: { times: 3, commands: [] } }, { times: 3 }));
  assert.ok(!done({ repeat: { times: 3, commands: [] } }, { times: 2 }));
  assert.ok(!done({ tapOn: { id: 'x' } }, { met: false }, 'SKIPPED'));
  assert.ok(!done({ unknown: {} }, {}));
});
