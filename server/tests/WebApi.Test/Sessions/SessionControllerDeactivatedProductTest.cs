using System.Net;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Exceptions;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.Sessions;

/// <summary>
/// Gap AA (owner decision 2026-12-19): a product deactivated after a close saved a count for it keeps that count and
/// can still correct it until the close is approved; it is never added to a close that lacks it, a save that leaves it
/// out keeps it, and Conferir/submit/return/approval/next opening keep their arithmetic. Golden figures: opening 1,000
/// cash, inflow 200; counts cash 1,100 + Raspadinha (deactivated) 100 → difference 1,200 − 1,000 − 200 = 0; corrected
/// Raspadinha 150 → +50.
/// </summary>
[Collection(ServerApiCollection.Name)]
public class SessionControllerDeactivatedProductTest(ServerWebApplicationFactory factory)
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task DraftClose_ShouldCorrectTheDeactivatedCount_ConferSubmitAndApproveWithUnchangedArithmetic()
    {
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA draft");
        await SessionCountScenario.RecordInflowAsync(_client, scenario, scenario.MemberA.Token, 200m);
        var saved = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_100m, [scenario.Stock.Id] = 100m });
        saved.StatusCode.ShouldBe(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync());
        (await _client.ConferAsync(session.Id, scenario.MemberA.Token)).Attempt.Difference.ShouldBe(0m);

        await DeactivateAsync(scenario.Stock.Id, scenario.Manager.Token);

        var review = await ReviewAsync(session.Id, scenario.MemberA.Token);
        var stockRow = review.Items.Single(item => item.ProductId == scenario.Stock.Id);
        stockRow.IsProductActive.ShouldBe(false);
        stockRow.IsEditable.ShouldBe(true);
        stockRow.ClosingValue.ShouldBe(100m);
        var cashRow = review.Items.Single(item => item.ProductId == scenario.Cash.Id);
        cashRow.IsProductActive.ShouldBe(true);
        cashRow.IsEditable.ShouldBe(true);
        review.Items.Single(item => item.IsCashVarianceProduct).IsEditable.ShouldBe(false);

        var corrected = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_100m, [scenario.Stock.Id] = 150m });
        corrected.StatusCode.ShouldBe(HttpStatusCode.OK, await corrected.Content.ReadAsStringAsync());
        (await corrected.ReadContentAsync<ResponsePutDailyCloseItemsJson>()).DailyClose.Items
            .Single(item => item.ProductId == scenario.Stock.Id).Value.ShouldBe(150m);

        var attempt = (await _client.ConferAsync(session.Id, scenario.MemberA.Token)).Attempt;
        attempt.Difference.ShouldBe(50m);
        var submit = await _client.SubmitSessionAsync(session.Id, scenario.MemberA.Token);
        submit.StatusCode.ShouldBe(HttpStatusCode.OK, await submit.Content.ReadAsStringAsync());
        (await ReviewAsync(session.Id, scenario.Manager.Token)).Items.Single(item => item.IsCashVarianceProduct).ClosingValue.ShouldBe(50m);

        var approve = await _client.ApproveSessionAsync(session.Id, scenario.Manager.Token);
        approve.StatusCode.ShouldBe(HttpStatusCode.OK, await approve.Content.ReadAsStringAsync());
        var approved = await ReviewAsync(session.Id, scenario.Manager.Token);
        approved.Status.ShouldBe(DailyCloseStatus.Approved);
        approved.Items.Single(item => item.ProductId == scenario.Stock.Id).ClosingValue.ShouldBe(150m);
        approved.Items.ShouldAllBe(item => item.IsEditable == false);
    }

    [Fact]
    public async Task StalePageThatOmitsTheDeactivatedProduct_ShouldKeepItsSavedCount()
    {
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA stale page");
        var saved = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 900m, [scenario.Stock.Id] = 100m });
        saved.StatusCode.ShouldBe(HttpStatusCode.OK);
        await DeactivateAsync(scenario.Stock.Id, scenario.Manager.Token);
        var before = await _client.GetSessionAsync(session.Id, scenario.MemberA.Token);

        // A page loaded before the deactivation (or a client that drops the row) sends only the cash count.
        var omitting = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 950m });
        omitting.StatusCode.ShouldBe(HttpStatusCode.OK, await omitting.Content.ReadAsStringAsync());
        var after = (await omitting.ReadContentAsync<ResponsePutDailyCloseItemsJson>()).DailyClose;
        after.Items.Single(item => item.ProductId == scenario.Stock.Id).Value.ShouldBe(100m);
        after.Items.Single(item => item.ProductId == scenario.Cash.Id).Value.ShouldBe(950m);
        after.Custody.CountRevision.ShouldBe(before.Custody.CountRevision + 1);

        // Leaving out an active product still removes its count, as before.
        var withoutCash = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal>());
        withoutCash.StatusCode.ShouldBe(HttpStatusCode.OK);
        var final = (await withoutCash.ReadContentAsync<ResponsePutDailyCloseItemsJson>()).DailyClose;
        final.Items.Select(item => item.ProductId).ShouldBe([scenario.Stock.Id]);
    }

    [Fact]
    public async Task DeactivatedProduct_ShouldNeverBeAddedToACloseThatDoesNotCountIt()
    {
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA never added");
        var saved = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_000m });
        saved.StatusCode.ShouldBe(HttpStatusCode.OK);
        await DeactivateAsync(scenario.Stock.Id, scenario.Manager.Token);
        var before = await _client.GetSessionAsync(session.Id, scenario.MemberA.Token);

        var review = await ReviewAsync(session.Id, scenario.MemberA.Token);
        review.Items.ShouldNotContain(item => item.ProductId == scenario.Stock.Id);

        var adding = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_000m, [scenario.Stock.Id] = 10m });
        adding.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        var error = await adding.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldBe([ResourcesErrorMessages.DAILYCLOSE_ITEM_PRODUCT_NOT_FOUND]);
        error.ErrorCode.ShouldBe(nameof(ApiErrorCode.DAILYCLOSE_ITEM_PRODUCT_NOT_FOUND));
        (await _client.GetSessionAsync(session.Id, scenario.MemberA.Token)).Version.ShouldBe(before.Version);
    }

    [Fact]
    public async Task ReturnedClose_ShouldBeCorrectedAndResubmitted_AndTheNextShiftOpensWithTheCorrectedCountsWithoutTheProduct()
    {
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA returned");
        await SessionCountScenario.RecordInflowAsync(_client, scenario, scenario.MemberA.Token, 200m);
        (await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_100m, [scenario.Stock.Id] = 100m })).StatusCode.ShouldBe(HttpStatusCode.OK);
        (await _client.SubmitSessionAsync(session.Id, scenario.MemberA.Token)).StatusCode.ShouldBe(HttpStatusCode.OK);
        await _client.FinishAsync(session.Id, scenario.MemberA.Token);
        var reject = await _client.PostAuthAsync($"/session/{session.Id}/reject",
            new RequestRejectDailyCloseJson { RejectionReason = "Raspadinha contada a mais" }, scenario.Manager.Token);
        reject.StatusCode.ShouldBe(HttpStatusCode.OK, await reject.Content.ReadAsStringAsync());
        await DeactivateAsync(scenario.Stock.Id, scenario.Manager.Token);

        var returned = await ReviewAsync(session.Id, scenario.MemberA.Token);
        returned.Status.ShouldBe(DailyCloseStatus.Rejected);
        returned.Items.Single(item => item.ProductId == scenario.Stock.Id).IsEditable.ShouldBe(true);

        // Fix & resubmit: the deactivated Raspadinha is corrected to zero (the stock was in the cash count).
        var corrected = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_200m, [scenario.Stock.Id] = 0m });
        corrected.StatusCode.ShouldBe(HttpStatusCode.OK, await corrected.Content.ReadAsStringAsync());
        (await corrected.ReadContentAsync<ResponsePutDailyCloseItemsJson>()).DailyClose.Status.ShouldBe(DailyCloseStatus.Draft);
        (await _client.ConferAsync(session.Id, scenario.MemberA.Token)).Attempt.Difference.ShouldBe(0m);
        (await _client.SubmitSessionAsync(session.Id, scenario.MemberA.Token)).StatusCode.ShouldBe(HttpStatusCode.OK);
        (await _client.ApproveSessionAsync(session.Id, scenario.Manager.Token)).StatusCode.ShouldBe(HttpStatusCode.OK);

        // The next shift's opening is the corrected close (§6.12, unchanged): cash 1,200 and the retained zero.
        var proposal = await _client.GetAuthAsync($"/session/opening-proposal?accountId={scenario.Cashbox.Id}", scenario.MemberB.Token);
        proposal.StatusCode.ShouldBe(HttpStatusCode.OK, await proposal.Content.ReadAsStringAsync());
        var proposed = await proposal.ReadContentAsync<ResponseSessionOpeningProposalJson>();
        proposed.Items.Single(item => item.ProductId == scenario.Cash.Id).Value.ShouldBe(1_200m);
        var retired = proposed.Items.Single(item => item.ProductId == scenario.Stock.Id);
        retired.Value.ShouldBe(0m);
        retired.ProductName.ShouldBe(scenario.Stock.Name);
        retired.IsProductActive.ShouldBe(false);

        var next = await _client.StartSessionAsync(scenario.Cashbox.Id, scenario.MemberB.Token);
        var nextReview = await ReviewAsync(next.Session.Id, scenario.MemberB.Token);
        nextReview.Items.Single(item => item.ProductId == scenario.Cash.Id).OpeningValue.ShouldBe(1_200m);
        nextReview.Items.ShouldNotContain(item => item.ProductId == scenario.Stock.Id);
        var adding = await SessionCountScenario.SaveCountAsync(_client, next.Session.Id, scenario.MemberB.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_200m, [scenario.Stock.Id] = 0m });
        adding.StatusCode.ShouldBe(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task LockedMonth_ShouldRefuseTheCorrection_WithTheLockCode()
    {
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA locked");
        (await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_000m, [scenario.Stock.Id] = 100m })).StatusCode.ShouldBe(HttpStatusCode.OK);
        await DeactivateAsync(scenario.Stock.Id, scenario.Manager.Token);
        await factory.SeedSettingAsync(scenario.Branch.Id, SessionFlow.LocalToday());

        var save = await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.Manager.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_000m, [scenario.Stock.Id] = 0m });
        save.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var error = await save.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldBe([ResourcesErrorMessages.DAILYCLOSE_LOCK_DATE_VIOLATION]);
        error.ErrorCode.ShouldBe(nameof(ApiErrorCode.DAILYCLOSE_LOCK_DATE_VIOLATION));
        (await ReviewAsync(session.Id, scenario.Manager.Token)).Items.Single(item => item.ProductId == scenario.Stock.Id).IsEditable.ShouldBe(false);
    }

    [Fact]
    public async Task ProductUsage_ShouldNameTheUnapprovedClosesThatCountTheProduct_ForManagersOnly()
    {
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA usage");
        (await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 1_000m, [scenario.Stock.Id] = 80m })).StatusCode.ShouldBe(HttpStatusCode.OK);

        var usage = await _client.GetAuthAsync($"/product/{scenario.Stock.Id}/usage", scenario.Manager.Token);
        usage.StatusCode.ShouldBe(HttpStatusCode.OK, await usage.Content.ReadAsStringAsync());
        var body = await usage.ReadContentAsync<ResponseProductUsageJson>();
        body.UnapprovedCloseCount.ShouldBe(1);
        var close = body.UnapprovedCloses.Single();
        close.DailyCloseId.ShouldBe(session.Id);
        close.AccountName.ShouldBe(scenario.Cashbox.Name);
        close.Status.ShouldBe(DailyCloseStatus.Draft);
        close.Value.ShouldBe(80m);

        var cashUsage = await (await _client.GetAuthAsync($"/product/{scenario.CashVariance.Id}/usage", scenario.Manager.Token))
            .Content.ReadAsStringAsync();
        cashUsage.ShouldContain(ResourcesErrorMessages.PRODUCT_SYSTEM_PROTECTED);
        (await _client.GetAuthAsync($"/product/{scenario.Stock.Id}/usage", scenario.MemberA.Token)).StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        var otherBranch = await factory.SeedFullBranchContextAsync("AA usage other", Role.Admin);
        (await _client.GetAuthAsync($"/product/{scenario.Stock.Id}/usage", otherBranch.Token)).StatusCode.ShouldBe(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task DeactivationDuringASaveThatLeavesTheProductOut_ShouldWaitForTheSave_SoBothFollowOneOrder()
    {
        // Review round 1: the save decided "active product left out → remove its count" from an untracked read,
        // and a deactivation could commit (204) before that save did. The save now share-locks the products it
        // relies on, so a deactivation waits for it: the outcome is the save-then-deactivate order.
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA race save first");
        (await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 10m, [scenario.Stock.Id] = 70m })).StatusCode.ShouldBe(HttpStatusCode.OK);
        var stockItem = (await _client.GetSessionAsync(session.Id, scenario.MemberA.Token)).Items.Single(item => item.ProductId == scenario.Stock.Id);

        await using var held = await HeldRowLock.AcquireAsync(factory.DisposableConnectionString,
            "SELECT 1 FROM \"DailyCloseItems\" WHERE \"Id\" = @id FOR UPDATE", ("id", stockItem.Id));
        var save = SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 15m });
        await held.WaitForLockWaitersAsync(1);
        using var otherClient = factory.CreateClient();
        var deactivate = otherClient.DeleteAuthAsync($"/product/{scenario.Stock.Id}", scenario.Manager.Token);
        await held.WaitForLockWaitersAsync(2);
        await Task.Delay(500);
        deactivate.IsCompleted.ShouldBeFalse("the deactivation must wait for the save that relies on the product");

        await held.RollbackAsync();
        (await save).StatusCode.ShouldBe(HttpStatusCode.OK);
        (await deactivate).StatusCode.ShouldBe(HttpStatusCode.NoContent);
        // Save first: the product was active, so leaving it out removed its count (the ordinary rule).
        var review = await ReviewAsync(session.Id, scenario.MemberA.Token);
        review.Items.ShouldNotContain(item => item.ProductId == scenario.Stock.Id);
        review.Items.Single(item => item.ProductId == scenario.Cash.Id).ClosingValue.ShouldBe(15m);
    }

    [Fact]
    public async Task SaveThatLeavesOutAProductBeingDeactivated_ShouldWaitAndKeepItsCount()
    {
        // The other order: the deactivation's write is in flight when the save arrives. The save waits for it and,
        // seeing the product deactivated, keeps its saved count; review, Conferir and the next opening carry it.
        var (scenario, session) = await SessionCountScenario.StartWithOpeningAsync(factory, _client, "AA race deactivate first");
        (await SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 10m, [scenario.Stock.Id] = 70m })).StatusCode.ShouldBe(HttpStatusCode.OK);

        await using var deactivation = await HeldRowLock.AcquireAsync(factory.DisposableConnectionString,
            "UPDATE \"Products\" SET \"Active\" = FALSE WHERE \"Id\" = @id", ("id", scenario.Stock.Id));
        var save = SessionCountScenario.SaveCountAsync(_client, session.Id, scenario.MemberA.Token,
            new Dictionary<Guid, decimal> { [scenario.Cash.Id] = 15m });
        await deactivation.WaitForLockWaitersAsync(1);
        await deactivation.CommitAsync();
        (await save).StatusCode.ShouldBe(HttpStatusCode.OK);

        var review = await ReviewAsync(session.Id, scenario.MemberA.Token);
        var stock = review.Items.Single(item => item.ProductId == scenario.Stock.Id);
        stock.ClosingValue.ShouldBe(70m);
        stock.IsProductActive.ShouldBe(false);
        // Golden: closing 15 + 70 − opening 1,000 − movements 0 = −915.
        (await _client.ConferAsync(session.Id, scenario.MemberA.Token)).Attempt.Difference.ShouldBe(-915m);
        (await _client.SubmitSessionAsync(session.Id, scenario.MemberA.Token)).StatusCode.ShouldBe(HttpStatusCode.OK);
        await _client.FinishAsync(session.Id, scenario.MemberA.Token);
        var proposal = await (await _client.GetAuthAsync($"/session/opening-proposal?accountId={scenario.Cashbox.Id}", scenario.MemberB.Token))
            .ReadContentAsync<ResponseSessionOpeningProposalJson>();
        proposal.Items.Single(item => item.ProductId == scenario.Stock.Id).Value.ShouldBe(70m);
    }

    private async Task DeactivateAsync(Guid productId, string token)
    {
        var response = await _client.DeleteAuthAsync($"/product/{productId}", token);
        response.StatusCode.ShouldBe(HttpStatusCode.NoContent, await response.Content.ReadAsStringAsync());
    }

    private async Task<ResponseDailyCloseReviewJson> ReviewAsync(Guid sessionId, string token)
    {
        var response = await _client.GetAuthAsync($"/session/{sessionId}/review", token);
        response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return await response.ReadContentAsync<ResponseDailyCloseReviewJson>();
    }
}
