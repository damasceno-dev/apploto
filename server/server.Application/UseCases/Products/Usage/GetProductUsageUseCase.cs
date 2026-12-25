using server.Application.Services.DailyCloses;
using server.Communication.Responses;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Exceptions;
using server.Exceptions.Exceptions;

namespace server.Application.UseCases.Products.Usage;

/// <summary>
/// Gap AA deactivation warning: before a Manager/Admin deactivates an active product, names every unapproved close
/// of the branch that holds a saved count for it. Those closes keep and may still correct that count until approved;
/// new closes never show the product. Read-only.
/// </summary>
public class GetProductUsageUseCase(
    IAuthenticationService authenticationService,
    IProductsRepository productsRepository,
    IDailyClosesRepository dailyClosesRepository,
    ICashVarianceProductResolver cashVarianceProductResolver)
{
    public async Task<ResponseProductUsageJson> Execute(Guid productId, CancellationToken ct = default)
    {
        if (productId == Guid.Empty)
            throw new OnValidationException([ResourcesErrorMessages.PRODUCT_ID_EMPTY]);

        var branchUser = await authenticationService.GetAuthenticatedBranchUser();
        if (branchUser.Role is not Role.Admin and not Role.Manager)
            throw new TokenWithoutPermissionException(ResourcesErrorMessages.TOKEN_WITHOUT_PERMISSION);

        var product = await productsRepository.GetActiveByIdAndBranchIdAsNoTracking(productId, branchUser.BranchId)
            ?? throw new NotFoundException(ResourcesErrorMessages.PRODUCT_NOT_FOUND);
        if (product.Id == await cashVarianceProductResolver.GetIdAsync(branchUser.BranchId, ct))
            throw new ConflictException(ResourcesErrorMessages.PRODUCT_SYSTEM_PROTECTED);

        var rows = await dailyClosesRepository.ListUnapprovedCountingProductAsNoTracking(branchUser.BranchId, product.Id, ct);
        return new ResponseProductUsageJson
        {
            ProductId = product.Id,
            ProductName = product.Name,
            UnapprovedCloseCount = rows.Count,
            UnapprovedCloses = rows.Select(row => new ResponseProductUsageCloseJson
            {
                DailyCloseId = row.DailyCloseId,
                Date = row.Date,
                AccountId = row.AccountId,
                AccountName = row.AccountName,
                Status = row.Status,
                Value = row.Value
            }).ToList()
        };
    }
}
