using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities.Enums;
using server.Infrastructure;
using Shouldly;
using WebApi.Test.Infrastructure;
using Xunit;

namespace WebApi.Test.TimeEntries;

/// <summary>
/// Writes that omit If-Match (a Member's clock tap, a manager's segment add/remove) must never be refused as stale
/// when another write to the same day commits between their read and their own commit: both writes survive.
/// </summary>
[Collection(ServerApiCollection.Name)]
public class TimeEntryUnguardedConcurrencyTest(ServerWebApplicationFactory factory)
{
    private readonly HttpClient _client = factory.CreateClient();

    [Fact]
    public async Task MemberTap_ShouldKeepBothWrites_WhenManagerAddsSegmentBetweenReadAndCommit()
    {
        var (member, branch, _, memberToken) = await factory.SeedFullBranchContextAsync("TEUnguardedTapAdd", Role.Member);
        await factory.SeedSettingAsync(branch.Id);
        var op = await factory.SeedOperatorAsync(branch.Id, userId: member.Id);
        var manager = await factory.SeedUserAsync();
        var managerMembership = await factory.SeedBranchUserAsync(manager.Id, branch.Id, Role.Manager);
        var managerToken = factory.IssueBranchToken(managerMembership);
        var date = SpLocalDateNow();

        var open = await _client.PutAuthAsync("/timeentry", MemberTap(op.Id, date, TimeEntryTapAction.Open), memberToken);
        open.StatusCode.ShouldBe(HttpStatusCode.OK);
        var opened = await open.ReadContentAsync<ResponseTimeEntryJson>();

        // The manager's add starts after the Member's request has read the day and before it commits. Unserialized
        // it commits first and the tap's save is refused as stale; serialized it waits for the tap and then applies.
        Task<HttpResponseMessage>? managerWrite = null;
        using var managerClient = factory.CreateClient();
        var interceptor = factory.Services.GetRequiredService<ArmableCommandInterceptor>();
        using (interceptor.Arm(
                   command => command.CommandText.Contains("FROM \"TimeEntries\"", StringComparison.Ordinal)
                              && command.CommandText.Contains("SELECT", StringComparison.Ordinal),
                   async _ =>
                   {
                       managerWrite = managerClient.PostAuthAsync(
                           $"/timeentry/{opened.Id}/segment",
                           new RequestAddTimeEntrySegmentJson
                           {
                               ClockIn = date.AddMinutes(5),
                               ClockOut = date.AddMinutes(10)
                           },
                           managerToken);
                       await Task.WhenAny(managerWrite, Task.Delay(TimeSpan.FromSeconds(1)));
                   }))
        {
            var close = await _client.PutAuthAsync("/timeentry", MemberTap(op.Id, date, TimeEntryTapAction.Close), memberToken);
            (managerWrite is not null).ShouldBeTrue("the manager write started while the tap held the day");
            var managerResponse = await managerWrite!;
            close.StatusCode.ShouldBe(HttpStatusCode.OK, await close.Content.ReadAsStringAsync());
            managerResponse.StatusCode.ShouldBe(HttpStatusCode.Created, await managerResponse.Content.ReadAsStringAsync());
        }

        var persisted = await ReloadAsync(opened.Id);
        persisted.Segments.Count(segment => segment.Active).ShouldBe(2);
        persisted.Segments.Where(segment => segment.Active).ShouldAllBe(segment => segment.ClockOut != null);
    }

    [Fact]
    public async Task ManagerRemoveSegment_ShouldKeepBothWrites_WhenMemberTapsBetweenReadAndCommit()
    {
        var (member, branch, _, memberToken) = await factory.SeedFullBranchContextAsync("TEUnguardedRemoveTap", Role.Member);
        await factory.SeedSettingAsync(branch.Id);
        var op = await factory.SeedOperatorAsync(branch.Id, userId: member.Id);
        var manager = await factory.SeedUserAsync();
        var managerMembership = await factory.SeedBranchUserAsync(manager.Id, branch.Id, Role.Manager);
        var managerToken = factory.IssueBranchToken(managerMembership);
        var date = SpLocalDateNow();

        var open = await _client.PutAuthAsync("/timeentry", MemberTap(op.Id, date, TimeEntryTapAction.Open), memberToken);
        var opened = await open.ReadContentAsync<ResponseTimeEntryJson>();
        var close = await _client.PutAuthAsync("/timeentry", MemberTap(op.Id, date, TimeEntryTapAction.Close), memberToken);
        close.StatusCode.ShouldBe(HttpStatusCode.OK);
        var closed = await close.ReadContentAsync<ResponseTimeEntryJson>();
        var firstSegmentId = closed.Segments.Single().Id;

        Task<HttpResponseMessage>? tapWrite = null;
        using var memberClient = factory.CreateClient();
        var interceptor = factory.Services.GetRequiredService<ArmableCommandInterceptor>();
        using (interceptor.Arm(
                   // The tracked segment load (it joins the operator), after the removal took the day.
                   command => command.CommandText.Contains("FROM \"TimeEntrySegments\"", StringComparison.Ordinal)
                              && command.CommandText.Contains("\"Operators\"", StringComparison.Ordinal),
                   async _ =>
                   {
                       tapWrite = memberClient.PutAuthAsync(
                           "/timeentry",
                           MemberTap(op.Id, date, TimeEntryTapAction.Open),
                           memberToken);
                       await Task.WhenAny(tapWrite, Task.Delay(TimeSpan.FromSeconds(1)));
                   }))
        {
            var remove = await _client.DeleteAuthAsync($"/timeentry/segment/{firstSegmentId}", managerToken);
            (tapWrite is not null).ShouldBeTrue("the tap started while the removal held the day");
            var tapResponse = await tapWrite!;
            remove.StatusCode.ShouldBe(HttpStatusCode.OK, await remove.Content.ReadAsStringAsync());
            tapResponse.StatusCode.ShouldBe(HttpStatusCode.OK, await tapResponse.Content.ReadAsStringAsync());
        }

        var persisted = await ReloadAsync(opened.Id);
        persisted.Segments.Single(segment => segment.Id == firstSegmentId).Active.ShouldBeFalse();
        persisted.Segments.Count(segment => segment.Active && segment.ClockOut == null).ShouldBe(1);
    }

    [Fact]
    public async Task ParallelTapsAndAdds_ShouldNeverAnswerStale_WhenNoIfMatchIsSent()
    {
        var (member, branch, _, memberToken) = await factory.SeedFullBranchContextAsync("TEUnguardedRace", Role.Member);
        await factory.SeedSettingAsync(branch.Id);
        var op = await factory.SeedOperatorAsync(branch.Id, userId: member.Id);
        var manager = await factory.SeedUserAsync();
        var managerMembership = await factory.SeedBranchUserAsync(manager.Id, branch.Id, Role.Manager);
        var managerToken = factory.IssueBranchToken(managerMembership);
        var date = SpLocalDateNow();

        var open = await _client.PutAuthAsync("/timeentry", MemberTap(op.Id, date, TimeEntryTapAction.Open), memberToken);
        var opened = await open.ReadContentAsync<ResponseTimeEntryJson>();
        var refusals = new List<string>();
        var managerAdds = 0;

        for (var round = 0; round < 12; round++)
        {
            using var memberClient = factory.CreateClient();
            using var managerClient = factory.CreateClient();
            var action = round % 2 == 0 ? TimeEntryTapAction.Close : TimeEntryTapAction.Open;
            var start = date.AddMinutes(1 + round * 2);
            var tap = memberClient.PutAuthAsync("/timeentry", MemberTap(op.Id, date, action), memberToken);
            var add = managerClient.PostAuthAsync(
                $"/timeentry/{opened.Id}/segment",
                new RequestAddTimeEntrySegmentJson { ClockIn = start, ClockOut = start.AddSeconds(30) },
                managerToken);
            await Task.WhenAll(tap, add);
            var tapResponse = await tap;
            var addResponse = await add;
            foreach (var response in new[] { tapResponse, addResponse })
            {
                if (response.StatusCode == HttpStatusCode.Conflict)
                    refusals.Add(await response.Content.ReadAsStringAsync());
            }

            if (addResponse.StatusCode == HttpStatusCode.Created)
                managerAdds++;
        }

        refusals.ShouldBeEmpty();
        managerAdds.ShouldBe(12);
    }

    private async Task<server.Domain.Entities.TimeEntry> ReloadAsync(Guid id)
    {
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<ServerDbContext>();
        return await db.TimeEntries.AsNoTracking().Include(entry => entry.Segments).SingleAsync(entry => entry.Id == id);
    }

    private static object MemberTap(Guid operatorId, DateTime date, TimeEntryTapAction action) =>
        new { OperatorId = operatorId, Date = date, Status = TimeEntryStatus.Present, Action = action };

    private static DateTime SpLocalDateNow()
    {
        var spTimeZone = TimeZoneInfo.FindSystemTimeZoneById("America/Sao_Paulo");
        return DateTime.SpecifyKind(TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, spTimeZone).Date, DateTimeKind.Unspecified);
    }
}
