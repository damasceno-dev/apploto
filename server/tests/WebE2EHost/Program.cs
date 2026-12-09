using System.Globalization;
using Npgsql;
using server;
using server.Application;
using server.Application.Services.Transactions;
using server.Configuration;
using server.Controllers;
using server.Filters;
using server.Infrastructure;

// Standalone fixture executable; never referenced by the application or exported contract.
// Only the branch clock is replaced. Auth, persistence, financial rules and HTTP controllers are real.
var builder = WebApplication.CreateBuilder(new WebApplicationOptions { Args = args, ContentRootPath = Environment.GetEnvironmentVariable("LOTO_WEB_E2E_API_CONTENT_ROOT") ?? throw new InvalidOperationException("Missing fixture API content root.") });
var connection = new NpgsqlConnectionStringBuilder(builder.Configuration.GetConnectionString("DefaultConnection"));
var urls = builder.Configuration["urls"]?.Split(';') ?? [];
var clockPath = Environment.GetEnvironmentVariable("LOTO_WEB_E2E_CLOCK_FILE");
if (!builder.Environment.IsDevelopment() || connection.Host != "127.0.0.1"
    || connection.Database != "loto_dev_web_m2_e2e" || urls.Length == 0
    || urls.Any(url => !Uri.TryCreate(url, UriKind.Absolute, out var uri) || !uri.IsLoopback)
    || clockPath is null || !Path.IsPathFullyQualified(clockPath)
    || !Path.GetFileName(Path.GetDirectoryName(clockPath)!).StartsWith("loto-web-m2-e2e-", StringComparison.Ordinal)
    || Path.GetFileName(clockPath) != "branch-clock.txt" || !File.Exists(clockPath))
    throw new InvalidOperationException("Web fixture host requires its owned loopback database and private clock file.");

builder.Services.AddRouting(o => o.LowercaseUrls = true);
builder.Services.AddMvc(f => f.Filters.Add(typeof(ExceptionFilter)));
builder.Services.AddApi();
builder.Services.AddSecurityRateLimits();
builder.Services.AddTrustedProxies(builder.Configuration);
builder.Services.AddApplication();
builder.Services.AddAccountSecurityConfiguration(builder.Configuration);
builder.Services.AddInfrastructure(builder.Configuration);
builder.Services.AddScoped<IBranchClock>(_ => new FixtureBranchClock(clockPath));
builder.Services.AddControllers().AddApplicationPart(typeof(SessionController).Assembly);
var app = builder.Build();
app.UseForwardedHeaders();
app.UseHttpsRedirection();
app.UseRouting();
app.UseRateLimiter();
app.UseAuthorization();
app.MapControllers();
app.Run();

sealed class FixtureBranchClock(string path) : IBranchClock
{
    private readonly BranchClock real = new();
    public DateTime UtcNow()
    {
        var value = File.ReadAllText(path).Trim();
        return value == "real" ? real.UtcNow() : DateTimeOffset.ParseExact(value, "O", CultureInfo.InvariantCulture).UtcDateTime;
    }
    public DateTime LocalBusinessDateTime(DateTime utcInstant) => real.LocalBusinessDateTime(utcInstant);
    public DateTime LocalBusinessDate(DateTime utcInstant) => real.LocalBusinessDate(utcInstant);
    public bool IsSameLocalDay(DateTime localBusinessDate, DateTime utcInstant) => real.IsSameLocalDay(localBusinessDate, utcInstant);
}
