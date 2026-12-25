namespace server.Application.Services.Transactions;

public sealed class BranchClock : IBranchClock
{
    /// <summary>The IANA zone every branch-local date and time is computed in (published on GET /branch/current).</summary>
    public const string TimeZoneId = "America/Sao_Paulo";

    private static readonly TimeZoneInfo BranchTimeZone =
        TimeZoneInfo.FindSystemTimeZoneById(TimeZoneId);

    public DateTime UtcNow()
    {
        return DateTime.UtcNow;
    }

    public DateTime LocalBusinessDateTime(DateTime utcInstant)
    {
        // Replace the MVP fixed business timezone with branch-level timezone configuration. (to do)
        var normalizedUtcInstant = utcInstant.Kind == DateTimeKind.Utc
            ? utcInstant
            : DateTime.SpecifyKind(utcInstant, DateTimeKind.Utc);

        var branchLocalDateTime = TimeZoneInfo.ConvertTimeFromUtc(normalizedUtcInstant, BranchTimeZone);
        return DateTime.SpecifyKind(branchLocalDateTime, DateTimeKind.Unspecified);
    }

    public DateTime LocalBusinessDate(DateTime utcInstant)
    {
        return LocalBusinessDateTime(utcInstant).Date;
    }

    public bool IsSameLocalDay(DateTime localBusinessDate, DateTime utcInstant)
    {
        return localBusinessDate.Date == LocalBusinessDate(utcInstant);
    }
}
