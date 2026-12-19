/**
 * The identity commands of this tab that got no answer (a dropped connection, a 5xx). Their random
 * ids travel with the tab's next identity command, so the BFF can tell "this browser never received
 * that answer" from "an answer is still on its way". An id is no credential: it means something only
 * together with the browser's own device cookie. Kept per tab, so a reload does not lose it.
 */
const storageKey = 'loto-unanswered-commands';
const limit = 8;
let memory: readonly string[] = [];

export function unansweredCommands(): readonly string[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(saved) && saved.length > 0)
      return saved.filter((id): id is string => typeof id === 'string').slice(-limit);
  } catch {
    // Storage is unavailable: this page's memory still serves the next command.
  }
  return memory;
}

export function rememberUnanswered(id: string): void {
  keep([...unansweredCommands(), id].slice(-limit));
}

/** An answered success settled where this browser stands: nothing older matters. */
export function forgetUnanswered(): void {
  keep([]);
}

function keep(ids: readonly string[]): void {
  memory = ids;
  try {
    if (ids.length === 0) sessionStorage.removeItem(storageKey);
    else sessionStorage.setItem(storageKey, JSON.stringify(ids));
  } catch {
    // As above.
  }
}
