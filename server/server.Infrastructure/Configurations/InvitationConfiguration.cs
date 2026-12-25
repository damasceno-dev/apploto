using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using server.Domain.Entities;

namespace server.Infrastructure.Configurations;

internal sealed class InvitationConfiguration : IEntityTypeConfiguration<Invitation>
{
    public void Configure(EntityTypeBuilder<Invitation> b)
    {
        b.ToTable("Invitations");
        b.HasKey(x => x.Id);
        b.Property(x => x.Email).HasMaxLength(255);
        b.Property(x => x.TokenHash).HasMaxLength(64);
        b.HasIndex(x => x.TokenHash).IsUnique();
        b.HasIndex(x => new { x.BranchId, x.Email }).IsUnique().HasFilter("\"Active\" = TRUE AND \"Status\" = 0");
        b.HasOne(x => x.Branch).WithMany().HasForeignKey(x => x.BranchId).OnDelete(DeleteBehavior.Restrict);
        b.HasOne(x => x.Operator).WithMany().HasForeignKey(x => x.OperatorId).OnDelete(DeleteBehavior.Restrict);
        b.HasOne<User>().WithMany().HasForeignKey(x => x.IssuedByUserId).OnDelete(DeleteBehavior.Restrict);
        b.HasOne<User>().WithMany().HasForeignKey(x => x.AcceptedByUserId).OnDelete(DeleteBehavior.Restrict);
        b.HasOne<User>().WithMany().HasForeignKey(x => x.CancelledByUserId).OnDelete(DeleteBehavior.Restrict);
        // A cancellation names who and when together, and leaves the invitation Expired (unusable).
        b.ToTable(t => t.HasCheckConstraint("CK_Invitations_Cancellation",
            "(\"CancelledAt\" IS NULL) = (\"CancelledByUserId\" IS NULL) AND (\"CancelledAt\" IS NULL OR \"Status\" = 3)"));
        b.ToTable(t => t.HasCheckConstraint("CK_Invitations_IssueRevision", "\"IssueRevision\" >= 1"));
    }
}
