using System.Diagnostics;
using System.Text.RegularExpressions;

namespace server.Observability;

/// <summary>
/// Propagates or generates <c>X-Request-Id</c>, attaches it to the structured logging scope,
/// and logs request completion without query strings, cookies, or credential headers.
/// </summary>
public sealed partial class RequestCorrelationMiddleware(RequestDelegate next, ILogger<RequestCorrelationMiddleware> logger)
{
    public const string HeaderName = "X-Request-Id";

    public async Task InvokeAsync(HttpContext context)
    {
        var incoming = context.Request.Headers[HeaderName].FirstOrDefault();
        var requestId = IsSafeRequestId(incoming)
            ? incoming!
            : Activity.Current?.Id ?? context.TraceIdentifier;

        context.TraceIdentifier = requestId;
        context.Response.OnStarting(() =>
        {
            context.Response.Headers[HeaderName] = requestId;
            return Task.CompletedTask;
        });

        var startedAt = Stopwatch.GetTimestamp();
        using var scope = logger.BeginScope(new Dictionary<string, object> { ["RequestId"] = requestId });
        try
        {
            await next(context);
        }
        finally
        {
            var elapsedMs = Stopwatch.GetElapsedTime(startedAt).TotalMilliseconds;
            logger.LogInformation(
                "HTTP {Method} {Path} responded {StatusCode} in {ElapsedMs:0.0}ms",
                context.Request.Method,
                context.Request.Path.Value ?? "/",
                context.Response.StatusCode,
                elapsedMs);
        }
    }

    private static bool IsSafeRequestId(string? value) =>
        !string.IsNullOrWhiteSpace(value)
        && value.Length <= 64
        && SafeRequestIdRegex().IsMatch(value);

    [GeneratedRegex(@"^[A-Za-z0-9._-]+$")]
    private static partial Regex SafeRequestIdRegex();
}
