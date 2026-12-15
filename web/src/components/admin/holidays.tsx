'use client';

import { useState } from 'react';
import {
  BrazilianHolidayCalendarSource,
  deleteHolidayHolidayId,
  getHoliday,
  getHolidayImportBrYearPreview,
  postHoliday,
  postHolidayImportBrYear,
  putHolidayHolidayId,
  type ApiRequestOptions,
  type ResponseBrazilianHolidayImportJson,
  type ResponseHolidayJson,
} from '@loto/api';
import { useGetHoliday, useGetHolidayImportBrYearPreview } from '@loto/api/queries';
import {
  brazilianHolidayCalendarSourceLabels,
  brazilianHolidayImportStatusLabels,
  brazilianHolidayTypeLabels,
  holidaySourceLabels,
  parseDateInput,
} from '@loto/core';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import {
  DateInput,
  day,
  Pager,
  positiveInt,
  ReadFailure,
  ScrollTable,
  Section,
  Td,
  Th,
  useAddressState,
} from '@/components/reports/report-kit';
import { ScreenHeader } from '@/components/shell/screen-header';
import { FeedbackBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/choice';
import { Dialog } from '@/components/ui/dialog';
import { Fieldset, FormField, ReadOnlyField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { NativeSelect } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import {
  ConfirmAction,
  EditorDialog,
  focusHeading,
  ListLoading,
  ListRegion,
  NoRecords,
  PastLastPage,
  RowAction,
  RowActions,
  useAdminCommand,
} from './admin-kit';
import { blankToNull, countLabel } from './contracts';

const heading = 'feriados-heading';
const pageSize = 50;
/** The years the API accepts. */
const [firstYear, lastYear] = [1900, 2200];
type Open =
  | { readonly kind: 'create' | 'import' }
  | { readonly kind: 'edit' | 'deactivate'; readonly holiday: ResponseHolidayJson };
const dateOf = (holiday: ResponseHolidayJson) => holiday.date.slice(0, 10);
/** The holidays between two dates, from a fresh reading (one page holds any realistic batch). */
const readBetween = async (from: string, to: string, options: ApiRequestOptions) =>
  (await getHoliday({ DateFrom: from, DateTo: to, Page: 1, PageSize: 100 }, options)).data.items;

export function Holidays({ today }: { readonly today: string }) {
  const client = useScopedApiClient();
  const thisYear = Number(today.slice(0, 4));
  const [address, setAddress] = useAddressState({ ano: String(thisYear), pagina: '1' });
  const asked = /^\d{4}$/.test(address.ano) ? Number(address.ano) : thisYear;
  const year = asked >= firstYear && asked <= lastYear ? asked : thisYear;
  const page = positiveInt(address.pagina, 1);
  const holidays = useGetHoliday(
    { Year: year, Page: page, PageSize: pageSize },
    { request: { client } },
  );
  const [open, setOpen] = useState<Open | null>(null);
  const data = holidays.data?.data;
  const first = Math.min(thisYear - 5, year);
  const last = Math.max(thisYear + 5, year);
  const close = () => {
    setOpen(null);
    focusHeading(heading);
  };
  const importAction = (variant: 'primary' | 'secondary') => (
    <Button id="importar-feriados" variant={variant} onClick={() => setOpen({ kind: 'import' })}>
      Importar feriados nacionais
    </Button>
  );
  const empty = data !== undefined && data.totalCount === 0;
  return (
    <>
      <ScreenHeader
        context={
          data ? `${year} · ${countLabel(data.totalCount, 'feriado', 'feriados')}` : String(year)
        }
        actions={
          <>
            <Button
              id="adicionar-feriado"
              variant={empty ? 'secondary' : 'primary'}
              onClick={() => setOpen({ kind: 'create' })}
            >
              Adicionar feriado
            </Button>
            {empty ? null : importAction('secondary')}
          </>
        }
      />
      <div className="flex flex-wrap items-end gap-inline-md">
        <Button
          variant="secondary"
          disabled={year <= firstYear}
          onClick={() => setAddress({ ano: String(year - 1), pagina: '1' })}
        >
          Ano anterior
        </Button>
        <FormField label="Ano">
          <NativeSelect
            value={String(year)}
            onChange={(event) => setAddress({ ano: event.target.value, pagina: '1' })}
            options={Array.from({ length: last - first + 1 }, (_, index) => ({
              value: String(first + index),
              label: String(first + index),
            }))}
          />
        </FormField>
        <Button
          variant="secondary"
          disabled={year >= lastYear}
          onClick={() => setAddress({ ano: String(year + 1), pagina: '1' })}
        >
          Próximo ano
        </Button>
      </div>
      <ListRegion
        reads={[holidays]}
        loading={`Carregando feriados de ${year}`}
        failure="Não foi possível ler os feriados."
      >
        {() => (
          <Section id="feriados" title={`Feriados de ${year}`}>
            <p className="type-helper text-text-secondary">
              Os feriados mudam o vencimento de cheques e cartões e a situação do ponto.
            </p>
            {data!.items.length === 0 && !empty ? (
              <PastLastPage onFirst={() => setAddress({ pagina: '1' })} />
            ) : data!.items.length === 0 ? (
              <NoRecords
                statement={`Nenhum feriado em ${year}.`}
                action={importAction('primary')}
              />
            ) : (
              <>
                <ScrollTable caption={`Feriados de ${year}`}>
                  <thead>
                    <tr>
                      <Th>Data</Th>
                      <Th>Descrição</Th>
                      <Th action>Ações</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {data!.items.map((holiday) => (
                      <tr key={holiday.id}>
                        <Td>
                          <span className="type-body-strong">{day(holiday.date)}</span>
                        </Td>
                        <Td>{holiday.description || '—'}</Td>
                        <Td action>
                          <RowActions>
                            <RowAction
                              label="Editar descrição"
                              subject={day(holiday.date)}
                              onClick={() => setOpen({ kind: 'edit', holiday })}
                            />
                            <RowAction
                              danger
                              label="Desativar"
                              subject={day(holiday.date)}
                              onClick={() => setOpen({ kind: 'deactivate', holiday })}
                            />
                          </RowActions>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </ScrollTable>
                {data!.totalPages > 1 ? (
                  <Pager
                    {...data!}
                    label="feriados"
                    busy={holidays.isFetching}
                    onPage={(next) => setAddress({ pagina: String(next) })}
                  />
                ) : null}
              </>
            )}
          </Section>
        )}
      </ListRegion>
      {open?.kind === 'create' ? (
        <HolidayCreate
          today={today}
          onSaved={(date) => {
            if (Number(date.slice(0, 4)) !== year)
              setAddress({ ano: date.slice(0, 4), pagina: '1' });
          }}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'edit' ? <HolidayEdit holiday={open.holiday} onClose={close} /> : null}
      {open?.kind === 'import' ? <HolidayImport year={year} onClose={close} /> : null}
      {open?.kind === 'deactivate' ? (
        <ConfirmAction
          title={`Desativar o feriado de ${day(open.holiday.date)}?`}
          consequence="A data deixa de contar como feriado nos próximos cálculos de vencimento e no ponto. Vencimentos já gravados nas transações não são recalculados."
          confirmLabel="Desativar feriado"
          send={(options) => deleteHolidayHolidayId(open.holiday.id, options)}
          verify={async (options) =>
            !(await readBetween(dateOf(open.holiday), dateOf(open.holiday), options)).some(
              (row) => row.id === open.holiday.id,
            )
          }
          success="Feriado desativado."
          headingId={heading}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

// `typed` is the date's text as it stands: the field accepts a date only when it loses focus, and
// Salvar must work on the first press or Enter.
const emptyRow = { date: '', typed: '', description: '' };
function HolidayCreate({
  today,
  onSaved,
  onClose,
}: {
  readonly today: string;
  readonly onSaved: (firstDate: string) => void;
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [rows, setRows] = useState([{ key: 0, ...emptyRow }]);
  const [next, setNext] = useState(1);
  const change = (key: number, value: Partial<typeof emptyRow>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...value } : row)));
  const complete = rows.every((row) => parseDateInput(row.typed) !== null);
  const save = () => {
    const holidays = rows.map((row) => ({
      date: parseDateInput(row.typed)!,
      description: blankToNull(row.description),
    }));
    const dates = holidays.map((row) => String(row.date)).sort();
    void command.run((options) => postHoliday({ holidays }, options), {
      verify: async (options) => {
        const shown = await readBetween(dates[0]!, dates[dates.length - 1]!, options);
        return holidays.every((sent) =>
          shown.some(
            (row) =>
              dateOf(row) === String(sent.date) &&
              (row.description ?? null) === (sent.description?.trim() ?? null),
          ),
        );
      },
      done: () => {
        toast.showSuccess(
          countLabel(holidays.length, 'feriado adicionado.', 'feriados adicionados.'),
        );
        onSaved(dates[0]!);
        onClose();
      },
    });
  };
  return (
    <EditorDialog
      title="Adicionar feriado"
      description="A data não pode ser mudada depois: para corrigir, desative e crie de novo."
      command={command}
      dirty={rows.length > 1 || rows[0]!.typed !== '' || rows[0]!.description !== ''}
      saveDisabledReason={complete ? undefined : 'Informe uma data válida em cada linha.'}
      onSave={save}
      onClose={onClose}
    >
      {rows.map((row, index) => (
        <Fieldset key={row.key} legend={rows.length > 1 ? `Feriado ${index + 1}` : 'Feriado'}>
          <div
            onInput={(event) =>
              change(row.key, { typed: (event.target as HTMLInputElement).value })
            }
          >
            <DateInput
              label="Data"
              value={row.date}
              today={today}
              onChange={(date) => change(row.key, { date, typed: date && day(date) })}
            />
          </div>
          <FormField label="Descrição" optional>
            <Input
              value={row.description}
              autoComplete="off"
              onChange={(event) => change(row.key, { description: event.target.value })}
            />
          </FormField>
          {rows.length > 1 ? (
            <div>
              <Button
                variant="text"
                onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
              >
                Remover esta linha
              </Button>
            </div>
          ) : null}
        </Fieldset>
      ))}
      <div>
        <Button
          variant="secondary"
          disabled={rows.length >= 30}
          onClick={() => {
            setRows((current) => [...current, { key: next, ...emptyRow }]);
            setNext(next + 1);
          }}
        >
          Adicionar outra data
        </Button>
      </div>
    </EditorDialog>
  );
}

function HolidayEdit({
  holiday,
  onClose,
}: {
  readonly holiday: ResponseHolidayJson;
  readonly onClose: () => void;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  const [description, setDescription] = useState(holiday.description ?? '');
  const save = () => {
    const payload = { description: blankToNull(description) };
    void command.run((options) => putHolidayHolidayId(holiday.id, payload, options), {
      verify: async (options) =>
        (await readBetween(dateOf(holiday), dateOf(holiday), options)).some(
          (row) =>
            row.id === holiday.id &&
            (row.description ?? null) === (payload.description?.trim() ?? null),
        ),
      done: () => {
        toast.showSuccess('Descrição salva.');
        onClose();
      },
    });
  };
  return (
    <EditorDialog
      title={`Editar o feriado de ${day(holiday.date)}`}
      command={command}
      dirty={description !== (holiday.description ?? '')}
      onSave={save}
      onClose={onClose}
    >
      <FormField label="Descrição" optional>
        <Input
          value={description}
          autoComplete="off"
          onChange={(event) => setDescription(event.target.value)}
        />
      </FormField>
      <ReadOnlyField
        label="Data"
        value={day(holiday.date)}
        reason="Para mudar a data, desative e crie de novo."
      />
    </EditorDialog>
  );
}

/** Source → preview → confirmation → counts. The preview never writes; the import is sent once. */
function HolidayImport({ year, onClose }: { readonly year: number; readonly onClose: () => void }) {
  const client = useScopedApiClient();
  const command = useAdminCommand();
  const [source, setSource] = useState<BrazilianHolidayCalendarSource>('Composite');
  const [optional, setOptional] = useState(false);
  const [asked, setAsked] = useState<{
    readonly source: BrazilianHolidayCalendarSource;
    readonly includeOptionalFederal: boolean;
  } | null>(null);
  const [result, setResult] = useState<ResponseBrazilianHolidayImportJson | 'shown' | null>(null);
  const preview = useGetHolidayImportBrYearPreview(
    year,
    asked ?? { source, includeOptionalFederal: optional },
    {
      query: {
        enabled: asked !== null && result === null,
        staleTime: Infinity,
        gcTime: 0,
        retry: false,
        refetchOnWindowFocus: false,
      },
      request: { client },
    },
  );
  const current = asked?.source === source && asked.includeOptionalFederal === optional;
  const shown = current ? preview.data?.data : undefined;
  const fresh = shown?.items.filter((item) => !item.alreadyExists).length ?? 0;
  const importNow = () => {
    if (!asked) return;
    void command.run((options) => postHolidayImportBrYear(year, asked, options), {
      // The server itself marks which of these dates the branch already has.
      verify: async (options) =>
        (await getHolidayImportBrYearPreview(year, asked, options)).data.items.every(
          (item) => item.alreadyExists,
        ),
      done: (response) => setResult(response?.data ?? 'shown'),
    });
  };
  return (
    <Dialog
      open
      title={`Importar feriados nacionais de ${year}`}
      description={
        result
          ? undefined
          : 'Veja a prévia antes de importar. Datas que já existem na filial não são alteradas.'
      }
      busy={command.inFlight}
      onDismiss={onClose}
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            Concluir
          </Button>
        ) : (
          <>
            <Button variant="secondary" disabled={command.inFlight} onClick={onClose}>
              Cancelar
            </Button>
            {shown ? (
              <Button
                variant="primary"
                loading={command.inFlight}
                loadingLabel="Importando…"
                disabled={command.blocked || shown.items.length === 0}
                onClick={importNow}
              >
                Importar
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={asked !== null && current && preview.isFetching}
                loadingLabel="Buscando…"
                disabled={command.blocked}
                onClick={() => {
                  command.dismiss();
                  if (current) void preview.refetch();
                  else setAsked({ source, includeOptionalFederal: optional });
                }}
              >
                Ver prévia
              </Button>
            )}
          </>
        )
      }
    >
      {result ? (
        <ImportResult result={result} year={year} />
      ) : (
        <div className="flex flex-col gap-stack-md">
          <FormField label="Fonte">
            <NativeSelect
              value={source}
              disabled={command.blocked}
              onChange={(event) => setSource(event.target.value as BrazilianHolidayCalendarSource)}
              options={Object.values(BrazilianHolidayCalendarSource).map((value) => ({
                value,
                label: brazilianHolidayCalendarSourceLabels[value],
              }))}
            />
          </FormField>
          <Checkbox
            label="Incluir pontos facultativos federais"
            checked={optional}
            disabled={command.blocked}
            onChange={(event) => setOptional(event.target.checked)}
          />
          {asked && !current ? (
            <p role="status" className="type-helper text-text-secondary">
              As opções mudaram. Veja a prévia de novo.
            </p>
          ) : asked && preview.isError ? (
            <ReadFailure
              title="Não foi possível buscar os feriados nesta fonte."
              error={preview.error}
              retry={() => void preview.refetch()}
            />
          ) : asked && !shown ? (
            <ListLoading label="Buscando feriados" />
          ) : shown ? (
            <>
              <p role="status" className="type-body-strong">
                {countLabel(fresh, 'feriado novo', 'feriados novos')} ·{' '}
                {countLabel(shown.items.length - fresh, 'já existe', 'já existem')}
              </p>
              <ScrollTable caption={`Prévia dos feriados de ${year}`}>
                <thead>
                  <tr>
                    <Th>Data</Th>
                    <Th>Descrição</Th>
                    <Th>Tipo</Th>
                    <Th>Fonte</Th>
                  </tr>
                </thead>
                <tbody>
                  {shown.items.map((item) => (
                    <tr key={`${item.date}-${item.description}`}>
                      <Td>{day(item.date)}</Td>
                      <Td>
                        <span className="inline-flex flex-wrap items-center gap-inline-sm">
                          {item.description}
                          {item.alreadyExists ? (
                            <FeedbackBadge kind="neutral">Já existe</FeedbackBadge>
                          ) : null}
                        </span>
                      </Td>
                      <Td>{brazilianHolidayTypeLabels[item.type]}</Td>
                      <Td>{holidaySourceLabels[item.source]}</Td>
                    </tr>
                  ))}
                </tbody>
              </ScrollTable>
            </>
          ) : null}
          {command.feedback}
        </div>
      )}
    </Dialog>
  );
}

function ImportResult({
  result,
  year,
}: {
  readonly result: ResponseBrazilianHolidayImportJson | 'shown';
  readonly year: number;
}) {
  if (result === 'shown')
    return (
      <Notice kind="success" title={`Os feriados da prévia já estão em ${year}.`}>
        A resposta da importação não chegou; a leitura da filial mostra todas as datas.
      </Notice>
    );
  return (
    <div className="flex flex-col gap-stack-md">
      <Notice
        kind="success"
        title={`${countLabel(result.importedCount, 'importado', 'importados')} · ${countLabel(result.skippedCount, 'ignorado', 'ignorados')}`}
      />
      <ScrollTable caption={`Resultado da importação de ${year}`}>
        <thead>
          <tr>
            <Th>Data</Th>
            <Th>Descrição</Th>
            <Th>Situação</Th>
            <Th>Fonte</Th>
          </tr>
        </thead>
        <tbody>
          {result.items.map((item) => (
            <tr key={`${item.date}-${item.description}`}>
              <Td>{day(item.date)}</Td>
              <Td>{item.description}</Td>
              <Td>{brazilianHolidayImportStatusLabels[item.status]}</Td>
              <Td>{holidaySourceLabels[item.source]}</Td>
            </tr>
          ))}
        </tbody>
      </ScrollTable>
    </div>
  );
}
