import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { cacheDirectory, deleteAsync, readAsStringAsync } from 'expo-file-system/legacy';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getBankReceiptReceiptId,
  getBankStatementAccountBinding,
  getBankStatementId,
  postBankStatementAccountBinding,
  postBankStatementImport,
  postBankStatementPropose,
  type ResponseBankMatchConfirmationJson,
  type ResponseBankMatchProposalsJson,
  type ResponseBankStatementJson,
} from '@loto/api';
import { bankReceiptSourceKindLabels, parseCalendarDate } from '@loto/core';
import { useFormDraft, useLatestState } from '@/data/use-form-draft';
import { CommandState, useDayCommand } from '@/day/common';
import { secureUuid } from '@/storage/native';
import { IntentNotices, useFinancialIntent } from '@/ledger/common';
import { managerRole } from '@/manager/contracts';
import {
  KeptLeft,
  KeptNotice,
  ReportRows,
  ReturnTarget,
  count,
  errorMessages,
  instantText,
  money,
  plural,
  reportsKey,
  signedMoney,
  useAccountOptions,
  useApplyFilters,
  useOpenFromReport,
  useReportReads,
} from '@/reports/common';
import { dayText, idParam, receiptPath } from '@/reports/contracts';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  ConfirmDialog,
  DateField,
  FormField,
  Notice,
  Radio,
  RadioGroup,
  Select,
  Skeleton,
  TextField,
  RuledSection,
  GroupedRow,
  PageScope,
} from '@/ui';
import {
  DiscoveryLimit,
  OpenImportById,
  OpenReceiptById,
  ReceiptFacts,
  UNREADABLE,
  intentBusy,
} from './common';
import { rememberReview, reviewOf } from './review-memory';
import {
  OFX_FORMATS,
  OFX_MAX_BYTES,
  base64Bytes,
  choose,
  confirmRequest,
  identityText,
  isKeptIdentity,
  lineState,
  lineStateLabel,
  reviewLines,
  unchoose,
  type PickedStatement,
  type Selection,
} from './contracts';

const NONE = '__none__';
const NO_IDENTITY = { bankIdentity: '', accountIdentity: '' };

/**
 * Statement verification: bind the ledger bank account to its OFX identity, import the statement as
 * evidence (it creates no movement), read every server-proposed alternative and confirm exactly the
 * full line ↔ full receipt pairs that were shown. One stale pair refuses them all; the stale
 * selection stays readable until fresh proposals are explicitly requested.
 */
export function StatementScreen() {
  const { snapshot, engine } = useSession();
  const client = useScopedApiClient();
  const reads = useReportReads();
  const queries = useQueryClient();
  const apply = useApplyFilters();
  const open = useOpenFromReport();
  const params = useLocalSearchParams<{
    importId?: string;
    accountId?: string;
    receiptId?: string;
    focus?: string;
  }>();
  const today = snapshot.clock!.branchLocalDate;
  const banks = useAccountOptions(['BankAccount']);
  const importParam = idParam(params.importId);
  const importId = importParam === 'invalid' ? null : importParam;
  const contextParam = idParam(params.receiptId);
  const contextReceipt = contextParam === 'invalid' ? null : contextParam;
  const accountParam = idParam(params.accountId);

  const statement = useQuery({
    queryKey: reportsKey(snapshot.scope, 'bank-statement', 'import', importId),
    queryFn: async ({ signal }) => (await getBankStatementId(importId!, { client, signal })).data,
    enabled: reads && !!importId,
    retry: false,
    staleTime: 0,
  });
  const context = useQuery({
    queryKey: reportsKey(snapshot.scope, 'bank-receipt', contextReceipt),
    queryFn: async ({ signal }) =>
      (await getBankReceiptReceiptId(contextReceipt!, { client, signal })).data,
    enabled: reads && !!contextReceipt,
    retry: false,
    staleTime: 0,
  });
  // The ledger account in use: the loaded import's, the receipt in context's, or the chosen one.
  const bankAccountId =
    statement.data?.bankAccountId ??
    (accountParam && accountParam !== 'invalid' ? accountParam : null) ??
    context.data?.bankAccountId ??
    null;
  const bindings = useQuery({
    queryKey: reportsKey(snapshot.scope, 'bank-statement', 'bindings', bankAccountId),
    queryFn: async ({ signal }) =>
      (await getBankStatementAccountBinding({ BankAccountId: bankAccountId! }, { client, signal }))
        .data,
    enabled: reads && !!bankAccountId,
    retry: false,
    staleTime: 0,
  });
  const binding = bindings.data?.[0] ?? null;

  /* Binding ------------------------------------------------------------------------------------ */
  // What was typed is one account's identity, and an identity never changes once it is created.
  const identityDraft = useFormDraft(
    `banking/statement-identity/${bankAccountId ?? 'none'}`,
    isKeptIdentity,
    () => managerRole(engine.getSnapshot().branch?.role),
  );
  const [identity, setIdentity] = useLatestState({ of: bankAccountId, ...NO_IDENTITY });
  const typedIdentity = identity.of === bankAccountId ? identity : NO_IDENTITY;
  const { bankIdentity, accountIdentity } = typedIdentity;
  const editIdentity = (patch: Partial<typeof NO_IDENTITY>) => {
    const next = { bankIdentity, accountIdentity, ...patch };
    setIdentity({ of: bankAccountId, ...next });
    identityDraft.keep(next);
  };
  const bind = useDayCommand();
  const submitBinding = () => {
    if (!bankAccountId || !bankIdentity.trim() || !accountIdentity.trim()) return;
    const body = {
      bankAccountId,
      bankIdentity: bankIdentity.trim(),
      accountIdentity: accountIdentity.trim(),
    };
    void bind.run(
      JSON.stringify(['binding', body]),
      (key, bound) =>
        postBankStatementAccountBinding(body, { 'Idempotency-Key': key }, { client: bound }),
      async () => {
        identityDraft.forget();
        await bindings.refetch();
      },
      identityDraft.sending({ bankIdentity, accountIdentity }),
    );
  };

  /* File and import ---------------------------------------------------------------------------- */
  const [picked, setPicked] = useState<PickedStatement | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const pick = async () => {
    if (picking) return;
    setPicking(true);
    setPickError(null);
    let copy: string | null = null;
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      copy = asset.uri;
      if (asset.size !== undefined && asset.size > OFX_MAX_BYTES) {
        setPickError(`Este arquivo tem mais de 2 MB. ${OFX_FORMATS}`);
        return;
      }
      const contentBase64 = await readAsStringAsync(asset.uri, { encoding: 'base64' });
      const size = asset.size ?? base64Bytes(contentBase64);
      if (size > OFX_MAX_BYTES) {
        setPickError(`Este arquivo tem mais de 2 MB. ${OFX_FORMATS}`);
        return;
      }
      // The bytes stay in memory for this screen only: never in a device draft.
      setPicked({ name: asset.name, size, contentBase64 });
    } catch {
      setPickError('Não foi possível ler o arquivo escolhido neste aparelho.');
    } finally {
      setPicking(false);
      // The picker's copy of the statement does not stay in the app's cache (the file itself does).
      if (copy && cacheDirectory && copy.startsWith(cacheDirectory))
        await deleteAsync(copy, { idempotent: true }).catch(() => undefined);
    }
  };
  const importer = useDayCommand();
  const [imported, setImported] = useState<ResponseBankStatementJson | null>(null);
  /** An import answered after the screen moved on to another one: said here, opened when asked. */
  const [elsewhere, setElsewhere] = useState<ResponseBankStatementJson | null>(null);
  const submitImport = () => {
    if (!picked || !binding || !bankAccountId) return;
    const body = {
      accountBindingId: binding.id,
      bankAccountId,
      bankIdentity: binding.bankIdentity,
      accountIdentity: binding.accountIdentity,
      contentBase64: picked.contentBase64,
    };
    void importer.run(
      JSON.stringify(['import', binding.id, picked.name, picked.size, picked.contentBase64.length]),
      (key, bound) => postBankStatementImport(body, { 'Idempotency-Key': key }, { client: bound }),
      (response) => {
        setPicked((now) => (now === picked ? null : now));
        if (
          shownAt.current.importId !== importId ||
          shownAt.current.bankAccountId !== bankAccountId
        ) {
          setElsewhere(response.data);
          return;
        }
        setImported(response.data);
        apply({
          importId: response.data.id,
          accountId: bankAccountId,
          receiptId: params.receiptId,
        });
      },
    );
  };

  /* Proposals and selection --------------------------------------------------------------------- */
  // Looking at a proposed receipt leaves this screen: what was being decided over the import is found
  // again on the way back, for as long as this session of the app lasts. It is never kept on the device.
  const remembered = useMemo(
    () => reviewOf(engine, snapshot.scope, importId),
    // Read once per import: what is decided from here on is remembered, not read back.
    [engine, snapshot.scope, importId],
  );
  const [proposals, setProposals] = useState<ResponseBankMatchProposalsJson | null>(
    remembered?.proposals ?? null,
  );
  const [selections, setSelections] = useState<readonly Selection[]>(remembered?.selections ?? []);
  const [stale, setStale] = useState(remembered?.stale ?? false);
  const [postedOn, setPostedOn] = useState(remembered?.postedOn ?? today);
  const [confirming, setConfirming] = useState(false);
  const [matched, setMatched] = useState<ResponseBankMatchConfirmationJson | null>(null);
  // Proposals, selection and receipt belong to one import: another address starts without them, and
  // proposals asked for an earlier one are not shown under it.
  const shownAt = useRef({ importId, bankAccountId });
  useEffect(() => {
    shownAt.current = { importId, bankAccountId };
  }, [importId, bankAccountId]);
  const [reviewing, setReviewing] = useState(importId);
  if (reviewing !== importId) {
    setReviewing(importId);
    setProposals(remembered?.proposals ?? null);
    setSelections(remembered?.selections ?? []);
    setStale(remembered?.stale ?? false);
    setMatched(null);
    setConfirming(false);
    setPostedOn(remembered?.postedOn ?? today);
  }
  useEffect(() => {
    if (reviewing === importId)
      rememberReview(
        engine,
        snapshot.scope,
        importId,
        proposals ? { proposals, selections, stale, postedOn } : null,
      );
  }, [engine, snapshot.scope, reviewing, importId, proposals, selections, stale, postedOn]);
  const proposer = useDayCommand();
  const { refetch: refetchStatement } = statement;
  const requestProposals = () => {
    if (!importId) return;
    void proposer.run(
      // A fresh request each time it is asked for: proposals are never reused after a refusal.
      JSON.stringify(['propose', importId, secureUuid()]),
      (key, bound) =>
        postBankStatementPropose({ importId }, { 'Idempotency-Key': key }, { client: bound }),
      async (response) => {
        if (shownAt.current.importId !== importId) return;
        setProposals(response.data);
        setSelections([]);
        setStale(false);
        setMatched(null);
        // A refused or finished confirmation ends here; an unknown one stays unknown until verified.
        if (confirm.state.phase === 'refused' || confirm.state.phase === 'confirmed')
          confirm.reset();
        await refetchStatement();
      },
    );
  };
  const confirm = useFinancialIntent(`banking/match/${importId ?? 'none'}`, async (data) => {
    // Also when the answer arrives after the screen was left: these pairs are decided.
    rememberReview(engine, snapshot.scope, importId, null);
    setMatched(data as ResponseBankMatchConfirmationJson);
    setSelections([]);
    setProposals(null);
    setConfirming(false);
    await queries.invalidateQueries({ queryKey: reportsKey(snapshot.scope, 'bank-receipt') });
    await refetchStatement();
  });
  // One invalid pair refuses every pair: keep what was selected, readable and marked stale. Any other
  // refusal (a posting date in a locked month, the rate limit) says nothing about the pairs: the same
  // selection can be sent again.
  const refused = confirm.state.phase === 'refused' ? confirm.state.failure : null;
  if (refused?.kind === 'conflict' && selections.length > 0 && !stale) setStale(true);

  const shown = statement.data ?? (imported && imported.id === importId ? imported : null);
  const reviews = shown ? reviewLines(shown, proposals) : [];
  const receiptIds = [...new Set((proposals?.proposals ?? []).map((p) => p.receiptId))];
  const receipts = useQueries({
    queries: receiptIds.map((id) => ({
      queryKey: reportsKey(snapshot.scope, 'bank-receipt', id),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        (await getBankReceiptReceiptId(id, { client, signal })).data,
      enabled: reads,
      retry: false,
      staleTime: 0,
    })),
  });
  const receiptOf = (id: string) => receipts[receiptIds.indexOf(id)]?.data ?? null;
  const receiptsFailed = receipts.some((r) => r.isError);
  // What the confirmation shows: the statement's lines and the proposed receipts.
  const unreadable = statement.isError || receiptsFailed;
  const validPosted = !!parseCalendarDate(postedOn);
  const busy = intentBusy(confirm);
  // What was chosen changed since the proposals (a fee evidence, another manager's confirmation): the
  // pairs stay readable and nothing is sent over them. The server would refuse them all.
  const overtaken =
    !stale &&
    ['idle', 'refused', 'retained'].includes(confirm.state.phase) &&
    selections.some(({ proposal }) => {
      const line = shown?.lines.find((l) => l.id === proposal.lineId);
      const receipt = receiptOf(proposal.receiptId);
      return (
        !!line?.matched ||
        (!!receipt && (receipt.status !== 'Pending' || receipt.version !== proposal.receiptVersion))
      );
    });
  return (
    <>
      <Notice
        kind="info"
        blocking={false}
        testID="statement-evidence-note"
        title="Importar o extrato não cria movimentações."
        body="O extrato é guardado como evidência. A conciliação confirma um recebimento que já existe; não cria outro pagamento nem outro crédito no banco."
      />
      {shown ? (
        <PageScope
          testID="statement-scope"
          text={`${banks.options.find((o) => o.value === shown.bankAccountId)?.label ?? 'Conta bancária'} · ${plural(shown.lines.length, 'lançamento', 'lançamentos')}`}
        />
      ) : null}
      <DiscoveryLimit testID="statement-discovery-limit" />
      {elsewhere ? (
        <Notice
          kind="success"
          testID="statement-imported-elsewhere"
          title="Extrato importado no servidor."
          body="A resposta chegou depois que outro extrato foi aberto. O que está na tela não mudou."
          actions={
            <Button
              label="Abrir o extrato importado"
              testID="statement-imported-elsewhere-open"
              onPress={() => {
                setElsewhere(null);
                setImported(elsewhere);
                apply({
                  importId: elsewhere.id,
                  accountId: elsewhere.bankAccountId,
                  receiptId: params.receiptId,
                });
              }}
            />
          }
          onDismiss={() => setElsewhere(null)}
        />
      ) : null}
      {contextReceipt ? (
        <RuledSection title="Recebimento em contexto" testID="statement-context">
          {context.isPending ? <Skeleton label="Lendo o recebimento…" /> : null}
          {context.isError ? (
            <Notice
              kind="danger"
              title="Não foi possível ler o recebimento em contexto."
              messages={errorMessages(context.error)}
              actions={<Button label="Tentar novamente" onPress={() => void context.refetch()} />}
            />
          ) : null}
          {context.data ? (
            <ReceiptFacts
              receipt={context.data}
              open={(path) => open(path)}
              testID="statement-context-receipt"
            />
          ) : null}
        </RuledSection>
      ) : null}
      <RuledSection title="Conta bancária e identidade do extrato" testID="statement-account">
        <FormField label="Conta bancária" required>
          <Select
            testID="statement-bank"
            options={banks.options}
            value={bankAccountId}
            onValueChange={(value) =>
              apply({ accountId: value, importId: null, receiptId: params.receiptId })
            }
            state={banks.state}
            onRetry={banks.retry}
            missingLabel="Conta fora das opções atuais"
            readOnly={!!shown}
          />
        </FormField>
        {bankAccountId && bindings.isPending ? (
          <Skeleton label="Lendo a identidade do extrato…" />
        ) : null}
        {bindings.isError ? (
          <Notice
            kind="danger"
            testID="statement-binding-error"
            title="Não foi possível ler a identidade do extrato desta conta."
            messages={errorMessages(bindings.error)}
            actions={<Button label="Tentar novamente" onPress={() => void bindings.refetch()} />}
          />
        ) : null}
        {binding ? (
          <View testID="statement-binding" style={{ gap: spacing.stack.xs }}>
            <AppText variant="body-strong">Identidade do extrato OFX</AppText>
            <AppText
              selectable
            >{`Banco (BANKID): ${binding.bankIdentity} · Conta (ACCTID): ${binding.accountIdentity} · moeda ${binding.currency}`}</AppText>
            <AppText variant="helper" selectable>
              {`Vínculo ${binding.id} · versão ${binding.version} · criado em ${instantText(binding.createdAt) ?? '—'}`}
            </AppText>
            <AppText variant="helper">
              O vínculo não muda depois de criado: outra origem bancária precisa de outra conta no
              sistema.
            </AppText>
          </View>
        ) : null}
        {binding && identityDraft.offered && !bind.locked ? (
          <KeptLeft
            testID="statement-identity-left"
            text={identityText(identityDraft.offered)}
            reason="Esta conta já tem a identidade do extrato, e ela não muda."
            sent={identityDraft.sent}
            onDiscard={identityDraft.forget}
          />
        ) : null}
        {bankAccountId && bindings.isSuccess && !binding ? (
          <View testID="statement-binding-form" style={{ gap: spacing.stack.sm }}>
            <AppText>
              Esta conta ainda não tem a identidade do extrato OFX. Informe o código do banco e a
              conta exatamente como aparecem no arquivo.
            </AppText>
            <KeptNotice
              draft={identityDraft}
              locked={bind.locked}
              testID="statement-identity-kept"
              onRestore={(kept) => {
                setIdentity({ of: bankAccountId, ...kept });
                identityDraft.keep(kept);
              }}
            />
            {identityDraft.undecided ? null : (
              <>
                <FormField label="Código do banco (BANKID)" required>
                  <TextField
                    testID="statement-bankid"
                    value={bankIdentity}
                    disabled={bind.locked}
                    maxLength={100}
                    onChangeText={(text) => editIdentity({ bankIdentity: text })}
                  />
                </FormField>
                <FormField label="Conta no extrato (ACCTID)" required>
                  <TextField
                    testID="statement-acctid"
                    value={accountIdentity}
                    disabled={bind.locked}
                    maxLength={100}
                    onChangeText={(text) => editIdentity({ accountIdentity: text })}
                  />
                </FormField>
                <Button
                  label="Criar identidade do extrato"
                  testID="statement-binding-submit"
                  loading={bind.pending}
                  loadingLabel="Criando…"
                  disabled={!bankIdentity.trim() || !accountIdentity.trim() || bind.blocked}
                  onPress={submitBinding}
                />
              </>
            )}
            <CommandState
              command={bind}
              receipt="Identidade do extrato criada no servidor."
              testID="statement-binding-command"
              reread={() => void bind.reconcile(async () => !(await bindings.refetch()).isError)}
            />
          </View>
        ) : null}
      </RuledSection>
      {binding && !shown ? (
        <RuledSection title="Arquivo do extrato" testID="statement-file">
          <AppText variant="helper">{OFX_FORMATS}</AppText>
          <Button
            label={picked ? 'Escolher outro arquivo' : 'Escolher arquivo OFX'}
            variant="secondary"
            testID="statement-pick"
            loading={picking}
            loadingLabel="Abrindo…"
            onPress={() => void pick()}
          />
          {pickError ? (
            <Notice kind="danger" testID="statement-pick-error" title={pickError} />
          ) : null}
          {picked ? (
            <AppText testID="statement-picked" selectable>
              {`${picked.name} · ${picked.size === null ? 'tamanho desconhecido' : `${count(picked.size)} bytes`}`}
            </AppText>
          ) : null}
          <Button
            label="Importar extrato"
            testID="statement-import"
            loading={importer.pending}
            loadingLabel="Importando…"
            disabled={!picked || importer.blocked || bindings.isError}
            disabledReason={
              bindings.isError ? UNREADABLE : !picked ? 'Escolha o arquivo do extrato.' : undefined
            }
            onPress={submitImport}
          />
          <CommandState
            command={importer}
            receipt="Extrato importado no servidor."
            testID="statement-import-command"
          />
        </RuledSection>
      ) : null}
      {importParam === 'invalid' ? (
        <Notice kind="danger" title="O extrato indicado não é válido." />
      ) : null}
      {importId && statement.isPending && !shown ? (
        <Skeleton label="Lendo o extrato importado…" />
      ) : null}
      {statement.isError ? (
        <Notice
          kind="danger"
          testID="statement-read-error"
          title="Não foi possível ler este extrato."
          messages={errorMessages(statement.error)}
          actions={<Button label="Tentar novamente" onPress={() => void statement.refetch()} />}
        />
      ) : null}
      {shown ? (
        <>
          <AppText variant="section-title" testID="statement-title">
            {`Extrato importado · ${plural(shown.lines.length, 'lançamento', 'lançamentos')}`}
          </AppText>
          <AppText variant="helper" selectable testID="statement-identity">
            {`Extrato ${shown.id}${shown.accountBindingId ? ` · vínculo ${shown.accountBindingId}` : ''}`}
          </AppText>
          {imported?.duplicateImport && imported.id === shown.id ? (
            <Notice
              kind="info"
              testID="statement-duplicate"
              title="Extrato já importado"
              body="Este arquivo já estava no servidor. Você está vendo o mesmo extrato; nenhum crédito foi duplicado."
            />
          ) : null}
          {matched ? (
            <Notice
              kind="success"
              testID="statement-matched"
              title={`${plural(matched.matchIds.length, 'conciliação confirmada', 'conciliações confirmadas')} no servidor.`}
              body="Os recebimentos escolhidos agora estão confirmados no extrato. Nenhum pagamento ou crédito novo foi criado."
            />
          ) : null}
          <Button
            label={proposals ? 'Pedir novas propostas' : 'Pedir propostas ao servidor'}
            testID="statement-propose"
            variant={stale || overtaken || !proposals ? 'primary' : 'secondary'}
            loading={proposer.pending}
            loadingLabel="Pedindo propostas…"
            disabled={proposer.blocked || busy}
            onPress={requestProposals}
          />
          <CommandState
            command={proposer}
            receipt="Propostas recebidas do servidor."
            testID="statement-propose-command"
          />
          {stale ? (
            <Notice
              kind="warning"
              testID="statement-stale"
              title="Seleção desatualizada — nada foi confirmado."
              body="O servidor recusou a seleção inteira porque algo mudou desde as propostas. A seleção abaixo fica visível só como registro; peça novas propostas para continuar."
              messages={refused?.messages ?? []}
            />
          ) : null}
          {overtaken ? (
            <Notice
              kind="warning"
              testID="statement-overtaken"
              title="Um par escolhido mudou desde as propostas."
              body="A seleção abaixo fica visível só como registro: confira o extrato e peça novas propostas para continuar."
            />
          ) : null}
          {receiptsFailed ? (
            <Notice
              kind="warning"
              testID="statement-receipts-failed"
              title="Não foi possível ler todos os recebimentos propostos."
              body="Sem o detalhe do recebimento a escolha não é oferecida para essa proposta."
              actions={
                <Button
                  label="Tentar novamente"
                  variant="secondary"
                  onPress={() => receipts.forEach((r) => void r.refetch())}
                />
              }
            />
          ) : null}
          <ReportRows focusId={params.focus} loaded>
            {reviews.map((review) => {
              const state = lineState(review, proposals !== null);
              const chosen = selections.find((s) => s.proposal.lineId === review.line.id) ?? null;
              return (
                <ReturnTarget key={review.line.id} id={review.line.id}>
                  <GroupedRow
                    testID={`statement-line-${review.line.id}`}
                    title={`${dayText(review.line.postedOn)} · ${signedMoney(review.line.amount)}`}
                  >
                    <View
                      style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}
                    >
                      <Badge
                        kind="feedback"
                        tone={
                          state === 'matched'
                            ? 'success'
                            : state === 'ambiguous'
                              ? 'warning'
                              : 'neutral'
                        }
                        label={lineStateLabel[state]}
                        context="Situação do lançamento"
                      />
                    </View>
                    <AppText variant="helper" selectable>
                      {`${review.line.bankIdentity ? `FITID ${review.line.bankIdentity}` : 'Sem FITID'}${review.line.name ? ` · ${review.line.name}` : ''}${review.line.memo ? ` · ${review.line.memo}` : ''}`}
                    </AppText>
                    {state === 'ambiguous' ? (
                      <AppText variant="helper" testID={`statement-ambiguous-${review.line.id}`}>
                        Sem identidade bancária o lançamento não pode ser conciliado. Peça ao banco
                        um extrato com identificação e importe de novo.
                      </AppText>
                    ) : null}
                    {state === 'candidates' ? (
                      <RadioGroup
                        accessibilityLabel={`Recebimento para o lançamento de ${dayText(review.line.postedOn)}, ${signedMoney(review.line.amount)}`}
                        value={chosen?.proposal.id ?? NONE}
                        disabled={stale || overtaken || busy}
                        testID={`statement-choice-${review.line.id}`}
                        onValueChange={(value) => {
                          const proposal = review.alternatives.find((p) => p.id === value);
                          setSelections((current) =>
                            proposal
                              ? choose(current, proposal)
                              : unchoose(current, review.line.id),
                          );
                        }}
                      >
                        <Radio
                          value={NONE}
                          label="Nenhum — deixar sem conciliação"
                          testID={`statement-none-${review.line.id}`}
                        />
                        {review.alternatives.map((proposal) => {
                          const receipt = receiptOf(proposal.receiptId);
                          const taken = selections.some(
                            (s) =>
                              s.proposal.receiptId === proposal.receiptId &&
                              s.proposal.lineId !== proposal.lineId,
                          );
                          return (
                            <Radio
                              key={proposal.id}
                              value={proposal.id}
                              disabled={!receipt || taken}
                              testID={`statement-proposal-${proposal.id}`}
                              label={
                                receipt
                                  ? `${bankReceiptSourceKindLabels[receipt.sourceKind]} · esperado ${money(receipt.expectedAmount)} · evento ${dayText(receipt.occurredOn)} · versão ${proposal.receiptVersion}${taken ? ' · já escolhido em outro lançamento' : ''}`
                                  : 'Recebimento proposto (detalhe indisponível)'
                              }
                            />
                          );
                        })}
                      </RadioGroup>
                    ) : null}
                    {review.alternatives.map((proposal) => (
                      <Button
                        key={proposal.id}
                        label="Abrir recebimento proposto"
                        role="link"
                        variant="link"
                        accessibilityLabel={`Abrir recebimento proposto ${proposal.receiptId}`}
                        testID={`statement-open-receipt-${proposal.id}`}
                        onPress={() => open(receiptPath(proposal.receiptId), review.line.id)}
                      />
                    ))}
                  </GroupedRow>
                </ReturnTarget>
              );
            })}
          </ReportRows>
          {selections.length ? (
            <RuledSection title="Seleção para confirmar" testID="statement-review">
              {selections.map(({ proposal }) => {
                const line = shown.lines.find((l) => l.id === proposal.lineId);
                const receipt = receiptOf(proposal.receiptId);
                return (
                  <AppText
                    key={proposal.id}
                    selectable
                    testID={`statement-selected-${proposal.id}`}
                  >
                    {`Lançamento de ${line ? dayText(line.postedOn) : '—'} (${signedMoney(proposal.amount)}, versão ${proposal.lineVersion}) ↔ recebimento ${receipt ? bankReceiptSourceKindLabels[receipt.sourceKind] : ''} ${proposal.receiptId} (versão ${proposal.receiptVersion})`}
                  </AppText>
                );
              })}
              <FormField label="Lançar em" required helper="Data de lançamento em período aberto.">
                <DateField
                  testID="statement-posted-on"
                  value={parseCalendarDate(postedOn)}
                  today={parseCalendarDate(today) ?? undefined}
                  max={parseCalendarDate(today) ?? undefined}
                  disabled={stale || overtaken || busy}
                  onValueChange={(d) => setPostedOn(d ? String(d) : '')}
                />
              </FormField>
              <Button
                label="Confirmar conciliação"
                testID="statement-confirm"
                loading={busy}
                loadingLabel="Confirmando…"
                disabled={stale || overtaken || !validPosted || confirm.blocked || unreadable}
                disabledReason={
                  stale || overtaken
                    ? 'Peça novas propostas: esta seleção não vale mais.'
                    : unreadable
                      ? UNREADABLE
                      : !validPosted
                        ? 'Informe a data de lançamento.'
                        : undefined
                }
                onPress={() => setConfirming(true)}
              />
            </RuledSection>
          ) : null}
          <IntentNotices intent={confirm} testID="statement-confirm-intent" />
          <Button
            label="Importar outro extrato"
            variant="link"
            testID="statement-new"
            disabled={busy}
            onPress={() => {
              setImported(null);
              apply({ importId: null, accountId: bankAccountId, receiptId: params.receiptId });
            }}
          />
        </>
      ) : null}
      <RuledSection title="Abrir uma importação de extrato" testID="statement-open-import">
        <OpenImportById
          onOpen={(id) => apply({ importId: id, accountId: null, receiptId: params.receiptId })}
        />
      </RuledSection>
      <RuledSection title="Abrir um recebimento" testID="statement-open-by-id">
        <OpenReceiptById onOpen={(receiptId) => open(receiptPath(receiptId))} />
      </RuledSection>
      <ConfirmDialog
        visible={confirming}
        testID="statement-confirm-dialog"
        title="Confirmar a conciliação mostrada?"
        consequence="Cada recebimento escolhido passa a constar como confirmado no extrato. Se qualquer par tiver mudado no servidor, nenhum é confirmado."
        confirmLabel="Confirmar conciliação"
        busyLabel="Confirmando…"
        busy={busy}
        confirmDisabled={unreadable || stale || overtaken}
        confirmDisabledReason={
          unreadable
            ? UNREADABLE
            : overtaken
              ? 'Um par escolhido mudou. Volte e peça novas propostas.'
              : undefined
        }
        onConfirm={() => {
          if (unreadable || stale || overtaken) return;
          void confirm.submit({
            operation: 'bank-match-confirm',
            payload: confirmRequest(selections, postedOn),
          });
          setConfirming(false);
        }}
        onDismiss={() => setConfirming(false)}
      >
        <AppText variant="helper" testID="statement-confirm-summary">
          {`${plural(selections.length, 'par selecionado', 'pares selecionados')} · lançamento em ${dayText(postedOn)}.`}
        </AppText>
      </ConfirmDialog>
    </>
  );
}
