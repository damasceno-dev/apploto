import { useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { cacheDirectory, deleteAsync } from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { useQuery } from '@tanstack/react-query';
import {
  getPeopleCommissionRule,
  getPeopleCommissionSource,
  getPeopleHourBankEntry,
  getPeoplePayCategory,
  getPeoplePayItem,
  getPeopleSpecialDraw,
  getPeopleSpecialDrawAllocation,
  getReportEmployeeStatementPrint,
  postPeopleCommissionRule,
  postPeopleCommissionRuleIdRevision,
  postPeopleCommissionSource,
  postPeopleCommissionSourceIdRevision,
  postPeopleHourBankEntry,
  postPeopleHourBankEntryIdRevision,
  postPeoplePayCategory,
  postPeoplePayCategoryIdRevision,
  postPeoplePayItem,
  postPeoplePayItemIdRevision,
  postPeopleSpecialDraw,
  postPeopleSpecialDrawAllocation,
  postPeopleSpecialDrawAllocationIdRevision,
  postPeopleSpecialDrawIdRevision,
  toIfMatch,
  type ApiClient,
} from '@loto/api';
import { parseCalendarDate } from '@loto/core';
import {
  CommandState,
  type CommandSend,
  type DayCommand,
  type DurableCommand,
  type Reconciled,
} from '@/day/common';
import { useFormDraft } from '@/data/use-form-draft';
import { managerRole } from '@/manager/contracts';
import { errorMessages, reportsKey, useReportReads } from '@/reports/common';
import { useScopedApiClient, useSession } from '@/session/provider';
import { spacing } from '@/theme/style';
import { AppText, Button, Card, DateField, FormField, Notice, TextField } from '@/ui';
import type { Evidence } from './contracts';

/** Every People history list (branch-wide, revisions included); the server caps them at 10 000. */
export function usePeopleList<T>(name: string, read: (signal: AbortSignal) => Promise<T[]>) {
  const { snapshot } = useSession();
  const reads = useReportReads();
  return useQuery({
    queryKey: reportsKey(snapshot.scope, 'people', name),
    queryFn: ({ signal }) => read(signal),
    enabled: reads,
    retry: false,
    staleTime: 0,
  });
}
export function usePeopleLists() {
  const client = useScopedApiClient();
  return {
    payItems: usePeopleList(
      'pay-items',
      async (signal) => (await getPeoplePayItem({ client, signal })).data,
    ),
    categories: usePeopleList(
      'pay-categories',
      async (signal) => (await getPeoplePayCategory({ client, signal })).data,
    ),
    rules: usePeopleList(
      'commission-rules',
      async (signal) => (await getPeopleCommissionRule({ client, signal })).data,
    ),
    sources: usePeopleList(
      'commission-sources',
      async (signal) => (await getPeopleCommissionSource({ client, signal })).data,
    ),
    hours: usePeopleList(
      'hour-bank-entries',
      async (signal) => (await getPeopleHourBankEntry({ client, signal })).data,
    ),
    draws: usePeopleList(
      'special-draws',
      async (signal) => (await getPeopleSpecialDraw({ client, signal })).data,
    ),
    allocations: usePeopleList(
      'special-draw-allocations',
      async (signal) => (await getPeopleSpecialDrawAllocation({ client, signal })).data,
    ),
  };
}

/**
 * A fresh read of every history a screen's writes land in; true only when every read succeeded. The
 * write left unresolved can be of any of them, whichever editor is open.
 */
export const rereadAll =
  (...lists: readonly { readonly refetch: () => Promise<{ readonly isError: boolean }> }[]) =>
  async () =>
    (await Promise.all(lists.map((list) => list.refetch()))).every((read) => !read.isError);

/** What a People editor types, kept on the device for whoever may still open it. */
export function usePeopleDraft<T>(resource: string, validate: (value: unknown) => value is T) {
  const { engine } = useSession();
  return useFormDraft(resource, validate, () => managerRole(engine.getSnapshot().branch?.role));
}
/** Why a kept text is only shown: the record it was typed for takes it no more. */
export const LEFT = 'O registro dele foi revisado, cancelado ou não está na leitura atual.';

/** Posting date, reason and evidence — the common evidence of every People command. */
export function EvidenceFields({
  value,
  onChange,
  today,
  disabled,
  testID,
  postedHelper = 'Data de lançamento em período aberto (até hoje).',
}: {
  value: Evidence;
  onChange: (patch: Partial<Evidence>) => void;
  today: string;
  disabled?: boolean;
  testID: string;
  postedHelper?: string;
}) {
  const max = parseCalendarDate(today) ?? undefined;
  return (
    <>
      <FormField label="Lançar em" required helper={postedHelper}>
        <DateField
          testID={`${testID}-posted`}
          value={parseCalendarDate(value.postedOn)}
          today={max}
          max={max}
          disabled={disabled}
          onValueChange={(d) => onChange({ postedOn: d ? String(d) : '' })}
        />
      </FormField>
      <FormField label="Motivo" required>
        <TextField
          testID={`${testID}-reason`}
          kind="textarea"
          value={value.reason}
          maxLength={500}
          disabled={disabled}
          onChangeText={(reason) => onChange({ reason })}
        />
      </FormField>
      <FormField
        label="Evidência"
        required
        helper="Documento ou referência que comprova o registro."
      >
        <TextField
          testID={`${testID}-evidence`}
          kind="textarea"
          value={value.evidence}
          maxLength={1000}
          disabled={disabled}
          onChangeText={(evidence) => onChange({ evidence })}
        />
      </FormField>
    </>
  );
}

/** Why a write is not offered: what it rests on could not be read again. */
export const UNREADABLE =
  'Não foi possível reler os dados deste registro. Nada será enviado até ler.';
/** Why a correction is not offered: the record it starts from was revised meanwhile. */
export const MOVED =
  'Este registro foi revisado desde que o formulário foi aberto. Confira a versão atual.';
/** The record an open correction starts from is no longer the current one of its history. */
export interface Moved {
  /** What the current version says, so that nothing of it is replaced unseen. */
  readonly now: string | null;
  /** Continues over the current version, keeping what was typed; null when it takes no changes. */
  readonly adopt: (() => void) | null;
}
/** One focused editor panel with its missing-field line, submit and verbatim command state. */
export function CommandPanel({
  title,
  testID,
  missing,
  command,
  submitLabel,
  receipt,
  onSubmit,
  onCancel,
  reread,
  check,
  onDiscarded,
  unreadable = false,
  moved = null,
  problem = null,
  children,
}: {
  title: string;
  testID: string;
  missing: readonly string[];
  command: DayCommand;
  submitLabel: string;
  receipt: string;
  onSubmit: () => void;
  onCancel: () => void;
  reread: () => void;
  /** The fresh history read an unresolved write is reconciled against. */
  check?: () => Promise<boolean>;
  /** An unresolved write was discarded after the person checked the history. */
  onDiscarded?: (found: Reconciled) => void;
  /** What this write rests on could not be read again: it is not offered over the cached one. */
  unreadable?: boolean;
  moved?: Moved | null;
  /** Why what is typed here is not on the device (null: it is). */
  problem?: string | null;
  children: ReactNode;
}) {
  return (
    <Card title={title} testID={testID}>
      {moved ? (
        <Notice
          kind="warning"
          testID={`${testID}-moved`}
          title="Outra pessoa revisou este registro desde que você abriu o formulário."
          body={
            moved.adopt
              ? 'Compare com a versão atual antes de continuar: o que está no formulário é o que será registrado.'
              : 'A versão atual não aceita esta alteração. O que você digitou continua aqui até você cancelar.'
          }
          messages={moved.now ? [`Versão atual: ${moved.now}`] : undefined}
          actions={
            moved.adopt ? (
              <Button
                label="Revisar com a versão atual"
                testID={`${testID}-adopt`}
                onPress={moved.adopt}
              />
            ) : undefined
          }
        />
      ) : null}
      {problem ? <Notice kind="warning" testID={`${testID}-unkept`} title={problem} /> : null}
      {children}
      {missing.length ? (
        <AppText variant="helper" testID={`${testID}-missing`}>
          {`Falta informar: ${missing.join(', ')}.`}
        </AppText>
      ) : null}
      <Button
        label={submitLabel}
        testID={`${testID}-submit`}
        loading={command.pending}
        loadingLabel="Enviando…"
        disabled={missing.length > 0 || command.blocked || unreadable || !!moved}
        disabledReason={unreadable ? UNREADABLE : moved ? MOVED : undefined}
        onPress={onSubmit}
      />
      <Button
        label="Cancelar"
        variant="link"
        testID={`${testID}-cancel`}
        disabled={command.pending || command.uncertain}
        onPress={onCancel}
      />
      <CommandState
        command={command}
        receipt={receipt}
        testID={`${testID}-command`}
        reread={reread}
        check={check}
        onDiscarded={onDiscarded}
      />
    </Card>
  );
}

/** A record's audit line: who posted it, when, why and on what evidence. */
export function AuditLines({
  record,
}: {
  record: { postedOn: string; reason: string; evidence: string; version: number };
}) {
  return (
    <View style={{ gap: spacing.stack.xs }}>
      <AppText variant="helper" selectable>{`Motivo: ${record.reason}`}</AppText>
      <AppText variant="helper" selectable>{`Evidência: ${record.evidence}`}</AppText>
      <AppText variant="helper" selectable>{`Versão ${record.version}`}</AppText>
    </View>
  );
}

/**
 * The PDFs made to be shared. The share sheet answers before the chosen app has read the file, so
 * they are removed when the screen is left or entered, never right after sharing.
 */
const removeSharedFiles = async () => {
  if (cacheDirectory)
    await deleteAsync(`${cacheDirectory}Print`, { idempotent: true }).catch(() => undefined);
};
/** iOS reports a print dialog the person closed without printing as a failed print. */
const closedUnprinted = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'ERR_PRINT_INCOMPLETE';
/**
 * Print or share the complete server-rendered demonstrativo (never a device-built document). The
 * system print dialog or share sheet opens; nothing here claims a page was physically printed.
 */
export function PrintActions({
  params,
  disabled = false,
}: {
  params: { OperatorId: string; Year: number; Month: number; AsOfDate?: string };
  /** The statement on screen is not the one asked for (another month is being read). */
  disabled?: boolean;
}) {
  const client = useScopedApiClient();
  const [state, setState] = useState<{
    kind: 'idle' | 'busy' | 'done' | 'error';
    error?: unknown;
    text?: string;
  }>({
    kind: 'idle',
  });
  // A document that arrives after the person left (another screen, another month) opens nothing.
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    // A copy of the pay statement does not stay in the app's cache.
    void removeSharedFiles();
    return () => {
      shown.current = false;
      void removeSharedFiles();
    };
  }, []);
  const run = async (mode: 'print' | 'share') => {
    if (disabled || state.kind === 'busy') return;
    setState({ kind: 'busy' });
    try {
      const html = (await getReportEmployeeStatementPrint(params, { client })).data;
      if (!shown.current) return;
      // The demonstrativo is server-rendered static HTML; scripts are never accepted.
      if (/<script\b/i.test(html))
        throw new Error('O demonstrativo recebido contém conteúdo não permitido.');
      if (mode === 'print') {
        let text = 'Diálogo de impressão aberto com o demonstrativo do servidor.';
        try {
          await Print.printAsync({ html });
        } catch (error) {
          if (!closedUnprinted(error)) throw error;
          text = 'Diálogo de impressão fechado sem imprimir.';
        }
        setState({ kind: 'done', text });
      } else {
        if (!(await Sharing.isAvailableAsync()))
          throw new Error('Este aparelho não oferece o compartilhamento de arquivos.');
        const file = await Print.printToFileAsync({ html });
        if (!shown.current) {
          void removeSharedFiles();
          return;
        }
        await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' });
        setState({ kind: 'done', text: 'PDF do demonstrativo gerado a partir do servidor.' });
      }
    } catch (error) {
      setState({ kind: 'error', error });
    }
  };
  return (
    <View style={{ gap: spacing.stack.sm }} testID="statement-print">
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.inline.sm }}>
        <Button
          label="Imprimir demonstrativo"
          variant="secondary"
          testID="statement-print-open"
          loading={state.kind === 'busy'}
          loadingLabel="Preparando…"
          disabled={disabled}
          onPress={() => void run('print')}
        />
        <Button
          label="Compartilhar PDF"
          variant="secondary"
          testID="statement-print-share"
          disabled={disabled || state.kind === 'busy'}
          onPress={() => void run('share')}
        />
      </View>
      <AppText variant="helper">
        Demonstrativo gerencial completo, gerado pelo servidor. Não é recibo de pagamento.
      </AppText>
      {state.kind === 'done' ? (
        <Notice kind="info" title={state.text!} testID="statement-print-done" />
      ) : null}
      {state.kind === 'error' ? (
        <Notice
          kind="danger"
          testID="statement-print-error"
          title="Não foi possível preparar o demonstrativo."
          messages={errorMessages(state.error)}
        />
      ) : null}
    </View>
  );
}

/* Durable recovery of an unresolved People write -------------------------------------------------- */

type Options = { readonly client: ApiClient };
type Create = (
  body: never,
  headers: { 'Idempotency-Key': string },
  options: Options,
) => Promise<unknown>;
type Revise = (
  id: string,
  body: never,
  headers: { 'Idempotency-Key': string; 'If-Match': string },
  options: Options,
) => Promise<unknown>;
/** Each People command's endpoints, by the tag its fingerprint starts with. */
const creates: Readonly<Record<string, Create>> = {
  'pay-item': postPeoplePayItem as Create,
  commission: postPeoplePayItem as Create,
  'hour-entry': postPeopleHourBankEntry as Create,
  allocation: postPeopleSpecialDrawAllocation as Create,
  category: postPeoplePayCategory as Create,
  rule: postPeopleCommissionRule as Create,
  source: postPeopleCommissionSource as Create,
  draw: postPeopleSpecialDraw as Create,
};
const revisions: Readonly<Record<string, Revise>> = {
  'pay-item-revision': postPeoplePayItemIdRevision as Revise,
  'commission-revision': postPeoplePayItemIdRevision as Revise,
  'hour-entry-revision': postPeopleHourBankEntryIdRevision as Revise,
  'allocation-revision': postPeopleSpecialDrawAllocationIdRevision as Revise,
  category: postPeoplePayCategoryIdRevision as Revise,
  rule: postPeopleCommissionRuleIdRevision as Revise,
  source: postPeopleCommissionSourceIdRevision as Revise,
  draw: postPeopleSpecialDrawIdRevision as Revise,
};
/**
 * Rebuilds a People command's identical request from its fingerprint — `[tag, body]` or
 * `[tag, id | null, version | null, body]` — so a recreated screen verifies the unresolved write
 * with the same body, path id, If-Match version and key, sent on the client bound to the intent's
 * own authority (never one made when it sends). Anything else is not recoverable (null).
 */
export function peopleResend() {
  return (fingerprint: string): CommandSend | null => {
    let parts: unknown;
    try {
      parts = JSON.parse(fingerprint);
    } catch {
      return null;
    }
    if (!Array.isArray(parts) || typeof parts[0] !== 'string') return null;
    const tag: string = parts[0];
    const body = parts.at(-1) as never;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
    const own = (table: object) => Object.prototype.hasOwnProperty.call(table, tag);
    const create = own(creates) ? creates[tag]! : null;
    const revise = own(revisions) ? revisions[tag]! : null;
    if (parts.length === 2 && create)
      return (key, client) => create(body, { 'Idempotency-Key': key }, { client });
    if (parts.length !== 4) return null;
    const [, id, version] = parts as [string, unknown, unknown, unknown];
    if (id === null && version === null && create)
      return (key, client) => create(body, { 'Idempotency-Key': key }, { client });
    if (typeof id === 'string' && typeof version === 'number' && revise)
      return (key, client) =>
        revise(id, body, { 'Idempotency-Key': key, 'If-Match': toIfMatch(version) }, { client });
    return null;
  };
}
/** A People editor's durable command: its unresolved write is found again on a recreated screen. */
export function peopleDurable(
  resource: string,
  recovered: DurableCommand['recovered'],
): DurableCommand {
  return { resource, resend: peopleResend(), recovered };
}
/** The receipt shown when a write left unresolved by an earlier screen is confirmed. */
export const RECOVERED_RECEIPT = 'A operação pendente foi confirmada no servidor.';
