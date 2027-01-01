using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using DotNet.Testcontainers.Builders;
using DotNet.Testcontainers.Containers;

namespace WebApi.Test.Infrastructure;

internal sealed class LocalMailpitCapture : IAsyncDisposable
{
    private readonly IContainer _container = new ContainerBuilder("axllent/mailpit:v1.31.5")
        .WithPortBinding(1025, true).WithPortBinding(8025, true)
        .WithEnvironment("MP_DATABASE", "/dev/shm/mailpit.db")
        .WithCreateParameterModifier(parameters =>
        {
            foreach (var bindings in parameters.HostConfig!.PortBindings!.Values)
                foreach (var binding in bindings) binding.HostIP = "127.0.0.1";
        })
        .WithWaitStrategy(Wait.ForUnixContainer().UntilInternalTcpPortIsAvailable(1025)).Build();

    private TcpListener? _loopbackBridge;
    private CancellationTokenSource? _bridgeCts;
    private Task? _bridgeTask;
    private int _loopbackSmtpPort;

    public async Task StartAsync()
    {
        await _container.StartAsync();
        var mappedSmtp = _container.GetMappedPublicPort(1025);
        // Inside a Linux Docker-outside-of-Docker container (TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal),
        // the sibling Mailpit container is reachable at _container.Hostname rather than container 127.0.0.1.
        // Bridge 127.0.0.1:<ephemeral> -> _container.Hostname:<mappedSmtp> so LocalCapture stays literal loopback.
        if (IPAddress.TryParse(_container.Hostname, out var ip) && IPAddress.IsLoopback(ip) ||
            string.Equals(_container.Hostname, "localhost", StringComparison.OrdinalIgnoreCase))
        {
            _loopbackSmtpPort = mappedSmtp;
            return;
        }

        _bridgeCts = new CancellationTokenSource();
        _loopbackBridge = new TcpListener(IPAddress.Loopback, 0);
        _loopbackBridge.Start();
        _loopbackSmtpPort = ((IPEndPoint)_loopbackBridge.LocalEndpoint).Port;
        _bridgeTask = Task.Run(() => BridgeLoopAsync(_container.Hostname, mappedSmtp, _bridgeCts.Token));
    }

    public ushort GetMappedPublicPort(int port) => _container.GetMappedPublicPort(port);
    public int SmtpLoopbackPort => _loopbackSmtpPort;
    public string Hostname => _container.Hostname;

    public async ValueTask DisposeAsync()
    {
        if (_bridgeCts is not null)
        {
            await _bridgeCts.CancelAsync();
            _loopbackBridge?.Stop();
            if (_bridgeTask is not null)
            {
                try { await _bridgeTask; } catch { }
            }
            _bridgeCts.Dispose();
        }
        await _container.DisposeAsync();
    }

    private async Task BridgeLoopAsync(string targetHost, int targetPort, CancellationToken ct)
    {
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var client = await _loopbackBridge!.AcceptTcpClientAsync(ct);
                _ = Task.Run(async () =>
                {
                    using (client)
                    {
                        try
                        {
                            using var upstream = new TcpClient();
                            await upstream.ConnectAsync(targetHost, targetPort, ct);
                            await using var cStream = client.GetStream();
                            await using var uStream = upstream.GetStream();
                            await Task.WhenAny(cStream.CopyToAsync(uStream, ct), uStream.CopyToAsync(cStream, ct));
                        }
                        catch { }
                    }
                }, ct);
            }
        }
        catch { }
    }

    public async Task<int> CountForRecipientAsync(string email)
    {
        using var http = new HttpClient { BaseAddress = new Uri($"http://{Hostname}:{GetMappedPublicPort(8025)}") };
        using var messages = JsonDocument.Parse(await http.GetStringAsync("/api/v1/messages?limit=500"));
        return messages.RootElement.GetProperty("messages").EnumerateArray()
            .Count(m => m.GetProperty("To").EnumerateArray().Any(to =>
                string.Equals(to.GetProperty("Address").GetString(), email, StringComparison.OrdinalIgnoreCase)));
    }

    public async Task<string?> WaitMessageTextAsync(string email, TimeSpan timeout)
    {
        using var http = new HttpClient { BaseAddress = new Uri($"http://{Hostname}:{GetMappedPublicPort(8025)}") };
        var deadline = DateTime.UtcNow.Add(timeout);
        while (DateTime.UtcNow < deadline)
        {
            using var messages = JsonDocument.Parse(await http.GetStringAsync("/api/v1/messages?limit=500"));
            var message = messages.RootElement.GetProperty("messages").EnumerateArray()
                .FirstOrDefault(m => m.GetProperty("To").EnumerateArray().Any(to =>
                    string.Equals(to.GetProperty("Address").GetString(), email, StringComparison.OrdinalIgnoreCase)));
            if (message.ValueKind != JsonValueKind.Undefined)
            {
                using var details = JsonDocument.Parse(await http.GetStringAsync("/api/v1/message/" + message.GetProperty("ID").GetString()));
                return details.RootElement.GetProperty("Text").GetString();
            }
            await Task.Delay(25);
        }
        return null;
    }

    public async Task<string> WaitToken(string email)
    {
        var text = await WaitMessageTextAsync(email, TimeSpan.FromSeconds(15))
            ?? throw new TimeoutException("Expected local Mailpit capability message was not captured.");
        return Uri.UnescapeDataString(text.Split("#token=", StringSplitOptions.None)[1].Trim());
    }
}
