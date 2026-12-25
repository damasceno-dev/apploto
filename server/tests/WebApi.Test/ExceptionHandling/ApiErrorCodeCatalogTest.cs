using System.Net;
using System.Net.Http.Json;
using server.Communication.Responses;
using server.ExceptionHandling;
using server.Exceptions;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.ExceptionHandling;

/// <summary>The stable refusal codes of §6.15: every code names real messages, and no message belongs to two codes.</summary>
[Collection(ServerApiCollection.Name)]
public class ApiErrorCodeCatalogTest(ServerWebApplicationFactory factory)
{
    [Fact]
    public void EveryCode_ShouldResolveFromEachOfItsMessages()
    {
        foreach (var code in Enum.GetValues<ApiErrorCode>())
        {
            foreach (var key in ApiErrorCodeCatalog.KeysOf(code))
            {
                var message = ResourcesErrorMessages.ResourceManager.GetString(key, ResourcesErrorMessages.Culture);
                message.ShouldNotBeNull($"{code} names the missing key {key}");
                ApiErrorCodeCatalog.Resolve([message!]).ShouldBe(code);
            }
        }
    }

    [Fact]
    public void NoCodedMessage_ShouldBeSharedWithAnUncodedKey()
    {
        var coded = Enum.GetValues<ApiErrorCode>().SelectMany(ApiErrorCodeCatalog.KeysOf).ToHashSet(StringComparer.Ordinal);
        var all = ResourcesErrorMessages.ResourceManager
            .GetResourceSet(ResourcesErrorMessages.Culture ?? System.Globalization.CultureInfo.InvariantCulture, true, true)!
            .Cast<System.Collections.DictionaryEntry>()
            .Select(entry => (Key: (string)entry.Key, Text: (string)entry.Value!))
            .ToList();
        var codedTexts = all.Where(entry => coded.Contains(entry.Key)).Select(entry => entry.Text).ToHashSet(StringComparer.Ordinal);
        all.Where(entry => !coded.Contains(entry.Key) && codedTexts.Contains(entry.Text))
            .Select(entry => entry.Key)
            .ShouldBeEmpty();
    }

    [Fact]
    public void Resolve_ShouldGiveNoCode_ForUncodedOrSeveralMessages()
    {
        ApiErrorCodeCatalog.Resolve([ResourcesErrorMessages.TRANSACTION_NOT_FOUND]).ShouldBeNull();
        ApiErrorCodeCatalog.Resolve([ResourcesErrorMessages.DAILYCLOSE_STALE_WRITE, ResourcesErrorMessages.TRANSACTION_NOT_FOUND]).ShouldBeNull();
        ApiErrorCodeCatalog.Resolve([]).ShouldBeNull();
    }

    [Fact]
    public async Task Refusal_ShouldCarryTheCodeBesideTheVerbatimMessage()
    {
        var client = factory.CreateClient();
        var response = await client.PostAsJsonAsync("/invitation/preview", new { Token = new string('a', 43) });

        response.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var error = await response.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldBe([ResourcesErrorMessages.SECURITY_TOKEN_INVALID]);
        error.ErrorCode.ShouldBe(nameof(ApiErrorCode.SECURITY_TOKEN_INVALID));
    }

    [Fact]
    public async Task UncodedRefusal_ShouldCarryNoCode()
    {
        var client = factory.CreateClient();
        var response = await client.PostAsJsonAsync("/invitation/preview", new { Token = "" });

        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var error = await response.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldNotBeEmpty();
        error.ErrorCode.ShouldBeNull();
    }
}
