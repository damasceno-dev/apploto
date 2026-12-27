using server.Application.Services.Security;
using server.Communication.Requests;
using server.Communication.Responses;
using server.Domain.Interfaces;

namespace server.Application.UseCases.Users.DeleteAccount;

public sealed class ReadDeletionReceiptUseCase(IAccountDeletionRepository repository)
{
    public async Task<ResponseDeletionReceiptJson> Execute(RequestDeletionReceiptJson request) =>
        new(request.Receipt != Guid.Empty && await repository.HasReceipt(SecurityRules.Hash(request.Receipt.ToString("N"))));
}
