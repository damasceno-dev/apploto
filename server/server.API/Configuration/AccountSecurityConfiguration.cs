using server.Application.Services.Security;
using server.Domain.Interfaces;

namespace server.Configuration;

internal static class AccountSecurityConfiguration
{
    public static void AddAccountSecurityConfiguration(this IServiceCollection services, IConfiguration configuration)
    {
        var securityOptions = AccountSecurityOptionsFactory.Create(
            configuration["AccountSecurity:ApplicationUrl"], configuration["AccountSecurity:ResetMinutes"],
            configuration["AccountSecurity:InvitationHours"], configuration["AccountSecurity:RecoveryCooldownSeconds"]);
        services.AddSingleton(securityOptions);
        services.AddSingleton<ISecurityMailLinkBuilder>(securityOptions);
        services.AddSingleton(LoginProtectionOptionsFactory.Create(
            configuration["AccountSecurity:LoginRequestsPerMinute"], configuration["AccountSecurity:LoginClientFailureLimit"],
            configuration["AccountSecurity:LoginAccountFailureLimit"], configuration["AccountSecurity:LoginFailureWindowMinutes"],
            configuration["AccountSecurity:LoginCooldownMinutes"]));
        services.AddSingleton(SecurityMailDeliveryOptionsFactory.Create(
            configuration["SecurityMailDelivery:MaxAttempts"],
            configuration["SecurityMailDelivery:BaseRetryDelaySeconds"],
            configuration["SecurityMailDelivery:MaxRetryDelaySeconds"],
            configuration["SecurityMailDelivery:PollIntervalMs"],
            configuration["SecurityMailDelivery:LeaseDurationSeconds"],
            configuration["SecurityMailDelivery:DeletionConfirmationRetentionMinutes"],
            configuration["SecurityMailDelivery:CompletedRetentionHours"],
            configuration["SecurityMailDelivery:FailedRetentionHours"],
            configuration["SecurityMailDelivery:CleanupSweepIntervalMinutes"],
            configuration["SecurityMailDelivery:CleanupBatchSize"],
            configuration["SecurityMailDelivery:DegradedPendingAgeSeconds"],
            configuration["SecurityMailDelivery:DegradedFailureWindowHours"]));
    }
}
