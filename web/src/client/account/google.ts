'use client';

// Continuar com Google. Nothing of Google loads before the person presses the button: capability
// and account pages request no third-party resource on their own. The ID token Google returns is
// handed to the BFF once and dropped; it is never stored, logged or put in a URL.

/** Which source of Google credentials this build offers (decided on the server; null: none). */
export type GoogleProvider =
  | { readonly kind: 'gis'; readonly clientId: string }
  /** End-to-end builds only: the browser test supplies signed fixture assertions. */
  | { readonly kind: 'fixture' }
  | null;

/** The global a Playwright test exposes in fixture builds (`page.exposeFunction`). */
export const googleFixtureHook = '__lotoGoogleFixture';

/** Google's prompt notification; FedCM drops some of these methods, so each is optional. */
interface PromptMoment {
  isNotDisplayed?: () => boolean;
  isSkippedMoment?: () => boolean;
  isDismissedMoment?: () => boolean;
  getDismissedReason?: () => string;
}

interface GoogleIdentityServices {
  readonly accounts: {
    readonly id: {
      initialize(config: {
        client_id: string;
        nonce: string;
        callback: (response: { credential?: string }) => void;
        cancel_on_tap_outside?: boolean;
        itp_support?: boolean;
        use_fedcm_for_prompt?: boolean;
      }): void;
      renderButton(
        parent: HTMLElement,
        options: { type: 'standard'; theme: string; text: string; size: string; locale: string },
      ): void;
      prompt(listener?: (notification: PromptMoment) => void): void;
      cancel(): void;
    };
  };
}

let script: Promise<GoogleIdentityServices> | null = null;

function loadScript(): Promise<GoogleIdentityServices> {
  script ??= new Promise<GoogleIdentityServices>((resolve, reject) => {
    const element = document.createElement('script');
    element.src = 'https://accounts.google.com/gsi/client';
    element.async = true;
    element.referrerPolicy = 'no-referrer';
    element.onload = () => {
      const google = (window as unknown as { google?: GoogleIdentityServices }).google;
      if (google?.accounts?.id) resolve(google);
      else reject(new Error('Google Identity Services unavailable.'));
    };
    element.onerror = () => {
      script = null;
      reject(new Error('Google Identity Services unavailable.'));
    };
    document.head.append(element);
  });
  return script;
}

/**
 * One Google credential bound to `nonce`. Resolves null when the person closes Google's dialog
 * (a silent return); rejects when Google cannot be reached. For GIS, Google's own button is drawn
 * in `container` (its branding rules) and the credential arrives when the person uses it.
 */
export async function googleCredential(
  provider: Exclude<GoogleProvider, null>,
  nonce: string,
  container: HTMLElement | null,
  signal: AbortSignal,
): Promise<string | null> {
  if (provider.kind === 'fixture') {
    const hook = (window as unknown as Record<string, unknown>)[googleFixtureHook];
    if (typeof hook !== 'function') throw new Error('Google fixture unavailable.');
    const value: unknown = await (hook as (nonce: string) => Promise<unknown>)(nonce);
    return typeof value === 'string' && value.length > 0 ? value : null;
  }
  const google = await loadScript();
  return new Promise<string | null>((resolve) => {
    const finish = (value: string | null) => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => {
      google.accounts.id.cancel();
      finish(null);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    google.accounts.id.initialize({
      client_id: provider.clientId,
      nonce,
      callback: (response) => finish(response.credential ?? null),
      cancel_on_tap_outside: true,
      itp_support: true,
      use_fedcm_for_prompt: true,
    });
    if (container !== null) {
      container.replaceChildren();
      google.accounts.id.renderButton(container, {
        type: 'standard',
        theme: 'outline',
        text: 'continue_with',
        size: 'large',
        locale: 'pt-BR',
      });
    }
    // Closing or skipping Google's dialog ends this attempt: the screen leaves its busy state and
    // Continuar com Google starts a new one. The drawn button goes too, so no credential can arrive
    // for an attempt the screen has given up.
    google.accounts.id.prompt((moment) => {
      const closed =
        moment.isNotDisplayed?.() === true ||
        moment.isSkippedMoment?.() === true ||
        (moment.isDismissedMoment?.() === true &&
          moment.getDismissedReason?.() !== 'credential_returned');
      if (!closed) return;
      container?.replaceChildren();
      finish(null);
    });
  });
}
