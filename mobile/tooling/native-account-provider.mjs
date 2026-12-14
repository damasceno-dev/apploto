import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { loadState } from './native-report-lib.mjs';

const [statePath, portValue] = process.argv.slice(2);
const state = await loadState(statePath);
const port = Number(portValue);
if (
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535 ||
  !/^[a-f0-9]{64}$/.test(state.accountFixtureKey ?? '') ||
  (await stat(state.owned.directory)).mode & 0o077
)
  throw new Error('Owned private account proof state and explicit provider port required.');

const modes = new Set([
  'success',
  'cancel',
  'failure',
  'nonce',
  'audience',
  'expired',
  'unverified',
]);
const planPath = path.join(state.owned.directory, 'account-provider-plan.json');

const claimsFor = ({ email, mode, nonce }) => ({
  Audience: mode === 'audience' ? 'wrong-lotero-native-fixture' : 'lotero-native-fixture',
  Expiry: Math.floor(Date.now() / 1000) + (mode === 'expired' ? -1 : 120),
  Email: email,
  Subject: email,
  Nonce: mode === 'nonce' ? 'A'.repeat(43) : nonce,
  Verified: mode !== 'unverified',
});

createServer(async (request, response) => {
  function reply(status, body) {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(body));
  }
  if (request.url !== '/__lotero-account-provider-fixture' || request.method !== 'POST')
    return reply(404, {});
  try {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 200) return reply(400, {});
    }
    const { nonce } = JSON.parse(body);
    const { email, mode, until } = JSON.parse(await readFile(planPath, 'utf8'));
    if (
      !/^[A-Za-z0-9_-]{43}$/.test(nonce) ||
      !modes.has(mode) ||
      !/^m11-[a-z0-9-]+@example\.invalid$/.test(email) ||
      until < Date.now() ||
      until > Date.now() + 10 * 60_000
    )
      return reply(409, {});
    if (mode === 'cancel') return reply(200, { kind: 'cancelled' });
    if (mode === 'failure') return reply(200, { kind: 'failed' });
    const encoded = Buffer.from(JSON.stringify(claimsFor({ email, mode, nonce }))).toString(
      'base64url',
    );
    const signature = createHmac('sha256', Buffer.from(state.accountFixtureKey, 'hex'))
      .update(encoded)
      .digest('base64url');
    return reply(200, { kind: 'authorized', idToken: `loto-native-test.${encoded}.${signature}` });
  } catch {
    return reply(400, {});
  }
}).listen(port, '127.0.0.1', () =>
  console.log(`Owned account provider fixture listening on port ${port}`),
);
