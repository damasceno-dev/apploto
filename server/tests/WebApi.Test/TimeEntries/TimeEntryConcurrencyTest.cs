using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities.Enums;
using server.Exceptions;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.TimeEntries;

[Collection(ServerApiCollection.Name)]
public class TimeEntryConcurrencyTest(ServerWebApplicationFactory factory)
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task Upsert_ShouldReturn409AndPreserveNewerData_WhenIfMatchIsStale()
    {
        var (_, branch, _, token) = await factory.SeedFullBranchContextAsync("TEConcurrencyUpsert409", Role.Manager);
        await factory.SeedSettingAsync(branch.Id);
        var op = await factory.SeedOperatorAsync(branch.Id);
        var date = TimeEntrySegmentTestHelpers.FixedDate();

        var createResponse = await _client.PutAuthAsync(
            "/timeentry",
            new RequestUpsertTimeEntryJson
            {
                OperatorId = op.Id,
                Date = date,
                Status = TimeEntryStatus.Present,
                Segments =
                [
                    new RequestTimeEntrySegmentJson
                    {
                        ClockIn = date.AddHours(8),
                        ClockOut = date.AddHours(10).AddSeconds(47)
                    },
                    new RequestTimeEntrySegmentJson
                    {
                        ClockIn = date.AddHours(13),
                        ClockOut = date.AddHours(17)
                    }
                ]
            },
            token);

        createResponse.StatusCode.ShouldBe(HttpStatusCode.OK);
        createResponse.Headers.ETag.ShouldNotBeNull();
        var created = await createResponse.ReadContentAsync<ResponseTimeEntryJson>();
        created.Version.ShouldBeGreaterThan(0u);
        var staleEtag = $"\"{created.Version}\"";
        var seg1 = created.Segments[0];
        var seg2 = created.Segments[1];

        // Concurrent manager updates segment 1's exit to 10:30:47.
        var concurrentUpdate = await _client.PutAuthAsync(
            $"/timeentry/segment/{seg1.Id}",
            new RequestUpdateTimeEntrySegmentJson
            {
                ClockIn = seg1.ClockIn,
                ClockOut = date.AddHours(10).AddMinutes(30).AddSeconds(47)
            },
            token);
        concurrentUpdate.StatusCode.ShouldBe(HttpStatusCode.OK);
        var updated = await concurrentUpdate.ReadContentAsync<ResponseTimeEntryJson>();
        updated.Version.ShouldNotBe(created.Version);

        // Stale snapshot save targeting segment 2 with the old If-Match must be rejected with 409.
        using var staleRequest = CreatePutWithIfMatch(
            "/timeentry",
            new RequestUpsertTimeEntryJson
            {
                OperatorId = op.Id,
                Date = date,
                Status = TimeEntryStatus.Present,
                Segments =
                [
                    new RequestTimeEntrySegmentJson { Id = seg1.Id, ClockIn = seg1.ClockIn, ClockOut = seg1.ClockOut },
                    new RequestTimeEntrySegmentJson { Id = seg2.Id, ClockIn = seg2.ClockIn, ClockOut = date.AddHours(18) }
                ]
            },
            token,
            staleEtag);

        var staleResponse = await _client.SendAsync(staleRequest);
        staleResponse.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var error = await staleResponse.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldContain(ResourcesErrorMessages.TIMEENTRY_STALE_WRITE);

        // Verify segment 1 kept 10:30:47 and segment 2 was not modified.
        var readBack = await _client.GetAuthAsync($"/timeentry/{created.Id}", token);
        readBack.StatusCode.ShouldBe(HttpStatusCode.OK);
        readBack.Headers.ETag.ShouldNotBeNull();
        var persisted = await readBack.ReadContentAsync<ResponseTimeEntryJson>();
        persisted.Segments.Single(s => s.Id == seg1.Id).ClockOut.ShouldBe(date.AddHours(10).AddMinutes(30).AddSeconds(47));
        persisted.Segments.Single(s => s.Id == seg2.Id).ClockOut.ShouldBe(date.AddHours(17));
    }

    [Fact]
    public async Task UpdateSegment_ShouldReturn409AndPreserveNewerArrival_WhenIfMatchIsStale()
    {
        var (_, branch, _, token) = await factory.SeedFullBranchContextAsync("TEConcurrencySegment409", Role.Manager);
        await factory.SeedSettingAsync(branch.Id);
        var op = await factory.SeedOperatorAsync(branch.Id);
        var date = TimeEntrySegmentTestHelpers.FixedDate();

        var createResponse = await _client.PutAuthAsync(
            "/timeentry",
            new RequestUpsertTimeEntryJson
            {
                OperatorId = op.Id,
                Date = date,
                Status = TimeEntryStatus.Present,
                Segments =
                [
                    new RequestTimeEntrySegmentJson { ClockIn = date.AddHours(8), ClockOut = date.AddHours(10) },
                    new RequestTimeEntrySegmentJson { ClockIn = date.AddHours(11), ClockOut = date.AddHours(15) }
                ]
            },
            token);
        createResponse.StatusCode.ShouldBe(HttpStatusCode.OK);
        var created = await createResponse.ReadContentAsync<ResponseTimeEntryJson>();
        var staleEtag = $"\"{created.Version}\"";
        var seg2 = created.Segments[1];

        // Concurrent manager fixes segment 2's arrival to 11:15:23.
        var concurrentUpdate = await _client.PutAuthAsync(
            $"/timeentry/segment/{seg2.Id}",
            new RequestUpdateTimeEntrySegmentJson
            {
                ClockIn = date.AddHours(11).AddMinutes(15).AddSeconds(23),
                ClockOut = date.AddHours(15)
            },
            token);
        concurrentUpdate.StatusCode.ShouldBe(HttpStatusCode.OK);

        // Stale segment dialog save modifying only exit with old If-Match must be rejected with 409.
        using var staleRequest = CreatePutWithIfMatch(
            $"/timeentry/segment/{seg2.Id}",
            new RequestUpdateTimeEntrySegmentJson
            {
                ClockIn = date.AddHours(11),
                ClockOut = date.AddHours(16)
            },
            token,
            staleEtag);

        var staleResponse = await _client.SendAsync(staleRequest);
        staleResponse.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var error = await staleResponse.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldContain(ResourcesErrorMessages.TIMEENTRY_STALE_WRITE);

        var readBack = await _client.GetAuthAsync($"/timeentry/{created.Id}", token);
        var persisted = await readBack.ReadContentAsync<ResponseTimeEntryJson>();
        var persistedSeg2 = persisted.Segments.Single(s => s.Id == seg2.Id);
        persistedSeg2.ClockIn.ShouldBe(date.AddHours(11).AddMinutes(15).AddSeconds(23));
        persistedSeg2.ClockOut.ShouldBe(date.AddHours(15));
    }

    [Fact]
    public async Task Upsert_ShouldReturn400_WhenIfMatchHeaderIsMalformed()
    {
        var (_, branch, _, token) = await factory.SeedFullBranchContextAsync("TEConcurrencyInvalidEtag", Role.Manager);
        await factory.SeedSettingAsync(branch.Id);
        var op = await factory.SeedOperatorAsync(branch.Id);
        var date = TimeEntrySegmentTestHelpers.FixedDate();

        using var badRequest = CreatePutWithIfMatch(
            "/timeentry",
            new RequestUpsertTimeEntryJson
            {
                OperatorId = op.Id,
                Date = date,
                Status = TimeEntryStatus.Present,
                Segments = []
            },
            token,
            "not-an-etag");

        var response = await _client.SendAsync(badRequest);
        response.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        var error = await response.ReadContentAsync<TestResponseErrorJson>();
        error.ErrorMessages.ShouldContain(ResourcesErrorMessages.CONCURRENCY_IF_MATCH_INVALID);
    }

    private static HttpRequestMessage CreatePutWithIfMatch(
        string url,
        object body,
        string token,
        string ifMatch)
    {
        var request = new HttpRequestMessage(HttpMethod.Put, url)
        {
            Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json")
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        request.Headers.TryAddWithoutValidation("If-Match", ifMatch);
        return request;
    }
}
