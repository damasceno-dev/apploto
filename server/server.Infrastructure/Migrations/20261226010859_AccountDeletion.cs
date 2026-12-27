using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace server.Infrastructure.Migrations
{
    /// <inheritdoc />
    public partial class AccountDeletion : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "DeletionReceiptHash",
                table: "Users",
                type: "text",
                nullable: true);
            migrationBuilder.Sql("""
                CREATE OR REPLACE FUNCTION session_count_attempt_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF TG_TABLE_NAME = 'SessionCountAttempts' AND TG_OP = 'UPDATE' THEN
                        IF NEW."ConferredByName" = 'Conta excluída'
                            AND OLD."ConferredByName" <> NEW."ConferredByName"
                            AND (to_jsonb(OLD) - 'ConferredByName') = (to_jsonb(NEW) - 'ConferredByName')
                            AND EXISTS (SELECT 1 FROM "Users" WHERE "Id" = OLD."ConferredByUserId"
                                AND NOT "Active" AND "DeletionReceiptHash" IS NOT NULL) THEN
                            RETURN NEW;
                        END IF;
                    END IF;
                    RAISE EXCEPTION 'a count attempt is immutable'
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'CK_SessionCountAttempts_Immutable';
                END;
                $$;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                CREATE OR REPLACE FUNCTION session_count_attempt_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    RAISE EXCEPTION 'a count attempt is immutable'
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'CK_SessionCountAttempts_Immutable';
                END;
                $$;
                """);
            migrationBuilder.DropColumn(
                name: "DeletionReceiptHash",
                table: "Users");
        }
    }
}
