import Constants from 'expo-constants';

/** The build profile `app.config.ts` resolved at build time (`LOTO_APP_ENV`, mobile M12). */
export type AppEnvironment = 'development' | 'staging' | 'production';

const environmentLabels: Record<AppEnvironment, string> = {
  development: 'Desenvolvimento',
  staging: 'Homologação',
  production: 'Produção',
};

interface ReleaseExtra {
  readonly appEnv?: unknown;
  readonly buildNumber?: unknown;
}

/** What support needs to identify the installed app: version, build and environment. */
export interface ReleaseIdentity {
  readonly version: string;
  readonly build: string | null;
  readonly environment: AppEnvironment;
}

export function releaseIdentity(
  config:
    | { readonly version?: string; readonly extra?: ReleaseExtra }
    | null
    | undefined = Constants.expoConfig as never,
): ReleaseIdentity {
  const extra = config?.extra ?? {};
  const environment =
    extra.appEnv === 'staging' || extra.appEnv === 'production' ? extra.appEnv : 'development';
  return {
    version: typeof config?.version === 'string' && config.version ? config.version : '—',
    build:
      typeof extra.buildNumber === 'string' && /^\d{1,9}$/.test(extra.buildNumber)
        ? extra.buildNumber
        : null,
    environment,
  };
}

/** **Versão 1.2.0 (34) · Produção** — the label support asks for. */
export function releaseLabel(identity: ReleaseIdentity = releaseIdentity()): string {
  return `Versão ${identity.version}${identity.build ? ` (${identity.build})` : ''} · ${environmentLabels[identity.environment]}`;
}
