using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;
using server.Application.Services.TimeEntries;
using server.Application.UseCases.Branches.Create;
using server.Domain.Entities;
using server.Domain.Entities.Enums;
using server.Domain.Models;
using server.Infrastructure;

namespace server.CapacityTool;

/// <summary>
/// Deterministic, test-only generator for two years of synthetic lotérica operations.
/// Refuses non-local / non-disposable databases via <see cref="DisposableDatabaseGuard"/>.
/// </summary>
public static class SyntheticShopGenerator
{
    private static readonly string[] BranchNames =
    [
        "Lotérica Centro",
        "Lotérica Shopping",
        "Lotérica Bairro Novo",
        "Lotérica Estação",
        "Lotérica Parque"
    ];

    private static readonly string[] FirstNames =
    [
        "Ana", "Bruno", "Carla", "Diego", "Eduarda", "Felipe", "Gabriela", "Henrique",
        "Isabela", "João", "Karina", "Lucas", "Mariana", "Nathan", "Olívia", "Paulo",
        "Renata", "Sérgio", "Tatiana", "Vitor"
    ];

    private static readonly string[] LastNames =
    [
        "Almeida", "Barbosa", "Cardoso", "Dias", "Esteves", "Ferreira", "Gomes", "Henriques",
        "Lima", "Martins", "Nogueira", "Oliveira", "Pereira", "Ribeiro", "Santos", "Teixeira"
    ];

    // Brazilian national holidays covering 2024–2027 (synthetic calendar for Mon–Sat business days).
    private static readonly (DateOnly Date, string Name)[] NationalHolidays =
    [
        (new DateOnly(2025, 1, 1), "Confraternização Universal"),
        (new DateOnly(2025, 4, 18), "Sexta-feira Santa"),
        (new DateOnly(2025, 4, 21), "Tiradentes"),
        (new DateOnly(2025, 5, 1), "Dia do Trabalho"),
        (new DateOnly(2025, 9, 7), "Independência do Brasil"),
        (new DateOnly(2025, 10, 12), "Nossa Senhora Aparecida"),
        (new DateOnly(2025, 11, 2), "Finados"),
        (new DateOnly(2025, 11, 15), "Proclamação da República"),
        (new DateOnly(2025, 11, 20), "Consciência Negra"),
        (new DateOnly(2025, 12, 25), "Natal"),
        (new DateOnly(2026, 1, 1), "Confraternização Universal"),
        (new DateOnly(2026, 4, 3), "Sexta-feira Santa"),
        (new DateOnly(2026, 4, 21), "Tiradentes"),
        (new DateOnly(2026, 5, 1), "Dia do Trabalho"),
        (new DateOnly(2026, 9, 7), "Independência do Brasil"),
        (new DateOnly(2026, 10, 12), "Nossa Senhora Aparecida"),
        (new DateOnly(2026, 11, 2), "Finados"),
        (new DateOnly(2026, 11, 15), "Proclamação da República"),
        (new DateOnly(2026, 11, 20), "Consciência Negra"),
        (new DateOnly(2026, 12, 25), "Natal")
    ];

    public static async Task<SyntheticSeedSummary> GenerateAsync(
        string connectionString,
        bool allowDisposableSeed,
        SyntheticShopOptions? options = null,
        bool resetDatabase = true,
        CancellationToken ct = default)
    {
        options ??= new SyntheticShopOptions();
        var connBuilder = DisposableDatabaseGuard.Validate(connectionString, allowDisposableSeed);
        var sw = Stopwatch.StartNew();

        var dbOptions = new DbContextOptionsBuilder<ServerDbContext>()
            .UseNpgsql(connBuilder.ConnectionString, npgsql => npgsql.CommandTimeout(300))
            .Options;

        if (resetDatabase)
        {
            await ResetSchemaAsync(connBuilder.ConnectionString, ct);
        }

        await using (var db = new ServerDbContext(dbOptions))
        {
            await db.Database.MigrateAsync(ct);
        }

        var anchor = options.EffectiveAnchorDate;
        var holidayDates = NationalHolidays.Select(h => h.Date).ToHashSet();
        var businessDays = BuildBusinessDays(anchor, options.TargetBusinessDays, holidayDates);
        var firstDay = businessDays[0];
        var lastDay = businessDays[^1];
        // Lock all full calendar months strictly before the anchor's month.
        var lockedThrough = new DateOnly(anchor.Year, anchor.Month, 1).AddDays(-1);
        var passwordHash = DeterministicIds.HashSyntheticPassword(options.DefaultPassword);

        var branchSummaries = new List<SyntheticBranchSummary>(options.BranchCount);

        await using var conn = new NpgsqlConnection(connBuilder.ConnectionString);
        await conn.OpenAsync(ct);

        for (var b = 0; b < options.BranchCount; b++)
        {
            var summary = await SeedBranchAsync(
                conn,
                dbOptions,
                options,
                b,
                businessDays,
                firstDay,
                lastDay,
                lockedThrough,
                passwordHash,
                ct);
            branchSummaries.Add(summary);
        }

        await using (var analyze = new NpgsqlCommand("ANALYZE;", conn) { CommandTimeout = 180 })
        {
            await analyze.ExecuteNonQueryAsync(ct);
        }

        var counts = await ReadRowCountsAsync(conn, ct);
        var digest = await ComputeCanonicalDigestAsync(conn, ct);
        sw.Stop();

        return new SyntheticSeedSummary(
            options.Seed,
            anchor,
            Math.Round(sw.Elapsed.TotalSeconds, 2),
            digest,
            options.DescribeAssumptions(),
            counts,
            branchSummaries);
    }

    public const string DisposableDatabaseMarker = "loto-synthetic-disposable-v1";

    private static async Task ResetSchemaAsync(string connectionString, CancellationToken ct)
    {
        await using var conn = new NpgsqlConnection(connectionString);
        await conn.OpenAsync(ct);

        await using (var checkCmd = new NpgsqlCommand(
            """
            SELECT
                (SELECT COUNT(*) FROM information_schema.tables
                 WHERE table_schema = 'public' AND table_type = 'BASE TABLE') AS table_count,
                COALESCE(shobj_description(
                    (SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database'), '') AS db_comment;
            """, conn))
        await using (var reader = await checkCmd.ExecuteReaderAsync(ct))
        {
            await reader.ReadAsync(ct);
            var tableCount = reader.GetInt64(0);
            var dbComment = reader.GetString(1);
            if (tableCount > 0 && !string.Equals(dbComment, DisposableDatabaseMarker, StringComparison.Ordinal))
            {
                throw new InvalidOperationException(
                    $"Refusing to wipe non-empty database '{conn.Database}' ({tableCount} tables in public schema) " +
                    $"without the disposable marker '{DisposableDatabaseMarker}'. Use a brand-new empty disposable database.");
            }
        }

        await using var cmd = new NpgsqlCommand(
            """
            DROP SCHEMA IF EXISTS public CASCADE;
            CREATE SCHEMA public;
            DO $$
            BEGIN
                EXECUTE format('COMMENT ON DATABASE %I IS %L', current_database(), 'loto-synthetic-disposable-v1');
            END $$;
            """, conn)
        {
            CommandTimeout = 120
        };
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static List<DateOnly> BuildBusinessDays(DateOnly anchor, int targetDays, HashSet<DateOnly> holidays)
    {
        var days = new List<DateOnly>(targetDays);
        var cursor = anchor.AddDays(-1);
        while (days.Count < targetDays)
        {
            if (cursor.DayOfWeek != DayOfWeek.Sunday && !holidays.Contains(cursor))
                days.Add(cursor);
            cursor = cursor.AddDays(-1);
        }
        days.Reverse();
        return days;
    }

    private static DateTime SaoPauloLocalToUtc(DateOnly date, int hour, int minute = 0, int second = 0)
    {
        // Brazil permanently uses UTC-3 (America/Sao_Paulo has had no DST since 2019).
        return new DateTime(date.Year, date.Month, date.Day, hour, minute, second, DateTimeKind.Utc).AddHours(3);
    }

    private static DateOnly AddBusinessDays(DateOnly start, int count, HashSet<DateOnly> holidays)
    {
        var d = start;
        var remaining = count;
        while (remaining > 0)
        {
            d = d.AddDays(1);
            if (d.DayOfWeek != DayOfWeek.Sunday && !holidays.Contains(d))
                remaining--;
        }
        return d;
    }

    private static async Task<SyntheticBranchSummary> SeedBranchAsync(
        NpgsqlConnection conn,
        DbContextOptions<ServerDbContext> dbOptions,
        SyntheticShopOptions opts,
        int b,
        List<DateOnly> businessDays,
        DateOnly firstDay,
        DateOnly lastDay,
        DateOnly lockedThrough,
        string passwordHash,
        CancellationToken ct)
    {
        var seed = opts.Seed;
        var rng = new Random(seed ^ (b * 1_000_003 + 17));
        var holidayDates = NationalHolidays.Select(h => h.Date).ToHashSet();
        var baseCreatedAt = SaoPauloLocalToUtc(firstDay.AddDays(-5), 9, 0);
        var branchId = DeterministicIds.New(seed, "branch", b);
        var branchName = b < BranchNames.Length ? BranchNames[b] : $"Lotérica Unidade {b + 1}";

        // 1. Setup entities via EF Core (small count, deterministic IDs & timestamps).
        var credentials = new List<SyntheticUserCredential>();
        var users = new List<User>();
        var branchUsers = new List<BranchUser>();
        var operators = new List<Operator>();

        var adminUserId = DeterministicIds.New(seed, "user", b, 0);
        for (var e = 0; e < opts.EmployeesPerBranch; e++)
        {
            var role = e == 0 ? Role.Admin : e <= 2 ? Role.Manager : Role.Member;
            var isInactive = e >= opts.EmployeesPerBranch - 2 && opts.EmployeesPerBranch >= 8;
            var userId = DeterministicIds.New(seed, "user", b, e);
            var opId = DeterministicIds.New(seed, "operator", b, e);
            var roleTag = role switch
            {
                Role.Admin => "admin",
                Role.Manager => $"gerente{e}",
                _ => $"operador{e - 2:D2}"
            };
            var fullName = $"{FirstNames[(b * 7 + e) % FirstNames.Length]} {LastNames[(b * 5 + e * 3) % LastNames.Length]}";
            var email = $"{roleTag}.b{b + 1}@capacity.example.invalid";

            users.Add(new User
            {
                Id = userId,
                Name = fullName,
                Email = email,
                Password = passwordHash,
                IsPlatformOperator = b == 0 && e == 0,
                EmailVerifiedAt = baseCreatedAt,
                CreatedAt = baseCreatedAt,
                Active = !isInactive
            });

            branchUsers.Add(new BranchUser
            {
                Id = DeterministicIds.New(seed, "branch-user", b, e),
                UserId = userId,
                BranchId = branchId,
                Role = role,
                CreatedAt = baseCreatedAt,
                Active = !isInactive
            });

            operators.Add(new Operator
            {
                Id = opId,
                Name = fullName,
                BranchId = branchId,
                UserId = userId,
                CreatedAt = baseCreatedAt,
                Active = !isInactive
            });

            if (!isInactive)
            {
                credentials.Add(new SyntheticUserCredential(
                    role.ToString(), fullName, email, opts.DefaultPassword, userId, branchId, opId));
            }
        }

        var activeOperators = operators.Where(o => o.Active).ToList();
        var cashierOperators = activeOperators.Skip(3).ToList(); // Members (cashiers)
        if (cashierOperators.Count == 0) cashierOperators = activeOperators;
        var managerUserId = users[1].Id;

        var categories = CreateBranchSeedFactory.CreateDefaultCategories(branchId).ToList();
        for (var i = 0; i < categories.Count; i++)
        {
            categories[i].Id = DeterministicIds.New(seed, "category", b, i);
            categories[i].CreatedAt = baseCreatedAt;
        }

        var txTypes = CreateBranchSeedFactory.CreateDefaultTransactionTypes(categories).ToList();
        for (var i = 0; i < txTypes.Count; i++)
        {
            txTypes[i].Id = DeterministicIds.New(seed, "tx-type", b, i);
            txTypes[i].CreatedAt = baseCreatedAt;
        }

        var products = CreateBranchSeedFactory.CreateDefaultProducts(branchId).ToList();
        for (var i = 0; i < products.Count; i++)
        {
            products[i].Id = DeterministicIds.New(seed, "product", b, i);
            products[i].CreatedAt = baseCreatedAt;
        }

        var setting = CreateBranchSeedFactory.CreateDefaultSetting(branchId);
        setting.Id = DeterministicIds.New(seed, "setting", b);
        setting.CreatedAt = baseCreatedAt;
        // Start unlocked so historical people/banking triggers accept historical postings; lock at end.
        setting.LockDate = DateTime.MinValue;

        var defaultPolicy = CreateBranchSeedFactory.CreateDefaultTimeEntryPolicy(branchId);
        defaultPolicy.Id = DeterministicIds.New(seed, "time-policy", b, 0);
        defaultPolicy.CreatedAt = baseCreatedAt;

        var terminals = new List<Terminal>();
        var tabAccounts = new List<Account>();
        var terminalAccounts = new List<Account>();
        for (var c = 0; c < opts.CashboxesPerBranch; c++)
        {
            var terminalId = DeterministicIds.New(seed, "terminal", b, c);
            var tabId = DeterministicIds.New(seed, "account-tab", b, c);
            var cashboxId = DeterministicIds.New(seed, "account-terminal", b, c);

            terminals.Add(new Terminal
            {
                Id = terminalId,
                BranchId = branchId,
                Name = $"TFL {b + 1}-{c + 1:D2}",
                ExternalReference = $"CAIXA-{b + 1:D2}{c + 1:D2}",
                CreatedAt = baseCreatedAt,
                Active = true
            });

            tabAccounts.Add(new Account
            {
                Id = tabId,
                BranchId = branchId,
                Type = AccountType.Tab,
                Name = $"Fiado Caixa {c + 1}",
                CreatedAt = baseCreatedAt,
                Active = true
            });

            terminalAccounts.Add(new Account
            {
                Id = cashboxId,
                BranchId = branchId,
                Type = AccountType.Terminal,
                Name = $"Caixa {c + 1}",
                TerminalId = terminalId,
                TabAccountId = tabId,
                CreatedAt = baseCreatedAt,
                Active = true
            });
        }

        var safeAccount = new Account
        {
            Id = DeterministicIds.New(seed, "account-safe", b),
            BranchId = branchId,
            Type = AccountType.Safe,
            Name = "Cofre Principal",
            CreatedAt = baseCreatedAt,
            Active = true
        };

        var bankAccount = new Account
        {
            Id = DeterministicIds.New(seed, "account-bank", b),
            BranchId = branchId,
            Type = AccountType.BankAccount,
            Name = $"Conta Caixa Econômica {b + 1}",
            Institution = "Caixa Econômica Federal",
            Number = $"0104-00{b + 1}234-5",
            CreatedAt = baseCreatedAt,
            Active = true
        };

        var operatorAccounts = new List<OperatorAccount>();
        for (var oi = 0; oi < activeOperators.Count; oi++)
        {
            var op = activeOperators[oi];
            var primaryCashboxIdx = oi % terminalAccounts.Count;
            for (var c = 0; c < terminalAccounts.Count; c++)
            {
                if (oi < 3 || c == primaryCashboxIdx || c == (primaryCashboxIdx + 1) % terminalAccounts.Count)
                {
                    operatorAccounts.Add(new OperatorAccount
                    {
                        Id = DeterministicIds.New(seed, "op-account", b, oi, c),
                        OperatorId = op.Id,
                        AccountId = terminalAccounts[c].Id,
                        IsPrimary = c == primaryCashboxIdx,
                        CreatedAt = baseCreatedAt,
                        Active = true
                    });
                }
            }
        }

        var holidays = NationalHolidays
            .Select((h, idx) => new Holiday
            {
                Id = DeterministicIds.New(seed, "holiday", b, idx),
                BranchId = branchId,
                Date = h.Date.ToDateTime(TimeOnly.MinValue),
                Description = h.Name,
                Source = HolidaySource.Manual,
                CreatedAt = baseCreatedAt,
                Active = true
            })
            .ToList();

        var creditProvider = new CardProvider
        {
            Id = DeterministicIds.New(seed, "card-provider", b, 0),
            BranchId = branchId,
            Name = "Cielo Crédito",
            ExternalIdentity = $"CIELO-CRED-{b + 1}",
            BankAccountId = bankAccount.Id,
            Instrument = SettlementInstrument.CreditCard,
            Brand = "Visa/Master",
            DelayDays = 2,
            BusinessDays = true,
            CreatedByUserId = adminUserId,
            CreatedAt = baseCreatedAt,
            Active = true
        };

        var debitProvider = new CardProvider
        {
            Id = DeterministicIds.New(seed, "card-provider", b, 1),
            BranchId = branchId,
            Name = "Rede Débito",
            ExternalIdentity = $"REDE-DEB-{b + 1}",
            BankAccountId = bankAccount.Id,
            Instrument = SettlementInstrument.DebitCard,
            Brand = "Visa/Master/Elo",
            DelayDays = 1,
            BusinessDays = true,
            CreatedByUserId = adminUserId,
            CreatedAt = baseCreatedAt,
            Active = true
        };

        var statementBinding = new BankStatementAccountBinding
        {
            Id = DeterministicIds.New(seed, "bank-binding", b),
            BranchId = branchId,
            BankAccountId = bankAccount.Id,
            BankIdentity = "0104",
            AccountIdentity = $"00{b + 1}234-5",
            CreatedByUserId = adminUserId,
            CreatedAt = baseCreatedAt,
            Active = true
        };

        // Persist setup entities via EF Core.
        await using (var db = new ServerDbContext(dbOptions))
        {
            db.Users.AddRange(users);
            db.Branches.Add(new Branch
            {
                Id = branchId,
                Name = branchName,
                Cnpj = $"1000000{b + 1}0001{(10 + b):D2}",
                Address = $"Rua das Lotéricas, {100 + b * 50} - Centro",
                Phone = $"119900000{b + 1:D2}",
                CreatedAt = baseCreatedAt,
                Active = true
            });
            db.BranchUsers.AddRange(branchUsers);
            db.Categories.AddRange(categories);
            db.TransactionTypes.AddRange(txTypes);
            db.Products.AddRange(products);
            db.Settings.Add(setting);
            db.TimeEntryPolicies.Add(defaultPolicy);
            db.Terminals.AddRange(terminals);
            db.Accounts.AddRange(tabAccounts);
            db.Accounts.AddRange(terminalAccounts);
            db.Accounts.Add(safeAccount);
            db.Accounts.Add(bankAccount);
            db.Operators.AddRange(operators);
            db.OperatorAccounts.AddRange(operatorAccounts);
            db.Holidays.AddRange(holidays);
            db.CardProviders.AddRange(creditProvider, debitProvider);
            db.BankStatementAccountBindings.Add(statementBinding);
            await db.SaveChangesAsync(ct);
        }

        // Lookup maps for types & products
        var typeByKey = txTypes.Where(t => t.SeedKey is not null).ToDictionary(t => t.SeedKey!, t => t);
        var catById = categories.ToDictionary(c => c.Id);
        Direction DirOf(TransactionType tt) => catById[tt.CategoryId].DefaultDirection;

        var ttPix = typeByKey["saidas.pix"];
        var ttCredit = typeByKey["saidas.cartao-credito"];
        var ttDebit = typeByKey["saidas.cartao-debito"];
        var ttCheque = typeByKey["saidas.deposito-cheque"];
        var ttTelesena = typeByKey["saidas.telesena"];
        var ttRaspadinha = typeByKey["saidas.raspadinha"];
        var ttPgtoPremio = typeByKey["saidas.pgto-premio"];
        var ttSobraBolao = typeByKey["comerciais.sobra-bolao"];
        var ttDesconto = typeByKey["comerciais.desconto"];
        var ttEnergia = typeByKey["administrativas.energia"];
        var ttClienteOut = typeByKey["saidas.cliente"];
        var ttFiadoSaleCounterpart = typeByKey["sistema.fiado-venda"];
        var ttFiadoPayCash = typeByKey["entradas.metodo-dinheiro"];
        var ttFiadoPayPix = typeByKey["entradas.metodo-pix"];
        var ttFiadoPayCashCounterpart = typeByKey["sistema.fiado-recebimento-dinheiro"];
        var ttChequeFiadoConv = typeByKey["sistema.fiado-conversao-cheque"];
        var ttSafeOut = typeByKey["saidas.deposito-dinheiro"];
        var ttSafeIn = typeByKey["sistema.cofre-deposito"];
        var ttTerminalReportIn = typeByKey["entradas.relatorio-terminal"];
        var ttBolaoFee = typeByKey["receita.tarifa-bolao"];
        var ttSpecialFee = typeByKey["receita.tarifa-especial"];

        var varianceProduct = products.Single(p => p.Name == "Diferença Caixa");
        var countedProducts = products.Where(p => p.Id != varianceProduct.Id).OrderBy(p => p.DisplayOrder).ToList();

        // 2. Bulk-copy Clients (2,000 per branch).
        var clientIds = new Guid[opts.ClientsPerBranch];
        await using (var tx = await conn.BeginTransactionAsync(ct))
        {
            await using (var writer = await conn.BeginBinaryImportAsync(
                """COPY "Clients" ("Id", "Name", "Phone", "Cpf", "Cep", "Address", "PhoneSecondary", "Notes", "Email", "BranchId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct))
            {
                for (var ci = 0; ci < opts.ClientsPerBranch; ci++)
                {
                    var cid = DeterministicIds.New(seed, "client", b, ci);
                    clientIds[ci] = cid;
                    var cname = $"{FirstNames[(ci + b * 3) % FirstNames.Length]} {LastNames[(ci / 7 + b) % LastNames.Length]} #{ci + 1:D4}";
                    var phone = $"119{(80000000 + b * 100000 + ci):D8}";
                    var cpf = DeterministicIds.SyntheticCpf(b, ci);
                    var active = ci < opts.ClientsPerBranch - 25; // keep 25 deactivated clients for history tests

                    await writer.StartRowAsync(ct);
                    await writer.WriteAsync(cid, NpgsqlDbType.Uuid, ct);
                    await writer.WriteAsync(cname, NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync(phone, NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync(cpf, NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync("01001000", NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync($"Rua Sintética {(ci % 500) + 1}", NpgsqlDbType.Varchar, ct);
                    await writer.WriteNullAsync(ct);
                    await writer.WriteNullAsync(ct);
                    await writer.WriteAsync($"cliente{ci + 1}.b{b + 1}@capacity.example.invalid", NpgsqlDbType.Varchar, ct);
                    await writer.WriteAsync(branchId, NpgsqlDbType.Uuid, ct);
                    await writer.WriteAsync(baseCreatedAt, NpgsqlDbType.TimestampTz, ct);
                    await writer.WriteAsync(active, NpgsqlDbType.Boolean, ct);
                }
                await writer.CompleteAsync(ct);
            }
            await tx.CommitAsync(ct);
        }

        // 3. Initial OpeningCounts (day 0) for each cashbox.
        var initialOpeningIds = new Guid[opts.CashboxesPerBranch];
        var previousSessionId = new Guid[opts.CashboxesPerBranch];
        var previousClosingValues = new decimal[opts.CashboxesPerBranch][];

        await using (var db = new ServerDbContext(dbOptions))
        {
            for (var c = 0; c < opts.CashboxesPerBranch; c++)
            {
                var ocId = DeterministicIds.New(seed, "opening-count", b, c);
                initialOpeningIds[c] = ocId;
                previousClosingValues[c] = new decimal[countedProducts.Count];
                var oc = new OpeningCount
                {
                    Id = ocId,
                    BranchId = branchId,
                    AccountId = terminalAccounts[c].Id,
                    AsOfDate = firstDay.AddDays(-1).ToDateTime(TimeOnly.MinValue),
                    Revision = 1,
                    RecordedByUserId = adminUserId,
                    CreatedAt = baseCreatedAt,
                    Active = true
                };
                for (var pi = 0; pi < countedProducts.Count; pi++)
                {
                    var val = countedProducts[pi].Name == "Dinheiro" ? 1500.00m : 250.00m + pi * 50.00m;
                    previousClosingValues[c][pi] = val;
                    oc.Items.Add(new OpeningCountItem
                    {
                        Id = DeterministicIds.New(seed, "opening-count-item", b, c, pi),
                        OpeningCountId = ocId,
                        ProductId = countedProducts[pi].Id,
                        Value = val,
                        CreatedAt = baseCreatedAt,
                        Active = true
                    });
                }
                db.OpeningCounts.Add(oc);
            }
            await db.SaveChangesAsync(ct);
        }

        // 4. People baseline: PayCategories, CommissionRules, HourBank Opening Anchors, SpecialDraws
        var payCategories = new List<EmployeePayCategory>();
        var payCatDefs = new (string Name, PayItemKind Kind)[]
        {
            ("Salário", PayItemKind.Addition),
            ("VT/VA", PayItemKind.Addition),
            ("Comissão", PayItemKind.Addition),
            ("Dif. Caixa", PayItemKind.Deduction),
            ("Vale", PayItemKind.Deduction)
        };
        var ruleStart = firstDay;
        var midSplit = firstDay < new DateOnly(2026, 1, 1)
            ? new DateOnly(2026, 1, 1)
            : new DateOnly(lastDay.Year, lastDay.Month, 1);
        if (midSplit <= ruleStart) midSplit = ruleStart.AddDays(1);
        var specialDraws = new List<SpecialDraw>();
        var drawDefs = new (string Name, string Modality, string Contest, DateOnly From, DateOnly To, decimal Prize)[]
        {
            ("Dupla de Páscoa 2025", "Dupla Sena", "2795", new(2025, 3, 15), new(2025, 4, 25), 35000000m),
            ("Quina de São João 2025", "Quina", "6760", new(2025, 5, 20), new(2025, 6, 30), 220000000m),
            ("Lotofácil Independência 2025", "Lotofácil", "3480", new(2025, 8, 10), new(2025, 9, 15), 200000000m),
            ("Mega da Virada 2025", "Mega-Sena", "2955", new(2025, 11, 10), new(2025, 12, 31), 600000000m),
            ("Dupla de Páscoa 2026", "Dupla Sena", "2945", new(2026, 3, 10), new(2026, 4, 15), 40000000m),
            ("Quina de São João 2026", "Quina", "7060", new(2026, 5, 20), new(2026, 6, 30), 230000000m),
            ("Lotofácil Independência 2026", "Lotofácil", "3780", new(2026, 8, 10), new(2026, 9, 15), 210000000m),
            ("Mega da Virada 2026", "Mega-Sena", "3105", new(2026, 11, 10), new(2026, 12, 31), 650000000m)
        };

        await using (var db = new ServerDbContext(dbOptions))
        {
            for (var i = 0; i < payCatDefs.Length; i++)
            {
                var cat = new EmployeePayCategory
                {
                    Id = DeterministicIds.New(seed, "pay-cat", b, i),
                    BranchId = branchId,
                    ActorUserId = adminUserId,
                    PostedOn = firstDay.ToDateTime(TimeOnly.MinValue),
                    Reason = "Implantação sintética de folha",
                    Evidence = "seed-synthetic",
                    Name = payCatDefs[i].Name,
                    Kind = payCatDefs[i].Kind,
                    Enabled = true,
                    CreatedAt = baseCreatedAt,
                    Active = true
                };
                payCategories.Add(cat);
                db.EmployeePayCategories.Add(cat);
            }

            for (var oi = 0; oi < activeOperators.Count; oi++)
            {
                var op = activeOperators[oi];
                // Commission rule 1 (2025): 18.5%
                db.EmployeeCommissionRules.Add(new EmployeeCommissionRule
                {
                    Id = DeterministicIds.New(seed, "comm-rule", b, oi, 0),
                    BranchId = branchId,
                    ActorUserId = adminUserId,
                    PostedOn = ruleStart.ToDateTime(TimeOnly.MinValue),
                    Reason = "Regra inicial de comissão",
                    Evidence = "politica-2025",
                    OperatorId = op.Id,
                    EffectiveFrom = ruleStart.ToDateTime(TimeOnly.MinValue),
                    EffectiveTo = midSplit.AddDays(-1).ToDateTime(TimeOnly.MinValue),
                    RatePercent = 18.5000m,
                    IncludeBolaoFee = true,
                    IncludeSpecialFee = true,
                    IncludeExplicitSources = true,
                    Enabled = true,
                    CreatedAt = baseCreatedAt,
                    Active = true
                });
                // Commission rule 2 (2026): 20.0%
                db.EmployeeCommissionRules.Add(new EmployeeCommissionRule
                {
                    Id = DeterministicIds.New(seed, "comm-rule", b, oi, 1),
                    BranchId = branchId,
                    ActorUserId = adminUserId,
                    PostedOn = midSplit.ToDateTime(TimeOnly.MinValue),
                    Reason = "Revisão anual de comissão",
                    Evidence = "politica-2026",
                    OperatorId = op.Id,
                    EffectiveFrom = midSplit.ToDateTime(TimeOnly.MinValue),
                    EffectiveTo = new DateTime(2027, 12, 31),
                    RatePercent = 20.0000m,
                    IncludeBolaoFee = true,
                    IncludeSpecialFee = true,
                    IncludeExplicitSources = true,
                    Enabled = true,
                    CreatedAt = SaoPauloLocalToUtc(midSplit, 9),
                    Active = true
                });

                // Hour bank opening anchor
                db.HourBankEntries.Add(new HourBankEntry
                {
                    Id = DeterministicIds.New(seed, "hb-opening", b, oi),
                    BranchId = branchId,
                    ActorUserId = adminUserId,
                    PostedOn = firstDay.ToDateTime(TimeOnly.MinValue),
                    Reason = "Saldo inicial banco de horas",
                    Evidence = "termo-implantacao",
                    OperatorId = op.Id,
                    Kind = HourBankEntryKind.Opening,
                    SourceDate = firstDay.ToDateTime(TimeOnly.MinValue),
                    SignedHours = 4.0000m,
                    SignedContribution = 4.0000m,
                    ExternalIdentity = $"HB-INIT-B{b + 1}-O{oi + 1}",
                    CreatedAt = baseCreatedAt,
                    Active = true
                });
            }

            for (var di = 0; di < drawDefs.Length; di++)
            {
                var d = drawDefs[di];
                var postedOn = d.From < firstDay ? firstDay : d.From;
                var draw = new SpecialDraw
                {
                    Id = DeterministicIds.New(seed, "special-draw", b, di),
                    BranchId = branchId,
                    ActorUserId = adminUserId,
                    PostedOn = postedOn.ToDateTime(TimeOnly.MinValue),
                    Reason = "Cadastro concurso especial",
                    Evidence = $"caixa-concurso-{d.Contest}",
                    Name = d.Name,
                    Modality = d.Modality,
                    Contest = d.Contest,
                    PeriodFrom = d.From.ToDateTime(TimeOnly.MinValue),
                    PeriodTo = d.To.ToDateTime(TimeOnly.MinValue),
                    Prize = d.Prize,
                    Enabled = true,
                    CreatedAt = SaoPauloLocalToUtc(postedOn, 9),
                    Active = true
                };
                specialDraws.Add(draw);
                db.SpecialDraws.Add(draw);
            }

            await db.SaveChangesAsync(ct);
        }

        // 5. Generate 2 years of business days in monthly chunks so memory stays tiny and transactions stay fast!
        var timeCalc = new TimeEntryCalculationService();
        var months = businessDays.GroupBy(d => (d.Year, d.Month)).OrderBy(g => g.Key).ToList();

        var cashboxSequence = new int[opts.CashboxesPerBranch];
        var txPerCashboxTarget = Math.Max(8, opts.TransactionsPerShopPerDay / opts.CashboxesPerBranch);

        Guid sampleCloseId = Guid.Empty;
        Guid sampleOpenCloseId = Guid.Empty;
        Guid sampleTxId = Guid.Empty;
        Guid sampleChequeOriginId = Guid.Empty;
        Guid sampleChequeTxId = Guid.Empty;
        Guid sampleCardBatchReceiptId = Guid.Empty;
        Guid sampleBankImportId = Guid.Empty;
        Guid sampleTimeEntryId = Guid.Empty;

        // Track fiado debts per client to generate realistic repayments & aging spread
        var recentDebtClients = new Queue<(Guid ClientId, decimal Amount, int CashboxIdx)>();

        for (var mi = 0; mi < months.Count; mi++)
        {
            var monthGroup = months[mi];
            var monthDays = monthGroup.ToList();
            var monthYear = monthGroup.Key.Year;
            var monthNum = monthGroup.Key.Month;
            var isOpenMonth = monthYear == opts.EffectiveAnchorDate.Year && monthNum == opts.EffectiveAnchorDate.Month;

            var mCloses = new List<DailyCloseRow>();
            var mOpenings = new List<SessionOpeningRow>();
            var mOpeningItems = new List<SessionOpeningItemRow>();
            var mCloseItems = new List<DailyCloseItemRow>();
            var mAttempts = new List<SessionCountAttemptRow>();
            var mAttemptItems = new List<SessionCountAttemptItemRow>();
            var mEvents = new List<SessionEventRow>();
            var mReviewEvents = new List<DailyCloseReviewEventRow>();
            var mTransactions = new List<TransactionRow>();
            var mFieldEffects = new List<SessionFieldEffectRow>();
            var mFieldRevisions = new List<SessionFieldEffectRevRow>();
            var mFeePostings = new List<FeePostingRow>();
            var mCustodyTransfers = new List<CustodyTransferRow>();
            var mTimeEntries = new List<TimeEntryRow>();
            var mTimeSegments = new List<TimeSegmentRow>();

            // Receivables collected during this month for batching into CardSettlementBatches and Cheque deposits
            var monthCreditReceivables = new List<(Guid TxId, DateOnly Date, decimal Value)>();
            var monthDebitReceivables = new List<(Guid TxId, DateOnly Date, decimal Value)>();
            var monthChequeReceivables = new List<(Guid TxId, DateOnly Date, DateOnly DueDate, decimal Value, Guid? ClientId, int CashboxIdx)>();
            var monthSpecialFeeEffects = new List<(Guid EffectId, Guid SessionId, DateOnly Date, decimal Value)>();

            for (var di = 0; di < monthDays.Count; di++)
            {
                var day = monthDays[di];
                var dayIndexGlobal = mi * 31 + di;
                var isLastDay = day == lastDay;
                var isSecondLastDay = isOpenMonth && di == monthDays.Count - 2;
                var dayDate = day.ToDateTime(TimeOnly.MinValue);

                // Time entries for active operators on this day
                for (var oi = 0; oi < activeOperators.Count; oi++)
                {
                    // Rotate one day off per week for realism
                    var isDayOff = ((oi + (int)day.DayOfWeek) % 7 == 0) && day.DayOfWeek == DayOfWeek.Saturday;
                    var teId = DeterministicIds.New(seed, "time-entry", b, dayIndexGlobal, oi);
                    if (sampleTimeEntryId == Guid.Empty && mi == months.Count - 2) sampleTimeEntryId = teId;

                    if (isDayOff)
                    {
                        mTimeEntries.Add(new TimeEntryRow(teId, dayDate, (short)TimeEntryStatus.DayOff, 0m, -7.33m, activeOperators[oi].Id, branchId, SaoPauloLocalToUtc(day, 8, 0)));
                    }
                    else
                    {
                        var in1 = new DateTime(day.Year, day.Month, day.Day, 8, (oi * 3) % 15, 0, DateTimeKind.Unspecified);
                        var out1 = new DateTime(day.Year, day.Month, day.Day, 12, 0, 0, DateTimeKind.Unspecified);
                        var in2 = new DateTime(day.Year, day.Month, day.Day, 13, 0, 0, DateTimeKind.Unspecified);
                        var extraMin = (rng.Next(-15, 25));
                        var out2 = new DateTime(day.Year, day.Month, day.Day, 16, 20, 0, DateTimeKind.Unspecified).AddMinutes(extraMin);
                        var segs = new TimeEntrySegmentInput[] { new(in1, out1), new(in2, out2) };
                        var (totH, balH) = timeCalc.Calculate(TimeEntryStatus.Present, segs, dayDate, out2, 7.33m, 1.00m, 0.25m);
                        totH = Math.Round(totH, 2, MidpointRounding.AwayFromZero);
                        balH = Math.Round(balH, 2, MidpointRounding.AwayFromZero);

                        mTimeEntries.Add(new TimeEntryRow(teId, dayDate, (short)TimeEntryStatus.Present, totH, balH, activeOperators[oi].Id, branchId, SaoPauloLocalToUtc(day, 17, 0)));
                        mTimeSegments.Add(new TimeSegmentRow(DeterministicIds.New(seed, "time-seg", b, dayIndexGlobal, oi, 0), in1, out1, teId, SaoPauloLocalToUtc(day, 8, 0)));
                        mTimeSegments.Add(new TimeSegmentRow(DeterministicIds.New(seed, "time-seg", b, dayIndexGlobal, oi, 1), in2, out2, teId, SaoPauloLocalToUtc(day, 13, 0)));
                    }
                }

                // Sessions & transactions for each of the 4 cashboxes
                for (var c = 0; c < opts.CashboxesPerBranch; c++)
                {
                    cashboxSequence[c]++;
                    var seq = cashboxSequence[c];
                    var sessionId = DeterministicIds.New(seed, "session", b, c, seq);
                    var custodian = cashierOperators[(c + dayIndexGlobal) % cashierOperators.Count];
                    var custodianUserId = custodian.UserId!.Value;
                    var startedAt = SaoPauloLocalToUtc(day, 8, 0, 0);
                    var endedAt = SaoPauloLocalToUtc(day, 18, 0, 0);
                    var submittedAt = SaoPauloLocalToUtc(day, 18, 10, 0);
                    var approvedAt = SaoPauloLocalToUtc(day, 18, 30, 0);

                    DailyCloseStatus closeStatus;
                    if (!isOpenMonth)
                    {
                        closeStatus = DailyCloseStatus.Approved;
                    }
                    else if (isLastDay && c == 0)
                    {
                        closeStatus = DailyCloseStatus.Draft;
                        sampleOpenCloseId = sessionId;
                    }
                    else if (isLastDay && c == 1)
                    {
                        closeStatus = DailyCloseStatus.Rejected;
                    }
                    else if (isLastDay || (isSecondLastDay && c >= 2))
                    {
                        closeStatus = DailyCloseStatus.Submitted;
                    }
                    else
                    {
                        closeStatus = DailyCloseStatus.Approved;
                    }

                    if (sampleCloseId == Guid.Empty && !isOpenMonth && mi == months.Count - 2 && c == 0)
                        sampleCloseId = sessionId;

                    var openingId = DeterministicIds.New(seed, "session-opening", b, c, seq);
                    var prevClose = previousSessionId[c];
                    var openSourceKind = prevClose == Guid.Empty ? SessionOpeningSourceKind.OpeningCount : SessionOpeningSourceKind.PreviousSession;
                    var openSourceId = prevClose == Guid.Empty ? initialOpeningIds[c] : prevClose;

                    mOpenings.Add(new SessionOpeningRow(
                        openingId, branchId, sessionId,
                        (short)SessionOpeningEvidenceKind.IncomingAcknowledgment,
                        (short)openSourceKind, openSourceId,
                        custodianUserId, custodian.Id, startedAt));

                    decimal totalOpening = 0m;
                    var openingSnapshot = new decimal[countedProducts.Count];
                    for (var pi = 0; pi < countedProducts.Count; pi++)
                    {
                        var val = previousClosingValues[c][pi];
                        openingSnapshot[pi] = val;
                        totalOpening += val;
                        mOpeningItems.Add(new SessionOpeningItemRow(
                            DeterministicIds.New(seed, "session-opening-item", b, c, seq, pi),
                            openingId, countedProducts[pi].Id, val, val, startedAt));
                    }

                    decimal totalIn = 0m;
                    decimal totalOut = 0m;
                    var txSeq = 0;

                    void AddTx(
                        Guid id, TransactionType tt, Guid accountId, Guid? sessId, Guid? clientId,
                        decimal value, DateOnly dueDate, TransactionStatus status, TimeOnly time,
                        string desc, Guid? originId = null, TransactionGenerationKind? genKind = null,
                        Guid? genFromId = null)
                    {
                        var dir = DirOf(tt);
                        var created = SaoPauloLocalToUtc(day, time.Hour, time.Minute, time.Second);
                        mTransactions.Add(new TransactionRow(
                            id, dayDate, value, desc, time, tt.Id, tt.CategoryId, (short)dir,
                            accountId, clientId, dueDate.ToDateTime(TimeOnly.MinValue), originId,
                            genKind.HasValue ? (short)genKind.Value : null, genFromId, sessId,
                            custodian.Id, custodianUserId, (short)status,
                            status == TransactionStatus.Cancelled ? created.AddMinutes(5) : null,
                            status == TransactionStatus.Cancelled ? managerUserId : null,
                            status == TransactionStatus.Cancelled ? "Cancelamento sintético operacional" : null,
                            branchId, created));

                        if (sessId == sessionId && status == TransactionStatus.Active)
                        {
                            if (dir == Direction.In) totalIn += value;
                            else totalOut += value;
                        }
                    }

                    // 5a. Close-form field effects: Relatório do terminal (In), Tarifa Bolão (In), Tarifa Especial (In when draw active)
                    var terminalReportVal = Math.Round(3500m + rng.Next(0, 4500) + rng.Next(0, 100) / 100m, 2);
                    var trTxId = DeterministicIds.New(seed, "tx-term-report", b, c, seq);
                    AddTx(trTxId, ttTerminalReportIn, terminalAccounts[c].Id, sessionId, null, terminalReportVal, day,
                        TransactionStatus.Active, new TimeOnly(17, 45), "Relatório do terminal",
                        genKind: TransactionGenerationKind.SessionTerminalReport);
                    var trEffId = DeterministicIds.New(seed, "sfe-tr", b, c, seq);
                    mFieldEffects.Add(new SessionFieldEffectRow(trEffId, branchId, sessionId, (short)SessionCloseField.TerminalReport, terminalReportVal, 1, trTxId, endedAt));
                    mFieldRevisions.Add(new SessionFieldEffectRevRow(DeterministicIds.New(seed, "sfer-tr", b, c, seq), trEffId, 1, 0m, terminalReportVal, trTxId, (short)SessionFieldEffectOrigin.Save, custodianUserId, endedAt));

                    var bolaoVal = Math.Round(120m + rng.Next(0, 380) + rng.Next(0, 100) / 100m, 2);
                    var bolaoTxId = DeterministicIds.New(seed, "tx-bolao", b, c, seq);
                    AddTx(bolaoTxId, ttBolaoFee, terminalAccounts[c].Id, sessionId, null, bolaoVal, day,
                        TransactionStatus.Active, new TimeOnly(17, 46), "Tarifa Bolão",
                        genKind: TransactionGenerationKind.SessionBolaoFee);
                    var bolaoEffId = DeterministicIds.New(seed, "sfe-bolao", b, c, seq);
                    mFieldEffects.Add(new SessionFieldEffectRow(bolaoEffId, branchId, sessionId, (short)SessionCloseField.BolaoFee, bolaoVal, 1, bolaoTxId, endedAt));
                    mFieldRevisions.Add(new SessionFieldEffectRevRow(DeterministicIds.New(seed, "sfer-bolao", b, c, seq), bolaoEffId, 1, 0m, bolaoVal, bolaoTxId, (short)SessionFieldEffectOrigin.Save, custodianUserId, endedAt));

                    Guid? specialTxId = null;
                    decimal specialVal = 0m;
                    var hasDraw = specialDraws.Any(d => day >= DateOnly.FromDateTime(d.PeriodFrom) && day <= DateOnly.FromDateTime(d.PeriodTo));
                    if (hasDraw && (c == 0 || c == 1))
                    {
                        specialVal = Math.Round(40m + rng.Next(0, 120) + rng.Next(0, 100) / 100m, 2);
                        specialTxId = DeterministicIds.New(seed, "tx-special", b, c, seq);
                        AddTx(specialTxId.Value, ttSpecialFee, terminalAccounts[c].Id, sessionId, null, specialVal, day,
                            TransactionStatus.Active, new TimeOnly(17, 47), "Tarifa Especial",
                            genKind: TransactionGenerationKind.SessionSpecialFee);
                        var spEffId = DeterministicIds.New(seed, "sfe-special", b, c, seq);
                        mFieldEffects.Add(new SessionFieldEffectRow(spEffId, branchId, sessionId, (short)SessionCloseField.SpecialFee, specialVal, 1, specialTxId.Value, endedAt));
                        mFieldRevisions.Add(new SessionFieldEffectRevRow(DeterministicIds.New(seed, "sfer-special", b, c, seq), spEffId, 1, 0m, specialVal, specialTxId.Value, (short)SessionFieldEffectOrigin.Save, custodianUserId, endedAt));
                        if (closeStatus != DailyCloseStatus.Draft)
                            monthSpecialFeeEffects.Add((spEffId, sessionId, day, specialVal));
                    }

                    // 5b. Safe deposit (1 per cashbox per day: Depósito Dinheiro Out + Cofre In + CustodyTransfer)
                    var safeVal = Math.Round(800m + rng.Next(0, 1500), 2);
                    var safeOutId = DeterministicIds.New(seed, "tx-safe-out", b, c, seq);
                    var safeInId = DeterministicIds.New(seed, "tx-safe-in", b, c, seq);
                    AddTx(safeOutId, ttSafeOut, terminalAccounts[c].Id, sessionId, null, safeVal, day.AddDays(1),
                        TransactionStatus.Active, new TimeOnly(15, 30), "Sangria para o cofre");
                    AddTx(safeInId, ttSafeIn, safeAccount.Id, null, null, safeVal, day,
                        TransactionStatus.Active, new TimeOnly(15, 30), "Entrada no cofre",
                        genKind: TransactionGenerationKind.SafeCashDeposit, genFromId: safeOutId);
                    mCustodyTransfers.Add(new CustodyTransferRow(
                        DeterministicIds.New(seed, "custody-transfer", b, c, seq),
                        branchId, (short)CustodyTransferAssetKind.Cash, safeVal,
                        terminalAccounts[c].Id, safeAccount.Id, sessionId, safeOutId, safeInId,
                        custodianUserId, SaoPauloLocalToUtc(day, 15, 30)));

                    // 5c. Remaining transactions (~32-34 per cashbox/day -> ~150/shop/day)
                    var remainingTx = txPerCashboxTarget - 5;
                    for (var k = 0; k < remainingTx; k++)
                    {
                        txSeq++;
                        var minuteOffset = 10 + (k * 15) % 540;
                        var txTime = new TimeOnly(8, 0).AddMinutes(minuteOffset);
                        var roll = rng.Next(100);
                        var txId = DeterministicIds.New(seed, "tx", b, c, seq, txSeq);
                        if (sampleTxId == Guid.Empty && !isOpenMonth && mi == months.Count - 2 && c == 0 && k == 0)
                            sampleTxId = txId;

                        var isDraft = closeStatus == DailyCloseStatus.Draft && k == remainingTx - 1;
                        var isCancelled = !isDraft && roll >= 98;
                        var status = isDraft ? TransactionStatus.Draft : isCancelled ? TransactionStatus.Cancelled : TransactionStatus.Active;

                        if (roll < 22)
                        {
                            // Card sale (credit or debit)
                            var isCredit = roll < 11;
                            var tt = isCredit ? ttCredit : ttDebit;
                            var val = Math.Round(25m + rng.Next(0, 350) + rng.Next(0, 100) / 100m, 2);
                            var due = AddBusinessDays(day, isCredit ? 2 : 1, holidayDates);
                            AddTx(txId, tt, terminalAccounts[c].Id, sessionId, null, val, due, status, txTime,
                                isCredit ? "Venda cartão crédito" : "Venda cartão débito");
                            if (status == TransactionStatus.Active)
                            {
                                if (isCredit) monthCreditReceivables.Add((txId, day, val));
                                else monthDebitReceivables.Add((txId, day, val));
                            }
                        }
                        else if (roll < 36)
                        {
                            // Fiado sale or repayment
                            var isSale = roll < 29 || recentDebtClients.Count == 0;
                            if (isSale)
                            {
                                // Concentrate 70% of activity on 600 regular clients, 30% across all 2,000 clients
                                var clientIdx = rng.Next(100) < 70
                                    ? rng.Next(Math.Min(600, clientIds.Length))
                                    : rng.Next(clientIds.Length);
                                var clientId = clientIds[clientIdx];
                                var val = Math.Round(30m + rng.Next(0, 220) + rng.Next(0, 100) / 100m, 2);
                                var counterpartId = DeterministicIds.New(seed, "tx-fiado-cp", b, c, seq, txSeq);
                                AddTx(txId, ttClienteOut, tabAccounts[c].Id, null, clientId, val, day, status, txTime, "Venda fiado balcão");
                                AddTx(counterpartId, ttFiadoSaleCounterpart, terminalAccounts[c].Id, sessionId, clientId, val, day, status, txTime,
                                    "Contrapartida venda fiado", genKind: TransactionGenerationKind.FiadoSale, genFromId: txId);
                                if (status == TransactionStatus.Active && recentDebtClients.Count < 800)
                                    recentDebtClients.Enqueue((clientId, val, c));
                            }
                            else
                            {
                                var debt = recentDebtClients.Dequeue();
                                // Occasionally slightly overpay to create a handful of realistic client credit balances
                                var overpay = (txSeq % 47 == 0) ? 15.00m : 0m;
                                var payVal = Math.Round(debt.Amount * (rng.Next(100) < 80 ? 1.0m : 0.5m) + overpay, 2);
                                var isCash = (txSeq % 2 == 0);
                                var payTt = isCash ? ttFiadoPayCash : ttFiadoPayPix;
                                AddTx(txId, payTt, tabAccounts[c].Id, null, debt.ClientId, payVal, day, status, txTime,
                                    isCash ? "Recebimento fiado dinheiro" : "Recebimento fiado PIX");
                                if (isCash)
                                {
                                    var cpId = DeterministicIds.New(seed, "tx-fiado-pay-cp", b, c, seq, txSeq);
                                    AddTx(cpId, ttFiadoPayCashCounterpart, terminalAccounts[c].Id, sessionId, debt.ClientId, payVal, day, status, txTime,
                                        "Entrada dinheiro fiado", genKind: TransactionGenerationKind.FiadoCashRepayment, genFromId: txId);
                                }
                            }
                        }
                        else if (roll < 41 && !isDraft && !isCancelled)
                        {
                            // Cheque: single cheque or 3-4 installment plan
                            var isPlan = (txSeq % 2 == 0);
                            var clientId = clientIds[rng.Next(Math.Min(400, clientIds.Length))];
                            if (isPlan)
                            {
                                var count = 3 + (txSeq % 2); // 3 or 4 installments
                                var total = Math.Round(300m + rng.Next(0, 900), 2);
                                var basePart = Math.Round(total / count, 2, MidpointRounding.AwayFromZero);
                                var originId = txId;
                                if (sampleChequeOriginId == Guid.Empty && mi >= months.Count - 3)
                                    sampleChequeOriginId = originId;

                                for (var inst = 0; inst < count; inst++)
                                {
                                    var instId = inst == 0 ? originId : DeterministicIds.New(seed, "tx-chq-inst", b, c, seq, txSeq * 10 + inst);
                                    var instVal = inst == count - 1 ? total - basePart * (count - 1) : basePart;
                                    var due = day.AddMonths(inst + 1);
                                    AddTx(instId, ttCheque, terminalAccounts[c].Id, sessionId, clientId, instVal, due,
                                        TransactionStatus.Active, txTime, $"Cheque pré-datado {inst + 1}/{count}", originId: originId);
                                    monthChequeReceivables.Add((instId, day, due, instVal, clientId, c));
                                    if (sampleChequeTxId == Guid.Empty && mi >= months.Count - 2)
                                        sampleChequeTxId = instId;
                                }
                            }
                            else
                            {
                                var val = Math.Round(100m + rng.Next(0, 500), 2);
                                var due = day.AddDays(15 + rng.Next(0, 30));
                                AddTx(txId, ttCheque, terminalAccounts[c].Id, sessionId, clientId, val, due,
                                    TransactionStatus.Active, txTime, "Cheque avulso");
                                monthChequeReceivables.Add((txId, day, due, val, clientId, c));
                            }
                        }
                        else
                        {
                            // Ordinary cashbox movement (PIX, Telesena, Raspadinha, Pgto Prêmio, Despesa, Sobra)
                            var tt = (roll % 6) switch
                            {
                                0 => ttPix,
                                1 => ttTelesena,
                                2 => ttRaspadinha,
                                3 => ttPgtoPremio,
                                4 => ttSobraBolao,
                                _ => (txSeq % 2 == 0) ? ttDesconto : ttEnergia
                            };
                            var val = Math.Round(15m + rng.Next(0, 320) + rng.Next(0, 100) / 100m, 2);
                            AddTx(txId, tt, terminalAccounts[c].Id, sessionId, null, val, day, status, txTime, $"Movimento {tt.Name}");
                        }
                    }

                    // 5d. Compute closing counts and exact CashVariance
                    var expectedClosing = totalOpening + totalIn - totalOut;
                    // Realistic variance: 75% zero, 25% small +/- R$ 1..15
                    decimal variance = rng.Next(100) < 75
                        ? 0m
                        : Math.Round((rng.Next(-15, 16)) + (rng.Next(0, 2) * 0.50m), 2);
                    var targetClosing = expectedClosing + variance;
                    if (targetClosing < 1000m)
                    {
                        // Ensure non-negative realistic drawer cash; top up Dinheiro via variance=0 if needed
                        targetClosing = Math.Max(1000m, expectedClosing);
                        variance = targetClosing - expectedClosing;
                    }

                    // Split targetClosing across counted products (keep non-cash steady, remainder in Dinheiro)
                    var closingSnapshot = new decimal[countedProducts.Count];
                    decimal nonCashSum = 0m;
                    var cashIdx = -1;
                    for (var pi = 0; pi < countedProducts.Count; pi++)
                    {
                        if (countedProducts[pi].Name == "Dinheiro")
                        {
                            cashIdx = pi;
                            continue;
                        }
                        var v = Math.Round(150m + (pi * 35m) + rng.Next(0, 80), 2);
                        closingSnapshot[pi] = v;
                        nonCashSum += v;
                    }
                    if (targetClosing - nonCashSum < 50m)
                    {
                        for (var pi = 0; pi < countedProducts.Count; pi++)
                            if (pi != cashIdx) closingSnapshot[pi] = 20m;
                        nonCashSum = 20m * (countedProducts.Count - 1);
                    }
                    closingSnapshot[cashIdx] = targetClosing - nonCashSum;
                    var totalClosing = closingSnapshot.Sum();
                    var exactVariance = CashVarianceFormula.Calculate(totalClosing, totalOpening, totalIn, totalOut);

                    var attemptId = DeterministicIds.New(seed, "attempt", b, c, seq);
                    var confirmToken = DeterministicIds.New(seed, "confirm-tok", b, c, seq);
                    var isSubmittedOrLater = closeStatus != DailyCloseStatus.Draft;

                    mCloses.Add(new DailyCloseRow(
                        sessionId, dayDate, (short)closeStatus, terminalAccounts[c].Id,
                        custodianUserId, custodianUserId, custodian.Id,
                        isSubmittedOrLater ? custodianUserId : null,
                        isSubmittedOrLater ? custodian.Id : null,
                        isSubmittedOrLater ? submittedAt : null,
                        closeStatus == DailyCloseStatus.Approved ? approvedAt : null,
                        closeStatus == DailyCloseStatus.Approved ? managerUserId : null,
                        closeStatus == DailyCloseStatus.Rejected ? "Conferir contagem de dinheiro" : null,
                        endedAt, branchId, (short)SessionMappingState.Ready, (short)SessionOrigin.Started,
                        (short)SessionCustodyState.Finished, custodian.Id, custodianUserId, terminals[c].Id,
                        seq, startedAt, endedAt,
                        txSeq, 1, 0, confirmToken,
                        isSubmittedOrLater ? 1 : 0,
                        isSubmittedOrLater ? attemptId : null,
                        startedAt));

                    // Save DailyCloseItems (counted products + Diferença Caixa when non-Draft)
                    for (var pi = 0; pi < countedProducts.Count; pi++)
                    {
                        mCloseItems.Add(new DailyCloseItemRow(
                            DeterministicIds.New(seed, "dci", b, c, seq, pi),
                            closingSnapshot[pi], sessionId, countedProducts[pi].Id, endedAt));
                    }
                    if (isSubmittedOrLater)
                    {
                        mCloseItems.Add(new DailyCloseItemRow(
                            DeterministicIds.New(seed, "dci-var", b, c, seq),
                            exactVariance, sessionId, varianceProduct.Id, submittedAt));

                        mAttempts.Add(new SessionCountAttemptRow(
                            attemptId, branchId, sessionId, 1, confirmToken,
                            (short)SessionCountAttemptKind.Initial, 1, txSeq, 0,
                            totalOpening, totalIn, totalOut, expectedClosing, totalClosing, exactVariance,
                            custodianUserId, custodian.Name, custodian.Id, $"seed-conferir-{b}-{c}-{seq}", submittedAt));

                        for (var pi = 0; pi < countedProducts.Count; pi++)
                        {
                            mAttemptItems.Add(new SessionCountAttemptItemRow(
                                DeterministicIds.New(seed, "scai", b, c, seq, pi),
                                attemptId, countedProducts[pi].Id, openingSnapshot[pi], closingSnapshot[pi], submittedAt));
                        }

                        // Commission fee postings for official sessions
                        mFeePostings.Add(new FeePostingRow(
                            DeterministicIds.New(seed, "cfp-bolao", b, c, seq),
                            branchId, custodian.Id, sessionId, attemptId, bolaoTxId,
                            (short)CommissionBasisComponent.BolaoServiceFee, dayDate, dayDate,
                            bolaoVal, 1, (short)ClassificationProvenance.Posting, submittedAt));

                        if (specialTxId.HasValue)
                        {
                            mFeePostings.Add(new FeePostingRow(
                                DeterministicIds.New(seed, "cfp-special", b, c, seq),
                                branchId, custodian.Id, sessionId, attemptId, specialTxId.Value,
                                (short)CommissionBasisComponent.SpecialDrawServiceFee, dayDate, dayDate,
                                specialVal, 1, (short)ClassificationProvenance.Posting, submittedAt));
                        }
                    }

                    mEvents.Add(new SessionEventRow(
                        DeterministicIds.New(seed, "sev-start", b, c, seq),
                        branchId, sessionId, (short)SessionEventKind.SessionStarted,
                        custodianUserId, custodian.Name, null, null, null, startedAt));

                    if (closeStatus == DailyCloseStatus.Rejected)
                    {
                        mReviewEvents.Add(new DailyCloseReviewEventRow(
                            DeterministicIds.New(seed, "dcre", b, c, seq),
                            branchId, sessionId, (short)DailyCloseReviewEventType.Rejected,
                            approvedAt, managerUserId, users[1].Name, operators[1].Id, operators[1].Name,
                            "Conferir contagem de dinheiro", (short)DailyCloseStatus.Submitted, (short)DailyCloseStatus.Rejected));
                    }

                    previousSessionId[c] = sessionId;
                    previousClosingValues[c] = closingSnapshot;
                }
            }

            // Flush month's core operational data in one fast binary COPY transaction!
            await using (var tx = await conn.BeginTransactionAsync(ct))
            {
                await CopyDailyClosesAsync(conn, mCloses, ct);
                await CopySessionOpeningsAsync(conn, mOpenings, ct);
                await CopySessionOpeningItemsAsync(conn, mOpeningItems, ct);
                await CopyTransactionsAsync(conn, mTransactions, ct);
                await CopyDailyCloseItemsAsync(conn, mCloseItems, ct);
                await CopySessionCountAttemptsAsync(conn, mAttempts, ct);
                await CopySessionCountAttemptItemsAsync(conn, mAttemptItems, ct);
                // Link SubmittedAttemptId on DailyCloses now that SessionCountAttempts exist.
                await using (var linkCmd = new NpgsqlCommand(
                    """
                    UPDATE "DailyCloses" d
                    SET "SubmittedAttemptId" = a."Id"
                    FROM "SessionCountAttempts" a
                    WHERE a."SessionId" = d."Id"
                      AND d."BranchId" = @branchId
                      AND d."SubmittedAttemptId" IS NULL
                      AND d."Status" <> 0
                    """, conn, tx))
                {
                    linkCmd.Parameters.AddWithValue("branchId", branchId);
                    await linkCmd.ExecuteNonQueryAsync(ct);
                }
                await CopySessionFieldEffectsAsync(conn, mFieldEffects, ct);
                await CopySessionFieldEffectRevisionsAsync(conn, mFieldRevisions, ct);
                await CopyFeePostingsAsync(conn, mFeePostings, ct);
                await CopyCustodyTransfersAsync(conn, mCustodyTransfers, ct);
                await CopySessionEventsAsync(conn, mEvents, ct);
                await CopyReviewEventsAsync(conn, mReviewEvents, ct);
                await CopyTimeEntriesAsync(conn, mTimeEntries, ct);
                await CopyTimeSegmentsAsync(conn, mTimeSegments, ct);

                await tx.CommitAsync(ct);
            }

            // 6. Card Settlement Batches, Cheque Settlement Events, Bank Receipts & Monthly Bank Statement Reconciliation
            var monthEndDay = monthDays[^1];
            var monthEndDate = monthEndDay.ToDateTime(TimeOnly.MinValue);
            var monthStartDate = monthDays[0].ToDateTime(TimeOnly.MinValue);

            var mReceipts = new List<BankReceiptRow>();
            var mCardBatches = new List<CardBatchRow>();
            var mSettlementEvents = new List<SettlementEventRow>();
            var mConvTransactions = new List<TransactionRow>();
            var mStatementLines = new List<StatementLineRow>();
            var mProposals = new List<MatchProposalRow>();
            var mMatches = new List<StatementMatchRow>();
            var confirmedReceiptIds = new List<Guid>();

            // Leave the last 8 business days of the open month unsettled/pending so upcoming-settlements & open-cheques are rich!
            var settleCutoff = isOpenMonth ? monthDays[Math.Max(0, monthDays.Count - 9)] : monthEndDay;

            // 6a. Card batches (group by 5-day windows per provider)
            void BuildCardBatches(
                List<(Guid TxId, DateOnly Date, decimal Value)> items,
                CardProvider provider,
                SettlementInstrument instrument,
                decimal feeRate,
                string tag)
            {
                var eligible = items.Where(x => x.Date <= settleCutoff).ToList();
                var chunks = eligible.Chunk(25).ToList();
                for (var ci = 0; ci < chunks.Count; ci++)
                {
                    var chunk = chunks[ci];
                    var gross = chunk.Sum(x => x.Value);
                    var fee = Math.Round(gross * feeRate, 2, MidpointRounding.AwayFromZero);
                    if (fee >= gross) fee = 0m;
                    var net = gross - fee;
                    var occurredOn = chunk.Max(x => x.Date);
                    var postedOn = AddBusinessDays(occurredOn, provider.DelayDays, holidayDates);
                    if (postedOn > lastDay) postedOn = lastDay;
                    if (postedOn < occurredOn) postedOn = occurredOn;

                    var receiptId = DeterministicIds.New(seed, $"rcpt-{tag}", b, mi, ci);
                    if (sampleCardBatchReceiptId == Guid.Empty && !isOpenMonth && mi == months.Count - 2)
                        sampleCardBatchReceiptId = receiptId;

                    var batchId = DeterministicIds.New(seed, $"batch-{tag}", b, mi, ci);
                    var created = SaoPauloLocalToUtc(postedOn, 10, 0);

                    mReceipts.Add(new BankReceiptRow(
                        receiptId, branchId, bankAccount.Id, (short)BankReceiptSourceKind.ProviderSettlement,
                        (short)BankReceiptStatus.Pending, occurredOn.ToDateTime(TimeOnly.MinValue),
                        postedOn.ToDateTime(TimeOnly.MinValue), net, $"Lote {provider.Name} {mi + 1}-{ci + 1}",
                        managerUserId, created));

                    mCardBatches.Add(new CardBatchRow(
                        batchId, branchId, provider.Id, $"LOTE-{tag.ToUpperInvariant()}-B{b + 1}-M{mi + 1:D2}-{ci + 1:D2}",
                        receiptId, provider.Name, provider.Brand, postedOn.ToDateTime(TimeOnly.MinValue),
                        gross, fee, $"Taxa contratual {feeRate * 100:F2}%", "extrato-adquirente-sintetico",
                        true, net, (short)FinancialClass.OperatingExpenseAndLoss, managerUserId, created));

                    foreach (var item in chunk)
                    {
                        mSettlementEvents.Add(new SettlementEventRow(
                            DeterministicIds.New(seed, $"se-card-{tag}", b, mi, ci, item.TxId.GetHashCode()),
                            branchId, item.TxId, 1, null, (short)SettlementEventKind.ProviderSettled,
                            item.Value, -item.Value, occurredOn.ToDateTime(TimeOnly.MinValue),
                            postedOn.ToDateTime(TimeOnly.MinValue), (short)SettlementEventProvenance.Command,
                            (short)SettlementMigrationIssue.None, (short)instrument,
                            receiptId, null, null, null, null, null, null, null, managerUserId, created));
                    }

                    // Reconcile into bank statement for closed months (and early open month)
                    if (!isOpenMonth || postedOn <= settleCutoff)
                    {
                        var lineId = DeterministicIds.New(seed, $"bsl-{tag}", b, mi, ci);
                        var propId = DeterministicIds.New(seed, $"bmp-{tag}", b, mi, ci);
                        var matchId = DeterministicIds.New(seed, $"bsm-{tag}", b, mi, ci);
                        var bankFitId = $"FIT-CARD-{tag.ToUpperInvariant()}-B{b + 1}-M{mi + 1:D2}-{ci + 1:D3}";
                        var fp = DeterministicIds.Sha256Hex($"{bankFitId}|{net}|{postedOn:yyyy-MM-dd}");

                        mStatementLines.Add(new StatementLineRow(
                            lineId, branchId, bankAccount.Id, bankFitId, fp,
                            postedOn.ToDateTime(TimeOnly.MinValue), net, "CREDIT",
                            $"CRED {provider.Name}", $"Lote {ci + 1}", $"<STMTTRN><FITID>{bankFitId}</FITID></STMTTRN>", created));

                        mProposals.Add(new MatchProposalRow(
                            propId, branchId, bankAccount.Id, lineId, 1, receiptId, 1, fp, net, managerUserId, created));
                        mMatches.Add(new StatementMatchRow(
                            matchId, branchId, propId, lineId, receiptId, net, postedOn.ToDateTime(TimeOnly.MinValue), managerUserId, created));
                        confirmedReceiptIds.Add(receiptId);
                    }
                }
            }

            BuildCardBatches(monthCreditReceivables, creditProvider, SettlementInstrument.CreditCard, 0.025m, "cred");
            BuildCardBatches(monthDebitReceivables, debitProvider, SettlementInstrument.DebitCard, 0.012m, "deb");

            // 6b. Cheque deposits, returns, re-presentations and fiado conversions
            var chqIdx = 0;
            foreach (var chq in monthChequeReceivables)
            {
                chqIdx++;
                // Leave recent cheques (due after settleCutoff, or 15% of recent-3-month cheques) open for aging/upcoming tests
                var keepOpen = isOpenMonth || (mi >= months.Count - 3 && chqIdx % 4 == 0);
                if (keepOpen) continue;

                var depDate = chq.DueDate <= lastDay ? chq.DueDate : lastDay;
                if (depDate < chq.Date) depDate = chq.Date;
                var created = SaoPauloLocalToUtc(depDate, 14, 0);

                var receiptId = DeterministicIds.New(seed, "rcpt-chq", b, mi, chqIdx);
                var depEventId = DeterministicIds.New(seed, "se-chq-dep", b, mi, chqIdx);

                mReceipts.Add(new BankReceiptRow(
                    receiptId, branchId, bankAccount.Id, (short)BankReceiptSourceKind.ChequeDeposit,
                    (short)BankReceiptStatus.Pending, depDate.ToDateTime(TimeOnly.MinValue),
                    depDate.ToDateTime(TimeOnly.MinValue), chq.Value, $"Depósito cheque #{chqIdx}",
                    managerUserId, created));

                mSettlementEvents.Add(new SettlementEventRow(
                    depEventId, branchId, chq.TxId, 1, null, (short)SettlementEventKind.ChequeDeposited,
                    chq.Value, -chq.Value, depDate.ToDateTime(TimeOnly.MinValue),
                    depDate.ToDateTime(TimeOnly.MinValue), (short)SettlementEventProvenance.Command,
                    (short)SettlementMigrationIssue.None, (short)SettlementInstrument.Cheque,
                    receiptId, null, null, null, null, null, null, null, managerUserId, created));

                // 5% returned and converted to fiado (when client is present and not already on lastDay)
                if (chqIdx % 20 == 0 && chq.ClientId.HasValue && depDate.AddDays(3) <= lastDay)
                {
                    var retDate = depDate.AddDays(2);
                    var convDate = depDate.AddDays(3);
                    var retEventId = DeterministicIds.New(seed, "se-chq-ret", b, mi, chqIdx);
                    var convTxId = DeterministicIds.New(seed, "tx-chq-conv", b, mi, chqIdx);
                    var convEventId = DeterministicIds.New(seed, "se-chq-conv", b, mi, chqIdx);

                    mSettlementEvents.Add(new SettlementEventRow(
                        retEventId, branchId, chq.TxId, 2, depEventId, (short)SettlementEventKind.ChequeReturned,
                        chq.Value, chq.Value, retDate.ToDateTime(TimeOnly.MinValue),
                        retDate.ToDateTime(TimeOnly.MinValue), (short)SettlementEventProvenance.Command,
                        (short)SettlementMigrationIssue.None, (short)SettlementInstrument.Cheque,
                        null, depEventId, null, null, chq.ClientId.Value, retDate.AddDays(5).ToDateTime(TimeOnly.MinValue),
                        "Alínea 11", null, managerUserId, SaoPauloLocalToUtc(retDate, 11, 0)));

                    mConvTransactions.Add(new TransactionRow(
                        convTxId, convDate.ToDateTime(TimeOnly.MinValue), chq.Value, "Cheque devolvido convertido em fiado",
                        new TimeOnly(11, 30), ttChequeFiadoConv.Id, ttChequeFiadoConv.CategoryId, (short)Direction.Out,
                        tabAccounts[chq.CashboxIdx].Id, chq.ClientId.Value, convDate.ToDateTime(TimeOnly.MinValue),
                        null, (short)TransactionGenerationKind.ChequeFiadoConversion, chq.TxId, null,
                        operators[1].Id, managerUserId, (short)TransactionStatus.Active, null, null, null,
                        branchId, SaoPauloLocalToUtc(convDate, 11, 30)));

                    mSettlementEvents.Add(new SettlementEventRow(
                        convEventId, branchId, chq.TxId, 3, retEventId, (short)SettlementEventKind.ChequeConvertedToFiado,
                        chq.Value, -chq.Value, convDate.ToDateTime(TimeOnly.MinValue),
                        convDate.ToDateTime(TimeOnly.MinValue), (short)SettlementEventProvenance.Command,
                        (short)SettlementMigrationIssue.None, (short)SettlementInstrument.Cheque,
                        null, null, null, null, chq.ClientId.Value, null, null, convTxId, managerUserId,
                        SaoPauloLocalToUtc(convDate, 11, 30)));
                }
                else
                {
                    // Reconcile cheque deposit on bank statement
                    var lineId = DeterministicIds.New(seed, "bsl-chq", b, mi, chqIdx);
                    var propId = DeterministicIds.New(seed, "bmp-chq", b, mi, chqIdx);
                    var matchId = DeterministicIds.New(seed, "bsm-chq", b, mi, chqIdx);
                    var bankFitId = $"FIT-CHQ-B{b + 1}-M{mi + 1:D2}-{chqIdx:D4}";
                    var fp = DeterministicIds.Sha256Hex($"{bankFitId}|{chq.Value}|{depDate:yyyy-MM-dd}");

                    mStatementLines.Add(new StatementLineRow(
                        lineId, branchId, bankAccount.Id, bankFitId, fp,
                        depDate.ToDateTime(TimeOnly.MinValue), chq.Value, "CREDIT",
                        "COMPENSACAO CHEQUE", $"Cheque #{chqIdx}", $"<STMTTRN><FITID>{bankFitId}</FITID></STMTTRN>", created));

                    mProposals.Add(new MatchProposalRow(
                        propId, branchId, bankAccount.Id, lineId, 1, receiptId, 1, fp, chq.Value, managerUserId, created));
                    mMatches.Add(new StatementMatchRow(
                        matchId, branchId, propId, lineId, receiptId, chq.Value, depDate.ToDateTime(TimeOnly.MinValue), managerUserId, created));
                    confirmedReceiptIds.Add(receiptId);
                }
            }

            // Persist banking & settlement events for the month
            if (mReceipts.Count > 0)
            {
                await using var tx = await conn.BeginTransactionAsync(ct);
                if (mConvTransactions.Count > 0)
                    await CopyTransactionsAsync(conn, mConvTransactions, ct);
                await CopyBankReceiptsAsync(conn, mReceipts, ct);
                await CopyCardBatchesAsync(conn, mCardBatches, ct);
                await CopySettlementEventsAsync(conn, mSettlementEvents, ct);
                await tx.CommitAsync(ct);
            }

            if (mStatementLines.Count > 0)
            {
                var importId = DeterministicIds.New(seed, "bsi", b, mi);
                if (sampleBankImportId == Guid.Empty && !isOpenMonth && mi == months.Count - 2)
                    sampleBankImportId = importId;

                var importFrom = mStatementLines.Min(l => l.PostedOn);
                var importTo = mStatementLines.Max(l => l.PostedOn);
                var importFp = DeterministicIds.Sha256Hex($"OFX-B{b + 1}-{monthYear:D4}-{monthNum:D2}");
                var importBytes = Encoding.UTF8.GetBytes($"OFXHEADER:100\nDATA:OFXSGML\n<ACCTID>{statementBinding.AccountIdentity}</ACCTID>\n");

                await using var tx = await conn.BeginTransactionAsync(ct);
                await using (var impCmd = new NpgsqlCommand(
                    """
                    INSERT INTO "BankStatementImports" ("Id", "AccountBindingId", "BranchId", "BankAccountId", "Fingerprint", "Original", "From", "To", "CreatedByUserId", "CreatedAt", "Active")
                    VALUES (@id, @bindingId, @branchId, @bankId, @fp, @orig, @from, @to, @userId, @createdAt, true)
                    """, conn, tx))
                {
                    impCmd.Parameters.AddWithValue("id", importId);
                    impCmd.Parameters.AddWithValue("bindingId", statementBinding.Id);
                    impCmd.Parameters.AddWithValue("branchId", branchId);
                    impCmd.Parameters.AddWithValue("bankId", bankAccount.Id);
                    impCmd.Parameters.AddWithValue("fp", importFp);
                    impCmd.Parameters.AddWithValue("orig", importBytes);
                    impCmd.Parameters.AddWithValue("from", importFrom);
                    impCmd.Parameters.AddWithValue("to", importTo);
                    impCmd.Parameters.AddWithValue("userId", managerUserId);
                    impCmd.Parameters.AddWithValue("createdAt", SaoPauloLocalToUtc(monthEndDay, 19, 0));
                    await impCmd.ExecuteNonQueryAsync(ct);
                }
                await CopyStatementLinesAsync(conn, mStatementLines, ct);
                await CopyStatementImportLinesAsync(conn, importId, mStatementLines, ct);
                await CopyMatchProposalsAsync(conn, mProposals, ct);
                // Confirm receipts and insert matches inside the same transaction so deferred confirmation triggers see both.
                await using (var confCmd = new NpgsqlCommand(
                    """UPDATE "BankReceipts" SET "Status" = 2 WHERE "Id" = ANY(@ids)""", conn, tx))
                {
                    confCmd.Parameters.AddWithValue("ids", confirmedReceiptIds.ToArray());
                    await confCmd.ExecuteNonQueryAsync(ct);
                }
                await CopyStatementMatchesAsync(conn, mMatches, ct);
                await tx.CommitAsync(ct);
            }

            // 7. Monthly People Records (PayItems, CommissionSources, HourBank adjustments, SpecialDrawAllocations)
            var sourceMonthDate = new DateTime(monthYear, monthNum, 1);
            var payPostDate = monthEndDate;
            await using (var db = new ServerDbContext(dbOptions))
            {
                var salaryCat = payCategories[0];
                var vtCat = payCategories[1];
                var valeCat = payCategories[4];

                for (var oi = 0; oi < activeOperators.Count; oi++)
                {
                    var op = activeOperators[oi];
                    var salary = oi == 0 ? 4500m : oi <= 2 ? 3200m : 2100m;
                    db.EmployeePayItems.Add(new EmployeePayItem
                    {
                        Id = DeterministicIds.New(seed, "pay-sal", b, mi, oi),
                        BranchId = branchId,
                        ActorUserId = adminUserId,
                        PostedOn = payPostDate,
                        Reason = $"Salário {monthNum:D2}/{monthYear}",
                        Evidence = $"folha-{monthYear}-{monthNum:D2}",
                        OperatorId = op.Id,
                        CategoryId = salaryCat.Id,
                        CategoryName = salaryCat.Name,
                        SourceMonth = sourceMonthDate,
                        SourceDate = monthEndDate,
                        Amount = salary,
                        Kind = PayItemKind.Addition,
                        SignedContribution = salary,
                        CreatedAt = SaoPauloLocalToUtc(monthEndDay, 18, 45),
                        Active = true
                    });

                    db.EmployeePayItems.Add(new EmployeePayItem
                    {
                        Id = DeterministicIds.New(seed, "pay-vt", b, mi, oi),
                        BranchId = branchId,
                        ActorUserId = adminUserId,
                        PostedOn = payPostDate,
                        Reason = $"VT/VA {monthNum:D2}/{monthYear}",
                        Evidence = $"beneficio-{monthYear}-{monthNum:D2}",
                        OperatorId = op.Id,
                        CategoryId = vtCat.Id,
                        CategoryName = vtCat.Name,
                        SourceMonth = sourceMonthDate,
                        SourceDate = monthEndDate,
                        Amount = 420.00m,
                        Kind = PayItemKind.Addition,
                        SignedContribution = 420.00m,
                        CreatedAt = SaoPauloLocalToUtc(monthEndDay, 18, 46),
                        Active = true
                    });

                    if (oi % 3 == 0)
                    {
                        db.EmployeePayItems.Add(new EmployeePayItem
                        {
                            Id = DeterministicIds.New(seed, "pay-vale", b, mi, oi),
                            BranchId = branchId,
                            ActorUserId = adminUserId,
                            PostedOn = payPostDate,
                            Reason = $"Adiantamento salarial {monthNum:D2}/{monthYear}",
                            Evidence = $"recibo-vale-{monthYear}-{monthNum:D2}-{oi}",
                            OperatorId = op.Id,
                            CategoryId = valeCat.Id,
                            CategoryName = valeCat.Name,
                            SourceMonth = sourceMonthDate,
                            SourceDate = monthEndDate,
                            Amount = 300.00m,
                            Kind = PayItemKind.Deduction,
                            DeductionPolicy = "Política interna de adiantamento assinada",
                            SignedContribution = -300.00m,
                            CreatedAt = SaoPauloLocalToUtc(monthEndDay, 18, 47),
                            Active = true
                        });
                    }

                    // Quarterly hour bank adjustment/payment
                    if (mi > 0 && mi % 3 == 0 && oi >= 3)
                    {
                        var isPayment = (mi + oi) % 2 == 0;
                        var delta = isPayment ? -2.0000m : 1.5000m;
                        db.HourBankEntries.Add(new HourBankEntry
                        {
                            Id = DeterministicIds.New(seed, "hb-adj", b, mi, oi),
                            BranchId = branchId,
                            ActorUserId = adminUserId,
                            PostedOn = payPostDate,
                            Reason = isPayment ? "Pagamento de horas acumuladas" : "Ajuste aprovado pela gerência",
                            Evidence = $"hb-{monthYear}-{monthNum:D2}-{oi}",
                            OperatorId = op.Id,
                            Kind = isPayment ? HourBankEntryKind.Payment : HourBankEntryKind.Adjustment,
                            SourceDate = monthEndDate,
                            SignedHours = delta,
                            SignedContribution = delta,
                            ExternalIdentity = $"HB-B{b + 1}-M{mi + 1:D2}-O{oi + 1}",
                            CreatedAt = SaoPauloLocalToUtc(monthEndDay, 18, 48),
                            Active = true
                        });
                    }
                }

                // Allocate up to 8 SpecialFee effects per active draw month
                var allocated = 0;
                foreach (var eff in monthSpecialFeeEffects)
                {
                    if (allocated >= 8) break;
                    var matchingDraw = specialDraws.FirstOrDefault(d =>
                        eff.Date >= DateOnly.FromDateTime(d.PeriodFrom) &&
                        eff.Date <= DateOnly.FromDateTime(d.PeriodTo) &&
                        eff.Date >= DateOnly.FromDateTime(d.PostedOn));
                    if (matchingDraw is null) continue;

                    var allocVal = Math.Round(eff.Value * 0.80m, 2, MidpointRounding.AwayFromZero);
                    if (allocVal <= 0m) continue;
                    allocated++;

                    db.SpecialDrawAllocations.Add(new SpecialDrawAllocation
                    {
                        Id = DeterministicIds.New(seed, "sda", b, mi, allocated),
                        BranchId = branchId,
                        ActorUserId = adminUserId,
                        PostedOn = eff.Date.ToDateTime(TimeOnly.MinValue),
                        Reason = $"Alocação {matchingDraw.Name}",
                        Evidence = $"bordero-{matchingDraw.Contest}",
                        DrawId = matchingDraw.Id,
                        SessionId = eff.SessionId,
                        SessionFieldEffectId = eff.EffectId,
                        SourceRevision = 1,
                        SourceValue = eff.Value,
                        SourceDate = eff.Date.ToDateTime(TimeOnly.MinValue),
                        Amount = allocVal,
                        SignedContribution = allocVal,
                        CreatedAt = SaoPauloLocalToUtc(eff.Date, 18, 50),
                        Active = true
                    });
                }

                await db.SaveChangesAsync(ct);
            }
        }

        // 8. Lock all completed months up through lockedThrough (Settings.LockDate).
        await using (var lockCmd = new NpgsqlCommand(
            """UPDATE "Settings" SET "LockDate" = @lockDate WHERE "BranchId" = @branchId""", conn))
        {
            lockCmd.Parameters.AddWithValue("lockDate", lockedThrough.ToDateTime(TimeOnly.MinValue));
            lockCmd.Parameters.AddWithValue("branchId", branchId);
            await lockCmd.ExecuteNonQueryAsync(ct);
        }

        return new SyntheticBranchSummary(
            branchId,
            branchName,
            terminalAccounts.Select(a => a.Id).ToList(),
            tabAccounts.Select(a => a.Id).ToList(),
            safeAccount.Id,
            bankAccount.Id,
            activeOperators.Select(o => o.Id).ToList(),
            clientIds.Take(10).ToList(),
            sampleCloseId != Guid.Empty ? sampleCloseId : previousSessionId[0],
            sampleOpenCloseId != Guid.Empty ? sampleOpenCloseId : previousSessionId[0],
            sampleTxId,
            sampleChequeOriginId,
            sampleChequeTxId,
            sampleCardBatchReceiptId,
            sampleBankImportId,
            sampleTimeEntryId,
            payCategories[0].Id,
            specialDraws[^1].Id,
            firstDay,
            lastDay,
            lockedThrough,
            credentials);
    }

    private static async Task<Dictionary<string, long>> ReadRowCountsAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        var tables = new[]
        {
            "Branches", "Users", "Operators", "Accounts", "Clients",
            "DailyCloses", "DailyCloseItems", "SessionOpenings", "SessionCountAttempts",
            "Transactions", "SessionFieldEffects", "CustodyTransfers",
            "SettlementEvents", "BankReceipts", "CardSettlementBatches",
            "BankStatementImports", "BankStatementLines", "BankStatementMatches",
            "TimeEntries", "TimeEntrySegments",
            "EmployeePayItems", "EmployeeCommissionRules", "EmployeeCommissionFeePostings",
            "HourBankEntries", "SpecialDraws", "SpecialDrawAllocations"
        };
        var counts = new Dictionary<string, long>(StringComparer.Ordinal);
        foreach (var table in tables)
        {
            await using var cmd = new NpgsqlCommand($"""SELECT COUNT(*) FROM "{table}" """, conn);
            counts[table] = Convert.ToInt64(await cmd.ExecuteScalarAsync(ct), CultureInfo.InvariantCulture);
        }
        return counts;
    }

    /// <summary>
    /// Computes a deterministic SHA-256 digest over key business tables, excluding trigger-assigned wall-clock timestamps
    /// (such as ClassifiedAt) and PostgreSQL system columns (xmin), so two runs with the same seed match identically.
    /// </summary>
    public static async Task<string> ComputeCanonicalDigestAsync(NpgsqlConnection conn, CancellationToken ct)
    {
        var queries = new (string Name, string Sql)[]
        {
            ("Branches", """SELECT COUNT(*)::text || '|' || COALESCE(string_agg("Id"::text || ':' || "Name", ',' ORDER BY "Id"), '') FROM "Branches" """),
            ("Clients", """SELECT COUNT(*)::text || '|' || COALESCE(md5(string_agg("Id"::text || ':' || COALESCE("Cpf",''), ',' ORDER BY "Id")), '') FROM "Clients" """),
            ("DailyCloses", """SELECT COUNT(*)::text || '|' || COALESCE(md5(string_agg("Id"::text || ':' || "Date"::text || ':' || "Status"::text || ':' || COALESCE("Sequence",0)::text, ',' ORDER BY "Id")), '') FROM "DailyCloses" """),
            ("DailyCloseItems", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("Value")::text, '0') || '|' || COALESCE(md5(string_agg("Id"::text || ':' || "Value"::text, ',' ORDER BY "Id")), '') FROM "DailyCloseItems" """),
            ("Transactions", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("Value")::text, '0') || '|' || COALESCE(md5(string_agg("Id"::text || ':' || "Date"::text || ':' || "Direction"::text || ':' || "Value"::text || ':' || "Status"::text, ',' ORDER BY "Id")), '') FROM "Transactions" """),
            ("SettlementEvents", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("OutstandingDelta")::text, '0') || '|' || COALESCE(md5(string_agg("Id"::text || ':' || "Kind"::text || ':' || "Amount"::text, ',' ORDER BY "Id")), '') FROM "SettlementEvents" """),
            ("BankReceipts", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("Amount")::text, '0') || '|' || COALESCE(md5(string_agg("Id"::text || ':' || "Status"::text || ':' || "Amount"::text, ',' ORDER BY "Id")), '') FROM "BankReceipts" """),
            ("BankStatementMatches", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("Amount")::text, '0') FROM "BankStatementMatches" """),
            ("TimeEntries", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("TotalHours")::text, '0') || '|' || COALESCE(SUM("BalanceHours")::text, '0') FROM "TimeEntries" """),
            ("EmployeePayItems", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("SignedContribution")::text, '0') FROM "EmployeePayItems" """),
            ("HourBankEntries", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("SignedContribution")::text, '0') FROM "HourBankEntries" """),
            ("SpecialDrawAllocations", """SELECT COUNT(*)::text || '|' || COALESCE(SUM("SignedContribution")::text, '0') FROM "SpecialDrawAllocations" """),
            ("Settings", """SELECT COALESCE(string_agg("BranchId"::text || ':' || "LockDate"::date::text, ',' ORDER BY "BranchId"), '') FROM "Settings" """)
        };

        var sb = new StringBuilder();
        foreach (var (name, sql) in queries)
        {
            await using var cmd = new NpgsqlCommand(sql, conn) { CommandTimeout = 120 };
            var val = Convert.ToString(await cmd.ExecuteScalarAsync(ct), CultureInfo.InvariantCulture) ?? "";
            sb.Append(name).Append('=').Append(val).Append('\n');
        }
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sb.ToString()))).ToLowerInvariant();
    }

    // --- Fast Npgsql Binary COPY writers ---

    private sealed record DailyCloseRow(
        Guid Id, DateTime Date, short Status, Guid AccountId, Guid OpenedByUserId,
        Guid RecordedByUserId, Guid RecordedByOperatorId, Guid? SubmittedByUserId, Guid? SubmittedByOperatorId,
        DateTime? SubmittedAt, DateTime? ApprovedAt, Guid? ApprovedByUserId, string? RejectionReason,
        DateTime ItemsFirstRecordedAt, Guid BranchId, short MappingState, short Origin, short CustodyState,
        Guid CustodianOperatorId, Guid CustodianUserIdAtStart, Guid TerminalId, int Sequence,
        DateTime StartedAt, DateTime EndedAt, long LedgerRevision, long CountRevision, long OpeningRevision,
        Guid CurrentConfirmationToken, int LastAttemptNumber, Guid? SubmittedAttemptId, DateTime CreatedAt);

    private static async Task CopyDailyClosesAsync(NpgsqlConnection conn, List<DailyCloseRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """
            COPY "DailyCloses" (
                "Id", "Date", "Status", "AccountId", "OpenedByUserId",
                "RecordedByUserId", "RecordedByOperatorId", "SubmittedByUserId", "SubmittedByOperatorId",
                "SubmittedAt", "ApprovedAt", "ApprovedByUserId", "RejectionReason",
                "ItemsFirstRecordedAt", "BranchId", "ReviewHistoryComplete",
                "MappingState", "Origin", "CustodyState", "CustodianOperatorId", "CustodianUserIdAtStart",
                "TerminalId", "Sequence", "StartedAt", "EndedAt",
                "LedgerRevision", "CountRevision", "OpeningRevision", "CurrentConfirmationToken",
                "LastAttemptNumber", "CustodyHistoryComplete", "CreatedAt", "Active"
            ) FROM STDIN (FORMAT BINARY)
            """, ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Date, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.Status, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.AccountId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.OpenedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.RecordedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.RecordedByOperatorId, NpgsqlDbType.Uuid, ct);
            await WriteNullableUuid(w, r.SubmittedByUserId, ct);
            await WriteNullableUuid(w, r.SubmittedByOperatorId, ct);
            await WriteNullableTz(w, r.SubmittedAt, ct);
            await WriteNullableTz(w, r.ApprovedAt, ct);
            await WriteNullableUuid(w, r.ApprovedByUserId, ct);
            await WriteNullableText(w, r.RejectionReason, ct);
            await w.WriteAsync(r.ItemsFirstRecordedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
            await w.WriteAsync(r.MappingState, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.Origin, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.CustodyState, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.CustodianOperatorId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CustodianUserIdAtStart, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.TerminalId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Sequence, NpgsqlDbType.Integer, ct);
            await w.WriteAsync(r.StartedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(r.EndedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(r.LedgerRevision, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.CountRevision, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.OpeningRevision, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.CurrentConfirmationToken, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.LastAttemptNumber, NpgsqlDbType.Integer, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SessionOpeningRow(
        Guid Id, Guid BranchId, Guid SessionId, short EvidenceKind, short SourceKind, Guid SourceId,
        Guid AcknowledgedByUserId, Guid AcknowledgedByOperatorId, DateTime AcknowledgedAt);

    private static async Task CopySessionOpeningsAsync(NpgsqlConnection conn, List<SessionOpeningRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """
            COPY "SessionOpenings" (
                "Id", "BranchId", "SessionId", "EvidenceKind", "SourceKind", "SourceId",
                "AcknowledgedByUserId", "AcknowledgedByOperatorId", "AcknowledgedAt", "CreatedAt", "Active"
            ) FROM STDIN (FORMAT BINARY)
            """, ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SessionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.EvidenceKind, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.SourceKind, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.SourceId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.AcknowledgedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.AcknowledgedByOperatorId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.AcknowledgedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(r.AcknowledgedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SessionOpeningItemRow(Guid Id, Guid SessionOpeningId, Guid ProductId, decimal ProposedValue, decimal AcknowledgedValue, DateTime CreatedAt);

    private static async Task CopySessionOpeningItemsAsync(NpgsqlConnection conn, List<SessionOpeningItemRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "SessionOpeningItems" ("Id", "SessionOpeningId", "ProductId", "ProposedValue", "AcknowledgedValue", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SessionOpeningId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ProductId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ProposedValue, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.AcknowledgedValue, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record TransactionRow(
        Guid Id, DateTime Date, decimal Value, string Description, TimeOnly TransactionTime,
        Guid TransactionTypeId, Guid CategoryId, short Direction, Guid AccountId, Guid? ClientId,
        DateTime DueDate, Guid? OriginTransactionId, short? GenerationKind, Guid? GeneratedFromTransactionId,
        Guid? SessionId, Guid RecordedByOperatorId, Guid CreatedByUserId, short Status,
        DateTime? CancelledAt, Guid? CancelledByUserId, string? CancellationReason,
        Guid BranchId, DateTime CreatedAt);

    private static async Task CopyTransactionsAsync(NpgsqlConnection conn, List<TransactionRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """
            COPY "Transactions" (
                "Id", "Date", "Value", "Description", "TransactionTime",
                "TransactionTypeId", "CategoryId", "Direction", "AccountId", "ClientId",
                "DueDate", "OriginTransactionId", "GenerationKind", "GeneratedFromTransactionId",
                "SessionId", "RecordedByOperatorId", "CreatedByUserId", "Status",
                "CancelledAt", "CancelledByUserId", "CancellationReason",
                "BranchId", "CreatedAt", "Active"
            ) FROM STDIN (FORMAT BINARY)
            """, ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Date, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.Value, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.Description, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.TransactionTime, NpgsqlDbType.Time, ct);
            await w.WriteAsync(r.TransactionTypeId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CategoryId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Direction, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.AccountId, NpgsqlDbType.Uuid, ct);
            await WriteNullableUuid(w, r.ClientId, ct);
            await w.WriteAsync(r.DueDate, NpgsqlDbType.Date, ct);
            await WriteNullableUuid(w, r.OriginTransactionId, ct);
            await WriteNullableSmallint(w, r.GenerationKind, ct);
            await WriteNullableUuid(w, r.GeneratedFromTransactionId, ct);
            await WriteNullableUuid(w, r.SessionId, ct);
            await w.WriteAsync(r.RecordedByOperatorId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Status, NpgsqlDbType.Smallint, ct);
            await WriteNullableTz(w, r.CancelledAt, ct);
            await WriteNullableUuid(w, r.CancelledByUserId, ct);
            await WriteNullableText(w, r.CancellationReason, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record DailyCloseItemRow(Guid Id, decimal Value, Guid DailyCloseId, Guid ProductId, DateTime CreatedAt);

    private static async Task CopyDailyCloseItemsAsync(NpgsqlConnection conn, List<DailyCloseItemRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "DailyCloseItems" ("Id", "Value", "DailyCloseId", "ProductId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Value, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.DailyCloseId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ProductId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SessionCountAttemptRow(
        Guid Id, Guid BranchId, Guid SessionId, int AttemptNumber, Guid ConfirmationToken, short Kind,
        long CountRevision, long LedgerRevision, long OpeningRevision,
        decimal TotalOpening, decimal TotalIn, decimal TotalOut, decimal ExpectedClosing, decimal TotalClosing, decimal Difference,
        Guid ConferredByUserId, string ConferredByName, Guid ConferredByOperatorId, string CommandKey, DateTime CreatedAt);

    private static async Task CopySessionCountAttemptsAsync(NpgsqlConnection conn, List<SessionCountAttemptRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0) return;
        await using var w = await conn.BeginBinaryImportAsync(
            """
            COPY "SessionCountAttempts" (
                "Id", "BranchId", "SessionId", "AttemptNumber", "ConfirmationToken", "Kind",
                "CountRevision", "LedgerRevision", "OpeningRevision",
                "TotalOpening", "TotalIn", "TotalOut", "ExpectedClosing", "TotalClosing", "Difference",
                "ConferredByUserId", "ConferredByName", "ConferredByOperatorId", "CommandKey", "CreatedAt", "Active"
            ) FROM STDIN (FORMAT BINARY)
            """, ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SessionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.AttemptNumber, NpgsqlDbType.Integer, ct);
            await w.WriteAsync(r.ConfirmationToken, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Kind, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.CountRevision, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.LedgerRevision, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.OpeningRevision, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.TotalOpening, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.TotalIn, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.TotalOut, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.ExpectedClosing, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.TotalClosing, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.Difference, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.ConferredByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ConferredByName, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.ConferredByOperatorId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CommandKey, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SessionCountAttemptItemRow(Guid Id, Guid AttemptId, Guid ProductId, decimal OpeningValue, decimal CountedValue, DateTime CreatedAt);

    private static async Task CopySessionCountAttemptItemsAsync(NpgsqlConnection conn, List<SessionCountAttemptItemRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0) return;
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "SessionCountAttemptItems" ("Id", "AttemptId", "ProductId", "OpeningValue", "CountedValue", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.AttemptId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ProductId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.OpeningValue, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.CountedValue, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SessionFieldEffectRow(Guid Id, Guid BranchId, Guid SessionId, short Field, decimal Value, int Revision, Guid CurrentTransactionId, DateTime CreatedAt);

    private static async Task CopySessionFieldEffectsAsync(NpgsqlConnection conn, List<SessionFieldEffectRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "SessionFieldEffects" ("Id", "BranchId", "SessionId", "Field", "Value", "Revision", "CurrentTransactionId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SessionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Field, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.Value, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.Revision, NpgsqlDbType.Integer, ct);
            await w.WriteAsync(r.CurrentTransactionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SessionFieldEffectRevRow(Guid Id, Guid SessionFieldEffectId, int Revision, decimal PreviousValue, decimal Value, Guid CreatedTransactionId, short Origin, Guid ActorUserId, DateTime RecordedAt);

    private static async Task CopySessionFieldEffectRevisionsAsync(NpgsqlConnection conn, List<SessionFieldEffectRevRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "SessionFieldEffectRevisions" ("Id", "SessionFieldEffectId", "Revision", "PreviousValue", "Value", "CreatedTransactionId", "Origin", "ActorUserId", "RecordedAt", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SessionFieldEffectId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Revision, NpgsqlDbType.Integer, ct);
            await w.WriteAsync(r.PreviousValue, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.Value, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.CreatedTransactionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Origin, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.ActorUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.RecordedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(r.RecordedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record FeePostingRow(Guid Id, Guid BranchId, Guid OperatorId, Guid SessionId, Guid AttemptId, Guid TransactionId, short Component, DateTime SourceDate, DateTime PostedOn, decimal SignedAmount, int ClassificationRevision, short ClassificationProvenance, DateTime CreatedAt);

    private static async Task CopyFeePostingsAsync(NpgsqlConnection conn, List<FeePostingRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0) return;
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "EmployeeCommissionFeePostings" ("Id", "BranchId", "OperatorId", "SessionId", "AttemptId", "TransactionId", "Component", "SourceDate", "PostedOn", "SignedAmount", "ClassificationRevision", "ClassificationProvenance", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.OperatorId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SessionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.AttemptId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.TransactionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Component, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.SourceDate, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.PostedOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.SignedAmount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.ClassificationRevision, NpgsqlDbType.Integer, ct);
            await w.WriteAsync(r.ClassificationProvenance, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record CustodyTransferRow(Guid Id, Guid BranchId, short AssetKind, decimal Value, Guid SourceAccountId, Guid DestinationAccountId, Guid SourceSessionId, Guid SourceTransactionId, Guid DestinationTransactionId, Guid CreatedByUserId, DateTime CreatedAt);

    private static async Task CopyCustodyTransfersAsync(NpgsqlConnection conn, List<CustodyTransferRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "CustodyTransfers" ("Id", "BranchId", "AssetKind", "Value", "SourceAccountId", "DestinationAccountId", "SourceSessionId", "SourceTransactionId", "DestinationTransactionId", "CreatedByUserId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.AssetKind, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.Value, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.SourceAccountId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.DestinationAccountId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SourceSessionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SourceTransactionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.DestinationTransactionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SessionEventRow(Guid Id, Guid BranchId, Guid SessionId, short Kind, Guid ActorUserId, string ActorName, string? Reason, Guid? RelatedId, Guid? AttemptId, DateTime CreatedAt);

    private static async Task CopySessionEventsAsync(NpgsqlConnection conn, List<SessionEventRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "SessionEvents" ("Id", "BranchId", "SessionId", "Kind", "ActorUserId", "ActorName", "Reason", "RelatedId", "AttemptId", "Details", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SessionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Kind, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.ActorUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ActorName, NpgsqlDbType.Varchar, ct);
            await WriteNullableText(w, r.Reason, ct);
            await WriteNullableUuid(w, r.RelatedId, ct);
            await WriteNullableUuid(w, r.AttemptId, ct);
            await w.WriteAsync("{}", NpgsqlDbType.Jsonb, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record DailyCloseReviewEventRow(Guid Id, Guid BranchId, Guid DailyCloseId, short Type, DateTime OccurredAt, Guid ActorUserId, string ActorUserName, Guid ActorOperatorId, string ActorOperatorName, string RejectionReason, short BeforeStatus, short AfterStatus);

    private static async Task CopyReviewEventsAsync(NpgsqlConnection conn, List<DailyCloseReviewEventRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0) return;
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "DailyCloseReviewEvents" ("Id", "BranchId", "DailyCloseId", "Type", "OccurredAt", "ActorUserId", "ActorUserName", "ActorOperatorId", "ActorOperatorName", "RejectionReason", "AffectedStatusBefore", "AffectedStatusAfter", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.DailyCloseId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Type, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.OccurredAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(r.ActorUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ActorUserName, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.ActorOperatorId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ActorOperatorName, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.RejectionReason, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.BeforeStatus, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.AfterStatus, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.OccurredAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record TimeEntryRow(Guid Id, DateTime Date, short Status, decimal TotalHours, decimal BalanceHours, Guid OperatorId, Guid BranchId, DateTime CreatedAt);

    private static async Task CopyTimeEntriesAsync(NpgsqlConnection conn, List<TimeEntryRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "TimeEntries" ("Id", "Date", "Status", "TotalHours", "BalanceHours", "OperatorId", "BranchId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Date, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.Status, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.TotalHours, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.BalanceHours, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.OperatorId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record TimeSegmentRow(Guid Id, DateTime ClockIn, DateTime ClockOut, Guid TimeEntryId, DateTime CreatedAt);

    private static async Task CopyTimeSegmentsAsync(NpgsqlConnection conn, List<TimeSegmentRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0) return;
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "TimeEntrySegments" ("Id", "ClockIn", "ClockOut", "TimeEntryId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ClockIn, NpgsqlDbType.Timestamp, ct);
            await w.WriteAsync(r.ClockOut, NpgsqlDbType.Timestamp, ct);
            await w.WriteAsync(r.TimeEntryId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record BankReceiptRow(Guid Id, Guid BranchId, Guid BankAccountId, short SourceKind, short Status, DateTime OccurredOn, DateTime PostedOn, decimal Amount, string Description, Guid CreatedByUserId, DateTime CreatedAt);

    private static async Task CopyBankReceiptsAsync(NpgsqlConnection conn, List<BankReceiptRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "BankReceipts" ("Id", "BranchId", "BankAccountId", "SourceKind", "Status", "OccurredOn", "PostedOn", "Amount", "Description", "CreatedByUserId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BankAccountId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.SourceKind, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.Status, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.OccurredOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.PostedOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.Amount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.Description, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.CreatedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record CardBatchRow(Guid Id, Guid BranchId, Guid ProviderId, string ExternalIdentity, Guid BankReceiptId, string ProviderName, string Brand, DateTime PlannedArrivalOn, decimal GrossAmount, decimal ConfirmedFee, string FeeBasis, string FeeEvidence, bool ManagerConfirmedFee, decimal ObservedNetAmount, short FeeFinancialClass, Guid CreatedByUserId, DateTime CreatedAt);

    private static async Task CopyCardBatchesAsync(NpgsqlConnection conn, List<CardBatchRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0) return;
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "CardSettlementBatches" ("Id", "BranchId", "ProviderId", "ExternalIdentity", "BankReceiptId", "ProviderName", "Brand", "PlannedArrivalOn", "GrossAmount", "ConfirmedFee", "FeeBasis", "FeeEvidence", "ManagerConfirmedFee", "ObservedNetAmount", "FeeFinancialClass", "CreatedByUserId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ProviderId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ExternalIdentity, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.BankReceiptId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ProviderName, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.Brand, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.PlannedArrivalOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.GrossAmount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.ConfirmedFee, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.FeeBasis, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.FeeEvidence, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.ManagerConfirmedFee, NpgsqlDbType.Boolean, ct);
            await w.WriteAsync(r.ObservedNetAmount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.FeeFinancialClass, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.CreatedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record SettlementEventRow(
        Guid Id, Guid BranchId, Guid ReceivableTransactionId, int Sequence, Guid? PreviousEventId, short Kind,
        decimal Amount, decimal OutstandingDelta, DateTime OccurredOn, DateTime PostedOn,
        short Provenance, short MigrationIssue, short SettlementInstrument,
        Guid? BankReceiptId, Guid? ReversesEventId, Guid? CustodyFromAccountId, Guid? CustodyToAccountId,
        Guid? ClientId, DateTime? NextExpectedDepositDate, string? ReturnReason, Guid? ConvertedTransactionId,
        Guid CreatedByUserId, DateTime CreatedAt);

    private static async Task CopySettlementEventsAsync(NpgsqlConnection conn, List<SettlementEventRow> rows, CancellationToken ct)
    {
        if (rows.Count == 0) return;
        await using var w = await conn.BeginBinaryImportAsync(
            """
            COPY "SettlementEvents" (
                "Id", "BranchId", "ReceivableTransactionId", "Sequence", "PreviousEventId", "Kind",
                "Amount", "OutstandingDelta", "OccurredOn", "PostedOn",
                "Provenance", "MigrationIssue", "SettlementInstrument",
                "BankReceiptId", "ReversesEventId", "CustodyFromAccountId", "CustodyToAccountId",
                "ClientId", "NextExpectedDepositDate", "ReturnReason", "ConvertedTransactionId",
                "CreatedByUserId", "CreatedAt", "Active"
            ) FROM STDIN (FORMAT BINARY)
            """, ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ReceivableTransactionId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Sequence, NpgsqlDbType.Integer, ct);
            await WriteNullableUuid(w, r.PreviousEventId, ct);
            await w.WriteAsync(r.Kind, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.Amount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.OutstandingDelta, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.OccurredOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.PostedOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.Provenance, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.MigrationIssue, NpgsqlDbType.Smallint, ct);
            await w.WriteAsync(r.SettlementInstrument, NpgsqlDbType.Smallint, ct);
            await WriteNullableUuid(w, r.BankReceiptId, ct);
            await WriteNullableUuid(w, r.ReversesEventId, ct);
            await WriteNullableUuid(w, r.CustodyFromAccountId, ct);
            await WriteNullableUuid(w, r.CustodyToAccountId, ct);
            await WriteNullableUuid(w, r.ClientId, ct);
            await WriteNullableDate(w, r.NextExpectedDepositDate, ct);
            await WriteNullableText(w, r.ReturnReason, ct);
            await WriteNullableUuid(w, r.ConvertedTransactionId, ct);
            await w.WriteAsync(r.CreatedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record StatementLineRow(Guid Id, Guid BranchId, Guid BankAccountId, string BankIdentity, string Fingerprint, DateTime PostedOn, decimal Amount, string Type, string Name, string Memo, string Original, DateTime CreatedAt);

    private static async Task CopyStatementLinesAsync(NpgsqlConnection conn, List<StatementLineRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "BankStatementLines" ("Id", "BranchId", "BankAccountId", "BankIdentity", "Fingerprint", "PostedOn", "Amount", "Type", "Name", "Memo", "Original", "AmbiguousIdentity", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BankAccountId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BankIdentity, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.Fingerprint, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.PostedOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.Amount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.Type, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.Name, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.Memo, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.Original, NpgsqlDbType.Text, ct);
            await w.WriteAsync(false, NpgsqlDbType.Boolean, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private static async Task CopyStatementImportLinesAsync(NpgsqlConnection conn, Guid importId, List<StatementLineRow> lines, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "BankStatementImportLines" ("ImportId", "LineId") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var l in lines)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(importId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(l.Id, NpgsqlDbType.Uuid, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record MatchProposalRow(Guid Id, Guid BranchId, Guid BankAccountId, Guid LineId, long LineVersion, Guid ReceiptId, long ReceiptVersion, string ExpectationFingerprint, decimal Amount, Guid CreatedByUserId, DateTime CreatedAt);

    private static async Task CopyMatchProposalsAsync(NpgsqlConnection conn, List<MatchProposalRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "BankMatchProposals" ("Id", "BranchId", "BankAccountId", "LineId", "LineVersion", "ReceiptId", "ReceiptVersion", "ExpectationFingerprint", "Amount", "CreatedByUserId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BankAccountId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.LineId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.LineVersion, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.ReceiptId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ReceiptVersion, NpgsqlDbType.Bigint, ct);
            await w.WriteAsync(r.ExpectationFingerprint, NpgsqlDbType.Varchar, ct);
            await w.WriteAsync(r.Amount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.CreatedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private sealed record StatementMatchRow(Guid Id, Guid BranchId, Guid ProposalId, Guid LineId, Guid ReceiptId, decimal Amount, DateTime PostedOn, Guid CreatedByUserId, DateTime CreatedAt);

    private static async Task CopyStatementMatchesAsync(NpgsqlConnection conn, List<StatementMatchRow> rows, CancellationToken ct)
    {
        await using var w = await conn.BeginBinaryImportAsync(
            """COPY "BankStatementMatches" ("Id", "BranchId", "ProposalId", "LineId", "ReceiptId", "Amount", "PostedOn", "CreatedByUserId", "CreatedAt", "Active") FROM STDIN (FORMAT BINARY)""", ct);
        foreach (var r in rows)
        {
            await w.StartRowAsync(ct);
            await w.WriteAsync(r.Id, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.BranchId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ProposalId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.LineId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.ReceiptId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.Amount, NpgsqlDbType.Numeric, ct);
            await w.WriteAsync(r.PostedOn, NpgsqlDbType.Date, ct);
            await w.WriteAsync(r.CreatedByUserId, NpgsqlDbType.Uuid, ct);
            await w.WriteAsync(r.CreatedAt, NpgsqlDbType.TimestampTz, ct);
            await w.WriteAsync(true, NpgsqlDbType.Boolean, ct);
        }
        await w.CompleteAsync(ct);
    }

    private static async Task WriteNullableUuid(NpgsqlBinaryImporter w, Guid? value, CancellationToken ct)
    {
        if (value.HasValue) await w.WriteAsync(value.Value, NpgsqlDbType.Uuid, ct);
        else await w.WriteNullAsync(ct);
    }

    private static async Task WriteNullableTz(NpgsqlBinaryImporter w, DateTime? value, CancellationToken ct)
    {
        if (value.HasValue) await w.WriteAsync(value.Value, NpgsqlDbType.TimestampTz, ct);
        else await w.WriteNullAsync(ct);
    }

    private static async Task WriteNullableDate(NpgsqlBinaryImporter w, DateTime? value, CancellationToken ct)
    {
        if (value.HasValue) await w.WriteAsync(value.Value, NpgsqlDbType.Date, ct);
        else await w.WriteNullAsync(ct);
    }

    private static async Task WriteNullableText(NpgsqlBinaryImporter w, string? value, CancellationToken ct)
    {
        if (value is not null) await w.WriteAsync(value, NpgsqlDbType.Varchar, ct);
        else await w.WriteNullAsync(ct);
    }

    private static async Task WriteNullableSmallint(NpgsqlBinaryImporter w, short? value, CancellationToken ct)
    {
        if (value.HasValue) await w.WriteAsync(value.Value, NpgsqlDbType.Smallint, ct);
        else await w.WriteNullAsync(ct);
    }
}
