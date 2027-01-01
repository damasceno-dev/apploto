using server.Domain.Entities;
using server.Domain.Entities.Enums;

namespace server.Domain.Interfaces;

public sealed record SecurityMailSendResult(SecurityMailSendOutcome Outcome, string? ErrorCode = null)
{
    public bool IsSent => Outcome == SecurityMailSendOutcome.Sent;
    public static SecurityMailSendResult Sent() => new(SecurityMailSendOutcome.Sent);
    public static SecurityMailSendResult Disabled() => new(SecurityMailSendOutcome.Disabled, "MAIL_DISABLED");
    public static SecurityMailSendResult Transient(string errorCode) => new(SecurityMailSendOutcome.TransientFailure, errorCode);
    public static SecurityMailSendResult Permanent(string errorCode) => new(SecurityMailSendOutcome.PermanentFailure, errorCode);
    public static SecurityMailSendResult Unknown(string errorCode) => new(SecurityMailSendOutcome.OutcomeUnknown, errorCode);
    public static SecurityMailSendResult Aborted() => new(SecurityMailSendOutcome.Aborted, "JOB_CANCELLED");
}

/// <summary>No protocol/body logging; Sent means SMTP 250 acceptance, not inbox arrival.</summary>
public interface ISecurityMailSender
{
    bool IsEnabled { get; }
    Task<SecurityMailSendResult> Send(string recipient, string subject, string body, CancellationToken ct = default);

    /// <summary>
    /// Submits a message, invoking <paramref name="onBeforeSubmit"/> after connect/TLS/auth succeed
    /// and immediately before SMTP transaction submission. Returning <c>false</c> aborts before
    /// submitting the message (for example, when the job was cancelled while connecting).
    /// </summary>
    async Task<SecurityMailSendResult> Send(
        string recipient,
        string subject,
        string body,
        Func<Task<bool>>? onBeforeSubmit,
        CancellationToken ct = default)
    {
        if (onBeforeSubmit is not null && !await onBeforeSubmit())
            return SecurityMailSendResult.Aborted();
        return await Send(recipient, subject, body, ct);
    }
}

/// <summary>Trusted application link builder for security capability messages.</summary>
public interface ISecurityMailLinkBuilder
{
    string Link(string path, string token);
}

/// <summary>Durable outbox repository committed atomically with the triggering security change.</summary>
public interface ISecurityMailJobRepository
{
    Task Add(SecurityMailJob job);
    Task CancelPendingForUser(Guid userId, SecurityMailKind kind, string errorCode, DateTime utcNow, DateTime purgeAt);
    Task CancelPendingForInvitation(Guid invitationId, string errorCode, DateTime utcNow, DateTime purgeAt);
}

/// <summary>Wakes the durable mail worker after commit or triggers an immediate first attempt.</summary>
public interface ISecurityMailWakeup
{
    void Notify();
    Task TryDeliverNow(Guid jobId, CancellationToken ct = default);
}

/// <summary>Non-PII aggregate snapshot for internal operations and health status evaluation.</summary>
public sealed record SecurityMailHealthSnapshot(
    bool MailEnabled,
    int PendingCount,
    int SendingCount,
    int FailedCount,
    int RecentFailedCount,
    int FailedPasswordResetCount,
    int FailedInvitationCount,
    int FailedAccountDeletionCount,
    DateTime? OldestPendingAtUtc,
    DateTime? LastFailedAtUtc);

/// <summary>Non-PII failed-job summary row for operations CLI output.</summary>
public sealed record SecurityMailFailedJobSummary(
    Guid Id,
    SecurityMailKind Kind,
    int AttemptCount,
    int MaxAttempts,
    string? LastErrorCode,
    DateTime? CompletedAtUtc,
    Guid? InvitationId);

/// <summary>Read-only aggregate diagnostics over durable security mail jobs (never returns addresses or tokens).</summary>
public interface ISecurityMailHealthReader
{
    Task<SecurityMailHealthSnapshot> ReadSnapshot(DateTime? recentFailureSinceUtc = null, CancellationToken ct = default);
    Task<IReadOnlyList<SecurityMailFailedJobSummary>> ListRecentFailed(int limit = 20, CancellationToken ct = default);
}
