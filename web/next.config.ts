import { errorStore } from './src/config/error-tracking.ts';
import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

// End-to-end builds add the technical fixtures (`page.e2e.tsx`) in their own output directory, so
// an ordinary production build never contains them. The component gallery (`page.styleguide.tsx`,
// Web M3) exists in `next dev` and in an explicitly requested gallery build (its own directory,
// used by the gallery's browser tests); an ordinary production build has no gallery route at all.
const e2eFixtures = process.env.LOTO_WEB_E2E_FIXTURES === '1';
const styleguideBuild = process.env.LOTO_WEB_STYLEGUIDE === '1';

export default function config(phase: string): NextConfig {
  const isDev = phase === PHASE_DEVELOPMENT_SERVER;
  const styleguide = styleguideBuild || isDev;
  // Google Identity Services loads its script, style, requests and button frame from this path only.
  const google = 'https://accounts.google.com/gsi/';
  const store = errorStore(process.env.WEB_SENTRY_DSN);
  const receiver = store ? ` ${new URL(store).origin}` : '';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' ${google}client${isDev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'unsafe-inline' ${google}style`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${google}${receiver}${isDev ? ' ws: wss:' : ''}`,
    `frame-src 'self' blob: ${google}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  return {
    env: {
      NEXT_PUBLIC_LOTO_ERROR_STORE: store,
      NEXT_PUBLIC_LOTO_RELEASE: process.env.LOTO_RELEASE_TAG || 'local',
      NEXT_PUBLIC_LOTO_ENVIRONMENT: process.env.ASPNETCORE_ENVIRONMENT || 'Production',
    },
    transpilePackages: ['@loto/api', '@loto/core'],
    turbopack: {
      resolveAlias: {
        // Shared's dev peer is tooling-only; every client hook must see the app's context.
        '@tanstack/react-query': './node_modules/@tanstack/react-query',
      },
    },
    reactStrictMode: true,
    experimental: { proxyClientMaxBodySize: 100_000_000 },
    typedRoutes: true,
    pageExtensions: [
      ...(e2eFixtures ? ['e2e.tsx'] : []),
      ...(styleguide ? ['styleguide.tsx'] : []),
      'tsx',
      'ts',
    ],
    distDir: e2eFixtures ? '.next-e2e' : styleguideBuild ? '.next-styleguide' : '.next',
    // Preserve the repository-owned AGENTS.md rather than appending generated instructions.
    agentRules: false,
    async headers() {
      return [
        {
          source: '/:path*',
          headers: [
            { key: 'Content-Security-Policy', value: csp },
            { key: 'X-Frame-Options', value: 'DENY' },
            { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          ],
        },
        {
          source: '/:path*',
          has: [{ type: 'header', key: 'x-forwarded-proto', value: 'https' }],
          headers: [
            {
              key: 'Strict-Transport-Security',
              value: 'max-age=31536000; includeSubDomains',
            },
          ],
        },
      ];
    },
  };
}
