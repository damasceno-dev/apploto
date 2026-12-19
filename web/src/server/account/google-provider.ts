import 'server-only';
import { serverEnv } from '@/config/server-env';
import type { GoogleProvider } from '@/client/account/google';

/**
 * The Google option this deployment offers. A web client id comes from `LOTO_GOOGLE_CLIENT_ID` at
 * run time; without one the button is not drawn. End-to-end builds use the signed fixture source
 * instead, which only a browser test can answer and only the fixture API host accepts.
 */
export function googleProvider(): GoogleProvider {
  if (serverEnv.e2eFixtures) return { kind: 'fixture' };
  const clientId = process.env.LOTO_GOOGLE_CLIENT_ID?.trim() ?? '';
  return /^[\w.-]{1,200}\.apps\.googleusercontent\.com$/.test(clientId)
    ? { kind: 'gis', clientId }
    : null;
}
