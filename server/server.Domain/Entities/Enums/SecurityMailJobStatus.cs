namespace server.Domain.Entities.Enums;

public enum SecurityMailJobStatus
{
    Pending = 1,
    Sending = 2,
    Sent = 3,
    Failed = 4,
    Cancelled = 5
}
