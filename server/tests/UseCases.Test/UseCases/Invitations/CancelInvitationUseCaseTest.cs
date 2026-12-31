using NSubstitute;
using server.Application.Services;
using server.Application.Services.Security;
using server.Application.UseCases.Invitations.Cancel;
using server.Application.UseCases.Platform.ListOnboardings;
using server.Communication.Requests;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Exceptions;
using server.Exceptions.Exceptions;
using Shouldly;
using Xunit;

namespace UseCases.Test.UseCases.Invitations;

public sealed class CancelInvitationUseCaseTest
{
    private static readonly DateTimeOffset Now = new(2026, 12, 20, 15, 0, 0, TimeSpan.Zero);

    private static readonly AccountSecurityOptions Options = new(new Uri("https://app.example.invalid/"),
        TimeSpan.FromMinutes(30), TimeSpan.FromHours(72), TimeSpan.FromSeconds(60));

    [Fact]
    public async Task Execute_ShouldCancelUnderTheInvitationsBranchAndEmailKeys_AndRecordActorAndTime()
    {
        var ctx = Create(Role.Manager, Role.Member, InvitationStatus.Pending);

        var response = await ctx.UseCase.Execute(ctx.Invitation.Id);

        response.Status.ShouldBe(InvitationStatus.Expired);
        ctx.Invitation.Status.ShouldBe(InvitationStatus.Expired);
        ctx.Invitation.CancelledAt.ShouldBe(Now.UtcDateTime);
        ctx.Invitation.CancelledByUserId.ShouldBe(ctx.Actor.UserId);
        _ = ctx.Coordination.Received(1).TryAcquire(Arg.Is<string[]>(keys =>
            keys.Contains(SecurityRules.BranchKey(ctx.Actor.BranchId)) && keys.Contains(SecurityRules.EmailKey(ctx.Invitation.Email))));
        await ctx.Onboarding.Received(2).GetInvitation(ctx.Invitation.Id, ctx.Actor.BranchId);
        await ctx.UnitOfWork.Received(1).Commit();
    }

    [Fact]
    public async Task Execute_ShouldReturnTheRecordedCancellation_WhenRepeated()
    {
        var ctx = Create(Role.Admin, Role.Member, InvitationStatus.Expired);
        var earlier = Now.UtcDateTime.AddMinutes(-5);
        var firstActor = Guid.NewGuid();
        ctx.Invitation.CancelledAt = earlier;
        ctx.Invitation.CancelledByUserId = firstActor;

        var response = await ctx.UseCase.Execute(ctx.Invitation.Id);

        response.CancelledAt.ShouldBe(earlier);
        response.CancelledByUserId.ShouldBe(firstActor);
        await ctx.UnitOfWork.DidNotReceive().Commit();
    }

    [Fact]
    public async Task Execute_ShouldHideAnInvitationOutsideTheSendingMatrix()
    {
        var ctx = Create(Role.Manager, Role.Admin, InvitationStatus.Pending);

        await Should.ThrowAsync<NotFoundException>(() => ctx.UseCase.Execute(ctx.Invitation.Id));

        ctx.Invitation.Status.ShouldBe(InvitationStatus.Pending);
        await ctx.UnitOfWork.DidNotReceive().Commit();
    }

    [Fact]
    public async Task Execute_ShouldRefuseAnAcceptedInvitation()
    {
        var ctx = Create(Role.Admin, Role.Member, InvitationStatus.Accepted);

        var exception = await Should.ThrowAsync<ConflictException>(() => ctx.UseCase.Execute(ctx.Invitation.Id));

        exception.Message.ShouldBe(ResourcesErrorMessages.INVITATION_ALREADY_ACCEPTED);
        await ctx.UnitOfWork.DidNotReceive().Commit();
    }

    [Fact]
    public async Task Execute_ShouldRefuseAConfirmationOfAnEarlierIssuance_AndKeepTheInvitation()
    {
        var ctx = Create(Role.Admin, Role.Member, InvitationStatus.Pending);
        ctx.Invitation.IssueRevision = 3;

        var exception = await Should.ThrowAsync<ConflictException>(() =>
            ctx.UseCase.Execute(ctx.Invitation.Id, new RequestCancelInvitationJson { IssueRevision = 2 }));

        exception.Message.ShouldBe(ResourcesErrorMessages.INVITATION_CHANGED);
        ctx.Invitation.Status.ShouldBe(InvitationStatus.Pending);
        ctx.Invitation.CancelledAt.ShouldBeNull();
        await ctx.UnitOfWork.DidNotReceive().Commit();

        await ctx.UseCase.Execute(ctx.Invitation.Id, new RequestCancelInvitationJson { IssueRevision = 3 });
        ctx.Invitation.CancelledAt.ShouldBe(Now.UtcDateTime);
    }

    [Fact]
    public async Task ListOnboardings_ShouldRefuseAnAccountThatIsNoLongerAPlatformOperator()
    {
        var actor = new User { Email = "former-platform@example.invalid", IsPlatformOperator = false };
        var auth = Substitute.For<IAuthenticationService>();
        auth.GetAuthenticatedUser().Returns(actor);
        var security = Substitute.For<IAccountSecurityRepository>();
        security.GetUserForUpdate(actor.Id).Returns(actor);
        var records = Substitute.For<IOperatedOnboardingRepository>();
        var useCase = new ListOperatedOnboardingsUseCase(auth, security, records, Coordination(), TimeProvider.System);

        await Should.ThrowAsync<TokenWithoutPermissionException>(() => useCase.Execute(new RequestListOperatedOnboardingsJson()));

        await records.DidNotReceive().ListNewestFirstAsNoTracking(Arg.Any<int>(), Arg.Any<int>(), Arg.Any<CancellationToken>());
    }

    private static Context Create(Role actorRole, Role invitedRole, InvitationStatus status)
    {
        var branchId = Guid.NewGuid();
        var actorUser = new User { Email = "gestor@example.invalid", Active = true };
        var actor = new BranchUser { Id = Guid.NewGuid(), BranchId = branchId, UserId = actorUser.Id, User = actorUser, Role = actorRole };
        var invitation = new Invitation
        {
            Id = Guid.NewGuid(), BranchId = branchId, Email = "convidado@example.invalid", Role = invitedRole,
            Status = status, ExpiresAt = Now.UtcDateTime.AddHours(10)
        };
        var auth = Substitute.For<IAuthenticationService>();
        auth.GetAuthenticatedBranchUser().Returns(actor);
        var memberships = Substitute.For<IBranchUsersRepository>();
        memberships.GetActiveById(actor.Id).Returns(actor);
        var onboarding = Substitute.For<IOnboardingRepository>();
        onboarding.GetInvitation(invitation.Id, branchId).Returns(invitation);
        var coordination = Coordination();
        var unitOfWork = Substitute.For<IUnitOfWork>();
        var time = Substitute.For<TimeProvider>();
        time.GetUtcNow().Returns(Now);
        var workflow = new InvitationWorkflow(memberships, Substitute.For<IOperatorsRepository>(), onboarding,
            Substitute.For<ISecurityMailJobRepository>(), Substitute.For<ISecurityMailSender>(),
            Substitute.For<ISecurityMailWakeup>(), time, Options, server.Domain.Models.SecurityMailDeliveryOptions.Default);
        var useCase = new CancelInvitationUseCase(auth, memberships, onboarding, coordination, unitOfWork, workflow);
        return new Context(actor, invitation, onboarding, coordination, unitOfWork, useCase);
    }

    private static ISecurityCoordination Coordination()
    {
        var coordination = Substitute.For<ISecurityCoordination>();
        coordination.TryAcquire(Arg.Any<string[]>()).Returns(Substitute.For<ISecurityScope>());
        return coordination;
    }

    private sealed record Context(BranchUser Actor, Invitation Invitation, IOnboardingRepository Onboarding,
        ISecurityCoordination Coordination, IUnitOfWork UnitOfWork, CancelInvitationUseCase UseCase);
}
