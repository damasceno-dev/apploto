using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace server.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class InvitationCancellation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "CancelledAt",
                table: "Invitations",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "CancelledByUserId",
                table: "Invitations",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_Invitations_CancelledByUserId",
                table: "Invitations",
                column: "CancelledByUserId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Invitations_Cancellation",
                table: "Invitations",
                sql: "(\"CancelledAt\" IS NULL) = (\"CancelledByUserId\" IS NULL) AND (\"CancelledAt\" IS NULL OR \"Status\" = 3)");

            migrationBuilder.AddForeignKey(
                name: "FK_Invitations_Users_CancelledByUserId",
                table: "Invitations",
                column: "CancelledByUserId",
                principalTable: "Users",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Invitations_Users_CancelledByUserId",
                table: "Invitations");

            migrationBuilder.DropIndex(
                name: "IX_Invitations_CancelledByUserId",
                table: "Invitations");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Invitations_Cancellation",
                table: "Invitations");

            migrationBuilder.DropColumn(
                name: "CancelledAt",
                table: "Invitations");

            migrationBuilder.DropColumn(
                name: "CancelledByUserId",
                table: "Invitations");
        }
    }
}
