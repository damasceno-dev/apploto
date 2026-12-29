using System.Collections.Concurrent;
using System.Data.Common;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using server.Application.Services.Transactions;
using server.CapacityTool;
using server.Infrastructure;
using Shouldly;
using Testcontainers.PostgreSql;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.Capacity;

/// <summary>
/// C05: Query-count and query-plan regression suite. Seeds a realistic multi-operator, multi-statement-line
/// synthetic branch and asserts strict O(1) SQL query ceilings, non-correlated PostgreSQL plans (zero SubPlan
/// nodes on set-based CTE reports, no non-sargable date_part/EXTRACT filters on monthly reconciliation),
/// and exact open-cheque aging semantics after open-period reclassification of migrated events.
/// </summary>
public class QueryCountRegressionC05Test
{
    [Fact]
    public async Task FixedListsAndReports_ShouldStayConstantQueryCount_NoNPlusOneOrCorrelatedSubPlans()
    {
        await using var pg = new PostgreSqlBuilder("postgres:16-alpine")
            .WithCreateParameterModifier(parameters =>
            {
                foreach (var bindings in parameters.HostConfig!.PortBindings!.Values)
                    foreach (var binding in bindings) binding.HostIP = "127.0.0.1";
            })
            .WithDatabase("loto_capacity_c05")
            .WithUsername("postgres")
            .WithPassword("postgres")
            .Build();

        await pg.StartAsync();
        var conn = pg.GetConnectionString();

        // 12 operators and 45 business days (~30+ bank statement lines per import) make any O(N) N+1 loop
        // exceed the O(1) ceiling by a wide margin.
        var opts = new SyntheticShopOptions(
            Seed: 20261225,
            AnchorDate: new DateOnly(2026, 12, 25),
            BranchCount: 1,
            CashboxesPerBranch: 2,
            EmployeesPerBranch: 12,
            ClientsPerBranch: 60,
            TargetBusinessDays: 45,
            TransactionsPerShopPerDay: 35);

        var summary = await SyntheticShopGenerator.GenerateAsync(conn, allowDisposableSeed: true, opts);
        var branch = summary.Branches.Single();
        branch.OperatorIds.Count.ShouldBeGreaterThanOrEqualTo(10);
        branch.SampleBankStatementImportId.ShouldNotBe(Guid.Empty);

        var interceptor = new CountingSqlInterceptor();
        await using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("ConnectionStrings:DefaultConnection", conn);
            builder.UseSetting("Token:SigningKey", "LotoCapacityC05TestSigningKey-0123456789ABCDEF");
            builder.UseSetting("Token:ExpirationTimeInMinutes", "60");
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IBranchClock>();
                var clockState = new FrozenClockState { FrozenUtc = new DateTime(2026, 12, 25, 13, 0, 0, DateTimeKind.Utc) };
                services.AddSingleton(clockState);
                services.AddScoped<IBranchClock, FrozenBranchClock>();
                services.RemoveAll<DbContextOptions<ServerDbContext>>();
                services.AddDbContext<ServerDbContext>(dbOpts => dbOpts.UseNpgsql(conn).AddInterceptors(interceptor));
            });
        });

        using var client = factory.CreateClient();
        var admin = branch.Credentials.First(c => c.Role == "Admin");
        var token = await ApiSampleVerifier.LoginAndSelectBranchAsync(client, admin.Email, admin.Password, branch.BranchId, CancellationToken.None);

        async Task<(JsonElement Body, List<CapturedQuery> Queries)> MeasureGetAsync(string path)
        {
            interceptor.Reset();
            using var req = new HttpRequestMessage(HttpMethod.Get, path);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var resp = await client.SendAsync(req);
            var raw = await resp.Content.ReadAsStringAsync();
            resp.StatusCode.ShouldBe(HttpStatusCode.OK, $"{path} returned {(int)resp.StatusCode}: {raw}");
            var queries = interceptor.Drain();
            return (JsonSerializer.Deserialize<JsonElement>(raw), queries);
        }

        await using var explainConn = new NpgsqlConnection(conn);
        await explainConn.OpenAsync();

        var lockedY = branch.LockedThrough.Year;
        var lockedM = branch.LockedThrough.Month;
        var d30From = branch.LockedThrough.AddDays(-29).ToString("yyyy-MM-dd");
        var d30To = branch.LockedThrough.ToString("yyyy-MM-dd");
        var asOf = branch.LastBusinessDay.ToString("yyyy-MM-dd");
        var dueFrom = branch.LastBusinessDay.AddDays(-14).ToString("yyyy-MM-dd");
        var dueTo = branch.LastBusinessDay.AddDays(90).ToString("yyyy-MM-dd");
        var opMember = branch.OperatorIds[3];

        // 1. Bank statement detail: batched matched-line lookup (was 2 + N_lines N+1 queries).
        var (stmtBody, stmtSql) = await MeasureGetAsync($"/bank-statement/{branch.SampleBankStatementImportId}");
        var lineCount = stmtBody.GetProperty("lines").GetArrayLength();
        lineCount.ShouldBeGreaterThanOrEqualTo(15, "Synthetic bank statement must have enough lines to catch N+1.");
        stmtSql.Count.ShouldBeLessThanOrEqualTo(7,
            $"GET /bank-statement/{{id}} ran {stmtSql.Count} queries for {lineCount} lines (N+1 regression).");

        // 2. Branch-wide time-entry balance: preloaded branch window + operators (was ~5 + 3*N_operators N+1 queries).
        var (teBody, teSql) = await MeasureGetAsync($"/report/timeentry-balance?DateFrom={d30From}&DateTo={d30To}");
        var opCount = teBody.GetProperty("operators").GetArrayLength();
        opCount.ShouldBeGreaterThanOrEqualTo(10, "Synthetic branch must have >=10 operators to catch N+1.");
        teSql.Count.ShouldBeLessThanOrEqualTo(10,
            $"GET /report/timeentry-balance ran {teSql.Count} queries for {opCount} operators (N+1 regression).");

        // 3. Fiado aging: 2 FIFO CTE queries (items + totals); TotalCount derived from totals (no 3rd redundant scan).
        var (_, fiadoSql) = await MeasureGetAsync($"/report/fiado/aging?AsOfDate={asOf}&Page=1&PageSize=25");
        fiadoSql.Count.ShouldBeLessThanOrEqualTo(4,
            $"GET /report/fiado/aging ran {fiadoSql.Count} queries (expected <= 4: 2 auth + items + totals).");

        // 4. Financial result: 2 ledger CTE queries (totals + page), no redundant Count/Any scans.
        var (_, finSql) = await MeasureGetAsync($"/report/financial-result?Year={lockedY}&Month={lockedM}&Page=1&PageSize=25");
        finSql.Count.ShouldBeLessThanOrEqualTo(7,
            $"GET /report/financial-result ran {finSql.Count} queries (expected <= 7 without redundant Count/Any).");

        // 5. Personal differences: 2 ledger CTE queries (totals + page), no redundant Count scan.
        var (_, pdSql) = await MeasureGetAsync($"/report/personal-differences?Year={lockedY}&Month={lockedM}&Page=1&PageSize=25");
        pdSql.Count.ShouldBeLessThanOrEqualTo(7,
            $"GET /report/personal-differences ran {pdSql.Count} queries (expected <= 7 without redundant Count).");

        // 6. Open cheques aging: set-based CTE with zero correlated SubPlan nodes in PostgreSQL plan.
        var (_, chqSql) = await MeasureGetAsync($"/report/cheques/open-aging?AsOfDate={asOf}&Page=1&PageSize=10");
        chqSql.Count.ShouldBeLessThanOrEqualTo(8,
            $"GET /report/cheques/open-aging ran {chqSql.Count} queries (expected <= 8).");
        await AssertNoCorrelatedSubPlanAsync(explainConn, chqSql, "GET /report/cheques/open-aging");

        // 7. Upcoming settlements: set-based CTE with zero correlated SubPlan nodes in PostgreSQL plan.
        var (_, upSql) = await MeasureGetAsync($"/report/upcoming-settlements?DueDateFrom={dueFrom}&DueDateTo={dueTo}&Page=1&PageSize=25");
        upSql.Count.ShouldBeLessThanOrEqualTo(6,
            $"GET /report/upcoming-settlements ran {upSql.Count} queries (expected <= 6).");
        await AssertNoCorrelatedSubPlanAsync(explainConn, upSql, "GET /report/upcoming-settlements");

        // 8. Monthly reconciliation: sargable half-open range predicates (no date_part / EXTRACT on Date columns).
        var (_, recSql) = await MeasureGetAsync($"/report/monthly-reconciliation/{lockedY}/{lockedM}");
        recSql.Count.ShouldBeLessThanOrEqualTo(9,
            $"GET /report/monthly-reconciliation ran {recSql.Count} queries (expected <= 9).");
        foreach (var q in recSql)
        {
            if (q.Sql.Contains("\"Transactions\"", StringComparison.Ordinal) ||
                q.Sql.Contains("\"DailyCloses\"", StringComparison.Ordinal))
            {
                q.Sql.ShouldNotContain("date_part(", Case.Insensitive,
                    $"GET /report/monthly-reconciliation regressed to non-sargable date_part() predicate: {q.Sql}");
                q.Sql.ShouldNotContain("EXTRACT(", Case.Insensitive,
                    $"GET /report/monthly-reconciliation regressed to non-sargable EXTRACT() predicate: {q.Sql}");
            }
        }

        // 9. Employee statement: commission basis loaded once (no duplicate CommissionSources/CommissionRules scan).
        var (_, empSql) = await MeasureGetAsync($"/report/employee-statement?OperatorId={opMember}&Year={lockedY}&Month={lockedM}");
        var commissionSourceScans = empSql.Count(q => q.Sql.Contains("\"EmployeeCommissionSources\"", StringComparison.Ordinal));
        commissionSourceScans.ShouldBeLessThanOrEqualTo(1,
            $"GET /report/employee-statement queried EmployeeCommissionSources {commissionSourceScans} times (duplicate basis load).");
    }

    [Fact]
    public async Task OpenChequeAging_CountsReconstructedMigratedEventRecordedUnderNonChequeInstrument_AfterReclassificationToCheque()
    {
        await using var pg = new PostgreSqlBuilder("postgres:16-alpine")
            .WithCreateParameterModifier(parameters =>
            {
                foreach (var bindings in parameters.HostConfig!.PortBindings!.Values)
                    foreach (var binding in bindings) binding.HostIP = "127.0.0.1";
            })
            .WithDatabase("loto_capacity_p1_reclass")
            .WithUsername("postgres")
            .WithPassword("postgres")
            .Build();

        await pg.StartAsync();
        var conn = pg.GetConnectionString();

        var opts = new SyntheticShopOptions(
            Seed: 20261225,
            AnchorDate: new DateOnly(2026, 12, 25),
            BranchCount: 1,
            CashboxesPerBranch: 2,
            EmployeesPerBranch: 6,
            ClientsPerBranch: 30,
            TargetBusinessDays: 45,
            TransactionsPerShopPerDay: 35);

        var summary = await SyntheticShopGenerator.GenerateAsync(conn, allowDisposableSeed: true, opts);
        var branch = summary.Branches.Single();
        var asOf = branch.LastBusinessDay.ToString("yyyy-MM-dd");

        await using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development");
            builder.UseSetting("ConnectionStrings:DefaultConnection", conn);
            builder.UseSetting("Token:SigningKey", "LotoCapacityP1TestSigningKey-0123456789ABCDEF");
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
        var admin = branch.Credentials.First(c => c.Role == "Admin");
        var token = await ApiSampleVerifier.LoginAndSelectBranchAsync(client, admin.Email, admin.Password, branch.BranchId, CancellationToken.None);

        async Task<JsonElement> GetAgingAsync(string basis, int page = 1)
        {
            using var req = new HttpRequestMessage(HttpMethod.Get,
                $"/report/cheques/open-aging?AsOfDate={asOf}&CutoffBasis={basis}&Page={page}&PageSize=10");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var resp = await client.SendAsync(req);
            var raw = await resp.Content.ReadAsStringAsync();
            resp.StatusCode.ShouldBe(HttpStatusCode.OK, raw);
            return JsonSerializer.Deserialize<JsonElement>(raw);
        }

        var beforePosted = await GetAgingAsync("Posted");
        var beforeOccurred = await GetAgingAsync("Occurred");

        // Insert a reconstructed (MigratedFromPaidAt) paid event recorded under the row's original
        // non-cheque instrument, then reclassify the row to Cheque in an open period (allowed by
        // the DB guard because there are no Command events on the row).
        await using (var db = new NpgsqlConnection(conn))
        {
            await db.OpenAsync();
            await using var cmd = new NpgsqlCommand("""
                CREATE TEMP TABLE pick AS
                SELECT t."Id", t."BranchId", t."Value", t."Date", t."PostedSettlementInstrument" AS psi,
                       t."PostedMonthlyFinancialRole" AS mfr, t."PostedFinancialClass" AS fc,
                       t."ClassificationProvenance" AS prov, t."ClassificationRevision" AS rev
                FROM "Transactions" t
                WHERE t."BranchId" = @branch
                  AND t."Active" AND t."Status" = 1
                  AND t."Date" > @locked
                  AND t."Date" <= @asof
                  AND t."PostedSettlementInstrument" NOT IN (0, 1)
                  AND t."OriginTransactionId" IS NULL
                  AND t."GenerationKind" IS NULL
                  AND NOT EXISTS (SELECT 1 FROM "SettlementEvents" e WHERE e."ReceivableTransactionId" = t."Id")
                ORDER BY t."Date", t."Id"
                LIMIT 1;

                INSERT INTO "SettlementEvents" ("Id", "BranchId", "ReceivableTransactionId", "Sequence", "PreviousEventId", "Kind",
                    "Amount", "OutstandingDelta", "OccurredOn", "PostedOn", "Provenance", "MigrationIssue", "SourcePaidAt",
                    "SettlementInstrument", "CreatedAt", "Active")
                SELECT gen_random_uuid(), "BranchId", "Id", 1, NULL, 1, "Value", -"Value", "Date", "Date", 2, 0,
                       ("Date"::timestamp AT TIME ZONE 'America/Sao_Paulo'), psi, now(), true
                FROM pick;

                INSERT INTO "TransactionClassificationRevisions" ("Id", "BranchId", "TransactionId", "BatchId", "Revision",
                    "PreviousSettlementInstrument", "PreviousMonthlyFinancialRole", "PreviousFinancialClass", "PreviousProvenance",
                    "SettlementInstrument", "MonthlyFinancialRole", "FinancialClass", "Reason", "CreatedByUserId", "CreatedAt", "Active")
                SELECT gen_random_uuid(), "BranchId", "Id", gen_random_uuid(), rev + 1, psi, mfr, fc, prov,
                       1, mfr, fc, 'Reclassificacao de teste para cheque', @actor, now(), true
                FROM pick;

                UPDATE "Transactions" t
                SET "PostedSettlementInstrument" = 1, "ClassificationProvenance" = 3,
                    "ClassificationRevision" = p.rev + 1, "ClassifiedAt" = now()
                FROM pick p WHERE t."Id" = p."Id";

                SELECT COUNT(*) FROM pick;
                """, db);
            cmd.Parameters.AddWithValue("@branch", branch.BranchId);
            cmd.Parameters.AddWithValue("@locked", branch.LockedThrough.ToDateTime(TimeOnly.MinValue));
            cmd.Parameters.AddWithValue("@asof", branch.LastBusinessDay.ToDateTime(TimeOnly.MinValue));
            cmd.Parameters.AddWithValue("@actor", admin.UserId);
            var picked = (long)(await cmd.ExecuteScalarAsync())!;
            picked.ShouldBe(1, "Must find a non-cheque open-period row to reclassify.");
        }

        foreach (var (basis, before) in new[] { ("Posted", beforePosted), ("Occurred", beforeOccurred) })
        {
            var after = await GetAgingAsync(basis);
            after.GetProperty("totalCount").GetInt32().ShouldBe(before.GetProperty("totalCount").GetInt32(),
                $"Reclassified already-paid row must not change totalCount ({basis}).");
            after.GetProperty("outstandingTotal").GetDecimal().ShouldBe(before.GetProperty("outstandingTotal").GetDecimal(),
                $"Reclassified already-paid row must not reappear in outstandingTotal ({basis}).");
            after.GetProperty("openRowCount").GetInt32().ShouldBe(before.GetProperty("openRowCount").GetInt32(),
                $"Reclassified already-paid row must not change openRowCount ({basis}).");
            after.GetProperty("byBucket").GetRawText().ShouldBe(before.GetProperty("byBucket").GetRawText(),
                $"Reclassified already-paid row must not change aging buckets ({basis}).");

            // Every returned group's total must match the sum of its returned rows.
            foreach (var item in after.GetProperty("items").EnumerateArray())
            {
                var rowSum = item.GetProperty("rows").EnumerateArray()
                    .Sum(r => r.GetProperty("outstandingValue").GetDecimal());
                item.GetProperty("outstandingTotal").GetDecimal().ShouldBe(rowSum);
            }
        }
    }

    private static async Task AssertNoCorrelatedSubPlanAsync(
        NpgsqlConnection conn,
        IReadOnlyList<CapturedQuery> queries,
        string endpointName)
    {
        var checkedAny = false;
        foreach (var q in queries)
        {
            if (!q.Sql.Contains("\"SettlementEvents\"", StringComparison.Ordinal))
                continue;

            checkedAny = true;
            await using var cmd = new NpgsqlCommand($"EXPLAIN (FORMAT JSON) {q.Sql}", conn);
            foreach (var (name, val) in q.Parameters)
                cmd.Parameters.AddWithValue(name, val ?? DBNull.Value);

            var planJson = (string)(await cmd.ExecuteScalarAsync())!;
            using var doc = JsonDocument.Parse(planJson);
            HasCorrelatedSubPlan(doc.RootElement[0].GetProperty("Plan")).ShouldBeFalse(
                $"{endpointName} plan regressed to a correlated SubPlan on SettlementEvents.\nSQL: {q.Sql}\nPlan: {planJson}");
        }

        checkedAny.ShouldBeTrue($"{endpointName} did not execute any SettlementEvents query to inspect.");
    }

    private static bool HasCorrelatedSubPlan(JsonElement node)
    {
        if (node.TryGetProperty("Parent Relationship", out var rel) &&
            string.Equals(rel.GetString(), "SubPlan", StringComparison.Ordinal))
            return true;

        if (node.TryGetProperty("Plans", out var children) && children.ValueKind == JsonValueKind.Array)
        {
            foreach (var child in children.EnumerateArray())
            {
                if (HasCorrelatedSubPlan(child)) return true;
            }
        }

        return false;
    }

    private sealed record CapturedQuery(string Sql, List<(string Name, object? Value)> Parameters);

    private sealed class CountingSqlInterceptor : DbCommandInterceptor
    {
        private readonly ConcurrentQueue<CapturedQuery> _queries = new();

        public void Reset() => _queries.Clear();

        public List<CapturedQuery> Drain()
        {
            var list = new List<CapturedQuery>();
            while (_queries.TryDequeue(out var q)) list.Add(q);
            return list;
        }

        private void Record(DbCommand command)
        {
            var trimmed = command.CommandText.TrimStart();
            if (trimmed.StartsWith("SELECT", StringComparison.OrdinalIgnoreCase) ||
                trimmed.StartsWith("WITH", StringComparison.OrdinalIgnoreCase))
            {
                var parms = new List<(string, object?)>();
                foreach (DbParameter p in command.Parameters)
                {
                    var name = p.ParameterName.StartsWith('@') ? p.ParameterName : "@" + p.ParameterName;
                    parms.Add((name, p.Value == DBNull.Value ? null : p.Value));
                }
                _queries.Enqueue(new CapturedQuery(trimmed, parms));
            }
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken ct = default)
        {
            Record(command);
            return base.ReaderExecutingAsync(command, eventData, result, ct);
        }

        public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<object> result, CancellationToken ct = default)
        {
            Record(command);
            return base.ScalarExecutingAsync(command, eventData, result, ct);
        }
    }
}
