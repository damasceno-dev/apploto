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

public sealed class DurableSecurityMailDeliveryMigrationTest : IAsyncLifetime
{
    private const string PreviousMigration = "20261226135149_CapacityPerformanceIndexes";
    private const string MailMigration = "20261231012452_DurableSecurityMailDelivery";
    private const string CapacityIndexMigration = "20261231052737_AccountDeletionCapacityIndexes";

    private readonly PostgreSqlContainer _postgres = new PostgreSqlBuilder("postgres:16-alpine")
        .WithDatabase("loto_mail_mig_test")
        .WithUsername("postgres")
        .WithPassword("postgres")
        .Build();

    public Task InitializeAsync() => _postgres.StartAsync();
    public Task DisposeAsync() => _postgres.DisposeAsync().AsTask();

    private ServerDbContext CreateDb() =>
        new(new DbContextOptionsBuilder<ServerDbContext>().UseNpgsql(_postgres.GetConnectionString()).Options);

    [Fact]
    public async Task ExistingDataSurvivesMigration_ConstraintsEnforcePrivacy_AndDownRollsBackCleanly()
    {
        await using var db = CreateDb();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(PreviousMigration);

        var userId = Guid.NewGuid();
        var branchId = Guid.NewGuid();
        var inviteId = Guid.NewGuid();
        var now = DateTime.UtcNow;

        var idempotencyId = Guid.NewGuid();
        var largeEnvelopeId = Guid.NewGuid();
        var envelope = $"{{\"statusCode\":201,\"body\":{{\"actorUserId\":\"{userId:D}\",\"actorUserName\":\"Pessoa existente\"}}}}";
        // >2 MB GoLive-sized response envelope (exceeds PostgreSQL 1 MB tsvector cap) must migrate cleanly.
        var largeBuilder = new System.Text.StringBuilder(2_400_000);
        largeBuilder.Append($"{{\"actorUserId\":\"{userId:D}\",\"actorUserName\":\"Pessoa existente\",\"rows\":[");
        for (var r = 0; r < 50_000; r++)
        {
            if (r > 0) largeBuilder.Append(',');
            largeBuilder.Append($"{{\"id\":{r},\"v\":\"125.50\",\"d\":\"linha-{r}\"}}");
        }
        largeBuilder.Append("]}");
        var largeEnvelope = largeBuilder.ToString();

        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Users" ("Id", "Name", "Email", "Password", "IsPlatformOperator", "LegacyDeviceOwner", "CreatedAt", "Active")
            VALUES ({userId}, 'Pessoa existente', 'existente@example.invalid', 'hash', false, false, {now}, true);
            INSERT INTO "Branches" ("Id", "Name", "CreatedAt", "Active")
            VALUES ({branchId}, 'Lotérica migração', {now}, true);
            INSERT INTO "Invitations" ("Id", "BranchId", "Email", "Role", "TokenHash", "ExpiresAt", "Status", "IssuedByUserId", "DeliveryStatus", "IssueRevision", "CreatedAt", "Active")
            VALUES ({inviteId}, {branchId}, 'convidado@example.invalid', {(int)Role.Member}, 'existing-token-hash-0123456789abcdef', {now.AddHours(72)}, {(int)InvitationStatus.Pending}, {userId}, {(int)MailDeliveryStatus.Sent}, 1, {now}, true);
            INSERT INTO "IdempotencyRequests" ("Id", "BranchId", "UserId", "Endpoint", "Key", "PayloadHash", "ResourceId", "ResponseEnvelope", "ExpiresAt", "CreatedAt", "Active")
            VALUES ({idempotencyId}, {branchId}, {userId}, 'POST /test', 'existing-key', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', {Guid.NewGuid()}, {envelope}, {now.AddDays(1)}, {now}, true);
            INSERT INTO "IdempotencyRequests" ("Id", "BranchId", "UserId", "Endpoint", "Key", "PayloadHash", "ResourceId", "ResponseEnvelope", "ExpiresAt", "CreatedAt", "Active")
            VALUES ({largeEnvelopeId}, {branchId}, {userId}, 'POST /go-live/imports', 'large-golive-key', 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210', {Guid.NewGuid()}, {largeEnvelope}, {now.AddDays(1)}, {now}, true);
            """);

        await migrator.MigrateAsync(MailMigration);

        (await db.Users.AsNoTracking().SingleAsync(u => u.Id == userId)).Email.ShouldBe("existente@example.invalid");
        (await db.Invitations.AsNoTracking().SingleAsync(i => i.Id == inviteId)).TokenHash.ShouldBe("existing-token-hash-0123456789abcdef");

        // Privacy check constraint: RecipientEmail is forbidden on PasswordReset jobs.
        var badReset = new SecurityMailJob
        {
            Kind = SecurityMailKind.PasswordReset,
            Status = SecurityMailJobStatus.Pending,
            UserId = userId,
            RecipientEmail = "forbidden@example.invalid",
            ExpiresAt = now.AddMinutes(30),
            MaxAttempts = 6,
            NextAttemptAt = now,
            PurgeAt = now.AddDays(7),
            CreatedAt = now
        };
        db.SecurityMailJobs.Add(badReset);
        var ex1 = await Should.ThrowAsync<DbUpdateException>(() => db.SaveChangesAsync());
        ex1.InnerException.ShouldBeOfType<PostgresException>().ConstraintName.ShouldBe("CK_SecurityMailJobs_RecipientEmailScope");
        db.ChangeTracker.Clear();

        // Privacy check constraint: RecipientEmail is forbidden on completed AccountDeletion jobs.
        var badCompletedDeletion = new SecurityMailJob
        {
            Kind = SecurityMailKind.AccountDeletion,
            Status = SecurityMailJobStatus.Sent,
            UserId = userId,
            RecipientEmail = "should-be-erased@example.invalid",
            ExpiresAt = now.AddHours(1),
            MaxAttempts = 6,
            NextAttemptAt = now,
            CompletedAt = now,
            PurgeAt = now.AddDays(1),
            CreatedAt = now
        };
        db.SecurityMailJobs.Add(badCompletedDeletion);
        var ex2 = await Should.ThrowAsync<DbUpdateException>(() => db.SaveChangesAsync());
        ex2.InnerException.ShouldBeOfType<PostgresException>().ConstraintName.ShouldBe("CK_SecurityMailJobs_RecipientEmailScope");
        db.ChangeTracker.Clear();

        // Valid pending AccountDeletion job inserts cleanly, then Down removes table without touching existing data.
        db.SecurityMailJobs.Add(new SecurityMailJob
        {
            Kind = SecurityMailKind.AccountDeletion,
            Status = SecurityMailJobStatus.Pending,
            UserId = userId,
            RecipientEmail = "temp@example.invalid",
            ExpiresAt = now.AddHours(1),
            MaxAttempts = 6,
            NextAttemptAt = now,
            PurgeAt = now.AddDays(7),
            CreatedAt = now
        });
        await db.SaveChangesAsync();

        // Upgrade through AccountDeletionCapacityIndexes on existing rows (including >2 MB GoLive envelope),
        // verify backfill + GIN array containment query, then test Down cleanly.
        await migrator.MigrateAsync(CapacityIndexMigration);
        var matched = await db.IdempotencyRequests
            .FromSqlInterpolated($"""SELECT * FROM "IdempotencyRequests" WHERE "ReferencedUserIds" @> ARRAY[{userId}]::uuid[]""")
            .AsNoTracking()
            .Select(x => x.Id)
            .ToListAsync();
        matched.ShouldContain(idempotencyId);
        matched.ShouldContain(largeEnvelopeId);

        await migrator.MigrateAsync(MailMigration);
        await migrator.MigrateAsync(PreviousMigration);
        (await db.Users.AsNoTracking().SingleAsync(u => u.Id == userId)).Email.ShouldBe("existente@example.invalid");
        (await db.IdempotencyRequests.AsNoTracking().Where(x => x.Id == idempotencyId).Select(x => x.ResponseEnvelope).SingleAsync()).ShouldBe(envelope);
        (await db.IdempotencyRequests.AsNoTracking().Where(x => x.Id == largeEnvelopeId).Select(x => x.ResponseEnvelope.Length).SingleAsync()).ShouldBeGreaterThan(1_500_000);
        await migrator.MigrateAsync(CapacityIndexMigration);
    }
}
