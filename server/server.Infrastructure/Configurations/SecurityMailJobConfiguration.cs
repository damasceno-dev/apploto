using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using server.Domain.Entities;

namespace server.Infrastructure.Configurations;

internal sealed class SecurityMailJobConfiguration : IEntityTypeConfiguration<SecurityMailJob>
{
    public void Configure(EntityTypeBuilder<SecurityMailJob> builder)
    {
        builder.ToTable("SecurityMailJobs", table =>
        {
            table.HasCheckConstraint(
                "CK_SecurityMailJobs_Target",
                "(\"Kind\" = 1 AND \"UserId\" IS NOT NULL AND \"InvitationId\" IS NULL AND \"InvitationIssueRevision\" IS NULL) " +
                "OR (\"Kind\" = 2 AND \"InvitationId\" IS NOT NULL AND \"InvitationIssueRevision\" >= 1 AND \"UserId\" IS NULL) " +
                "OR (\"Kind\" = 3 AND \"UserId\" IS NOT NULL AND \"InvitationId\" IS NULL AND \"InvitationIssueRevision\" IS NULL)");
            table.HasCheckConstraint(
                "CK_SecurityMailJobs_RecipientEmailScope",
                "(\"Kind\" = 3 AND \"Status\" IN (1, 2)) OR \"RecipientEmail\" IS NULL");
            table.HasCheckConstraint(
                "CK_SecurityMailJobs_Counts",
                "\"AttemptCount\" >= 0 AND \"MaxAttempts\" >= 1");
        });

        builder.HasKey(x => x.Id);
        builder.Property(x => x.RecipientEmail).HasMaxLength(255);
        builder.Property(x => x.LockedBy).HasMaxLength(64);
        builder.Property(x => x.LastErrorCode).HasMaxLength(64);

        builder.HasOne(x => x.User).WithMany().HasForeignKey(x => x.UserId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne(x => x.Invitation).WithMany().HasForeignKey(x => x.InvitationId).OnDelete(DeleteBehavior.Restrict);

        builder.HasIndex(x => new { x.NextAttemptAt, x.Id })
            .HasDatabaseName("IX_SecurityMailJobs_Due")
            .HasFilter("\"Status\" = 1");

        builder.HasIndex(x => new { x.LockedUntil, x.Id })
            .HasDatabaseName("IX_SecurityMailJobs_Lease")
            .HasFilter("\"Status\" = 2");

        builder.HasIndex(x => x.UserId)
            .HasDatabaseName("IX_SecurityMailJobs_UserId_Pending")
            .HasFilter("\"UserId\" IS NOT NULL AND \"Status\" IN (1, 2)");

        builder.HasIndex(x => x.InvitationId)
            .HasDatabaseName("IX_SecurityMailJobs_InvitationId_Pending")
            .HasFilter("\"InvitationId\" IS NOT NULL AND \"Status\" IN (1, 2)");

        builder.HasIndex(x => new { x.PurgeAt, x.Id })
            .HasDatabaseName("IX_SecurityMailJobs_PurgeAt")
            .HasFilter("\"Status\" IN (3, 4, 5)");

        builder.HasIndex(x => x.CompletedAt)
            .HasDatabaseName("IX_SecurityMailJobs_Failed")
            .HasFilter("\"Status\" = 4");
    }
}
