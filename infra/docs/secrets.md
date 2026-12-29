# Lotero — Environment Variables & Secrets Inventory

No real secret is ever committed to Git or baked into container images. Each environment uses its own non-tracked `.env` file (`0600`, owned by the deploy user) created from:

- [`infra/.env.development.example`](../.env.development.example)
- [`infra/.env.staging.example`](../.env.staging.example)
- [`infra/.env.production.example`](../.env.production.example)

Compose mounts the database password, signing key and SMTP password as service secrets. Keep the SMTP variable defined even when empty. Recreate affected containers after rotation. Docker host administrators can still access secrets. The API launcher reads the files at startup, including for migrations and platform bootstrap.

Deploy and rollback atomically update the image pair in the installation env file. Keep it writable by the deploy user and use the same file for restarts. After rollback, build under new tags and pass both explicitly to deploy. Never rebuild a pinned rollback tag. Set a unique public `LOTO_RELEASE_TAG` before building web images. The browser environment and release are build-time values.

## Variable catalog

| Variable | Consumer | Required | Secret | Where it lives | Notes |
| --- | --- | --- | --- | --- | --- |
| `ASPNETCORE_ENVIRONMENT` | API | Yes | No | Host `.env` | `Development`, `Staging`, or `Production`. |
| `LOTO_RELEASE_TAG` | Compose / API | No | No | Host `.env` / deploy script | Release version tag attached to error-tracking payloads. |
| `LOTO_API_IMAGE` | Compose / deploy | No | No | Host `.env` / deploy script | Docker image tag for `api`. |
| `LOTO_WEB_IMAGE` | Compose / deploy | No | No | Host `.env` / deploy script | Docker image tag for `web`. |
| `LOTO_CADDY_IMAGE` | Compose / deploy | No | No | Host `.env` / deploy script | Docker image tag for `caddy`. |
| `SERVER_DB_HOST` | API / backup / restore | Yes | No | Host `.env` | `postgres` inside Docker Compose; managed DB host later. |
| `SERVER_DB_PORT` | API / backup / restore | No (5432) | No | Host `.env` | PostgreSQL TCP port. |
| `SERVER_DB_NAME` | Postgres / API / scripts | Yes | No | Host `.env` | `loto_dev_local`, `loto_staging`, or `loto_prod`. |
| `SERVER_DB_USERNAME` | Postgres / API / scripts | Yes | No | Host `.env` | Dedicated DB role per environment. |
| `SERVER_DB_PASSWORD` | Postgres / API / scripts | Yes | **Yes** | Host `.env` + password manager | Unique random password per environment (`openssl rand -hex 24`). |
| `SERVER_TOKEN_SIGNING_KEY` | API (`Token:SigningKey`) | Yes | **Yes** | Host `.env` + password manager | HMAC-SHA256 key, minimum 256 bits (`openssl rand -base64 48`). |
| `SERVER_TOKEN_EXPIRATION_MINUTES` | API (`Token:ExpirationTimeInMinutes`) | Yes | No | Host `.env` | Default `60`. |
| `LOTO_NETWORK_PREFIX` | Compose bridge and API trusted peers | No | No | Host `.env` | Three octets of a free private /24 per stack. Only web (.10) and Caddy (.11) are trusted. For an existing bridge, back up first, then use Compose down without volume removal and up with the same project name to recreate the network. |
| `CADDY_SITE_ADDRESS` | Caddy | Yes | No | Host `.env` | `localhost` locally; real web domain (`app.<domain>`) on VPS. |
| `CADDY_API_ADDRESS` | Caddy | Yes | No | Host `.env` | `api.localhost` locally; real mobile API domain (`api.<domain>` / `api-staging.<domain>`) on VPS. |
| `CADDY_TLS` | Caddy | Yes | No | Host `.env` | `internal` locally; ACME contact email on VPS. |
| `CADDY_BIND_HOST` | Compose | No (127.0.0.1) | No | Host `.env` | `127.0.0.1` locally; `0.0.0.0` on VPS. |
| `CADDY_HTTP_PORT` | Compose | No (8080) | No | Host `.env` | `8080` locally; `80` on VPS. |
| `CADDY_HTTPS_PORT` | Compose | No (8443) | No | Host `.env` | `8443` locally; `443` on VPS. |
| `LOTO_API_BASE_URL` | Web (server-only) | Yes | No | Compose / Host `.env` | `http://api:8080` inside Compose. Never exposed to browser chunks. |
| `LOTO_WEB_ORIGIN` | Web (BFF origin check) | Yes | No | Host `.env` | Exact public origin (`https://localhost:8443` or `https://app.seudominio.com.br`). |
| `SERVER_ACCOUNT_APPLICATION_URL` | API (`AccountSecurity:ApplicationUrl`) | Yes (defaults to `${LOTO_WEB_ORIGIN}/` in Compose) | No | Host `.env` | Public base URL used in invitation and password-reset links; **must end with `/`** and use HTTPS outside loopback. |
| `SERVER_ACCOUNT_RESET_MINUTES` | API | No (60) | No | Host `.env` | Password reset token TTL in minutes. |
| `SERVER_ACCOUNT_INVITATION_HOURS` | API | No (72) | No | Host `.env` | Employee invitation token TTL in hours. |
| `SERVER_ACCOUNT_RECOVERY_COOLDOWN_SECONDS` | API | No (60) | No | Host `.env` | Cooldown between password recovery emails. |
| `SERVER_LOGIN_REQUESTS_PER_MINUTE` | API | No (30) | No | Host `.env` | Per-network login request rate limit. |
| `SERVER_LOGIN_CLIENT_FAILURE_LIMIT` | API | No (5) | No | Host `.env` | Failed login threshold per client network (`LoginProtectionOptionsFactory` default: 5). |
| `SERVER_LOGIN_ACCOUNT_FAILURE_LIMIT` | API | No (20) | No | Host `.env` | Failed login threshold per account (`LoginProtectionOptionsFactory` default: 20; must be >= client limit). |
| `SERVER_LOGIN_FAILURE_WINDOW_MINUTES` | API | No (15) | No | Host `.env` | Sliding window for failed login counters. |
| `SERVER_LOGIN_COOLDOWN_MINUTES` | API | No (15) | No | Host `.env` | Lockout cooldown after exceeding failure limits. |
| `SERVER_SECURITY_MAIL_ENABLED` | API (`SecurityMail:Enabled`) | No (`false`) | No | Host `.env` | Must stay `false` when no SMTP provider is configured. |
| `SERVER_SECURITY_MAIL_HOST` | API (`SecurityMail:Host`) | When mail enabled | No | Host `.env` | `smtp.resend.com` in Staging/Production; `127.0.0.1` for local Mailpit. |
| `SERVER_SECURITY_MAIL_PORT` | API (`SecurityMail:Port`) | No (587) | No | Host `.env` | `587` for Resend SMTP; `11025` for local Mailpit. |
| `SERVER_SECURITY_MAIL_FROM` | API (`SecurityMail:From`) | When mail enabled | No | Host `.env` | Verified sender address on Registro.br domain. |
| `SERVER_SECURITY_MAIL_USERNAME` | API (`SecurityMail:Username`) | When mail enabled | No | Host `.env` | `resend` for Resend SMTP. |
| `SERVER_SECURITY_MAIL_PASSWORD` | API (`SecurityMail:Password`) | When mail enabled | **Yes** | Host `.env` + password manager | Resend API key. Empty placeholder until provider exists. |
| `SERVER_GOOGLE_CLIENT_ID_WEB` | API (`GoogleIdentity:ClientIds:0`) and Web (`LOTO_GOOGLE_CLIENT_ID`) | No | No | Host `.env` | Google OAuth Web Client ID. Empty keeps Google sign-in disabled. |
| `SERVER_SENTRY_DSN` | API (`ErrorTracking:Dsn`) | No | **Yes** | Host `.env` + password manager | Sentry DSN. Empty keeps error tracking hook disabled. |
| `WEB_SENTRY_DSN` | Web | No | No (public DSN) | Build and host `.env` | Public HTTPS DSN only. Rebuild the web image when changing or clearing it. Browser CSP and client destination are fixed at build time. Leave empty to disable. |
| `SERVER_IDEMPOTENCY_COORDINATION_LOCK_TIMEOUT_SECONDS` | API | No (5) | No | Host `.env` | Transaction-local PostgreSQL lock timeout for idempotency keys. |
| `SERVER_IDEMPOTENCY_CLEANUP_INTERVAL_HOURS` | API | No (24) | No | Host `.env` | Cadence of expired idempotency-row cleanup sweep. |
| `SERVER_IDEMPOTENCY_CLEANUP_BATCH_SIZE` | API | No (500) | No | Host `.env` | Max rows deleted per cleanup batch. |
| `BACKUP_DIR` | Backup / deploy scripts | Yes | No | Host `.env` | Local directory holding encrypted `.sql.gz.enc` backups. |
| `BACKUP_ENCRYPTION_KEY` | Backup / restore scripts | Yes | **Yes** | Host `.env` + **offline password manager** | AES-256-CBC (PBKDF2) passphrase. Losing this key makes backups unrecoverable. |
| `BACKUP_RETENTION_DAYS` | Backup script | No (30) | No | Host `.env` | Number of days to retain local encrypted backups before pruning. |
| `BACKUP_S3_BUCKET` | Backup script | No | No | Host `.env` | Cloudflare R2 bucket name. Empty skips remote upload cleanly. |
| `BACKUP_S3_ENDPOINT` | Backup script | When bucket set | No | Host `.env` | Cloudflare R2 S3-compatible endpoint URL (`https://<account>.r2.cloudflarestorage.com`). |
| `BACKUP_S3_ACCESS_KEY_ID` | Backup script | When bucket set | **Yes** | Host `.env` + password manager | R2 API token access key ID (write-only scoped to backup bucket). |
| `BACKUP_S3_SECRET_ACCESS_KEY` | Backup script | When bucket set | **Yes** | Host `.env` + password manager | R2 API token secret access key. |
| `BACKUP_S3_PREFIX` | Backup script | No (`backups`) | No | Host `.env` | Object prefix inside the bucket (`staging` or `production`). |
| `BACKUP_HEALTHCHECK_URL` | Backup script | No | No | Host `.env` | Optional UptimeRobot/Healthchecks heartbeat URL pinged after successful backup for failure alerting. |

## GitHub Actions secrets

CI workflows (`.github/workflows/ci.yml` and `.github/workflows/web-e2e.yml`) require **zero secrets** — they run solely against disposable PostgreSQL and Mailpit service containers with ephemeral CI-only credentials. Future CD automation (not active while no VPS exists) will store `VPS_HOST`, `VPS_USER`, and `VPS_SSH_KEY` as GitHub Environment secrets scoped to `staging` and `production`.

## Rotation & storage rules

1. Store a copy of `BACKUP_ENCRYPTION_KEY`, `SERVER_DB_PASSWORD`, and `SERVER_TOKEN_SIGNING_KEY` in the owner's password manager outside the VPS.
2. Never pass secrets as CLI arguments visible in `ps`: `backup-db.sh` and `restore-db.sh` pass `BACKUP_ENCRYPTION_KEY` via `env:BACKUP_ENCRYPTION_KEY` to `openssl`, use local Unix-socket auth inside `postgres` for Compose commands (and a mode `0600` temp `PGPASSFILE` for direct TCP), and `deploy.sh` runs `/app/efbundle` using `ConnectionStrings__DefaultConnection` from the container environment rather than `--connection` on the CLI.
3. Never reuse any secret across `Development`, `Staging`, and `Production`.

### Public contact details

Set LOTO_COMPANY_NAME, LOTO_COMPANY_CNPJ, LOTO_COMPANY_ADDRESS and LOTO_SUPPORT_EMAIL for both the web build and the running service. These values are public. The launcher rejects missing values even on loopback and in CI. The pages read runtime configuration. Supply synthetic contacts explicitly in test jobs only.

Compose passes the four values from the environment file to the web build as Docker build arguments and to the web service as runtime settings. Quote values containing spaces so the same file works with the deployment shell scripts. The Dockerfile declares the arguments only in the build stage. CI supplies synthetic values in the web bundle step and its temporary smoke environment file. There are no production defaults. Owner and lawyer approval of the text, details and retention practices is pending.

### App associations

LOTO_APPLE_TEAM_ID is the ten-character uppercase team identifier. LOTO_APPLE_BUNDLE_IDS lists the signed bundles separated by commas. Supply both or leave both empty. LOTO_ANDROID_APPS uses one group per package separated by semicolons. In each group put the package name first, then one or more comma-separated signing certificate SHA-256 fingerprints (32 hexadecimal bytes separated by colons). Keep staging and production separate. These identifiers are public. Do not put keys, login tokens or URLs in these fields.

The HTTPS web origin serves JSON directly under /.well-known/apple-app-site-association and /.well-known/assetlinks.json. Each missing platform returns 404. Android 15 dynamic rules complement the exact /invitation and /reset-password manifest paths needed on older devices. The mail links carry capabilities only in the fragment. Test release signing, entitlement, domain verification and browser fallback on both devices before launch.
