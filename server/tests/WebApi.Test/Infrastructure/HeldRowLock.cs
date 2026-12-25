using Npgsql;

namespace WebApi.Test.Infrastructure;

/// <summary>
/// Runs SQL that takes row locks (for example <c>SELECT … FOR UPDATE</c> or an uncommitted <c>UPDATE</c>) on a side
/// connection and keeps its transaction open, so a test can queue requests behind those rows, count the backends
/// waiting on a lock, and then commit or roll back in a known order.
/// </summary>
public sealed class HeldRowLock : IAsyncDisposable
{
    private readonly NpgsqlConnection _connection;
    private readonly NpgsqlTransaction _transaction;
    private bool _finished;

    private HeldRowLock(NpgsqlConnection connection, NpgsqlTransaction transaction)
    {
        _connection = connection;
        _transaction = transaction;
    }

    public static async Task<HeldRowLock> AcquireAsync(string connectionString, string sql, params (string Name, object Value)[] parameters)
    {
        var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        var transaction = await connection.BeginTransactionAsync();
        await using var command = new NpgsqlCommand(sql, connection, transaction);
        foreach (var (name, value) in parameters)
            command.Parameters.AddWithValue(name, value);
        await command.ExecuteNonQueryAsync();
        return new HeldRowLock(connection, transaction);
    }

    /// <summary>Backends of this database (other than this one) currently waiting on a lock.</summary>
    public async Task<int> LockWaitersAsync()
    {
        // Statistics views are snapshotted once per transaction; this one stays open, so refresh before each poll.
        await using (var clear = new NpgsqlCommand("SELECT pg_stat_clear_snapshot()", _connection, _transaction))
            await clear.ExecuteNonQueryAsync();
        await using var command = new NpgsqlCommand(
            """
            SELECT COUNT(*) FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
            """,
            _connection,
            _transaction);
        return Convert.ToInt32(await command.ExecuteScalarAsync());
    }

    public async Task WaitForLockWaitersAsync(int expectedCount)
    {
        var deadline = DateTime.UtcNow.AddSeconds(15);
        while (DateTime.UtcNow < deadline)
        {
            if (await LockWaitersAsync() >= expectedCount)
                return;
            await Task.Delay(25);
        }

        throw new TimeoutException($"Expected {expectedCount} backends waiting on a row lock.");
    }

    public async Task CommitAsync()
    {
        if (_finished) return;
        _finished = true;
        await _transaction.CommitAsync();
    }

    public async Task RollbackAsync()
    {
        if (_finished) return;
        _finished = true;
        await _transaction.RollbackAsync();
    }

    public async ValueTask DisposeAsync()
    {
        await RollbackAsync();
        await _transaction.DisposeAsync();
        await _connection.DisposeAsync();
    }
}
