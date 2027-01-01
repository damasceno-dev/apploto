using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;

namespace server.Infrastructure.Repositories;

internal sealed class AccountDeletionRepository(ServerDbContext db) : IAccountDeletionRepository
{
    private const string Deleted = "Conta excluída";

    public Task<bool> IsLastPlatformOperator(Guid id) =>
        db.Users.AllAsync(u => u.Id == id || !u.Active || !u.IsPlatformOperator);

    public Task<Guid?> SoleAdminBranch(Guid id) =>
        db.BranchUsers.Where(m => m.UserId == id && m.Active && m.Role == Role.Admin &&
            !db.BranchUsers.Any(other => other.BranchId == m.BranchId && other.UserId != id &&
                other.Active && other.User.Active && other.Role == Role.Admin))
            .OrderBy(m => m.BranchId).Select(m => (Guid?)m.BranchId).FirstOrDefaultAsync();

    public Task<bool> HasHandover(Guid id) =>
        db.SessionHandovers.AnyAsync(h => h.Active &&
            (h.State == SessionHandoverState.Offered || h.State == SessionHandoverState.Disputed) &&
            (h.OfferedByUserId == id || h.IntendedIncomingOperator.UserId == id ||
             h.OutgoingSession.CustodianUserIdAtStart == id || h.OutgoingSession.CustodianOperator!.UserId == id));

    public Task<bool> HasCustody(Guid id) =>
        db.DailyCloses.AnyAsync(c => c.Active && c.CustodyState == SessionCustodyState.Active &&
            (c.CustodianUserIdAtStart == id || c.CustodianOperator!.UserId == id));

    public Task<bool> HasReceipt(string hash) =>
        db.Users.AnyAsync(u => !u.Active && u.DeletionReceiptHash == hash);

    public async Task Erase(User user, string receiptHash, string recoveryKey, DateTime now)
    {
        if (db.Database.CurrentTransaction is null) throw new InvalidOperationException();
        var id = user.Id;
        var email = user.Email;
        await db.RefreshTokens.Where(x => x.UserId == id).ExecuteDeleteAsync();
        await db.PasswordResetTokens.Where(x => x.UserId == id).ExecuteDeleteAsync();
        await db.SecurityMailJobs
            .Where(x => (x.Status == SecurityMailJobStatus.Pending || x.Status == SecurityMailJobStatus.Sending) &&
                (x.UserId == id || (x.InvitationId != null &&
                    db.Invitations.Any(i => i.Id == x.InvitationId && (i.Email == email || i.IssuedByUserId == id)))))
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, SecurityMailJobStatus.Cancelled)
                .SetProperty(x => x.RecipientEmail, (string?)null)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null)
                .SetProperty(x => x.CompletedAt, now)
                .SetProperty(x => x.PurgeAt, now.AddHours(24))
                .SetProperty(x => x.LastErrorCode, "RECIPIENT_ERASED"));
        await db.GoogleIdentities.Where(x => x.UserId == id).ExecuteDeleteAsync();
        await db.RecoveryThrottles.Where(x => x.KeyHash == recoveryKey).ExecuteDeleteAsync();
        await db.IdempotencyRequests.Where(x => x.UserId == id).ExecuteDeleteAsync();
        // An approval made by another user can contain this user's name. Keep the original key,
        // amounts, timestamps and resource versions so the approval is still replayable.
        var subject = id.ToString();
        var envelopes = await db.IdempotencyRequests
            .FromSqlInterpolated($"""SELECT * FROM "IdempotencyRequests" WHERE "ReferencedUserIds" @> ARRAY[{id}]::uuid[]""")
            .AsNoTracking()
            .Select(x => new { x.Id, x.ResponseEnvelope }).ToListAsync();
        foreach (var envelope in envelopes)
        {
            var response = JsonNode.Parse(envelope.ResponseEnvelope)!;
            if (!Redact(response, subject)) continue;
            var json = response.ToJsonString();
            await db.IdempotencyRequests.Where(x => x.Id == envelope.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(x => x.ResponseEnvelope, json));
        }
        await db.BranchUsers.Where(x => x.UserId == id).ExecuteUpdateAsync(s => s.SetProperty(x => x.Active, false));
        await db.Operators.Where(x => x.UserId == id).ExecuteUpdateAsync(s => s.SetProperty(x => x.UserId, (Guid?)null));
        await db.OperatorLinkRequests.Where(x => x.UserId == id && x.Status == OperatorLinkRequestStatus.Pending)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.Status, OperatorLinkRequestStatus.Resolved)
                .SetProperty(x => x.ResolvedByUserId, id).SetProperty(x => x.ResolvedAt, now));
        await db.Invitations.Where(x => (x.Email == email || x.IssuedByUserId == id) &&
            x.Status == InvitationStatus.Pending && x.CancelledAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.Status, InvitationStatus.Expired)
                .SetProperty(x => x.CancelledAt, now).SetProperty(x => x.CancelledByUserId, id));
        await db.Invitations.Where(x => x.Email == email).ExecuteUpdateAsync(s => s.SetProperty(x => x.Email, Invitation.ErasedRecipient));
        await db.DailyCloseReviewEvents.Where(x => x.ActorUserId == id)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.ActorUserName, Deleted));
        await db.SessionEvents.Where(x => x.ActorUserId == id)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.ActorName, Deleted));
        // The database permits only one-way redaction after the principal has been erased.
        await db.Users.Where(x => x.Id == id && x.Active).ExecuteUpdateAsync(s => s
            .SetProperty(x => x.Active, false).SetProperty(x => x.Name, Deleted)
            .SetProperty(x => x.Email, $"deleted:{id:N}").SetProperty(x => x.Password, string.Empty)
            .SetProperty(x => x.LegacyDeviceOwner, false).SetProperty(x => x.IsPlatformOperator, false).SetProperty(x => x.EmailVerifiedAt, (DateTime?)null)
            .SetProperty(x => x.DeletionReceiptHash, receiptHash));
        await db.SessionCountAttempts.Where(x => x.ConferredByUserId == id && x.ConferredByName != Deleted)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.ConferredByName, Deleted));
    }

    private static readonly (string Id, string Name)[] LoginFields =
    [
        ("openedByUserId", "openedByUserName"), ("recordedByUserId", "recordedByUserName"),
        ("submittedByUserId", "submittedByUserName"), ("approvedByUserId", "approvedByUserName"),
        ("conferredByUserId", "conferredByName"), ("actorUserId", "actorUserName"),
        ("actorUserId", "actorName")
    ];

    private static bool Redact(JsonNode? node, string subject)
    {
        var changed = false;
        if (node is JsonArray array)
        {
            foreach (var child in array) changed |= Redact(child, subject);
        }
        else if (node is JsonObject obj)
        {
            foreach (var (id, name) in LoginFields)
                if (obj[name] is JsonValue && obj[id]?.ToString() == subject)
                {
                    obj[name] = Deleted;
                    changed = true;
                }
            foreach (var child in obj) changed |= Redact(child.Value, subject);
        }
        return changed;
    }
}
