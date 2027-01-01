using CommonTestUtilities.Requests;
using System.Globalization;
using System.Net;
using Microsoft.EntityFrameworkCore;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Exceptions;
using Shouldly;
using WebApi.Test.Infrastructure;
using WebApi.Test.Sessions;
using Xunit;

namespace WebApi.Test.GoLive;

/// <summary>Refusals the go-live import must keep: a lock that would freeze live work, money that would miss the client, unknown history, incomplete plans.</summary>
[Collection(ServerApiCollection.Name)]
public class GoLiveControllerImportSafetyUnhappyPathTest(ServerWebApplicationFactory factory)
{
    private const string Accounts = "1,Caixa sintético,,,Terminal\n2,Caixa sintético_Fiado,,,Fiado\n";
    private const string Types = "2,Cliente,9\n15,Depósito Cheque,9\n23,Cliente,3\n";
    private const string Categories = "3,Entradas,Positivo\n9,Saídas,Negativo\n";

    private static RequestGoLiveImportJson Source(string ledger, string? lockDay = null)
    {
        var request = RequestGoLiveImportJsonBuilder.BuildWindows();
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblContas", Accounts);
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblTipoCategoria", Types);
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblCategoria", Categories);
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblLancamentos", ledger);
        if (lockDay is not null) RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblConfiguracao", $"1,{lockDay} 0:00:00\n");
        return request;
    }

    private async Task<ResponseGoLiveImportJson> Preview(HttpClient client, FinancialDayScenario day, RequestGoLiveImportJson source, List<RequestGoLiveResolutionJson> resolutions)
    {
        var upload = await client.PostAuthAsync("/go-live/imports", source, day.Manager.Token, Guid.NewGuid().ToString());
        upload.StatusCode.ShouldBe(HttpStatusCode.OK, await upload.Content.ReadAsStringAsync());
        var import = await upload.ReadContentAsync<ResponseGoLiveImportJson>();
        var mapped = await client.PostAuthAsync($"/go-live/imports/{import.Id}/mapping", new RequestGoLiveMappingJson { Resolutions = resolutions }, day.Manager.Token, Guid.NewGuid().ToString());
        mapped.StatusCode.ShouldBe(HttpStatusCode.OK, await mapped.Content.ReadAsStringAsync());
        var preview = await client.PostAuthAsync($"/go-live/imports/{import.Id}/preview", new RequestGoLiveMappingJson { ExpectedRevision = 1 }, day.Manager.Token, Guid.NewGuid().ToString());
        preview.StatusCode.ShouldBe(HttpStatusCode.OK, await preview.Content.ReadAsStringAsync());
        return await preview.ReadContentAsync<ResponseGoLiveImportJson>();
    }

    private const string SaleAndPayment =
        "1,2026/11/02 0:00:00,100.00,9,2,Venda fiado sintética,1,2026/12/02 0:00:00,,2,Negativo,2,1,0,,2026/11/02 0:00:00\n" +
        "2,2026/11/03 0:00:00,30.00,3,23,Pagamento fiado sintético,1,2026/11/03 0:00:00,,2,Positivo,1,1,0,,2026/11/03 0:00:00\n";

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task An_access_lock_over_an_open_shift_or_an_unapproved_close_is_refused_and_changes_nothing(bool submitted)
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 lock over live work");
        var session = await day.StartAsync();
        if (submitted)
        {
            await day.SaveOkAsync(session, 100);
            await client.ConferAsync(session, day.MemberA.Token);
            await client.SubmitAsync(session, day.MemberA.Token);
        }
        var today = day.Today.ToString("yyyy/MM/dd", CultureInfo.InvariantCulture);
        var preview = await Preview(client, day, Source("", today), [
            new() { Table = "TblConfiguracao", SourceId = "1", Action = "LockBoundary", Reason = "Fechamento do Access", SourceDate = day.Today, HistoryComplete = true }]);
        preview.Preview!.CanActivate.ShouldBeFalse();
        preview.Preview.Issues.Single(x => x.Code == "source-lock-covers-operations").Message
            .ShouldBe(string.Format(ResourcesErrorMessages.GOLIVE_SOURCE_LOCK_COVERS_OPERATIONS, day.Today.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture)));
        var activate = await client.PostAuthAsync($"/go-live/imports/{preview.Id}/activate", new RequestActivateGoLiveImportJson
        {
            DryRunVersion = preview.Preview.ToolVersion, MappingRevision = 1, PreviewId = preview.PreviewId!.Value,
            SourceDigest = preview.SourceDigest, TargetFingerprint = preview.TargetFingerprint!
        }, day.Manager.Token, Guid.NewGuid().ToString());
        activate.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var setting = await day.QueryAsync(db => db.Settings.AsNoTracking().SingleAsync(x => x.BranchId == day.Branch.Id));
        setting.LockDate.ShouldBeLessThan(day.Today);
        (await day.QueryAsync(db => db.GoLiveImports.AsNoTracking().SingleAsync(x => x.Id == preview.Id))).Status.ShouldNotBe("Activated");
        // The open shift is still writable: nothing was locked.
        if (!submitted) (await day.SaveOkAsync(session, 100)).ShouldNotBeNull();
    }

    [Theory]
    [InlineData("safe")]
    [InlineData("no-client")]
    public async Task A_fiado_payment_outside_the_clients_tab_is_refused(string destination)
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 fiado payment destination");
        var actor = day.MemberA.Operator!.Id;
        var preview = await Preview(client, day, Source(SaleAndPayment), [
            new() { Table = "TblLancamentos", SourceId = "1", Action = "ImportedDebt", Reason = "Venda", AccountId = day.TabId, ClientId = day.ClientId, OperatorId = actor, TransactionTypeId = day.FiadoSaleType.Id, HistoryComplete = true },
            new() { Table = "TblLancamentos", SourceId = "2", Action = "Transaction", Reason = "Pagamento", AccountId = destination == "safe" ? day.SafeId : day.TabId,
                ClientId = destination == "safe" ? day.ClientId : null, OperatorId = actor, TransactionTypeId = day.SeededTypes["entradas.cliente"].Id, HistoryComplete = true }]);
        preview.Preview!.CanActivate.ShouldBeFalse();
        preview.Preview.Issues.Single(x => x.Table == "TblLancamentos" && x.SourceId == "2").Message.ShouldBe(ResourcesErrorMessages.GOLIVE_ROW_TAB_REQUIRED);
    }

    [Theory]
    [InlineData("TblContas", "2")]
    [InlineData("TblClientes", "1")]
    [InlineData("TblTipoCategoria", "23")]
    public async Task An_explicitly_unknown_catalog_record_blocks_activation(string table, string id)
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 catalog quarantine");
        var actor = day.MemberA.Operator!.Id;
        var preview = await Preview(client, day, Source(SaleAndPayment), [
            new() { Table = table, SourceId = id, Action = "Exclude", ExclusionDisposition = "UnresolvedHistory", Reason = "Histórico desconhecido" },
            new() { Table = "TblLancamentos", SourceId = "1", Action = "ImportedDebt", Reason = "Venda", AccountId = day.TabId, ClientId = day.ClientId, OperatorId = actor, TransactionTypeId = day.FiadoSaleType.Id, HistoryComplete = true },
            new() { Table = "TblLancamentos", SourceId = "2", Action = "Transaction", Reason = "Pagamento", AccountId = day.TabId, ClientId = day.ClientId, OperatorId = actor, TransactionTypeId = day.SeededTypes["entradas.cliente"].Id, HistoryComplete = true }]);
        preview.Preview!.CanActivate.ShouldBeFalse();
        preview.Preview.QuarantinedRows.ShouldBe(1);
        preview.Preview.Issues.Single(x => x.Code == "quarantined-history").Message
            .ShouldBe(string.Format(ResourcesErrorMessages.GOLIVE_CATALOG_QUARANTINED, server.Application.UseCases.GoLive.Imports.GoLiveSourceRules.Label(table, id)));
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("other-plan")]
    public async Task A_cheque_plan_without_its_own_first_installment_needs_explicit_resolution(string shape)
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 cheque plan root");
        // Rows 4–5 are a complete plan (origin 4). Row 7 points at a missing row 9, or at row 5, which belongs to plan 4.
        var origin = shape == "missing" ? "9" : "5";
        var ledger =
            "4,2026/11/04 0:00:00,300.00,9,15,CH PRE (1/2),1,2026/12/04 0:00:00,,1,Negativo,1,2,4,,2026/11/04 0:00:00\n" +
            "5,2026/11/04 0:00:00,300.00,9,15,CH PRE (2/2),1,2027/01/04 0:00:00,,1,Negativo,1,2,4,,2026/11/04 0:00:00\n" +
            $"7,2026/11/05 0:00:00,200.00,9,15,CH PRE (2/2),1,2027/01/05 0:00:00,,1,Negativo,1,2,{origin},,2026/11/05 0:00:00\n";
        RequestGoLiveResolutionJson Cheque(string id) => new()
        {
            Table = "TblLancamentos", SourceId = id, Action = "OpeningCheque", Reason = "Cheque em mãos", AccountId = day.SafeId, ClientId = day.ClientId,
            OperatorId = day.MemberA.Operator!.Id, TransactionTypeId = day.SeededTypes["saidas.deposito-cheque"].Id
        };
        var preview = await Preview(client, day, Source(ledger), [Cheque("4"), Cheque("5"), Cheque("7")]);
        preview.Preview!.CanActivate.ShouldBeFalse();
        preview.Preview.Issues.Single(x => x.Code == "plan-root-missing").Message.ShouldBe(string.Format(ResourcesErrorMessages.GOLIVE_PLAN_ROOT_MISSING, origin));
        preview.Preview.Issues.ShouldNotContain(x => x.Code == "opening-plan-conflict");
    }

    [Fact]
    public async Task A_preview_confirmed_under_older_import_rules_is_refused_and_a_fresh_preview_is_required()
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 older preview rules");
        var actor = day.MemberA.Operator!.Id;
        var preview = await Preview(client, day, Source(SaleAndPayment), [
            new() { Table = "TblLancamentos", SourceId = "1", Action = "ImportedDebt", Reason = "Venda", AccountId = day.TabId, ClientId = day.ClientId, OperatorId = actor, TransactionTypeId = day.FiadoSaleType.Id, HistoryComplete = true },
            new() { Table = "TblLancamentos", SourceId = "2", Action = "Transaction", Reason = "Pagamento", AccountId = day.TabId, ClientId = day.ClientId, OperatorId = actor, TransactionTypeId = day.SeededTypes["entradas.cliente"].Id, HistoryComplete = true }]);
        preview.Preview!.CanActivate.ShouldBeTrue();
        const string older = "m10-import-1";
        // The stored preview as an earlier server version issued it.
        await day.QueryAsync(db => db.Database.ExecuteSqlRawAsync(
            "UPDATE \"GoLiveImports\" SET \"PreviewJson\" = replace(\"PreviewJson\", {0}, {1}) WHERE \"Id\" = {2}", preview.Preview.ToolVersion, older, preview.Id));
        var activate = await client.PostAuthAsync($"/go-live/imports/{preview.Id}/activate", new RequestActivateGoLiveImportJson
        {
            DryRunVersion = older, MappingRevision = 1, PreviewId = preview.PreviewId!.Value, SourceDigest = preview.SourceDigest, TargetFingerprint = preview.TargetFingerprint!
        }, day.Manager.Token, Guid.NewGuid().ToString());
        activate.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await activate.ReadContentAsync<TestResponseErrorJson>()).ErrorMessages.Single().ShouldBe(ResourcesErrorMessages.GOLIVE_IMPORT_STALE);
        (await day.QueryAsync(db => db.Transactions.AsNoTracking().CountAsync(x => x.AccountId == day.TabId && x.ClientId == day.ClientId))).ShouldBe(0);
        var fresh = await (await client.PostAuthAsync($"/go-live/imports/{preview.Id}/preview", new RequestGoLiveMappingJson { ExpectedRevision = 1 }, day.Manager.Token, Guid.NewGuid().ToString())).ReadContentAsync<ResponseGoLiveImportJson>();
        fresh.Preview!.ToolVersion.ShouldBe(server.Application.UseCases.GoLive.Imports.GoLiveImportUseCase.ToolVersion);
        fresh.Preview.ToolVersion.ShouldNotBe(older);
    }

    [Theory]
    [InlineData("OpeningCheque")]
    [InlineData("Transaction")]
    public async Task The_access_root_installment_is_the_plan_root_whatever_the_csv_order_and_digit_count(string action)
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 plan root order");
        // Installments 10 and 9 of plan 9, listed with 10 first; "10" sorts before "9" as text.
        var ledger =
            "10,2026/11/04 0:00:00,300.00,9,15,CH PRE (2/2),1,2027/01/04 0:00:00,,1,Negativo,1,2,9,,2026/11/04 0:00:00\n" +
            "9,2026/11/04 0:00:00,200.00,9,15,CH PRE (1/2),1,2026/12/04 0:00:00,,1,Negativo,1,2,9,,2026/11/04 0:00:00\n";
        RequestGoLiveResolutionJson Row(string id) => new()
        {
            Table = "TblLancamentos", SourceId = id, Action = action, Reason = "Parcelamento sintético", AccountId = day.SafeId, ClientId = day.ClientId,
            OperatorId = day.MemberA.Operator!.Id, TransactionTypeId = day.SeededTypes["saidas.deposito-cheque"].Id, HistoryComplete = action == "Transaction"
        };
        var preview = await Preview(client, day, Source(ledger), [Row("10"), Row("9")]);
        preview.Preview!.CanActivate.ShouldBeTrue(System.Text.Json.JsonSerializer.Serialize(preview.Preview.Issues));
        var activated = await client.PostAuthAsync($"/go-live/imports/{preview.Id}/activate", new RequestActivateGoLiveImportJson
        {
            DryRunVersion = preview.Preview.ToolVersion, MappingRevision = 1, PreviewId = preview.PreviewId!.Value, SourceDigest = preview.SourceDigest, TargetFingerprint = preview.TargetFingerprint!
        }, day.Manager.Token, Guid.NewGuid().ToString());
        activated.StatusCode.ShouldBe(HttpStatusCode.OK, await activated.Content.ReadAsStringAsync());
        var registry = await day.QueryAsync(db => db.GoLiveImportTargets.AsNoTracking().Where(x => x.GoLiveImportId == preview.Id && x.SourceTable == "TblLancamentos").ToListAsync());
        var nineId = registry.Single(r => r.SourceId == "9").TargetId;
        var tenId = registry.Single(r => r.SourceId == "10").TargetId;
        var nine = await day.QueryAsync(db => db.Transactions.AsNoTracking().SingleAsync(x => x.Id == nineId));
        var ten = await day.QueryAsync(db => db.Transactions.AsNoTracking().SingleAsync(x => x.Id == tenId));
        nine.OriginTransactionId.ShouldBe(nine.Id);
        ten.OriginTransactionId.ShouldBe(nine.Id);
        (nine.Value, nine.DueDate, ten.Value, ten.DueDate).ShouldBe((200m, new DateTime(2026, 12, 4), 300m, new DateTime(2027, 1, 4)));
    }
}
