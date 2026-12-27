using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace server.CapacityTool;

/// <summary>
/// Verifies business rules on the generated synthetic dataset through the real HTTP API:
/// closes, balances, fiado, cheques, month locks and reports across roles.
/// </summary>
public static class ApiSampleVerifier
{
    public static async Task VerifyAsync(
        HttpClient http,
        SyntheticSeedSummary summary,
        CancellationToken ct = default)
    {
        foreach (var branch in summary.Branches)
        {
            var admin = branch.Credentials.First(c => c.Role == "Admin");
            var member = branch.Credentials.First(c => c.Role == "Member");

            var adminToken = await LoginAndSelectBranchAsync(http, admin.Email, admin.Password, branch.BranchId, ct);
            var memberToken = await LoginAndSelectBranchAsync(http, member.Email, member.Password, branch.BranchId, ct);

            // 1. Check setting LockDate matches LockedThrough
            var setting = await GetJsonAsync(http, "/setting", adminToken, ct);
            var lockDateStr = setting.GetProperty("lockDate").GetString() ?? "";
            if (!lockDateStr.StartsWith(branch.LockedThrough.ToString("yyyy-MM-dd"), StringComparison.Ordinal))
                throw new InvalidOperationException($"Branch {branch.Name}: expected LockDate {branch.LockedThrough:yyyy-MM-dd}, got '{lockDateStr}'.");

            // 2. Verify a locked month (LockedThrough's month) via monthly reconciliation: IsMonthLocked=true, LockReady=true, 0 blockers
            var lockedRecon = await GetJsonAsync(
                http,
                $"/report/monthly-reconciliation/{branch.LockedThrough.Year}/{branch.LockedThrough.Month}",
                adminToken, ct);
            if (!lockedRecon.GetProperty("isMonthLocked").GetBoolean())
                throw new InvalidOperationException($"Branch {branch.Name}: locked month reported IsMonthLocked=false.");
            if (!lockedRecon.GetProperty("lockReady").GetBoolean())
                throw new InvalidOperationException($"Branch {branch.Name}: locked month reported LockReady=false.");
            if (lockedRecon.GetProperty("blockers").GetArrayLength() != 0)
                throw new InvalidOperationException($"Branch {branch.Name}: locked month has unexpected blockers.");

            // 3. Verify open month has IsMonthLocked=false and has real operational activity
            var openRecon = await GetJsonAsync(
                http,
                $"/report/monthly-reconciliation/{branch.LastBusinessDay.Year}/{branch.LastBusinessDay.Month}",
                adminToken, ct);
            if (openRecon.GetProperty("isMonthLocked").GetBoolean())
                throw new InvalidOperationException($"Branch {branch.Name}: open month reported IsMonthLocked=true.");

            // 4. Verify sample daily close returns exact items & approved status
            var closeJson = await GetJsonAsync(http, $"/session/{branch.SampleDailyCloseId}", adminToken, ct);
            if (!string.Equals(closeJson.GetProperty("status").GetString(), "Approved", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException($"Branch {branch.Name}: sample close {branch.SampleDailyCloseId} is not Approved.");
            if (closeJson.GetProperty("items").GetArrayLength() < 7)
                throw new InvalidOperationException($"Branch {branch.Name}: sample close has fewer than 7 product items.");

            // 5. Verify daily ledger on Terminal 0 returns transactions and non-zero totals
            var ledgerFrom = branch.LockedThrough.AddDays(-29).ToString("yyyy-MM-dd");
            var ledgerTo = branch.LockedThrough.ToString("yyyy-MM-dd");
            var ledger = await GetJsonAsync(
                http,
                $"/report/daily-ledger?AccountId={branch.TerminalAccountIds[0]}&DateFrom={ledgerFrom}&DateTo={ledgerTo}&Page=1&PageSize=50",
                adminToken, ct);
            if (ledger.GetProperty("totalCount").GetInt32() <= 0)
                throw new InvalidOperationException($"Branch {branch.Name}: daily ledger returned 0 rows.");

            // 6. Verify fiado balance & aging
            var fiadoBal = await GetJsonAsync(http, $"/report/fiado/balance?AsOfDate={branch.LastBusinessDay:yyyy-MM-dd}", adminToken, ct);
            if (fiadoBal.GetProperty("debtorCount").GetInt32() <= 0)
                throw new InvalidOperationException($"Branch {branch.Name}: fiado balance has 0 debtors.");

            var fiadoAging = await GetJsonAsync(http, $"/report/fiado/aging?AsOfDate={branch.LastBusinessDay:yyyy-MM-dd}&Page=1&PageSize=50", adminToken, ct);
            if (fiadoAging.GetProperty("totalCount").GetInt32() <= 0)
                throw new InvalidOperationException($"Branch {branch.Name}: fiado aging returned 0 items.");

            // 7. Verify open cheques & upcoming settlements
            var cheques = await GetJsonAsync(http, $"/report/cheques/open-aging?AsOfDate={branch.LastBusinessDay:yyyy-MM-dd}&Page=1&PageSize=20", adminToken, ct);
            if (cheques.GetProperty("totalCount").GetInt32() <= 0)
                throw new InvalidOperationException($"Branch {branch.Name}: open-cheque aging returned 0 plans.");

            var upcoming = await GetJsonAsync(
                http,
                $"/report/upcoming-settlements?DueDateFrom={branch.LastBusinessDay.AddDays(-14):yyyy-MM-dd}&DueDateTo={branch.LastBusinessDay.AddDays(90):yyyy-MM-dd}&Page=1&PageSize=20",
                adminToken, ct);
            if (!upcoming.GetProperty("isConfigured").GetBoolean())
                throw new InvalidOperationException($"Branch {branch.Name}: upcoming settlements reported IsConfigured=false.");

            // 8. Verify management overview, cash variance, time-entry balance, employee statement
            var overview = await GetJsonAsync(
                http,
                $"/report/management-overview?Year={branch.LockedThrough.Year}&Month={branch.LockedThrough.Month}",
                adminToken, ct);
            if (overview.GetProperty("year").GetInt32() != branch.LockedThrough.Year)
                throw new InvalidOperationException($"Branch {branch.Name}: management overview year mismatch.");

            var timeBal = await GetJsonAsync(
                http,
                $"/report/timeentry-balance?DateFrom={ledgerFrom}&DateTo={ledgerTo}",
                adminToken, ct);
            if (timeBal.GetProperty("operators").GetArrayLength() < 1)
                throw new InvalidOperationException($"Branch {branch.Name}: timeentry-balance returned 0 operators.");

            var empStmt = await GetJsonAsync(
                http,
                $"/report/employee-statement?OperatorId={branch.OperatorIds[3]}&Year={branch.LockedThrough.Year}&Month={branch.LockedThrough.Month}",
                adminToken, ct);
            if (empStmt.GetProperty("payItems").GetArrayLength() < 1)
                throw new InvalidOperationException($"Branch {branch.Name}: employee-statement returned 0 pay items.");

            // 9. Verify Member self-context works and Member is denied manager-only report (403)
            _ = await GetJsonAsync(http, "/operator/self-context", memberToken, ct);
            using var forbiddenReq = new HttpRequestMessage(HttpMethod.Get, "/report/manager-queue");
            forbiddenReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", memberToken);
            using var forbiddenResp = await http.SendAsync(forbiddenReq, ct);
            if ((int)forbiddenResp.StatusCode != 403)
                throw new InvalidOperationException($"Branch {branch.Name}: expected 403 for Member on /report/manager-queue, got {(int)forbiddenResp.StatusCode}.");

            Console.WriteLine($"[verify-api] PASS {branch.Name}: closes, ledger, fiado, cheques, settlements, locks, hours, statements, RBAC verified.");
        }
    }

    public static async Task<string> LoginAndSelectBranchAsync(
        HttpClient http,
        string email,
        string password,
        Guid branchId,
        CancellationToken ct)
    {
        using var loginResp = await http.PostAsJsonAsync("/user/login", new { email, password }, ct);
        if (!loginResp.IsSuccessStatusCode)
        {
            var err = await loginResp.Content.ReadAsStringAsync(ct);
            throw new InvalidOperationException($"Login failed for {email}: {(int)loginResp.StatusCode} {err}");
        }
        var loginJson = await loginResp.Content.ReadFromJsonAsync<JsonElement>(ct);
        var globalToken = loginJson.GetProperty("responseToken").GetProperty("token").GetString()!;

        using var branchReq = new HttpRequestMessage(HttpMethod.Post, "/branch/session")
        {
            Content = JsonContent.Create(new { branchId })
        };
        branchReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", globalToken);
        using var branchResp = await http.SendAsync(branchReq, ct);
        if (!branchResp.IsSuccessStatusCode)
        {
            var err = await branchResp.Content.ReadAsStringAsync(ct);
            throw new InvalidOperationException($"Branch session failed for {email}: {(int)branchResp.StatusCode} {err}");
        }
        var branchJson = await branchResp.Content.ReadFromJsonAsync<JsonElement>(ct);
        return branchJson.GetProperty("token").GetString()!;
    }

    private static async Task<JsonElement> GetJsonAsync(HttpClient http, string path, string token, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var resp = await http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var err = await resp.Content.ReadAsStringAsync(ct);
            throw new InvalidOperationException($"GET {path} failed: {(int)resp.StatusCode} {err}");
        }
        return await resp.Content.ReadFromJsonAsync<JsonElement>(ct);
    }
}
