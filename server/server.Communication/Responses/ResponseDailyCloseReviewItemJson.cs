namespace server.Communication.Responses;

public class ResponseDailyCloseReviewItemJson
{
    public Guid ProductId { get; init; }
    public string ProductName { get; init; } = string.Empty;
    public int DisplayOrder { get; init; }
    public decimal? OpeningValue { get; init; }
    public decimal? ClosingValue { get; init; }
    public bool IsCashVarianceProduct { get; init; }

    /// <summary>False for a product deactivated after this close saved a count for it (gap AA).</summary>
    /// <remarks>Always sent since v70; optional in the contract so clients built before it stay valid.</remarks>
    public bool? IsProductActive { get; init; }

    /// <summary>
    /// Whether this row's count can be saved now: the close accepts a count save (<c>AllowedActions.CanSaveCount</c>)
    /// and the row is an ordinary product, or a deactivated one this close already counted.
    /// </summary>
    /// <remarks>Always sent since v70; optional in the contract so clients built before it stay valid.</remarks>
    public bool? IsEditable { get; init; }
}
