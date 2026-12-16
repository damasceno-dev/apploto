import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  getReportHourBank,
  postPeopleHourBankEntry,
  postPeopleHourBankEntryIdRevision,
  toIfMatch,
  type HourBankEntryKind,
  type ResponseHourBankEntryJson,
  type ResponseHourBankJson,
} from '@loto/api';
import {
  formatDecimal,
  formatSignedDuration,
  hourBankEntryKindLabels,
  parseCalendarDate,
  peopleSourceCompletenessLabels,
  timeEntryStatusLabels,
  type CalendarDate,
} from '@loto/core';
import { CommandState, useDayCommand, type Reconciled } from '@/day/common';
import { useLatestState } from '@/data/use-form-draft';
import {
  KeptLeft,
  KeptNotice,
  ReportPager,
  ReportRow,
  ReportRows,
  ReportState,
  count,
  errorMessages,
  reportsKey,
  useApplyFilters,
  useOpenFromReport,
  useReport,
  useStaged,
  useOperatorOptions,
} from '@/reports/common';
import {
  cutoffParam,
  dateOf,
  dayText,
  employeeStatementPath,
  monthParam,
  monthText,
  pageParam,
  pageSizeParam,
  sameMonth,
  timeDayPath,
  type MonthRef,
} from '@/reports/contracts';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  DateField,
  FilterBar,
  FormField,
  MonthField,
  Notice,
  Radio,
  RadioGroup,
  SummaryStrip,
  TextField,
  appliedFilters,
  PageScope,
  RowActions,
} from '@/ui';
import {
  AuditLines,
  CommandPanel,
  EvidenceFields,
  LEFT,
  MOVED,
  RECOVERED_RECEIPT,
  UNREADABLE,
  peopleDurable,
  usePeopleDraft,
  usePeopleLists,
} from './common';
import {
  HOUR_KINDS,
  evidenceMissing,
  headOf,
  hourKindAction,
  hourMissing,
  hourRequest,
  hourRevision,
  hoursMissing,
  hoursText,
  hoursValue,
  isKeptHours,
  type HourInput,
  type KeptHours,
} from './contracts';

const keptOf = (editor: Editor, input: HourInput): KeptHours => ({
  ...input,
  form: editor.kind === 'new' ? 'new' : editor.cancel ? 'cancel' : 'correct',
  recordId: editor.kind === 'new' ? null : editor.entry.id,
});
const duration = (value: number | null | undefined) =>
  value === null || value === undefined ? null : formatSignedDuration(value);
type Editor =
  | { readonly kind: 'new' }
  | {
      readonly kind: 'revise';
      readonly entry: ResponseHourBankEntryJson;
      readonly cancel: boolean;
    };

/**
 * Banco de horas do funcionário: the lifetime bank from an evidenced opening, the period's
 * attendance contribution and the manager's Pagamento/Ajuste de horas — kept apart from the
 * attendance records, which these entries never change. No wage conversion happens here.
 */
export function HourBankScreen() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const lists = usePeopleLists();
  const params = useLocalSearchParams<{
    id?: string;
    year?: string;
    month?: string;
    asOf?: string;
    page?: string;
    pageSize?: string;
    focus?: string;
  }>();
  const operatorId = params.id!;
  const today = snapshot.clock!.branchLocalDate;
  const todayDate = dateOf(today)!;
  const ref = monthParam(todayDate, params.year, params.month);
  const cutoff = cutoffParam(params.asOf);
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);
  const valid = ref !== null && cutoff !== 'invalid';
  const selectedCutoff = cutoff === 'invalid' ? null : cutoff;
  const [staged, setStaged] = useStaged<{ month: MonthRef | null; cutoff: CalendarDate | null }>(
    `${ref?.year}-${ref?.month}|${cutoff}`,
    { month: ref, cutoff: selectedCutoff },
  );
  const read = useReport<ResponseHourBankJson>(
    'hour-bank',
    [operatorId, ref?.year, ref?.month, cutoff, page, pageSize],
    async (signal) =>
      (
        await getReportHourBank(
          {
            OperatorId: operatorId,
            Year: ref!.year,
            Month: ref!.month,
            ...(selectedCutoff ? { AsOfDate: selectedCutoff } : {}),
            Page: page,
            PageSize: pageSize,
          },
          { client, signal },
        )
      ).data,
    valid,
  );
  const [editor, setEditorState] = useState<Editor | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  /** A kept text whose entry takes no correction any more. */
  const [left, setLeft] = useState<KeptHours | null>(null);
  const blank = (): HourInput => ({
    kind: null,
    hours: '',
    minutes: '',
    negative: false,
    sourceDate: today,
    externalIdentity: '',
    postedOn: today,
    reason: '',
    evidence: '',
  });
  const [input, setInput] = useLatestState<HourInput>(blank);
  const person = useOperatorOptions().nameOf(operatorId);
  const draft = usePeopleDraft(`people/hour-bank/${operatorId}`, isKeptHours);
  const keep = (text: KeptHours) => draft.keep(text);
  /** A change typed in the open editor, kept on the device as it is made. */
  const edit = (patch: Partial<HourInput>) => {
    const next = setInput((now) => ({ ...now, ...patch }));
    if (editor) keep(keptOf(editor, next));
  };
  const all = lists.hours.data ?? [];
  const replaced = new Set(all.map((r) => r.previousId).filter(Boolean));
  const isHead = (id: string) => lists.hours.isSuccess && !replaced.has(id);
  /** A fresh read of the hour bank and the people lists; true only when every read succeeded. */
  const reread = async () => {
    try {
      await Promise.all([
        queries.invalidateQueries(
          { queryKey: reportsKey(snapshot.scope, 'people') },
          { throwOnError: true },
        ),
        queries.invalidateQueries(
          { queryKey: reportsKey(snapshot.scope, 'hour-bank') },
          { throwOnError: true },
        ),
      ]);
      return true;
    } catch {
      return false;
    }
  };
  const finish = (text: string) => async () => {
    setEditorState(null);
    setConfirming(false);
    setReceipt(text);
    draft.forget();
    await reread();
  };
  /** A write left unknown by an earlier visit was confirmed: what is being typed in this one stays. */
  const recovered = async () => {
    setReceipt(RECOVERED_RECEIPT);
    draft.registered(null);
    await reread();
  };
  const command = useDayCommand(peopleDurable(`people/hour-bank/${operatorId}`, recovered));
  /** Opens an editor; what it starts with is kept only from the first change on. */
  const start = (next: Editor, from: HourInput = blank()) => {
    command.settle();
    setReceipt(null);
    setInput(from);
    setEditorState(next);
  };
  // One text at a time: what is kept on the device is taken back or given up before another starts.
  const startable = !editor && !draft.undecided && !left;
  const cancel = () => {
    setEditorState(null);
    draft.drop();
  };
  /** What the history already has is not offered again from the device. */
  const discarded = (found: Reconciled) => {
    if (found === 'confirmed') draft.forget();
  };
  const submit = () => {
    if (!editor) return;
    // What is sent is the text this editor keeps: it is marked as sent on the device first.
    const text = draft.sending(keptOf(editor, input));
    if (editor.kind === 'new') {
      const body = hourRequest(operatorId, input);
      void command.run(
        JSON.stringify(['hour-entry', body]),
        (key, bound) =>
          postPeopleHourBankEntry(body, { 'Idempotency-Key': key }, { client: bound }),
        finish(`${hourKindAction[body.kind]} registrado no servidor.`),
        text,
      );
    } else {
      const body = hourRevision(editor.entry, { ...input, cancelled: editor.cancel });
      void command.run(
        JSON.stringify(['hour-entry-revision', editor.entry.id, editor.entry.version, body]),
        (key, bound) =>
          postPeopleHourBankEntryIdRevision(
            editor.entry.id,
            body,
            { 'Idempotency-Key': key, 'If-Match': toIfMatch(editor.entry.version) },
            { client: bound },
          ),
        finish(
          editor.cancel
            ? 'Movimentação cancelada no servidor.'
            : 'Movimentação corrigida no servidor.',
        ),
        text,
      );
    }
  };
  // The entry being corrected was revised meanwhile (an unknown outcome of one's own is not that).
  const revised =
    editor?.kind === 'revise' &&
    !command.locked &&
    lists.hours.isSuccess &&
    replaced.has(editor.entry.id);
  const currentEntry = revised && editor.kind === 'revise' ? headOf(all, editor.entry.id) : null;
  const moved = revised
    ? {
        now: currentEntry
          ? `${formatSignedDuration(currentEntry.signedHours)}${currentEntry.cancelled ? ' · cancelada' : ''} · versão ${currentEntry.version} · ${currentEntry.reason}`
          : null,
        adopt:
          currentEntry && !currentEntry.cancelled && editor.kind === 'revise'
            ? () => {
                const next = { ...editor, entry: currentEntry };
                setEditorState(next);
                keep(keptOf(next, input));
              }
            : null,
      }
    : null;
  if (confirming && moved) setConfirming(false);
  /** Takes a kept text back into its own editor, over the current version of its record. */
  const restore = (kept: KeptHours) => {
    const { form, recordId, ...from } = kept;
    if (form === 'new') {
      start({ kind: 'new' }, from);
      keep(kept);
      return;
    }
    const entry = recordId ? headOf(all, recordId) : null;
    if (!lists.hours.isSuccess || !entry || entry.cancelled) {
      setLeft(kept);
      return;
    }
    const next: Editor = { kind: 'revise', entry, cancel: form === 'cancel' };
    start(next, from);
    keep(keptOf(next, from));
  };
  // The report, and for a correction the history that says which entry is current.
  const totalPages = read.data ? Math.ceil(read.data.entryCount / pageSize) : 0;
  const unreadable = read.phase === 'error' || (editor?.kind === 'revise' && lists.hours.isError);
  const missing = !editor
    ? []
    : editor.kind === 'new'
      ? hourMissing(input)
      : [
          ...(editor.cancel ? [] : hoursMissing(editor.entry.kind, input)),
          ...evidenceMissing(input),
        ];
  const preview =
    editor && !(editor.kind === 'revise' && editor.cancel)
      ? hoursValue(
          input.hours,
          input.minutes,
          (editor.kind === 'new' ? input.kind : editor.entry.kind) === 'Payment' || input.negative,
        )
      : null;
  return (
    <>
      <FilterBar
        title="Período do banco de horas"
        testID="hours-filters"
        {...appliedFilters([
          {
            chosen: params.year || params.month ? (ref ? monthText(ref) : 'Mês inválido') : null,
            standard: ref ? `mês atual (${monthText(ref)})` : 'mês atual',
          },
          {
            chosen: selectedCutoff ? `Corte em ${dayText(selectedCutoff)}` : null,
            standard: 'corte do servidor',
          },
        ])}
        dirty={
          !!staged.month &&
          !!ref &&
          (!sameMonth(staged.month, ref) || staged.cutoff !== selectedCutoff)
        }
        applying={read.phase === 'updating'}
        onApply={() => {
          if (staged.month)
            apply({ year: staged.month.year, month: staged.month.month, asOf: staged.cutoff });
        }}
        onClear={() => apply({ year: null, month: null, asOf: null })}
      >
        <FormField label="Mês" required>
          <MonthField
            testID="hours-month"
            value={staged.month}
            onValueChange={(value) => setStaged((s) => ({ ...s, month: value }))}
          />
        </FormField>
        <FormField label="Corte de lançamento" optional>
          <DateField
            testID="hours-cutoff"
            value={staged.cutoff}
            today={todayDate}
            onValueChange={(value) => setStaged((s) => ({ ...s, cutoff: value }))}
          />
        </FormField>
      </FilterBar>
      {command.left && !editor ? (
        <CommandState
          command={command}
          receipt="Movimentação registrada no servidor."
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          testID="hours-pending"
        />
      ) : null}
      {receipt ? (
        <Notice
          kind="success"
          testID="hours-receipt"
          title={receipt}
          body="A frequência registrada não muda; a movimentação entra só no banco de horas."
          onDismiss={() => setReceipt(null)}
        />
      ) : null}
      {!editor &&
      !command.uncertain &&
      command.recovery === 'ready' &&
      (draft.offered?.form === 'new' || lists.hours.isSuccess) ? (
        <KeptNotice
          draft={draft}
          locked={command.locked}
          testID="hours-kept"
          details="De uma movimentação de horas."
          onRestore={restore}
        />
      ) : null}
      {left ? (
        <KeptLeft
          testID="hours-left"
          text={hoursText(left)}
          reason={LEFT}
          onDiscard={() => {
            setLeft(null);
            draft.forget();
          }}
        />
      ) : null}
      {!valid ? (
        <Notice kind="danger" testID="hours-invalid" title="Mês ou corte inválido." />
      ) : null}
      <ReportRows focusId={params.focus} loaded={read.data !== undefined} testID="hours-rows">
        {valid ? (
          <ReportState
            read={read}
            testID="hours"
            loadingLabel="Carregando o banco de horas…"
            errorTitle="Não foi possível carregar o banco de horas."
          >
            {(bank) => {
              return (
                <>
                  <PageScope
                    testID="hours-scope"
                    text={`${person ? `${person} · ` : ''}${dayText(bank.dateFrom)} a ${dayText(bank.dateTo)} · lançado até ${dayText(bank.asOfDate)}`}
                  />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
                    <Badge
                      kind="feedback"
                      tone={bank.completeness === 'Complete' ? 'info' : 'warning'}
                      label={peopleSourceCompletenessLabels[bank.completeness]}
                      context="Situação"
                    />
                    {bank.containsInProgress ? (
                      <Badge kind="feedback" tone="warning" label="Horas em andamento" />
                    ) : null}
                  </View>
                  {bank.missingInput ? (
                    <Notice kind="warning" testID="hours-missing-input" title={bank.missingInput} />
                  ) : null}
                  {bank.openingSourceDate ? (
                    <AppText variant="helper" testID="hours-opening">
                      {`Saldo inicial comprovado a partir de ${dayText(bank.openingSourceDate)}. O histórico anterior não é tratado como verificado.`}
                    </AppText>
                  ) : null}
                  <SummaryStrip
                    testID="hours-summary"
                    items={[
                      {
                        label: 'Saldo anterior',
                        value: duration(bank.carryOverHours),
                        caption:
                          bank.carryOverHours === null || bank.carryOverHours === undefined
                            ? 'Não configurado'
                            : undefined,
                      },
                      {
                        label: 'Saldo inicial no período',
                        value: formatSignedDuration(bank.periodOpeningHours),
                      },
                      {
                        label: 'Frequência do período',
                        value: formatSignedDuration(bank.attendanceContributionHours),
                      },
                      {
                        label: 'Pagamento de horas',
                        value: formatSignedDuration(bank.paymentHours),
                      },
                      {
                        label: 'Ajuste de horas',
                        value: formatSignedDuration(bank.adjustmentHours),
                      },
                      {
                        label: 'Saldo final',
                        value: duration(bank.closingBalanceHours),
                        caption:
                          bank.closingBalanceHours === null ||
                          bank.closingBalanceHours === undefined
                            ? 'Não configurado'
                            : bank.containsInProgress
                              ? 'Provisório: há horas em andamento'
                              : undefined,
                      },
                    ]}
                  />
                  <AppText variant="helper">
                    O saldo do banco é acumulado desde o saldo inicial comprovado; o saldo da
                    frequência do período é outro número. Nenhuma conversão em dinheiro é feita.
                  </AppText>
                  <Button
                    label="Voltar ao demonstrativo"
                    role="link"
                    variant="link"
                    testID="hours-open-statement"
                    onPress={() =>
                      open(employeeStatementPath(operatorId, ref, params.asOf), 'statement')
                    }
                  />
                  <AppText variant="section-title">{`Movimentações (${count(bank.entryCount)})`}</AppText>
                  {lists.hours.isError ? (
                    <Notice
                      kind="warning"
                      title="Não foi possível ler o histórico; correções ficam indisponíveis."
                      messages={errorMessages(lists.hours.error)}
                      actions={
                        <Button
                          label="Tentar novamente"
                          onPress={() => void lists.hours.refetch()}
                        />
                      }
                    />
                  ) : null}
                  {bank.entries.length === 0 ? (
                    <AppText testID="hours-no-entries">
                      {bank.entryCount === 0
                        ? 'Nenhuma movimentação até este corte.'
                        : 'Nenhuma movimentação nesta página.'}
                    </AppText>
                  ) : null}
                  {bank.entries.map((entry) => (
                    <ReportRow
                      key={entry.id}
                      id={`entry-${entry.id}`}
                      testID={`hours-entry-${entry.id}`}
                      highlight={params.focus === `entry-${entry.id}`}
                      title={`${hourBankEntryKindLabels[entry.kind]} · ${formatSignedDuration(entry.signedHours)}`}
                      badges={
                        <>
                          {entry.cancelled ? (
                            <Badge kind="feedback" tone="neutral" label="Cancelada" />
                          ) : null}
                          {entry.previousId ? (
                            <Badge kind="feedback" tone="neutral" label="Correção" />
                          ) : null}
                          {!isHead(entry.id) && lists.hours.isSuccess ? (
                            <Badge kind="feedback" tone="neutral" label="Substituída" />
                          ) : null}
                        </>
                      }
                      lines={[
                        `Origem ${dayText(entry.sourceDate)} · lançada em ${dayText(entry.postedOn)}`,
                        `Efeito no banco: ${formatSignedDuration(entry.signedContribution)}`,
                        entry.externalIdentity
                          ? `Identificação externa: ${entry.externalIdentity}`
                          : null,
                      ]}
                    >
                      <AuditLines record={entry} />
                      {isHead(entry.id) && !entry.cancelled && startable ? (
                        <RowActions>
                          <Button
                            label="Corrigir movimentação"
                            variant="link"
                            testID={`hours-entry-revise-${entry.id}`}
                            onPress={() => start({ kind: 'revise', entry, cancel: false })}
                          />
                          {entry.kind !== 'Opening' ? (
                            <Button
                              label="Cancelar movimentação"
                              variant="link"
                              testID={`hours-entry-cancel-${entry.id}`}
                              onPress={() => start({ kind: 'revise', entry, cancel: true })}
                            />
                          ) : null}
                        </RowActions>
                      ) : null}
                    </ReportRow>
                  ))}
                  {startable ? (
                    <Button
                      label="Registrar movimentação de horas"
                      testID="hours-new"
                      onPress={() => start({ kind: 'new' })}
                    />
                  ) : null}
                </>
              );
            }}
          </ReportState>
        ) : null}
        {editor ? (
          <CommandPanel
            title={
              editor.kind === 'new'
                ? 'Registrar movimentação de horas'
                : editor.cancel
                  ? 'Cancelar movimentação'
                  : 'Corrigir movimentação'
            }
            testID="hours-form"
            missing={missing}
            command={command}
            submitLabel="Revisar e registrar"
            receipt="Movimentação registrada no servidor."
            onSubmit={() => setConfirming(true)}
            onCancel={cancel}
            reread={() => void command.reconcile(reread)}
            check={reread}
            onDiscarded={discarded}
            unreadable={unreadable}
            moved={moved}
            problem={draft.problem}
          >
            {editor.kind === 'new' ? (
              <FormField label="Movimentação" required>
                <RadioGroup
                  testID="hours-kind"
                  value={input.kind}
                  disabled={command.locked}
                  onValueChange={(kind) => edit({ kind: kind as HourBankEntryKind })}
                >
                  {HOUR_KINDS.map((kind) => (
                    <Radio
                      key={kind}
                      value={kind}
                      label={hourKindAction[kind]}
                      testID={`hours-kind-${kind}`}
                    />
                  ))}
                </RadioGroup>
              </FormField>
            ) : (
              <AppText variant="helper">
                {`${hourBankEntryKindLabels[editor.entry.kind]} de ${dayText(editor.entry.sourceDate)} · ${formatSignedDuration(editor.entry.signedHours)} · versão ${editor.entry.version}. A original fica no histórico; a diferença entra no mês de lançamento.`}
              </AppText>
            )}
            {!(editor.kind === 'revise' && editor.cancel) ? (
              <>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
                  <View style={{ flexGrow: 1, minWidth: 120 }}>
                    <FormField label="Horas" required>
                      <TextField
                        kind="integer"
                        testID="hours-hours"
                        value={input.hours}
                        disabled={command.locked}
                        maxLength={5}
                        onChangeText={(hours) => edit({ hours })}
                      />
                    </FormField>
                  </View>
                  <View style={{ flexGrow: 1, minWidth: 120 }}>
                    <FormField label="Minutos" required helper="Múltiplos de 3.">
                      <TextField
                        kind="integer"
                        testID="hours-minutes"
                        value={input.minutes}
                        disabled={command.locked}
                        maxLength={2}
                        onChangeText={(minutes) => edit({ minutes })}
                      />
                    </FormField>
                  </View>
                </View>
                {(editor.kind === 'new' ? input.kind : editor.entry.kind) === 'Payment' ? (
                  <AppText variant="helper">
                    Pagamento de horas sempre reduz o banco (horas negativas).
                  </AppText>
                ) : (
                  <Checkbox
                    testID="hours-negative"
                    label="Reduz o banco (horas negativas)"
                    checked={input.negative}
                    disabled={command.locked}
                    onCheckedChange={(negative) => edit({ negative })}
                  />
                )}
                {preview !== null ? (
                  <AppText variant="helper" testID="hours-preview">
                    {`Será registrado: ${formatSignedDuration(Number(preview))} (${formatDecimal(Number(preview))} h)`}
                  </AppText>
                ) : null}
              </>
            ) : null}
            {editor.kind === 'new' ? (
              <>
                <FormField label="Data de origem" required>
                  <DateField
                    testID="hours-source"
                    value={parseCalendarDate(input.sourceDate)}
                    disabled={command.locked}
                    today={todayDate}
                    max={todayDate}
                    onValueChange={(d) => edit({ sourceDate: d ? String(d) : '' })}
                  />
                </FormField>
                <FormField
                  label="Identificação externa"
                  optional={input.kind !== 'Opening'}
                  required={input.kind === 'Opening'}
                  helper="Referência do documento de origem (obrigatória no saldo inicial); não pode repetir."
                >
                  <TextField
                    testID="hours-external"
                    value={input.externalIdentity}
                    disabled={command.locked}
                    maxLength={200}
                    onChangeText={(externalIdentity) => edit({ externalIdentity })}
                  />
                </FormField>
              </>
            ) : null}
            <EvidenceFields
              value={input}
              onChange={edit}
              today={today}
              disabled={command.locked}
              testID="hours"
            />
          </CommandPanel>
        ) : null}
        {valid && read.data ? (
          <>
            <AppText variant="section-title">{`Frequência considerada (${count(read.data.attendanceDays.length)})`}</AppText>
            {read.data.attendanceDays.map((d) => (
              <ReportRow
                key={d.date}
                id={`day-${d.date.slice(0, 10)}`}
                testID={`hours-day-${d.date.slice(0, 10)}`}
                highlight={params.focus === `day-${d.date.slice(0, 10)}`}
                title={`${dayText(d.date)} · ${timeEntryStatusLabels[d.status]}`}
                lines={[
                  `${formatDecimal(d.totalHours)} h · saldo ${formatSignedDuration(d.balanceHours)}${d.isInProgress ? ' · em andamento' : ''}`,
                  d.policyEffectiveFrom
                    ? `Regra de jornada desde ${dayText(d.policyEffectiveFrom)}`
                    : null,
                ]}
                links={[
                  {
                    label: 'Abrir ponto do dia',
                    testID: `hours-day-open-${d.date.slice(0, 10)}`,
                    onPress: () =>
                      open(
                        timeDayPath(operatorId, d.date.slice(0, 10)),
                        `day-${d.date.slice(0, 10)}`,
                      ),
                  },
                ]}
              />
            ))}
            {totalPages > 1 || page > 1 ? (
              <ReportPager
                testID="hours-pager"
                page={page}
                pageSize={pageSize}
                envelope={{
                  totalCount: read.data.entryCount,
                  totalPages,
                  hasNext: page < totalPages,
                  hasPrevious: page > 1,
                }}
                listName="Movimentações de horas"
                loading={read.phase !== 'ready'}
                onChange={(next) =>
                  apply({
                    year: params.year,
                    month: params.month,
                    asOf: params.asOf,
                    page: next.page > 1 ? next.page : null,
                    pageSize: next.pageSize === 50 ? null : next.pageSize,
                  })
                }
              />
            ) : null}
          </>
        ) : null}
      </ReportRows>
      <ConfirmDialog
        visible={confirming && !!editor}
        testID="hours-dialog"
        title={
          editor?.kind === 'revise' && editor.cancel
            ? 'Cancelar esta movimentação?'
            : 'Registrar esta movimentação?'
        }
        consequence={`Lançamento em ${dayText(input.postedOn)}. O ponto registrado não é alterado e nenhum valor em dinheiro é gerado.`}
        confirmLabel="Confirmar"
        busyLabel="Enviando…"
        busy={command.pending}
        confirmDisabled={unreadable || !!moved}
        confirmDisabledReason={unreadable ? UNREADABLE : MOVED}
        onConfirm={() => {
          if (unreadable || moved) return;
          submit();
          setConfirming(false);
        }}
        onDismiss={() => setConfirming(false)}
      >
        <AppText variant="helper" testID="hours-dialog-summary">
          {editor?.kind === 'new'
            ? `${input.kind ? hourKindAction[input.kind] : ''} · ${preview === null ? '—' : formatSignedDuration(Number(preview))} · origem ${dayText(input.sourceDate)}`
            : editor
              ? `${hourBankEntryKindLabels[editor.entry.kind]} · ${editor.cancel ? 'cancelamento' : preview === null ? '—' : formatSignedDuration(Number(preview))}`
              : ''}
        </AppText>
      </ConfirmDialog>
    </>
  );
}
