import { afterEach, expect, test, vi } from 'vitest';
import { forwardVisitor } from '@/server/session/backend';

afterEach(() => vi.unstubAllEnvs());

test.each([
  ['1', '192.0.2.1', '192.0.2.1'],
  ['1', '2001:db8::1', '2001:db8::1'],
  ['1', '', null],
  ['1', 'fe80::1%eth0', null],
  ['1', '127.0.0.1, 10.0.0.1', null],
  ['1', 'example.invalid', null],
  ['0', '192.0.2.1', null],
] as const)('visitor flag %s and peer "%s"', (flag, peer, expected) => {
  vi.stubEnv('LOTO_CADDY_VISITOR', flag);
  const source = new Headers({ 'x-forwarded-for': '203.0.113.1' });
  if (peer) source.set('x-loto-visitor', peer);
  const target = new Headers({ 'x-forwarded-for': '203.0.113.2' });
  forwardVisitor(source, target);
  expect(target.get('x-forwarded-for')).toBe(expected);
});
