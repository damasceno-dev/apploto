using CommonTestUtilities.Requests;
using System.Net;
using Microsoft.EntityFrameworkCore;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities.Enums;
using server.Exceptions;
using Shouldly;
using WebApi.Test.Infrastructure;
using WebApi.Test.Sessions;
using Xunit;

namespace WebApi.Test.GoLive;

/// <summary>Shapes every real Access export has: lco_origem 0, net fiado, plans and the program's own fiado pairing.</summary>
[Collection(ServerApiCollection.Name)]
public class GoLiveControllerAccessShapeHappyPathTest(ServerWebApplicationFactory factory)
{
    private const string Accounts = "1,Caixa sintético,,,Terminal\n2,Caixa sintético_Fiado,,,Fiado\n";
    private const string Types = "2,Cliente,9\n3,Depósito Dinheiro,9\n15,Depósito Cheque,9\n23,Cliente,3\n";
    private const string Categories = "3,Entradas,Positivo\n9,Saídas,Negativo\n";
    private const string Ledger =
        "1,2026/11/02 0:00:00,100.00,9,2,Venda fiado sintética,1,2026/12/02 0:00:00,,2,Negativo,2,1,0,,2026/11/02 0:00:00\n" +
        "2,2026/11/03 0:00:00,30.00,3,23,Pagamento fiado sintético,1,2026/11/03 0:00:00,,2,Positivo,1,1,0,,2026/11/03 0:00:00\n" +
        "3,2026/11/03 0:00:00,250.00,9,15,Cheque sintético à vista,,2026/11/04 0:00:00,,1,Negativo,1,1,0,,2026/11/03 0:00:00\n" +
        "4,2026/11/04 0:00:00,300.00,9,15,CH PRE (1/2),1,2026/12/04 0:00:00,,1,Negativo,1,2,4,,2026/11/04 0:00:00\n" +
        "5,2026/11/04 0:00:00,300.00,9,15,CH PRE (2/2),1,2027/01/04 0:00:00,,1,Negativo,1,2,4,,2026/11/04 0:00:00\n";

    private static RequestGoLiveImportJson Source()
    {
        var request = RequestGoLiveImportJsonBuilder.BuildWindows();
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblContas", Accounts);
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblTipoCategoria", Types);
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblCategoria", Categories);
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblLancamentos", Ledger);
        return request;
    }

    [Fact]
    public async Task Origin_zero_rows_import_net_fiado_history_single_and_plan_cheques_without_inventing_a_plan()
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 Access default origin");
        var upload = await client.PostAuthAsync("/go-live/imports", Source(), day.Manager.Token, Guid.NewGuid().ToString());
        upload.StatusCode.ShouldBe(HttpStatusCode.OK, await upload.Content.ReadAsStringAsync());
        var import = await upload.ReadContentAsync<ResponseGoLiveImportJson>();
        var actor = day.MemberA.Operator!.Id;
        var cashboxTerminal = (await day.QueryAsync(db => db.Accounts.AsNoTracking().SingleAsync(x => x.Id == day.CashboxId))).TerminalId;
        RequestGoLiveResolutionJson Cheque(string id) => new()
        {
            Table = "TblLancamentos", SourceId = id, Action = "OpeningCheque", Reason = "Cheque sintético ainda em mãos",
            AccountId = day.SafeId, ClientId = id == "3" ? null : day.ClientId, OperatorId = actor,
            TransactionTypeId = day.SeededTypes["saidas.deposito-cheque"].Id
        };
        var mapping = new RequestGoLiveMappingJson
        {
            ExpectedRevision = 0,
            Resolutions = [
                // The source cashbox is mapped with its physical terminal; cheques still go to the cofre.
                new() { Table = "TblContas", SourceId = "1", Action = "Map", AccountId = day.CashboxId, TerminalId = cashboxTerminal, Reason = "Caixa sintético" },
                new() { Table = "TblLancamentos", SourceId = "1", Action = "ImportedDebt", Reason = "Venda fiado sintética", AccountId = day.TabId, ClientId = day.ClientId, OperatorId = actor, TransactionTypeId = day.FiadoSaleType.Id, HistoryComplete = true },
                new() { Table = "TblLancamentos", SourceId = "2", Action = "Transaction", Reason = "Pagamento fiado sintético", AccountId = day.TabId, ClientId = day.ClientId, OperatorId = actor, TransactionTypeId = day.SeededTypes["entradas.cliente"].Id, HistoryComplete = true },
                Cheque("3"), Cheque("4"), Cheque("5")]
        };
        var mapped = await client.PostAuthAsync($"/go-live/imports/{import.Id}/mapping", mapping, day.Manager.Token, Guid.NewGuid().ToString());
        mapped.StatusCode.ShouldBe(HttpStatusCode.OK, await mapped.Content.ReadAsStringAsync());
        var previewResponse = await client.PostAuthAsync($"/go-live/imports/{import.Id}/preview", new RequestGoLiveMappingJson { ExpectedRevision = 1 }, day.Manager.Token, Guid.NewGuid().ToString());
        var preview = await previewResponse.ReadContentAsync<ResponseGoLiveImportJson>();
        preview.Preview!.CanActivate.ShouldBeTrue(System.Text.Json.JsonSerializer.Serialize(preview.Preview.Issues));
        preview.Preview.OpeningPlan.Count.ShouldBe(2);
        preview.Preview.OpeningPlan.Single(x => x.Items.Count == 1).Items.Single().Value.ShouldBe(250m);
        preview.Preview.OpeningPlan.Single(x => x.Items.Count == 2).SourceReference.ShouldEndWith(":plan:4");
        var activated = await client.PostAuthAsync($"/go-live/imports/{import.Id}/activate", new RequestActivateGoLiveImportJson
        {
            DryRunVersion = preview.Preview.ToolVersion, MappingRevision = 1, PreviewId = preview.PreviewId!.Value,
            SourceDigest = preview.SourceDigest, TargetFingerprint = preview.TargetFingerprint!
        }, day.Manager.Token, Guid.NewGuid().ToString());
        activated.StatusCode.ShouldBe(HttpStatusCode.OK, await activated.Content.ReadAsStringAsync());
        var history = await day.QueryAsync(db => db.Transactions.AsNoTracking().Where(x => x.AccountId == day.TabId && x.ClientId == day.ClientId).ToListAsync());
        history.Count.ShouldBe(2);
        history.ShouldAllBe(x => x.OriginTransactionId == null);
        var statement = await client.GetAuthAsync($"/client/{day.ClientId}/fiado-statement", day.Manager.Token);
        statement.StatusCode.ShouldBe(HttpStatusCode.OK, await statement.Content.ReadAsStringAsync());
        (await statement.ReadContentAsync<ResponseClientFiadoStatementJson>()).ClosingBalance.ShouldBe(70m);
    }

    [Fact]
    public async Task Server_suggests_the_access_fiado_pairing_default_types_and_float_artifact_cents()
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 Access suggestions");
        var request = Source();
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblLancamentos", Ledger.Replace(",30.00,", ",30.100000000000001,"));
        var upload = await client.PostAuthAsync("/go-live/imports", request, day.Manager.Token, Guid.NewGuid().ToString());
        var import = await upload.ReadContentAsync<ResponseGoLiveImportJson>();
        import.Suggestions.Single(x => x.Table == "TblContas" && x.SourceId == "2").SourceTerminalId.ShouldBe("1");
        import.Suggestions.Single(x => x.Table == "TblTipoCategoria" && x.SourceId == "2").TransactionTypeId.ShouldBe(day.FiadoSaleType.Id);
        import.Suggestions.Single(x => x.Table == "TblTipoCategoria" && x.SourceId == "23").TransactionTypeId.ShouldBe(day.SeededTypes["entradas.cliente"].Id);
        var payment = import.Suggestions.Single(x => x.Table == "TblLancamentos" && x.SourceId == "2");
        payment.TargetValue.ShouldBe(30.10m);
        payment.Action.ShouldBe("Transaction");
        import.Suggestions.Single(x => x.Table == "TblLancamentos" && x.SourceId == "1").Action.ShouldBe("ImportedDebt");
        import.Suggestions.ShouldNotContain(x => x.Table == "TblLancamentos" && x.SourceId == "3");
        // Access tipo 3 is the system cofre deposit: explained, never proposed as a decision without a destination.
        var deposit = import.Suggestions.Single(x => x.Table == "TblTipoCategoria" && x.SourceId == "3");
        (deposit.Action, deposit.TransactionTypeId).ShouldBe((string.Empty, (Guid?)null));
    }

    [Fact]
    public async Task Refusals_name_the_file_line_record_and_missing_field()
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 precise refusals");
        var badHeader = Source();
        var ledger = badHeader.Files.Single(x => x.Name == "TblLancamentos.csv");
        ledger.Base64 = Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes("lco_id,lco_data\n1,2026/11/02 0:00:00\n"));
        var header = await client.PostAuthAsync("/go-live/imports", badHeader, day.Manager.Token, Guid.NewGuid().ToString());
        header.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await header.ReadContentAsync<TestResponseErrorJson>()).ErrorMessages.Single().ShouldBe(string.Format(ResourcesErrorMessages.GOLIVE_SOURCE_FILE_HEADER, "TblLancamentos.csv",
            "lco_id,lco_data,lco_valor,id_categoria,id_tipo,lco_descricao,id_cliente,lco_vencimento,lco_data_pagamento,id_conta,lco_sinal,lco_condicao,lco_forma_pagamento,lco_origem,lco_status,lco_dataRegistro"));
        var shortRow = Source();
        RequestGoLiveImportJsonBuilder.ReplaceTable(shortRow, "TblLancamentos", Ledger + "6,2026/11/05 0:00:00,1.00\n");
        var row = await client.PostAuthAsync("/go-live/imports", shortRow, day.Manager.Token, Guid.NewGuid().ToString());
        (await row.ReadContentAsync<TestResponseErrorJson>()).ErrorMessages.Single().ShouldBe(
            string.Format(ResourcesErrorMessages.GOLIVE_SOURCE_FILE_ROW, "TblLancamentos.csv", 7, ResourcesErrorMessages.GOLIVE_SOURCE_REASON_COLUMNS));

        var import = await (await client.PostAuthAsync("/go-live/imports", Source(), day.Manager.Token, Guid.NewGuid().ToString())).ReadContentAsync<ResponseGoLiveImportJson>();
        var unknown = await client.PostAuthAsync($"/go-live/imports/{import.Id}/mapping", new RequestGoLiveMappingJson
        {
            Resolutions = [new() { Table = "TblLancamentos", SourceId = "99", Action = "Exclude", ExclusionDisposition = "OutsideScope", Reason = "Fora do recorte sintético" }]
        }, day.Manager.Token, Guid.NewGuid().ToString());
        unknown.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await unknown.ReadContentAsync<TestResponseErrorJson>()).ErrorMessages.Single().ShouldBe(
            string.Format(ResourcesErrorMessages.GOLIVE_RESOLUTION_ROW, "Lançamento nº 99 (TblLancamentos)", ResourcesErrorMessages.GOLIVE_RESOLUTION_UNKNOWN_ROW));

        var mapped = await client.PostAuthAsync($"/go-live/imports/{import.Id}/mapping", new RequestGoLiveMappingJson
        {
            Resolutions = [new() { Table = "TblLancamentos", SourceId = "1", Action = "ImportedDebt", Reason = "Sem operador informado", AccountId = day.TabId, ClientId = day.ClientId, TransactionTypeId = day.FiadoSaleType.Id, HistoryComplete = true }]
        }, day.Manager.Token, Guid.NewGuid().ToString());
        mapped.StatusCode.ShouldBe(HttpStatusCode.OK, await mapped.Content.ReadAsStringAsync());
        var preview = await (await client.PostAuthAsync($"/go-live/imports/{import.Id}/preview", new RequestGoLiveMappingJson { ExpectedRevision = 1 }, day.Manager.Token, Guid.NewGuid().ToString())).ReadContentAsync<ResponseGoLiveImportJson>();
        preview.Preview!.Issues.Single(x => x.Table == "TblLancamentos" && x.SourceId == "1").Message.ShouldBe(ResourcesErrorMessages.GOLIVE_ROW_OPERATOR_REQUIRED);
        preview.Preview.CanActivate.ShouldBeFalse();
    }
}
