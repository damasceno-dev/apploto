using Microsoft.AspNetCore.OpenApi;
using Microsoft.OpenApi;
using server.Communication.Responses;

namespace server.OpenApi;

/// <summary>Documents the stable refusal codes (spec §6.15) on their enum component.</summary>
internal sealed class ApiErrorCodeOpenApiSchemaTransformer : IOpenApiSchemaTransformer
{
    public Task TransformAsync(OpenApiSchema schema, OpenApiSchemaTransformerContext context, CancellationToken cancellationToken)
    {
        var type = Nullable.GetUnderlyingType(context.JsonTypeInfo.Type) ?? context.JsonTypeInfo.Type;
        if (type == typeof(ApiErrorCode))
        {
            schema.Description =
                "Stable code of a refusal a client acts on (spec §6.15). Each value names the server message it identifies; " +
                "the message in errorMessages stays the text shown. Refusals outside this list carry no code, and new values " +
                "may appear: treat an unknown value as no code.";
        }

        return Task.CompletedTask;
    }
}
