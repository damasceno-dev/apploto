using server.Application.UseCases.GoLive.Imports;
using Shouldly;
using Xunit;

namespace UseCases.Test.UseCases.GoLive;

public class GoLiveSourceRulesTest
{
    [Theory]
    [InlineData("", null)]
    [InlineData("0", null)]
    [InlineData("4", "4")]
    public void Access_writes_origin_zero_for_rows_outside_an_installment_plan(string origin, string? expected) =>
        GoLiveSourceRules.PlanOrigin(new Dictionary<string, string> { ["lco_origem"] = origin }).ShouldBe(expected);

    [Theory]
    [InlineData("35.299999999999997", "35.30")]
    [InlineData("-12.339999999999999", "-12.34")]
    [InlineData("125.500000001", null)]
    [InlineData("125.50", null)]
    [InlineData("125.555", null)]
    public void Only_values_that_are_the_same_binary_double_as_a_cent_value_are_offered(string raw, string? cents) =>
        GoLiveSourceRules.FloatArtifactCents(raw).ShouldBe(cents is null ? null : decimal.Parse(cents, System.Globalization.CultureInfo.InvariantCulture));

    [Fact]
    public void Access_pairs_a_fiado_account_with_the_cashbox_of_the_same_name_only()
    {
        Dictionary<string, string> Account(string id, string name, string type) => new() { ["con_id"] = id, ["con_identificacao"] = name, ["con_tipo"] = type };
        var pairs = GoLiveSourceRules.AccessFiadoPairs([
            Account("6", "Caixa 1", "Terminal"), Account("7", "Caixa 2", "Terminal"),
            Account("11", "Caixa 1_Fiado", "Fiado"), Account("12", "Outro_Fiado", "Fiado"), Account("13", "Caixa 2 fiado", "Fiado")]).ToList();
        pairs.ShouldBe([("11", "6")]);
    }
}
