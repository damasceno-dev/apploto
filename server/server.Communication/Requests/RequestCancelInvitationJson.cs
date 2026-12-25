namespace server.Communication.Requests;

/// <summary>
/// Optional body of <c>POST /invitation/{id}/cancel</c>. <see cref="IssueRevision"/> is the revision of the invitation the
/// person saw when deciding; when sent and the invitation has been reissued since, the cancel is refused
/// (<c>INVITATION_CHANGED</c>) and the new link stays usable. Omitted (older clients), only a reissue that commits while
/// the cancel waits is detected.
/// </summary>
public sealed class RequestCancelInvitationJson
{
    public int? IssueRevision { get; init; }
}
