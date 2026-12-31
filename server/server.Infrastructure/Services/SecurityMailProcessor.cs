using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Interfaces;
using server.Domain.Models;

namespace server.Infrastructure.Services;

/// <summary>
/// Claims and processes durable <see cref="SecurityMailJob"/> rows safely across overlapping
/// API instances using PostgreSQL <c>FOR UPDATE SKIP LOCKED</c> leases. Capabilities are minted
/// in memory at send time and stored only as SHA-256 hashes before SMTP submission.
/// </summary>
internal sealed class SecurityMailProcessor(
    ServerDbContext db,
    ISecurityCoordination coordination,
    ISecurityMailSender sender,
    ISecurityMailLinkBuilder links,
    SecurityMailDeliveryOptions options,
    TimeProvider time,
    ILogger<SecurityMailProcessor> logger)
{
    private static readonly EventId RetryScheduledEvent = new(7801, "SecurityMailRetryScheduled");
    private static readonly EventId DeliveryStoppedEvent = new(7802, "SecurityMailDeliveryStopped");
    private static readonly EventId OutcomeUnknownEvent = new(7803, "SecurityMailOutcomeUnknown");
    private static readonly EventId LeaseExpiredEvent = new(7804, "SecurityMailLeaseExpired");
    private static readonly EventId PurgeCompletedEvent = new(7805, "SecurityMailPurgeCompleted");

    public async Task<Guid?> ClaimNextDueJobAsync(string workerId, CancellationToken ct)
    {
        var now = time.GetUtcNow().UtcDateTime;
        var lockedUntil = now.Add(options.LeaseDuration);
        var ids = await db.Database.SqlQuery<Guid>($"""
            UPDATE "SecurityMailJobs"
            SET "Status" = {(int)SecurityMailJobStatus.Sending},
                "LockedBy" = {workerId},
                "LockedUntil" = {lockedUntil},
                "DispatchStartedAt" = NULL
            WHERE "Id" = (
                SELECT "Id"
                FROM "SecurityMailJobs"
                WHERE "Status" = {(int)SecurityMailJobStatus.Pending}
                  AND "NextAttemptAt" <= {now}
                ORDER BY "NextAttemptAt", "Id"
                LIMIT 1
                FOR UPDATE SKIP LOCKED
            )
            RETURNING "Id" AS "Value"
            """).ToListAsync(ct);
        return ids.Count == 1 ? ids[0] : null;
    }

    public async Task<bool> TryClaimSpecificJobAsync(Guid jobId, string workerId, CancellationToken ct)
    {
        var now = time.GetUtcNow().UtcDateTime;
        var lockedUntil = now.Add(options.LeaseDuration);
        var updated = await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE "SecurityMailJobs"
            SET "Status" = {(int)SecurityMailJobStatus.Sending},
                "LockedBy" = {workerId},
                "LockedUntil" = {lockedUntil},
                "DispatchStartedAt" = NULL
            WHERE "Id" = {jobId}
              AND "Status" = {(int)SecurityMailJobStatus.Pending}
              AND "NextAttemptAt" <= {now}
            """, ct);
        return updated == 1;
    }

    public async Task ProcessClaimedJobAsync(Guid jobId, string workerId, CancellationToken ct)
    {
        PreparedMail? prepared;
        try
        {
            prepared = await PrepareAsync(jobId, workerId, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Host is shutting down before SMTP started; release claim cleanly so another instance can pick it up.
            await ReleaseUnstartedClaimAsync(jobId, workerId, time.GetUtcNow().UtcDateTime);
            return;
        }

        if (prepared is null) return;

        // Do not pass host shutdown cancellation into the SMTP submission (which already has a 10 s
        // internal timeout) so a normal deploy stop finishes an in-flight send cleanly instead of
        // turning it into an artificial OutcomeUnknown. Mark DispatchStartedAt only after connect,
        // TLS and auth succeed and right before SMTP submission begins.
        var result = await sender.Send(
            prepared.Recipient,
            prepared.Subject,
            prepared.Body,
            onBeforeSubmit: () => MarkDispatchStartedAsync(prepared.JobId, workerId),
            ct: CancellationToken.None);

        // Always record the SMTP outcome even if shutdown was requested during SendAsync.
        await FinalizeAsync(prepared, workerId, result);
    }

    private async Task<bool> MarkDispatchStartedAsync(Guid jobId, string workerId)
    {
        var now = time.GetUtcNow().UtcDateTime;
        var updated = await db.SecurityMailJobs
            .Where(x => x.Id == jobId && x.Status == SecurityMailJobStatus.Sending && x.LockedBy == workerId)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.DispatchStartedAt, now));
        return updated == 1;
    }

    private async Task<PreparedMail?> PrepareAsync(Guid jobId, string workerId, CancellationToken ct)
    {
        var jobSnapshot = await db.SecurityMailJobs.AsNoTracking()
            .SingleOrDefaultAsync(x => x.Id == jobId, ct);
        if (jobSnapshot is null || jobSnapshot.Status != SecurityMailJobStatus.Sending || jobSnapshot.LockedBy != workerId)
            return null;

        var now = time.GetUtcNow().UtcDateTime;
        if (!sender.IsEnabled)
        {
            await MarkTerminalAsync(jobSnapshot, workerId, SecurityMailJobStatus.Failed, "MAIL_DISABLED", now);
            return null;
        }

        return jobSnapshot.Kind switch
        {
            SecurityMailKind.PasswordReset => await PreparePasswordResetAsync(jobSnapshot, workerId, ct),
            SecurityMailKind.Invitation => await PrepareInvitationAsync(jobSnapshot, workerId, ct),
            SecurityMailKind.AccountDeletion => await PrepareAccountDeletionAsync(jobSnapshot, workerId, ct),
            _ => null
        };
    }

    private async Task<PreparedMail?> PreparePasswordResetAsync(SecurityMailJob snapshot, string workerId, CancellationToken ct)
    {
        var userPreview = await db.Users.AsNoTracking()
            .SingleOrDefaultAsync(u => u.Id == snapshot.UserId, ct);
        var now = time.GetUtcNow().UtcDateTime;
        if (userPreview is null || !userPreview.Active)
        {
            await MarkTerminalAsync(snapshot, workerId, SecurityMailJobStatus.Cancelled, "RECIPIENT_ERASED", now);
            return null;
        }

        await using var scope = await coordination.TryAcquire("email:" + userPreview.Email);
        if (scope is null)
        {
            await DeferClaimAsync(snapshot.Id, workerId, now.AddSeconds(2));
            return null;
        }

        now = time.GetUtcNow().UtcDateTime;
        var job = await db.SecurityMailJobs.SingleOrDefaultAsync(x => x.Id == snapshot.Id, ct);
        if (job is null || job.Status != SecurityMailJobStatus.Sending || job.LockedBy != workerId)
        {
            await scope.Complete();
            return null;
        }

        var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == job.UserId, ct);
        if (user is null || !user.Active)
        {
            ApplyTerminal(job, SecurityMailJobStatus.Cancelled, "RECIPIENT_ERASED", now);
            await db.SaveChangesAsync(ct);
            await scope.Complete();
            return null;
        }

        if (now >= job.ExpiresAt)
        {
            ApplyTerminal(job, SecurityMailJobStatus.Failed, "EXPIRED", now);
            await db.SaveChangesAsync(ct);
            await scope.Complete();
            logger.LogError(DeliveryStoppedEvent,
                "Security mail delivery expired before sending. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts} ErrorCode={ErrorCode}",
                job.Id, job.Kind, job.AttemptCount, job.MaxAttempts, "EXPIRED");
            return null;
        }

        var token = NewToken();
        var hash = Hash(token);
        await db.PasswordResetTokens
            .Where(t => t.UserId == user.Id && t.Active)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.Active, false), ct);
        await db.PasswordResetTokens.AddAsync(new PasswordResetToken
        {
            UserId = user.Id,
            TokenHash = hash,
            CreatedAt = job.CreatedAt,
            ExpiresAt = job.ExpiresAt
        }, ct);

        job.AttemptCount++;
        job.LastAttemptAt = now;
        await db.SaveChangesAsync(ct);
        await scope.Complete();

        return new PreparedMail(
            JobId: job.Id,
            Kind: job.Kind,
            AttemptCount: job.AttemptCount,
            MaxAttempts: job.MaxAttempts,
            ExpiresAt: job.ExpiresAt,
            Recipient: user.Email,
            Subject: "Redefinir senha",
            Body: "Para redefinir sua senha, abra: " + links.Link("reset-password", token),
            MintedResetTokenHash: hash,
            InvitationId: null,
            InvitationIssueRevision: null);
    }

    private async Task<PreparedMail?> PrepareInvitationAsync(SecurityMailJob snapshot, string workerId, CancellationToken ct)
    {
        var invPreview = await db.Invitations.AsNoTracking()
            .SingleOrDefaultAsync(i => i.Id == snapshot.InvitationId, ct);
        var now = time.GetUtcNow().UtcDateTime;
        if (invPreview is null || invPreview.Status != InvitationStatus.Pending ||
            invPreview.CancelledAt is not null || invPreview.Email == Invitation.ErasedRecipient ||
            invPreview.IssueRevision != snapshot.InvitationIssueRevision)
        {
            var reason = invPreview?.Email == Invitation.ErasedRecipient ? "RECIPIENT_ERASED"
                : invPreview?.IssueRevision != snapshot.InvitationIssueRevision ? "SUPERSEDED"
                : "CANCELLED";
            await MarkTerminalAsync(snapshot, workerId, SecurityMailJobStatus.Cancelled, reason, now);
            return null;
        }

        await using var scope = await coordination.TryAcquire(
            ISecurityCoordination.BranchKey(invPreview.BranchId),
            "email:" + invPreview.Email);
        if (scope is null)
        {
            await DeferClaimAsync(snapshot.Id, workerId, now.AddSeconds(2));
            return null;
        }

        now = time.GetUtcNow().UtcDateTime;
        var job = await db.SecurityMailJobs.SingleOrDefaultAsync(x => x.Id == snapshot.Id, ct);
        if (job is null || job.Status != SecurityMailJobStatus.Sending || job.LockedBy != workerId)
        {
            await scope.Complete();
            return null;
        }

        var invitation = await db.Invitations.SingleOrDefaultAsync(i => i.Id == job.InvitationId, ct);
        if (invitation is null || invitation.Status != InvitationStatus.Pending ||
            invitation.CancelledAt is not null || invitation.Email == Invitation.ErasedRecipient ||
            invitation.IssueRevision != job.InvitationIssueRevision)
        {
            var reason = invitation?.Email == Invitation.ErasedRecipient ? "RECIPIENT_ERASED"
                : invitation?.IssueRevision != job.InvitationIssueRevision ? "SUPERSEDED"
                : "CANCELLED";
            ApplyTerminal(job, SecurityMailJobStatus.Cancelled, reason, now);
            await db.SaveChangesAsync(ct);
            await scope.Complete();
            return null;
        }

        if (now >= invitation.ExpiresAt || now >= job.ExpiresAt)
        {
            ApplyTerminal(job, SecurityMailJobStatus.Failed, "EXPIRED", now);
            invitation.DeliveryStatus = MailDeliveryStatus.Failed;
            await db.SaveChangesAsync(ct);
            await scope.Complete();
            logger.LogError(DeliveryStoppedEvent,
                "Security mail delivery expired before sending. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts} ErrorCode={ErrorCode}",
                job.Id, job.Kind, job.AttemptCount, job.MaxAttempts, "EXPIRED");
            return null;
        }

        var existingUser = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Email == invitation.Email, ct);
        if (existingUser is { Active: false } ||
            (existingUser is not null && await db.BranchUsers.AsNoTracking()
                .AnyAsync(m => m.UserId == existingUser.Id && m.BranchId == invitation.BranchId && m.Active, ct)))
        {
            ApplyTerminal(job, SecurityMailJobStatus.Cancelled, "CANCELLED", now);
            await db.SaveChangesAsync(ct);
            await scope.Complete();
            return null;
        }

        var token = NewToken();
        invitation.TokenHash = Hash(token);
        job.AttemptCount++;
        job.LastAttemptAt = now;
        await db.SaveChangesAsync(ct);
        await scope.Complete();

        return new PreparedMail(
            JobId: job.Id,
            Kind: job.Kind,
            AttemptCount: job.AttemptCount,
            MaxAttempts: job.MaxAttempts,
            ExpiresAt: invitation.ExpiresAt,
            Recipient: invitation.Email,
            Subject: "Convite para a lotérica",
            Body: "Para responder ao convite, abra: " + links.Link("invitation", token),
            MintedResetTokenHash: null,
            InvitationId: invitation.Id,
            InvitationIssueRevision: invitation.IssueRevision);
    }

    private async Task<PreparedMail?> PrepareAccountDeletionAsync(SecurityMailJob snapshot, string workerId, CancellationToken ct)
    {
        var now = time.GetUtcNow().UtcDateTime;
        var job = await db.SecurityMailJobs.SingleOrDefaultAsync(x => x.Id == snapshot.Id, ct);
        if (job is null || job.Status != SecurityMailJobStatus.Sending || job.LockedBy != workerId)
            return null;

        if (string.IsNullOrWhiteSpace(job.RecipientEmail))
        {
            ApplyTerminal(job, SecurityMailJobStatus.Cancelled, "RECIPIENT_ERASED", now);
            await db.SaveChangesAsync(ct);
            return null;
        }

        if (now >= job.ExpiresAt)
        {
            ApplyTerminal(job, SecurityMailJobStatus.Failed, "EXPIRED", now);
            await db.SaveChangesAsync(ct);
            logger.LogError(DeliveryStoppedEvent,
                "Security mail delivery expired before sending; temporary recipient erased. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts} ErrorCode={ErrorCode}",
                job.Id, job.Kind, job.AttemptCount, job.MaxAttempts, "EXPIRED");
            return null;
        }

        var recipient = job.RecipientEmail;
        job.AttemptCount++;
        job.LastAttemptAt = now;
        await db.SaveChangesAsync(ct);

        return new PreparedMail(
            JobId: job.Id,
            Kind: job.Kind,
            AttemptCount: job.AttemptCount,
            MaxAttempts: job.MaxAttempts,
            ExpiresAt: job.ExpiresAt,
            Recipient: recipient,
            Subject: "Conta excluída no Lotero",
            Body: "Sua conta foi excluída e todos os acessos foram encerrados. A lotérica mantém seus registros de trabalho e financeiros.",
            MintedResetTokenHash: null,
            InvitationId: null,
            InvitationIssueRevision: null);
    }

    private async Task FinalizeAsync(PreparedMail prepared, string workerId, SecurityMailSendResult result)
    {
        var now = time.GetUtcNow().UtcDateTime;

        if (result.Outcome == SecurityMailSendOutcome.Aborted)
        {
            // Job was cancelled or its lease changed while connecting; SMTP submission was skipped.
            // Ensure any freshly minted unused reset token is deactivated and leave the job row intact.
            if (prepared.MintedResetTokenHash is { } hash)
            {
                await db.PasswordResetTokens
                    .Where(t => t.TokenHash == hash && t.Active && t.ConsumedAt == null)
                    .ExecuteUpdateAsync(s => s.SetProperty(t => t.Active, false));
            }
            return;
        }

        if (result.Outcome == SecurityMailSendOutcome.Sent)
        {
            var purgeAt = now.Add(options.CompletedRetention);
            await db.SecurityMailJobs
                .Where(x => x.Id == prepared.JobId && x.Status == SecurityMailJobStatus.Sending && x.LockedBy == workerId)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(x => x.Status, SecurityMailJobStatus.Sent)
                    .SetProperty(x => x.RecipientEmail, (string?)null)
                    .SetProperty(x => x.LockedBy, (string?)null)
                    .SetProperty(x => x.LockedUntil, (DateTime?)null)
                    .SetProperty(x => x.CompletedAt, now)
                    .SetProperty(x => x.PurgeAt, purgeAt)
                    .SetProperty(x => x.LastErrorCode, (string?)null));

            if (prepared.InvitationId is { } invId && prepared.InvitationIssueRevision is { } rev)
            {
                await db.Invitations
                    .Where(i => i.Id == invId && i.IssueRevision == rev &&
                                i.Status == InvitationStatus.Pending && i.CancelledAt == null)
                    .ExecuteUpdateAsync(s => s.SetProperty(i => i.DeliveryStatus, MailDeliveryStatus.Sent));
            }
            return;
        }

        if (result.Outcome == SecurityMailSendOutcome.TransientFailure)
        {
            // SMTP rejected/failed strictly before accepting DATA: invalidate the unused reset token.
            if (prepared.MintedResetTokenHash is { } hash)
            {
                await db.PasswordResetTokens
                    .Where(t => t.TokenHash == hash && t.Active && t.ConsumedAt == null)
                    .ExecuteUpdateAsync(s => s.SetProperty(t => t.Active, false));
            }

            var delay = options.ComputeNextRetryDelay(prepared.AttemptCount);
            var nextAttempt = now.Add(delay);
            var errorCode = result.ErrorCode ?? "SMTP_TEMPORARY_ERROR";

            if (prepared.AttemptCount < prepared.MaxAttempts && nextAttempt < prepared.ExpiresAt)
            {
                var updated = await db.SecurityMailJobs
                    .Where(x => x.Id == prepared.JobId && x.Status == SecurityMailJobStatus.Sending && x.LockedBy == workerId)
                    .ExecuteUpdateAsync(s => s
                        .SetProperty(x => x.Status, SecurityMailJobStatus.Pending)
                        .SetProperty(x => x.NextAttemptAt, nextAttempt)
                        .SetProperty(x => x.LockedBy, (string?)null)
                        .SetProperty(x => x.LockedUntil, (DateTime?)null)
                        .SetProperty(x => x.DispatchStartedAt, (DateTime?)null)
                        .SetProperty(x => x.LastErrorCode, errorCode));

                if (updated == 1)
                {
                    logger.LogWarning(RetryScheduledEvent,
                        "Security mail attempt failed before acceptance; retry scheduled. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts} ErrorCode={ErrorCode} NextAttemptAt={NextAttemptAt:O}",
                        prepared.JobId, prepared.Kind, prepared.AttemptCount, prepared.MaxAttempts, errorCode, nextAttempt);
                }
                return;
            }

            var finalError = nextAttempt >= prepared.ExpiresAt ? "EXPIRED" : errorCode;
            await RecordFinalFailureAsync(prepared, workerId, finalError, now, isUnknownOutcome: false);
            return;
        }

        if (result.Outcome is SecurityMailSendOutcome.PermanentFailure or SecurityMailSendOutcome.Disabled)
        {
            if (prepared.MintedResetTokenHash is { } hash)
            {
                await db.PasswordResetTokens
                    .Where(t => t.TokenHash == hash && t.Active && t.ConsumedAt == null)
                    .ExecuteUpdateAsync(s => s.SetProperty(t => t.Active, false));
            }
            var errorCode = result.ErrorCode ?? (result.Outcome == SecurityMailSendOutcome.Disabled ? "MAIL_DISABLED" : "SMTP_PERMANENT_ERROR");
            await RecordFinalFailureAsync(prepared, workerId, errorCode, now, isUnknownOutcome: false);
            return;
        }

        // OutcomeUnknown: server may have accepted DATA before the reply was lost.
        // Err on the side of NOT sending twice and keep the committed capability hash intact.
        await RecordFinalFailureAsync(prepared, workerId, result.ErrorCode ?? "SMTP_OUTCOME_UNKNOWN", now, isUnknownOutcome: true);
    }

    private async Task RecordFinalFailureAsync(PreparedMail prepared, string workerId, string errorCode, DateTime now, bool isUnknownOutcome)
    {
        var purgeAt = now.Add(options.FailedRetention);
        var updated = await db.SecurityMailJobs
            .Where(x => x.Id == prepared.JobId && x.Status == SecurityMailJobStatus.Sending && x.LockedBy == workerId)
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, SecurityMailJobStatus.Failed)
                .SetProperty(x => x.RecipientEmail, (string?)null)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null)
                .SetProperty(x => x.CompletedAt, now)
                .SetProperty(x => x.PurgeAt, purgeAt)
                .SetProperty(x => x.LastErrorCode, errorCode));

        if (prepared.InvitationId is { } invId && prepared.InvitationIssueRevision is { } rev)
        {
            await db.Invitations
                .Where(i => i.Id == invId && i.IssueRevision == rev &&
                            i.Status == InvitationStatus.Pending && i.CancelledAt == null)
                .ExecuteUpdateAsync(s => s.SetProperty(i => i.DeliveryStatus, MailDeliveryStatus.Failed));
        }

        if (updated == 1)
        {
            if (isUnknownOutcome)
            {
                logger.LogError(OutcomeUnknownEvent,
                    "Security mail outcome unknown after SMTP submission; stopped without retry to prevent duplicate send. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts} ErrorCode={ErrorCode}",
                    prepared.JobId, prepared.Kind, prepared.AttemptCount, prepared.MaxAttempts, errorCode);
            }
            else
            {
                logger.LogError(DeliveryStoppedEvent,
                    "Security mail delivery stopped after final attempt. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts} ErrorCode={ErrorCode}",
                    prepared.JobId, prepared.Kind, prepared.AttemptCount, prepared.MaxAttempts, errorCode);
            }
        }
    }

    public async Task RecoverExpiredLeasesAndExpirationsAsync(CancellationToken ct)
    {
        var now = time.GetUtcNow().UtcDateTime;
        var failedPurgeAt = now.Add(options.FailedRetention);

        // 1. Worker crashed BEFORE starting SMTP dispatch: safe to release back to Pending.
        await db.SecurityMailJobs
            .Where(x => x.Status == SecurityMailJobStatus.Sending &&
                        x.LockedUntil != null && x.LockedUntil <= now &&
                        x.DispatchStartedAt == null)
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, SecurityMailJobStatus.Pending)
                .SetProperty(x => x.NextAttemptAt, now)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null), ct);

        // 2. Worker crashed AFTER starting SMTP dispatch: outcome is unknown -> err on the side of not sending twice.
        var expiredDispatched = await db.SecurityMailJobs.AsNoTracking()
            .Where(x => x.Status == SecurityMailJobStatus.Sending &&
                        x.LockedUntil != null && x.LockedUntil <= now &&
                        x.DispatchStartedAt != null)
            .Select(x => new { x.Id, x.Kind, x.AttemptCount, x.MaxAttempts, x.InvitationId, x.InvitationIssueRevision })
            .ToListAsync(ct);

        foreach (var stale in expiredDispatched)
        {
            var updated = await db.SecurityMailJobs
                .Where(x => x.Id == stale.Id && x.Status == SecurityMailJobStatus.Sending &&
                            x.LockedUntil != null && x.LockedUntil <= now)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(x => x.Status, SecurityMailJobStatus.Failed)
                    .SetProperty(x => x.RecipientEmail, (string?)null)
                    .SetProperty(x => x.LockedBy, (string?)null)
                    .SetProperty(x => x.LockedUntil, (DateTime?)null)
                    .SetProperty(x => x.CompletedAt, now)
                    .SetProperty(x => x.PurgeAt, failedPurgeAt)
                    .SetProperty(x => x.LastErrorCode, "WORKER_LEASE_EXPIRED"), ct);
            if (updated == 1)
            {
                if (stale.InvitationId is { } invId && stale.InvitationIssueRevision is { } rev)
                {
                    await db.Invitations
                        .Where(i => i.Id == invId && i.IssueRevision == rev &&
                                    i.Status == InvitationStatus.Pending && i.CancelledAt == null)
                        .ExecuteUpdateAsync(s => s.SetProperty(i => i.DeliveryStatus, MailDeliveryStatus.Failed), ct);
                }
                logger.LogError(LeaseExpiredEvent,
                    "Security mail worker lease expired after SMTP dispatch started; stopped without retry. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts}",
                    stale.Id, stale.Kind, stale.AttemptCount, stale.MaxAttempts);
            }
        }

        // 3. Pending jobs whose expiry (or temporary deletion-address retention limit) passed: stop & erase recipient.
        var expiredPending = await db.SecurityMailJobs.AsNoTracking()
            .Where(x => x.Status == SecurityMailJobStatus.Pending && x.ExpiresAt <= now)
            .Select(x => new { x.Id, x.Kind, x.AttemptCount, x.MaxAttempts, x.InvitationId, x.InvitationIssueRevision })
            .Take(options.CleanupBatchSize)
            .ToListAsync(ct);

        foreach (var exp in expiredPending)
        {
            var updated = await db.SecurityMailJobs
                .Where(x => x.Id == exp.Id && x.Status == SecurityMailJobStatus.Pending && x.ExpiresAt <= now)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(x => x.Status, SecurityMailJobStatus.Failed)
                    .SetProperty(x => x.RecipientEmail, (string?)null)
                    .SetProperty(x => x.LockedBy, (string?)null)
                    .SetProperty(x => x.LockedUntil, (DateTime?)null)
                    .SetProperty(x => x.CompletedAt, now)
                    .SetProperty(x => x.PurgeAt, failedPurgeAt)
                    .SetProperty(x => x.LastErrorCode, "EXPIRED"), ct);
            if (updated == 1)
            {
                if (exp.InvitationId is { } invId && exp.InvitationIssueRevision is { } rev)
                {
                    await db.Invitations
                        .Where(i => i.Id == invId && i.IssueRevision == rev &&
                                    i.Status == InvitationStatus.Pending && i.CancelledAt == null)
                        .ExecuteUpdateAsync(s => s.SetProperty(i => i.DeliveryStatus, MailDeliveryStatus.Failed), ct);
                }
                logger.LogError(DeliveryStoppedEvent,
                    "Security mail job expired before delivery; stopped and erased any temporary address. JobId={JobId} Kind={Kind} Attempt={Attempt}/{MaxAttempts}",
                    exp.Id, exp.Kind, exp.AttemptCount, exp.MaxAttempts);
            }
        }
    }

    public async Task<int> PurgeExpiredJobsBatchAsync(CancellationToken ct)
    {
        var now = time.GetUtcNow().UtcDateTime;
        var deleted = await db.Database.ExecuteSqlInterpolatedAsync($"""
            DELETE FROM "SecurityMailJobs"
            WHERE "Id" IN (
                SELECT "Id"
                FROM "SecurityMailJobs"
                WHERE "Status" IN ({(int)SecurityMailJobStatus.Sent}, {(int)SecurityMailJobStatus.Failed}, {(int)SecurityMailJobStatus.Cancelled})
                  AND "PurgeAt" <= {now}
                ORDER BY "PurgeAt", "Id"
                LIMIT {options.CleanupBatchSize}
                FOR UPDATE SKIP LOCKED
            )
            """, ct);
        if (deleted > 0)
            logger.LogInformation(PurgeCompletedEvent, "Purged {DeletedCount} expired security mail job records.", deleted);
        return deleted;
    }

    private async Task MarkTerminalAsync(SecurityMailJob snapshot, string workerId, SecurityMailJobStatus status, string errorCode, DateTime now)
    {
        var purgeAt = now.Add(status == SecurityMailJobStatus.Failed ? options.FailedRetention : options.CompletedRetention);
        await db.SecurityMailJobs
            .Where(x => x.Id == snapshot.Id && x.Status == SecurityMailJobStatus.Sending && x.LockedBy == workerId)
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, status)
                .SetProperty(x => x.RecipientEmail, (string?)null)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null)
                .SetProperty(x => x.CompletedAt, now)
                .SetProperty(x => x.PurgeAt, purgeAt)
                .SetProperty(x => x.LastErrorCode, errorCode));

        if (status == SecurityMailJobStatus.Failed && snapshot.InvitationId is { } invId && snapshot.InvitationIssueRevision is { } rev)
        {
            await db.Invitations
                .Where(i => i.Id == invId && i.IssueRevision == rev &&
                            i.Status == InvitationStatus.Pending && i.CancelledAt == null)
                .ExecuteUpdateAsync(s => s.SetProperty(i => i.DeliveryStatus, MailDeliveryStatus.Failed));
        }
    }

    private void ApplyTerminal(SecurityMailJob job, SecurityMailJobStatus status, string errorCode, DateTime now)
    {
        job.Status = status;
        job.RecipientEmail = null;
        job.LockedBy = null;
        job.LockedUntil = null;
        job.CompletedAt = now;
        job.PurgeAt = now.Add(status == SecurityMailJobStatus.Failed ? options.FailedRetention : options.CompletedRetention);
        job.LastErrorCode = errorCode;
    }

    private Task DeferClaimAsync(Guid jobId, string workerId, DateTime nextAttemptAt) =>
        db.SecurityMailJobs
            .Where(x => x.Id == jobId && x.Status == SecurityMailJobStatus.Sending && x.LockedBy == workerId)
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, SecurityMailJobStatus.Pending)
                .SetProperty(x => x.NextAttemptAt, nextAttemptAt)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null)
                .SetProperty(x => x.DispatchStartedAt, (DateTime?)null));

    private Task ReleaseUnstartedClaimAsync(Guid jobId, string workerId, DateTime now) =>
        db.SecurityMailJobs
            .Where(x => x.Id == jobId && x.Status == SecurityMailJobStatus.Sending &&
                        x.LockedBy == workerId && x.DispatchStartedAt == null)
            .ExecuteUpdateAsync(s => s
                .SetProperty(x => x.Status, SecurityMailJobStatus.Pending)
                .SetProperty(x => x.NextAttemptAt, now)
                .SetProperty(x => x.LockedBy, (string?)null)
                .SetProperty(x => x.LockedUntil, (DateTime?)null));

    private static string Hash(string value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    private static string NewToken() =>
        Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private sealed record PreparedMail(
        Guid JobId,
        SecurityMailKind Kind,
        int AttemptCount,
        int MaxAttempts,
        DateTime ExpiresAt,
        string Recipient,
        string Subject,
        string Body,
        string? MintedResetTokenHash,
        Guid? InvitationId,
        int? InvitationIssueRevision);
}
