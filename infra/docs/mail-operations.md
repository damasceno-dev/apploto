# Quando um e-mail de segurança não chega

Este guia descreve o que o responsável pela lotérica e o suporte devem verificar quando um convite, um link de redefinição de senha ou uma confirmação de exclusão de conta não chega à caixa de entrada.

## 1. O que conferir primeiro no aplicativo

- **Convites da filial (`Gestão → Membros`) e convite inicial (`Plataforma`):** observe o selo da coluna **Envio**:
  - **Envio pendente:** o sistema gravou o envio no banco e continua tentando automaticamente em segundo plano (até 6 tentativas com intervalos crescentes: imediato, 5 s, 15 s, 45 s, 135 s e 300 s — janela total de ~8 minutos, suficiente para atravessar reinícios de deploy e oscilações curtas do provedor). Aguarde alguns instantes e atualize a tela.
  - **Enviado ao servidor de e-mail:** o servidor SMTP (ex.: Resend) respondeu `250 OK`. Isso confirma entrega ao provedor, não chegada na caixa de entrada. Peça à pessoa para conferir spam/lixo eletrônico e valide se o domínio remetente está com SPF/DKIM/DMARC corretos no provedor.
  - **Falha no envio:** as tentativas automáticas encerraram (ou houve rejeição definitiva `5xx` ou perda da resposta SMTP após o envio). Depois de verificar o provedor/saúde abaixo, use **Reenviar** para emitir um novo link.
- **Redefinir senha (`Esqueci minha senha`):** por segurança contra descoberta de contas, a tela sempre responde da mesma forma. Se o e-mail não chegar após alguns minutos e o provedor estiver normal, solicite novamente após o intervalo de espera (60 segundos por padrão).
- **Confirmação de exclusão de conta:** o endereço excluído fica guardado temporariamente na fila apenas até a confirmação ser entregue ou até o limite de **60 minutos** (`SecurityMailDelivery:DeletionConfirmationRetentionMinutes`), sendo apagado em seguida. A pessoa ainda pode conferir se a exclusão concluiu pelo comprovante em `/excluir-conta` (`POST /user/deletion-receipt`).

## 2. Saúde do serviço (`/health/ready` vs `/app/mail-status`)

Por segurança contra descoberta de contas durante quedas ou rejeições do provedor SMTP, a rota pública `GET /health/ready` verifica **apenas** a conectividade com o banco de dados (`{"status":"Healthy","checks":{"database":"Healthy"}}`) e nunca altera resposta conforme o estado da fila de e-mails.

A saúde da fila de e-mails de segurança (`saude=Healthy` ou `saude=Degraded`), as contagens agregadas (habilitado, pendentes, enviando, falhas recentes nas últimas 24 horas por padrão em `SecurityMailDelivery:DegradedFailureWindowHours`, falhas retidas de 7 dias por tipo) e os últimos 20 envios que falharam (somente identificador do job, tipo, tentativas, código de erro, horário e `InvitationId`, sem nenhum e-mail) são consultados exclusivamente pela linha de comando operacional interna:

```sh
docker compose --env-file /caminho/da/instalacao.env -f infra/docker-compose.prod.yml \
  exec -T api /app/mail-status
```

*(Em ambiente local/desenvolvimento, use `dotnet run --project server/server.Cli -- mail-status --environment Development --connection-env LOTO_DB_CONNECTION`.)*

`saude` muda para `Degraded` quando existem falhas recentes dentro da janela configurada (24 h padrão) ou envios aguardando há mais de 2 minutos (`SecurityMailDelivery:DegradedPendingAgeSeconds`), voltando automaticamente a `Healthy` após 24 h sem novas falhas (mantendo o histórico de 7 dias visível).

## 3. Códigos de erro (`LastErrorCode`)

| Código | Significado | Ação recomendada |
| --- | --- | --- |
| `SMTP_CONNECT_FAILED` | Falha de rede/DNS/porta antes do SMTP aceitar a mensagem (retentado automaticamente). | Conferir `SERVER_SECURITY_MAIL_HOST`, porta, firewall de saída e status do Resend. |
| `SMTP_TLS_FAILED` | Falha na negociação STARTTLS ou certificado inválido. | Verificar porta TLS (587) e certificado do provedor SMTP. |
| `SMTP_AUTH_FAILED` | Usuário ou senha SMTP recusados pelo provedor. | Conferir `SERVER_SECURITY_MAIL_USERNAME` e o segredo `SERVER_SECURITY_MAIL_PASSWORD`. |
| `SMTP_TIMEOUT` | Tempo limite excedido antes da aceitação. | Verificar conectividade de saída e latência do provedor. |
| `SMTP_CONNECTION_DROPPED` | Conexão SMTP caiu antes do comando `DATA` (durante `MAIL FROM`/`RCPT TO`; retentado automaticamente). | Conferir estabilidade de rede/provedor caso se repita até esgotar tentativas. |
| `SMTP_TEMPORARY_ERROR` | Erro temporário `4xx` do provedor SMTP (retentado até `MaxAttempts`). | Conferir limites de envio/quota no Resend e reenviar convites que pararam. |
| `SMTP_PERMANENT_ERROR` | Rejeição definitiva `5xx` (ex.: endereço inexistente ou remetente bloqueado); para imediatamente. | Conferir o endereço digitado e a verificação do domínio remetente no Resend. |
| `SMTP_OUTCOME_UNKNOWN` | Conexão perdida após o envio de `DATA` antes da confirmação `250 OK`. **Não há retentativa automática** para não duplicar o e-mail nem invalidar um link que o provedor já aceitou. | Perguntar ao destinatário se o e-mail chegou (o link enviado continua válido); se não chegou, usar **Reenviar** ou pedir nova redefinição de senha. |
| `WORKER_LEASE_EXPIRED` | O processo da API foi interrompido bruscamente depois de iniciar a submissão SMTP (resultado desconhecido; não repete automaticamente). | Mesmo procedimento de `SMTP_OUTCOME_UNKNOWN`. |
| `EXPIRED` | A validade do link (ou o limite de 60 min do endereço na exclusão) venceu antes do SMTP aceitar. | Emitir novo convite ou nova solicitação de redefinição de senha. |
| `MAIL_DISABLED` | `SecurityMail:Enabled` estava desligado. | Ativar `SERVER_SECURITY_MAIL_ENABLED=true` e configurar o provedor. |
| `RESTORE_SUPPRESSED` | Envio pendente cancelado automaticamente ao restaurar um backup (`restore-db.sh`). | Comportamento esperado em restaurações para evitar reenvios antigos. |
| `ROLLBACK_USER_DELETED` | Envio pendente de redefinição/convite cancelado automaticamente no rollback porque a conta foi excluída após o backup pré-deploy. | Comportamento esperado para não enviar e-mail a quem já excluiu a conta. |

## 4. Logs da API e painel do provedor

- **Logs da API:** filtre pelas mensagens estruturadas da fila (nunca contêm endereços de e-mail nem links):
  ```sh
  docker compose --env-file /caminho/da/instalacao.env -f infra/docker-compose.prod.yml \
    logs --tail 200 api | grep -i "SecurityMail"
  ```
- **Painel do provedor (Resend):** confira domínio verificado, DNS (SPF/DKIM/DMARC), bounces, supressões e limite diário/mensal.

## 5. Deploy, rollback, backup e restauração com mensagens aguardando

- **Deploy (`infra/scripts/deploy.sh`):** os envios aguardando no PostgreSQL (`SecurityMailJobs`) sobrevivem à parada de ~35 s do deploy e são retomados automaticamente assim que a nova API sobe e o SMTP responde.
- **Backup e restauração (`backup-db.sh` / `restore-db.sh`):** por padrão, `restore-db.sh` cancela todos os envios pendentes (`RESTORE_SUPPRESSED`), marca convites que ainda estavam pendentes como `Falha no envio` (para o administrador poder reenviar conscientemente) e apaga qualquer endereço temporário de exclusão na cópia restaurada, para que uma restauração de conferência ou recuperação nunca reenvie e-mails antigos nem envie para alguém excluído depois do backup. Para preservar conscientemente envios pendentes em uma restauração específica, passe `--keep-pending-mail`.
- **Rollback (`infra/scripts/rollback.sh`):** por padrão, o rollback preserva os envios pendentes do backup pré-migração (`--keep-pending-mail`) para não perder mensagens que aguardavam enquanto o provedor estava fora durante um deploy interrompido, **exceto** envios de redefinição ou convite pertencentes a contas excluídas no banco atual entre o deploy e o rollback (cancelados automaticamente com `ROLLBACK_USER_DELETED` antes da troca de banco). Se o SMTP esteve ativo e já entregou mensagens entre o deploy e o rollback, execute o rollback com `--cancel-pending-mail`.
- **Limpeza automática:** registros concluídos ou cancelados são removidos após 24 horas e registros com falha após 7 dias, evitando crescimento ilimitado do banco; os logs dos containers giram automaticamente (`10m × 4` arquivos por serviço).
