using Microsoft.EntityFrameworkCore;
using server.Domain.Entities;
using server.Domain.Interfaces;

namespace server.Infrastructure.Repositories;

internal class GoLiveHistoryRepository(ServerDbContext db) : IGoLiveHistoryRepository
{
    public async Task Add<T>(T row, CancellationToken ct) where T : EntityBase => await db.Set<T>().AddAsync(row, ct);
    public async Task<bool> HasCashboxHistory(Guid branchId, Guid accountId, CancellationToken ct) =>
        await db.DailyCloses.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.AccountId == accountId, ct)
        || await db.OpeningCounts.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.AccountId == accountId, ct);

    public async Task<bool> HasOperationsThrough(Guid branchId, DateTime through, CancellationToken ct)
    {
        var day = through.Date;
        return await db.DailyCloses.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.Date <= day, ct)
            || await db.Transactions.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.Date <= day && x.GoLiveOpeningId == null, ct)
            || await db.SettlementEvents.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.PostedOn <= day, ct)
            || await db.BankReceipts.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.PostedOn <= day, ct)
            || await db.TimeEntries.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.Date <= day, ct)
            || await db.HourBankEntries.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.PostedOn <= day, ct)
            || await db.EmployeePayItems.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.PostedOn <= day, ct)
            || await db.SpecialDraws.AsNoTracking().AnyAsync(x => x.BranchId == branchId && x.PostedOn <= day, ct);
    }
}
