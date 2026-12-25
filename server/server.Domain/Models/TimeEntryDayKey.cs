namespace server.Domain.Models;

/// <summary>The employee day a time-entry write belongs to: the key of the per-day writer lock.</summary>
public sealed record TimeEntryDayKey(Guid OperatorId, DateTime Date);
