import { destinations, canEnter, type DestinationKey } from '@/shell/policy';
import { sessionGate } from '@/session/gate';
import { useSession } from '@/session/provider';
import { Notice, Skeleton } from '@/ui';
import { ReportsGate, useReportsScopeTeardown } from './common';
import { ChequesReport } from './cheques';
import { DashboardReport } from './dashboard';
import { FiadoAgingReport, FiadoBalanceReport } from './fiado';
import { LedgerReport } from './ledger';
import { MonthCloseReport } from './month-close';
import { MonthFinancialReport } from './month-financial';
import { UpcomingReport } from './upcoming';
import { VarianceReport } from './variance';
import { FinancialResultReport, PersonalDifferencesReport } from './result';
import { MovementScreen } from '@/banking/movement';
import { ReceiptScreen } from '@/banking/receipt';
import { SettlementScreen } from '@/banking/settlement';
import { StatementScreen } from '@/banking/statement';
import { PayConfigScreen } from '@/people/config';
import { SpecialDrawsScreen } from '@/people/draws';
import { HourBankScreen } from '@/people/hour-bank';
import { StatementScreen as EmployeeStatementScreen } from '@/people/statement';

const surfaces = [
  'dashboard',
  'ledger',
  'fiado',
  'aging',
  'cheques',
  'receivables',
  'variance',
  'month-close',
  'month-financial',
  'result',
  'personal-differences',
  'bank-statement',
  'bank-receipt',
  'card-settlement',
  'bank-movement',
  'employee-statement',
  'hour-bank',
  'pay-config',
  'special-draws',
] as const;
export type ReportSurfaceKey = (typeof surfaces)[number];
/** The Mobile M8 report and banking destinations (Manager/Admin, Gestão). */
export function isReportSurface(key: DestinationKey): key is ReportSurfaceKey {
  return (surfaces as readonly string[]).includes(key);
}
export function ReportSurface({
  destination,
  preserveVerifiedView = false,
}: {
  destination: ReportSurfaceKey;
  preserveVerifiedView?: boolean;
}) {
  const { snapshot } = useSession();
  useReportsScopeTeardown();
  if (
    (!preserveVerifiedView && sessionGate(snapshot, 'branch') !== 'allow') ||
    !snapshot.clock ||
    !snapshot.branch
  )
    return <Skeleton />;
  // The shell guarded the route; the surface re-checks the role before any read or command.
  const entry = destinations.find((d) => d.key === destination);
  if (!entry || !canEnter(entry, snapshot.branch.role))
    return <Notice kind="danger" title="Seu perfil não tem acesso a este destino." />;
  return (
    <ReportsGate>
      {destination === 'dashboard' ? (
        <DashboardReport />
      ) : destination === 'result' ? (
        <FinancialResultReport />
      ) : destination === 'personal-differences' ? (
        <PersonalDifferencesReport />
      ) : destination === 'bank-statement' ? (
        <StatementScreen />
      ) : destination === 'bank-receipt' ? (
        <ReceiptScreen />
      ) : destination === 'card-settlement' ? (
        <SettlementScreen />
      ) : destination === 'bank-movement' ? (
        <MovementScreen />
      ) : destination === 'employee-statement' ? (
        <EmployeeStatementScreen />
      ) : destination === 'hour-bank' ? (
        <HourBankScreen />
      ) : destination === 'pay-config' ? (
        <PayConfigScreen />
      ) : destination === 'special-draws' ? (
        <SpecialDrawsScreen />
      ) : destination === 'receivables' ? (
        <UpcomingReport />
      ) : destination === 'month-financial' ? (
        <MonthFinancialReport />
      ) : destination === 'ledger' ? (
        <LedgerReport />
      ) : destination === 'fiado' ? (
        <FiadoBalanceReport />
      ) : destination === 'aging' ? (
        <FiadoAgingReport />
      ) : destination === 'cheques' ? (
        <ChequesReport />
      ) : destination === 'variance' ? (
        <VarianceReport />
      ) : (
        <MonthCloseReport />
      )}
    </ReportsGate>
  );
}
