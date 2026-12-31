using Microsoft.EntityFrameworkCore;
using server.Domain.Entities;
using server.Domain.Interfaces;

namespace server.Infrastructure.Repositories;

internal sealed class OperatedOnboardingRepository(ServerDbContext db) : IOperatedOnboardingRepository
{
    public Task<OperatedOnboarding?> Get(Guid requestId) => db.OperatedOnboardings
        .Include(x => x.Branch).Include(x => x.OwnerInvitation).SingleOrDefaultAsync(x => x.RequestId == requestId);
    public Task<OperatedOnboarding?> GetAsNoTracking(Guid requestId) => db.OperatedOnboardings.AsNoTracking()
        .Include(x => x.Branch).Include(x => x.OwnerInvitation).SingleOrDefaultAsync(x => x.RequestId == requestId);
    public async Task Add(OperatedOnboarding record) => await db.OperatedOnboardings.AddAsync(record);
    public async Task<(IReadOnlyList<OperatedOnboarding> Items, int Total)> ListNewestFirstAsNoTracking(int page, int pageSize, CancellationToken ct = default)
    {
        var query = db.OperatedOnboardings.AsNoTracking();
        var total = await query.CountAsync(ct);
        var items = await query.Include(x => x.Branch).Include(x => x.OwnerInvitation)
            .OrderByDescending(x => x.CreatedAt).ThenByDescending(x => x.RequestId)
            .Skip((page - 1) * pageSize).Take(pageSize).ToListAsync(ct);
        return (items, total);
    }
}
