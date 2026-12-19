import { IdentitySheet } from '@/components/entry/identity-sheet';
import { ResetPassword } from '@/components/account/reset-password';

// The capability lives in the fragment, which never reaches a server; no referrer leaves the page.
export const metadata = { referrer: 'no-referrer' as const };

export default function ResetPage() {
  return (
    <IdentitySheet title="Definir nova senha">
      <ResetPassword />
    </IdentitySheet>
  );
}
