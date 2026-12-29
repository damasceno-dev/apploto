import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

// Web M2 end-to-end suite against the real local stack started by `e2e/global-setup.ts`.
// It drives the installed Google Chrome (`channel: 'chrome'`): no browser download.
export default defineConfig({
  outputDir: mkdtempSync(path.join(tmpdir(), 'loto-web-e2e-results-')),
  testDir: 'e2e',
  testMatch: '*.spec.ts',
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  // One worker: the API keeps one active refresh token per user, so parallel tests would end each
  // other's sessions by design.
  workers: 1,
  fullyParallel: false,
  projects: [
    {
      name: 'regressions',
      testIgnore: [
        'operations*.spec.ts',
        'reports*.spec.ts',
        'time*.spec.ts',
        'admin*.spec.ts',
        'account*.spec.ts',
        'contracts*.spec.ts',
        'privacy*.spec.ts',
      ],
    },
    { name: 'operations', testMatch: 'operations*.spec.ts', dependencies: ['regressions'] },
    { name: 'reports', testMatch: 'reports*.spec.ts', dependencies: ['operations'] },
    { name: 'time', testMatch: 'time*.spec.ts', dependencies: ['reports'] },
    { name: 'admin', testMatch: 'admin*.spec.ts', dependencies: ['time'] },
    { name: 'account', testMatch: 'account*.spec.ts', dependencies: ['admin'] },
    { name: 'privacy', testMatch: 'privacy*.spec.ts', dependencies: ['contracts'] },
    { name: 'contracts', testMatch: 'contracts*.spec.ts', dependencies: ['account'] },
  ],
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: process.env.PLAYWRIGHT_JSON_OUTPUT_FILE ? [['list'], ['json']] : [['list']],
  use: {
    actionTimeout: 15_000,
    channel: 'chrome',
    headless: true,
    trace: process.env.LOTO_WEB_E2E_CAPTURE === '1' ? 'on' : 'retain-on-failure',
  },
});
