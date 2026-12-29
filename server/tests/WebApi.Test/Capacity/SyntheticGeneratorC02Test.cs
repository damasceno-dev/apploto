using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using server.Application.Services.Transactions;
using server.CapacityTool;
using Shouldly;
using Testcontainers.PostgreSql;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.Capacity;

/// <summary>
/// C02: Verifies the test-only synthetic shop generator refuses non-local and non-disposable databases,
/// produces identical data across two runs with the same seed, and satisfies real API business rules
/// (closes, balances, fiado, cheques, month locks and RBAC).
/// </summary>
public class SyntheticGeneratorC02Test
{
    [Theory]
    [InlineData("Host=db.example.com;Database=loto_capacity_1;Username=postgres;Password=x", true, null)]
    [InlineData("Host=10.0.0.5;Database=loto_capacity_1;Username=postgres;Password=x", true, null)]
    [InlineData("Host=host.docker.internal;Database=loto_capacity_1;Username=postgres;Password=x", true, "Production")]
    [InlineData("Host=localhost;Database=loto_prod;Username=postgres;Password=x", true, null)]
    [InlineData("Host=127.0.0.1;Database=loto_staging;Username=postgres;Password=x", true, null)]
    [InlineData("Host=localhost;Database=loto_production_copy;Username=postgres;Password=x", true, null)]
    [InlineData("Host=localhost;Database=postgres;Username=postgres;Password=x", true, null)]
    [InlineData("Host=localhost;Database=customer_loterica;Username=postgres;Password=x", true, null)]
    [InlineData("Host=localhost;Database=loto_capacity_1;Username=postgres;Password=x", false, null)]
    [InlineData("Host=localhost;Database=loto_capacity_1;Username=postgres;Password=x", true, "Production")]
    [InlineData("Host=localhost;Database=loto_capacity_1;Username=postgres;Password=x", true, "Staging")]
    [InlineData("Host=127.0.0.1;Database=loto_dev_local;Username=postgres;Password=x", true, "Development")]
    public void DisposableGuard_RefusesNonLocalNonDisposableOrHosted(
        string connectionString,
        bool allowFlag,
        string? env)
    {
        Should.Throw<InvalidOperationException>(() =>
            DisposableDatabaseGuard.Validate(connectionString, allowFlag, env, null));
    }

    [Theory]
    [InlineData("Host=localhost;Database=loto_capacity_test;Username=postgres;Password=x")]
    [InlineData("Host=127.0.0.1;Database=loto_demo_local;Username=postgres;Password=x")]
    [InlineData("Host=::1;Database=loto_bench_run;Username=postgres;Password=x")]
    public void DisposableGuard_AcceptsLocalDisposableDatabases(string connectionString)
    {
        var builder = DisposableDatabaseGuard.Validate(connectionString, allowDisposableSeed: true, "Development", "Development");
        builder.Database.ShouldNotBeNullOrWhiteSpace();
    }

    [Fact]
    public async Task Generator_RefusesToWipeNonEmptyUnmarkedDatabase_AndAllowsReseedingMarkedDatabase()
    {
        await using var pg = new PostgreSqlBuilder("postgres:16-alpine")
            .WithCreateParameterModifier(parameters =>
            {
                foreach (var bindings in parameters.HostConfig!.PortBindings!.Values)
                    foreach (var binding in bindings) binding.HostIP = "127.0.0.1";
            })
            .WithDatabase("loto_capacity_unmarked")
            .WithUsername("postgres")
            .WithPassword("postgres")
            .Build();

        await pg.StartAsync();

        var baseConn = new NpgsqlConnectionStringBuilder(pg.GetConnectionString());
        var unmarkedConn = new NpgsqlConnectionStringBuilder(baseConn.ConnectionString) { Database = "loto_capacity_unmarked" }.ConnectionString;
        var markedConn = new NpgsqlConnectionStringBuilder(baseConn.ConnectionString) { Database = "loto_capacity_marked" }.ConnectionString;

        await using (var conn = new NpgsqlConnection(unmarkedConn))
        {
            await conn.OpenAsync();
            await using var createTable = new NpgsqlCommand("CREATE TABLE existing_data (id int PRIMARY KEY); INSERT INTO existing_data VALUES (42);", conn);
            await createTable.ExecuteNonQueryAsync();
            await using var createDb = new NpgsqlCommand("CREATE DATABASE loto_capacity_marked;", conn);
            await createDb.ExecuteNonQueryAsync();
        }

        var compactOpts = new SyntheticShopOptions(
            Seed: 20261225,
            AnchorDate: new DateOnly(2026, 12, 25),
            BranchCount: 1,
            CashboxesPerBranch: 2,
            EmployeesPerBranch: 5,
            ClientsPerBranch: 20,
            TargetBusinessDays: 10,
            TransactionsPerShopPerDay: 20);

        // Non-empty database without the disposable marker must be refused WITHOUT wiping its tables.
        var ex = await Should.ThrowAsync<InvalidOperationException>(() =>
            SyntheticShopGenerator.GenerateAsync(unmarkedConn, allowDisposableSeed: true, compactOpts));
        ex.Message.ShouldContain(SyntheticShopGenerator.DisposableDatabaseMarker);

        await using (var verifyConn = new NpgsqlConnection(unmarkedConn))
        {
            await verifyConn.OpenAsync();
            await using var checkCmd = new NpgsqlCommand("SELECT id FROM existing_data;", verifyConn);
            ((int)(await checkCmd.ExecuteScalarAsync())!).ShouldBe(42);
        }

        // Fresh empty disposable DB is marked on first seed and can be safely re-seeded deterministically.
        var first = await SyntheticShopGenerator.GenerateAsync(markedConn, allowDisposableSeed: true, compactOpts);
        var second = await SyntheticShopGenerator.GenerateAsync(markedConn, allowDisposableSeed: true, compactOpts);
        second.CanonicalDigestSha256.ShouldBe(first.CanonicalDigestSha256);
    }

    [Fact]
    public async Task Generator_SameSeedProducesIdenticalDataTwice_AndPassesApiBusinessRules()
    {
        await using var pg = new PostgreSqlBuilder("postgres:16-alpine")
            .WithCreateParameterModifier(parameters =>
            {
                foreach (var bindings in parameters.HostConfig!.PortBindings!.Values)
                    foreach (var binding in bindings) binding.HostIP = "127.0.0.1";
            })
            .WithDatabase("loto_capacity_c02_a")
            .WithUsername("postgres")
            .WithPassword("postgres")
            .Build();

        await pg.StartAsync();

        var baseConn = new NpgsqlConnectionStringBuilder(pg.GetConnectionString());
        var connA = new NpgsqlConnectionStringBuilder(baseConn.ConnectionString) { Database = "loto_capacity_c02_a" }.ConnectionString;
        var connB = new NpgsqlConnectionStringBuilder(baseConn.ConnectionString) { Database = "loto_capacity_c02_b" }.ConnectionString;

        await using (var adminConn = new NpgsqlConnection(connA))
        {
            await adminConn.OpenAsync();
            await using var cmd = new NpgsqlCommand("CREATE DATABASE loto_capacity_c02_b;", adminConn);
            await cmd.ExecuteNonQueryAsync();
        }

        // Compact multi-month sample for fast C02 CI verification (full 2-year / 600-day dataset runs in Parts 2-5).
        var opts = new SyntheticShopOptions(
            Seed: 20261225,
            AnchorDate: new DateOnly(2026, 12, 25),
            BranchCount: 2,
            CashboxesPerBranch: 2,
            EmployeesPerBranch: 6,
            ClientsPerBranch: 40,
            TargetBusinessDays: 60,
            TransactionsPerShopPerDay: 40);

        var run1 = await SyntheticShopGenerator.GenerateAsync(connA, allowDisposableSeed: true, opts);
        var run2 = await SyntheticShopGenerator.GenerateAsync(connB, allowDisposableSeed: true, opts);

        run1.CanonicalDigestSha256.ShouldBe(run2.CanonicalDigestSha256);
        run1.TableRowCounts.ShouldBe(run2.TableRowCounts);
        run1.Branches.Count.ShouldBe(2);
        run1.TableRowCounts["Transactions"].ShouldBeGreaterThan(2000);
        run1.TableRowCounts["DailyCloses"].ShouldBeGreaterThan(200);
        run1.TableRowCounts["BankStatementMatches"].ShouldBeGreaterThan(10);

        await using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("ConnectionStrings:DefaultConnection", connA);
            builder.UseSetting("Token:SigningKey", "LotoCapacityC02TestSigningKey-0123456789ABCDEF");
            builder.UseSetting("Token:ExpirationTimeInMinutes", "60");
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IBranchClock>();
                var clockState = new FrozenClockState { FrozenUtc = new DateTime(2026, 12, 25, 13, 0, 0, DateTimeKind.Utc) };
                services.AddSingleton(clockState);
                services.AddScoped<IBranchClock, FrozenBranchClock>();
            });
        });

        using var client = factory.CreateClient();
        await ApiSampleVerifier.VerifyAsync(client, run1);
    }
}
