namespace server.CapacityTool;

public sealed record SyntheticShopOptions(
    int Seed = 20261225,
    DateOnly? AnchorDate = null,
    int BranchCount = 3,
    int CashboxesPerBranch = 4,
    int EmployeesPerBranch = 15,
    int ClientsPerBranch = 2000,
    int TargetBusinessDays = 600,
    int TransactionsPerShopPerDay = 150,
    string DefaultPassword = "Capacidade@2026!")
{
    public DateOnly EffectiveAnchorDate => AnchorDate ?? new DateOnly(2026, 12, 25);

    public IReadOnlyList<string> DescribeAssumptions() =>
    [
        $"Semente determinística: {Seed}; data-âncora fixa: {EffectiveAnchorDate:yyyy-MM-dd} (mesma semente produz exatamente os mesmos dados).",
        $"Estrutura: {BranchCount} lotéricas, {CashboxesPerBranch} caixas (Terminal + Conta Fiado pareada) por loja, 1 Cofre e 1 Conta Bancária por loja.",
        $"Pessoas e clientes: {EmployeesPerBranch} funcionários por loja (1 Admin, 2 Gerentes, {EmployeesPerBranch - 3} Operadores, sendo 2 inativos/históricos) e {ClientsPerBranch} clientes sintéticos por loja com CPF matematicamente válido (faixa sintética 900.xxx.xxx-xx).",
        $"Calendário: {TargetBusinessDays} dias úteis (segunda a sábado, excluindo feriados nacionais brasileiros de 2025–2026, ~2 anos completos) encerrando no último dia útil anterior à data-âncora.",
        $"Volume operacional: ~{TransactionsPerShopPerDay} transações por dia útil por loja (~{TransactionsPerShopPerDay * TargetBusinessDays * BranchCount:N0} no total), combinando movimentos comuns de caixa, vendas em cartão (crédito/débito), fiado (vendas + pagamentos em dinheiro e PIX), cheques avulsos e parcelados (planos de 3–6 parcelas), depósitos em cofre, efeitos de fechamento (Relatório do terminal, Tarifa Bolão, Tarifa Especial), ~2% cancelamentos e rascunhos/pendentes no mês aberto.",
        "Liquidações e bancos: 2 adquirentes de cartão por loja (Crédito D+2 útil, Débito D+1 útil), lotes de liquidação de cartão com evidência de taxa, depósitos de cheques com devoluções/reapresentações/conversões em fiado, e extratos bancários mensais importados e conciliados (recebimentos confirmados).",
        "Ponto, folha e sorteios: registros de ponto diários com 2 turnos e intervalo de almoço, banco de horas com abertura e ajustes mensais, regras de comissão vigentes por período (com alteração de alíquota em 2026-01-01 de 18,5% para 20,0%), itens mensais de pagamento/desconto com política e 8 sorteios especiais por loja com alocações.",
        "Fechamento de meses: todos os 23 meses encerrados anteriores ao mês da data-âncora têm todos os caixas aprovados, zero rascunhos e mês travado (LockDate no último dia do mês anterior); o mês corrente permanece aberto com sessões aprovadas, enviadas, rejeitadas e em rascunho."
    ];
}

public sealed record SyntheticUserCredential(
    string Role,
    string Name,
    string Email,
    string Password,
    Guid UserId,
    Guid BranchId,
    Guid? OperatorId);

public sealed record SyntheticBranchSummary(
    Guid BranchId,
    string Name,
    IReadOnlyList<Guid> TerminalAccountIds,
    IReadOnlyList<Guid> TabAccountIds,
    Guid SafeAccountId,
    Guid BankAccountId,
    IReadOnlyList<Guid> OperatorIds,
    IReadOnlyList<Guid> SampleClientIds,
    Guid SampleDailyCloseId,
    Guid SampleOpenDailyCloseId,
    Guid SampleTransactionId,
    Guid SampleChequeOriginId,
    Guid SampleChequeTransactionId,
    Guid SampleCardBatchReceiptId,
    Guid SampleBankStatementImportId,
    Guid SampleTimeEntryId,
    Guid SamplePayCategoryId,
    Guid SampleSpecialDrawId,
    DateOnly FirstBusinessDay,
    DateOnly LastBusinessDay,
    DateOnly LockedThrough,
    IReadOnlyList<SyntheticUserCredential> Credentials);

public sealed record SyntheticSeedSummary(
    int Seed,
    DateOnly AnchorDate,
    double ElapsedSeconds,
    string CanonicalDigestSha256,
    IReadOnlyList<string> Assumptions,
    Dictionary<string, long> TableRowCounts,
    IReadOnlyList<SyntheticBranchSummary> Branches);
