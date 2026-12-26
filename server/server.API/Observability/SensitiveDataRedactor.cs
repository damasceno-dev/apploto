using System.Text.RegularExpressions;

namespace server.Observability;

/// <summary>
/// Redacts CPF numbers, passwords, bearer/basic/JWT/refresh/capability tokens, API keys,
/// cookies, signing keys, and secret key-value pairs before any message, scope value, or
/// exception text is written to logs or error-tracking payloads.
/// </summary>
public static partial class SensitiveDataRedactor
{
    public static string Redact(string? input)
    {
        if (string.IsNullOrEmpty(input))
            return string.Empty;

        // OAuth state is a random capability. Keep ordinary state names in structured diagnostics.
        var redacted = SecretStateRegex().Replace(input, "$1[REDACTED]");
        redacted = BearerOrBasicTokenRegex().Replace(redacted, "$1 [REDACTED_TOKEN]");
        redacted = JwtRegex().Replace(redacted, "[REDACTED_TOKEN]");
        redacted = JsonSecretFieldRegex().Replace(redacted, "\"$1\":\"[REDACTED]\"");
        redacted = KeyValueSecretRegex().Replace(redacted, "$1=[REDACTED]");
        redacted = ColonSecretRegex().Replace(redacted, "$1: [REDACTED]");
        redacted = CookieHeaderRegex().Replace(redacted, "$1: [REDACTED]");
        redacted = FormattedCpfRegex().Replace(redacted, "[REDACTED_CPF]");
        redacted = JsonCpfRegex().Replace(redacted, "\"$1\":\"[REDACTED_CPF]\"");
        redacted = PostgresKeyCpfRegex().Replace(redacted, "Key ($1)=([REDACTED_CPF])");
        redacted = KeyValueCpfRegex().Replace(redacted, "$1=[REDACTED_CPF]");
        redacted = ColonOrSpaceCpfRegex().Replace(redacted, "$1 [REDACTED_CPF]");
        redacted = Standalone11DigitsRegex().Replace(
            redacted,
            match => IsValidCpf(match.Value) ? "[REDACTED_CPF]" : match.Value);
        return redacted;
    }

    [GeneratedRegex("""(\bstate"?\s*[:=]\s*"?)(?![A-Za-z]{1,32}(?=["\s&,;}\]]|$))[^"\s&,;}\]]+""", RegexOptions.IgnoreCase)]
    private static partial Regex SecretStateRegex();

    private static bool IsValidCpf(string digits)
    {
        if (digits.Length != 11)
            return false;

        var allSame = true;
        for (var i = 1; i < 11; i++)
        {
            if (digits[i] != digits[0])
            {
                allSame = false;
                break;
            }
        }
        if (allSame)
            return false;

        var sum1 = 0;
        for (var i = 0; i < 9; i++)
            sum1 += (digits[i] - '0') * (10 - i);
        var check1 = (sum1 * 10) % 11;
        if (check1 == 10) check1 = 0;
        if (check1 != digits[9] - '0')
            return false;

        var sum2 = 0;
        for (var i = 0; i < 10; i++)
            sum2 += (digits[i] - '0') * (11 - i);
        var check2 = (sum2 * 10) % 11;
        if (check2 == 10) check2 = 0;
        return check2 == digits[10] - '0';
    }

    [GeneratedRegex(@"\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*", RegexOptions.IgnoreCase)]
    private static partial Regex BearerOrBasicTokenRegex();

    [GeneratedRegex(@"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")]
    private static partial Regex JwtRegex();

    // Matches JSON string values including escaped quotes (\") and backslashes (\\) so tails never leak.
    [GeneratedRegex(
        @"""(password|currentPassword|newPassword|confirmPassword|senha|receipt|nonce|challengeId|token|accessToken|refreshToken|idToken|capability|capabilityToken|resetToken|invitationToken|cookie|set-cookie|authorization|signingKey|signing_key|client_secret|clientSecret|api_key|apiKey|secret)""\s*:\s*""(?:[^""\\]|\\.)*""",
        RegexOptions.IgnoreCase)]
    private static partial Regex JsonSecretFieldRegex();

    [GeneratedRegex(
        @"\b(password|currentPassword|newPassword|confirmPassword|senha|receipt|nonce|challengeId|token|idToken|access_token|refresh_token|refreshToken|accessToken|capability|capabilityToken|resetToken|invitationToken|cookie|authorization|signingKey|signing_key|client_secret|clientSecret|api_key|apiKey|secret|__Host-loto-[a-z0-9-]+)\s*=\s*[^\s&;,\]\}""']+",
        RegexOptions.IgnoreCase)]
    private static partial Regex KeyValueSecretRegex();

    [GeneratedRegex(
        @"\b(password|currentPassword|newPassword|confirmPassword|senha|receipt|nonce|challengeId|token|idToken|access_token|refresh_token|refreshToken|accessToken|capability|capabilityToken|resetToken|invitationToken|signingKey|signing_key|client_secret|clientSecret|api_key|apiKey|secret)\s*:\s*[^\s,;\]\}""']+",
        RegexOptions.IgnoreCase)]
    private static partial Regex ColonSecretRegex();

    [GeneratedRegex(@"\b(Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+", RegexOptions.IgnoreCase)]
    private static partial Regex CookieHeaderRegex();

    [GeneratedRegex(@"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b")]
    private static partial Regex FormattedCpfRegex();

    [GeneratedRegex(@"""(cpf|document|documento)""\s*:\s*""\d{11}""", RegexOptions.IgnoreCase)]
    private static partial Regex JsonCpfRegex();

    [GeneratedRegex(@"Key\s*\(\s*""?(cpf|document|documento)""?\s*\)\s*=\s*\(\s*\d{11}\s*\)", RegexOptions.IgnoreCase)]
    private static partial Regex PostgresKeyCpfRegex();

    [GeneratedRegex(@"\b(cpf|document|documento)\s*=\s*\d{11}\b", RegexOptions.IgnoreCase)]
    private static partial Regex KeyValueCpfRegex();

    [GeneratedRegex(@"\b(cpf|document|documento)\s*:?\s+\d{11}\b", RegexOptions.IgnoreCase)]
    private static partial Regex ColonOrSpaceCpfRegex();

    // Any remaining standalone 11-digit number (unkeyed CPF in prose or logs).
    [GeneratedRegex(@"(?<!\d)\d{11}(?!\d)")]
    private static partial Regex Standalone11DigitsRegex();
}
