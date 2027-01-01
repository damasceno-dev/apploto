using server.Domain.Entities;

namespace server.Domain.Interfaces;

public interface IGoLiveHistoryRepository
{
    Task Add<T>(T row, CancellationToken ct) where T : EntityBase;
    Task<bool> HasCashboxHistory(Guid branchId, Guid accountId, CancellationToken ct);

    /// <summary>
    /// True when the branch already holds operational records dated on or before <paramref name="through"/> that did not
    /// come from a go-live opening: sessions in any state, transactions, settlement and bank events, attendance, hour-bank,
    /// pay items and special draws. A source lock boundary must never freeze such records.
    /// </summary>
    Task<bool> HasOperationsThrough(Guid branchId, DateTime through, CancellationToken ct);
}
