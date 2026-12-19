import { IdentitySheet } from '@/components/entry/identity-sheet';
import { ForgotPassword } from '@/components/account/forgot-password';

export default function RecoveryPage() {
  return (
    <IdentitySheet title="Recuperar acesso">
      <ForgotPassword back={{ label: 'Voltar para entrar', href: '/entrar' }} />
    </IdentitySheet>
  );
}
