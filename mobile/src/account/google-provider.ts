import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

type Authorization =
  { kind: 'authorized'; idToken: string } | { kind: 'cancelled' | 'unavailable' | 'failed' };

interface NativeGoogle {
  isConfigured(clientId: string): boolean;
  authorize(clientId: string, nonce: string): Promise<Authorization>;
}

const clientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';
const native =
  Platform.OS === 'web' ? null : requireOptionalNativeModule<NativeGoogle>('LoteroGoogle');

const fixture: {
  authorize: (nonce: string) => Promise<Authorization>;
  configured: () => boolean;
} | null = __DEV__
  ? // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('../probes/account-provider-fixture').accountProviderFixture()
  : null;

export const googleProvider = fixture ?? {
  configured() {
    return (
      /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(clientId) &&
      native?.isConfigured(clientId) === true
    );
  },
  async authorize(nonce: string): Promise<Authorization> {
    return native ? native.authorize(clientId, nonce) : { kind: 'unavailable' };
  },
};
