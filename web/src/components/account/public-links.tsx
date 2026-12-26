import { ButtonLink } from '@/components/ui/button';

export function PublicLinks({
  current,
}: {
  current?: 'privacidade' | 'suporte' | 'excluir-conta' | 'conta';
}) {
  return (
    <nav
      aria-label="Informações do Lotero"
      className="flex flex-wrap gap-stack-sm border-t border-border-default pt-4"
    >
      {current !== 'privacidade' ? (
        <ButtonLink variant="text" href="/privacidade">
          Privacidade
        </ButtonLink>
      ) : null}
      {current !== 'suporte' ? (
        <ButtonLink variant="text" href="/suporte">
          Suporte
        </ButtonLink>
      ) : null}
      {current !== 'excluir-conta' && current !== 'conta' ? (
        <ButtonLink variant="text" href="/excluir-conta">
          Excluir conta
        </ButtonLink>
      ) : null}
      {current === 'privacidade' || current === 'suporte' ? (
        <ButtonLink variant="text" href="/entrar">
          Entrar
        </ButtonLink>
      ) : null}
    </nav>
  );
}
