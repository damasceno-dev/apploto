using NSubstitute;
using server.Domain.Entities;
using server.Domain.Interfaces;

namespace CommonTestUtilities.Repositories;

public class ProductsRepositoryBuilder
{
    private readonly IProductsRepository _repository = Substitute.For<IProductsRepository>();

    public ProductsRepositoryBuilder ListActiveByIdsAndBranchIdAsNoTrackingReturns(
        IEnumerable<Guid> productIds,
        Guid branchId,
        IReadOnlyList<Product> result)
    {
        var idList = productIds.ToList();
        _repository.ListActiveByIdsAndBranchIdAsNoTracking(
                Arg.Is<IEnumerable<Guid>>(ids => ids.SequenceEqual(idList)),
                Arg.Is<Guid>(id => id == branchId))
            .Returns(result);
        return this;
    }

    /// <summary>
    /// Any-state lookup by ids over a fixed catalog of the branch: returns the catalog products whose ids were asked
    /// for, whatever the order or extra ids of the call.
    /// </summary>
    public ProductsRepositoryBuilder ListByIdsAndBranchIdAsNoTrackingReturnsKnown(Guid branchId, IReadOnlyList<Product> catalog)
    {
        _repository.ListByIdsAndBranchIdAsNoTracking(Arg.Any<IEnumerable<Guid>>(), Arg.Is<Guid>(id => id == branchId), Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                var asked = call.ArgAt<IEnumerable<Guid>>(0).ToHashSet();
                return (IReadOnlyList<Product>)catalog.Where(product => asked.Contains(product.Id)).ToList();
            });
        _repository.ListByIdsAndBranchIdForShare(Arg.Any<IEnumerable<Guid>>(), Arg.Is<Guid>(id => id == branchId), Arg.Any<CancellationToken>())
            .Returns(call =>
            {
                var asked = call.ArgAt<IEnumerable<Guid>>(0).ToHashSet();
                return (IReadOnlyList<Product>)catalog.Where(product => asked.Contains(product.Id)).ToList();
            });
        return this;
    }

    public ProductsRepositoryBuilder GetActiveByBranchIdAndNameAsNoTrackingReturns(
        Guid branchId,
        string name,
        Product? result)
    {
        _repository.GetActiveByBranchIdAndNameAsNoTracking(
                Arg.Is<Guid>(id => id == branchId),
                Arg.Is<string>(n => n == name))
            .Returns(result);
        return this;
    }

    public ProductsRepositoryBuilder GetActiveByIdAndBranchId(Guid id, Guid branchId, Product? result)
    {
        _repository.GetActiveByIdAndBranchId(id, branchId).Returns(result);
        return this;
    }

    public ProductsRepositoryBuilder GetActiveByIdAndBranchIdAsNoTracking(Guid id, Guid branchId, Product? result)
    {
        _repository.GetActiveByIdAndBranchIdAsNoTracking(id, branchId).Returns(result);
        return this;
    }

    public ProductsRepositoryBuilder ListActiveByBranchIdAsNoTracking(Guid branchId, IReadOnlyList<Product> result)
    {
        _repository.ListActiveByBranchIdAsNoTracking(branchId).Returns(result);
        return this;
    }

    public ProductsRepositoryBuilder ExistsActiveByBranchIdAndName(Guid branchId, string name, bool result, Guid? exceptId = null)
    {
        _repository.ExistsActiveByBranchIdAndName(branchId, name, exceptId).Returns(result);
        return this;
    }

    public IProductsRepository Build()
    {
        return _repository;
    }
}
