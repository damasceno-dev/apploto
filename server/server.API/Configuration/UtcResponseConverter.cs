using System.Text.Json;
using System.Text.Json.Serialization;

namespace server.Configuration;

// PostgreSQL stores whole microseconds. Match its truncation on first delivery as well as replay.
// Both UTC audit timestamps and branch wall times are persisted. Do not convert time zones.
internal sealed class UtcResponseConverter : JsonConverter<DateTime>
{
    public override DateTime Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        => reader.GetDateTime();

    public override void Write(Utf8JsonWriter writer, DateTime value, JsonSerializerOptions options)
        => writer.WriteStringValue(value.AddTicks(-(value.Ticks % TimeSpan.TicksPerMicrosecond)));
}
