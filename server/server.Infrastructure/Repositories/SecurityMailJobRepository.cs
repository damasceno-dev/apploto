using Microsoft.EntityFrameworkCore;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;

namespace server.Infrastructure.Repositories;

internal sealed class SecurityMailJobRepository(ServerDbContext db, ISecurityMailSender sender)
    : ISecurityMailJobRepository, ISecurityMailHealthReader
{
    public async Task Add(SecurityMailJob job) => await db.SecurityMailJobs.AddAsync(job);

    public Task CancelPendingForUser(Guid userId, SecurityMailKind kind, string errorCode, DateTime utcNow, DateTime purgeAt) =>
        db.SecurityMailJobs
            .Where(x => x.UserId == userId && x.Kind == kind &&
                (x.Status == SecurityMailJobStatus.Pending || x.Status == SecurityMailJobStatus.Sending))
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, SecurityMailJobStatus.Cancelled)
                .SetProperty(x => x.RecipientEmail, (string?)null)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null)
                .SetProperty(x => x.CompletedAt, utcNow)
                .SetProperty(x => x.PurgeAt, purgeAt)
                .SetProperty(x => x.LastErrorCode, errorCode));

    public Task CancelPendingForInvitation(Guid invitationId, string errorCode, DateTime utcNow, DateTime purgeAt) =>
        db.SecurityMailJobs
            .Where(x => x.InvitationId == invitationId &&
                (x.Status == SecurityMailJobStatus.Pending || x.Status == SecurityMailJobStatus.Sending))
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, SecurityMailJobStatus.Cancelled)
                .SetProperty(x => x.RecipientEmail, (string?)null)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null)
                .SetProperty(x => x.CompletedAt, utcNow)
                .SetProperty(x => x.PurgeAt, purgeAt)
                .SetProperty(x => x.LastErrorCode, errorCode));

    public async Task<SecurityMailHealthSnapshot> ReadSnapshot(DateTime? recentFailureSinceUtc = null, CancellationToken ct = default)
    {
        var counts = await db.SecurityMailJobs.AsNoTracking()
            .Where(x => x.Status == SecurityMailJobStatus.Pending ||
                        x.Status == SecurityMailJobStatus.Sending ||
                        x.Status == SecurityMailJobStatus.Failed)
            .GroupBy(x => new { x.Status, x.Kind })
            .Select(g => new
            {
                g.Key.Status,
                g.Key.Kind,
                Count = g.Count(),
                OldestCreatedAt = g.Min(x => x.CreatedAt),
                LatestCompletedAt = g.Max(x => x.CompletedAt)
            })
            .ToListAsync(ct);

        var pending = 0;
        var sending = 0;
        var failed = 0;
        var failedReset = 0;
        var failedInvite = 0;
        var failedDeletion = 0;
        DateTime? oldestPending = null;
        DateTime? lastFailed = null;

        foreach (var row in counts)
        {
            if (row.Status == SecurityMailJobStatus.Pending)
            {
                pending += row.Count;
                if (oldestPending is null || row.OldestCreatedAt < oldestPending)
                    oldestPending = row.OldestCreatedAt;
            }
            else if (row.Status == SecurityMailJobStatus.Sending)
            {
                sending += row.Count;
            }
            else if (row.Status == SecurityMailJobStatus.Failed)
            {
                failed += row.Count;
                if (row.Kind == SecurityMailKind.PasswordReset) failedReset += row.Count;
                else if (row.Kind == SecurityMailKind.Invitation) failedInvite += row.Count;
                else if (row.Kind == SecurityMailKind.AccountDeletion) failedDeletion += row.Count;
                if (row.LatestCompletedAt is { } completed && (lastFailed is null || completed > lastFailed))
                    lastFailed = completed;
            }
        }

        var recentFailed = failed;
        if (failed > 0 && recentFailureSinceUtc is { } sinceUtc)
        {
            recentFailed = await db.SecurityMailJobs.AsNoTracking()
                .CountAsync(x => x.Status == SecurityMailJobStatus.Failed &&
                                 x.CompletedAt != null && x.CompletedAt >= sinceUtc, ct);
        }

        return new SecurityMailHealthSnapshot(
            MailEnabled: sender.IsEnabled,
            PendingCount: pending,
            SendingCount: sending,
            FailedCount: failed,
            RecentFailedCount: recentFailed,
            FailedPasswordResetCount: failedReset,
            FailedInvitationCount: failedInvite,
            FailedAccountDeletionCount: failedDeletion,
            OldestPendingAtUtc: oldestPending,
            LastFailedAtUtc: lastFailed);
    }

    public async Task<IReadOnlyList<SecurityMailFailedJobSummary>> ListRecentFailed(int limit = 20, CancellationToken ct = default)
    {
        var bounded = Math.Clamp(limit, 1, 100);
        return await db.SecurityMailJobs.AsNoTracking()
            .Where(x => x.Status == SecurityMailJobStatus.Failed)
            .OrderByDescending(x => x.CompletedAt)
            .ThenByDescending(x => x.CreatedAt)
            .Take(bounded)
            .Select(x => new SecurityMailFailedJobSummary(
                x.Id,
                x.Kind,
                x.AttemptCount,
                x.MaxAttempts,
                x.LastErrorCode,
                x.CompletedAt,
                x.InvitationId))
            .ToListAsync(ct);
    }
}
