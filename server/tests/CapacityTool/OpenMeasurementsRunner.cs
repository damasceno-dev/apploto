using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Npgsql;

namespace server.CapacityTool;

/// <summary>
/// Measures the open items from Milestone 13 and infra/docs/capacity.md at real 3-shop 2-year size:
/// 1) Account deletion, password change, and invitation while all three shops execute operational writes
///    (proving whether other users in the same shop or other shops wait, plus EXPLAIN ANALYZE of Erase
///    and IdempotencyRequests response-envelope search at realistic table size).
/// 2) Signed-in Next.js SSR pages and authenticated /bff/* routes through Caddy HTTPS.
/// </summary>
internal static class OpenMeasurementsRunner
{
    public static async Task RunAsync(
        string baseUrl,
        string dbConnectionString,
        SyntheticSeedSummary summary,
        string outDir,
        string? webBaseUrl,
        int idempotencyCount = 10000,
        int bffDurationSeconds = 45,
        int bffConcurrency = 6,
        CancellationToken ct = default)
    {
        Directory.CreateDirectory(outDir);
        var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };

        Console.WriteLine($"[measure-open] Preparing {idempotencyCount:N0} realistic IdempotencyRequests envelopes across 3 shops...");
        var (seededTargets, existingEnvelopes, totalEnvelopes) = await SeedIdempotencyAndTargetsAsync(
            dbConnectionString, summary, idempotencyCount, ct);
        Console.WriteLine($"[measure-open] IdempotencyRequests total={totalEnvelopes:N0} (added {totalEnvelopes - existingEnvelopes:N0}); prepared {seededTargets.Count} disposable deletion targets in Shop 1.");

        // 1. Profile SQL plans of AccountDeletionRepository queries at real size BEFORE deletions.
        var explainPlans = await ProfileDeletionSqlPlansAsync(dbConnectionString, seededTargets[0], ct);

        // 2. Measure password change, invitation, and account deletion while all 3 shops actively write.
        var accountResults = await MeasureAccountCommandsUnderThreeShopLoadAsync(
            baseUrl, dbConnectionString, summary, seededTargets, ct);

        // 3. Measure signed-in Next.js SSR pages and authenticated /bff/* routes through Caddy HTTPS.
        object? webBffResults = null;
        if (!string.IsNullOrWhiteSpace(webBaseUrl))
        {
            Console.WriteLine($"[measure-open] Measuring signed-in Web SSR + /bff/* through Caddy ({webBaseUrl}) for {bffDurationSeconds}s at concurrency={bffConcurrency}...");
            webBffResults = await MeasureSignedInWebAndBffAsync(webBaseUrl, summary, bffDurationSeconds, bffConcurrency, ct);
        }

        var report = new
        {
            measuredAtUtc = DateTime.UtcNow,
            idempotencyRowCount = totalEnvelopes,
            explainPlans,
            accountUnderThreeShopLoad = accountResults,
            signedInWebAndBff = webBffResults
        };

        var reportPath = Path.Combine(outDir, "measure-open-result.json");
        await File.WriteAllTextAsync(reportPath, JsonSerializer.Serialize(report, jsonOpts), ct);
        Console.WriteLine($"[measure-open] Complete. Report written to {reportPath}");
    }

    private sealed record DisposableTarget(Guid UserId, string Email, string Name, string Password, Guid BranchId, List<Guid> EnvelopeIds);

    private static async Task<(List<DisposableTarget> Targets, long BeforeCount, long AfterCount)> SeedIdempotencyAndTargetsAsync(
        string dbConnectionString,
        SyntheticSeedSummary summary,
        int targetCount,
        CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(dbConnectionString);
        await conn.OpenAsync(ct);

        long beforeCount;
        await using (var cmd = new NpgsqlCommand("SELECT COUNT(*) FROM \"IdempotencyRequests\";", conn))
            beforeCount = Convert.ToInt64(await cmd.ExecuteScalarAsync(ct));

        var shop1 = summary.Branches[0];
        var passwordHash = BCrypt.Net.BCrypt.HashPassword("CapTarget!2026");
        var targets = new List<DisposableTarget>();

        // Create 5 disposable Member users in Shop 1 with historical review/session/count rows + IdempotencyRequests approvals referencing them.
        for (var i = 0; i < 5; i++)
        {
            var userId = Guid.NewGuid();
            var email = $"cap-del-{i}-{Guid.NewGuid():N}@example.invalid";
            var name = $"Pessoa Exclusão Capacidade {i}";
            var now = DateTime.UtcNow;

            await using var tx = await conn.BeginTransactionAsync(ct);
            await using (var insUser = new NpgsqlCommand("""
                INSERT INTO "Users" ("Id", "Name", "Email", "Password", "IsPlatformOperator", "LegacyDeviceOwner", "CreatedAt", "Active")
                VALUES (@id, @name, @email, @pwd, false, false, @now, true);
                INSERT INTO "BranchUsers" ("Id", "BranchId", "UserId", "Role", "CreatedAt", "Active")
                VALUES (@buId, @branchId, @id, 2, @now, true);
                """, conn, tx))
            {
                insUser.Parameters.AddWithValue("id", userId);
                insUser.Parameters.AddWithValue("name", name);
                insUser.Parameters.AddWithValue("email", email);
                insUser.Parameters.AddWithValue("pwd", passwordHash);
                insUser.Parameters.AddWithValue("now", now);
                insUser.Parameters.AddWithValue("buId", Guid.NewGuid());
                insUser.Parameters.AddWithValue("branchId", shop1.BranchId);
                await insUser.ExecuteNonQueryAsync(ct);
            }

            // Insert 3 IdempotencyRequests owned by Shop 1 Admin that embed this user's UUID + login name (simulating approval replays).
            var adminId = await LookupUserIdAsync(conn, tx, shop1.Credentials.First(c => c.Role == "Admin").Email, ct);
            var envIds = new List<Guid>();
            for (var e = 0; e < 3; e++)
            {
                var envId = Guid.NewGuid();
                envIds.Add(envId);
                var json = JsonSerializer.Serialize(new
                {
                    id = Guid.NewGuid(),
                    branchId = shop1.BranchId,
                    date = "2026-12-25",
                    status = "Approved",
                    openedByUserId = userId,
                    openedByUserName = name,
                    submittedByUserId = userId,
                    submittedByUserName = name,
                    approvedByUserId = adminId,
                    approvedByUserName = "Admin Loja 1",
                    operatorName = "Operador Histórico Preservado",
                    totalCounted = 1450.75m,
                    cashVariance = 0.00m,
                    version = 42
                });
                var refIds = server.Domain.Services.IdempotencyEnvelopeUserIds.Extract(json);
                await using var insEnv = new NpgsqlCommand("""
                    INSERT INTO "IdempotencyRequests" ("Id", "Endpoint", "BranchId", "UserId", "Key", "PayloadHash", "ResponseEnvelope", "ReferencedUserIds", "ResourceId", "ExpiresAt", "CreatedAt", "Active")
                    VALUES (@id, 'POST /session/approve', @branchId, @adminId, @key, @hash, @env, @refIds, @resId, @exp, @now, true);
                    """, conn, tx);
                insEnv.Parameters.AddWithValue("id", envId);
                insEnv.Parameters.AddWithValue("branchId", shop1.BranchId);
                insEnv.Parameters.AddWithValue("adminId", adminId);
                insEnv.Parameters.AddWithValue("key", $"cap-approval-{userId:N}-{e}");
                insEnv.Parameters.AddWithValue("hash", new string('a', 64));
                insEnv.Parameters.AddWithValue("env", json);
                insEnv.Parameters.AddWithValue("refIds", refIds);
                insEnv.Parameters.AddWithValue("resId", Guid.NewGuid());
                insEnv.Parameters.AddWithValue("exp", now.AddHours(36));
                insEnv.Parameters.AddWithValue("now", now);
                await insEnv.ExecuteNonQueryAsync(ct);
            }

            await tx.CommitAsync(ct);
            targets.Add(new DisposableTarget(userId, email, name, "CapTarget!2026", shop1.BranchId, envIds));
        }

        // Bulk-populate remaining IdempotencyRequests up to targetCount across all 3 shops using COPY for speed,
        // including 5 large (>2 MB) GoLive-sized envelopes so measurements exercise multi-megabyte rows.
        var toAdd = Math.Max(0, targetCount - (int)beforeCount - targets.Count * 3);
        if (toAdd > 0)
        {
            var shopAdmins = new List<(Guid BranchId, Guid AdminId)>();
            foreach (var br in summary.Branches)
            {
                var aid = await LookupUserIdAsync(conn, null, br.Credentials.First(c => c.Role == "Admin").Email, ct);
                shopAdmins.Add((br.BranchId, aid));
            }

            var now = DateTime.UtcNow;
            var padding = new string('x', 420);
            var largeRowsBuilder = new StringBuilder(2_200_000);
            for (var r = 0; r < 50_000; r++)
            {
                if (r > 0) largeRowsBuilder.Append(',');
                largeRowsBuilder.Append($"{{\"id\":{r},\"v\":125.50,\"d\":\"lco-{r}\"}}");
            }
            var largeRowsJson = largeRowsBuilder.ToString();

            await using (var writer = await conn.BeginBinaryImportAsync(
                "COPY \"IdempotencyRequests\" (\"Id\", \"Endpoint\", \"BranchId\", \"UserId\", \"Key\", \"PayloadHash\", \"ResponseEnvelope\", \"ReferencedUserIds\", \"ResourceId\", \"ExpiresAt\", \"CreatedAt\", \"Active\") FROM STDIN (FORMAT BINARY)",
                ct))
            {
                for (var i = 0; i < toAdd; i++)
                {
                    var (branchId, adminId) = shopAdmins[i % shopAdmins.Count];
                    var resId = Guid.NewGuid();
                    var isLargeGoLive = i < 5;
                    var endpoint = isLargeGoLive ? "POST /go-live/imports" : "POST /transaction";
                    var env = isLargeGoLive
                        ? $"{{\"id\":\"{resId}\",\"branchId\":\"{branchId}\",\"actorUserId\":\"{adminId}\",\"actorUserName\":\"Admin GoLive\",\"rows\":[{largeRowsJson}]}}"
                        : $"{{\"id\":\"{resId}\",\"branchId\":\"{branchId}\",\"value\":{(i % 500) + 10}.50,\"recordedByUserId\":\"{adminId}\",\"recordedByUserName\":\"Operador Caixa\",\"description\":\"Venda sintética #{i} {padding}\"}}";
                    var refIds = new[] { adminId };
                    await writer.StartRowAsync(ct);
                    await writer.WriteAsync(Guid.NewGuid(), NpgsqlTypes.NpgsqlDbType.Uuid, ct);
                    await writer.WriteAsync(endpoint, NpgsqlTypes.NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync(branchId, NpgsqlTypes.NpgsqlDbType.Uuid, ct);
                    await writer.WriteAsync(adminId, NpgsqlTypes.NpgsqlDbType.Uuid, ct);
                    await writer.WriteAsync($"cap-idem-{i}-{Guid.NewGuid():N}", NpgsqlTypes.NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync(new string('b', 64), NpgsqlTypes.NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync(env, NpgsqlTypes.NpgsqlDbType.Text, ct);
                    await writer.WriteAsync(refIds, NpgsqlTypes.NpgsqlDbType.Array | NpgsqlTypes.NpgsqlDbType.Uuid, ct);
                    await writer.WriteAsync(resId, NpgsqlTypes.NpgsqlDbType.Uuid, ct);
                    await writer.WriteAsync(now.AddHours(36), NpgsqlTypes.NpgsqlDbType.TimestampTz, ct);
                    await writer.WriteAsync(now, NpgsqlTypes.NpgsqlDbType.TimestampTz, ct);
                    await writer.WriteAsync(true, NpgsqlTypes.NpgsqlDbType.Boolean, ct);
                }
                await writer.CompleteAsync(ct);
            }
            await using var analyze = new NpgsqlCommand("ANALYZE \"IdempotencyRequests\";", conn);
            await analyze.ExecuteNonQueryAsync(ct);
        }

        long afterCount;
        await using (var cmd = new NpgsqlCommand("SELECT COUNT(*) FROM \"IdempotencyRequests\";", conn))
            afterCount = Convert.ToInt64(await cmd.ExecuteScalarAsync(ct));

        return (targets, beforeCount, afterCount);
    }

    private static async Task<Guid> LookupUserIdAsync(NpgsqlConnection conn, NpgsqlTransaction? tx, string email, CancellationToken ct)
    {
        await using var cmd = new NpgsqlCommand("SELECT \"Id\" FROM \"Users\" WHERE \"Email\" = @email LIMIT 1;", conn, tx);
        cmd.Parameters.AddWithValue("email", email);
        return (Guid)(await cmd.ExecuteScalarAsync(ct) ?? throw new InvalidOperationException($"User not found: {email}"));
    }

    private static async Task<Dictionary<string, object>> ProfileDeletionSqlPlansAsync(
        string dbConnectionString,
        DisposableTarget target,
        CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(dbConnectionString);
        await conn.OpenAsync(ct);

        var subject = target.UserId.ToString();
        var queries = new Dictionary<string, (string Sql, Dictionary<string, object> Params)>
        {
            ["idempotency_envelope_contains_like"] = (
                "SELECT \"Id\", \"ResponseEnvelope\" FROM \"IdempotencyRequests\" WHERE \"ResponseEnvelope\" LIKE '%' || @subject || '%'",
                new() { ["subject"] = subject }),
            ["idempotency_envelope_referenced_user_ids"] = (
                "SELECT \"Id\", \"ResponseEnvelope\" FROM \"IdempotencyRequests\" WHERE \"ReferencedUserIds\" @> ARRAY[@id]::uuid[]",
                new() { ["id"] = target.UserId }),
            ["idempotency_by_user"] = (
                "SELECT \"Id\" FROM \"IdempotencyRequests\" WHERE \"UserId\" = @id",
                new() { ["id"] = target.UserId }),
            ["session_events_by_actor"] = (
                "SELECT \"Id\" FROM \"SessionEvents\" WHERE \"ActorUserId\" = @id",
                new() { ["id"] = target.UserId }),
            ["review_events_by_actor"] = (
                "SELECT \"Id\" FROM \"DailyCloseReviewEvents\" WHERE \"ActorUserId\" = @id",
                new() { ["id"] = target.UserId }),
            ["count_attempts_by_actor"] = (
                "SELECT \"Id\" FROM \"SessionCountAttempts\" WHERE \"ConferredByUserId\" = @id AND \"ConferredByName\" <> 'Conta excluída'",
                new() { ["id"] = target.UserId }),
            ["has_custody"] = (
                "SELECT EXISTS(SELECT 1 FROM \"DailyCloses\" c LEFT JOIN \"Operators\" o ON c.\"CustodianOperatorId\" = o.\"Id\" WHERE c.\"Active\" AND c.\"CustodyState\" = 0 AND (c.\"CustodianUserIdAtStart\" = @id OR o.\"UserId\" = @id))",
                new() { ["id"] = target.UserId }),
            ["has_handover"] = (
                "SELECT EXISTS(SELECT 1 FROM \"SessionHandovers\" h JOIN \"Operators\" io ON h.\"IntendedIncomingOperatorId\" = io.\"Id\" JOIN \"DailyCloses\" oc ON h.\"OutgoingSessionId\" = oc.\"Id\" LEFT JOIN \"Operators\" co ON oc.\"CustodianOperatorId\" = co.\"Id\" WHERE h.\"Active\" AND h.\"State\" IN (1, 4) AND (h.\"OfferedByUserId\" = @id OR io.\"UserId\" = @id OR oc.\"CustodianUserIdAtStart\" = @id OR co.\"UserId\" = @id))",
                new() { ["id"] = target.UserId })
        };

        var results = new Dictionary<string, object>();
        foreach (var (name, (sql, parameters)) in queries)
        {
            await using var cmd = new NpgsqlCommand($"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) {sql}", conn);
            foreach (var (k, v) in parameters) cmd.Parameters.AddWithValue(k, v);
            var raw = (string)(await cmd.ExecuteScalarAsync(ct))!;
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement[0];
            var execMs = root.GetProperty("Execution Time").GetDouble();
            var plan = root.GetProperty("Plan");
            var nodeType = plan.GetProperty("Node Type").GetString();
            var sharedHit = plan.TryGetProperty("Shared Hit Blocks", out var sh) ? sh.GetInt64() : 0;
            var sharedRead = plan.TryGetProperty("Shared Read Blocks", out var sr) ? sr.GetInt64() : 0;
            var actualRows = plan.TryGetProperty("Actual Rows", out var ar) ? ar.GetInt64() : 0;
            results[name] = new
            {
                executionMs = Math.Round(execMs, 3),
                topNodeType = nodeType,
                actualRows,
                sharedHitBlocks = sharedHit,
                sharedReadBlocks = sharedRead
            };
            Console.WriteLine($"[explain] {name,-36} {execMs,8:F3} ms | node={nodeType} rows={actualRows} blocks={sharedHit + sharedRead}");
        }
        return results;
    }

    private sealed record TimedWrite(int ShopIndex, long StartMs, long EndMs, double DurationMs, bool Ok);
    private sealed record LockWaitSample(long AtMs, string WaitEvent, int WaitingBackends);

    private static async Task<object> MeasureAccountCommandsUnderThreeShopLoadAsync(
        string baseUrl,
        string dbConnectionString,
        SyntheticSeedSummary summary,
        List<DisposableTarget> targets,
        CancellationToken ct)
    {
        using var http = CreateHttp(baseUrl);

        // Authenticate 3 shop admins and 3 shop members across all 3 shops.
        var shopTokens = new List<(int ShopIdx, SyntheticBranchSummary Branch, string AdminBranchTok, string MemberBranchTok)>();
        for (var i = 0; i < summary.Branches.Count; i++)
        {
            var br = summary.Branches[i];
            var admin = br.Credentials.First(c => c.Role == "Admin");
            var member = br.Credentials.First(c => c.Role == "Member");
            var adminTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, admin.Email, admin.Password, br.BranchId, ct);
            var memberTok = await ApiSampleVerifier.LoginAndSelectBranchAsync(http, member.Email, member.Password, br.BranchId, ct);
            shopTokens.Add((i, br, adminTok, memberTok));
        }

        // Authenticate a dedicated Shop 1 member for password-change tests.
        var pwdMember = summary.Branches[0].Credentials.Last(c => c.Role == "Member");
        var pwdOriginal = pwdMember.Password;

        // Pre-login all 5 disposable deletion targets so BCrypt login isn't mixed into deletion timings.
        var targetTokens = new List<(DisposableTarget Target, string IdentityToken)>();
        foreach (var t in targets)
        {
            var tok = await LoginIdentityAsync(http, t.Email, t.Password, ct);
            targetTokens.Add((t, tok));
        }

        // Start 6 continuous background writers (2 per shop across all 3 shops, hitting POST /client which acquires
        // AccountCommandFence shared Shop lock + PostgreSQL write, so any exclusive Shop lock pause shows up immediately!).
        var writes = new ConcurrentBag<TimedWrite>();
        var lockWaits = new ConcurrentBag<LockWaitSample>();
        var bgErrors = new ConcurrentBag<string>();
        var runClock = Stopwatch.StartNew();
        using var stopWriters = CancellationTokenSource.CreateLinkedTokenSource(ct);

        // Directly observe PostgreSQL pg_stat_activity lock wait events every 25 ms across all phases.
        var lockSamplerTask = Task.Run(async () =>
        {
            await using var obsConn = new NpgsqlConnection(dbConnectionString);
            await obsConn.OpenAsync(stopWriters.Token);
            while (!stopWriters.IsCancellationRequested)
            {
                try
                {
                    var atMs = runClock.ElapsedMilliseconds;
                    await using var cmd = new NpgsqlCommand("""
                        SELECT COALESCE(wait_event, 'unknown'), COUNT(*)::int
                        FROM pg_stat_activity
                        WHERE datname = current_database()
                          AND pid <> pg_backend_pid()
                          AND wait_event_type = 'Lock'
                        GROUP BY wait_event;
                        """, obsConn);
                    await using var reader = await cmd.ExecuteReaderAsync(stopWriters.Token);
                    while (await reader.ReadAsync(stopWriters.Token))
                    {
                        lockWaits.Add(new LockWaitSample(atMs, reader.GetString(0), reader.GetInt32(1)));
                    }
                    await Task.Delay(25, stopWriters.Token);
                }
                catch (OperationCanceledException) { break; }
                catch { /* transient observation error */ }
            }
        });

        var writerTasks = Enumerable.Range(0, 6).Select(wi => Task.Run(async () =>
        {
            var shop = shopTokens[wi % 3];
            var seq = 0;
            while (!stopWriters.IsCancellationRequested)
            {
                seq++;
                var startMs = runClock.ElapsedMilliseconds;
                var sw = Stopwatch.StartNew();
                try
                {
                    using var req = new HttpRequestMessage(HttpMethod.Post, "/client")
                    {
                        Content = JsonContent.Create(new
                        {
                            name = $"Cliente LockTest S{shop.ShopIdx + 1} W{wi} #{seq} {Guid.NewGuid():N}",
                            phone = $"11977{(wi % 10)}{(seq % 100000):D5}"
                        })
                    };
                    req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", shop.MemberBranchTok);
                    using var resp = await http.SendAsync(req, stopWriters.Token);
                    _ = await resp.Content.ReadAsStringAsync(stopWriters.Token);
                    sw.Stop();
                    writes.Add(new TimedWrite(shop.ShopIdx, startMs, runClock.ElapsedMilliseconds, sw.Elapsed.TotalMilliseconds, resp.IsSuccessStatusCode));
                    if (!resp.IsSuccessStatusCode) bgErrors.Add($"Shop{shop.ShopIdx + 1} POST /client -> {(int)resp.StatusCode}");
                }
                catch (OperationCanceledException) { break; }
                catch (Exception ex)
                {
                    sw.Stop();
                    bgErrors.Add($"Shop{shop.ShopIdx + 1} POST /client ex: {ex.Message}");
                }
            }
        })).ToArray();

        // Phase 0: 5-second quiet baseline of 3-shop writers alone.
        var baseStart = runClock.ElapsedMilliseconds;
        await Task.Delay(5000, ct);
        var baseEnd = runClock.ElapsedMilliseconds;

        // Phase 1: 5 Password changes on Shop 1 Member while all 3 shops write.
        var pwdLatencies = new List<double>();
        var pwdWindows = new List<(long Start, long End)>();
        var currentPwd = pwdOriginal;
        for (var i = 0; i < 5; i++)
        {
            var nextPwd = i % 2 == 0 ? "ChangedCap!2026" : pwdOriginal;
            var idTok = await LoginIdentityAsync(http, pwdMember.Email, currentPwd, ct);
            var wStart = runClock.ElapsedMilliseconds;
            var sw = Stopwatch.StartNew();
            using var req = new HttpRequestMessage(HttpMethod.Post, "/user/change-password")
            {
                Content = JsonContent.Create(new { currentPassword = currentPwd, newPassword = nextPwd })
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", idTok);
            using var resp = await http.SendAsync(req, ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            sw.Stop();
            var wEnd = runClock.ElapsedMilliseconds;
            if (resp.StatusCode != HttpStatusCode.NoContent)
                throw new InvalidOperationException($"change-password failed: {(int)resp.StatusCode} {body}");
            pwdLatencies.Add(sw.Elapsed.TotalMilliseconds);
            pwdWindows.Add((wStart, wEnd));
            currentPwd = nextPwd;
            await Task.Delay(300, ct);
        }
        // Restore original password if odd count left it changed.
        if (currentPwd != pwdOriginal)
        {
            var idTok = await LoginIdentityAsync(http, pwdMember.Email, currentPwd, ct);
            using var req = new HttpRequestMessage(HttpMethod.Post, "/user/change-password")
            {
                Content = JsonContent.Create(new { currentPassword = currentPwd, newPassword = pwdOriginal })
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", idTok);
            using var resp = await http.SendAsync(req, ct);
            resp.EnsureSuccessStatusCode();
        }

        // Phase 2: 5 Invitations on Shop 1 while all 3 shops write.
        var invLatencies = new List<double>();
        var invWindows = new List<(long Start, long End)>();
        for (var i = 0; i < 5; i++)
        {
            var wStart = runClock.ElapsedMilliseconds;
            var sw = Stopwatch.StartNew();
            using var req = new HttpRequestMessage(HttpMethod.Post, "/invitation")
            {
                Content = JsonContent.Create(new { email = $"cap-inv-{i}-{Guid.NewGuid():N}@example.invalid", role = "Member" })
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", shopTokens[0].AdminBranchTok);
            using var resp = await http.SendAsync(req, ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            sw.Stop();
            var wEnd = runClock.ElapsedMilliseconds;
            if (resp.StatusCode != HttpStatusCode.Created)
                throw new InvalidOperationException($"POST /invitation failed: {(int)resp.StatusCode} {body}");
            invLatencies.Add(sw.Elapsed.TotalMilliseconds);
            invWindows.Add((wStart, wEnd));
            await Task.Delay(300, ct);
        }

        // Phase 3: 5 Account deletions on Shop 1 Members while all 3 shops write.
        var delLatencies = new List<double>();
        var delWindows = new List<(long Start, long End)>();
        foreach (var (target, idTok) in targetTokens)
        {
            var wStart = runClock.ElapsedMilliseconds;
            var sw = Stopwatch.StartNew();
            using var req = new HttpRequestMessage(HttpMethod.Post, "/user/delete-account")
            {
                Content = JsonContent.Create(new { currentPassword = target.Password, receipt = Guid.NewGuid() })
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", idTok);
            using var resp = await http.SendAsync(req, ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            sw.Stop();
            var wEnd = runClock.ElapsedMilliseconds;
            if (resp.StatusCode != HttpStatusCode.NoContent)
                throw new InvalidOperationException($"POST /user/delete-account failed: {(int)resp.StatusCode} {body}");
            delLatencies.Add(sw.Elapsed.TotalMilliseconds);
            delWindows.Add((wStart, wEnd));
            await Task.Delay(500, ct);
        }

        stopWriters.Cancel();
        await Task.WhenAll(writerTasks);
        await lockSamplerTask;

        // Verify 100% exact redaction of all 5 deleted targets' IdempotencyRequests envelopes (and preserved operator/amount fields).
        var redactionVerified = await VerifyRedactionAsync(dbConnectionString, targets, ct);
        if (!redactionVerified)
            throw new InvalidOperationException("Account deletion redaction verification failed!");

        var allWrites = writes.ToArray();
        var allLockWaits = lockWaits.ToArray();
        object LockSummary(List<(long Start, long End)> windows)
        {
            var matched = allLockWaits.Where(s => windows.Any(win => s.AtMs >= win.Start && s.AtMs <= win.End)).ToArray();
            return new
            {
                samplesWithLockWaits = matched.Length,
                maxWaitingBackends = matched.Length == 0 ? 0 : matched.Max(x => x.WaitingBackends),
                byWaitEvent = matched.GroupBy(x => x.WaitEvent).ToDictionary(g => g.Key, g => g.Count())
            };
        }

        object WindowStats(string label, List<(long Start, long End)> windows)
        {
            bool Overlaps(TimedWrite w) => windows.Any(win => w.EndMs >= win.Start && w.StartMs <= win.End);
            var shop1During = allWrites.Where(w => w.ShopIndex == 0 && Overlaps(w)).Select(w => w.DurationMs).ToArray();
            var otherDuring = allWrites.Where(w => w.ShopIndex != 0 && Overlaps(w)).Select(w => w.DurationMs).ToArray();
            return new
            {
                label,
                shop1WritesOverlapping = Summarize(shop1During),
                otherShopsWritesOverlapping = Summarize(otherDuring),
                pgLockWaitsObserved = LockSummary(windows)
            };
        }

        var baselineShop1 = Summarize(allWrites.Where(w => w.ShopIndex == 0 && w.StartMs >= baseStart && w.EndMs <= baseEnd).Select(w => w.DurationMs).ToArray());
        var baselineOther = Summarize(allWrites.Where(w => w.ShopIndex != 0 && w.StartMs >= baseStart && w.EndMs <= baseEnd).Select(w => w.DurationMs).ToArray());
        var baselineLocks = LockSummary([(baseStart, baseEnd)]);

        var res = new
        {
            backgroundWritesTotal = allWrites.Length,
            backgroundWriteErrors = bgErrors.Count,
            redactionVerified,
            baseline = new { shop1 = baselineShop1, otherShops = baselineOther, pgLockWaitsObserved = baselineLocks },
            changePassword = new { commandMs = Summarize(pwdLatencies), impact = WindowStats("change-password", pwdWindows) },
            invitation = new { commandMs = Summarize(invLatencies), impact = WindowStats("invitation", invWindows) },
            deleteAccount = new { commandMs = Summarize(delLatencies), impact = WindowStats("delete-account", delWindows) }
        };

        Console.WriteLine($"[account-load] bgWrites={allWrites.Length} err={bgErrors.Count} redactionOK={redactionVerified}");
        Console.WriteLine($"[account-load] change-password: p50={Percentile(pwdLatencies, 50):F1}ms p95={Percentile(pwdLatencies, 95):F1}ms max={pwdLatencies.Max():F1}ms");
        Console.WriteLine($"[account-load] invitation:      p50={Percentile(invLatencies, 50):F1}ms p95={Percentile(invLatencies, 95):F1}ms max={invLatencies.Max():F1}ms");
        Console.WriteLine($"[account-load] delete-account:  p50={Percentile(delLatencies, 50):F1}ms p95={Percentile(delLatencies, 95):F1}ms max={delLatencies.Max():F1}ms");
        return res;
    }

    private static async Task<bool> VerifyRedactionAsync(string dbConnectionString, List<DisposableTarget> targets, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(dbConnectionString);
        await conn.OpenAsync(ct);

        foreach (var target in targets)
        {
            foreach (var envId in target.EnvelopeIds)
            {
                await using var cmd = new NpgsqlCommand("SELECT \"ResponseEnvelope\" FROM \"IdempotencyRequests\" WHERE \"Id\" = @id;", conn);
                cmd.Parameters.AddWithValue("id", envId);
                var json = (string?)await cmd.ExecuteScalarAsync(ct);
                if (json is null) return false;
                if (json.Contains(target.Name, StringComparison.Ordinal)) return false;
                if (!json.Contains("Conta exclu", StringComparison.Ordinal)) return false;
                if (!json.Contains("Operador Hist", StringComparison.Ordinal) || !json.Contains("1450.75", StringComparison.Ordinal)) return false;
            }
        }
        return true;
    }

    private static async Task<object> MeasureSignedInWebAndBffAsync(
        string webBaseUrl,
        SyntheticSeedSummary summary,
        int durationSeconds,
        int concurrency,
        CancellationToken ct)
    {
        var origin = webBaseUrl.TrimEnd('/');
        var sessions = new List<(HttpClient Client, SyntheticBranchSummary Branch, string Role, string Scope)>();

        try
        {
            for (var i = 0; i < concurrency; i++)
            {
                var branch = summary.Branches[i % summary.Branches.Count];
                var role = i % 2 == 0 ? "Admin" : "Member";
                var cred = branch.Credentials.First(c => c.Role == role);

                var cookies = new CookieContainer();
                var handler = new HttpClientHandler
                {
                    CookieContainer = cookies,
                    UseCookies = true,
                    AllowAutoRedirect = false,
                    ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator
                };
                var client = new HttpClient(handler) { BaseAddress = new Uri(origin), Timeout = TimeSpan.FromSeconds(30) };

                // 1. Sign in via POST /bff/session/login
                using var loginReq = new HttpRequestMessage(HttpMethod.Post, "/bff/session/login")
                {
                    Content = JsonContent.Create(new { email = cred.Email, password = cred.Password })
                };
                loginReq.Headers.Add("Origin", origin);
                loginReq.Headers.Add("x-loto-bff", "1");
                using var loginResp = await client.SendAsync(loginReq, ct);
                var loginBody = await loginResp.Content.ReadAsStringAsync(ct);
                if (!loginResp.IsSuccessStatusCode)
                    throw new InvalidOperationException($"BFF login failed for {cred.Email}: {(int)loginResp.StatusCode} {loginBody}");
                using var loginDoc = JsonDocument.Parse(loginBody);
                var idScope = loginDoc.RootElement.GetProperty("scope").GetString()!;

                // 2. Select branch via POST /bff/session/branch
                using var brReq = new HttpRequestMessage(HttpMethod.Post, "/bff/session/branch")
                {
                    Content = JsonContent.Create(new { branchId = branch.BranchId })
                };
                brReq.Headers.Add("Origin", origin);
                brReq.Headers.Add("x-loto-bff", "1");
                brReq.Headers.Add("x-loto-scope", idScope);
                using var brResp = await client.SendAsync(brReq, ct);
                var brBody = await brResp.Content.ReadAsStringAsync(ct);
                if (!brResp.IsSuccessStatusCode)
                    throw new InvalidOperationException($"BFF select branch failed: {(int)brResp.StatusCode} {brBody}");
                using var brDoc = JsonDocument.Parse(brBody);
                var branchScope = brDoc.RootElement.GetProperty("scope").GetString()!;

                sessions.Add((client, branch, role, branchScope));
            }

            var perRoute = new ConcurrentDictionary<string, ConcurrentBag<double>>();
            var ssrTimes = new ConcurrentBag<double>();
            var bffTimes = new ConcurrentBag<double>();
            var errorDetails = new ConcurrentBag<string>();
            var errors = 0;

            using var durCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            durCts.CancelAfter(TimeSpan.FromSeconds(durationSeconds));

            var workers = sessions.Select((sess, idx) => Task.Run(async () =>
            {
                var bid = sess.Branch.BranchId;
                var ssrRoutes = sess.Role == "Admin"
                    ? new (string Label, string Path)[]
                    {
                        ("SSR /filiais", "/filiais"),
                        ("SSR /conta", "/conta"),
                        ("SSR /gestao/fila", $"/f/{bid}/gestao/fila"),
                        ("SSR /transacoes", $"/f/{bid}/transacoes"),
                        ("SSR /clientes", $"/f/{bid}/clientes"),
                        ("SSR /relatorios/dashboard", $"/f/{bid}/relatorios/dashboard")
                    }
                    : new (string Label, string Path)[]
                    {
                        ("SSR /filiais", "/filiais"),
                        ("SSR /conta", "/conta"),
                        ("SSR /turno/hoje", $"/f/{bid}/turno/hoje"),
                        ("SSR /clientes", $"/f/{bid}/clientes")
                    };

                var bffRoutes = sess.Role == "Admin"
                    ? new (string Label, string Path)[]
                    {
                        ("BFF /bff/session", "/bff/session"),
                        ("BFF /bff/api/branch/current", "/bff/api/branch/current"),
                        ("BFF /bff/api/report/manager-queue", "/bff/api/report/manager-queue?Date=2026-12-25"),
                        ("BFF /bff/api/transaction", "/bff/api/transaction?Page=1&PageSize=20"),
                        ("BFF /bff/api/invitation", "/bff/api/invitation?Page=1&PageSize=20"),
                        ("BFF /bff/api/operator", "/bff/api/operator")
                    }
                    : new (string Label, string Path)[]
                    {
                        ("BFF /bff/session", "/bff/session"),
                        ("BFF /bff/api/branch/current", "/bff/api/branch/current"),
                        ("BFF /bff/api/operator/self-context", "/bff/api/operator/self-context"),
                        ("BFF /bff/api/transaction", "/bff/api/transaction?Page=1&PageSize=20")
                    };

                var seq = idx;
                while (!durCts.IsCancellationRequested)
                {
                    seq++;
                    var isSsr = seq % 2 == 0;
                    var (label, path) = isSsr
                        ? ssrRoutes[(seq / 2) % ssrRoutes.Length]
                        : bffRoutes[(seq / 2) % bffRoutes.Length];
                    var sw = Stopwatch.StartNew();
                    try
                    {
                        using var req = new HttpRequestMessage(HttpMethod.Get, path);
                        if (!isSsr)
                        {
                            req.Headers.Add("x-loto-bff", "1");
                            req.Headers.Add("x-loto-branch", bid.ToString());
                            req.Headers.Add("x-loto-scope", sess.Scope);
                        }
                        using var resp = await sess.Client.SendAsync(req, durCts.Token);
                        _ = await resp.Content.ReadAsByteArrayAsync(durCts.Token);
                        sw.Stop();
                        if (resp.StatusCode == HttpStatusCode.OK)
                        {
                            perRoute.GetOrAdd(label, _ => new ConcurrentBag<double>()).Add(sw.Elapsed.TotalMilliseconds);
                            if (isSsr) ssrTimes.Add(sw.Elapsed.TotalMilliseconds);
                            else bffTimes.Add(sw.Elapsed.TotalMilliseconds);
                        }
                        else
                        {
                            Interlocked.Increment(ref errors);
                            errorDetails.Add($"{label}: HTTP {(int)resp.StatusCode}");
                        }
                    }
                    catch (OperationCanceledException) { break; }
                    catch (Exception ex)
                    {
                        sw.Stop();
                        Interlocked.Increment(ref errors);
                        errorDetails.Add($"{label}: {ex.Message}");
                    }
                }
            })).ToArray();

            await Task.WhenAll(workers);

            var routeBreakdown = perRoute.OrderBy(kv => kv.Key)
                .ToDictionary(kv => kv.Key, kv => Summarize(kv.Value));

            Console.WriteLine($"[web-bff] SSR count={ssrTimes.Count} p50={Percentile(ssrTimes, 50):F1}ms p95={Percentile(ssrTimes, 95):F1}ms | BFF count={bffTimes.Count} p50={Percentile(bffTimes, 50):F1}ms p95={Percentile(bffTimes, 95):F1}ms | errors={errors}");
            if (errors > 0)
                Console.WriteLine($"[web-bff] Sample errors: {string.Join(" | ", errorDetails.Take(5))}");

            return new
            {
                durationSeconds,
                concurrency,
                errors,
                sampleErrors = errorDetails.Take(10).ToArray(),
                ssrSummary = Summarize(ssrTimes),
                bffSummary = Summarize(bffTimes),
                routes = routeBreakdown
            };
        }
        finally
        {
            foreach (var s in sessions) s.Client.Dispose();
        }
    }

    private static async Task<string> LoginIdentityAsync(HttpClient http, string email, string password, CancellationToken ct)
    {
        using var resp = await http.PostAsJsonAsync("/user/login", new { email, password }, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"Login failed for {email}: {(int)resp.StatusCode} {body}");
        using var doc = JsonDocument.Parse(body);
        return doc.RootElement.GetProperty("responseToken").GetProperty("token").GetString()!;
    }

    private static HttpClient CreateHttp(string baseUrl)
    {
        var handler = new HttpClientHandler
        {
            ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator
        };
        return new HttpClient(handler)
        {
            BaseAddress = new Uri(baseUrl.TrimEnd('/')),
            Timeout = TimeSpan.FromSeconds(60)
        };
    }

    private static object Summarize(IEnumerable<double> values)
    {
        var sorted = values.OrderBy(v => v).ToArray();
        if (sorted.Length == 0) return new { count = 0, p50Ms = 0.0, p95Ms = 0.0, maxMs = 0.0 };
        return new
        {
            count = sorted.Length,
            p50Ms = Math.Round(PercentileSorted(sorted, 50), 1),
            p95Ms = Math.Round(PercentileSorted(sorted, 95), 1),
            maxMs = Math.Round(sorted[^1], 1)
        };
    }

    private static double Percentile(IEnumerable<double> values, double p)
    {
        var sorted = values.OrderBy(v => v).ToArray();
        return sorted.Length == 0 ? 0.0 : PercentileSorted(sorted, p);
    }

    private static double PercentileSorted(double[] sorted, double p)
    {
        var idx = (int)Math.Ceiling((p / 100.0) * sorted.Length) - 1;
        return sorted[Math.Clamp(idx, 0, sorted.Length - 1)];
    }
}
