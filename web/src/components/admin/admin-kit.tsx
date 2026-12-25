'use client';

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { ApiRequestOptions } from '@loto/api';
import { useScopedApiClient } from '@/client/query/scoped-query-provider';
import { useSingleDispatch } from '@/components/operations/operation-feedback';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { ErrorSummary, Notice } from '@/components/ui/notice';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { ReadFailure, UpdatingNote } from '@/components/reports/report-kit';

// The quiet pattern every administration screen shares: a labelled list, a restrained editor and a
// confirmation that states the consequence. The admin commands have no Idempotency-Key, so each
// one is dispatched once; an unknown result is settled by reading the records again.

interface Attempt {
  /** Reads fresh server data: true when it shows this exact change. Never writes. */
  readonly verify: (options: ApiRequestOptions) => Promise<boolean>;
  readonly done: () => void | Promise<void>;
}
export interface AdminCommand {
  readonly blocked: boolean;
  readonly inFlight: boolean;
  readonly uncertain: boolean;
  /** The last attempt was refused with 409: a stale version, a race or a busy coordination. */
  readonly conflict: boolean;
  /** Sends once. `done` runs when the server confirmed it, at once or through a later reading. */
  readonly run: <R>(
    send: (options: ApiRequestOptions) => Promise<R>,
    attempt: {
      /**
       * Reads what existed just before the send, so `verify` can tell this change from an older
       * record that looks the same. If it fails, nothing is sent.
       */
      readonly before?: (options: ApiRequestOptions) => Promise<void>;
      readonly verify: Attempt['verify'];
      readonly done: (result: R | null) => void | Promise<void>;
    },
  ) => Promise<void>;
  readonly feedback: ReactNode;
  /** Clears the message of an attempt that is over. An unconfirmed result is never dismissed. */
  readonly dismiss: () => void;
}

/** At most this long for the lists to refresh before an editor closes; a failed read never blocks. */
const settleMs = 3_000;
export async function refreshLists(queries: QueryClient) {
  await Promise.race([
    queries.invalidateQueries(),
    new Promise((resolve) => setTimeout(resolve, settleMs)),
  ]);
}

export function useAdminCommand(): AdminCommand {
  const single = useSingleDispatch();
  const queries = useQueryClient();
  const client = useScopedApiClient();
  const attempt = useRef<Attempt | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [reading, setReading] = useState<'none' | 'absent' | 'failed'>('none');
  const [settling, setSettling] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  async function settle(done: () => void | Promise<void>) {
    setSettling(true);
    try {
      await refreshLists(queries);
    } finally {
      setSettling(false);
    }
    await done();
  }
  async function check() {
    const current = attempt.current;
    if (!current) return;
    let shown: boolean | null = null;
    // `reconcile` releases the block whenever the reading itself succeeded.
    const read = await single.reconcile(async () => {
      shown = await current.verify({ client });
      return true;
    });
    if (!read) {
      setReading('failed');
      return;
    }
    attempt.current = null;
    if (shown) {
      setReading('none');
      await settle(current.done);
    } else {
      setReading('absent');
      void queries.invalidateQueries();
    }
  }
  const failure = dismissed && !single.uncertain ? null : single.failure;
  const messages = failure && 'messages' in failure ? failure.messages : [];
  return {
    blocked: single.blocked || settling,
    inFlight: single.inFlight || settling,
    uncertain: single.uncertain,
    conflict: failure?.kind === 'conflict',
    dismiss() {
      if (single.uncertain || single.inFlight) return;
      setDismissed(true);
      setReading('none');
    },
    async run(send, { before, verify, done }) {
      if (single.blocked || settling) return;
      setReading('none');
      setDismissed(false);
      const held: { current: Awaited<ReturnType<typeof send>> | null } = { current: null };
      attempt.current = { verify, done: () => done(held.current) };
      const result = await single.run(async (options) => {
        try {
          await before?.(options);
        } catch {
          // Not the command's own failure: the kit reports it as "nada foi enviado".
          throw new Error('The read before the command failed; nothing was sent.');
        }
        return send(options);
      });
      setAttempts((value) => value + 1);
      if (result === null) {
        // A definite refusal may mean the list on screen is old (conflict, retired record).
        void queries.invalidateQueries();
        return;
      }
      held.current = result;
      attempt.current = null;
      await settle(() => done(result));
    },
    feedback: (
      <>
        {failure && failure.kind !== 'uncertain' ? (
          <ErrorSummary
            key={attempts}
            title={
              failure.kind === 'not-sent'
                ? 'Nada foi enviado. Verifique a conexão e tente novamente.'
                : 'Não foi possível salvar.'
            }
            items={messages.map((message) => ({ message }))}
          />
        ) : null}
        {single.uncertain ? (
          <Notice
            kind="warning"
            live="assertive"
            title="Resultado não confirmado"
            messages={messages}
            actions={
              <Button variant="secondary" loading={single.inFlight} onClick={() => void check()}>
                Verificar o resultado
              </Button>
            }
          >
            <p>
              O envio foi feito uma vez e não será repetido. A verificação apenas lê os dados da
              filial.
            </p>
            {reading === 'failed' ? (
              <p>Não foi possível ler os dados agora. Tente verificar novamente.</p>
            ) : null}
          </Notice>
        ) : null}
        {!single.uncertain && reading === 'absent' ? (
          <Notice kind="info" title="A leitura atual não mostra esta alteração.">
            O que você digitou foi mantido. Confira e, se ainda for necessário, salve de novo.
          </Notice>
        ) : null}
      </>
    ),
  };
}

/** Focus after a dialog whose trigger left the page with its row: the list's heading. */
export function focusHeading(id: string) {
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) document.getElementById(id)?.focus();
  });
}

/**
 * A record editor in a dialog: fields, the command's own feedback, **Cancelar** and one save. Typed
 * input stays through every failure; leaving with changes asks first.
 */
export function EditorDialog({
  title,
  description,
  command,
  dirty,
  saveLabel = 'Salvar',
  saveDisabledReason,
  onSave,
  onClose,
  children,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly command: AdminCommand;
  readonly dirty: boolean;
  readonly saveLabel?: string;
  readonly saveDisabledReason?: ReactNode;
  readonly onSave: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const form = useId();
  const [leaving, setLeaving] = useState(false);
  const close = () => {
    if (command.inFlight) return;
    if ((dirty || command.uncertain) && !leaving) setLeaving(true);
    else onClose();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    // A portal bubbles submit through React parents: this save belongs only to this dialog.
    event.stopPropagation();
    if (command.blocked || saveDisabledReason) return;
    setLeaving(false);
    onSave();
  };
  return (
    <Dialog
      open
      title={title}
      description={description}
      busy={command.inFlight}
      onDismiss={close}
      footer={
        leaving ? (
          <>
            <Button variant="secondary" onClick={() => setLeaving(false)}>
              Continuar editando
            </Button>
            <Button variant="danger" onClick={onClose}>
              Descartar e fechar
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" disabled={command.inFlight} onClick={close}>
              Cancelar
            </Button>
            <Button
              type="submit"
              form={form}
              variant="primary"
              loading={command.inFlight}
              loadingLabel="Salvando…"
              disabled={command.blocked || Boolean(saveDisabledReason)}
              disabledReason={saveDisabledReason}
            >
              {saveLabel}
            </Button>
          </>
        )
      }
    >
      <form id={form} noValidate onSubmit={submit} className="flex flex-col gap-stack-md">
        {children}
        {command.feedback}
        {leaving ? (
          <Notice
            kind="warning"
            live="assertive"
            title={
              command.uncertain
                ? 'O resultado ainda não foi confirmado.'
                : 'Descartar o que foi digitado?'
            }
          >
            {command.uncertain
              ? 'Se fechar agora, confira a lista antes de salvar de novo.'
              : 'As alterações ainda não foram salvas.'}
          </Notice>
        ) : null}
      </form>
    </Dialog>
  );
}

/** A confirmation that states its consequence, sends once and settles an unknown result by reading. */
export function ConfirmCommand({
  title,
  consequence,
  confirmLabel,
  destructive = false,
  dismissLabel = 'Voltar',
  confirmDisabled = false,
  command,
  onConfirm,
  onClose,
  children,
}: {
  readonly title: ReactNode;
  readonly consequence: ReactNode;
  readonly confirmLabel: string;
  readonly destructive?: boolean;
  readonly dismissLabel?: string;
  /** Holds the confirmation until something the person must see first has loaded. */
  readonly confirmDisabled?: boolean;
  readonly command: AdminCommand;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <Dialog
      open
      title={title}
      description={consequence}
      initialFocus="title"
      busy={command.inFlight}
      onDismiss={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={command.inFlight} onClick={onClose}>
            {dismissLabel}
          </Button>
          <Button
            variant={destructive ? 'danger-solid' : 'primary'}
            loading={command.inFlight}
            loadingLabel="Aguarde…"
            disabled={command.blocked || confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-stack-md">
        {children}
        {command.feedback}
      </div>
    </Dialog>
  );
}

/** `ConfirmCommand` for one action on one record, with its own command. */
export function ConfirmAction<R>({
  title,
  consequence,
  confirmLabel,
  destructive = true,
  send,
  verify,
  success,
  headingId,
  onClose,
  confirmDisabled,
  children,
}: {
  readonly title: ReactNode;
  readonly consequence: ReactNode;
  readonly confirmLabel: string;
  readonly destructive?: boolean;
  readonly send: (options: ApiRequestOptions) => Promise<R>;
  readonly verify: (options: ApiRequestOptions) => Promise<boolean>;
  readonly success: string;
  readonly headingId: string;
  readonly onClose: () => void;
  readonly confirmDisabled?: boolean;
  readonly children?: ReactNode;
}) {
  const command = useAdminCommand();
  const toast = useToast();
  return (
    <ConfirmCommand
      title={title}
      consequence={consequence}
      confirmLabel={confirmLabel}
      destructive={destructive}
      command={command}
      confirmDisabled={confirmDisabled}
      onConfirm={() =>
        void command.run(send, {
          verify,
          done: () => {
            toast.showSuccess(success);
            onClose();
            focusHeading(headingId);
          },
        })
      }
      onClose={onClose}
    >
      {children}
    </ConfirmCommand>
  );
}

interface AdminRead {
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly error: unknown;
  readonly data: unknown;
  readonly refetch: () => unknown;
}
/** Rows shaped like a list while it loads. */
export function ListLoading({ label }: { readonly label: string }) {
  return (
    <LoadingRegion
      loading
      label={label}
      skeleton={
        <div className="flex flex-col gap-stack-md rounded-panel border border-border-default bg-surface-default p-inset-panel">
          {[0, 1, 2, 3, 4].map((index) => (
            <Skeleton key={index} className="w-full" />
          ))}
        </div>
      }
    />
  );
}
/**
 * One list's states: first load, a failed required read (verbatim, retry), a refresh that failed over
 * rows already shown, and the rows.
 */
export function ListRegion({
  reads,
  loading,
  failure,
  children,
}: {
  readonly reads: readonly AdminRead[];
  readonly loading: string;
  readonly failure: string;
  readonly children: () => ReactNode;
}) {
  const failed = reads.find((read) => read.isError && read.data === undefined);
  if (failed)
    return (
      <ReadFailure
        title={failure}
        error={failed.error}
        retry={() => {
          for (const read of reads) if (read.isError) void read.refetch();
        }}
      />
    );
  if (reads.some((read) => read.data === undefined)) return <ListLoading label={loading} />;
  const stale = reads.find((read) => read.isError);
  const updating = reads.find((read) => read.isFetching);
  return (
    <>
      {stale || updating ? <UpdatingNote read={(stale ?? updating)!} /> : null}
      {children()}
    </>
  );
}

export function NoRecords({
  statement,
  explanation,
  action,
}: {
  readonly statement: string;
  readonly explanation?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <EmptyState
      kind="no-records"
      statement={statement}
      explanation={explanation}
      primaryAction={action}
    />
  );
}

/** A page beyond the last one, from an old address: the records exist, just not there. */
export function PastLastPage({ onFirst }: { readonly onFirst: () => void }) {
  return (
    <EmptyState
      kind="no-matches"
      statement="Esta página não existe mais."
      secondaryAction={
        <Button variant="secondary" onClick={onFirst}>
          Ir para a primeira página
        </Button>
      }
    />
  );
}

/** With large text the tab row scrolls: keep the selected tab in sight. */
export function useSelectedTabInView(selected: string, ready = true) {
  useEffect(() => {
    if (!ready) return;
    document
      .querySelector('main [role="tab"][aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected, ready]);
}

/** Row actions: they wrap instead of hiding behind a menu, so each one is reachable by name. */
export function RowActions({ children }: { readonly children: ReactNode }) {
  return (
    // Below the table breakpoint a row is a card: its actions fill the width and long labels wrap.
    <div className="flex flex-wrap items-center gap-inline-sm max-medium:w-full max-medium:whitespace-normal">
      {children}
    </div>
  );
}
/** One row action; its accessible name carries the record it acts on. */
export function RowAction({
  id,
  label,
  subject,
  danger = false,
  disabled = false,
  describedBy,
  onClick,
}: {
  readonly id?: string;
  readonly label: string;
  readonly subject: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** Id of the text that says why it is disabled. */
  readonly describedBy?: string;
  readonly onClick: () => void;
}) {
  return (
    <Button
      id={id}
      size="small"
      variant={danger ? 'danger' : 'secondary'}
      disabled={disabled}
      aria-describedby={describedBy}
      aria-label={`${label}: ${subject}`}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

/** An e-mail that breaks at its @ before it breaks anywhere else. */
export function EmailText({
  value,
  className,
}: {
  readonly value: string;
  readonly className?: string;
}) {
  const at = value.lastIndexOf('@');
  return (
    <span className={cn('[overflow-wrap:anywhere]', className)}>
      {at > 0 ? (
        <>
          {value.slice(0, at)}
          <wbr />
          {value.slice(at)}
        </>
      ) : (
        value
      )}
    </span>
  );
}
