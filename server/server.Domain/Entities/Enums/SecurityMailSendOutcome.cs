namespace server.Domain.Entities.Enums;

public enum SecurityMailSendOutcome
{
    Sent = 1,
    Disabled = 2,
    TransientFailure = 3,
    PermanentFailure = 4,
    OutcomeUnknown = 5,
    Aborted = 6
}
