using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using server.Application.Services.Security;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Exceptions;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.Invitations;

/// <summary>
/// Gap AC (owner decision 2026-12-19): Managers and Admins cancel a pending invitation they may send; the link stops
/// working at once and answers like any unusable link; repeating the cancel changes nothing; and the cancel serializes
/// with accept, register, Google sign-in and reissue so exactly one wins. Also the preview's branch id (Part 3).
/// </summary>
[Collection(ServerApiCollection.Name)]
public sealed class InvitationCancelHttpTest(ServerWebApplicationFactory factory)
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task Cancel_ShouldStopTheLinkAtOnce_RecordWhoAndWhen_AndBeSafeToRepeat()
    {
        var (managerUser, branch, _, manager) = await factory.SeedFullBranchContextAsync("AC cancel", Role.Manager);
        var email = $"cancel-{Guid.NewGuid():N}@example.invalid";
        var (invite, token) = await factory.Invite(_client, manager, email);

        using var preview = await _client.PostAsJsonAsync("/invitation/preview", new { token });
        preview.StatusCode.ShouldBe(HttpStatusCode.OK);
        var previewed = await preview.ReadContentAsync<ResponseInvitationPreviewJson>();
        previewed.BranchId.ShouldBe(branch.Id);
        previewed.BranchName.ShouldBe(branch.Name);

        using var cancel = await _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", manager);
        cancel.StatusCode.ShouldBe(HttpStatusCode.OK, await cancel.Content.ReadAsStringAsync());
        var cancelled = await cancel.ReadContentAsync<ResponseInvitationJson>();
        cancelled.Status.ShouldBe(InvitationStatus.Expired);
        cancelled.CancelledByUserId.ShouldBe(managerUser.Id);
        cancelled.CancelledAt.ShouldNotBeNull();

        using var again = await _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", manager);
        again.StatusCode.ShouldBe(HttpStatusCode.OK);
        var repeated = await again.ReadContentAsync<ResponseInvitationJson>();
        repeated.CancelledAt.ShouldBe(cancelled.CancelledAt);
        repeated.CancelledByUserId.ShouldBe(managerUser.Id);

        // The open link answers exactly like an unknown, used or expired one.
        foreach (var refused in new[]
                 {
                     await _client.PostAsJsonAsync("/invitation/preview", new { token }),
                     await _client.PostAsJsonAsync("/invitation/decline", new { token }),
                     await _client.PostAsJsonAsync("/invitation/register", new RequestRegisterInvitationJson
                         { Token = token, Name = "Pessoa", Password = TestSeeder.DefaultPassword })
                 })
        {
            refused.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            var error = await refused.ReadContentAsync<TestResponseErrorJson>();
            error.ErrorMessages.ShouldBe([ResourcesErrorMessages.SECURITY_TOKEN_INVALID]);
            error.ErrorCode.ShouldBe(nameof(ApiErrorCode.SECURITY_TOKEN_INVALID));
        }

        using var read = await _client.GetAuthAsync($"/invitation/{invite.Id}", manager);
        read.StatusCode.ShouldBe(HttpStatusCode.OK);
        var readBack = await read.ReadContentAsync<ResponseInvitationJson>();
        readBack.Status.ShouldBe(InvitationStatus.Expired);
        readBack.CancelledAt.ShouldBe(cancelled.CancelledAt);
        using var list = await _client.GetAuthAsync("/invitation?Status=Expired", manager);
        (await list.ReadContentAsync<ResponseListInvitationsJson>()).Items.ShouldContain(item => item.Id == invite.Id);

        using var reissue = await _client.PostAuthAsync($"/invitation/{invite.Id}/reissue", manager);
        reissue.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var reissueError = await reissue.ReadContentAsync<TestResponseErrorJson>();
        reissueError.ErrorMessages.ShouldBe([ResourcesErrorMessages.INVITATION_CANCELLED]);
        reissueError.ErrorCode.ShouldBe(nameof(ApiErrorCode.INVITATION_CANCELLED));

        // A fresh invitation to the same person can still be sent.
        var (fresh, _) = await factory.Invite(_client, manager, email);
        fresh.Status.ShouldBe(InvitationStatus.Pending);
    }

    [Fact]
    public async Task Cancel_ShouldFollowTheSendingRoleMatrix()
    {
        var (_, branch, _, admin) = await factory.SeedFullBranchContextAsync("AC matrix");
        var managerUser = await factory.SeedUserAsync();
        var manager = factory.IssueBranchToken(await factory.SeedBranchUserAsync(managerUser.Id, branch.Id, Role.Manager));
        var memberUser = await factory.SeedUserAsync();
        var member = factory.IssueBranchToken(await factory.SeedBranchUserAsync(memberUser.Id, branch.Id, Role.Member));
        var (adminInvite, _) = await factory.Invite(_client, admin, $"admin-{Guid.NewGuid():N}@example.invalid", Role.Admin);
        var (memberInvite, _) = await factory.Invite(_client, admin, $"member-{Guid.NewGuid():N}@example.invalid");

        using var managerOnAdmin = await _client.PostAuthAsync($"/invitation/{adminInvite.Id}/cancel", manager);
        managerOnAdmin.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var managerReadsAdmin = await _client.GetAuthAsync($"/invitation/{adminInvite.Id}", manager);
        managerReadsAdmin.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        (await factory.ReloadAsync<Invitation>(adminInvite.Id))!.Status.ShouldBe(InvitationStatus.Pending);

        using var memberCancel = await _client.PostAuthAsync($"/invitation/{memberInvite.Id}/cancel", member);
        memberCancel.StatusCode.ShouldBe(HttpStatusCode.Forbidden);

        var (_, _, _, otherAdmin) = await factory.SeedFullBranchContextAsync("AC matrix other");
        using var otherBranch = await _client.PostAuthAsync($"/invitation/{memberInvite.Id}/cancel", otherAdmin);
        otherBranch.StatusCode.ShouldBe(HttpStatusCode.NotFound);

        using var managerOnMember = await _client.PostAuthAsync($"/invitation/{memberInvite.Id}/cancel", manager);
        managerOnMember.StatusCode.ShouldBe(HttpStatusCode.OK);
        using var adminOnAdmin = await _client.PostAuthAsync($"/invitation/{adminInvite.Id}/cancel", admin);
        adminOnAdmin.StatusCode.ShouldBe(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Cancel_ShouldRefuseAnAcceptedInvitation()
    {
        var (_, _, _, admin) = await factory.SeedFullBranchContextAsync("AC accepted");
        var user = await factory.SeedUserAsync();
        var (invite, token) = await factory.Invite(_client, admin, user.Email);
        using var accept = await _client.PostAuthAsync("/invitation/accept", new { token }, factory.IssueGlobalToken(user));
        accept.StatusCode.ShouldBe(HttpStatusCode.OK);

        using var cancel = await _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);
        cancel.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var error = await cancel.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorCode.ShouldBe(nameof(ApiErrorCode.INVITATION_ALREADY_ACCEPTED));
        (await factory.ReloadAsync<Invitation>(invite.Id))!.Status.ShouldBe(InvitationStatus.Accepted);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CancelAndAccept_AtTheSameMoment_ShouldHaveExactlyOneWinner(bool cancelFirst)
    {
        var (_, branch, _, admin) = await factory.SeedFullBranchContextAsync($"AC race accept {cancelFirst}");
        var user = await factory.SeedUserAsync();
        var (invite, token) = await factory.Invite(_client, admin, user.Email);
        var identity = factory.IssueGlobalToken(user);

        await using var held = await factory.HoldSecurity(SecurityRules.BranchKey(branch.Id), SecurityRules.EmailKey(user.Email));
        Task<HttpResponseMessage> first, second;
        if (cancelFirst)
        {
            first = _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);
            await held.WaitForWaitersAsync(1);
            second = _client.PostAuthAsync("/invitation/accept", new { token }, identity);
        }
        else
        {
            first = _client.PostAuthAsync("/invitation/accept", new { token }, identity);
            await held.WaitForWaitersAsync(1);
            second = _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);
        }

        await held.WaitForWaitersAsync(2);
        await held.ReleaseAsync();
        using var firstResponse = await first;
        using var secondResponse = await second;
        firstResponse.StatusCode.ShouldBe(HttpStatusCode.OK, await firstResponse.Content.ReadAsStringAsync());
        secondResponse.StatusCode.ShouldBe(HttpStatusCode.Conflict);

        var stored = (await factory.ReloadAsync<Invitation>(invite.Id))!;
        var member = await factory.ReadDb(db => db.BranchUsers.AnyAsync(m => m.BranchId == branch.Id && m.UserId == user.Id && m.Active));
        if (cancelFirst)
        {
            stored.Status.ShouldBe(InvitationStatus.Expired);
            stored.CancelledAt.ShouldNotBeNull();
            member.ShouldBeFalse();
            (await secondResponse.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.SECURITY_TOKEN_INVALID));
        }
        else
        {
            stored.Status.ShouldBe(InvitationStatus.Accepted);
            member.ShouldBeTrue();
            (await secondResponse.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.INVITATION_ALREADY_ACCEPTED));
        }
    }

    [Fact]
    public async Task CancelBeforeRegister_ShouldCreateNoAccount()
    {
        var (_, branch, _, admin) = await factory.SeedFullBranchContextAsync("AC race register");
        var email = $"register-race-{Guid.NewGuid():N}@example.invalid";
        var (invite, token) = await factory.Invite(_client, admin, email);
        await using var held = await factory.HoldSecurity(SecurityRules.BranchKey(branch.Id), SecurityRules.EmailKey(email));
        var cancel = _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);
        await held.WaitForWaitersAsync(1);
        var register = _client.PostAsJsonAsync("/invitation/register",
            new RequestRegisterInvitationJson { Token = token, Name = "Pessoa", Password = TestSeeder.DefaultPassword });
        await held.WaitForWaitersAsync(2);
        await held.ReleaseAsync();
        using var cancelled = await cancel;
        using var registered = await register;
        cancelled.StatusCode.ShouldBe(HttpStatusCode.OK);
        registered.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await factory.ReadDb(db => db.Users.CountAsync(u => u.Email == email))).ShouldBe(0);
    }

    [Fact]
    public async Task RegisterBeforeCancel_ShouldJoin_AndTheCancelIsRefused()
    {
        var (_, branch, _, admin) = await factory.SeedFullBranchContextAsync("AC race register first");
        var email = $"register-first-{Guid.NewGuid():N}@example.invalid";
        var (invite, token) = await factory.Invite(_client, admin, email);
        await using var held = await factory.HoldSecurity(SecurityRules.BranchKey(branch.Id), SecurityRules.EmailKey(email));
        var register = _client.PostAsJsonAsync("/invitation/register",
            new RequestRegisterInvitationJson { Token = token, Name = "Pessoa", Password = TestSeeder.DefaultPassword });
        await held.WaitForWaitersAsync(1);
        var cancel = _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);
        await held.WaitForWaitersAsync(2);
        await held.ReleaseAsync();
        using var registered = await register;
        using var cancelled = await cancel;
        registered.StatusCode.ShouldBe(HttpStatusCode.Created, await registered.Content.ReadAsStringAsync());
        cancelled.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await factory.ReloadAsync<Invitation>(invite.Id))!.Status.ShouldBe(InvitationStatus.Accepted);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CancelAndReissue_AtTheSameMoment_ShouldHaveExactlyOneWinner(bool cancelFirst)
    {
        var (_, branch, _, admin) = await factory.SeedFullBranchContextAsync($"AC race reissue {cancelFirst}");
        var email = $"reissue-cancel-{Guid.NewGuid():N}@example.invalid";
        var (invite, _) = await factory.Invite(_client, admin, email);
        await using var held = await factory.HoldSecurity(SecurityRules.BranchKey(branch.Id), SecurityRules.EmailKey(email));
        var cancelTask = cancelFirst ? _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin) : null;
        var reissueTask = cancelFirst ? null : _client.PostAuthAsync($"/invitation/{invite.Id}/reissue", admin);
        await held.WaitForWaitersAsync(1);
        cancelTask ??= _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);
        reissueTask ??= _client.PostAuthAsync($"/invitation/{invite.Id}/reissue", admin);
        await held.WaitForWaitersAsync(2);
        await held.ReleaseAsync();
        using var cancel = await cancelTask;
        using var reissue = await reissueTask;

        // Exactly one of the two wins, in either order (review round 1).
        var stored = (await factory.ReloadAsync<Invitation>(invite.Id))!;
        if (cancelFirst)
        {
            cancel.StatusCode.ShouldBe(HttpStatusCode.OK);
            reissue.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            (await reissue.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.INVITATION_CANCELLED));
            stored.CancelledAt.ShouldNotBeNull();
            stored.Status.ShouldBe(InvitationStatus.Expired);
        }
        else
        {
            reissue.StatusCode.ShouldBe(HttpStatusCode.OK, await reissue.Content.ReadAsStringAsync());
            var reissued = await reissue.ReadContentAsync<ResponseInvitationJson>();
            reissued.Status.ShouldBe(InvitationStatus.Pending);
            reissued.DeliveryStatus.ShouldBe(MailDeliveryStatus.Sent);
            cancel.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            var error = await cancel.ReadContentAsync<TestResponseErrorJson>();
            error.ErrorMessages.ShouldBe([ResourcesErrorMessages.INVITATION_CHANGED]);
            error.ErrorCode.ShouldBe(nameof(ApiErrorCode.INVITATION_CHANGED));
            stored.CancelledAt.ShouldBeNull();
            stored.Status.ShouldBe(InvitationStatus.Pending);
            // The reissued link is the live capability.
            var link = await factory.SecurityMail.WaitToken(email, 1);
            using var preview = await _client.PostAsJsonAsync("/invitation/preview", new { token = link });
            preview.StatusCode.ShouldBe(HttpStatusCode.OK);
        }
    }

    [Fact]
    public async Task StaleCancelConfirmation_ShouldNotRevokeALinkReissuedSince()
    {
        // Review round 2: the confirmation was opened on revision 1, the invitation was reissued (revision 2) and its
        // new link works; confirming the old dialog afterwards must not revoke that new link.
        var (_, _, _, admin) = await factory.SeedFullBranchContextAsync("AC stale confirmation");
        var email = $"stale-cancel-{Guid.NewGuid():N}@example.invalid";
        var (invite, _) = await factory.Invite(_client, admin, email);
        invite.IssueRevision.ShouldBe(1);

        using var reissue = await _client.PostAuthAsync($"/invitation/{invite.Id}/reissue", admin);
        reissue.StatusCode.ShouldBe(HttpStatusCode.OK, await reissue.Content.ReadAsStringAsync());
        (await reissue.ReadContentAsync<ResponseInvitationJson>()).IssueRevision.ShouldBe(2);
        var link = await factory.SecurityMail.WaitToken(email, 1);
        using (var preview = await _client.PostAsJsonAsync("/invitation/preview", new { token = link }))
            preview.StatusCode.ShouldBe(HttpStatusCode.OK);

        using var stale = await _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", new { issueRevision = 1 }, admin);
        stale.StatusCode.ShouldBe(HttpStatusCode.Conflict, await stale.Content.ReadAsStringAsync());
        var error = await stale.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldBe([ResourcesErrorMessages.INVITATION_CHANGED]);
        error.ErrorCode.ShouldBe(nameof(ApiErrorCode.INVITATION_CHANGED));
        var stored = (await factory.ReloadAsync<Invitation>(invite.Id))!;
        stored.Status.ShouldBe(InvitationStatus.Pending);
        stored.CancelledAt.ShouldBeNull();
        stored.CancelledByUserId.ShouldBeNull();
        stored.IssueRevision.ShouldBe(2);
        using (var preview = await _client.PostAsJsonAsync("/invitation/preview", new { token = link }))
            preview.StatusCode.ShouldBe(HttpStatusCode.OK);

        // Deciding again on the revision now shown cancels it.
        using var current = await _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", new { issueRevision = 2 }, admin);
        current.StatusCode.ShouldBe(HttpStatusCode.OK, await current.Content.ReadAsStringAsync());
        (await current.ReadContentAsync<ResponseInvitationJson>()).CancelledAt.ShouldNotBeNull();
        using (var preview = await _client.PostAsJsonAsync("/invitation/preview", new { token = link }))
            preview.StatusCode.ShouldBe(HttpStatusCode.Conflict);
    }

    [Theory]
    [InlineData("declined")]
    [InlineData("naturally-expired")]
    [InlineData("stored-expired")]
    [InlineData("accepted")]
    public async Task Cancel_ShouldRefuseAnInvitationThatIsNotPending_AndKeepItsStateAndAudit(string state)
    {
        var (_, _, _, admin) = await factory.SeedFullBranchContextAsync($"AC not pending {state}");
        var user = await factory.SeedUserAsync();
        var (invite, token) = await factory.Invite(_client, admin, user.Email);
        switch (state)
        {
            case "declined":
                (await _client.PostAsJsonAsync("/invitation/decline", new { token })).StatusCode.ShouldBe(HttpStatusCode.NoContent);
                break;
            case "naturally-expired":
                await factory.UpdateDb(async db => (await db.Invitations.FindAsync(invite.Id))!.ExpiresAt = DateTime.UtcNow.AddMinutes(-1));
                break;
            case "stored-expired":
                await factory.UpdateDb(async db => (await db.Invitations.FindAsync(invite.Id))!.Status = InvitationStatus.Expired);
                break;
            case "accepted":
                (await _client.PostAuthAsync("/invitation/accept", new { token }, factory.IssueGlobalToken(user))).StatusCode.ShouldBe(HttpStatusCode.OK);
                break;
        }
        var before = (await factory.ReloadAsync<Invitation>(invite.Id))!;

        using var cancel = await _client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);

        cancel.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await cancel.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(state == "accepted"
            ? nameof(ApiErrorCode.INVITATION_ALREADY_ACCEPTED)
            : nameof(ApiErrorCode.INVITATION_NOT_PENDING));
        var after = (await factory.ReloadAsync<Invitation>(invite.Id))!;
        after.Status.ShouldBe(before.Status);
        after.CancelledAt.ShouldBeNull();
        after.CancelledByUserId.ShouldBeNull();
        after.RespondedAt.ShouldBe(before.RespondedAt);
    }

    [Fact]
    public async Task CancelBeforeGoogleSignIn_ShouldCreateNoAccount_AndAnswerLikeAnUnusableLink()
    {
        var verifier = new TestGoogleVerifier();
        await using var host = factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.RemoveAll<IGoogleIdentityVerifier>();
            services.AddSingleton<IGoogleIdentityVerifier>(verifier);
        }));
        using var client = host.CreateClient();
        var (_, branch, _, admin) = await factory.SeedFullBranchContextAsync("AC race google");
        var email = $"google-race-{Guid.NewGuid():N}@gmail.com";
        // The invitation goes through the shared host, whose mail capture holds the link.
        var (invite, token) = await factory.Invite(_client, admin, email);
        using var challengeResponse = await client.PostAsync("/user/google/challenge", null);
        var challenge = await challengeResponse.ReadContentAsync<ResponseGoogleChallengeJson>();
        var idToken = verifier.Accept(email, "subject-" + Guid.NewGuid().ToString("N"), challenge.Nonce);

        await using var held = await factory.HoldSecurity(SecurityRules.BranchKey(branch.Id), SecurityRules.EmailKey(email));
        var cancel = client.PostAuthAsync($"/invitation/{invite.Id}/cancel", admin);
        await held.WaitForWaitersAsync(1);
        var signIn = client.PostAsJsonAsync("/user/google/sign-in", new RequestGoogleSignInJson
        {
            ChallengeId = challenge.ChallengeId, State = challenge.State, IdToken = idToken, InvitationToken = token, Name = "Pessoa"
        });
        await held.WaitForWaitersAsync(2);
        await held.ReleaseAsync();
        using var cancelled = await cancel;
        using var signedIn = await signIn;
        cancelled.StatusCode.ShouldBe(HttpStatusCode.OK);
        signedIn.StatusCode.ShouldBe(HttpStatusCode.Conflict, await signedIn.Content.ReadAsStringAsync());
        (await signedIn.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.SECURITY_TOKEN_INVALID));
        (await factory.ReadDb(db => db.Users.CountAsync(u => u.Email == email))).ShouldBe(0);
    }
}
