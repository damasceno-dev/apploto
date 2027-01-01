using server.Application.UseCases.BranchUsers;
using server.Application.UseCases.Invitations;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;
using server.Exceptions;
using server.Exceptions.Exceptions;

namespace server.Application.Services.Security;

public sealed class InvitationWorkflow(
    IBranchUsersRepository memberships,
    IOperatorsRepository operators,
    IOnboardingRepository onboarding,
    ISecurityMailJobRepository mailJobs,
    ISecurityMailSender mailSender,
    ISecurityMailWakeup mailWakeup,
    TimeProvider time,
    AccountSecurityOptions options,
    SecurityMailDeliveryOptions deliveryOptions)
{
    public async Task<BranchUser> Join(Invitation invitation, User user)
    {
        var membership = await memberships.GetByUserIdAndBranchId(user.Id, invitation.BranchId);
        if (membership?.Active == true) throw new ConflictException(ResourcesErrorMessages.INVITATION_MEMBERSHIP_EXISTS);
        var op = await RequireAvailableOperator(invitation.OperatorId, invitation.BranchId);
        if (op is not null && await operators.ExistsActiveLinkedByUserIdAndBranchId(user.Id, invitation.BranchId))
            throw new ConflictException(ResourcesErrorMessages.OPERATOR_USER_ALREADY_LINKED);
        var now = Now();
        if (membership is null)
        {
            membership = new BranchUser { BranchId = invitation.BranchId, UserId = user.Id, Role = invitation.Role, CreatedAt = now };
            await memberships.Add(membership);
        }
        else { membership.Active = true; membership.Role = invitation.Role; }
        if (op is not null) op.UserId = user.Id;
        invitation.Status = InvitationStatus.Accepted;
        invitation.AcceptedByUserId = user.Id;
        invitation.RespondedAt = now;
        await CancelPendingMail(invitation.Id, "CANCELLED", now);
        return membership;
    }

    public async Task<Operator?> RequireAvailableOperator(Guid? id, Guid branchId)
    {
        if (!id.HasValue) return null;
        var op = await operators.GetActiveByIdAndBranchId(id.Value, branchId);
        if (op is null || op.UserId.HasValue)
            throw new ConflictException(ResourcesErrorMessages.INVITATION_OPERATOR_UNAVAILABLE);
        return op;
    }

    /// <summary>
    /// Enqueues a durable invitation delivery job inside the caller's open transaction.
    /// When mail is disabled, marks the invitation <see cref="MailDeliveryStatus.Failed"/> immediately
    /// without queuing background retries so the app behaves identically with mail off.
    /// </summary>
    public async Task<Guid?> QueueDelivery(Invitation invitation, DateTime now, bool supersedeExisting = false)
    {
        if (supersedeExisting)
            await CancelPendingMail(invitation.Id, "SUPERSEDED", now);

        if (!mailSender.IsEnabled)
        {
            invitation.DeliveryStatus = MailDeliveryStatus.Failed;
            return null;
        }

        invitation.DeliveryStatus = MailDeliveryStatus.Pending;
        var job = new SecurityMailJob
        {
            Kind = SecurityMailKind.Invitation,
            InvitationId = invitation.Id,
            InvitationIssueRevision = invitation.IssueRevision,
            ExpiresAt = invitation.ExpiresAt,
            MaxAttempts = deliveryOptions.MaxAttempts,
            NextAttemptAt = now,
            CreatedAt = now,
            PurgeAt = invitation.ExpiresAt.Add(deliveryOptions.FailedRetention)
        };
        await mailJobs.Add(job);
        return job.Id;
    }

    public Task CancelPendingMail(Guid invitationId, string errorCode, DateTime now) =>
        mailJobs.CancelPendingForInvitation(invitationId, errorCode, now, now.Add(deliveryOptions.CompletedRetention));

    public async Task<ResponseInvitationJson> TryDeliverAndRead(Guid invitationId, Guid branchId, Guid? jobId)
    {
        if (jobId.HasValue)
            await mailWakeup.TryDeliverNow(jobId.Value);
        var current = await onboarding.GetInvitationAsNoTracking(invitationId, branchId) ?? throw NotFound();
        return Map(current);
    }

    public Task TryDeliverNow(Guid? jobId) =>
        jobId.HasValue ? mailWakeup.TryDeliverNow(jobId.Value) : Task.CompletedTask;

    public async Task<Invitation> FindCapability(string token) => await onboarding.GetInvitationByHash(SecurityRules.Hash(token)) ?? throw InvalidToken();
    public void RequirePending(Invitation invitation)
    {
        if (invitation.Status != InvitationStatus.Pending || invitation.ExpiresAt <= Now()) throw InvalidToken();
    }
    public static void ValidateToken(RequestInvitationTokenJson request) => SecurityValidation.Validate(new InvitationTokenFluentValidation(), request);
    public static void EnsureRole(BranchUser actor, Role role)
    {
        if (!BranchUserPermissionRules.CanAssignRole(actor.Role, role)) throw new TokenWithoutPermissionException(ResourcesErrorMessages.TOKEN_WITHOUT_PERMISSION);
    }
    public TimeSpan InvitationLifetime => options.InvitationLifetime;
    public DateTime Now() => time.GetUtcNow().UtcDateTime;
    public static ConflictException InvalidToken() => new(ResourcesErrorMessages.SECURITY_TOKEN_INVALID);
    public static NotFoundException NotFound() => new(ResourcesErrorMessages.INVITATION_NOT_FOUND);
    public ResponseInvitationJson Map(Invitation i, DateTime? snapshotUtc = null) => new()
    {
        RecipientErased = i.Email == Invitation.ErasedRecipient,
        Id = i.Id, Email = i.Email, Role = i.Role, OperatorId = i.OperatorId,
        Status = i.Status == InvitationStatus.Pending && i.ExpiresAt <= (snapshotUtc ?? Now()) ? InvitationStatus.Expired : i.Status,
        ExpiresAt = i.ExpiresAt, DeliveryStatus = i.DeliveryStatus, CancelledAt = i.CancelledAt, CancelledByUserId = i.CancelledByUserId,
        IssueRevision = i.IssueRevision
    };
}
