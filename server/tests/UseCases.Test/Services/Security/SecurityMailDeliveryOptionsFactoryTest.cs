using server.Application.Services.Security;
using server.Domain.Models;
using Shouldly;
using Xunit;

namespace UseCases.Test.Services.Security;

public sealed class SecurityMailDeliveryOptionsFactoryTest
{
    [Fact]
    public void Defaults_ShouldMatchDocumentedPolicyAndGrowingBackoff()
    {
        var options = SecurityMailDeliveryOptionsFactory.Create(
            null, null, null, null, null, null, null, null, null, null, null);

        options.MaxAttempts.ShouldBe(6);
        options.BaseRetryDelay.ShouldBe(TimeSpan.FromSeconds(5));
        options.MaxRetryDelay.ShouldBe(TimeSpan.FromSeconds(300));
        options.DeletionConfirmationRetention.ShouldBe(TimeSpan.FromMinutes(60));
        options.CompletedRetention.ShouldBe(TimeSpan.FromHours(24));
        options.FailedRetention.ShouldBe(TimeSpan.FromHours(168));
        options.DegradedFailureWindow.ShouldBe(TimeSpan.FromHours(24));

        options.ComputeNextRetryDelay(1).ShouldBe(TimeSpan.FromSeconds(5));
        options.ComputeNextRetryDelay(2).ShouldBe(TimeSpan.FromSeconds(15));
        options.ComputeNextRetryDelay(3).ShouldBe(TimeSpan.FromSeconds(45));
        options.ComputeNextRetryDelay(4).ShouldBe(TimeSpan.FromSeconds(135));
        options.ComputeNextRetryDelay(5).ShouldBe(TimeSpan.FromSeconds(300));
        options.ComputeNextRetryDelay(6).ShouldBe(TimeSpan.FromSeconds(300));
    }

    [Theory]
    [InlineData("0", null, null, null)]
    [InlineData("21", null, null, null)]
    [InlineData(null, "0", null, null)]
    [InlineData(null, "60", "30", null)]
    [InlineData(null, null, null, "4")]
    [InlineData(null, null, null, "1441")]
    public void OutOfRangeOptions_ShouldStopStartup(
        string? maxAttempts,
        string? baseDelay,
        string? maxDelay,
        string? deletionRetention)
    {
        Should.Throw<InvalidOperationException>(() => SecurityMailDeliveryOptionsFactory.Create(
            maxAttempts, baseDelay, maxDelay, null, null, deletionRetention, null, null, null, null, null));
    }
}
