import { notFound } from 'next/navigation';
import { requireIdentity } from '@/server/gate/guards';
import { AccountReturn } from '@/components/entry/account-return';
import { IdentitySheet } from '@/components/entry/identity-sheet';
import { ChangePassword } from '@/components/account/change-password';
import { DeleteAccount } from '@/components/account/delete-account';
import { googleProvider } from '@/server/account/google-provider';
import { Profile } from '@/components/account/profile';

/** Minha conta and Alterar senha: identity routes, with or without a branch session. */
export default async function AccountPage({
  params,
}: {
  readonly params: Promise<{ section?: string[] }>;
}) {
  await requireIdentity();
  const { section = [] } = await params;
  if (section.length === 1 && section[0] === 'excluir')
    return (
      <IdentitySheet title="Excluir conta" wide>
        <DeleteAccount google={googleProvider()} />
      </IdentitySheet>
    );
  if (section.length > 1 || (section.length === 1 && section[0] !== 'senha')) notFound();
  if (section[0] === 'senha')
    return (
      <IdentitySheet title="Alterar senha" wide>
        <ChangePassword />
      </IdentitySheet>
    );
  return (
    <IdentitySheet title="Minha conta" wide>
      <Profile />
      <div>
        <AccountReturn />
      </div>
    </IdentitySheet>
  );
}
