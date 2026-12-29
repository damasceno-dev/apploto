using System.Collections.Concurrent;
using System.Data.Common;
using System.Diagnostics;
using System.Globalization;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Npgsql;
using server.Application.Services.Transactions;
using server.Domain.Entities.Enums;
using server.Infrastructure;

namespace server.CapacityTool;

public enum EndpointKind
{
    OrdinaryRead,
    Report,
    Command
}

public sealed record EndpointSpec(
    string Name,
    EndpointKind Kind,
    string Role,
    string Method,
    string Path,
    double TargetP95Ms);

public sealed record SqlPlanSummary(
    string Sql,
    double ExecutionTimeMs,
    double PlanningTimeMs,
    long RowsRead,
    long SharedHitBlocks,
    long SharedReadBlocks,
    IReadOnlyList<string> SeqScans);

public sealed record SqlProfileResult(
    string Name,
    EndpointKind Kind,
    int StatusCode,
    double ElapsedMs,
    int SqlQueryCount,
    int SelectQueryCount,
    long TotalRowsRead,
    double TotalDbExecMs,
    long TotalSharedBlocks,
    IReadOnlyList<string> SeqScans,
    IReadOnlyList<SqlPlanSummary> Plans);

public sealed record LatencyBenchmarkResult(
    string Name,
    EndpointKind Kind,
    double TargetP95Ms,
    int Samples,
    int Errors,
    double P50Ms,
    double P95Ms,
    double MinMs,
    double MaxMs,
    bool MeetsTarget);

public static class BenchmarkRunner
{
    public const double OrdinaryReadTargetMs = 300.0;
    public const double ReportTargetMs = 1500.0;
    public const double CommandTargetMs = 500.0;

    public static IReadOnlyList<EndpointSpec> BuildReadEndpoints(
        SyntheticBranchSummary b,
        Guid? sampleProductId = null,
        Guid? sampleCategoryId = null,
        Guid? sampleTransactionTypeId = null)
    {
        var lockedY = b.LockedThrough.Year;
        var lockedM = b.LockedThrough.Month;
        var openY = b.LastBusinessDay.Year;
        var openM = b.LastBusinessDay.Month;
        var d30From = b.LockedThrough.AddDays(-29).ToString("yyyy-MM-dd");
        var d30To = b.LockedThrough.ToString("yyyy-MM-dd");
        var d365From = b.LockedThrough.AddDays(-364).ToString("yyyy-MM-dd");
        var asOf = b.LastBusinessDay.ToString("yyyy-MM-dd");
        var dueFrom = b.LastBusinessDay.AddDays(-14).ToString("yyyy-MM-dd");
        var dueTo = b.LastBusinessDay.AddDays(90).ToString("yyyy-MM-dd");
        var term0 = b.TerminalAccountIds[0];
        var client0 = b.SampleClientIds[0];
        var opMember = b.OperatorIds[Math.Min(3, b.OperatorIds.Count - 1)];

        var list = new List<EndpointSpec>
        {
            // Ordinary reads (300 ms p95 target)
            new("GET /branch/my-branches", EndpointKind.OrdinaryRead, "AdminGlobal", "GET", "/branch/my-branches", OrdinaryReadTargetMs),
            new("GET /branch/current", EndpointKind.OrdinaryRead, "Admin", "GET", "/branch/current", OrdinaryReadTargetMs),
            new("GET /branch/users", EndpointKind.OrdinaryRead, "Admin", "GET", "/branch/users", OrdinaryReadTargetMs),
            new("GET /user/profile", EndpointKind.OrdinaryRead, "AdminGlobal", "GET", "/user/profile", OrdinaryReadTargetMs),
            new("GET /setting", EndpointKind.OrdinaryRead, "Admin", "GET", "/setting", OrdinaryReadTargetMs),
            new("GET /category", EndpointKind.OrdinaryRead, "Admin", "GET", "/category", OrdinaryReadTargetMs),
            new("GET /transaction-type", EndpointKind.OrdinaryRead, "Admin", "GET", "/transaction-type", OrdinaryReadTargetMs),
            new("GET /product", EndpointKind.OrdinaryRead, "Admin", "GET", "/product", OrdinaryReadTargetMs),
            new("GET /holiday?Year=2026", EndpointKind.OrdinaryRead, "Admin", "GET", "/holiday?Year=2026", OrdinaryReadTargetMs),
            new("GET /holiday/import-br/2026/preview (canonical)", EndpointKind.OrdinaryRead, "Admin", "GET", "/holiday/import-br/2026/preview?source=Canonical", OrdinaryReadTargetMs),
            new("GET /invitation", EndpointKind.OrdinaryRead, "Admin", "GET", "/invitation", OrdinaryReadTargetMs),
            new("GET /terminal", EndpointKind.OrdinaryRead, "Admin", "GET", "/terminal", OrdinaryReadTargetMs),
            new("GET /account", EndpointKind.OrdinaryRead, "Admin", "GET", "/account", OrdinaryReadTargetMs),
            new("GET /account/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/account/{term0}", OrdinaryReadTargetMs),
            new("GET /operator", EndpointKind.OrdinaryRead, "Admin", "GET", "/operator", OrdinaryReadTargetMs),
            new("GET /operator/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/operator/{opMember}", OrdinaryReadTargetMs),
            new("GET /operator/{id}/accounts", EndpointKind.OrdinaryRead, "Admin", "GET", $"/operator/{opMember}/accounts", OrdinaryReadTargetMs),
            new("GET /operator/self-context", EndpointKind.OrdinaryRead, "Member", "GET", "/operator/self-context", OrdinaryReadTargetMs),
            new("GET /operator-link-request", EndpointKind.OrdinaryRead, "Admin", "GET", "/operator-link-request", OrdinaryReadTargetMs),
            new("GET /operator-link-request/self", EndpointKind.OrdinaryRead, "Member", "GET", "/operator-link-request/self", OrdinaryReadTargetMs),
            new("GET /client (2k clients)", EndpointKind.OrdinaryRead, "Admin", "GET", "/client", OrdinaryReadTargetMs),
            new("GET /client/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/client/{client0}", OrdinaryReadTargetMs),
            new("GET /client/{id}/fiado-statement", EndpointKind.OrdinaryRead, "Admin", "GET", $"/client/{client0}/fiado-statement?DateFrom={d365From}&DateTo={asOf}&Page=1&PageSize=50", OrdinaryReadTargetMs),
            new("GET /transaction (page 1, all)", EndpointKind.OrdinaryRead, "Admin", "GET", "/transaction?Page=1&PageSize=50", OrdinaryReadTargetMs),
            new("GET /transaction (30d window)", EndpointKind.OrdinaryRead, "Admin", "GET", $"/transaction?DateFrom={d30From}&DateTo={d30To}&Page=1&PageSize=50", OrdinaryReadTargetMs),
            new("GET /transaction/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/transaction/{b.SampleTransactionId}", OrdinaryReadTargetMs),
            new("GET /transaction/installment/{origin}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/transaction/installment/{b.SampleChequeOriginId}", OrdinaryReadTargetMs),
            new("GET /session (page 1)", EndpointKind.OrdinaryRead, "Admin", "GET", "/session?Page=1&PageSize=50", OrdinaryReadTargetMs),
            new("GET /session/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/session/{b.SampleDailyCloseId}", OrdinaryReadTargetMs),
            new("GET /session/{id}/review", EndpointKind.OrdinaryRead, "Admin", "GET", $"/session/{b.SampleDailyCloseId}/review", OrdinaryReadTargetMs),
            new("GET /session/{id}/history", EndpointKind.OrdinaryRead, "Admin", "GET", $"/session/{b.SampleDailyCloseId}/history", OrdinaryReadTargetMs),
            new("GET /session/opening-proposal", EndpointKind.OrdinaryRead, "Admin", "GET", $"/session/opening-proposal?AccountId={term0}", OrdinaryReadTargetMs),
            new("GET /session/opening-count", EndpointKind.OrdinaryRead, "Admin", "GET", $"/session/opening-count?AccountId={term0}", OrdinaryReadTargetMs),
            new("GET /timeentry (30d)", EndpointKind.OrdinaryRead, "Admin", "GET", $"/timeentry?DateFrom={d30From}&DateTo={d30To}&Page=1&PageSize=50", OrdinaryReadTargetMs),
            new("GET /timeentry/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/timeentry/{b.SampleTimeEntryId}", OrdinaryReadTargetMs),
            new("GET /receivable/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/receivable/{b.SampleChequeTransactionId}", OrdinaryReadTargetMs),
            new("GET /bank-receipt/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/bank-receipt/{b.SampleCardBatchReceiptId}", OrdinaryReadTargetMs),
            new("GET /card-provider", EndpointKind.OrdinaryRead, "Admin", "GET", "/card-provider", OrdinaryReadTargetMs),
            new("GET /bank-statement/account-binding", EndpointKind.OrdinaryRead, "Admin", "GET", $"/bank-statement/account-binding?BankAccountId={b.BankAccountId}", OrdinaryReadTargetMs),
            new("GET /bank-statement/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/bank-statement/{b.SampleBankStatementImportId}", OrdinaryReadTargetMs),
            new("GET /people/pay-category", EndpointKind.OrdinaryRead, "Admin", "GET", "/people/pay-category", OrdinaryReadTargetMs),
            new("GET /people/pay-category/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/people/pay-category/{b.SamplePayCategoryId}", OrdinaryReadTargetMs),
            new("GET /people/pay-item", EndpointKind.OrdinaryRead, "Admin", "GET", "/people/pay-item", OrdinaryReadTargetMs),
            new("GET /people/commission-rule", EndpointKind.OrdinaryRead, "Admin", "GET", "/people/commission-rule", OrdinaryReadTargetMs),
            new("GET /people/commission-source", EndpointKind.OrdinaryRead, "Admin", "GET", "/people/commission-source", OrdinaryReadTargetMs),
            new("GET /people/special-draw", EndpointKind.OrdinaryRead, "Admin", "GET", "/people/special-draw", OrdinaryReadTargetMs),
            new("GET /people/special-draw/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/people/special-draw/{b.SampleSpecialDrawId}", OrdinaryReadTargetMs),
            new("GET /people/special-draw-allocation", EndpointKind.OrdinaryRead, "Admin", "GET", "/people/special-draw-allocation", OrdinaryReadTargetMs),
            new("GET /people/hour-bank-entry", EndpointKind.OrdinaryRead, "Admin", "GET", "/people/hour-bank-entry", OrdinaryReadTargetMs),
            new("GET /go-live/openings", EndpointKind.OrdinaryRead, "Admin", "GET", "/go-live/openings", OrdinaryReadTargetMs),
            new("GET /go-live/imports", EndpointKind.OrdinaryRead, "Admin", "GET", "/go-live/imports", OrdinaryReadTargetMs),

            // Reports (1,500 ms p95 target)
            new("GET /report/daily-ledger (30d)", EndpointKind.Report, "Admin", "GET", $"/report/daily-ledger?AccountId={term0}&DateFrom={d30From}&DateTo={d30To}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/daily-ledger (365d)", EndpointKind.Report, "Admin", "GET", $"/report/daily-ledger?AccountId={term0}&DateFrom={d365From}&DateTo={d30To}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/fiado/balance", EndpointKind.Report, "Admin", "GET", $"/report/fiado/balance?AsOfDate={asOf}", ReportTargetMs),
            new("GET /report/fiado/aging", EndpointKind.Report, "Admin", "GET", $"/report/fiado/aging?AsOfDate={asOf}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/cheques/open-aging", EndpointKind.Report, "Admin", "GET", $"/report/cheques/open-aging?AsOfDate={asOf}&Page=1&PageSize=20", ReportTargetMs),
            new("GET /report/upcoming-settlements", EndpointKind.Report, "Admin", "GET", $"/report/upcoming-settlements?DueDateFrom={dueFrom}&DueDateTo={dueTo}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/cash-variance (365d)", EndpointKind.Report, "Admin", "GET", $"/report/cash-variance?DateFrom={d365From}&DateTo={d30To}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/monthly-reconciliation (locked)", EndpointKind.Report, "Admin", "GET", $"/report/monthly-reconciliation/{lockedY}/{lockedM}", ReportTargetMs),
            new("GET /report/monthly-reconciliation (open)", EndpointKind.Report, "Admin", "GET", $"/report/monthly-reconciliation/{openY}/{openM}", ReportTargetMs),
            new("GET /report/monthly-financial (locked)", EndpointKind.Report, "Admin", "GET", $"/report/monthly-financial/{lockedY}/{lockedM}", ReportTargetMs),
            new("GET /report/management-overview", EndpointKind.Report, "Admin", "GET", $"/report/management-overview?Year={openY}&Month={openM}", ReportTargetMs),
            new("GET /report/manager-queue", EndpointKind.Report, "Admin", "GET", $"/report/manager-queue?Date={asOf}", ReportTargetMs),
            new("GET /report/operator-summary (365d)", EndpointKind.Report, "Admin", "GET", $"/report/operator-summary?OperatorId={opMember}&DateFrom={d365From}&DateTo={d30To}", ReportTargetMs),
            new("GET /report/timeentry-balance (30d)", EndpointKind.Report, "Admin", "GET", $"/report/timeentry-balance?DateFrom={d30From}&DateTo={d30To}", ReportTargetMs),
            new("GET /report/timeentry-balance (365d)", EndpointKind.Report, "Admin", "GET", $"/report/timeentry-balance?DateFrom={d365From}&DateTo={d30To}", ReportTargetMs),
            new("GET /report/financial-result (locked)", EndpointKind.Report, "Admin", "GET", $"/report/financial-result?Year={lockedY}&Month={lockedM}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/financial-result (open)", EndpointKind.Report, "Admin", "GET", $"/report/financial-result?Year={openY}&Month={openM}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/personal-differences (locked)", EndpointKind.Report, "Admin", "GET", $"/report/personal-differences?Year={lockedY}&Month={lockedM}&Page=1&PageSize=50", ReportTargetMs),
            new("GET /report/employee-statement", EndpointKind.Report, "Admin", "GET", $"/report/employee-statement?OperatorId={opMember}&Year={lockedY}&Month={lockedM}", ReportTargetMs),
            new("GET /report/employee-statement/print", EndpointKind.Report, "Admin", "GET", $"/report/employee-statement/print?OperatorId={opMember}&Year={lockedY}&Month={lockedM}", ReportTargetMs),
            new("GET /report/hour-bank", EndpointKind.Report, "Admin", "GET", $"/report/hour-bank?OperatorId={opMember}&Year={lockedY}&Month={lockedM}", ReportTargetMs)
        };

        if (sampleProductId is { } pid)
        {
            list.Add(new("GET /product/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/product/{pid}", OrdinaryReadTargetMs));
            list.Add(new("GET /product/{id}/usage", EndpointKind.OrdinaryRead, "Admin", "GET", $"/product/{pid}/usage", OrdinaryReadTargetMs));
        }
        if (sampleCategoryId is { } cid)
        {
            list.Add(new("GET /category/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/category/{cid}", OrdinaryReadTargetMs));
        }
        if (sampleTransactionTypeId is { } tid)
        {
            list.Add(new("GET /transaction-type/{id}", EndpointKind.OrdinaryRead, "Admin", "GET", $"/transaction-type/{tid}", OrdinaryReadTargetMs));
            list.Add(new("GET /transaction-type/{id}/reclassification", EndpointKind.OrdinaryRead, "Admin", "GET", $"/transaction-type/{tid}/reclassification-candidates?DateFrom={d30From}&DateTo={asOf}", OrdinaryReadTargetMs));
        }
        return list;
    }

    private static async Task<(Guid? ProductId, Guid? CategoryId, Guid? TransactionTypeId)> ResolveCatalogSampleIdsAsync(
        HttpClient http, string adminToken, CancellationToken ct)
    {
        Guid? prodId = null, catId = null, typeId = null;
        var prodJson = await GetJsonAsync(http, "/product", adminToken, ct);
        if (prodJson.TryGetProperty("items", out var prods))
        {
            foreach (var p in prods.EnumerateArray())
            {
                if (p.GetProperty("name").GetString() != "Diferença Caixa")
                {
                    prodId = p.GetProperty("id").GetGuid();
                    break;
                }
            }
        }

        var catJson = await GetJsonAsync(http, "/category", adminToken, ct);
        if (catJson.TryGetProperty("items", out var cats) && cats.GetArrayLength() > 0)
            catId = cats[0].GetProperty("id").GetGuid();

        var typeJson = await GetJsonAsync(http, "/transaction-type", adminToken, ct);
        if (typeJson.TryGetProperty("items", out var types) && types.GetArrayLength() > 0)
            typeId = types[0].GetProperty("id").GetGuid();

        return (prodId, catId, typeId);
    }

    /// <summary>
    /// Runs every read endpoint once through an in-process API host with an EF Core DbCommandInterceptor
    /// connected to the real PostgreSQL database, recording SQL count, rows read and real EXPLAIN ANALYZE plans.
    /// </summary>
    public static async Task<IReadOnlyList<SqlProfileResult>> ProfileSqlAsync(
        string connectionString,
        SyntheticSeedSummary summary,
        string outDir,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(outDir);
        var interceptor = new SqlCaptureInterceptor();
        var branch = summary.Branches[0];

        var prevConn = Environment.GetEnvironmentVariable("ConnectionStrings__DefaultConnection");
        var prevKey = Environment.GetEnvironmentVariable("Token__SigningKey");
        var prevExp = Environment.GetEnvironmentVariable("Token__ExpirationTimeInMinutes");
        try
        {
            Environment.SetEnvironmentVariable("ConnectionStrings__DefaultConnection", connectionString);
            Environment.SetEnvironmentVariable("Token__SigningKey", "LotoCapacityProfileSigningKey-0123456789ABCDEF");
            Environment.SetEnvironmentVariable("Token__ExpirationTimeInMinutes", "60");

            await using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
            {
                builder.UseEnvironment("Development");
                builder.ConfigureServices(services =>
                {
                    services.RemoveAll<IBranchClock>();
                    services.AddSingleton<IBranchClock>(new StaticBranchClock(summary.AnchorDate.ToDateTime(new TimeOnly(10, 0))));
                    services.RemoveAll<DbContextOptions<ServerDbContext>>();
                    services.AddDbContext<ServerDbContext>(opts => opts.UseNpgsql(connectionString).AddInterceptors(interceptor));
                });
            });

            using var client = factory.CreateClient();
            var tokens = await AcquireRoleTokensAsync(client, branch, ct);
            var (sampleProdId, sampleCatId, sampleTypeId) = await ResolveCatalogSampleIdsAsync(client, tokens["Admin"], ct);
            var endpoints = BuildReadEndpoints(branch, sampleProdId, sampleCatId, sampleTypeId);
            var results = new List<SqlProfileResult>();

            await using var explainConn = new NpgsqlConnection(connectionString);
            await explainConn.OpenAsync(ct);

            foreach (var ep in endpoints)
            {
                // Warm up EF compiled model on first call only; capture real request.
                interceptor.Reset();
                var sw = Stopwatch.StartNew();
                using var req = new HttpRequestMessage(new HttpMethod(ep.Method), ep.Path);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tokens[ep.Role]);
                using var resp = await client.SendAsync(req, ct);
                _ = await resp.Content.ReadAsByteArrayAsync(ct);
                sw.Stop();

                var captured = interceptor.Drain();
                var plans = new List<SqlPlanSummary>();
                long totalRowsRead = 0;
                double totalExecMs = 0;
                long totalBlocks = 0;
                var seqScans = new List<string>();
                var selectCount = 0;

                foreach (var c in captured)
                {
                    var trimmed = c.Sql.TrimStart();
                    if (!trimmed.StartsWith("SELECT", StringComparison.OrdinalIgnoreCase) &&
                        !trimmed.StartsWith("WITH", StringComparison.OrdinalIgnoreCase))
                        continue;

                    selectCount++;
                    var plan = await ExplainQueryAsync(explainConn, c, ct);
                    if (plan is not null)
                    {
                        plans.Add(plan);
                        totalRowsRead += plan.RowsRead;
                        totalExecMs += plan.ExecutionTimeMs;
                        totalBlocks += plan.SharedHitBlocks + plan.SharedReadBlocks;
                        seqScans.AddRange(plan.SeqScans);
                    }
                }

                var result = new SqlProfileResult(
                    ep.Name, ep.Kind, (int)resp.StatusCode, Math.Round(sw.Elapsed.TotalMilliseconds, 2),
                    captured.Count, selectCount, totalRowsRead, Math.Round(totalExecMs, 2), totalBlocks,
                    seqScans.Distinct().ToList(), plans);
                results.Add(result);
                Console.WriteLine($"[sql] {ep.Name,-44} HTTP={result.StatusCode} {result.ElapsedMs,7:F1}ms | sql={result.SqlQueryCount,3} (sel={result.SelectQueryCount,2}) | rows={result.TotalRowsRead,8:N0} | db={result.TotalDbExecMs,7:F1}ms | seq=[{string.Join(",", result.SeqScans)}]");
            }

            var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
            await File.WriteAllTextAsync(Path.Combine(outDir, "sql-profile.json"), JsonSerializer.Serialize(results, jsonOpts), ct);
            return results;
        }
        finally
        {
            Environment.SetEnvironmentVariable("ConnectionStrings__DefaultConnection", prevConn);
            Environment.SetEnvironmentVariable("Token__SigningKey", prevKey);
            Environment.SetEnvironmentVariable("Token__ExpirationTimeInMinutes", prevExp);
        }
    }

    /// <summary>
    /// Benchmarks every read endpoint and every main write command against a live HTTP base URL
    /// at the configured concurrency (default 10 concurrent users) and evaluates p50/p95 against targets.
    /// </summary>
    public static async Task<IReadOnlyList<LatencyBenchmarkResult>> BenchmarkHttpAsync(
        string baseUrl,
        SyntheticSeedSummary summary,
        string outDir,
        int concurrency = 10,
        int iterationsPerEndpoint = 40,
        bool includeWriteCommands = true,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(outDir);
        using var handler = new HttpClientHandler
        {
            ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator,
            MaxConnectionsPerServer = Math.Max(32, concurrency * 2)
        };
        using var http = new HttpClient(handler)
        {
            BaseAddress = new Uri(baseUrl.TrimEnd('/')),
            Timeout = TimeSpan.FromSeconds(60)
        };

        var branch = summary.Branches[0];
        var tokens = await AcquireRoleTokensAsync(http, branch, ct);
        var (sampleProdId, sampleCatId, sampleTypeId) = await ResolveCatalogSampleIdsAsync(http, tokens["Admin"], ct);
        var endpoints = BuildReadEndpoints(branch, sampleProdId, sampleCatId, sampleTypeId);
        var results = new List<LatencyBenchmarkResult>();

        foreach (var ep in endpoints)
        {
            // Warmup 1 request
            using (var wreq = new HttpRequestMessage(new HttpMethod(ep.Method), ep.Path))
            {
                wreq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tokens[ep.Role]);
                using var wresp = await http.SendAsync(wreq, ct);
                _ = await wresp.Content.ReadAsByteArrayAsync(ct);
            }

            var times = new ConcurrentBag<double>();
            var errors = 0;
            var totalRuns = Math.Max(concurrency, iterationsPerEndpoint);
            var remaining = totalRuns;

            var workers = Enumerable.Range(0, concurrency).Select(workerIdx => Task.Run(async () =>
            {
                _ = workerIdx;
                while (Interlocked.Decrement(ref remaining) >= 0)
                {
                    var sw = Stopwatch.StartNew();
                    try
                    {
                        using var req = new HttpRequestMessage(new HttpMethod(ep.Method), ep.Path);
                        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tokens[ep.Role]);
                        using var resp = await http.SendAsync(req, ct);
                        _ = await resp.Content.ReadAsByteArrayAsync(ct);
                        sw.Stop();
                        if ((int)resp.StatusCode is >= 200 and < 300)
                            times.Add(sw.Elapsed.TotalMilliseconds);
                        else
                            Interlocked.Increment(ref errors);
                    }
                    catch
                    {
                        sw.Stop();
                        Interlocked.Increment(ref errors);
                    }
                }
            }, ct)).ToArray();

            await Task.WhenAll(workers);
            var res = Summarize(ep.Name, ep.Kind, ep.TargetP95Ms, times.ToArray(), errors);
            results.Add(res);
            Console.WriteLine($"[bench] {res.Name,-44} p50={res.P50Ms,7:F1}ms p95={res.P95Ms,7:F1}ms (target {res.TargetP95Ms,6:F0}ms) err={res.Errors} {(res.MeetsTarget ? "PASS" : "MISS")}");
        }

        if (includeWriteCommands)
        {
            var cmdResults = await BenchmarkWriteCommandsAsync(http, summary, concurrency, ct);
            results.AddRange(cmdResults);
        }

        var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
        await File.WriteAllTextAsync(Path.Combine(outDir, "benchmark-http.json"), JsonSerializer.Serialize(results, jsonOpts), ct);
        return results;
    }

    private static async Task<IReadOnlyList<LatencyBenchmarkResult>> BenchmarkWriteCommandsAsync(
        HttpClient http,
        SyntheticSeedSummary summary,
        int concurrency,
        CancellationToken ct)
    {
        var results = new List<LatencyBenchmarkResult>();
        var branch = summary.Branches[0];
        var tokens = await AcquireRoleTokensAsync(http, branch, ct);
        var adminTok = tokens["Admin"];
        var memberTok = tokens["Member"];

        // Fetch catalog IDs via API
        var txTypes = await GetJsonAsync(http, "/transaction-type", adminTok, ct);
        var products = await GetJsonAsync(http, "/product", adminTok, ct);
        Guid FindType(string name, string? categoryName = null)
        {
            foreach (var item in txTypes.GetProperty("items").EnumerateArray())
            {
                if (!string.Equals(item.GetProperty("name").GetString(), name, StringComparison.OrdinalIgnoreCase))
                    continue;
                if (categoryName is not null && !string.Equals(item.GetProperty("categoryName").GetString(), categoryName, StringComparison.OrdinalIgnoreCase))
                    continue;
                return item.GetProperty("id").GetGuid();
            }
            throw new InvalidOperationException($"TransactionType '{name}' not found.");
        }

        var pixTypeId = FindType("PIX", "Saídas");
        var fiadoOutTypeId = FindType("Cliente", "Saídas");
        var fiadoCashPayTypeId = FindType("Dinheiro", "Entradas");
        var chequeTypeId = FindType("Depósito Cheque", "Saídas");

        var countedProductIds = new List<Guid>();
        foreach (var p in products.GetProperty("items").EnumerateArray())
        {
            if (p.GetProperty("name").GetString() != "Diferença Caixa")
                countedProductIds.Add(p.GetProperty("id").GetGuid());
        }

        var todayStr = summary.AnchorDate.ToString("yyyy-MM-dd");

        // 1. POST /user/login + POST /branch/session (use distinct accounts across workers to avoid throttling!)
        var loginCreds = summary.Branches.SelectMany(b => b.Credentials).Take(Math.Max(concurrency, 10)).ToList();
        var loginTimes = new ConcurrentBag<double>();
        var loginErrs = 0;
        await Task.WhenAll(loginCreds.Select(cred => Task.Run(async () =>
        {
            var sw = Stopwatch.StartNew();
            try
            {
                _ = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, cred.Email, cred.Password, cred.BranchId, ct);
                sw.Stop();
                loginTimes.Add(sw.Elapsed.TotalMilliseconds);
            }
            catch
            {
                sw.Stop();
                Interlocked.Increment(ref loginErrs);
            }
        }, ct)));
        results.Add(Summarize("POST /user/login + /branch/session", EndpointKind.Command, CommandTargetMs, loginTimes.ToArray(), loginErrs));

        // 2. Start a live session on all cashboxes across all 3 shops (12 samples)
        var startTimes = new List<double>();
        var startErrs = 0;
        var activeSessions = new List<(SyntheticBranchSummary Branch, string AdminTok, string ManagerTok, Guid AccountId, Guid TabId, Guid SessionId, string ETag)>();
        foreach (var b in summary.Branches)
        {
            var bTokens = b.BranchId == branch.BranchId ? tokens : await AcquireRoleTokensAsync(http, b, ct);
            var bAdmin = bTokens["Admin"];
            var bMgr = bTokens["Manager"];
            for (var c = 0; c < b.TerminalAccountIds.Count; c++)
            {
                var accId = b.TerminalAccountIds[c];
                var tabId = b.TabAccountIds[c];
                var prop = await GetJsonAsync(http, $"/session/opening-proposal?AccountId={accId}", bAdmin, ct);
                var openingItems = new List<object>();
                foreach (var pi in prop.GetProperty("items").EnumerateArray())
                {
                    openingItems.Add(new
                    {
                        productId = pi.GetProperty("productId").GetGuid(),
                        value = pi.TryGetProperty("value", out var pv) && pv.ValueKind == JsonValueKind.Number ? pv.GetDecimal() : 0m
                    });
                }
                var startPayload = new
                {
                    accountId = accId,
                    opening = new
                    {
                        custodianOperatorId = b.OperatorIds[3 + c],
                        sourceKind = prop.TryGetProperty("sourceKind", out var sk) && sk.ValueKind == JsonValueKind.String ? sk.GetString() : null,
                        sourceId = prop.TryGetProperty("sourceId", out var sid) && sid.ValueKind == JsonValueKind.String ? (Guid?)sid.GetGuid() : null,
                        sourceRevision = prop.TryGetProperty("sourceRevision", out var srev) && srev.ValueKind == JsonValueKind.Number ? (long?)srev.GetInt64() : null,
                        explicitZero = false,
                        items = openingItems,
                        reason = "Abertura de benchmark de capacidade"
                    }
                };
                var sw = Stopwatch.StartNew();
                using var req = new HttpRequestMessage(HttpMethod.Post, "/session/start")
                {
                    Content = JsonContent.Create(startPayload)
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bAdmin);
                req.Headers.Add("Idempotency-Key", $"bench-start-{b.BranchId:N}-{c}-{Guid.NewGuid():N}");
                using var resp = await http.SendAsync(req, ct);
                sw.Stop();
                if (resp.IsSuccessStatusCode)
                {
                    startTimes.Add(sw.Elapsed.TotalMilliseconds);
                    var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
                    var sess = body.TryGetProperty("session", out var sObj) ? sObj : body;
                    var etag = resp.Headers.ETag?.Tag ?? $"\"{sess.GetProperty("version").GetUInt32()}\"";
                    activeSessions.Add((b, bAdmin, bMgr, accId, tabId, sess.GetProperty("id").GetGuid(), etag));
                }
                else
                {
                    startErrs++;
                }
            }
        }
        results.Add(Summarize("POST /session/start", EndpointKind.Command, CommandTargetMs, startTimes.ToArray(), startErrs));

        if (activeSessions.Count > 0)
        {
            var branch0Sessions = activeSessions.Where(s => s.Branch.BranchId == branch.BranchId).ToList();

            // 3. Concurrent POST /transaction (ordinary cashbox sale, 40 samples at 10 concurrent users across the 4 cashboxes of branch 0)
            var txTimes = new ConcurrentBag<double>();
            var txErrs = 0;
            var rem = 40;
            await Task.WhenAll(Enumerable.Range(0, concurrency).Select(wi => Task.Run(async () =>
            {
                while (Interlocked.Decrement(ref rem) >= 0)
                {
                    var s = branch0Sessions[Math.Abs(wi + rem) % branch0Sessions.Count];
                    var sw = Stopwatch.StartNew();
                    try
                    {
                        using var req = new HttpRequestMessage(HttpMethod.Post, "/transaction")
                        {
                            Content = JsonContent.Create(new
                            {
                                date = todayStr,
                                value = 45.50m,
                                description = $"Bench venda {wi}-{rem}",
                                transactionTypeId = pixTypeId,
                                accountId = s.AccountId,
                                recordedByOperatorId = branch.OperatorIds[3]
                            })
                        };
                        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", adminTok);
                        req.Headers.Add("Idempotency-Key", $"bench-tx-{Guid.NewGuid():N}");
                        using var resp = await http.SendAsync(req, ct);
                        _ = await resp.Content.ReadAsByteArrayAsync(ct);
                        sw.Stop();
                        if (resp.IsSuccessStatusCode) txTimes.Add(sw.Elapsed.TotalMilliseconds);
                        else Interlocked.Increment(ref txErrs);
                    }
                    catch { sw.Stop(); Interlocked.Increment(ref txErrs); }
                }
            }, ct)));
            results.Add(Summarize("POST /transaction (ordinary)", EndpointKind.Command, CommandTargetMs, txTimes.ToArray(), txErrs));

            // 4. POST /transaction (fiado sale with generated counterpart, 20 samples)
            var fiadoTimes = new ConcurrentBag<double>();
            var fiadoErrs = 0;
            var fRem = 20;
            await Task.WhenAll(Enumerable.Range(0, Math.Min(concurrency, 4)).Select(wi => Task.Run(async () =>
            {
                while (Interlocked.Decrement(ref fRem) >= 0)
                {
                    var s = branch0Sessions[Math.Abs(wi + fRem) % branch0Sessions.Count];
                    var clientId = branch.SampleClientIds[Math.Abs(fRem) % branch.SampleClientIds.Count];
                    var sw = Stopwatch.StartNew();
                    try
                    {
                        using var req = new HttpRequestMessage(HttpMethod.Post, "/transaction")
                        {
                            Content = JsonContent.Create(new
                            {
                                date = todayStr,
                                value = 60.00m,
                                description = "Bench fiado",
                                transactionTypeId = fiadoOutTypeId,
                                accountId = s.TabId,
                                clientId,
                                recordedByOperatorId = branch.OperatorIds[3]
                            })
                        };
                        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", adminTok);
                        req.Headers.Add("Idempotency-Key", $"bench-fiado-{Guid.NewGuid():N}");
                        using var resp = await http.SendAsync(req, ct);
                        _ = await resp.Content.ReadAsByteArrayAsync(ct);
                        sw.Stop();
                        if (resp.IsSuccessStatusCode) fiadoTimes.Add(sw.Elapsed.TotalMilliseconds);
                        else Interlocked.Increment(ref fiadoErrs);
                    }
                    catch { sw.Stop(); Interlocked.Increment(ref fiadoErrs); }
                }
            }, ct)));
            results.Add(Summarize("POST /transaction (fiado + leg)", EndpointKind.Command, CommandTargetMs, fiadoTimes.ToArray(), fiadoErrs));

            // 5. POST /transaction/fiado-payment (12 samples)
            var payTimes = new List<double>();
            var payErrs = 0;
            for (var i = 0; i < 12; i++)
            {
                var s = branch0Sessions[i % branch0Sessions.Count];
                var sw = Stopwatch.StartNew();
                using var req = new HttpRequestMessage(HttpMethod.Post, "/transaction/fiado-payment")
                {
                    Content = JsonContent.Create(new
                    {
                        date = todayStr,
                        value = 30.00m,
                        description = "Bench pagamento fiado",
                        transactionTypeId = fiadoCashPayTypeId,
                        accountId = s.TabId,
                        clientId = branch.SampleClientIds[i % branch.SampleClientIds.Count],
                        recordedByOperatorId = branch.OperatorIds[3]
                    })
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", adminTok);
                req.Headers.Add("Idempotency-Key", $"bench-fpay-{Guid.NewGuid():N}");
                using var resp = await http.SendAsync(req, ct);
                _ = await resp.Content.ReadAsByteArrayAsync(ct);
                sw.Stop();
                if (resp.IsSuccessStatusCode) payTimes.Add(sw.Elapsed.TotalMilliseconds);
                else payErrs++;
            }
            results.Add(Summarize("POST /transaction/fiado-payment", EndpointKind.Command, CommandTargetMs, payTimes.ToArray(), payErrs));

            // 6. POST /transaction/installment (3-cheque plan, 12 samples)
            var instTimes = new List<double>();
            var instErrs = 0;
            for (var i = 0; i < 12; i++)
            {
                var s = branch0Sessions[i % branch0Sessions.Count];
                var sw = Stopwatch.StartNew();
                using var req = new HttpRequestMessage(HttpMethod.Post, "/transaction/installment")
                {
                    Content = JsonContent.Create(new
                    {
                        date = todayStr,
                        value = 300.00m,
                        description = "Bench plano cheques",
                        transactionTypeId = chequeTypeId,
                        accountId = s.AccountId,
                        clientId = branch.SampleClientIds[i % branch.SampleClientIds.Count],
                        autoGenerateInstallments = true,
                        dueDate = summary.AnchorDate.AddDays(30).ToString("yyyy-MM-dd"),
                        installmentCount = 3,
                        recordedByOperatorId = branch.OperatorIds[3]
                    })
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", adminTok);
                req.Headers.Add("Idempotency-Key", $"bench-inst-{Guid.NewGuid():N}");
                using var resp = await http.SendAsync(req, ct);
                _ = await resp.Content.ReadAsByteArrayAsync(ct);
                sw.Stop();
                if (resp.IsSuccessStatusCode) instTimes.Add(sw.Elapsed.TotalMilliseconds);
                else instErrs++;
            }
            results.Add(Summarize("POST /transaction/installment", EndpointKind.Command, CommandTargetMs, instTimes.ToArray(), instErrs));

            // 7. POST /transaction/safe-deposit (12 samples)
            var safeTimes = new List<double>();
            var safeErrs = 0;
            for (var i = 0; i < 12; i++)
            {
                var s = branch0Sessions[i % branch0Sessions.Count];
                var sw = Stopwatch.StartNew();
                using var req = new HttpRequestMessage(HttpMethod.Post, "/transaction/safe-deposit")
                {
                    Content = JsonContent.Create(new
                    {
                        date = todayStr,
                        value = 100.00m,
                        description = "Bench sangria cofre",
                        accountId = s.AccountId,
                        safeAccountId = branch.SafeAccountId,
                        recordedByOperatorId = branch.OperatorIds[3]
                    })
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", adminTok);
                req.Headers.Add("Idempotency-Key", $"bench-safe-{Guid.NewGuid():N}");
                using var resp = await http.SendAsync(req, ct);
                _ = await resp.Content.ReadAsByteArrayAsync(ct);
                sw.Stop();
                if (resp.IsSuccessStatusCode) safeTimes.Add(sw.Elapsed.TotalMilliseconds);
                else safeErrs++;
            }
            results.Add(Summarize("POST /transaction/safe-deposit", EndpointKind.Command, CommandTargetMs, safeTimes.ToArray(), safeErrs));

            // 8. Close lifecycle across all 12 sessions: PUT /session/{id}/items -> POST conferir -> POST submit -> POST approve
            var itemsTimes = new List<double>(); var itemsErrs = 0;
            var confTimes = new List<double>(); var confErrs = 0;
            var subTimes = new List<double>(); var subErrs = 0;
            var appTimes = new List<double>(); var appErrs = 0;
            var branchProductsCache = new Dictionary<Guid, List<Guid>> { [branch.BranchId] = countedProductIds };

            foreach (var s in activeSessions)
            {
                if (!branchProductsCache.TryGetValue(s.Branch.BranchId, out var bProductIds))
                {
                    var bProds = await GetJsonAsync(http, "/product", s.AdminTok, ct);
                    bProductIds = new List<Guid>();
                    foreach (var p in bProds.GetProperty("items").EnumerateArray())
                        if (p.GetProperty("name").GetString() != "Diferença Caixa")
                            bProductIds.Add(p.GetProperty("id").GetGuid());
                    branchProductsCache[s.Branch.BranchId] = bProductIds;
                }

                var fresh = await GetJsonWithETagAsync(http, $"/session/{s.SessionId}", s.AdminTok, ct);
                var etag = fresh.ETag;

                // PUT items
                var sw = Stopwatch.StartNew();
                using (var req = new HttpRequestMessage(HttpMethod.Put, $"/session/{s.SessionId}/items")
                {
                    Content = JsonContent.Create(new
                    {
                        items = bProductIds.Select(pid => new { productId = pid, value = 500.00m }).ToList()
                    })
                })
                {
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", s.AdminTok);
                    req.Headers.TryAddWithoutValidation("If-Match", etag);
                    using var resp = await http.SendAsync(req, ct);
                    sw.Stop();
                    if (resp.IsSuccessStatusCode)
                    {
                        itemsTimes.Add(sw.Elapsed.TotalMilliseconds);
                        var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
                        etag = resp.Headers.ETag?.Tag
                            ?? (body.TryGetProperty("dailyClose", out var dc) && dc.TryGetProperty("version", out var dcv)
                                ? $"\"{dcv.GetUInt32()}\""
                                : body.TryGetProperty("version", out var v) ? $"\"{v.GetUInt32()}\"" : etag);
                    }
                    else { itemsErrs++; continue; }
                }

                // Re-read session to get confirmation token and revisions (nested under count)
                var afterItems = await GetJsonWithETagAsync(http, $"/session/{s.SessionId}", s.AdminTok, ct);
                etag = afterItems.ETag;
                var countObj = afterItems.Body.GetProperty("count");
                var confTok = countObj.GetProperty("confirmationToken").GetGuid();
                var cRev = countObj.GetProperty("countRevision").GetInt64();
                var lRev = countObj.GetProperty("ledgerRevision").GetInt64();
                var oRev = countObj.GetProperty("openingRevision").GetInt64();

                // POST conferir
                Guid attemptId = Guid.Empty;
                sw = Stopwatch.StartNew();
                using (var req = new HttpRequestMessage(HttpMethod.Post, $"/session/{s.SessionId}/conferir")
                {
                    Content = JsonContent.Create(new
                    {
                        confirmationToken = confTok,
                        countRevision = cRev,
                        ledgerRevision = lRev,
                        openingRevision = oRev,
                        confirmCountStillObserved = false
                    })
                })
                {
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", s.AdminTok);
                    req.Headers.TryAddWithoutValidation("If-Match", etag);
                    req.Headers.Add("Idempotency-Key", $"bench-conf-{Guid.NewGuid():N}");
                    using var resp = await http.SendAsync(req, ct);
                    sw.Stop();
                    if (resp.IsSuccessStatusCode)
                    {
                        confTimes.Add(sw.Elapsed.TotalMilliseconds);
                        var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
                        attemptId = body.GetProperty("attempt").GetProperty("id").GetGuid();
                        etag = resp.Headers.ETag?.Tag ?? $"\"{body.GetProperty("session").GetProperty("version").GetUInt32()}\"";
                    }
                    else { confErrs++; continue; }
                }

                // POST submit
                sw = Stopwatch.StartNew();
                using (var req = new HttpRequestMessage(HttpMethod.Post, $"/session/{s.SessionId}/submit")
                {
                    Content = JsonContent.Create(new
                    {
                        attemptId,
                        countRevision = cRev,
                        ledgerRevision = lRev,
                        openingRevision = oRev
                    })
                })
                {
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", s.AdminTok);
                    req.Headers.TryAddWithoutValidation("If-Match", etag);
                    using var resp = await http.SendAsync(req, ct);
                    sw.Stop();
                    if (resp.IsSuccessStatusCode)
                    {
                        subTimes.Add(sw.Elapsed.TotalMilliseconds);
                        var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
                        etag = resp.Headers.ETag?.Tag
                            ?? (body.TryGetProperty("dailyClose", out var dc) && dc.TryGetProperty("version", out var dcv)
                                ? $"\"{dcv.GetUInt32()}\""
                                : body.TryGetProperty("version", out var v) ? $"\"{v.GetUInt32()}\"" : etag);
                    }
                    else { subErrs++; continue; }
                }

                // POST finish custody (required after submit before approval when custody is open)
                using (var req = new HttpRequestMessage(HttpMethod.Post, $"/session/{s.SessionId}/finish")
                {
                    Content = JsonContent.Create(new { reason = "Fim de turno benchmark" })
                })
                {
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", s.AdminTok);
                    req.Headers.TryAddWithoutValidation("If-Match", etag);
                    req.Headers.Add("Idempotency-Key", $"bench-fin-{Guid.NewGuid():N}");
                    using var resp = await http.SendAsync(req, ct);
                    if (resp.IsSuccessStatusCode)
                    {
                        var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
                        etag = resp.Headers.ETag?.Tag
                            ?? (body.TryGetProperty("version", out var v) ? $"\"{v.GetUInt32()}\"" : etag);
                    }
                }

                // POST approve (as independent Manager!)
                sw = Stopwatch.StartNew();
                using (var req = new HttpRequestMessage(HttpMethod.Post, $"/session/{s.SessionId}/approve")
                {
                    Content = JsonContent.Create(new { mode = "Independent" })
                })
                {
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", s.ManagerTok);
                    req.Headers.TryAddWithoutValidation("If-Match", etag);
                    req.Headers.Add("Idempotency-Key", $"bench-app-{Guid.NewGuid():N}");
                    using var resp = await http.SendAsync(req, ct);
                    sw.Stop();
                    if (resp.IsSuccessStatusCode) appTimes.Add(sw.Elapsed.TotalMilliseconds);
                    else appErrs++;
                }
            }

            results.Add(Summarize("PUT /session/{id}/items", EndpointKind.Command, CommandTargetMs, itemsTimes.ToArray(), itemsErrs));
            results.Add(Summarize("POST /session/{id}/conferir", EndpointKind.Command, CommandTargetMs, confTimes.ToArray(), confErrs));
            results.Add(Summarize("POST /session/{id}/submit", EndpointKind.Command, CommandTargetMs, subTimes.ToArray(), subErrs));
            results.Add(Summarize("POST /session/{id}/approve", EndpointKind.Command, CommandTargetMs, appTimes.ToArray(), appErrs));
        }

        // 9. PUT /timeentry (12 distinct active operators on todayStr -> 12 clean inserts) + POST /client (12 samples)
        var activeOps = branch.Credentials
            .Where(c => c.OperatorId.HasValue)
            .Select(c => c.OperatorId!.Value)
            .Distinct()
            .ToList();
        if (activeOps.Count == 0) activeOps = branch.OperatorIds.Take(1).ToList();
        var teSamples = Math.Min(12, activeOps.Count);
        var teTimes = new List<double>(); var teErrs = 0;
        for (var i = 0; i < teSamples; i++)
        {
            var sw = Stopwatch.StartNew();
            using var req = new HttpRequestMessage(HttpMethod.Put, "/timeentry")
            {
                Content = JsonContent.Create(new
                {
                    operatorId = activeOps[i],
                    date = todayStr,
                    status = (int)TimeEntryStatus.Present,
                    segments = new[]
                    {
                        new { clockIn = $"{todayStr}T08:00:00", clockOut = $"{todayStr}T12:00:00" },
                        new { clockIn = $"{todayStr}T13:00:00", clockOut = $"{todayStr}T16:30:00" }
                    }
                })
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", adminTok);
            using var resp = await http.SendAsync(req, ct);
            _ = await resp.Content.ReadAsByteArrayAsync(ct);
            sw.Stop();
            if (resp.IsSuccessStatusCode) teTimes.Add(sw.Elapsed.TotalMilliseconds);
            else teErrs++;
        }
        results.Add(Summarize("PUT /timeentry", EndpointKind.Command, CommandTargetMs, teTimes.ToArray(), teErrs));

        var clTimes = new List<double>(); var clErrs = 0;
        for (var i = 0; i < 12; i++)
        {
            var sw = Stopwatch.StartNew();
            using var req = new HttpRequestMessage(HttpMethod.Post, "/client")
            {
                Content = JsonContent.Create(new
                {
                    name = $"Cliente Bench {Guid.NewGuid():N}",
                    phone = $"1197777{i:D4}"
                })
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", memberTok);
            using var resp = await http.SendAsync(req, ct);
            _ = await resp.Content.ReadAsByteArrayAsync(ct);
            sw.Stop();
            if (resp.IsSuccessStatusCode) clTimes.Add(sw.Elapsed.TotalMilliseconds);
            else clErrs++;
        }
        results.Add(Summarize("POST /client", EndpointKind.Command, CommandTargetMs, clTimes.ToArray(), clErrs));

        foreach (var r in results)
            Console.WriteLine($"[cmd]   {r.Name,-44} p50={r.P50Ms,7:F1}ms p95={r.P95Ms,7:F1}ms (target {r.TargetP95Ms,6:F0}ms) err={r.Errors} {(r.MeetsTarget ? "PASS" : "MISS")}");

        return results;
    }

    /// <summary>
    /// Captures full canonical responses across roles (Admin, Manager, Member) and page/date edges
    /// for C04 before-vs-after exact equivalence verification.
    /// </summary>
    public static async Task CaptureSnapshotsAsync(
        string connectionString,
        SyntheticSeedSummary summary,
        string outDir,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(outDir);
        var branch = summary.Branches[0];

        var prevConn = Environment.GetEnvironmentVariable("ConnectionStrings__DefaultConnection");
        var prevKey = Environment.GetEnvironmentVariable("Token__SigningKey");
        var prevExp = Environment.GetEnvironmentVariable("Token__ExpirationTimeInMinutes");
        try
        {
            Environment.SetEnvironmentVariable("ConnectionStrings__DefaultConnection", connectionString);
            Environment.SetEnvironmentVariable("Token__SigningKey", "LotoCapacitySnapshotKey-0123456789ABCDEF");
            Environment.SetEnvironmentVariable("Token__ExpirationTimeInMinutes", "60");

            await using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
            {
                builder.UseEnvironment("Development");
                builder.ConfigureServices(services =>
                {
                    services.RemoveAll<IBranchClock>();
                    services.AddSingleton<IBranchClock>(new StaticBranchClock(summary.AnchorDate.ToDateTime(new TimeOnly(10, 0))));
                });
            });

            using var client = factory.CreateClient();
            var tokens = await AcquireRoleTokensAsync(client, branch, ct);
            var (sampleProdId, sampleCatId, sampleTypeId) = await ResolveCatalogSampleIdsAsync(client, tokens["Admin"], ct);
            var cases = BuildSnapshotCases(branch, sampleProdId, sampleCatId, sampleTypeId);

            var index = new List<string>();
            for (var i = 0; i < cases.Count; i++)
            {
                var (id, role, path) = cases[i];
                using var req = new HttpRequestMessage(HttpMethod.Get, path);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tokens[role]);
                using var resp = await client.SendAsync(req, ct);
                var body = await resp.Content.ReadAsStringAsync(ct);

                var record = new JsonObject
                {
                    ["id"] = id,
                    ["role"] = role,
                    ["path"] = path,
                    ["status"] = (int)resp.StatusCode,
                    ["contentType"] = resp.Content.Headers.ContentType?.MediaType ?? "",
                    ["body"] = TryParseCanonicalJson(body) ?? JsonValue.Create(body)
                };

                var fileName = $"{i:D3}_{SanitizeName(id)}.json";
                await File.WriteAllTextAsync(Path.Combine(outDir, fileName), record.ToJsonString(new JsonSerializerOptions { WriteIndented = true }), ct);
                index.Add(fileName);
            }

            await File.WriteAllLinesAsync(Path.Combine(outDir, "_index.txt"), index, ct);
            Console.WriteLine($"[snapshot] Captured {index.Count} role/edge snapshots into {outDir}");
        }
        finally
        {
            Environment.SetEnvironmentVariable("ConnectionStrings__DefaultConnection", prevConn);
            Environment.SetEnvironmentVariable("Token__SigningKey", prevKey);
            Environment.SetEnvironmentVariable("Token__ExpirationTimeInMinutes", prevExp);
        }
    }

    public static void DiffSnapshots(string beforeDir, string afterDir)
    {
        var beforeFiles = File.ReadAllLines(Path.Combine(beforeDir, "_index.txt"));
        var afterFiles = File.ReadAllLines(Path.Combine(afterDir, "_index.txt"));
        if (!beforeFiles.SequenceEqual(afterFiles))
            throw new InvalidOperationException("Snapshot case sets differ between before and after.");

        var mismatches = new List<string>();
        var rawIdentical = 0;
        var xminNormalizedIdentical = 0;

        foreach (var file in beforeFiles)
        {
            var a = File.ReadAllText(Path.Combine(beforeDir, file));
            var b = File.ReadAllText(Path.Combine(afterDir, file));
            if (string.Equals(a, b, StringComparison.Ordinal))
            {
                rawIdentical++;
                continue;
            }

            if (string.Equals(NormalizePgXmin(a), NormalizePgXmin(b), StringComparison.Ordinal))
            {
                xminNormalizedIdentical++;
                continue;
            }

            mismatches.Add(file);
        }

        if (mismatches.Count > 0)
        {
            throw new InvalidOperationException(
                $"C04 FAILED: {mismatches.Count}/{beforeFiles.Length} snapshot(s) differed: {string.Join(", ", mismatches)}");
        }

        Console.WriteLine(
            $"[diff-snapshots] C04 PASS: {beforeFiles.Length}/{beforeFiles.Length} snapshots identical " +
            $"({rawIdentical} raw byte-for-byte, {xminNormalizedIdentical} identical modulo PostgreSQL xmin version after restore).");
    }

    private static string NormalizePgXmin(string content)
    {
        // PostgreSQL assigns new xmin row versions after pg_restore; normalize only JSON "version": <uint>
        // and print-HTML "versão <uint>" (including JSON-escaped \u00E3) while keeping every business field strict.
        var s = System.Text.RegularExpressions.Regex.Replace(
            content, "\"version\"\\s*:\\s*\\d+", "\"version\":0");
        return System.Text.RegularExpressions.Regex.Replace(
            s, "(?:versão|vers\\\\u00[eE]3o) \\d+", "versão 0");
    }

    private static List<(string Id, string Role, string Path)> BuildSnapshotCases(
        SyntheticBranchSummary b,
        Guid? sampleProductId = null,
        Guid? sampleCategoryId = null,
        Guid? sampleTransactionTypeId = null)
    {
        var list = new List<(string, string, string)>();
        var lockedY = b.LockedThrough.Year;
        var lockedM = b.LockedThrough.Month;
        var openY = b.LastBusinessDay.Year;
        var openM = b.LastBusinessDay.Month;
        var firstDay = b.FirstBusinessDay.ToString("yyyy-MM-dd");
        var lastDay = b.LastBusinessDay.ToString("yyyy-MM-dd");
        var d30From = b.LockedThrough.AddDays(-29).ToString("yyyy-MM-dd");
        var d30To = b.LockedThrough.ToString("yyyy-MM-dd");
        var d365From = b.LockedThrough.AddDays(-364).ToString("yyyy-MM-dd");
        var term0 = b.TerminalAccountIds[0];
        var client0 = b.SampleClientIds[0];
        var opMember = b.OperatorIds[Math.Min(3, b.OperatorIds.Count - 1)];

        // Every read endpoint as Admin
        foreach (var ep in BuildReadEndpoints(b, sampleProductId, sampleCategoryId, sampleTransactionTypeId))
        {
            var role = ep.Role == "Member" ? "Member" : ep.Role;
            list.Add(($"{ep.Name} [{role}]", role, ep.Path));
        }

        // Cross-role coverage (Manager and Member on key endpoints including permission edges!)
        var crossRolePaths = new (string Label, string Path)[]
        {
            ("tx-list-p1", $"/transaction?DateFrom={d30From}&DateTo={d30To}&Page=1&PageSize=20"),
            ("tx-list-p2", $"/transaction?DateFrom={d30From}&DateTo={d30To}&Page=2&PageSize=20"),
            ("tx-list-empty-page", $"/transaction?DateFrom={d30From}&DateTo={d30To}&Page=9999&PageSize=20"),
            ("tx-list-first-day", $"/transaction?DateFrom={firstDay}&DateTo={firstDay}&Page=1&PageSize=20"),
            ("tx-list-last-day", $"/transaction?DateFrom={lastDay}&DateTo={lastDay}&Page=1&PageSize=20"),
            ("session-list-p1", "/session?Page=1&PageSize=25"),
            ("session-list-p999", "/session?Page=999&PageSize=25"),
            ("client-list", "/client"),
            ("daily-ledger-p1", $"/report/daily-ledger?AccountId={term0}&DateFrom={d30From}&DateTo={d30To}&Page=1&PageSize=25"),
            ("daily-ledger-empty-page", $"/report/daily-ledger?AccountId={term0}&DateFrom={d30From}&DateTo={d30To}&Page=9999&PageSize=25"),
            ("daily-ledger-1day", $"/report/daily-ledger?AccountId={term0}&DateFrom={firstDay}&DateTo={firstDay}&Page=1&PageSize=25"),
            ("fiado-balance-asof-first", $"/report/fiado/balance?AsOfDate={firstDay}"),
            ("fiado-balance-asof-last", $"/report/fiado/balance?AsOfDate={lastDay}"),
            ("fiado-aging-p1", $"/report/fiado/aging?AsOfDate={lastDay}&Page=1&PageSize=25"),
            ("fiado-aging-empty", $"/report/fiado/aging?AsOfDate={lastDay}&Page=9999&PageSize=25"),
            ("fiado-stmt-p1", $"/client/{client0}/fiado-statement?DateFrom={firstDay}&DateTo={lastDay}&Page=1&PageSize=25"),
            ("cheques-p1", $"/report/cheques/open-aging?AsOfDate={lastDay}&Page=1&PageSize=10"),
            ("cheques-empty", $"/report/cheques/open-aging?AsOfDate={lastDay}&Page=9999&PageSize=10"),
            ("upcoming-p1", $"/report/upcoming-settlements?DueDateFrom={b.LastBusinessDay.AddDays(-14):yyyy-MM-dd}&DueDateTo={b.LastBusinessDay.AddDays(90):yyyy-MM-dd}&Page=1&PageSize=25"),
            ("upcoming-empty", $"/report/upcoming-settlements?DueDateFrom={b.LastBusinessDay.AddDays(-14):yyyy-MM-dd}&DueDateTo={b.LastBusinessDay.AddDays(90):yyyy-MM-dd}&Page=9999&PageSize=25"),
            ("cash-variance-p1", $"/report/cash-variance?DateFrom={d365From}&DateTo={d30To}&Page=1&PageSize=25"),
            ("cash-variance-empty", $"/report/cash-variance?DateFrom={d365From}&DateTo={d30To}&Page=9999&PageSize=25"),
            ("monthly-recon-locked", $"/report/monthly-reconciliation/{lockedY}/{lockedM}"),
            ("monthly-recon-open", $"/report/monthly-reconciliation/{openY}/{openM}"),
            ("monthly-fin-locked", $"/report/monthly-financial/{lockedY}/{lockedM}"),
            ("monthly-fin-open", $"/report/monthly-financial/{openY}/{openM}"),
            ("overview-locked", $"/report/management-overview?Year={lockedY}&Month={lockedM}"),
            ("overview-open", $"/report/management-overview?Year={openY}&Month={openM}"),
            ("manager-queue-open", $"/report/manager-queue?Date={lastDay}"),
            ("financial-result-p1", $"/report/financial-result?Year={lockedY}&Month={lockedM}&Page=1&PageSize=25"),
            ("financial-result-empty", $"/report/financial-result?Year={lockedY}&Month={lockedM}&Page=9999&PageSize=25"),
            ("personal-diff-p1", $"/report/personal-differences?Year={lockedY}&Month={lockedM}&Page=1&PageSize=25"),
            ("personal-diff-op", $"/report/personal-differences?Year={lockedY}&Month={lockedM}&OperatorId={opMember}&Page=1&PageSize=25"),
            ("timeentry-bal-30d", $"/report/timeentry-balance?DateFrom={d30From}&DateTo={d30To}"),
            ("emp-stmt-locked", $"/report/employee-statement?OperatorId={opMember}&Year={lockedY}&Month={lockedM}"),
            ("hour-bank-locked", $"/report/hour-bank?OperatorId={opMember}&Year={lockedY}&Month={lockedM}")
        };

        foreach (var (label, path) in crossRolePaths)
        {
            list.Add(($"edge:{label} [Manager]", "Manager", path));
            list.Add(($"edge:{label} [Member]", "Member", path));
        }

        return list;
    }

    private static JsonNode? TryParseCanonicalJson(string text)
    {
        try
        {
            var node = JsonNode.Parse(text);
            return node;
        }
        catch
        {
            return null;
        }
    }

    private static string SanitizeName(string name) =>
        string.Concat(name.Select(ch => char.IsLetterOrDigit(ch) ? ch : '_'));

    private static LatencyBenchmarkResult Summarize(string name, EndpointKind kind, double target, double[] samples, int errors)
    {
        if (samples.Length == 0)
            return new LatencyBenchmarkResult(name, kind, target, 0, errors, 0, 0, 0, 0, false);

        Array.Sort(samples);
        var p50 = Percentile(samples, 0.50);
        var p95 = Percentile(samples, 0.95);
        return new LatencyBenchmarkResult(
            name, kind, target, samples.Length, errors,
            Math.Round(p50, 2), Math.Round(p95, 2),
            Math.Round(samples[0], 2), Math.Round(samples[^1], 2),
            errors == 0 && p95 <= target);
    }

    private static double Percentile(double[] sorted, double p)
    {
        if (sorted.Length == 1) return sorted[0];
        var idx = (int)Math.Ceiling(p * sorted.Length) - 1;
        return sorted[Math.Clamp(idx, 0, sorted.Length - 1)];
    }

    private static async Task<Dictionary<string, string>> AcquireRoleTokensAsync(
        HttpClient http, SyntheticBranchSummary branch, CancellationToken ct)
    {
        var admin = branch.Credentials.First(c => c.Role == "Admin");
        var manager = branch.Credentials.First(c => c.Role == "Manager");
        var member = branch.Credentials.First(c => c.Role == "Member");

        var adminGlobal = await LoginGlobalAsync(http, admin.Email, admin.Password, ct);
        var adminBranch = await SelectBranchAsync(http, adminGlobal, branch.BranchId, ct);
        var managerBranch = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, manager.Email, manager.Password, branch.BranchId, ct);
        var memberBranch = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, member.Email, member.Password, branch.BranchId, ct);

        return new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["AdminGlobal"] = adminGlobal,
            ["Admin"] = adminBranch,
            ["Manager"] = managerBranch,
            ["Member"] = memberBranch
        };
    }

    private static async Task<string> LoginGlobalAsync(HttpClient http, string email, string password, CancellationToken ct)
    {
        using var resp = await http.PostAsJsonAsync("/user/login", new { email, password }, ct);
        resp.EnsureSuccessStatusCode();
        var json = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
        return json.GetProperty("responseToken").GetProperty("token").GetString()!;
    }

    private static async Task<string> SelectBranchAsync(HttpClient http, string globalToken, Guid branchId, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, "/branch/session")
        {
            Content = JsonContent.Create(new { branchId })
        };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", globalToken);
        using var resp = await http.SendAsync(req, ct);
        resp.EnsureSuccessStatusCode();
        var json = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
        return json.GetProperty("token").GetString()!;
    }

    private static async Task<JsonElement> GetJsonAsync(HttpClient http, string path, string token, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var resp = await http.SendAsync(req, ct);
        resp.EnsureSuccessStatusCode();
        return await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
    }

    private static async Task<(JsonElement Body, string ETag)> GetJsonWithETagAsync(HttpClient http, string path, string token, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var resp = await http.SendAsync(req, ct);
        resp.EnsureSuccessStatusCode();
        var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
        var etag = resp.Headers.ETag?.Tag ?? $"\"{body.GetProperty("version").GetUInt32()}\"";
        return (body, etag);
    }

    private static async Task<SqlPlanSummary?> ExplainQueryAsync(
        NpgsqlConnection conn, CapturedSqlCommand cmdData, CancellationToken ct)
    {
        try
        {
            await using var cmd = new NpgsqlCommand($"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {cmdData.Sql}", conn)
            {
                CommandTimeout = 60
            };
            foreach (var (name, value) in cmdData.Parameters)
            {
                cmd.Parameters.AddWithValue(name, value ?? DBNull.Value);
            }
            var raw = await cmd.ExecuteScalarAsync(ct) as string;
            if (string.IsNullOrWhiteSpace(raw)) return null;

            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement[0];
            var execMs = root.TryGetProperty("Execution Time", out var et) ? et.GetDouble() : 0;
            var planMs = root.TryGetProperty("Planning Time", out var pt) ? pt.GetDouble() : 0;
            var planNode = root.GetProperty("Plan");
            var hit = planNode.TryGetProperty("Shared Hit Blocks", out var sh) ? sh.GetInt64() : 0;
            var read = planNode.TryGetProperty("Shared Read Blocks", out var sr) ? sr.GetInt64() : 0;
            long rowsRead = 0;
            var seqScans = new List<string>();
            WalkPlan(planNode, ref rowsRead, seqScans);
            return new SqlPlanSummary(
                cmdData.Sql.Length > 300 ? cmdData.Sql[..300] + "..." : cmdData.Sql,
                Math.Round(execMs, 2), Math.Round(planMs, 2), rowsRead, hit, read, seqScans);
        }
        catch
        {
            return null;
        }
    }

    private static void WalkPlan(JsonElement node, ref long rowsRead, List<string> seqScans)
    {
        var nodeType = node.TryGetProperty("Node Type", out var nt) ? nt.GetString() ?? "" : "";
        var actualRows = node.TryGetProperty("Actual Rows", out var ar) ? ar.GetInt64() : 0;
        var loops = node.TryGetProperty("Actual Loops", out var al) ? al.GetInt64() : 1;
        var removed = node.TryGetProperty("Rows Removed by Filter", out var rf) ? rf.GetInt64() : 0;
        var scanned = (actualRows + removed) * Math.Max(1, loops);

        if (nodeType.Contains("Scan", StringComparison.OrdinalIgnoreCase))
        {
            rowsRead += scanned;
            if (nodeType == "Seq Scan" && scanned > 500 && node.TryGetProperty("Relation Name", out var rel))
            {
                seqScans.Add($"{rel.GetString()}({scanned})");
            }
        }

        if (node.TryGetProperty("Plans", out var children) && children.ValueKind == JsonValueKind.Array)
        {
            foreach (var child in children.EnumerateArray())
                WalkPlan(child, ref rowsRead, seqScans);
        }
    }

    private sealed record CapturedSqlCommand(string Sql, List<(string Name, object? Value)> Parameters);

    private sealed class SqlCaptureInterceptor : DbCommandInterceptor
    {
        private readonly ConcurrentQueue<CapturedSqlCommand> _commands = new();

        public void Reset() => _commands.Clear();
        public List<CapturedSqlCommand> Drain()
        {
            var list = new List<CapturedSqlCommand>();
            while (_commands.TryDequeue(out var item)) list.Add(item);
            return list;
        }

        private void Record(DbCommand command)
        {
            var parms = new List<(string, object?)>();
            foreach (DbParameter p in command.Parameters)
            {
                var name = p.ParameterName.StartsWith('@') ? p.ParameterName : "@" + p.ParameterName;
                parms.Add((name, p.Value == DBNull.Value ? null : p.Value));
            }
            _commands.Enqueue(new CapturedSqlCommand(command.CommandText, parms));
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

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken ct = default)
        {
            Record(command);
            return base.NonQueryExecutingAsync(command, eventData, result, ct);
        }
    }

    private sealed class StaticBranchClock(DateTime branchLocalNow) : IBranchClock
    {
        private readonly BranchClock _prod = new();
        private readonly DateTime _utc = DateTime.SpecifyKind(branchLocalNow.AddHours(3), DateTimeKind.Utc);
        public DateTime UtcNow() => _utc;
        public DateTime LocalBusinessDateTime(DateTime utcInstant) => _prod.LocalBusinessDateTime(utcInstant);
        public DateTime LocalBusinessDate(DateTime utcInstant) => _prod.LocalBusinessDate(utcInstant);
        public bool IsSameLocalDay(DateTime localBusinessDate, DateTime utcInstant) => _prod.IsSameLocalDay(localBusinessDate, utcInstant);
    }
}
