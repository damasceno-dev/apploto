import { IdentitySheet } from '@/components/entry/identity-sheet';
import { CompanyContact } from '@/components/account/company-contact';
import { PublicLinks } from '@/components/account/public-links';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Suporte · Lotero' };
export default function Page() {
  return (
    <IdentitySheet title="Suporte" wide>
      <section>
        <h2 className="type-section-title">Precisa entrar?</h2>
        <p>
          Em Entrar, escolha Esqueci minha senha. Se o convite venceu, peça outro ao administrador
          da filial.
        </p>
      </section>
      <section>
        <h2 className="type-section-title">Conta e dados pessoais</h2>
        <p>
          Para pedir acesso ou correção de dados, resolver um bloqueio de exclusão ou informar um
          erro, escreva para o contato abaixo. Descreva o que aconteceu e indique a filial, se
          necessário. Não envie senha, links de acesso, CPF nem dados de clientes.
        </p>
      </section>
      <CompanyContact />
      <PublicLinks current="suporte" />
    </IdentitySheet>
  );
}
