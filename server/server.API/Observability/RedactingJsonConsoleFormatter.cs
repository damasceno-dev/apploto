using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Logging.Console;

namespace server.Observability;

/// <summary>
/// Emits single-line structured JSON logs with <c>requestId</c> correlation and redacts
/// sensitive values (CPF, passwords, tokens, capability links, cookies) from every field.
/// </summary>
public sealed class RedactingJsonConsoleFormatter() : ConsoleFormatter(FormatterName)
{
    public const string FormatterName = "loto-redacting-json";

    public override void Write<TState>(
        in LogEntry<TState> logEntry,
        IExternalScopeProvider? scopeProvider,
        TextWriter textWriter)
    {
        var rawMessage = logEntry.Formatter?.Invoke(logEntry.State, logEntry.Exception);
        if (rawMessage is null && logEntry.Exception is null)
            return;

        string? requestId = null;
        Dictionary<string, string>? scopes = null;

        scopeProvider?.ForEachScope((scope, _) =>
        {
            if (scope is IEnumerable<KeyValuePair<string, object>> pairs)
            {
                foreach (var pair in pairs)
                {
                    if (string.Equals(pair.Key, "RequestId", StringComparison.OrdinalIgnoreCase))
                    {
                        // Innermost scope (RequestCorrelationMiddleware's X-Request-Id) overrides the outer framework RequestId.
                        var candidate = SensitiveDataRedactor.Redact(pair.Value?.ToString());
                        if (!string.IsNullOrEmpty(candidate))
                            requestId = candidate;
                        continue;
                    }

                    if (pair.Key == "{OriginalFormat}")
                        continue;

                    scopes ??= new Dictionary<string, string>(StringComparer.Ordinal);
                    scopes[pair.Key] = SensitiveDataRedactor.Redact(pair.Value?.ToString());
                }
            }
            else if (scope is not null)
            {
                scopes ??= new Dictionary<string, string>(StringComparer.Ordinal);
                scopes["scope"] = SensitiveDataRedactor.Redact(scope.ToString());
            }
        }, state: (object?)null);

        using var buffer = new MemoryStream();
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("timestamp", DateTimeOffset.UtcNow.ToString("O"));
            writer.WriteString("level", logEntry.LogLevel.ToString());
            writer.WriteString("category", logEntry.Category);
            writer.WriteNumber("eventId", logEntry.EventId.Id);
            if (!string.IsNullOrEmpty(requestId))
                writer.WriteString("requestId", requestId);
            writer.WriteString("message", SensitiveDataRedactor.Redact(rawMessage));

            if (logEntry.Exception is not null)
                writer.WriteString("exception", SensitiveDataRedactor.Redact(logEntry.Exception.ToString()));

            if (scopes is { Count: > 0 })
            {
                writer.WriteStartObject("scopes");
                foreach (var (key, value) in scopes)
                    writer.WriteString(key, value);
                writer.WriteEndObject();
            }

            writer.WriteEndObject();
        }

        textWriter.WriteLine(System.Text.Encoding.UTF8.GetString(buffer.ToArray()));
    }
}
