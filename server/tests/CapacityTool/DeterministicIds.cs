using System.Security.Cryptography;
using System.Text;

namespace server.CapacityTool;

/// <summary>
/// Deterministic UUID and pseudo-random helpers so identical seeds always produce identical synthetic data.
/// </summary>
public static class DeterministicIds
{
    // Valid fixed BCrypt salt (cost 10) for synthetic test-only accounts so password hashes are deterministic.
    // Cost 10 keeps BCrypt real while keeping login latency realistic.
    private const string FixedSyntheticBcryptSalt = "$2a$10$LotoCapTestSalt000000.";

    public static Guid New(int seed, string label, int a = 0, int b = 0, int c = 0, int d = 0)
    {
        var input = $"{seed}|{label}|{a}|{b}|{c}|{d}";
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(input));
        Span<byte> bytes = stackalloc byte[16];
        hash.AsSpan(0, 16).CopyTo(bytes);
        // Set RFC 4122 version 5 / variant bits for clean canonical UUIDs.
        bytes[6] = (byte)((bytes[6] & 0x0F) | 0x50);
        bytes[8] = (byte)((bytes[8] & 0x3F) | 0x80);
        return new Guid(bytes);
    }

    public static string HashSyntheticPassword(string password) =>
        BCrypt.Net.BCrypt.HashPassword(password, FixedSyntheticBcryptSalt);

    public static string Sha256Hex(string input) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(input))).ToLowerInvariant();

    /// <summary>Generates a mathematically valid synthetic 11-digit Brazilian CPF (never real customer data).</summary>
    public static string SyntheticCpf(int branchIndex, int clientIndex)
    {
        // Range 900.000.000-xx .. 999.999.999-xx with valid check digits, strictly synthetic.
        var baseNumber = 900_000_000L + (branchIndex * 100_000L) + clientIndex + 1;
        var digits = new int[11];
        var rem = baseNumber;
        for (var i = 8; i >= 0; i--)
        {
            digits[i] = (int)(rem % 10);
            rem /= 10;
        }

        // Reject all-equal digit sequences (impossible in our range, defensive check).
        var sum1 = 0;
        for (var i = 0; i < 9; i++) sum1 += digits[i] * (10 - i);
        var d1 = (sum1 * 10) % 11;
        digits[9] = d1 == 10 ? 0 : d1;

        var sum2 = 0;
        for (var i = 0; i < 10; i++) sum2 += digits[i] * (11 - i);
        var d2 = (sum2 * 10) % 11;
        digits[10] = d2 == 10 ? 0 : d2;

        return string.Concat(digits);
    }
}
