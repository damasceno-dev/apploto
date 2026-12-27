using server.Domain.Entities;

namespace server.Domain.Interfaces;

public interface IAccountDeletionRepository
{
    Task<bool> IsLastPlatformOperator(Guid id);
    Task<Guid?> SoleAdminBranch(Guid id);
    Task<bool> HasHandover(Guid id);
    Task<bool> HasCustody(Guid id);
    Task Erase(User user, string receiptHash, string recoveryKey, DateTime now);
    Task<bool> HasReceipt(string hash);
}
