using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace server.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class DurableSecurityMailDelivery : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "SecurityMailJobs",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Kind = table.Column<int>(type: "integer", nullable: false),
                    Status = table.Column<int>(type: "integer", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: true),
                    InvitationId = table.Column<Guid>(type: "uuid", nullable: true),
                    InvitationIssueRevision = table.Column<int>(type: "integer", nullable: true),
                    RecipientEmail = table.Column<string>(type: "character varying(255)", maxLength: 255, nullable: true),
                    ExpiresAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    AttemptCount = table.Column<int>(type: "integer", nullable: false),
                    MaxAttempts = table.Column<int>(type: "integer", nullable: false),
                    NextAttemptAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    LockedUntil = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LockedBy = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    DispatchStartedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LastAttemptAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    CompletedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    PurgeAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    LastErrorCode = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    Active = table.Column<bool>(type: "boolean", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_SecurityMailJobs", x => x.Id);
                    table.CheckConstraint("CK_SecurityMailJobs_Counts", "\"AttemptCount\" >= 0 AND \"MaxAttempts\" >= 1");
                    table.CheckConstraint("CK_SecurityMailJobs_RecipientEmailScope", "(\"Kind\" = 3 AND \"Status\" IN (1, 2)) OR \"RecipientEmail\" IS NULL");
                    table.CheckConstraint("CK_SecurityMailJobs_Target", "(\"Kind\" = 1 AND \"UserId\" IS NOT NULL AND \"InvitationId\" IS NULL AND \"InvitationIssueRevision\" IS NULL) OR (\"Kind\" = 2 AND \"InvitationId\" IS NOT NULL AND \"InvitationIssueRevision\" >= 1 AND \"UserId\" IS NULL) OR (\"Kind\" = 3 AND \"UserId\" IS NOT NULL AND \"InvitationId\" IS NULL AND \"InvitationIssueRevision\" IS NULL)");
                    table.ForeignKey(
                        name: "FK_SecurityMailJobs_Invitations_InvitationId",
                        column: x => x.InvitationId,
                        principalTable: "Invitations",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_SecurityMailJobs_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_SecurityMailJobs_Due",
                table: "SecurityMailJobs",
                columns: new[] { "NextAttemptAt", "Id" },
                filter: "\"Status\" = 1");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityMailJobs_Failed",
                table: "SecurityMailJobs",
                column: "CompletedAt",
                filter: "\"Status\" = 4");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityMailJobs_InvitationId_Pending",
                table: "SecurityMailJobs",
                column: "InvitationId",
                filter: "\"InvitationId\" IS NOT NULL AND \"Status\" IN (1, 2)");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityMailJobs_Lease",
                table: "SecurityMailJobs",
                columns: new[] { "LockedUntil", "Id" },
                filter: "\"Status\" = 2");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityMailJobs_PurgeAt",
                table: "SecurityMailJobs",
                columns: new[] { "PurgeAt", "Id" },
                filter: "\"Status\" IN (3, 4, 5)");

            migrationBuilder.CreateIndex(
                name: "IX_SecurityMailJobs_UserId_Pending",
                table: "SecurityMailJobs",
                column: "UserId",
                filter: "\"UserId\" IS NOT NULL AND \"Status\" IN (1, 2)");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "SecurityMailJobs");
        }
    }
}
