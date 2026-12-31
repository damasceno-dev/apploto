using server.Application.Services.Security;
using server.Communication.Requests;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;

namespace server.Application.UseCases.Users.ForgotPassword;

public sealed class ForgotUserPasswordUseCase(
    IUsersRepository users,
    IAccountSecurityRepository security,
    ISecurityMailJobRepository mailJobs,
    ISecurityMailSender mailSender,
    ISecurityMailWakeup mailWakeup,
    ISecurityCoordination coordination,
    IUnitOfWork unitOfWork,
    TimeProvider time,
    AccountSecurityOptions options,
    SecurityMailDeliveryOptions deliveryOptions)
{
    public async Task Execute(RequestForgotPasswordJson request)
    {
        SecurityValidation.Validate(new ForgotPasswordFluentValidation(), request);
        var email = await users.NormalizeEmail(request.Email);
        var enqueued = false;
        // Throttle records exist for every target, independent of account existence/active state.
        await using (var scope = await SecurityRules.Acquire(coordination, SecurityRules.EmailKey(email)))
        {
            var now = time.GetUtcNow().UtcDateTime;
            var key = SecurityRules.Hash(email);
            var throttle = await security.GetThrottle(key);
            if (throttle is not null && throttle.NextAllowedAt > now) return;
            if (throttle is null)
            {
                throttle = new RecoveryThrottle { KeyHash = key, CreatedAt = now };
                await security.AddThrottle(throttle);
            }
            throttle.NextAllowedAt = now.Add(options.RecoveryCooldown);
            var user = await users.GetByEmail(email);
            if (user is { Active: true })
            {
                await security.InvalidateRecovery(user.Id);
                await mailJobs.CancelPendingForUser(user.Id, SecurityMailKind.PasswordReset, "SUPERSEDED",
                    now, now.Add(deliveryOptions.CompletedRetention));
                if (mailSender.IsEnabled)
                {
                    var expiresAt = now.Add(options.ResetLifetime);
                    await mailJobs.Add(new SecurityMailJob
                    {
                        Kind = SecurityMailKind.PasswordReset,
                        UserId = user.Id,
                        ExpiresAt = expiresAt,
                        MaxAttempts = deliveryOptions.MaxAttempts,
                        NextAttemptAt = now,
                        CreatedAt = now,
                        PurgeAt = expiresAt.Add(deliveryOptions.FailedRetention)
                    });
                    enqueued = true;
                }
            }
            await unitOfWork.Commit();
            await scope.Complete();
        }
        // Delivery is durable in PostgreSQL and executed off the observable HTTP path; 202 never asserts delivery.
        if (enqueued) mailWakeup.Notify();
    }
}
