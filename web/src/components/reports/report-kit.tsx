'use client';

import { useSearchParams } from 'next/navigation';

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { useCompact } from '@/components/ui/use-media-query';
import { isApiError } from '@loto/api';
import {
  daysInMonth,
  formatBrlWire,
  formatDate,
  formatDecimal,
  formatMonthYear,
  formatSignedBrlWire,
  isWireMoney,
  parseCalendarDate,
} from '@loto/core';
import { useSession } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-picker';
import { FormField, FormGrid } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Notice } from '@/components/ui/notice';
import { OperationLink } from '@/components/operations/operational-navigation';
import { decimalTextOf } from '@/lib/exact-decimals';
import { FilterBar } from '@/components/ui/filter-bar';
import { Pagination } from '@/components/ui/pagination';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { SummaryStrip, SummaryStripItem } from '@/components/ui/summary-strip';
import { Table, TableScroll, Td as UiTd, Th as UiTh } from '@/components/ui/table';

/** The tab's branch-scoped URL prefix. Routes carry context, never authority. */
export function useBase(): string {
  const { snapshot } = useSession();
  return `/f/${snapshot.branch!.id}`;
}

/** Reports mount their reads only below this guard (direct links and live role changes included). */
export function ManagementOnly({ children }: { readonly children: ReactNode }) {
  const { snapshot } = useSession();
  if (snapshot.branch?.role !== 'Manager' && snapshot.branch?.role !== 'Admin')
    return <Notice kind="neutral" title="Seu perfil não permite acessar esta página." />;
  return <>{children}</>;
}

const minus = '−';
/**
 * Server money. Two-decimal amounts use core; a value whose digits a double cannot hold (a large
 * total, a mean) is shown from `exact`, the server's own text of that response field, when given.
 * Prefer `moneyOf(row, 'field')`, which looks the field's text up itself.
 */
/** Unsigned display: a negative amount (reversal, offset) keeps its minus instead of throwing. */
export function money(value: number, exact: string | null = null): string {
  if (exact !== null) return decimalText(exact, false);
  if (isWireMoney(value))
    return value < 0 ? `${minus}${formatBrlWire(-value)}` : formatBrlWire(value);
  return `${value < 0 ? minus : ''}R$\u00a0${formatDecimal(Math.abs(value))}`;
}
export function signedMoney(value: number, exact: string | null = null): string {
  if (exact !== null) return decimalText(exact, true);
  if (isWireMoney(value)) return formatSignedBrlWire(value);
  return `${value < 0 ? minus : value > 0 ? '+' : ''}R$\u00a0${formatDecimal(Math.abs(value))}`;
}
/** Keys of `T` holding a number (possibly absent; callers show absence before asking for money). */
type NumberField<T> = {
  [K in keyof T]-?: Exclude<T[K], null | undefined> extends number ? K : never;
}[keyof T] &
  string;
function fieldNumber(holder: object, key: string): number {
  const value = (holder as Record<string, unknown>)[key];
  if (typeof value !== 'number') throw new TypeError(`Money field ${key} has no value.`);
  return value;
}
/** `money` of one response field, shown from the server's exact text of that field when it has one. */
export function moneyOf<T extends object>(holder: T, key: NumberField<T>): string {
  return money(fieldNumber(holder, key), decimalTextOf(holder, key));
}
/** `signedMoney` of one response field, from the server's exact text of that field when it has one. */
export function signedMoneyOf<T extends object>(holder: T, key: NumberField<T>): string {
  return signedMoney(fieldNumber(holder, key), decimalTextOf(holder, key));
}
const two96 = BigInt(2) ** BigInt(96);
const ten = BigInt(10);
function placeDecimal(value: bigint, scale: number): string {
  const digits = value.toString().padStart(scale + 1, '0');
  return scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}
/**
 * The server's mean is .NET `decimal` total ÷ count (up to 28 fractional digits, 96-bit mantissa,
 * exact quotients without trailing zeros). JSON → number keeps only ~17 digits, so the exact
 * quotient is rebuilt from the lossless money total and count. It is returned only when it
 * agrees with the wire value; otherwise null and the caller shows the wire value.
 */
export function exactMean(total: number, count: number, wire: number): string | null {
  // A whole-filter total may exceed the per-entry money cap; its shortest decimal text must be cents.
  const written = String(total);
  const cents = /^-?\d+(\.\d{1,2})?$/.test(written)
    ? BigInt(
        written
          .replace(/\.(\d)$/, '.$10')
          .replace(/^(-?\d+)$/, '$1.00')
          .replace('.', ''),
      )
    : null;
  if (!Number.isInteger(count) || count <= 0 || cents === null) return null;
  const negative = cents < BigInt(0);
  const numerator = negative ? -cents : cents;
  const divisor = BigInt(count) * BigInt(100);
  let text: string | null = null;
  for (let scale = 0; scale <= 28 && text === null; scale++) {
    const scaled = numerator * ten ** BigInt(scale);
    if (scaled % divisor === BigInt(0)) text = placeDecimal(scaled / divisor, scale);
  }
  for (let scale = 28; scale >= 0 && text === null; scale--) {
    const scaled = numerator * ten ** BigInt(scale);
    let quotient = scaled / divisor;
    const twice = (scaled % divisor) * BigInt(2);
    if (twice > divisor || (twice === divisor && quotient % BigInt(2) === BigInt(1)))
      quotient += BigInt(1);
    if (quotient < two96) text = placeDecimal(quotient, scale);
  }
  if (text === null) return null;
  const signed = negative && /[1-9]/.test(text) ? `-${text}` : text;
  return Number(signed) === wire ? signed : null;
}
/** Signed BRL display of an exact decimal string (`-1.25` → `−R$ 1,25`), every digit kept. */
export function signedDecimalText(exact: string): string {
  return decimalText(exact, true);
}
/** BRL display of an exact decimal string with at least two fraction digits; every digit kept. */
function decimalText(exact: string, signed: boolean): string {
  const negative = exact.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? exact.slice(1) : exact).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const zero = !/[1-9]/.test(whole + fraction);
  const prefix = zero ? '' : negative ? minus : signed ? '+' : '';
  return `${prefix}R$\u00a0${grouped},${fraction.padEnd(2, '0')}`;
}
/**
 * Signed BRL display of the server's mean: the mean field's own decimal text when the response
 * recorded it, otherwise reconstructed exactly from the total when the wire number lost digits.
 */
export function meanMoney(
  mean: number,
  total: number,
  count: number,
  exact: string | null = null,
): string {
  if (exact !== null || isWireMoney(mean)) return signedMoney(mean, exact);
  const rebuilt = exactMean(total, count, mean);
  return rebuilt ? signedDecimalText(rebuilt) : signedMoney(mean);
}
export function optionalMoney(value: number | null | undefined, missing: string): string {
  return value === null || value === undefined ? missing : money(value);
}
/** Calendar part of an API date (`YYYY-MM-DD` or a date-time). Never through `Date`. */
export function day(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = parseCalendarDate(value.slice(0, 10));
  return parsed ? formatDate(parsed) : value;
}
export function hours(value: number, signed = false): string {
  const text = `${formatDecimal(Math.abs(value))}\u00a0h`;
  if (!signed) return `${value < 0 ? minus : ''}${text}`;
  return `${value < 0 ? minus : value > 0 ? '+' : ''}${text}`;
}
export function monthLabel(year: number, month: number): string {
  try {
    return formatMonthYear(year, month);
  } catch {
    return `${String(month).padStart(2, '0')}/${year}`;
  }
}
export function isUuid(value: string | null | undefined): value is string {
  return !!value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
export function validDate(value: string | null | undefined): value is string {
  return !!value && parseCalendarDate(value) !== null;
}
export function positiveInt(value: string | null | undefined, fallback: number, max = 200) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= max ? number : fallback;
}
export function monthEnd(year: number, month: number): string {
  const last = daysInMonth(year, month);
  return `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}
export function closeHref(base: string, id: string, status: string): string {
  if (status === 'Draft') return `${base}/fechamentos/${id}`;
  if (status === 'Rejected') return `${base}/fechamentos/${id}/correcao`;
  return `${base}/gestao/conferencia/${id}`;
}

/**
 * Applied report filters live in the address (shared by reload, Back and a returned origin).
 * `replace` rewrites only the query; history keeps the same entry so Back leaves the report.
 * The first values come from the router's search params, never `window.location`: on a client
 * navigation (a header return, a drill-down) the route renders before the browser address
 * changes, so the window would still hold the previous page's query.
 */
export function useAddressState<T extends Record<string, string>>(
  defaults: T,
): readonly [T, (next: Partial<T>) => void] {
  const search = useSearchParams();
  const read = (): T => {
    const values: Record<string, string> = { ...defaults };
    for (const key of Object.keys(defaults)) {
      const value = search.get(key);
      if (value !== null) values[key] = value;
    }
    return values as T;
  };
  // Defaults and the address are read once per mounted report (a new branch day remounts it).
  const [values, setValues] = useState<T>(read);
  const apply = useCallback(
    (next: Partial<T>) => {
      const merged = { ...values, ...next } as T;
      setValues(merged);
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(merged)) if (value !== '') params.set(key, value);
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${params.size ? `?${params}` : ''}`,
      );
    },
    [values],
  );
  return [values, apply] as const;
}

/** A report date filter: the product's dd/mm/aaaa field; the address keeps ISO yyyy-mm-dd. */
export function DateInput({
  label,
  value,
  onChange,
  today,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly today: string;
}) {
  const [invalid, setInvalid] = useState(false);
  return (
    <FormField
      label={label}
      error={
        invalid || (value && !validDate(value)) ? 'Use uma data válida (dd/mm/aaaa).' : undefined
      }
    >
      <DateField
        value={parseCalendarDate(value)}
        today={parseCalendarDate(today)}
        onInvalidChange={setInvalid}
        onValueChange={(next) => onChange(next ?? '')}
      />
    </FormField>
  );
}

const monthNames = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];
const monthOptions = monthNames.map((label, index) => ({
  value: String(index + 1).padStart(2, '0'),
  label,
}));

/** Month + year picker for monthly reports; value is `yyyy-mm`. */
export function MonthInput({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const year = value.slice(0, 4);
  const month = value.slice(5, 7);
  return (
    <div className="flex flex-wrap items-end gap-inline-md">
      <FormField label="Mês">
        <NativeSelect
          value={month}
          options={monthOptions}
          onChange={(event) => onChange(`${year}-${event.target.value}`)}
        />
      </FormField>
      <FormField
        label="Ano"
        error={/^\d{4}$/.test(year) ? undefined : 'Informe o ano com 4 dígitos.'}
      >
        <Input
          inputMode="numeric"
          maxLength={4}
          value={year}
          onChange={(event) => onChange(`${event.target.value.replace(/\D/g, '')}-${month}`)}
        />
      </FormField>
    </div>
  );
}

/** A required read failure replaces results: verbatim server messages, a GET-only retry. */
export function ReadFailure({
  title,
  error,
  retry,
}: {
  readonly title: string;
  readonly error: unknown;
  readonly retry: () => void;
}) {
  const messages = isApiError(error) ? error.errorMessages : [];
  return (
    <Notice
      kind="danger"
      title={title}
      messages={messages.length ? messages : ['Verifique a conexão e tente novamente.']}
      actions={
        <Button variant="secondary" onClick={retry}>
          Tentar novamente
        </Button>
      }
    />
  );
}

/**
 * A report region's first load: skeletons shaped like a report (scope line, a figures strip and
 * table rows), `aria-busy`, and the label announced once. Never zero, never an all-clear.
 */
export function Loading({ label }: { readonly label: string }) {
  return (
    <LoadingRegion
      loading
      label={label}
      skeleton={
        <div className="flex flex-col gap-stack-md">
          <Skeleton className="w-[24ch] max-w-full" />
          <div className="grid grid-cols-1 gap-stack-sm rounded-panel border border-border-default bg-surface-default p-inset-panel medium:grid-cols-2 wide:grid-cols-4">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="flex flex-col gap-stack-xs">
                <Skeleton className="w-[10ch]" />
                <Skeleton className="h-[1.5lh] w-[14ch]" />
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-stack-sm rounded-panel border border-border-default bg-surface-default p-inset-panel">
            {[0, 1, 2, 3, 4].map((index) => (
              <Skeleton key={index} className="w-full" />
            ))}
          </div>
        </div>
      }
    />
  );
}

/** One labelled whole-set figure; a missing figure says what is missing, never zero. */
export function Figure({
  label,
  value,
  caption,
  testId,
}: {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly caption?: ReactNode;
  readonly testId?: string;
}) {
  return <SummaryStripItem label={label} value={value} caption={caption} testId={testId} />;
}
/** Whole-set figures of one scope, as the design system's SummaryStrip. */
export function Figures({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return <SummaryStrip label={label}>{children}</SummaryStrip>;
}

export function Section({
  title,
  id,
  children,
  actions,
}: {
  readonly title: ReactNode;
  readonly id?: string;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id ? `${id}-heading` : undefined}
      className="flex flex-col gap-stack-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-inline-md">
        <h2 id={id ? `${id}-heading` : undefined} tabIndex={-1} className="type-section-title">
          {title}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/**
 * A report table: the design system's scroll region and table. Columns keep their natural width
 * and the region scrolls; the page never overflows at 375px or enlarged text.
 */
// Below `breakpoint.medium` a report table becomes grouped rows (reports blueprint): each row is
// one block, its cells stacked with their column header as a visible label and the action last,
// so a full signed amount and its link are read together without horizontal scrolling. The
// labels are copied from the header cells after render; the explicit roles keep the row/cell
// reading when the layout is no longer a CSS table.
const stacked = cn(
  '[&_thead]:sr-only [&_tbody]:block [&_tr]:block',
  '[&_tr]:border-b [&_tr]:border-border-subtle [&_tr]:py-stack-sm [&_tr:last-child]:border-b-0',
  '[&_td]:static [&_td]:flex [&_td]:flex-wrap [&_td]:items-baseline [&_td]:justify-between',
  '[&_td]:gap-inline-md [&_td]:border-0 [&_td]:py-stack-xs [&_td]:text-start',
  '[&_td[data-label]]:before:content-[attr(data-label)] [&_td]:before:type-label [&_td]:before:text-text-secondary',
);
// Between `breakpoint.medium` and `breakpoint.wide` the row's identity stays while figures scroll.
const stickyFirst = cn(
  'max-wide:[&_th:first-child]:sticky max-wide:[&_th:first-child]:start-0',
  'max-wide:[&_td:first-child]:sticky max-wide:[&_td:first-child]:start-0',
  'max-wide:[&_td:first-child]:bg-surface-default',
);
function labelCells(table: HTMLTableElement | null, on: boolean) {
  if (!table) return;
  const headers: (string | null)[] = [];
  for (const cell of Array.from(table.tHead?.rows[0]?.cells ?? [])) {
    const label = cell.dataset.action === undefined ? (cell.textContent ?? '').trim() : null;
    for (let span = 0; span < cell.colSpan; span++) headers.push(label);
  }
  for (const body of Array.from(table.tBodies)) {
    if (on) body.setAttribute('role', 'rowgroup');
    else body.removeAttribute('role');
    for (const row of Array.from(body.rows)) {
      if (on) row.setAttribute('role', 'row');
      else row.removeAttribute('role');
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        const label = headers[column];
        if (on) cell.setAttribute('role', 'cell');
        else cell.removeAttribute('role');
        if (on && label) cell.setAttribute('data-label', label);
        else cell.removeAttribute('data-label');
        column += cell.colSpan;
      }
    }
  }
}
export function ScrollTable({
  caption,
  children,
}: {
  readonly caption: string;
  readonly children: ReactNode;
}) {
  const compact = useCompact();
  const region = useRef<HTMLDivElement>(null);
  // Every render: rows change with pages and filters.
  useLayoutEffect(() => labelCells(region.current?.querySelector('table') ?? null, compact));
  return (
    <TableScroll label={`${caption}, role horizontalmente`}>
      <div ref={region} className="contents">
        <Table
          caption={caption}
          role={compact ? 'table' : undefined}
          className={compact ? stacked : stickyFirst}
        >
          {children}
        </Table>
      </div>
    </TableScroll>
  );
}
export function Th({
  children,
  end = false,
  action = false,
}: {
  readonly children: ReactNode;
  readonly end?: boolean;
  /** The trailing row-action column. */
  readonly action?: boolean;
}) {
  return (
    <UiTh align={end ? 'end' : 'start'} action={action} data-action={action ? '' : undefined}>
      {children}
    </UiTh>
  );
}
export function Td({
  children,
  end = false,
  action = false,
}: {
  readonly children: ReactNode;
  readonly end?: boolean;
  readonly action?: boolean;
}) {
  return (
    // Report rows carry no fill of their own, so the sticky action cell paints the surface itself:
    // columns scrolling underneath never show through it.
    <UiTd
      align={end ? 'end' : 'start'}
      action={action}
      className={action ? 'bg-surface-default' : undefined}
    >
      {children}
    </UiTd>
  );
}

/** The design system's Pagination over the server envelope; whole-set totals never come from a page. */
export function Pager({
  page,
  pageSize,
  totalPages,
  totalCount,
  onPage,
  label,
  busy,
}: {
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly totalCount: number;
  readonly onPage: (page: number) => void;
  readonly label: string;
  readonly busy?: boolean;
}) {
  return (
    <Pagination
      listName={label}
      updating={busy}
      onPageChange={onPage}
      envelope={{
        page,
        pageSize,
        totalCount,
        totalPages,
        hasNext: page < totalPages,
        hasPrevious: page > 1,
      }}
    />
  );
}

/**
 * The report's filters as the design system's FilterBar: the endpoint's own fields, applied
 * together with **Ver**, and each applied value in words below (`report-scope`). The header keeps the
 * report's returned scope; this line says what was asked for and what is still the default.
 */
export function ReportFilters({
  label,
  values,
  onApply,
  busy = false,
  disabled = false,
  dirty = false,
  applyLabel = 'Ver',
  onClear,
  children,
}: {
  readonly label: string;
  readonly values: readonly FilterValue[];
  readonly onApply: () => void;
  /** Applies the defaults: **Limpar filtros**, offered only when some value differs from them. */
  readonly onClear: () => void;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  /** Staged values differ from the applied scope: **Ver** becomes the region's primary action. */
  readonly dirty?: boolean;
  readonly applyLabel?: string;
  readonly children: ReactNode;
}) {
  return (
    <FilterBar
      label={label}
      scopeSummary={filterSummary(values)}
      scopeTestId="report-scope"
      onApply={onApply}
      applying={busy}
      applyDisabled={disabled}
      dirty={dirty}
      applyLabel={applyLabel}
      onClear={values.some(([, kind]) => kind === 'set') ? onClear : undefined}
      activeCount={values.filter(([, kind]) => kind !== 'default').length}
      fields={<FormGrid className="items-end">{children}</FormGrid>}
    />
  );
}

/** Staged filter values differ from the applied ones. */
export function isDirty<T extends Record<string, string>>(draft: T, applied: T): boolean {
  return Object.keys(draft).some((key) => draft[key] !== applied[key]);
}
/**
 * One applied filter in words. `default` is the report's own default, `set` differs from it, and
 * `required` has no default to go back to (the ledger's account).
 */
export type FilterValue = readonly [text: string, kind: 'default' | 'set' | 'required'];
/** `kind` of a value that has a default. */
export const filterKind = (isDefault: boolean) => (isDefault ? 'default' : 'set');
/** **Terminal 2 · 01/12/2026 a 12/12/2026 · padrão — todos os clientes** (filter-bar.md). */
export function filterSummary(values: readonly FilterValue[]): string {
  const defaults = values.filter(([, kind]) => kind === 'default').map(([text]) => text);
  return [
    ...values.filter(([, kind]) => kind !== 'default').map(([text]) => text),
    ...(defaults.length ? [`padrão — ${defaults.join(', ')}`] : []),
  ].join(' · ');
}
/** The applied month, position date and page size of the monthly reports. */
export function monthFilterValues(
  year: number,
  month: number,
  cutoff: string,
  today: string,
): FilterValue[] {
  return [
    [
      monthLabel(year, month),
      filterKind(year === Number(today.slice(0, 4)) && month === Number(today.slice(5, 7))),
    ],
    validDate(cutoff)
      ? [`posição em ${day(cutoff)}`, 'set']
      : ['posição mais recente do período', 'default'],
  ];
}
export const pageSizeValue = (size: number): FilterValue => [
  `${size} por página`,
  filterKind(size === 50),
];

export { lockDateText } from '@/lib/lock-date';

/** A drill-down that records this report (with its applied filters) as the origin. */
export function SourceLink({
  href,
  children,
  label,
  id,
}: {
  readonly href: string;
  readonly children: ReactNode;
  readonly label?: string;
  readonly id?: string;
}) {
  return (
    <OperationLink id={id} href={href as never} variant="text" aria-label={label}>
      {children}
    </OperationLink>
  );
}

interface RefreshedRead {
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly error: unknown;
  readonly data: unknown;
  readonly refetch: () => unknown;
}
/** A refresh that failed over figures already on screen: they are old, and say so. */
export function StaleFailure({ read }: { readonly read: RefreshedRead }) {
  return read.isError && read.data !== undefined ? (
    <ReadFailure
      title="A atualização falhou. Dados anteriores — desatualizados."
      error={read.error}
      retry={() => void read.refetch()}
    />
  ) : null;
}
export function UpdatingNote({ read }: { readonly read: RefreshedRead }) {
  return (
    <>
      <StaleFailure read={read} />
      {read.isFetching ? (
        <p role="status" className="type-helper text-text-secondary">
          Atualizando…
        </p>
      ) : null}
    </>
  );
}

/** Where a type's classification is set, with this report recorded as the origin. */
export function TypeConfigurationLink() {
  const base = useBase();
  return (
    <p className="flex flex-wrap items-center gap-inline-sm">
      <span>A classificação de cada tipo é feita em Cadastros.</span>
      <SourceLink href={`${base}/gestao/categorias?aba=tipos`}>Abrir categorias e tipos</SourceLink>
    </p>
  );
}
