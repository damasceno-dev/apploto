namespace server.Communication.Responses;

public class ResponseUserLoginJson
{
    public bool? LegacyDeviceOwner { get; init; }
    public Guid UserId { get; init; }
    public string Name { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public ResponseTokenJson ResponseToken { get; set; } = null!;
}