using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Infrastructure;
using Shouldly;
using Testcontainers.PostgreSql;
using Xunit;

namespace WebApi.Test.Infrastructure;

/// <summary>
/// Part 1 upgrade proof: upgrades a real PostgreSQL database from the d6443bb schema
/// (<c>20261109221748_M10OpeningAssetClassification</c>) to <c>8375ea9</c>
/// (<c>20261215182208_TimeEntryRowVersion</c>) and verifies existing <see cref="TimeEntry"/> rows
/// remain readable, expose a valid PostgreSQL <c>xmin</c> row version, and enforce optimistic
/// concurrency on update.
/// </summary>
public sealed class TimeEntryRowVersionMigrationTest : IAsyncLifetime
{
    private const string D6443bbMigration = "20261109221748_M10OpeningAssetClassification";

    private readonly PostgreSqlContainer _postgres = new PostgreSqlBuilder("postgres:16-alpine")
        .WithCreateParameterModifier(parameters =>
        {
            foreach (var bindings in parameters.HostConfig!.PortBindings!.Values)
                foreach (var binding in bindings) binding.HostIP = "127.0.0.1";
        })
        .WithDatabase("loto_timeentry_upgrade")
        .WithUsername("postgres")
        .WithPassword("postgres")
        .Build();

    public Task InitializeAsync() => _postgres.StartAsync();

    public Task DisposeAsync() => _postgres.DisposeAsync().AsTask();

    private ServerDbContext CreateContext() =>
        new(new DbContextOptionsBuilder<ServerDbContext>()
            .UseNpgsql(_postgres.GetConnectionString())
            .Options);

    [Fact]
    public async Task UpgradeFromD6443bb_ShouldPreserveExistingTimeEntries_AndEnforceXminConcurrency()
    {
        var branchId = Guid.NewGuid();
        var operatorId = Guid.NewGuid();
        var timeEntryId = Guid.NewGuid();
        var segmentId = Guid.NewGuid();
        var createdAt = DateTime.UtcNow;
        var clockIn = new DateTime(2026, 12, 10, 11, 0, 0, DateTimeKind.Utc);
        var clockOut = new DateTime(2026, 12, 10, 19, 0, 0, DateTimeKind.Utc);

        await using (var preUpgrade = CreateContext())
        {
            await preUpgrade.GetService<IMigrator>().MigrateAsync(D6443bbMigration);

            var branch = new Branch { Id = branchId, Name = "Filial Upgrade" };
            var op = new Operator { Id = operatorId, BranchId = branchId, Name = "Operador Existente" };
            preUpgrade.AddRange(branch, op);
            await preUpgrade.SaveChangesAsync();

            await preUpgrade.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "TimeEntries" (
                    "Id", "BranchId", "OperatorId", "Date", "TotalHours", "BalanceHours",
                    "Status", "CreatedAt", "Active"
                )
                VALUES (
                    {timeEntryId}, {branchId}, {operatorId}, {new DateTime(2026, 12, 10, 0, 0, 0, DateTimeKind.Utc)},
                    {8.0m}, {0.0m}, {(int)TimeEntryStatus.Present},
                    {createdAt}, {true}
                )
                """);

            await preUpgrade.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "TimeEntrySegments" (
                    "Id", "TimeEntryId", "ClockIn", "ClockOut", "CreatedAt", "Active"
                )
                VALUES (
                    {segmentId}, {timeEntryId}, {clockIn}, {clockOut}, {createdAt}, {true}
                )
                """);

            await preUpgrade.Database.MigrateAsync();
        }

        await using (var postUpgrade = CreateContext())
        {
            postUpgrade.Database.HasPendingModelChanges().ShouldBeFalse();
            (await postUpgrade.Database.GetPendingMigrationsAsync()).ShouldBeEmpty();

            var entry = await postUpgrade.TimeEntries
                .Include(e => e.Segments)
                .SingleAsync(e => e.Id == timeEntryId);

            entry.BranchId.ShouldBe(branchId);
            entry.OperatorId.ShouldBe(operatorId);
            entry.Status.ShouldBe(TimeEntryStatus.Present);
            entry.TotalHours.ShouldBe(8.0m);
            entry.Segments.Count.ShouldBe(1);
            entry.Segments.Single().Id.ShouldBe(segmentId);
            entry.Version.ShouldBeGreaterThan(0u);

            var originalVersion = entry.Version;
            entry.TotalHours = 8.5m;
            entry.BalanceHours = 0.5m;
            await postUpgrade.SaveChangesAsync();

            entry.Version.ShouldNotBe(originalVersion);

            await using var staleContext = CreateContext();
            var staleEntry = await staleContext.TimeEntries.SingleAsync(e => e.Id == timeEntryId);
            staleContext.Entry(staleEntry).Property(e => e.Version).OriginalValue = originalVersion;
            staleEntry.TotalHours = 9.0m;

            await Should.ThrowAsync<DbUpdateConcurrencyException>(() => staleContext.SaveChangesAsync());
        }
    }
}
