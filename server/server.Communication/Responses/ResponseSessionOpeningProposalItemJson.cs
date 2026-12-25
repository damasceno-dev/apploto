namespace server.Communication.Responses;

public class ResponseSessionOpeningProposalItemJson
{
    public Guid ProductId { get; init; }
    public string ProductName { get; init; } = string.Empty;
    public int DisplayOrder { get; init; }
    public decimal? Value { get; init; }

    /// <summary>False for a product deactivated after the source close counted it: acknowledged, never counted again.</summary>
    /// <remarks>Always sent since v70; optional in the contract so clients built before it stay valid.</remarks>
    public bool? IsProductActive { get; init; }
}
