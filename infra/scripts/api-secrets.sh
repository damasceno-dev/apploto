#!/bin/sh
# Compose mounts these files for the API, migrations and bootstrap CLI.
# Compose v5 omits env-backed secret files when the variable is empty (e.g. unconfigured SMTP).
set -eu
password=$(cat /run/secrets/db_password)
signing=$(cat /run/secrets/signing_key)
if [ -f /run/secrets/mail_password ]; then
  mail=$(cat /run/secrets/mail_password)
else
  mail=""
fi
: "${password:?missing database password}" "${signing:?missing signing key}"
escaped=$(printf %s "$password" | sed 's/"/""/g')
export ConnectionStrings__DefaultConnection="Host=postgres;Port=5432;Database=$SERVER_DB_NAME;Username=$SERVER_DB_USERNAME;Password=\"$escaped\";Maximum Pool Size=${SERVER_DB_MAX_POOL_SIZE:-40};Timeout=15"
export Token__SigningKey="$signing" SecurityMail__Password="$mail"
exec "$@"
