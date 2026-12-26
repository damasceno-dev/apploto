using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Infrastructure;
using Shouldly;
using Testcontainers.PostgreSql;
using Xunit;

namespace WebApi.Test.Infrastructure;

/// <summary>
/// Upgrade proof for <c>InvitationCancellation</c> and <c>InvitationIssueRevision</c>: invitations written at the
/// previous schema (<c>20261215182208_TimeEntryRowVersion</c>) keep their status, carry no cancellation and start at
/// issuance revision 1; the checks tie a cancellation's actor and instant together (only on an Expired invitation) and
/// keep the revision positive; a populated database rolls back to the previous schema with its rows intact.
/// </summary>
public sealed class InvitationCancellationMigrationTest : IAsyncLifetime
{
    private const string PreviousMigration = "20261215182208_TimeEntryRowVersion";

    private readonly PostgreSqlContainer _postgres = new PostgreSqlBuilder("postgres:16-alpine")
        .WithCreateParameterModifier(parameters =>
        {
            foreach (var bindings in parameters.HostConfig!.PortBindings!.Values)
                foreach (var binding in bindings) binding.HostIP = "127.0.0.1";
        })
        .WithDatabase("loto_invitation_upgrade")
        .WithUsername("postgres")
        .WithPassword("postgres")
        .Build();

    public Task InitializeAsync() => _postgres.StartAsync();

    public Task DisposeAsync() => _postgres.DisposeAsync().AsTask();

    private ServerDbContext CreateContext() =>
        new(new DbContextOptionsBuilder<ServerDbContext>().UseNpgsql(_postgres.GetConnectionString()).Options);

    [Fact]
    public async Task Upgrade_ShouldKeepExistingInvitations_AndEnforceTheCancellationPair()
    {
        var branchId = Guid.NewGuid();
        var issuerId = Guid.NewGuid();
        var pendingId = Guid.NewGuid();
        var acceptedId = Guid.NewGuid();
        var declinedId = Guid.NewGuid();
        var expiredId = Guid.NewGuid();
        var now = DateTime.UtcNow;

        await using (var pre = CreateContext())
        {
            await pre.GetService<IMigrator>().MigrateAsync(PreviousMigration);
            pre.Add(new Branch { Id = branchId, Name = "Filial convites" });
            await pre.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "Users" ("Id", "Name", "Email", "Password", "CreatedAt", "Active")
                VALUES ({issuerId}, 'Gerente', 'gerente-upgrade@example.invalid', 'x', now(), true)
                """);
            await pre.SaveChangesAsync();
            foreach (var (id, status, email) in new[]
                     {
                         (pendingId, InvitationStatus.Pending, "pendente@example.invalid"),
                         (acceptedId, InvitationStatus.Accepted, "aceito@example.invalid"),
                         (declinedId, InvitationStatus.Declined, "recusado@example.invalid"),
                         (expiredId, InvitationStatus.Expired, "expirado@example.invalid")
                     })
            {
                await pre.Database.ExecuteSqlInterpolatedAsync($"""
                    INSERT INTO "Invitations" ("Id", "BranchId", "Email", "Role", "TokenHash", "ExpiresAt", "Status",
                        "IssuedByUserId", "DeliveryStatus", "CreatedAt", "Active")
                    VALUES ({id}, {branchId}, {email}, {(int)Role.Member}, {id.ToString("N")}, {now.AddDays(3)}, {(int)status},
                        {issuerId}, {(int)MailDeliveryStatus.Sent}, {now}, {true})
                    """);
            }

            await pre.Database.MigrateAsync();
        }

        await using var post = CreateContext();
        post.Database.HasPendingModelChanges().ShouldBeFalse();
        var existing = await post.Users.SingleAsync(x => x.Id == issuerId);
        existing.DeletionReceiptHash.ShouldBeNull();
        existing.Email.ShouldBe("gerente-upgrade@example.invalid");
        existing.Active.ShouldBeTrue();
        existing.LegacyDeviceOwner.ShouldBeTrue();
        var invitations = await post.Invitations.AsNoTracking().Where(i => i.BranchId == branchId).ToListAsync();
        invitations.Single(i => i.Id == pendingId).Status.ShouldBe(InvitationStatus.Pending);
        invitations.Single(i => i.Id == acceptedId).Status.ShouldBe(InvitationStatus.Accepted);
        invitations.Single(i => i.Id == declinedId).Status.ShouldBe(InvitationStatus.Declined);
        invitations.Single(i => i.Id == expiredId).Status.ShouldBe(InvitationStatus.Expired);
        invitations.ShouldAllBe(i => i.CancelledAt == null && i.CancelledByUserId == null);
        invitations.ShouldAllBe(i => i.IssueRevision == 1);
        var zeroRevision = await Should.ThrowAsync<PostgresException>(() => post.Database.ExecuteSqlInterpolatedAsync(
            $"""UPDATE "Invitations" SET "IssueRevision" = 0 WHERE "Id" = {pendingId}"""));
        zeroRevision.ConstraintName.ShouldBe("CK_Invitations_IssueRevision");

        var missingActor = await Should.ThrowAsync<PostgresException>(() => post.Database.ExecuteSqlInterpolatedAsync(
            $"""UPDATE "Invitations" SET "CancelledAt" = {now} WHERE "Id" = {pendingId}"""));
        missingActor.ConstraintName.ShouldBe("CK_Invitations_Cancellation");
        var strayStamp = await Should.ThrowAsync<PostgresException>(() => post.Database.ExecuteSqlInterpolatedAsync(
            $"""UPDATE "Invitations" SET "CancelledAt" = {now}, "CancelledByUserId" = {issuerId} WHERE "Id" = {declinedId}"""));
        strayStamp.ConstraintName.ShouldBe("CK_Invitations_Cancellation");
        await post.Database.ExecuteSqlInterpolatedAsync(
            $"""UPDATE "Invitations" SET "Status" = 3, "CancelledAt" = {now}, "CancelledByUserId" = {issuerId} WHERE "Id" = {pendingId}""");
        (await post.Invitations.AsNoTracking().SingleAsync(i => i.Id == pendingId)).CancelledByUserId.ShouldBe(issuerId);

        // Rollback of a populated database: both migrations come off and every row survives with its status.
        await post.GetService<IMigrator>().MigrateAsync(PreviousMigration);
        await using var command = post.Database.GetDbConnection().CreateCommand();
        command.CommandText = $"""SELECT COUNT(*) FROM "Invitations" WHERE "BranchId" = '{branchId}'""";
        if (command.Connection!.State != System.Data.ConnectionState.Open) await command.Connection.OpenAsync();
        Convert.ToInt32(await command.ExecuteScalarAsync()).ShouldBe(4);
        command.CommandText = """SELECT COUNT(*) FROM information_schema.columns WHERE table_name = 'Invitations' AND column_name IN ('CancelledAt', 'CancelledByUserId', 'IssueRevision')""";
        Convert.ToInt32(await command.ExecuteScalarAsync()).ShouldBe(0);
    }
}
