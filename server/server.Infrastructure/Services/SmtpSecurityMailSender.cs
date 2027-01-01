using System.Net.Sockets;
using System.Text;
using MailKit;
using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;
using server.Domain.Interfaces;

namespace server.Infrastructure.Services;

internal sealed class SmtpSecurityMailSender(SecurityMailOptions options) : ISecurityMailSender
{
    public bool IsEnabled => options.Enabled;

    public Task<SecurityMailSendResult> Send(string recipient, string subject, string body, CancellationToken ct = default) =>
        Send(recipient, subject, body, onBeforeSubmit: null, ct);

    public async Task<SecurityMailSendResult> Send(
        string recipient,
        string subject,
        string body,
        Func<Task<bool>>? onBeforeSubmit,
        CancellationToken ct = default)
    {
        if (!options.Enabled) return SecurityMailSendResult.Disabled();

        MimeMessage message;
        try
        {
            message = new MimeMessage();
            message.From.Add(MailboxAddress.Parse(options.From));
            message.To.Add(MailboxAddress.Parse(recipient));
            message.Subject = subject;
            message.Body = new TextPart("plain") { Text = body };
        }
        catch (Exception)
        {
            return SecurityMailSendResult.Permanent("SMTP_INVALID_ADDRESS");
        }

        // In-memory tracker that logs nothing and only detects when the client sends DATA/BDAT,
        // so transport drops during MAIL FROM or RCPT TO (strictly before DATA) are safely retried.
        using var phaseTracker = new DataPhaseTracker();
        using var client = new SmtpClient(phaseTracker) { Timeout = 5000 };
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));

        // Phase 1: Connect and authenticate. Any failure here occurs strictly before DATA,
        // so the server has definitely NOT accepted the message and retry is safe.
        try
        {
            await client.ConnectAsync(options.Host, options.Port,
                options.LocalCapture ? SecureSocketOptions.None : SecureSocketOptions.StartTls, timeout.Token);
        }
        catch (SslHandshakeException)
        {
            return SecurityMailSendResult.Transient("SMTP_TLS_FAILED");
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return SecurityMailSendResult.Transient("SMTP_TIMEOUT");
        }
        catch (Exception)
        {
            return SecurityMailSendResult.Transient("SMTP_CONNECT_FAILED");
        }

        if (!string.IsNullOrEmpty(options.Username))
        {
            try
            {
                await client.AuthenticateAsync(options.Username, options.Password ?? string.Empty, timeout.Token);
            }
            catch (AuthenticationException)
            {
                return SecurityMailSendResult.Transient("SMTP_AUTH_FAILED");
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                return SecurityMailSendResult.Transient("SMTP_TIMEOUT");
            }
            catch (Exception)
            {
                return SecurityMailSendResult.Transient("SMTP_AUTH_FAILED");
            }
        }

        // Mark dispatch started only after connect/TLS/auth succeeded and immediately before submission.
        // If the job was cancelled or superseded while connecting (0 rows updated), skip submission.
        if (onBeforeSubmit is not null && !await onBeforeSubmit())
        {
            try { await client.DisconnectAsync(true, timeout.Token); } catch { /* no protocol/recipient/body logging */ }
            return SecurityMailSendResult.Aborted();
        }

        // Phase 2: SMTP transaction (MAIL FROM / RCPT TO / DATA / 250 OK).
        var serverAccepted = false;
        client.MessageSent += (_, _) => serverAccepted = true;
        try
        {
            await client.SendAsync(message, timeout.Token);
            serverAccepted = true;
        }
        catch (SmtpCommandException ex)
        {
            // Explicit SMTP reply code: 5xx is permanent rejection, 4xx is temporary deferral.
            // Neither accepted the message.
            return (int)ex.StatusCode >= 500
                ? SecurityMailSendResult.Permanent("SMTP_PERMANENT_ERROR")
                : SecurityMailSendResult.Transient("SMTP_TEMPORARY_ERROR");
        }
        catch (Exception ex) when (ex is IOException or SocketException or SmtpProtocolException or TimeoutException or OperationCanceledException)
        {
            if (serverAccepted)
            {
                // 250 OK already arrived before a subsequent error.
                return SecurityMailSendResult.Sent();
            }
            if (!phaseTracker.DataPhaseEntered)
            {
                // Transport dropped during MAIL FROM or RCPT TO, strictly before DATA/BDAT was sent.
                return SecurityMailSendResult.Transient("SMTP_CONNECTION_DROPPED");
            }
            // Connection dropped or timed out after DATA was transmitted: the server may have accepted
            // the message while its 250 reply was lost in transit. Err on the side of not sending twice.
            return SecurityMailSendResult.Unknown("SMTP_OUTCOME_UNKNOWN");
        }
        catch (Exception)
        {
            if (serverAccepted) return SecurityMailSendResult.Sent();
            return phaseTracker.DataPhaseEntered
                ? SecurityMailSendResult.Unknown("SMTP_OUTCOME_UNKNOWN")
                : SecurityMailSendResult.Transient("SMTP_CONNECTION_DROPPED");
        }

        // SMTP acceptance already occurred. A disconnect failure must not mislabel an accepted send.
        try { await client.DisconnectAsync(true, timeout.Token); } catch { /* no protocol/recipient/body logging */ }
        return SecurityMailSendResult.Sent();
    }

    private sealed class DataPhaseTracker : IProtocolLogger
    {
        public IAuthenticationSecretDetector? AuthenticationSecretDetector { get; set; }
        public bool DataPhaseEntered { get; private set; }

        public void LogConnect(Uri uri) { }
        public void LogServer(byte[] buffer, int offset, int count) { }

        public void LogClient(byte[] buffer, int offset, int count)
        {
            if (DataPhaseEntered || count <= 0) return;
            var text = Encoding.ASCII.GetString(buffer, offset, Math.Min(count, 256));
            if (text.StartsWith("DATA\r\n", StringComparison.OrdinalIgnoreCase) ||
                text.StartsWith("BDAT ", StringComparison.OrdinalIgnoreCase) ||
                text.Contains("\r\nDATA\r\n", StringComparison.OrdinalIgnoreCase) ||
                text.Contains("\r\nBDAT ", StringComparison.OrdinalIgnoreCase))
            {
                DataPhaseEntered = true;
            }
        }

        public void Dispose() { }
    }
}
