'use client';

import { evaluateMoneyExpression, wireFromCents } from '@loto/core';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { NativeSelect, type SelectOption } from '@/components/ui/select';
import type { CountInput } from './money-expression';

export const emptyAmount: CountInput = { text: '', accepted: false };
export function enteredAmount(value: CountInput, signed = false): number | null {
  const result = evaluateMoneyExpression(value.text, { allowNegative: signed });
  return result.status === 'ok' && (!result.expression || value.accepted)
    ? wireFromCents(result.cents)
    : null;
}
export function TextField({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <FormField label={label}>
      <Input value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
    </FormField>
  );
}
export function ChoiceField({
  label,
  value,
  onChange,
  options,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  disabled?: boolean;
}) {
  return (
    <FormField label={label}>
      <NativeSelect
        disabled={disabled}
        value={value}
        options={[{ value: '', label: 'Escolha…' }, ...options]}
        onChange={(event) => onChange(event.target.value)}
      />
    </FormField>
  );
}
export function PostingDates({
  occurred,
  posted,
  onOccurred,
  onPosted,
  disabled = false,
}: {
  occurred: string;
  posted: string;
  onOccurred: (value: string) => void;
  onPosted: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid medium:grid-cols-2 gap-stack-md">
      <TextField
        label="Data do evento (AAAA-MM-DD)"
        value={occurred}
        onChange={onOccurred}
        disabled={disabled}
      />
      <TextField
        label="Lançado em (AAAA-MM-DD)"
        value={posted}
        onChange={onPosted}
        disabled={disabled}
      />
    </div>
  );
}
