using System.Net;
using Microsoft.Extensions.DependencyInjection;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Infrastructure;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.Platform;

/// <summary>
/// Gap AB: platform operators page every onboarding, newest first, with branch name, creation date and owner
/// invitation status; everyone else is refused, and the list opens no branch.
/// </summary>
[Collection(ServerApiCollection.Name)]
public sealed class OperatedOnboardingListHttpTest(ServerWebApplicationFactory factory)
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task List_ShouldPageNewestFirst_WithOwnerInvitationStatus_ForPlatformOperatorsOnly()
    {
        var platform = await factory.SeedUserAsync();
        await SetPlatform(platform.Id);
        var token = factory.IssueGlobalToken(platform);
        var created = new List<ResponseOperatedOnboardingJson>();
        foreach (var name in new[] { "Lista A", "Lista B", "Lista C" })
        {
            using var response = await _client.PostAuthAsync("/platform/onboarding", Sample(name), token);
            response.StatusCode.ShouldBe(HttpStatusCode.Created, await response.Content.ReadAsStringAsync());
            created.Add(await response.ReadContentAsync<ResponseOperatedOnboardingJson>());
            await Task.Delay(5);
        }

        // The oldest of the three: its owner already accepted.
        await factory.UpdateDb(async db => (await db.Invitations.FindAsync(created[0].OwnerInvitationId))!.Status = InvitationStatus.Accepted);

        using var first = await _client.GetAuthAsync("/platform/onboarding?Page=1&PageSize=2", token);
        first.StatusCode.ShouldBe(HttpStatusCode.OK, await first.Content.ReadAsStringAsync());
        var page1 = await first.ReadContentAsync<ResponseListOperatedOnboardingsJson>();
        page1.Page.ShouldBe(1);
        page1.PageSize.ShouldBe(2);
        page1.TotalCount.ShouldBeGreaterThanOrEqualTo(3);
        page1.Items.Select(item => item.RequestId).ShouldBe([created[2].RequestId, created[1].RequestId]);
        page1.Items[0].BranchName.ShouldBe("Lista C");
        page1.Items[0].OwnerInvitationStatus.ShouldBe(InvitationStatus.Pending);
        page1.Items[0].CreatedAt.ShouldBeGreaterThanOrEqualTo(page1.Items[1].CreatedAt);

        using var second = await _client.GetAuthAsync("/platform/onboarding?Page=2&PageSize=2", token);
        var page2 = await second.ReadContentAsync<ResponseListOperatedOnboardingsJson>();
        var oldest = page2.Items.First();
        oldest.RequestId.ShouldBe(created[0].RequestId);
        oldest.OwnerInvitationStatus.ShouldBe(InvitationStatus.Accepted);

        using var invalid = await _client.GetAuthAsync("/platform/onboarding?PageSize=101", token);
        invalid.StatusCode.ShouldBe(HttpStatusCode.BadRequest);

        // Listing grants no branch: the operator still has no membership in any listed branch.
        (await factory.ReadDb(db => Task.FromResult(db.BranchUsers.Any(m => m.UserId == platform.Id)))).ShouldBeFalse();
        using var openBranch = await _client.PostAuthAsync("/branch/session", new { BranchId = created[2].BranchId }, token);
        openBranch.StatusCode.ShouldNotBe(HttpStatusCode.OK);
    }

    [Fact]
    public async Task List_ShouldRefuseEveryoneElse()
    {
        var ordinary = await factory.SeedUserAsync();
        using var notPlatform = await _client.GetAuthAsync("/platform/onboarding", factory.IssueGlobalToken(ordinary));
        notPlatform.StatusCode.ShouldBe(HttpStatusCode.Forbidden);
        using var anonymous = await _client.GetAsync("/platform/onboarding");
        anonymous.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        var (_, _, _, branchToken) = await factory.SeedFullBranchContextAsync("AB branch token");
        using var withBranchToken = await _client.GetAuthAsync("/platform/onboarding", branchToken);
        withBranchToken.StatusCode.ShouldBeOneOf(HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task ReusedRequestId_ShouldCarryTheOnboardingConflictCode()
    {
        var platform = await factory.SeedUserAsync();
        await SetPlatform(platform.Id);
        var token = factory.IssueGlobalToken(platform);
        var request = Sample("Conflito");
        using var created = await _client.PostAuthAsync("/platform/onboarding", request, token);
        created.StatusCode.ShouldBe(HttpStatusCode.Created);
        using var conflict = await _client.PostAuthAsync("/platform/onboarding", Sample("Outro nome", request.RequestId), token);
        conflict.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await conflict.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.ONBOARDING_REQUEST_CONFLICT));
    }

    private async Task SetPlatform(Guid id)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ServerDbContext>();
        (await db.Users.FindAsync(id))!.IsPlatformOperator = true;
        await db.SaveChangesAsync();
    }

    private static RequestOperateBranchJson Sample(string name, Guid? requestId = null) => new()
    {
        RequestId = requestId ?? Guid.NewGuid(),
        Name = name,
        OwnerEmail = $"owner-{Guid.NewGuid():N}@example.invalid",
        Terminals = [new RequestOnboardingTerminalJson { Name = "Terminal 1", PairedTabName = "Fiado 1" }],
        AdditionalProducts = [],
        Operators = [new RequestOnboardingOperatorJson { Name = "Operador", TerminalIndexes = [0] }]
    };
}
