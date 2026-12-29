using server.Domain.Entities.Enums;

namespace server.Domain.Entities;

public class Invitation : EntityBase
{
    public const string ErasedRecipient = "Conta excluída";
    public Guid BranchId { get; init; }
    public Branch Branch { get; init; } = null!;
    public string Email { get; init; } = string.Empty;
    public Role Role { get; init; }
    public Guid? OperatorId { get; set; }
    public Operator? Operator { get; init; }
    public string TokenHash { get; set; } = string.Empty;
    public DateTime ExpiresAt { get; set; }
    public InvitationStatus Status { get; set; }
    public Guid IssuedByUserId { get; init; }
    public Guid? AcceptedByUserId { get; set; }
    public DateTime? RespondedAt { get; set; }
    public MailDeliveryStatus DeliveryStatus { get; set; }
    /// <summary>
    /// When a Manager/Admin cancelled the invitation; set once, with <see cref="CancelledByUserId"/>. A cancelled
    /// invitation is stored as <see cref="InvitationStatus.Expired"/>: it can no longer be used, and the stamp says why.
    /// </summary>
    public DateTime? CancelledAt { get; set; }
    public Guid? CancelledByUserId { get; set; }
    /// <summary>
    /// Non-secret issuance revision: 1 when issued, incremented by every reissue (branch or platform owner). A client
    /// that confirms a decision about the link it showed sends this value back, so a link replaced since is never
    /// acted on blindly (cancel answers <c>INVITATION_CHANGED</c>).
    /// </summary>
    public int IssueRevision { get; set; } = 1;
}
