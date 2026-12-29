export function DeletionTerms() {
  return (
    <div className="flex flex-col gap-stack-md type-body">
      <section>
        <h2 className="type-section-title">O que será apagado</h2>
        <p>
          O Lotero apaga seu nome e e-mail de acesso, a senha, os links de recuperação e o vínculo
          com o Google. Todas as sessões terminam e você perde o acesso a todas as filiais. Para
          voltar, você precisará de outro convite e de uma nova conta.
        </p>
      </section>
      <section>
        <h2 className="type-section-title">O que fica na lotérica</h2>
        <p>
          Para conferir o caixa e os pagamentos, a lotérica mantém o cadastro do funcionário com o
          nome, os fechamentos, as transações, as aprovações, as horas e os pagamentos. Onde havia
          apenas o nome de acesso, o histórico mostra “Conta excluída”.
        </p>
      </section>
      <section>
        <h2 className="type-section-title">Antes de excluir</h2>
        <p>
          Finalize seu turno ou passe o caixa e resolva as passagens pendentes. Se você for a única
          pessoa com perfil Admin, promova outra em Membros. Se for a única pessoa que opera a
          plataforma, peça ajuda ao suporte.
        </p>
      </section>
    </div>
  );
}
