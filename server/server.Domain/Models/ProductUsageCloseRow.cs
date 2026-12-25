using server.Domain.Entities.Enums;

namespace server.Domain.Models;

/// <summary>An unapproved close that holds a saved count for one product (gap AA deactivation warning).</summary>
public sealed record ProductUsageCloseRow(Guid DailyCloseId, DateTime Date, Guid AccountId, string AccountName, DailyCloseStatus Status, decimal Value);
