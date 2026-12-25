using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.Serialization;

[Collection(ServerApiCollection.Name)]
public sealed class UtcResponsePrecisionTest(ServerWebApplicationFactory factory)
{
    [Theory]
    [InlineData(0)]
    [InlineData(6)]
    [InlineData(9)]
    public void Response_ShouldMatchStoredMicroseconds_WithoutChangingInputOrZone(int remainder)
    {
        var options = factory.Services.GetRequiredService<IOptions<Microsoft.AspNetCore.Mvc.JsonOptions>>()
            .Value.JsonSerializerOptions;
        var stored = new DateTime(2026, 12, 20, 0, 42, 1, DateTimeKind.Utc).AddMicroseconds(709611);
        var instant = stored.AddTicks(remainder);
        var local = DateTime.SpecifyKind(instant, DateTimeKind.Unspecified);

        JsonSerializer.Serialize<DateTime?>(instant, options).ShouldBe(JsonSerializer.Serialize(stored));
        JsonSerializer.Serialize(local, options).ShouldBe(JsonSerializer.Serialize(DateTime.SpecifyKind(stored, DateTimeKind.Unspecified)));
        JsonSerializer.Deserialize<DateTime>(JsonSerializer.Serialize(instant), options).ShouldBe(instant);
    }
}
