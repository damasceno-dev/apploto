type CapabilityPath = '/invitation' | '/reset-password';
type Capability = { readonly path: CapabilityPath; readonly token: string; readonly id: number };
const paths = new Set<string>(['/invitation', '/reset-password']);
const lifetime = 15 * 60 * 1000;

type ParsedLink =
  | { kind: 'capability'; path: CapabilityPath; token: string }
  | { kind: 'missing' | 'invalid'; path: CapabilityPath }
  | { kind: 'ordinary'; path: string };

export function parseSystemLink(raw: string, httpsHost?: string): ParsedLink {
  // The authority in lotero://invitation is the route, not an external hostname.
  const scheme = raw.match(/^lotero:\/\/(\/?)/);
  const https = httpsHost ? 'https://' + httpsHost + '/' : undefined;
  const trusted = !!scheme || (!!https && raw.startsWith(https));
  if (raw.length > 2048) return { kind: 'ordinary', path: '/' };
  const candidate = scheme
    ? '/' + raw.slice(scheme[0].length)
    : https && raw.startsWith(https)
      ? '/' + raw.slice(https.length)
      : raw;
  const exact = /^(\/invitation|\/reset-password)(?=$|[?#])/.exec(candidate);
  if (exact && paths.has(exact[1]!)) {
    const path = exact[1] as CapabilityPath;
    if (candidate === path) return { kind: 'missing', path };
    const fragment = candidate.slice(path.length);
    const token = /^#token=([A-Za-z0-9_-]{43})$/.exec(fragment)?.[1];
    return trusted && token ? { kind: 'capability', path, token } : { kind: 'invalid', path };
  }
  // No token-shaped parameters, external redirect targets, or malformed encoded routes reach
  // normal navigation. Expo's own development-client URL is consumed by its native launcher.
  if (
    /[#\\]|%|(?:^|[?&])(?:token|redirect|url|next|returnTo)=/i.test(candidate) ||
    !/^\/(?!\/)/.test(candidate)
  )
    return { kind: 'ordinary', path: '/' };
  return { kind: 'ordinary', path: candidate };
}

type LinkEntry =
  | { readonly kind: 'capability'; readonly value: Capability }
  | { readonly kind: 'invalid' | 'missing'; readonly path: CapabilityPath; readonly id: number };
const entryPath = (entry: LinkEntry) =>
  entry.kind === 'capability' ? entry.value.path : entry.path;
const entryId = (entry: LinkEntry) => (entry.kind === 'capability' ? entry.value.id : entry.id);
let sequence = 0;
let state: { readonly active: LinkEntry | null; readonly waiting: LinkEntry | null } = {
  active: null,
  waiting: null,
};
const listeners = new Set<() => void>();
let beforeOpen: (() => Promise<boolean>) | null = null;
function update(next: typeof state) {
  state = next;
  listeners.forEach((listener) => listener());
}

export const capabilityLinks = {
  get: () => state,
  guard(check: () => Promise<boolean>) {
    beforeOpen = check;
    return () => {
      if (beforeOpen === check) beforeOpen = null;
    };
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  clear(id?: number) {
    if (id !== undefined && (!state.active || entryId(state.active) !== id)) return;
    update({ active: null, waiting: null });
  },
  clearPath(path: string) {
    if (state.active && entryPath(state.active) === path) update({ active: null, waiting: null });
  },
  ignore() {
    update({ ...state, waiting: null });
  },
  openWaiting() {
    if (!state.waiting) return null;
    const path = entryPath(state.waiting);
    update({ active: state.waiting, waiting: null });
    return path;
  },
  receive(raw: string, httpsHost?: string, initial = false): string | Promise<string> {
    const link = parseSystemLink(raw, httpsHost);
    if (link.kind === 'ordinary')
      return !initial && link.path === '/' && raw !== '/' ? '' : link.path;
    const alreadyOpen = state.active !== null;
    const id = ++sequence;
    const entry: LinkEntry =
      link.kind === 'capability'
        ? { kind: 'capability', value: { path: link.path, token: link.token, id } }
        : { ...link, id };
    if (state.active) update({ ...state, waiting: entry });
    else update({ active: entry, waiting: null });
    setTimeout(() => {
      const { active, waiting } = state;
      if (active && entryId(active) === id)
        update({ active: { kind: 'missing', path: entryPath(active), id }, waiting });
      if (waiting && entryId(waiting) === id) update({ ...state, waiting: null });
    }, lifetime);
    if (!initial && alreadyOpen) return '';
    if (!initial && beforeOpen) {
      const decide = (allowed: boolean) => {
        if (!allowed) {
          if (state.active && entryId(state.active) === id) update({ active: null, waiting: null });
          return '';
        }
        return state.active && entryId(state.active) === id ? link.path : '';
      };
      return beforeOpen().then(decide, () => decide(false));
    }
    return link.path;
  },
};
