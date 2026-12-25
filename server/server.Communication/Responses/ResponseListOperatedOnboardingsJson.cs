namespace server.Communication.Responses;

public class ResponseListOperatedOnboardingsJson
{
    public IReadOnlyList<ResponseOperatedOnboardingJson> Items { get; init; } = [];
    public int TotalCount { get; init; }
    public int Page { get; init; }
    public int PageSize { get; init; }
}
