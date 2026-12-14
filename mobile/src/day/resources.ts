import { getBranchUsers, getOperatorOperatorId, getSessionSessionId } from '@loto/api';
import type { SessionEngine } from '@/session/engine';
import { matchDestination } from '@/shell/policy';
import { validateTimeResource } from '@/time/resources';
import { validateLedgerResource } from '@/ledger/resources';
import { validateManagerResource } from '@/manager/resources';
import { validateReportResource } from '@/reports/resources';
/**
 * Fresh validation of an M5 resource origin/intent: the exact session must still be readable in
 * this branch by the current caller (server scope/role), and only then may navigation restore it.
 * A stored id, URL or mode never grants access.
 */
export async function validateDayResource(engine: SessionEngine, path: string): Promise<boolean> {
  const snapshot = engine.getSnapshot();
  if (snapshot.status !== 'branch' || !snapshot.branch || !snapshot.clock) return false;
  const url = new URL(path, 'https://navigation.invalid');
  const destination = matchDestination(url.pathname);
  if (destination?.key !== 'close' && destination?.key !== 'correction') return false;
  try {
    const session = await getSessionSessionId(url.pathname.split('/')[2]!, {
      client: engine.client(),
    });
    return (
      session.data.branchId === snapshot.branch.id && engine.getSnapshot().scope === snapshot.scope
    );
  } catch {
    return false;
  }
}
/** A guided offboard resource can only enter under fresh management authority. */
async function validateTeamResource(engine: SessionEngine, path: string): Promise<boolean> {
  const pathname = path.split('?')[0]!;
  const destination = matchDestination(pathname);
  const { scope, branch } = engine.getSnapshot();
  if (
    !branch ||
    branch.role === 'Member' ||
    !['offboard', 'offboard-member'].includes(destination?.key ?? '')
  )
    return false;
  const id = pathname.split('/')[3]!;
  const client = engine.client();
  try {
    const accessible =
      destination?.key === 'offboard'
        ? (await getOperatorOperatorId(id, { client })).data.branchId === branch.id
        : (await getBranchUsers({ client })).data.branchUsers.some((member) => member.id === id);
    return accessible && engine.getSnapshot().scope === scope;
  } catch {
    return false;
  }
}
/** Every shipped feature-owned resource validator (M9 time, M5 sessions, M6 ledger, M7 review, M8 reports). Others stay refused. */
export async function validateResource(engine: SessionEngine, path: string): Promise<boolean> {
  return (
    (await validateTimeResource(engine, path)) ||
    (await validateTeamResource(engine, path)) ||
    (await validateDayResource(engine, path)) ||
    (await validateLedgerResource(engine, path)) ||
    (await validateManagerResource(engine, path)) ||
    (await validateReportResource(engine, path))
  );
}
