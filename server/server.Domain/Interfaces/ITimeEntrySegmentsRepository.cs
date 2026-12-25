using server.Domain.Entities;

namespace server.Domain.Interfaces;

public interface ITimeEntrySegmentsRepository
{
    Task Add(TimeEntrySegment segment);
    Task<TimeEntrySegment?> GetActiveByIdAndBranchId(Guid segmentId, Guid branchId);
    Task<TimeEntrySegment?> GetActiveByIdAndBranchIdAsNoTracking(Guid segmentId, Guid branchId);

    /// <summary>The employee day of an active segment of the branch, read untracked; null when there is none.</summary>
    Task<server.Domain.Models.TimeEntryDayKey?> GetActiveDayKeyByIdAndBranchIdAsNoTracking(Guid segmentId, Guid branchId);
}
