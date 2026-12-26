// A one-shot explanation Login shows after a journey that ended the session or did not sign in
// (catalog: a password change or reset). Tab-scoped, no secret.
export const entryNoticeKey = 'loto-entry-notice';

export const entryNotices = Object.freeze({
  'account-cleanup':
    'Conta excluída. Não foi possível remover os dados locais. Limpe os dados deste site no navegador.',
  'account-deleted': 'Conta excluída. Todos os acessos foram encerrados.',
  'password-changed': 'Senha alterada. Entre novamente com a nova senha.',
  'password-defined': 'Senha definida. Entre com a nova senha.',
  'password-unconfirmed':
    'Não foi possível confirmar a alteração da senha. Entre com a senha que funciona agora.',
});

export type EntryNotice = keyof typeof entryNotices;

export function takeEntryNotice(): EntryNotice | null {
  try {
    const value = sessionStorage.getItem(entryNoticeKey);
    sessionStorage.removeItem(entryNoticeKey);
    return value !== null && Object.hasOwn(entryNotices, value) ? (value as EntryNotice) : null;
  } catch {
    return null;
  }
}

export function leaveEntryNotice(notice: EntryNotice) {
  try {
    sessionStorage.setItem(entryNoticeKey, notice);
  } catch {
    /* The notice is an explanation only. */
  }
}
