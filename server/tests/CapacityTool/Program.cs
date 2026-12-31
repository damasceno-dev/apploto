using System.Text.Json;

namespace server.CapacityTool;

internal static class CapacityCli
{
    public static async Task<int> Main(string[] args)
    {
        var jsonOpts = new JsonSerializerOptions(JsonSerializerDefaults.Web) { WriteIndented = true };

        if (args.Length == 0 || args[0] is "--help" or "-h")
        {
            Console.WriteLine("CapacityTool (test-only, excluded from production image)");
            Console.WriteLine("Commands:");
            Console.WriteLine("  seed           --connection <conn> --allow-disposable-seed [--seed 20261225] [--as-of 2026-12-25] [--branches 3] [--days 600] [--tx-per-day 150] [--clients-per-branch 2000] [--employees-per-branch 15] [--summary-file <path>]");
            Console.WriteLine("  verify-api     --base-url <url> --summary-file <path>");
            Console.WriteLine("  profile-sql    --connection <conn> --summary-file <path> --out-dir <dir>");
            Console.WriteLine("  benchmark      --base-url <url> --summary-file <path> --out-dir <dir> [--concurrency 10] [--iterations 40] [--reads-only]");
            Console.WriteLine("  snapshot       --connection <conn> --summary-file <path> --out-dir <dir>");
            Console.WriteLine("  diff-snapshots --before <dir> --after <dir>");
            Console.WriteLine("  load-peak      --base-url <url> --connection <conn> --summary-file <path> --out-dir <dir>");
            Console.WriteLine("  load-steady    --base-url <url> --connection <conn> --summary-file <path> --out-dir <dir> [--web-url <url>] [--duration 300] [--concurrency 10]");
            Console.WriteLine("  load-fault     --base-url <url> --connection <conn> --summary-file <path> --out-dir <dir> [--fault-cmd <bash>]");
            Console.WriteLine("  measure-open   --base-url <url> --connection <conn> --summary-file <path> --out-dir <dir> [--web-url <url>] [--idempotency-count 10000] [--bff-duration 45] [--bff-concurrency 6]");
            return 0;
        }

        var command = args[0];
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        var flags = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 1; i < args.Length; i++)
        {
            var a = args[i];
            if (!a.StartsWith("--", StringComparison.Ordinal))
                throw new ArgumentException($"Unexpected positional argument: {a}");
            var key = a[2..];
            if (i + 1 < args.Length && !args[i + 1].StartsWith("--", StringComparison.Ordinal))
                map[key] = args[++i];
            else
                flags.Add(key);
        }

        string Required(string key) =>
            map.TryGetValue(key, out var val) && !string.IsNullOrWhiteSpace(val)
                ? val
                : throw new ArgumentException($"Missing required option --{key}");

        string ConnectionArg() =>
            map.TryGetValue("connection", out var c)
                ? c
                : map.TryGetValue("connection-env", out var envName)
                    ? Environment.GetEnvironmentVariable(envName) ?? ""
                    : throw new ArgumentException("Provide --connection or --connection-env.");

        async Task<SyntheticSeedSummary> ReadSummaryAsync() =>
            JsonSerializer.Deserialize<SyntheticSeedSummary>(await File.ReadAllTextAsync(Required("summary-file")), jsonOpts)
            ?? throw new InvalidOperationException("Failed to deserialize summary file.");

        try
        {
            switch (command)
            {
                case "seed":
                {
                    var opts = new SyntheticShopOptions(
                        Seed: map.TryGetValue("seed", out var s) ? int.Parse(s) : 20261225,
                        AnchorDate: map.TryGetValue("as-of", out var d) ? DateOnly.Parse(d) : null,
                        BranchCount: map.TryGetValue("branches", out var br) ? int.Parse(br) : 3,
                        ClientsPerBranch: map.TryGetValue("clients-per-branch", out var cl) ? int.Parse(cl) : 2000,
                        EmployeesPerBranch: map.TryGetValue("employees-per-branch", out var em) ? int.Parse(em) : 15,
                        TargetBusinessDays: map.TryGetValue("days", out var dy) ? int.Parse(dy) : 600,
                        TransactionsPerShopPerDay: map.TryGetValue("tx-per-day", out var tx) ? int.Parse(tx) : 150);

                    var summary = await SyntheticShopGenerator.GenerateAsync(ConnectionArg(), flags.Contains("allow-disposable-seed"), opts);
                    var json = JsonSerializer.Serialize(summary, jsonOpts);
                    if (map.TryGetValue("summary-file", out var summaryPath))
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(summaryPath))!);
                        await File.WriteAllTextAsync(summaryPath, json);
                        if (!OperatingSystem.IsWindows())
                        {
                            File.SetUnixFileMode(summaryPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
                        }
                    }
                    Console.WriteLine($"[seed] Done in {summary.ElapsedSeconds}s | Digest={summary.CanonicalDigestSha256}");
                    foreach (var (table, count) in summary.TableRowCounts)
                        Console.WriteLine($"  {table,-32} {count,10:N0}");
                    return 0;
                }
                case "verify-api":
                {
                    var summary = await ReadSummaryAsync();
                    using var handler = new HttpClientHandler
                    {
                        ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator
                    };
                    using var http = new HttpClient(handler)
                    {
                        BaseAddress = new Uri(Required("base-url").TrimEnd('/')),
                        Timeout = TimeSpan.FromSeconds(60)
                    };
                    await ApiSampleVerifier.VerifyAsync(http, summary);
                    return 0;
                }
                case "profile-sql":
                {
                    var summary = await ReadSummaryAsync();
                    await BenchmarkRunner.ProfileSqlAsync(ConnectionArg(), summary, Required("out-dir"));
                    return 0;
                }
                case "benchmark":
                {
                    var summary = await ReadSummaryAsync();
                    var concurrency = map.TryGetValue("concurrency", out var c) ? int.Parse(c) : 10;
                    var iterations = map.TryGetValue("iterations", out var it) ? int.Parse(it) : 40;
                    await BenchmarkRunner.BenchmarkHttpAsync(
                        Required("base-url"), summary, Required("out-dir"),
                        concurrency, iterations, includeWriteCommands: !flags.Contains("reads-only"));
                    return 0;
                }
                case "snapshot":
                {
                    var summary = await ReadSummaryAsync();
                    await BenchmarkRunner.CaptureSnapshotsAsync(ConnectionArg(), summary, Required("out-dir"));
                    return 0;
                }
                case "diff-snapshots":
                {
                    BenchmarkRunner.DiffSnapshots(Required("before"), Required("after"));
                    return 0;
                }
                case "load-peak":
                {
                    var summary = await ReadSummaryAsync();
                    await LoadAndFaultRunner.RunPeakAsync(Required("base-url"), ConnectionArg(), summary, Required("out-dir"));
                    return 0;
                }
                case "load-steady":
                {
                    var summary = await ReadSummaryAsync();
                    var duration = map.TryGetValue("duration", out var dur) ? int.Parse(dur) : 300;
                    var concurrency = map.TryGetValue("concurrency", out var c) ? int.Parse(c) : 10;
                    map.TryGetValue("web-url", out var webUrl);
                    await LoadAndFaultRunner.RunSteadyAsync(
                        Required("base-url"), ConnectionArg(), summary, Required("out-dir"),
                        webUrl, duration, concurrency);
                    return 0;
                }
                case "load-fault":
                {
                    var summary = await ReadSummaryAsync();
                    map.TryGetValue("fault-cmd", out var faultCmd);
                    await LoadAndFaultRunner.RunFaultAsync(Required("base-url"), ConnectionArg(), summary, Required("out-dir"), faultCmd);
                    return 0;
                }
                case "measure-open":
                {
                    var summary = await ReadSummaryAsync();
                    map.TryGetValue("web-url", out var webUrl);
                    var idemCount = map.TryGetValue("idempotency-count", out var ic) ? int.Parse(ic) : 10000;
                    var bffDur = map.TryGetValue("bff-duration", out var bd) ? int.Parse(bd) : 45;
                    var bffConc = map.TryGetValue("bff-concurrency", out var bc) ? int.Parse(bc) : 6;
                    await OpenMeasurementsRunner.RunAsync(
                        Required("base-url"), ConnectionArg(), summary, Required("out-dir"),
                        webUrl, idemCount, bffDur, bffConc);
                    return 0;
                }
                default:
                    Console.Error.WriteLine($"Unknown command: {command}");
                    return 1;
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"ERROR: {ex}");
            return 1;
        }
    }
}
