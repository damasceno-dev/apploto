import type { RequestOperateBranchJson } from '@loto/api';
import { clearDraft, loadDraft, saveDraft } from '@/client/drafts/draft-store';
import { deviceStorage, principalKey, type StoragePartition } from '@/client/storage/partition';

/**
 * Plataforma's device memory, in the platform operator's identity scope (the hashed UUID and e-mail; the
 * fixed `plataforma` segment stands where a branch id would). Three records: the wizard's input,
 * the frozen submission (request id and payload, kept like an idempotency key until a definite
 * answer) and the device-local list of onboardings created or looked up here (gap AB).
 */
export async function platformPartition(userId: string, email: string): Promise<StoragePartition> {
  return { userKey: await principalKey(userId, email), branchId: 'plataforma' };
}

export interface WizardInput {
  readonly name: string;
  readonly cnpj: string;
  readonly address: string;
  readonly phone: string;
  readonly terminals: readonly { readonly name: string; readonly pairedTabName: string }[];
  readonly products: readonly string[];
  readonly operators: readonly { readonly name: string; readonly terminals: readonly number[] }[];
  readonly ownerEmail: string;
}
export const emptyWizard: WizardInput = {
  name: '',
  cnpj: '',
  address: '',
  phone: '',
  terminals: [],
  products: [],
  operators: [],
  ownerEmail: '',
};

const contexts = {
  wizard: 'platform/wizard',
  submission: 'platform/submission',
} as const;
/** Where earlier builds kept a device-only list of onboardings (gap AB); the server lists them now. */
const retiredKnownContext = 'platform/known';

export const loadWizard = (partition: StoragePartition): WizardInput | null => {
  const read = loadDraft<WizardInput>(deviceStorage(), partition, contexts.wizard);
  return read.status === 'found' ? read.data : null;
};
export const saveWizard = (partition: StoragePartition, input: WizardInput) =>
  saveDraft(deviceStorage(), partition, contexts.wizard, input);

export const loadSubmission = (partition: StoragePartition): RequestOperateBranchJson | null => {
  const read = loadDraft<RequestOperateBranchJson>(deviceStorage(), partition, contexts.submission);
  return read.status === 'found' ? read.data : null;
};
export const saveSubmission = (partition: StoragePartition, request: RequestOperateBranchJson) =>
  saveDraft(deviceStorage(), partition, contexts.submission, request);

/** After a definite refusal: nothing was created, so the next send mints a new id. */
export const clearSubmission = (partition: StoragePartition) =>
  clearDraft(deviceStorage(), partition, contexts.submission);

/** Ends a wizard: its input and its frozen submission. */
export function clearWizard(partition: StoragePartition) {
  clearDraft(deviceStorage(), partition, contexts.wizard);
  clearDraft(deviceStorage(), partition, contexts.submission);
}

/** Removes the device-only onboarding list earlier builds kept; nothing reads it any more. */
export const forgetDeviceList = (partition: StoragePartition) =>
  clearDraft(deviceStorage(), partition, retiredKnownContext);

const trim = (value: string) => value.trim();
const optional = (value: string) => (value.trim() === '' ? null : value.trim());

/** The request body of `input` (the server validates everything again). */
export function toRequest(requestId: string, input: WizardInput): RequestOperateBranchJson {
  return {
    requestId,
    name: trim(input.name),
    cnpj: optional(input.cnpj),
    address: optional(input.address),
    phone: optional(input.phone),
    ownerEmail: trim(input.ownerEmail),
    terminals: input.terminals.map((row) => ({
      name: trim(row.name),
      pairedTabName: optional(row.pairedTabName),
    })),
    additionalProducts: input.products.map(trim),
    operators: input.operators.map((row) => ({
      name: trim(row.name),
      terminalIndexes: [...row.terminals],
    })),
  };
}

const duplicates = (values: readonly string[]) => {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values.map((item) => item.trim().toLocaleLowerCase('pt-BR'))) {
    if (value === '') continue;
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated.size > 0;
};

/** Client-side hints per step (never a substitute for the server's answer). */
export function stepProblems(input: WizardInput): Record<number, string[]> {
  const problems: Record<number, string[]> = { 0: [], 1: [], 2: [], 3: [], 4: [] };
  if (!input.name.trim()) problems[0]!.push('Informe o nome da lotérica.');
  if (input.terminals.some((row) => !row.name.trim()))
    problems[1]!.push('Cada terminal precisa de um nome.');
  if (duplicates(input.terminals.flatMap((row) => [row.name, row.pairedTabName]).filter(Boolean)))
    problems[1]!.push('Os nomes de terminais e contas fiado devem ser diferentes entre si.');
  if (input.products.some((row) => !row.trim()))
    problems[2]!.push('Cada produto precisa de um nome.');
  if (duplicates(input.products)) problems[2]!.push('Há produtos com o mesmo nome.');
  if (input.operators.some((row) => !row.name.trim()))
    problems[3]!.push('Cada operador precisa de um nome.');
  if (duplicates(input.operators.map((row) => row.name)))
    problems[3]!.push('Há operadores com o mesmo nome.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.ownerEmail.trim()))
    problems[4]!.push('Informe um e-mail válido para o responsável.');
  return problems;
}
