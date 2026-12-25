#!/bin/sh
# Run inside the API container. Reuse the configured SMTP and HTTPS settings
# without passing the connection string or mail credentials as CLI arguments.
set -eu
if [ -f /run/api-secrets.sh ] && [ -z "${ConnectionStrings__DefaultConnection:-}" ]; then
  exec /bin/sh /run/api-secrets.sh /app/bootstrap-platform "$@"
fi
export LOTO_CLI_AccountSecurity__ApplicationUrl="${AccountSecurity__ApplicationUrl:?}"
export LOTO_CLI_SecurityMail__Enabled="${SecurityMail__Enabled:?}"
export LOTO_CLI_SecurityMail__LocalCapture="${SecurityMail__LocalCapture:-false}"
export LOTO_CLI_SecurityMail__Host="${SecurityMail__Host:?}"
export LOTO_CLI_SecurityMail__Port="${SecurityMail__Port:?}"
export LOTO_CLI_SecurityMail__From="${SecurityMail__From:?}"
export LOTO_CLI_SecurityMail__Username="${SecurityMail__Username:-}"
export LOTO_CLI_SecurityMail__Password="${SecurityMail__Password:-}"
exec dotnet /app/cli/server.Cli.dll bootstrap-platform \
  --environment Production --connection-env ConnectionStrings__DefaultConnection "$@"
