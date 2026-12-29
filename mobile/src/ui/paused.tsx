import { createContext, useContext } from 'react';

/**
 * Why the session pauses writes right now (the branch day changed at midnight, the session is being
 * verified, the connection dropped, the branch clock is being read again), or null while writes go.
 * The shell provides it; a disabled `Button` without its own reason shows it beside the control, so a
 * paused action always says why it is paused.
 */
export const PausedReason = createContext<string | null>(null);
export const usePausedReason = () => useContext(PausedReason);

interface PauseFacts {
  readonly writesPaused: boolean;
  readonly dayChanged: boolean;
  readonly online: boolean;
  readonly status: string;
  readonly selfStatus: string;
  readonly clock: unknown;
}

/** The pause in words, most specific first. */
export function pausedReason(facts: PauseFacts): string | null {
  if (!facts.writesPaused) return null;
  if (facts.dayChanged)
    return 'Pausado: a data da filial mudou. Toque em Entendi no aviso acima para continuar.';
  if (!facts.online) return 'Pausado: sem conexão. As ações voltam quando a conexão voltar.';
  if (facts.status === 'recovering' || facts.status === 'renewal-unconfirmed')
    return 'Pausado enquanto a sessão é verificada.';
  if (facts.selfStatus !== 'ready') return 'Pausado enquanto seu acesso nesta filial é conferido.';
  if (!facts.clock) return 'Pausado enquanto a data e a hora da filial são conferidas.';
  return 'Pausado enquanto a sessão e a data da filial são conferidas.';
}
