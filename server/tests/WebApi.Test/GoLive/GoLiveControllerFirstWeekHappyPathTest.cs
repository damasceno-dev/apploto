using CommonTestUtilities.Requests;
using System.Net;
using Microsoft.EntityFrameworkCore;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities.Enums;
using Shouldly;
using WebApi.Test.Infrastructure;
using WebApi.Test.Sessions;
using Xunit;

namespace WebApi.Test.GoLive;

/// <summary>The days after the cutover: the last imported count opens the first shift, the close is approved and the imported month locks.</summary>
[Collection(ServerApiCollection.Name)]
public class GoLiveControllerFirstWeekHappyPathTest(ServerWebApplicationFactory factory)
{
    [Fact]
    public async Task Last_imported_count_opens_the_first_shift_whose_approved_close_lets_the_imported_month_lock()
    {
        var client = factory.CreateClient();
        var day = await FinancialDayScenario.CreateAsync(factory, client, "M10 first week");
        var cashbox = await (await client.PostAuthAsync("/account/terminal", new RequestCreateTerminalAccountJson { Name = "Synthetic first week box" }, day.Manager.Token)).ReadContentAsync<ResponseCreateAccountJson>();
        var request = RequestGoLiveImportJsonBuilder.BuildWindows();
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblLancamentos", "");
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblEstoque", "1,2026/11/14 0:00:00,6,110.00,1,2026/11/14 0:00:00\n");
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblContas", "1,Synthetic source box,,,Terminal\n");
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblProduto", "6,Dinheiro\n");
        // The shop closed its last Access day (conf_dtfechamento) before exporting, as the owner's guide asks.
        RequestGoLiveImportJsonBuilder.ReplaceTable(request, "TblConfiguracao", "1,2026/11/14 0:00:00\n");
        var import = await (await client.PostAuthAsync("/go-live/imports", request, day.Manager.Token, Guid.NewGuid().ToString())).ReadContentAsync<ResponseGoLiveImportJson>();
        var mapping = new RequestGoLiveMappingJson
        {
            Resolutions = [new()
            {
                Table = "TblEstoque", SourceId = "1", Action = "CountedSession", Reason = "Último dia contado; custódia confirmada pela lotérica",
                AccountId = cashbox.Id, TerminalId = cashbox.TerminalId, OperatorId = day.MemberA.Operator!.Id, ProductId = day.Cash.Id,
                Sequence = 1, HistoryComplete = true,
                StartsAt = new DateTime(2026, 11, 14, 11, 0, 0, DateTimeKind.Utc), EndsAt = new DateTime(2026, 11, 14, 20, 0, 0, DateTimeKind.Utc)
            },
            new() { Table = "TblConfiguracao", SourceId = "1", Action = "LockBoundary", Reason = "Fechamento do último dia no Access", SourceDate = new DateTime(2026, 11, 14), HistoryComplete = true }]
        };
        (await client.PostAuthAsync($"/go-live/imports/{import.Id}/mapping", mapping, day.Manager.Token, Guid.NewGuid().ToString())).StatusCode.ShouldBe(HttpStatusCode.OK);
        var preview = await (await client.PostAuthAsync($"/go-live/imports/{import.Id}/preview", new RequestGoLiveMappingJson { ExpectedRevision = 1 }, day.Manager.Token, Guid.NewGuid().ToString())).ReadContentAsync<ResponseGoLiveImportJson>();
        preview.Preview!.CanActivate.ShouldBeTrue(System.Text.Json.JsonSerializer.Serialize(preview.Preview.Issues));
        var activated = await client.PostAuthAsync($"/go-live/imports/{import.Id}/activate", new RequestActivateGoLiveImportJson
        {
            DryRunVersion = preview.Preview.ToolVersion, MappingRevision = 1, PreviewId = preview.PreviewId!.Value,
            SourceDigest = preview.SourceDigest, TargetFingerprint = preview.TargetFingerprint!
        }, day.Manager.Token, Guid.NewGuid().ToString());
        activated.StatusCode.ShouldBe(HttpStatusCode.OK, await activated.Content.ReadAsStringAsync());

        await factory.SeedOperatorAccountAsync(day.MemberA.Operator!.Id, cashbox.Id, isPrimary: false);
        var proposal = await (await client.GetAuthAsync($"/session/opening-proposal?accountId={cashbox.Id}", day.MemberA.Token)).ReadContentAsync<ResponseSessionOpeningProposalJson>();
        proposal.SourceKind.ShouldBe(SessionOpeningSourceKind.PreviousSession);
        proposal.Items.Single(x => x.ProductId == day.Cash.Id).Value.ShouldBe(110m);
        var start = await client.PostAuthAsync("/session/start", new RequestStartSessionJson { AccountId = cashbox.Id, Opening = new() { SourceKind = proposal.SourceKind, SourceId = proposal.SourceId, SourceRevision = proposal.SourceRevision, Items = [new() { ProductId = day.Cash.Id, Value = 110m }] } }, day.MemberA.Token);
        start.StatusCode.ShouldBe(HttpStatusCode.Created, await start.Content.ReadAsStringAsync());
        var session = (await start.ReadContentAsync<ResponseStartSessionJson>()).Session;
        await client.CountAsync(session.Id, day.MemberA.Token, new Dictionary<Guid, decimal> { [day.Cash.Id] = 110m });
        var submitted = await client.SubmitAsync(session.Id, day.MemberA.Token);
        submitted.Items.Single(x => x.ProductId == day.CashVariance.Id).Value.ShouldBe(0m);
        var approved = await client.ApproveSessionAsync(session.Id, day.Approver.Token);
        approved.StatusCode.ShouldBe(HttpStatusCode.OK, await approved.Content.ReadAsStringAsync());

        // November holds the migrated count (locked through 14/11 by the Access closing date) and today's approved close
        // lies in December; locking November evaluates only its still-open days.
        var setting = await (await client.GetAuthAsync("/setting", day.Manager.Token)).ReadContentAsync<ResponseSettingJson>();
        var locked = await client.PostAuthAsync("/setting/lock-month", new RequestLockSettingMonthJson { Year = 2026, Month = 11 }, day.Manager.Token, expectedVersion: setting.Version);
        locked.StatusCode.ShouldBe(HttpStatusCode.OK, await locked.Content.ReadAsStringAsync());
        (await day.QueryAsync(db => db.Settings.AsNoTracking().SingleAsync(x => x.BranchId == day.Branch.Id))).LockDate.ShouldBe(new DateTime(2026, 11, 30));
    }
}
