namespace server.Communication.Requests;

public sealed class RequestDeleteAccountJson
{
    public Guid Receipt { get; init; }
    public string? CurrentPassword { get; init; }
    public RequestGoogleSignInJson? Google { get; init; }
}
