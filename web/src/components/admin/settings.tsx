'use client';

import { useState } from 'react';
import { getSetting, putSetting, toIfMatch, type ResponseSettingJson } from '@loto/api';
import { useGetSetting } from '@loto/api/queries';
import { formatDuration } from '@loto/core';
import { versionOf } from '@/client/mutations/guarded-write';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { OperationLink } from '@/components/operations/operational-navigation';
import { day, lockDateText, Section, useBase } from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { Button } from '@/components/ui/button';
import { DetailList } from '@/components/ui/detail-list';
import { Fieldset, FormField, formMeasure } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/cn';
import { ConfirmCommand, ListRegion, useAdminCommand } from './admin-kit';
import {
  durationText,
  durationValue,
  settingFields,
  type DurationText,
  type SettingField,
} from './contracts';

const labels: Readonly<Record<SettingField, string>> = {
  dailyTargetHours: 'Meta diária',
  lunchDeductionOver6H: 'Desconto de almoço acima de 6h',
  lunchDeductionOver4H: 'Desconto de almoço acima de 4h',
};

export function Settings({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const base = useBase();
  const setting = useGetSetting({ request: { client } });
  const data = setting.data?.data;
  const [year, month] = [today.slice(0, 4), String(Number(today.slice(5, 7)))];
  return (
    <>
      <ScreenHeader
        context={data ? lockDateText(data.lockDate) : 'Data de bloqueio e jornada da filial'}
      />
      <ListRegion
        reads={[setting]}
        loading="Carregando configurações"
        failure="Não foi possível ler as configurações."
      >
        {() => (
          <div className="flex flex-col gap-stack-lg">
            <Section id="bloqueio" title="Bloqueio">
              <DetailList
                rows={[
                  {
                    label: 'Data de bloqueio',
                    value: lockDateText(data!.lockDate).replace('Data de bloqueio ', ''),
                    action: (
                      <OperationLink
                        id="ir-para-fechamento"
                        size="small"
                        variant="secondary"
                        href={`${base}/relatorios/fechamento-mensal/${year}/${month}` as never}
                      >
                        Ir para fechamento mensal
                      </OperationLink>
                    ),
                  },
                ]}
              />
              <p className="type-helper text-text-secondary">
                A data só avança pelo fechamento mensal, depois que o mês não tem mais pendências.
              </p>
            </Section>
            <WorkdayForm
              loaded={data!}
              version={versionOf(setting.data!, data!.version)}
              today={today}
              reload={async () => {
                const read = await setting.refetch();
                return read.isSuccess
                  ? { data: read.data.data, version: versionOf(read.data, read.data.data.version) }
                  : null;
              }}
            />
          </div>
        )}
      </ListRegion>
    </>
  );
}

type Reference = { readonly data: ResponseSettingJson; readonly version: number | null };
type Typed = Readonly<Record<SettingField, DurationText>>;
const typedFrom = (data: ResponseSettingJson): Typed => ({
  dailyTargetHours: durationText(data.dailyTargetHours),
  lunchDeductionOver6H: durationText(data.lunchDeductionOver6H),
  lunchDeductionOver4H: durationText(data.lunchDeductionOver4H),
});

function WorkdayForm({
  loaded,
  version,
  today,
  reload,
}: {
  readonly loaded: ResponseSettingJson;
  readonly version: number | null;
  readonly today: string;
  readonly reload: () => Promise<Reference | null>;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  // The version a save names is the one these values were compared with, never a newer one a
  // background refresh brought in behind the person's typing.
  const [reference, setReference] = useState<Reference>({ data: loaded, version });
  const [typed, setTyped] = useState<Typed>(() => typedFrom(loaded));
  const [confirming, setConfirming] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [reloading, setReloading] = useState<'no' | 'busy' | 'failed'>('no');
  const values = Object.fromEntries(
    settingFields.map((field) => [field, durationValue(reference.data[field], typed[field])]),
  ) as Record<SettingField, ReturnType<typeof durationValue>>;
  const untouched = JSON.stringify(typed) === JSON.stringify(typedFrom(reference.data));
  if (untouched && !confirming && version !== reference.version && version !== null) {
    setReference({ data: loaded, version });
    setTyped(typedFrom(loaded));
  }
  const changed = settingFields.filter((field) => values[field].kind === 'changed');
  const invalid = settingFields.some((field) =>
    ['invalid', 'imprecise'].includes(values[field].kind),
  );
  const target = values.dailyTargetHours;
  const payload = Object.fromEntries(
    changed.map((field) => {
      const value = values[field];
      return [field, value.kind === 'changed' ? value.wire : null];
    }),
  );
  const save = () => {
    const wanted = changed.map((field) => [field, Number(payload[field])] as const);
    void command.run(
      (options) => putSetting(payload, { 'If-Match': toIfMatch(reference.version!) }, options),
      {
        verify: async (options) => {
          const now = (await getSetting(options)).data;
          return wanted.every(([field, value]) => now[field] === value);
        },
        done: async (result) => {
          const next = result
            ? { data: result.data, version: versionOf(result, result.data.version) }
            : await reload();
          if (next) {
            setReference(next);
            setTyped(typedFrom(next.data));
          }
          setReviewed(false);
          setConfirming(false);
          toast.showSuccess('Configurações salvas.');
        },
      },
    );
  };
  const review = async () => {
    setReloading('busy');
    const next = await reload();
    if (!next) {
      setReloading('failed');
      return;
    }
    setReloading('no');
    // Only what the person changed is kept: an untouched field takes the value just read, so it
    // neither reads as an edit nor undoes someone else's.
    setTyped((all) => {
      const current = typedFrom(next.data);
      return Object.fromEntries(
        settingFields.map((field) => [
          field,
          durationValue(reference.data[field], all[field]).kind === 'unchanged'
            ? current[field]
            : all[field],
        ]),
      ) as Typed;
    });
    setReference(next);
    command.dismiss();
    setReviewed(true);
    setConfirming(false);
  };
  return (
    <Section id="jornada" title="Jornada">
      <form
        noValidate
        className={cn(formMeasure, 'flex flex-col gap-stack-md')}
        onSubmit={(event) => {
          event.preventDefault();
          if (changed.length && !invalid && !command.blocked && reference.version !== null) {
            command.dismiss();
            setConfirming(true);
          }
        }}
      >
        <p className="type-helper text-text-secondary">
          Alterações entram em vigor a partir de hoje ({day(today)}). Os registros de dias
          anteriores mantêm as metas vigentes na época e não são recalculados.
        </p>
        {reviewed ? (
          <Notice kind="warning" title="As configurações foram recarregadas.">
            O que você alterou foi mantido; os outros campos mostram os valores atuais. Confira e
            salve de novo, se ainda for necessário.
          </Notice>
        ) : null}
        {settingFields.map((field) => (
          <DurationField
            key={field}
            label={labels[field]}
            current={formatDuration(reference.data[field])}
            value={typed[field]}
            state={values[field].kind}
            onChange={(value) => setTyped((all) => ({ ...all, [field]: value }))}
          />
        ))}
        {confirming ? null : command.feedback}
        <div>
          <Button
            type="submit"
            variant="primary"
            disabled={command.blocked || invalid || changed.length === 0}
            disabledReason={
              invalid
                ? 'Corrija as durações indicadas.'
                : changed.length === 0
                  ? 'Nada foi alterado.'
                  : undefined
            }
          >
            Salvar
          </Button>
        </div>
      </form>
      {confirming ? (
        <ConfirmCommand
          title={
            target.kind === 'changed'
              ? 'Confirmar alteração de meta?'
              : 'Confirmar alteração das regras de jornada?'
          }
          consequence={
            target.kind === 'changed'
              ? `A nova meta de ${target.display} será aplicada a partir de hoje, ${day(today)}. Os dias anteriores deste mês permanecerão calculados sob a meta anterior (${formatDuration(reference.data.dailyTargetHours)}).`
              : `As novas regras de jornada valem a partir de hoje, ${day(today)}. Os dias anteriores mantêm as regras vigentes na época.`
          }
          confirmLabel="Confirmar e salvar"
          dismissLabel="Cancelar"
          command={command}
          onConfirm={save}
          onClose={() => setConfirming(false)}
        >
          <DetailList
            rows={changed.map((field) => {
              const value = values[field];
              return {
                label: labels[field],
                value: `${formatDuration(reference.data[field])} → ${value.kind === 'changed' ? value.display : ''}`,
              };
            })}
          />
          {command.conflict ? (
            <Notice
              kind="warning"
              title="Confira as configurações antes de salvar."
              actions={
                <Button
                  variant="secondary"
                  loading={reloading === 'busy'}
                  onClick={() => void review()}
                >
                  Recarregar e conferir
                </Button>
              }
            >
              {reloading === 'failed'
                ? 'Não foi possível recarregar agora. Tente novamente.'
                : 'Nada foi salvo. O que você alterou será mantido.'}
            </Notice>
          ) : null}
        </ConfirmCommand>
      ) : null}
    </Section>
  );
}

function DurationField({
  label,
  current,
  value,
  state,
  onChange,
}: {
  readonly label: string;
  readonly current: string;
  readonly value: DurationText;
  readonly state: ReturnType<typeof durationValue>['kind'];
  readonly onChange: (value: DurationText) => void;
}) {
  const digits = (text: string) => text.replace(/\D/g, '');
  return (
    <Fieldset
      legend={label}
      helper={`Atual: ${current}`}
      error={
        state === 'invalid'
          ? 'Informe horas e minutos (minutos de 0 a 59).'
          : state === 'imprecise'
            ? 'Use minutos múltiplos de 3: a filial guarda a duração em centésimos de hora.'
            : undefined
      }
    >
      <div className="flex flex-wrap gap-inline-md">
        <FormField label="Horas" className="w-[8ch] min-w-fit">
          <Input
            value={value.hours}
            inputMode="numeric"
            maxLength={3}
            aria-label={`${label}: horas`}
            onChange={(event) => onChange({ ...value, hours: digits(event.target.value) })}
          />
        </FormField>
        <FormField label="Minutos" className="w-[8ch] min-w-fit">
          <Input
            value={value.minutes}
            inputMode="numeric"
            maxLength={2}
            aria-label={`${label}: minutos`}
            onChange={(event) => onChange({ ...value, minutes: digits(event.target.value) })}
          />
        </FormField>
      </div>
    </Fieldset>
  );
}
