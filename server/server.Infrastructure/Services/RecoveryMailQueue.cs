using System.Threading.Channels;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using server.Domain.Interfaces;

namespace server.Infrastructure.Services;

internal sealed class RecoveryMailQueue(ISecurityMailSender sender, ILogger<RecoveryMailQueue> logger)
    : BackgroundService, IRecoveryMailQueue
{
    private readonly Channel<(string Recipient, string Subject, string Body)> _channel = Channel.CreateBounded<(string, string, string)>(
        new BoundedChannelOptions(100) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });

    public bool TryEnqueueDeletion(string recipient, string body) => Queue(recipient, "Conta excluída no Lotero", body);
    public bool TryEnqueue(string recipient, string body) => Queue(recipient, "Redefinir senha", body);
    private bool Queue(string recipient, string subject, string body)
    {
        var accepted = _channel.Writer.TryWrite((recipient, subject, body));
        if (!accepted) logger.LogWarning("Security mail queue full.");
        return accepted;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await foreach (var message in _channel.Reader.ReadAllAsync(stoppingToken))
            {
                var sent = await sender.Send(message.Recipient, message.Subject, message.Body, stoppingToken);
                if (!sent) logger.LogWarning("Security SMTP attempt failed.");
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { }
    }
}
