import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getReportEmployeeStatement,
  postPeopleSpecialDraw,
  postPeopleSpecialDrawAllocation,
  postPeopleSpecialDrawAllocationIdRevision,
  postPeopleSpecialDrawIdRevision,
  toIfMatch,
  type ResponseSpecialDrawAllocationJson,
  type ResponseSpecialDrawJson,
} from '@loto/api';
import { centsFromWire, moneyDigitsFromCents, parseCalendarDate } from '@loto/core';
import { CommandState, useDayCommand, type Reconciled } from '@/day/common';
import { useLatestState } from '@/data/use-form-draft';
import {
  KeptLeft,
  KeptNotice,
  ReportRows,
  ReturnTarget,
  errorMessages,
  money,
  plural,
  reportsKey,
  signedMoney,
  useOpenFromReport,
  useReportReads,
} from '@/reports/common';
import { dateOf, dayText, sessionReviewPath, monthParam, monthKey } from '@/reports/contracts';
import { isServerId } from '@/session/credentials';
import { useSession, useScopedApiClient } from '@/session/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  ConfirmDialog,
  DateField,
  Disclosure,
  FormField,
  MoneyInput,
  Notice,
  Select,
  Skeleton,
  TextField,
  RuledSection,
  GroupedRow,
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
  rereadAll,
  usePeopleDraft,
  usePeopleLists,
} from './common';
import {
  SPECIAL_SOURCE,
  allocationRequest,
  allocationSource,
  allocationRevision,
  chainOf,
  digitsMoney,
  drawMissing,
  drawRequest,
  drawsText,
  evidenceMissing,
  feeDistributable,
  feeSource,
  headOf,
  heads,
  isKeptDraws,
  positive,
  type AllocationInput,
  type AllocationSource,
  type FeeStatement,
  type DrawInput,
  type Evidence,
  type KeptDraws,
} from './contracts';

type Editor =
  | {
      readonly kind: 'draw';
      readonly prior: ResponseSpecialDrawJson | null;
      readonly retire: boolean;
    }
  | { readonly kind: 'allocate'; readonly source: AllocationSource }
  | {
      readonly kind: 'allocation';
      readonly prior: ResponseSpecialDrawAllocationJson;
      readonly cancel: boolean;
    };

const formOf = (editor: Editor): KeptDraws['form'] =>
  editor.kind === 'draw'
    ? editor.retire
      ? 'retire'
      : 'draw'
    : editor.kind === 'allocate'
      ? 'allocate'
      : editor.cancel
        ? 'cancel'
        : 'correct';
const recordOf = (editor: Editor): string | null =>
  editor.kind === 'draw'
    ? (editor.prior?.id ?? null)
    : editor.kind === 'allocate'
      ? editor.source.recordId
      : editor.prior.id;

const statementOf = (editor: Editor): Pick<KeptDraws, 'statement'> =>
  editor.kind === 'allocate' && editor.source.statement
    ? { statement: editor.source.statement }
    : {};

/** The root (first revision) of a draw chain: allocations and totals keep one identity per draw. */
function rootOf(rows: readonly ResponseSpecialDrawJson[], id: string): string {
  const chain = chainOf(rows, id);
  return chain[chain.length - 1]?.id ?? id;
}

/**
 * Sorteios especiais: the named draw catalog with retained revisions, and the explicit distribution
 * of an official Tarifa Especial between draws, started from a fee of an employee's statement or
 * from a distribution already registered. The server validates every total (no
 * over-allocation, no locked source, no stale source revision); nothing is balanced on the device.
 */
export function SpecialDrawsScreen() {
  const { snapshot } = useSession();
  const queries = useQueryClient();
  const openSource = useOpenFromReport();
  const lists = usePeopleLists();
  const today = snapshot.clock!.branchLocalDate;
  const todayDate = dateOf(today)!;
  const client = useScopedApiClient();
  const reads = useReportReads();
  const params = useLocalSearchParams<{
    focus?: string;
    feeId?: string;
    operatorId?: string;
    year?: string;
    month?: string;
  }>();
  const askedMonth = params.year ? monthParam(todayDate, params.year, params.month) : null;
  /** The statement this visit was opened from, for one of its fees. */
  const asked: FeeStatement | null =
    isServerId(params.feeId) && isServerId(params.operatorId) && askedMonth
      ? { operatorId: params.operatorId, month: monthKey(askedMonth) }
      : null;
  const [editor, setEditorState] = useState<Editor | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  /** A kept text whose record takes no change any more. */
  const [left, setLeft] = useState<KeptDraws | null>(null);
  const evidence = (): Evidence => ({ postedOn: today, reason: '', evidence: '' });
  const [draw, setDraw] = useLatestState<DrawInput>(() => ({
    name: '',
    modality: '',
    contest: '',
    periodFrom: '',
    periodTo: '',
    prize: '',
    enabled: true,
    ...evidence(),
  }));
  const [allocation, setAllocation] = useLatestState<AllocationInput>(() => ({
    drawId: null,
    amount: '',
    ...evidence(),
  }));
  const draft = usePeopleDraft('people/special-draws', isKeptDraws);
  const keepText = (text: KeptDraws) => draft.keep(text);
  const keep = (open: Editor, typed: { draw: DrawInput; allocation: AllocationInput }) =>
    keepText({
      form: formOf(open),
      recordId: recordOf(open),
      ...typed,
      ...statementOf(open),
    });
  const editDraw = (patch: Partial<DrawInput>) => {
    const next = setDraw((now) => ({ ...now, ...patch }));
    if (editor) keep(editor, { draw: next, allocation });
  };
  const editAllocation = (patch: Partial<AllocationInput>) => {
    const next = setAllocation((now) => ({ ...now, ...patch }));
    if (editor) keep(editor, { draw, allocation: next });
  };
  // The fee of the open form, of the text kept on the device, or the one this visit was opened for.
  const statement =
    (editor?.kind === 'allocate' ? editor.source.statement : null) ??
    draft.offered?.statement ??
    asked;
  const feeRead = useQuery({
    queryKey: reportsKey(
      snapshot.scope,
      'employee-statement',
      'fees',
      statement?.operatorId,
      statement?.month,
    ),
    queryFn: async ({ signal }) => {
      const [year, month] = statement!.month.split('-').map(Number) as [number, number];
      return (
        await getReportEmployeeStatement(
          { OperatorId: statement!.operatorId, Year: year, Month: month, Page: 1, PageSize: 1 },
          { client, signal },
        )
      ).data.specialDraws.fees;
    },
    enabled: reads && !!statement,
    retry: false,
    staleTime: 0,
  });
  const feeOf = (id: string | null | undefined) =>
    feeRead.data?.find((fee) => fee.sessionFieldEffectId === id) ?? null;
  const draws = lists.draws.data ?? [];
  const allocations = lists.allocations.data ?? [];
  const current = heads(draws);
  const liveAllocations = heads(allocations);
  const nameOf = (drawId: string) =>
    current.find((d) => rootOf(draws, d.id) === rootOf(draws, drawId))?.name ?? 'Sorteio';
  const finish = (text: string) => async () => {
    setEditorState(null);
    setConfirming(false);
    setReceipt(text);
    draft.forget();
    await queries.invalidateQueries({ queryKey: reportsKey(snapshot.scope, 'people') });
    await queries.invalidateQueries({ queryKey: reportsKey(snapshot.scope, 'employee-statement') });
  };
  /** A write left unknown by an earlier visit was confirmed: what is being typed in this one stays. */
  const recovered = async () => {
    setReceipt(RECOVERED_RECEIPT);
    draft.registered(null);
    await queries.invalidateQueries({ queryKey: reportsKey(snapshot.scope, 'people') });
    await queries.invalidateQueries({ queryKey: reportsKey(snapshot.scope, 'employee-statement') });
  };
  const command = useDayCommand(peopleDurable('people/special-draws', recovered));
  const reread = statement
    ? rereadAll(lists.draws, lists.allocations, feeRead)
    : rereadAll(lists.draws, lists.allocations);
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
    const text = draft.sending({
      form: formOf(editor),
      recordId: recordOf(editor),
      draw,
      allocation,
      ...statementOf(editor),
    });
    if (editor.kind === 'draw') {
      const body = drawRequest(
        editor.retire && editor.prior
          ? {
              name: editor.prior.name,
              modality: editor.prior.modality,
              contest: editor.prior.contest,
              periodFrom: editor.prior.periodFrom.slice(0, 10),
              periodTo: editor.prior.periodTo.slice(0, 10),
              prize: moneyDigitsFromCents(centsFromWire(editor.prior.prize)),
              enabled: false,
              postedOn: draw.postedOn,
              reason: draw.reason,
              evidence: draw.evidence,
            }
          : draw,
        editor.prior,
      );
      const prior = editor.prior;
      void command.run(
        JSON.stringify(['draw', prior?.id, prior?.version, body]),
        (key, bound) =>
          prior
            ? postPeopleSpecialDrawIdRevision(
                prior.id,
                body,
                { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
                { client: bound },
              )
            : postPeopleSpecialDraw(body, { 'Idempotency-Key': key }, { client: bound }),
        finish(
          editor.retire
            ? 'Sorteio encerrado no servidor.'
            : prior
              ? 'Sorteio revisado no servidor.'
              : 'Sorteio cadastrado no servidor.',
        ),
        text,
      );
    } else if (editor.kind === 'allocate') {
      const body = allocationRequest(
        allocation.drawId!,
        editor.source,
        allocation.amount,
        allocation,
      );
      void command.run(
        JSON.stringify(['allocation', body]),
        (key, bound) =>
          postPeopleSpecialDrawAllocation(body, { 'Idempotency-Key': key }, { client: bound }),
        finish('Distribuição registrada no servidor.'),
        text,
      );
    } else {
      const body = allocationRevision(editor.prior, { ...allocation, cancelled: editor.cancel });
      void command.run(
        JSON.stringify(['allocation-revision', editor.prior.id, editor.prior.version, body]),
        (key, bound) =>
          postPeopleSpecialDrawAllocationIdRevision(
            editor.prior.id,
            body,
            { 'Idempotency-Key': key, 'If-Match': toIfMatch(editor.prior.version) },
            { client: bound },
          ),
        finish(
          editor.cancel
            ? 'Distribuição cancelada no servidor.'
            : 'Distribuição corrigida no servidor.',
        ),
        text,
      );
    }
  };
  const open = (next: Editor) => {
    command.settle();
    setReceipt(null);
    setLeft(null);
    setEditorState(next);
  };
  const startDraw = (prior: ResponseSpecialDrawJson | null, retire = false) => {
    setDraw({
      name: prior?.name ?? '',
      modality: prior?.modality ?? '',
      contest: prior?.contest ?? '',
      periodFrom: prior ? prior.periodFrom.slice(0, 10) : '',
      periodTo: prior ? prior.periodTo.slice(0, 10) : '',
      prize: prior ? moneyDigitsFromCents(centsFromWire(prior.prize)) : '',
      enabled: prior ? prior.enabled : true,
      ...evidence(),
    });
    open({ kind: 'draw', prior, retire });
  };
  const startAllocation = (next: Editor, drawId: string | null) => {
    setAllocation({ drawId, amount: '', ...evidence() });
    open(next);
  };
  /** The open editor over the current version of its record, or null when it takes no changes. */
  const over = ({
    form,
    recordId,
    statement: from,
  }: Pick<KeptDraws, 'form' | 'recordId' | 'statement'>): Editor | null => {
    if (form === 'draw' && !recordId) return { kind: 'draw', prior: null, retire: false };
    if (!recordId) return null;
    if (form === 'draw' || form === 'retire') {
      const prior = headOf(draws, recordId);
      return prior?.enabled ? { kind: 'draw', prior, retire: form === 'retire' } : null;
    }
    if (from) {
      const fee = feeOf(recordId);
      return form === 'allocate' && fee?.currentOfficial
        ? { kind: 'allocate', source: feeSource(fee, from) }
        : null;
    }
    const current = headOf(allocations, recordId);
    if (!current || current.cancelled) return null;
    return form === 'allocate'
      ? { kind: 'allocate', source: allocationSource(current) }
      : { kind: 'allocation', prior: current, cancel: form === 'cancel' };
  };
  /** Takes a kept text back into its own editor. */
  const restore = (kept: KeptDraws) => {
    const next = over(kept);
    if (!next) {
      setLeft(kept);
      return;
    }
    setDraw(kept.draw);
    setAllocation(kept.allocation);
    open(next);
    keep(next, kept);
  };
  const replaced = new Set(
    [...draws, ...allocations].map((record) => record.previousId).filter(Boolean),
  );
  // The record the open form starts from was revised meanwhile (an unknown outcome of one's own is
  // not that). A source to distribute more from stays the same source in its next version.
  const opened = editor && editor.kind !== 'allocate' ? recordOf(editor) : null;
  const revised =
    !!editor &&
    !!opened &&
    !command.locked &&
    lists.draws.isSuccess &&
    lists.allocations.isSuccess &&
    replaced.has(opened);
  const currentEditor = revised ? over({ form: formOf(editor), recordId: opened }) : null;
  const currentDraw = revised ? headOf(draws, opened) : null;
  const currentAllocation = revised ? headOf(allocations, opened) : null;
  // The fee itself was revised in its session after this form was opened over it.
  const openedSource = editor?.kind === 'allocate' ? editor.source : null;
  const feeNow =
    openedSource?.statement && !command.locked && feeRead.isSuccess
      ? feeOf(openedSource.recordId)
      : null;
  const feeMoved =
    openedSource?.statement && !command.locked && feeRead.isSuccess
      ? !feeNow ||
        !feeNow.currentOfficial ||
        feeNow.currentRevision !== openedSource.sourceRevision ||
        feeNow.currentValue !== openedSource.sourceValue
      : false;
  const moved = feeMoved
    ? {
        now: feeNow
          ? `Tarifa ${money(feeNow.currentValue)} · revisão ${feeNow.currentRevision} · ${feeNow.currentOfficial ? 'Oficial' : 'Ainda não oficial'}`
          : 'A tarifa não está mais no demonstrativo deste mês.',
        adopt: feeNow?.currentOfficial
          ? () =>
              setEditorState({
                kind: 'allocate',
                source: feeSource(feeNow, openedSource!.statement!),
              })
          : null,
      }
    : revised
      ? {
          now: currentDraw
            ? `${currentDraw.name} · ${currentDraw.modality} · concurso ${currentDraw.contest} · ${dayText(currentDraw.periodFrom)} a ${dayText(currentDraw.periodTo)} · prêmio ${money(currentDraw.prize)}${currentDraw.enabled ? '' : ' · encerrado'}`
            : currentAllocation
              ? `${nameOf(currentAllocation.drawId)} · ${money(currentAllocation.amount)}${currentAllocation.cancelled ? ' · cancelada' : ''}`
              : null,
          adopt: currentEditor
            ? () => {
                setEditorState(currentEditor);
                keep(currentEditor, { draw, allocation });
              }
            : null,
        }
      : null;
  if (confirming && moved) setConfirming(false);
  // The draw a distribution goes to: one that is no longer the current, open version is asked again.
  const target = allocation.drawId
    ? current.find((d) => d.enabled && d.id === allocation.drawId)
    : undefined;
  const missing = !editor
    ? []
    : editor.kind === 'draw'
      ? editor.retire
        ? evidenceMissing(draw)
        : drawMissing(draw)
      : [
          ...(editor.kind === 'allocate' && !target ? ['o sorteio'] : []),
          ...(editor.kind === 'allocation' && editor.cancel
            ? []
            : positive(allocation.amount)
              ? []
              : ['o valor']),
          ...evidenceMissing(allocation),
        ];
  const failed = [lists.draws, lists.allocations, ...(statement ? [feeRead] : [])].find(
    (q) => q.isError,
  );
  const unreadable = !!failed;
  const fee =
    editor?.kind === 'allocate'
      ? editor.source
      : editor?.kind === 'allocation'
        ? editor.prior
        : null;
  const chosen = asked ? feeOf(params.feeId) : null;
  const choosable = !!chosen && feeDistributable(chosen) && current.some((d) => d.enabled);
  const startFee = () =>
    startAllocation({ kind: 'allocate', source: feeSource(chosen!, asked!) }, null);
  // Opened from a fee of a statement: its form is open on arrival, once. A text still kept on the
  // device or a write still unresolved comes first, and then the fee is one press away.
  const [arrived, setArrived] = useState(false);
  const settled =
    !!asked &&
    !draft.reading &&
    command.recovery === 'ready' &&
    lists.draws.isSuccess &&
    lists.allocations.isSuccess &&
    feeRead.isSuccess;
  const opens = settled && startable && !command.left && !command.uncertain && choosable;
  if (settled && !arrived) {
    setArrived(true);
    if (opens) setEditorState({ kind: 'allocate', source: feeSource(chosen!, asked!) });
  }
  return (
    <>
      {command.left && !editor ? (
        <CommandState
          command={command}
          receipt="Sorteio registrado no servidor."
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          testID="draws-pending"
        />
      ) : null}
      {!editor &&
      !command.uncertain &&
      command.recovery === 'ready' &&
      lists.draws.isSuccess &&
      lists.allocations.isSuccess &&
      (!draft.offered?.statement || feeRead.isSuccess) ? (
        <KeptNotice
          draft={draft}
          locked={command.locked}
          testID="draws-kept"
          details="De um sorteio ou de uma distribuição."
          onRestore={restore}
        />
      ) : null}
      {left ? (
        <KeptLeft
          testID="draws-left"
          text={drawsText(left)}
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
          testID="draws-receipt"
          title={receipt}
          onDismiss={() => setReceipt(null)}
        />
      ) : null}
      {lists.draws.isPending || lists.allocations.isPending ? (
        <Skeleton label="Carregando sorteios…" />
      ) : null}
      {failed ? (
        <Notice
          kind="danger"
          testID="draws-error"
          title="Não foi possível ler os sorteios especiais."
          messages={errorMessages(failed.error)}
          actions={<Button label="Tentar novamente" onPress={() => void failed.refetch()} />}
        />
      ) : null}
      {asked && feeRead.isSuccess && !editor ? (
        <RuledSection title="Tarifa escolhida no demonstrativo" testID="draws-fee">
          {chosen ? (
            <>
              <AppText selectable>
                {`Sessão de ${dayText(chosen.sourceDate)} · atual ${money(chosen.currentValue)} · revisão ${chosen.currentRevision} · distribuído ${money(chosen.currentAllocatedAmount)}`}
              </AppText>
              <Badge
                kind="feedback"
                tone={chosen.currentOfficial ? 'success' : 'neutral'}
                label={chosen.currentOfficial ? 'Oficial' : 'Ainda não oficial'}
                context="Situação"
              />
              {choosable && startable ? (
                <Button label="Distribuir tarifa" testID="draws-fee-allocate" onPress={startFee} />
              ) : null}
            </>
          ) : (
            <AppText>Esta tarifa não está no demonstrativo atual do mês.</AppText>
          )}
        </RuledSection>
      ) : null}
      <RuledSection title="Sorteios especiais" testID="draws-catalog">
        {lists.draws.isSuccess && current.length === 0 ? (
          <AppText testID="draws-empty">Nenhum sorteio especial cadastrado.</AppText>
        ) : null}
        {current.map((d) => {
          const history = chainOf(draws, d.id);
          const root = rootOf(draws, d.id);
          const own = liveAllocations.filter(
            (a) => rootOf(draws, a.drawId) === root && !a.cancelled,
          );
          return (
            <GroupedRow
              key={d.id}
              testID={`draws-draw-${root}`}
              title={`${d.name} · ${d.modality} · concurso ${d.contest}`}
            >
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
                {!d.enabled ? <Badge kind="feedback" tone="neutral" label="Encerrado" /> : null}
                {history.length > 1 ? (
                  <Badge kind="feedback" tone="neutral" label={`${history.length} revisões`} />
                ) : null}
              </View>
              <AppText variant="helper" selectable>
                {`Período ${dayText(d.periodFrom)} a ${dayText(d.periodTo)} · prêmio ${money(d.prize)} · ${plural(own.length, 'distribuição ativa', 'distribuições ativas')}`}
              </AppText>
              <AuditLines record={d} />
              {history.length > 1 ? (
                <Disclosure label="Revisões anteriores" testID={`draws-history-${root}`}>
                  {history.slice(1).map((h) => (
                    <AppText key={h.id} variant="helper" selectable>
                      {`Versão ${h.version} · ${h.name} · ${dayText(h.periodFrom)}–${dayText(h.periodTo)} · ${money(h.prize)} · lançada ${dayText(h.postedOn)}${h.enabled ? '' : ' · encerrado'}`}
                    </AppText>
                  ))}
                </Disclosure>
              ) : null}
              {startable ? (
                <RowActions>
                  {d.enabled ? (
                    <>
                      <Button
                        label="Revisar sorteio"
                        variant="link"
                        testID={`draws-revise-${root}`}
                        onPress={() => startDraw(d)}
                      />
                      <Button
                        label="Encerrar sorteio"
                        variant="link"
                        testID={`draws-retire-${root}`}
                        onPress={() => startDraw(d, true)}
                      />
                    </>
                  ) : null}
                </RowActions>
              ) : null}
            </GroupedRow>
          );
        })}
        {startable ? (
          <Button label="Cadastrar sorteio" testID="draws-new" onPress={() => startDraw(null)} />
        ) : null}
      </RuledSection>
      {editor?.kind === 'draw' ? (
        <CommandPanel
          title={
            editor.retire
              ? 'Encerrar sorteio'
              : editor.prior
                ? 'Revisar sorteio'
                : 'Cadastrar sorteio'
          }
          testID="draws-form"
          missing={missing}
          command={command}
          submitLabel="Revisar e registrar"
          receipt="Sorteio registrado no servidor."
          onSubmit={() => setConfirming(true)}
          onCancel={cancel}
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          unreadable={unreadable}
          moved={moved}
          problem={draft.problem}
        >
          {editor.retire ? (
            <AppText variant="helper">
              O sorteio encerrado continua legível no histórico e nas distribuições já feitas.
            </AppText>
          ) : (
            <>
              <FormField label="Nome" required>
                <TextField
                  testID="draws-name"
                  value={draw.name}
                  disabled={command.locked}
                  maxLength={200}
                  onChangeText={(name) => editDraw({ name })}
                />
              </FormField>
              <FormField label="Modalidade" required>
                <TextField
                  testID="draws-modality"
                  value={draw.modality}
                  disabled={command.locked}
                  maxLength={200}
                  onChangeText={(modality) => editDraw({ modality })}
                />
              </FormField>
              <FormField label="Concurso" required>
                <TextField
                  testID="draws-contest"
                  value={draw.contest}
                  disabled={command.locked}
                  maxLength={200}
                  onChangeText={(contest) => editDraw({ contest })}
                />
              </FormField>
              <FormField label="Início do período" required>
                <DateField
                  testID="draws-from"
                  value={parseCalendarDate(draw.periodFrom)}
                  disabled={command.locked}
                  today={todayDate}
                  onValueChange={(v) => editDraw({ periodFrom: v ? String(v) : '' })}
                />
              </FormField>
              <FormField label="Fim do período" required>
                <DateField
                  testID="draws-to"
                  value={parseCalendarDate(draw.periodTo)}
                  disabled={command.locked}
                  today={todayDate}
                  onValueChange={(v) => editDraw({ periodTo: v ? String(v) : '' })}
                />
              </FormField>
              <FormField label="Prêmio" required helper="Zero também é informado.">
                <MoneyInput
                  testID="draws-prize"
                  value={draw.prize}
                  disabled={command.locked}
                  onValueChange={(prize) => editDraw({ prize })}
                />
              </FormField>
            </>
          )}
          <EvidenceFields
            value={draw}
            onChange={editDraw}
            today={today}
            disabled={command.locked}
            testID="draws"
          />
        </CommandPanel>
      ) : null}
      <RuledSection title="Distribuição da Tarifa Especial" testID="draws-allocations">
        <AppText variant="helper" testID="draws-source">
          {SPECIAL_SOURCE}
        </AppText>
        {lists.allocations.isSuccess && liveAllocations.length === 0 ? (
          <AppText testID="draws-allocations-empty">Nenhuma distribuição registrada.</AppText>
        ) : null}
        <ReportRows focusId={params.focus} loaded={lists.allocations.isSuccess}>
          {liveAllocations.map((a) => (
            <ReturnTarget key={a.id} id={a.id} testID={`draws-allocation-${a.id}`}>
              <GroupedRow title={`${nameOf(a.drawId)} · ${money(a.amount)}`}>
                {a.cancelled ? <Badge kind="feedback" tone="neutral" label="Cancelada" /> : null}
                <AppText variant="helper" selectable>
                  {`Tarifa oficial ${money(a.sourceValue)} (revisão ${a.sourceRevision}) de ${dayText(a.sourceDate)} · lançada ${dayText(a.postedOn)} · efeito ${signedMoney(a.signedContribution)}`}
                </AppText>
                <AuditLines record={a} />
                {chainOf(allocations, a.id).length > 1 ? (
                  <AppText variant="helper">{`Revisões: ${chainOf(allocations, a.id).length}`}</AppText>
                ) : null}
                <Button
                  label="Abrir conferência do turno de origem"
                  role="link"
                  variant="link"
                  testID={`draws-allocation-session-${a.id}`}
                  onPress={() => openSource(sessionReviewPath(a.sessionId), a.id)}
                />
                {startable && !a.cancelled ? (
                  <RowActions>
                    <Button
                      label="Distribuir tarifa"
                      accessibilityLabel={`Distribuir tarifa de ${dayText(a.sourceDate)}`}
                      variant="link"
                      testID={`draws-allocate-from-${a.id}`}
                      onPress={() =>
                        startAllocation({ kind: 'allocate', source: allocationSource(a) }, null)
                      }
                    />
                    <Button
                      label="Corrigir distribuição"
                      variant="link"
                      testID={`draws-allocation-revise-${a.id}`}
                      onPress={() =>
                        startAllocation({ kind: 'allocation', prior: a, cancel: false }, a.drawId)
                      }
                    />
                    <Button
                      label="Cancelar distribuição"
                      variant="link"
                      testID={`draws-allocation-cancel-${a.id}`}
                      onPress={() =>
                        startAllocation({ kind: 'allocation', prior: a, cancel: true }, a.drawId)
                      }
                    />
                  </RowActions>
                ) : null}
              </GroupedRow>
            </ReturnTarget>
          ))}
        </ReportRows>
      </RuledSection>
      {editor?.kind === 'allocate' || editor?.kind === 'allocation' ? (
        <CommandPanel
          title={
            editor.kind === 'allocate'
              ? 'Distribuir tarifa'
              : editor.cancel
                ? 'Cancelar distribuição'
                : 'Corrigir distribuição'
          }
          testID="draws-allocation-form"
          missing={missing}
          command={command}
          submitLabel="Revisar e registrar"
          receipt="Distribuição registrada no servidor."
          onSubmit={() => setConfirming(true)}
          onCancel={cancel}
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          unreadable={unreadable}
          moved={moved}
          problem={draft.problem}
        >
          <AppText variant="helper" selectable>
            {`Tarifa oficial ${money(fee!.sourceValue)} da sessão de ${dayText(fee!.sourceDate)} (revisão ${fee!.sourceRevision}). O servidor recusa uma soma acima da tarifa.`}
          </AppText>
          {editor.kind === 'allocate' ? (
            <FormField label="Sorteio" required>
              <Select
                testID="draws-allocation-draw"
                options={current
                  .filter((d) => d.enabled)
                  .map((d) => ({ value: d.id, label: `${d.name} · ${d.contest}` }))}
                value={target?.id ?? null}
                disabled={command.locked}
                onValueChange={(drawId) => editAllocation({ drawId })}
                emptyText="Nenhum sorteio ativo."
              />
            </FormField>
          ) : null}
          {!(editor.kind === 'allocation' && editor.cancel) ? (
            <FormField label="Valor distribuído" required>
              <MoneyInput
                testID="draws-allocation-amount"
                value={allocation.amount}
                disabled={command.locked}
                onValueChange={(amount) => editAllocation({ amount })}
              />
            </FormField>
          ) : null}
          <EvidenceFields
            value={allocation}
            onChange={editAllocation}
            today={today}
            disabled={command.locked}
            testID="draws-allocation"
          />
        </CommandPanel>
      ) : null}
      <ConfirmDialog
        visible={confirming && !!editor}
        testID="draws-dialog"
        title="Registrar no histórico de sorteios?"
        consequence="O registro é acrescentado ao histórico; nada anterior é apagado e a Tarifa Especial de origem não muda."
        confirmLabel="Confirmar"
        busyLabel="Enviando…"
        busy={command.pending}
        confirmDisabled={unreadable || !!moved || missing.length > 0}
        confirmDisabledReason={
          unreadable
            ? UNREADABLE
            : moved
              ? MOVED
              : 'O que falta informar está no formulário. Volte e confira.'
        }
        onConfirm={() => {
          if (unreadable || moved || missing.length) return;
          submit();
          setConfirming(false);
        }}
        onDismiss={() => setConfirming(false)}
      >
        <AppText variant="helper" testID="draws-dialog-summary">
          {editor?.kind === 'draw'
            ? editor.retire
              ? `Encerrar ${editor.prior?.name ?? ''}`
              : `${draw.name} · prêmio ${digitsMoney(draw.prize)}`
            : editor?.kind === 'allocate'
              ? `${target ? `${target.name} · ${target.contest}` : 'Sorteio não escolhido'} · ${digitsMoney(allocation.amount)}`
              : editor?.kind === 'allocation'
                ? editor.cancel
                  ? `Cancelar ${money(editor.prior.amount)}`
                  : `${money(editor.prior.amount)} → ${digitsMoney(allocation.amount)}`
                : ''}
        </AppText>
      </ConfirmDialog>
    </>
  );
}
