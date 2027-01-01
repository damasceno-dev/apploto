#!/bin/sh
# Run inside the API container to inspect durable security mail delivery health
# without printing any e-mail addresses, capability tokens, or database credentials.
set -eu
if [ -f /run/api-secrets.sh ] && [ -z "${ConnectionStrings__DefaultConnection:-}" ]; then
  exec /bin/sh /run/api-secrets.sh /app/mail-status "$@"
fi
export LOTO_CLI_AccountSecurity__ApplicationUrl="${AccountSecurity__ApplicationUrl:?}"
export LOTO_CLI_SecurityMail__Enabled="${SecurityMail__Enabled:?}"
export LOTO_CLI_SecurityMail__LocalCapture="${SecurityMail__LocalCapture:-false}"
export LOTO_CLI_SecurityMail__Host="${SecurityMail__Host:?}"
export LOTO_CLI_SecurityMail__Port="${SecurityMail__Port:?}"
export LOTO_CLI_SecurityMail__From="${SecurityMail__From:?}"
export LOTO_CLI_SecurityMail__Username="${SecurityMail__Username:-}"
export LOTO_CLI_SecurityMail__Password="${SecurityMail__Password:-}"
exec dotnet /app/cli/server.Cli.dll mail-status \
  --environment Production --connection-env ConnectionStrings__DefaultConnection "$@"
