using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using server.Application.Services.Security;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Interfaces;
using server.Domain.Entities.Enums;
using Shouldly;
using WebApi.Test.Infrastructure;
using WebApi.Test.Sessions;
using Xunit;

namespace WebApi.Test.AccountSecurity;

[Collection(ServerApiCollection.Name)]
public sealed class AccountDeletionHttpTest(ServerWebApplicationFactory factory)
{
    private readonly HttpClient client = factory.CreateClient();

    private Task<HttpResponseMessage> Delete(User user, Guid? receipt = null) =>
        client.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        {
            CurrentPassword = TestSeeder.DefaultPassword, Receipt = receipt ?? Guid.NewGuid()
        }, factory.IssueGlobalToken(user));

    private async Task Refused(User user, ApiErrorCode code)
    {
        using var response = await Delete(user);
        response.StatusCode.ShouldBe(HttpStatusCode.Conflict, await response.Content.ReadAsStringAsync());
        (await response.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(code.ToString());
        (await client.GetAuthAsync("/user/profile", factory.IssueGlobalToken(user))).EnsureSuccessStatusCode();
    }

    [Fact]
    public async Task FailureLateInErasureRollsBackAllAccessAndSendsNothing()
    {
        var s = await SessionScenario.CreateAsync(factory, "Rollback");
        var user = s.MemberA.User;
        var refresh = await factory.SeedRefreshTokenAsync(user.Id);
        var receipt = Guid.NewGuid();
        await using (await M8WriteFailure.Install(factory, "Users", "Id", user.Id))
            (await Delete(user, receipt)).StatusCode.ShouldBe(HttpStatusCode.InternalServerError);
        (await factory.ReadDb(db => db.Users.SingleAsync(x => x.Id == user.Id))).Email.ShouldBe(user.Email);
        (await factory.ReadDb(db => db.Operators.SingleAsync(x => x.Id == s.MemberA.Operator!.Id))).UserId.ShouldBe(user.Id);
        (await factory.ReadDb(db => db.BranchUsers.SingleAsync(x => x.Id == s.MemberA.Membership.Id))).Active.ShouldBeTrue();
        (await client.PostAsJsonAsync("/user/renew-token", new { value = refresh.Value })).EnsureSuccessStatusCode();
        var check = await client.PostAsJsonAsync("/user/deletion-receipt", new { receipt });
        (await check.ReadContentAsync<ResponseDeletionReceiptJson>()).Confirmed.ShouldBeFalse();
        factory.SecurityMail.Messages.Any(m => m.Recipient == user.Email).ShouldBeFalse();
    }

    [Fact]
    public async Task PasswordChangeAndDeletionShareBothFailureBudgets()
    {
        var user = await factory.SeedUserAsync();
        var token = factory.IssueGlobalToken(user);
        for (var n = 0; n < 5; n++)
        {
            using var response = await client.PostAuthAsync("/user/change-password", new RequestChangePasswordJson
                { CurrentPassword = "wrong", NewPassword = "NewPassword123" }, token);
            response.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        }
        var blocked = await Delete(user);
        blocked.StatusCode.ShouldBe(HttpStatusCode.TooManyRequests);
        blocked.Headers.RetryAfter.ShouldNotBeNull();
        await factory.Login(client, user);
    }

    [Fact]
    public async Task LastPlatformOperatorCannotLeave()
    {
        await using var isolated = new ServerWebApplicationFactory();
        await isolated.InitializeAsync();
        using var api = isolated.CreateClient();
        var user = await isolated.SeedUserAsync();
        await isolated.UpdateDb(async db => (await db.Users.SingleAsync()).IsPlatformOperator = true);
        var result = await api.PostAuthAsync("/user/delete-account", new RequestDeleteAccountJson
        {
            CurrentPassword = TestSeeder.DefaultPassword, Receipt = Guid.NewGuid()
        }, isolated.IssueGlobalToken(user));
        result.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await result.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.DELETE_LAST_PLATFORM_OPERATOR));
    }

    [Fact]
    public async Task SoleAdminCannotLeave()
    {
        var (user, _, _, _) = await factory.SeedFullBranchContextAsync("Admin");
        await Refused(user, ApiErrorCode.DELETE_LAST_ADMIN);
    }

    [Fact]
    public async Task IncomingAndOutgoingCustodiansCannotLeave()
    {
        var s = await SessionScenario.CreateAsync(factory, "Custódia");
        var token = s.MemberA.Token;
        var id = (await client.StartSessionAsync(s.Cashbox.Id, token)).Session.Id;
        await Refused(s.MemberA.User, ApiErrorCode.DELETE_CUSTODY);
        await client.CountAsync(id, token, new Dictionary<Guid, decimal> { [s.Cash.Id] = 123m });
        await client.SubmitAsync(id, token);
        await client.OfferAsync(id, s.MemberB.Operator!.Id, token);
        await Refused(s.MemberB.User, ApiErrorCode.DELETE_HANDOVER);
        await Refused(s.MemberA.User, ApiErrorCode.DELETE_HANDOVER);
    }

    [Fact]
    public async Task FinishedCloseSurvivesAndLoginCopiesDisappear()
    {
        var s = await SessionScenario.CreateAsync(factory, "Histórico");
        var user = s.MemberA.User;
        var token = s.MemberA.Token;
        var login = await factory.Login(client, user);
        await factory.RequestRecovery(client, user);
        var (_, _, _, issuer) = await factory.SeedFullBranchContextAsync("Convite");
        await factory.Invite(client, issuer, user.Email);
        var id = (await client.StartSessionAsync(s.Cashbox.Id, token)).Session.Id;
        await client.CountAsync(id, token, new Dictionary<Guid, decimal> { [s.Cash.Id] = 123m });
        await client.SubmitAsync(id, token);
        var finished = await client.FinishAsync(id, token);
        var key = Guid.NewGuid().ToString("N");
        async Task<ResponseDailyCloseJson> Approve() =>
            await (await client.ApproveSessionAsync(id, s.Manager.Token, idempotencyKey: key, expectedVersion: finished.Version))
                .EnsureSuccessStatusCode().ReadContentAsync<ResponseDailyCloseJson>();
        var prior = await Approve();
        prior.OpenedByUserName.ShouldBe(user.Name);
        var url = $"/report/cash-variance?dateFrom={prior.Date:yyyy-MM-dd}&dateTo={prior.Date:yyyy-MM-dd}&page=1&pageSize=50";
        async Task<ResponseCashVarianceSummaryJson> Report() =>
            await (await client.GetAuthAsync(url, s.Manager.Token)).EnsureSuccessStatusCode().ReadContentAsync<ResponseCashVarianceSummaryJson>();
        var before = await Report();
        before.TotalCount.ShouldBe(1);
        var receipt = Guid.NewGuid();
        using var response = await Delete(user, receipt);
        response.StatusCode.ShouldBe(HttpStatusCode.NoContent, await response.Content.ReadAsStringAsync());
        (await Delete(user, receipt)).StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        var result = await client.PostAsJsonAsync("/user/deletion-receipt", new { receipt });
        (await result.ReadContentAsync<ResponseDeletionReceiptJson>()).Confirmed.ShouldBeTrue();
        (await client.PostAsJsonAsync("/user/renew-token", new { value = login.ResponseToken.RefreshToken }))
            .StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        var after = await client.GetSessionAsync(id, s.Manager.Token);
        after.Version.ShouldBe(prior.Version);
        after.OpenedByUserName.ShouldBe("Conta excluída");
        after.SubmittedByOperatorName.ShouldBe(s.MemberA.Operator!.Name);
        after.Count!.ConfirmedAttempt!.ConferredByName.ShouldBe("Conta excluída");
        (await Report()).TotalVariance.ShouldBe(before.TotalVariance);
        for (var i = 0; i < 100 && !factory.SecurityMail.Messages.Any(m => m.Recipient == user.Email && m.Body.Contains("excluída")); i++) await Task.Delay(20);
        factory.SecurityMail.Messages.Count(m => m.Recipient == user.Email && m.Body.Contains("excluída")).ShouldBe(1);
        await AssertErased(user);
        using var list = await client.GetAuthAsync("/invitation", issuer);
        var redacted = (await list.ReadContentAsync<ResponseListInvitationsJson>()).Items.Single();
        redacted.RecipientErased.ShouldBe(true);
        redacted.Email.ShouldBe("Conta excluída");
        using var resend = await client.PostAuthAsync($"/invitation/{redacted.Id}/reissue", issuer);
        resend.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await resend.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.INVITATION_TARGET_UNAVAILABLE));
        var replay = await Approve();
        replay.OpenedByUserName.ShouldBe("Conta excluída");
        replay.Version.ShouldBe(prior.Version);
        replay.ApprovedAt.ShouldBe(prior.ApprovedAt);
        replay.SubmittedByOperatorName.ShouldBe(prior.SubmittedByOperatorName);
    }

    private async Task AssertErased(User user)
    {
        await using var connection = new NpgsqlConnection(factory.DisposableConnectionString);
        await connection.OpenAsync();
        await using var tables = new NpgsqlCommand("SELECT quote_ident(tablename) FROM pg_tables WHERE schemaname='public'", connection);
        var names = new List<string>();
        await using (var reader = await tables.ExecuteReaderAsync())
            while (await reader.ReadAsync()) names.Add(reader.GetString(0));
        names.ShouldContain("\"Users\"");
        foreach (var table in names)
        {
            await using var scan = new NpgsqlCommand($"SELECT EXISTS (SELECT FROM {table} t WHERE strpos(to_jsonb(t)::text, @name)>0 OR strpos(to_jsonb(t)::text, @email)>0)", connection);
            scan.Parameters.AddWithValue("name", user.Name);
            scan.Parameters.AddWithValue("email", user.Email);
            ((bool)(await scan.ExecuteScalarAsync())!).ShouldBeFalse(table);
        }
    }

    [Fact]
    public async Task QueuedDeletionDoesNotBlockAnotherShop()
    {
        var a = await SessionScenario.CreateAsync(factory, "Busy");
        var b = await SessionScenario.CreateAsync(factory, "Independent");
        var opening = await client.BuildOpeningAcknowledgmentAsync(b.Cashbox.Id, b.MemberA.Token);
        await using var held = await HeldRowLock.AcquireAsync(factory.DisposableConnectionString,
            "SELECT pg_advisory_xact_lock_shared(@domain, @key)", ("domain", ISecurityCoordination.Shop),
            ("key", ISecurityCoordination.LockKey(a.Branch.Id)));
        var deletion = Delete(a.MemberA.User);
        await held.WaitForLockWaitersAsync(1);
        using var result = await client.PostAuthAsync("/session/start", new RequestStartSessionJson
            { AccountId = b.Cashbox.Id, Opening = opening }, b.MemberA.Token).WaitAsync(TimeSpan.FromSeconds(4));
        result.EnsureSuccessStatusCode();
        deletion.IsCompleted.ShouldBeFalse();
        await held.CommitAsync();
        (await deletion).StatusCode.ShouldBe(HttpStatusCode.NoContent);
    }

    [Theory]
    [InlineData("login", true)]
    [InlineData("renew", true)]
    [InlineData("accept", true)]
    [InlineData("role", true)]
    [InlineData("start", true)]
    [InlineData("login", false)]
    [InlineData("renew", false)]
    [InlineData("accept", false)]
    [InlineData("role", false)]
    [InlineData("start", false)]
    public async Task CompetingCommandsHaveOneOrder(string operation, bool deletionFirst)
    {
        var s = await SessionScenario.CreateAsync(factory, "Concorrência");
        var user = s.MemberA.User;
        var (_, _, _, admin) = await factory.SeedFullBranchContextAsync("Destino");
        var (_, capability) = await factory.Invite(client, admin, user.Email);
        var refresh = await factory.SeedRefreshTokenAsync(user.Id);
        var opening = await client.BuildOpeningAcknowledgmentAsync(s.Cashbox.Id, s.MemberA.Token);
        var manager = await factory.SeedUserAsync();
        var token = factory.IssueBranchToken(await factory.SeedBranchUserAsync(manager.Id, s.Branch.Id, Role.Admin));
        Task<HttpResponseMessage> Other() => operation switch
        {
            "login" => client.PostAsJsonAsync("/user/login", new { user.Email, password = TestSeeder.DefaultPassword }),
            "renew" => client.PostAsJsonAsync("/user/renew-token", new { value = refresh.Value }),
            "accept" => client.PostAuthAsync("/invitation/accept", new RequestInvitationTokenJson { Token = capability }, factory.IssueGlobalToken(user)),
            "role" => client.PutAuthAsync($"/branch/users/{s.MemberA.Membership.Id}/role", new RequestUpdateBranchUserRoleJson { Role = Role.Manager }, token),
            _ => client.PostAuthAsync("/session/start", new RequestStartSessionJson { AccountId = s.Cashbox.Id, Opening = opening }, s.MemberA.Token)
        };
        // Password login, renewal and erasure all write the current refresh row under the
        // email lock. Authenticated commands instead meet deletion at the principal or shop.
        var identity = operation == "accept";
        var domain = identity ? ISecurityCoordination.Principal : ISecurityCoordination.Shop;
        var key = ISecurityCoordination.LockKey(identity ? user.Id : s.Branch.Id);
        await using var gate = operation is "login" or "renew"
            ? await HeldRowLock.AcquireAsync(factory.DisposableConnectionString,
                """SELECT "Id" FROM "RefreshTokens" WHERE "UserId"=@id FOR UPDATE""", ("id", user.Id))
            : await HeldRowLock.AcquireAsync(factory.DisposableConnectionString,
                "SELECT pg_advisory_xact_lock(@domain, @key)", ("domain", domain), ("key", key));
        var first = deletionFirst ? Delete(user) : Other();
        await gate.WaitForLockWaitersAsync(1);
        var second = deletionFirst ? Other() : Delete(user);
        await gate.WaitForLockWaitersAsync(2);
        await gate.CommitAsync();
        using var winner = await first;
        using var follower = await second;
        winner.IsSuccessStatusCode.ShouldBeTrue(await winner.Content.ReadAsStringAsync());
        if (!deletionFirst && operation == "start")
        {
            follower.StatusCode.ShouldBe(HttpStatusCode.Conflict);
            (await follower.ReadContentAsync<TestResponseErrorJson>()).ErrorCode.ShouldBe(nameof(ApiErrorCode.DELETE_CUSTODY));
            (await factory.ReadDb(db => db.Users.AnyAsync(x => x.Id == user.Id && x.Active))).ShouldBeTrue();
            return;
        }
        if (deletionFirst)
            follower.StatusCode.ShouldBe(operation == "role" ? HttpStatusCode.NotFound : HttpStatusCode.Unauthorized);
        else
            follower.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        (await factory.ReadDb(db => db.BranchUsers.AnyAsync(x => x.UserId == user.Id && x.Active))).ShouldBeFalse();
        (await factory.ReadDb(db => db.RefreshTokens.AnyAsync(x => x.UserId == user.Id))).ShouldBeFalse();
    }

    [Fact]
    public async Task EnvelopeSearchIndex_RedactsIdenticallyAndUsesGinIndex_IncludingLargeGoLiveUpload()
    {
        var (_, branch, _, adminToken) = await factory.SeedFullBranchContextAsync("EnvelopeGin");
        var admin = await factory.SeedUserAsync();
        await factory.SeedBranchUserAsync(admin.Id, branch.Id, Role.Admin);
        var victim = await factory.SeedUserAsync($"gin-{Guid.NewGuid():N}@example.invalid", "Nome Gin Exclusão");
        await factory.SeedBranchUserAsync(victim.Id, branch.Id, Role.Member);

        // 1. Prove a 50,000-row GoLive import upload (>1 MB saved ResponseEnvelope) returns HTTP 200
        // and does not fail PostgreSQL indexing limits.
        var goLiveRequest = CommonTestUtilities.Requests.RequestGoLiveImportJsonBuilder.BuildWindows();
        var rowsBuilder = new System.Text.StringBuilder(50_000 * 80);
        for (var r = 1; r <= 50_000; r++)
        {
            rowsBuilder.Append(r)
                .Append(",2026/11/01 00:00:00,125.50,9,2,Linha ")
                .Append(r)
                .Append(",1,2026/12/01 00:00:00,,1,Negativo,,,,,2026/11/01 00:00:00\n");
        }
        CommonTestUtilities.Requests.RequestGoLiveImportJsonBuilder.ReplaceTable(goLiveRequest, "TblLancamentos", rowsBuilder.ToString());
        using var goLiveResp = await client.PostAuthAsync("/go-live/imports", goLiveRequest, adminToken, Guid.NewGuid().ToString("N"));
        goLiveResp.StatusCode.ShouldBe(HttpStatusCode.OK, await goLiveResp.Content.ReadAsStringAsync());

        // 2. Prove both ordinary and >2 MB envelopes referencing victim are indexed via ReferencedUserIds
        // GIN array_ops and redacted identically while unrelated rows stay untouched.
        var matchingId = Guid.NewGuid();
        var largeMatchingId = Guid.NewGuid();
        var unrelatedId = Guid.NewGuid();
        var now = DateTime.UtcNow;
        var largePadding = new string('x', 1_500_000);
        await factory.UpdateDb(async db =>
        {
            db.IdempotencyRequests.Add(new IdempotencyRequest
            {
                Id = matchingId,
                BranchId = branch.Id,
                UserId = admin.Id,
                Endpoint = "POST /session/approve",
                Key = $"gin-match-{Guid.NewGuid():N}",
                PayloadHash = new string('a', 64),
                ResourceId = Guid.NewGuid(),
                ResponseEnvelope = $$"""{"openedByUserId":"{{victim.Id}}","openedByUserName":"{{victim.Name}}","operatorName":"Operador Preservado","totalCounted":512.40}""",
                ExpiresAt = now.AddHours(24),
                CreatedAt = now
            });
            db.IdempotencyRequests.Add(new IdempotencyRequest
            {
                Id = largeMatchingId,
                BranchId = branch.Id,
                UserId = admin.Id,
                Endpoint = "POST /go-live/imports",
                Key = $"gin-large-{Guid.NewGuid():N}",
                PayloadHash = new string('c', 64),
                ResourceId = Guid.NewGuid(),
                ResponseEnvelope = $$"""{"actorUserId":"{{victim.Id}}","actorUserName":"{{victim.Name}}","payload":"{{largePadding}}"}""",
                ExpiresAt = now.AddHours(24),
                CreatedAt = now
            });
            db.IdempotencyRequests.Add(new IdempotencyRequest
            {
                Id = unrelatedId,
                BranchId = branch.Id,
                UserId = admin.Id,
                Endpoint = "POST /session/approve",
                Key = $"gin-other-{Guid.NewGuid():N}",
                PayloadHash = new string('b', 64),
                ResourceId = Guid.NewGuid(),
                ResponseEnvelope = $$"""{"openedByUserId":"{{admin.Id}}","openedByUserName":"{{admin.Name}}","notes":"unrelated {{victim.Name}}"}""",
                ExpiresAt = now.AddHours(24),
                CreatedAt = now
            });
            await db.SaveChangesAsync();
        });

        await using (var conn = new NpgsqlConnection(factory.DisposableConnectionString))
        {
            await conn.OpenAsync();
            await using var cmd = new NpgsqlCommand("""
                SET LOCAL enable_seqscan = off;
                EXPLAIN (FORMAT JSON)
                SELECT "Id", "ResponseEnvelope" FROM "IdempotencyRequests"
                WHERE "ReferencedUserIds" @> ARRAY[@subject]::uuid[]
                """, conn);
            cmd.Parameters.AddWithValue("subject", victim.Id);
            var plan = (string)(await cmd.ExecuteScalarAsync())!;
            plan.ShouldContain("IX_IdempotencyRequests_ReferencedUserIds");
        }

        using var deleted = await Delete(victim);
        deleted.StatusCode.ShouldBe(HttpStatusCode.NoContent);

        var redacted = await factory.ReadDb(db => db.IdempotencyRequests.AsNoTracking().SingleAsync(x => x.Id == matchingId));
        redacted.ResponseEnvelope.ShouldNotContain(victim.Name);
        redacted.ResponseEnvelope.ShouldContain("Conta exclu");
        redacted.ResponseEnvelope.ShouldContain("Operador Preservado");
        redacted.ResponseEnvelope.ShouldContain("512.40");

        var redactedLarge = await factory.ReadDb(db => db.IdempotencyRequests.AsNoTracking().SingleAsync(x => x.Id == largeMatchingId));
        redactedLarge.ResponseEnvelope.ShouldNotContain(victim.Name);
        redactedLarge.ResponseEnvelope.ShouldContain("Conta exclu");

        var untouched = await factory.ReadDb(db => db.IdempotencyRequests.AsNoTracking().SingleAsync(x => x.Id == unrelatedId));
        untouched.ResponseEnvelope.ShouldContain(admin.Name);
        untouched.ResponseEnvelope.ShouldContain($"unrelated {victim.Name}");
    }
}
