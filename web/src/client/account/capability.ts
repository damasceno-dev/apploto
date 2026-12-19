'use client';

import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';

// Capability links (catalog: Capability links, account sessions and platform authority). The e-mail
// carries `{application URL}/invitation#token=…` or `/reset-password#token=…`. The fragment never
// reaches a server. This module reads it once, replaces the address and its history entry with the
// bare route before anything is requested, and keeps the value in memory for this page only: never in
// storage, a query key, a log, another URL or a BFF response.

export type CapabilityRoute = '/invitation' | '/reset-password';

export type CapabilityRead =
  | { readonly kind: 'token'; readonly token: string }
  /** Opened without a token, or reloaded after cleanup. */
  | { readonly kind: 'missing' }
  /** A token in the wrong place or shape: repeated, oversized, malformed or in the query string. */
  | { readonly kind: 'invalid' };

/** The server issues 32 random bytes as unpadded base64url. */
const tokenShape = /^[A-Za-z0-9_-]{43}$/;
/** Anything longer than a single well-formed parameter is refused without parsing it further. */
const maxFragment = 64;

interface LocationLike {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

/**
 * The capability `location` carries for `route`. Only the exact route with exactly one fragment
 * parameter `token` qualifies; a token-like value anywhere else makes the link unusable rather
 * than being read from an unexpected place.
 */
export function readCapability(route: CapabilityRoute, location: LocationLike): CapabilityRead {
  if (location.pathname !== route) return { kind: 'invalid' };
  const hash = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  if (location.search !== '' && location.search !== '?') return { kind: 'invalid' };
  if (hash === '') return { kind: 'missing' };
  if (hash.length > maxFragment) return { kind: 'invalid' };
  const parts = hash.split('&');
  if (parts.length !== 1) return { kind: 'invalid' };
  const [name, value, ...rest] = (parts[0] ?? '').split('=');
  if (name !== 'token' || value === undefined || rest.length > 0 || !tokenShape.test(value))
    return { kind: 'invalid' };
  return { kind: 'token', token: value };
}

/** The address a capability route shows after cleanup. */
export function strippedAddress(route: CapabilityRoute): string {
  return route;
}

const noSubscription = () => () => undefined;

let documentRead: { readonly route: CapabilityRoute; readonly read: CapabilityRead } | null = null;

/**
 * Reads this page's capability once, before paint, and strips it from the address bar and the
 * current history entry (`replaceState`, so Back never returns to the token). `null` until read.
 */
export function useCapability(route: CapabilityRoute): CapabilityRead | null {
  // One read per document: a screen mounted again (every new session scope remounts it) gets the
  // same read, not the cleaned address. A new document starts with nothing held.
  const read = useSyncExternalStore(
    noSubscription,
    () => {
      if (documentRead === null || documentRead.route !== route)
        documentRead = { route, read: readCapability(route, window.location) };
      return documentRead.read;
    },
    () => null,
  );
  useLayoutEffect(() => {
    if (read === null) return;
    if (window.location.hash !== '' || window.location.search !== '') {
      window.history.replaceState(window.history.state, '', strippedAddress(route));
    }
  }, [read, route]);
  // Leaving the route in the app (a link, Back) forgets the read, so coming back to the bare route
  // finds no capability. A remount for a new session scope keeps the route and keeps the read; the
  // check waits a task so the router has committed the new address.
  useEffect(
    () => () => {
      window.setTimeout(() => {
        if (documentRead?.route === route && window.location.pathname !== route)
          documentRead = null;
      }, 0);
    },
    [route],
  );
  // A link opened in a tab already on this route only changes the fragment: the document is not
  // loaded again. Reloading lets the new page read its capability once, with no state of the old one.
  useLayoutEffect(() => {
    const reopen = () => {
      if (window.location.hash !== '') window.location.reload();
    };
    window.addEventListener('hashchange', reopen);
    return () => window.removeEventListener('hashchange', reopen);
  }, []);
  return read;
}
