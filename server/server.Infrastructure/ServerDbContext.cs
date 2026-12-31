using Microsoft.EntityFrameworkCore;
using server.Domain.Entities;

namespace server.Infrastructure;

public class ServerDbContext(DbContextOptions<ServerDbContext> options)
    : DbContext(options)
{
    public DbSet<GoLiveImportAudit> GoLiveImportAudits => Set<GoLiveImportAudit>();
    public DbSet<GoLiveImportTarget> GoLiveImportTargets => Set<GoLiveImportTarget>();
    public DbSet<GoLiveImport> GoLiveImports => Set<GoLiveImport>();
    public DbSet<GoLiveOpening> GoLiveOpenings => Set<GoLiveOpening>();
    public DbSet<PasswordResetToken> PasswordResetTokens => Set<PasswordResetToken>();
    public DbSet<SecurityMailJob> SecurityMailJobs => Set<SecurityMailJob>();
public DbSet<RecoveryThrottle> RecoveryThrottles => Set<RecoveryThrottle>();
    public DbSet<LoginThrottle> LoginThrottles => Set<LoginThrottle>();
public DbSet<OperatorLinkRequest> OperatorLinkRequests => Set<OperatorLinkRequest>();
public DbSet<Invitation> Invitations => Set<Invitation>();
    public DbSet<OperatedOnboarding> OperatedOnboardings => Set<OperatedOnboarding>();
    public DbSet<GoogleLoginChallenge> GoogleLoginChallenges => Set<GoogleLoginChallenge>();
    public DbSet<GoogleIdentity> GoogleIdentities => Set<GoogleIdentity>();
    public DbSet<User> Users => Set<User>();
    public DbSet<RefreshToken> RefreshTokens => Set<RefreshToken>();
    public DbSet<Branch> Branches => Set<Branch>();
    public DbSet<BranchUser> BranchUsers => Set<BranchUser>();
    public DbSet<Category> Categories => Set<Category>();
    public DbSet<TransactionType> TransactionTypes => Set<TransactionType>();
    public DbSet<EmployeeCommissionFeePosting> EmployeeCommissionFeePostings => Set<EmployeeCommissionFeePosting>();
    public DbSet<Transaction> Transactions => Set<Transaction>();
    public DbSet<Product> Products => Set<Product>();
    public DbSet<OpeningDiscrepancyAdjustment> OpeningDiscrepancyAdjustments => Set<OpeningDiscrepancyAdjustment>();
    public DbSet<Setting> Settings => Set<Setting>();
    public DbSet<Operator> Operators => Set<Operator>();
    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<OperatorAccount> OperatorAccounts => Set<OperatorAccount>();
    public DbSet<Client> Clients => Set<Client>();
    public DbSet<DailyClose> DailyCloses => Set<DailyClose>();
    public DbSet<DailyCloseItem> DailyCloseItems => Set<DailyCloseItem>();
    public DbSet<TimeEntry> TimeEntries => Set<TimeEntry>();
    public DbSet<TimeEntrySegment> TimeEntrySegments => Set<TimeEntrySegment>();
    public DbSet<TimeEntryPolicy> TimeEntryPolicies => Set<TimeEntryPolicy>();
    public DbSet<Holiday> Holidays => Set<Holiday>();
    public DbSet<IdempotencyRequest> IdempotencyRequests => Set<IdempotencyRequest>();
    public DbSet<DailyCloseReviewEvent> DailyCloseReviewEvents => Set<DailyCloseReviewEvent>();
    public DbSet<DailyCloseReviewEventItem> DailyCloseReviewEventItems => Set<DailyCloseReviewEventItem>();
    public DbSet<Terminal> Terminals => Set<Terminal>();
    public DbSet<SessionOpening> SessionOpenings => Set<SessionOpening>();
    public DbSet<SessionOpeningItem> SessionOpeningItems => Set<SessionOpeningItem>();
    public DbSet<SessionHandover> SessionHandovers => Set<SessionHandover>();
    public DbSet<SessionHandoverItem> SessionHandoverItems => Set<SessionHandoverItem>();
    public DbSet<SessionOpeningDiscrepancy> SessionOpeningDiscrepancies => Set<SessionOpeningDiscrepancy>();
    public DbSet<SessionOpeningDiscrepancyRevision> SessionOpeningDiscrepancyRevisions => Set<SessionOpeningDiscrepancyRevision>();
    public DbSet<SessionOpeningDiscrepancyRevisionItem> SessionOpeningDiscrepancyRevisionItems => Set<SessionOpeningDiscrepancyRevisionItem>();
    public DbSet<OpeningDiscrepancyAttributionEvent> OpeningDiscrepancyAttributionEvents => Set<OpeningDiscrepancyAttributionEvent>();
    public DbSet<SessionEvent> SessionEvents => Set<SessionEvent>();
    public DbSet<SessionCountAttempt> SessionCountAttempts => Set<SessionCountAttempt>();
    public DbSet<SessionCountAttemptItem> SessionCountAttemptItems => Set<SessionCountAttemptItem>();
    public DbSet<CustodyMappingIssue> CustodyMappingIssues => Set<CustodyMappingIssue>();
    public DbSet<OpeningCount> OpeningCounts => Set<OpeningCount>();
    public DbSet<OpeningCountItem> OpeningCountItems => Set<OpeningCountItem>();
    public DbSet<SessionFieldEffect> SessionFieldEffects => Set<SessionFieldEffect>();
    public DbSet<SessionFieldEffectRevision> SessionFieldEffectRevisions => Set<SessionFieldEffectRevision>();
    public DbSet<CustodyTransfer> CustodyTransfers => Set<CustodyTransfer>();
    public DbSet<SettlementEvent> SettlementEvents => Set<SettlementEvent>();
    public DbSet<BankStatementAccountBinding> BankStatementAccountBindings => Set<BankStatementAccountBinding>();
    public DbSet<BankStatementImport> BankStatementImports => Set<BankStatementImport>();
    public DbSet<BankStatementLine> BankStatementLines => Set<BankStatementLine>();
    public DbSet<BankMatchProposal> BankMatchProposals => Set<BankMatchProposal>();
    public DbSet<BankStatementMatch> BankStatementMatches => Set<BankStatementMatch>();
    public DbSet<BankMovement> BankMovements => Set<BankMovement>();
    public DbSet<CardProvider> CardProviders => Set<CardProvider>();
    public DbSet<CardSettlementFeeEvidence> CardSettlementFeeEvidence => Set<CardSettlementFeeEvidence>();
    public DbSet<CardSettlementBatch> CardSettlementBatches => Set<CardSettlementBatch>();
    public DbSet<BankReceipt> BankReceipts => Set<BankReceipt>();
    public DbSet<TransactionClassificationRevision> TransactionClassificationRevisions => Set<TransactionClassificationRevision>();

    public DbSet<EmployeePayCategory> EmployeePayCategories => Set<EmployeePayCategory>();
    public DbSet<EmployeePayItem> EmployeePayItems => Set<EmployeePayItem>();
    public DbSet<EmployeeCommissionRule> EmployeeCommissionRules => Set<EmployeeCommissionRule>();
    public DbSet<EmployeeCommissionSource> EmployeeCommissionSources => Set<EmployeeCommissionSource>();
    public DbSet<HourBankEntry> HourBankEntries => Set<HourBankEntry>();
    public DbSet<SpecialDraw> SpecialDraws => Set<SpecialDraw>();
    public DbSet<SpecialDrawAllocation> SpecialDrawAllocations => Set<SpecialDrawAllocation>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.ApplyConfigurationsFromAssembly(typeof(ServerDbContext).Assembly);
    }

    public override int SaveChanges(bool acceptAllChangesOnSuccess)
    {
        SyncIdempotencyReferencedUserIds();
        return base.SaveChanges(acceptAllChangesOnSuccess);
    }

    public override Task<int> SaveChangesAsync(bool acceptAllChangesOnSuccess, CancellationToken cancellationToken = default)
    {
        SyncIdempotencyReferencedUserIds();
        return base.SaveChangesAsync(acceptAllChangesOnSuccess, cancellationToken);
    }

    private void SyncIdempotencyReferencedUserIds()
    {
        foreach (var entry in ChangeTracker.Entries<IdempotencyRequest>())
        {
            if (entry.State == EntityState.Added ||
                (entry.State == EntityState.Modified && entry.Property(x => x.ResponseEnvelope).IsModified))
            {
                entry.Entity.ReferencedUserIds = server.Domain.Services.IdempotencyEnvelopeUserIds.Extract(entry.Entity.ResponseEnvelope);
            }
        }
    }
}
