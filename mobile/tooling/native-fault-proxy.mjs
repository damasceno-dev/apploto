// Loopback fault proxy for the Mobile native proof (owned disposable stack only). The app talks to
// this proxy instead of the API; every request is forwarded unchanged. A test runner may arm ONE
// fault at a time through the control port:
//   lose      forward the request, let the server finish it, then drop the response (unknown outcome)
//   fail-read answer a matching GET with 503 without forwarding (a read failure)
//   delay     hold the response for `ms` before delivering it (late response); its record keeps how
//             long (`heldMs`), when it left (`releasedAt`) and, if the app had dropped the request
//             before that, when (`droppedAt`)
//   omit-item answer a matching GET with the server's own JSON minus the `items` rows whose `field`
//             (default productId) equals `value` (a comparison that omits a row the client must
//             notice); everything else is the server's answer, byte for byte
// Every record keeps when its answer was handed to the app (`answeredAt`; none if the app dropped the
// request first). An armed fault may wait for a trigger, `after: { method, pattern }`: it applies only once a
// matching request has been answered with a 2xx (a reread that follows a write, never the app's
// own periodic rereads before it). `after` may also be a list of such requests, answered in that
// order (one screen's read, then a later action's). With `waitMs` the fault applies only from that long
// after its trigger (the requests that come right with the trigger are left alone).
// Both devices' apps may be talking to this proxy at once, so every record names the app that sent
// it (`client`, from the platform's own HTTP stack), a fault armed for a `client` applies to and is
// triggered by that app's requests only, and the request log can be read for one client.
// omit-item changes the response and omit-access drops Authorization on one request, no credential is logged and no request is invented. A write is recorded with
// SHA-256 digests of its Idempotency-Key and body and its If-Match value, so a proof can tell an
// identical resend from a new request without keeping either. `GET /identity` on the control port
// names the version of this file that is running (it outlives edits to the file).
//   node native-fault-proxy.mjs serve <api-url> <app-port> <control-port>
//   node native-fault-proxy.mjs start <owned-state.json>   (detached; records itself in the state)
//   node native-fault-proxy.mjs arm <owned-state.json> <mode> <METHOD> <path-regex> [ms]
//   node native-fault-proxy.mjs log <owned-state.json>
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = (value) => createHash('sha256').update(value).digest('hex');
/** The app that sent a request: each platform's HTTP stack names itself. */
const clientOf = (agent = '') =>
  /\bokhttp\//i.test(agent) ? 'android' : /\bCFNetwork\//.test(agent) ? 'ios' : 'other';

const [mode, ...args] = process.argv.slice(2);

function serve(apiUrl, appPort, controlPort) {
  const target = new URL(apiUrl);
  if (target.hostname !== '127.0.0.1') throw new Error('Loopback API only.');
  const version = digest(readFileSync(fileURLToPath(import.meta.url)));
  let armed = null;
  /** Whether the armed fault (or its trigger) is about this client's requests. */
  const concerns = (client) => armed.client === undefined || armed.client === client;
  const log = [];
  // Method, path, status and time; for a write also digests of its key and body and its If-Match;
  // the refusal code of a 4xx answer and the branch id a branch session was asked for (both plain
  // identifiers the proof compares). Never credentials, raw headers or bodies.
  const requests = [];
  const record = (entry) => {
    requests.push(entry);
    if (requests.length > 5000) requests.shift();
  };
  const app = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const pathname = new URL(req.url, 'http://x').pathname;
      const client = clientOf(req.headers['user-agent']);
      const hit =
        armed &&
        armed.triggered &&
        Date.now() >= (armed.activeAt ?? 0) &&
        concerns(client) &&
        armed.method === req.method &&
        new RegExp(armed.pattern, 'i').test(pathname) &&
        (armed.remaining === undefined || armed.remaining > 0);
      const fault = hit ? armed.mode : null;
      // What an omit-item fault removes and how long a delay holds the answer, captured now (the
      // armed fault may be spent before the answer).
      const omit =
        fault === 'omit-item' ? { field: armed.field ?? 'productId', value: armed.value } : null;
      const heldMs = fault === 'delay' ? Number(armed.ms ?? 8000) : 0;
      if (hit) {
        armed.remaining = (armed.remaining ?? 1) - 1;
        log.push({
          at: new Date().toISOString(),
          client,
          mode: fault,
          method: req.method,
          path: pathname,
        });
        if (armed.remaining <= 0) armed = null;
      }
      const security = /^\/(?:user(?:\/|$)|invitation(?:\/|$))/i.test(pathname);
      const search = security ? '' : new URL(req.url, 'http://x').search;
      const entry = {
        at: new Date().toISOString(),
        client,
        method: req.method,
        path: pathname,
        query: search || null,
        fault,
      };
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const key = req.headers['idempotency-key'];
        entry.keyDigest = typeof key === 'string' ? digest(key) : null;
        entry.ifMatch =
          typeof req.headers['if-match'] === 'string' ? req.headers['if-match'] : null;
        entry.bodyDigest = security ? null : digest(body);
      }
      if (req.method === 'POST' && pathname === '/branch/session') {
        try {
          const branchId = JSON.parse(body.toString('utf8'))?.branchId;
          entry.branchId = /^[0-9a-f-]{36}$/i.test(branchId ?? '') ? branchId : null;
        } catch {
          entry.branchId = null;
        }
      }
      record(entry);
      // When the whole answer was handed to the app's connection (never, if the app dropped it).
      res.on('finish', () => {
        entry.answeredAt = new Date().toISOString();
      });
      if (fault === 'fail-read') {
        entry.status = 503;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ errorMessages: [] }));
        return;
      }
      if (fault === 'drop-before') {
        entry.forwarded = false;
        req.socket.destroy();
        return;
      }
      // Exercise a definitive authentication refusal from the real disposable API.
      const headers = { ...req.headers, host: target.host };
      if (fault === 'omit-access') delete headers.authorization;
      const upstream = http.request(
        {
          host: target.hostname,
          port: target.port,
          method: req.method,
          path: req.url,
          headers,
        },
        (answer) => {
          const parts = [];
          answer.on('data', (c) => parts.push(c));
          answer.on('end', () => {
            const payload = Buffer.concat(parts);
            entry.status = answer.statusCode;
            if (answer.statusCode >= 400 && !answer.headers['content-encoding'])
              try {
                const code = JSON.parse(payload.toString('utf8'))?.errorCode;
                entry.errorCode = /^[A-Z][A-Z0-9_]{1,80}$/.test(code ?? '') ? code : null;
              } catch {
                entry.errorCode = null;
              }
            const next = armed?.after?.[armed.step];
            if (
              next &&
              !armed.triggered &&
              concerns(client) &&
              next.method === req.method &&
              new RegExp(next.pattern, 'i').test(pathname) &&
              answer.statusCode >= 200 &&
              answer.statusCode < 300
            ) {
              armed.step += 1;
              armed.triggered = armed.step === armed.after.length;
              if (armed.triggered) armed.activeAt = Date.now() + Number(armed.waitMs ?? 0);
            }
            if (fault === 'lose') {
              // The server already committed: the client never learns the outcome.
              log.at(-1).status = answer.statusCode;
              req.socket.destroy();
              return;
            }
            const deliver = () => {
              res.writeHead(answer.statusCode ?? 502, answer.headers);
              res.end(payload);
            };
            if (fault === 'omit-item' && !answer.headers['content-encoding']) {
              try {
                const json = JSON.parse(payload.toString('utf8'));
                const { field, value } = omit;
                const before = Array.isArray(json.items) ? json.items.length : 0;
                if (Array.isArray(json.items))
                  json.items = json.items.filter((row) => row?.[field] !== value);
                const rewritten = Buffer.from(JSON.stringify(json));
                entry.omitted = before - (json.items?.length ?? 0);
                const headers = { ...answer.headers, 'content-length': String(rewritten.length) };
                delete headers['transfer-encoding'];
                res.writeHead(answer.statusCode ?? 502, headers);
                res.end(rewritten);
                return;
              } catch {
                // Not JSON: delivered as the server sent it.
              }
            }
            if (fault !== 'delay') return deliver();
            entry.heldMs = heldMs;
            const dropped = () => {
              entry.droppedAt = new Date().toISOString();
            };
            req.socket.once('close', dropped);
            setTimeout(() => {
              req.socket.off('close', dropped);
              entry.releasedAt = new Date().toISOString();
              deliver();
            }, heldMs);
          });
        },
      );
      upstream.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      upstream.end(body);
    });
  });
  app.listen(appPort, '127.0.0.1');
  http
    .createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (req.method === 'POST' && req.url === '/arm') {
          const value = JSON.parse(Buffer.concat(chunks).toString() || '{}');
          if (
            !['lose', 'drop-before', 'fail-read', 'delay', 'omit-item', 'omit-access'].includes(
              value.mode,
            ) ||
            !value.method ||
            !value.pattern ||
            !['ios', 'android', undefined].includes(value.client)
          ) {
            res.writeHead(400);
            res.end();
            return;
          }
          const after = value.after ? [value.after].flat() : [];
          armed = {
            ...value,
            after: after.length ? after : undefined,
            step: 0,
            remaining: value.count ?? 1,
            triggered: after.length === 0,
          };
          res.writeHead(204);
          res.end();
        } else if (req.method === 'POST' && req.url === '/disarm') {
          armed = null;
          res.writeHead(204);
          res.end();
        } else if (req.method === 'GET' && req.url.startsWith('/requests')) {
          const query = new URL(req.url, 'http://x').searchParams;
          const since = query.get('since') ?? '';
          const client = query.get('client');
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify(
              requests.filter((r) => r.at >= since && (!client || r.client === client)),
            ),
          );
        } else if (req.method === 'GET' && req.url === '/identity') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ sha256: version }));
        } else if (req.method === 'GET' && req.url === '/log') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ armed, log }));
        } else {
          res.writeHead(404);
          res.end();
        }
      });
    })
    .listen(controlPort, '127.0.0.1');
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() =>
        typeof address === 'object' && address ? resolve(address.port) : reject(new Error('port')),
      );
    });
  });
const readState = async (file) => JSON.parse(await readFile(file, 'utf8'));

if (mode === 'serve') {
  const [apiUrl, appPort, controlPort] = args;
  serve(apiUrl, Number(appPort), Number(controlPort));
} else if (mode === 'start') {
  const [file] = args;
  const state = await readState(file);
  if (!state.owned || new URL(state.apiUrl).hostname !== '127.0.0.1')
    throw new Error('Owned loopback state required.');
  if (state.faultProxy) {
    console.log(`Fault proxy already recorded at ${state.faultProxy.url}.`);
  } else {
    const [appPort, controlPort] = [await freePort(), await freePort()];
    const log = openSync(path.join(state.owned.directory, 'fault-proxy.log'), 'a');
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), 'serve', state.apiUrl, String(appPort), String(controlPort)],
      { detached: true, stdio: ['ignore', log, log] },
    );
    child.unref();
    state.faultProxy = {
      url: `http://127.0.0.1:${appPort}`,
      controlUrl: `http://127.0.0.1:${controlPort}`,
      pid: child.pid,
    };
    await writeFile(file, JSON.stringify(state), { mode: 0o600 });
    console.log(`Fault proxy started at ${state.faultProxy.url}.`);
  }
} else if (mode === 'arm') {
  const [file, fault, method, pattern, ms] = args;
  const state = await readState(file);
  const response = await fetch(state.faultProxy.controlUrl + '/arm', {
    method: 'POST',
    body: JSON.stringify({ mode: fault, method, pattern, ...(ms ? { ms: Number(ms) } : {}) }),
  });
  if (response.status !== 204) throw new Error('Arm refused.');
  console.log(`Armed ${fault} for ${method} ${pattern}.`);
} else if (mode === 'log') {
  const [file] = args;
  const state = await readState(file);
  console.log(JSON.stringify(await (await fetch(state.faultProxy.controlUrl + '/log')).json()));
} else {
  throw new Error('Use serve|start|arm|log');
}
