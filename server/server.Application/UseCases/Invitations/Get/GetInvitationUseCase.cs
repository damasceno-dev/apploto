using server.Application.Services.Security;
using server.Application.UseCases.BranchUsers;
using server.Communication.Responses;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;

namespace server.Application.UseCases.Invitations.Get;

/// <summary>
/// Reads one invitation of the caller's branch, under the list's visibility (a Manager never sees an Admin
/// invitation). A client settles a lost cancel or reissue answer by this read, never by sending again.
/// </summary>
public sealed class GetInvitationUseCase(IAuthenticationService authentication, IOnboardingRepository onboarding, InvitationWorkflow workflow)
{
    public async Task<ResponseInvitationJson> Execute(Guid id)
    {
        var actor = await authentication.GetAuthorizedBranchUser(Role.Admin, Role.Manager);
        var invitation = await onboarding.GetInvitationAsNoTracking(id, actor.BranchId) ?? throw InvitationWorkflow.NotFound();
        if (!BranchUserPermissionRules.CanAssignRole(actor.Role, invitation.Role)) throw InvitationWorkflow.NotFound();
        return workflow.Map(invitation);
    }
}
