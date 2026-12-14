'use client';

import { usePathname } from 'next/navigation';
import type { Destination } from '@/lib/destinations';
import { parseBranchPath } from '@/lib/branch-route';
import { Notice } from '@/components/ui/notice';
import { Overview } from './overview';
import { CashVariance, DailyLedger, FiadoAging, FiadoBalance, OpenCheques } from './ledger-reports';
import { MonthClose } from './month-close';
import { MonthlyFinancial, Upcoming } from './period-reports';
import { FinancialResult, PersonalDifferences } from './financial-result';
import { StatementVerification } from './statement-verification';
import { EmployeeStatement, Employees } from './employee-statement';
import { EmployeeHourBank } from './hour-bank';
import { SpecialDraws } from './special-draws';
import { OperatorSummary } from './operator-summary';

export const reportKeys = new Set([
  'dashboard',
  'ledger',
  'fiado',
  'aging',
  'cheques',
  'receivables',
  'variance',
  'month-close',
  'month-financial',
  'financial-result',
  'person-differences',
  'statement-verification',
  'employees',
  'employee-statement',
  'employee-hours',
  'special-draws',
  'operator-transactions',
]);

/** Year/month from a `/relatorios/…/:year/:month` path; null when out of range. */
export function parseYearMonth(rest: string): { year: number; month: number } | null {
  const match = /\/(\d{4})\/(\d{1,2})$/.exec(rest);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
  return { year, month };
}

export function ReportContent({
  entry,
  today,
}: {
  readonly entry: Destination;
  readonly today: string;
}) {
  const pathname = usePathname();
  const rest = parseBranchPath(pathname)?.rest ?? '';
  const id = rest.split('/').find((part) => /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part)) ?? '';
  switch (entry.key) {
    case 'dashboard':
      return <Overview today={today} />;
    case 'ledger':
      return <DailyLedger today={today} />;
    case 'fiado':
      return <FiadoBalance today={today} />;
    case 'aging':
      return <FiadoAging today={today} />;
    case 'cheques':
      return <OpenCheques today={today} />;
    case 'receivables':
      return <Upcoming today={today} />;
    case 'variance':
      return <CashVariance today={today} />;
    case 'financial-result':
      return <FinancialResult today={today} />;
    case 'person-differences':
      return <PersonalDifferences today={today} />;
    case 'statement-verification':
      return <StatementVerification today={today} />;
    case 'employees':
      return <Employees today={today} />;
    case 'employee-statement':
      return <EmployeeStatement id={id} today={today} />;
    case 'employee-hours':
      return <EmployeeHourBank id={id} today={today} />;
    case 'special-draws':
      return <SpecialDraws today={today} />;
    case 'operator-transactions':
      return <OperatorSummary id={id} today={today} />;
    case 'month-close':
    case 'month-financial': {
      const period = parseYearMonth(rest);
      if (!period)
        return <Notice kind="warning" title="Mês inválido. Escolha um mês entre 2000 e 2100." />;
      return entry.key === 'month-close' ? (
        <MonthClose year={period.year} month={period.month} today={today} />
      ) : (
        <MonthlyFinancial year={period.year} month={period.month} today={today} />
      );
    }
    default:
      return null;
  }
}
