using System.Text.Json;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Logging.Console;

namespace server.Observability;

public static class ObservabilityExtensions
{
    public static void AddStructuredLogging(this ILoggingBuilder logging)
    {
        logging.ClearProviders();
        logging.AddConsole(options => options.FormatterName = RedactingJsonConsoleFormatter.FormatterName);
        logging.AddConsoleFormatter<RedactingJsonConsoleFormatter, ConsoleFormatterOptions>();
    }

    public static void AddObservability(this IServiceCollection services, IConfiguration configuration, IHostEnvironment environment)
    {
        services.AddHealthChecks()
            .AddCheck<DatabaseReadinessHealthCheck>("database", tags: ["ready"]);

        var options = new ErrorTrackingOptions(
            Dsn: configuration["ErrorTracking:Dsn"],
            Environment: configuration["ErrorTracking:Environment"] ?? environment.EnvironmentName,
            Release: configuration["ErrorTracking:Release"] ?? "local");

        services.AddSingleton(options);
        services.AddHttpClient(SentryErrorTracker.HttpClientName, client =>
        {
            client.Timeout = TimeSpan.FromSeconds(5);
        });
        services.AddSingleton<IErrorTracker, SentryErrorTracker>();
    }

    public static void MapObservabilityHealthEndpoints(this WebApplication app)
    {
        app.MapHealthChecks("/health/live", new HealthCheckOptions
        {
            Predicate = _ => false,
            ResponseWriter = WriteHealthResponse
        });

        app.MapHealthChecks("/health/ready", new HealthCheckOptions
        {
            Predicate = check => check.Tags.Contains("ready"),
            ResponseWriter = WriteHealthResponse
        });
    }

    internal static Task WriteHealthResponse(HttpContext context, HealthReport report)
    {
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-store";

        // Public health routes reflect only process/database readiness, never security-mail queue
        // state, counts, or timestamps (which could reveal account existence during SMTP outages
        // or bounces). Non-PII security-mail health and counts live exclusively in /app/mail-status.
        var payload = JsonSerializer.Serialize(new
        {
            status = report.Status.ToString(),
            checks = report.Entries.ToDictionary(
                entry => entry.Key,
                entry => entry.Value.Status.ToString())
        });

        return context.Response.WriteAsync(payload);
    }
}
