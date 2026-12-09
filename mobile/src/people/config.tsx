import { useState } from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getOperatorOperatorId,
  postPeopleCommissionRule,
  postPeopleCommissionRuleIdRevision,
  postPeopleCommissionSource,
  postPeopleCommissionSourceIdRevision,
  postPeoplePayCategory,
  postPeoplePayCategoryIdRevision,
  toIfMatch,
  type PayItemKind,
  type ResponseCommissionRuleJson,
  type ResponseCommissionSourceJson,
  type ResponsePayCategoryJson,
} from '@loto/api';
import { formatPercent, parseCalendarDate, payItemKindLabels } from '@loto/core';
import { CommandState, useDayCommand, type Reconciled } from '@/day/common';
import { useLatestState } from '@/data/use-form-draft';
import {
  KeptLeft,
  KeptNotice,
  errorMessages,
  money,
  reportsKey,
  signedMoney,
  useOpenFromReport,
  useOperatorOptions,
  useReportReads,
} from '@/reports/common';
import { dateOf, dayText, employeeStatementPath, payConfigPath } from '@/reports/contracts';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import {
  AppText,
  Badge,
  Button,
  Card,
  Checkbox,
  DateField,
  Disclosure,
  FormField,
  MoneyInput,
  Notice,
  Radio,
  RadioGroup,
  Skeleton,
  Switch,
  TextField,
} from '@/ui';
import {
  AuditLines,
  CommandPanel,
  EvidenceFields,
  LEFT,
  RECOVERED_RECEIPT,
  peopleDurable,
  rereadAll,
  usePeopleDraft,
  usePeopleLists,
} from './common';
import {
  SOURCE_ROLES,
  categoryMissing,
  categoryRequest,
  chainOf,
  configText,
  headOf,
  heads,
  isKeptConfig,
  ruleMissing,
  ruleRequest,
  sourceMissing,
  sourceRequest,
  sourceRoleLabels,
  type CategoryInput,
  type KeptConfig,
  type RuleInput,
  type SourceInput,
} from './contracts';

type Editor =
  | { readonly kind: 'category'; readonly prior: ResponsePayCategoryJson | null }
  | { readonly kind: 'rule'; readonly prior: ResponseCommissionRuleJson | null }
  | { readonly kind: 'source'; readonly prior: ResponseCommissionSourceJson | null };

const basesOf = (rule: ResponseCommissionRuleJson) =>
  [
    rule.includeBolaoFee ? 'Tarifa Bolão' : null,
    rule.includeSpecialFee ? 'Tarifa Especial' : null,
    rule.includeExplicitSources ? 'bases explícitas' : null,
  ]
    .filter(Boolean)
    .join(', ');
/** What the current version of an open editor's record says. */
const versionText = (editor: Editor): string | null =>
  !editor.prior
    ? null
    : editor.kind === 'category'
      ? `${editor.prior.name}${editor.prior.enabled ? '' : ' · desativada'}`
      : editor.kind === 'rule'
        ? `${dayText(editor.prior.effectiveFrom)} a ${dayText(editor.prior.effectiveTo)} · ${formatPercent(editor.prior.ratePercent)} · ${basesOf(editor.prior)}${editor.prior.enabled ? '' : ' · desativada'}`
        : `${signedMoney(editor.prior.signedAmount)} · origem ${dayText(editor.prior.sourceDate)}`;

/**
 * Comissão e categorias: the typed, evidenced configuration the statement reads — pay categories
 * (branch-wide), this employee's commission rules (explicit dated windows and bases) and explicit
 * commission sources (Sobra de Bolão / Prêmio informado, including a proven zero). History is
 * append-only; a locked-start rule can only surrender its open future tail.
 */
export function PayConfigScreen() {
  const { snapshot } = useSession();
  const client = useScopedApiClient();
  const reads = useReportReads();
  const queries = useQueryClient();
  const openSource = useOpenFromReport();
  const lists = usePeopleLists();
  const params = useLocalSearchParams<{ id?: string }>();
  const operatorId = params.id!;
  const today = snapshot.clock!.branchLocalDate;
  const todayDate = dateOf(today)!;
  const person = useQuery({
    queryKey: reportsKey(snapshot.scope, 'operator', operatorId),
    queryFn: async ({ signal }) =>
      (await getOperatorOperatorId(operatorId, { client, signal })).data,
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
  const [editor, setEditorState] = useState<Editor | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  /** A kept text whose record takes no revision any more. */
  const [left, setLeft] = useState<KeptConfig | null>(null);
  const evidence = { postedOn: today, reason: '', evidence: '' };
  const draft = usePeopleDraft('people/config', isKeptConfig);
  const people = useOperatorOptions();
  const [category, setCategory] = useLatestState<CategoryInput>(() => ({
    name: '',
    kind: null,
    enabled: true,
    ...evidence,
  }));
  const [rule, setRule] = useLatestState<RuleInput>(() => ({
    effectiveFrom: '',
    effectiveTo: '',
    ratePercent: '',
    includeBolaoFee: true,
    includeSpecialFee: false,
    includeExplicitSources: false,
    enabled: true,
    ...evidence,
  }));
  const [source, setSource] = useLatestState<SourceInput>(() => ({
    sourceDate: today,
    amount: '',
    negative: false,
    externalIdentity: '',
    sourceRole: null,
    ...evidence,
  }));
  // A change typed in the open editor, kept on the device as it is made.
  const recordId = editor?.prior?.id ?? null;
  const keep = (text: KeptConfig) => draft.keep(text);
  const editCategory = (patch: Partial<CategoryInput>) =>
    keep({
      form: 'category',
      operatorId: null,
      recordId,
      input: setCategory((now) => ({ ...now, ...patch })),
    });
  const editRule = (patch: Partial<RuleInput>) =>
    keep({ form: 'rule', operatorId, recordId, input: setRule((now) => ({ ...now, ...patch })) });
  const editSource = (patch: Partial<SourceInput>) =>
    keep({
      form: 'source',
      operatorId,
      recordId,
      input: setSource((now) => ({ ...now, ...patch })),
    });
  const finish = (text: string) => async () => {
    setEditorState(null);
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
  // One unresolved write, and one kept text, for every employee's screen: the categories belong to the
  // whole branch, so one left unknown on a person's screen is found before another can be registered on
  // any other, and what is confirmed from there is not offered again anywhere.
  const command = useDayCommand(peopleDurable('people/config', recovered));
  const open = (next: Editor) => {
    command.settle();
    setReceipt(null);
    setLeft(null);
    setEditorState(next);
  };
  // One text at a time: what is kept on the device is taken back or given up before another starts.
  const startable = !editor && !draft.undecided && !left;
  /** The employee a kept rule or base was typed for, when it is another one. */
  const elsewhere =
    draft.offered?.operatorId && draft.offered.operatorId !== operatorId
      ? draft.offered.operatorId
      : null;
  const cancel = () => {
    setEditorState(null);
    draft.drop();
  };
  /** What the history already has is not offered again from the device. */
  const discarded = (found: Reconciled) => {
    if (found === 'confirmed') draft.forget();
  };
  const reread = rereadAll(lists.categories, lists.rules, lists.sources);
  const allCategories = lists.categories.data ?? [];
  const allRules = (lists.rules.data ?? []).filter((r) => r.operatorId === operatorId);
  const allSources = (lists.sources.data ?? []).filter((r) => r.operatorId === operatorId);
  const submit = () => {
    if (!editor) return;
    if (editor.kind === 'category') {
      const body = categoryRequest(category, editor.prior);
      const prior = editor.prior;
      void command.run(
        JSON.stringify(['category', prior?.id, prior?.version, body]),
        (key, bound) =>
          prior
            ? postPeoplePayCategoryIdRevision(
                prior.id,
                body,
                { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
                { client: bound },
              )
            : postPeoplePayCategory(body, { 'Idempotency-Key': key }, { client: bound }),
        finish(prior ? 'Categoria revisada no servidor.' : 'Categoria criada no servidor.'),
        draft.sending({ form: 'category', operatorId: null, recordId, input: category }),
      );
    } else if (editor.kind === 'rule') {
      const body = ruleRequest(operatorId, rule, editor.prior);
      const prior = editor.prior;
      void command.run(
        JSON.stringify(['rule', prior?.id, prior?.version, body]),
        (key, bound) =>
          prior
            ? postPeopleCommissionRuleIdRevision(
                prior.id,
                body,
                { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
                { client: bound },
              )
            : postPeopleCommissionRule(body, { 'Idempotency-Key': key }, { client: bound }),
        finish(prior ? 'Regra revisada no servidor.' : 'Regra registrada no servidor.'),
        draft.sending({ form: 'rule', operatorId, recordId, input: rule }),
      );
    } else {
      const body = sourceRequest(operatorId, source, editor.prior);
      const prior = editor.prior;
      void command.run(
        JSON.stringify(['source', prior?.id, prior?.version, body]),
        (key, bound) =>
          prior
            ? postPeopleCommissionSourceIdRevision(
                prior.id,
                body,
                { 'Idempotency-Key': key, 'If-Match': toIfMatch(prior.version) },
                { client: bound },
              )
            : postPeopleCommissionSource(body, { 'Idempotency-Key': key }, { client: bound }),
        finish(prior ? 'Base revisada no servidor.' : 'Base registrada no servidor.'),
        draft.sending({ form: 'source', operatorId, recordId, input: source }),
      );
    }
  };
  const startCategory = (prior: ResponsePayCategoryJson | null) => {
    setCategory({
      name: prior?.name ?? '',
      kind: prior?.kind ?? null,
      enabled: prior ? !prior.enabled : true,
      ...evidence,
    });
    open({ kind: 'category', prior });
  };
  const startRule = (prior: ResponseCommissionRuleJson | null) => {
    setRule({
      effectiveFrom: prior ? prior.effectiveFrom.slice(0, 10) : '',
      effectiveTo: prior ? prior.effectiveTo.slice(0, 10) : '',
      ratePercent: prior ? String(prior.ratePercent).replace('.', ',') : '',
      includeBolaoFee: prior?.includeBolaoFee ?? true,
      includeSpecialFee: prior?.includeSpecialFee ?? false,
      includeExplicitSources: prior?.includeExplicitSources ?? false,
      enabled: prior?.enabled ?? true,
      ...evidence,
    });
    open({ kind: 'rule', prior });
  };
  const startSource = (prior: ResponseCommissionSourceJson | null) => {
    setSource({
      sourceDate: prior ? prior.sourceDate.slice(0, 10) : today,
      amount: '',
      negative: false,
      externalIdentity: prior?.externalIdentity ?? '',
      sourceRole: (prior?.sourceRole as SourceInput['sourceRole']) ?? null,
      ...evidence,
    });
    open({ kind: 'source', prior });
  };
  const rows = {
    category: allCategories,
    rule: allRules,
    source: allSources,
  } as const;
  /** The editor of a record's current version (a new one without a record). */
  const over = (form: KeptConfig['form'], id: string | null): Editor | null => {
    if (form === 'category') {
      const prior = id ? headOf(rows.category, id) : null;
      return id && !prior ? null : { kind: 'category', prior };
    }
    if (form === 'rule') {
      const prior = id ? headOf(rows.rule, id) : null;
      return id && !prior ? null : { kind: 'rule', prior };
    }
    const prior = id ? headOf(rows.source, id) : null;
    return id && !prior ? null : { kind: 'source', prior };
  };
  /** Takes a kept text back into its own editor, over the current version of its record. */
  const restore = (kept: KeptConfig) => {
    const next = over(kept.form, kept.recordId);
    if (!next) {
      setLeft(kept);
      return;
    }
    if (kept.form === 'category') setCategory(kept.input);
    else if (kept.form === 'rule') setRule(kept.input);
    else setSource(kept.input);
    open(next);
    keep({ ...kept, recordId: next.prior?.id ?? null });
  };
  const listOf = { category: lists.categories, rule: lists.rules, source: lists.sources };
  // The record the open form starts from was revised meanwhile (an unknown outcome of one's own is
  // not that).
  const revised =
    !!editor?.prior &&
    !command.locked &&
    listOf[editor.kind].isSuccess &&
    rows[editor.kind].some((row) => row.previousId === editor.prior!.id);
  const currentEditor = revised ? over(editor.kind, editor.prior!.id) : null;
  const moved = revised
    ? {
        now: currentEditor ? versionText(currentEditor) : null,
        adopt: currentEditor ? () => setEditorState(currentEditor) : null,
      }
    : null;
  const missing = !editor
    ? []
    : editor.kind === 'category'
      ? categoryMissing(category)
      : editor.kind === 'rule'
        ? ruleMissing(rule)
        : sourceMissing(source);
  const loading = lists.categories.isPending || lists.rules.isPending || lists.sources.isPending;
  const failed = [lists.categories, lists.rules, lists.sources].find((q) => q.isError);
  return (
    <>
      <AppText variant="section-title" testID="config-person">
        {person.data?.name ?? 'Funcionário'}
      </AppText>
      {person.isError ? (
        <Notice
          kind="danger"
          title="Não foi possível ler o funcionário."
          messages={errorMessages(person.error)}
          actions={<Button label="Tentar novamente" onPress={() => void person.refetch()} />}
        />
      ) : null}
      <Button
        label="Voltar ao demonstrativo"
        role="link"
        variant="link"
        testID="config-open-statement"
        onPress={() => openSource(employeeStatementPath(operatorId), 'config')}
      />
      {command.left && !editor ? (
        <CommandState
          command={command}
          receipt="Configuração registrada no servidor."
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          testID="config-pending"
        />
      ) : null}
      {!editor && !command.uncertain && command.recovery === 'ready' && !loading && !failed ? (
        elsewhere ? (
          <Notice
            kind="warning"
            testID="config-kept-elsewhere"
            title="Há texto guardado neste dispositivo."
            body={`De uma regra ou base da comissão de ${people.nameOf(elsewhere) ?? 'outro funcionário'}. Ainda não foi salvo no servidor.`}
            actions={
              <>
                <Button
                  label={`Abrir a comissão de ${people.nameOf(elsewhere) ?? 'outro funcionário'}`}
                  testID="config-kept-open"
                  onPress={() => openSource(payConfigPath(elsewhere), 'config')}
                />
                <Button
                  label="Descartar texto guardado"
                  variant="secondary"
                  testID="config-kept-discard"
                  onPress={draft.forget}
                />
              </>
            }
          />
        ) : (
          <KeptNotice
            draft={draft}
            locked={command.locked}
            testID="config-kept"
            details="De uma categoria, regra ou base de comissão."
            onRestore={restore}
          />
        )
      ) : null}
      {left ? (
        <KeptLeft
          testID="config-left"
          text={configText(left)}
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
          testID="config-receipt"
          title={receipt}
          onDismiss={() => setReceipt(null)}
        />
      ) : null}
      {loading ? <Skeleton label="Carregando a configuração…" /> : null}
      {failed ? (
        <Notice
          kind="danger"
          testID="config-error"
          title="Não foi possível ler a configuração."
          messages={errorMessages(failed.error)}
          actions={<Button label="Tentar novamente" onPress={() => void failed.refetch()} />}
        />
      ) : null}
      <Card title="Categorias de itens (filial)" testID="config-categories">
        {heads(allCategories).map((cat) => (
          <View key={cat.id} testID={`config-category-${cat.id}`} style={{ gap: spacing.stack.xs }}>
            <AppText variant="body-strong">{`${cat.name} · ${payItemKindLabels[cat.kind]}`}</AppText>
            {!cat.enabled ? <Badge kind="feedback" tone="neutral" label="Desativada" /> : null}
            <AuditLines record={cat} />
            {chainOf(allCategories, cat.id).length > 1 ? (
              <AppText variant="helper">{`Revisões: ${chainOf(allCategories, cat.id).length}`}</AppText>
            ) : null}
            {startable ? (
              <Button
                label={cat.enabled ? 'Desativar categoria' : 'Reativar categoria'}
                variant="secondary"
                testID={`config-category-toggle-${cat.id}`}
                onPress={() => startCategory(cat)}
              />
            ) : null}
          </View>
        ))}
        {startable ? (
          <Button
            label="Nova categoria"
            testID="config-category-new"
            onPress={() => startCategory(null)}
          />
        ) : null}
      </Card>
      {editor?.kind === 'category' ? (
        <CommandPanel
          title={editor.prior ? 'Revisar categoria' : 'Nova categoria'}
          testID="config-category-form"
          missing={missing}
          command={command}
          submitLabel="Registrar"
          receipt="Categoria registrada no servidor."
          onSubmit={submit}
          onCancel={cancel}
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          unreadable={lists.categories.isError}
          moved={moved}
          problem={draft.problem}
        >
          <FormField label="Nome" required>
            <TextField
              testID="config-category-name"
              value={category.name}
              disabled={command.locked}
              maxLength={200}
              onChangeText={(name) => editCategory({ name })}
            />
          </FormField>
          {editor.prior ? (
            <AppText variant="helper">{`Tipo: ${payItemKindLabels[editor.prior.kind]} (não muda).`}</AppText>
          ) : (
            <FormField label="Tipo" required>
              <RadioGroup
                testID="config-category-kind"
                value={category.kind}
                disabled={command.locked}
                onValueChange={(kind) => editCategory({ kind: kind as PayItemKind })}
              >
                <Radio value="Addition" label="Acréscimo" testID="config-category-kind-Addition" />
                <Radio value="Deduction" label="Desconto" testID="config-category-kind-Deduction" />
              </RadioGroup>
            </FormField>
          )}
          <Switch
            testID="config-category-enabled"
            label="Ativa"
            value={category.enabled}
            disabled={command.locked}
            onValueChange={(enabled) => editCategory({ enabled })}
          />
          <EvidenceFields
            value={category}
            onChange={editCategory}
            today={today}
            disabled={command.locked}
            testID="config-category"
          />
        </CommandPanel>
      ) : null}
      <Card title="Regras de comissão" testID="config-rules">
        {heads(allRules).length === 0 && lists.rules.isSuccess ? (
          <AppText testID="config-rules-empty">
            Nenhuma regra: a comissão fica não configurada.
          </AppText>
        ) : null}
        {heads(allRules).map((r) => (
          <View key={r.id} testID={`config-rule-${r.id}`} style={{ gap: spacing.stack.xs }}>
            <AppText variant="body-strong">
              {`${dayText(r.effectiveFrom)} a ${dayText(r.effectiveTo)} · ${formatPercent(r.ratePercent)}`}
            </AppText>
            <AppText variant="helper">
              {`Bases: ${basesOf(r)}${r.enabled ? '' : ' · desativada'}`}
            </AppText>
            <AuditLines record={r} />
            {startable ? (
              <Button
                label="Revisar regra"
                variant="secondary"
                testID={`config-rule-revise-${r.id}`}
                onPress={() => startRule(r)}
              />
            ) : null}
          </View>
        ))}
        {startable ? (
          <Button label="Nova regra" testID="config-rule-new" onPress={() => startRule(null)} />
        ) : null}
        <AppText variant="helper">
          Cada dia do período precisa de exatamente uma regra comprovada. Uma regra já iniciada em
          período bloqueado só pode encurtar o fim aberto.
        </AppText>
      </Card>
      {editor?.kind === 'rule' ? (
        <CommandPanel
          title={editor.prior ? 'Revisar regra' : 'Nova regra'}
          testID="config-rule-form"
          missing={missing}
          command={command}
          submitLabel="Registrar"
          receipt="Regra registrada no servidor."
          onSubmit={submit}
          onCancel={cancel}
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          unreadable={lists.rules.isError}
          moved={moved}
          problem={draft.problem}
        >
          <FormField label="Início da vigência" required>
            <DateField
              testID="config-rule-from"
              value={parseCalendarDate(rule.effectiveFrom)}
              disabled={command.locked}
              today={todayDate}
              onValueChange={(d) => editRule({ effectiveFrom: d ? String(d) : '' })}
            />
          </FormField>
          <FormField label="Fim da vigência" required>
            <DateField
              testID="config-rule-to"
              value={parseCalendarDate(rule.effectiveTo)}
              disabled={command.locked}
              today={todayDate}
              onValueChange={(d) => editRule({ effectiveTo: d ? String(d) : '' })}
            />
          </FormField>
          <FormField label="Taxa (%)" required helper="De 0 a 100, até 4 casas decimais.">
            <TextField
              testID="config-rule-rate"
              value={rule.ratePercent}
              disabled={command.locked}
              maxLength={9}
              onChangeText={(ratePercent) => editRule({ ratePercent })}
            />
          </FormField>
          <Checkbox
            testID="config-rule-bolao"
            label="Tarifa Bolão"
            checked={rule.includeBolaoFee}
            disabled={command.locked}
            onCheckedChange={(includeBolaoFee) => editRule({ includeBolaoFee })}
          />
          <Checkbox
            testID="config-rule-special"
            label="Tarifa Especial"
            checked={rule.includeSpecialFee}
            disabled={command.locked}
            onCheckedChange={(includeSpecialFee) => editRule({ includeSpecialFee })}
          />
          <Checkbox
            testID="config-rule-explicit"
            label="Bases explícitas (sobra/prêmio informados)"
            checked={rule.includeExplicitSources}
            disabled={command.locked}
            onCheckedChange={(includeExplicitSources) => editRule({ includeExplicitSources })}
          />
          <Switch
            testID="config-rule-enabled"
            label="Regra ativa"
            value={rule.enabled}
            disabled={command.locked}
            onValueChange={(enabled) => editRule({ enabled })}
          />
          <EvidenceFields
            value={rule}
            onChange={editRule}
            today={today}
            disabled={command.locked}
            testID="config-rule"
          />
        </CommandPanel>
      ) : null}
      <Card title="Bases explícitas de comissão" testID="config-sources">
        {heads(allSources).map((src) => (
          <View key={src.id} testID={`config-source-${src.id}`} style={{ gap: spacing.stack.xs }}>
            <AppText variant="body-strong">
              {`${sourceRoleLabels[src.sourceRole as (typeof SOURCE_ROLES)[number]] ?? src.sourceRole} · ${signedMoney(src.signedAmount)}`}
            </AppText>
            <AppText variant="helper" selectable>
              {`Origem ${dayText(src.sourceDate)} · lançada ${dayText(src.postedOn)} · identificação ${src.externalIdentity} · efeito ${src.signedContribution < 0 ? signedMoney(src.signedContribution) : money(src.signedContribution)}`}
            </AppText>
            <AuditLines record={src} />
            {startable ? (
              <Button
                label="Corrigir base"
                variant="secondary"
                testID={`config-source-revise-${src.id}`}
                onPress={() => startSource(src)}
              />
            ) : null}
          </View>
        ))}
        {startable ? (
          <Button
            label="Nova base explícita"
            testID="config-source-new"
            onPress={() => startSource(null)}
          />
        ) : null}
        <AppText variant="helper">
          Sobras e prêmios entram só com origem e valor informados (inclusive zero comprovado); nada
          é distribuído automaticamente a partir de nomes de produtos.
        </AppText>
      </Card>
      {editor?.kind === 'source' ? (
        <CommandPanel
          title={editor.prior ? 'Corrigir base' : 'Nova base explícita'}
          testID="config-source-form"
          missing={missing}
          command={command}
          submitLabel="Registrar"
          receipt="Base registrada no servidor."
          onSubmit={submit}
          onCancel={cancel}
          reread={() => void command.reconcile(reread)}
          check={reread}
          onDiscarded={discarded}
          unreadable={lists.sources.isError}
          moved={moved}
          problem={draft.problem}
        >
          {editor.prior ? (
            <AppText variant="helper">{`Identificação ${editor.prior.externalIdentity}, origem ${dayText(editor.prior.sourceDate)} (não mudam).`}</AppText>
          ) : (
            <>
              <FormField label="Papel da origem" required>
                <RadioGroup
                  testID="config-source-role"
                  value={source.sourceRole}
                  disabled={command.locked}
                  onValueChange={(role) =>
                    editSource({ sourceRole: role as SourceInput['sourceRole'] })
                  }
                >
                  {SOURCE_ROLES.map((role) => (
                    <Radio
                      key={role}
                      value={role}
                      label={sourceRoleLabels[role]}
                      testID={`config-source-role-${role}`}
                    />
                  ))}
                </RadioGroup>
              </FormField>
              <FormField label="Data de origem" required>
                <DateField
                  testID="config-source-date"
                  value={parseCalendarDate(source.sourceDate)}
                  disabled={command.locked}
                  today={todayDate}
                  max={todayDate}
                  onValueChange={(d) => editSource({ sourceDate: d ? String(d) : '' })}
                />
              </FormField>
              <FormField label="Identificação externa" required helper="Única na filial.">
                <TextField
                  testID="config-source-identity"
                  value={source.externalIdentity}
                  disabled={command.locked}
                  maxLength={200}
                  onChangeText={(externalIdentity) => editSource({ externalIdentity })}
                />
              </FormField>
            </>
          )}
          <FormField label="Valor" required helper="Zero comprovado também é informado.">
            <MoneyInput
              testID="config-source-amount"
              value={source.amount}
              disabled={command.locked}
              onValueChange={(amount) => editSource({ amount })}
            />
          </FormField>
          <Checkbox
            testID="config-source-negative"
            label="Valor negativo (estorno)"
            checked={source.negative}
            disabled={command.locked}
            onCheckedChange={(negative) => editSource({ negative })}
          />
          <EvidenceFields
            value={source}
            onChange={editSource}
            today={today}
            disabled={command.locked}
            testID="config-source"
          />
        </CommandPanel>
      ) : null}
      <Disclosure label="Histórico completo" testID="config-history">
        {[...allRules, ...allSources, ...allCategories]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((r) => (
            <AppText key={r.id} variant="helper" selectable>
              {`${dayText(r.postedOn)} · versão ${r.version}${r.previousId ? ' · revisão' : ''} · ${r.reason}`}
            </AppText>
          ))}
      </Disclosure>
    </>
  );
}
