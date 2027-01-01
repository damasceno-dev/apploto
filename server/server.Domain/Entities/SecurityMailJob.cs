using server.Domain.Entities.Enums;

namespace server.Domain.Entities;

/// <summary>
/// Durable PostgreSQL outbox record for security e-mails (password recovery, invitations,
/// and account-deletion confirmations). Never stores a password, capability token, link,
/// or message body. <see cref="RecipientEmail"/> is populated only for
/// <see cref="SecurityMailKind.AccountDeletion"/> while pending/sending and is erased
/// immediately upon delivery, failure, cancellation, or retention expiry.
/// </summary>
public class SecurityMailJob : EntityBase
{
    public SecurityMailKind Kind { get; init; }
    public SecurityMailJobStatus Status { get; set; } = SecurityMailJobStatus.Pending;
    public Guid? UserId { get; init; }
    public User? User { get; init; }
    public Guid? InvitationId { get; init; }
    public Invitation? Invitation { get; init; }
    public int? InvitationIssueRevision { get; init; }
    public string? RecipientEmail { get; set; }
    public DateTime ExpiresAt { get; init; }
    public int AttemptCount { get; set; }
    public int MaxAttempts { get; init; }
    public DateTime NextAttemptAt { get; set; }
    public DateTime? LockedUntil { get; set; }
    public string? LockedBy { get; set; }
    public DateTime? DispatchStartedAt { get; set; }
    public DateTime? LastAttemptAt { get; set; }
    public DateTime? CompletedAt { get; set; }
    public DateTime PurgeAt { get; set; }
    public string? LastErrorCode { get; set; }
}
