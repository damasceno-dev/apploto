using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;

namespace server.Application.Services.Security;

public sealed class AccountPasswordUpdater(
    IAccountSecurityRepository security,
    ILoginThrottleRepository loginThrottles,
    ISecurityMailJobRepository mailJobs,
    SecurityMailDeliveryOptions deliveryOptions,
    TimeProvider time,
    PasswordEncryption passwords)
{
    public async Task Execute(User user, string password)
    {
        var now = time.GetUtcNow().UtcDateTime;
        user.Password = passwords.HashPassword(password);
        await security.RevokeAllRefreshTokens(user.Id);
        await security.InvalidateRecovery(user.Id);
        await mailJobs.CancelPendingForUser(user.Id, SecurityMailKind.PasswordReset, "SUPERSEDED",
            now, now.Add(deliveryOptions.CompletedRetention));
        // A new password supersedes every guess at the old one, so the account's login budgets start over.
        await loginThrottles.RemoveAccount(LoginAttemptGuard.AccountKey(user.Email));
        await loginThrottles.RemoveAccount(LoginAttemptGuard.ProofKey(user.Email));
    }
}
