# Primeiro dia da lotérica

## Antes de convidar a equipe

O responsável contrata o servidor, registra o domínio e libera os endereços do aplicativo e da API no DNS. Use somente registros A sem proxy, inclusive após ativar o HTTPS. Valide o remetente de e-mail e o envio com TLS. Prepare o armazenamento externo dos backups, guarde a chave de recuperação separadamente e configure os alertas de disponibilidade e erros. Combine com o suporte uma restauração de teste antes de usar dados reais.

O suporte prepara o servidor, instala a versão aprovada e confirma HTTPS e a disponibilidade da API. Para o piloto, mantenha o Access até a validação da migração para o PostgreSQL gerenciado.

## Primeiro acesso

1. O suporte executa uma vez o comando abaixo na pasta do projeto, substituindo o arquivo, o nome e o e-mail. Use a mesma configuração da instalação.
2. A pessoa responsável pela plataforma abre o e-mail de ativação, define a senha e entra em **Plataforma → Nova lotérica**. Informe a lotérica, os terminais e suas contas de fiado, produtos e operadores. Confira o e-mail do responsável pela loja e selecione **Criar lotérica**.
3. O responsável pela loja abre o convite no próprio navegador e aceita com a conta do e-mail convidado. Em **Gestão → Operadores → Adicionar funcionário**, informe o nome, selecione apenas as contas necessárias e abra o convite. Preencha o e-mail, confira a função (por padrão, **Membro**) e use **Enviar convite**. O funcionário aceita o convite com a própria conta.

```sh
docker compose --env-file /caminho/da/instalacao.env -f infra/docker-compose.prod.yml \
  exec -T api /app/bootstrap-platform \
  --name 'Nome do operador da plataforma' --email 'operador@example.invalid' \
  --allow-production-bootstrap --execute
```

## Do início ao fechamento

1. Em **Gestão → Implantação da filial**, escolha o caixa e a data. Conte fisicamente os produtos, informe os valores e selecione **Registrar contagem inicial**.
2. O funcionário escolhe o caixa em **Operação**, confere a abertura proposta e inicia o turno. Confirme zero somente se o caixa estiver vazio. Registre uma transação e confira a confirmação antes de prosseguir.
3. No fechamento, conte de novo e preencha cada produto. Selecione **Conferir**, examine o resultado e use **Enviar para aprovação**. O gestor confere os movimentos e a contagem. Se estiverem corretos, seleciona **Aprovar**.
4. Peça ao suporte para salvar a cópia criptografada, verificar a cópia externa e restaurar em banco vazio separado. Confira a lotérica, o movimento e o fechamento aprovado na cópia. Guarde a data e o resultado do teste.

## Conferência pelo suporte

Na pasta do projeto, substitua o caminho e o nome do projeto Compose pelos da instalação. O comando faz o backup, restaura em um banco temporário, mostra até dez movimentos de fechamentos aprovados e remove a cópia.

```sh
infra/scripts/check-first-day.sh /caminho/da/instalacao.env loto-prod
```

Compare a lotérica, a data e o valor com o movimento registrado. Confira o horário de aprovação em UTC, a saúde de `/health/ready` (banco) e `/app/mail-status` (`saude=Healthy` sem falhas inesperadas), e confirme que a cópia restaurada mostra zero envios pendentes e zero endereços temporários (`Suprimidos na restauração` sem vazamento). Se a tabela vier vazia, os dados divergirem ou faltar a mensagem “Cópia de conferência removida”, peça ao suporte para investigar antes de liberar o uso.

Se algum convite, redefinição de senha ou confirmação de exclusão não chegar, siga o guia [Quando um e-mail de segurança não chega](mail-operations.md).
