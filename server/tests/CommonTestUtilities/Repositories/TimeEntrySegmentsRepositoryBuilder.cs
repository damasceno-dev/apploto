using NSubstitute;
using server.Domain.Entities;
using server.Domain.Interfaces;

namespace CommonTestUtilities.Repositories;

public class TimeEntrySegmentsRepositoryBuilder
{
    private readonly ITimeEntrySegmentsRepository _repository = Substitute.For<ITimeEntrySegmentsRepository>();

    public TimeEntrySegmentsRepositoryBuilder GetActiveByIdAndBranchIdReturns(
        Guid segmentId,
        Guid branchId,
        TimeEntrySegment? result)
    {
        _repository.GetActiveByIdAndBranchId(
                Arg.Is<Guid>(value => value == segmentId),
                Arg.Is<Guid>(value => value == branchId))
            .Returns(result);
        // Writers look the day key up untracked before taking the employee-day lock.
        _repository.GetActiveDayKeyByIdAndBranchIdAsNoTracking(
                Arg.Is<Guid>(value => value == segmentId),
                Arg.Is<Guid>(value => value == branchId))
            .Returns(result is null ? null : new server.Domain.Models.TimeEntryDayKey(result.TimeEntry.OperatorId, result.TimeEntry.Date));
        return this;
    }

    public TimeEntrySegmentsRepositoryBuilder GetActiveByIdAndBranchIdAsNoTrackingReturns(
        Guid segmentId,
        Guid branchId,
        TimeEntrySegment? result)
    {
        _repository.GetActiveByIdAndBranchIdAsNoTracking(
                Arg.Is<Guid>(value => value == segmentId),
                Arg.Is<Guid>(value => value == branchId))
            .Returns(result);
        return this;
    }

    public ITimeEntrySegmentsRepository Build()
    {
        return _repository;
    }
}
