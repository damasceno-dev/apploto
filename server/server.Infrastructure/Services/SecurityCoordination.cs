using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Npgsql;
using server.Domain.Interfaces;

namespace server.Infrastructure.Services;

internal sealed class SecurityCoordination(ServerDbContext dbContext) : ISecurityCoordination
{
    internal static long Key(string resource) => BinaryPrimitives.ReadInt64BigEndian(
        SHA256.HashData(Encoding.UTF8.GetBytes("loto:m8:" + resource)));

    public async Task<ISecurityScope?> TryAcquire(params string[] resources)
    {
        var transaction = await dbContext.Database.BeginTransactionAsync();
        try
        {
            await dbContext.Database.ExecuteSqlRawAsync("SELECT set_config('lock_timeout', '5000ms', true)");
            // The command fence always precedes email, challenge and row locks.
            Guid? deletingUser = null;
            List<Guid> shops = [];
            var deletion = resources.SingleOrDefault(r => r.StartsWith(ISecurityCoordination.Deletion, StringComparison.Ordinal));
            if (deletion is not null)
            {
                var id = Guid.Parse(deletion[ISecurityCoordination.Deletion.Length..]);
                deletingUser = id;
                async Task Lock(int domain, int key) =>
                    await dbContext.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock({domain}, {key})");
                await Lock(ISecurityCoordination.Principal, ISecurityCoordination.LockKey(id));
                // Membership acquisition is an identity command. Only after it drains can
                // we enumerate the branches, then drain their writers in a stable order.
                shops = await dbContext.BranchUsers.Where(x => x.UserId == id)
                    .Select(x => x.BranchId).Union(dbContext.Operators.Where(x => x.UserId == id)
                    .Select(x => x.BranchId)).ToListAsync();
                foreach (var key in shops.Select(ISecurityCoordination.LockKey).Distinct().Order())
                    await Lock(ISecurityCoordination.Shop, key);
                if (await dbContext.Users.AnyAsync(x => x.Id == id && x.IsPlatformOperator))
                    await Lock(ISecurityCoordination.Platform, 1);
                // Registration and Google invitation acceptance can be anonymous.
                // Take the same business locks as those workflows, including owner invitations.
                var issued = await dbContext.Invitations.Where(x => x.IssuedByUserId == id)
                    .Select(x => x.BranchId).Distinct().ToListAsync();
                resources = resources.Concat(shops.Union(issued).Select(ISecurityCoordination.BranchKey)).ToArray();
            }
            foreach (var key in resources.Select(Key).Distinct().Order())
                await dbContext.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock({key})");
            // An anonymous Google sign-in can accept an invitation between shop
            // enumeration and acquisition of the email lock. Never erase an unfenced
            // membership. Return the existing busy refusal rather than invert lock order.
            if (deletingUser is Guid user && await dbContext.BranchUsers
                .AnyAsync(x => x.UserId == user && !shops.Contains(x.BranchId)))
            {
                await transaction.DisposeAsync();
                return null;
            }
            return new Scope(transaction);
        }
        catch (PostgresException exception) when (exception.SqlState == "55P03")
        {
            await transaction.DisposeAsync();
            return null;
        }
        catch
        {
            await transaction.DisposeAsync();
            throw;
        }
    }

    public async Task HoldSharedInCurrentTransaction(string resource, CancellationToken ct = default)
    {
        if (dbContext.Database.CurrentTransaction is null)
            throw new InvalidOperationException("A shared security lock needs the caller's open transaction.");
        await dbContext.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock_shared({Key(resource)})", ct);
    }

    private sealed class Scope(IDbContextTransaction transaction) : ISecurityScope
    {
        public Task Complete() => transaction.CommitAsync();
        public ValueTask DisposeAsync() => transaction.DisposeAsync();
    }
}
