using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using server.Domain.Interfaces;

/// <summary>
/// The web browser suite's signed local Google assertion. Only this disposable fixture host installs it,
/// and only when the stack hands it a per-run key; the browser test signs assertions with the same key.
/// It follows NativeFixtureHost's FixtureGoogleVerifier with its own prefix and audience.
/// </summary>
internal sealed class WebFixtureGoogleVerifier(byte[] key) : IGoogleIdentityVerifier
{
    public bool IsConfigured => true;

    public Task<GoogleVerificationResult> Verify(string idToken, CancellationToken cancellationToken = default)
    {
        if (idToken.Length > 4096) return Invalid();
        var parts = idToken.Split('.');
        if (parts.Length != 3 || parts[0] != "loto-web-test") return Invalid();
        try
        {
            var expected = HMACSHA256.HashData(key, System.Text.Encoding.ASCII.GetBytes(parts[1]));
            if (!CryptographicOperations.FixedTimeEquals(expected, WebEncoders.Base64UrlDecode(parts[2])))
                return Invalid();
            var claims = JsonSerializer.Deserialize<Claims>(WebEncoders.Base64UrlDecode(parts[1]));
            var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (claims is null || claims.Audience != "lotero-web-fixture" || claims.Expiry <= now
                || claims.Expiry > now + 300 || claims.Email is null
                || !claims.Email.EndsWith("@example.invalid", StringComparison.Ordinal)
                || claims.Subject != claims.Email || claims.Nonce is null
                || claims.Nonce.Length != 43)
                return Invalid();
            return Task.FromResult(new GoogleVerificationResult(
                new VerifiedGoogleIdentity("https://accounts.google.com", claims.Subject, claims.Email,
                    claims.Nonce, claims.Verified, GoogleAuthoritative: false)));
        }
        catch (Exception error) when (error is ArgumentException or FormatException or JsonException)
        {
            return Invalid();
        }
    }

    private static Task<GoogleVerificationResult> Invalid() => Task.FromResult(new GoogleVerificationResult(null));

    private sealed record Claims(string Audience, long Expiry, string Email, string Subject, string Nonce, bool Verified);
}
