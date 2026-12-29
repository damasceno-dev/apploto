using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Npgsql;
using server.Domain.Entities.Enums;

namespace server.CapacityTool;

/// <summary>
/// Part 5 (C06 & C07): Realistic multi-shop peak load, sustained steady load, and fault-injection
/// verification (DB restart, API restart, mail stop) with full idempotency replay and total reconciliation.
/// </summary>
public static class LoadAndFaultRunner
{
    public sealed record PeakRunResult(
        double ElapsedSeconds,
        int ShopsRun,
        int SessionsCompleted,
        int TransactionsCreated,
        decimal TotalTransactionValueCreated,
        int ReportsRun,
        int UnexpectedErrors,
        bool TotalsVerified);

    public sealed record SteadyRunResult(
        double ElapsedSeconds,
        int ShopsCovered,
        int TotalRequests,
        int ReadRequests,
        int WriteRequests,
        int WebRequests,
        int TransactionsCreated,
        decimal TotalTransactionValueCreated,
        int UnexpectedErrors,
        bool TotalsVerified,
        double ReadP50Ms,
        double ReadP95Ms,
        double WriteP50Ms,
        double WriteP95Ms,
        double WebP50Ms,
        double WebP95Ms);

    public sealed record FaultRunResult(
        int CommandsAttempted,
        int CashboxesUsed,
        int CommandsConfirmed,
        int ReplaysMatchedFullBody,
        int DuplicateRowsFound,
        int LostOrHalfWrittenRowsFound,
        bool MailStopGraceful,
        bool TotalsMatch);

    public static async Task<PeakRunResult> RunPeakAsync(
        string baseUrl,
        string dbConnectionString,
        SyntheticSeedSummary summary,
        string outDir,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(outDir);
        using var http = CreateHttp(baseUrl);
        var sw = Stopwatch.StartNew();

        var sessionsCompleted = 0;
        var txCreated = 0;
        var reportsRun = 0;
        var unexpectedErrors = 0;
        var createdAmounts = new ConcurrentBag<decimal>();
        var createdIds = new ConcurrentBag<Guid>();
        var errorDetails = new ConcurrentBag<string>();

        // Snapshot DB baseline totals before peak
        var (baseCount, baseSum) = await ReadActiveTxTotalsAsync(dbConnectionString, ct);

        // Manager reporting worker running concurrently across all 3 shops
        using var reportCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var managerTask = Task.Run(async () =>
        {
            var b0 = summary.Branches[0];
            var mgr = b0.Credentials.First(c => c.Role == "Manager");
            var mgrTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, mgr.Email, mgr.Password, b0.BranchId, ct);
            var reportPaths = BenchmarkRunner.BuildReadEndpoints(b0)
                .Where(e => e.Kind == EndpointKind.Report)
                .Select(e => e.Path)
                .ToList();
            var idx = 0;
            while (!reportCts.IsCancellationRequested)
            {
                var path = reportPaths[idx++ % reportPaths.Count];
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Get, path);
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", mgrTok);
                    using var resp = await http.SendAsync(req, reportCts.Token);
                    _ = await resp.Content.ReadAsByteArrayAsync(reportCts.Token);
                    if (resp.IsSuccessStatusCode) Interlocked.Increment(ref reportsRun);
                    else
                    {
                        Interlocked.Increment(ref unexpectedErrors);
                        errorDetails.Add($"REPORT {path}: HTTP {(int)resp.StatusCode}");
                    }
                }
                catch (OperationCanceledException) { break; }
                catch (Exception ex)
                {
                    Interlocked.Increment(ref unexpectedErrors);
                    errorDetails.Add($"REPORT {path}: {ex.Message}");
                }
            }
        }, ct);

        // Three shops simultaneously opening cashboxes, selling, counting, conferring, submitting & approving!
        var todayStr = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(-3)).ToString("yyyy-MM-dd");
        var shopTasks = summary.Branches.Select((branch, bIdx) => Task.Run(async () =>
        {
            var admin = branch.Credentials.First(c => c.Role == "Admin");
            var mgr = branch.Credentials.First(c => c.Role == "Manager");
            var adminTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, admin.Email, admin.Password, branch.BranchId, ct);
            var mgrTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, mgr.Email, mgr.Password, branch.BranchId, ct);

            var txTypes = await GetJsonAsync(http, "/transaction-type", adminTok, ct);
            var products = await GetJsonAsync(http, "/product", adminTok, ct);
            Guid pixTypeId = Guid.Empty;
            foreach (var item in txTypes.GetProperty("items").EnumerateArray())
            {
                if (item.GetProperty("name").GetString() == "PIX" && item.GetProperty("categoryName").GetString() == "Saídas")
                { pixTypeId = item.GetProperty("id").GetGuid(); break; }
            }
            var countedProductIds = new List<Guid>();
            foreach (var p in products.GetProperty("items").EnumerateArray())
                if (p.GetProperty("name").GetString() != "Diferença Caixa")
                    countedProductIds.Add(p.GetProperty("id").GetGuid());

            // Drive all 4 cashboxes of this shop in parallel!
            var boxTasks = Enumerable.Range(0, branch.TerminalAccountIds.Count).Select(c => Task.Run(async () =>
            {
                var accId = branch.TerminalAccountIds[c];
                try
                {
                    var prop = await GetJsonAsync(http, $"/session/opening-proposal?AccountId={accId}", adminTok, ct);
                    var openItems = new List<object>();
                    foreach (var pi in prop.GetProperty("items").EnumerateArray())
                    {
                        openItems.Add(new
                        {
                            productId = pi.GetProperty("productId").GetGuid(),
                            value = pi.TryGetProperty("value", out var pv) && pv.ValueKind == JsonValueKind.Number ? pv.GetDecimal() : 0m
                        });
                    }
                    var startResp = await PostJsonAsync(http, "/session/start", adminTok, new
                    {
                        accountId = accId,
                        opening = new
                        {
                            custodianOperatorId = branch.OperatorIds[3 + c],
                            sourceKind = prop.TryGetProperty("sourceKind", out var sk) && sk.ValueKind == JsonValueKind.String ? sk.GetString() : null,
                            sourceId = prop.TryGetProperty("sourceId", out var sid) && sid.ValueKind == JsonValueKind.String ? (Guid?)sid.GetGuid() : null,
                            sourceRevision = prop.TryGetProperty("sourceRevision", out var srev) && srev.ValueKind == JsonValueKind.Number ? (long?)srev.GetInt64() : null,
                            explicitZero = false,
                            items = openItems,
                            reason = "Pico operacional"
                        }
                    }, $"peak-start-{bIdx}-{c}-{Guid.NewGuid():N}", null, ct);

                    var startSess = startResp.Body.TryGetProperty("session", out var sObj) ? sObj : startResp.Body;
                    var sessionId = startSess.GetProperty("id").GetGuid();
                    var etag = startResp.ETag;

                    // 12 sales per cashbox (= 48 per shop, 144 across 3 shops during peak!)
                    for (var k = 0; k < 12; k++)
                    {
                        var amount = 25.00m + (bIdx * 5m) + (c * 2m) + k;
                        var txResp = await PostJsonAsync(http, "/transaction", adminTok, new
                        {
                            date = todayStr,
                            value = amount,
                            description = $"Venda pico B{bIdx + 1} C{c + 1} #{k + 1}",
                            transactionTypeId = pixTypeId,
                            accountId = accId,
                            recordedByOperatorId = branch.OperatorIds[3 + c]
                        }, $"peak-tx-{bIdx}-{c}-{k}-{Guid.NewGuid():N}", null, ct);
                        createdIds.Add(txResp.Body.GetProperty("id").GetGuid());
                        createdAmounts.Add(amount);
                        Interlocked.Increment(ref txCreated);
                    }

                    // Count, confer, submit, approve
                    var cur = await GetJsonWithETagAsync(http, $"/session/{sessionId}", adminTok, ct);
                    var putResp = await PutJsonAsync(http, $"/session/{sessionId}/items", adminTok, new
                    {
                        items = countedProductIds.Select(pid => new { productId = pid, value = 400.00m }).ToList()
                    }, cur.ETag, ct);

                    var afterPut = await GetJsonWithETagAsync(http, $"/session/{sessionId}", adminTok, ct);
                    var countObj = afterPut.Body.GetProperty("count");
                    var confTok = countObj.GetProperty("confirmationToken").GetGuid();
                    var cRev = countObj.GetProperty("countRevision").GetInt64();
                    var lRev = countObj.GetProperty("ledgerRevision").GetInt64();
                    var oRev = countObj.GetProperty("openingRevision").GetInt64();

                    var confResp = await PostJsonAsync(http, $"/session/{sessionId}/conferir", adminTok, new
                    {
                        confirmationToken = confTok,
                        countRevision = cRev,
                        ledgerRevision = lRev,
                        openingRevision = oRev,
                        confirmCountStillObserved = false
                    }, $"peak-conf-{bIdx}-{c}-{Guid.NewGuid():N}", afterPut.ETag, ct);

                    var attemptId = confResp.Body.GetProperty("attempt").GetProperty("id").GetGuid();
                    var subResp = await PostJsonAsync(http, $"/session/{sessionId}/submit", adminTok, new
                    {
                        attemptId,
                        countRevision = cRev,
                        ledgerRevision = lRev,
                        openingRevision = oRev
                    }, null, confResp.ETag, ct);

                    // Finish custody right after submission (FinishSession requires Submitted status)
                    var finResp = await PostJsonAsync(http, $"/session/{sessionId}/finish", adminTok, new
                    {
                        reason = "Fim do turno pico"
                    }, $"peak-fin-{bIdx}-{c}-{Guid.NewGuid():N}", subResp.ETag, ct);

                    _ = await PostJsonAsync(http, $"/session/{sessionId}/approve", mgrTok, new
                    {
                        mode = "Independent"
                    }, $"peak-app-{bIdx}-{c}-{Guid.NewGuid():N}", finResp.ETag, ct);

                    Interlocked.Increment(ref sessionsCompleted);
                }
                catch (Exception ex)
                {
                    Interlocked.Increment(ref unexpectedErrors);
                    errorDetails.Add($"SHOP {bIdx + 1} BOX {c + 1}: {ex.Message}");
                }
            }, ct)).ToArray();

            await Task.WhenAll(boxTasks);
        }, ct)).ToArray();

        await Task.WhenAll(shopTasks);
        reportCts.Cancel();
        await managerTask;
        sw.Stop();

        var (afterCount, afterSum) = await ReadActiveTxTotalsAsync(dbConnectionString, ct);
        var expectedDeltaCount = createdIds.Count;
        var expectedDeltaSum = createdAmounts.Sum();
        var totalsVerified = (afterCount - baseCount == expectedDeltaCount) && (afterSum - baseSum == expectedDeltaSum);

        var result = new PeakRunResult(
            Math.Round(sw.Elapsed.TotalSeconds, 2),
            summary.Branches.Count,
            sessionsCompleted,
            txCreated,
            expectedDeltaSum,
            reportsRun,
            unexpectedErrors,
            totalsVerified);

        var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
        await File.WriteAllTextAsync(Path.Combine(outDir, "peak-result.json"), JsonSerializer.Serialize(new { result, errors = errorDetails.ToArray() }, jsonOpts), ct);
        Console.WriteLine($"[load-peak] {result.ElapsedSeconds}s | sessions={result.SessionsCompleted} tx={result.TransactionsCreated} (R$ {result.TotalTransactionValueCreated:N2}) reports={result.ReportsRun} err={result.UnexpectedErrors} totalsOK={result.TotalsVerified}");

        if (unexpectedErrors > 0 || !totalsVerified)
            throw new InvalidOperationException($"Peak run failed: errors={unexpectedErrors}, totalsVerified={totalsVerified}. {string.Join(" | ", errorDetails.Take(5))}");

        return result;
    }

    public static async Task<SteadyRunResult> RunSteadyAsync(
        string baseUrl,
        string dbConnectionString,
        SyntheticSeedSummary summary,
        string outDir,
        string? webBaseUrl = null,
        int durationSeconds = 300,
        int concurrency = 10,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(outDir);
        using var http = CreateHttp(baseUrl);
        using var webHttp = !string.IsNullOrWhiteSpace(webBaseUrl) ? CreateHttp(webBaseUrl) : null;
        var todayStr = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(-3)).ToString("yyyy-MM-dd");

        // Authenticate Admin, Manager and Member across ALL shops and open 1 live cashbox per shop for sustained mixed writes.
        var shopContexts = new List<(
            SyntheticBranchSummary Branch,
            string AdminTok,
            string ManagerTok,
            string MemberTok,
            Guid PixTypeId,
            Guid LiveAccountId,
            List<(string Role, string Path)> ReadPaths)>();

        foreach (var (branch, bIdx) in summary.Branches.Select((b, i) => (b, i)))
        {
            var admin = branch.Credentials.First(c => c.Role == "Admin");
            var mgr = branch.Credentials.First(c => c.Role == "Manager");
            var mem = branch.Credentials.First(c => c.Role == "Member");
            var adminTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, admin.Email, admin.Password, branch.BranchId, ct);
            var mgrTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, mgr.Email, mgr.Password, branch.BranchId, ct);
            var memTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, mem.Email, mem.Password, branch.BranchId, ct);

            var txTypes = await GetJsonAsync(http, "/transaction-type", adminTok, ct);
            Guid pixTypeId = Guid.Empty;
            foreach (var item in txTypes.GetProperty("items").EnumerateArray())
            {
                if (item.GetProperty("name").GetString() == "PIX" && item.GetProperty("categoryName").GetString() == "Saídas")
                { pixTypeId = item.GetProperty("id").GetGuid(); break; }
            }

            var liveAccId = branch.TerminalAccountIds[0];
            var prop = await GetJsonAsync(http, $"/session/opening-proposal?AccountId={liveAccId}", adminTok, ct);
            var openItems = new List<object>();
            foreach (var pi in prop.GetProperty("items").EnumerateArray())
            {
                openItems.Add(new
                {
                    productId = pi.GetProperty("productId").GetGuid(),
                    value = pi.TryGetProperty("value", out var pv) && pv.ValueKind == JsonValueKind.Number ? pv.GetDecimal() : 0m
                });
            }
            _ = await PostJsonAsync(http, "/session/start", adminTok, new
            {
                accountId = liveAccId,
                opening = new
                {
                    custodianOperatorId = branch.OperatorIds[3],
                    sourceKind = prop.TryGetProperty("sourceKind", out var sk) && sk.ValueKind == JsonValueKind.String ? sk.GetString() : null,
                    sourceId = prop.TryGetProperty("sourceId", out var sid) && sid.ValueKind == JsonValueKind.String ? (Guid?)sid.GetGuid() : null,
                    sourceRevision = prop.TryGetProperty("sourceRevision", out var srev) && srev.ValueKind == JsonValueKind.Number ? (long?)srev.GetInt64() : null,
                    explicitZero = false,
                    items = openItems,
                    reason = $"Turno sustentado loja {bIdx + 1}"
                }
            }, $"steady-start-{bIdx}-{Guid.NewGuid():N}", null, ct);

            var readPaths = BenchmarkRunner.BuildReadEndpoints(branch)
                .Where(e => e.Role is "Admin" or "Member")
                .Select(e => (e.Role == "Member" ? "Member" : (e.Kind == EndpointKind.Report ? "Manager" : "Admin"), e.Path))
                .ToList();

            shopContexts.Add((branch, adminTok, mgrTok, memTok, pixTypeId, liveAccId, readPaths));
        }

        var (baseCount, baseSum) = await ReadActiveTxTotalsAsync(dbConnectionString, ct);

        var readTimes = new ConcurrentBag<double>();
        var writeTimes = new ConcurrentBag<double>();
        var webTimes = new ConcurrentBag<double>();
        var createdAmounts = new ConcurrentBag<decimal>();
        var errorDetails = new ConcurrentBag<string>();
        var errors = 0;
        var txCreated = 0;
        var webPaths = new[] { "/entrar", "/health/live", "/health/ready" };

        var sw = Stopwatch.StartNew();
        using var durCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        durCts.CancelAfter(TimeSpan.FromSeconds(durationSeconds));

        var workers = Enumerable.Range(0, concurrency).Select(wi => Task.Run(async () =>
        {
            var shop = shopContexts[wi % shopContexts.Count];
            var iter = wi;
            var writeSeq = 0;
            var isWebMixedWorker = webHttp is not null && wi >= Math.Max(1, concurrency - 3);

            while (!durCts.IsCancellationRequested)
            {
                iter++;

                // 1) Web/Caddy HTTPS traffic on dedicated mixed workers so Caddy + Next.js web are exercised under load
                if (isWebMixedWorker && iter % 2 == 0)
                {
                    var wPath = webPaths[(iter / 2) % webPaths.Length];
                    var wSw = Stopwatch.StartNew();
                    try
                    {
                        using var resp = await webHttp!.GetAsync(wPath, durCts.Token);
                        _ = await resp.Content.ReadAsByteArrayAsync(durCts.Token);
                        wSw.Stop();
                        if (resp.IsSuccessStatusCode) webTimes.Add(wSw.Elapsed.TotalMilliseconds);
                        else
                        {
                            Interlocked.Increment(ref errors);
                            errorDetails.Add($"WEB {wPath}: HTTP {(int)resp.StatusCode}");
                        }
                    }
                    catch (OperationCanceledException) { break; }
                    catch (Exception ex)
                    {
                        wSw.Stop();
                        Interlocked.Increment(ref errors);
                        errorDetails.Add($"WEB {wPath}: {ex.Message}");
                    }
                    continue;
                }

                // 2) Sustained financial & operational writes across all 3 shops (never cancelled mid-flight so totals reconcile cleanly)
                if (iter % 6 == 0)
                {
                    if (durCts.IsCancellationRequested) break;
                    writeSeq++;
                    var wSw = Stopwatch.StartNew();
                    try
                    {
                        if (writeSeq % 5 == 0)
                        {
                            // Periodic client creation write as Member across all 3 shops
                            using var req = new HttpRequestMessage(HttpMethod.Post, "/client")
                            {
                                Content = JsonContent.Create(new
                                {
                                    name = $"Cliente Steady W{wi} #{writeSeq} {Guid.NewGuid():N}",
                                    phone = $"11966{(wi % 10)}{(writeSeq % 100000):D5}"
                                })
                            };
                            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", shop.MemberTok);
                            using var resp = await http.SendAsync(req, ct);
                            _ = await resp.Content.ReadAsByteArrayAsync(ct);
                            wSw.Stop();
                            if (resp.IsSuccessStatusCode) writeTimes.Add(wSw.Elapsed.TotalMilliseconds);
                            else
                            {
                                Interlocked.Increment(ref errors);
                                errorDetails.Add($"POST /client: HTTP {(int)resp.StatusCode}");
                            }
                        }
                        else
                        {
                            var amount = Math.Round(15.00m + ((wi + writeSeq) % 40) * 1.50m, 2);
                            using var req = new HttpRequestMessage(HttpMethod.Post, "/transaction")
                            {
                                Content = JsonContent.Create(new
                                {
                                    date = todayStr,
                                    value = amount,
                                    description = $"Venda steady W{wi} #{writeSeq}",
                                    transactionTypeId = shop.PixTypeId,
                                    accountId = shop.LiveAccountId,
                                    recordedByOperatorId = shop.Branch.OperatorIds[3]
                                })
                            };
                            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", shop.AdminTok);
                            req.Headers.Add("Idempotency-Key", $"steady-tx-{wi}-{writeSeq}-{Guid.NewGuid():N}");
                            using var resp = await http.SendAsync(req, ct);
                            _ = await resp.Content.ReadAsByteArrayAsync(ct);
                            wSw.Stop();
                            if (resp.IsSuccessStatusCode)
                            {
                                writeTimes.Add(wSw.Elapsed.TotalMilliseconds);
                                createdAmounts.Add(amount);
                                Interlocked.Increment(ref txCreated);
                            }
                            else
                            {
                                Interlocked.Increment(ref errors);
                                errorDetails.Add($"POST /transaction: HTTP {(int)resp.StatusCode}");
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        wSw.Stop();
                        Interlocked.Increment(ref errors);
                        errorDetails.Add($"WRITE: {ex.Message}");
                    }
                    continue;
                }

                // 3) Mixed operational reads and reports across roles and shops
                var (role, path) = shop.ReadPaths[iter % shop.ReadPaths.Count];
                var tok = role == "Member" ? shop.MemberTok : (role == "Manager" ? shop.ManagerTok : shop.AdminTok);
                var reqSw = Stopwatch.StartNew();
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Get, path);
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tok);
                    using var resp = await http.SendAsync(req, durCts.Token);
                    _ = await resp.Content.ReadAsByteArrayAsync(durCts.Token);
                    reqSw.Stop();
                    if (resp.IsSuccessStatusCode) readTimes.Add(reqSw.Elapsed.TotalMilliseconds);
                    else
                    {
                        Interlocked.Increment(ref errors);
                        errorDetails.Add($"READ {path} [{role}]: HTTP {(int)resp.StatusCode}");
                    }
                }
                catch (OperationCanceledException) { break; }
                catch (Exception ex)
                {
                    reqSw.Stop();
                    Interlocked.Increment(ref errors);
                    errorDetails.Add($"READ {path}: {ex.Message}");
                }
            }
        }, ct)).ToArray();

        await Task.WhenAll(workers);
        sw.Stop();

        var (afterCount, afterSum) = await ReadActiveTxTotalsAsync(dbConnectionString, ct);
        var expectedDeltaSum = createdAmounts.Sum();
        var totalsVerified = (afterCount - baseCount == txCreated) && (afterSum - baseSum == expectedDeltaSum) && txCreated > 0;

        var rArr = readTimes.ToArray(); Array.Sort(rArr);
        var wArr = writeTimes.ToArray(); Array.Sort(wArr);
        var webArr = webTimes.ToArray(); Array.Sort(webArr);
        var result = new SteadyRunResult(
            Math.Round(sw.Elapsed.TotalSeconds, 2),
            shopContexts.Count,
            rArr.Length + wArr.Length + webArr.Length,
            rArr.Length,
            wArr.Length,
            webArr.Length,
            txCreated,
            expectedDeltaSum,
            errors,
            totalsVerified,
            rArr.Length > 0 ? Math.Round(Pct(rArr, 0.50), 2) : 0,
            rArr.Length > 0 ? Math.Round(Pct(rArr, 0.95), 2) : 0,
            wArr.Length > 0 ? Math.Round(Pct(wArr, 0.50), 2) : 0,
            wArr.Length > 0 ? Math.Round(Pct(wArr, 0.95), 2) : 0,
            webArr.Length > 0 ? Math.Round(Pct(webArr, 0.50), 2) : 0,
            webArr.Length > 0 ? Math.Round(Pct(webArr, 0.95), 2) : 0);

        var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
        await File.WriteAllTextAsync(Path.Combine(outDir, "steady-result.json"), JsonSerializer.Serialize(new { result, errors = errorDetails.Take(20).ToArray() }, jsonOpts), ct);
        Console.WriteLine($"[load-steady] {result.ElapsedSeconds}s | shops={result.ShopsCovered} reqs={result.TotalRequests} (read={result.ReadRequests} write={result.WriteRequests} web={result.WebRequests}) tx={result.TransactionsCreated} (R$ {result.TotalTransactionValueCreated:N2}) err={result.UnexpectedErrors} totalsOK={result.TotalsVerified} | read p50={result.ReadP50Ms}ms p95={result.ReadP95Ms}ms | write p50={result.WriteP50Ms}ms p95={result.WriteP95Ms}ms | web p50={result.WebP50Ms}ms p95={result.WebP95Ms}ms");
        if (errors > 0 || !totalsVerified)
            throw new InvalidOperationException($"Steady run failed: errors={errors}, totalsVerified={totalsVerified}. {string.Join(" | ", errorDetails.Take(5))}");
        return result;
    }

    /// <summary>
    /// C07: Sends 80 concurrent idempotent financial commands across all 4 cashboxes while faults (mail stop,
    /// postgres restart, api restart) are injected, then replays every single Idempotency-Key twice and
    /// verifies zero loss, zero duplication, byte-identical canonical JSON replay answers, and exact DB totals.
    /// </summary>
    public static async Task<FaultRunResult> RunFaultAsync(
        string baseUrl,
        string dbConnectionString,
        SyntheticSeedSummary summary,
        string outDir,
        string? faultCommand,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(outDir);
        using var http = CreateHttp(baseUrl);
        var b0 = summary.Branches[0];
        var admin = b0.Credentials.First(c => c.Role == "Admin");
        var tok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, admin.Email, admin.Password, b0.BranchId, ct);

        var txTypes = await GetJsonAsync(http, "/transaction-type", tok, ct);
        Guid pixTypeId = Guid.Empty;
        foreach (var item in txTypes.GetProperty("items").EnumerateArray())
        {
            if (item.GetProperty("name").GetString() == "PIX" && item.GetProperty("categoryName").GetString() == "Saídas")
            { pixTypeId = item.GetProperty("id").GetGuid(); break; }
        }

        // Open active sessions on ALL 4 cashboxes of Branch 0 for concurrent fault-window writes
        var todayStr = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(-3)).ToString("yyyy-MM-dd");
        var cashboxes = new List<(Guid AccountId, Guid OperatorId, Guid SessionId)>();
        for (var c = 0; c < b0.TerminalAccountIds.Count; c++)
        {
            var accId = b0.TerminalAccountIds[c];
            var opId = b0.OperatorIds[3 + c];
            var prop = await GetJsonAsync(http, $"/session/opening-proposal?AccountId={accId}", tok, ct);
            var openItems = new List<object>();
            foreach (var pi in prop.GetProperty("items").EnumerateArray())
            {
                openItems.Add(new
                {
                    productId = pi.GetProperty("productId").GetGuid(),
                    value = pi.TryGetProperty("value", out var pv) && pv.ValueKind == JsonValueKind.Number ? pv.GetDecimal() : 0m
                });
            }
            var sessResp = await PostJsonAsync(http, "/session/start", tok, new
            {
                accountId = accId,
                opening = new
                {
                    custodianOperatorId = opId,
                    sourceKind = prop.TryGetProperty("sourceKind", out var sk) && sk.ValueKind == JsonValueKind.String ? sk.GetString() : null,
                    sourceId = prop.TryGetProperty("sourceId", out var sid) && sid.ValueKind == JsonValueKind.String ? (Guid?)sid.GetGuid() : null,
                    sourceRevision = prop.TryGetProperty("sourceRevision", out var srev) && srev.ValueKind == JsonValueKind.Number ? (long?)srev.GetInt64() : null,
                    explicitZero = false,
                    items = openItems,
                    reason = $"Sessão de teste de falha C07 caixa {c + 1}"
                }
            }, $"fault-start-{c}-{Guid.NewGuid():N}", null, ct);
            var faultSess = sessResp.Body.TryGetProperty("session", out var fsObj) ? fsObj : sessResp.Body;
            cashboxes.Add((accId, opId, faultSess.GetProperty("id").GetGuid()));
        }

        var (baseCount, baseSum) = await ReadActiveTxTotalsAsync(dbConnectionString, ct);

        const int commandCount = 80;
        var commands = Enumerable.Range(0, commandCount).Select(i => (
            Key: $"c07-fault-{Guid.NewGuid():N}",
            CashboxIndex: i % cashboxes.Count,
            Amount: Math.Round(10.00m + i * 0.65m, 2),
            Desc: $"C07 fault tx #{i + 1}"
        )).ToList();

        var firstAnswers = new ConcurrentDictionary<string, (int StatusCode, string CanonicalBody)>();

        // Trigger external fault script concurrently with command traffic
        Task? faultTask = null;
        if (!string.IsNullOrWhiteSpace(faultCommand))
        {
            faultTask = Task.Run(async () =>
            {
                await Task.Delay(500, ct);
                var psi = new ProcessStartInfo("/bin/bash", $"-c \"{faultCommand.Replace("\"", "\\\"")}\"")
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                using var proc = Process.Start(psi)!;
                var stdout = await proc.StandardOutput.ReadToEndAsync(ct);
                var stderr = await proc.StandardError.ReadToEndAsync(ct);
                await proc.WaitForExitAsync(ct);
                Console.WriteLine($"[fault-hook] exit={proc.ExitCode} {stdout.Trim()} {stderr.Trim()}");
                if (proc.ExitCode != 0)
                    throw new InvalidOperationException($"Fault hook exited with {proc.ExitCode}: {stderr}");
            }, ct);
        }

        // Send all 80 idempotent commands concurrently across all 4 cashboxes during the fault window (~16s)
        var sendTasks = commands.Select((cmd, idx) => Task.Run(async () =>
        {
            await Task.Delay((idx % 16) * 1000, ct);
            var box = cashboxes[cmd.CashboxIndex];
            try
            {
                using var req = new HttpRequestMessage(HttpMethod.Post, "/transaction")
                {
                    Content = JsonContent.Create(new
                    {
                        date = todayStr,
                        value = cmd.Amount,
                        description = cmd.Desc,
                        transactionTypeId = pixTypeId,
                        accountId = box.AccountId,
                        recordedByOperatorId = box.OperatorId
                    })
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", tok);
                req.Headers.Add("Idempotency-Key", cmd.Key);
                using var resp = await http.SendAsync(req, ct);
                if (resp.IsSuccessStatusCode)
                {
                    var raw = await resp.Content.ReadAsStringAsync(ct);
                    firstAnswers[cmd.Key] = ((int)resp.StatusCode, CanonicalizeJson(raw));
                }
            }
            catch
            {
                // Expected during DB/API restart — will be replayed after recovery!
            }
        }, ct)).ToArray();

        await Task.WhenAll(sendTasks);
        if (faultTask is not null) await faultTask;

        // Wait for API readiness after restarts
        var ready = false;
        for (var i = 0; i < 60; i++)
        {
            try
            {
                using var resp = await http.GetAsync("/health/ready", ct);
                if (resp.IsSuccessStatusCode) { ready = true; break; }
            }
            catch { }
            await Task.Delay(1000, ct);
        }
        if (!ready) throw new InvalidOperationException("API did not recover after fault injection.");

        // Check mail-stop graceful behavior: forgot-password still responds 202 (never 500) even when mail is stopped!
        var mailGraceful = false;
        using (var mailResp = await http.PostAsJsonAsync("/user/forgot-password", new { email = admin.Email }, ct))
        {
            mailGraceful = (int)mailResp.StatusCode == 202;
        }

        // Replay EVERY single command twice with its exact original Idempotency-Key and assert full body equality!
        var confirmedIds = new Dictionary<string, Guid>();
        var replaysMatched = 0;
        foreach (var cmd in commands)
        {
            var box = cashboxes[cmd.CashboxIndex];
            var payload = new
            {
                date = todayStr,
                value = cmd.Amount,
                description = cmd.Desc,
                transactionTypeId = pixTypeId,
                accountId = box.AccountId,
                recordedByOperatorId = box.OperatorId
            };

            var (status1, raw1) = await PostRawAsync(http, "/transaction", tok, payload, cmd.Key, ct);
            var canon1 = CanonicalizeJson(raw1);
            var body1 = JsonSerializer.Deserialize<JsonElement>(raw1);
            var id = body1.GetProperty("id").GetGuid();
            confirmedIds[cmd.Key] = id;

            if (firstAnswers.TryGetValue(cmd.Key, out var first))
            {
                if (first.StatusCode != status1 || !string.Equals(first.CanonicalBody, canon1, StringComparison.Ordinal))
                    throw new InvalidOperationException($"Idempotency replay mismatch for {cmd.Key}: firstStatus={first.StatusCode}, replayStatus={status1}\nfirst={first.CanonicalBody}\nreplay={canon1}");
                replaysMatched++;
            }

            // Send a SECOND replay to prove every single command replays identically byte-for-byte!
            var (status2, raw2) = await PostRawAsync(http, "/transaction", tok, payload, cmd.Key, ct);
            var canon2 = CanonicalizeJson(raw2);
            if (status2 != status1 || !string.Equals(canon2, canon1, StringComparison.Ordinal))
                throw new InvalidOperationException($"Second replay body mismatch for {cmd.Key}");
        }

        // Reconcile PostgreSQL totals: exact count & sum, zero duplicates, zero half-written rows!
        var (afterCount, afterSum) = await ReadActiveTxTotalsAsync(dbConnectionString, ct);
        var expectedSum = commands.Sum(c => c.Amount);
        var uniqueIds = confirmedIds.Values.Distinct().Count();
        var duplicateRows = commandCount - uniqueIds;
        var actualDeltaCount = (int)(afterCount - baseCount);
        var lostOrHalf = Math.Abs(actualDeltaCount - commandCount);
        var totalsMatch = actualDeltaCount == commandCount && (afterSum - baseSum) == expectedSum && duplicateRows == 0;

        var result = new FaultRunResult(
            commandCount, cashboxes.Count, confirmedIds.Count, replaysMatched, duplicateRows, lostOrHalf, mailGraceful, totalsMatch);
        var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };
        await File.WriteAllTextAsync(Path.Combine(outDir, "fault-result.json"), JsonSerializer.Serialize(result, jsonOpts), ct);
        Console.WriteLine($"[load-fault] attempted={result.CommandsAttempted} cashboxes={result.CashboxesUsed} confirmed={result.CommandsConfirmed} fullBodyReplaysMatched={result.ReplaysMatchedFullBody} dup={result.DuplicateRowsFound} lost={result.LostOrHalfWrittenRowsFound} mailGraceful={result.MailStopGraceful} totalsMatch={result.TotalsMatch}");

        if (!result.TotalsMatch || !result.MailStopGraceful)
            throw new InvalidOperationException($"C07 FAILED: totalsMatch={result.TotalsMatch}, mailGraceful={result.MailStopGraceful}");

        return result;
    }

    private static string CanonicalizeJson(string raw)
    {
        var node = JsonNode.Parse(raw);
        return node is null ? raw : node.ToJsonString();
    }

    private static async Task<(int StatusCode, string RawBody)> PostRawAsync(
        HttpClient http, string path, string token, object payload, string idempotencyKey, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(payload) };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Headers.Add("Idempotency-Key", idempotencyKey);
        using var resp = await http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"POST {path} -> {(int)resp.StatusCode} {text}");
        return ((int)resp.StatusCode, text);
    }

    private static HttpClient CreateHttp(string baseUrl)
    {
        var handler = new HttpClientHandler
        {
            ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator,
            MaxConnectionsPerServer = 64
        };
        return new HttpClient(handler)
        {
            BaseAddress = new Uri(baseUrl.TrimEnd('/')),
            Timeout = TimeSpan.FromSeconds(60)
        };
    }

    private static async Task<(long Count, decimal Sum)> ReadActiveTxTotalsAsync(string connStr, CancellationToken ct)
    {
        // Use a non-pooled verification connection so PostgreSQL restarts during C07 never surface a
        // stale pre-restart idle socket (57P01) from CapacityTool's own client pool.
        var csb = new NpgsqlConnectionStringBuilder(connStr) { Pooling = false };
        await using var conn = new NpgsqlConnection(csb.ConnectionString);
        await conn.OpenAsync(ct);
        await using var cmd = new NpgsqlCommand(
            """SELECT COUNT(*), COALESCE(SUM("Value"), 0) FROM "Transactions" WHERE "Active" = true AND "Status" = 1""", conn);
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        await reader.ReadAsync(ct);
        return (reader.GetInt64(0), reader.GetDecimal(1));
    }

    private static async Task<JsonElement> GetJsonAsync(HttpClient http, string path, string token, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"GET {path} -> {(int)resp.StatusCode} {await resp.Content.ReadAsStringAsync(ct)}");
        return await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
    }

    private static async Task<(JsonElement Body, string ETag)> GetJsonWithETagAsync(HttpClient http, string path, string token, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"GET {path} -> {(int)resp.StatusCode} {await resp.Content.ReadAsStringAsync(ct)}");
        var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
        var etag = resp.Headers.ETag?.Tag
            ?? (body.TryGetProperty("dailyClose", out var dc) && dc.TryGetProperty("version", out var dcv)
                ? $"\"{dcv.GetUInt32()}\""
                : body.TryGetProperty("version", out var v) ? $"\"{v.GetUInt32()}\"" : "");
        return (body, etag);
    }

    private static async Task<(JsonElement Body, string ETag)> PostJsonAsync(
        HttpClient http, string path, string token, object payload, string? idempotencyKey, string? ifMatch, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(payload) };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (idempotencyKey is not null) req.Headers.Add("Idempotency-Key", idempotencyKey);
        if (ifMatch is not null) req.Headers.TryAddWithoutValidation("If-Match", ifMatch);
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"POST {path} -> {(int)resp.StatusCode} {await resp.Content.ReadAsStringAsync(ct)}");
        var text = await resp.Content.ReadAsStringAsync(ct);
        var body = string.IsNullOrWhiteSpace(text) ? default : JsonSerializer.Deserialize<JsonElement>(text);
        var etag = resp.Headers.ETag?.Tag ?? (body.ValueKind == JsonValueKind.Object && body.TryGetProperty("version", out var v) ? $"\"{v.GetUInt32()}\"" : "");
        return (body, etag);
    }

    private static async Task<(JsonElement Body, string ETag)> PutJsonAsync(
        HttpClient http, string path, string token, object payload, string ifMatch, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Put, path) { Content = JsonContent.Create(payload) };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Headers.TryAddWithoutValidation("If-Match", ifMatch);
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"PUT {path} -> {(int)resp.StatusCode} {await resp.Content.ReadAsStringAsync(ct)}");
        var body = await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
        var etag = resp.Headers.ETag?.Tag
            ?? (body.TryGetProperty("dailyClose", out var dc) && dc.TryGetProperty("version", out var dcv)
                ? $"\"{dcv.GetUInt32()}\""
                : body.TryGetProperty("version", out var v) ? $"\"{v.GetUInt32()}\"" : "");
        return (body, etag);
    }

    private static double Pct(double[] sorted, double p)
    {
        var idx = (int)Math.Ceiling(p * sorted.Length) - 1;
        return sorted[Math.Clamp(idx, 0, sorted.Length - 1)];
    }
}
