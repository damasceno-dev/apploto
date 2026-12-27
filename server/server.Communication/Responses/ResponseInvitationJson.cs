using server.Domain.Entities.Enums;

namespace server.Communication.Responses;

public class ResponseInvitationJson
{
    public bool? RecipientErased { get; init; }
    public Guid Id { get; init; }
    public string Email { get; init; } = string.Empty;
    public Role Role { get; init; }
    public Guid? OperatorId { get; init; }
    public InvitationStatus Status { get; init; }
    public DateTime ExpiresAt { get; init; }
    public MailDeliveryStatus DeliveryStatus { get; init; }
    /// <summary>Set when a Manager/Admin cancelled it; a cancelled invitation reads as <c>Expired</c>.</summary>
    public DateTime? CancelledAt { get; init; }
    public Guid? CancelledByUserId { get; init; }
    /// <summary>Issuance revision (1, then +1 per reissue); send it back on cancel to act only on the link shown.</summary>
    public int? IssueRevision { get; init; }
}
