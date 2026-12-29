import type { ExpoConfig } from 'expo/config';
import { apiUrlProblem } from './src/config/api.ts';

// Build profiles (Mobile M12.1): `LOTO_APP_ENV` picks development (default), staging or production.
// A release profile takes its identifiers, link host and API address from configuration and fails
// the build with the list of what is missing; nothing falls back to the development placeholders.
type AppEnv = 'development' | 'staging' | 'production';
const envName = process.env.LOTO_APP_ENV ?? 'development';
if (!['development', 'staging', 'production'].includes(envName))
  throw new Error(
    `LOTO_APP_ENV deve ser development, staging ou production (recebido: ${envName}).`,
  );
const appEnv = envName as AppEnv;
const release = appEnv !== 'development';

const hostPattern = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/;
const host = process.env.EXPO_PUBLIC_ACCOUNT_LINK_HOST;
const accountLinkHost = host && hostPattern.test(host) ? host : undefined;

const appIdPattern = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9_]*){2,}$/;
const configuredId = process.env.LOTO_APP_ID;
const buildNumber = process.env.LOTO_BUILD_NUMBER ?? '1';
const version = process.env.LOTO_APP_VERSION ?? '0.0.0';

/**
 * Staging and production never share an identity (Mobile M12.1/M12.2 tables): staging uses the
 * `.staging` identifier, the `staging.` link host and the `api-staging.` API; production uses none.
 */
function environmentProblems(api: string): string[] {
  const problems: string[] = [];
  let apiHost = '';
  try {
    apiHost = new URL(api).hostname;
  } catch {
    return problems;
  }
  const staging = appEnv === 'staging';
  const stagingId = !!configuredId && configuredId.endsWith('.staging');
  const stagingHost = !!accountLinkHost && accountLinkHost.startsWith('staging.');
  const stagingApi = apiHost.startsWith('api-staging.');
  if (configuredId && staging !== stagingId)
    problems.push(
      staging
        ? 'LOTO_APP_ID de staging termina em .staging'
        : 'LOTO_APP_ID de produção não termina em .staging',
    );
  if (configuredId && !staging && /\.dev$/.test(configuredId))
    problems.push('LOTO_APP_ID de produção não termina em .dev');
  if (accountLinkHost && staging !== stagingHost)
    problems.push(
      staging
        ? 'EXPO_PUBLIC_ACCOUNT_LINK_HOST de staging começa com staging.'
        : 'EXPO_PUBLIC_ACCOUNT_LINK_HOST de produção não começa com staging.',
    );
  if (staging !== stagingApi)
    problems.push(
      staging
        ? 'EXPO_PUBLIC_API_BASE_URL de staging usa o host api-staging.'
        : 'EXPO_PUBLIC_API_BASE_URL de produção não usa o host api-staging.',
    );
  return problems;
}

function releaseProblems(): string[] {
  const problems: string[] = [];
  if (!configuredId || !appIdPattern.test(configuredId))
    problems.push('LOTO_APP_ID (identificador do app, ex.: br.com.dominio.lotero)');
  else if (configuredId.startsWith('com.example.'))
    problems.push('LOTO_APP_ID não pode usar o identificador de desenvolvimento');
  if (!accountLinkHost)
    problems.push('EXPO_PUBLIC_ACCOUNT_LINK_HOST (domínio dos links de convite)');
  const api = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  // The same rule the running app applies, so a build never passes with an address it refuses.
  const apiProblem = apiUrlProblem(api, false);
  if (apiProblem) problems.push(`EXPO_PUBLIC_API_BASE_URL (endereço HTTPS da API): ${apiProblem}`);
  problems.push(...environmentProblems(api));
  if (!/^\d{1,9}$/.test(buildNumber)) problems.push('LOTO_BUILD_NUMBER (número inteiro)');
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push('LOTO_APP_VERSION (versão x.y.z)');
  return problems;
}
if (release) {
  const problems = releaseProblems();
  if (problems.length)
    throw new Error(`Configuração do perfil ${appEnv} incompleta. Defina: ${problems.join('; ')}.`);
}
// A disposable proof build (native proof N08: a complete release profile on a simulator or emulator)
// installs under its own owned id, so it never shares an identifier with a real or store build. The
// release configuration is still required and checked above; only the installed id differs.
const proofId = process.env.LOTO_NATIVE_APP_ID;
const appId =
  proofId && /^com\.example\.lotero\.nativeproof\.[a-z0-9]+$/.test(proofId)
    ? proofId
    : release
      ? configuredId!
      : 'com.example.lotero.development';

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

// Over-the-air rule (Mobile M12.4): an update reaches only binaries with the same native fingerprint
// (`runtimeVersion` policy), so any native change needs a store release. Updates stay off unless a
// release profile names an update URL; development builds never take one.
const updatesUrl = process.env.LOTO_UPDATES_URL;
const updates =
  release && updatesUrl && /^https:\/\//.test(updatesUrl)
    ? {
        enabled: true,
        url: updatesUrl,
        checkAutomatically: 'ON_LOAD' as const,
        fallbackToCacheTimeout: 0,
        requestHeaders: { 'expo-channel-name': appEnv },
      }
    : { enabled: false };

const config: ExpoConfig = {
  // One name on every profile: it names the native targets (a staging name broke the iOS prebuild);
  // the environment shows in the app's version label.
  name: 'Lotero',
  slug: 'lotero',
  platforms: ['ios', 'android'],
  scheme: 'lotero',
  version,
  runtimeVersion: { policy: 'fingerprint' },
  updates,
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: appId,
    buildNumber,
    infoPlist: iosGoogle,
    ...(accountLinkHost ? { associatedDomains: [`applinks:${accountLinkHost}`] } : {}),
  },
  android: {
    package: appId,
    versionCode: Number(buildNumber),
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
  extra: { accountLinkHost, appEnv, buildNumber },
  experiments: { typedRoutes: true },
};

export default config;
