import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getCardProvider,
  getReceivableTransactionId,
  getReportUpcomingSettlements,
  getTransactionTransactionId,
  postCardProvider,
  type ResponseCardProviderJson,
  type ResponseCardSettlementJson,
} from '@loto/api';
import {
  addDays,
  moneyDigitsFromCents,
  centsFromWire,
  parseCalendarDate,
  settlementInstrumentLabels,
} from '@loto/core';
import { useFormDraft, useLatestState } from '@/data/use-form-draft';
import { CommandState, useDayCommand } from '@/day/common';
import { IntentNotices, useFinancialIntent } from '@/ledger/common';
import { managerRole } from '@/manager/contracts';
import {
  KeptNotice,
  ReportRows,
  ReturnTarget,
  count,
  errorMessages,
  money,
  plural,
  reportsKey,
  signedMoney,
  useAccountOptions,
  useOpenFromReport,
  useReportReads,
  useRevealOnShow,
  ReportPager,
} from '@/reports/common';
import {
  dateOf,
  dayText,
  receiptPath,
  reconciliationPath,
  transactionPath,
} from '@/reports/contracts';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  DateField,
  Disclosure,
  FormField,
  MoneyInput,
  Notice,
  Radio,
  RadioGroup,
  Select,
  Skeleton,
  Switch,
  TextField,
  RuledSection,
} from '@/ui';
import { DiscoveryLimit, ReceiptFacts, UNREADABLE, intentBusy, intentLocked } from './common';
import {
  CLAIM_PAGE_SIZE,
  PROVIDER_INSTRUMENTS,
  batchMissing,
  batchRequest,
  claimWindowProblem,
  digitsMoney,
  isKeptBatch,
  isKeptProvider,
  type BatchInput,
  type BatchItem,
  type KeptBatch,
  type ProviderInput,
} from './contracts';

const NO_PROVIDER: ProviderInput = {
  name: '',
  externalIdentity: '',
  bankAccountId: null,
  instrument: null,
  brand: '',
  delayDays: '',
  businessDays: true,
};
/** The batch being put together: its provider, the claims chosen and their amounts, its own fields. */
interface Batch {
  readonly providerId: string | null;
  readonly input: BatchInput;
  readonly items: readonly BatchItem[];
}
/** What of it stays on the device: never a version, which is read again when it comes back. */
const keptOf = ({ providerId, input, items }: Batch): KeptBatch => ({
  providerId,
  input,
  items: items.map(({ transactionId, gross }) => ({ transactionId, gross })),
});

/**
 * Provider batches: an explicit, immutable provider identity, a selection of open card/PIX/
 * MarketPlace claims with the manager's own allocation for each (partial allowed), and the fee as
 * evidence — known (including zero) or explicitly not informed. The server returns gross, fee,
 * expected net, observed and unexplained difference as separate figures; nothing is computed here.
 */
export function SettlementScreen() {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const reads = useReportReads();
  const queries = useQueryClient();
  const open = useOpenFromReport();
  const today = snapshot.clock!.branchLocalDate;
  const todayDate = dateOf(today)!;
  const banks = useAccountOptions(['BankAccount']);
  const providers = useQuery({
    queryKey: reportsKey(snapshot.scope, 'card-providers'),
    queryFn: async ({ signal }) => (await getCardProvider({ client, signal })).data,
    enabled: reads,
    retry: false,
    staleTime: 0,
  });

  const allowed = () => managerRole(engine.getSnapshot().branch?.role);

  /* New provider -------------------------------------------------------------------------------- */
  const [creating, setCreating] = useState(false);
  const providerDraft = useFormDraft('banking/card-provider', isKeptProvider, allowed);
  const [draft, setDraft] = useLatestState<ProviderInput>(NO_PROVIDER);
  const editProvider = (patch: Partial<ProviderInput>) =>
    providerDraft.keep(setDraft((now) => ({ ...now, ...patch })));
  const create = useDayCommand();
  const [created, setCreated] = useState<ResponseCardProviderJson | null>(null);
  const draftReady =
    !!draft.name.trim() &&
    !!draft.externalIdentity.trim() &&
    !!draft.bankAccountId &&
    !!draft.instrument &&
    !!draft.brand.trim() &&
    /^\d{1,3}$/.test(draft.delayDays);
  const startProvider = (input: ProviderInput) => {
    create.settle();
    setCreated(null);
    setDraft(input);
    setCreating(true);
  };
  const submitProvider = () => {
    if (!draftReady) return;
    const body = {
      name: draft.name.trim(),
      externalIdentity: draft.externalIdentity.trim(),
      bankAccountId: draft.bankAccountId!,
      instrument: draft.instrument!,
      brand: draft.brand.trim(),
      delayDays: Number(draft.delayDays),
      businessDays: draft.businessDays,
    };
    void create.run(
      JSON.stringify(['provider', body]),
      (key, bound) => postCardProvider(body, { 'Idempotency-Key': key }, { client: bound }),
      async (response) => {
        setCreated(response.data);
        setCreating(false);
        setDraft(NO_PROVIDER);
        providerDraft.forget();
        await providers.refetch();
      },
      providerDraft.sending(draft),
    );
  };

  /* Batch --------------------------------------------------------------------------------------- */
  const batchDraft = useFormDraft('banking/card-settlement', isKeptBatch, allowed);
  const [blankInput] = useState<BatchInput>(() => ({
    externalIdentity: '',
    occurredOn: today,
    planningBasisOn: today,
    postedOn: '',
    feeKnown: false,
    fee: '',
    feeBasis: '',
    feeEvidence: '',
    observed: '',
  }));
  const [batch, setBatch] = useLatestState<Batch>(() => ({
    providerId: null,
    items: [],
    input: blankInput,
  }));
  const { providerId, items, input } = batch;
  /** Claims kept on the device whose current versions could not be read yet. */
  const [unread, setUnread] = useState<KeptBatch['items']>([]);
  /** A change of the batch, kept on the device as it is made. */
  const edit = (change: (now: Batch) => Batch, left: KeptBatch['items'] = unread) => {
    const { providerId: id, input: typed, items: chosen } = keptOf(setBatch(change));
    const claims = [...chosen, ...left];
    // Looking at a provider's claims is nothing to keep: what was chosen and typed is.
    if (!claims.length && JSON.stringify(typed) === JSON.stringify(blankInput)) batchDraft.drop();
    else batchDraft.keep({ providerId: id, input: typed, items: claims });
  };
  const setInput = (patch: Partial<BatchInput>) =>
    edit((now) => ({ ...now, input: { ...now.input, ...patch } }));
  const provider = providers.data?.find((p) => p.id === providerId) ?? null;
  // The manager's own due-date window (the report's cap) and page: every open claim of the
  // instrument stays reachable — beyond the first page and outside the default window alike.
  const [claimWindow, setClaimWindow] = useState({
    from: addDays(todayDate, -300) as string,
    to: addDays(todayDate, 60) as string,
  });
  const [claimPage, setClaimPage] = useState(1);
  const windowProblem = claimWindowProblem(claimWindow);
  const claims = useQuery({
    queryKey: reportsKey(
      snapshot.scope,
      'settlement-claims',
      provider?.id,
      provider?.instrument,
      claimWindow.from,
      claimWindow.to,
      claimPage,
    ),
    queryFn: async ({ signal }) =>
      (
        await getReportUpcomingSettlements(
          {
            DueDateFrom: claimWindow.from,
            DueDateTo: claimWindow.to,
            Instrument: provider!.instrument,
            Page: claimPage,
            PageSize: CLAIM_PAGE_SIZE,
          },
          { client, signal },
        )
      ).data,
    enabled: reads && !!provider && !windowProblem,
    retry: false,
    staleTime: 0,
  });
  // One changed claim refuses the whole batch: those that were in it are read again, or taken out,
  // before another attempt.
  const [outdated, setOutdated] = useState<readonly string[]>([]);
  const changed = items.some((i) => outdated.includes(i.transactionId));
  const [loadingItem, setLoadingItem] = useState<string | null>(null);
  const [itemError, setItemError] = useState<unknown>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ResponseCardSettlementJson | null>(null);
  const resultAnchor = useRevealOnShow(!!result);
  const intent = useFinancialIntent('banking/card-settlement', async (data) => {
    setResult(data as ResponseCardSettlementJson);
    setBatch((now) => ({ ...now, items: [] }));
    setConfirming(false);
    batchDraft.forget();
    await queries.invalidateQueries({ queryKey: reportsKey(snapshot.scope, 'settlement-claims') });
  });
  const [refusal, setRefusal] = useState<unknown>(null);
  const conflict =
    intent.state.phase === 'refused' && intent.state.failure.kind === 'conflict'
      ? intent.state.failure
      : null;
  if (conflict !== refusal) {
    setRefusal(conflict);
    if (conflict) setOutdated(items.map((i) => i.transactionId));
  }
  // A read that arrives after the screen was left changes nothing on it.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  /** A claim's exact current versions, from its own reads; its outstanding is the amount offered. */
  const readClaim = async (transactionId: string, gross?: string): Promise<BatchItem> => {
    const options = { client: engine.client() };
    const [receivable, transaction] = await Promise.all([
      getReceivableTransactionId(transactionId, undefined, options),
      getTransactionTransactionId(transactionId, options),
    ]);
    return {
      transactionId,
      transactionVersion: transaction.data.version,
      expectedVersion: receivable.data.version,
      outstanding: receivable.data.outstandingValue,
      gross: gross ?? moneyDigitsFromCents(centsFromWire(receivable.data.outstandingValue)),
    };
  };
  /** Selecting a claim reads its exact current versions; the row is added only from that read. */
  const toggle = async (transactionId: string, selected: boolean) => {
    if (!selected) {
      edit((now) => ({
        ...now,
        items: now.items.filter((i) => i.transactionId !== transactionId),
      }));
      return;
    }
    if (loadingItem) return;
    setLoadingItem(transactionId);
    setItemError(null);
    try {
      // One that was kept comes with the amount typed for it, and is kept only once.
      const waiting = unread.find((k) => k.transactionId === transactionId);
      const item = await readClaim(transactionId, waiting?.gross);
      if (!shown.current) return;
      const others = unread.filter((k) => k.transactionId !== transactionId);
      setOutdated((now) => now.filter((id) => id !== transactionId));
      setUnread(others);
      edit(
        (now) => ({
          ...now,
          items: [...now.items.filter((i) => i.transactionId !== transactionId), item],
        }),
        others,
      );
    } catch (error) {
      setItemError(error);
    } finally {
      setLoadingItem(null);
    }
  };
  /**
   * Reads every given claim again, keeping the typed amounts. All of them or none: a batch is never
   * left with part of its claims on versions nobody read.
   */
  const reload = async (kept: KeptBatch['items']) => {
    if (loadingItem || !kept.length) return;
    setItemError(null);
    // Those already in the batch stay in it as they are; those that came from the device stay in
    // what is kept until they are read.
    const others = unread.filter((u) => !kept.some((k) => k.transactionId === u.transactionId));
    setUnread([
      ...others,
      ...kept.filter((k) => !items.some((i) => i.transactionId === k.transactionId)),
    ]);
    try {
      const read: BatchItem[] = [];
      for (const { transactionId, gross } of kept) {
        setLoadingItem(transactionId);
        read.push(await readClaim(transactionId, gross));
      }
      if (!shown.current) return;
      edit(
        (now) => ({
          ...now,
          items: [
            ...now.items.filter((i) => !read.some((r) => r.transactionId === i.transactionId)),
            ...read,
          ],
        }),
        others,
      );
      setUnread(others);
      setOutdated([]);
    } catch (error) {
      setItemError(error);
    } finally {
      setLoadingItem(null);
    }
  };
  // While an earlier command's outcome is unknown, what was typed for it is not offered again.
  const offerable = ['idle', 'refused', 'retained'].includes(intent.state.phase);
  const missing = batchMissing(input, items);
  const busy = intentBusy(intent);
  const locked = intentLocked(intent);
  /** Another provider has other claims: what was chosen of the first one leaves the batch. */
  const [replacing, setReplacing] = useState<string | null>(null);
  const replaceProvider = (value: string) => {
    setUnread([]);
    edit((now) => ({ ...now, providerId: value, items: [] }), []);
    setResult(null);
    setOutdated([]);
    setItemError(null);
    setClaimPage(1);
    // A batch already registered ends where another one begins.
    if (intent.state.phase === 'confirmed') intent.reset();
  };
  // What the batch is built on: the provider's own terms and the claims listed for it.
  const unreadable = providers.isError || claims.isError;
  const rowOf = (id: string) => claims.data?.items.find((r) => r.transactionId === id) ?? null;
  const params = useLocalSearchParams<{ focus?: string }>();
  return (
    <>
      <DiscoveryLimit testID="settlement-discovery-limit" />
      <RuledSection title="Provedores" testID="settlement-providers">
        {providers.isPending ? <Skeleton label="Carregando provedores…" /> : null}
        {providers.isError ? (
          <Notice
            kind="danger"
            testID="settlement-providers-error"
            title="Não foi possível ler os provedores."
            messages={errorMessages(providers.error)}
            actions={<Button label="Tentar novamente" onPress={() => void providers.refetch()} />}
          />
        ) : null}
        {providers.data?.length === 0 ? (
          <AppText>Nenhum provedor configurado nesta filial.</AppText>
        ) : null}
        {(providers.data ?? []).map((p) => (
          <View key={p.id} testID={`settlement-provider-${p.id}`} style={{ gap: spacing.stack.xs }}>
            <AppText variant="body-strong">{`${p.name} · ${p.brand}`}</AppText>
            <AppText variant="helper" selectable>
              {`${settlementInstrumentLabels[p.instrument]} · identificação ${p.externalIdentity} · recebe em ${banks.nameOf(p.bankAccountId) ?? 'conta bancária'} · prazo ${p.delayDays} ${p.businessDays ? (p.delayDays === 1 ? 'dia útil' : 'dias úteis') : p.delayDays === 1 ? 'dia corrido' : 'dias corridos'} · versão ${p.version}`}
            </AppText>
          </View>
        ))}
        {created ? (
          <Notice
            kind="success"
            testID="settlement-provider-created"
            title={`Provedor ${created.name} criado no servidor.`}
            onDismiss={() => setCreated(null)}
          />
        ) : null}
        <AppText variant="helper">
          A identidade de um provedor não muda depois de criada: novas condições usam uma nova
          identificação. Nenhum dado bancário, prazo ou percentual é presumido.
        </AppText>
        {!creating ? (
          <KeptNotice
            draft={providerDraft}
            locked={create.locked}
            testID="settlement-provider-kept"
            details="De um novo provedor."
            onRestore={(kept) => {
              startProvider(kept);
              providerDraft.keep(kept);
            }}
          />
        ) : providerDraft.problem ? (
          <Notice
            kind="warning"
            testID="settlement-provider-unkept"
            title={providerDraft.problem}
          />
        ) : null}
        {!creating && providerDraft.undecided ? null : !creating ? (
          <Button
            label="Novo provedor"
            variant="secondary"
            testID="settlement-provider-new"
            onPress={() => startProvider(NO_PROVIDER)}
          />
        ) : (
          <View testID="settlement-provider-form" style={{ gap: spacing.stack.sm }}>
            <FormField label="Nome" required>
              <TextField
                testID="provider-name"
                value={draft.name}
                disabled={create.locked}
                maxLength={100}
                onChangeText={(name) => editProvider({ name })}
              />
            </FormField>
            <FormField
              label="Identificação do provedor"
              required
              helper="Identificação única desta filial para este contrato."
            >
              <TextField
                testID="provider-identity"
                value={draft.externalIdentity}
                disabled={create.locked}
                maxLength={100}
                onChangeText={(externalIdentity) => editProvider({ externalIdentity })}
              />
            </FormField>
            <FormField label="Bandeira" required>
              <TextField
                testID="provider-brand"
                value={draft.brand}
                disabled={create.locked}
                maxLength={50}
                onChangeText={(brand) => editProvider({ brand })}
              />
            </FormField>
            <FormField label="Recebível" required>
              <Select
                testID="provider-instrument"
                options={PROVIDER_INSTRUMENTS.map((value) => ({
                  value,
                  label: settlementInstrumentLabels[value],
                }))}
                value={draft.instrument}
                disabled={create.locked}
                onValueChange={(value) =>
                  editProvider({ instrument: value as ProviderInput['instrument'] })
                }
              />
            </FormField>
            <FormField label="Conta bancária que recebe" required>
              <Select
                testID="provider-bank"
                options={banks.options}
                value={draft.bankAccountId}
                disabled={create.locked}
                onValueChange={(bankAccountId) => editProvider({ bankAccountId })}
                state={banks.state}
                onRetry={banks.retry}
              />
            </FormField>
            <FormField label="Prazo em dias" required helper="De 0 a 366.">
              <TextField
                kind="integer"
                testID="provider-delay"
                value={draft.delayDays}
                disabled={create.locked}
                maxLength={3}
                onChangeText={(delayDays) => editProvider({ delayDays })}
              />
            </FormField>
            <Switch
              testID="provider-business-days"
              label="Contar só dias úteis"
              value={draft.businessDays}
              disabled={create.locked}
              onValueChange={(businessDays) => editProvider({ businessDays })}
            />
            <Button
              label="Criar provedor"
              testID="provider-submit"
              loading={create.pending}
              loadingLabel="Criando…"
              disabled={!draftReady || create.blocked}
              onPress={submitProvider}
            />
            <Button
              label="Cancelar"
              variant="link"
              testID="provider-cancel"
              disabled={create.pending || create.uncertain}
              onPress={() => {
                setCreating(false);
                providerDraft.drop();
              }}
            />
            <CommandState
              command={create}
              receipt="Provedor criado no servidor."
              testID="provider-command"
              reread={() => void create.reconcile(async () => !(await providers.refetch()).isError)}
            />
          </View>
        )}
      </RuledSection>
      <RuledSection title="Liquidar lote" testID="settlement-batch">
        {result || !offerable ? null : (
          <KeptNotice
            draft={batchDraft}
            locked={locked}
            testID="settlement-kept"
            onRestore={(kept) => {
              // The claims come back only from a read of their current versions.
              setBatch({ providerId: kept.providerId, input: kept.input, items: [] });
              batchDraft.keep(kept);
              void reload(kept.items);
            }}
          />
        )}
        {batchDraft.undecided && !result ? null : (
          <>
            <FormField label="Provedor" required>
              <Select
                testID="settlement-provider"
                options={(providers.data ?? []).map((p) => ({
                  value: p.id,
                  label: `${p.name} · ${settlementInstrumentLabels[p.instrument]}`,
                }))}
                value={providerId}
                onValueChange={(value) => {
                  const same = value === providerId;
                  if (!same && (items.length || unread.length)) setReplacing(value);
                  else if (!same || result) replaceProvider(value);
                }}
                state={providers.isPending ? 'loading' : providers.isError ? 'failed' : 'ready'}
                onRetry={() => void providers.refetch()}
                // A claim being read belongs to the provider it was selected under.
                disabled={locked || loadingItem !== null}
                emptyText="Nenhum provedor configurado"
              />
            </FormField>
            {provider ? (
              <>
                <AppText variant="helper" testID="settlement-claims-scope">
                  {`Recebíveis em aberto de ${settlementInstrumentLabels[provider.instrument]} com vencimento de ${dayText(claimWindow.from)} a ${dayText(claimWindow.to)}, lidos do relatório A receber (${CLAIM_PAGE_SIZE} por página). A seleção vale para todas as páginas.`}
                </AppText>
                <FormField label="Vencimento de" required>
                  <DateField
                    testID="settlement-window-from"
                    value={parseCalendarDate(claimWindow.from)}
                    today={todayDate}
                    disabled={busy}
                    onValueChange={(d) => {
                      setClaimWindow((w) => ({ ...w, from: d ? String(d) : '' }));
                      setClaimPage(1);
                    }}
                  />
                </FormField>
                <FormField label="Vencimento até" required>
                  <DateField
                    testID="settlement-window-to"
                    value={parseCalendarDate(claimWindow.to)}
                    today={todayDate}
                    disabled={busy}
                    onValueChange={(d) => {
                      setClaimWindow((w) => ({ ...w, to: d ? String(d) : '' }));
                      setClaimPage(1);
                    }}
                  />
                </FormField>
                {windowProblem ? (
                  <Notice kind="warning" testID="settlement-window-problem" title={windowProblem} />
                ) : null}
                {claims.isPending ? <Skeleton label="Carregando recebíveis…" /> : null}
                {claims.isError ? (
                  <Notice
                    kind="danger"
                    testID="settlement-claims-error"
                    title="Não foi possível ler os recebíveis."
                    messages={errorMessages(claims.error)}
                    actions={
                      <Button label="Tentar novamente" onPress={() => void claims.refetch()} />
                    }
                  />
                ) : null}
                {claims.data && claims.data.items.length === 0 ? (
                  <AppText testID="settlement-claims-empty">
                    Nenhum recebível em aberto deste tipo no intervalo.
                  </AppText>
                ) : null}
                {claims.data && claims.data.totalCount > claims.data.items.length ? (
                  <AppText variant="helper">
                    {`Mostrando ${count(claims.data.items.length)} de ${count(claims.data.totalCount)} recebíveis.`}
                  </AppText>
                ) : null}
                <ReportRows focusId={params.focus} loaded={claims.isSuccess}>
                  {(claims.data?.items ?? []).map((row) => {
                    const item = items.find((i) => i.transactionId === row.transactionId) ?? null;
                    return (
                      <ReturnTarget
                        key={row.transactionId}
                        id={row.transactionId}
                        testID={`settlement-claim-${row.transactionId}`}
                      >
                        <Checkbox
                          testID={`settlement-select-${row.transactionId}`}
                          label={`${dayText(row.date)} · vence ${dayText(row.dueDate)} · em aberto ${money(row.outstandingValue)} · ${row.accountName}`}
                          checked={!!item}
                          disabled={locked || loadingItem !== null}
                          onCheckedChange={(checked) => void toggle(row.transactionId, checked)}
                        />
                        {loadingItem === row.transactionId ? (
                          <Skeleton label="Lendo as versões deste recebível…" />
                        ) : null}
                        {item ? (
                          <FormField
                            label="Valor neste lote"
                            required
                            helper={`Em aberto na leitura: ${money(item.outstanding)} · versão do lançamento ${item.transactionVersion} · versão do recebível ${item.expectedVersion}`}
                          >
                            <MoneyInput
                              testID={`settlement-gross-${row.transactionId}`}
                              value={item.gross}
                              disabled={locked}
                              onValueChange={(gross) =>
                                edit((now) => ({
                                  ...now,
                                  items: now.items.map((i) =>
                                    i.transactionId === row.transactionId ? { ...i, gross } : i,
                                  ),
                                }))
                              }
                            />
                          </FormField>
                        ) : null}
                        <Button
                          label="Abrir transação"
                          role="link"
                          variant="link"
                          accessibilityLabel={`Abrir transação de ${dayText(row.date)}, ${money(row.outstandingValue)}`}
                          testID={`settlement-open-${row.transactionId}`}
                          onPress={() =>
                            open(transactionPath(row.transactionId), row.transactionId)
                          }
                        />
                      </ReturnTarget>
                    );
                  })}
                </ReportRows>
                {itemError ? (
                  <Notice
                    kind="danger"
                    testID="settlement-item-error"
                    title="Não foi possível ler as versões do recebível; a seleção não mudou."
                    messages={errorMessages(itemError)}
                  />
                ) : null}
                <FormField
                  label="Identificação do lote no provedor"
                  required
                  helper="Número ou código do repasse informado pelo provedor."
                >
                  <TextField
                    testID="settlement-identity"
                    value={input.externalIdentity}
                    maxLength={100}
                    disabled={locked}
                    onChangeText={(externalIdentity) => setInput({ externalIdentity })}
                  />
                </FormField>
                <FormField label="Data do evento" required>
                  <DateField
                    testID="settlement-occurred"
                    value={parseCalendarDate(input.occurredOn)}
                    today={todayDate}
                    max={todayDate}
                    disabled={locked}
                    onValueChange={(d) => setInput({ occurredOn: d ? String(d) : '' })}
                  />
                </FormField>
                <FormField
                  label="Data base da previsão"
                  required
                  helper="A previsão de chegada conta o prazo do provedor a partir desta data."
                >
                  <DateField
                    testID="settlement-basis"
                    value={parseCalendarDate(input.planningBasisOn)}
                    today={todayDate}
                    max={todayDate}
                    disabled={locked}
                    onValueChange={(d) => setInput({ planningBasisOn: d ? String(d) : '' })}
                  />
                </FormField>
                <FormField
                  label="Lançar em"
                  optional
                  helper="Data de lançamento em período aberto. Vazio usa hoje."
                >
                  <DateField
                    testID="settlement-posted"
                    value={input.postedOn ? parseCalendarDate(input.postedOn) : null}
                    today={todayDate}
                    max={todayDate}
                    disabled={locked}
                    onValueChange={(d) => setInput({ postedOn: d ? String(d) : '' })}
                  />
                </FormField>
                <FormField label="Taxa do lote" required>
                  <RadioGroup
                    testID="settlement-fee-mode"
                    value={input.feeKnown ? 'known' : 'unknown'}
                    disabled={locked}
                    onValueChange={(value) => setInput({ feeKnown: value === 'known' })}
                  >
                    <Radio
                      value="unknown"
                      label="Taxa não informada"
                      testID="settlement-fee-unknown"
                    />
                    <Radio
                      value="known"
                      label="Confirmar valor da taxa"
                      testID="settlement-fee-known"
                    />
                  </RadioGroup>
                </FormField>
                {input.feeKnown ? (
                  <>
                    <FormField
                      label="Valor da taxa"
                      required
                      helper="Zero precisa ser informado como zero."
                    >
                      <MoneyInput
                        testID="settlement-fee"
                        value={input.fee}
                        disabled={locked}
                        onValueChange={(fee) => setInput({ fee })}
                      />
                    </FormField>
                    <FormField label="Base da taxa" required>
                      <TextField
                        testID="settlement-fee-basis"
                        value={input.feeBasis}
                        maxLength={500}
                        disabled={locked}
                        onChangeText={(feeBasis) => setInput({ feeBasis })}
                      />
                    </FormField>
                    <FormField label="Evidência da taxa" required>
                      <TextField
                        testID="settlement-fee-evidence"
                        value={input.feeEvidence}
                        maxLength={1000}
                        disabled={locked}
                        onChangeText={(feeEvidence) => setInput({ feeEvidence })}
                      />
                    </FormField>
                  </>
                ) : (
                  <AppText variant="helper" testID="settlement-fee-unknown-note">
                    Sem a taxa, o recebimento fica pendente e não pode ser conciliado até a taxa ser
                    informada. Nunca aparece como R$ 0,00.
                  </AppText>
                )}
                <FormField
                  label="Valor líquido observado"
                  optional
                  helper="Só se o valor já foi visto no banco."
                >
                  <MoneyInput
                    testID="settlement-observed"
                    value={input.observed}
                    disabled={locked}
                    onValueChange={(observed) => setInput({ observed })}
                  />
                </FormField>
                {claims.data && claims.data.totalPages > 1 ? (
                  <ReportPager
                    page={claimPage}
                    pageSize={CLAIM_PAGE_SIZE}
                    envelope={claims.data}
                    listName="recebíveis"
                    loading={claims.isFetching}
                    onChange={(next) => setClaimPage(next.page)}
                    testID="settlement-claims-pager"
                  />
                ) : null}
                {unread.length && loadingItem !== null ? (
                  <Skeleton label="Lendo as versões atuais dos recebíveis guardados…" />
                ) : null}
                {unread.length && loadingItem === null ? (
                  <Notice
                    kind="warning"
                    testID="settlement-unread"
                    title={`${plural(unread.length, 'recebível guardado ainda não foi lido', 'recebíveis guardados ainda não foram lidos')} de novo.`}
                    body="Eles entram no lote só depois da leitura das versões atuais."
                    actions={
                      <>
                        <Button
                          label="Ler os recebíveis guardados"
                          testID="settlement-unread-read"
                          onPress={() => void reload(unread)}
                        />
                        <Button
                          label="Continuar sem eles"
                          variant="secondary"
                          testID="settlement-unread-drop"
                          onPress={() => {
                            setUnread([]);
                            setItemError(null);
                            edit((now) => now, []);
                          }}
                        />
                      </>
                    }
                  />
                ) : null}
                {items.length ? (
                  <View testID="settlement-review" style={{ gap: spacing.stack.xs }}>
                    <AppText variant="body-strong">{`Seleção do lote (${count(items.length)})`}</AppText>
                    {items.map((item) => {
                      const row = rowOf(item.transactionId);
                      const name = row
                        ? `${dayText(row.date)} · ${row.accountName}`
                        : item.transactionId;
                      return (
                        <View key={item.transactionId} style={{ gap: spacing.stack.xs }}>
                          <AppText variant="helper" selectable>
                            {`${name} · neste lote ${digitsMoney(item.gross)} de ${money(item.outstanding)} em aberto`}
                          </AppText>
                          <Button
                            label="Retirar do lote"
                            variant="link"
                            accessibilityLabel={`Retirar do lote — ${name}`}
                            testID={`settlement-remove-${item.transactionId}`}
                            disabled={locked || loadingItem !== null}
                            onPress={() => void toggle(item.transactionId, false)}
                          />
                        </View>
                      );
                    })}
                  </View>
                ) : null}
                {changed ? (
                  <Notice
                    kind="warning"
                    testID="settlement-changed"
                    title="O servidor recusou o lote por um conflito: nada dele foi registrado."
                    body="Confira a mensagem do servidor e releia a seleção. Os valores digitados continuam; as versões e os saldos em aberto passam a ser os atuais. Retire o que não deve mais entrar."
                    actions={
                      <Button
                        label="Reler a seleção"
                        testID="settlement-reload"
                        loading={loadingItem !== null}
                        loadingLabel="Lendo…"
                        onPress={() => {
                          void claims.refetch();
                          void reload(items);
                        }}
                      />
                    }
                  />
                ) : null}
                {missing.length ? (
                  <AppText variant="helper" testID="settlement-missing">
                    {`Falta informar: ${missing.join(', ')}.`}
                  </AppText>
                ) : null}
                <Button
                  label="Liquidar lote"
                  testID="settlement-submit"
                  loading={busy}
                  loadingLabel="Enviando…"
                  disabled={
                    missing.length > 0 ||
                    intent.blocked ||
                    loadingItem !== null ||
                    unreadable ||
                    changed ||
                    unread.length > 0
                  }
                  disabledReason={
                    unreadable
                      ? UNREADABLE
                      : changed
                        ? 'Releia a seleção antes de enviar de novo.'
                        : unread.length
                          ? 'Leia os recebíveis guardados ou continue sem eles.'
                          : undefined
                  }
                  onPress={() => setConfirming(true)}
                />
              </>
            ) : null}
          </>
        )}
        <IntentNotices
          intent={intent}
          testID="settlement-intent"
          onDiscarded={(found) => {
            if (found === 'confirmed') batchDraft.forget();
          }}
        />
      </RuledSection>
      <View ref={resultAnchor} />
      {result ? (
        <Card title="Lote registrado no servidor" testID="settlement-result" accent="success">
          <AppText selectable testID="settlement-result-figures">
            {`Valor bruto: ${money(result.grossAmount)} · Taxa confirmada: ${result.feeUnknown || result.confirmedFee === null || result.confirmedFee === undefined ? 'taxa não informada' : money(result.confirmedFee)} · Valor líquido esperado: ${result.expectedNetAmount === null || result.expectedNetAmount === undefined ? 'depende da taxa' : money(result.expectedNetAmount)} · Valor observado: ${result.observedNetAmount === null || result.observedNetAmount === undefined ? 'não informado' : money(result.observedNetAmount)} · Diferença sem conciliação: ${result.unmatchedDifference === null || result.unmatchedDifference === undefined ? 'não se aplica' : signedMoney(result.unmatchedDifference)}`}
          </AppText>
          <AppText variant="helper" selectable>
            {`Lote ${result.id} · identificação ${result.externalIdentity} · previsão de chegada ${dayText(result.plannedArrivalOn)} · ${plural(result.receivables.length, 'recebível', 'recebíveis')}`}
          </AppText>
          <ReceiptFacts
            receipt={result.bankReceipt}
            open={(path) => open(path)}
            testID="settlement-result-receipt"
          />
          <Disclosure label="Recebíveis depois do lote" testID="settlement-result-receivables">
            {result.receivables.map((receivable) => (
              <AppText key={receivable.transactionId} variant="helper" selectable>
                {`Vencimento ${dayText(receivable.dueDate)} · em aberto ${money(receivable.outstandingValue)} · liquidado ${money(receivable.settledValue)} · versão ${receivable.version}`}
              </AppText>
            ))}
          </Disclosure>
          <Button
            label="Abrir recebimento"
            role="link"
            variant="secondary"
            testID="settlement-result-open"
            onPress={() => open(receiptPath(result.bankReceipt.id))}
          />
          <Button
            label="Conciliar extrato"
            role="link"
            variant="secondary"
            testID="settlement-result-reconcile"
            onPress={() => open(reconciliationPath(null, result.bankReceipt.id))}
          />
          <Button
            label="Registrar outro lote"
            variant="link"
            testID="settlement-again"
            onPress={() => {
              setResult(null);
              intent.reset();
              setBatch((now) => ({
                ...now,
                input: {
                  ...now.input,
                  externalIdentity: '',
                  fee: '',
                  feeBasis: '',
                  feeEvidence: '',
                  observed: '',
                  feeKnown: false,
                },
              }));
              void claims.refetch();
            }}
          />
        </Card>
      ) : null}
      <ConfirmDialog
        visible={replacing !== null}
        testID="settlement-provider-dialog"
        title="Trocar de provedor?"
        consequence="Os recebíveis escolhidos e os valores digitados para eles saem do lote. O restante do formulário continua."
        confirmLabel="Trocar de provedor"
        onConfirm={() => {
          if (replacing !== null) replaceProvider(replacing);
          setReplacing(null);
        }}
        onDismiss={() => setReplacing(null)}
      />
      <ConfirmDialog
        visible={confirming && !!provider}
        testID="settlement-dialog"
        title="Liquidar este lote?"
        consequence="Cada recebível selecionado recebe o evento de liquidação pelo valor informado e um único recebimento bancário fica pendente de confirmação no extrato. Se um item tiver mudado, nada é registrado."
        confirmLabel="Liquidar lote"
        busyLabel="Liquidando…"
        busy={busy}
        confirmDisabled={unreadable}
        confirmDisabledReason={UNREADABLE}
        onConfirm={() => {
          if (unreadable) return;
          // No claim waits to be read again (the button says so): what is kept is the batch itself.
          if (provider)
            void intent.submit(
              { operation: 'card-settlement', payload: batchRequest(provider, input, items) },
              batchDraft.sending(keptOf(batch)),
            );
          setConfirming(false);
        }}
        onDismiss={() => setConfirming(false)}
      >
        <AppText variant="helper" testID="settlement-dialog-summary">
          {`${provider?.name ?? ''} · ${plural(items.length, 'recebível', 'recebíveis')} · taxa ${input.feeKnown ? digitsMoney(input.fee) : 'não informada'}${input.observed ? ` · observado ${digitsMoney(input.observed)}` : ''}`}
        </AppText>
      </ConfirmDialog>
    </>
  );
}
