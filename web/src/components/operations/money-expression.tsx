'use client';

import { evaluateMoneyExpression, formatBrlAmount } from '@loto/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';

export interface CountInput {
  text: string;
  accepted: boolean;
}
export function MoneyExpression({
  label,
  value,
  signed = false,
  disabled = false,
  requiredMessage,
  onChange,
}: {
  label: string;
  value: CountInput;
  signed?: boolean;
  disabled?: boolean;
  /** Shown while the field is blank, for a value that cannot be left out. */
  requiredMessage?: string;
  onChange: (value: CountInput) => void;
}) {
  const result = evaluateMoneyExpression(value.text, { allowNegative: signed });
  return (
    <FormField
      label={label}
      helper="Digite um valor em reais ou uma conta, como 20 + 5,50. Aceite o resultado antes de salvar."
      error={
        result.status === 'invalid'
          ? 'Confira o valor e os sinais da conta.'
          : requiredMessage && !value.text.trim()
            ? requiredMessage
            : undefined
      }
    >
      <Input
        value={value.text}
        disabled={disabled}
        onChange={(e) => onChange({ text: e.target.value, accepted: false })}
      />
      {result.status === 'ok' && result.expression && !value.accepted && (
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => onChange({ ...value, accepted: true })}
        >
          Aceitar resultado:{' '}
          {formatBrlAmount(
            result.cents < 0 ? (-result.cents as typeof result.cents) : result.cents,
          )}
          {result.cents < 0 ? ' negativo' : ''}
          {result.rounded ? ' (arredondado)' : ''}
        </Button>
      )}
    </FormField>
  );
}
