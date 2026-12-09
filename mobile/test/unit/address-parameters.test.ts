import { safeDestination } from '../../src/data/navigation';
import { navigationAddress } from '../../src/shell/navigation';
import { filterParams, parseListFilter } from '../../src/ledger/contracts';

// Jest runs this file in Node, but the test program has no Node types: what it reads is typed here.
declare const __dirname: string;
const { readdirSync, readFileSync, statSync } = jest.requireActual<{
  readdirSync: (dir: string) => string[];
  readFileSync: (file: string, encoding: 'utf8') => string;
  statSync: (path: string) => { isDirectory: () => boolean };
}>('fs');
const { join, relative } = jest.requireActual<{
  join: (...parts: string[]) => string;
  relative: (from: string, to: string) => string;
}>('path');

const src = join(__dirname, '../../src');
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });

/** The object literal that starts at `open` (a `{`), without its braces. */
function literal(text: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let at = open; at < text.length; at++) {
    const c = text[at]!;
    if (quote) {
      if (c === '\\') at++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(open + 1, at);
  }
  throw new Error('unbalanced literal');
}
/** The parts of a literal's body, split at its own commas (not those of what it holds). */
function parts(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let part = '';
  for (let at = 0; at < body.length; at++) {
    const c = body[at]!;
    part += c;
    if (quote) {
      if (c === '\\') part += body[++at] ?? '';
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('{(['.includes(c)) depth++;
    else if ('})]'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(part.slice(0, -1));
      part = '';
    }
  }
  out.push(part);
  return out.map((p) => p.trim()).filter(Boolean);
}
/**
 * A value literal's keys: `key: …` and shorthand `key`, and those of the literals a parenthesized
 * spread adds (`...(cond ? { key: … } : {})`). What a call or a variable spreads is read elsewhere.
 */
function keysOf(body: string): string[] {
  return parts(body).flatMap((part) => {
    if (part.startsWith('...(')) {
      const keys: string[] = [];
      for (let at = part.indexOf('{'); at !== -1;) {
        const inner = literal(part, at);
        keys.push(...keysOf(inner));
        at = part.indexOf('{', at + inner.length + 2);
      }
      return keys;
    }
    const key = /^(\w+)\??\s*(?::|$)/.exec(part);
    return key ? [key[1]!] : [];
  });
}
/** A type literal's members (`key?: string;`). */
const membersOf = (body: string) => [...body.matchAll(/(\w+)\??\s*:/g)].map(([, key]) => key!);

/** Every parameter the screens read from their address, set on it or put in an address they open. */
function parametersInSource() {
  const found = new Map<string, Set<string>>();
  const add = (key: string, file: string) => {
    if (!found.has(key)) found.set(key, new Set());
    found.get(key)!.add(relative(src, file));
  };
  for (const file of sources(src)) {
    const text = readFileSync(file, 'utf8');
    // Read: `useLocalSearchParams<{ … }>()`.
    for (const match of text.matchAll(/use(?:Local|Global)SearchParams<\{/g))
      for (const key of membersOf(literal(text, match.index! + match[0].length - 1)))
        add(key, file);
    // Set on the screen shown (`setParams`), or applied as its filters (`apply`), or built into an
    // address (`new URLSearchParams({ … })`).
    for (const match of text.matchAll(/(?:\bsetParams|\bapply|new URLSearchParams)\(\{/g))
      for (const key of keysOf(literal(text, match.index! + match[0].length - 1))) add(key, file);
    for (const [, key] of text.matchAll(/\b(?:searchParams|linkQuery|query|q)\.set\('(\w+)'/g))
      add(key!, file);
    // Written into an address: `'/…?key=…&key=…'`.
    for (const [, query] of text.matchAll(/['`]\/[^'`\n]*?\?([^'`\n]*)['`]/g))
      for (const [, key] of query!.matchAll(/(?:^|&)(\w+)=/g)) add(key!, file);
  }
  return found;
}

/** The route's own segments (`[id]`), and the branch the native route carries: not parameters. */
const segments = new Set(
  sources(join(src, 'app')).flatMap((file) =>
    [...relative(src, file).matchAll(/\[(\w+)\]/g)].map(([, name]) => name!),
  ),
);
const routeOwn = new Set([...segments, 'branchId']);

describe('what an address says besides its path', () => {
  const found = parametersInSource();
  // The transaction list's filters, every key (`filterParams`).
  const listFilter = filterParams(
    parseListFilter({}, { today: '2026-12-07', role: 'Manager', shift: false, linked: true }),
  );
  for (const key of Object.keys(listFilter)) {
    if (!found.has(key)) found.set(key, new Set());
    found.get(key)!.add('ledger/contracts.ts (filterParams)');
  }

  it('the scan finds the parameters the screens use', () => {
    expect([...found.keys()]).toEqual(
      expect.arrayContaining([
        'copyOf',
        'typeId',
        'accountId',
        'clientId',
        'operatorId',
        'importId',
        'receiptId',
        'from',
        'to',
        'asOf',
        'section',
        'tab',
        'row',
        'focus',
      ]),
    );
  });

  it('every parameter a screen reads, sets or puts in an address it opens is kept with the screen, and opens it', () => {
    const refused = [...found]
      .filter(([key]) => !routeOwn.has(key))
      .filter(([key]) => {
        const address = `/transacoes?${key}=x`;
        return (
          safeDestination(address) !== address ||
          navigationAddress('/transacoes', { [key]: 'x' }) !== address
        );
      })
      .map(([key, files]) => `${key} (${[...files].join(', ')})`);
    expect(refused).toEqual([]);
  });

  it('a type-filtered list and a correction copying a transaction are addresses of their own', () => {
    const T = '60000000-0000-4000-8000-0000000000aa';
    const list = `/transacoes?from=2026-11-01&to=2026-11-30&typeId=${T}`;
    expect(
      navigationAddress('/transacoes', { from: '2026-11-01', to: '2026-11-30', typeId: T }),
    ).toBe(list);
    expect(safeDestination(`/transacoes/nova?copyOf=${T}`)).toBe(`/transacoes/nova?copyOf=${T}`);
  });
});
