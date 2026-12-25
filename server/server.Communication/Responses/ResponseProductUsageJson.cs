using server.Domain.Entities.Enums;

namespace server.Communication.Responses;

/// <summary>What deactivating a product leaves behind: the unapproved closes that still count it (gap AA).</summary>
public class ResponseProductUsageJson
{
    public Guid ProductId { get; init; }
    public string ProductName { get; init; } = string.Empty;
    public int UnapprovedCloseCount { get; init; }
    public List<ResponseProductUsageCloseJson> UnapprovedCloses { get; init; } = [];
}

public class ResponseProductUsageCloseJson
{
    public Guid DailyCloseId { get; init; }
    public DateTime Date { get; init; }
    public Guid AccountId { get; init; }
    public string AccountName { get; init; } = string.Empty;
    public DailyCloseStatus Status { get; init; }
    public decimal Value { get; init; }
}
