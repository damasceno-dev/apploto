'use client';
import { useEffect, useState } from 'react';
import { useDeviceDraft } from '@/client/drafts/use-device-draft';
import { beforeGateEvent } from '@/client/session/session-provider';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';

/** Device input is a candidate only. It never contains API tokens, row versions or acknowledgments. */
export function useRetainedCandidate<T>(
  context: string,
  candidate: T,
  dirty: boolean,
  verified: boolean,
  restore: (value: T) => void,
  validate: (value: unknown) => value is T,
) {
  const draft = useDeviceDraft<T>(context, { authorityVerified: verified });
  const [failed, setFailed] = useState(false);
  const encoded = JSON.stringify(candidate);
  const save = draft.save;
  useEffect(() => {
    if (!dirty) return;
    const persist = () => setFailed(!save(JSON.parse(encoded) as T).ok);
    persist();
    window.addEventListener(beforeGateEvent, persist);
    window.addEventListener('pagehide', persist);
    return () => {
      window.removeEventListener(beforeGateEvent, persist);
      window.removeEventListener('pagehide', persist);
    };
  }, [dirty, encoded, save]);
  return {
    clear: draft.clear,
    feedback: (
      <>
        {failed && (
          <Notice
            kind="warning"
            title="Não foi possível guardar este formulário no dispositivo. Mantenha esta página aberta."
          />
        )}
        {!dirty && draft.state.status === 'loaded' && draft.state.result.status === 'found' && (
          <Notice kind="info" title="Há dados deste formulário guardados neste dispositivo.">
            <Button
              variant="secondary"
              disabled={!validate(draft.state.result.data)}
              onClick={() => {
                if (
                  draft.state.status === 'loaded' &&
                  draft.state.result.status === 'found' &&
                  validate(draft.state.result.data)
                )
                  restore(draft.state.result.data);
              }}
            >
              Restaurar formulário para conferir
            </Button>
            <Button variant="text" onClick={draft.clear}>
              Descartar formulário guardado
            </Button>
          </Notice>
        )}
      </>
    ),
  };
}
