import { useRef, useState } from 'react';
import { ApiError } from '@loto/api';
import { outcomeUnknown, refusedWrite, writeRefusal } from '@/data/failures';
import { UnsealedError, type SentText } from '@/data/sent-text';
import { useSession } from '@/session/provider';
import { Button, Notice, Skeleton } from '@/ui';

export function useTimeReadsAllowed() {
  const { snapshot } = useSession();
  return (
    snapshot.status === 'branch' &&
    snapshot.online &&
    snapshot.foreground &&
    !['checking', 'idle'].includes(snapshot.selfStatus)
  );
}

export function ReadState({
  pending,
  error,
  retry,
}: {
  pending: boolean;
  error: unknown;
  retry: () => void;
}) {
  if (pending) return <Skeleton label="Carregando registros…" />;
  return error ? (
    <Notice
      kind="danger"
      title="Não foi possível carregar os registros."
      messages={errorMessages(error)}
      actions={<Button label="Tentar novamente" onPress={retry} />}
    />
  ) : null;
}
export function errorMessages(error: unknown): readonly string[] {
  if (error instanceof ApiError && refusedWrite(error))
    return [...error.errorMessages, writeRefusal];
  return error instanceof ApiError
    ? error.errorMessages
    : error instanceof Error && error.name !== 'AbortError'
      ? [error.message]
      : [];
}
/** Time writes are never replayed. Uncertainty blocks all later commands until explicit reconciliation. */
export function useTimeCommand() {
  const { engine, snapshot } = useSession();
  const flight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [uncertain, setUncertain] = useState(false);
  const [postWriteError, setPostWriteError] = useState<unknown>(null);
  const scope = snapshot.scope;
  const locked = pending || uncertain || !!postWriteError;
  return {
    pending,
    error,
    uncertain,
    postWriteError,
    /**
     * What closes the command's own fields. A paused session holds its buttons only: a field that
     * stopped being editable would lose the keyboard, and what is typed meanwhile.
     */
    locked,
    blocked: locked || snapshot.writesPaused,
    clear: () => {
      setError(null);
      setUncertain(false);
      setPostWriteError(null);
    },
    /**
     * Sends `write` once. `text` is what it was typed as, marked as sent on the device before it
     * leaves: registered, it goes; refused or never sent, it is unsent again; unknown, it stays marked.
     */
    run: async <T,>(
      write: () => Promise<T>,
      accept: (value: T) => Promise<void> | void,
      text?: SentText,
    ) => {
      if (
        flight.current ||
        uncertain ||
        postWriteError ||
        engine.getSnapshot().scope !== scope ||
        engine.getSnapshot().writesPaused
      )
        return;
      flight.current = true;
      setPending(true);
      setError(null);
      setPostWriteError(null);
      let confirmed = false;
      /** Its text's request left: a later visit of the form waits for it until it comes back. */
      let departed = false;
      try {
        // On the way from now until it is answered: another visit takes nothing of this form back.
        if (text) {
          text.depart();
          departed = true;
        }
        // Nothing leaves while an unsent copy of what is sent could stay on the device.
        if (text && !(await text.seal())) throw new UnsealedError();
        // Checked again after the text was marked: nothing goes out under another scope, or paused.
        if (engine.getSnapshot().scope !== scope || engine.getSnapshot().writesPaused)
          throw new Error('A sessão mudou ou pausou antes do envio. Nada foi enviado.');
        const result = await write();
        confirmed = true;
        text?.forget();
        if (engine.getSnapshot().scope === scope) await accept(result);
      } catch (failure) {
        if (!confirmed && !outcomeUnknown(failure)) text?.unseal();
        if (engine.getSnapshot().scope === scope) {
          if (confirmed) setPostWriteError(failure);
          else {
            setError(failure);
            setUncertain(outcomeUnknown(failure));
          }
        }
      } finally {
        if (departed) text?.land();
        flight.current = false;
        if (engine.getSnapshot().scope === scope) setPending(false);
      }
    },
  };
}
