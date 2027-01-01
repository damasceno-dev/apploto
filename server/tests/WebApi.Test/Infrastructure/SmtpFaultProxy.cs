using System.Net;
using System.Net.Sockets;
using System.Text;

namespace WebApi.Test.Infrastructure;

internal enum SmtpFaultMode
{
    PassThrough,
    Down,
    StallBeforeBanner,
    DropAfterRcptTo,
    DropAfterDataAccepted
}

/// <summary>
/// Loopback TCP proxy in front of Mailpit to reproduce real SMTP transport failures:
/// unreachable server, stalled connection, and server-accepted DATA whose 250 OK reply is lost.
/// </summary>
internal sealed class SmtpFaultProxy : IAsyncDisposable
{
    private readonly string _upstreamHost;
    private readonly int _upstreamPort;
    private readonly TcpListener _listener;
    private readonly CancellationTokenSource _cts = new();
    private readonly Task _acceptLoop;
    private volatile SmtpFaultMode _mode;
    private TaskCompletionSource _unstall = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _connectionsAccepted;
    private int _droppedAfterDataAccepted;

    public SmtpFaultProxy(string upstreamHost, int upstreamPort, SmtpFaultMode initialMode = SmtpFaultMode.PassThrough)
    {
        _upstreamHost = upstreamHost;
        _upstreamPort = upstreamPort;
        _mode = initialMode;
        _listener = new TcpListener(IPAddress.Loopback, 0);
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _acceptLoop = Task.Run(AcceptLoopAsync);
    }

    public int Port { get; }
    public int ConnectionsAccepted => Volatile.Read(ref _connectionsAccepted);
    public int DroppedAfterDataAccepted => Volatile.Read(ref _droppedAfterDataAccepted);

    public void SetMode(SmtpFaultMode mode)
    {
        _mode = mode;
        if (mode != SmtpFaultMode.StallBeforeBanner)
            _unstall.TrySetResult();
        else
            _unstall = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private async Task AcceptLoopAsync()
    {
        try
        {
            while (!_cts.IsCancellationRequested)
            {
                var client = await _listener.AcceptTcpClientAsync(_cts.Token);
                Interlocked.Increment(ref _connectionsAccepted);
                _ = Task.Run(() => HandleClientAsync(client));
            }
        }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
    }

    private async Task HandleClientAsync(TcpClient client)
    {
        using (client)
        {
            try
            {
                var mode = _mode;
                if (mode == SmtpFaultMode.Down)
                {
                    client.LingerState = new LingerOption(true, 0);
                    return;
                }

                if (mode == SmtpFaultMode.StallBeforeBanner)
                {
                    using var reg = _cts.Token.Register(() => _unstall.TrySetCanceled());
                    await _unstall.Task.WaitAsync(_cts.Token);
                    if (_mode == SmtpFaultMode.Down)
                    {
                        client.LingerState = new LingerOption(true, 0);
                        return;
                    }
                    mode = _mode;
                }

                using var upstream = new TcpClient();
                await upstream.ConnectAsync(_upstreamHost, _upstreamPort, _cts.Token);
                await using var clientStream = client.GetStream();
                await using var upstreamStream = upstream.GetStream();

                if (mode == SmtpFaultMode.DropAfterRcptTo)
                {
                    await RelayAndDropAfterRcptToAsync(client, clientStream, upstreamStream);
                    return;
                }

                if (mode == SmtpFaultMode.DropAfterDataAccepted)
                {
                    await RelayAndDropAfterDataAcceptedAsync(client, clientStream, upstreamStream);
                    return;
                }

                var c2u = clientStream.CopyToAsync(upstreamStream, _cts.Token);
                var u2c = upstreamStream.CopyToAsync(clientStream, _cts.Token);
                await Task.WhenAny(c2u, u2c);
            }
            catch
            {
                // Expected during injected resets and teardown.
            }
        }
    }

    private async Task RelayAndDropAfterRcptToAsync(TcpClient client, NetworkStream clientStream, NetworkStream upstreamStream)
    {
        using var clientReader = new StreamReader(clientStream, Encoding.ASCII, leaveOpen: true);
        using var clientWriter = new StreamWriter(clientStream, Encoding.ASCII, leaveOpen: true) { NewLine = "\r\n", AutoFlush = true };
        using var upstreamReader = new StreamReader(upstreamStream, Encoding.ASCII, leaveOpen: true);
        using var upstreamWriter = new StreamWriter(upstreamStream, Encoding.ASCII, leaveOpen: true) { NewLine = "\r\n", AutoFlush = true };

        await ForwardReplyAsync(upstreamReader, clientWriter);

        while (!_cts.IsCancellationRequested)
        {
            var line = await clientReader.ReadLineAsync(_cts.Token);
            if (line is null) return;

            if (line.StartsWith("RCPT TO:", StringComparison.OrdinalIgnoreCase))
            {
                // Drop strictly before DATA is ever sent: server has NOT accepted any message.
                client.LingerState = new LingerOption(true, 0);
                client.Close();
                return;
            }

            await upstreamWriter.WriteLineAsync(line.AsMemory(), _cts.Token);
            await ForwardReplyAsync(upstreamReader, clientWriter);
            if (line.Equals("QUIT", StringComparison.OrdinalIgnoreCase)) return;
        }
    }

    private async Task RelayAndDropAfterDataAcceptedAsync(TcpClient client, NetworkStream clientStream, NetworkStream upstreamStream)
    {
        using var clientReader = new StreamReader(clientStream, Encoding.ASCII, leaveOpen: true);
        using var clientWriter = new StreamWriter(clientStream, Encoding.ASCII, leaveOpen: true) { NewLine = "\r\n", AutoFlush = true };
        using var upstreamReader = new StreamReader(upstreamStream, Encoding.ASCII, leaveOpen: true);
        using var upstreamWriter = new StreamWriter(upstreamStream, Encoding.ASCII, leaveOpen: true) { NewLine = "\r\n", AutoFlush = true };

        // Relay initial greeting from Mailpit
        await ForwardReplyAsync(upstreamReader, clientWriter);

        while (!_cts.IsCancellationRequested)
        {
            var line = await clientReader.ReadLineAsync(_cts.Token);
            if (line is null) return;

            await upstreamWriter.WriteLineAsync(line.AsMemory(), _cts.Token);

            if (line.Equals("DATA", StringComparison.OrdinalIgnoreCase))
            {
                var dataReply = await ForwardReplyAsync(upstreamReader, clientWriter);
                if (!dataReply.StartsWith("354", StringComparison.Ordinal)) continue;

                // Relay message body until the single dot line.
                while (true)
                {
                    var dataLine = await clientReader.ReadLineAsync(_cts.Token);
                    if (dataLine is null) return;
                    await upstreamWriter.WriteLineAsync(dataLine.AsMemory(), _cts.Token);
                    if (dataLine == ".") break;
                }

                // Read Mailpit's acceptance reply (250 OK) without forwarding it to the client.
                var accepted = await ReadReplyAsync(upstreamReader);
                if (accepted.StartsWith("250", StringComparison.Ordinal))
                    Interlocked.Increment(ref _droppedAfterDataAccepted);

                // Hard-reset client TCP connection so MailKit sees a lost answer after server acceptance.
                client.LingerState = new LingerOption(true, 0);
                client.Close();
                return;
            }

            await ForwardReplyAsync(upstreamReader, clientWriter);
            if (line.Equals("QUIT", StringComparison.OrdinalIgnoreCase)) return;
        }
    }

    private async Task<string> ReadReplyAsync(StreamReader reader)
    {
        var last = string.Empty;
        while (true)
        {
            var line = await reader.ReadLineAsync(_cts.Token);
            if (line is null) return last;
            last = line;
            if (line.Length < 4 || line[3] != '-') return last;
        }
    }

    private async Task<string> ForwardReplyAsync(StreamReader reader, StreamWriter writer)
    {
        var last = string.Empty;
        while (true)
        {
            var line = await reader.ReadLineAsync(_cts.Token);
            if (line is null) return last;
            await writer.WriteLineAsync(line.AsMemory(), _cts.Token);
            last = line;
            if (line.Length < 4 || line[3] != '-') return last;
        }
    }

    public async ValueTask DisposeAsync()
    {
        _unstall.TrySetCanceled();
        await _cts.CancelAsync();
        _listener.Stop();
        try { await _acceptLoop; } catch { }
        _cts.Dispose();
    }
}
