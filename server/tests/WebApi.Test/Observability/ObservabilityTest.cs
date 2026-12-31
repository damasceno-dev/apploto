using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using server.ExceptionHandling;
using server.Infrastructure;
using server.Observability;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.Observability;

[Collection(ServerApiCollection.Name)]
public sealed class ObservabilityTest(ServerWebApplicationFactory factory)
{
    [Theory]
    [InlineData("receipt")]
    [InlineData("idToken")]
    [InlineData("challengeId")]
    [InlineData("state")]
    [InlineData("nonce")]
    [InlineData("token")]
    public void AccountProofNeverAppearsInDiagnostics(string key)
    {
        var sample = $$$"""{"{{{key}}}":"test-proof"} {{{key}}}=test-proof {{{key}}}: test-proof""";
        SensitiveDataRedactor.Redact("""{"state":"Offered"} state=Reconciled""").ShouldBe("""{"state":"Offered"} state=Reconciled""");
        SensitiveDataRedactor.Redact("state=" + new string('a', 43)).ShouldNotContain(new string('a', 43));
        SensitiveDataRedactor.Redact(sample).ShouldNotContain("test-proof");
    }

    [Fact]
    public async Task HealthLive_ShouldReturn200Healthy_WithRequestIdHeader()
    {
        var client = factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/health/live");
        request.Headers.Add(RequestCorrelationMiddleware.HeaderName, "req-health-live-01");

        var response = await client.SendAsync(request);

        response.StatusCode.ShouldBe(HttpStatusCode.OK);
        response.Headers.GetValues(RequestCorrelationMiddleware.HeaderName).Single().ShouldBe("req-health-live-01");

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        doc.RootElement.GetProperty("status").GetString().ShouldBe("Healthy");
    }

    [Fact]
    public async Task HealthReady_ShouldReturn200Healthy_WhenDatabaseIsReachable()
    {
        var client = factory.CreateClient();
        var response = await client.GetAsync("/health/ready");

        response.StatusCode.ShouldBe(HttpStatusCode.OK);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        doc.RootElement.GetProperty("status").GetString().ShouldBe("Healthy");
        doc.RootElement.GetProperty("checks").GetProperty("database").GetString().ShouldBe("Healthy");
        doc.RootElement.GetProperty("checks").TryGetProperty("securityMail", out _).ShouldBeFalse();
        doc.RootElement.TryGetProperty("details", out _).ShouldBeFalse();
    }

    [Fact]
    public async Task HealthReady_ShouldStayHealthyAndUnchanged_WhenSecurityMailHasDelayedOrFailedJobs()
    {
        await factory.UpdateDb(db => db.SecurityMailJobs.ExecuteDeleteAsync());
        var client = factory.CreateClient();
        var baseline = await (await client.GetAsync("/health/ready")).Content.ReadAsStringAsync();

        var user = await factory.SeedUserAsync($"health-fail-{Guid.NewGuid():N}@example.invalid", "Health Fail");
        var now = DateTime.UtcNow;
        var pendingJobId = Guid.NewGuid();
        var failedJobId = Guid.NewGuid();
        await factory.UpdateDb(async db =>
        {
            db.SecurityMailJobs.AddRange(
                new server.Domain.Entities.SecurityMailJob
                {
                    Id = pendingJobId,
                    Kind = server.Domain.Entities.Enums.SecurityMailKind.PasswordReset,
                    Status = server.Domain.Entities.Enums.SecurityMailJobStatus.Pending,
                    UserId = user.Id,
                    ExpiresAt = now.AddMinutes(30),
                    AttemptCount = 1,
                    MaxAttempts = 6,
                    NextAttemptAt = now.AddMinutes(5),
                    PurgeAt = now.AddDays(7),
                    LastErrorCode = "SMTP_CONNECT_FAILED",
                    CreatedAt = now.AddSeconds(-130)
                },
                new server.Domain.Entities.SecurityMailJob
                {
                    Id = failedJobId,
                    Kind = server.Domain.Entities.Enums.SecurityMailKind.PasswordReset,
                    Status = server.Domain.Entities.Enums.SecurityMailJobStatus.Failed,
                    UserId = user.Id,
                    ExpiresAt = now.AddMinutes(30),
                    AttemptCount = 6,
                    MaxAttempts = 6,
                    NextAttemptAt = now,
                    CompletedAt = now,
                    PurgeAt = now.AddDays(7),
                    LastErrorCode = "SMTP_CONNECT_FAILED",
                    CreatedAt = now.AddMinutes(-10)
                });
            await db.SaveChangesAsync();
        });
        try
        {
            // Public /health/ready must reflect database readiness only so anonymous callers cannot
            // infer account existence during SMTP outages or bounces. Mail health lives in /app/mail-status.
            var response = await client.GetAsync("/health/ready");
            response.StatusCode.ShouldBe(HttpStatusCode.OK);
            var json = await response.Content.ReadAsStringAsync();
            json.ShouldBe(baseline);
            json.ShouldNotContain(user.Email);
            using var doc = JsonDocument.Parse(json);
            doc.RootElement.GetProperty("status").GetString().ShouldBe("Healthy");
            doc.RootElement.GetProperty("checks").GetProperty("database").GetString().ShouldBe("Healthy");
            doc.RootElement.GetProperty("checks").TryGetProperty("securityMail", out _).ShouldBeFalse();
            doc.RootElement.TryGetProperty("details", out _).ShouldBeFalse();
        }
        finally
        {
            await factory.UpdateDb(db => db.SecurityMailJobs
                .Where(j => j.Id == pendingJobId || j.Id == failedJobId)
                .ExecuteDeleteAsync());
        }
    }

    [Fact]
    public async Task DatabaseReadinessHealthCheck_ShouldReturnUnhealthy_WhenDatabaseIsUnreachable()
    {
        var services = new ServiceCollection();
        services.AddDbContext<ServerDbContext>(o =>
            o.UseNpgsql("Host=127.0.0.1;Port=1;Database=nonexistent;Username=postgres;Password=wrong;Timeout=1"));
        using var provider = services.BuildServiceProvider();

        var check = new DatabaseReadinessHealthCheck(provider.GetRequiredService<IServiceScopeFactory>());
        var result = await check.CheckHealthAsync(new HealthCheckContext());

        result.Status.ShouldBe(HealthStatus.Unhealthy);
        result.Description.ShouldNotBeNull();
        result.Description.ShouldNotContain("Password=");
        result.Description.ShouldNotContain("wrong");
    }

    [Fact]
    public void RedactingJsonConsoleFormatter_ShouldPreferInnermostRequestId_AndRedactAllSensitiveForms()
    {
        const string cpfFormatted = "123.456.789-01";
        const string cpfDigits = "98765432100";
        const string password = "SuperSecretPassword!42";
        const string escapedQuoteTail = "EscapedTailSecret999";
        const string colonPassword = "ColonSecretPassword!88";
        const string colonSenha = "MinhaSenhaSecreta!77";
        const string signingKey = "SuperSecretSigningKey256Bits";
        const string clientSecret = "OAuthClientSecretXYZ";
        const string apiKey = "sk_live_secret_apikey_12345";
        const string basicCreds = "dXNlcjpwYXNzMTIz";
        const string unkeyedCpf = "52998224725";
        const string nonCpf11Digits = "17343900000";
        const string jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
        const string capability = "cap_live_secret_token_98765";
        const string cookieVal = "host_cookie_secret_abc123";
        const string frameworkRequestId = "0HNQFRAMEWORK:00000001";
        const string correlatedRequestId = "probe-500";

        var formatter = new RedactingJsonConsoleFormatter();
        var scopes = new LoggerExternalScopeProvider();
        // Outer ASP.NET Core hosting scope followed by inner RequestCorrelationMiddleware scope.
        using var outerScope = scopes.Push(new Dictionary<string, object> { ["RequestId"] = frameworkRequestId });
        using var innerScope = scopes.Push(new Dictionary<string, object>
        {
            ["RequestId"] = correlatedRequestId,
            ["CookieHeader"] = $"Cookie: __Host-loto-id={cookieVal}"
        });

        var message =
            $"User cpf={cpfDigits} ({cpfFormatted}) CPF: {cpfDigits} CPF {cpfDigits}. Key (Cpf)=({cpfDigits}) unkeyed {unkeyedCpf} ts={nonCpf11Digits} " +
            $"{{\"password\":\"prefix\\\"{escapedQuoteTail}\",\"cpf\":\"{cpfDigits}\"}} " +
            $"password: {colonPassword} senha: {colonSenha} signingKey={signingKey} client_secret={clientSecret} " +
            $"api_key={apiKey} Authorization=Basic {basicCreds} " +
            $"raw jwt {jwt} capability={capability} __Host-loto-rt={cookieVal}";
        var exception = new InvalidOperationException(
            $"Failed with Authorization: Bearer {jwt}, password={password}, Key (Cpf)=({cpfDigits})");

        var entry = new LogEntry<string>(
            LogLevel.Error,
            "server.TestCategory",
            new EventId(42, "TestEvent"),
            message,
            exception,
            static (state, _) => state);

        using var writer = new StringWriter();
        formatter.Write(in entry, scopes, writer);
        var line = writer.ToString().Trim();

        line.ShouldNotContain('\n');
        using var doc = JsonDocument.Parse(line);
        // Innermost X-Request-Id must win over the outer framework RequestId.
        doc.RootElement.GetProperty("requestId").GetString().ShouldBe(correlatedRequestId);
        doc.RootElement.GetProperty("level").GetString().ShouldBe("Error");
        doc.RootElement.GetProperty("category").GetString().ShouldBe("server.TestCategory");

        foreach (var secret in new[]
        {
            cpfFormatted, cpfDigits, unkeyedCpf, password, escapedQuoteTail, colonPassword, colonSenha,
            signingKey, clientSecret, apiKey, basicCreds, jwt, capability, cookieVal
        })
        {
            line.ShouldNotContain(secret);
        }

        line.ShouldContain("[REDACTED_CPF]");
        line.ShouldContain("[REDACTED_TOKEN]");
        line.ShouldContain("[REDACTED]");
        line.ShouldContain(nonCpf11Digits);
    }

    [Fact]
    public void ApiExceptionHandler_ShouldLogUnexpectedExceptions_EvenWhenErrorTrackingIsDisabled()
    {
        var logger = new CapturingLogger<ApiExceptionHandler>();
        var tracker = Substitute.For<IErrorTracker>();
        var services = new ServiceCollection();
        services.AddSingleton<ILogger<ApiExceptionHandler>>(logger);
        services.AddSingleton(tracker);
        using var provider = services.BuildServiceProvider();

        var httpContext = new DefaultHttpContext { RequestServices = provider };
        httpContext.Request.Method = "POST";
        httpContext.Request.Path = "/transaction";

        var boom = new InvalidOperationException("Unexpected failure");
        var handler = new ApiExceptionHandler();
        var result = handler.HandleException(boom, httpContext);

        result.StatusCode.ShouldBe(StatusCodes.Status500InternalServerError);
        logger.Entries.Count.ShouldBe(1);
        logger.Entries[0].Level.ShouldBe(LogLevel.Error);
        logger.Entries[0].Exception.ShouldBeSameAs(boom);
        logger.Entries[0].Message.ShouldContain("/transaction");
        tracker.Received(1).CaptureException(boom, httpContext);
    }

    private sealed class CapturingLogger<T> : ILogger<T>
    {
        public List<(LogLevel Level, Exception? Exception, string Message)> Entries { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Entries.Add((logLevel, exception, formatter(state, exception)));
    }

    [Fact]
    public void SentryErrorTracker_ShouldStayOffWithoutDsn_AndRedactWhenConfigured()
    {
        var httpFactory = Substitute.For<IHttpClientFactory>();
        var logger = Substitute.For<ILogger<SentryErrorTracker>>();

        var disabled = new SentryErrorTracker(new ErrorTrackingOptions("", "Production", "v1"), httpFactory, logger);
        disabled.IsEnabled.ShouldBeFalse();
        disabled.CaptureException(new InvalidOperationException("boom"), new DefaultHttpContext());
        httpFactory.DidNotReceiveWithAnyArgs().CreateClient(default!);

        var enabledOptions = new ErrorTrackingOptions("https://publickey123@o123.ingest.sentry.io/456789", "Production", "v1.0.0");
        SentryErrorTracker.TryParseDsn(enabledOptions.Dsn!, out var storeUri, out var publicKey).ShouldBeTrue();
        storeUri.ToString().ShouldBe("https://o123.ingest.sentry.io/api/456789/store/");
        publicKey.ShouldBe("publickey123");

        var httpContext = new DefaultHttpContext { TraceIdentifier = "req-err-01" };
        httpContext.Request.Method = "POST";
        httpContext.Request.Path = "/transaction";
        var payload = SentryErrorTracker.BuildRedactedPayload(
            new InvalidOperationException("Crash for CPF: 98765432100 password: MySecretPassword!"),
            httpContext,
            enabledOptions);

        payload.ShouldNotContain("98765432100");
        payload.ShouldNotContain("MySecretPassword!");
        payload.ShouldContain("req-err-01");
    }
}
