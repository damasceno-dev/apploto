import type { FullConfig } from '@playwright/test';
import { stateEnv, startStack, stopStack, readState } from './stack';
import { sourceIdentity } from './source-identity';

export default async function globalSetup(config: FullConfig) {
  // `pnpm --filter @loto/web e2e:stack start` keeps a stack between runs; reuse it when given.
  if (process.env[stateEnv]) {
    process.env.LOTO_WEB_E2E_REUSED = '1';
  } else {
    try {
      await startStack();
    } catch (error) {
      // Remove whatever this run already started before reporting the failure.
      await stopStack();
      throw error;
    }
  }
  const state = await readState();
  const identity = await sourceIdentity();
  if (
    state.build &&
    (state.build.sourceSha256 !== identity.sourceSha256 ||
      state.build.contractSha256 !== identity.contractSha256)
  )
    throw new Error(
      'The owned stack was built from different source. Rebuild before running browser proofs.',
    );
  // Playwright's JSON reporter serializes this run's actual FullConfig metadata.
  // A new stack's identity alone cannot authenticate an older passing report.
  config.metadata.operationalBuild = state.build ?? null;
}
