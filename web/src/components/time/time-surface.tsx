'use client';

import type { ResponseSelfContextJson } from '@loto/api';
import type { Destination } from '@/lib/destinations';
import { OperatorSummary } from '@/components/reports/operator-summary';
import { ClockScreen } from './clock-screen';
import { TimeBalanceScreen } from './time-balance';
import { TimeManagementScreen } from './time-management';

export const timeKeys = new Set(['clock', 'my-transactions', 'my-hours', 'time', 'hours']);

export function TimeContent({
  entry,
  today,
  self,
}: {
  readonly entry: Destination;
  readonly today: string;
  readonly self: ResponseSelfContextJson | null;
}) {
  switch (entry.key) {
    case 'clock':
      return <ClockScreen today={today} self={self} />;
    case 'my-transactions':
      return <OperatorSummary own today={today} />;
    case 'my-hours':
      return <TimeBalanceScreen today={today} own />;
    case 'time':
      return <TimeManagementScreen today={today} />;
    case 'hours':
      return <TimeBalanceScreen today={today} own={false} />;
    default:
      return null;
  }
}
