using server.Application.Services;
using server.Application.Services.Security;
using server.Communication.Requests;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;
using server.Exceptions;
using server.Exceptions.Exceptions;

namespace server.Application.UseCases.Users.DeleteAccount;

public sealed class DeleteAccountUseCase(
    IAuthenticationService authentication,
    IUsersRepository users,
    IAccountDeletionRepository repository,
    ISecurityCoordination coordination,
    IUnitOfWork work,
    PasswordEncryption passwords,
    LoginAttemptGuard attempts,
    ILoginThrottleRepository throttles,
    IGoogleIdentityVerifier verifier,
    IGoogleIdentityRepository identities,
    TimeProvider time,
    ISecurityMailJobRepository mailJobs,
    ISecurityMailSender mailSender,
    ISecurityMailWakeup mailWakeup,
    SecurityMailDeliveryOptions deliveryOptions)
{
    public async Task Execute(RequestDeleteAccountJson request)
    {
        SecurityValidation.Validate(new DeleteAccountFluentValidation(), request);
        var identity = await authentication.GetAuthenticatedUser();
        var email = identity.Email;
        var keys = new List<string> { SecurityRules.EmailKey(email) };
        if (request.Google is { } google) keys.Add("google-challenge:" + google.ChallengeId.ToString("N"));

        await using (var scope = await SecurityRules.Acquire(coordination, keys.ToArray()))
        {
            // Never hold the command fence across provider I/O or BCrypt.
            var user = await users.GetById(identity.Id) ?? throw new TokenWithoutUserException(ResourcesErrorMessages.TOKEN_WITHOUT_USER);
            if (user.Password != identity.Password) throw new ConflictException(ResourcesErrorMessages.SECURITY_TOKEN_INVALID);
            var attempt = await attempts.AdmitProof(email);
            var valid = user.Password.Length > 0
                ? request.Google is null && !string.IsNullOrEmpty(request.CurrentPassword) &&
                    passwords.VerifyPassword(request.CurrentPassword, user.Password)
                : await VerifyGoogle(user.Id, request.Google);
            if (!valid)
            {
                await attempts.Failed(attempt);
                await work.Commit();
                await scope.Complete();
                throw new OnValidationException([user.Password.Length > 0
                    ? ResourcesErrorMessages.PASSWORD_WRONG : ResourcesErrorMessages.GOOGLE_ASSERTION_INVALID]);
            }

            // Consume the one-time challenge even if the subsequent custody check refuses deletion.
            if (request.Google is not null) await work.Commit();
            await scope.Complete();
        }

        var enqueued = false;
        await using (var scope = await SecurityRules.Acquire(coordination, ISecurityCoordination.Deletion + identity.Id, SecurityRules.EmailKey(email)))
        {
            var user = await users.GetById(identity.Id) ?? throw new TokenWithoutUserException(ResourcesErrorMessages.TOKEN_WITHOUT_USER);
            if (user.Password != identity.Password || user.Email != email)
                throw new ConflictException(ResourcesErrorMessages.SECURITY_TOKEN_INVALID);
            if (user.IsPlatformOperator && await repository.IsLastPlatformOperator(user.Id))
                throw new ConflictException(ResourcesErrorMessages.DELETE_LAST_PLATFORM_OPERATOR);
            if (await repository.SoleAdminBranch(user.Id) is { } branchId)
                throw new ConflictException(ResourcesErrorMessages.DELETE_LAST_ADMIN) { ResolutionBranchId = branchId };
            if (await repository.HasHandover(user.Id))
                throw new ConflictException(ResourcesErrorMessages.DELETE_HANDOVER);
            if (await repository.HasCustody(user.Id))
                throw new ConflictException(ResourcesErrorMessages.DELETE_CUSTODY);

            var now = time.GetUtcNow().UtcDateTime;
            await throttles.RemoveAccount(LoginAttemptGuard.AccountKey(email));
            await throttles.RemoveAccount(LoginAttemptGuard.ProofKey(email));
            await repository.Erase(user, SecurityRules.Hash(request.Receipt.ToString("N")),
                SecurityRules.Hash(email), now);
            if (mailSender.IsEnabled)
            {
                // Temporary recipient address is retained only until confirmation is delivered or
                // DeletionConfirmationRetention elapses (default 60 minutes), then erased.
                var expiresAt = now.Add(deliveryOptions.DeletionConfirmationRetention);
                await mailJobs.Add(new SecurityMailJob
                {
                    Kind = SecurityMailKind.AccountDeletion,
                    UserId = user.Id,
                    RecipientEmail = email,
                    ExpiresAt = expiresAt,
                    MaxAttempts = deliveryOptions.MaxAttempts,
                    NextAttemptAt = now,
                    CreatedAt = now,
                    PurgeAt = expiresAt.Add(deliveryOptions.FailedRetention)
                });
                enqueued = true;
            }
            await work.Commit();
            await scope.Complete();
        }
        if (enqueued) mailWakeup.Notify();
    }

    private async Task<bool> VerifyGoogle(Guid id, RequestGoogleSignInJson? proof)
    {
        if (proof is null) return false;
        if (!verifier.IsConfigured)
            throw new GoogleProviderUnavailableException(ResourcesErrorMessages.GOOGLE_NOT_CONFIGURED);
        var result = await verifier.Verify(proof.IdToken);
        if (result.ProviderUnavailable)
            throw new GoogleProviderUnavailableException(ResourcesErrorMessages.GOOGLE_PROVIDER_UNAVAILABLE);
        var google = result.Identity;
        if (google is not { EmailVerified: true } || string.IsNullOrWhiteSpace(google.Nonce)) return false;
        var link = await identities.GetByUserId(id);
        if (link is null || google.Subject != link.Subject || google.Issuer != link.Issuer) return false;
        var challenge = await identities.GetChallenge(proof.ChallengeId);
        var now = time.GetUtcNow().UtcDateTime;
        if (challenge is null || challenge.ConsumedAt.HasValue || challenge.ExpiresAt <= now ||
            challenge.StateHash != SecurityRules.Hash(proof.State) ||
            challenge.NonceHash != SecurityRules.Hash(google.Nonce)) return false;
        challenge.ConsumedAt = now;
        return true;
    }
}
