namespace server.Communication.Responses;

public class ResponseErrorJson
{
    public Guid? ResolutionBranchId { get; init; }
    public List<string> ErrorMessages { get; }

    /// <summary>Stable code of a refusal a client acts on (§6.15); absent for every other error.</summary>
    public ApiErrorCode? ErrorCode { get; init; }

    public ResponseErrorJson(List<string> errors)
    {
        ErrorMessages = errors;
    }
    public ResponseErrorJson(string error)
    {
        ErrorMessages = [error];
    }
}