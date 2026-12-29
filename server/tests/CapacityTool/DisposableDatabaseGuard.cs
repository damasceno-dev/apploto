using System.Net;
using Npgsql;

namespace server.CapacityTool;

/// <summary>
/// Refuses to run the synthetic data generator outside a local, disposable PostgreSQL database.
/// </summary>
public static class DisposableDatabaseGuard
{
    private static readonly string[] ForbiddenDatabaseFragments =
    [
        "prod",
        "production",
        "staging",
        "live",
        "customer",
        "real",
        "master",
        "main"
    ];

    private static readonly string[] AllowedDatabasePrefixes =
    [
        "loto_capacity",
        "loto_bench",
        "loto_synth",
        "loto_test",
        "loto_demo",
        "loto_ci"
    ];

    public static NpgsqlConnectionStringBuilder Validate(
        string connectionString,
        bool allowDisposableSeed,
        string? aspNetCoreEnvironment = null,
        string? dotnetEnvironment = null)
    {
        if (!allowDisposableSeed)
        {
            throw new InvalidOperationException(
                "Refusing to generate synthetic data: pass --allow-disposable-seed explicitly.");
        }

        var env1 = aspNetCoreEnvironment ?? Environment.GetEnvironmentVariable("ASPNETCORE_ENVIRONMENT");
        var env2 = dotnetEnvironment ?? Environment.GetEnvironmentVariable("DOTNET_ENVIRONMENT");
        if (IsHostedEnvironment(env1) || IsHostedEnvironment(env2))
        {
            throw new InvalidOperationException(
                $"Refusing to generate synthetic data in hosted environment ({env1 ?? env2}).");
        }

        if (string.IsNullOrWhiteSpace(connectionString))
        {
            throw new InvalidOperationException("Refusing to generate synthetic data: empty connection string.");
        }

        NpgsqlConnectionStringBuilder builder;
        try
        {
            builder = new NpgsqlConnectionStringBuilder(connectionString);
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException($"Invalid PostgreSQL connection string: {ex.Message}", ex);
        }

        if (string.IsNullOrWhiteSpace(builder.Host))
        {
            throw new InvalidOperationException("Refusing to generate synthetic data: Host is required.");
        }

        foreach (var rawHost in builder.Host.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (!IsLoopbackHost(rawHost))
            {
                throw new InvalidOperationException(
                    $"Refusing to generate synthetic data on non-local host '{rawHost}'. Only localhost/127.0.0.1/::1 are allowed.");
            }
        }

        var database = builder.Database?.Trim();
        if (string.IsNullOrWhiteSpace(database))
        {
            throw new InvalidOperationException("Refusing to generate synthetic data: Database name is required.");
        }

        if (database.Equals("postgres", StringComparison.OrdinalIgnoreCase)
            || database.Equals("template0", StringComparison.OrdinalIgnoreCase)
            || database.Equals("template1", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException(
                $"Refusing to generate synthetic data in system database '{database}'.");
        }

        foreach (var fragment in ForbiddenDatabaseFragments)
        {
            if (database.Contains(fragment, StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException(
                    $"Refusing to generate synthetic data in database '{database}' (matches forbidden token '{fragment}').");
            }
        }

        var allowed = AllowedDatabasePrefixes.Any(prefix =>
            database.Equals(prefix, StringComparison.OrdinalIgnoreCase)
            || database.StartsWith(prefix + "_", StringComparison.OrdinalIgnoreCase)
            || database.StartsWith(prefix + "-", StringComparison.OrdinalIgnoreCase));

        if (!allowed)
        {
            throw new InvalidOperationException(
                $"Refusing to generate synthetic data in database '{database}'. Name must start with loto_capacity/loto_bench/loto_synth/loto_test/loto_demo/loto_ci.");
        }

        return builder;
    }

    private static bool IsHostedEnvironment(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return false;
        return value.Equals("Production", StringComparison.OrdinalIgnoreCase)
            || value.Equals("Staging", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsLoopbackHost(string host)
    {
        if (host.Equals("localhost", StringComparison.OrdinalIgnoreCase))
            return true;

        // Inside a local Linux Testcontainers-in-Docker runner on Docker Desktop, sibling Testcontainers
        // bind to host.docker.internal via TESTCONTAINERS_HOST_OVERRIDE; never allowed outside /.dockerenv.
        if (host.Equals("host.docker.internal", StringComparison.OrdinalIgnoreCase)
            && File.Exists("/.dockerenv")
            && string.Equals(
                Environment.GetEnvironmentVariable("TESTCONTAINERS_HOST_OVERRIDE"),
                "host.docker.internal",
                StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        var trimmed = host.Trim('[', ']');
        return IPAddress.TryParse(trimmed, out var ip) && IPAddress.IsLoopback(ip);
    }
}
