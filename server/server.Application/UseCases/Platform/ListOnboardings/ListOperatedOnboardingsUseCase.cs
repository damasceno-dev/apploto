using FluentValidation;
using server.Application.Services.Security;
using server.Application.UseCases.Platform.OperateBranch;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Interfaces;
using server.Exceptions;
using server.Exceptions.Exceptions;

namespace server.Application.UseCases.Platform.ListOnboardings;

/// <summary>
/// Pages every operated onboarding, newest first, for platform operators only (re-checked on the fresh account, as
/// every platform command does). It returns the onboarding record and its owner invitation status; it opens no branch
/// and reads no branch data.
/// </summary>
public sealed class ListOperatedOnboardingsUseCase(IAuthenticationService authentication, IAccountSecurityRepository security,
    IOperatedOnboardingRepository records, ISecurityCoordination coordination, TimeProvider time)
{
    public async Task<ResponseListOperatedOnboardingsJson> Execute(RequestListOperatedOnboardingsJson request, CancellationToken ct = default)
    {
        SecurityValidation.Validate(new ListOperatedOnboardingsFluentValidation(), request);
        var actor = await authentication.GetAuthenticatedUser();
        await using var scope = await SecurityRules.Acquire(coordination, SecurityRules.EmailKey(actor.Email));
        var fresh = await SecurityRules.RequireUser(security, actor.Id);
        if (!fresh.IsPlatformOperator) throw new TokenWithoutPermissionException(ResourcesErrorMessages.PLATFORM_ONLY);
        var (items, total) = await records.ListNewestFirstAsNoTracking(request.Page, request.PageSize, ct);
        await scope.Complete();
        var now = time.GetUtcNow().UtcDateTime;
        return new()
        {
            Items = items.Select(item => OperateBranchUseCase.Map(item, now)).ToList(),
            TotalCount = total,
            Page = request.Page,
            PageSize = request.PageSize
        };
    }
}

public sealed class ListOperatedOnboardingsFluentValidation : AbstractValidator<RequestListOperatedOnboardingsJson>
{
    public ListOperatedOnboardingsFluentValidation()
    {
        RuleFor(x => x.Page).InclusiveBetween(1, 1000000).WithMessage(ResourcesErrorMessages.SECURITY_LIST_INVALID);
        RuleFor(x => x.PageSize).InclusiveBetween(1, 100).WithMessage(ResourcesErrorMessages.SECURITY_LIST_INVALID);
    }
}
