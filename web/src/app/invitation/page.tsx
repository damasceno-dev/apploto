import { IdentitySheet } from '@/components/entry/identity-sheet';
import { Invitation } from '@/components/account/invitation';
import { googleProvider } from '@/server/account/google-provider';

// The capability lives in the fragment, which never reaches a server; no referrer leaves the page.
export const metadata = { referrer: 'no-referrer' as const };

export default function InvitationPage() {
  return (
    <IdentitySheet title="Convite" wide>
      <Invitation google={googleProvider()} />
    </IdentitySheet>
  );
}
