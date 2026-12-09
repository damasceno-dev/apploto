import { useCallback, useEffect, useState } from 'react';
import { useSession } from '@/session/provider';
import type { StorageScope } from '@/storage/scoped';
import { inOrder } from '@/storage/in-order';
import { isWorkstationChoice, type WorkstationChoice } from './contracts';

/**
 * "Em qual caixa você vai operar hoje?" — kept per verified identity (UserId + canonical-email
 * hash), branch, device and branch-local day. It is presentation only: it never grants a cashbox,
 * and a choice from another day or for a cashbox no longer granted is ignored and removed.
 */
const keyOf = (scope: StorageScope) =>
  `loto.workstation.v1:${scope.userId}:${scope.emailKey}:${scope.branchId}`;
export function useWorkstationChoice(today: string) {
  const { store, snapshot } = useSession();
  const [state, setState] = useState<{
    readonly status: 'loading' | 'ready';
    readonly choice: WorkstationChoice | null;
    readonly problem: string | null;
    readonly scope: number;
    readonly today: string;
  }>({ status: 'loading', choice: null, problem: null, scope: snapshot.scope, today });
  useEffect(() => {
    let active = true;
    // Reads, choices and clears run in the order asked: an earlier choice never lands after a later
    // one, and a read sees the last one asked. Each acts only in the session scope it was asked in
    // (`store.scope`): one that waited while the branch changed touches nothing of the new branch.
    const asked = snapshot.scope;
    void inOrder(store.storage, 'loto.workstation', async () => {
      const scope = await store.scope(asked);
      const raw = await store.storage.getItem(keyOf(scope));
      store.assert(scope);
      let choice: WorkstationChoice | null = null;
      try {
        const parsed: unknown = raw === null ? null : JSON.parse(raw);
        choice = isWorkstationChoice(parsed) && parsed.date === today ? parsed : null;
      } catch {
        choice = null;
      }
      // The next branch-local day (server clock) clears the choice.
      if (raw !== null && !choice) await store.storage.removeItem(keyOf(scope));
      if (active)
        setState({ status: 'ready', choice, problem: null, scope: scope.generation, today });
    }).catch(() => {
      if (active)
        setState({
          status: 'ready',
          choice: null,
          problem: 'Não foi possível ler a escolha de caixa guardada neste dispositivo.',
          scope: snapshot.scope,
          today,
        });
    });
    return () => {
      active = false;
    };
  }, [store, today, snapshot.scope]);
  const choose = useCallback(
    async (accountId: string) => {
      const choice: WorkstationChoice = { v: 1, date: today, accountId };
      const asked = snapshot.scope;
      setState((s) => ({ ...s, choice, problem: null }));
      try {
        await inOrder(store.storage, 'loto.workstation', async () => {
          const scope = await store.scope(asked);
          await store.storage.setItem(keyOf(scope), JSON.stringify(choice));
          store.assert(scope);
        });
      } catch {
        setState((s) => ({
          ...s,
          problem: 'Não foi possível guardar a escolha de caixa neste dispositivo.',
        }));
      }
    },
    [store, today, snapshot.scope],
  );
  const clear = useCallback(async () => {
    const asked = snapshot.scope;
    setState((s) => ({ ...s, choice: null }));
    try {
      await inOrder(store.storage, 'loto.workstation', async () => {
        const scope = await store.scope(asked);
        await store.storage.removeItem(keyOf(scope));
      });
    } catch {
      /* The in-memory choice is already cleared; a stale device copy is ignored by date. */
    }
  }, [store, snapshot.scope]);
  const current = state.scope === snapshot.scope && state.today === today;
  return {
    status: current ? state.status : ('loading' as const),
    choice: current ? state.choice : null,
    problem: current ? state.problem : null,
    choose,
    clear,
  };
}
