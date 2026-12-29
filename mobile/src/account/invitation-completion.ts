// What this app session knows about an invitation it is completing (v70): the invited branch, by id
// and name (names are not unique, so the id settles a lost accept, registration or Google answer),
// and whether a sign-in is awaited before access is checked. It is keyed by the invitation code and
// lives only while that code is the invitation link the app holds (active or waiting): the screen
// reads its code from that link, so a completion without it can never be used. A registration or
// Google sign-in keeps the link (only the server's code is consumed), and the screen opened again in
// the new session finds both. It ends when the link goes (the person leaves by the screen's button,
// by the native back gesture or button, the invitation is accepted or declined, another link
// replaces it), when the account it belongs to is no longer the one signed in, or 15 minutes after
// it was kept (the lifetime the app gives a link). In memory only.
import { capabilityLinks } from './capability';

export interface InvitationCompletion {
  readonly branchId: string;
  readonly branchName: string;
  readonly settleAfterSignIn: boolean;
  /**
   * The registration's answer arrived (the account was created and signed in): once access to the
   * invited branch is confirmed by id, that branch opens without asking. Never set after a lost
   * answer, where the person is shown the access and opens it.
   */
  readonly openWhenConfirmed?: boolean;
}

/** How long a kept completion lives: the same as an unopened capability link (capability.ts). */
export const COMPLETION_LIFETIME_MS = 15 * 60 * 1000;

const completing = new Map<
  string,
  {
    readonly value: InvitationCompletion;
    /** The account it belongs to; null while kept signed out and not yet read by an account. */
    readonly forUser: string | null;
    readonly timer: ReturnType<typeof setTimeout>;
  }
>();

function forget(code: string) {
  const entry = completing.get(code);
  if (!entry) return;
  clearTimeout(entry.timer);
  completing.delete(code);
}

/** The invitation codes the app holds as links now (active or waiting). */
function heldCodes() {
  const { active, waiting } = capabilityLinks.get();
  const codes = new Set<string>();
  for (const entry of [active, waiting])
    if (entry?.kind === 'capability' && entry.value.path === '/invitation')
      codes.add(entry.value.token);
  return codes;
}

/** A link that goes (cleared, replaced, expired) takes its completion with it. */
capabilityLinks.subscribe(() => {
  const held = heldCodes();
  for (const code of [...completing.keys()]) if (!held.has(code)) forget(code);
});

export const invitationCompletion = {
  /** The completion for this code while `user` (signed in now, or null) may still use it. */
  get(code: string | undefined, user: string | null) {
    const entry = code ? completing.get(code) : undefined;
    if (!entry || !code) return undefined;
    // Kept while signed out, it belongs to the first account that reads it (the one the
    // registration or Google sign-in signed in); from then on it is that account's only.
    if (entry.forUser === null && user !== null) completing.set(code, { ...entry, forUser: user });
    else if (entry.forUser !== user) {
      forget(code);
      return undefined;
    }
    return entry.value;
  },
  /** Kept only while `code` is a link the app holds (otherwise nothing could read it). */
  set(code: string, value: InvitationCompletion, user: string | null) {
    forget(code);
    for (const other of [...completing.keys()]) forget(other);
    if (!heldCodes().has(code)) return;
    completing.set(code, {
      value,
      forUser: user,
      timer: setTimeout(() => forget(code), COMPLETION_LIFETIME_MS),
    });
  },
  delete: forget,
  /** Test-only: how many completions are held. */
  size: () => completing.size,
};
