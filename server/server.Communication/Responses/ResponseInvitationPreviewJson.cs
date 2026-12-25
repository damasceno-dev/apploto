using server.Domain.Entities.Enums;

namespace server.Communication.Responses;

public class ResponseInvitationPreviewJson
{
    /// <summary>The invited branch: names are not unique, so a client matches memberships by this id.</summary>
    public Guid BranchId { get; init; }
    public string BranchName { get; init; } = string.Empty;
    public Role Role { get; init; }
    public DateTime ExpiresAt { get; init; }
    public string? OperatorName { get; init; }
}
