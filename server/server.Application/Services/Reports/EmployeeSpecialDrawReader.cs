using server.Application.Services.Transactions;
using server.Application.UseCases.People;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Interfaces;
using server.Domain.Models;
using server.Exceptions;
using server.Exceptions.Exceptions;
namespace server.Application.Services.Reports;

public class EmployeeSpecialDrawReader(IEmployeeRecordsRepository records, IEmployeeStatementSources sources, IBranchClock clock)
{
    public async Task<ResponseSpecialDrawTotalsJson> Read(
        Guid branch,
        Guid person,
        DateTime from,
        DateTime to,
        DateTime cutoff,
        CancellationToken ct,
        IReadOnlyList<EmployeeCommissionBasisSource>? preloadedBasis = null)
    {
        to = to < cutoff ? to : cutoff;
        var everyAllocation = await records.List<SpecialDrawAllocation>(branch, ct);
        var allAllocations = everyAllocation.Where(r => r.PostedOn <= to).ToList();
        var periodEffectIds = allAllocations.Where(a => a.PostedOn >= from).Select(a => a.SessionFieldEffectId).Distinct().ToArray();
        var postedBasis = preloadedBasis ?? await sources.CommissionBasis(branch, person, from, to, ct);
        if (postedBasis.Count > 10000) throw new ConflictException(ResourcesErrorMessages.PEOPLE_REPORT_TOO_LARGE);
        var present = (await sources.SpecialFees(branch, person, from, to, ct, periodEffectIds, postedBasis.Select(b => b.SessionId).OfType<Guid>().Distinct().ToArray()))
            .ToDictionary(f => f.Id);
        var fees = present.Values.Select(f => AtCutoff(f, to)).ToList();
        if (fees.Count > 10000) throw new ConflictException(ResourcesErrorMessages.PEOPLE_REPORT_TOO_LARGE);
        var history = (await records.List<SpecialDraw>(branch, ct)).Where(r => r.PostedOn <= to).ToList();
        if (history.Count > 10000) throw new ConflictException(ResourcesErrorMessages.PEOPLE_REPORT_TOO_LARGE);
        var byId = history.ToDictionary(d => d.Id);
        var roots = new Dictionary<Guid, Guid>();
        Guid Root(Guid id)
        {
            var path = new HashSet<Guid>();
            var current = id;
            while (!roots.ContainsKey(current))
            {
                if (!path.Add(current) || !byId.TryGetValue(current, out var draw)) throw new ConflictException(ResourcesErrorMessages.PEOPLE_SOURCE_UNAVAILABLE);
                if (draw.PreviousId is not { } parent) { roots[current] = current; break; }
                current = parent;
            }
            foreach (var ancestor in path) roots[ancestor] = roots[current];
            return roots[id];
        }
        foreach (var draw in history) Root(draw.Id);
        var names = PeopleHistory.Heads(history, d => d.PreviousId).ToDictionary(d => Root(d.Id), d => d.Name);
        var feeIds = fees.Select(f => f.Id).ToHashSet();
        var allocations = allAllocations.Where(r => feeIds.Contains(r.SessionFieldEffectId)).ToList();
        if (allocations.Count > 10000) throw new ConflictException(ResourcesErrorMessages.PEOPLE_REPORT_TOO_LARGE);
        var periodAllocations = allocations.Where(a => a.PostedOn >= from).ToList();
        var heads = PeopleHistory.Heads(allocations, r => r.PreviousId).Where(r => !r.Cancelled).ToList();
        var currentHeads = PeopleHistory.Heads(everyAllocation.Where(r => feeIds.Contains(r.SessionFieldEffectId)).ToList(), r => r.PreviousId).Where(r => !r.Cancelled).ToList();
        var unknown = fees.Where(f => !f.Official || heads.Any(a => a.SessionFieldEffectId == f.Id && (a.SourceRevision != f.Revision || a.SourceValue != f.Value)) || heads.Where(a => a.SessionFieldEffectId == f.Id).Sum(a => a.Amount) > f.Value).Select(f => f.Id).ToList();
        var mappedTransactions = fees.Where(f => f.Official).SelectMany(f => (f.TransactionHistory ?? []).Concat(f.TransactionId is { } id ? [id] : [])).ToHashSet();
        var unmapped = postedBasis.Where(s => s.Component == server.Domain.Entities.Enums.CommissionBasisComponent.SpecialDrawServiceFee && !mappedTransactions.Contains(s.TransactionId ?? s.SourceId)).ToList();
        unknown.AddRange(unmapped.Select(s => s.SourceId));
        var allocated = periodAllocations.Sum(a => a.SignedContribution);
        var total = postedBasis.Where(s => s.Component == server.Domain.Entities.Enums.CommissionBasisComponent.SpecialDrawServiceFee).Sum(s => s.SignedAmount);
        return new ResponseSpecialDrawTotalsJson
        {
            AsOfDate = cutoff,
            History = history.Select(r => r.ToResponse()).ToList(),
            Allocations = periodAllocations.Select(r => r.ToResponse()).ToList(),
            Fees = fees.Select(f => new ResponseSpecialFeeSourceJson
            {
                SessionFieldEffectId = f.Id,
                SessionId = f.SessionId,
                SourceDate = f.SourceDate,
                Revision = f.Revision,
                Value = f.Value,
                Official = f.Official,
                AllocatedAmount = heads.Where(a => a.SessionFieldEffectId == f.Id).Sum(a => a.Amount),
                CurrentRevision = present[f.Id].Revision,
                CurrentValue = present[f.Id].Value,
                CurrentOfficial = present[f.Id].Official,
                CurrentAllocatedAmount = currentHeads.Where(a => a.SessionFieldEffectId == f.Id).Sum(a => a.Amount)
            }).ToList(),
            UnmappedSourceFeeTotal = unmapped.Sum(s => s.SignedAmount),
            SourceFeeTotal = total,
            AllocatedFeeTotal = allocated,
            UnallocatedFeeTotal = total - allocated,
            SourceMappingComplete = unknown.Count == 0,
            UnmappedSourceIds = unknown,
            Draws = periodAllocations.GroupBy(a => Root(a.DrawId)).Select(g => new ResponseSpecialDrawTotalJson
            {
                DrawId = g.Key,
                Name = names[g.Key],
                AllocatedFee = g.Sum(a => a.SignedContribution)
            }).OrderBy(d => d.Name).ThenBy(d => d.DrawId).ToList()
        };
    }

    /// <summary>
    /// The fee as published at an earlier statement cutoff: the latest revision whose fee transaction an official
    /// submission had published by that business date and that was not cancelled by then. Publication history is the
    /// commission fee postings captured at each official submission; a session without them has no known publication
    /// at a past cutoff and is not reported as official. A cutoff of today keeps the current state.
    /// </summary>
    /// <summary>
    /// A zero fee creates no transaction or posting to publish. It was official at the cutoff only when its session is
    /// still submitted, that submission happened by the cutoff, and the zero was recorded before it; recall and
    /// rejection clear the submission time and a resubmission replaces it, so an earlier submission is not known.
    /// </summary>
    private bool ZeroSubmittedBy(SpecialFeeSource fee, SpecialFeeRevisionState recorded, DateTime cutoff) =>
        recorded.Value == 0 && fee.Official && fee.SessionSubmittedAt is { } submitted &&
        clock.LocalBusinessDate(submitted) <= cutoff && recorded.RecordedAt <= submitted;

    private SpecialFeeSource AtCutoff(SpecialFeeSource fee, DateTime cutoff)
    {
        if (cutoff >= clock.LocalBusinessDate(clock.UtcNow()) || fee.Revisions is not { Count: > 0 } revisions) return fee;
        bool Live(DateTime? at) => at is not { } value || clock.LocalBusinessDate(value) > cutoff;
        var published = fee.PublicationHistoryKnown
            ? revisions.Where(r => r.PublishedOn is { } on && on <= cutoff && Live(r.TransactionCancelledAt)).MaxBy(r => r.Revision)
            : null;
        if (published is not null)
            return fee with { Revision = published.Revision, Value = published.Value, TransactionId = published.TransactionId, Official = true };
        var recorded = revisions.Where(r => clock.LocalBusinessDate(r.RecordedAt) <= cutoff).MaxBy(r => r.Revision);
        return recorded is null
            ? fee with { Official = false }
            : fee with { Revision = recorded.Revision, Value = recorded.Value, TransactionId = recorded.TransactionId, Official = ZeroSubmittedBy(fee, recorded, cutoff) };
    }
}
