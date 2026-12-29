import assert from 'node:assert/strict';
import { fileDigest } from './native-account-proof.mjs';

const proxySource = new URL('./native-fault-proxy.mjs', import.meta.url);

export async function proxyIdentity(state) {
  const { url, controlUrl } = state.faultProxy ?? {};
  assert.ok(url && controlUrl, 'Start the owned native fault proxy first.');
  for (const address of [url, controlUrl])
    assert.equal(new URL(address).hostname, '127.0.0.1', 'Owned loopback proxy required.');
  const response = await fetch(controlUrl + '/identity');
  assert.equal(response.status, 200);
  const { sha256 } = await response.json();
  assert.equal(sha256, fileDigest(proxySource), 'Running fault proxy is stale.');
  return sha256;
}

export function accountTransport(state, platform) {
  assert.ok(['ios', 'android'].includes(platform));
  const control = state.faultProxy.controlUrl;
  const since = new Date().toISOString();
  return {
    async arm(mode, method, pattern, count = 1, ms, after, waitMs) {
      const response = await fetch(control + '/arm', {
        method: 'POST',
        body: JSON.stringify({ client: platform, mode, method, pattern, count, ms, after, waitMs }),
      });
      assert.equal(response.status, 204);
    },
    async disarm() {
      const response = await fetch(control + '/disarm', { method: 'POST' });
      assert.equal(response.status, 204);
    },
    async requests() {
      const query = new URLSearchParams({ client: platform, since });
      const response = await fetch(control + '/requests?' + query);
      assert.equal(response.status, 200);
      return response.json();
    },
  };
}
