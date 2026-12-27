using FluentValidation;
using server.Application.UseCases.Users.Google;
using server.Communication.Requests;
using server.Exceptions;

namespace server.Application.UseCases.Users.DeleteAccount;

public sealed class DeleteAccountFluentValidation : AbstractValidator<RequestDeleteAccountJson>
{
    public DeleteAccountFluentValidation()
    {
        RuleFor(x => x.Receipt).NotEmpty().WithMessage(ResourcesErrorMessages.SECURITY_TOKEN_INVALID);
        RuleFor(x => x.CurrentPassword).NotEmpty().When(x => x.Google is null)
            .WithMessage(ResourcesErrorMessages.SECURITY_CURRENT_PASSWORD_REQUIRED);
        RuleFor(x => x.Google!).SetValidator(new GoogleSignInFluentValidation()).When(x => x.Google is not null);
    }
}
