using server.Application.Services.Security;
using server.Application.UseCases.BranchUsers;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Exceptions;
using server.Exceptions.Exceptions;

namespace server.Application.UseCases.Invitations.Cancel;

/// <summary>
/// Cancels an invitation the caller may send (same role matrix as Issue/Reissue; an invitation outside it is not
/// found). It runs under the invitation's branch + e-mail coordination — the same keys accept, register, Google
/// sign-in and reissue take — so exactly one of them wins. Its link answers like any unusable link from then on.
/// Repeating it returns the recorded cancellation unchanged; an accepted invitation cannot be cancelled. The optional
/// <c>IssueRevision</c> names the issuance the caller decided on; a later reissue makes the cancel <c>INVITATION_CHANGED</c>. A cancelled
/// invitation reads as Expired with <c>CancelledAt</c>/<c>CancelledByUserId</c> set.
/// </summary>
public sealed class CancelInvitationUseCase(
    IAuthenticationService authentication,
    IBranchUsersRepository memberships,
    IOnboardingRepository onboarding,
    ISecurityCoordination coordination,
    IUnitOfWork unitOfWork,
    InvitationWorkflow workflow)
{
    public async Task<ResponseInvitationJson> Execute(Guid id, RequestCancelInvitationJson? request = null)
    {
        var actor = await authentication.GetAuthenticatedBranchUser();
        var candidate = await onboarding.GetInvitation(id, actor.BranchId) ?? throw InvitationWorkflow.NotFound();
        // What the caller decided on: a reissue that commits while this cancel waits replaces the capability, and
        // then that reissue is the command that won (review round 1).
        var decidedIssueRevision = candidate.IssueRevision;
        var decidedCancelledAt = candidate.CancelledAt;
        await using var scope = await SecurityRules.Acquire(coordination, SecurityRules.BranchKey(actor.BranchId), SecurityRules.EmailKey(candidate.Email));
        actor = await SecurityRules.FreshActor(memberships, actor);
        var invitation = await onboarding.GetInvitation(id, actor.BranchId) ?? throw InvitationWorkflow.NotFound();
        if (!BranchUserPermissionRules.CanAssignRole(actor.Role, invitation.Role)) throw InvitationWorkflow.NotFound();
        if (invitation.CancelledAt is not null)
            return workflow.Map(invitation);
        if (invitation.Status == InvitationStatus.Accepted)
            throw new ConflictException(ResourcesErrorMessages.INVITATION_ALREADY_ACCEPTED);
        if (decidedCancelledAt is null && invitation.IssueRevision != decidedIssueRevision)
            throw new ConflictException(ResourcesErrorMessages.INVITATION_CHANGED);
        // The revision the person saw (review round 2): a confirmation left open while the link was reissued must not
        // revoke a link its sender never saw, even when the reissue committed before this request arrived.
        if (request?.IssueRevision is { } seen && seen != invitation.IssueRevision)
            throw new ConflictException(ResourcesErrorMessages.INVITATION_CHANGED);
        // Only a pending, unexpired invitation is cancelled (owner decision); declined or expired ones keep their state.
        if (invitation.Status != InvitationStatus.Pending || invitation.ExpiresAt <= workflow.Now())
            throw new ConflictException(ResourcesErrorMessages.INVITATION_NOT_PENDING);
        // Stored as Expired: every capability path (preview, accept, register, Google, decline) already refuses it
        // exactly like any unusable link, and the stamp below tells the branch it was cancelled.
        var now = workflow.Now();
        invitation.Status = InvitationStatus.Expired;
        invitation.CancelledAt = now;
        invitation.CancelledByUserId = actor.UserId;
        await workflow.CancelPendingMail(invitation.Id, "CANCELLED", now);
        await unitOfWork.Commit();
        await scope.Complete();
        return workflow.Map(invitation);
    }
}
