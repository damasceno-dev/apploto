using CommonTestUtilities.Entities;
using CommonTestUtilities.Repositories;
using CommonTestUtilities.Services;
using NSubstitute;
using server.Application.Services;
using server.Application.Services.Security;
using server.Application.UseCases.Users.DeleteAccount;
using server.Communication.Requests;
using server.Domain.Entities;
using server.Domain.Interfaces;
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
    private readonly IRecoveryMailQueue mail = Substitute.For<IRecoveryMailQueue>();
    private readonly LoginThrottleRepositoryBuilder budgets = new();
    private readonly RequestDeleteAccountJson request = new() { Receipt = Guid.NewGuid(), CurrentPassword = "Password123" };

    private DeleteAccountUseCase CreateUseCase()
    {
        var passwords = new PasswordEncryption();
        user.Password = passwords.HashPassword(request.CurrentPassword!);
        var security = Substitute.For<IUsersRepository>();
        security.GetById(user.Id).Returns(user);
        var throttles = budgets.Build();
        return new(new AuthenticationServiceBuilder().GetAuthenticatedUser(user).Build(), security,
            repository, SecurityCoordinationBuilder.Build(scope), work, passwords,
            new LoginAttemptGuard(throttles, Substitute.For<IClientNetworkProvider>(),
                new LoginProtectionOptions(60, 1, 2, TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(5)), TimeProvider.System),
            throttles, Substitute.For<IGoogleIdentityVerifier>(), Substitute.For<IGoogleIdentityRepository>(), TimeProvider.System, mail);
    }

    [Fact]
    public async Task ConfirmationFollowsCommit()
    {
        await CreateUseCase().Execute(request);
        Received.InOrder(() =>
        {
            scope.Complete();
            repository.Erase(user, SecurityRules.Hash(request.Receipt.ToString("N")), SecurityRules.Hash(user.Email), Arg.Any<DateTime>());
            work.Commit();
            scope.Complete();
            mail.TryEnqueueDeletion(user.Email, Arg.Any<string>());
        });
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
        mail.DidNotReceiveWithAnyArgs().TryEnqueueDeletion(default!, default!);
    }

    [Fact]
    public async Task UnresolvedCustodyDoesNotSendOrCommit()
    {
        repository.HasCustody(user.Id).Returns(true);
        await Should.ThrowAsync<ConflictException>(() => CreateUseCase().Execute(request));
        await work.DidNotReceive().Commit();
        mail.DidNotReceiveWithAnyArgs().TryEnqueueDeletion(default!, default!);
    }
}
