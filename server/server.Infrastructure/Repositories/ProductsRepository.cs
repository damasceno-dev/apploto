using Microsoft.EntityFrameworkCore;
using server.Domain.Entities;
using server.Domain.Interfaces;

namespace server.Infrastructure.Repositories;

internal class ProductsRepository(ServerDbContext dbContext) : IProductsRepository
{
    public async Task AddRange(IEnumerable<Product> products)
    {
        await dbContext.Products.AddRangeAsync(products);
    }

    public async Task Add(Product product)
    {
        await dbContext.Products.AddAsync(product);
    }

    public async Task<Product?> GetActiveByIdAndBranchId(Guid id, Guid branchId)
    {
        return await dbContext.Products
            .FirstOrDefaultAsync(p => p.Id == id && p.BranchId == branchId && p.Active);
    }

    public async Task<Product?> GetActiveByIdAndBranchIdAsNoTracking(Guid id, Guid branchId)
    {
        return await dbContext.Products
            .AsNoTracking()
            .FirstOrDefaultAsync(p => p.Id == id && p.BranchId == branchId && p.Active);
    }

    public async Task<IReadOnlyList<Product>> ListActiveByBranchIdAsNoTracking(
        Guid branchId,
        CancellationToken ct = default)
    {
        return await dbContext.Products
            .AsNoTracking()
            .Where(p => p.BranchId == branchId && p.Active)
            .OrderBy(p => p.DisplayOrder)
            .ThenBy(p => p.Id)
            .ToListAsync(ct);
    }

    public async Task<IReadOnlyList<Product>> ListActiveByIdsAndBranchIdAsNoTracking(
        IEnumerable<Guid> productIds,
        Guid branchId,
        CancellationToken ct = default)
    {
        var idList = productIds.ToList();
        return await dbContext.Products
            .AsNoTracking()
            .Where(p => p.BranchId == branchId && p.Active && idList.Contains(p.Id))
            .ToListAsync(ct);
    }

    public async Task<IReadOnlyList<Product>> ListByIdsAndBranchIdAsNoTracking(
        IEnumerable<Guid> productIds,
        Guid branchId,
        CancellationToken ct = default)
    {
        var idList = productIds.ToList();
        return await dbContext.Products
            .AsNoTracking()
            .Where(p => p.BranchId == branchId && idList.Contains(p.Id))
            .ToListAsync(ct);
    }

    public async Task<Product?> GetActiveByBranchIdAndNameAsNoTracking(
        Guid branchId,
        string name,
        CancellationToken ct = default)
    {
        return await dbContext.Products
            .AsNoTracking()
            .FirstOrDefaultAsync(p => p.BranchId == branchId && p.Active && p.Name == name, ct);
    }

    public async Task<bool> ExistsActiveByBranchIdAndName(Guid branchId, string name, Guid? exceptId = null)
    {
        return await dbContext.Products
            .AsNoTracking()
            .AnyAsync(p =>
                p.BranchId == branchId &&
                p.Name == name &&
                p.Active &&
                (exceptId == null || p.Id != exceptId.Value));
    }

    public async Task<IReadOnlyList<Product>> ListByIdsAndBranchIdForShare(
        IEnumerable<Guid> productIds,
        Guid branchId,
        CancellationToken ct = default)
    {
        if (dbContext.Database.CurrentTransaction is null)
            throw new InvalidOperationException("A share-locked product read needs an open transaction.");
        var ids = productIds.Distinct().ToArray();
        if (ids.Length == 0)
            return [];
        return await dbContext.Products
            .FromSqlInterpolated($"SELECT * FROM \"Products\" WHERE \"BranchId\" = {branchId} AND \"Id\" = ANY({ids}) ORDER BY \"Id\" FOR SHARE")
            .AsNoTracking()
            .ToListAsync(ct);
    }
}
