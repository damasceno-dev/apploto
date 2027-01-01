using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace server.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AccountDeletionCapacityIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid[]>(
                name: "ReferencedUserIds",
                table: "IdempotencyRequests",
                type: "uuid[]",
                nullable: false,
                defaultValueSql: "'{}'::uuid[]");

            // Backfill referenced actor/custodian user ids for existing envelopes of arbitrary size
            // (including multi-megabyte GoLive import responses) before building the GIN array index.
            migrationBuilder.Sql("""
                UPDATE "IdempotencyRequests" AS r
                SET "ReferencedUserIds" = COALESCE((
                    SELECT ARRAY(
                        SELECT DISTINCT m[1]::uuid
                        FROM regexp_matches(
                            r."ResponseEnvelope",
                            '"(?:openedByUserId|recordedByUserId|submittedByUserId|approvedByUserId|conferredByUserId|actorUserId)"\s*:\s*"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"',
                            'g'
                        ) AS m
                        ORDER BY 1
                    )
                ), '{}'::uuid[])
                WHERE r."ResponseEnvelope" <> '';
                """);

            migrationBuilder.CreateIndex(
                name: "IX_IdempotencyRequests_ReferencedUserIds",
                table: "IdempotencyRequests",
                column: "ReferencedUserIds")
                .Annotation("Npgsql:IndexMethod", "gin");

            migrationBuilder.CreateIndex(
                name: "IX_DailyCloses_ActiveCustody",
                table: "DailyCloses",
                columns: new[] { "CustodianUserIdAtStart", "CustodianOperatorId" },
                filter: "\"Active\" = true AND \"CustodyState\" = 0");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_IdempotencyRequests_ReferencedUserIds",
                table: "IdempotencyRequests");

            migrationBuilder.DropIndex(
                name: "IX_DailyCloses_ActiveCustody",
                table: "DailyCloses");

            migrationBuilder.DropColumn(
                name: "ReferencedUserIds",
                table: "IdempotencyRequests");
        }
    }
}
