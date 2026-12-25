'use client';

import { useSearchParams, usePathname } from 'next/navigation';
import type { ResponseSelfContextJson } from '@loto/api';
import { useSession } from '@/client/session/session-provider';
import { Notice } from '@/components/ui/notice';
import { parseBranchPath } from '@/lib/branch-route';
import { OperationalNavigation } from './operational-navigation';
import type { WorkMode, Destination } from '@/lib/destinations';
import { OperatorDay, SessionOpen } from './operator-day';
import { SessionClose } from './session-close';
import { TransactionLedger, TransactionCreate, TransactionDetail } from './transaction-ledger';
import { ChequePlanCreate, ChequePlan } from './cheque-plan';
import { BankingWorkspace } from './banking-workspace';
import { BankReceipt } from './bank-receipt';
import { ManagerQueue } from './manager-queue';
import { PastShiftDeclare, PastShiftRearrange } from './past-shift';
import { ClientStatements, ClientStatement, CounterTransfer } from './client-statement';
import { ReportContent, reportKeys } from '@/components/reports/report-surface';
import { TimeContent, timeKeys } from '@/components/time/time-surface';

export const operationalKeys = new Set([
  'today',
  'open',
  'close',
  'correction',
  'transactions',
  'create',
  'edit',
  'queue',
  'approval',
  'past-shift',
  'past-shift-move',
  'clients',
  'statement',
  'payment',
  'safe-deposit',
  'plan-new',
  'plan',
  'banking',
  'bank-receipt',
  ...reportKeys,
  ...timeKeys,
]);

function OperationalContent({
  entry,
  today,
  self,
  mode,
}: {
  entry: Destination;
  today: string;
  self: ResponseSelfContextJson | null;
  mode?: WorkMode;
}) {
  const params = useSearchParams();
  const pathname = usePathname();
  const { snapshot } = useSession();
  const parts = parseBranchPath(pathname)?.rest.split('/') ?? [];
  const id = parts.find((part) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part)) ?? '';
  if (
    (entry.key === 'queue' ||
      entry.key === 'approval' ||
      entry.key === 'past-shift' ||
      entry.key === 'past-shift-move') &&
    snapshot.branch?.role !== 'Manager' &&
    snapshot.branch?.role !== 'Admin'
  )
    return <Notice kind="neutral" title="Seu perfil não permite acessar esta página." />;
  if (reportKeys.has(entry.key)) return <ReportContent entry={entry} today={today} />;
  if (timeKeys.has(entry.key)) return <TimeContent entry={entry} today={today} self={self} />;
  switch (entry.key) {
    case 'past-shift':
      return (
        <PastShiftDeclare
          today={today}
          initialDate={params.get('data')}
          initialAccountId={params.get('conta')}
        />
      );
    case 'past-shift-move':
      return <PastShiftRearrange id={id} today={today} />;
    case 'plan-new':
      return <ChequePlanCreate today={today} />;
    case 'plan':
      return <ChequePlan id={id} today={today} />;
    case 'banking':
      return <BankingWorkspace today={today} />;
    case 'bank-receipt':
      return <BankReceipt id={id} today={today} />;
    case 'clients':
      return <ClientStatements />;
    case 'statement':
      return <ClientStatement id={id} />;
    case 'payment':
      return <CounterTransfer today={today} clientId={id} />;
    case 'safe-deposit':
      return <CounterTransfer today={today} safe />;
    case 'today':
      return <OperatorDay today={today} self={self} />;
    case 'open':
      return <SessionOpen self={self} requestedAccount={params.get('conta') ?? ''} />;
    case 'close':
    case 'correction':
      return <SessionClose id={id} today={today} />;
    case 'approval':
      return <SessionClose id={id} today={today} approval />;
    case 'transactions':
      return (
        <TransactionLedger
          today={today}
          mode={mode}
          initial={new URLSearchParams(params.toString())}
        />
      );
    case 'create':
      return <TransactionCreate today={today} accountId={params.get('conta') ?? ''} />;
    case 'edit':
      return <TransactionDetail id={id} today={today} />;
    case 'queue':
      return (
        <ManagerQueue
          today={today}
          selectedDate={params.get('data') ?? today}
          selectedPerson={params.get('pessoa') ?? ''}
        />
      );
    default:
      return null;
  }
}

export function OperationalSurface(props: {
  entry: Destination;
  today: string;
  self: ResponseSelfContextJson | null;
  mode?: WorkMode;
}) {
  const { snapshot } = useSession();
  return (
    <OperationalNavigation
      mode={props.mode ?? (snapshot.branch?.role === 'Member' ? 'shift' : 'management')}
    >
      <OperationalContent {...props} />
    </OperationalNavigation>
  );
}
