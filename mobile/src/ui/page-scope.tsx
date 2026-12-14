import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react';

interface PageScope {
  readonly text?: string;
  readonly testID?: string;
  readonly title?: string;
}

const PageScopeValue = createContext<PageScope | null>(null);
const PageScopeUpdate = createContext<((value: PageScope | null) => void) | null>(null);

export function PageScopeProvider({ children }: { children: ReactNode }) {
  const [scope, setScope] = useState<PageScope | null>(null);
  return (
    <PageScopeUpdate.Provider value={setScope}>
      <PageScopeValue.Provider value={scope}>{children}</PageScopeValue.Provider>
    </PageScopeUpdate.Provider>
  );
}

export function usePageScope(text?: string, testID?: string, title?: string) {
  const update = useContext(PageScopeUpdate);
  useLayoutEffect(() => {
    if (!update) return;
    update({ text, testID, title });
    return () => update(null);
  }, [update, text, testID, title]);
  return update !== null;
}

export function usePageScopeValue() {
  return useContext(PageScopeValue);
}
