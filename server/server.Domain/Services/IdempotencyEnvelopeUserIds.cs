using System.Text;
using System.Text.Json;

namespace server.Domain.Services;

/// <summary>
/// Extracts distinct user identifiers referenced by the redactable actor/custodian JSON fields
/// inside a persisted idempotency response envelope. Uses a forward-only <see cref="Utf8JsonReader"/>
/// with no size cap so multi-megabyte GoLive responses are indexed without PostgreSQL tsvector limits.
/// </summary>
public static class IdempotencyEnvelopeUserIds
{
    private static readonly string[] RedactableIdFields =
    [
        "openedByUserId",
        "recordedByUserId",
        "submittedByUserId",
        "approvedByUserId",
        "conferredByUserId",
        "actorUserId"
    ];

    public static Guid[] Extract(string? responseEnvelope)
    {
        if (string.IsNullOrWhiteSpace(responseEnvelope))
            return [];

        HashSet<Guid>? ids = null;
        try
        {
            var bytes = Encoding.UTF8.GetBytes(responseEnvelope);
            var reader = new Utf8JsonReader(bytes);
            while (reader.Read())
            {
                if (reader.TokenType != JsonTokenType.PropertyName) continue;
                if (!IsRedactableIdField(ref reader)) continue;
                if (!reader.Read()) break;
                if (reader.TokenType == JsonTokenType.String && reader.TryGetGuid(out var id) && id != Guid.Empty)
                {
                    ids ??= [];
                    ids.Add(id);
                }
            }
        }
        catch (JsonException)
        {
            return [];
        }

        if (ids is null || ids.Count == 0)
            return [];

        var result = ids.ToArray();
        Array.Sort(result);
        return result;
    }

    private static bool IsRedactableIdField(ref Utf8JsonReader reader)
    {
        foreach (var field in RedactableIdFields)
        {
            if (reader.ValueTextEquals(field))
                return true;
        }
        return false;
    }
}
