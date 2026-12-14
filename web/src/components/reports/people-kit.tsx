'use client';

import { useState, type ReactNode } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { DateInput, validDate } from './report-kit';

/** Append-only records: the current state of each chain is the row no other row revises. */
export function heads<T extends { id: string; previousId?: string | null }>(
  rows: readonly T[],
): T[] {
  const revised = new Set(rows.map((row) => row.previousId).filter(Boolean));
  return rows.filter((row) => !revised.has(row.id));
}

/** The chain ending at `id`, newest first. */
export function chain<T extends { id: string; previousId?: string | null }>(
  rows: readonly T[],
  id: string,
): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const out: T[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && !seen.has(current.id)) {
    out.push(current);
    seen.add(current.id);
    current = current.previousId ? byId.get(current.previousId) : undefined;
  }
  return out;
}

/**
 * A typed pt-BR decimal ("1.234,56", "-2,5", "8") as an exact wire string with at most `digits`
 * decimals; null when it is not a number or carries more precision. Never rounds.
 */
export function parseDecimalInput(text: string, digits: number): string | null {
  const trimmed = text.trim().replace(/\s/g, '');
  if (!/^[-+]?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.replace(/\./g, '').split(',');
  if (fraction.length > digits) return null;
  const sign = whole!.startsWith('-') ? '-' : '';
  const integer = whole!.replace(/^[-+]/, '').replace(/^0+(?=\d)/, '');
  const value = fraction ? `${integer}.${fraction}` : integer;
  return /^0(\.0+)?$/.test(value) ? value : `${sign}${value}`;
}

/** yyyy-mm-01 for a source month. */
export function monthStart(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}-01`;
}

export interface AuditDraft {
  postedOn: string;
  reason: string;
  evidence: string;
}
export const emptyAudit = (today: string): AuditDraft => ({
  postedOn: today,
  reason: '',
  evidence: '',
});
export function auditValid(audit: AuditDraft): boolean {
  return (
    validDate(audit.postedOn) &&
    audit.reason.trim().length > 0 &&
    audit.reason.length <= 500 &&
    audit.evidence.trim().length > 0 &&
    audit.evidence.length <= 1000
  );
}

/** Every employee record carries its posting date, a reason and the evidence it rests on. */
export function AuditFields({
  value,
  onChange,
  today,
}: {
  readonly value: AuditDraft;
  readonly onChange: (next: AuditDraft) => void;
  readonly today: string;
}) {
  return (
    <>
      <DateInput
        label="Data do lançamento"
        value={value.postedOn}
        today={today}
        onChange={(postedOn) => onChange({ ...value, postedOn })}
      />
      <FormField label="Motivo">
        <Input
          value={value.reason}
          maxLength={500}
          onChange={(event) => onChange({ ...value, reason: event.target.value })}
        />
      </FormField>
      <FormField
        label="Evidência"
        helper="Documento, recibo ou referência que comprova o registro."
      >
        <Input
          value={value.evidence}
          maxLength={1000}
          onChange={(event) => onChange({ ...value, evidence: event.target.value })}
        />
      </FormField>
    </>
  );
}

export function DecimalField({
  label,
  value,
  onChange,
  digits,
  helper,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly digits: number;
  readonly helper?: ReactNode;
}) {
  return (
    <FormField
      label={label}
      helper={helper}
      error={
        value && parseDecimalInput(value, digits) === null
          ? `Use um número com até ${digits} casas decimais.`
          : undefined
      }
    >
      <Input inputMode="decimal" value={value} onChange={(event) => onChange(event.target.value)} />
    </FormField>
  );
}

export function TextInput({
  label,
  value,
  onChange,
  maxLength = 200,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly maxLength?: number;
}) {
  return (
    <FormField label={label}>
      <Input
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}

/**
 * A confirmed command receipt owned by the list, not by its editor: it stays visible after the
 * editor closes and while the following reads fail or refresh.
 */
export function useConfirmedReceipt() {
  const [text, setText] = useState<string | null>(null);
  return {
    set: (value?: string) => setText(value ?? null),
    notice: text ? <Notice kind="success" title={text} data-testid="confirmed-receipt" /> : null,
  };
}

export function receiptText(
  label: string,
  result: { readonly id: string },
  confirmed: 'confirmado' | 'confirmada' = 'confirmado',
): string {
  return `${label} ${confirmed} pelo servidor · registro ${result.id.slice(0, 8)}`;
}
