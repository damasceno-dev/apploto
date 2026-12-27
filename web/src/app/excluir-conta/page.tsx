import { PublicLinks } from '@/components/account/public-links';
import { IdentitySheet } from '@/components/entry/identity-sheet';
import { DeletionTerms } from '@/components/account/deletion-terms';
import { ButtonLink } from '@/components/ui/button';

export default function Page() {
  return (
    <IdentitySheet title="Excluir sua conta do Lotero" wide>
      <p>
        Você pode excluir sua conta por aqui, mesmo sem o aplicativo. Entre, confirme sua senha ou
        sua identidade com o Google e confirme a exclusão definitiva.
      </p>
      <DeletionTerms />
      <div className="flex flex-wrap gap-stack-sm">
        <ButtonLink prefetch={false} href={'/conta/excluir' as never}>
          Acessar minha conta
        </ButtonLink>
        <ButtonLink variant="text" href="/entrar">
          Entrar
        </ButtonLink>
      </div>
      <PublicLinks current="excluir-conta" />
    </IdentitySheet>
  );
}
