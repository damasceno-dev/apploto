using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace server.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class InvitationIssueRevision : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "IssueRevision",
                table: "Invitations",
                type: "integer",
                nullable: false,
                // Every existing invitation is on its first issuance as far as the revision is concerned.
                defaultValue: 1);

            migrationBuilder.AddCheckConstraint(
                name: "CK_Invitations_IssueRevision",
                table: "Invitations",
                sql: "\"IssueRevision\" >= 1");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_Invitations_IssueRevision",
                table: "Invitations");

            migrationBuilder.DropColumn(
                name: "IssueRevision",
                table: "Invitations");
        }
    }
}
