using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.EntityFrameworkCore;
using server.Controllers;
using server.Domain.Interfaces;
using server.Infrastructure;

namespace server.Filters;

/// <summary>
/// Pin one shared lock before MVC authenticates or caches the actor. A branch command touches
/// its branch, an identity command its principal. Anonymous login and renewal already serialize
/// on the canonical email and reread the active principal inside their own transaction.
/// </summary>
public sealed class AccountCommandFence(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext context, ServerDbContext db, ITokenProvider provider, ITokenServices tokens)
    {
        var action = context.GetEndpoint()?.Metadata.GetMetadata<ControllerActionDescriptor>();
        if (action is null || HttpMethods.IsGet(context.Request.Method) ||
            action.ControllerTypeInfo.AsType() == typeof(AccountSecurityController) &&
            action.ActionName is nameof(AccountSecurityController.DeleteAccount) or nameof(AccountSecurityController.Receipt) ||
            provider.GetTokenValue() is not { Length: > 0 } bearer ||
            tokens.ValidateToken(bearer) is not { IsSuccess: true } actor)
        {
            await next(context);
            return;
        }

        var domain = actor.BranchId.HasValue ? ISecurityCoordination.Shop : ISecurityCoordination.Principal;
        var key = ISecurityCoordination.LockKey(actor.BranchId ?? actor.UserId);
        await db.Database.OpenConnectionAsync(context.RequestAborted);
        try
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_lock_shared({domain}, {key})", context.RequestAborted);
            try { await next(context); }
            finally { await db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_unlock_shared({domain}, {key})"); }
        }
        finally { await db.Database.CloseConnectionAsync(); }
    }
}
