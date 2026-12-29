using Microsoft.AspNetCore.Mvc;
using server.Communication.Responses;
using server.Exceptions;
using server.Exceptions.Exceptions;
using server.Headers;
using server.Observability;

namespace server.ExceptionHandling;

public class ApiExceptionHandler : IApiExceptionHandler
{
    public ObjectResult HandleException(Exception exception, HttpContext httpContext)
    {
        exception = PostgresExceptionHandler.Normalize(exception);

        if (exception is not ServerException)
        {
            httpContext.RequestServices?.GetService<ILogger<ApiExceptionHandler>>()?
                .LogError(exception, "Unhandled exception on {Method} {Path}", httpContext.Request.Method, httpContext.Request.Path.Value ?? "/");
            httpContext.RequestServices?.GetService<IErrorTracker>()?.CaptureException(exception, httpContext);
        }

        var environment = httpContext.RequestServices?.GetService<IWebHostEnvironment>();
        var errorMessage = environment?.EnvironmentName == "Development"
            ? GetErrorDetail(exception, httpContext)
            : ResourcesErrorMessages.UNKNOWN_ERROR;

        if (exception is TooManyAttemptsException tooMany)
            RetryAfterHeader.Write(httpContext.Response, tooMany.RetryAfter);

        return exception is ServerException serverException
            ? new ObjectResult(ToResponse(serverException)) { StatusCode = serverException.GetStatusCode }
            : new ObjectResult(new ResponseErrorJson(errorMessage)) { StatusCode = StatusCodes.Status500InternalServerError };
    }

    private static ResponseErrorJson ToResponse(ServerException exception)
    {
        var messages = exception.GetErrorMessages;
        return new ResponseErrorJson(messages) {
            ErrorCode = ApiErrorCodeCatalog.Resolve(messages),
            ResolutionBranchId = (exception as ConflictException)?.ResolutionBranchId
        };
    }

    private static string GetErrorDetail(Exception exception, HttpContext httpContext)
    {
        var innerMessage = exception.InnerException?.Message ?? "No inner exception was thrown";
        var truncatedMessage = innerMessage.Length > 150 ? innerMessage[..150] + "..." : innerMessage;
        return $"Método: {httpContext.Request.Method} {httpContext.Request.Path}, Erro: {exception.Message}, Exception: {truncatedMessage}";
    }
}