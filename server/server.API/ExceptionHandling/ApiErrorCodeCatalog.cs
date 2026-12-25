using System.Collections.Frozen;
using server.Communication.Responses;
using server.Exceptions;

namespace server.ExceptionHandling;

/// <summary>
/// Maps the server message of a coded refusal to its <see cref="ApiErrorCode"/> (§6.15). A member's code names the
/// resource key of its message; <see cref="Aliases"/> lists the codes that stand for more than one key. Every message
/// belongs to at most one code, so the mapping never guesses (pinned by <c>ApiErrorCodeCatalogTest</c>).
/// </summary>
public static class ApiErrorCodeCatalog
{
    /// <summary>Codes whose refusal is written with more than one resource key, all with the same meaning.</summary>
    public static readonly IReadOnlyDictionary<ApiErrorCode, string[]> Aliases = new Dictionary<ApiErrorCode, string[]>
    {
        [ApiErrorCode.SESSION_CONFIRMATION_STALE] = ["SESSION_CONFIRMATION_TOKEN_STALE", "SESSION_CONFIRMATION_REVISION_STALE"],
    };

    private static readonly Lazy<FrozenDictionary<string, ApiErrorCode>> ByMessage = new(Build);

    /// <summary>The resource keys a code stands for.</summary>
    public static IReadOnlyList<string> KeysOf(ApiErrorCode code) =>
        Aliases.TryGetValue(code, out var keys) ? keys : [code.ToString()];

    /// <summary>The code of a one-message refusal whose message is coded; null otherwise.</summary>
    public static ApiErrorCode? Resolve(IReadOnlyList<string> messages) =>
        messages.Count == 1 && ByMessage.Value.TryGetValue(messages[0], out var code) ? code : null;

    private static FrozenDictionary<string, ApiErrorCode> Build()
    {
        var map = new Dictionary<string, ApiErrorCode>(StringComparer.Ordinal);
        foreach (var code in Enum.GetValues<ApiErrorCode>())
        {
            foreach (var key in KeysOf(code))
            {
                var message = ResourcesErrorMessages.ResourceManager.GetString(key, ResourcesErrorMessages.Culture)
                    ?? throw new InvalidOperationException($"Error code {code} names the missing resource key {key}.");
                if (map.TryGetValue(message, out var existing) && existing != code)
                    throw new InvalidOperationException($"Error codes {existing} and {code} share one message.");
                map[message] = code;
            }
        }

        return map.ToFrozenDictionary(StringComparer.Ordinal);
    }
}
