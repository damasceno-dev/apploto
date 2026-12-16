import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  getReportEmployeeStatement,
  postPeoplePayItem,
  postPeoplePayItemIdRevision,
  toIfMatch,
  type PayItemKind,
  type ResponseEmployeeStatementJson,
  type ResponsePayItemJson,
} from '@loto/api';
import {
  commissionBasisComponentLabels,
  dailyCloseStatusLabels,
  formatDecimal,
  formatPercent,
  formatSignedDuration,
  parseCalendarDate,
  payItemKindLabels,
  peopleSourceCompletenessLabels,
  timeEntryStatusLabels,
  type CalendarDate,
} from '@loto/core';
import { CommandState, useDayCommand, type Reconciled } from '@/day/common';
import { useLatestState } from '@/data/use-form-draft';
import {
  Explanation,
  KeptLeft,
  KeptNotice,
  ReportPager,
  ReportRow,
  ReportRows,
  ReportState,
  ReturnTarget,
  count,
  errorMessages,
  money,
  plural,
  reportsKey,
  signedMoney,
  useApplyFilters,
  useOpenFromReport,
  useOperatorOptions,
  useReport,
  useStaged,
  varianceText,
} from '@/reports/common';
import {
  cutoffParam,
  dateOf,
  dayText,
  hourBankPath,
  monthOf,
  monthParam,
  monthText,
  monthWindow,
  pageParam,
  pageSizeParam,
  payConfigPath,
  personalDifferencesPath,
  sameMonth,
  sessionReviewPath,
  specialDrawsPath,
  timeDayPath,
  transactionPath,
  type MonthRef,
  monthKey,
} from '@/reports/contracts';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  ConfirmDialog,
  DateField,
  Disclosure,
  FilterBar,
  FormField,
  MoneyInput,
  MonthField,
  Notice,
  Select,
  SummaryStrip,
  TextField,
  appliedFilters,
  RuledSection,
  PageScope,
  RowActions,
} from '@/ui';
import {
  AuditLines,
  CommandPanel,
  EvidenceFields,
  LEFT,
  PrintActions,
  RECOVERED_RECEIPT,
  UNREADABLE,
  peopleDurable,
  usePeopleDraft,
  usePeopleLists,
} from './common';
import {
  commissionRequest,
  digitsMoney,
  evidenceMissing,
  headOf,
  heads,
  isKeptPay,
  monthStart,
  payItemMissing,
  payItemRequest,
  payItemRevision,
  payText,
  positive,
  revisableCommission,
  uuidIn,
  type Evidence,
  type KeptPay,
  type PayItemInput,
  feeChanged,
  feeDistributable,
} from './contracts';

type Editor =
  | { readonly kind: 'new' }
  | { readonly kind: 'revise'; readonly item: ResponsePayItemJson; readonly cancel: boolean }
  | { readonly kind: 'commission' }
  | { readonly kind: 'commission-revise'; readonly item: ResponsePayItemJson };

/** What an open confirmation shows and sends: fixed when it opens, for the month it opened in. */
interface Review {
  readonly period: string;
  readonly sourceMonth: string;
  readonly monthLabel: string;
  readonly operatorName: string;
  readonly asOf: string;
  readonly proposal: { readonly calculationId: string; readonly amount: number } | null;
}

interface RevisionInput extends Evidence {
  readonly amount: string;
  readonly deductionPolicy: string;
}
interface CommissionInput extends Evidence {
  readonly categoryId: string | null;
  readonly sourceDate: string;
}
/** An open form's month and cutoff, in words. */
const periodText = (period: string) => {
  const [key, at] = period.split('|') as [string, string];
  return `${monthText(monthFromKey(key))}${at ? `, com corte em ${dayText(at)}` : ''}`;
};
const monthFromKey = (key: string): MonthRef => ({
  year: Number(key.slice(0, 4)),
  month: Number(key.slice(5, 7)),
});
const keptItem = (month: string, input: PayItemInput): KeptPay => ({
  ...input,
  form: 'new',
  month,
  recordId: null,
});
const keptRevision = (
  month: string,
  editor: Editor & { kind: 'revise' },
  { amount, deductionPolicy, postedOn, reason, evidence }: RevisionInput,
): KeptPay => ({
  form: editor.cancel ? 'cancel' : 'correct',
  month,
  recordId: editor.item.id,
  categoryId: null,
  kind: null,
  sourceDate: '',
  amount,
  deductionPolicy,
  postedOn,
  reason,
  evidence,
});
const keptCommission = (
  month: string,
  prior: ResponsePayItemJson | null,
  { categoryId, sourceDate, postedOn, reason, evidence }: CommissionInput,
): KeptPay => ({
  form: prior ? 'commission-correct' : 'commission',
  month,
  recordId: prior?.id ?? null,
  categoryId,
  kind: null,
  sourceDate,
  amount: '',
  deductionPolicy: '',
  postedOn,
  reason,
  evidence,
});

const hours = (value: number) => `${formatDecimal(value)} h`;
const STALE = 'O demonstrativo mudou desde que esta confirmação foi aberta. Volte e confira.';

/**
 * Employee statement (demonstrativo gerencial): one employee and month at a posting cutoff, with
 * the recorded pay items, the informational commission proposal and the operational evidence.
 * Recorded items are not payments; nothing is deducted automatically and no differences become a
 * deduction. Every action posts a typed, versioned and idempotent command and rereads.
 */
export function StatementScreen() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const queries = useQueryClient();
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const operators = useOperatorOptions();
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
  const read = useReport<ResponseEmployeeStatementJson>(
    'employee-statement',
    [operatorId, ref?.year, ref?.month, cutoff, page, pageSize],
    async (signal) =>
      (
        await getReportEmployeeStatement(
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
  // An editor, its confirmation and its receipt belong to the month and cutoff they were opened in:
  // under another one they are neither shown nor sent, and what was typed waits for its own.
  const period = `${ref ? monthKey(ref) : ''}|${selectedCutoff ?? ''}`;
  const [opened, setOpened] = useState<{
    readonly period: string;
    readonly editor: Editor;
  } | null>(null);
  const editor = opened?.period === period ? opened.editor : null;
  const [review, setReview] = useState<Review | null>(null);
  const setEditor = (editorNow: Editor | null) => {
    const next = editorNow && { period, editor: editorNow };
    setOpened(next);
    setReview(null);
    return next;
  };
  if (review && review.period !== period) setReview(null);
  const [receipt, setReceipt] = useState<{
    readonly text: string;
    readonly month: string | null;
  } | null>(null);
  const emptyEvidence = (): Evidence => ({ postedOn: today, reason: '', evidence: '' });
  const [item, setItem] = useLatestState<PayItemInput>(() => ({
    categoryId: null,
    kind: null,
    amount: '',
    sourceDate: '',
    deductionPolicy: '',
    ...emptyEvidence(),
  }));
  const [revision, setRevision] = useLatestState<RevisionInput>(() => ({
    amount: '',
    deductionPolicy: '',
    ...emptyEvidence(),
  }));
  const [commission, setCommission] = useLatestState<CommissionInput>(() => ({
    categoryId: null,
    sourceDate: '',
    ...emptyEvidence(),
  }));
  const draft = usePeopleDraft(`people/statement/${operatorId}`, isKeptPay);
  /** A kept text whose record takes no change any more. */
  const [left, setLeft] = useState<KeptPay | null>(null);
  const month = ref ? monthKey(ref) : '';
  const keep = (owner: object | null, text: KeptPay) => draft.keep(text, owner);
  // A change typed in the open editor, kept on the device as it is made.
  const editItem = (patch: Partial<PayItemInput>) => {
    const next = setItem((now) => ({ ...now, ...patch }));
    keep(opened, keptItem(month, next));
  };
  const editRevision = (patch: Partial<RevisionInput>) => {
    const next = setRevision((now) => ({ ...now, ...patch }));
    if (editor?.kind === 'revise') keep(opened, keptRevision(month, editor, next));
  };
  const editCommission = (patch: Partial<CommissionInput>) => {
    const next = setCommission((now) => ({ ...now, ...patch }));
    keep(
      opened,
      keptCommission(month, editor?.kind === 'commission-revise' ? editor.item : null, next),
    );
  };
  /** A fresh read of the statement and the people lists; true only when every read succeeded. */
  const reread = async () => {
    try {
      await Promise.all([
        queries.invalidateQueries(
          { queryKey: reportsKey(snapshot.scope, 'people') },
          { throwOnError: true },
        ),
        queries.invalidateQueries(
          { queryKey: reportsKey(snapshot.scope, 'employee-statement') },
          { throwOnError: true },
        ),
      ]);
      return true;
    } catch {
      return false;
    }
  };
  /** The confirmed write's own editor is closed, and no other; its receipt names its month. */
  const finish = (text: string, month: string) => {
    const own = opened;
    return async () => {
      setOpened((now) => (now === own ? null : now));
      setReceipt({ text, month });
      // The text of another month's editor, opened meanwhile, stays.
      draft.registered(own);
      await reread();
    };
  };
  const command = useDayCommand(
    peopleDurable(`people/statement/${operatorId}`, async () => {
      setReceipt({ text: RECOVERED_RECEIPT, month: null });
      // What an earlier visit typed is registered now; what is being typed in this one stays.
      draft.registered(null);
      await reread();
    }),
  );
  const categories = heads(lists.categories.data ?? []).filter((c) => c.enabled);
  const allItems = lists.payItems.data ?? [];
  const replaced = new Set(allItems.map((r) => r.previousId).filter(Boolean));
  const isHead = (id: string) => lists.payItems.isSuccess && !replaced.has(id);
  const ifMatch = (version: number) => toIfMatch(version);

  // Only the month on screen: while another one is read, the previous one's figures stay in view.
  const statement = read.fresh ? read.data : undefined;
  const sourceMonth = ref ? monthStart(ref.year, ref.month) : '';
  const commissionNow = statement?.commission;
  const registrable =
    commissionNow?.completeness === 'Complete' &&
    !!commissionNow.calculationId &&
    (commissionNow.proposedAmount ?? 0) > 0 &&
    !commissionNow.recordedPayItemId;
  // The current, uncancelled head only: a cancelled commission is terminal on the server.
  const revisable = commissionNow
    ? revisableCommission(commissionNow, lists.payItems.isSuccess ? allItems : null)
    : null;
  /** Opens the confirmation over what the statement says now; it shows and sends exactly that. */
  const startReview = () => {
    if (!statement || !ref || !editor) return;
    const c = statement.commission;
    // A recorded item keeps its own source month, whichever month's statement lists it.
    const own = editor.kind === 'revise' ? dateOf(editor.item.sourceMonth) : null;
    setReview({
      period,
      sourceMonth,
      monthLabel: monthText(own ? monthOf(own) : ref),
      operatorName: statement.operatorName,
      asOf: statement.asOfDate,
      proposal:
        c.calculationId && (c.proposedAmount ?? 0) > 0
          ? { calculationId: c.calculationId, amount: c.proposedAmount! }
          : null,
    });
  };
  const commissioning = editor?.kind === 'commission' || editor?.kind === 'commission-revise';
  // A proposal that changed since the confirmation opened is another one, confirmed on its own.
  const stale =
    !!review &&
    (!statement ||
      (commissioning &&
        (statement.commission.calculationId !== review.proposal?.calculationId ||
          statement.commission.proposedAmount !== review.proposal?.amount ||
          statement.asOfDate !== review.asOf)));
  const submit = () => {
    if (!editor || !review) return;
    // What is sent is the text this editor keeps: it is marked as sent on the device first.
    const text = draft.sending(
      editor.kind === 'new'
        ? keptItem(month, item)
        : editor.kind === 'revise'
          ? keptRevision(month, editor, revision)
          : keptCommission(
              month,
              editor.kind === 'commission-revise' ? editor.item : null,
              commission,
            ),
      opened,
    );
    if (editor.kind === 'new') {
      const body = payItemRequest(operatorId, review.sourceMonth, item);
      void command.run(
        JSON.stringify(['pay-item', body]),
        (key, bound) => postPeoplePayItem(body, { 'Idempotency-Key': key }, { client: bound }),
        finish('Item registrado no servidor.', review.monthLabel),
        text,
      );
    } else if (editor.kind === 'revise') {
      const body = payItemRevision(editor.item, { ...revision, cancelled: editor.cancel });
      void command.run(
        JSON.stringify(['pay-item-revision', editor.item.id, editor.item.version, body]),
        (key, bound) =>
          postPeoplePayItemIdRevision(
            editor.item.id,
            body,
            { 'Idempotency-Key': key, 'If-Match': ifMatch(editor.item.version) },
            { client: bound },
          ),
        finish(
          editor.cancel ? 'Item cancelado no servidor.' : 'Item corrigido no servidor.',
          review.monthLabel,
        ),
        text,
      );
    } else if (review.proposal) {
      const prior = editor.kind === 'commission-revise' ? editor.item : null;
      const body = commissionRequest(
        operatorId,
        review.sourceMonth,
        review.proposal,
        prior ? prior.categoryId : commission.categoryId!,
        prior ? prior.sourceDate.slice(0, 10) : commission.sourceDate,
        { ...commission, postedOn: review.asOf.slice(0, 10) },
        prior,
      );
      if (prior)
        void command.run(
          JSON.stringify(['commission-revision', prior.id, prior.version, body]),
          (key, bound) =>
            postPeoplePayItemIdRevision(
              prior.id,
              body,
              { 'Idempotency-Key': key, 'If-Match': ifMatch(prior.version) },
              { client: bound },
            ),
          finish('Comissão revisada no servidor.', review.monthLabel),
          text,
        );
      else
        void command.run(
          JSON.stringify(['commission', body]),
          (key, bound) => postPeoplePayItem(body, { 'Idempotency-Key': key }, { client: bound }),
          finish('Comissão registrada no servidor.', review.monthLabel),
          text,
        );
    }
  };
  const startNew = () => {
    command.settle();
    setReceipt(null);
    setLeft(null);
    setItem({
      categoryId: null,
      kind: null,
      amount: '',
      sourceDate: '',
      deductionPolicy: '',
      ...emptyEvidence(),
    });
    setEditor({ kind: 'new' });
  };
  const startRevision = (target: ResponsePayItemJson, cancel: boolean) => {
    command.settle();
    setReceipt(null);
    setLeft(null);
    setRevision({
      amount: '',
      deductionPolicy: target.deductionPolicy ?? '',
      ...emptyEvidence(),
    });
    setEditor({ kind: 'revise', item: target, cancel });
  };
  const startCommission = (prior: ResponsePayItemJson | null) => {
    command.settle();
    setReceipt(null);
    setLeft(null);
    setCommission({ categoryId: null, sourceDate: '', ...emptyEvidence() });
    setEditor(prior ? { kind: 'commission-revise', item: prior } : { kind: 'commission' });
  };
  const cancel = () => {
    setEditor(null);
    draft.drop();
  };
  /** What the history already has is not offered again from the device. */
  const discarded = (found: Reconciled) => {
    if (found === 'confirmed') draft.forget();
  };
  /** Takes a kept text back into its own editor, over the current version of its record. */
  const restore = (kept: KeptPay) => {
    const { postedOn, reason, evidence, amount, deductionPolicy, categoryId, sourceDate } = kept;
    const record = kept.recordId ? headOf(allItems, kept.recordId) : null;
    command.settle();
    setReceipt(null);
    setLeft(null);
    if (kept.form === 'new') {
      const { kind } = kept;
      setItem({
        categoryId,
        kind,
        amount,
        sourceDate,
        deductionPolicy,
        postedOn,
        reason,
        evidence,
      });
      keep(setEditor({ kind: 'new' }), kept);
    } else if ((kept.form === 'correct' || kept.form === 'cancel') && record && !record.cancelled) {
      setRevision({ amount, deductionPolicy, postedOn, reason, evidence });
      keep(setEditor({ kind: 'revise', item: record, cancel: kept.form === 'cancel' }), kept);
    } else if (kept.form === 'commission' && registrable) {
      setCommission({ categoryId, sourceDate, postedOn, reason, evidence });
      keep(setEditor({ kind: 'commission' }), kept);
    } else if (kept.form === 'commission-correct' && revisable) {
      setCommission({ categoryId, sourceDate, postedOn, reason, evidence });
      keep(setEditor({ kind: 'commission-revise', item: revisable }), kept);
    } else setLeft(kept);
  };
  // The item an open correction starts from was revised meanwhile (an unknown outcome of one's own
  // is not that).
  const corrected =
    editor?.kind === 'revise' || editor?.kind === 'commission-revise' ? editor.item : null;
  const revised =
    !!corrected && !command.locked && lists.payItems.isSuccess && replaced.has(corrected.id);
  const latest = revised ? headOf(allItems, corrected.id) : null;
  const moved = revised
    ? {
        now: latest
          ? `${money(latest.amount)}${latest.cancelled ? ' · cancelado' : ''} · versão ${latest.version} · ${latest.reason}`
          : null,
        adopt:
          editor?.kind === 'revise' && latest && !latest.cancelled
            ? () =>
                keep(
                  setEditor({ ...editor, item: latest }),
                  keptRevision(month, { ...editor, item: latest }, revision),
                )
            : editor?.kind === 'commission-revise' && revisable
              ? () =>
                  keep(
                    setEditor({ kind: 'commission-revise', item: revisable }),
                    keptCommission(month, revisable, commission),
                  )
              : null,
      }
    : null;
  if (review && moved) setReview(null);
  // A category is chosen among the current ones: one that was revised or disabled is asked again.
  const itemCategory = categories.find((cat) => cat.id === item.categoryId);
  const commissionCategory = categories.find(
    (cat) => cat.kind === 'Addition' && cat.id === commission.categoryId,
  );
  const missing = !editor
    ? []
    : editor.kind === 'new'
      ? payItemMissing({ ...item, categoryId: itemCategory?.id ?? null })
      : editor.kind === 'revise'
        ? [
            ...(editor.cancel || positive(revision.amount) ? [] : ['o novo valor']),
            ...(editor.item.kind === 'Deduction' &&
            !editor.cancel &&
            !revision.deductionPolicy.trim()
              ? ['a política do desconto']
              : []),
            ...evidenceMissing(revision),
          ]
        : [
            ...((editor.kind === 'commission' ? registrable : revisable?.id === editor.item.id)
              ? []
              : ['a proposta completa do servidor']),
            ...(editor.kind === 'commission' && !commissionCategory ? ['a categoria'] : []),
            ...(editor.kind === 'commission' && !commission.sourceDate ? ['a data de origem'] : []),
            ...evidenceMissing({ ...commission, postedOn: statement?.asOfDate ?? '' }),
          ];
  // The statement, and the history each write rests on: the categories of a new item or commission,
  // the items a correction, a cancellation or a commission builds on.
  const unreadable =
    read.phase === 'error' ||
    (!!editor && editor.kind !== 'new' && lists.payItems.isError) ||
    (!!editor && ['new', 'commission'].includes(editor.kind) && lists.categories.isError);
  const nameOf = (id: string | null | undefined) =>
    id ? (operators.nameOf(id) ?? 'Pessoa fora das opções atuais') : '—';
  const s = read.data;
  const c = s?.commission;
  const activeDraw = heads(lists.draws.data ?? []).some((d) => d.enabled);
  // A form still open in another month or cutoff, with what was typed in it.
  const elsewhere = opened && opened.period !== period ? opened : null;
  // Of the month on screen only; nothing is offered over the previous one's figures. One text at a
  // time: what is kept on the device, or open in another month, is taken back or given up before
  // another form starts (it would take its place on the screen and on the device).
  const offered = read.fresh && !editor && !elsewhere && !draft.undecided && !left;
  const resubmit = [
    ...new Set((c?.missingInputs ?? []).flatMap((m) => (/sess[aã]o/i.test(m) ? uuidIn(m) : []))),
  ];
  const pages =
    s && c
      ? Math.max(
          s.payItemCount,
          s.sessionCount,
          s.differences.totalCount,
          c.basisSourceCount,
          s.hourBank.entryCount,
        )
      : 0;
  const totalPages = s ? Math.ceil(pages / s.pageSize) : 0;
  const window = s
    ? { from: dateOf(s.dateFrom)!, to: dateOf(s.dateTo)! }
    : monthWindow(ref ?? monthOf(todayDate));
  /** A row inside a disclosure: the disclosure it was opened from is open again on the way back. */
  const returning = (group: string) => !!params.focus?.startsWith(`${group}-`);
  return (
    <>
      <FilterBar
        title="Período do demonstrativo"
        testID="statement-filters"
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
            testID="statement-month"
            value={staged.month}
            onValueChange={(value) => setStaged((s) => ({ ...s, month: value }))}
          />
        </FormField>
        <FormField
          label="Corte de lançamento"
          optional
          helper="Vazio usa o corte padrão do servidor."
        >
          <DateField
            testID="statement-cutoff"
            value={staged.cutoff}
            today={todayDate}
            onValueChange={(value) => setStaged((s) => ({ ...s, cutoff: value }))}
          />
        </FormField>
      </FilterBar>
      <Button
        label="Atualizar demonstrativo"
        variant="secondary"
        testID="statement-refresh"
        disabled={read.phase === 'loading' || read.phase === 'updating'}
        onPress={read.refetch}
      />
      {command.left && !editor ? (
        <CommandState
          command={command}
          receipt="Operação registrada no servidor."
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          testID="statement-pending"
        />
      ) : null}
      {!editor &&
      !command.uncertain &&
      command.recovery === 'ready' &&
      statement &&
      lists.payItems.isSuccess &&
      lists.categories.isSuccess ? (
        draft.offered && draft.offered.month !== month ? (
          <Notice
            kind="warning"
            testID="statement-kept-elsewhere"
            title="Há texto guardado neste dispositivo."
            body={`Do demonstrativo de ${monthText(monthFromKey(draft.offered.month))}. Ainda não foi salvo no servidor.`}
            actions={
              <>
                <Button
                  label={`Abrir ${monthText(monthFromKey(draft.offered.month))}`}
                  testID="statement-kept-open"
                  onPress={() => apply({ ...monthFromKey(draft.offered!.month), asOf: null })}
                />
                <Button
                  label="Descartar texto guardado"
                  variant="secondary"
                  testID="statement-kept-elsewhere-discard"
                  onPress={draft.forget}
                />
              </>
            }
          />
        ) : (
          <KeptNotice
            draft={draft}
            locked={command.locked}
            testID="statement-kept"
            details="De um item ou da comissão deste mês."
            onRestore={restore}
          />
        )
      ) : null}
      {elsewhere ? (
        <Notice
          kind="warning"
          testID="statement-elsewhere"
          title={`Há um formulário aberto em ${periodText(elsewhere.period)}.`}
          body="O que você digitou nele continua guardado neste dispositivo. Termine ou descarte antes de abrir outro."
          actions={
            <>
              <Button
                label={`Abrir ${periodText(elsewhere.period)}`}
                testID="statement-elsewhere-open"
                onPress={() => {
                  const [key, at] = elsewhere.period.split('|') as [string, string];
                  apply({ ...monthFromKey(key), asOf: at || null });
                }}
              />
              <Button
                label="Descartar formulário"
                variant="secondary"
                testID="statement-elsewhere-discard"
                disabled={command.pending || command.uncertain}
                onPress={cancel}
              />
            </>
          }
        />
      ) : null}
      {left ? (
        <KeptLeft
          testID="statement-left"
          text={payText(
            left,
            lists.categories.data?.find((cat) => cat.id === left.categoryId)?.name ?? null,
          )}
          reason={LEFT}
          onDiscard={() => {
            setLeft(null);
            draft.forget();
          }}
        />
      ) : null}
      {receipt ? (
        <Notice
          kind="success"
          testID="statement-receipt"
          title={receipt.text}
          body={`${receipt.month ? `Mês de origem: ${receipt.month}. ` : ''}Registrado; não é confirmação de pagamento.`}
          onDismiss={() => setReceipt(null)}
        />
      ) : null}
      {!valid ? (
        <Notice kind="danger" testID="statement-invalid" title="Mês ou corte inválido." />
      ) : null}
      <ReportRows focusId={params.focus} loaded={read.data !== undefined} testID="statement-rows">
        {valid ? (
          <ReportState
            read={read}
            testID="statement"
            loadingLabel="Carregando o demonstrativo…"
            errorTitle="Não foi possível carregar o demonstrativo."
          >
            {(s) => (
              <>
                <PageScope
                  testID="statement-person"
                  text={`${s.operatorName} · ${monthText(monthFromKey(s.dateFrom.slice(0, 7)))}`}
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
                  {!s.operatorActive ? (
                    <Badge kind="feedback" tone="neutral" label="Inativo" />
                  ) : null}
                  {s.isLockedPeriod ? (
                    <Badge kind="feedback" tone="neutral" label="Período bloqueado" />
                  ) : null}
                </View>
                <AppText variant="helper" testID="statement-scope">
                  {`${dayText(s.dateFrom)} a ${dayText(s.dateTo)} · lançado até ${dayText(s.asOfDate)} · revisão do contrato ${s.contractRevision}`}
                </AppText>
                <SummaryStrip
                  testID="statement-summary"
                  items={[
                    { label: 'Acréscimos registrados', value: money(s.recordedAdditions) },
                    { label: 'Descontos registrados', value: money(s.recordedDeductions) },
                    {
                      label: 'Total de itens registrados',
                      value: signedMoney(s.recordedPaySignedTotal),
                    },
                    { label: 'Itens', value: count(s.payItemCount) },
                  ]}
                />
                <Explanation testID="statement-meaning">
                  {`${s.representsPayment ? 'O servidor marca estes itens como pagamento.' : 'Registrado, sem confirmação de pagamento.'} ${s.automaticPayrollDeduction ? 'O servidor informa desconto automático.' : 'Não há desconto automático em folha.'}`}
                </Explanation>
                <Disclosure label="Limites deste demonstrativo" testID="statement-limitations">
                  {s.limitations.map((line) => (
                    <AppText key={line} variant="helper">
                      {line}
                    </AppText>
                  ))}
                </Disclosure>
                <PrintActions
                  key={period}
                  disabled={!read.fresh}
                  params={{
                    OperatorId: operatorId,
                    Year: ref!.year,
                    Month: ref!.month,
                    AsOfDate: s.asOfDate.slice(0, 10),
                  }}
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
                  <Button
                    label="Banco de horas"
                    role="link"
                    variant="secondary"
                    testID="statement-open-hours"
                    onPress={() => open(hourBankPath(operatorId, ref, params.asOf), 'hours')}
                  />
                  <Button
                    label="Comissão e categorias"
                    role="link"
                    variant="secondary"
                    testID="statement-open-config"
                    onPress={() => open(payConfigPath(operatorId), 'config')}
                  />
                </View>

                <AppText variant="section-title">{`Itens registrados (${count(s.payItemCount)})`}</AppText>
                {lists.payItems.isError ? (
                  <Notice
                    kind="warning"
                    title="Não foi possível ler o histórico de itens; correções ficam indisponíveis."
                    messages={errorMessages(lists.payItems.error)}
                    actions={
                      <Button
                        label="Tentar novamente"
                        onPress={() => void lists.payItems.refetch()}
                      />
                    }
                  />
                ) : null}
                {s.payItems.length === 0 ? (
                  <AppText testID="statement-no-items">
                    {s.payItemCount === 0
                      ? 'Nenhum item registrado neste mês.'
                      : 'Nenhum item nesta página.'}
                  </AppText>
                ) : null}
                {s.payItems.map((row) => (
                  <ReportRow
                    key={row.id}
                    id={`item-${row.id}`}
                    testID={`statement-item-${row.id}`}
                    highlight={params.focus === `item-${row.id}`}
                    title={`${row.categoryName} · ${payItemKindLabels[row.kind]} · ${money(row.amount)}`}
                    badges={
                      <>
                        {row.cancelled ? (
                          <Badge kind="feedback" tone="neutral" label="Cancelado" />
                        ) : null}
                        {row.previousId ? (
                          <Badge kind="feedback" tone="neutral" label="Correção" />
                        ) : null}
                        {row.commissionCalculationId ? (
                          <Badge kind="feedback" tone="info" label="Comissão" />
                        ) : null}
                        {!isHead(row.id) && lists.payItems.isSuccess ? (
                          <Badge kind="feedback" tone="neutral" label="Substituído" />
                        ) : null}
                      </>
                    }
                    lines={[
                      `Origem ${dayText(row.sourceDate)} (mês ${dayText(row.sourceMonth).slice(3)}) · lançado em ${dayText(row.postedOn)}`,
                      `Efeito neste lançamento: ${signedMoney(row.signedContribution)}`,
                      row.deductionPolicy ? `Política do desconto: ${row.deductionPolicy}` : null,
                    ]}
                  >
                    <AuditLines record={row} />
                    {isHead(row.id) && !row.cancelled && offered ? (
                      <RowActions>
                        {!row.commissionCalculationId ? (
                          <Button
                            label="Corrigir item"
                            variant="link"
                            testID={`statement-item-revise-${row.id}`}
                            onPress={() => startRevision(row, false)}
                          />
                        ) : null}
                        <Button
                          label="Cancelar item"
                          variant="link"
                          testID={`statement-item-cancel-${row.id}`}
                          onPress={() => startRevision(row, true)}
                        />
                      </RowActions>
                    ) : null}
                  </ReportRow>
                ))}
                {offered ? (
                  <Button
                    label="Registrar item"
                    testID="statement-item-new"
                    disabled={!lists.categories.isSuccess}
                    onPress={startNew}
                  />
                ) : null}
              </>
            )}
          </ReportState>
        ) : null}
        {/* The editors stay on screen while the statement is read again or cannot be read. */}
        {editor?.kind === 'new' ? (
          <CommandPanel
            title="Registrar item"
            testID="statement-item-form"
            missing={missing}
            command={command}
            submitLabel="Revisar e registrar"
            receipt="Item registrado no servidor."
            onSubmit={startReview}
            onCancel={cancel}
            reread={() => void command.reconcile(reread)}
            check={reread}
            onDiscarded={discarded}
            unreadable={unreadable}
            moved={moved}
            problem={draft.problem}
          >
            <FormField label="Categoria" required>
              <Select
                testID="statement-item-category"
                options={categories.map((cat) => ({
                  value: cat.id,
                  label: `${cat.name} · ${payItemKindLabels[cat.kind]}`,
                }))}
                value={itemCategory?.id ?? null}
                disabled={command.locked}
                onValueChange={(value) =>
                  editItem({
                    categoryId: value,
                    kind: (categories.find((cat) => cat.id === value)?.kind ??
                      null) as PayItemKind | null,
                  })
                }
                emptyText="Nenhuma categoria ativa. Cadastre em Comissão e categorias."
              />
            </FormField>
            <FormField
              label="Valor"
              required
              helper="Sempre positivo; o tipo da categoria define acréscimo ou desconto."
            >
              <MoneyInput
                testID="statement-item-amount"
                value={item.amount}
                disabled={command.locked}
                onValueChange={(amount) => editItem({ amount })}
              />
            </FormField>
            <FormField label="Data de origem" required helper={`Dentro de ${monthText(ref!)}.`}>
              <DateField
                testID="statement-item-source"
                value={parseCalendarDate(item.sourceDate)}
                disabled={command.locked}
                today={todayDate}
                min={window.from}
                max={window.to < todayDate ? window.to : todayDate}
                onValueChange={(d) => editItem({ sourceDate: d ? String(d) : '' })}
              />
            </FormField>
            {item.kind === 'Deduction' ? (
              <FormField
                label="Política do desconto"
                required
                helper="A regra ou o acordo que autoriza este desconto. Nenhum desconto é inferido."
              >
                <TextField
                  testID="statement-item-policy"
                  kind="textarea"
                  value={item.deductionPolicy}
                  disabled={command.locked}
                  maxLength={1000}
                  onChangeText={(deductionPolicy) => editItem({ deductionPolicy })}
                />
              </FormField>
            ) : null}
            <EvidenceFields
              value={item}
              onChange={editItem}
              today={today}
              disabled={command.locked}
              testID="statement-item"
            />
          </CommandPanel>
        ) : null}
        {editor?.kind === 'revise' ? (
          <CommandPanel
            title={editor.cancel ? 'Cancelar item' : 'Corrigir item'}
            testID="statement-revision-form"
            missing={missing}
            command={command}
            submitLabel={editor.cancel ? 'Revisar e cancelar' : 'Revisar e corrigir'}
            receipt="Revisão registrada no servidor."
            onSubmit={startReview}
            onCancel={cancel}
            reread={() => void command.reconcile(reread)}
            check={reread}
            onDiscarded={discarded}
            unreadable={unreadable}
            moved={moved}
            problem={draft.problem}
          >
            <AppText variant="helper">
              {`${editor.item.categoryName} · ${payItemKindLabels[editor.item.kind]} · ${money(editor.item.amount)} · versão ${editor.item.version}. O original fica no histórico; o efeito entra no mês de lançamento.`}
            </AppText>
            {!editor.cancel ? (
              <FormField label="Novo valor" required>
                <MoneyInput
                  testID="statement-revision-amount"
                  value={revision.amount}
                  disabled={command.locked}
                  onValueChange={(amount) => editRevision({ amount })}
                />
              </FormField>
            ) : null}
            {editor.item.kind === 'Deduction' && !editor.cancel ? (
              <FormField label="Política do desconto" required>
                <TextField
                  testID="statement-revision-policy"
                  kind="textarea"
                  value={revision.deductionPolicy}
                  disabled={command.locked}
                  maxLength={1000}
                  onChangeText={(deductionPolicy) => editRevision({ deductionPolicy })}
                />
              </FormField>
            ) : null}
            <EvidenceFields
              value={revision}
              onChange={editRevision}
              today={today}
              disabled={command.locked}
              testID="statement-revision"
            />
          </CommandPanel>
        ) : null}
        {valid && s && c ? (
          <RuledSection title="Comissão calculada — proposta" testID="statement-commission">
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
              <Badge
                kind="feedback"
                tone={c.completeness === 'Complete' ? 'info' : 'warning'}
                label={peopleSourceCompletenessLabels[c.completeness]}
                context="Situação da comissão"
              />
            </View>
            <AppText testID="statement-commission-proposal">
              {c.proposedAmount === null || c.proposedAmount === undefined
                ? 'Proposta não calculada enquanto faltam dados.'
                : `Proposta: ${money(c.proposedAmount)} · base conhecida ${signedMoney(c.knownBasis)}`}
            </AppText>
            <AppText variant="helper">
              Informativa: só passa a item registrado quando você registra a proposta exata.
            </AppText>
            {c.missingInputs.length ? (
              <Notice
                kind="warning"
                testID="statement-commission-missing"
                title="O que falta para a comissão"
                messages={c.missingInputs}
              />
            ) : null}
            {[...new Set([...resubmit, ...s.unresolvedCustodySessionIds])].map((sessionId) => (
              <Button
                key={sessionId}
                label="Conferir e ressubmeter a sessão"
                role="link"
                variant="secondary"
                accessibilityLabel={`Conferir e ressubmeter a sessão ${sessionId}`}
                testID={`statement-resubmit-${sessionId}`}
                onPress={() => open(sessionReviewPath(sessionId), `session-${sessionId}`)}
              />
            ))}
            {c.recordedPayItemId ? (
              <AppText testID="statement-commission-recorded">
                {`Registrado no mês de origem: ${money(c.recordedSourceMonthAmount)}${c.differenceFromRecorded === null || c.differenceFromRecorded === undefined ? '' : ` · diferença para a proposta ${signedMoney(c.differenceFromRecorded)}`}${c.requiresReconciliation ? ' · precisa de revisão' : ''}`}
              </AppText>
            ) : null}
            {c.rules.map((rule) => (
              <AppText key={rule.id} variant="helper" selectable>
                {`Regra ${dayText(rule.effectiveFrom)} a ${dayText(rule.effectiveTo)} · ${formatPercent(rule.ratePercent)} · ${[rule.includeBolaoFee ? 'Tarifa Bolão' : null, rule.includeSpecialFee ? 'Tarifa Especial' : null, rule.includeExplicitSources ? 'bases explícitas' : null].filter(Boolean).join(', ')} · versão ${rule.version}`}
              </AppText>
            ))}
            {registrable && offered ? (
              <Button
                label="Registrar comissão"
                testID="statement-commission-register"
                onPress={() => startCommission(null)}
              />
            ) : null}
            {revisable && offered ? (
              <Button
                label="Revisar comissão registrada"
                testID="statement-commission-revise"
                onPress={() => startCommission(revisable)}
              />
            ) : null}
            <Disclosure
              label={`Bases da comissão (${count(c.basisSourceCount)})`}
              testID="statement-commission-basis"
              defaultExpanded={returning('basis')}
            >
              {c.basis.map((b) => (
                <ReturnTarget key={b.sourceId} id={`basis-${b.sourceId}`}>
                  <AppText variant="helper" selectable>
                    {`${commissionBasisComponentLabels[b.component]} · ${signedMoney(b.signedAmount)} · origem ${dayText(b.sourceDate)} · lançado ${dayText(b.postedOn)}${b.ratePercent === null || b.ratePercent === undefined ? ' · sem regra aplicável' : ` · ${formatPercent(b.ratePercent)}`}`}
                  </AppText>
                  <AppText variant="helper">{b.evidence}</AppText>
                  {b.transactionId ? (
                    <Button
                      label="Abrir transação"
                      role="link"
                      variant="link"
                      onPress={() => open(transactionPath(b.transactionId!), `basis-${b.sourceId}`)}
                    />
                  ) : null}
                  {b.sessionId ? (
                    <Button
                      label="Abrir conferência do turno"
                      role="link"
                      variant="link"
                      onPress={() => open(sessionReviewPath(b.sessionId!), `basis-${b.sourceId}`)}
                    />
                  ) : null}
                </ReturnTarget>
              ))}
            </Disclosure>
          </RuledSection>
        ) : null}
        {editor?.kind === 'commission' || editor?.kind === 'commission-revise' ? (
          <CommandPanel
            title={
              editor.kind === 'commission' ? 'Registrar comissão' : 'Revisar comissão registrada'
            }
            testID="statement-commission-form"
            missing={missing}
            command={command}
            submitLabel="Revisar e registrar"
            receipt="Comissão registrada no servidor."
            onSubmit={startReview}
            onCancel={cancel}
            reread={() => void command.reconcile(reread)}
            check={reread}
            onDiscarded={discarded}
            unreadable={unreadable}
            moved={moved}
            problem={draft.problem}
          >
            <AppText variant="helper" testID="statement-commission-exact">
              {s && c
                ? `Proposta exata: ${money(c.proposedAmount)} · cálculo ${c.calculationId?.slice(0, 12)}… · lançada em ${dayText(s.asOfDate)} (o corte deste demonstrativo).${editor.kind === 'commission-revise' ? ` Substitui ${money(editor.item.amount)}; só a diferença entra no mês de lançamento.` : ''}`
                : 'A proposta precisa ser lida de novo antes do registro.'}
            </AppText>
            {editor.kind === 'commission' ? (
              <>
                <FormField label="Categoria de acréscimo" required>
                  <Select
                    testID="statement-commission-category"
                    options={categories
                      .filter((cat) => cat.kind === 'Addition')
                      .map((cat) => ({ value: cat.id, label: cat.name }))}
                    value={commissionCategory?.id ?? null}
                    disabled={command.locked}
                    onValueChange={(categoryId) => editCommission({ categoryId })}
                    emptyText="Nenhuma categoria de acréscimo ativa."
                  />
                </FormField>
                <FormField label="Data de origem" required>
                  <DateField
                    testID="statement-commission-source"
                    value={parseCalendarDate(commission.sourceDate)}
                    disabled={command.locked}
                    today={todayDate}
                    min={window.from}
                    max={s && dateOf(s.asOfDate)! < window.to ? dateOf(s.asOfDate)! : window.to}
                    onValueChange={(d) => editCommission({ sourceDate: d ? String(d) : '' })}
                  />
                </FormField>
              </>
            ) : null}
            <FormField label="Motivo" required>
              <TextField
                testID="statement-commission-reason"
                kind="textarea"
                value={commission.reason}
                disabled={command.locked}
                maxLength={500}
                onChangeText={(reason) => editCommission({ reason })}
              />
            </FormField>
            <FormField label="Evidência" required>
              <TextField
                testID="statement-commission-evidence"
                kind="textarea"
                value={commission.evidence}
                disabled={command.locked}
                maxLength={1000}
                onChangeText={(evidence) => editCommission({ evidence })}
              />
            </FormField>
          </CommandPanel>
        ) : null}
        {valid && s && c ? (
          <>
            <Disclosure
              label={`Turnos sob custódia (${count(s.sessionCount)})`}
              testID="statement-sessions"
              defaultExpanded={returning('session')}
            >
              {!s.custodyHistoryComplete ? (
                <AppText variant="helper">Histórico de custódia incompleto neste período.</AppText>
              ) : null}
              {s.sessions.map((session) => (
                <ReturnTarget key={session.sessionId} id={`session-${session.sessionId}`}>
                  <AppText variant="helper" selectable>
                    {`${dayText(session.sourceDate)} · ${dailyCloseStatusLabels[session.status]} · registrado por ${nameOf(session.recorderOperatorId)} · enviado por ${session.submitterOperatorId ? nameOf(session.submitterOperatorId) : 'não enviado'}${session.historyComplete ? '' : ' · histórico incompleto'}`}
                  </AppText>
                  <Button
                    label="Abrir conferência do turno"
                    role="link"
                    variant="link"
                    testID={`statement-session-${session.sessionId}`}
                    onPress={() =>
                      open(sessionReviewPath(session.sessionId), `session-${session.sessionId}`)
                    }
                  />
                </ReturnTarget>
              ))}
            </Disclosure>
            <Disclosure label="Diferenças de caixa" testID="statement-differences">
              {s.differences.people.map((p, index) => (
                <AppText key={`${p.operatorId}-${index}`} variant="helper" selectable>
                  {`Faltas ${p.shortage < 0 ? signedMoney(p.shortage) : money(p.shortage)} · Sobras ${p.overage < 0 ? signedMoney(p.overage) : money(p.overage)} · Saldo ${signedMoney(p.signedNet)} · ${plural(p.sourceCount, 'origem', 'origens')}${p.currentThresholdAlert ? ' · limite de faltas atingido' : ''}`}
                </AppText>
              ))}
              {s.differences.entries.map((e) => (
                <AppText key={`${e.sourceKind}-${e.sourceId}`} variant="helper" selectable>
                  {`${dayText(e.sourceDate)} · lançado ${dayText(e.postedOn)} · ${varianceText(e.sourceSignedAmount)}`}
                </AppText>
              ))}
              <AppText variant="helper">
                {`Origens sem atribuição pessoal na filial: ${count(s.unassignedInformationalSourceCount)} (informação, não responsabilidade).`}
              </AppText>
              <Button
                label="Ver diferenças da pessoa"
                role="link"
                variant="link"
                testID="statement-open-differences"
                onPress={() =>
                  open(
                    personalDifferencesPath(ref!, params.asOf ?? null, operatorId),
                    'differences',
                  )
                }
              />
            </Disclosure>
            <Disclosure
              label="Frequência do período"
              testID="statement-attendance"
              defaultExpanded={returning('day')}
            >
              <AppText variant="helper" selectable>
                {`Horas ${hours(s.attendance.totalHours)} · saldo do período ${formatSignedDuration(s.attendance.totalBalanceHours)} · presentes ${count(s.attendance.presentDays)} · ausências ${count(s.attendance.absentDays)}${s.attendance.containsInProgress ? ' · há registros em andamento' : ''}`}
              </AppText>
              {s.attendance.days.map((d) => (
                <ReturnTarget key={d.date} id={`day-${d.date.slice(0, 10)}`}>
                  <AppText variant="helper" selectable>
                    {`${dayText(d.date)} · ${timeEntryStatusLabels[d.status]} · ${hours(d.totalHours)} · saldo ${formatSignedDuration(d.balanceHours)}${d.isInProgress ? ' · em andamento' : ''}`}
                  </AppText>
                  <Button
                    label="Abrir ponto do dia"
                    role="link"
                    variant="link"
                    onPress={() =>
                      open(
                        timeDayPath(operatorId, d.date.slice(0, 10)),
                        `day-${d.date.slice(0, 10)}`,
                      )
                    }
                  />
                </ReturnTarget>
              ))}
            </Disclosure>
            <Disclosure label="Banco de horas" testID="statement-hour-bank">
              <AppText variant="helper" selectable>
                {`Saldo anterior: ${s.hourBank.carryOverHours === null || s.hourBank.carryOverHours === undefined ? 'não configurado' : formatSignedDuration(s.hourBank.carryOverHours)} · saldo final: ${s.hourBank.closingBalanceHours === null || s.hourBank.closingBalanceHours === undefined ? 'não configurado' : formatSignedDuration(s.hourBank.closingBalanceHours)}`}
              </AppText>
              {s.hourBank.missingInput ? (
                <AppText variant="helper">{s.hourBank.missingInput}</AppText>
              ) : null}
            </Disclosure>
            <Disclosure
              label="Sorteios especiais"
              testID="statement-special-draws"
              defaultExpanded={returning('fee')}
            >
              <AppText variant="helper" selectable>
                {`Tarifa Especial oficial ${signedMoney(s.specialDraws.sourceFeeTotal)} · distribuída ${signedMoney(s.specialDraws.allocatedFeeTotal)} · saldo sem distribuição no período ${signedMoney(s.specialDraws.unallocatedFeeTotal)} · origem sem mapeamento ${signedMoney(s.specialDraws.unmappedSourceFeeTotal)}`}
              </AppText>
              {s.specialDraws.unallocatedFeeTotal < 0 ? (
                <AppText variant="helper">
                  Saldo negativo: distribuições publicadas agora se referem a tarifas publicadas em
                  outro mês.
                </AppText>
              ) : null}
              {!s.specialDraws.sourceMappingComplete ? (
                <AppText variant="helper">
                  {`Mapeamento incompleto: ${plural(s.specialDraws.unmappedSourceIds.length, 'origem', 'origens')} sem distribuição comprovada.`}
                </AppText>
              ) : null}
              {s.specialDraws.draws.map((d) => (
                <AppText key={d.drawId} variant="helper" selectable>
                  {`${d.name}: ${signedMoney(d.allocatedFee)}`}
                </AppText>
              ))}
              <AppText variant="body-strong">Tarifas das sessões</AppText>
              {s.specialDraws.fees.length === 0 ? (
                <AppText variant="helper" testID="statement-fees-empty">
                  Nenhuma Tarifa Especial de sessão neste período.
                </AppText>
              ) : null}
              {lists.draws.isSuccess && !activeDraw && s.specialDraws.fees.length ? (
                <AppText variant="helper" testID="statement-fees-no-draw">
                  Cadastre um sorteio ativo em Sorteios especiais para distribuir a tarifa.
                </AppText>
              ) : null}
              {s.specialDraws.fees.map((fee) => {
                const id = fee.sessionFieldEffectId;
                const date = dayText(fee.sourceDate);
                return (
                  <ReportRow
                    key={id}
                    id={`fee-${id}`}
                    testID={`statement-fee-${id}`}
                    title={`Sessão de ${date}`}
                    badges={
                      <Badge
                        kind="feedback"
                        tone={fee.official ? 'success' : 'neutral'}
                        label={fee.official ? 'Oficial' : 'Ainda não oficial'}
                        context="Situação"
                      />
                    }
                    lines={[
                      `Tarifa publicada ${money(fee.value)} · revisão ${fee.revision}`,
                      feeChanged(fee) &&
                        `Atual: ${money(fee.currentValue)} · revisão ${fee.currentRevision}`,
                      // A distribution posted after the statement's date counts only in the present one.
                      `Distribuído ${money(fee.allocatedAmount)}${
                        fee.currentAllocatedAmount === fee.allocatedAmount
                          ? ''
                          : ` · atual ${money(fee.currentAllocatedAmount)}`
                      }`,
                    ]}
                    links={[
                      activeDraw && feeDistributable(fee)
                        ? {
                            label: 'Distribuir tarifa',
                            accessibilityLabel: `Distribuir tarifa da sessão de ${date}`,
                            testID: `statement-fee-allocate-${id}`,
                            onPress: () =>
                              open(
                                specialDrawsPath({ feeId: id, operatorId, ref: ref! }),
                                `fee-${id}`,
                              ),
                          }
                        : {
                            label: 'Ver sessão',
                            accessibilityLabel: `Ver sessão de ${date}`,
                            testID: `statement-fee-session-${id}`,
                            onPress: () => open(sessionReviewPath(fee.sessionId), `fee-${id}`),
                          },
                    ]}
                  />
                );
              })}
              <Button
                label="Abrir sorteios especiais"
                role="link"
                variant="link"
                testID="statement-open-draws"
                onPress={() => open(specialDrawsPath(), 'draws')}
              />
            </Disclosure>
            {totalPages > 1 || page > 1 ? (
              <>
                <Explanation>
                  A página vale juntas para itens, turnos, origens de diferença, bases e movimentos
                  de horas.
                </Explanation>
                <ReportPager
                  testID="statement-pager"
                  page={page}
                  pageSize={pageSize}
                  envelope={{
                    totalCount: pages,
                    totalPages,
                    hasNext: page < totalPages,
                    hasPrevious: page > 1,
                  }}
                  listName="Demonstrativo"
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
              </>
            ) : null}
          </>
        ) : null}
      </ReportRows>
      <ConfirmDialog
        visible={!!review && !!editor}
        testID="statement-dialog"
        title={
          commissioning
            ? 'Registrar a comissão proposta?'
            : editor?.kind === 'revise' && editor.cancel
              ? 'Cancelar este item?'
              : 'Registrar este item?'
        }
        consequence={`${review?.operatorName ?? ''} · mês de origem ${review?.monthLabel ?? ''} · lançamento em ${dayText(
          commissioning
            ? review?.asOf
            : editor?.kind === 'revise'
              ? revision.postedOn
              : item.postedOn,
        )}. É um registro gerencial: não é pagamento nem despesa do caixa.`}
        confirmLabel="Confirmar"
        busyLabel="Enviando…"
        busy={command.pending}
        confirmDisabled={unreadable || stale || missing.length > 0}
        confirmDisabledReason={
          unreadable
            ? UNREADABLE
            : stale
              ? STALE
              : 'O que falta informar está no formulário. Volte e confira.'
        }
        onConfirm={() => {
          if (unreadable || stale || missing.length) return;
          submit();
          setReview(null);
        }}
        onDismiss={() => setReview(null)}
      >
        <AppText variant="helper" testID="statement-dialog-summary">
          {editor?.kind === 'new'
            ? `${itemCategory?.name ?? 'Categoria não escolhida'} · ${item.kind ? payItemKindLabels[item.kind] : ''} · ${digitsMoney(item.amount)}`
            : editor?.kind === 'revise'
              ? editor.cancel
                ? `Cancela ${money(editor.item.amount)} (${editor.item.categoryName})`
                : `${money(editor.item.amount)} → ${digitsMoney(revision.amount)}`
              : `Comissão ${money(review?.proposal?.amount)}`}
        </AppText>
        {stale && !unreadable ? (
          <Notice kind="warning" blocking={false} testID="statement-dialog-stale" title={STALE} />
        ) : null}
      </ConfirmDialog>
    </>
  );
}
