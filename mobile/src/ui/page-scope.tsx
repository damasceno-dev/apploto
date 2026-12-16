import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';
import { Badge } from './badge';
import { AppText } from './text';

interface ScopeValue {
  readonly text?: string;
  readonly testID?: string;
  readonly title?: string;
  /** The day's close status, shown as its badge beside the text. */
  readonly closeStatus?: string;
}

const PageScopeValue = createContext<ScopeValue | null>(null);
const PageScopeUpdate = createContext<((value: ScopeValue | null) => void) | null>(null);

export function PageScopeProvider({ children }: { children: ReactNode }) {
  const [scope, setScope] = useState<ScopeValue | null>(null);
  return (
    <PageScopeUpdate.Provider value={setScope}>
      <PageScopeValue.Provider value={scope}>{children}</PageScopeValue.Provider>
    </PageScopeUpdate.Provider>
  );
}

export function usePageScope(text?: string, testID?: string, title?: string, closeStatus?: string) {
  const update = useContext(PageScopeUpdate);
  useLayoutEffect(() => {
    if (!update) return;
    update({ text, testID, title, closeStatus });
    return () => update(null);
  }, [update, text, testID, title, closeStatus]);
  return update !== null;
}

export function usePageScopeValue() {
  return useContext(PageScopeValue);
}

/**
 * What a screen's content covers (account and period, employee and month, state), read in the page
 * header. Without a header around it (an isolated surface), the same text stays in place.
 */
export function PageScope({
  text,
  testID,
  closeStatus,
}: {
  readonly text: string;
  readonly testID?: string;
  readonly closeStatus?: string;
}) {
  return usePageScope(text, testID, undefined, closeStatus) ? null : (
    <>
      <AppText variant="helper" tone="secondary" testID={testID}>
        {text}
      </AppText>
      {closeStatus ? (
        <Badge kind="status" domain="daily-close-status" value={closeStatus} context="Situação" />
      ) : null}
    </>
  );
}
