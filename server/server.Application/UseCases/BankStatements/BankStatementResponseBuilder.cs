using server.Communication.Responses;
using server.Domain.Entities;
using server.Domain.Interfaces;

namespace server.Application.UseCases.BankStatements;

public class BankStatementResponseBuilder(IBankStatementsRepository statements)
{
    public async Task<ResponseBankStatementJson> Build(BankStatementImport import, bool duplicate, CancellationToken ct)
    {
        var ordered = import.Lines.OrderBy(l => l.Line.PostedOn).ThenBy(l => l.Line.Id).ToList();
        var matchedLineIds = await statements.ListMatchedLineIds(ordered.Select(l => l.Line.Id).ToList(), ct);
        var lines = new List<ResponseBankStatementLineJson>(ordered.Count);
        foreach (var link in ordered)
        {
            var l = link.Line;
            lines.Add(new ResponseBankStatementLineJson
            {
                Id = l.Id, Version = l.Version, BankIdentity = l.BankIdentity, PostedOn = l.PostedOn,
                Amount = l.Amount, Name = l.Name, Memo = l.Memo, AmbiguousIdentity = l.AmbiguousIdentity,
                Matched = matchedLineIds.Contains(l.Id)
            });
        }
        return new ResponseBankStatementJson { Id = import.Id, BankAccountId = import.BankAccountId, AccountBindingId = import.AccountBindingId, DuplicateImport = duplicate, Lines = lines };
    }
}
