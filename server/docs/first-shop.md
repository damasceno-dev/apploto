# Primeiro dia da lotérica no Lotero — saindo do Access

Guia para a pessoa dona ou gerente da lotérica. Não é preciso saber programar. Os tempos abaixo foram medidos num ensaio com a exportação real de uma lotérica e com a exportação sintética de exemplo; use-os como ordem de grandeza.

Tempos medidos: no ensaio real, o servidor recebeu a exportação em menos de 4 s, salvou as decisões em 2 a 6 s, gerou a prévia em 7 a 13 s e confirmou em 7 s. O tempo que conta é o seu: associar os cadastros (clientes e contas; tipos e produtos vêm sugeridos), tomar as decisões de grupo (fiado e cheques) e encerrar o restante. Conte com uma manhã, sem pressa, mais o tempo de responder às perguntas da seção 6.

## 1. Uma semana antes

1. **Responda às perguntas da seção 6.** Sem essas respostas a implantação ainda funciona, mas o que não tiver resposta fica guardado só como evidência e não vira saldo.
2. **Cadastre a filial no Lotero**: um caixa para cada terminal do Access (com conta de fiado, se o caixa vende fiado), um cofre, os operadores e os clientes de fiado. Em *Gestão → Cadastros → Implantação da filial*, o bloco *Preparar a filial* cria o que falta.
3. **Libere cada operador no caixa em que ele trabalha** (*Liberação de acesso*). A importação nunca dá acesso a ninguém.
4. **Combine com o suporte** quem vai gerar a exportação do Access e fazer a cópia de segurança do Lotero na hora da confirmação (seção 5).

## 2. O que exportar e quando parar de usar o Access

- **Último dia no Access:** faça a conferência do caixa como sempre e salve. Depois disso, **ninguém digita mais nada no Access**. Guarde uma cópia do arquivo `.accdb` desse momento e não abra mais essa cópia para editar.
- **A exportação** é a pasta `tables` com os arquivos CSV do Access: 19 arquivos na versão Mestre 1.5.0 (UTF-8) ou 13 na versão Windows antiga (CP1252). O suporte gera essa pasta com a ferramenta de exportação, só leitura. Não envie o arquivo `.accdb`, arquivos compactados nem consultas.
- **Não renomeie nem abra os CSV no Excel** antes de enviar: o Excel muda datas e números. Se precisar olhar, faça uma cópia.
- Se algum arquivo for recusado, a mensagem diz qual arquivo, qual linha e o que está errado. Gere a exportação de novo; não corrija o arquivo à mão.

## 3. O dia da implantação, passo a passo

Tudo acontece em *Gestão → Cadastros → Implantação da filial*. Nada mexe em dinheiro até o último passo; até lá você pode parar, sair e voltar, e o trabalho fica salvo (no servidor ao *Salvar mapeamento*; no navegador, como rascunho, enquanto não salva).

| Passo | O que fazer | Tempo medido |
|---|---|---|
| 1 | Escolha a versão da exportação e a codificação, selecione **todos** os CSV da pasta `tables` e clique em *Enviar para revisão*. | menos de 4 s no servidor |
| 2 | **Associe os cadastros** (abra cada registro de *Contas*, *Clientes*, *Tipos* e *Produtos*): cada terminal do Access → um caixa; cada conta *Fiado* → a conta de fiado do caixa (a ligação do Access aparece como sugestão); cada cliente → o cliente cadastrado. Em *Bloqueio do Access* (registro `TblConfiguracao`), escolha *Confirmar bloqueio legado*, digite a mesma data de fechamento que aparece no registro e marque a confirmação de integridade. | o mais demorado do dia |
| 3 | Clique em **Aplicar sugestões ao rascunho**. O servidor sugere os tipos e produtos padrão, a ligação Fiado→caixa do Access e os campos do Access que não têm efeito (diferença, totais). Vendas e pagamentos de fiado, o turno de cada caixa e o valor certo dos números que o Access gravou com arredondamento binário (por exemplo `35.299999999999997` → 35,30) entram quando você decide o grupo. Confira antes de salvar. | instantâneo |
| 4 | Em **Decidir por grupo**, decida grupos inteiros de uma vez (mesma conta e mesmo tipo, ou mesmo caixa para as contagens). Cada grupo mostra quantos registros tem, quantos já têm decisão e quantos ainda bloqueiam. Use *Filtrar grupos* para achar um grupo pelo nome da conta, do tipo ou do produto, e *A partir de* / *Até* para decidir só um período. Para cheques, escolha o cofre em *Conta de destino*. Para contagens, *Turno contado* leva a contagem, o relatório e as taxas daquele caixa juntos; cada dia contado recebe o número do turno em ordem de data (1, 2, 3…), automaticamente. | poucas decisões |
| 5 | Em **Encerrar o restante sem decisão**, guarde como evidência tudo o que não vai virar saldo, com um motivo. | 1 decisão |
| 6 | **Salvar mapeamento** e depois **Gerar prévia**. Se o servidor recusar, a mensagem diz qual registro e o que falta (por exemplo *Tipo nº 3 (TblTipoCategoria): escolha o destino (tipo).*); corrija e salve de novo, nada foi gravado. | 2–6 s para salvar e 7–13 s para a prévia |
| 7 | Leia **O que ainda bloqueia**: cada linha diz quantos registros e o que falta. *Mostrar estes registros* abre só esses; *Mostrar mais pendências* traz as seguintes. Corrija, salve e gere a prévia de novo até aparecer *Nada bloqueia a ativação desta prévia*. | depende das respostas |
| 8 | Faça a cópia de segurança (seção 5), marque *Revisei esta versão…* e clique em **Confirmar ativação desta versão**. | 7 s |

### O que normalmente entra e o que fica como evidência

- **Entra:** clientes e o fiado de cada um; cheques que **ainda estão em mãos**; a última contagem de cada caixa (para abrir o primeiro turno), quando a lotérica confirma quem estava no caixa naquele dia e o horário; a data de bloqueio do Access.
- **Fica como evidência:** movimento antigo dos caixas sem custódia confirmada, depósitos, despesas, ponto e itens mensais sem ano. Evidência não some: fica registrada na importação e pode ser consultada.
- **Cheques:** importe como *Cheque inicial* só os que estão fisicamente no cofre. No ensaio, quase todos os cheques "sem pagamento" do Access já estavam vencidos na data da exportação: o Access não marcava o depósito. Cheque já depositado não é cheque em aberto.
- **Fiado:** importe as vendas (*Dívida fiado histórica*) e os pagamentos (*Lançamento histórico*) do Access, ou registre um saldo inicial confirmado por cliente em *Obrigações anteriores*. Não faça os dois para o mesmo cliente: o Lotero recusa.

## 4. O que conferir antes de confirmar

1. **O que ainda bloqueia** está vazio.
2. **Obrigações e destinos desta prévia:** a quantidade e o total de cheques iniciais batem com os cheques que estão no cofre.
3. **Comparação por caixa e dia:** os dias "diferentes" aparecem primeiro; *Mostrar mais dias* traz todos, e *Baixar destinos revisados desta prévia* guarda a prévia inteira, com todos os dias. Diferença entre o Access e o aplicativo num dia importado precisa ter explicação (lançamento editado depois, linha positiva no caixa, fiado lançado no caixa). Dia "sem comparação" quer dizer que falta evidência, não que está certo.
4. Depois de confirmar, em *Relatórios → Fiado*, o total devido por cliente bate com a sua lista; em *Relatórios → Cheques em aberto*, a quantidade e o total batem com o cofre.
5. No primeiro turno de cada caixa, a abertura proposta é a última contagem importada (ou a contagem inicial feita à mão). Se não bater com o que está no caixa, use *Abertura diferente* e explique.

## 5. Como voltar para o Access, e até quando

- **Antes de confirmar** nada operacional foi gravado: basta não confirmar. Pode voltar a usar o Access normalmente (desde que ninguém tenha digitado nele enquanto isso, o que exigiria exportar de novo).
- **Confirmar é uma única vez por filial.** O que a importação criou fica guardado como evidência e não pode ser editado nem cancelado pelos comandos manuais.
- **Para desfazer a confirmação**, o suporte restaura a cópia de segurança do banco feita *imediatamente antes* de confirmar. A restauração volta o **banco inteiro** àquele momento: apaga tudo o que foi gravado depois da cópia, nesta filial e em qualquer outra filial do mesmo servidor. O ensaio provou, num banco de teste: depois da restauração a importação volta a *Prévia válida para confirmação*, sem nenhum saldo importado; a confirmação antiga é recusada (o banco restaurado é outro estado); uma nova prévia, conferida, é confirmada uma única vez.
- **Por isso, congele as gravações:** combine com o suporte um intervalo em que ninguém usa o Lotero (nenhuma filial do servidor), faça a cópia, confirme e faça as conferências da seção 4 logo em seguida, ainda com tudo parado. A decisão de restaurar é do suporte, junto com a lotérica.
- **Até quando:** só enquanto nada foi gravado depois da cópia — nem turno, nem recebimento de fiado, nem movimento de cheque, nem qualquer registro de outra filial. Depois da primeira gravação, não restaure: continue no Lotero e corrija com as operações normais (estorno, abertura diferente, saldo de fiado, devolução de cheque). Voltar ao Access depois disso exige redigitar no Access tudo o que aconteceu no Lotero.
- Guarde a cópia do `.accdb` do último dia e a pasta `tables` em local seguro: elas são a prova do que existia no Access.

## 6. Perguntas que só a lotérica responde

O suporte levanta as quantidades, datas e totais na exportação da própria lotérica e entrega à parte; eles nunca entram neste guia.

1. **Quem estava com cada caixa no último dia contado, e em que horário?** Com a resposta, a última contagem de cada caixa entra e abre o primeiro turno. Sem ela, o movimento dos caixas fica como evidência e o caixa é contado à mão na implantação.
2. **Quais cheques ainda estão no cofre?** O Access pode mostrar como "sem pagamento" um cheque já depositado, porque o depósito nem sempre era marcado. Importe só os que estão em mãos. Se uma parcela apontar para uma primeira parcela que não está na exportação, confirme as parcelas e, se ainda estiverem em mãos, registre-as em *Obrigações anteriores*.
3. **Qual é o saldo fiado confirmado dos clientes com crédito?** Um cliente pode aparecer com crédito porque a dívida é anterior ao começo do fiado por cliente no Access, ou porque um pagamento foi lançado no cliente errado. Para os clientes sem explicação, informe o saldo confirmado; o Lotero não soma saldo inicial e histórico para o mesmo cliente na mesma conta.
4. **A quem pertencem os lançamentos de fiado sem cliente**, se houver?
5. **As vendas fiado lançadas direto no caixa** devem entrar na conta fiado do cliente? Hoje ficam como evidência; o Lotero não cria contrapartida de caixa para o passado.
6. **Os depósitos em dinheiro** (tipo 3) foram para o cofre ou direto para o banco? No Lotero, *Depósito Dinheiro* é a operação do cofre e não recebe histórico; se for importar, crie um tipo comum para esse histórico.
7. **Dias com diferença salva que não bate com os lançamentos atuais**, ou com lançamento editado depois da conferência: conferir no papel, se houver.
8. **Data de bloqueio do Access**: antes de exportar, grave como data de fechamento o último dia usado no Access; assim todo o histórico importado entra bloqueado e o primeiro mês no Lotero pode ser bloqueado normalmente. Importe **antes** de abrir qualquer turno ou fazer qualquer lançamento no Lotero: se a data de fechamento cobrir algo já feito no Lotero, a prévia bloqueia e explica.
9. **Pessoas**: qual pessoa é cada usuário do Access, e de que ano são os itens mensais que têm mês mas não têm ano? Sem resposta, ficam como evidência.

Na exportação Windows antiga valem as mesmas perguntas. Se um parcelamento de cheque tiver parcelas com clientes diferentes, escolha em cada parcela o cliente certo, ou o Lotero não junta o parcelamento.

## 7. A primeira semana

1. **Primeiro turno:** o operador abre o caixa em *Meu turno → Conferir abertura e iniciar*. A abertura proposta vem da última contagem importada daquele caixa (ou da contagem inicial feita à mão).
2. **Cliente pagando dívida antiga:** *Clientes → (cliente) → Receber pagamento*, escolhendo a conta de fiado e como pagou. O saldo cai na hora.
3. **Cheque importado:** depósito, devolução e conversão em fiado funcionam como qualquer cheque (*Cheques*).
4. **Primeiro fechamento:** contar, *Conferir*, *Enviar para aprovação*; outra pessoa com perfil de gestão aprova.
5. **Primeiro mês:** depois de aprovar todos os fechamentos do mês, *Bloquear mês* em *Relatórios*.
6. **Relatórios:** fiado e cheques em aberto continuam iguais ao que foi importado, mais o movimento da semana.

## Para o suporte

- Exportação: `exportMestre/tools/export_mestre.sh <arquivo.accdb> <pasta-nova>` (só leitura). Comparação privada antes do dia: `dotnet run --project server/server.Cli -- access-replay <pasta>/tables mestre-1.5.0 utf-8-sig <pasta-privada-nova> [mapeamento.json]` (veja [go-live.md](go-live.md)). Nunca coloque a exportação real no repositório, em capturas de tela ou em registros.
- Exportação de exemplo para treinar: `python3 server/tools/access_import/synthetic.py <pasta-nova>/tables`.
- Cópia antes da confirmação: `pg_dump -Fc` do banco, com as gravações congeladas, imediatamente antes de *Confirmar ativação*; restauração com `pg_restore --clean --if-exists --single-transaction` só se nada foi gravado depois da cópia em nenhuma filial do banco. Restaurar com gravações posteriores não foi ensaiado e não é suportado.
