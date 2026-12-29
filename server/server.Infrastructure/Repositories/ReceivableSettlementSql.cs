using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore;
using server.Domain.Entities.Enums;
using server.Domain.Models;

namespace server.Infrastructure.Repositories;

/// <summary>
/// Set-based PostgreSQL CTE projections for open-cheque aging and upcoming settlements (M9.7 / M11).
/// Uses index-friendly UNION ALL / LATERAL lookups on <c>IX_Transactions_BranchId_PostedSettlementInstrument_DueDate</c>
/// and <c>IX_SettlementEvents_ReceivableTransactionId_Sequence</c> instead of correlated per-row subqueries inside
/// <c>GROUP BY</c> / <c>HAVING</c>, avoiding quadratic nested loops and avoiding scanning non-cheque events.
/// </summary>
internal static class ReceivableSettlementSql
{
    private static string BuildEventDatePredicate(ReceivableCutoffBasis basis) =>
        basis == ReceivableCutoffBasis.Occurred
            ? """e."OccurredOn" <= CAST({1} AS date)"""
            : """e."PostedOn" <= CAST({1} AS date)""";

    public static IQueryable<T> QueryOpenCheques<T>(
        ServerDbContext dbContext,
        string select,
        Guid branchId,
        Guid? accountId,
        Guid? clientId,
        ReceivableCutoff cutoff,
        params object?[] extra)
    {
        var eventDatePredicate = BuildEventDatePredicate(cutoff.Basis);
        var args = new List<object?> { branchId, DateOnly.FromDateTime(cutoff.Date) };
        var filterClauses = string.Empty;

        if (accountId is { } acc)
        {
            filterClauses += $$""" AND t."AccountId" = {{{args.Count}}}""";
            args.Add(acc);
        }

        if (clientId is { } cli)
        {
            filterClauses += $$""" AND t."ClientId" = {{{args.Count}}}""";
            args.Add(cli);
        }

        // Rebase caller's placeholders {0}, {1}, ... to follow the CTE parameters.
        var baseOffset = args.Count;
        var rebasedSelect = select;
        for (var i = extra.Length - 1; i >= 0; i--)
        {
            rebasedSelect = rebasedSelect.Replace($"{{{i}}}", $"{{{baseOffset + i}}}", StringComparison.Ordinal);
        }
        args.AddRange(extra);

        // Two disjoint arms so PostgreSQL hits IX_Transactions_BranchId_PostedSettlementInstrument_DueDate
        // for classified cheques and IX_Transactions_BranchId_LegacyChequePlan for any legacy unclassified plan rows.
        // Pre-aggregates ALL SettlementEvents in the branch up to the cutoff regardless of event SettlementInstrument
        // (docs/loto-specs.md: Outstanding = Value + SUM(OutstandingDelta) of counted events — a migrated event
        // recorded under a prior instrument still counts after an open-period reclassification to Cheque).
        var sql = $$"""
            WITH ev AS (
                SELECT e."ReceivableTransactionId", SUM(e."OutstandingDelta") AS "Delta"
                FROM "SettlementEvents" e
                WHERE e."BranchId" = {0}
                  AND {{eventDatePredicate}}
                GROUP BY e."ReceivableTransactionId"
            ),
            cheque_tx AS (
                SELECT t."Id", t."OriginTransactionId", t."DueDate", t."Value"
                FROM "Transactions" t
                WHERE t."BranchId" = {0}
                  AND t."Active" = true
                  AND t."Status" = {{(short)TransactionStatus.Active}}
                  AND t."Date" <= CAST({1} AS date)
                  AND t."PostedSettlementInstrument" = {{(short)SettlementInstrument.Cheque}}
                  {{filterClauses}}
                UNION ALL
                SELECT t."Id", t."OriginTransactionId", t."DueDate", t."Value"
                FROM "Transactions" t
                WHERE t."BranchId" = {0}
                  AND t."Active" = true
                  AND t."Status" = {{(short)TransactionStatus.Active}}
                  AND t."Date" <= CAST({1} AS date)
                  AND t."OriginTransactionId" IS NOT NULL
                  AND (t."PostedSettlementInstrument" IS NULL
                       OR t."PostedSettlementInstrument" = {{(short)SettlementInstrument.None}})
                  {{filterClauses}}
            ),
            cheque_rows AS (
                SELECT t."Id",
                       COALESCE(t."OriginTransactionId", t."Id") AS "GroupKey",
                       (t."OriginTransactionId" IS NOT NULL) AS "IsPlanRow",
                       t."DueDate",
                       t."Value",
                       t."Value" + COALESCE(ev."Delta", 0) AS "Outstanding"
                FROM cheque_tx t
                LEFT JOIN ev ON ev."ReceivableTransactionId" = t."Id"
            )

            """ + rebasedSelect;

        return dbContext.Database.SqlQuery<T>(FormattableStringFactory.Create(sql, [.. args]));
    }

    /// <summary>
    /// Fetches open cheque rows strictly for the page's resolved <paramref name="groupKeys"/> using primary key
    /// and <c>IX_Transactions_OriginTransactionId</c> lookups instead of rescanning the entire branch.
    /// </summary>
    public static IQueryable<OpenChequeOpenSqlRow> QueryOpenChequesForGroups(
        ServerDbContext dbContext,
        Guid branchId,
        Guid? accountId,
        Guid? clientId,
        ReceivableCutoff cutoff,
        Guid[] groupKeys)
    {
        var eventDatePredicate = BuildEventDatePredicate(cutoff.Basis);
        var args = new List<object?> { branchId, DateOnly.FromDateTime(cutoff.Date), groupKeys };
        var filterClauses = string.Empty;

        if (accountId is { } acc)
        {
            filterClauses += $$""" AND t."AccountId" = {{{args.Count}}}""";
            args.Add(acc);
        }

        if (clientId is { } cli)
        {
            filterClauses += $$""" AND t."ClientId" = {{{args.Count}}}""";
            args.Add(cli);
        }

        var sql = $$"""
            WITH candidate_tx AS (
                SELECT t."Id", t."OriginTransactionId", t."DueDate", t."Value", t."PostedSettlementInstrument"
                FROM "Transactions" t
                WHERE t."BranchId" = {0}
                  AND t."Id" = ANY({2})
                  AND t."Active" = true
                  AND t."Status" = {{(short)TransactionStatus.Active}}
                  AND t."Date" <= CAST({1} AS date)
                  {{filterClauses}}
                UNION
                SELECT t."Id", t."OriginTransactionId", t."DueDate", t."Value", t."PostedSettlementInstrument"
                FROM "Transactions" t
                WHERE t."BranchId" = {0}
                  AND t."OriginTransactionId" = ANY({2})
                  AND t."Active" = true
                  AND t."Status" = {{(short)TransactionStatus.Active}}
                  AND t."Date" <= CAST({1} AS date)
                  {{filterClauses}}
            )
            SELECT COALESCE(t."OriginTransactionId", t."Id") AS "Key",
                   t."Id",
                   t."DueDate",
                   t."Value",
                   t."Value" + COALESCE(ev."Delta", 0) AS "Outstanding"
            FROM candidate_tx t
            LEFT JOIN LATERAL (
                SELECT SUM(e."OutstandingDelta") AS "Delta"
                FROM "SettlementEvents" e
                WHERE e."ReceivableTransactionId" = t."Id"
                  AND {{eventDatePredicate}}
            ) ev ON true
            WHERE (t."PostedSettlementInstrument" = {{(short)SettlementInstrument.Cheque}}
                   OR (t."OriginTransactionId" IS NOT NULL
                       AND (t."PostedSettlementInstrument" IS NULL
                            OR t."PostedSettlementInstrument" = {{(short)SettlementInstrument.None}})))
              AND (t."Value" + COALESCE(ev."Delta", 0)) > 0
            ORDER BY t."DueDate", t."Id"
            """;

        return dbContext.Database.SqlQuery<OpenChequeOpenSqlRow>(FormattableStringFactory.Create(sql, [.. args]));
    }

    public static IQueryable<T> QueryUpcomingSettlements<T>(
        ServerDbContext dbContext,
        string select,
        Guid branchId,
        UpcomingSettlementFilter filter,
        params object?[] extra)
    {
        var args = new List<object?>
        {
            branchId,
            DateOnly.FromDateTime(filter.AsOfDate),
            DateOnly.FromDateTime(filter.DueDateTo)
        };
        var filterClauses = string.Empty;

        if (filter.DueDateFrom is { } from)
        {
            filterClauses += $$""" AND t."DueDate" >= CAST({{{args.Count}}} AS date)""";
            args.Add(DateOnly.FromDateTime(from));
        }

        if (filter.AccountId is { } acc)
        {
            filterClauses += $$""" AND t."AccountId" = {{{args.Count}}}""";
            args.Add(acc);
        }

        if (filter.Instrument is { } inst)
        {
            filterClauses += $$""" AND t."PostedSettlementInstrument" = {{{args.Count}}}""";
            args.Add((short)inst);
        }

        var baseOffset = args.Count;
        var rebasedSelect = select;
        for (var i = extra.Length - 1; i >= 0; i--)
        {
            rebasedSelect = rebasedSelect.Replace($"{{{i}}}", $"{{{baseOffset + i}}}", StringComparison.Ordinal);
        }
        args.AddRange(extra);

        // Bounded windows (DueDateFrom set) select a small slice of Transactions via
        // IX_Transactions_BranchId_PostedSettlementInstrument_DueDate, so a LATERAL index lookup on
        // SettlementEvents avoids aggregating years of already-settled historical events.
        // Unbounded overdue windows (DueDateFrom null) span all history, where pre-aggregating ev once
        // and hash-joining is faster.
        var sql = filter.DueDateFrom.HasValue
            ? $$"""
                WITH upcoming AS (
                    SELECT t."Id",
                           t."OriginTransactionId",
                           t."Date",
                           t."DueDate",
                           t."Value",
                           t."Value" + COALESCE(ev."Delta", 0) AS "Outstanding",
                           t."PostedSettlementInstrument" AS "Instrument",
                           t."TransactionTypeId",
                           t."AccountId",
                           t."ClientId"
                    FROM "Transactions" t
                    LEFT JOIN LATERAL (
                        SELECT SUM(e."OutstandingDelta") AS "Delta"
                        FROM "SettlementEvents" e
                        WHERE e."ReceivableTransactionId" = t."Id"
                          AND e."PostedOn" <= CAST({1} AS date)
                    ) ev ON true
                    WHERE t."BranchId" = {0}
                      AND t."Active" = true
                      AND t."Status" = {{(short)TransactionStatus.Active}}
                      AND t."PostedSettlementInstrument" IS NOT NULL
                      AND t."PostedSettlementInstrument" <> {{(short)SettlementInstrument.None}}
                      AND t."DueDate" <= CAST({2} AS date)
                      {{filterClauses}}
                      AND (t."Value" + COALESCE(ev."Delta", 0)) > 0
                )

                """ + rebasedSelect
            : $$"""
                WITH ev AS (
                    SELECT e."ReceivableTransactionId", SUM(e."OutstandingDelta") AS "Delta"
                    FROM "SettlementEvents" e
                    WHERE e."BranchId" = {0}
                      AND e."PostedOn" <= CAST({1} AS date)
                    GROUP BY e."ReceivableTransactionId"
                ),
                upcoming AS (
                    SELECT t."Id",
                           t."OriginTransactionId",
                           t."Date",
                           t."DueDate",
                           t."Value",
                           t."Value" + COALESCE(ev."Delta", 0) AS "Outstanding",
                           t."PostedSettlementInstrument" AS "Instrument",
                           t."TransactionTypeId",
                           t."AccountId",
                           t."ClientId"
                    FROM "Transactions" t
                    LEFT JOIN ev ON ev."ReceivableTransactionId" = t."Id"
                    WHERE t."BranchId" = {0}
                      AND t."Active" = true
                      AND t."Status" = {{(short)TransactionStatus.Active}}
                      AND t."PostedSettlementInstrument" IS NOT NULL
                      AND t."PostedSettlementInstrument" <> {{(short)SettlementInstrument.None}}
                      AND t."DueDate" <= CAST({2} AS date)
                      {{filterClauses}}
                      AND (t."Value" + COALESCE(ev."Delta", 0)) > 0
                )

                """ + rebasedSelect;

        return dbContext.Database.SqlQuery<T>(FormattableStringFactory.Create(sql, [.. args]));
    }
}

internal sealed class OpenChequeGroupSqlRow
{
    public Guid GroupKey { get; init; }
    public int PlanRowCount { get; init; }
    public decimal OutstandingTotal { get; init; }
    public DateTime OldestOpenDueDate { get; init; }
    public int OpenRowCount { get; init; }
    public int TotalRowCount { get; init; }
}

internal sealed class OpenChequeOpenSqlRow
{
    public Guid Key { get; init; }
    public Guid Id { get; init; }
    public DateTime DueDate { get; init; }
    public decimal Value { get; init; }
    public decimal Outstanding { get; init; }
}

internal sealed class OpenChequeDueDateTotalSqlRow
{
    public DateTime DueDate { get; init; }
    public decimal Value { get; init; }
    public int RowCount { get; init; }
}

internal sealed class IntCountSqlRow
{
    public int Count { get; init; }
}

internal sealed class UpcomingSettlementSqlRow
{
    public Guid Id { get; init; }
    public Guid? OriginTransactionId { get; init; }
    public DateTime Date { get; init; }
    public DateTime DueDate { get; init; }
    public decimal Value { get; init; }
    public decimal Outstanding { get; init; }
    public short Instrument { get; init; }
    public Guid TransactionTypeId { get; init; }
    public string TransactionTypeName { get; init; } = string.Empty;
    public Guid AccountId { get; init; }
    public string AccountName { get; init; } = string.Empty;
    public Guid? ClientId { get; init; }
    public string? ClientName { get; init; }
}

internal sealed class UpcomingSettlementInstrumentTotalSqlRow
{
    public short Instrument { get; init; }
    public int Count { get; init; }
    public decimal Value { get; init; }
}
