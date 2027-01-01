import { IdentitySheet } from '@/components/entry/identity-sheet';
import { CompanyContact } from '@/components/account/company-contact';
import { PublicLinks } from '@/components/account/public-links';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Política de privacidade · Lotero' };

export default function Page() {
  return (
    <IdentitySheet title="Política de privacidade" wide>
      <div className="flex flex-col gap-stack-lg type-body">
        <section>
          <h2 className="type-section-title">Sua conta</h2>
          <p>
            O Lotero usa nome, e-mail, convites e vínculos com filiais para identificar você e
            limitar seu acesso. Guardamos uma versão protegida da senha. Quando você escolhe o
            Google, verificamos a identidade e o e-mail e guardamos o identificador da conta Google
            vinculada. Mantemos esses dados de acesso até a exclusão da conta. O serviço de e-mail
            recebe o endereço e o conteúdo para entregar convites, links de recuperação e
            confirmações.
          </p>
        </section>
        <section>
          <h2 className="type-section-title">Trabalho e atendimento</h2>
          <p>
            A lotérica registra funcionários, ponto, horas, pagamentos, movimentações, fechamentos,
            conferências e extratos bancários. Também pode cadastrar clientes com nome, CPF,
            telefones, endereço, e-mail e observações para identificar transações e acompanhar
            dívidas e pagamentos. Nome, CNPJ e contatos identificam a filial.
          </p>
          <p>
            Quem opera o caixa vê os dados necessários ao atendimento e ao próprio turno. Gerentes e
            administradores têm acesso aos registros e relatórios da filial conforme o perfil. A
            equipe de plataforma acompanha a abertura de filiais e os convites iniciais. Esse papel
            por si só não dá acesso às finanças da filial.
          </p>
        </section>
        <section>
          <h2 className="type-section-title">Dispositivo e segurança</h2>
          <p>
            Cookies mantêm a sessão no navegador. O aplicativo móvel guarda credenciais de sessão no
            armazenamento seguro. Preferências, rascunhos e operações sem resposta podem ficar no
            dispositivo até a conclusão, o descarte ou a limpeza dos dados locais. Antes de excluir
            a conta, confira as operações em todos os dispositivos. Neste navegador, uma operação
            sem resultado confirmado impede a exclusão. Quando confirmamos a exclusão, limpamos os
            rascunhos e registros de operações desta conta neste navegador. Nos demais dispositivos,
            limpe os dados locais. Em um dispositivo compartilhado, saia da conta ao terminar.
          </p>
          <p>
            Usamos o endereço de rede para limitar tentativas. Contadores protegidos por hash
            expiram e são removidos periodicamente. A renovação vale por até sete dias por
            credencial. Por padrão, o link de recuperação vale por 30 minutos e o convite por 72
            horas. O desafio do Google vale por cinco minutos. Registros de sessão, desafios, links
            de recuperação e convites podem permanecer após vencerem. A exclusão remove as
            credenciais e tira seu endereço dos convites. Registros técnicos da fila de envio de
            e-mail não guardam senha, token, link ou conteúdo e são removidos automaticamente após
            24 horas (envios concluídos ou cancelados) ou 7 dias (falhas).
          </p>
        </section>
        <section>
          <h2 className="type-section-title">Exclusão e prazos</h2>
          <p>
            Em Minha conta, escolha Excluir conta. Confirme com a senha ou, se não houver senha, com
            o Google. Apagamos os dados de acesso, encerramos as sessões e registramos a confirmação
            de exclusão na fila de envio. Quando o envio de e-mail está habilitado, o endereço
            excluído fica guardado temporariamente na fila apenas até a confirmação ser entregue ou
            até o limite de 60 minutos, sendo apagado em seguida. Mantemos um identificador interno
            e o resumo protegido do comprovante para preservar o histórico e permitir a verificação,
            sem prazo automático de remoção. Para evitar lançamentos duplicados, o servidor também
            guarda respostas de operações financeiras, normalmente por 24 a 48 horas.
          </p>
          <p>
            O cadastro do funcionário, os registros financeiros, de clientes, de trabalho e de
            auditoria pertencem à lotérica. Continuam disponíveis para conferência e prestação de
            contas, sem prazo automático de exclusão. A exclusão da conta não apaga textos livres,
            arquivos exportados nem mensagens recebidas.
          </p>
          <p>
            Cópias de segurança criptografadas podem conter dados anteriores. A rotina local remove
            cópias antigas após o prazo configurado, por padrão 30 dias. A retenção remota depende
            da configuração do armazenamento. Não há limpeza individual dentro de uma cópia.
          </p>
        </section>
        <section>
          <h2 className="type-section-title">Erros e serviços previstos</h2>
          <p>
            Registros técnicos ajudam a localizar falhas. Quando habilitado, o relatório da web
            envia categoria do erro, horário, ambiente e versão. A API pode incluir método, caminho,
            identificador da requisição, tipo de erro e mensagem com filtros para dados sensíveis.
            Os registros locais giram conforme o tamanho. Os prazos de relatórios externos e de
            entrega de e-mail dependem do serviço contratado.
          </p>
          <p>
            O plano de hospedagem prevê Hostinger para o servidor, Registro.br para o domínio,
            Cloudflare para DNS e cópias remotas no R2, Resend para e-mails, Sentry para erros e
            UptimeRobot para disponibilidade. O plano também prevê banco PostgreSQL gerenciado e
            GitHub Actions para testar e publicar versões.
          </p>
        </section>
        <section>
          <h2 className="type-section-title">Dúvidas sobre seus dados</h2>
          <p>
            Para solicitar acesso, correção ou informações sobre retenção, escreva para o contato
            abaixo. Para registros da filial, indique a lotérica. Não envie senha, código ou link de
            acesso.
          </p>
        </section>
        <CompanyContact />
        <PublicLinks current="privacidade" />
      </div>
    </IdentitySheet>
  );
}
