using System.Globalization;
using System.Text.RegularExpressions;

namespace server.Application.UseCases.GoLive.Imports;

/// <summary>Facts about how the Access program itself wrote its tables, used by preview, staging and suggestions.</summary>
internal static class GoLiveSourceRules
{
    /// <summary>
    /// Access writes <c>lco_origem</c> only for installment plans (the first installment's <c>lco_id</c>);
    /// every other row keeps the Long Integer default <c>0</c>. Empty and <c>0</c> both mean "no plan".
    /// </summary>
    internal static string? PlanOrigin(Dictionary<string, string> record)
    {
        var value = record.GetValueOrDefault("lco_origem") ?? string.Empty;
        return value.Length == 0 || value == "0" ? null : value;
    }

    internal static bool IsValidPlanOrigin(string origin) => Regex.IsMatch(origin, "^[1-9][0-9]{0,9}$");

    /// <summary>
    /// Access stores the first installment's own <c>lco_id</c> as every installment's origin. A plan is complete evidence only
    /// when that first installment is present and carries the same origin; otherwise the installment history is unknown.
    /// </summary>
    internal static bool HasPlanRoot(AccessSource source, string origin) =>
        source.Find("TblLancamentos", origin) is { } root && PlanOrigin(root) == origin;

    /// <summary>Readable name of a source record for messages: "Lançamento nº 12 (TblLancamentos)".</summary>
    internal static string Label(string table, string sourceId)
    {
        var name = table switch
        {
            "TblLancamentos" => "Lançamento",
            "TblEstoque" => "Contagem",
            "TblContas" => "Conta",
            "TblClientes" => "Cliente",
            "TblTipoCategoria" => "Tipo",
            "TblProduto" => "Produto",
            "TblUsuario" => "Usuário",
            "TblRegistroPonto" => "Ponto",
            "TblMovimentacaoBancoHoras" => "Banco de horas",
            "TblRelMensal" => "Item mensal",
            "TblItemRel" => "Item de remuneração",
            "TblLoteriaEspecial" => "Loteria especial",
            "TblConfiguracao" => "Configuração",
            "TblCategoria" => "Categoria",
            "TblLogExclusao" => "Exclusão registrada",
            _ => "Registro"
        };
        return string.Format(CultureInfo.InvariantCulture, "{0} nº {1} ({2})", name, sourceId, table);
    }

    /// <summary>Access <c>tipo_id</c> 2–28 → fresh-branch seed key (canonical spec §5 table). System-owned rows are absent on purpose.</summary>
    internal static readonly IReadOnlyDictionary<string, string> TypeSeedKeys = new Dictionary<string, string>
    {
        ["2"] = "saidas.cliente",
        ["4"] = "saidas.cartao-credito",
        ["5"] = "saidas.marketplace",
        ["6"] = "comerciais.sobra-bolao",
        ["9"] = "comerciais.sobra-federal",
        ["15"] = "saidas.deposito-cheque",
        ["16"] = "saidas.pix",
        ["17"] = "saidas.cartao-debito",
        ["18"] = "saidas.telesena",
        ["19"] = "saidas.troca-telesena",
        ["20"] = "saidas.raspadinha",
        ["22"] = "saidas.encalhe-federal",
        ["23"] = "entradas.cliente",
        ["24"] = "saidas.pgto-premio",
        ["25"] = "comerciais.desconto",
        ["26"] = "comerciais.volante-rejeitado",
        ["27"] = "comerciais.tarifa-cartao",
        ["28"] = "comerciais.outras-despesas",
    };

    /// <summary>Access <c>prod_id</c> of physical count products → fresh-branch product name (canonical spec §5).</summary>
    internal static readonly IReadOnlyDictionary<string, string> PhysicalProducts = new Dictionary<string, string>
    {
        ["2"] = "Telesena",
        ["3"] = "Raspadinha",
        ["4"] = "Jogos",
        ["5"] = "Loteria Especial",
        ["6"] = "Dinheiro",
        ["11"] = "Federal",
    };

    /// <summary>
    /// Access <c>idFiado(conta)</c> (module <c>ModControles</c>) finds a cashbox's fiado account by the name
    /// <c>&lt;con_identificacao&gt;_Fiado</c>. This is the program's own rule, offered as a suggestion only.
    /// </summary>
    internal static IEnumerable<(string FiadoId, string TerminalId)> AccessFiadoPairs(IEnumerable<Dictionary<string, string>> accounts)
    {
        var list = accounts.ToList();
        var terminals = list.Where(x => x["con_tipo"] == "Terminal").GroupBy(x => x["con_identificacao"], StringComparer.Ordinal)
            .Where(g => g.Count() == 1).ToDictionary(g => g.Key, g => g.Single()["con_id"], StringComparer.Ordinal);
        foreach (var fiado in list.Where(x => x["con_tipo"] == "Fiado"))
        {
            var name = fiado["con_identificacao"];
            if (name.EndsWith("_Fiado", StringComparison.Ordinal) && terminals.TryGetValue(name[..^"_Fiado".Length], out var terminal))
                yield return (fiado["con_id"], terminal);
        }
    }

    /// <summary>
    /// A value such as <c>35.299999999999997</c> is how Access stored the typed 35,30 in a binary float:
    /// the text parses to the very same double as the cent value. Returns that cent value, or null for real excess precision.
    /// </summary>
    internal static decimal? FloatArtifactCents(string raw)
    {
        if (!Regex.IsMatch(raw, "^-?[0-9]{1,12}\\.[0-9]{3,18}$")
            || !decimal.TryParse(raw, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var value))
            return null;
        var cents = decimal.Round(value, 2, MidpointRounding.AwayFromZero);
        // Exactly the same binary double as the cent value: the text is only its float rendering.
        return cents != value && double.Parse(raw, CultureInfo.InvariantCulture) == (double)cents ? cents : null;
    }
}
