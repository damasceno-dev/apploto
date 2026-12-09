// Mobile M8 native proof verifier. Reads the private evidence written by native-report-run.mjs and
// the portable scenario manifest (report-proof-manifest.json), and requires, for EVERY case on EVERY
// platform: a recorded run of its whole declared plan, status passed, at least one native runner
// flow step whose own flow file, runner log (with the runner's pass line) and per-command results
// are digest-checked artifacts, with a result for every command of the flow and none failed, each
// the flow's own command (the same label, and the same action on the same target: on iOS Maestro's
// definition and the command it evaluated both have the flow command's action, assertion polarity,
// selector and values, dated inside the run; on Android the runner's digest is the flow command's);
// every request of a flow's app traffic and of the request logs a hook read is dated inside the
// run; every manifest assertion present and true and tied to
// the passing step that produced it — a runner assertion to a command of that flow labelled with
// its id that the runner reports COMPLETED, an API assertion to the exchanges its hook declares
// (each recorded during the run with the expected status, a declared order of the app's own
// requests shown, inside the run's fault window — from the latest fault armed to the hook's first
// exchange, its first request the armed fault — in the request records the exchange returned, in the
// hook's own summary and in the app traffic of the flow before the hook), the hook's summary holding
// every field its journey returns (the manifest's declaration), and every readback of the hook (but
// those filed as derived) returned by
// those exchanges, each element of a list as one whole record in the order returned; app requests
// the fault proxy saw during the flows; persisted API readbacks; and the app source, the native
// build inputs stamped into the installed build, server source, committed OpenAPI and the contract
// the running API served equal to the final ones, with one runtime bundle and one installed build
// per platform. Writes <evidence>/verification-summary.json and exits nonzero on any missing,
// skipped, failed, unbound or stale result.
//   node mobile/tooling/check-report-proof.mjs <absolute-private-evidence-dir>
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { didCommand } from './native-android-target.mjs';
import { commandSpec } from './native-command-spec.mjs';
import {
  buildInputsIdentityOf,
  canonicalOpenapiDigest,
  serverIdentityOf,
  sourceIdentityOf,
  toolingIdentityOf,
} from './report-proof-identity.mjs';

const evidence = process.argv[2];
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
if (!evidence || !path.isAbsolute(evidence) || path.resolve(evidence).startsWith(repoRoot))
  throw new Error('Use the absolute private evidence directory (outside the checkout).');
const manifest = JSON.parse(
  readFileSync(new URL('./report-proof-manifest.json', import.meta.url), 'utf8'),
);
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const finalSource = sourceIdentityOf(repoRoot);
const finalServer = serverIdentityOf(repoRoot);
const finalTooling = Object.fromEntries(
  manifest.platforms.map((platform) => [platform, toolingIdentityOf(repoRoot, platform)]),
);
const finalProxy = sha(path.join(repoRoot, 'mobile/tooling/native-fault-proxy.mjs'));
const spec = path.join(repoRoot, 'shared/api/openapi/server-api.openapi.json');
const finalOpenapi = sha(spec);
const finalContract = canonicalOpenapiDigest(readFileSync(spec, 'utf8'));
const finalBuild = buildInputsIdentityOf(repoRoot);
/** The runner's own pass line in a step log (Maestro on iOS, the UIAutomator runner on Android). */
const passLine = { ios: /^1\/1 Flow Passed\b/m, android: /^\[\d+s\] PASS$/m };
const bundles = new Map();
const builds = new Map();
/** A flow file's top-level commands (one JSON command per `- ` line after the config header). */
function flowCommands(text) {
  const split = text.indexOf('\n---\n');
  if (split < 0) return [];
  return text
    .slice(split + 5)
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => JSON.parse(line.slice(2)));
}
/** Every assertion label a flow carries, nested commands (runFlow, repeat) included. */
function flowLabels(commands, out = new Set()) {
  for (const command of commands) {
    const arg = Object.values(command)[0];
    if (arg && typeof arg === 'object' && !Array.isArray(arg)) {
      if (typeof arg.label === 'string') out.add(arg.label);
      if (Array.isArray(arg.commands)) flowLabels(arg.commands, out);
    }
  }
  return out;
}
/** Where each runner keeps its per-command results inside a step directory. */
const resultsFile = { ios: 'flow/commands.json', android: 'commands.json' };
const flowName = (command) => (typeof command === 'string' ? command : Object.keys(command)[0]);
const flowArg = (command) => (typeof command === 'string' ? undefined : command[flowName(command)]);
/** Canonical JSON (sorted keys): two descriptions of one action compare as text. */
const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(',')}}`
      : JSON.stringify(value ?? null);
const str = (value) => (value === null || value === undefined ? null : String(value));
const without = (value, keys) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
const RELATIVE = new Set(['above', 'below', 'leftOf', 'rightOf', 'containsChild', 'childOf']);
/**
 * A selector as both sides name it (iOS): Maestro's `idRegex`/`textRegex` are the flow's `id`/`text`,
 * a bare string is a text, numbers compare as text, relative selectors compare as selectors, and
 * Maestro's own `optional` on every selector is no part of the target. Any other key keeps its own
 * name, so a key only one side has never matches.
 */
function selectorOf(value, maestro = false) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return { text: String(value) };
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (maestro && key === 'optional') continue;
    const name =
      maestro && key === 'idRegex' ? 'id' : maestro && key === 'textRegex' ? 'text' : key;
    out[name] = RELATIVE.has(name) ? selectorOf(v, maestro) : typeof v === 'number' ? String(v) : v;
  }
  return out;
}
/** A visibility condition: its polarity (`visible` or `notVisible`) and that selector. */
function conditionOf(value, maestro = false) {
  if (value === null || value === undefined) return null;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (maestro && key === 'optional') continue;
    out[key] = key === 'visible' || key === 'notVisible' ? selectorOf(v, maestro) : v;
  }
  return out;
}
/**
 * What a flow command does and to what (iOS): its action, an assertion's polarity and selector, a
 * tap's selector, point and press, and the values it acts with (typed text, link, key, swipe,
 * screenshot, the timeout that bounds a wait), nested runFlow and repeat bodies included. The
 * assertion label and the optional flag are compared on their own.
 */
function flowAction(command) {
  const name = flowName(command);
  const arg = flowArg(command);
  const object = arg !== null && typeof arg === 'object' && !Array.isArray(arg);
  const o = object ? arg : {};
  const target = (keys) => selectorOf(object ? without(o, keys) : arg);
  switch (name) {
    case 'tapOn':
    case 'longPressOn':
      return {
        action: 'tap',
        longPress: name === 'longPressOn',
        selector: target(['label', 'optional', 'point']),
        point: str(o.point),
      };
    case 'assertVisible':
    case 'assertNotVisible':
      return {
        action: 'assert',
        condition: {
          [name === 'assertVisible' ? 'visible' : 'notVisible']: target(['label', 'optional']),
        },
        timeout: null,
      };
    case 'extendedWaitUntil':
      return {
        action: 'assert',
        condition: conditionOf(without(o, ['label', 'optional', 'timeout'])),
        timeout: str(o.timeout),
      };
    case 'runFlow':
      return {
        action: 'runFlow',
        condition: conditionOf(o.when),
        commands: (o.commands ?? []).map(flowAction),
      };
    case 'repeat':
      return {
        action: 'repeat',
        times: str(o.times),
        condition: conditionOf(o.while),
        commands: (o.commands ?? []).map(flowAction),
      };
    case 'scrollUntilVisible':
      return {
        action: 'scroll',
        selector: selectorOf(o.element),
        direction: o.direction ?? 'DOWN',
        centerElement: o.centerElement === true,
      };
    case 'eraseText':
      return { action: 'erase', characters: str(object ? o.charactersToErase : arg) };
    case 'inputText':
      return { action: 'input', text: str(object ? o.text : arg) };
    case 'openLink':
      return { action: 'openLink', link: str(object ? o.link : arg) };
    case 'pressKey':
      return { action: 'pressKey', key: str(arg)?.toUpperCase() ?? null };
    case 'swipe':
      return { action: 'swipe', start: str(o.start), end: str(o.end), duration: str(o.duration) };
    case 'takeScreenshot':
      return { action: 'screenshot', path: str(object ? o.path : arg) };
    case 'setClipboard':
      return { action: 'setClipboard', text: str(object ? o.text : arg) };
    case 'launchApp':
      return { action: 'launchApp', stopApp: o.stopApp !== false };
    case 'stopApp':
      return { action: 'stopApp' };
    case 'waitForAnimationToEnd':
      return { action: 'waitForAnimation', timeout: str(o.timeout) };
    case 'back':
      return { action: 'back' };
    case 'hideKeyboard':
      return { action: 'hideKeyboard' };
    case 'pasteText':
      return { action: 'paste' };
    default:
      return { action: `flow ${name}` };
  }
}
/** The same description of Maestro's record of a command it ran (iOS). */
function maestroAction(command) {
  const [name] = Object.keys(command ?? {});
  const a = (command ?? {})[name] ?? {};
  switch (name) {
    case 'tapOnElement':
      return {
        action: 'tap',
        longPress: a.longPress === true,
        selector: selectorOf(a.selector, true),
        point: str(a.relativePoint),
      };
    case 'assertConditionCommand':
      return {
        action: 'assert',
        condition: conditionOf(a.condition, true),
        timeout: str(a.timeout),
      };
    case 'runFlowCommand':
      return {
        action: 'runFlow',
        condition: conditionOf(a.condition, true),
        commands: (a.commands ?? []).map(maestroAction),
      };
    case 'repeatCommand':
      return {
        action: 'repeat',
        times: str(a.times),
        condition: conditionOf(a.condition, true),
        commands: (a.commands ?? []).map(maestroAction),
      };
    case 'scrollUntilVisible':
      return {
        action: 'scroll',
        selector: selectorOf(a.selector, true),
        direction: a.direction ?? 'DOWN',
        centerElement: a.centerElement === true,
      };
    case 'eraseTextCommand':
      return { action: 'erase', characters: str(a.charactersToErase) };
    case 'inputTextCommand':
      return { action: 'input', text: str(a.text) };
    case 'openLinkCommand':
      return { action: 'openLink', link: str(a.link) };
    case 'pressKeyCommand':
      return { action: 'pressKey', key: str(a.code)?.toUpperCase() ?? null };
    case 'swipeCommand':
      return {
        action: 'swipe',
        start: str(a.startRelative),
        end: str(a.endRelative),
        duration: str(a.duration),
      };
    case 'takeScreenshotCommand':
      return { action: 'screenshot', path: str(a.path) };
    case 'setClipboardCommand':
      return { action: 'setClipboard', text: str(a.text) };
    case 'launchAppCommand':
      return { action: 'launchApp', stopApp: a.stopApp !== false };
    case 'stopAppCommand':
      return { action: 'stopApp' };
    case 'waitForAnimationToEndCommand':
      return { action: 'waitForAnimation', timeout: str(a.timeout) };
    case 'backPressCommand':
      return { action: 'back' };
    case 'hideKeyboardCommand':
      return { action: 'hideKeyboard' };
    case 'pasteTextCommand':
      return { action: 'paste' };
    default:
      return { action: `maestro ${name}` };
  }
}
/** A flow's commands at every depth (runFlow and repeat bodies included). */
function everyCommand(commands, out = []) {
  for (const command of commands) {
    out.push(command);
    const arg = flowArg(command);
    if (arg && typeof arg === 'object' && Array.isArray(arg.commands))
      everyCommand(arg.commands, out);
  }
  return out;
}
/**
 * Whether a runner result is this flow command: the same assertion label, and the same action on
 * the same target. iOS: both Maestro's command definition and the command it evaluated (what it
 * ran) describe the flow command's own action, polarity, selector and values, under the same label
 * and optional flag. Android: the runner read this flow command (its digest) and recorded doing it
 * on the device: the element it found and touched, the values it sent, the condition it evaluated.
 */
function sameCommand(platform, command, result) {
  const arg = flowArg(command);
  const label = arg !== null && typeof arg === 'object' && !Array.isArray(arg) ? arg.label : null;
  if ((label ?? null) !== (result.label ?? null)) return false;
  if (platform === 'android')
    return result.spec === commandSpec(command) && didCommand(command, result);
  const expected = canonical(flowAction(command));
  return (
    result.action === expected &&
    result.evaluated.action === expected &&
    result.evaluated.label === result.label &&
    result.evaluated.optional === result.optional
  );
}
/** What an iOS command does, as Maestro records it: its definition or the form it evaluated. */
function described(command) {
  const [name] = Object.keys(command ?? {});
  const arg = (command ?? {})[name] ?? {};
  return {
    action: canonical(maestroAction(command)),
    label: arg.label ?? null,
    optional: arg.optional === true,
  };
}
/**
 * The runner's own per-command results (Maestro's command metadata, or the UIAutomator runner's):
 * depth, status, assertion label, whether the command is conditional (a runFlow or repeat with a
 * condition) or optional, and what identifies the command run (on iOS Maestro's command definition,
 * the command it evaluated and when; on Android the UIAutomator runner's command digest).
 */
function commandResults(platform, file) {
  const entries = JSON.parse(readFileSync(file, 'utf8'));
  if (platform === 'ios')
    return entries
      .filter(
        (e) =>
          !['defineVariablesCommand', 'applyConfigurationCommand'].includes(
            Object.keys(e.command)[0],
          ),
      )
      .map((e) => {
        const [name] = Object.keys(e.command);
        const arg = e.command[name] ?? {};
        const { timestamp } = e.metadata;
        return {
          name,
          ...described(e.command),
          evaluated: described(e.metadata.evaluatedCommand),
          at: typeof timestamp === 'number' ? new Date(timestamp).toISOString() : timestamp,
          seq: e.metadata.sequenceNumber,
          depth: e.metadata.depth,
          status: e.metadata.status,
          conditional: ['runFlowCommand', 'repeatCommand'].includes(name) && arg.condition != null,
        };
      });
  return entries.map((e) => ({
    name: e.command,
    spec: e.spec,
    ran: e.ran,
    at: e.at,
    seq: e.seq,
    depth: e.depth,
    status: e.status,
    label: e.label,
    conditional: e.conditional === true,
    optional: e.optional === true,
  }));
}
/** A flow command's own flags: conditional (runFlow `when`, repeat `while`) and optional. */
function flowFlags(command) {
  if (typeof command !== 'object' || command === null)
    return { conditional: false, optional: false };
  const [name] = Object.keys(command);
  const arg = command[name] && typeof command[name] === 'object' ? command[name] : {};
  return {
    conditional: (name === 'runFlow' && 'when' in arg) || (name === 'repeat' && 'while' in arg),
    optional: arg.optional === true,
  };
}
/** Only a condition may skip a command, and only `optional` may let one fail with a warning. */
const settled = (r) =>
  r.status === 'COMPLETED' ||
  (r.status === 'SKIPPED' && r.conditional) ||
  (r.status === 'WARNED' && r.optional);
/**
 * A runner's flat results as the tree they were run in: in sequence, each nested result under the
 * block that ran it. Null when they do not form one.
 */
function treeOf(results) {
  const roots = [];
  const open = [];
  let last = -1;
  for (const r of results) {
    if (!Number.isInteger(r.seq) || r.seq <= last) return null;
    last = r.seq;
    const node = { result: r, children: [] };
    open.length = Math.min(open.length, r.depth);
    if (open.length !== r.depth) return null;
    (r.depth === 0 ? roots : open[r.depth - 1].children).push(node);
    open.push(node);
  }
  return roots;
}
/**
 * Why a runner's results are not these commands run in order, or null: each command has its own
 * result, a block that ran has a result for every command of its body (a repeat, for every
 * iteration), and a block that was skipped has none.
 */
function mismatch(platform, commands, nodes, where = 'runner results') {
  if (nodes.length !== commands.length)
    return `${where} cover ${nodes.length} of ${commands.length} commands`;
  for (const [i, command] of commands.entries()) {
    const { result, children } = nodes[i];
    const own = flowFlags(command);
    if (
      own.conditional !== result.conditional ||
      own.optional !== result.optional ||
      !sameCommand(platform, command, result)
    )
      return `${where} do not match the flow's commands`;
    const name = flowName(command);
    const body = flowArg(command)?.commands ?? [];
    if (!['runFlow', 'repeat'].includes(name) || result.status !== 'COMPLETED') {
      if (children.length) return `${where}: ${name} has results of commands it did not run`;
      continue;
    }
    // On Android a conditional repeat is the runner's own search for its target (recorded by it).
    const searched = name === 'repeat' && platform === 'android' && own.conditional;
    const times = name === 'runFlow' ? 1 : searched ? 0 : children.length / body.length;
    const limit = Number(flowArg(command).times);
    if (
      !Number.isInteger(times) ||
      children.length !== times * body.length ||
      (name === 'repeat' &&
        !searched &&
        (own.conditional ? times < 1 || times > limit : times !== limit))
    )
      return `${where}: ${name} has ${children.length} results for a body of ${body.length} commands`;
    for (let k = 0; k < times; k++) {
      const inner = mismatch(
        platform,
        body,
        children.slice(k * body.length, (k + 1) * body.length),
        'nested results',
      );
      if (inner) return inner;
    }
  }
  return null;
}
/**
 * Whether a flow command makes the check its assertion declares in the manifest: `visible` or
 * `absent`, an `id`, a `text` or a `pattern`, and its value (`{}` stands for what is known only at
 * run time).
 */
function meets(check, command) {
  const m = /^(visible|absent) (id|text|pattern) ([\s\S]*)$/.exec(check);
  const name = flowName(command);
  const arg = flowArg(command) ?? {};
  const target =
    name === 'extendedWaitUntil'
      ? arg[m?.[1] === 'visible' ? 'visible' : 'notVisible']
      : name === (m?.[1] === 'visible' ? 'assertVisible' : 'assertNotVisible')
        ? arg
        : undefined;
  if (!m || target === undefined) return false;
  const own = typeof target === 'string' ? { text: target } : target;
  const value = m[2] === 'id' ? own.id : own.text;
  if (typeof value !== 'string') return false;
  const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A text is searched inside the element's own: the journeys quote it and wrap it in `.*`.
  const parts = m[3].split('{}').map((part) => quote(m[2] === 'text' ? quote(part) : part));
  const body = parts.join('[\\s\\S]+');
  return new RegExp(m[2] === 'text' ? `^\\.\\*${body}\\.\\*$` : `^${body}$`).test(value);
}
/**
 * Console errors that are not the app's: the router stores the launch link in its own container
 * before that container has mounted (a development-only warning; the link is kept).
 */
const KNOWN_ERRORS = [
  {
    text: /^Can't perform a React state update on a component that hasn't mounted yet\./,
    origin: /^expo-router\/build\/fork\/useLinking\.native\.js:/,
  },
];
const routePattern = (route) =>
  new RegExp(
    '^' +
      route
        .split(/\{[^}]+\}/)
        .map((part) => part.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))
        .join('[^/]+') +
      '$',
  );
const statusTest = (status) => (code) =>
  /xx$/.test(status) ? Math.floor(code / 100) === Number(status[0]) : code === Number(status);
const METHOD = '(GET|POST|PUT|PATCH|DELETE)';
const STATUS = '(?:\\d{3}|[1-5]xx)';
const EXPECTATION = new RegExp(
  `^(proxy )?${METHOD} (/[^\\s:]*)(?: (${STATUS}))?(?:: ${METHOD} (/\\S*) (${STATUS}(?: > ${STATUS})+))?$`,
);
/**
 * `[proxy ]METHOD /path/{param}[ status][: METHOD /path status > status…]`: one exchange an API
 * assertion relies on. The optional clause names a route of the app's own requests and the statuses
 * its records show in that order (the route's first record has the first one): required in the
 * request records this exchange returned and in the app traffic of the flow before the hook.
 */
function expectation(text) {
  const m = EXPECTATION.exec(text);
  if (!m) return null;
  return {
    text,
    exchange: `${m[1] ?? ''}${m[2]} ${m[3]}${m[4] ? ` ${m[4]}` : ''}`,
    target: m[1] ? 'proxy' : 'api',
    method: m[2],
    pattern: routePattern(m[3]),
    explicit: !!m[4],
    accepts: statusTest(m[4] ?? '2xx'),
    ordered: m[5]
      ? {
          text: `${m[5]} ${m[6]} ${m[7]}`,
          method: m[5],
          pattern: routePattern(m[6]),
          statuses: m[7].split(' > ').map(statusTest),
        }
      : null,
  };
}
/** Whether a recorded exchange is one an expectation names (target, method, route and status). */
const answers = (e, x) =>
  x.target === e.target &&
  x.method === e.method &&
  e.pattern.test(String(x.route).split('?')[0]) &&
  e.accepts(x.status);
/** Whether a request record falls in a fault window (both ends included). */
const inSpan = (r, span) => typeof r?.at === 'string' && r.at >= span.from && r.at <= span.to;
/**
 * Whether a request log (records of `method`, `path`, `status`, `fault` and `at`) shows a route's
 * requests of the fault window in the declared order of statuses: its first record, the armed
 * fault, has the first status and each further status follows on a later record. Records are read
 * in time order.
 */
function inOrder(log, ordered, span) {
  if (!Array.isArray(log)) return false;
  const own = log
    .filter(
      (r) =>
        r &&
        inSpan(r, span) &&
        r.method === ordered.method &&
        ordered.pattern.test(String(r.path ?? '').split('?')[0]) &&
        Number.isInteger(r.status),
    )
    .sort((a, b) =>
      String(a.at ?? '') < String(b.at ?? '')
        ? -1
        : String(a.at ?? '') > String(b.at ?? '')
          ? 1
          : 0,
    );
  if (!own.length || !ordered.statuses[0](own[0].status) || !own[0].fault) return false;
  let next = 1;
  for (const accepts of ordered.statuses.slice(1)) {
    while (next < own.length && !accepts(own[next].status)) next++;
    if (next === own.length) return false;
    next++;
  }
  return true;
}
const fact = (value) => `${typeof value}:${value}`;
/** A record's own values: its strings and numbers, its nested objects' included, never a list's. */
function ownValues(value, out = new Set()) {
  if (Array.isArray(value)) return out;
  if (value && typeof value === 'object') for (const v of Object.values(value)) ownValues(v, out);
  else if (typeof value === 'string' || typeof value === 'number') out.add(fact(value));
  return out;
}
/** The records a response body holds, in order: the body itself (an object), then every element
 *  of every list in it, nested lists included. */
function recordsOf(body) {
  const out = [];
  if (body && typeof body === 'object' && !Array.isArray(body)) out.push(ownValues(body));
  const walk = (value) => {
    if (Array.isArray(value))
      for (const element of value) {
        out.push(ownValues(element));
        walk(element);
      }
    else if (value && typeof value === 'object') for (const v of Object.values(value)) walk(v);
  };
  walk(body);
  return out;
}
/**
 * Whether a hook's summary holds a declared field: a member (`a`, `a.b`), or that member in every
 * record of a list that is not empty (`a[].b`).
 */
function holds(summary, field) {
  const [name, ...rest] = field.split('.');
  const key = name.replace(/\[\]$/, '');
  if (!summary || typeof summary !== 'object' || !Object.hasOwn(summary, key)) return false;
  if (!rest.length) return true;
  const value = summary[key];
  const inner = rest.join('.');
  return name.endsWith('[]')
    ? Array.isArray(value) && value.length > 0 && value.every((record) => holds(record, inner))
    : holds(value, inner);
}
/** Every string or number in a JSON value (booleans and null carry no fact). */
function leaves(value, out = []) {
  if (Array.isArray(value)) for (const v of value) leaves(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) leaves(v, out);
  else if (typeof value === 'string' || typeof value === 'number') out.push(value);
  return out;
}
/** Whether an exchange read the fault proxy's request log, and the records it returned. */
const isRequestLog = (x) =>
  x.target === 'proxy' && x.method === 'GET' && String(x.route).split('?')[0] === '/requests';
const requestRecords = (x) => (isRequestLog(x) && Array.isArray(x.body) ? x.body : []);
const within = (at, record) =>
  typeof at === 'string' && at >= record.startedAt && at <= record.finishedAt;

const problems = [];
const cases = [];
/** Every attempt at every case, failed ones included (a rerun replaces only a case's artifacts). */
const attempts = existsSync(path.join(evidence, 'attempts.jsonl'))
  ? readFileSync(path.join(evidence, 'attempts.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  : [];
for (const platform of manifest.platforms) {
  for (const [name, spec] of Object.entries(manifest.cases)) {
    const file = path.join(evidence, platform, name, 'result.json');
    const problem = (text) => problems.push(`${platform} ${name}: ${text}`);
    if (!existsSync(file)) {
      problem('no recorded run');
      cases.push({ case: name, platform, status: 'missing' });
      continue;
    }
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (record.case !== name || record.platform !== platform) problem('record names another case');
    if (record.status !== 'passed') problem(`status ${record.status}`);
    const tries = attempts.filter((a) => a.case === name && a.platform === platform);
    if (!tries.some((a) => a.startedAt === record.startedAt && a.status === record.status))
      problem('the run is not in the record of attempts');
    // Only a native runner flow counts as a run; a generator only writes a flow file.
    const flows = record.steps.filter((s) => s.kind === 'flow');
    if (flows.length === 0) problem('no native runner flow step');
    for (const step of record.steps) {
      if (!['flow', 'hook', 'generator'].includes(step.kind))
        problem(`step ${step.index} has an unknown kind`);
      if (
        (step.kind === 'flow' && step.exit !== 0) ||
        step.kind === 'generator' ||
        step.ok === false
      )
        problem(
          `step ${step.index} (${step.name}) failed${step.failure ? `: ${step.failure}` : ''}`,
        );
    }
    // The whole plan, declared before the first step, was recorded: no step was skipped, last
    // steps included.
    const planned = record.plannedSteps;
    const indices = record.steps.map((s) => s.index).sort((a, b) => a - b);
    if (!Number.isInteger(planned) || planned < 1) problem('no declared plan');
    else if (indices.length !== planned || indices.some((index, at) => index !== at + 1))
      problem(`skipped steps (${indices.length} of ${planned} recorded)`);
    // Each flow step's own flow file, runner log (with the pass line) and per-command results are
    // recorded artifacts: every command of the flow has a result, and none failed.
    const recorded = new Map((record.artifacts ?? []).map((a) => [a.path, a]));
    const passed = new Set();
    const flowsOf = new Map();
    const trafficOf = new Map();
    let traffic = 0;
    for (const step of flows) {
      const at = (file) => path.join(platform, name, `step-${step.index}`, file);
      const flowFile = recorded.get(at('flow.yaml'));
      const log = recorded.get(at('runner.log'));
      if (!flowFile || !log) {
        problem(`step ${step.index} has no recorded flow file and runner log`);
        continue;
      }
      const logFile = path.join(evidence, log.path);
      if (!existsSync(logFile) || !passLine[platform]?.test(readFileSync(logFile, 'utf8'))) {
        problem(`step ${step.index} runner log has no pass line`);
        continue;
      }
      let commands = [];
      try {
        commands = flowCommands(readFileSync(path.join(evidence, flowFile.path), 'utf8'));
      } catch {
        commands = [];
      }
      if (commands.length === 0) {
        problem(`step ${step.index} flow has no commands`);
        continue;
      }
      const resultsArtifact = recorded.get(at(resultsFile[platform]));
      let results = null;
      try {
        if (resultsArtifact)
          results = commandResults(platform, path.join(evidence, resultsArtifact.path));
      } catch {
        results = null;
      }
      if (!results) {
        problem(`step ${step.index} has no recorded per-command results`);
        continue;
      }
      const unsettled = results.find((r) => !settled(r));
      const tree = treeOf(results);
      const differs = tree
        ? mismatch(platform, commands, tree)
        : 'runner results are not a sequence of commands';
      // An unsettled command is reported as such before anything it recorded (or did not) is compared.
      if (unsettled)
        problem(
          `step ${step.index}: a mandatory command was not completed (${unsettled.name} ${String(unsettled.status).toLowerCase()})`,
        );
      else if (differs) problem(`step ${step.index} ${differs}`);
      else if (results.some((r) => !within(r.at, record)))
        problem(`step ${step.index} holds command results from outside the run`);
      else if (step.exit === 0) passed.add(step.index);
      // What the app complained about during the run, as the flow's console listener recorded it (an
      // app already running replays what it logged before the run).
      const errors = recorded.get(at('console.jsonl'));
      try {
        const lines = errors
          ? readFileSync(path.join(evidence, errors.path), 'utf8')
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line))
          : [];
        if (!lines.some((e) => e.event === 'attached' && within(e.at, record)))
          problem(`step ${step.index} has no record of the app's console`);
        for (const e of lines)
          if (
            e.event === 'error' &&
            within(e.at, record) &&
            !KNOWN_ERRORS.some((k) => k.text.test(e.text) && k.origin.test(e.origin ?? ''))
          )
            problem(
              `step ${step.index}: the app logged an error (${String(e.text).slice(0, 120)}) at ${e.origin}`,
            );
      } catch {
        problem(`step ${step.index} console record is unreadable`);
      }
      flowsOf.set(step.index, { labels: flowLabels(commands), results, commands });
      // What the app itself sent during the flow, as the fault proxy recorded it.
      const requests = recorded.get(at('app-requests.json'));
      if (!requests) problem(`step ${step.index} has no recorded app traffic`);
      else
        try {
          const log = JSON.parse(readFileSync(path.join(evidence, requests.path), 'utf8'));
          trafficOf.set(step.index, log);
          traffic += log.filter((r) => within(r.at, record)).length;
          if (log.some((r) => !within(r.at, record)))
            problem(`step ${step.index} app traffic holds requests from outside the run`);
          if (log.some((r) => r.client !== platform))
            problem(`step ${step.index} app traffic holds requests of another app`);
        } catch {
          problem(`step ${step.index} app traffic is unreadable`);
        }
    }
    if (flows.length && traffic === 0)
      problem('no app request reached the owned API during the flows');
    // Each hook that asserted or read back something recorded its own exchanges during the run.
    const hooks = new Set();
    const exchangesOf = new Map();
    let apiReads = 0;
    for (const step of record.steps.filter((s) => s.kind === 'hook')) {
      const asserting = record.assertions.some((a) => a.by === 'api' && a.step === step.index);
      const reading = step.readbacks && Object.keys(step.readbacks).length > 0;
      const log = recorded.get(path.join(platform, name, `step-${step.index}`, 'api.jsonl'));
      let lines = [];
      try {
        lines = log
          ? readFileSync(path.join(evidence, log.path), 'utf8')
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line))
          : [];
      } catch {
        lines = [];
      }
      exchangesOf.set(step.index, lines);
      const read = lines.flatMap(requestRecords);
      if (lines.some((x) => isRequestLog(x) && !Array.isArray(x.body)))
        problem(`step ${step.index} (${step.name}) read no request records`);
      if (read.some((r) => !within(r?.at, record)))
        problem(`step ${step.index} (${step.name}) read request records from outside the run`);
      if (read.some((r) => r?.client !== platform))
        problem(`step ${step.index} (${step.name}) read request records of another app`);
      if (!asserting && !reading) {
        // A hook that only arms a fault opens the window its later readback is judged in.
        if (step.ok === true) hooks.add(step.index);
        continue;
      }
      if (lines.length === 0) {
        problem(`step ${step.index} (${step.name}) recorded no API exchange`);
        continue;
      }
      if (step.exchanges !== lines.length)
        problem(`step ${step.index} exchange count differs from its log`);
      const malformed = lines.filter(
        (e) =>
          !['api', 'proxy'].includes(e.target) ||
          typeof e.route !== 'string' ||
          !Number.isInteger(e.status) ||
          !/^[0-9a-f]{64}$/.test(e.sha256 ?? '') ||
          !within(e.at, record),
      );
      if (malformed.length)
        problem(
          `step ${step.index} has ${malformed.length} exchange(s) outside the run or malformed`,
        );
      else if (step.ok === true) hooks.add(step.index);
      apiReads += lines.filter((e) => e.target === 'api' && e.status < 300).length;
    }
    if (apiReads === 0) problem('no successful read of the owned API by a hook');
    // Every fault the run armed was for the app under test and met a request of it before another
    // fault replaced it or it was disarmed (a check made under a fault that never happened shows
    // nothing), and no request met a fault the run had not armed.
    const commands = [...exchangesOf]
      .flatMap(([index, lines]) => lines.map((x) => ({ index, x })))
      .filter(
        ({ x }) =>
          x.target === 'proxy' &&
          x.method === 'POST' &&
          x.status < 300 &&
          ['/arm', '/disarm'].includes(x.route),
      )
      .sort((a, b) => (String(a.x.at) < String(b.x.at) ? -1 : 1));
    const seen = [
      ...[...trafficOf.values()].flat(),
      ...[...exchangesOf.values()].flat().flatMap(requestRecords),
    ].filter((r) => r?.fault);
    const armed = [];
    for (const [k, { index, x }] of commands.entries()) {
      if (x.route !== '/arm') continue;
      const { mode, method, pattern, client } = x.armed ?? {};
      const next = commands[k + 1]?.x;
      const until = next ? (next.answeredAt ?? next.at) : record.finishedAt;
      const meant = (r) =>
        r.fault === mode &&
        r.client === client &&
        r.method === method &&
        new RegExp(pattern, 'i').test(r.path) &&
        r.at >= x.at &&
        r.at <= until;
      armed.push(meant);
      const fault = `${mode} ${method} ${pattern}`;
      if (client !== platform) problem(`step ${index} armed a fault for another app (${fault})`);
      else if (!seen.some(meant))
        problem(`step ${index} armed a fault that met no request of the app (${fault})`);
    }
    const stray = seen.find((r) => !armed.some((meant) => meant(r)));
    if (stray)
      problem(
        `a request met a fault the run had not armed (${stray.fault} ${stray.method} ${stray.path})`,
      );
    /**
     * The fault window a hook's ordered expectation is judged in: from the latest fault this run
     * armed before the hook's first exchange, to that exchange (the hook itself disarms it or reads
     * the log after the app's requests).
     */
    const faultWindow = (index) => {
      const to = (exchangesOf.get(index) ?? [])[0]?.at;
      if (typeof to !== 'string') return null;
      const from = [...exchangesOf.values()]
        .flat()
        .filter(
          (x) =>
            x.target === 'proxy' &&
            x.method === 'POST' &&
            String(x.route).split('?')[0] === '/arm' &&
            x.status < 300 &&
            within(x.at, record) &&
            x.at <= to,
        )
        .map((x) => x.at)
        .sort()
        .at(-1);
      return from === undefined ? null : { from, to };
    };
    // A device assertion (a setting the run changed and restored) comes from a passing hook that
    // recorded the device facts it compared.
    const deviceHooks = new Set(
      record.steps
        .filter((s) => s.kind === 'hook' && s.ok === true && Object.keys(s.device ?? {}).length)
        .map((s) => s.index),
    );
    const ids = new Map(record.assertions.map((a) => [a.id, a]));
    for (const a of record.assertions) {
      if (a.ok !== true) problem(`assertion ${a.id} is false`);
      // An assertion is evidence only through the passing step that produced it.
      const tied =
        a.by === 'runner'
          ? passed.has(a.step)
          : a.by === 'api'
            ? hooks.has(a.step)
            : a.by === 'device' && deviceHooks.has(a.step);
      if (!tied)
        problem(
          `assertion ${a.id} is not tied to a passing ${a.by === 'runner' ? 'flow' : 'hook'}`,
        );
      else if (a.by === 'api') {
        // ... and through the exchanges it relies on (the manifest's declaration): each recorded in
        // its hook with the expected status, and a readback value of the hook (never a derived one)
        // returned by it; a declared order of the app's own requests is in the request records that
        // exchange returned and in the app traffic of the flow before the hook.
        const declared = (spec.api?.[a.id] ?? []).map(expectation);
        const step = record.steps.find((s) => s.index === a.step);
        const facts = leaves(without(step?.readbacks ?? {}, ['derived']));
        // Its hook's summary holds what its journey returns: other values the same exchanges
        // returned do not stand in for them.
        const lacking = (spec.fields?.[a.id] ?? []).filter((f) => !holds(step?.readbacks, f));
        if (lacking.length || !spec.fields?.[a.id]?.length)
          problem(
            `assertion ${a.id}: its summary lacks ${lacking.join(', ') || 'its declaration in the manifest'}`,
          );
        if (!declared.length || declared.some((e) => !e))
          problem(`assertion ${a.id} has no declared exchange in the manifest`);
        else
          for (const e of declared) {
            const matched = (exchangesOf.get(a.step) ?? []).filter((x) => answers(e, x));
            if (!matched.length) {
              problem(`assertion ${a.id} has no ${e.exchange} exchange in its hook`);
              continue;
            }
            const returned = new Set(
              matched.flatMap((x) => [
                ...leaves(x.body).map(fact),
                ...(e.explicit ? [fact(x.status)] : []),
              ]),
            );
            if (!facts.some((v) => returned.has(fact(v))))
              problem(`assertion ${a.id}: its readbacks hold no value returned by ${e.exchange}`);
            if (!e.ordered) continue;
            const span = faultWindow(a.step);
            if (!span) {
              problem(`assertion ${a.id}: no fault was armed before its hook (${e.ordered.text})`);
              continue;
            }
            if (!matched.some((x) => inOrder(x.body, e.ordered, span)))
              problem(
                `assertion ${a.id}: ${e.exchange} did not return ${e.ordered.text} in that order within the run's fault window`,
              );
            const summary = without(step?.readbacks ?? {}, ['derived']);
            if (!Object.values(summary).some((list) => inOrder(list, e.ordered, span)))
              problem(
                `assertion ${a.id}: its summary does not show ${e.ordered.text} in that order within the run's fault window`,
              );
            const before = flows
              .filter((s) => s.index < a.step)
              .sort((x, y) => x.index - y.index)
              .at(-1);
            if (!before || !inOrder(trafficOf.get(before.index), e.ordered, span))
              problem(
                `assertion ${a.id}: the app traffic of the flow before its hook does not show ${e.ordered.text} in that order within the run's fault window`,
              );
          }
      } else if (a.by === 'runner') {
        // ... and through its own command: labelled with the id in that flow, and completed.
        const flow = flowsOf.get(a.step);
        if (!flow?.labels.has(a.id))
          problem(`assertion ${a.id} has no labelled command in its flow`);
        else if (!flow.results.some((r) => r.label === a.id && r.status === 'COMPLETED'))
          problem(`assertion ${a.id}: its command did not complete`);
        else if (
          spec.checks?.[a.id] &&
          !everyCommand(flow.commands)
            .filter((c) => flowArg(c)?.label === a.id)
            .every((c) => spec.checks[a.id].some((check) => meets(check, c)))
        )
          problem(
            `assertion ${a.id}: its command does not check what it declares (${spec.checks[a.id].join(' or ')})`,
          );
      }
    }
    for (const id of spec.assertions) if (!ids.has(id)) problem(`required assertion ${id} missing`);
    // Every readback an asserting hook records, but those it files under `derived`, was returned by
    // its declared exchanges (or is the status a declared refusal recorded). A list holds records:
    // each element is one record those exchanges returned (every value of the element in that one
    // record), a different record for each element, in the order they were returned. An object is
    // a group of separate facts, each backed on its own.
    for (const step of record.steps.filter((x) => x.kind === 'hook' && hooks.has(x.index))) {
      const declared = [
        ...new Set(
          record.assertions
            .filter((a) => a.by === 'api' && a.step === step.index)
            .flatMap((a) => spec.api?.[a.id] ?? []),
        ),
      ]
        .map(expectation)
        .filter(Boolean);
      if (!declared.length) continue;
      const returned = new Set();
      const sequence = [];
      for (const x of exchangesOf.get(step.index) ?? []) {
        const by = declared.filter((e) => answers(e, x));
        if (!by.length) continue;
        // The request log an ordered expectation names backs a readback only with the window's own.
        const span = by.some((e) => e.ordered) ? faultWindow(step.index) : null;
        const body = span && Array.isArray(x.body) ? x.body.filter((r) => inSpan(r, span)) : x.body;
        for (const v of leaves(body)) returned.add(fact(v));
        sequence.push(...recordsOf(body));
        if (by.some((e) => e.explicit)) {
          returned.add(fact(x.status));
          sequence.push(new Set([fact(x.status)]));
        }
      }
      const backed = (value, where) => {
        if (Array.isArray(value)) {
          let next = 0;
          for (const [i, element] of value.entries()) {
            const wanted = leaves(element).map(fact);
            if (!wanted.length) continue;
            const at = sequence.findIndex((r, j) => j >= next && wanted.every((w) => r.has(w)));
            if (at < 0) {
              problem(
                `step ${step.index} (${step.name}): readback ${where}[${i}] (${JSON.stringify(element)}) is not one record its declared exchanges returned, in their order`,
              );
              return;
            }
            next = at + 1;
          }
        } else if (value && typeof value === 'object')
          for (const [key, v] of Object.entries(value)) backed(v, `${where}.${key}`);
        else if (
          (typeof value === 'string' || typeof value === 'number') &&
          !returned.has(fact(value))
        )
          problem(
            `step ${step.index} (${step.name}): readback ${where} (${JSON.stringify(value)}) was not returned by its declared exchanges`,
          );
      };
      for (const [key, value] of Object.entries(step.readbacks ?? {}))
        if (key !== 'derived') backed(value, key);
    }
    if (!record.assertions.some((a) => a.by === 'api')) problem('no persisted API readback');
    if (!record.assertions.some((a) => a.by === 'runner')) problem('no native runner assertion');
    if (
      !record.readbacks ||
      typeof record.readbacks !== 'object' ||
      Object.keys(record.readbacks).length === 0
    )
      problem('no persisted API readbacks recorded');
    // Identity: the run used the final source and a real development bundle from the owned Metro.
    for (const key of ['identityBefore', 'identityAfter']) {
      const identity = record[key];
      if (!identity) problem(`${key} missing`);
      else {
        if (identity.source !== finalSource) problem(`${key} source is stale`);
        if (identity.tooling !== finalTooling[platform])
          problem(`${key} comes from another version of the tooling`);
        if (identity.server?.source !== finalServer) problem(`${key} server source is stale`);
        if (identity.runtime?.server !== finalServer)
          problem(`${key} running API was built from other server sources`);
        if (identity.openapi !== finalOpenapi) problem(`${key} OpenAPI document is stale`);
        if (identity.runtime?.openapi !== finalContract)
          problem(`${key} running API served another contract`);
        if (identity.runtime?.proxy !== finalProxy)
          problem(`${key} running fault proxy is another version`);
        if (!identity.runtime?.bundle) problem(`${key} has no runtime bundle digest`);
        if (identity.runtime?.device == null) problem(`${key} has no device`);
        if (!identity.runtime?.build?.binary) problem(`${key} has no installed build digest`);
        if (identity.runtime?.build?.inputs !== finalBuild)
          problem(`${key} installed build came from other native inputs`);
      }
    }
    const buildBefore = record.identityBefore?.runtime?.build?.binary;
    if (buildBefore && buildBefore !== record.identityAfter?.runtime?.build?.binary)
      problem('installed build changed during the run');
    if (buildBefore) {
      const seen = builds.get(platform) ?? new Map();
      seen.set(buildBefore, [...(seen.get(buildBefore) ?? []), name]);
      builds.set(platform, seen);
    }
    if (
      record.identityBefore?.runtime?.bundle &&
      record.identityAfter?.runtime?.bundle &&
      record.identityBefore.runtime.bundle !== record.identityAfter.runtime.bundle
    )
      problem('runtime bundle changed during the run');
    if (record.identityBefore?.runtime?.bundle) {
      const seen = bundles.get(platform) ?? new Map();
      seen.set(record.identityBefore.runtime.bundle, [
        ...(seen.get(record.identityBefore.runtime.bundle) ?? []),
        name,
      ]);
      bundles.set(platform, seen);
    }
    // Artifacts: every recorded digest still matches the file on disk.
    let artifactsOk = 0;
    for (const artifact of record.artifacts ?? []) {
      const full = path.join(evidence, artifact.path);
      if (!existsSync(full)) problem(`artifact ${artifact.path} missing`);
      else if (sha(full) !== artifact.sha256) problem(`artifact ${artifact.path} digest changed`);
      else artifactsOk++;
    }
    if (artifactsOk === 0) problem('no runner artifacts');
    cases.push({
      case: name,
      platform,
      status: record.status,
      attempts: tries.map((a) => ({ startedAt: a.startedAt, status: a.status, failed: a.failed })),
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      runner: flows.map((s) => ({
        index: s.index,
        name: s.name,
        exit: s.exit,
        seconds: s.seconds,
      })),
      assertions: record.assertions.map((a) => ({ id: a.id, ok: a.ok, by: a.by })),
      readbacks: record.readbacks,
      artifacts: record.artifacts,
      identityBefore: record.identityBefore,
      identityAfter: record.identityAfter,
    });
  }
}
// One source, one bundle, one build: every run of a platform used the same development bundle
// and the same installed development build.
for (const [what, map] of [
  ['runtime bundle', bundles],
  ['installed build', builds],
])
  for (const [platform, seen] of map)
    if (seen.size > 1)
      for (const names of [...seen.values()].sort((a, b) => b.length - a.length).slice(1))
        for (const name of names)
          problems.push(`${platform} ${name}: ${what} differs from the platform's other runs`);
const summary = {
  checkedAt: new Date().toISOString(),
  finalSource,
  finalServer,
  finalTooling,
  finalOpenapi,
  finalContract,
  finalBuild,
  manifest: { platforms: manifest.platforms, cases: Object.keys(manifest.cases) },
  passed: problems.length === 0,
  problems,
  cases,
};
await writeFile(
  path.join(evidence, 'verification-summary.json'),
  JSON.stringify(summary, null, 2),
  {
    mode: 0o600,
  },
);
const total = manifest.platforms.length * Object.keys(manifest.cases).length;
const good = cases.filter(
  (c) => c.status === 'passed' && !problems.some((p) => p.startsWith(`${c.platform} ${c.case}:`)),
).length;
console.log(`${good}/${total} case runs verified.`);
const retried = cases.filter((c) => c.attempts?.some((a) => a.status !== 'passed'));
if (retried.length)
  console.log(
    `${retried.length} needed another attempt: ${retried.map((c) => `${c.platform} ${c.case} (${c.attempts.length})`).join(', ')}.`,
  );
for (const p of problems) console.log(`✘ ${p}`);
process.exitCode = problems.length ? 1 : 0;
