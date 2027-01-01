using CommonTestUtilities.Entities;
using CommonTestUtilities.Repositories;
using CommonTestUtilities.Services;
using NSubstitute;
using server.Application.Services;
using server.Application.Services.Security;
using server.Application.UseCases.Users.DeleteAccount;
using server.Communication.Requests;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;
using server.Exceptions.Exceptions;
using Shouldly;
using Xunit;

namespace UseCases.Test.UseCases.AccountSecurity;

public sealed class DeleteAccountUseCaseTest
{
    private readonly User user = new UserBuilder().Build();
    private readonly IAccountDeletionRepository repository = Substitute.For<IAccountDeletionRepository>();
    private readonly ISecurityScope scope = Substitute.For<ISecurityScope>();
    private readonly IUnitOfWork work = new UnitOfWorkBuilder().Build();
    private readonly ISecurityMailJobRepository mailJobs = Substitute.For<ISecurityMailJobRepository>();
    private readonly ISecurityMailSender mailSender = Substitute.For<ISecurityMailSender>();
    private readonly ISecurityMailWakeup mailWakeup = Substitute.For<ISecurityMailWakeup>();
    private readonly LoginThrottleRepositoryBuilder budgets = new();
    private readonly RequestDeleteAccountJson request = new() { Receipt = Guid.NewGuid(), CurrentPassword = "Password123" };

    private DeleteAccountUseCase CreateUseCase(bool mailEnabled = true)
    {
        var passwords = new PasswordEncryption();
        user.Password = passwords.HashPassword(request.CurrentPassword!);
        var security = Substitute.For<IUsersRepository>();
        security.GetById(user.Id).Returns(user);
        mailSender.IsEnabled.Returns(mailEnabled);
        var throttles = budgets.Build();
        return new(new AuthenticationServiceBuilder().GetAuthenticatedUser(user).Build(), security,
            repository, SecurityCoordinationBuilder.Build(scope), work, passwords,
            new LoginAttemptGuard(throttles, Substitute.For<IClientNetworkProvider>(),
                new LoginProtectionOptions(60, 1, 2, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5)), TimeProvider.System),
            throttles, Substitute.For<IGoogleIdentityVerifier>(), Substitute.For<IGoogleIdentityRepository>(),
            TimeProvider.System, mailJobs, mailSender, mailWakeup, SecurityMailDeliveryOptions.Default);
    }

    [Fact]
    public async Task ConfirmationJobCommitsWithErasureAndWakesWorkerAfterCommit()
    {
        await CreateUseCase().Execute(request);
        Received.InOrder(() =>
        {
            scope.Complete();
            repository.Erase(user, SecurityRules.Hash(request.Receipt.ToString("N")), SecurityRules.Hash(user.Email), Arg.Any<DateTime>());
            mailJobs.Add(Arg.Is<SecurityMailJob>(j =>
                j.Kind == SecurityMailKind.AccountDeletion &&
                j.UserId == user.Id &&
                j.RecipientEmail == user.Email &&
                j.ExpiresAt == j.CreatedAt.Add(SecurityMailDeliveryOptions.Default.DeletionConfirmationRetention)));
            work.Commit();
            scope.Complete();
            mailWakeup.Notify();
        });
    }

    [Fact]
    public async Task WithMailDisabled_DoesNotQueueConfirmationOrStoreRecipientAddress()
    {
        await CreateUseCase(mailEnabled: false).Execute(request);
        await mailJobs.DidNotReceiveWithAnyArgs().Add(default!);
        mailWakeup.DidNotReceive().Notify();
        await work.Received(1).Commit();
    }

    [Fact]
    public async Task WrongProofSpendsBudgetBeforeAnyErasure()
    {
        var command = CreateUseCase();
        await Should.ThrowAsync<OnValidationException>(() => command.Execute(new RequestDeleteAccountJson
            { Receipt = Guid.NewGuid(), CurrentPassword = "wrong" }));
        await Should.ThrowAsync<TooManyAttemptsException>(() => command.Execute(request));
        budgets.Rows.Count.ShouldBe(2);
        await work.Received(1).Commit();
        await repository.DidNotReceiveWithAnyArgs().Erase(default!, default!, default!, default);
        await mailJobs.DidNotReceiveWithAnyArgs().Add(default!);
        mailWakeup.DidNotReceive().Notify();
    }

    [Fact]
    public async Task UnresolvedCustodyDoesNotSendOrCommit()
    {
        repository.HasCustody(user.Id).Returns(true);
        await Should.ThrowAsync<ConflictException>(() => CreateUseCase().Execute(request));
        await work.DidNotReceive().Commit();
        await mailJobs.DidNotReceiveWithAnyArgs().Add(default!);
        mailWakeup.DidNotReceive().Notify();
    }
}
