using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using server.Application.Services.Security;
using server.Application.Services.Transactions;
using server.Domain.Interfaces;

namespace NativeFixtureHost;

/// <summary>
/// Test-owned fixture host for the Mobile native proof. It boots the real <c>Program</c> pipeline — every filter,
/// use case, guard and migration-owned constraint — on a loopback port, replacing only the scoped
/// <see cref="IBranchClock"/> with a settable instant (the same seam the WebApi tests use). Synthetic history
/// (closed months, past handovers, locked sources) is then created through the ordinary commands, as if they had
/// been issued on that branch-local day. It adds no route, bypasses no rule and never touches a device clock. An explicit, separate account-proof mode
/// installs the signed synthetic Google verifier. Both modes leave authentication time on the server clock.
/// Guards: an owned disposable database on loopback only, an explicit opt-in variable and a loopback listener.
/// </summary>
public static class FixtureHost
{
    public const string OptInVariable = "LOTO_NATIVE_FIXTURE_HOST";
    public const string OptInValue = "owned-disposable";
    public const string OwnedDatabase = "loto_dev_mobile_shell";

    public static async Task<int> Main(string[] args)
    {
        if (args.Length != 1 || int.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out var port) is false
            || port is < 1024 or > 65535)
        {
            Console.Error.WriteLine("Use: NativeFixtureHost <loopback-port>");
            return 2;
        }

        var refusal = Refusal(Environment.GetEnvironmentVariable("ConnectionStrings__DefaultConnection"),
            Environment.GetEnvironmentVariable(OptInVariable));
        if (refusal is not null)
        {
            Console.Error.WriteLine(refusal);
            return 2;
        }

        var clock = new FixtureClockState();
        byte[]? googleKey = null;
        var configuredKey = Environment.GetEnvironmentVariable("LOTO_NATIVE_ACCOUNT_FIXTURE_KEY");
        if (configuredKey is not null)
        {
            if (configuredKey.Length != 64 || !configuredKey.All(Uri.IsHexDigit))
            {
                Console.Error.WriteLine("Refused: the native account fixture key is invalid.");
                return 2;
            }
            googleKey = Convert.FromHexString(configuredKey);
        }
        var accountExpiryProof = Environment.GetEnvironmentVariable("LOTO_NATIVE_ACCOUNT_EXPIRY_PROOF") == "1";
        await using var factory = new FixtureFactory(clock, googleKey, accountExpiryProof);
        factory.UseKestrel(options => options.Listen(IPAddress.Loopback, port));
        factory.StartServer();
        Console.WriteLine($"ready http://127.0.0.1:{port}");

        if ((googleKey is not null || accountExpiryProof) && Console.IsInputRedirected
            && Environment.GetEnvironmentVariable("LOTO_NATIVE_ACCOUNT_FIXTURE_DETACHED") == "1")
        {
            var lifetime = factory.Services.GetRequiredService<IHostApplicationLifetime>();
            using var termination = OperatingSystem.IsWindows() ? null : PosixSignalRegistration.Create(
                PosixSignal.SIGTERM, signal =>
                {
                    signal.Cancel = true;
                    lifetime.StopApplication();
                });
            try
            {
                await Task.Delay(Timeout.InfiniteTimeSpan, lifetime.ApplicationStopping);
            }
            catch (OperationCanceledException) when (lifetime.ApplicationStopping.IsCancellationRequested) { }
            return 0;
        }

        // One command per line on standard input: the owning fixture process is the only controller.
        while (await Console.In.ReadLineAsync() is { } line)
        {
            var command = line.Trim();
            if (command == "quit")
                break;
            if (command == "real")
            {
                clock.FrozenUtc = null;
                Console.WriteLine("ok real");
            }
            else if (command.StartsWith("at ", StringComparison.Ordinal)
                     && DateTime.TryParseExact(command[3..], "yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture,
                         DateTimeStyles.None, out var branchLocal))
            {
                clock.FreezeBranchLocal(branchLocal);
                Console.WriteLine($"ok at {command[3..]}");
            }
            else
            {
                Console.WriteLine("error expected: at yyyy-MM-ddTHH:mm:ss | real | quit");
            }
        }

        return 0;
    }

    /// <summary>The reason this process must not start, or null when every guard holds.</summary>
    public static string? Refusal(string? connection, string? optIn)
    {
        if (optIn != OptInValue)
            return $"Refused: set {OptInVariable}={OptInValue} for an owned disposable fixture stack.";
        if (string.IsNullOrWhiteSpace(connection))
            return "Refused: ConnectionStrings__DefaultConnection is required.";

        var parts = connection.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(part => part.Split('=', 2))
            .Where(pair => pair.Length == 2)
            .ToDictionary(pair => pair[0].Trim(), pair => pair[1].Trim(), StringComparer.OrdinalIgnoreCase);
        parts.TryGetValue("Host", out var host);
        parts.TryGetValue("Database", out var database);
        if (host is not ("127.0.0.1" or "localhost"))
            return "Refused: the fixture host only uses a loopback database.";
        if (database != OwnedDatabase)
            return $"Refused: the fixture host only uses the owned disposable database '{OwnedDatabase}'.";
        return null;
    }
}

/// <summary>The settable instant shared by the host; unset, the clock reads real time.</summary>
public sealed class FixtureClockState
{
    private static readonly TimeZoneInfo BranchZone = TimeZoneInfo.FindSystemTimeZoneById("America/Sao_Paulo");
    private DateTime? _frozenUtc;

    public DateTime? FrozenUtc
    {
        get => _frozenUtc;
        set => _frozenUtc = value is { } instant ? DateTime.SpecifyKind(instant, DateTimeKind.Utc) : null;
    }

    public void FreezeBranchLocal(DateTime branchLocal)
    {
        FrozenUtc = TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(branchLocal, DateTimeKind.Unspecified), BranchZone);
    }
}

/// <summary>Production conversions with <see cref="UtcNow"/> taken from the fixture state when it is frozen.</summary>
public sealed class FixtureBranchClock(FixtureClockState state) : IBranchClock
{
    private readonly BranchClock _production = new();

    public DateTime UtcNow() => state.FrozenUtc ?? _production.UtcNow();
    public DateTime LocalBusinessDateTime(DateTime utcInstant) => _production.LocalBusinessDateTime(utcInstant);
    public DateTime LocalBusinessDate(DateTime utcInstant) => _production.LocalBusinessDate(utcInstant);
    public bool IsSameLocalDay(DateTime localBusinessDate, DateTime utcInstant) => _production.IsSameLocalDay(localBusinessDate, utcInstant);
}

internal sealed class FixtureFactory(FixtureClockState clock, byte[]? googleKey, bool accountExpiryProof = false) : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");
        builder.ConfigureServices(services =>
        {
            services.RemoveAll<IBranchClock>();
            services.AddSingleton(clock);
            services.AddScoped<IBranchClock, FixtureBranchClock>();
            if (accountExpiryProof)
            {
                var options = services.Single(descriptor => descriptor.ServiceType == typeof(AccountSecurityOptions));
                if (options.ImplementationInstance is not AccountSecurityOptions configured)
                    throw new InvalidOperationException("Expected the real account security configuration.");
                services.Replace(ServiceDescriptor.Singleton(configured with
                {
                    ResetLifetime = TimeSpan.FromMinutes(1),
                    InvitationLifetime = TimeSpan.FromMinutes(1),
                }));
            }
            if (googleKey is not null)
            {
                services.RemoveAll<IGoogleIdentityVerifier>();
                services.AddSingleton<IGoogleIdentityVerifier>(new FixtureGoogleVerifier(googleKey));
            }
        });
    }
}
