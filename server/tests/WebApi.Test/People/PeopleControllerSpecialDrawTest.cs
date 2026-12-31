using System.Net;
using Microsoft.EntityFrameworkCore;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using Shouldly;
using WebApi.Test.Infrastructure;
using WebApi.Test.Sessions;
using Xunit;
namespace WebApi.Test.People;

[Collection(ServerApiCollection.Name)]
public class PeopleControllerSpecialDrawTest(ServerWebApplicationFactory factory)
{
    private readonly HttpClient client=factory.CreateClient();
    private static DateTime SameMonthStartDay()
    {
        var today=SessionFlow.LocalToday();
        return today.AddDays(1).Month==today.Month?today:today.AddDays(-1);
    }

    [Fact]
    public async Task PostedOfficialSpecialFee_ExplicitAllocation_UnknownRemainder_RetirementAndCancellation_DoNotChangeFinancialSource()
    {
        var today=SameMonthStartDay();
        using var clock=factory.FreezeBranchLocalTime(today.AddHours(10));
        var s=await FinancialDayScenario.CreateAsync(factory,client,"M98Draw",businessDate:today);
        var session=await s.StartAsync();
        await s.SaveOkAsync(session,1050,fields:FinancialDayScenario.Fields(bolao:35,special:15));
        await client.ConferAsync(session,s.MemberA.Token);
        await client.SubmitAsync(session,s.MemberA.Token);
        var effect=await factory.ReadDb(db=>db.SessionFieldEffects.AsNoTracking().SingleAsync(e=>e.SessionId==session && e.Field==SessionCloseField.SpecialFee));
        var financialBefore=await s.RowsAsync();
        var drawRequest=new RequestSpecialDrawJson{Name="Sorteio sintético <sem inferência>",Modality="Modalidade explícita",Contest="Concurso 123",PeriodFrom=today,PeriodTo=today,Prize=1000000,PostedOn=today,Reason="Catálogo de demonstração",Evidence="Fixture sintética"};
        async Task<T> Create<T>(string route,object request) where T:class
        {
            var response=await client.PostAuthAsync("/people/"+route,request,s.Manager.Token,Guid.NewGuid().ToString("N"));
            response.StatusCode.ShouldBe(HttpStatusCode.Created,await response.Content.ReadAsStringAsync());return await response.ReadContentAsync<T>();
        }
        var draw=await Create<ResponseSpecialDrawJson>("special-draw",drawRequest);
        // The first allocation is reachable from a read: the statement lists the official fee and its effect id.
        var statementUrl=$"/report/employee-statement?operatorId={s.MemberA.Operator!.Id}&year={today.Year}&month={today.Month}";
        var unallocated=(await (await client.GetAuthAsync(statementUrl,s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>()).SpecialDraws.Fees.Single();
        unallocated.SessionFieldEffectId.ShouldBe(effect.Id);unallocated.SessionId.ShouldBe(session);unallocated.Revision.ShouldBe(effect.Revision);
        unallocated.Value.ShouldBe(15);unallocated.Official.ShouldBeTrue();unallocated.AllocatedAmount.ShouldBe(0);
        var request=new RequestSpecialDrawAllocationJson{DrawId=draw.Id,SessionId=session,SessionFieldEffectId=effect.Id,SourceRevision=effect.Revision,SourceDate=today,Amount=8,PostedOn=today,Reason="Distribuição documental",Evidence="Documento sintético de venda"};
        var allocation=await Create<ResponseSpecialDrawAllocationJson>("special-draw-allocation",request);
        // A second independent allocation cannot force all fees onto a draw.
        (await client.PostAuthAsync("/people/special-draw-allocation",request,s.Manager.Token,Guid.NewGuid().ToString("N"))).StatusCode.ShouldBe(HttpStatusCode.Conflict);
        var url=$"/report/employee-statement?operatorId={s.MemberA.Operator!.Id}&year={today.Year}&month={today.Month}";
        var report=await (await client.GetAuthAsync(url,s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>();
        report.SpecialDraws.SourceFeeTotal.ShouldBe(15);report.SpecialDraws.AllocatedFeeTotal.ShouldBe(8);report.SpecialDraws.UnallocatedFeeTotal.ShouldBe(7);
        report.SpecialDraws.Draws.Single().DrawId.ShouldBe(draw.Id);report.SpecialDraws.SourceMappingComplete.ShouldBeTrue();
        report.SpecialDraws.Fees.Single().AllocatedAmount.ShouldBe(8);
        clock.AdvanceTo(today.AddDays(1).AddHours(10));
        drawRequest.PreviousId=draw.Id;drawRequest.Enabled=false;drawRequest.PostedOn=today.AddDays(1);
        var retirement=await client.PostAuthAsync($"/people/special-draw/{draw.Id}/revision",drawRequest,s.Manager.Token,Guid.NewGuid().ToString("N"),draw.Version);
        retirement.StatusCode.ShouldBe(HttpStatusCode.Created,await retirement.Content.ReadAsStringAsync());
        request.PreviousId=allocation.Id;request.Cancelled=true;request.PostedOn=today.AddDays(1);
        var cancel=await client.PostAuthAsync($"/people/special-draw-allocation/{allocation.Id}/revision",request,s.Manager.Token,Guid.NewGuid().ToString("N"),allocation.Version);
        cancel.StatusCode.ShouldBe(HttpStatusCode.Created,await cancel.Content.ReadAsStringAsync());
        var prior=await (await client.GetAuthAsync(url+$"&asOfDate={today:yyyy-MM-dd}",s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>();
        prior.SpecialDraws.AllocatedFeeTotal.ShouldBe(8);prior.SpecialDraws.Draws.Single().Name.ShouldBe(drawRequest.Name);
        var current=await (await client.GetAuthAsync(url,s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>();
        current.SpecialDraws.AllocatedFeeTotal.ShouldBe(0);current.SpecialDraws.UnallocatedFeeTotal.ShouldBe(15);
        current.SpecialDraws.Fees.Single().AllocatedAmount.ShouldBe(0);
        (await factory.ReloadAsync<SessionFieldEffect>(effect.Id))!.Value.ShouldBe(15);
        var financialAfter=await s.RowsAsync();financialAfter.Select(r=>(r.Id,r.Value,r.Status)).ShouldBe(financialBefore.Select(r=>(r.Id,r.Value,r.Status)));
    }

    [Fact]
    public async Task StatementCutoff_ShowsSpecialFeeAsPublishedThen_NotItsLaterRevision()
    {
        var today=SameMonthStartDay();
        using var clock=factory.FreezeBranchLocalTime(today.AddHours(10));
        var s=await FinancialDayScenario.CreateAsync(factory,client,"M98FeeCutoff",businessDate:today);
        var session=await s.StartAsync();
        await s.SaveOkAsync(session,1050,fields:FinancialDayScenario.Fields(bolao:35,special:15));
        await client.ConferAsync(session,s.MemberA.Token);
        await client.SubmitAsync(session,s.MemberA.Token);
        var url=$"/report/employee-statement?operatorId={s.MemberA.Operator!.Id}&year={today.Year}&month={today.Month}";
        async Task<ResponseSpecialFeeSourceJson> Fee(string extra="")=>(await (await client.GetAuthAsync(url+extra,s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>()).SpecialDraws.Fees.Single();
        var published=await Fee();
        published.Revision.ShouldBe(1);published.Value.ShouldBe(15);published.Official.ShouldBeTrue();
        // The next day the session is recalled and republished with another special fee.
        clock.AdvanceTo(today.AddDays(1).AddHours(10));
        (await client.PostAuthAsync($"/session/{session}/recall",s.Manager.Token)).StatusCode.ShouldBe(HttpStatusCode.OK);
        var recalled=await Fee($"&asOfDate={today:yyyy-MM-dd}");
        recalled.Revision.ShouldBe(1);recalled.Value.ShouldBe(15);recalled.Official.ShouldBeTrue();
        await s.SaveOkAsync(session,1055,fields:FinancialDayScenario.Fields(bolao:35,special:20),actor:s.Manager);
        await client.ConferAsync(session,s.Manager.Token);
        await client.SubmitAsync(session,s.Manager.Token);
        var current=await Fee();
        current.Revision.ShouldBeGreaterThan(1);current.Value.ShouldBe(20);current.Official.ShouldBeTrue();
        var atCutoff=await Fee($"&asOfDate={today:yyyy-MM-dd}");
        atCutoff.SessionFieldEffectId.ShouldBe(current.SessionFieldEffectId);
        atCutoff.Revision.ShouldBe(1);atCutoff.Value.ShouldBe(15);atCutoff.Official.ShouldBeTrue();
        // The earlier view still names the source a new allocation must target.
        atCutoff.CurrentRevision.ShouldBe(current.Revision);atCutoff.CurrentValue.ShouldBe(20);atCutoff.CurrentOfficial.ShouldBeTrue();atCutoff.CurrentAllocatedAmount.ShouldBe(0);
        var drawRequest=new RequestSpecialDrawJson{Name="Sorteio do corte",Modality="Modalidade explícita",Contest="Concurso 7",PeriodFrom=today,PeriodTo=today.AddDays(1),Prize=1000,PostedOn=today.AddDays(1),Reason="Catálogo de demonstração",Evidence="Fixture sintética"};
        var drawResponse=await client.PostAuthAsync("/people/special-draw",drawRequest,s.Manager.Token,Guid.NewGuid().ToString("N"));
        drawResponse.StatusCode.ShouldBe(HttpStatusCode.Created);
        var draw=await drawResponse.ReadContentAsync<ResponseSpecialDrawJson>();
        RequestSpecialDrawAllocationJson Allocation(int revision)=>new(){DrawId=draw.Id,SessionId=session,SessionFieldEffectId=atCutoff.SessionFieldEffectId,SourceRevision=revision,SourceDate=today,Amount=5,PostedOn=today.AddDays(1),Reason="Distribuição documental",Evidence="Documento sintético"};
        (await client.PostAuthAsync("/people/special-draw-allocation",Allocation(atCutoff.Revision),s.Manager.Token,Guid.NewGuid().ToString("N"))).StatusCode.ShouldNotBe(HttpStatusCode.Created);
        var allocated=await client.PostAuthAsync("/people/special-draw-allocation",Allocation(atCutoff.CurrentRevision),s.Manager.Token,Guid.NewGuid().ToString("N"));
        allocated.StatusCode.ShouldBe(HttpStatusCode.Created,await allocated.Content.ReadAsStringAsync());
        var afterAllocation=await Fee($"&asOfDate={today:yyyy-MM-dd}");
        afterAllocation.AllocatedAmount.ShouldBe(0);afterAllocation.CurrentAllocatedAmount.ShouldBe(5);
    }

    [Fact]
    public async Task StatementCutoff_DoesNotReportAFeeSubmittedAfterIt_AsOfficial()
    {
        var today=SameMonthStartDay();
        using var clock=factory.FreezeBranchLocalTime(today.AddHours(10));
        var s=await FinancialDayScenario.CreateAsync(factory,client,"M98FeeLate",businessDate:today);
        var session=await s.StartAsync();
        await s.SaveOkAsync(session,1050,fields:FinancialDayScenario.Fields(bolao:35,special:15));
        clock.AdvanceTo(today.AddDays(1).AddHours(10));
        await client.ConferAsync(session,s.Manager.Token);
        await client.SubmitAsync(session,s.Manager.Token);
        var url=$"/report/employee-statement?operatorId={s.MemberA.Operator!.Id}&year={today.Year}&month={today.Month}";
        async Task<ResponseSpecialFeeSourceJson> Fee(string extra="")=>(await (await client.GetAuthAsync(url+extra,s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>()).SpecialDraws.Fees.Single();
        (await Fee()).Official.ShouldBeTrue();
        var before=await Fee($"&asOfDate={today:yyyy-MM-dd}");
        before.Value.ShouldBe(15);before.Official.ShouldBeFalse();
        before.CurrentOfficial.ShouldBeTrue();before.CurrentValue.ShouldBe(15);
    }

    [Fact]
    public async Task StatementCutoff_ZeroFeeSubmittedLater_StaysUnofficialAtTheEarlierCutoff()
    {
        var today=SameMonthStartDay();
        using var clock=factory.FreezeBranchLocalTime(today.AddHours(10));
        var s=await FinancialDayScenario.CreateAsync(factory,client,"M98ZeroLate",businessDate:today);
        var session=await s.StartAsync();
        await s.SaveOkAsync(session,1050,fields:FinancialDayScenario.Fields(bolao:35,special:15));
        await s.SaveOkAsync(session,1035,fields:FinancialDayScenario.Fields(bolao:35,special:0));
        var url=$"/report/employee-statement?operatorId={s.MemberA.Operator!.Id}&year={today.Year}&month={today.Month}&asOfDate={today:yyyy-MM-dd}";
        async Task<ResponseSpecialDrawTotalsJson> AtCutoff()=>(await (await client.GetAuthAsync(url,s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>()).SpecialDraws;
        var draft=await AtCutoff();
        draft.Fees.Single().Value.ShouldBe(0);draft.Fees.Single().Official.ShouldBeFalse();draft.SourceMappingComplete.ShouldBeFalse();
        clock.AdvanceTo(today.AddDays(1).AddHours(10));
        await client.ConferAsync(session,s.Manager.Token);
        await client.SubmitAsync(session,s.Manager.Token);
        var later=await AtCutoff();
        later.Fees.Single().Official.ShouldBeFalse();later.SourceMappingComplete.ShouldBeFalse();
        later.Fees.Single().CurrentOfficial.ShouldBeTrue();
    }

    [Fact]
    public async Task StatementCutoff_ZeroFeeSubmittedByTheCutoff_StaysOfficial()
    {
        var today=SameMonthStartDay();
        using var clock=factory.FreezeBranchLocalTime(today.AddHours(10));
        var s=await FinancialDayScenario.CreateAsync(factory,client,"M98ZeroOnTime",businessDate:today);
        var session=await s.StartAsync();
        await s.SaveOkAsync(session,1050,fields:FinancialDayScenario.Fields(bolao:35,special:15));
        await s.SaveOkAsync(session,1035,fields:FinancialDayScenario.Fields(bolao:35,special:0));
        await client.ConferAsync(session,s.MemberA.Token);
        await client.SubmitAsync(session,s.MemberA.Token);
        clock.AdvanceTo(today.AddDays(1).AddHours(10));
        var url=$"/report/employee-statement?operatorId={s.MemberA.Operator!.Id}&year={today.Year}&month={today.Month}&asOfDate={today:yyyy-MM-dd}";
        var atCutoff=(await (await client.GetAuthAsync(url,s.Manager.Token)).ReadContentAsync<ResponseEmployeeStatementJson>()).SpecialDraws;
        atCutoff.Fees.Single().Value.ShouldBe(0);atCutoff.Fees.Single().Official.ShouldBeTrue();atCutoff.SourceMappingComplete.ShouldBeTrue();
    }
}
