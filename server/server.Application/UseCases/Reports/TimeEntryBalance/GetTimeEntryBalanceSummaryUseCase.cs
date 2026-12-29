using server.Application.Services.Members;
using server.Application.Services.Reports;
using server.Application.Services.Transactions;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Exceptions;
using server.Exceptions.Exceptions;

namespace server.Application.UseCases.Reports.TimeEntryBalance;

public class GetTimeEntryBalanceSummaryUseCase(
    IAuthenticationService authenticationService,
    IOperatorsRepository operatorsRepository,
    TimeEntryBalanceProjector timeEntryBalanceProjector,
    IBranchClock branchClock,
    IMemberAccountScopeResolver memberAccountScopeResolver,
    EmployeeHourBankReader hourBankReader,
    IReportReadSnapshot snapshot)
{
    public async Task<ResponseTimeEntryBalanceSummaryJson> Execute(
        RequestTimeEntryBalanceSummaryJson request,
        CancellationToken ct = default)
    {
        var branchUser = await authenticationService.GetAuthenticatedBranchUser();
        Validate(request);
        await using var read = await snapshot.Begin(ct);

        // Resolve the read into one of three shapes: a single named/own operator,
        // an empty result (unlinked Member), or the branch-wide roll-up
        // (Manager/Admin who named neither an operator nor Mine).
        Operator? targetOperator = null;
        var branchWide = false;

        if (branchUser.Role is Role.Member)
        {
            var memberScope = await memberAccountScopeResolver.Resolve(branchUser.UserId, branchUser.BranchId);

            // Empty-scope short-circuit: a Member with no linked operator has nothing
            // to summarize, regardless of Mine or OperatorId. A Member never reaches
            // the branch-wide path.
            if (memberScope.LinkedOperator is null)
                return EmptyResponse(request);

            // Members cannot read another operator's balance. Mine = true, an omitted
            // OperatorId, and an explicit own OperatorId all resolve to the linked operator.
            if (request.OperatorId is { } explicitOperatorId && explicitOperatorId != memberScope.LinkedOperator.Id)
                throw new TokenWithoutPermissionException(ResourcesErrorMessages.REPORT_MEMBER_NOT_OWN_OPERATOR);

            targetOperator = memberScope.LinkedOperator;
        }
        else if (request.Mine || request.OperatorId is not null)
        {
            Guid targetOperatorId;
            if (request.Mine)
            {
                var ownScope = await memberAccountScopeResolver.Resolve(branchUser.UserId, branchUser.BranchId);
                targetOperatorId = ownScope.LinkedOperator?.Id
                    ?? throw new NotFoundException(ResourcesErrorMessages.OPERATOR_NOT_FOUND);
            }
            else
            {
                targetOperatorId = request.OperatorId!.Value;
            }

            // M11 Phase 2.4: an explicitly named operator may be deactivated (its history stays drillable); Mine
            // keeps resolving the caller's own active linked operator. Missing or cross-branch → 404.
            targetOperator = (request.Mine
                    ? await operatorsRepository.GetActiveByIdAndBranchIdAsNoTracking(targetOperatorId, branchUser.BranchId, ct)
                    : await operatorsRepository.GetByIdAndBranchIdAsNoTracking(targetOperatorId, branchUser.BranchId, ct))
                ?? throw new NotFoundException(ResourcesErrorMessages.OPERATOR_NOT_FOUND);
        }
        else
        {
            // Manager/Admin who named neither an operator nor Mine → branch-wide roll-up.
            branchWide = true;
        }

        // Capture the branch-local clock once for the whole report (NOT per row, NOT per
        // operator) so every operator's live-running recompute shares one consistent "now".
        var branchLocalNow = branchClock.LocalBusinessDateTime(branchClock.UtcNow());
        var includeHourBanks = branchUser.Role is Role.Manager or Role.Admin;
        var bankHistory = includeHourBanks
            ? await hourBankReader.LoadHistory(branchUser.BranchId, ct)
            : null;

        // M11 Phase 6: the shared projector is the one computation behind this report, the monthly financial report
        // and the management overview. For branch-wide Manager/Admin reads, load policies, operators and time entries
        // once over the envelope covering both the requested window and any hour-bank opening anchor so hour-bank
        // reconstruction never falls back to N+1 queries per operator.
        List<ResponseTimeEntryBalanceOperatorJson> operators;
        List<ResponseHourBankJson>? hourBanks = null;

        if (branchWide && includeHourBanks)
        {
            var cutoff = branchLocalNow.Date;
            var bankTo = request.DateTo < cutoff ? request.DateTo : cutoff;
            var windowFrom = request.DateFrom;
            var windowTo = request.DateTo;
            if (bankHistory is { Count: > 0 })
            {
                foreach (var entry in bankHistory)
                {
                    if (entry.Kind == HourBankEntryKind.Opening && entry.PreviousId == null &&
                        entry.PostedOn <= bankTo && entry.SourceDate <= bankTo && entry.SourceDate < windowFrom)
                    {
                        windowFrom = entry.SourceDate;
                    }
                }
            }

            var (policies, entriesByOperator) = await timeEntryBalanceProjector.LoadBranchAttendanceWindow(
                branchUser.BranchId, windowFrom, windowTo, ct);
            var activeOperators = await operatorsRepository.ListActiveByBranchId(branchUser.BranchId, ct);
            var expandedWindow = windowFrom != request.DateFrom || windowTo != request.DateTo;

            // Compute each operator's days ONCE over the loaded envelope, then slice in memory for both
            // the requested period summary and any hour-bank carry-over window (never runs Calculate twice).
            var fullSummaries = timeEntryBalanceProjector.BuildBranchWideFromPreloaded(
                activeOperators, windowFrom, windowTo, entriesByOperator, policies, branchLocalNow,
                filterToDateRange: false);
            var fullSummaryById = fullSummaries.ToDictionary(s => s.OperatorId);

            if (!expandedWindow)
            {
                operators = fullSummaries;
            }
            else
            {
                var activeIds = activeOperators.Select(op => op.Id).ToHashSet();
                operators = fullSummaries
                    .Select(s => TimeEntryBalanceProjector.SliceOperatorSummary(s, request.DateFrom, request.DateTo))
                    .Where(s => activeIds.Contains(s.OperatorId) || s.Days.Count > 0)
                    .ToList();
            }

            var allBranchOperators = await operatorsRepository.ListByBranchIdAsNoTracking(branchUser.BranchId, ct) ?? [];
            var operatorsById = allBranchOperators.ToDictionary(op => op.Id);
            foreach (var activeOp in activeOperators ?? [])
                operatorsById.TryAdd(activeOp.Id, activeOp);

            async Task<Operator?> ResolveOperator(Guid operatorId)
            {
                if (operatorsById.TryGetValue(operatorId, out var found))
                    return found;
                var loaded = await operatorsRepository.GetByIdAndBranchIdAsNoTracking(operatorId, branchUser.BranchId, ct);
                if (loaded is not null)
                    operatorsById[operatorId] = loaded;
                return loaded;
            }

            ResponseTimeEntryBalanceOperatorJson GetOrSliceForHourBank(Operator person, DateTime start, DateTime to)
            {
                if (fullSummaryById.TryGetValue(person.Id, out var computed))
                    return TimeEntryBalanceProjector.SliceOperatorSummary(computed, start, to);
                var personEntries = entriesByOperator.GetValueOrDefault(person.Id, []);
                return timeEntryBalanceProjector.BuildForOperatorFromPreloaded(
                    person, start, to, personEntries, policies, branchLocalNow);
            }

            hourBanks = [];
            foreach (var summary in operators)
            {
                var person = await ResolveOperator(summary.OperatorId);
                if (person != null)
                {
                    hourBanks.Add(await hourBankReader.Read(
                        branchUser.BranchId, person, request.DateFrom, request.DateTo,
                        cutoff, branchLocalNow, 1, 200, ct, summary, bankHistory,
                        (start, to) => GetOrSliceForHourBank(person, start, to)));
                }
            }

            if (bankHistory is not null)
            {
                foreach (var personId in bankHistory.Where(r => r.PostedOn <= cutoff).Select(r => r.OperatorId).Distinct())
                {
                    if (hourBanks.Any(h => h.OperatorId == personId)) continue;
                    var person = await ResolveOperator(personId);
                    if (person != null)
                    {
                        hourBanks.Add(await hourBankReader.Read(
                            branchUser.BranchId, person, request.DateFrom, request.DateTo,
                            cutoff, branchLocalNow, 1, 200, ct, branchEntries: bankHistory,
                            preloadedAttendance: (start, to) => GetOrSliceForHourBank(person, start, to)));
                    }
                }
            }
        }
        else
        {
            operators = branchWide
                ? await timeEntryBalanceProjector.BuildBranchWide(branchUser.BranchId, request.DateFrom, request.DateTo, branchLocalNow, ct)
                : [await timeEntryBalanceProjector.BuildForOperator(branchUser.BranchId, targetOperator!, request.DateFrom, request.DateTo, branchLocalNow, ct)];

            if (includeHourBanks)
            {
                hourBanks = [];
                foreach (var summary in operators)
                {
                    var person = targetOperator ?? await operatorsRepository.GetByIdAndBranchIdAsNoTracking(summary.OperatorId, branchUser.BranchId, ct);
                    if (person != null)
                        hourBanks.Add(await hourBankReader.Read(branchUser.BranchId, person, request.DateFrom, request.DateTo,
                            branchLocalNow.Date, branchLocalNow, 1, 200, ct, summary, bankHistory));
                }
            }
        }
        return new ResponseTimeEntryBalanceSummaryJson
        {
            HourBanks = hourBanks,
            DateFrom = request.DateFrom,
            DateTo = request.DateTo,
            Operators = operators
        };
    }

    private static ResponseTimeEntryBalanceSummaryJson EmptyResponse(RequestTimeEntryBalanceSummaryJson request)
    {
        return new ResponseTimeEntryBalanceSummaryJson
        {
            DateFrom = request.DateFrom,
            DateTo = request.DateTo,
            Operators = []
        };
    }

    private static void Validate(RequestTimeEntryBalanceSummaryJson request)
    {
        var result = new TimeEntryBalanceSummaryFluentValidation().Validate(request);
        if (result.IsValid is false)
            throw new OnValidationException(result.Errors.Select(e => e.ErrorMessage).ToList());
    }
}
