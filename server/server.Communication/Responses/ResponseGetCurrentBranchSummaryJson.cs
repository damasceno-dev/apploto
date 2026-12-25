namespace server.Communication.Responses;

public class ResponseGetCurrentBranchSummaryJson
{
    public ResponseBranchSummaryJson Branch { get; set; } = null!;
    public DateOnly BranchLocalDate { get; set; }
    public DateTime BranchLocalDateTime { get; set; }

    /// <summary>
    /// The IANA zone the server computes branch-local dates and times in (v70), for clients that turn a branch wall
    /// time on any date into the UTC instant a command takes. Always sent; optional so older clients stay valid.
    /// </summary>
    public string? TimeZone { get; set; }
}
