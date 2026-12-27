namespace server.Domain.Interfaces;

/// <summary>Owns a database transaction and sorted, bounded locks. Complete only after IUnitOfWork.Commit.</summary>
public interface ISecurityCoordination
{
    const string Deletion = "account-deletion:";
    const int Principal = 71001;
    const int Shop = 71002;
    const int Platform = 71003;
    static string BranchKey(Guid id) => "branch:" + id.ToString("N");
    static int LockKey(Guid id) => System.Buffers.Binary.BinaryPrimitives.ReadInt32LittleEndian(System.Security.Cryptography.SHA256.HashData(id.ToByteArray())) & int.MaxValue;
    Task<ISecurityScope?> TryAcquire(params string[] resources);

    /// <summary>
    /// Takes the resource's lock in shared mode inside the caller's already-open transaction and holds it until that
    /// transaction ends. Writers that <see cref="TryAcquire"/> the same resource wait for it, and it waits for them.
    /// </summary>
    Task HoldSharedInCurrentTransaction(string resource, CancellationToken ct = default);
}

public interface ISecurityScope : IAsyncDisposable
{
    Task Complete();
}
