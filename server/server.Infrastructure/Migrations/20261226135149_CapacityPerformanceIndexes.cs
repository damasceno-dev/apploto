using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace server.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class CapacityPerformanceIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "IX_Transactions_BranchId_AccountId_Date_Fiado",
                table: "Transactions",
                columns: new[] { "BranchId", "AccountId", "Date" },
                filter: "\"Active\" = true AND \"Status\" = 1 AND \"ClientId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_Transactions_BranchId_AccountId_Date_Unsessioned",
                table: "Transactions",
                columns: new[] { "BranchId", "AccountId", "Date" },
                filter: "\"Active\" = true AND \"SessionId\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_Transactions_BranchId_LegacyChequePlan",
                table: "Transactions",
                columns: new[] { "BranchId", "Date" },
                filter: "\"Active\" = true AND \"Status\" = 1 AND \"OriginTransactionId\" IS NOT NULL AND (\"PostedSettlementInstrument\" IS NULL OR \"PostedSettlementInstrument\" = 0)");

            migrationBuilder.CreateIndex(
                name: "IX_DailyCloseItems_DailyCloseId",
                table: "DailyCloseItems",
                column: "DailyCloseId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Transactions_BranchId_AccountId_Date_Fiado",
                table: "Transactions");

            migrationBuilder.DropIndex(
                name: "IX_Transactions_BranchId_AccountId_Date_Unsessioned",
                table: "Transactions");

            migrationBuilder.DropIndex(
                name: "IX_Transactions_BranchId_LegacyChequePlan",
                table: "Transactions");

            migrationBuilder.DropIndex(
                name: "IX_DailyCloseItems_DailyCloseId",
                table: "DailyCloseItems");
        }
    }
}
