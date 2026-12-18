using System.Text;
using System.Text.Json;

namespace server.Observability;

public sealed record ErrorTrackingOptions(string? Dsn, string Environment, string Release)
{
    public bool IsEnabled => !string.IsNullOrWhiteSpace(Dsn);
}

public interface IErrorTracker
{
    bool IsEnabled { get; }
    void CaptureException(Exception exception, HttpContext httpContext);
}

/// <summary>
/// Sentry-compatible error-tracking hook. Stays completely disabled (zero outbound traffic)
/// when <c>ErrorTracking:Dsn</c> is empty. When configured, dispatches a redacted event payload
/// asynchronously without ever blocking or failing the HTTP response.
/// </summary>
public sealed class SentryErrorTracker(
    ErrorTrackingOptions options,
    IHttpClientFactory httpClientFactory,
    ILogger<SentryErrorTracker> logger) : IErrorTracker
{
    public const string HttpClientName = "ErrorTracking";

    public bool IsEnabled => options.IsEnabled;

    public void CaptureException(Exception exception, HttpContext httpContext)
    {
        if (!IsEnabled)
            return;

        if (!TryParseDsn(options.Dsn!, out var storeUri, out var publicKey))
        {
            logger.LogWarning("ErrorTracking:Dsn is configured but invalid; skipping error capture.");
            return;
        }

        var payload = BuildRedactedPayload(exception, httpContext, options);
        _ = SendAsync(storeUri, publicKey, payload);
    }

    internal static string BuildRedactedPayload(
        Exception exception,
        HttpContext httpContext,
        ErrorTrackingOptions options)
    {
        var eventObj = new
        {
            event_id = Guid.NewGuid().ToString("N"),
            timestamp = DateTimeOffset.UtcNow.ToString("O"),
            platform = "csharp",
            level = "error",
            environment = options.Environment,
            release = options.Release,
            tags = new Dictionary<string, string>
            {
                ["request_id"] = SensitiveDataRedactor.Redact(httpContext.TraceIdentifier),
                ["http_method"] = httpContext.Request.Method,
                ["http_path"] = SensitiveDataRedactor.Redact(httpContext.Request.Path.Value ?? "/"),
            },
            exception = new
            {
                values = new[]
                {
                    new
                    {
                        type = exception.GetType().FullName ?? exception.GetType().Name,
                        value = SensitiveDataRedactor.Redact(exception.Message),
                    }
                }
            }
        };

        return JsonSerializer.Serialize(eventObj);
    }

    internal static bool TryParseDsn(string dsn, out Uri storeUri, out string publicKey)
    {
        storeUri = null!;
        publicKey = string.Empty;

        if (!Uri.TryCreate(dsn, UriKind.Absolute, out var uri))
            return false;

        if (string.IsNullOrWhiteSpace(uri.UserInfo))
            return false;

        var projectId = uri.AbsolutePath.Trim('/');
        if (string.IsNullOrWhiteSpace(projectId))
            return false;

        publicKey = uri.UserInfo.Split(':')[0];
        var portPart = uri.IsDefaultPort ? string.Empty : $":{uri.Port}";
        storeUri = new Uri($"{uri.Scheme}://{uri.Host}{portPart}/api/{projectId}/store/");
        return true;
    }

    private async Task SendAsync(Uri storeUri, string publicKey, string payload)
    {
        try
        {
            using var client = httpClientFactory.CreateClient(HttpClientName);
            using var request = new HttpRequestMessage(HttpMethod.Post, storeUri)
            {
                Content = new StringContent(payload, Encoding.UTF8, "application/json")
            };
            request.Headers.Add("X-Sentry-Auth", $"Sentry sentry_version=7, sentry_key={publicKey}, sentry_client=loto-api/1.0");
            using var response = await client.SendAsync(request);
        }
        catch (Exception ex)
        {
            logger.LogWarning("ErrorTracking dispatch failed: {Reason}", ex.GetType().Name);
        }
    }
}
