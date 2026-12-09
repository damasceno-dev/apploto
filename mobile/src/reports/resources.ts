import { getBankReceiptReceiptId, getOperatorOperatorId } from '@loto/api';
import type { SessionEngine } from '@/session/engine';
import { managerRole } from '@/manager/contracts';
import { matchDestination } from '@/shell/policy';
import { isId } from './contracts';

/**
 * Fresh validation of an M8 resource origin/intent: the exact receipt or employee must be readable
 * now, in this branch, by a current Manager/Admin. A stored id or URL grants nothing.
 */
export async function validateReportResource(
  engine: SessionEngine,
  path: string,
): Promise<boolean> {
  const snapshot = engine.getSnapshot();
  if (snapshot.status !== 'branch' || !snapshot.branch || !snapshot.clock) return false;
  if (!managerRole(snapshot.branch.role)) return false;
  const url = new URL(path, 'https://navigation.invalid');
  const destination = matchDestination(url.pathname);
  const parts = url.pathname.split('/');
  const options = { client: engine.client() };
  try {
    switch (destination?.key) {
      case 'bank-receipt': {
        const id = parts[3];
        if (!isId(id)) return false;
        // The read is branch-scoped by the server: another branch's receipt is a 404.
        const receipt = await getBankReceiptReceiptId(id, options);
        return receipt.data.id === id && engine.getSnapshot().scope === snapshot.scope;
      }
      case 'employee-statement':
      case 'hour-bank':
      case 'pay-config': {
        const id = parts[3];
        if (!isId(id)) return false;
        const person = await getOperatorOperatorId(id, options);
        return (
          person.data.branchId === snapshot.branch.id &&
          engine.getSnapshot().scope === snapshot.scope
        );
      }
      default:
        return false;
    }
  } catch {
    return false;
  }
}
