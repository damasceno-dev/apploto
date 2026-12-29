import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./native-fault-proxy.mjs', import.meta.url));
const IOS = 'Lotero/1 CFNetwork/3826.500.131 Darwin/25.5.0';
const ANDROID = 'okhttp/4.12.0';
const listen = (server) =>
  new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}
let api, proxy, app, control, answered;
/** One request as an app sends it, with its own HTTP stack's name. */
const send = (agent, method, path, body) =>
  new Promise((resolve) => {
    const req = http.request(
      `${app}${path}`,
      { method, agent: false, headers: { ...(agent ? { 'user-agent': agent } : {}) } },
      (res) => {
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: Buffer.concat(parts).toString() }),
        );
      },
    );
    req.on('error', () => resolve({ status: 0 }));
    req.end(body);
  });
const arm = async (fault) =>
  (await fetch(`${control}/arm`, { method: 'POST', body: JSON.stringify(fault) })).status;
const log = async (query = '') => (await fetch(`${control}/requests?since=${query}`)).json();
/** The only record since a time, once it satisfies a condition (no timer: timers may fire late). */
async function recordOnce(since, condition) {
  for (const deadline = Date.now() + 10000; Date.now() < deadline;) {
    const [record] = await log(since);
    if (record && condition(record)) return record;
  }
  throw new Error('no such record in 10 s');
}

before(async () => {
  api = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      answered.push(`${req.method} ${req.url}`);
      res.writeHead(req.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: [{ productId: 'a' }, { productId: 'b' }] }));
    });
  });
  const apiPort = await listen(api);
  const [appPort, controlPort] = [await freePort(), await freePort()];
  proxy = spawn(
    process.execPath,
    [script, 'serve', `http://127.0.0.1:${apiPort}`, String(appPort), String(controlPort)],
    { stdio: 'ignore' },
  );
  app = `http://127.0.0.1:${appPort}`;
  control = `http://127.0.0.1:${controlPort}`;
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`${control}/identity`).catch(() => null);
    if (up?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('the proxy did not start');
});
after(async () => {
  const gone = once(proxy, 'exit');
  proxy.kill();
  await gone;
  api.close();
});
beforeEach(async () => {
  answered = [];
  await fetch(`${control}/disarm`, { method: 'POST' });
});

test('records which app sent each request, and reads the log of one app', async () => {
  const since = new Date().toISOString();
  await send(IOS, 'GET', '/user/profile?x=1');
  await send(ANDROID, 'GET', '/branch/current');
  await send('curl/8.7.1', 'GET', '/branch/current');
  await send(undefined, 'GET', '/branch/current');
  const all = await log(since);
  assert.deepEqual(
    all.map((r) => [r.client, r.method, r.path, r.status]),
    [
      ['ios', 'GET', '/user/profile', 200],
      ['android', 'GET', '/branch/current', 200],
      ['other', 'GET', '/branch/current', 200],
      ['other', 'GET', '/branch/current', 200],
    ],
  );
  assert.deepEqual(
    (await log(`${since}&client=android`)).map((r) => r.path),
    ['/branch/current'],
  );
  assert.deepEqual(
    (await log(`${since}&client=ios`)).map((r) => r.path),
    ['/user/profile'],
  );
});

test("a fault armed for one app leaves the other app's requests alone", async () => {
  assert.equal(
    await arm({ mode: 'fail-read', method: 'GET', pattern: '^/report/x$', client: 'ios' }),
    204,
  );
  const since = new Date().toISOString();
  assert.equal((await send(ANDROID, 'GET', '/report/x')).status, 200);
  assert.equal((await send(undefined, 'GET', '/report/x')).status, 200);
  assert.equal((await send(IOS, 'GET', '/report/x')).status, 503);
  assert.equal((await send(IOS, 'GET', '/report/x')).status, 200);
  assert.deepEqual(
    (await log(since)).map((r) => [r.client, r.fault]),
    [
      ['android', null],
      ['other', null],
      ['ios', 'fail-read'],
      ['ios', null],
    ],
  );
});

test("a fault's trigger is a request of the same app", async () => {
  await arm({
    mode: 'fail-read',
    method: 'GET',
    pattern: '^/report/x$',
    client: 'android',
    after: { method: 'POST', pattern: '^/entry$' },
  });
  await send(IOS, 'POST', '/entry', '{}');
  assert.equal((await send(ANDROID, 'GET', '/report/x')).status, 200);
  await send(ANDROID, 'POST', '/entry', '{}');
  assert.equal((await send(ANDROID, 'GET', '/report/x')).status, 503);
});

test("a fault's triggers in a list apply in their order", async () => {
  await arm({
    mode: 'fail-read',
    method: 'GET',
    pattern: '^/report/x$',
    client: 'ios',
    after: [
      { method: 'GET', pattern: '^/report/first$' },
      { method: 'GET', pattern: '^/report/second$' },
    ],
  });
  // The second before the first does not count; the first alone is not enough.
  await send(IOS, 'GET', '/report/second');
  await send(IOS, 'GET', '/report/first');
  assert.equal((await send(IOS, 'GET', '/report/x')).status, 200);
  await send(IOS, 'GET', '/report/second');
  assert.equal((await send(IOS, 'GET', '/report/x')).status, 503);
});

test("a fault's wait leaves the requests right after its trigger alone", async () => {
  await arm({
    mode: 'fail-read',
    method: 'GET',
    pattern: '^/report/x$',
    client: 'ios',
    after: { method: 'GET', pattern: '^/report/first$' },
    waitMs: 400,
  });
  await send(IOS, 'GET', '/report/first');
  assert.equal((await send(IOS, 'GET', '/report/x')).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal((await send(IOS, 'GET', '/report/x')).status, 503);
});

test('a lost response reaches the server once and never the app, which sent it', async () => {
  await arm({ mode: 'lose', method: 'POST', pattern: '^/entry$', client: 'android' });
  const since = new Date().toISOString();
  assert.equal((await send(IOS, 'POST', '/entry', '{}')).status, 201);
  assert.equal((await send(ANDROID, 'POST', '/entry', '{"a":1}')).status, 0);
  assert.deepEqual(answered, ['POST /entry', 'POST /entry']);
  const [other, lost] = await log(since);
  assert.deepEqual([other.client, other.fault], ['ios', null]);
  assert.deepEqual([lost.client, lost.fault, lost.status], ['android', 'lose', 201]);
  assert.equal(lost.answeredAt, undefined);
  assert.ok(other.answeredAt >= other.at);
  assert.equal(lost.bodyDigest, createHash('sha256').update('{"a":1}').digest('hex'));
});

test('a delay holds the answer for the time it was armed with, and records its release', async () => {
  await arm({ mode: 'delay', method: 'GET', pattern: '^/report/x$', client: 'ios', ms: 1500 });
  const since = new Date().toISOString();
  const held = send(IOS, 'GET', '/report/x');
  const waiting = await recordOnce(since, (r) => r.heldMs !== undefined);
  assert.deepEqual([waiting.fault, waiting.heldMs, waiting.releasedAt], ['delay', 1500, undefined]);
  assert.equal((await held).status, 200);
  const released = await recordOnce(since, (r) => r.releasedAt);
  assert.ok(Date.parse(released.releasedAt) - Date.parse(released.at) >= 1490);
  assert.equal(released.droppedAt, undefined);
  const answered = await recordOnce(since, (r) => r.answeredAt);
  assert.ok(answered.answeredAt >= answered.releasedAt);
});

test('a held answer keeps when the app dropped the request, only if it did before the release', async () => {
  await arm({ mode: 'delay', method: 'GET', pattern: '^/report/x$', client: 'ios', ms: 1500 });
  const since = new Date().toISOString();
  const request = http.request(`${app}/report/x`, { agent: false, headers: { 'user-agent': IOS } });
  request.on('error', () => undefined);
  request.end();
  await recordOnce(since, (r) => r.heldMs !== undefined);
  request.destroy();
  const dropped = await recordOnce(since, (r) => r.droppedAt);
  assert.equal(dropped.releasedAt, undefined);
  const released = await recordOnce(since, (r) => r.releasedAt);
  assert.equal(released.droppedAt, dropped.droppedAt);
  assert.ok(released.droppedAt < released.releasedAt);
  // It never reached the app: a later request is answered, this one is not.
  await send(IOS, 'GET', '/branch/current');
  const [never, next] = await log(since);
  assert.equal(never.answeredAt, undefined);
  assert.ok(next.answeredAt >= next.at);
});

test('omits one row and names the version that is running', async () => {
  await arm({
    mode: 'omit-item',
    method: 'GET',
    pattern: '^/session/1/review$',
    client: 'ios',
    value: 'b',
  });
  const { body } = await send(IOS, 'GET', '/session/1/review');
  assert.deepEqual(JSON.parse(body).items, [{ productId: 'a' }]);
  assert.deepEqual(await (await fetch(`${control}/identity`)).json(), {
    sha256: createHash('sha256').update(readFileSync(script)).digest('hex'),
  });
  assert.equal(
    await arm({ mode: 'lose', method: 'POST', pattern: '^/x$', client: 'web' }),
    400,
    'a fault for an unknown app is refused',
  );
});
