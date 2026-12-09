import { useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  getReportMonthlyReconciliationYearMonth,
  getSetting,
  postSettingLockMonth,
  type ResponseMonthlyReconciliationJson,
} from '@loto/api';
import { dailyCloseStatusLabels, formatDate } from '@loto/core';
import { GuardedResource } from '@/data/guarded';
import { managerRole } from '@/manager/contracts';
import { useScopedApiClient, useSession } from '@/session/provider';
import { useShell } from '@/shell/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Notice,
  UncertainNotice,
} from '@/ui';
import {
  Explanation,
  ReportRow,
  ReportRows,
  ReportState,
  count,
  errorMessages,
  plural,
  useOpenFromReport,
  useReport,
  varianceText,
} from './common';
import {
  blockerKey,
  blockerLink,
  blockerSentence,
  closeLinkLabel,
  closePath,
  compareMonth,
  dateOf,
  dayText,
  firstUnlockedMonth,
  monthClosePath,
  monthFieldText,
  monthLockState,
  monthNamedBy,
  monthOf,
  monthStateLabel,
  monthText,
  monthWindow,
  neverLocked,
  sameMonth,
  shiftMonth,
  type MonthRef,
} from './contracts';

type LockPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'preparing' }
  /** The dialog repeats exactly what one fresh read of the settings and the month returned. */
  | { readonly kind: 'confirm'; readonly lockDate: string; readonly lastDay: string }
  | { readonly kind: 'sending'; readonly lockDate: string; readonly lastDay: string }
  | { readonly kind: 'locked'; readonly lockDate: string; readonly rereadFailed: boolean }
  | { readonly kind: 'not-ready'; readonly title: string }
  | {
      readonly kind: 'refused';
      readonly title: string;
      readonly messages: readonly string[];
      readonly named: MonthRef | null;
      /**
       * The month as a fresh read after the refusal shows it: a refusal can follow a lock that did
       * happen (another manager, or a transport resend of a lock whose response was lost), so the
       * screen never claims that nothing changed without reading it. Null when no read was made.
       */
      readonly current:
        { readonly locked: boolean; readonly lockDate: string | null } | 'unread' | null;
    }
  | { readonly kind: 'unknown'; readonly messages: readonly string[] }
  | { readonly kind: 'read-failed'; readonly messages: readonly string[] };

/** What a refused lock can truthfully say about the month: only what the read after it showed. */
function refusalBody(
  current: { readonly locked: boolean; readonly lockDate: string | null } | 'unread' | null,
): string {
  if (current === null) return 'Recarregue e confira o mês antes de tentar de novo.';
  if (current === 'unread')
    return 'Não foi possível conferir o mês depois da recusa, e o bloqueio pode ter acontecido. Recarregue e confira antes de qualquer nova tentativa.';
  if (current.locked)
    return `Mesmo assim, o mês está bloqueado no servidor${current.lockDate ? ` (dados bloqueados até ${dayText(current.lockDate)})` : ''}: um envio anterior ou outro gestor já o bloqueou. Não envie de novo.`;
  return 'Conferido agora: o mês continua sem bloqueio. Recarregue e confira o mês antes de tentar de novo.';
}

/**
 * Monthly reconciliation + lock: the month's days, closes and blockers as the server returns them,
 * and the one explicit, non-idempotent lock command. Readiness shown here is advisory — the server
 * re-checks the whole unlocked interval. Nothing is locked automatically, nothing is ever unlocked.
 */
export function MonthCloseReport() {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const shell = useShell();
  const open = useOpenFromReport();
  const params = useLocalSearchParams<{ year?: string; month?: string; focus?: string }>();
  const today = dateOf(snapshot.clock!.branchLocalDate)!;
  const current = monthOf(today);
  // The route matcher already validated the segments; the server owns the range and future refusal.
  const year = Number(params.year);
  const month = Number(params.month);
  const ref: MonthRef = useMemo(() => ({ year, month }), [year, month]);
  const read = useReport<ResponseMonthlyReconciliationJson>(
    'monthly-reconciliation',
    [ref.year, ref.month],
    async (signal) =>
      (await getReportMonthlyReconciliationYearMonth(ref.year, ref.month, { client, signal })).data,
    Number.isInteger(ref.year) && Number.isInteger(ref.month),
  );
  const [guard] = useState(() => new GuardedResource(engine));
  const [phase, setPhase] = useState<LockPhase>({ kind: 'idle' });
  const [acknowledged, setAcknowledged] = useState(false);
  const flight = useRef(false);
  const lockButton = useRef<View>(null);
  const scope = snapshot.scope;
  const goMonth = (next: MonthRef) => void shell.replacePreservingOrigin(monthClosePath(next));
  const { refetch } = read;
  /**
   * One fresh read of authority, settings (ETag) and the month before anything is confirmed. The
   * dialog shows only what this read returned, and the command carries exactly that ETag.
   */
  const prepare = async () => {
    if (flight.current) return;
    flight.current = true;
    setAcknowledged(false);
    setPhase({ kind: 'preparing' });
    try {
      await engine.refresh();
      const live = engine.getSnapshot();
      if (live.scope !== scope || !managerRole(live.branch?.role)) {
        setPhase({ kind: 'idle' });
        return;
      }
      const options = { client: engine.client() };
      const [setting, report] = await Promise.all([
        getSetting(options),
        getReportMonthlyReconciliationYearMonth(ref.year, ref.month, options),
      ]);
      if (engine.getSnapshot().scope !== scope) return;
      guard.acceptFresh(setting.headers, setting.data.version);
      refetch();
      const state = monthLockState(report.data);
      if (state === 'locked') setPhase({ kind: 'not-ready', title: 'Este mês já está bloqueado.' });
      else if (state === 'in-progress')
        setPhase({ kind: 'not-ready', title: 'O mês atual não pode ser bloqueado.' });
      else if (state === 'elapsed-blocked')
        setPhase({
          kind: 'not-ready',
          title: 'A leitura atual encontrou bloqueios. Resolva-os antes de bloquear o mês.',
        });
      else
        setPhase({
          kind: 'confirm',
          lockDate: setting.data.lockDate,
          lastDay: monthWindow(ref).to,
        });
    } catch (error) {
      if (engine.getSnapshot().scope === scope)
        setPhase({ kind: 'read-failed', messages: errorMessages(error) });
    } finally {
      flight.current = false;
    }
  };
  // What an open confirmation rests on, as the month reads now: it could not be read again, or it is
  // no longer ready. Nothing is sent then (the server checks the whole interval again anyway).
  const unreadable = read.phase === 'error';
  const moved =
    read.fresh && read.data !== undefined && monthLockState(read.data) !== 'elapsed-ready';
  const confirm = async () => {
    if (flight.current || phase.kind !== 'confirm' || !acknowledged || unreadable || moved) return;
    flight.current = true;
    const evidence = phase;
    setPhase({ ...evidence, kind: 'sending' });
    try {
      await engine.refresh();
      const live = engine.getSnapshot();
      if (live.scope !== scope || !managerRole(live.branch?.role)) {
        setPhase({ kind: 'idle' });
        return;
      }
      const result = await guard.execute((etag, options) =>
        postSettingLockMonth({ year: ref.year, month: ref.month }, { 'If-Match': etag }, options),
      );
      if (engine.getSnapshot().scope !== scope) return;
      if (result.kind === 'confirmed') {
        const lockDate = result.data.data.lockDate;
        setPhase({ kind: 'locked', lockDate, rereadFailed: false });
        try {
          const reread = await getReportMonthlyReconciliationYearMonth(ref.year, ref.month, {
            client: engine.client(),
          });
          if (engine.getSnapshot().scope === scope && !reread.data.isMonthLocked)
            setPhase({ kind: 'locked', lockDate, rereadFailed: true });
        } catch {
          if (engine.getSnapshot().scope === scope)
            setPhase({ kind: 'locked', lockDate, rereadFailed: true });
        }
        refetch();
      } else if (result.kind === 'paused')
        setPhase({
          kind: 'refused',
          title: 'Envios pausados até a sessão ser verificada. Nada foi enviado.',
          messages: [],
          named: null,
          current: null,
        });
      else if (result.failure.kind === 'uncertain')
        setPhase({ kind: 'unknown', messages: result.failure.messages });
      else if (result.failure.kind === 'not-sent')
        setPhase({
          kind: 'refused',
          title: 'O bloqueio não foi enviado.',
          messages: result.failure.messages,
          named: monthNamedBy(result.failure.messages),
          current: null,
        });
      else {
        // The server refused this request. Whether the month is locked is read, never assumed.
        let current: { locked: boolean; lockDate: string | null } | 'unread' = 'unread';
        try {
          const now = await getReportMonthlyReconciliationYearMonth(ref.year, ref.month, {
            client: engine.client(),
          });
          current = { locked: now.data.isMonthLocked, lockDate: now.data.lockDate ?? null };
        } catch {
          current = 'unread';
        }
        if (engine.getSnapshot().scope !== scope) return;
        setPhase({
          kind: 'refused',
          title: 'O servidor não bloqueou o mês com este envio.',
          messages: result.failure.messages,
          named: monthNamedBy(result.failure.messages),
          current,
        });
        refetch();
      }
    } catch (error) {
      if (engine.getSnapshot().scope === scope)
        setPhase({
          kind: 'refused',
          title: 'O bloqueio não foi enviado.',
          messages: errorMessages(error),
          named: null,
          current: null,
        });
    } finally {
      flight.current = false;
    }
  };
  /** After a refusal or an unknown outcome: read again, never send again on its own. */
  const reread = () => {
    setPhase({ kind: 'idle' });
    setAcknowledged(false);
    refetch();
  };
  // Said until a later read shows the month as the server left it.
  const rereadFailed =
    phase.kind === 'locked' && phase.rereadFailed && !(read.fresh && read.data?.isMonthLocked);
  const dialog = phase.kind === 'confirm' || phase.kind === 'sending' ? phase : null;
  const busy = phase.kind === 'preparing' || phase.kind === 'sending';
  return (
    <>
      <View
        testID="month-close-nav"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}
      >
        <Button
          label="Mês anterior"
          variant="secondary"
          testID="month-close-previous"
          onPress={() => goMonth(shiftMonth(ref, -1))}
        />
        <Button
          label="Próximo mês"
          variant="secondary"
          testID="month-close-next"
          onPress={() => goMonth(shiftMonth(ref, 1))}
        />
        {!sameMonth(ref, current) ? (
          <Button
            label={`Ir para o mês atual (${monthFieldText(current)})`}
            variant="link"
            testID="month-close-current"
            onPress={() => goMonth(current)}
          />
        ) : null}
      </View>
      <AppText variant="section-title" testID="month-close-title">
        {`Fechamento de ${monthText(ref)}`}
      </AppText>
      <AppText variant="helper" testID="month-close-viewed">
        {sameMonth(ref, current)
          ? 'Este é o mês atual da filial.'
          : compareMonth(ref, current) < 0
            ? `Mês encerrado. O mês atual da filial é ${monthFieldText(current)}.`
            : `Mês futuro. O mês atual da filial é ${monthFieldText(current)}.`}
      </AppText>
      {phase.kind === 'refused' && phase.named && !sameMonth(phase.named, ref) ? (
        <Notice
          kind="warning"
          testID="month-close-earlier"
          title="Há um mês anterior para resolver primeiro."
          messages={phase.messages}
          actions={
            <Button
              label={`Ir para ${monthFieldText(phase.named)}`}
              testID="month-close-go-named"
              onPress={() => goMonth(phase.named!)}
            />
          }
        />
      ) : null}
      {phase.kind === 'locked' ? (
        <Notice
          kind="success"
          testID="month-close-receipt"
          title="Mês bloqueado"
          body={`Dados bloqueados até ${dayText(phase.lockDate)}.${rereadFailed ? ' A releitura do mês não foi concluída; nada será enviado de novo.' : ''}`}
          actions={
            rereadFailed ? (
              <Button label="Reler o fechamento do mês" onPress={() => refetch()} />
            ) : undefined
          }
        />
      ) : null}
      {phase.kind === 'unknown' ? (
        <UncertainNotice
          testID="month-close-unknown"
          messages={phase.messages}
          recovery={
            <Button
              label="Reler o fechamento e as configurações"
              testID="month-close-unknown-reread"
              onPress={reread}
            />
          }
        />
      ) : null}
      {phase.kind === 'refused' ? (
        <Notice
          kind={
            phase.current !== null && phase.current !== 'unread' && phase.current.locked
              ? 'warning'
              : 'danger'
          }
          testID="month-close-refused"
          title={phase.title}
          body={refusalBody(phase.current)}
          messages={phase.messages}
          actions={
            <Button
              label="Recarregar e conferir"
              testID="month-close-refused-reread"
              onPress={reread}
            />
          }
        />
      ) : null}
      {phase.kind === 'read-failed' ? (
        <Notice
          kind="danger"
          testID="month-close-read-failed"
          title="Não foi possível conferir o mês e as configurações antes do bloqueio."
          body="Sem essa leitura o bloqueio não é oferecido."
          messages={phase.messages}
          actions={<Button label="Tentar novamente" onPress={() => void prepare()} />}
        />
      ) : null}
      {phase.kind === 'not-ready' ? (
        <Notice
          kind="warning"
          testID="month-close-not-ready"
          title={phase.title}
          onDismiss={() => setPhase({ kind: 'idle' })}
        />
      ) : null}
      <ReportState
        read={read}
        testID="month-close"
        loadingLabel="Carregando o fechamento do mês…"
        errorTitle="Não foi possível carregar o fechamento do mês."
      >
        {(report) => {
          const state = monthLockState(report);
          const shown: MonthRef = { year: report.year, month: report.month };
          const firstUnlocked = firstUnlockedMonth(report.lockDate);
          return (
            <>
              <View
                style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}
                testID="month-close-state"
              >
                <Badge
                  kind="feedback"
                  tone={
                    state === 'locked' ? 'success' : state === 'in-progress' ? 'info' : 'warning'
                  }
                  label={monthStateLabel[state]}
                  context="Situação do mês"
                />
              </View>
              <AppText variant="helper" testID="month-close-lock-date">
                {neverLocked(report.lockDate)
                  ? 'Nunca bloqueado.'
                  : `Data de bloqueio ${dayText(report.lockDate)}.`}
              </AppText>
              {firstUnlocked && !sameMonth(firstUnlocked, shown) && state !== 'locked' ? (
                <Button
                  label={`Primeiro mês desbloqueado: ${monthFieldText(firstUnlocked)}`}
                  variant="link"
                  testID="month-close-first-unlocked"
                  onPress={() => goMonth(firstUnlocked)}
                />
              ) : null}
              <Card title="Prontidão" testID="month-close-readiness">
                {state === 'locked' ? (
                  <AppText testID="month-close-ready-text">
                    Este mês já está bloqueado. Os registros são somente leitura.
                  </AppText>
                ) : state === 'in-progress' ? (
                  <AppText testID="month-close-ready-text">
                    O mês atual não pode ser bloqueado.
                  </AppText>
                ) : state === 'elapsed-ready' ? (
                  <AppText testID="month-close-ready-text">Pronto para bloquear.</AppText>
                ) : (
                  <AppText testID="month-close-ready-text">
                    {plural(report.blockers.length, 'bloqueio', 'bloqueios')}.
                  </AppText>
                )}
                <Explanation>A verificação final é feita no bloqueio.</Explanation>
                {state === 'elapsed-ready' || state === 'elapsed-blocked' ? (
                  <Button
                    ref={lockButton}
                    label="Bloquear mês"
                    testID="month-close-lock"
                    loading={phase.kind === 'preparing'}
                    loadingLabel="Conferindo o mês…"
                    disabled={
                      state !== 'elapsed-ready' ||
                      !read.fresh ||
                      read.phase !== 'ready' ||
                      busy ||
                      phase.kind === 'unknown' ||
                      phase.kind === 'refused' ||
                      phase.kind === 'locked' ||
                      snapshot.writesPaused
                    }
                    disabledReason={
                      state !== 'elapsed-ready'
                        ? 'Resolva os bloqueios deste mês primeiro.'
                        : phase.kind === 'unknown' || phase.kind === 'refused'
                          ? 'Recarregue e confira o mês antes de tentar de novo.'
                          : !read.fresh || read.phase !== 'ready'
                            ? 'Aguarde a leitura atual do mês.'
                            : undefined
                    }
                    onPress={() => void prepare()}
                  />
                ) : null}
              </Card>
              <AppText variant="section-title">{`Bloqueios (${count(report.blockers.length)})`}</AppText>
              <ReportRows focusId={params.focus} loaded testID="month-close-rows">
                {report.blockers.length === 0 ? (
                  <EmptyState
                    kind="all-clear"
                    testID="month-close-no-blockers"
                    statement="Nenhum bloqueio neste mês."
                  />
                ) : (
                  report.blockers.map((blocker) => {
                    const key = blockerKey(blocker);
                    const link = blockerLink(blocker, shown);
                    return (
                      <ReportRow
                        key={key}
                        id={key}
                        testID={`month-close-blocker-${key}`}
                        highlight={params.focus === key}
                        title={blockerSentence(
                          blocker,
                          shown,
                          (status) => dailyCloseStatusLabels[status],
                        )}
                        lines={[]}
                        links={
                          link
                            ? [
                                {
                                  label: link.label,
                                  testID: `month-close-resolve-${key}`,
                                  onPress: () => open(link.path, key),
                                },
                              ]
                            : []
                        }
                      />
                    );
                  })
                )}
                <AppText variant="section-title">Dias do mês</AppText>
                {report.days.every(
                  (d) =>
                    d.closes.length === 0 &&
                    d.activeTransactionCount === 0 &&
                    d.draftTransactionCount === 0 &&
                    d.cancelledTransactionCount === 0,
                ) ? (
                  <EmptyState
                    kind="no-records"
                    testID="month-close-empty"
                    statement="Nenhum fechamento ou transação neste mês."
                  />
                ) : null}
                {report.days.map((d) => {
                  const date = dateOf(d.date);
                  const dayId = `day-${d.date.slice(0, 10)}`;
                  const empty =
                    d.closes.length === 0 &&
                    d.activeTransactionCount === 0 &&
                    d.draftTransactionCount === 0 &&
                    d.cancelledTransactionCount === 0;
                  // Compact: only the days that hold facts; every figure of such a day is kept.
                  if (empty) return null;
                  return (
                    <ReportRow
                      key={dayId}
                      id={dayId}
                      testID={`month-close-${dayId}`}
                      highlight={params.focus === dayId}
                      title={date ? formatDate(date) : d.date}
                      lines={[
                        `Ativas: ${count(d.activeTransactionCount)} · Rascunhos: ${count(d.draftTransactionCount)} · Canceladas: ${count(d.cancelledTransactionCount)}`,
                        d.closes.length
                          ? `Diferença líquida do dia: ${varianceText(d.netVariance)}`
                          : null,
                      ]}
                    >
                      {d.closes.map((close) => (
                        <View
                          key={close.dailyCloseId}
                          testID={`month-close-close-${close.dailyCloseId}`}
                          style={{ gap: spacing.stack.xs }}
                        >
                          <AppText variant="helper" selectable>
                            {`${close.accountName} · ${dailyCloseStatusLabels[close.status]}${close.status === 'Draft' ? ' · sem diferença oficial' : ` · diferença oficial ${varianceText(close.varianceValue)}`}`}
                          </AppText>
                          <Button
                            label={closeLinkLabel(close.status)}
                            role="link"
                            variant="link"
                            accessibilityLabel={`${closeLinkLabel(close.status)} — ${close.accountName}, ${date ? formatDate(date) : ''}, ${dailyCloseStatusLabels[close.status]}`}
                            testID={`month-close-open-${close.dailyCloseId}`}
                            onPress={() => open(closePath(close.dailyCloseId, close.status), dayId)}
                          />
                        </View>
                      ))}
                    </ReportRow>
                  );
                })}
              </ReportRows>
            </>
          );
        }}
      </ReportState>
      <ConfirmDialog
        visible={dialog !== null}
        testID="month-lock-dialog"
        title={`Bloquear ${monthText(ref)}?`}
        consequence={`Depois do bloqueio, transações, fechamentos e registros de ponto até ${dialog ? dayText(dialog.lastDay) : ''} não podem mais ser alterados. O bloqueio não pode ser desfeito por aqui.`}
        confirmLabel="Bloquear mês"
        busyLabel="Bloqueando…"
        busy={phase.kind === 'sending'}
        confirmDisabled={!acknowledged || unreadable || moved}
        confirmDisabledReason={
          unreadable
            ? 'Não foi possível reler o mês. Nada será enviado até ler.'
            : moved
              ? 'O mês mudou desde esta leitura. Volte e confira.'
              : 'Marque a confirmação para bloquear.'
        }
        onConfirm={() => void confirm()}
        onDismiss={() => {
          if (phase.kind === 'confirm') setPhase({ kind: 'idle' });
        }}
        returnFocus={lockButton}
      >
        {dialog ? (
          <>
            <AppText variant="helper" testID="month-lock-evidence">
              {`Conferido agora no servidor: ${monthText(ref)} está pronto para bloquear. Bloqueio atual: ${neverLocked(dialog.lockDate) ? 'nenhum' : `até ${dayText(dialog.lockDate)}`}. Novo bloqueio: até ${dayText(dialog.lastDay)}.`}
            </AppText>
            <Explanation>
              A verificação final é feita pelo servidor no bloqueio; se algo mudou desde esta
              leitura, o mês não é bloqueado.
            </Explanation>
            <Checkbox
              testID="month-lock-acknowledge"
              label={`Conferi ${monthText(ref)} e quero bloquear até ${dayText(dialog.lastDay)}`}
              checked={acknowledged}
              disabled={phase.kind === 'sending'}
              onCheckedChange={setAcknowledged}
            />
          </>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
