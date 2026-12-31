using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using server.Domain.Interfaces;
using server.Domain.Models;

namespace server.Infrastructure.Services;

/// <summary>
/// Single background worker per API instance that drains durable <see cref="server.Domain.Entities.SecurityMailJob"/>
/// rows safely across overlapping instances during deploys, recovers expired leases/expirations, and purges old rows.
/// </summary>
internal sealed class SecurityMailWorkerHostedService(
    IServiceScopeFactory scopeFactory,
    ISecurityMailSender sender,
    SecurityMailDeliveryOptions options,
    TimeProvider time,
    ILogger<SecurityMailWorkerHostedService> logger) : BackgroundService, ISecurityMailWakeup
{
    private static readonly EventId WorkerLoopErrorEvent = new(7810, "SecurityMailWorkerLoopError");

    private readonly string _workerId = $"api-{Environment.ProcessId}-{Guid.NewGuid():N}"[..32];
    private readonly SemaphoreSlim _signal = new(0, 1);
    private DateTime _nextPurgeAt = DateTime.MinValue;

    public void Notify()
    {
        if (!sender.IsEnabled) return;
        if (_signal.CurrentCount == 0)
        {
            try { _signal.Release(); }
            catch (SemaphoreFullException) { }
        }
    }

    public async Task TryDeliverNow(Guid jobId, CancellationToken ct = default)
    {
        if (!sender.IsEnabled) return;
        try
        {
            await using var scope = scopeFactory.CreateAsyncScope();
            var processor = scope.ServiceProvider.GetRequiredService<SecurityMailProcessor>();
            var immediateWorkerId = $"{_workerId}:now";
            if (!await processor.TryClaimSpecificJobAsync(jobId, immediateWorkerId, ct))
                return;
            await processor.ProcessClaimedJobAsync(jobId, immediateWorkerId, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Worker background loop will handle any remaining pending work.
        }
        catch (Exception exception)
        {
            logger.LogWarning(WorkerLoopErrorEvent, exception,
                "Immediate security mail attempt encountered an error; durable worker will retry if pending.");
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // When security mail is switched off, avoid polling PostgreSQL every second so runtime
        // behavior and query budgets remain identical to mail-disabled operation. Only run periodic
        // retention cleanup after CleanupSweepInterval in case prior rows exist.
        if (!sender.IsEnabled)
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    await Task.Delay(options.CleanupSweepInterval, stoppingToken);
                    await using var scope = scopeFactory.CreateAsyncScope();
                    var maintenance = scope.ServiceProvider.GetRequiredService<SecurityMailProcessor>();
                    await maintenance.RecoverExpiredLeasesAndExpirationsAsync(stoppingToken);
                    int deleted;
                    do
                    {
                        deleted = await maintenance.PurgeExpiredJobsBatchAsync(stoppingToken);
                    } while (deleted == options.CleanupBatchSize && !stoppingToken.IsCancellationRequested);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception exception)
                {
                    logger.LogError(WorkerLoopErrorEvent, exception,
                        "Security mail disabled-mode cleanup failed; will retry on next sweep.");
                }
            }
            return;
        }

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await DrainOnceAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception exception)
            {
                logger.LogError(WorkerLoopErrorEvent, exception,
                    "Security mail worker cycle failed; will retry on next poll.");
            }

            try
            {
                await _signal.WaitAsync(options.PollInterval, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
        }
    }

    private async Task DrainOnceAsync(CancellationToken ct)
    {
        await using (var maintenanceScope = scopeFactory.CreateAsyncScope())
        {
            var maintenance = maintenanceScope.ServiceProvider.GetRequiredService<SecurityMailProcessor>();
            await maintenance.RecoverExpiredLeasesAndExpirationsAsync(ct);

            var now = time.GetUtcNow().UtcDateTime;
            if (now >= _nextPurgeAt)
            {
                int deleted;
                do
                {
                    deleted = await maintenance.PurgeExpiredJobsBatchAsync(ct);
                } while (deleted == options.CleanupBatchSize && !ct.IsCancellationRequested);
                _nextPurgeAt = now.Add(options.CleanupSweepInterval);
            }
        }

        // Process up to a bounded burst per cycle so maintenance/shutdown stay responsive.
        for (var i = 0; i < 64 && !ct.IsCancellationRequested; i++)
        {
            await using var scope = scopeFactory.CreateAsyncScope();
            var processor = scope.ServiceProvider.GetRequiredService<SecurityMailProcessor>();
            var jobId = await processor.ClaimNextDueJobAsync(_workerId, ct);
            if (jobId is null) break;
            await processor.ProcessClaimedJobAsync(jobId.Value, _workerId, ct);
        }
    }

    public override void Dispose()
    {
        _signal.Dispose();
        base.Dispose();
    }
}
