using Microsoft.AspNetCore.OpenApi;
using Microsoft.OpenApi;
using server.Application.Services.Idempotency;
using server.Headers;

namespace server.OpenApi;

internal sealed class FinancialHeadersOpenApiOperationTransformer : IOpenApiOperationTransformer
{
    public Task TransformAsync(
        OpenApiOperation operation,
        OpenApiOperationTransformerContext context,
        CancellationToken cancellationToken)
    {
        foreach (var parameter in operation.Parameters?.OfType<OpenApiParameter>() ?? [])
        {
            switch (parameter.Name)
            {
                case FinancialCommandIdempotency.HeaderName:
                    parameter.Required = true;
                    parameter.Description =
                        "Required printable-ASCII idempotency key, scoped by endpoint, authenticated branch, and user.";
                    break;
                case EntityTagHeader.IfMatchName:
                    var optionalTimeEntryIfMatch =
                        context.Description.RelativePath?.Split('?', 2)[0]
                            .StartsWith("timeentry", StringComparison.Ordinal) == true;
                    parameter.Required = !optionalTimeEntryIfMatch;
                    parameter.Description = optionalTimeEntryIfMatch
                        ? "Optional strong ETag containing the quoted decimal PostgreSQL xmin value (for example \"123\"). When supplied, the write fails with 409 Conflict if the entry changed since it was read."
                        : "Required strong ETag containing the quoted decimal PostgreSQL xmin value (for example \"123\").";
                    break;
            }
        }

        if (ReturnsVersionedAggregate(context.Description.RelativePath, context.Description.HttpMethod) is false) return Task.CompletedTask;
        foreach (var (statusCode, responseValue) in operation.Responses ?? [])
        {
            if (statusCode is not ("200" or "201") || responseValue is not OpenApiResponse response)
                continue;

            response.Headers ??= new Dictionary<string, IOpenApiHeader>();
            response.Headers["ETag"] = new OpenApiHeader
            {
                Description = "Strong ETag containing the quoted decimal PostgreSQL xmin value.",
                Schema = new OpenApiSchema { Type = JsonSchemaType.String }
            };
        }

        return Task.CompletedTask;
    }

    private static bool ReturnsVersionedAggregate(string? relativePath, string? method)
    {
        if (relativePath is null || method is not ("GET" or "POST" or "PUT" or "DELETE"))
            return false;

        var path = relativePath.Split('?', 2)[0];
        // The only DELETE that answers with a versioned aggregate: removing a segment returns its parent entry.
        if (method == "DELETE")
            return path == "timeentry/segment/{segmentId}";
        if (path.StartsWith("people/", StringComparison.Ordinal) && (method == "POST" || path.Contains("{id}") )) return true;
        return path switch
        {
            "go-live/openings" or "go-live/openings/{id}/cancel" or "go-live/openings/{id}/amend" => method == "POST",
            "setting" or "setting/lock-month" => true,
            "timeentry" => method == "PUT",
            "timeentry/{timeEntryId}" => method == "GET",
            "timeentry/{timeEntryId}/segment" => method == "POST",
            "timeentry/segment/{segmentId}" => method == "PUT",
            "session/start" or "session/declare" or "session/opening-count" => method == "POST",
            "session/handover/{handoverId}/accept" or
                "session/handover/{handoverId}/dispute" or
                "session/handover/{handoverId}/withdraw" or
                "session/opening-discrepancy/{discrepancyId}/attribution" => method == "POST",
            "transaction" or "transaction/installment" or "transaction/fiado-payment" or "transaction/safe-deposit" => method == "POST",
            "transaction/{transactionId}" or
                "transaction/{transactionId}/finalize" or
                "transaction/{transactionId}/cancel" => true,
            // The review-event history returns no versioned session, so it carries no ETag; neither does the multi-session
            // approve-day batch, which names each session's version in its body.
            _ => path.StartsWith("session/{sessionId}", StringComparison.Ordinal) &&
                 path is not "session/{sessionId}/history"
        };
    }
}
