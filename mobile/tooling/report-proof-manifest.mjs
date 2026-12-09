// Writes the portable Mobile M8 scenario manifest (report-proof-manifest.json) from the journey
// source: every literal assertion id, grouped under the case whose journey records it, and for each
// API assertion the exchanges its hook declares it relies on (`expects`, the hook's last argument).
// Each runner assertion's `checks` entry says what its command must check: `visible` or `absent`, an
// `id`, a `text` or a `pattern`, and that value with `{}` for what is only known at run time. Each API
// assertion's `fields` entry names what the summary its hook returns holds.
// G01 is composed into R05 and G04 into R10. Run after changing native-report-journeys.mjs.
//   node mobile/tooling/report-proof-manifest.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import ts from 'typescript';

const source = readFileSync(new URL('./native-report-journeys.mjs', import.meta.url), 'utf8');
const cases = {};
const journey = /\n {2}async ([RG]\d\d)\(c\) \{([\s\S]*?)\n {2}\},?\n/g;
/** Every hook/cleanup call in a journey: its source text, from the call to its closing paren. */
function hooks(text) {
  const calls = [];
  for (const start of text.matchAll(/\b(hook|cleanup)\(/g)) {
    let depth = 0;
    let at = start.index + start[0].length - 1;
    for (; at < text.length; at++) {
      if (text[at] === '(') depth++;
      else if (text[at] === ')' && --depth === 0) break;
    }
    calls.push(text.slice(start.index, at + 1));
  }
  return calls;
}
const idsIn = (text) => [
  ...new Set([...text.matchAll(/'([RG]\d\d\.[a-z0-9-]+)'/g)].map((m) => m[1])),
];
for (const match of source.matchAll(journey)) {
  const api = {};
  for (const call of hooks(match[2])) {
    const ids = idsIn(call);
    if (!ids.length || /deviceAsserts/.test(call)) continue;
    const declared = /,\s*\[([^\]]*)\]\s*,?\s*\)$/.exec(call);
    const expects = declared ? [...declared[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
    if (!expects.length)
      throw new Error(`${match[1]}: a hook asserting ${ids.join(', ')} declares no exchanges`);
    for (const id of ids) api[id] = expects;
  }
  cases[match[1]] = { assertions: idsIn(match[2]), api };
}
/** What each builder method that takes an assertion id checks, and how it names its target. */
const CHECKS = {
  waitId: 'visible id',
  see: 'visible text',
  seeRegex: 'visible pattern',
  absent: 'absent text',
  absentId: 'absent id',
  goneId: 'absent id',
};
/** A target as written in the journey: its literal text, with `{}` for every computed part. */
function targetOf(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node))
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('{}');
  return '{}';
}
const assertionId = /^[RG]\d\d\.[a-z0-9-]+$/;
const checks = new Map();
const visit = (node) => {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const kind = CHECKS[node.expression.name.text];
    const [target, id] = node.arguments;
    if (kind && target && id && ts.isStringLiteralLike(id) && assertionId.test(id.text)) {
      const check = `${kind} ${targetOf(target)}`;
      const known = checks.get(id.text) ?? [];
      if (!known.includes(check)) checks.set(id.text, [...known, check]);
    }
  }
  ts.forEachChild(node, visit);
};
/**
 * What a hook's summary holds, as its source returns it: each readback (`a`), the members of an
 * object it builds (`a.b`) and of the records of a list it builds (`a[].b`). What it files as
 * `derived` is not part of the summary.
 */
function fieldsOf(node, name = '', out = []) {
  if (ts.isObjectLiteralExpression(node)) {
    for (const p of node.properties) {
      if (!p.name || (!name && p.name.text === 'derived')) continue;
      const value = ts.isPropertyAssignment(p) ? p.initializer : null;
      const own = `${name}${p.name.text}`;
      const inner = value && value.kind === ts.SyntaxKind.ObjectLiteralExpression;
      const list =
        value && ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)
          ? value.expression.name.text === 'map' && bodyOf(value.arguments[0])
          : null;
      if (inner) fieldsOf(value, `${own}.`, out);
      else if (list && ts.isObjectLiteralExpression(list)) fieldsOf(list, `${own}[].`, out);
      else out.push(own);
    }
  }
  return out;
}
/** The expression a one-expression arrow function returns, parentheses aside. */
function bodyOf(node) {
  let body = node && ts.isArrowFunction(node) ? node.body : null;
  while (body && ts.isParenthesizedExpression(body)) body = body.expression;
  return body;
}
const fields = new Map();
const summaries = (node) => {
  if (
    ts.isReturnStatement(node) &&
    node.expression &&
    ts.isObjectLiteralExpression(node.expression)
  ) {
    const named = (key) =>
      node.expression.properties.find((p) => p.name?.text === key)?.initializer;
    const readbacks = named('readbacks');
    const asserts = named('asserts');
    if (readbacks && asserts && ts.isObjectLiteralExpression(asserts))
      for (const { name } of asserts.properties)
        if (name && assertionId.test(name.text)) fields.set(name.text, fieldsOf(readbacks));
  }
  ts.forEachChild(node, summaries);
};
const tree = ts.createSourceFile(
  'journeys.mjs',
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
visit(tree);
summaries(tree);
for (const entry of Object.values(cases))
  entry.fields = Object.fromEntries(
    Object.keys(entry.api)
      .filter((id) => fields.get(id)?.length)
      .map((id) => [id, fields.get(id)]),
  );
for (const entry of Object.values(cases))
  entry.checks = Object.fromEntries(
    entry.assertions.filter((id) => checks.has(id)).map((id) => [id, checks.get(id)]),
  );
const order = Object.keys(cases).sort((a, b) =>
  a[0] === b[0] ? a.localeCompare(b) : a[0] === 'R' ? -1 : 1,
);
const manifest = {
  description:
    'Mobile M8 native proof: every case on every platform; G01 is composed into R05 and G04 into R10.',
  platforms: ['ios', 'android'],
  composed: { G01: 'R05', G04: 'R10' },
  cases: Object.fromEntries(order.map((name) => [name, cases[name]])),
};
// Written as the repository's formatter writes it, so a regenerated manifest passes format:check.
const target = fileURLToPath(new URL('./report-proof-manifest.json', import.meta.url));
const options = await prettier.resolveConfig(target);
writeFileSync(
  target,
  await prettier.format(JSON.stringify(manifest), { ...options, filepath: target }),
);
const count = (of) => order.reduce((n, name) => n + of(cases[name]), 0);
console.log(
  `${order.length} cases, ${count((c) => c.assertions.length)} assertions (${count((c) => Object.keys(c.checks).length)} with their check, ${count((c) => Object.keys(c.api).length)} with their exchanges, ${count((c) => Object.keys(c.fields).length)} with their summary).`,
);
