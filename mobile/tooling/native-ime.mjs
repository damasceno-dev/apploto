/** Android InputMethodService keeps mIsInputViewShown true after its window is hidden. */
export function imeWindowVisible(diagnostics) {
  const state = /\bmWindowVisible=(true|false)\b/.exec(diagnostics);
  if (!state) throw new Error('Unsupported native IME diagnostics: window visibility is missing.');
  return state[1] === 'true';
}

/**
 * The keypad is up over a focused text field: only then can Back close it rather than reach the app
 * (a re-render that drops the focus can leave the window visible for a moment with no served field).
 */
export function keypadOverEditor(diagnostics) {
  if (!imeWindowVisible(diagnostics)) return false;
  const served = /^ {2}mServedView=([^\s}]+)/m.exec(diagnostics);
  return !!served && served[1] !== 'null';
}

/**
 * The input-method diagnostics, read again while they lack the window visibility: right after the
 * keypad hides, or while the keyboard process restarts (seen after a text-size or night-mode change),
 * Android briefly reports the service without that field. Gives up, with the same refusal, after
 * `tries` reads.
 */
export function readImeDiagnostics(read, pause, tries = 10) {
  for (let attempt = 1; ; attempt++) {
    const diagnostics = read();
    if (/\bmWindowVisible=(?:true|false)\b/.test(diagnostics) || attempt >= tries)
      return diagnostics;
    pause();
  }
}
