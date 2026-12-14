import { readApiConfiguration } from '@/config/api';

export function accountProviderFixture() {
  if (!__DEV__ || process.env.EXPO_PUBLIC_NATIVE_ACCOUNT_PROOF !== '1') return null;
  const host = process.env.EXPO_PUBLIC_NATIVE_ACCOUNT_PROVIDER_URL;
  if (
    !host ||
    !/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(host) ||
    !/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(readApiConfiguration())
  )
    return null;
  return {
    configured: () => true,
    async authorize(nonce: string) {
      const response = await fetch(host + '/__lotero-account-provider-fixture', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nonce }),
      });
      if (!response.ok) return { kind: 'unavailable' as const };
      const result: { kind?: string; idToken?: string } = await response.json();
      return result.kind === 'authorized' && result.idToken
        ? { kind: 'authorized' as const, idToken: result.idToken }
        : result.kind === 'cancelled'
          ? { kind: 'cancelled' as const }
          : { kind: 'failed' as const };
    },
  };
}
