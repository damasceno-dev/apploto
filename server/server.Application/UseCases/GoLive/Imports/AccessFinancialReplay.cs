using System.Globalization;
using server.Communication.Responses;
using server.Domain.Models;

namespace server.Application.UseCases.GoLive.Imports;

/// <summary>Read-only arithmetic characterization. Missing opening/Tab evidence remains null, never zero.</summary>
internal static class AccessFinancialReplay
{
    private static readonly HashSet<string> Physical = ["2", "3", "4", "5", "6", "11"];
    private static readonly HashSet<string> FeesAndReport = ["7", "12", "14"];

    public static List<ResponseGoLiveDayJson> Compare(Dictionary<string, List<Dictionary<string, string>>> tables, IReadOnlyDictionary<string, string>? tabAssociations = null)
    {
        tabAssociations ??= new Dictionary<string, string>();
        var result = new List<ResponseGoLiveDayJson>();
        var accounts = tables["TblContas"].Where(x => x["con_tipo"] == "Terminal");
        var stockByAccount = tables["TblEstoque"].ToLookup(x => x["con_id"]);
        var ledgerByAccount = tables["TblLancamentos"].ToLookup(x => x["id_conta"]);
        var ledgerByDate = tables["TblLancamentos"].ToLookup(x => Day(x["lco_data"]));
        var tabIds = tables["TblContas"].Where(x => x["con_tipo"] == "Fiado").Select(x => x["con_id"]).ToHashSet();
        var unknownTabs = tabIds.Where(tab => !tabAssociations.ContainsKey(tab)).ToHashSet();
        var firstUnknownTabDate = tables["TblLancamentos"].Where(x => unknownTabs.Contains(x["id_conta"]))
            .Select(x => Day(x["lco_data"])).Where(x => x.HasValue).Min();
        foreach (var account in accounts)
        {
            var id = account["con_id"];
            var stock = stockByAccount[id].ToList();
            var ledger = ledgerByAccount[id].ToList();
            var dates = stock.Select(x => Day(x["est_data"])).Concat(ledger.Select(x => Day(x["lco_data"]))).Where(x => x.HasValue).Select(x => x!.Value).Distinct().Order().ToList();
            var counted = stock.Where(x => Physical.Contains(x["prod_id"])).Select(x => Day(x["est_data"])).Where(x => x.HasValue).Select(x => x!.Value).Distinct().Order().ToList();
            // No source relationship proves Tab ownership. Any Tab history keeps that side of Access unavailable.
            var stockByDate = stock.ToLookup(x => Day(x["est_data"]));
            var accountLedgerByDate = ledger.ToLookup(x => Day(x["lco_data"]));
            var associatedTabs = tabAssociations.Where(x => x.Value == id).Select(x => x.Key).ToHashSet();
            foreach (var date in dates)
            {
                var dayStock = stockByDate[date].ToList();
                var dayLedger = accountLedgerByDate[date].ToList();
                var countIndex = counted.BinarySearch(date);
                if (countIndex < 0) countIndex = ~countIndex;
                DateTime? previous = countIndex > 0 ? counted[countIndex - 1] : null;
                DateTime? priorCalendar = date == DateTime.MinValue ? null : date.AddDays(-1);
                var priorStock = stockByDate[priorCalendar].ToList();
                var priorCount = stockByDate[previous].ToList();
                // The associated Tab rows feed both sides of the comparison, so they must be valid evidence too.
                var ownTabRows = ledgerByDate[date].Where(x => associatedTabs.Contains(x["id_conta"])).ToList();
                bool valid = dayStock.Concat(priorStock).Concat(priorCount).All(x => Amount(x["est_valor"]) is not null)
                    // A ledger movement is a positive amount whose direction is its sign (the importer's rule too).
                    && dayLedger.Concat(ownTabRows).All(x => Amount(x["lco_valor"]) is > 0 && x["lco_sinal"] is "Positivo" or "Negativo");
                var closing = Sum(dayStock, Physical);
                var fees = Sum(dayStock, FeesAndReport);
                var unsigned = dayLedger.Sum(x => Amount(x["lco_valor"]) ?? 0);
                var signed = dayLedger.Sum(x => (x["lco_sinal"] == "Positivo" ? 1 : -1) * (Amount(x["lco_valor"]) ?? 0));
                bool hasCount = dayStock.Any(x => Physical.Contains(x["prod_id"]));
                bool hasPriorCalendar = priorStock.Any(x => Physical.Contains(x["prod_id"]));
                bool unknownFiado = firstUnknownTabDate.HasValue && firstUnknownTabDate <= date;
                var fiadoDelta = ledgerByDate[date].Where(x => associatedTabs.Contains(x["id_conta"]))
                    .Sum(x => (x["lco_sinal"] == "Negativo" ? 1 : -1) * (Amount(x["lco_valor"]) ?? 0));
                var terminalFiado = dayLedger.Any(x => x["id_tipo"] == "2");
                // Only this cashbox's own (associated) Tab, or a Tab nobody associated, can affect its day.
                var tabActivity = ledgerByDate[date].Any(x => unknownTabs.Contains(x["id_conta"]));
                // App rule (M9.6 P6): a counter fiado sale writes a cashbox Out on the paired cashbox and a cash
                // repayment a cashbox In. Access counted every fiado payment as drawer money; only a payment Access recorded
                // with payment form 1 is treated as cash. Another or a missing form keeps the method unresolved.
                var fiadoMethodKnown = ownTabRows.All(x => x["lco_sinal"] == "Negativo" || x["lco_forma_pagamento"] == "1");
                if (!fiadoMethodKnown) tabActivity = true;
                var counterparts = ownTabRows.Count > 0 && fiadoMethodKnown ? fiadoDelta : 0m;
                var access = closing + unsigned - Sum(priorStock, Physical) - fees + fiadoDelta;
                var appIn = signed + fees - counterparts;
                var app = previous.HasValue ? CashVarianceFormula.Calculate(closing, Sum(priorCount, Physical), Math.Max(appIn, 0m), Math.Max(-appIn, 0m)) : (decimal?)null;
                result.Add(new ResponseGoLiveDayJson
                {
                    SourceAccountId = id,
                    Date = date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    RecordedAccessDifference = dayStock.Where(x => x["prod_id"] == "13").Select(x => x["est_valor"]).FirstOrDefault(),
                    SourceFiadoDelta = unknownFiado ? null : fiadoDelta.ToString(CultureInfo.InvariantCulture),
                    CountedClosing = closing.ToString(CultureInfo.InvariantCulture),
                    PriorCountedOpening = previous.HasValue ? Sum(priorCount, Physical).ToString(CultureInfo.InvariantCulture) : null,
                    UnsignedSourceMovements = unsigned.ToString(CultureInfo.InvariantCulture),
                    SignedSourceMovements = signed.ToString(CultureInfo.InvariantCulture),
                    SourceFeesAndReport = fees.ToString(CultureInfo.InvariantCulture),
                    RawAccessDifference = valid && hasCount && hasPriorCalendar ? access.ToString(CultureInfo.InvariantCulture) : null,
                    RawAppDifference = valid && hasCount && app.HasValue ? app.Value.ToString(CultureInfo.InvariantCulture) : null,
                    HasPriorCalendarDay = hasPriorCalendar,
                    AccessDifference = valid && hasCount && hasPriorCalendar && !unknownFiado ? MoneyOrNull(access) : null,
                    AppDifference = valid && hasCount && app.HasValue && !terminalFiado && !tabActivity ? MoneyOrNull(app.Value) : null,
                    PositiveRowDifference = 2 * dayLedger.Where(x => x["lco_sinal"] == "Positivo").Sum(x => Amount(x["lco_valor"]) ?? 0),
                    Completeness = !valid ? "InvalidSourceValue" : unknownFiado ? "MissingFiadoAssociation" : terminalFiado ? "TerminalFiadoOriginUnresolved" : tabActivity ? "FiadoMethodUnresolved" : !hasCount ? "MissingCount" : !previous.HasValue ? "MissingOpening"
                        : (ownTabRows.Count > 0 ? "ArithmeticOnlyCustodyUnresolved;FiadoCounterparts" : "ArithmeticOnlyCustodyUnresolved")
                          + (dayStock.Concat(priorStock).Concat(priorCount).Concat(dayLedger).Concat(ownTabRows).Any(Artifact) ? ";BinaryFloatCents" : string.Empty)
                });
            }
        }
        return result;
    }

    private static decimal? MoneyOrNull(decimal value) => decimal.Round(value, 2) == value && decimal.Abs(value) <= 999999999999.99m ? value : null;
    private static decimal Sum(List<Dictionary<string, string>> rows, HashSet<string> products) => rows.Where(x => products.Contains(x["prod_id"])).Sum(x => Amount(x["est_valor"]) ?? 0);
    // A binary float rendering of a cent value (35.299999999999997) is compared as that cent value; the day says so.
    private static decimal? Amount(string text) => System.Text.RegularExpressions.Regex.IsMatch(text, "^-?[0-9]{1,12}(?:\\.[0-9]{1,18})?$") && decimal.TryParse(text, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var value) ? GoLiveSourceRules.FloatArtifactCents(text) ?? value : null;
    private static bool Artifact(Dictionary<string, string> row) => GoLiveSourceRules.FloatArtifactCents(row.GetValueOrDefault("est_valor") ?? row.GetValueOrDefault("lco_valor") ?? string.Empty) is not null;
    private static DateTime? Day(string text) => DateTime.TryParseExact(text, new[] { "yyyy/MM/dd H:mm:ss", "yyyy/MM/dd HH:mm:ss" }, CultureInfo.InvariantCulture, DateTimeStyles.None, out var value) ? value.Date : null;
}
