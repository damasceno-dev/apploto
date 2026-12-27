using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace server.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class LegacyDeviceOwner : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "LegacyDeviceOwner",
                table: "Users",
                type: "boolean",
                nullable: false,
                defaultValue: false);
            // Only principals present before deletion shipped can own an email-only partition.
            migrationBuilder.Sql("""UPDATE "Users" SET "LegacyDeviceOwner" = true WHERE "Active" AND "DeletionReceiptHash" IS NULL""");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "LegacyDeviceOwner",
                table: "Users");
        }
    }
}
