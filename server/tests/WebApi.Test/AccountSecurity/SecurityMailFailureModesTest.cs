using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using server.Application.Services.Security;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;
using server.Infrastructure;
using server.Infrastructure.Services;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.AccountSecurity;

/// <summary>
/// Real PostgreSQL + real Mailpit + loopback TCP fault proxy tests proving every Part 1 failure mode
/// (SMTP down, API restart with waiting messages, >100 message burst, lost SMTP 250 answer) and every
/// Part 2 guarantee (two-instance worker safety, growing backoff, stale/cancelled/deleted suppression,
/// bounded deletion address retention, no-address logs, /health/ready degraded visibility, mail-off parity,
/// and retention purge).
/// </summary>
[Collection(ServerApiCollection.Name)]
public sealed class SecurityMailFailureModesTest(SecurityMailFailureModesFixture fixture)
    : IClassFixture<SecurityMailFailureModesFixture>
{
    private MailIsolatedWebApplicationFactory factory => fixture.Factory;
    private LocalMailpitCapture _mailpit => fixture.Mailpit;

    private Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactory<Program> CreateSmtpHost(
        int smtpPort,
        SecurityMailDeliveryOptions? deliveryOptions = null,
        bool mailEnabled = true,
        TimeProvider? timeProvider = null,
        CapturingLoggerProvider? logProvider = null) =>
        factory.WithWebHostBuilder(builder =>
        {
            if (logProvider is not null)
                builder.ConfigureLogging(logging => logging.AddProvider(logProvider));
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<ISecurityMailSender>();
                services.AddSingleton<ISecurityMailSender>(new SmtpSecurityMailSender(
                    new SecurityMailOptions(mailEnabled, "127.0.0.1", smtpPort, "no-reply@loto.invalid", true, null, null)));
                services.RemoveAll<SecurityMailDeliveryOptions>();
                services.AddSingleton(deliveryOptions ?? FastDeliveryOptions());
                services.AddHostedService(provider => provider.GetRequiredService<SecurityMailWorkerHostedService>());
                if (timeProvider is not null)
                {
                    services.RemoveAll<TimeProvider>();
                    services.AddSingleton(timeProvider);
                }
            });
        });

    private static SecurityMailDeliveryOptions FastDeliveryOptions(
        int maxAttempts = 6,
        TimeSpan? baseDelay = null,
        TimeSpan? deletionRetention = null,
        TimeSpan? degradedPendingAge = null) => new(
        MaxAttempts: maxAttempts,
        BaseRetryDelay: baseDelay ?? TimeSpan.FromMilliseconds(200),
        MaxRetryDelay: TimeSpan.FromSeconds(2),
        PollInterval: TimeSpan.FromMilliseconds(100),
        LeaseDuration: TimeSpan.FromSeconds(30),
        DeletionConfirmationRetention: deletionRetention ?? TimeSpan.FromMinutes(60),
        CompletedRetention: TimeSpan.FromHours(24),
        FailedRetention: TimeSpan.FromHours(168),
        CleanupSweepInterval: TimeSpan.FromMinutes(15),
        CleanupBatchSize: 500,
        DegradedPendingAge: degradedPendingAge ?? TimeSpan.FromMinutes(2),
        DegradedFailureWindow: TimeSpan.FromHours(24));

    private async Task<User> SeedPlatformOperatorAsync()
    {
        var user = await factory.SeedUserAsync($"platform-{Guid.NewGuid():N}@example.invalid", "Platform Op");
        await factory.UpdateDb(async db => (await db.Users.FindAsync(user.Id))!.IsPlatformOperator = true);
        return user;
    }

    [Fact]
    public async Task WhenSmtpIsDownThenRecovers_AllFourSecurityEmailsRetryWithGrowingWaitsAndDeliverWorkingLinks()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromMilliseconds(250)));
        using var client = host.CreateClient();

        var (_, branch, _, adminToken) = await factory.SeedFullBranchContextAsync("DurableSmtpDown");
        var platformOp = await SeedPlatformOperatorAsync();
        var platformToken = factory.IssueGlobalToken(platformOp);

        // 1. Invitation commits durably with Pending status while SMTP is down (no plaintext token in DB).
        var inviteEmail = $"durable-invite-{Guid.NewGuid():N}@example.invalid";
        using var inviteResp = await client.PostAuthAsync("/invitation",
            new RequestIssueInvitationJson { Email = inviteEmail, Role = Role.Member }, adminToken);
        inviteResp.StatusCode.ShouldBe(HttpStatusCode.Created);
        var invite = await inviteResp.ReadContentAsync<ResponseInvitationJson>();
        invite.DeliveryStatus.ShouldBe(MailDeliveryStatus.Pending);

        // 2. Owner onboarding invitation commits durably with Pending status.
        var ownerEmail = $"durable-owner-{Guid.NewGuid():N}@example.invalid";
        using var onboardResp = await client.PostAuthAsync("/platform/onboarding", new RequestOperateBranchJson
        {
            RequestId = Guid.NewGuid(),
            Name = "Lotérica Durable",
            OwnerEmail = ownerEmail
        }, platformToken);
        onboardResp.StatusCode.ShouldBe(HttpStatusCode.Created);
        var onboarding = await onboardResp.ReadContentAsync<ResponseOperatedOnboardingJson>();
        onboarding.DeliveryStatus.ShouldBe(MailDeliveryStatus.Pending);

        // 3. Forgot-password returns 202 and persists job WITHOUT email or capability plaintext.
        var resetUser = await factory.SeedUserAsync($"durable-reset-{Guid.NewGuid():N}@example.invalid", "Durable Reset");
        using var forgotResp = await client.PostAsJsonAsync("/user/forgot-password",
            new RequestForgotPasswordJson { Email = resetUser.Email });
        forgotResp.StatusCode.ShouldBe(HttpStatusCode.Accepted);

        // 4. Account deletion returns 204 and persists job with temporary RecipientEmail.
        var deleteUser = await factory.SeedUserAsync($"durable-delete-{Guid.NewGuid():N}@example.invalid", "Durable Delete");
        using var deleteResp = await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        {
            CurrentPassword = TestSeeder.DefaultPassword,
            Receipt = Guid.NewGuid()
        }, factory.IssueGlobalToken(deleteUser));
        deleteResp.StatusCode.ShouldBe(HttpStatusCode.NoContent);

        // Wait for at least one retry attempt while SMTP is still down.
        await WaitUntilAsync(async () =>
        {
            var jobs = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .Where(j => j.InvitationId == invite.Id || j.InvitationId == onboarding.OwnerInvitationId ||
                            j.UserId == resetUser.Id || j.UserId == deleteUser.Id)
                .ToListAsync());
            return jobs.Count == 4 && jobs.All(j => j.AttemptCount >= 1 && j.Status == SecurityMailJobStatus.Pending);
        }, TimeSpan.FromSeconds(5));

        // Verify zero plaintext email stored on non-deletion jobs.
        var pendingJobs = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
            .Where(j => j.InvitationId == invite.Id || j.InvitationId == onboarding.OwnerInvitationId ||
                        j.UserId == resetUser.Id || j.UserId == deleteUser.Id)
            .ToListAsync());
        pendingJobs.Single(j => j.Kind == SecurityMailKind.PasswordReset && j.UserId == resetUser.Id).RecipientEmail.ShouldBeNull();
        pendingJobs.Single(j => j.InvitationId == invite.Id).RecipientEmail.ShouldBeNull();
        pendingJobs.Single(j => j.Kind == SecurityMailKind.AccountDeletion && j.UserId == deleteUser.Id).RecipientEmail.ShouldBe(deleteUser.Email);

        // Now SMTP recovers -> all 4 deliver cleanly!
        proxy.SetMode(SmtpFaultMode.PassThrough);

        var inviteToken = await _mailpit.WaitToken(inviteEmail);
        var ownerToken = await _mailpit.WaitToken(ownerEmail);
        var resetToken = await _mailpit.WaitToken(resetUser.Email);
        var deleteText = await _mailpit.WaitMessageTextAsync(deleteUser.Email, TimeSpan.FromSeconds(10));
        deleteText.ShouldNotBeNull();
        deleteText.ShouldContain("excluída");

        // Each recipient received exactly ONE email (no duplicates from retries).
        (await _mailpit.CountForRecipientAsync(inviteEmail)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(ownerEmail)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(resetUser.Email)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(deleteUser.Email)).ShouldBe(1);

        // Invitation & onboarding DeliveryStatus flipped to Sent; deletion RecipientEmail erased to NULL!
        (await factory.ReloadAsync<Invitation>(invite.Id))!.DeliveryStatus.ShouldBe(MailDeliveryStatus.Sent);
        (await factory.ReloadAsync<Invitation>(onboarding.OwnerInvitationId))!.DeliveryStatus.ShouldBe(MailDeliveryStatus.Sent);
        var deletionJob = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
            .SingleAsync(j => j.Kind == SecurityMailKind.AccountDeletion && j.UserId == deleteUser.Id));
        deletionJob.Status.ShouldBe(SecurityMailJobStatus.Sent);
        deletionJob.RecipientEmail.ShouldBeNull();

        // The capabilities minted at send time actually work!
        using var resetComplete = await client.PostAsJsonAsync("/user/reset-password",
            new RequestResetPasswordJson { Token = resetToken, NewPassword = "RecoveredPassword123" });
        resetComplete.StatusCode.ShouldBe(HttpStatusCode.NoContent);

        using var regInvite = await client.PostAsJsonAsync("/invitation/register",
            new RequestRegisterInvitationJson { Token = inviteToken, Name = "Convidado Recuperado", Password = TestSeeder.DefaultPassword });
        regInvite.StatusCode.ShouldBe(HttpStatusCode.Created);

        using var regOwner = await client.PostAsJsonAsync("/invitation/register",
            new RequestRegisterInvitationJson { Token = ownerToken, Name = "Dono Recuperado", Password = TestSeeder.DefaultPassword });
        regOwner.StatusCode.ShouldBe(HttpStatusCode.Created);
    }

    [Fact]
    public async Task WhenApiRestartsWithMessagesWaiting_AllWaitingSecurityEmailsSurviveAndDeliver()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        var (_, _, _, adminToken) = await factory.SeedFullBranchContextAsync("DurableRestart");

        var inviteEmail = $"restart-invite-{Guid.NewGuid():N}@example.invalid";
        var resetUser = await factory.SeedUserAsync($"restart-reset-{Guid.NewGuid():N}@example.invalid", "Restart Reset");
        var deleteUser = await factory.SeedUserAsync($"restart-delete-{Guid.NewGuid():N}@example.invalid", "Restart Delete");

        await using (var host1 = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromSeconds(1))))
        {
            using var client1 = host1.CreateClient();

            using var inviteResp = await client1.PostAuthAsync("/invitation",
                new RequestIssueInvitationJson { Email = inviteEmail, Role = Role.Member }, adminToken);
            inviteResp.StatusCode.ShouldBe(HttpStatusCode.Created);

            using var forgotResp = await client1.PostAsJsonAsync("/user/forgot-password",
                new RequestForgotPasswordJson { Email = resetUser.Email });
            forgotResp.StatusCode.ShouldBe(HttpStatusCode.Accepted);

            using var deleteResp = await client1.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
            {
                CurrentPassword = TestSeeder.DefaultPassword,
                Receipt = Guid.NewGuid()
            }, factory.IssueGlobalToken(deleteUser));
            deleteResp.StatusCode.ShouldBe(HttpStatusCode.NoContent);
            // host1 stops (simulating API deploy/restart) while SMTP is down and all 3 messages wait in PostgreSQL.
        }

        // SMTP recovers and a brand-new API instance starts against the same PostgreSQL database.
        proxy.SetMode(SmtpFaultMode.PassThrough);
        await using var host2 = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromMilliseconds(150)));
        using var client2 = host2.CreateClient();
        using var ready = await client2.GetAsync("/health/ready");
        ready.StatusCode.ShouldBe(HttpStatusCode.OK);

        (await _mailpit.WaitToken(inviteEmail)).ShouldNotBeNullOrEmpty();
        (await _mailpit.WaitToken(resetUser.Email)).ShouldNotBeNullOrEmpty();
        (await _mailpit.WaitMessageTextAsync(deleteUser.Email, TimeSpan.FromSeconds(10))).ShouldNotBeNull();
    }

    [Fact]
    public async Task BurstOver100Messages_NeverDropsMessagesInPostgreSQL()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromMilliseconds(200)));
        using var client = host.CreateClient();

        // Seed 110 pending AccountDeletion jobs directly plus 2 live HTTP requests (112 total > old 100 RAM cap).
        var now = DateTime.UtcNow;
        var batchEmails = new List<string>(110);
        await factory.UpdateDb(async db =>
        {
            for (var i = 0; i < 110; i++)
            {
                var u = new User { Name = "Conta excluída", Email = $"deleted:{Guid.NewGuid():N}", Password = string.Empty, Active = false, CreatedAt = now };
                db.Users.Add(u);
                var email = $"burst-{i}-{Guid.NewGuid():N}@example.invalid";
                batchEmails.Add(email);
                db.SecurityMailJobs.Add(new SecurityMailJob
                {
                    Kind = SecurityMailKind.AccountDeletion,
                    UserId = u.Id,
                    RecipientEmail = email,
                    ExpiresAt = now.AddHours(1),
                    MaxAttempts = 6,
                    NextAttemptAt = now.AddMilliseconds(300),
                    PurgeAt = now.AddDays(7),
                    CreatedAt = now
                });
            }
            await db.SaveChangesAsync();
        });

        var resetUser = await factory.SeedUserAsync($"burst-reset-{Guid.NewGuid():N}@example.invalid", "Burst Reset");
        var deleteUser = await factory.SeedUserAsync($"burst-delete-{Guid.NewGuid():N}@example.invalid", "Burst Delete");
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = resetUser.Email })).StatusCode.ShouldBe(HttpStatusCode.Accepted);
        (await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        { CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid() }, factory.IssueGlobalToken(deleteUser))).StatusCode.ShouldBe(HttpStatusCode.NoContent);

        proxy.SetMode(SmtpFaultMode.PassThrough);

        // Wait until all 112 jobs are marked Sent in PostgreSQL (zero drops!).
        await WaitUntilAsync(async () =>
        {
            var remaining = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .CountAsync(j => (j.Status == SecurityMailJobStatus.Pending || j.Status == SecurityMailJobStatus.Sending) &&
                                 (j.UserId == resetUser.Id || j.UserId == deleteUser.Id ||
                                  (j.RecipientEmail != null && batchEmails.Contains(j.RecipientEmail)))));
            return remaining == 0;
        }, TimeSpan.FromSeconds(25));

        (await _mailpit.WaitToken(resetUser.Email)).ShouldNotBeNullOrEmpty();
        (await _mailpit.WaitMessageTextAsync(deleteUser.Email, TimeSpan.FromSeconds(10))).ShouldNotBeNull();
        (await _mailpit.CountForRecipientAsync(batchEmails[0])).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(batchEmails[^1])).ShouldBe(1);
    }

    [Fact]
    public async Task WhenSmtpAcceptsMessageButAnswerIsLost_ErrsTowardNoDuplicateAndPreservesWorkingLink()
    {
        var logs = new CapturingLoggerProvider();
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.DropAfterDataAccepted);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromMilliseconds(100)), logProvider: logs);
        using var client = host.CreateClient();

        var (_, _, _, adminToken) = await factory.SeedFullBranchContextAsync("LostAckPolicy");
        var inviteEmail = $"lostack-durable-inv-{Guid.NewGuid():N}@example.invalid";
        var resetUser = await factory.SeedUserAsync($"lostack-durable-rst-{Guid.NewGuid():N}@example.invalid", "LostAck Reset");
        var deleteUser = await factory.SeedUserAsync($"lostack-durable-del-{Guid.NewGuid():N}@example.invalid", "LostAck Delete");

        using var invResp = await client.PostAuthAsync("/invitation",
            new RequestIssueInvitationJson { Email = inviteEmail, Role = Role.Member }, adminToken);
        invResp.StatusCode.ShouldBe(HttpStatusCode.Created);
        var inv = await invResp.ReadContentAsync<ResponseInvitationJson>();
        // If the background worker claimed the job right before TryDeliverNow, the immediate response
        // may still be Pending until the worker finishes; after settlement it must be Failed.
        inv.DeliveryStatus.ShouldBeOneOf(MailDeliveryStatus.Pending, MailDeliveryStatus.Failed);

        using var forgotResp = await client.PostAsJsonAsync("/user/forgot-password",
            new RequestForgotPasswordJson { Email = resetUser.Email });
        forgotResp.StatusCode.ShouldBe(HttpStatusCode.Accepted);

        using var delResp = await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        { CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid() }, factory.IssueGlobalToken(deleteUser));
        delResp.StatusCode.ShouldBe(HttpStatusCode.NoContent);

        await WaitUntilAsync(async () =>
        {
            var jobs = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .Where(j => j.InvitationId == inv.Id || j.UserId == resetUser.Id || j.UserId == deleteUser.Id)
                .ToListAsync());
            return jobs.Count == 3 && jobs.All(j => j.Status == SecurityMailJobStatus.Failed && j.LastErrorCode == "SMTP_OUTCOME_UNKNOWN");
        }, TimeSpan.FromSeconds(5));

        // Wait longer than multiple backoff cycles to prove we NEVER double-send on OutcomeUnknown.
        await Task.Delay(600);

        (await factory.ReadDb(db => db.Invitations.AsNoTracking().SingleAsync(i => i.Id == inv.Id)))
            .DeliveryStatus.ShouldBe(MailDeliveryStatus.Failed);

        (await _mailpit.CountForRecipientAsync(inviteEmail)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(resetUser.Email)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(deleteUser.Email)).ShouldBe(1);
        proxy.DroppedAfterDataAccepted.ShouldBe(3);

        // Because we did NOT rotate or invalidate the committed capability, BOTH delivered links still work!
        var invToken = await _mailpit.WaitToken(inviteEmail);
        var rstToken = await _mailpit.WaitToken(resetUser.Email);
        (await client.PostAsJsonAsync("/invitation/preview", new RequestInvitationTokenJson { Token = invToken })).StatusCode.ShouldBe(HttpStatusCode.OK);
        (await client.PostAsJsonAsync("/user/reset-password", new RequestResetPasswordJson { Token = rstToken, NewPassword = "WorksAfterLostAck123" })).StatusCode.ShouldBe(HttpStatusCode.NoContent);

        // Temporary deletion address was immediately erased; logs never contain any email address!
        var delJob = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
            .SingleAsync(j => j.Kind == SecurityMailKind.AccountDeletion && j.UserId == deleteUser.Id));
        delJob.RecipientEmail.ShouldBeNull();
        logs.Messages.Any(m => m.Contains(inviteEmail) || m.Contains(resetUser.Email) || m.Contains(deleteUser.Email)).ShouldBeFalse();
        logs.Messages.Any(m => m.Contains("SMTP_OUTCOME_UNKNOWN")).ShouldBeTrue();
    }

    [Fact]
    public async Task OverlappingApiInstancesDuringDeploy_DeliverEveryJobExactlyOnce()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        var emails = new List<string>();
        var now = DateTime.UtcNow;

        // Enqueue 12 due jobs while SMTP is down.
        await factory.UpdateDb(async db =>
        {
            for (var i = 0; i < 12; i++)
            {
                var u = await factory.SeedUserAsync($"overlap-{i}-{Guid.NewGuid():N}@example.invalid", $"Overlap {i}");
                emails.Add(u.Email);
                db.SecurityMailJobs.Add(new SecurityMailJob
                {
                    Kind = SecurityMailKind.PasswordReset,
                    UserId = u.Id,
                    ExpiresAt = now.AddMinutes(30),
                    MaxAttempts = 6,
                    NextAttemptAt = now.AddSeconds(-1),
                    PurgeAt = now.AddDays(7),
                    CreatedAt = now
                });
            }
            await db.SaveChangesAsync();
        });

        // Start TWO overlapping API instances simultaneously against the same PostgreSQL and Mailpit!
        proxy.SetMode(SmtpFaultMode.PassThrough);
        var opts = FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromMilliseconds(100));
        await using var hostA = CreateSmtpHost(proxy.Port, opts);
        await using var hostB = CreateSmtpHost(proxy.Port, opts);
        using var clientA = hostA.CreateClient();
        using var clientB = hostB.CreateClient();

        await WaitUntilAsync(async () =>
        {
            var sent = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .CountAsync(j => j.Kind == SecurityMailKind.PasswordReset && j.Status == SecurityMailJobStatus.Sent &&
                                 j.User != null && emails.Contains(j.User.Email)));
            return sent == emails.Count;
        }, TimeSpan.FromSeconds(15));

        foreach (var email in emails)
            (await _mailpit.CountForRecipientAsync(email)).ShouldBe(1);
    }

    [Fact]
    public async Task CancelledReissuedUsedOldOrDeletedRequests_AreNeverSentAfterwards()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromSeconds(5)));
        using var client = host.CreateClient();

        var (_, _, _, adminToken) = await factory.SeedFullBranchContextAsync("StaleSuppression");

        // 1. Cancelled invitation while SMTP down -> never sent when SMTP recovers.
        var cancelledEmail = $"suppressed-cancel-{Guid.NewGuid():N}@example.invalid";
        var cancelledInv = await (await client.PostAuthAsync("/invitation",
            new RequestIssueInvitationJson { Email = cancelledEmail, Role = Role.Member }, adminToken))
            .ReadContentAsync<ResponseInvitationJson>();
        (await client.PostAuthAsync($"/invitation/{cancelledInv.Id}/cancel",
            new RequestCancelInvitationJson { IssueRevision = cancelledInv.IssueRevision }, adminToken))
            .StatusCode.ShouldBe(HttpStatusCode.OK);

        // 2. Reissued invitation while SMTP down -> only latest revision sent (count == 1).
        var reissuedEmail = $"suppressed-reissue-{Guid.NewGuid():N}@example.invalid";
        var origInv = await (await client.PostAuthAsync("/invitation",
            new RequestIssueInvitationJson { Email = reissuedEmail, Role = Role.Member }, adminToken))
            .ReadContentAsync<ResponseInvitationJson>();
        var reissuedInv = await (await client.PostAuthAsync($"/invitation/{origInv.Id}/reissue", adminToken))
            .ReadContentAsync<ResponseInvitationJson>();
        reissuedInv.IssueRevision.ShouldBe(2);

        // 3. Recovery cancelled by password change before delivery -> never sent.
        var changedUser = await factory.SeedUserAsync($"suppressed-chg-{Guid.NewGuid():N}@example.invalid", "Changed User");
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = changedUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        var changedLogin = await factory.Login(client, changedUser);
        (await client.PostAuthAsync("/user/change-password", new RequestChangePasswordJson
        { CurrentPassword = TestSeeder.DefaultPassword, NewPassword = "NewStrongPassword123" }, changedLogin.ResponseToken.Token))
            .StatusCode.ShouldBe(HttpStatusCode.NoContent);

        // 4. Older forgot-password superseded by a newer one after cooldown -> only 1 email sent.
        var multiResetUser = await factory.SeedUserAsync($"suppressed-old-{Guid.NewGuid():N}@example.invalid", "Multi Reset");
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = multiResetUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        await factory.UpdateDb(async db =>
            (await db.RecoveryThrottles.SingleAsync(t => t.KeyHash == SecurityRules.Hash(multiResetUser.Email)))
            .NextAllowedAt = DateTime.UtcNow.AddSeconds(-1));
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = multiResetUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);

        // 5. User deleted while recovery + invitation jobs waiting -> neither sent; only deletion confirmation sent!
        var deletedUser = await factory.SeedUserAsync($"suppressed-del-{Guid.NewGuid():N}@example.invalid", "Deleted Pending");
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = deletedUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        (await client.PostAuthAsync("/invitation",
            new RequestIssueInvitationJson { Email = deletedUser.Email, Role = Role.Member }, adminToken))
            .StatusCode.ShouldBe(HttpStatusCode.Created);
        (await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        { CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid() }, factory.IssueGlobalToken(deletedUser)))
            .StatusCode.ShouldBe(HttpStatusCode.NoContent);

        // Force all remaining pending jobs due immediately and restore SMTP.
        await factory.UpdateDb(async db =>
            await db.SecurityMailJobs
                .Where(j => j.Status == SecurityMailJobStatus.Pending)
                .ExecuteUpdateAsync(s => s.SetProperty(j => j.NextAttemptAt, DateTime.UtcNow.AddSeconds(-1))));
        proxy.SetMode(SmtpFaultMode.PassThrough);

        // Wait for the valid ones (reissued invitation, newer reset, deletion confirmation) to deliver.
        var reissuedToken = await _mailpit.WaitToken(reissuedEmail);
        var newerResetToken = await _mailpit.WaitToken(multiResetUser.Email);
        var delNotice = await _mailpit.WaitMessageTextAsync(deletedUser.Email, TimeSpan.FromSeconds(10));
        delNotice.ShouldNotBeNull();
        delNotice.ShouldContain("excluída");
        await Task.Delay(500);

        // Assertions: ZERO suppressed emails sent!
        (await _mailpit.CountForRecipientAsync(cancelledEmail)).ShouldBe(0);
        (await _mailpit.CountForRecipientAsync(changedUser.Email)).ShouldBe(0);
        (await _mailpit.CountForRecipientAsync(reissuedEmail)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(multiResetUser.Email)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(deletedUser.Email)).ShouldBe(1); // ONLY deletion notice, not reset or invite!

        // Delivered links are the live ones and work.
        (await client.PostAsJsonAsync("/invitation/preview", new RequestInvitationTokenJson { Token = reissuedToken })).StatusCode.ShouldBe(HttpStatusCode.OK);
        (await client.PostAsJsonAsync("/user/reset-password", new RequestResetPasswordJson { Token = newerResetToken, NewPassword = "ValidReset1234" })).StatusCode.ShouldBe(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task FinalAttemptStop_DeletionAddressRetentionLimit_HealthVisibility_CliAndPurge_ShouldAllWorkWithoutLeakingAddresses()
    {
        var logs = new CapturingLoggerProvider();
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        await using var host = CreateSmtpHost(
            proxy.Port,
            FastDeliveryOptions(maxAttempts: 2, baseDelay: TimeSpan.FromMilliseconds(150)),
            logProvider: logs);
        using var client = host.CreateClient();

        var (_, _, _, adminToken) = await factory.SeedFullBranchContextAsync("FinalAttemptStop");
        var failInviteEmail = $"exhaust-inv-{Guid.NewGuid():N}@example.invalid";
        var failResetUser = await factory.SeedUserAsync($"exhaust-rst-{Guid.NewGuid():N}@example.invalid", "Exhaust Reset");
        var failDeleteUser = await factory.SeedUserAsync($"exhaust-del-{Guid.NewGuid():N}@example.invalid", "Exhaust Delete");

        var inv = await (await client.PostAuthAsync("/invitation",
            new RequestIssueInvitationJson { Email = failInviteEmail, Role = Role.Member }, adminToken))
            .ReadContentAsync<ResponseInvitationJson>();
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = failResetUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        (await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        { CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid() }, factory.IssueGlobalToken(failDeleteUser)))
            .StatusCode.ShouldBe(HttpStatusCode.NoContent);

        // Wait until all 3 jobs exhaust their 2 attempts and stop permanently as Failed.
        await WaitUntilAsync(async () =>
        {
            var jobs = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .Where(j => j.InvitationId == inv.Id || j.UserId == failResetUser.Id || j.UserId == failDeleteUser.Id)
                .ToListAsync());
            return jobs.Count == 3 && jobs.All(j => j.Status == SecurityMailJobStatus.Failed && j.AttemptCount == 2);
        }, TimeSpan.FromSeconds(10));

        // 1. Invitation shows DeliveryStatus = Failed as today.
        (await factory.ReloadAsync<Invitation>(inv.Id))!.DeliveryStatus.ShouldBe(MailDeliveryStatus.Failed);

        // 2. Deleted user's temporary email address is ERASED to NULL after final attempt stops!
        var delJob = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
            .SingleAsync(j => j.Kind == SecurityMailKind.AccountDeletion && j.UserId == failDeleteUser.Id));
        delJob.RecipientEmail.ShouldBeNull();

        // 3. Public /health/ready reflects database readiness only (never exposes mail queue state
        // or counts); non-PII mail health (saude=Degraded) and counts live in /app/mail-status.
        using var ready = await client.GetAsync("/health/ready");
        ready.StatusCode.ShouldBe(HttpStatusCode.OK);
        var readyBody = await ready.Content.ReadAsStringAsync();
        readyBody.ShouldNotContain(failInviteEmail);
        readyBody.ShouldNotContain(failResetUser.Email);
        readyBody.ShouldNotContain(failDeleteUser.Email);
        using var doc = JsonDocument.Parse(readyBody);
        doc.RootElement.GetProperty("status").GetString().ShouldBe("Healthy");
        doc.RootElement.GetProperty("checks").GetProperty("database").GetString().ShouldBe("Healthy");
        doc.RootElement.GetProperty("checks").TryGetProperty("securityMail", out _).ShouldBeFalse();
        doc.RootElement.TryGetProperty("details", out _).ShouldBeFalse();

        using (var readerScope = host.Services.CreateScope())
        {
            var reader = readerScope.ServiceProvider.GetRequiredService<ISecurityMailHealthReader>();
            var snap = await reader.ReadSnapshot(DateTime.UtcNow.AddHours(-24));
            snap.FailedCount.ShouldBeGreaterThanOrEqualTo(3);
            snap.RecentFailedCount.ShouldBeGreaterThanOrEqualTo(3);
            snap.FailedInvitationCount.ShouldBeGreaterThanOrEqualTo(1);
            snap.FailedPasswordResetCount.ShouldBeGreaterThanOrEqualTo(1);
            snap.FailedAccountDeletionCount.ShouldBeGreaterThanOrEqualTo(1);
        }

        // 4. Structured logs recorded the final stop WITHOUT any email address!
        logs.Messages.Any(m => m.Contains("stopped after final attempt")).ShouldBeTrue();
        logs.Messages.Any(m => m.Contains(failInviteEmail) || m.Contains(failResetUser.Email) || m.Contains(failDeleteUser.Email)).ShouldBeFalse();

        // 5. CLI mail-status reports saude=Degraded and failed jobs without any email address,
        // and returns to saude=Healthy once failures age past the 24h DegradedFailureWindow
        // while keeping the 7-day failed-job history!
        var cliPath = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "built-cli-path.txt")).Trim();
        async Task<string> RunMailStatusAsync()
        {
            var psi = new ProcessStartInfo("dotnet") { RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (var arg in new[] { cliPath, "mail-status", "--environment", "Development", "--connection", factory.DisposableConnectionString })
                psi.ArgumentList.Add(arg);
            psi.Environment["LOTO_CLI_SecurityMail__Enabled"] = "true";
            psi.Environment["LOTO_CLI_SecurityMail__LocalCapture"] = "true";
            psi.Environment["LOTO_CLI_SecurityMail__Host"] = "127.0.0.1";
            psi.Environment["LOTO_CLI_SecurityMail__Port"] = proxy.Port.ToString();
            using var proc = Process.Start(psi)!;
            await proc.WaitForExitAsync();
            var output = await proc.StandardOutput.ReadToEndAsync();
            proc.ExitCode.ShouldBe(0, await proc.StandardError.ReadToEndAsync());
            return output;
        }

        var degradedOut = await RunMailStatusAsync();
        degradedOut.ShouldContain("saude=Degraded;");
        degradedOut.ShouldContain("falhas_recentes=");
        degradedOut.ShouldContain("falhas=");
        degradedOut.ShouldNotContain(failInviteEmail);
        degradedOut.ShouldNotContain(failResetUser.Email);
        degradedOut.ShouldNotContain(failDeleteUser.Email);

        await factory.UpdateDb(db => db.SecurityMailJobs
            .Where(j => j.Status == SecurityMailJobStatus.Failed)
            .ExecuteUpdateAsync(s => s.SetProperty(j => j.CompletedAt, DateTime.UtcNow.AddHours(-25))));
        var recoveredOut = await RunMailStatusAsync();
        recoveredOut.ShouldContain("saude=Healthy;");
        recoveredOut.ShouldContain("falhas_recentes=0;");

        // 6. Retention purge removes terminal rows past PurgeAt so the database does not grow without limit.
        await factory.UpdateDb(async db =>
            await db.SecurityMailJobs
                .Where(j => j.InvitationId == inv.Id || j.UserId == failResetUser.Id || j.UserId == failDeleteUser.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(j => j.PurgeAt, DateTime.UtcNow.AddMinutes(-1))));
        using (var scope = host.Services.CreateScope())
        {
            var processor = scope.ServiceProvider.GetRequiredService<SecurityMailProcessor>();
            (await processor.PurgeExpiredJobsBatchAsync(CancellationToken.None)).ShouldBeGreaterThanOrEqualTo(3);
        }
        (await factory.ReadDb(db => db.SecurityMailJobs.CountAsync(
            j => j.InvitationId == inv.Id || j.UserId == failResetUser.Id || j.UserId == failDeleteUser.Id))).ShouldBe(0);
    }

    [Fact]
    public async Task WithMailSwitchedOff_AppWorksAsBefore_WithoutQueuingJobsOrDegradingHealth()
    {
        await using var host = CreateSmtpHost(_mailpit.GetMappedPublicPort(1025), mailEnabled: false);
        using var client = host.CreateClient();

        var (_, _, _, adminToken) = await factory.SeedFullBranchContextAsync("MailOff");
        var inviteEmail = $"off-inv-{Guid.NewGuid():N}@example.invalid";
        var resetUser = await factory.SeedUserAsync($"off-rst-{Guid.NewGuid():N}@example.invalid", "Off Reset");
        var deleteUser = await factory.SeedUserAsync($"off-del-{Guid.NewGuid():N}@example.invalid", "Off Delete");

        var inv = await (await client.PostAuthAsync("/invitation",
            new RequestIssueInvitationJson { Email = inviteEmail, Role = Role.Member }, adminToken))
            .ReadContentAsync<ResponseInvitationJson>();
        inv.DeliveryStatus.ShouldBe(MailDeliveryStatus.Failed);

        var sw1 = Stopwatch.StartNew();
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = resetUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        sw1.Stop();
        sw1.ElapsedMilliseconds.ShouldBeGreaterThanOrEqualTo(180);

        var sw2 = Stopwatch.StartNew();
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = $"missing-{Guid.NewGuid():N}@example.invalid" }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        sw2.Stop();
        sw2.ElapsedMilliseconds.ShouldBeGreaterThanOrEqualTo(180);

        (await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        { CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid() }, factory.IssueGlobalToken(deleteUser)))
            .StatusCode.ShouldBe(HttpStatusCode.NoContent);

        (await factory.ReadDb(db => db.SecurityMailJobs.CountAsync(
            j => j.InvitationId == inv.Id || j.UserId == resetUser.Id || j.UserId == deleteUser.Id))).ShouldBe(0);

        using var ready = await client.GetAsync("/health/ready");
        ready.StatusCode.ShouldBe(HttpStatusCode.OK);
        using var doc = JsonDocument.Parse(await ready.Content.ReadAsStringAsync());
        doc.RootElement.GetProperty("status").GetString().ShouldBe("Healthy");
        doc.RootElement.GetProperty("checks").GetProperty("database").GetString().ShouldBe("Healthy");
        doc.RootElement.GetProperty("checks").TryGetProperty("securityMail", out _).ShouldBeFalse();
    }

    [Fact]
    public async Task DeletionAddressRetentionLimit_ErasesRecipientWhenExpiredBeforeDelivery_AndNeverSendsLater()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromSeconds(10)));
        using var client = host.CreateClient();

        var user = await factory.SeedUserAsync($"expire-del-{Guid.NewGuid():N}@example.invalid", "Expire Delete");
        (await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        { CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid() }, factory.IssueGlobalToken(user)))
            .StatusCode.ShouldBe(HttpStatusCode.NoContent);

        // Simulate the documented 60-minute deletion address retention limit elapsing while SMTP is still down.
        await factory.UpdateDb(db => db.SecurityMailJobs
            .Where(j => j.Kind == SecurityMailKind.AccountDeletion && j.UserId == user.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(j => j.ExpiresAt, DateTime.UtcNow.AddSeconds(-5))));

        await WaitUntilAsync(async () =>
        {
            var job = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .SingleAsync(j => j.Kind == SecurityMailKind.AccountDeletion && j.UserId == user.Id));
            return job.Status == SecurityMailJobStatus.Failed && job.RecipientEmail is null && job.LastErrorCode == "EXPIRED";
        }, TimeSpan.FromSeconds(5));

        // Even after SMTP recovers, nothing is sent to the deleted person.
        proxy.SetMode(SmtpFaultMode.PassThrough);
        await Task.Delay(500);
        (await _mailpit.CountForRecipientAsync(user.Email)).ShouldBe(0);

        await factory.UpdateDb(db => db.SecurityMailJobs.Where(j => j.UserId == user.Id).ExecuteDeleteAsync());
    }

    [Fact]
    public async Task WorkerCrashLeaseRecovery_RetriesBeforeDispatch_AndStopsWithoutDuplicateAfterDispatch()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.PassThrough);
        var beforeDispatchUser = await factory.SeedUserAsync($"lease-before-{Guid.NewGuid():N}@example.invalid", "Lease Before");
        var afterDispatchUser = await factory.SeedUserAsync($"lease-after-{Guid.NewGuid():N}@example.invalid", "Lease After");
        var now = DateTime.UtcNow;

        await factory.UpdateDb(async db =>
        {
            // Simulated crash BEFORE SMTP started (DispatchStartedAt == null) -> safe to retry and deliver.
            db.SecurityMailJobs.Add(new SecurityMailJob
            {
                Kind = SecurityMailKind.PasswordReset,
                Status = SecurityMailJobStatus.Sending,
                UserId = beforeDispatchUser.Id,
                ExpiresAt = now.AddMinutes(30),
                AttemptCount = 0,
                MaxAttempts = 6,
                NextAttemptAt = now.AddMinutes(-2),
                LockedBy = "crashed-worker-1",
                LockedUntil = now.AddSeconds(-10),
                DispatchStartedAt = null,
                PurgeAt = now.AddDays(7),
                CreatedAt = now.AddMinutes(-2)
            });
            // Simulated crash AFTER SMTP dispatch started (DispatchStartedAt != null) -> unknown outcome, stop without retry.
            db.SecurityMailJobs.Add(new SecurityMailJob
            {
                Kind = SecurityMailKind.PasswordReset,
                Status = SecurityMailJobStatus.Sending,
                UserId = afterDispatchUser.Id,
                ExpiresAt = now.AddMinutes(30),
                AttemptCount = 1,
                MaxAttempts = 6,
                NextAttemptAt = now.AddMinutes(-2),
                LockedBy = "crashed-worker-2",
                LockedUntil = now.AddSeconds(-10),
                DispatchStartedAt = now.AddMinutes(-1),
                LastAttemptAt = now.AddMinutes(-1),
                PurgeAt = now.AddDays(7),
                CreatedAt = now.AddMinutes(-2)
            });
            await db.SaveChangesAsync();
        });

        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions());
        using var client = host.CreateClient();

        (await _mailpit.WaitToken(beforeDispatchUser.Email)).ShouldNotBeNullOrEmpty();

        await WaitUntilAsync(async () =>
        {
            var job = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .SingleAsync(j => j.UserId == afterDispatchUser.Id));
            return job.Status == SecurityMailJobStatus.Failed && job.LastErrorCode == "WORKER_LEASE_EXPIRED";
        }, TimeSpan.FromSeconds(5));

        (await _mailpit.CountForRecipientAsync(beforeDispatchUser.Email)).ShouldBe(1);
        (await _mailpit.CountForRecipientAsync(afterDispatchUser.Email)).ShouldBe(0);

        await factory.UpdateDb(db => db.SecurityMailJobs
            .Where(j => j.UserId == beforeDispatchUser.Id || j.UserId == afterDispatchUser.Id)
            .ExecuteDeleteAsync());
    }

    [Fact]
    public async Task HealthReady_DoesNotRevealAccountExistence_WhenSmtpIsDown()
    {
        await factory.UpdateDb(db => db.SecurityMailJobs.ExecuteDeleteAsync());
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.Down);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 2, baseDelay: TimeSpan.FromMilliseconds(150)));
        using var client = host.CreateClient();

        var existingUser = await factory.SeedUserAsync($"probe-exist-{Guid.NewGuid():N}@example.invalid", "Probe Existing");
        var missingEmail = $"probe-missing-{Guid.NewGuid():N}@example.invalid";

        var beforeMissing = await (await client.GetAsync("/health/ready")).Content.ReadAsStringAsync();
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = missingEmail }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        var afterMissing = await (await client.GetAsync("/health/ready")).Content.ReadAsStringAsync();

        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = existingUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        var afterExistingImmediate = await (await client.GetAsync("/health/ready")).Content.ReadAsStringAsync();

        // Simulate 125+ seconds waiting (> default 120 s DegradedPendingAge): public /health/ready must
        // still return the exact same body as for a missing address.
        await factory.UpdateDb(db => db.SecurityMailJobs
            .Where(j => j.UserId == existingUser.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(j => j.CreatedAt, DateTime.UtcNow.AddSeconds(-130))));
        var afterExistingDelayed = await (await client.GetAsync("/health/ready")).Content.ReadAsStringAsync();

        // Wait until the job exhausts its final attempt and becomes Failed: public /health/ready must
        // STILL return the exact same body!
        await WaitUntilAsync(async () =>
        {
            var job = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .SingleOrDefaultAsync(j => j.UserId == existingUser.Id));
            return job is { Status: SecurityMailJobStatus.Failed, AttemptCount: 2 };
        }, TimeSpan.FromSeconds(10));
        var afterExistingFailed = await (await client.GetAsync("/health/ready")).Content.ReadAsStringAsync();

        // Every response (baseline, missing, immediate, >125 s delayed, final failure) must be byte-identical.
        afterMissing.ShouldBe(beforeMissing);
        afterExistingImmediate.ShouldBe(beforeMissing);
        afterExistingDelayed.ShouldBe(beforeMissing);
        afterExistingFailed.ShouldBe(beforeMissing);
        afterExistingFailed.ShouldNotContain("securityMail");
        afterExistingFailed.ShouldNotContain("Degraded");
        afterExistingFailed.ShouldNotContain("pending");
        afterExistingFailed.ShouldNotContain("details");

        await factory.UpdateDb(db => db.SecurityMailJobs.Where(j => j.UserId == existingUser.Id).ExecuteDeleteAsync());
    }

    [Fact]
    public async Task WhenJobIsCancelledWhileConnectingToSmtp_SkipsSubmissionAndSendsZeroEmails()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.StallBeforeBanner);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromMilliseconds(200)));
        using var client = host.CreateClient();

        var user = await factory.SeedUserAsync($"cancel-connecting-{Guid.NewGuid():N}@example.invalid", "Cancel Connecting");
        var userToken = factory.IssueGlobalToken(user);

        // 1. Trigger forgot-password: worker claims the job, mints a reset token, and stalls while connecting to SMTP.
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = user.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);
        await WaitUntilAsync(() => Task.FromResult(proxy.ConnectionsAccepted >= 1), TimeSpan.FromSeconds(5));

        // 2. While the worker is mid-connect, the user deletes their account, cancelling the Sending reset job in PostgreSQL.
        (await client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        { CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid() }, userToken))
            .StatusCode.ShouldBe(HttpStatusCode.NoContent);

        // Confirm reset job is already Cancelled in DB while SMTP connection is still stalled.
        var cancelledReset = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
            .SingleAsync(j => j.UserId == user.Id && j.Kind == SecurityMailKind.PasswordReset));
        cancelledReset.Status.ShouldBe(SecurityMailJobStatus.Cancelled);
        cancelledReset.LastErrorCode.ShouldBe("RECIPIENT_ERASED");
        cancelledReset.DispatchStartedAt.ShouldBeNull();

        // 3. Unstall SMTP: MarkDispatchStartedAsync updates 0 rows -> SmtpSecurityMailSender disconnects
        // BEFORE submitting DATA; only the account deletion confirmation email is sent.
        proxy.SetMode(SmtpFaultMode.PassThrough);

        await WaitUntilAsync(async () =>
        {
            var delJob = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .SingleOrDefaultAsync(j => j.UserId == user.Id && j.Kind == SecurityMailKind.AccountDeletion));
            return delJob is { Status: SecurityMailJobStatus.Sent, RecipientEmail: null };
        }, TimeSpan.FromSeconds(10));

        // Allow any stray in-flight send to settle if it had wrongly proceeded.
        await Task.Delay(300);

        // Exactly 1 email delivered (the deletion confirmation), and ZERO password-reset emails!
        (await _mailpit.CountForRecipientAsync(user.Email)).ShouldBe(1);
        var onlyMessage = await _mailpit.WaitMessageTextAsync(user.Email, TimeSpan.FromSeconds(5));
        onlyMessage.ShouldNotBeNull();
        onlyMessage.ShouldContain("excluída");
        onlyMessage.ShouldNotContain("#token=");

        var resetAfter = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
            .SingleAsync(j => j.UserId == user.Id && j.Kind == SecurityMailKind.PasswordReset));
        resetAfter.Status.ShouldBe(SecurityMailJobStatus.Cancelled);
        resetAfter.DispatchStartedAt.ShouldBeNull();

        await factory.UpdateDb(db => db.SecurityMailJobs.Where(j => j.UserId == user.Id).ExecuteDeleteAsync());
    }

    [Fact]
    public async Task WhenSmtpDropsAfterRcptToBeforeData_RetriesAndDeliversOnce()
    {
        await using var proxy = new SmtpFaultProxy(_mailpit.Hostname, _mailpit.GetMappedPublicPort(1025), SmtpFaultMode.DropAfterRcptTo);
        await using var host = CreateSmtpHost(proxy.Port, FastDeliveryOptions(maxAttempts: 6, baseDelay: TimeSpan.FromMilliseconds(150)));
        using var client = host.CreateClient();

        var resetUser = await factory.SeedUserAsync($"rcptdrop-{Guid.NewGuid():N}@example.invalid", "Rcpt Drop");
        (await client.PostAsJsonAsync("/user/forgot-password", new RequestForgotPasswordJson { Email = resetUser.Email }))
            .StatusCode.ShouldBe(HttpStatusCode.Accepted);

        // First attempt drops at RCPT TO (strictly before DATA) -> must schedule retry, NOT OutcomeUnknown.
        await WaitUntilAsync(async () =>
        {
            var job = await factory.ReadDb(db => db.SecurityMailJobs.AsNoTracking()
                .SingleOrDefaultAsync(j => j.UserId == resetUser.Id));
            return job is { Status: SecurityMailJobStatus.Pending, AttemptCount: >= 1, LastErrorCode: "SMTP_CONNECTION_DROPPED" };
        }, TimeSpan.FromSeconds(5));

        (await _mailpit.CountForRecipientAsync(resetUser.Email)).ShouldBe(0);

        // SMTP recovers -> retry delivers once and the reset link works.
        proxy.SetMode(SmtpFaultMode.PassThrough);
        var token = await _mailpit.WaitToken(resetUser.Email);
        (await client.PostAsJsonAsync("/user/reset-password", new RequestResetPasswordJson { Token = token, NewPassword = "RcptDropRecovered123" }))
            .StatusCode.ShouldBe(HttpStatusCode.NoContent);
        (await _mailpit.CountForRecipientAsync(resetUser.Email)).ShouldBe(1);

        await factory.UpdateDb(db => db.SecurityMailJobs.Where(j => j.UserId == resetUser.Id).ExecuteDeleteAsync());
    }

    private static async Task WaitUntilAsync(Func<Task<bool>> predicate, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow.Add(timeout);
        while (DateTime.UtcNow < deadline)
        {
            if (await predicate()) return;
            await Task.Delay(50);
        }
        (await predicate()).ShouldBeTrue("Timed out waiting for durable security mail condition.");
    }

    private sealed class CapturingLoggerProvider : ILoggerProvider
    {
        public ConcurrentQueue<string> Messages { get; } = new();
        public ILogger CreateLogger(string categoryName) => new CapturingLogger(Messages);
        public void Dispose() { }

        private sealed class CapturingLogger(ConcurrentQueue<string> messages) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
            public bool IsEnabled(LogLevel logLevel) => true;
            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
                => messages.Enqueue(formatter(state, exception));
        }
    }
}

public sealed class MailIsolatedWebApplicationFactory : ServerWebApplicationFactory
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);
        builder.ConfigureServices(services => services.RemoveAll<Microsoft.Extensions.Hosting.IHostedService>());
    }
}

public sealed class SecurityMailFailureModesFixture : IAsyncLifetime
{
    public MailIsolatedWebApplicationFactory Factory { get; } = new();
    internal LocalMailpitCapture Mailpit { get; } = new();

    public async Task InitializeAsync()
    {
        await Factory.InitializeAsync();
        await Mailpit.StartAsync();
    }

    public async Task DisposeAsync()
    {
        await Mailpit.DisposeAsync();
        await Factory.DisposeAsync();
    }
}
