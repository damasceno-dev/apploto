using server.Domain.Entities;

namespace server.Domain.Interfaces;

public interface IOperatedOnboardingRepository
{
    Task<OperatedOnboarding?> Get(Guid requestId);
    Task<OperatedOnboarding?> GetAsNoTracking(Guid requestId);
    Task Add(OperatedOnboarding record);

    /// <summary>One page of every onboarding, newest first (CreatedAt, then RequestId), with its branch and owner invitation.</summary>
    Task<(IReadOnlyList<OperatedOnboarding> Items, int Total)> ListNewestFirstAsNoTracking(int page, int pageSize, CancellationToken ct = default);
}
