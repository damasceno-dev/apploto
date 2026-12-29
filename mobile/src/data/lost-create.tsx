import { Notice } from '@/ui';

/*
 * A create whose answer was lost (operators, clients, accounts, categories, types, invitations).
 * These endpoints take no idempotency key and their records carry no author, so a read can never
 * prove that a record is this attempt's: a colleague may have created the same name meanwhile.
 * The screen reads the records that match before sending (`snapshot`), and after a lost answer
 * reads again and says what it finds — never "salvo" — and the person decides. Nothing is resent.
 */

export interface LostCreateReading {
  /** Matching records that did not exist when the request left: this attempt's or a colleague's. */
  readonly appeared: number;
  /** Matching records that already existed before the request left. */
  readonly existed: number;
  /** The names (or e-mails) the person can look for in the list. */
  readonly labels: readonly string[];
}

/** The read before a create failed: the create never left, so its outcome is not unknown. */
export class NotSentError extends Error {
  constructor() {
    super('Não foi possível ler os registros antes do envio. Nada foi enviado; tente de novo.');
    this.name = 'NotSentError';
  }
}
/** Runs the baseline read; its failure means nothing was sent (never an unknown outcome). */
export async function beforeSend<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new NotSentError();
  }
}

/** The ids of the records that match the request, read right before it leaves. */
export function matchingIds<T>(
  rows: readonly T[],
  matches: (row: T) => boolean,
  id: (row: T) => string,
) {
  return new Set(rows.filter(matches).map(id));
}

export function readLostCreate<T>(
  before: ReadonlySet<string> | null,
  rows: readonly T[],
  matches: (row: T) => boolean,
  id: (row: T) => string,
  label: (row: T) => string,
): LostCreateReading {
  const found = rows.filter(matches);
  const appeared = found.filter((row) => !before?.has(id(row)));
  return {
    appeared: before ? appeared.length : found.length,
    existed: before ? found.length - appeared.length : 0,
    labels: [...new Set((before ? appeared : found).map(label))],
  };
}

/** The wording is the same on every create: it describes the read and claims nothing. */
export function lostCreateCopy(reading: LostCreateReading, noun: string) {
  if (reading.appeared > 0)
    return {
      kind: 'warning' as const,
      title: `Resultado não confirmado: ${reading.appeared === 1 ? `1 ${noun} com estes dados apareceu` : `${reading.appeared} registros com estes dados apareceram`} depois do envio.`,
      body: `Pode ser o deste envio ou um criado por outra pessoa; o aplicativo não tem como saber. Confira na lista (${reading.labels.join('; ')}) antes de salvar de novo. Nada foi reenviado.`,
    };
  if (reading.existed > 0)
    return {
      kind: 'info' as const,
      title: 'A releitura não mostra nada novo com estes dados.',
      body: `Já havia ${reading.existed === 1 ? 'um registro' : `${reading.existed} registros`} com estes dados antes do envio. O envio provavelmente não chegou ao servidor. Confira antes de salvar de novo; nada é reenviado automaticamente.`,
    };
  return {
    kind: 'info' as const,
    title: 'A releitura não mostra nada com estes dados.',
    body: 'O envio provavelmente não chegou ao servidor. Confira e salve de novo se precisar; nada é reenviado automaticamente.',
  };
}

export function LostCreateNotice({
  reading,
  noun,
  testID,
}: {
  reading: LostCreateReading | null;
  noun: string;
  testID: string;
}) {
  if (!reading) return null;
  const copy = lostCreateCopy(reading, noun);
  return <Notice kind={copy.kind} title={copy.title} body={copy.body} testID={testID} />;
}
