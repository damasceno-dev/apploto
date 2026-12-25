namespace server.Domain.Interfaces;

/// <summary>
/// Owns the branch-wide transaction boundary shared by month locking and every write whose
/// effective date is governed by <c>Setting.LockDate</c>. Shared holders may run concurrently;
/// the lock-month command takes the exclusive form.
/// </summary>
public interface IMonthLockCoordination
{
    Task<IMonthLockCoordinationScope?> TryAcquireShared(Guid branchId, CancellationToken ct = default);
    Task<IMonthLockCoordinationScope?> TryAcquireExclusive(Guid branchId, CancellationToken ct = default);
}

public interface IMonthLockCoordinationScope : IAsyncDisposable
{
    Task Complete(CancellationToken ct = default);

    /// <summary>
    /// Serializes every writer of one employee's time-entry day inside this scope's transaction, so a write that
    /// sends no <c>If-Match</c> reads the day only after any concurrent write to it has committed (spec §6.7).
    /// Returns <c>false</c> when the day stays held past the coordination timeout.
    /// </summary>
    Task<bool> TryLockEmployeeDay(Guid operatorId, DateTime date, CancellationToken ct = default);
}
