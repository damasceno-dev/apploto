import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ e2eFixtures: false }));
vi.mock('@/config/server-env', () => ({ serverEnv: env }));

const { googleProvider } = await import('@/server/account/google-provider');

describe('Continuar com Google availability', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    env.e2eFixtures = false;
  });

  it('is absent without a configured web client id', () => {
    vi.stubEnv('LOTO_GOOGLE_CLIENT_ID', '');
    expect(googleProvider()).toBeNull();
    vi.stubEnv('LOTO_GOOGLE_CLIENT_ID', 'not-a-google-client');
    expect(googleProvider()).toBeNull();
  });

  it('offers Google Identity Services with a configured client id', () => {
    vi.stubEnv('LOTO_GOOGLE_CLIENT_ID', ' 123-abc.apps.googleusercontent.com ');
    expect(googleProvider()).toEqual({
      kind: 'gis',
      clientId: '123-abc.apps.googleusercontent.com',
    });
  });

  it('uses only the signed fixture source in end-to-end builds', () => {
    env.e2eFixtures = true;
    vi.stubEnv('LOTO_GOOGLE_CLIENT_ID', '123-abc.apps.googleusercontent.com');
    expect(googleProvider()).toEqual({ kind: 'fixture' });
  });
});
