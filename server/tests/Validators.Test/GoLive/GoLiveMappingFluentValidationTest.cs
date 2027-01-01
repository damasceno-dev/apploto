using server.Application.UseCases.GoLive.Imports;
using server.Communication.Requests;
using server.Exceptions;
using Shouldly;
using Xunit;

namespace Validators.Test.GoLive;

public class GoLiveMappingFluentValidationTest
{
    [Theory]
    [InlineData("TblUsuario","OpeningFiado",false)]
    [InlineData("TblCategoria","Transaction",false)]
    [InlineData("TblConfiguracao","Exclude",false)]
    [InlineData("TblRegistroPonto","HourOpening",false)]
    [InlineData("TblLancamentos","OpeningFiado",true)]
    public void A_catalog_or_attendance_row_cannot_silently_claim_an_unrelated_operational_action(string table,string action,bool valid)
    {
        var request=new RequestGoLiveMappingJson {Resolutions=[new(){Table=table,SourceId="1",Action=action,ExclusionDisposition="OutsideScope",Reason="Explicit synthetic reviewed scope"}]};
        new GoLiveMappingFluentValidation().Validate(request).IsValid.ShouldBe(valid);
    }

    [Fact]
    public void A_refused_decision_names_its_record_and_the_refused_action()
    {
        var request = new RequestGoLiveMappingJson { Resolutions = [new() { Table = "TblUsuario", SourceId = "7", Action = "OpeningFiado", Reason = "Synthetic" }] };
        var error = new GoLiveMappingFluentValidation().Validate(request).Errors.Single().ErrorMessage;
        error.ShouldBe(string.Format(ResourcesErrorMessages.GOLIVE_RESOLUTION_ROW, GoLiveSourceRules.Label("TblUsuario", "7"), string.Format(ResourcesErrorMessages.GOLIVE_RESOLUTION_ACTION, "OpeningFiado")));
    }

    [Fact]
    public void Duplicate_decisions_name_the_repeated_record()
    {
        var row = new RequestGoLiveResolutionJson { Table = "TblLancamentos", SourceId = "3", Action = "Exclude", ExclusionDisposition = "OutsideScope", Reason = "Synthetic" };
        var error = new GoLiveMappingFluentValidation().Validate(new RequestGoLiveMappingJson { Resolutions = [row, row] }).Errors.Single().ErrorMessage;
        error.ShouldBe(string.Format(ResourcesErrorMessages.GOLIVE_RESOLUTION_DUPLICATE, GoLiveSourceRules.Label("TblLancamentos", "3")));
    }
}
