import type { ResponseBankMatchProposalsJson } from '@loto/api';
import type { SessionEngine } from '@/session/engine';
import type { Selection } from './contracts';

/** What was being decided over one import's proposals. */
export interface Review {
  readonly proposals: ResponseBankMatchProposalsJson;
  readonly selections: readonly Selection[];
  readonly stale: boolean;
  readonly postedOn: string;
}
/**
 * Kept in memory for this session of the app only, per session scope and import: proposals, their
 * versions and fingerprints are never written to the device, and another person, branch or role
 * never finds them. The server checks every pair again when they are confirmed.
 */
const reviews = new WeakMap<SessionEngine, { scope: number; byImport: Map<string, Review> }>();

export function reviewOf(
  engine: SessionEngine,
  scope: number,
  importId: string | null,
): Review | null {
  const kept = reviews.get(engine);
  return kept && kept.scope === scope && importId ? (kept.byImport.get(importId) ?? null) : null;
}
export function rememberReview(
  engine: SessionEngine,
  scope: number,
  importId: string | null,
  review: Review | null,
) {
  if (!importId) return;
  const known = reviews.get(engine);
  const kept = known?.scope === scope ? known : { scope, byImport: new Map<string, Review>() };
  reviews.set(engine, kept);
  if (review) kept.byImport.set(importId, review);
  else kept.byImport.delete(importId);
}
