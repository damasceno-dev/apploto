import type { ExpoConfig } from 'expo/config';
const host = process.env.EXPO_PUBLIC_ACCOUNT_LINK_HOST;
const accountLinkHost =
  host && /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ? host : undefined;

const iosGoogleId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
const googleServerId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
const googleClientId = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i;
const iosGoogle =
  iosGoogleId &&
  googleServerId &&
  googleClientId.test(iosGoogleId) &&
  googleClientId.test(googleServerId)
    ? {
        GIDClientID: iosGoogleId,
        GIDServerClientID: googleServerId,
        CFBundleURLTypes: [{ CFBundleURLSchemes: [iosGoogleId.split('.').reverse().join('.')] }],
      }
    : {};

const config: ExpoConfig = {
  name: 'Lotero',
  slug: 'lotero',
  platforms: ['ios', 'android'],
  scheme: 'lotero',
  version: '0.0.0',
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: 'com.example.lotero.development',
    infoPlist: iosGoogle,
    ...(accountLinkHost ? { associatedDomains: [`applinks:${accountLinkHost}`] } : {}),
  },
  android: {
    package: 'com.example.lotero.development',
    ...(accountLinkHost
      ? {
          intentFilters: [
            {
              action: 'VIEW',
              autoVerify: true,
              category: ['BROWSABLE', 'DEFAULT'],
              data: ['/invitation', '/reset-password'].map((path) => ({
                scheme: 'https',
                host: accountLinkHost,
                path,
              })),
            },
          ],
        }
      : {}),
  },
  plugins: [
    'expo-router',
    ['expo-secure-store', { configureAndroidBackup: true }],
    './plugins/android-one-shot-writes',
    './plugins/ios-google-sign-in',
    './plugins/native-build-identity',
  ],
  extra: { accountLinkHost },
  experiments: { typedRoutes: true },
};

export default config;
