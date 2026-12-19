'use client';

import type { ReactNode } from 'react';
import { OperationalNavigation } from '@/components/operations/operational-navigation';
import { ManagementOnly } from '@/components/reports/report-kit';
import { ToastProvider } from '@/components/ui/toast';
import type { WorkMode } from '@/lib/destinations';
import { Accounts } from './accounts';
import { Assignments } from './assignments';
import { Categories } from './categories';
import { Clients } from './clients';
import { Holidays } from './holidays';
import { Members } from './members';
import { Operators } from './operators';
import { Products } from './products';
import { Settings } from './settings';
import { AddEmployee } from '@/components/team/add-employee';
import { Offboard } from '@/components/team/offboard';

const screens: Readonly<Record<string, (today: string) => ReactNode>> = {
  operators: (today) => <Operators today={today} />,
  assignments: () => <Assignments />,
  accounts: () => <Accounts />,
  categories: (today) => <Categories today={today} />,
  products: () => <Products />,
  holidays: (today) => <Holidays today={today} />,
  settings: (today) => <Settings today={today} />,
  members: () => <Members />,
  'employee-new': () => <AddEmployee />,
  offboard: () => <Offboard />,
  'offboard-member': () => <Offboard />,
};
/** The administration destinations (Web M10). Clientes is the one open to every role. */
export const adminKeys: ReadonlySet<string> = new Set(['clients', ...Object.keys(screens)]);

/**
 * The caller keys this by session scope: a role or branch change mounts it again, so open dialogs
 * close and answers of the previous scope land nowhere.
 */
export function AdminSurface({
  screen,
  mode,
  today,
}: {
  readonly screen: string;
  readonly mode: WorkMode;
  readonly today: string;
}) {
  return (
    <OperationalNavigation mode={mode}>
      <ToastProvider>
        <div className="flex flex-col gap-stack-lg">
          {screen === 'clients' ? (
            <Clients />
          ) : (
            <ManagementOnly>{screens[screen]?.(today)}</ManagementOnly>
          )}
        </div>
      </ToastProvider>
    </OperationalNavigation>
  );
}
