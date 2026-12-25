#!/bin/sh
# Compose mounts these files for the API, migrations and bootstrap CLI.
set -eu
password=$(cat /run/secrets/db_password)
signing=$(cat /run/secrets/signing_key)
mail=$(cat /run/secrets/mail_password)
: "${password:?missing database password}" "${signing:?missing signing key}"
escaped=$(printf %s "$password" | sed 's/"/""/g')
export ConnectionStrings__DefaultConnection="Host=postgres;Port=5432;Database=$SERVER_DB_NAME;Username=$SERVER_DB_USERNAME;Password=\"$escaped\""
export Token__SigningKey="$signing" SecurityMail__Password="$mail"
exec "$@"
