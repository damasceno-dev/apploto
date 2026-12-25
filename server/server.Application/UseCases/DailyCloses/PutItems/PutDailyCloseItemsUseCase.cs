using server.Application.Services.DailyCloses;
using server.Application.Services.Members;
using server.Application.Services.Sessions;
using server.Application.Services.Settings;
using server.Application.Services.Transactions;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Interfaces;
using server.Exceptions;
using server.Exceptions.Exceptions;

namespace server.Application.UseCases.DailyCloses.PutItems;

public class PutDailyCloseItemsUseCase(
    IAuthenticationService authenticationService,
    IDailyClosesRepository dailyClosesRepository,
    IDailyCloseItemsRepository dailyCloseItemsRepository,
    IProductsRepository productsRepository,
    IMemberAccountScopeResolver memberAccountScopeResolver,
    MemberAccountScopeGuard memberAccountScopeGuard,
    IDailyCloseWorkflowGuard workflowGuard,
    IDailyCloseDraftTransition draftTransition,
    IDailyCloseSuccessorInvalidator successorInvalidator,
    IDailyCloseReviewEventRecorder reviewEventRecorder,
    ICashVarianceProductResolver cashVarianceProductResolver,
    LockDateGuard lockDateGuard,
    IBranchClock branchClock,
    IDailyCloseAccountCoordination accountCoordination,
    server.Application.UseCases.Sessions.SessionCountProjector countProjector,
    SessionFieldEffectService fieldEffects,
    SessionRevisionService sessionRevisions,
    IUnitOfWork unitOfWork)
{
    public async Task<ResponsePutDailyCloseItemsJson> Execute(
        Guid dailyCloseId,
        RequestPutDailyCloseItemsJson request,
        uint expectedVersion,
        CancellationToken ct = default)
    {
        var items = Validate(request);
        ct.ThrowIfCancellationRequested();

        var branchUser = await authenticationService.GetAuthenticatedBranchUser();
        var closeKey = await dailyClosesRepository.GetByIdAndBranchIdAsNoTracking(
            dailyCloseId,
            branchUser.BranchId,
            ct)
            ?? throw new NotFoundException(ResourcesErrorMessages.DAILYCLOSE_NOT_FOUND);
        var memberScope = await memberAccountScopeResolver.Resolve(branchUser.UserId, branchUser.BranchId, ct);

        await using var coordination = await accountCoordination.Acquire(
            branchUser.BranchId,
            closeKey.AccountId,
            ct);

        var close = await dailyClosesRepository.GetByIdAndBranchId(dailyCloseId, branchUser.BranchId, ct)
            ?? throw new NotFoundException(ResourcesErrorMessages.DAILYCLOSE_NOT_FOUND);

        memberAccountScopeGuard.EnsureMemberCanActOnAccount(branchUser.Role, memberScope, close.AccountId);
        var outcome = workflowGuard.EnsureCanEditItems(close, branchUser, memberScope.LinkedOperator);

        await lockDateGuard.EnsureNotLocked(
            branchUser.BranchId,
            close.Date,
            ResourcesErrorMessages.DAILYCLOSE_LOCK_DATE_VIOLATION,
            ct);

        if (close.Version != expectedVersion)
            throw new ConflictException(ResourcesErrorMessages.DAILYCLOSE_STALE_WRITE);

        var payloadProductIds = items.Select(item => item.ProductId).ToList();
        var cashVarianceProductId = await cashVarianceProductResolver.GetIdAsync(branchUser.BranchId, ct);
        var savedProductIds = close.Items
            .Where(item => item.Active && item.ProductId != cashVarianceProductId)
            .Select(item => item.ProductId)
            .ToHashSet();

        // Gap AA (owner decision 2026-12-19): a deactivated product stays countable only on a close that already
        // holds a saved count for it — it is never added to a close that does not — and that saved count is kept
        // when a save leaves the product out. Active products keep their rules: listed means counted, left out
        // means removed.
        // Share-locked inside the account coordination transaction (review round 1): a concurrent deactivation
        // either commits first, and this save sees it, or waits for this save's commit.
        var knownProducts = await productsRepository.ListByIdsAndBranchIdForShare(
            payloadProductIds.Concat(savedProductIds).Distinct(),
            branchUser.BranchId,
            ct);
        var productMap = knownProducts.ToDictionary(product => product.Id);
        var resolvedProducts = payloadProductIds
            .Distinct()
            .Select(productId => productMap.GetValueOrDefault(productId))
            .ToList();
        if (resolvedProducts.Any(product => product is null ||
                                            (product.Active is false && savedProductIds.Contains(product.Id) is false)))
            throw new NotFoundException(ResourcesErrorMessages.DAILYCLOSE_ITEM_PRODUCT_NOT_FOUND);

        if (payloadProductIds.Contains(cashVarianceProductId))
            throw new OnValidationException([ResourcesErrorMessages.DAILYCLOSE_ITEM_PRODUCT_FORBIDDEN]);

        var payloadProductIdSet = payloadProductIds.ToHashSet();
        var retainedDeactivatedProductIds = savedProductIds
            .Where(productId => payloadProductIdSet.Contains(productId) is false &&
                                productMap.TryGetValue(productId, out var product) &&
                                product.Active is false)
            .ToHashSet();

        var beforeMap = close.Items
            .Where(item => item.Active && item.ProductId != cashVarianceProductId)
            .ToDictionary(item => item.ProductId, item => item.Value);
        var afterMap = items.ToDictionary(item => item.ProductId, item => item.Value);
        foreach (var productId in retainedDeactivatedProductIds)
            afterMap[productId] = beforeMap[productId];
        var firstEligibilityChange = close.ItemsFirstRecordedAt is null;
        var countedInputChanged = firstEligibilityChange || MapsDiffer(beforeMap, afterMap);
        var now = branchClock.UtcNow();

        if (outcome == DailyCloseEditItemsOutcome.EditOnRejectedAutoTransitionToDraft)
            draftTransition.ApplyRejectedCorrection(close, now, branchUser.UserId);

        foreach (var item in close.Items.Where(item =>
                     item.Active &&
                     item.ProductId != cashVarianceProductId &&
                     !payloadProductIdSet.Contains(item.ProductId) &&
                     !retainedDeactivatedProductIds.Contains(item.ProductId)))
        {
            item.Active = false;
        }

        foreach (var payloadItem in items)
        {
            var existing = close.Items.FirstOrDefault(item => item.Active && item.ProductId == payloadItem.ProductId);
            if (existing is not null)
            {
                existing.Value = payloadItem.Value;
                continue;
            }

            await dailyCloseItemsRepository.Add(new DailyCloseItem
            {
                DailyCloseId = close.Id,
                ProductId = payloadItem.ProductId,
                Value = payloadItem.Value
            }, ct);
        }

        if (request.Notes is not null)
            close.Notes = request.Notes.Length == 0 ? null : request.Notes;

        if (firstEligibilityChange)
        {
            close.ItemsFirstRecordedAt = now;
            close.RecordedByUserId = branchUser.UserId;
            close.RecordedByOperatorId = memberScope.LinkedOperator?.Id;
        }

        close.UpdatedAt = now;
        close.UpdatedByUserId = branchUser.UserId;

        // M9.6 Phase 7: the close-form fields keep their generated effects in this same transaction. A changed effect
        // is a ledger change of this session (revision + token, so any Conferir result becomes unconfirmed); an
        // unchanged or omitted field writes nothing.
        var fieldRows = await fieldEffects.Apply(close, request.CloseFields, branchUser, now, ct);
        if (fieldRows.Count > 0)
            await sessionRevisions.RecordLedgerChange(branchUser.BranchId, fieldRows, ct);

        DailyCloseSuccessorInvalidation? invalidation = null;
        if (countedInputChanged)
        {
            SessionRevisionService.RecordCountChange(close);
            invalidation = await successorInvalidator.InvalidateNextEligible(
                close,
                afterMap,
                now,
                branchUser.User,
                ct);
        }

        if (invalidation is not null)
        {
            // The successor's opening changed whether or not it was demoted (gap X). Its opening before
            // this save came from the previous counted source when this is a first count, otherwise from
            // this close's own items as they stood before the update — both read inside this transaction.
            Guid? previousSourceId = close.Id;
            var openingBefore = beforeMap;
            if (firstEligibilityChange)
            {
                var previousSource = await dailyClosesRepository.GetCountedPredecessorAsNoTracking(close, ct);
                previousSourceId = previousSource?.Id;
                openingBefore = previousSource is null
                    ? new Dictionary<Guid, decimal>()
                    : previousSource.Items
                        .Where(item => item.Active && item.ProductId != cashVarianceProductId)
                        .ToDictionary(item => item.ProductId, item => item.Value);
            }

            await reviewEventRecorder.RecordOpeningChange(
                close,
                expectedVersion,
                previousSourceId,
                openingBefore,
                afterMap,
                invalidation,
                branchUser.User,
                memberScope.LinkedOperator,
                now,
                ct);
        }

        await unitOfWork.Commit(ct);
        await coordination.Complete(ct);

        var sessionResponse = await countProjector.Project(
            close,
            close.ToResponse(
                productMap,
                cashVarianceProductId,
                firstEligibilityChange ? branchUser.User : null,
                firstEligibilityChange ? memberScope.LinkedOperator : null),
            branchUser,
            memberScope,
            ct);
        return new ResponsePutDailyCloseItemsJson
        {
            DailyClose = sessionResponse,
            AffectedSuccessor = invalidation is not { Demoted: true }
                ? null
                : new ResponseAffectedDailyCloseSuccessorJson
                {
                    DailyCloseId = invalidation.DailyClose.Id,
                    Date = invalidation.DailyClose.Date,
                    PreviousStatus = invalidation.PreviousStatus,
                    NewStatus = invalidation.DailyClose.Status,
                    OpeningRecheckRequiredAt = invalidation.OpeningRecheckRequiredAt!.Value
                }
        };
    }

    private static bool MapsDiffer(
        IReadOnlyDictionary<Guid, decimal> before,
        IReadOnlyDictionary<Guid, decimal> after)
    {
        return before.Count != after.Count ||
               before.Any(pair => !after.TryGetValue(pair.Key, out var value) || value != pair.Value);
    }

    private static IReadOnlyList<RequestUpsertDailyCloseItemJson> Validate(RequestPutDailyCloseItemsJson request)
    {
        var result = new PutDailyCloseItemsFluentValidation().Validate(request);
        return result.IsValid
            ? request.Items!
            : throw new OnValidationException([.. result.Errors.Select(e => e.ErrorMessage)]);
    }
}
