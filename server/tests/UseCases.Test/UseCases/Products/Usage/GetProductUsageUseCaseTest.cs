using CommonTestUtilities.Entities;
using CommonTestUtilities.Repositories;
using CommonTestUtilities.Services;
using NSubstitute;
using server.Application.UseCases.Products.Usage;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;
using server.Exceptions;
using server.Exceptions.Exceptions;
using Shouldly;
using Xunit;

namespace UseCases.Test.UseCases.Products.Usage;

public class GetProductUsageUseCaseTest
{
    [Fact]
    public async Task Execute_ShouldNameTheUnapprovedClosesOfTheCallersBranch()
    {
        var branchUser = new BranchUserBuilder().WithRole(Role.Manager).Build();
        var product = new ProductBuilder().WithBranchId(branchUser.BranchId).WithName("Telesena").Build();
        var row = new ProductUsageCloseRow(Guid.NewGuid(), new DateTime(2026, 12, 18), Guid.NewGuid(), "Caixa 1", DailyCloseStatus.Rejected, 40m);
        var closes = Substitute.For<IDailyClosesRepository>();
        closes.ListUnapprovedCountingProductAsNoTracking(branchUser.BranchId, product.Id, Arg.Any<CancellationToken>()).Returns([row]);
        var useCase = new GetProductUsageUseCase(
            new AuthenticationServiceBuilder().GetAuthenticatedBranchUser(branchUser).Build(),
            new ProductsRepositoryBuilder().GetActiveByIdAndBranchIdAsNoTracking(product.Id, branchUser.BranchId, product).Build(),
            closes,
            new CashVarianceProductResolverBuilder().ReturnsId(branchUser.BranchId, Guid.NewGuid()).Build());

        var response = await useCase.Execute(product.Id);

        response.ProductName.ShouldBe("Telesena");
        response.UnapprovedCloseCount.ShouldBe(1);
        response.UnapprovedCloses.Single().Status.ShouldBe(DailyCloseStatus.Rejected);
        response.UnapprovedCloses.Single().Value.ShouldBe(40m);
        await closes.Received(1).ListUnapprovedCountingProductAsNoTracking(branchUser.BranchId, product.Id, Arg.Any<CancellationToken>());
    }

    [Fact]
    public async Task Execute_ShouldRefuseAMember()
    {
        var branchUser = new BranchUserBuilder().WithRole(Role.Member).Build();
        var useCase = new GetProductUsageUseCase(
            new AuthenticationServiceBuilder().GetAuthenticatedBranchUser(branchUser).Build(),
            new ProductsRepositoryBuilder().Build(),
            Substitute.For<IDailyClosesRepository>(),
            new CashVarianceProductResolverBuilder().Build());

        await Should.ThrowAsync<TokenWithoutPermissionException>(() => useCase.Execute(Guid.NewGuid()));
    }

    [Fact]
    public async Task Execute_ShouldRefuseTheSystemCashVarianceProduct()
    {
        var branchUser = new BranchUserBuilder().WithRole(Role.Admin).Build();
        var product = new ProductBuilder().WithBranchId(branchUser.BranchId).Build();
        var closes = Substitute.For<IDailyClosesRepository>();
        var useCase = new GetProductUsageUseCase(
            new AuthenticationServiceBuilder().GetAuthenticatedBranchUser(branchUser).Build(),
            new ProductsRepositoryBuilder().GetActiveByIdAndBranchIdAsNoTracking(product.Id, branchUser.BranchId, product).Build(),
            closes,
            new CashVarianceProductResolverBuilder().ReturnsId(branchUser.BranchId, product.Id).Build());

        var exception = await Should.ThrowAsync<ConflictException>(() => useCase.Execute(product.Id));
        exception.Message.ShouldBe(ResourcesErrorMessages.PRODUCT_SYSTEM_PROTECTED);
        await closes.DidNotReceive().ListUnapprovedCountingProductAsNoTracking(Arg.Any<Guid>(), Arg.Any<Guid>(), Arg.Any<CancellationToken>());
    }
}
