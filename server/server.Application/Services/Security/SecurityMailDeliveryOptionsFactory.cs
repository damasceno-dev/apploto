using System.Globalization;
using server.Domain.Models;

namespace server.Application.Services.Security;

public static class SecurityMailDeliveryOptionsFactory
{
    public static SecurityMailDeliveryOptions Create(
        string? maxAttempts,
        string? baseRetryDelaySeconds,
        string? maxRetryDelaySeconds,
        string? pollIntervalMs,
        string? leaseDurationSeconds,
        string? deletionConfirmationRetentionMinutes,
        string? completedRetentionHours,
        string? failedRetentionHours,
        string? cleanupSweepIntervalMinutes,
        string? cleanupBatchSize,
        string? degradedPendingAgeSeconds,
        string? degradedFailureWindowHours = null)
    {
        var attempts = Bounded(maxAttempts, 6, 1, 20, "SecurityMailDelivery:MaxAttempts");
        var baseDelay = Bounded(baseRetryDelaySeconds, 5, 1, 300, "SecurityMailDelivery:BaseRetryDelaySeconds");
        var maxDelay = Bounded(maxRetryDelaySeconds, 300, baseDelay, 3600, "SecurityMailDelivery:MaxRetryDelaySeconds");
        var pollMs = Bounded(pollIntervalMs, 1000, 50, 60000, "SecurityMailDelivery:PollIntervalMs");
        var leaseSeconds = Bounded(leaseDurationSeconds, 60, 10, 600, "SecurityMailDelivery:LeaseDurationSeconds");
        var deletionRetention = Bounded(deletionConfirmationRetentionMinutes, 60, 5, 1440, "SecurityMailDelivery:DeletionConfirmationRetentionMinutes");
        var completedHours = Bounded(completedRetentionHours, 24, 1, 720, "SecurityMailDelivery:CompletedRetentionHours");
        var failedHours = Bounded(failedRetentionHours, 168, 1, 720, "SecurityMailDelivery:FailedRetentionHours");
        var sweepMinutes = Bounded(cleanupSweepIntervalMinutes, 15, 1, 1440, "SecurityMailDelivery:CleanupSweepIntervalMinutes");
        var batchSize = Bounded(cleanupBatchSize, 500, 1, 5000, "SecurityMailDelivery:CleanupBatchSize");
        var degradedAge = Bounded(degradedPendingAgeSeconds, 120, 10, 3600, "SecurityMailDelivery:DegradedPendingAgeSeconds");
        var defaultFailureWindow = Math.Min(24, failedHours);
        var degradedFailureWindow = Bounded(degradedFailureWindowHours, defaultFailureWindow, 1, failedHours, "SecurityMailDelivery:DegradedFailureWindowHours");

        return new SecurityMailDeliveryOptions(
            MaxAttempts: attempts,
            BaseRetryDelay: TimeSpan.FromSeconds(baseDelay),
            MaxRetryDelay: TimeSpan.FromSeconds(maxDelay),
            PollInterval: TimeSpan.FromMilliseconds(pollMs),
            LeaseDuration: TimeSpan.FromSeconds(leaseSeconds),
            DeletionConfirmationRetention: TimeSpan.FromMinutes(deletionRetention),
            CompletedRetention: TimeSpan.FromHours(completedHours),
            FailedRetention: TimeSpan.FromHours(failedHours),
            CleanupSweepInterval: TimeSpan.FromMinutes(sweepMinutes),
            CleanupBatchSize: batchSize,
            DegradedPendingAge: TimeSpan.FromSeconds(degradedAge),
            DegradedFailureWindow: TimeSpan.FromHours(degradedFailureWindow));
    }

    private static int Bounded(string? raw, int fallback, int min, int max, string name)
    {
        if (string.IsNullOrWhiteSpace(raw)) return fallback;
        if (!int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) || value < min || value > max)
            throw new InvalidOperationException($"{name} must be an integer between {min} and {max}.");
        return value;
    }
}
