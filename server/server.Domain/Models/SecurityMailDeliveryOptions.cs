namespace server.Domain.Models;

public sealed record SecurityMailDeliveryOptions(
    int MaxAttempts,
    TimeSpan BaseRetryDelay,
    TimeSpan MaxRetryDelay,
    TimeSpan PollInterval,
    TimeSpan LeaseDuration,
    TimeSpan DeletionConfirmationRetention,
    TimeSpan CompletedRetention,
    TimeSpan FailedRetention,
    TimeSpan CleanupSweepInterval,
    int CleanupBatchSize,
    TimeSpan DegradedPendingAge,
    TimeSpan DegradedFailureWindow)
{
    public static SecurityMailDeliveryOptions Default { get; } = new(
        MaxAttempts: 6,
        BaseRetryDelay: TimeSpan.FromSeconds(5),
        MaxRetryDelay: TimeSpan.FromSeconds(300),
        PollInterval: TimeSpan.FromSeconds(1),
        LeaseDuration: TimeSpan.FromSeconds(60),
        DeletionConfirmationRetention: TimeSpan.FromMinutes(60),
        CompletedRetention: TimeSpan.FromHours(24),
        FailedRetention: TimeSpan.FromHours(168),
        CleanupSweepInterval: TimeSpan.FromMinutes(15),
        CleanupBatchSize: 500,
        DegradedPendingAge: TimeSpan.FromMinutes(2),
        DegradedFailureWindow: TimeSpan.FromHours(24));

    /// <summary>
    /// Exponential backoff with factor 3 (5s, 15s, 45s, 135s, 300s by default), capped at <see cref="MaxRetryDelay"/>.
    /// </summary>
    public TimeSpan ComputeNextRetryDelay(int completedAttemptCount)
    {
        if (completedAttemptCount <= 1) return BaseRetryDelay;
        var multiplier = 1d;
        for (var i = 1; i < completedAttemptCount; i++)
        {
            multiplier *= 3d;
            if (BaseRetryDelay.TotalMilliseconds * multiplier >= MaxRetryDelay.TotalMilliseconds)
                return MaxRetryDelay;
        }
        return TimeSpan.FromMilliseconds(Math.Min(BaseRetryDelay.TotalMilliseconds * multiplier, MaxRetryDelay.TotalMilliseconds));
    }
}
