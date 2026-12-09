import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { commandSpec } from './native-command-spec.mjs';
import {
  buildInputsIdentityOf,
  canonicalOpenapiDigest,
  serverIdentityOf,
  sourceIdentityOf,
  toolingIdentityOf,
} from './report-proof-identity.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const manifest = JSON.parse(
  readFileSync(new URL('./report-proof-manifest.json', import.meta.url), 'utf8'),
);
const source = sourceIdentityOf(root);
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const spec = path.join(root, 'shared/api/openapi/server-api.openapi.json');
const identity = {
  source,
  server: { source: serverIdentityOf(root) },
  openapi: sha(spec),
  runtime: {
    server: serverIdentityOf(root),
    proxy: sha(fileURLToPath(new URL('./native-fault-proxy.mjs', import.meta.url))),
    bundle: 'b'.repeat(64),
    device: 'device',
    openapi: canonicalOpenapiDigest(readFileSync(spec, 'utf8')),
    build: { inputs: buildInputsIdentityOf(root), binary: 'd'.repeat(64) },
  },
};
const passLine = { ios: '1/1 Flow Passed in 1s\n', android: '[1s] PASS\n' };
const startedAt = '2026-11-26T10:00:00.000Z';
const inside = '2026-11-26T10:00:30.000Z';
/** When the ordered case arms its fault, before the flow's requests; and an earlier run. */
const armedAt = '2026-11-26T10:00:20.000Z';
const earlierRun = '2026-11-26T09:30:00.000Z';
const finishedAt = '2026-11-26T10:01:00.000Z';
const resultsPath = { ios: 'step-1/flow/commands.json', android: 'step-1/commands.json' };

const declaredCheck = Object.assign({}, ...Object.values(manifest.cases).map((c) => c.checks));
const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The labelled command that makes the check an assertion declares (any wait when it declares none). */
function checkCommand(id) {
  const m = /^(visible|absent) (id|text|pattern) ([\s\S]*)$/.exec(declaredCheck[id]?.[0] ?? '');
  const value = m?.[3].replaceAll('{}', 'v');
  const selector = !m
    ? { id: 'x' }
    : m[2] === 'id'
      ? { id: value }
      : m[2] === 'text'
        ? `.*${quote(value)}.*`
        : value;
  return m?.[1] === 'absent'
    ? {
        assertNotVisible: {
          ...(typeof selector === 'string' ? { text: selector } : selector),
          label: id,
        },
      }
    : { extendedWaitUntil: { visible: selector, timeout: 1000, label: id } };
}
/**
 * The flow's own commands: sign in, press the start control, a block whose condition held, one whose
 * condition did not, a counted repeat, then one labelled check per assertion.
 */
const commandsFor = (ids) => [
  { launchApp: { stopApp: true } },
  { tapOn: { id: 'start' } },
  { runFlow: { when: { visible: { id: 'notice' } }, commands: [{ tapOn: { id: 'notice-ok' } }] } },
  { runFlow: { when: { visible: { id: 'never' } }, commands: [{ tapOn: { id: 'never-ok' } }] } },
  {
    repeat: {
      times: 2,
      commands: [{ swipe: { start: '50%, 80%', end: '50%, 50%', duration: 600 } }],
    },
  },
  ...ids.map(checkCommand),
];
/** The block whose condition does not hold: it has a result and nothing under it. */
const skipped = (c) => c.runFlow?.when?.visible?.id === 'never';
const flowFor = (ids) =>
  '{"appId":"com.example.lotero.development"}\n---\n' +
  commandsFor(ids)
    .map((command) => '- ' + JSON.stringify(command))
    .join('\n') +
  '\n';
/** A selector as Maestro records it. */
const maestroSelector = (selector) =>
  typeof selector === 'string'
    ? { textRegex: selector, optional: false }
    : {
        ...(selector.id ? { idRegex: selector.id } : { textRegex: selector.text }),
        optional: false,
      };
/** Maestro's record of one flow command (iOS). */
const maestroOf = (command) => {
  const [name] = Object.keys(command);
  const arg = command[name];
  const label = arg?.label ? { label: arg.label } : {};
  switch (name) {
    case 'launchApp':
      return { launchAppCommand: { appId: 'x' } };
    case 'tapOn':
      return {
        tapOnElement: {
          selector: maestroSelector(arg),
          ...label,
          longPress: false,
          optional: false,
        },
      };
    case 'runFlow':
      return {
        runFlowCommand: {
          condition: { visible: maestroSelector(arg.when.visible) },
          commands: arg.commands.map(maestroOf),
          optional: false,
        },
      };
    case 'repeat':
      return {
        repeatCommand: {
          times: String(arg.times),
          commands: arg.commands.map(maestroOf),
          optional: false,
        },
      };
    case 'swipe':
      return {
        swipeCommand: {
          startRelative: arg.start,
          endRelative: arg.end,
          duration: arg.duration,
          optional: false,
        },
      };
    case 'assertNotVisible':
      return {
        assertConditionCommand: {
          condition: { notVisible: maestroSelector(arg) },
          ...label,
          optional: false,
        },
      };
    default: {
      const polarity = arg.visible ? 'visible' : 'notVisible';
      return {
        assertConditionCommand: {
          condition: { [polarity]: maestroSelector(arg[polarity]) },
          timeout: String(arg.timeout),
          ...label,
          optional: false,
        },
      };
    }
  }
};
/** An element a selector names, as the Android runner keeps it. */
function elementFor(selector) {
  const own = typeof selector === 'string' ? { text: selector } : selector;
  if (own.id) return { id: own.id };
  // A text the expression matches: the first alternative of a group, one character of a class.
  const text = own.text
    .replace(/^\.\*/, '')
    .replace(/\.\*$/, '')
    .replace(/(?<!\\)\(([^|()]*)[^()]*(?<!\\)\)/g, '$1')
    .replace(/(?<!\\)\[(.)[^\]]*\]\+?/g, '$1')
    .replace(/\\(.)/g, '$1');
  return { text };
}
/** What the Android runner records having done for one flow command. */
const ranOf = (command) => {
  const [name] = Object.keys(command);
  const arg = command[name];
  const touched = (selector) => ({ ...elementFor(selector), box: [0, 0, 10, 10], at: [5, 5] });
  switch (name) {
    case 'launchApp':
      return { launched: 'started' };
    case 'tapOn':
      return { tapped: touched(arg) };
    case 'longPressOn':
      return { pressed: { ...touched(arg), ms: 800 } };
    case 'runFlow':
      return { met: !skipped(command) };
    case 'repeat':
      return { times: arg.times };
    case 'swipe':
      return { y: [1920, 1200], height: 2400 };
    case 'assertNotVisible':
      return { absent: true };
    default:
      return arg.visible ? { seen: elementFor(arg.visible) } : { absent: true };
  }
};
/** The commands in the order they run, blocks before their bodies, with their depth. */
function inSequence(commands, depth = 0, out = []) {
  for (const command of commands) {
    out.push({ command, depth });
    const body = command.runFlow?.commands ?? command.repeat?.commands;
    if (body && !skipped(command))
      for (let k = 0; k < (command.repeat?.times ?? 1); k++) inSequence(body, depth + 1, out);
  }
  return out;
}
/** The runner's own per-command results for that flow (Maestro metadata on iOS). */
function resultsFor(
  platform,
  ids,
  status = () => 'COMPLETED',
  change = (c) => c,
  evaluate = change,
) {
  const commands = inSequence(commandsFor(ids).map(change));
  const evaluated = inSequence(commandsFor(ids).map((c) => evaluate(c) ?? c));
  const missing = commandsFor(ids).some((c) => evaluate(c) === null);
  const label = (c) => Object.values(c)[0]?.label;
  const statusOf = (c) => (label(c) ? status(label(c)) : skipped(c) ? 'SKIPPED' : 'COMPLETED');
  if (platform === 'ios')
    return JSON.stringify([
      {
        command: { defineVariablesCommand: {} },
        metadata: { status: 'COMPLETED', depth: 0, sequenceNumber: 0 },
      },
      ...commands.map(({ command, depth }, i) => ({
        command: maestroOf(command),
        metadata: {
          status: statusOf(command),
          depth,
          sequenceNumber: i + 1,
          timestamp: Date.parse(inside),
          ...(missing ? {} : { evaluatedCommand: maestroOf(evaluated[i].command) }),
        },
      })),
    ]);
  return JSON.stringify(
    commands.map(({ command, depth }, i) => ({
      seq: i + 1,
      depth,
      at: inside,
      command: Object.keys(command)[0],
      spec: commandSpec(command),
      ...(label(command) ? { label: label(command) } : {}),
      conditional: !!command.runFlow?.when,
      status: statusOf(command),
      ran: ranOf(command),
    })),
  );
}
const exchangeLine = (at = inside, status = 200) =>
  JSON.stringify({
    at,
    target: 'api',
    method: 'GET',
    route: '/branch/current',
    status,
    sha256: 'e'.repeat(64),
    body: { persisted: 1 },
  }) + '\n';
/** One request of the app under test, as the fault proxy records it. */
const own = (client) => ({
  at: inside,
  client,
  method: 'GET',
  path: '/branch/current',
  status: 200,
});
/** A status a declaration names (`5xx` → 509). */
const code = (status) => (/xx$/.test(status) ? Number(status[0]) * 100 + 9 : Number(status));
/**
 * One recorded exchange per declared expectation of the case, each returning its own fact. A
 * declared order of the app's own requests is returned as those request records (the first one
 * carrying the fact), and the flow's app traffic holds the same records.
 */
function declared(spec, client) {
  const ids = Object.keys(spec.api ?? {});
  const expects = [...new Set(ids.flatMap((id) => spec.api[id]))];
  const traffic = [];
  const lines = expects.map((text, i) => {
    const m = /^(proxy )?(\w+) ([^\s:]+)(?: (\d{3}|[1-5]xx))?(?:: (\w+) (\S+) (.+))?$/.exec(text);
    const records = m[5]
      ? m[7].split(' > ').map((s, k) => ({
          at: inside,
          client,
          method: m[5],
          path: m[6],
          status: code(s),
          fault: k === 0 ? 'fail-read' : null,
        }))
      : null;
    if (records) traffic.push(...records);
    return {
      at: inside,
      target: m[1] ? 'proxy' : 'api',
      method: m[2],
      route: m[3].replace(/\{[^}]+\}/g, 'x1'),
      status: m[4] ? code(m[4]) : 200,
      sha256: 'e'.repeat(64),
      body: records
        ? [{ ...records[0], fact: `fact-${i}` }, ...records.slice(1)]
        : m[1]
          ? [{ ...own(client), fact: `fact-${i}` }]
          : { fact: `fact-${i}` },
    };
  });
  const arm = traffic.length
    ? {
        at: armedAt,
        target: 'proxy',
        method: 'POST',
        route: '/arm',
        status: 204,
        sha256: 'e'.repeat(64),
        body: null,
        answeredAt: armedAt,
        armed: {
          mode: 'fail-read',
          method: traffic[0].method,
          pattern: `^${traffic[0].path}$`,
          client,
        },
      }
    : null;
  return { ids, lines, traffic, arm, facts: expects.map((_, i) => `fact-${i}`) };
}
/** The summary the manifest declares for a case's hooks, every member a value they returned. */
function summaryOf(spec, api) {
  const summary = {};
  for (const field of Object.values(spec.fields ?? {}).flat()) {
    let at = summary;
    const names = field.split('.');
    for (const [i, name] of names.entries()) {
      const key = name.replace(/\[\]$/, '');
      if (i === names.length - 1) at[key] = api.facts[0];
      else if (name.endsWith('[]')) at = (at[key] ??= [{}])[0];
      else at = at[key] ??= {};
    }
  }
  return summary;
}
const jsonl = (lines) => lines.map((line) => JSON.stringify(line)).join('\n') + '\n';

/**
 * A complete synthetic evidence tree for every manifest case: `edit` changes one case's files
 * before their digests are taken, `mutate` breaks one record.
 */
function evidence(mutate = () => {}, edit = () => {}, attemptsOf = (list) => list) {
  const attempts = [];
  const dir = mkdtempSync(path.join(tmpdir(), 'loto-proof-test-'));
  for (const platform of manifest.platforms)
    for (const [name, spec] of Object.entries(manifest.cases)) {
      const caseDir = path.join(dir, platform, name);
      const api = declared(spec, platform);
      const runner = spec.assertions.filter((id) => !api.ids.includes(id));
      const files = {
        'step-1/shot.png': `${platform}-${name}`,
        'step-1/flow.yaml': flowFor(runner),
        'step-1/runner.log': passLine[platform],
        [resultsPath[platform]]: resultsFor(platform, runner),
        'step-1/app-requests.json': JSON.stringify([own(platform), ...api.traffic]),
        'step-1/console.jsonl': jsonl([{ at: inside, event: 'attached', app: 'x' }]),
        'step-2/api.jsonl': jsonl(api.lines) + exchangeLine(),
        ...(api.arm ? { 'step-3/api.jsonl': jsonl([api.arm]) } : {}),
      };
      const readbacks = () => ({
        ...summaryOf(spec, api),
        facts: api.facts,
        ...(api.traffic.length ? { reads: api.traffic } : {}),
        derived: { persisted: 1 },
      });
      edit(files, { platform, name, spec, runner, api });
      const artifacts = Object.entries(files)
        .filter(([, text]) => text !== null)
        .map(([file, text]) => {
          const full = path.join(caseDir, file);
          mkdirSync(path.dirname(full), { recursive: true });
          writeFileSync(full, text);
          return { path: path.relative(dir, full), sha256: sha(full) };
        });
      const record = {
        case: name,
        platform,
        status: 'passed',
        startedAt,
        finishedAt,
        plannedSteps: api.arm ? 3 : 2,
        steps: [
          { index: 1, kind: 'flow', exit: 0, seconds: 1, name: 'flow', appRequests: 1 },
          {
            index: 2,
            kind: 'hook',
            ok: true,
            name: 'readback',
            exchanges: api.lines.length + 1,
            readbacks: readbacks(),
          },
          ...(api.arm
            ? [{ index: 3, kind: 'hook', ok: true, name: 'arm', exchanges: 1, readbacks: {} }]
            : []),
        ],
        assertions: [
          ...runner.map((id) => ({ id, ok: true, by: 'runner', step: 1 })),
          ...api.ids.map((id) => ({ id, ok: true, by: 'api', step: 2 })),
        ],
        readbacks: readbacks(),
        identityBefore: { ...identity, tooling: toolingIdentityOf(root, platform) },
        identityAfter: { ...identity, tooling: toolingIdentityOf(root, platform) },
        artifacts,
      };
      const keep = mutate(record, { platform, name });
      if (keep !== false) writeFileSync(path.join(caseDir, 'result.json'), JSON.stringify(record));
      attempts.push({ platform, case: name, startedAt, finishedAt, status: record.status });
    }
  writeFileSync(path.join(dir, 'attempts.jsonl'), jsonl(attemptsOf(attempts)));
  return dir;
}
function check(mutate, edit, attemptsOf) {
  const dir = evidence(mutate, edit, attemptsOf);
  try {
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./check-report-proof.mjs', import.meta.url)), dir],
      { encoding: 'utf8' },
    );
    return { status: run.status, out: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const only = (platform, name, change) => (record, at) =>
  at.platform === platform && at.name === name ? change(record) : undefined;
const files = (platform, name, change) => (all, at) =>
  at.platform === platform && at.name === name ? change(all, at) : undefined;

test('complete evidence on the final source passes', () => {
  const run = check();
  assert.equal(run.status, 0, run.out);
});
test('a hand-edited passed status over a false assertion fails', () => {
  const run = check(
    only('android', 'R05', (r) => {
      r.assertions[0].ok = false;
    }),
  );
  assert.equal(run.status, 1);
  assert.match(run.out, /android R05: assertion .* is false/);
});
test('a missing case or a missing manifest assertion fails', () => {
  assert.match(check(only('ios', 'R11', () => false)).out, /ios R11: no recorded run/);
  const run = check(
    only('ios', 'R12', (r) => {
      r.assertions.shift();
    }),
  );
  assert.match(run.out, /ios R12: required assertion .* missing/);
});
test('a stale source, a changed artifact, a skipped step or no API readback fails', () => {
  assert.match(
    check(
      only('ios', 'R01', (r) => {
        r.identityAfter = { ...r.identityAfter, source: '0'.repeat(64) };
      }),
    ).out,
    /ios R01: identityAfter source is stale/,
  );
  assert.match(
    check(
      only('android', 'R02', (r) => {
        r.artifacts[0].sha256 = '0'.repeat(64);
      }),
    ).out,
    /android R02: artifact .* digest changed/,
  );
  assert.match(
    check(
      only('android', 'G03', (r) => {
        r.steps = [
          { ...r.steps[0], index: 1 },
          { ...r.steps[1], index: 3 },
        ];
      }),
    ).out,
    /android G03: skipped steps/,
  );
  assert.match(
    check(
      only('ios', 'G07', (r) => {
        r.assertions = r.assertions.filter((a) => a.by !== 'api');
      }),
    ).out,
    /ios G07: no persisted API readback/,
  );
});
test('a generator-only record, a skipped last step or empty readbacks fails', () => {
  assert.match(
    check(
      only('ios', 'R03', (r) => {
        r.steps[0] = { index: 1, kind: 'generator', ok: true, name: 'flow writer' };
      }),
    ).out,
    /ios R03: no native runner flow step/,
  );
  assert.match(
    check(
      only('android', 'R04', (r) => {
        r.plannedSteps = 3;
      }),
    ).out,
    /android R04: skipped steps \(2 of 3 recorded\)/,
  );
  assert.match(
    check(
      only('ios', 'R05', (r) => {
        r.readbacks = {};
      }),
    ).out,
    /ios R05: no persisted API readbacks recorded/,
  );
});
test('assertions are evidence only through the passing step that produced them', () => {
  assert.match(
    check(
      only('android', 'R06', (r) => {
        delete r.assertions[0].step;
      }),
    ).out,
    /android R06: assertion .* is not tied to a passing flow/,
  );
  assert.match(
    check(
      only('ios', 'R07', (r) => {
        r.assertions.at(-1).step = 1;
      }),
    ).out,
    /ios R07: assertion .* is not tied to a passing hook/,
  );
});
test("a flow's own log and flow file, with the runner's pass line, are required", () => {
  assert.match(
    check(
      only('ios', 'R08', (r) => {
        r.artifacts = r.artifacts.filter((a) => a.path.endsWith('shot.png'));
      }),
    ).out,
    /ios R08: step 1 has no recorded flow file and runner log/,
  );
  const dir = evidence();
  try {
    const log = path.join(dir, 'android', 'R09', 'step-1', 'runner.log');
    writeFileSync(log, '[1s] FAIL Wait failed\n');
    const result = path.join(dir, 'android', 'R09', 'result.json');
    const record = JSON.parse(readFileSync(result, 'utf8'));
    record.artifacts = record.artifacts.map((a) =>
      a.path.endsWith('runner.log') ? { ...a, sha256: sha(log) } : a,
    );
    writeFileSync(result, JSON.stringify(record));
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./check-report-proof.mjs', import.meta.url)), dir],
      { encoding: 'utf8' },
    );
    assert.match(run.stdout, /android R09: step 1 runner log has no pass line/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('server source, committed OpenAPI, served contract and runtime bundle must match', () => {
  const out = check((r, at) => {
    if (at.platform === 'ios' && at.name === 'R10')
      r.identityAfter = { ...r.identityAfter, server: { source: '0'.repeat(64) } };
    if (at.platform === 'ios' && at.name === 'R11')
      r.identityBefore = { ...r.identityBefore, openapi: '0'.repeat(64) };
    if (at.platform === 'android' && at.name === 'R12')
      r.identityBefore = {
        ...r.identityBefore,
        runtime: { ...r.identityBefore.runtime, openapi: '0'.repeat(64) },
      };
    if (at.platform === 'android' && at.name === 'R13') {
      const runtime = { ...r.identityBefore.runtime, bundle: 'c'.repeat(64) };
      r.identityBefore = { ...r.identityBefore, runtime };
      r.identityAfter = { ...r.identityAfter, runtime };
    }
  }).out;
  assert.match(out, /ios R10: identityAfter server source is stale/);
  assert.match(out, /ios R11: identityBefore OpenAPI document is stale/);
  assert.match(out, /android R12: identityBefore running API served another contract/);
  assert.match(out, /android R13: runtime bundle differs from the platform's other runs/);
});

test('a no-op flow, an unlabelled assertion or a command that did not complete fails', () => {
  assert.match(
    check(
      undefined,
      files('ios', 'R14', (all) => {
        all['step-1/flow.yaml'] = '{"appId":"com.example.lotero.development"}\n---\n';
      }),
    ).out,
    /ios R14: step 1 flow has no commands/,
  );
  // A flow, and its run, that label none of the assertions.
  const unlabelled = (c) =>
    Object.fromEntries(
      Object.entries(c).map(([name, arg]) => [
        name,
        Object.fromEntries(Object.entries(arg).filter(([key]) => key !== 'label')),
      ]),
    );
  assert.match(
    check(
      undefined,
      files('android', 'R14', (all, at) => {
        all['step-1/flow.yaml'] = flowFor(at.runner).replace(/,"label":"[^"]+"/g, '');
        all[resultsPath.android] = resultsFor('android', at.runner, undefined, unlabelled);
      }),
    ).out,
    /android R14: assertion .* has no labelled command in its flow/,
  );
  // Results labelled where the flow has no label are not the flow's commands.
  assert.match(
    check(
      undefined,
      files('android', 'R14', (all, at) => {
        all['step-1/flow.yaml'] = flowFor(at.runner).replace(/,"label":"[^"]+"/g, '');
      }),
    ).out,
    /android R14: step 1 runner results do not match the flow's commands/,
  );
  assert.match(
    check(
      undefined,
      files('ios', 'R15', (all, at) => {
        const first = at.runner[0];
        all[resultsPath.ios] = resultsFor('ios', at.runner, (id) =>
          id === first ? 'SKIPPED' : 'COMPLETED',
        );
      }),
    ).out,
    /ios R15: step 1: a mandatory command was not completed \(assertConditionCommand skipped\)/,
  );
  assert.match(
    check(
      undefined,
      files('android', 'R15', (all, at) => {
        all[resultsPath.android] = resultsFor('android', at.runner.slice(1));
      }),
    ).out,
    /android R15: step 1 runner results cover \d+ of \d+ commands/,
  );
  assert.match(
    check(
      undefined,
      files('ios', 'R16', (all) => {
        all[resultsPath.ios] = null;
      }),
    ).out,
    /ios R16: step 1 has no recorded per-command results/,
  );
  assert.match(
    check(
      undefined,
      files('android', 'R16', (all) => {
        all['step-1/app-requests.json'] = '[]';
      }),
    ).out,
    /android R16: no app request reached the owned API during the flows/,
  );
});
test('an API assertion or readback without its own exchanges during the run fails', () => {
  assert.match(
    check(
      undefined,
      files('ios', 'R17', (all) => {
        all['step-2/api.jsonl'] = null;
      }),
    ).out,
    /ios R17: step 2 \(readback\) recorded no API exchange/,
  );
  assert.match(
    check(
      undefined,
      files('android', 'R17', (all, at) => {
        all['step-2/api.jsonl'] = jsonl(at.api.lines) + exchangeLine('2026-11-25T09:00:00.000Z');
      }),
    ).out,
    /android R17: step 2 has 1 exchange\(s\) outside the run or malformed/,
  );
  assert.match(
    check(
      undefined,
      files('ios', 'R18', (all) => {
        all['step-2/api.jsonl'] = exchangeLine(inside, 404);
      }),
    ).out,
    /ios R18: no successful read of the owned API by a hook/,
  );
  // A readback with no exchange behind it, even with its assertions moved elsewhere.
  assert.match(
    check(
      only('android', 'R18', (r) => {
        r.steps[1].exchanges = 0;
      }),
      files('android', 'R18', (all) => {
        all['step-2/api.jsonl'] = null;
      }),
    ).out,
    /android R18: step 2 \(readback\) recorded no API exchange/,
  );
});
test('an installed build from other native inputs or another binary fails', () => {
  const out = check((r, at) => {
    if (at.platform === 'ios' && at.name === 'G02') {
      const runtime = {
        ...r.identityBefore.runtime,
        build: { inputs: '0'.repeat(64), binary: 'd'.repeat(64) },
      };
      r.identityBefore = { ...r.identityBefore, runtime };
    }
    if (at.platform === 'android' && at.name === 'G03') {
      const runtime = {
        ...r.identityBefore.runtime,
        build: { ...r.identityBefore.runtime.build, binary: 'f'.repeat(64) },
      };
      r.identityBefore = { ...r.identityBefore, runtime };
      r.identityAfter = { ...r.identityAfter, runtime };
    }
    if (at.platform === 'android' && at.name === 'G05') {
      const runtime = {
        ...r.identityAfter.runtime,
        build: { ...r.identityAfter.runtime.build, binary: 'a'.repeat(64) },
      };
      r.identityAfter = { ...r.identityAfter, runtime };
    }
  }).out;
  assert.match(out, /ios G02: identityBefore installed build came from other native inputs/);
  assert.match(out, /android G03: installed build differs from the platform's other runs/);
  assert.match(out, /android G05: installed build changed during the run/);
});

test('a mandatory command the runner skipped or marked optional fails', () => {
  const skipped = (all, at) => {
    const results = JSON.parse(resultsFor(at.platform, at.runner));
    if (at.platform === 'ios') results[1].metadata.status = 'SKIPPED';
    else results[0].status = 'SKIPPED';
    all[resultsPath[at.platform]] = JSON.stringify(results);
  };
  assert.match(
    check(undefined, files('ios', 'R08', skipped)).out,
    /ios R08: step 1: a mandatory command was not completed \(launchAppCommand skipped\)/,
  );
  assert.match(
    check(undefined, files('android', 'R08', skipped)).out,
    /android R08: step 1: a mandatory command was not completed \(launchApp skipped\)/,
  );
  assert.match(
    check(
      undefined,
      files('android', 'R07', (all, at) => {
        const results = JSON.parse(resultsFor('android', at.runner));
        Object.assign(results[0], { optional: true, status: 'WARNED' });
        all[resultsPath.android] = JSON.stringify(results);
      }),
    ).out,
    /android R07: step 1 runner results do not match the flow's commands/,
  );
});
test('an API assertion without its declared exchange or a fact it returned fails', () => {
  // The management-overview exchange replaced with an unrelated one.
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all, at) => {
        all['step-2/api.jsonl'] =
          jsonl(
            at.api.lines.map((line) =>
              line.route === '/report/management-overview'
                ? { ...line, route: '/branch/current' }
                : line,
            ),
          ) + exchangeLine();
      }),
    ).out,
    /ios R08: assertion R08\.api-overview-served has no GET \/report\/management-overview exchange in its hook/,
  );
  // The exchange is there, but the readbacks hold nothing it returned.
  assert.match(
    check(
      undefined,
      files('android', 'R08', (all, at) => {
        all['step-2/api.jsonl'] =
          jsonl(at.api.lines.map((line) => ({ ...line, body: { fact: 'something else' } }))) +
          exchangeLine();
      }),
    ).out,
    /android R08: assertion R08\.api-overview-served: its readbacks hold no value returned by GET \/report\/management-overview/,
  );
  // A declared refusal status must be the one recorded.
  assert.match(
    check(
      undefined,
      files('ios', 'R17', (all, at) => {
        all['step-2/api.jsonl'] =
          jsonl(
            at.api.lines.map((line) => (line.status === 404 ? { ...line, status: 200 } : line)),
          ) + exchangeLine();
      }),
    ).out,
    /ios R17: assertion R17\.api-unresolved-id-absent has no GET \/bank-receipt\/\{id\} 404 exchange in its hook/,
  );
});

test('a recorded action on another target than the flow names fails', () => {
  // The tap reported on the navigation menu where the flow presses its own control.
  const elsewhere = (c) => ('tapOn' in c ? { tapOn: { id: 'navigation-menu' } } : c);
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all, at) => {
        all[resultsPath.ios] = resultsFor('ios', at.runner, undefined, elsewhere);
      }),
    ).out,
    /ios R08: step 1 runner results do not match the flow's commands/,
  );
  assert.match(
    check(
      undefined,
      files('android', 'R08', (all, at) => {
        all[resultsPath.android] = resultsFor('android', at.runner, undefined, elsewhere);
      }),
    ).out,
    /android R08: step 1 runner results do not match the flow's commands/,
  );
});
test('a readback the declared exchanges never returned fails', () => {
  // The proxy log no longer holds the entry the hook read back (a failed read it relied on).
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all, at) => {
        all['step-2/api.jsonl'] =
          jsonl(
            at.api.lines.map((line) =>
              line.target === 'proxy'
                ? { ...line, body: [{ ...own('ios'), path: '/elsewhere' }] }
                : line,
            ),
          ) + exchangeLine();
      }),
    ).out,
    /ios R08: step 2 \(readback\): readback facts\[\d+\] \("fact-\d+"\) is not one record its declared exchanges returned, in their order/,
  );
});
test('a recorded assertion of the opposite polarity or on another selector fails', () => {
  // The flow waits for its target to be visible; the record asserts it absent, with the same label
  // and selector.
  const reversed = (c) =>
    c.extendedWaitUntil
      ? {
          extendedWaitUntil: {
            notVisible: c.extendedWaitUntil.visible,
            timeout: c.extendedWaitUntil.timeout,
            label: c.extendedWaitUntil.label,
          },
        }
      : c;
  // The same label and polarity on another element.
  const moved = (c) =>
    c.extendedWaitUntil
      ? { extendedWaitUntil: { ...c.extendedWaitUntil, visible: { id: 'elsewhere' } } }
      : c;
  for (const platform of ['ios', 'android'])
    for (const change of [reversed, moved])
      assert.match(
        check(
          undefined,
          files(platform, 'R08', (all, at) => {
            all[resultsPath[platform]] = resultsFor(platform, at.runner, undefined, change);
          }),
        ).out,
        new RegExp(`${platform} R08: step 1 runner results do not match the flow's commands`),
      );
});
test('a recorded tap whose flow target appears only in its label fails', () => {
  // The runner reports a tap on the navigation menu labelled with the control the flow presses.
  const relabelled = (c) =>
    'tapOn' in c ? { tapOn: { id: 'navigation-menu', label: c.tapOn.id } } : c;
  for (const platform of ['ios', 'android'])
    assert.match(
      check(
        undefined,
        files(platform, 'R08', (all, at) => {
          all[resultsPath[platform]] = resultsFor(platform, at.runner, undefined, relabelled);
        }),
      ).out,
      new RegExp(`${platform} R08: step 1 runner results do not match the flow's commands`),
    );
  // The Android digest leaves the label out: a result under another label is not the command.
  const otherLabel = (c) =>
    c.extendedWaitUntil ? { extendedWaitUntil: { ...c.extendedWaitUntil, label: 'R00.other' } } : c;
  assert.match(
    check(
      undefined,
      files('android', 'R08', (all, at) => {
        all[resultsPath.android] = resultsFor('android', at.runner, undefined, otherLabel);
      }),
    ).out,
    /android R08: step 1 runner results do not match the flow's commands/,
  );
});
test('R08 needs the dashboard failure and its retry as ordered records in both traffic logs', () => {
  // The 503 moved to another route in the proxy log the hook read and in the flow's app traffic,
  // the hook's readbacks left as they were.
  const moved = (records) =>
    records.map((r) => (r.status === 509 ? { ...r, path: '/branch/current' } : r));
  const both = check(
    undefined,
    files('ios', 'R08', (all, at) => {
      all['step-2/api.jsonl'] =
        jsonl(
          at.api.lines.map((line) =>
            line.target === 'proxy' ? { ...line, body: moved(line.body) } : line,
          ),
        ) + exchangeLine();
      all['step-1/app-requests.json'] = JSON.stringify(moved([own('ios'), ...at.api.traffic]));
    }),
  ).out;
  assert.match(
    both,
    /ios R08: assertion R08\.api-failed-read-then-retry: proxy GET \/requests did not return GET \/report\/management-overview 5xx > 200 in that order/,
  );
  assert.match(
    both,
    /ios R08: assertion R08\.api-failed-read-then-retry: the app traffic of the flow before its hook does not show GET \/report\/management-overview 5xx > 200 in that order/,
  );
  // The proxy log has the order but the flow's own traffic never sent the failed read.
  const traffic = check(
    undefined,
    files('android', 'R08', (all) => {
      all['step-1/app-requests.json'] = JSON.stringify([own('android')]);
    }),
  ).out;
  assert.match(
    traffic,
    /android R08: assertion R08\.api-failed-read-then-retry: the app traffic of the flow before its hook does not show/,
  );
  assert.doesNotMatch(traffic, /android R08: .*did not return GET/);
  // The retry served before the failure: the route's first record is not the failed read.
  const reversed = (records) => [...records].reverse();
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all, at) => {
        all['step-2/api.jsonl'] =
          jsonl(
            at.api.lines.map((line) =>
              line.target === 'proxy' ? { ...line, body: reversed(line.body) } : line,
            ),
          ) + exchangeLine();
      }),
    ).out,
    /ios R08: assertion R08\.api-failed-read-then-retry: proxy GET \/requests did not return GET \/report\/management-overview 5xx > 200 in that order/,
  );
});
test('a readback list is matched record by record, in the order its exchanges returned', () => {
  // The hook's facts listed in reverse.
  assert.match(
    check(
      only('ios', 'R10', (r) => {
        r.steps[1].readbacks.facts = [...r.steps[1].readbacks.facts].reverse();
      }),
    ).out,
    /ios R10: step 2 \(readback\): readback facts\[\d+\] \("fact-\d+"\) is not one record its declared exchanges returned, in their order/,
  );
  // One element whose values come from two different records.
  assert.match(
    check(
      only('android', 'R10', (r) => {
        r.steps[1].readbacks.pair = [{ first: 'fact-0', second: 'fact-1' }];
      }),
    ).out,
    /android R10: step 2 \(readback\): readback pair\[0\] \(\{"first":"fact-0","second":"fact-1"\}\) is not one record its declared exchanges returned, in their order/,
  );
});
test('an iOS command whose evaluated form differs from the flow fails', () => {
  // The definition is the flow's own; only what Maestro reports it ran was changed.
  const wait = (c, change) =>
    c.extendedWaitUntil ? { extendedWaitUntil: { ...c.extendedWaitUntil, ...change } } : c;
  const evaluations = [
    // The opposite assertion.
    (c) =>
      c.extendedWaitUntil
        ? wait(
            { extendedWaitUntil: { timeout: 1000, label: c.extendedWaitUntil.label } },
            { notVisible: c.extendedWaitUntil.visible },
          )
        : c,
    // Another element, another timeout, or another label.
    (c) => wait(c, { visible: { id: 'elsewhere' } }),
    (c) => wait(c, { timeout: 1 }),
    (c) => wait(c, { label: 'R00.other' }),
    // Another tap target, or a tap that became a long press.
    (c) => ('tapOn' in c ? { tapOn: { id: 'navigation-menu' } } : c),
    // Not recorded at all.
    () => null,
  ];
  for (const evaluate of evaluations)
    assert.match(
      check(
        undefined,
        files('ios', 'R08', (all, at) => {
          all[resultsPath.ios] = resultsFor('ios', at.runner, undefined, undefined, evaluate);
        }),
      ).out,
      /ios R08: step 1 runner results do not match the flow's commands/,
    );
  // The evaluated form is the flow's own; only the definition was changed.
  for (const change of evaluations.filter((evaluate) => evaluate({}) !== null))
    assert.match(
      check(
        undefined,
        files('ios', 'R08', (all, at) => {
          all[resultsPath.ios] = resultsFor('ios', at.runner, undefined, change, (c) => c);
        }),
      ).out,
      /ios R08: step 1 runner results do not match the flow's commands/,
    );
  // An evaluated command marked optional where the flow's is not.
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all) => {
        const entries = JSON.parse(all[resultsPath.ios]);
        for (const { metadata } of entries)
          for (const arg of Object.values(metadata.evaluatedCommand ?? {})) arg.optional = true;
        all[resultsPath.ios] = JSON.stringify(entries);
      }),
    ).out,
    /ios R08: step 1 runner results do not match the flow's commands/,
  );
  // A command that Maestro completed outside the run is not this run's result.
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all) => {
        const entries = JSON.parse(all[resultsPath.ios]);
        for (const e of entries) e.metadata.timestamp = Date.parse(earlierRun);
        all[resultsPath.ios] = JSON.stringify(entries);
      }),
    ).out,
    /ios R08: step 1 holds command results from outside the run/,
  );
  // The app traffic of a flow belongs to the run too.
  assert.match(
    check(
      undefined,
      files('android', 'R09', (all) => {
        all['step-1/app-requests.json'] = JSON.stringify([
          own('android'),
          { ...own('android'), at: earlierRun },
        ]);
      }),
    ).out,
    /android R09: step 1 app traffic holds requests from outside the run/,
  );
});
test('R08 needs the failure and its retry inside the fault window of the run', () => {
  // The pair of another moment, in both traffic logs and the readback.
  const moved = (at) => (records) => records.map((r) => ({ ...r, at }));
  const run = (platform, at, readback = moved(at)) =>
    check(
      only(platform, 'R08', (r) => {
        r.steps[1].readbacks.reads = readback(r.steps[1].readbacks.reads);
      }),
      files(platform, 'R08', (all, { api }) => {
        all['step-2/api.jsonl'] =
          jsonl(
            api.lines.map((line) =>
              line.target === 'proxy' ? { ...line, body: moved(at)(line.body) } : line,
            ),
          ) + exchangeLine();
        all['step-1/app-requests.json'] = JSON.stringify([
          own(platform),
          ...moved(at)(api.traffic),
        ]);
      }),
    ).out;
  const order = (platform) =>
    new RegExp(
      `${platform} R08: assertion R08\\.api-failed-read-then-retry: proxy GET /requests did not return GET /report/management-overview 5xx > 200 in that order within the run's fault window`,
    );
  const traffic = (platform) =>
    new RegExp(
      `${platform} R08: assertion R08\\.api-failed-read-then-retry: the app traffic of the flow before its hook does not show GET /report/management-overview 5xx > 200 in that order within the run's fault window`,
    );
  // From an earlier run: outside the run, in every log, and none of it backs the readback.
  for (const platform of ['ios', 'android']) {
    const earlier = run(platform, earlierRun);
    assert.match(earlier, order(platform));
    assert.match(earlier, traffic(platform));
    assert.match(
      earlier,
      new RegExp(
        `${platform} R08: step 2 \\(readback\\) read request records from outside the run`,
      ),
    );
    assert.match(
      earlier,
      new RegExp(`${platform} R08: step 1 app traffic holds requests from outside the run`),
    );
    assert.match(
      earlier,
      new RegExp(
        `${platform} R08: step 2 \\(readback\\): readback reads\\[0\\] .* is not one record its declared exchanges returned, in their order`,
      ),
    );
  }
  // In the run, but before the fault was armed, or after the hook had begun reading the log.
  for (const at of ['2026-11-26T10:00:10.000Z', '2026-11-26T10:00:50.000Z']) {
    const out = run('ios', at);
    assert.match(out, order('ios'));
    assert.match(out, traffic('ios'));
    assert.doesNotMatch(out, /outside the run/);
  }
  // The pair is this run's, but the readback is an earlier run's.
  const stale = check(
    only('android', 'R08', (r) => {
      r.steps[1].readbacks.reads = moved(earlierRun)(r.steps[1].readbacks.reads);
    }),
  ).out;
  assert.match(
    stale,
    /android R08: step 2 \(readback\): readback reads\[0\] .* is not one record its declared exchanges returned, in their order/,
  );
  assert.doesNotMatch(stale, /did not return GET/);
  // No fault was armed: the window has no beginning.
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all) => {
        all['step-3/api.jsonl'] = '';
      }),
    ).out,
    /ios R08: assertion R08\.api-failed-read-then-retry: no fault was armed before its hook \(GET \/report\/management-overview 5xx > 200\)/,
  );
  // A 5xx the proxy did not inject is not the armed failure.
  assert.match(
    check(
      undefined,
      files('ios', 'R08', (all, { api }) => {
        all['step-2/api.jsonl'] =
          jsonl(
            api.lines.map((line) =>
              line.target === 'proxy'
                ? { ...line, body: line.body.map((r) => ({ ...r, fault: null })) }
                : line,
            ),
          ) + exchangeLine();
      }),
    ).out,
    order('ios'),
  );
});
/** Edits one case's recorded results as a list. */
const editResults = (platform, name, change) =>
  files(platform, name, (all) => {
    const list = JSON.parse(all[resultsPath[platform]]);
    all[resultsPath[platform]] = JSON.stringify(change(list) ?? list);
  });
const depthOf = (platform, r) => (platform === 'ios' ? r.metadata.depth : r.depth);
const blockOf = (platform, r, name) =>
  platform === 'ios' ? !!r.command[`${name}Command`] : r.command === name;
const statusOf = (platform, r) => (platform === 'ios' ? r.metadata.status : r.status);
test('a block has a result for every command it ran, and none for one it did not', () => {
  for (const platform of ['ios', 'android']) {
    const at = (pattern) => new RegExp(`${platform} R08: step 1 ${pattern}`);
    const nested = (r) => depthOf(platform, r) > 0;
    const out = (change) => check(undefined, editResults(platform, 'R08', change)).out;
    // Every nested result gone, and one iteration of a counted repeat gone.
    assert.match(
      out((list) => list.filter((r) => !nested(r))),
      at('runner results: runFlow has 0 results for a body of 1 commands'),
    );
    assert.match(
      out((list) => {
        const last = list.findLastIndex(nested);
        return list.filter((_, i) => i !== last);
      }),
      at('runner results: repeat has 1 results for a body of 1 commands'),
    );
    // A nested result under a block that was skipped.
    assert.match(
      out((list) => {
        const block = list.findIndex(
          (r) => blockOf(platform, r, 'runFlow') && statusOf(platform, r) === 'SKIPPED',
        );
        const copy = structuredClone(list.find(nested));
        const seq = platform === 'ios' ? copy.metadata : copy;
        seq[platform === 'ios' ? 'sequenceNumber' : 'seq'] = block + 1.5;
        list.splice(block + 1, 0, copy);
        list.forEach((r, i) => {
          if (platform === 'ios') r.metadata.sequenceNumber = i;
          else r.seq = i + 1;
        });
      }),
      at('runner results: runFlow has results of commands it did not run'),
    );
    // A nested command other than the block's own.
    assert.match(
      out((list) => {
        const r = list.find(nested);
        if (platform === 'ios') {
          r.command.tapOnElement.selector.idRegex = 'elsewhere';
          r.metadata.evaluatedCommand = structuredClone(r.command);
        } else r.ran.tapped.id = 'elsewhere';
      }),
      at("nested results do not match the flow's commands"),
    );
    // Results that are not a sequence.
    assert.match(
      out((list) => {
        const [x, y] = list.slice(-2);
        if (platform === 'ios') y.metadata.sequenceNumber = x.metadata.sequenceNumber;
        else y.seq = x.seq;
      }),
      at('runner results are not a sequence of commands'),
    );
  }
});
test('an Android command is credited for what the runner did, not for the line it read', () => {
  const differs = /android R08: step 1 runner results do not match the flow's commands/;
  const first = (list, name) => list.find((r) => r.command === name && r.depth === 0);
  for (const change of [
    // Another element touched, a point outside the element, nothing recorded.
    (list) => void (first(list, 'tapOn').ran.tapped.id = 'navigation-menu'),
    (list) => void (first(list, 'tapOn').ran.tapped.at = [500, 500]),
    (list) => void delete first(list, 'tapOn').ran,
    // Another element seen, or an absence where one was expected to be seen, and the reverse.
    (list) => void (first(list, 'extendedWaitUntil').ran = { seen: { id: 'elsewhere' } }),
    (list) => void (first(list, 'extendedWaitUntil').ran = { absent: true }),
    (list) => void (first(list, 'assertNotVisible').ran = { seen: { text: 'Pendências de hoje' } }),
    // A block skipped though its condition held.
    (list) => void (list.find((r) => r.status === 'SKIPPED').ran = { met: true }),
  ])
    assert.match(check(undefined, editResults('android', 'R08', change)).out, differs);
  // A command still running when the results were written was not completed.
  assert.match(
    check(
      undefined,
      editResults('android', 'R08', (list) => void (first(list, 'tapOn').status = 'RUNNING')),
    ).out,
    /android R08: step 1: a mandatory command was not completed \(tapOn running\)/,
  );
  // Results of another run, or without a time.
  for (const at of [earlierRun, undefined])
    assert.match(
      check(
        undefined,
        editResults('android', 'R08', (list) => list.forEach((r) => (r.at = at))),
      ).out,
      /android R08: step 1 holds command results from outside the run/,
    );
});
test('a check weakened in the flow and in its result together fails', () => {
  for (const platform of ['ios', 'android']) {
    // The retry's check moved to a control that is always on screen.
    const moved = (c) =>
      c.extendedWaitUntil?.label === 'R08.retry-recovers'
        ? { extendedWaitUntil: { ...c.extendedWaitUntil, visible: { id: 'navigation-menu' } } }
        : c;
    assert.match(
      check(
        undefined,
        files(platform, 'R08', (all, at) => {
          all['step-1/flow.yaml'] = all['step-1/flow.yaml'].replace(
            'dashboard-queue-scope',
            'navigation-menu',
          );
          all[resultsPath[platform]] = resultsFor(platform, at.runner, undefined, moved);
        }),
      ).out,
      new RegExp(
        `${platform} R08: assertion R08\\.retry-recovers: its command does not check what it declares \\(visible id dashboard-queue-scope\\)`,
      ),
    );
    // An absence turned into a presence.
    const present = (c) =>
      c.assertNotVisible?.label === 'R08.no-partial-sections'
        ? {
            extendedWaitUntil: {
              visible: c.assertNotVisible.text,
              timeout: 1000,
              label: c.assertNotVisible.label,
            },
          }
        : c;
    assert.match(
      check(
        undefined,
        files(platform, 'R08', (all, at) => {
          all['step-1/flow.yaml'] =
            '{"appId":"com.example.lotero.development"}\n---\n' +
            commandsFor(at.runner)
              .map(present)
              .map((c) => '- ' + JSON.stringify(c))
              .join('\n') +
            '\n';
          all[resultsPath[platform]] = resultsFor(platform, at.runner, undefined, present);
        }),
      ).out,
      new RegExp(
        `${platform} R08: assertion R08\\.no-partial-sections: its command does not check what it declares \\(absent text Pendências de hoje\\)`,
      ),
    );
  }
});
test('a declared text or pattern is the one checked, with any value where it is computed', () => {
  const id = 'R14.recorded-source-month-amount';
  assert.match(declaredCheck[id][0], /^visible text .+\{\}$/);
  const replaced = (text) =>
    check(
      undefined,
      files('ios', 'R14', (all, at) => {
        const change = (c) =>
          c.extendedWaitUntil?.label === id
            ? { extendedWaitUntil: { ...c.extendedWaitUntil, visible: text } }
            : c;
        all['step-1/flow.yaml'] =
          '{"appId":"com.example.lotero.development"}\n---\n' +
          commandsFor(at.runner)
            .map(change)
            .map((c) => '- ' + JSON.stringify(c))
            .join('\n') +
          '\n';
        all[resultsPath.ios] = resultsFor('ios', at.runner, undefined, change);
      }),
    );
  const literal = declaredCheck[id][0].replace(/^visible text /, '').replace('{}', '');
  assert.equal(replaced(`.*${quote(literal)}R\\$ 12,50.*`).status, 0);
  for (const text of [`.*${quote(literal)}.*`, '.*Registrado.*', '.*'])
    assert.match(replaced(text).out, /its command does not check what it declares/);
});
test('the app console is on record, and an error the app logged fails the run', () => {
  const console = (text) =>
    files('ios', 'R08', (all) => {
      all['step-1/console.jsonl'] = text;
    });
  const attached = { at: inside, event: 'attached', app: 'x' };
  const error = (text, origin) => ({ at: inside, event: 'error', text, origin });
  for (const text of [null, '', jsonl([{ ...attached, at: earlierRun }])])
    assert.match(
      check(undefined, console(text)).out,
      /ios R08: step 1 has no record of the app's console/,
    );
  const router =
    "Can't perform a React state update on a component that hasn't mounted yet. This indicates that you have a side-effect in your render function.";
  // The router's own start-up warning is known; the same words from the app are not.
  assert.equal(
    check(
      undefined,
      console(jsonl([attached, error(router, 'expo-router/build/fork/useLinking.native.js:127')])),
    ).status,
    0,
  );
  // An app still running from before replays what it logged then: not this run's.
  assert.equal(
    check(undefined, console(jsonl([attached, { ...error('earlier', null), at: earlierRun }])))
      .status,
    0,
  );
  for (const e of [
    error(router, 'src/reports/ledger.tsx:80'),
    error(router, null),
    error('Encountered two children with the same key', 'src/reports/common.tsx:12'),
  ])
    assert.match(
      check(undefined, console(jsonl([attached, e]))).out,
      /ios R08: step 1: the app logged an error \(.*\) at /,
    );
  assert.match(
    check(undefined, console('not json')).out,
    /ios R08: step 1 console record is unreadable/,
  );
});
test('another tooling version, or a run missing from the record of attempts, fails', () => {
  assert.match(
    check(
      only('android', 'R01', (r) => {
        r.identityBefore = { ...r.identityBefore, tooling: '0'.repeat(64) };
      }),
    ).out,
    /android R01: identityBefore comes from another version of the tooling/,
  );
  const without = check(undefined, undefined, (list) =>
    list.filter((a) => !(a.platform === 'ios' && a.case === 'R02')),
  );
  assert.match(without.out, /ios R02: the run is not in the record of attempts/);
  // An earlier failed attempt does not fail the case: it is listed.
  const retried = check(undefined, undefined, (list) => [
    {
      platform: 'ios',
      case: 'R02',
      startedAt: earlierRun,
      finishedAt: earlierRun,
      status: 'failed',
    },
    ...list,
  ]);
  assert.equal(retried.status, 0, retried.out);
  assert.match(retried.out, /1 needed another attempt: ios R02 \(2\)\./);
});
test('a result read from another flow line, or with flags the flow does not have, is not the command', () => {
  const differs = (platform) =>
    new RegExp(`${platform} R08: step 1 runner results do not match the flow's commands`);
  // What was done is the flow's, the line the runner read is not.
  assert.match(
    check(
      undefined,
      editResults('android', 'R08', (list) => void (list[1].spec = '0'.repeat(64))),
    ).out,
    differs('android'),
  );
  // A completed command marked optional, or conditional, where the flow's is neither.
  for (const flag of ['optional', 'conditional'])
    assert.match(
      check(
        undefined,
        editResults('android', 'R08', (list) => void (list[1][flag] = true)),
      ).out,
      differs('android'),
    );
  assert.match(
    check(
      undefined,
      editResults('ios', 'R08', (list) => {
        for (const c of [list[2].command, list[2].metadata.evaluatedCommand])
          c.tapOnElement.optional = true;
      }),
    ).out,
    differs('ios'),
  );
});
test('a single value the declared exchanges never returned fails', () => {
  assert.match(
    check(
      only('ios', 'R10', (r) => {
        r.steps[1].readbacks.total = 'never returned';
      }),
    ).out,
    /ios R10: step 2 \(readback\): readback total \("never returned"\) was not returned by its declared exchanges/,
  );
  assert.match(
    check(
      only('ios', 'R10', (r) => {
        r.steps[1].readbacks.group = { inner: 'fact-0', other: 41 };
      }),
    ).out,
    /ios R10: step 2 \(readback\): readback group\.other \(41\) was not returned by its declared exchanges/,
  );
});

const anotherApp = { ios: 'android', android: 'ios' };
test('requests of another app, in the flow traffic or in what a hook read, fail', () => {
  for (const platform of ['ios', 'android'])
    for (const client of [anotherApp[platform], 'other', undefined]) {
      assert.match(
        check(
          undefined,
          files(platform, 'R09', (all) => {
            all['step-1/app-requests.json'] = JSON.stringify([own(platform), own(client)]);
          }),
        ).out,
        new RegExp(`${platform} R09: step 1 app traffic holds requests of another app`),
      );
      assert.match(
        check(
          undefined,
          files(platform, 'R08', (all, { api }) => {
            all['step-2/api.jsonl'] =
              jsonl(
                api.lines.map((line) =>
                  line.target === 'proxy' ? { ...line, body: [...line.body, own(client)] } : line,
                ),
              ) + exchangeLine();
          }),
        ).out,
        new RegExp(`${platform} R08: step 2 \\(readback\\) read request records of another app`),
      );
    }
  // Neither does a hook that only waits for the app and arms a fault, nor one that read no records.
  const read = (body) => ({
    at: inside,
    target: 'proxy',
    method: 'GET',
    route: '/requests',
    status: 200,
    sha256: 'e'.repeat(64),
    body,
  });
  const waiting = (body) =>
    check(
      only('ios', 'R08', (r) => {
        r.steps[2].exchanges = 2;
      }),
      files('ios', 'R08', (all, { api }) => {
        all['step-3/api.jsonl'] = jsonl([read(body), api.arm]);
      }),
    ).out;
  assert.match(
    waiting([own('android')]),
    /ios R08: step 3 \(arm\) read request records of another app/,
  );
  assert.match(
    waiting([{ ...own('ios'), at: earlierRun }]),
    /ios R08: step 3 \(arm\) read request records from outside the run/,
  );
  assert.match(waiting({ records: [] }), /ios R08: step 3 \(arm\) read no request records/);
  assert.doesNotMatch(waiting([own('ios')]), /ios R08/);
});
test('a fault armed for another app, or one that met no request of the app, fails', () => {
  const armedFault = (at, fault) => ({
    at,
    answeredAt: at,
    target: 'proxy',
    method: 'POST',
    route: '/arm',
    status: 204,
    sha256: 'e'.repeat(64),
    body: null,
    armed: fault,
  });
  const disarm = (at) => ({ ...armedFault(at), route: '/disarm', armed: undefined });
  /** R08 with its own arm changed, or followed by more commands, and with more traffic. */
  const run = (platform, { arm = (a) => a, then = [], traffic = [], log = [] }) =>
    check(
      only(platform, 'R08', (r) => {
        r.steps[2].exchanges = 1 + then.length;
      }),
      files(platform, 'R08', (all, { api }) => {
        all['step-3/api.jsonl'] = jsonl([arm(api.arm), ...then]);
        all['step-1/app-requests.json'] = JSON.stringify([
          own(platform),
          ...api.traffic,
          ...traffic,
        ]);
        all['step-2/api.jsonl'] =
          jsonl(
            api.lines.map((line) =>
              line.target === 'proxy' ? { ...line, body: [...line.body, ...log] } : line,
            ),
          ) + exchangeLine();
      }),
    ).out;
  const early = '2026-11-26T10:00:05.000Z';
  const later = '2026-11-26T10:00:40.000Z';
  const latest = '2026-11-26T10:00:45.000Z';
  for (const platform of ['ios', 'android']) {
    const late = { mode: 'delay', method: 'GET', pattern: '^/report/hour-bank$', client: platform };
    const hit = { ...own(platform), at: later, path: '/report/hour-bank', fault: 'delay' };
    const never = new RegExp(
      `${platform} R08: step 3 armed a fault that met no request of the app \\(delay GET \\^/report/hour-bank\\$\\)`,
    );
    // Armed for the other app, or for whichever asks first.
    for (const client of [anotherApp[platform], undefined])
      assert.match(
        run(platform, { arm: (a) => ({ ...a, armed: { ...a.armed, client } }) }),
        new RegExp(`${platform} R08: step 3 armed a fault for another app \\(fail-read GET`),
      );
    // What was armed is not on record.
    assert.match(
      run(platform, { arm: (a) => ({ ...a, armed: undefined }) }),
      new RegExp(`${platform} R08: step 3 armed a fault for another app`),
    );
    // A delay no read met; one met before it was armed, by the other app, or on another route.
    assert.match(run(platform, { then: [armedFault(inside, late)] }), never);
    for (const other of [
      { at: early },
      { client: anotherApp[platform] },
      { path: '/report/fiado' },
      { method: 'POST' },
      { fault: 'lose' },
    ])
      assert.match(
        run(platform, { then: [armedFault(inside, late)], traffic: [{ ...hit, ...other }] }),
        never,
      );
    // Met only after it was disarmed, or after another fault took its place.
    assert.match(
      run(platform, {
        then: [armedFault(inside, late), disarm(inside)],
        traffic: [hit],
      }),
      never,
    );
    assert.match(
      run(platform, {
        then: [armedFault(inside, late), armedFault(later, late)],
        traffic: [{ ...hit, at: latest }],
      }),
      never,
    );
    // Met: the app traffic of a flow, or the log a hook read, shows it.
    assert.doesNotMatch(
      run(platform, { then: [armedFault(inside, late)], traffic: [hit] }),
      new RegExp(`${platform} R08: step 3 armed`),
    );
    assert.doesNotMatch(
      run(platform, { then: [armedFault(inside, late)], log: [hit] }),
      new RegExp(`${platform} R08: step 3 armed`),
    );
    // A request may meet the fault until the answer to the next command was read.
    assert.doesNotMatch(
      run(platform, {
        then: [
          armedFault(inside, late),
          { ...armedFault(inside, { ...late, pattern: '^/x$' }), answeredAt: latest },
        ],
        traffic: [hit, { ...hit, at: latest, path: '/x' }],
      }),
      new RegExp(`${platform} R08: step 3 armed`),
    );
    // A request that met a fault this run had not armed.
    assert.match(
      run(platform, { traffic: [{ ...own(platform), path: '/entry', fault: 'lose' }] }),
      new RegExp(
        `${platform} R08: a request met a fault the run had not armed \\(lose GET /entry\\)`,
      ),
    );
  }
});
test('a running API built from other sources than the final ones fails', () => {
  for (const key of ['identityBefore', 'identityAfter'])
    for (const server of ['0'.repeat(64), null])
      assert.match(
        check(
          only('ios', 'R03', (r) => {
            r[key] = { ...r[key], runtime: { ...r[key].runtime, server } };
          }),
        ).out,
        new RegExp(`ios R03: ${key} running API was built from other server sources`),
      );
});
test('a fault proxy running another version fails', () => {
  for (const key of ['identityBefore', 'identityAfter'])
    for (const proxy of ['0'.repeat(64), null])
      assert.match(
        check(
          only('android', 'R03', (r) => {
            r[key] = { ...r[key], runtime: { ...r[key].runtime, proxy } };
          }),
        ).out,
        new RegExp(`android R03: ${key} running fault proxy is another version`),
      );
});
test("a hook's summary holds what its journey returns, in the order it declares", () => {
  const summary = (platform, name, change) =>
    check(
      only(platform, name, (r) => {
        r.steps[1].readbacks = change(r.steps[1].readbacks, r);
      }),
    ).out;
  for (const platform of ['ios', 'android']) {
    // Unrelated values the same exchanges returned, in place of the failed read and its retry.
    assert.match(
      summary(platform, 'R08', (own) => ({ year: own.facts[0], month: own.facts[1] })),
      new RegExp(
        `${platform} R08: assertion R08\\.api-failed-read-then-retry: its summary lacks reads\\[\\]\\.method, reads\\[\\]\\.path, reads\\[\\]\\.status, reads\\[\\]\\.fault, reads\\[\\]\\.at, asOfDate`,
      ),
    );
    // The list emptied, or its records without a member.
    for (const reads of [
      () => [],
      (list) => list.map(({ status: _status, ...rest }) => rest),
      (list) => list.map(({ fault: _fault, ...rest }) => rest),
    ])
      assert.match(
        summary(platform, 'R08', (own) => ({ ...own, reads: reads(own.reads) })),
        new RegExp(
          `${platform} R08: assertion R08\\.api-failed-read-then-retry: its summary lacks`,
        ),
      );
    // Every member there, but the failure and its retry are not what the summary shows.
    for (const reads of [
      (list) => list.slice(1),
      (list) => list.slice(0, 1),
      (list) => [...list].reverse(),
    ])
      assert.match(
        summary(platform, 'R08', (own) => ({ ...own, reads: reads(own.reads) })),
        new RegExp(
          `${platform} R08: assertion R08\\.api-failed-read-then-retry: its summary does not show GET /report/management-overview 5xx > 200 in that order`,
        ),
      );
    // A member of another case's summary, and one filed as derived instead.
    assert.match(
      summary(platform, 'R07', ({ lockPaths: _paths, ...own }) => own),
      new RegExp(`${platform} R07: assertion R07\\.one-lock-command: its summary lacks lockPaths`),
    );
    assert.match(
      summary(platform, 'R07', ({ lockDate, ...own }) => ({
        ...own,
        derived: { ...own.derived, lockDate },
      })),
      new RegExp(`${platform} R07: assertion R07\\.api-persisted-lock: its summary lacks lockDate`),
    );
  }
});
