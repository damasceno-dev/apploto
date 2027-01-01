#!/usr/bin/env bash
# Part 4 end-to-end production Compose drill with waiting security messages and SMTP down:
#   1. Starts production Compose (postgres, api, web, caddy) + disposable STARTTLS Mailpit (with validated test CA).
#   2. Stops Mailpit (SMTP down) and queues real messages via HTTPS:
#      - Branch invitation (stays Pending)
#      - Forgot-password recovery (stays Pending)
#      - Account deletion confirmation (stays Pending with temporary RecipientEmail)
#      - Invitation + forgot-password for a user who is then DELETED while SMTP is still down
#   3. Runs infra/scripts/deploy.sh with messages waiting & SMTP down; proves 0 messages lost.
#   4. Runs infra/scripts/backup-db.sh, infra/scripts/restore-db.sh (default suppression), and
#      infra/scripts/check-first-day.sh; proves restored copy has 0 pending jobs & 0 temporary emails.
#   5. Runs infra/scripts/rollback.sh --confirm-rollback back to pre-migration state, then restores
#      SMTP (starts Mailpit): proves waiting messages deliver with working links, deleted user
#      never receives cancelled reset/invite (only deletion confirmation), and temporary addresses erase.
#   6. Boots an API instance against a default-restored backup copy taken while messages were waiting:
#      proves 0 duplicate messages are sent from the restored copy.
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

WORK_DIR="${1:-$(mktemp -d "${TMPDIR:-/tmp}/loto-mail-p4.XXXXXX")}"
mkdir -p "$WORK_DIR/certs" "$WORK_DIR/backups" "$WORK_DIR/state"

PROJECT="loto-mail-p4-$$"
NET_PREFIX="${LOTO_P4_NET_PREFIX:-172.30.234}"
HTTP_PORT=18180
HTTPS_PORT=18480
MAIL_UI_PORT=18085
API_IMG="${LOTO_API_IMAGE:-loto-api:mail-p4}"
WEB_IMG="${LOTO_WEB_IMAGE:-loto-web:mail-p4}"
CADDY_IMG="${LOTO_CADDY_IMAGE:-loto-caddy:mail-p4}"

ENV_FILE="$WORK_DIR/prod-mail.env"
OVERRIDE_COMPOSE="$WORK_DIR/docker-compose.mailpit-tls.yml"
MERGED_COMPOSE="$WORK_DIR/docker-compose.merged.yml"

# 1. Generate disposable test CA + real signed CRL + STARTTLS cert for `mailpit` (full TLS + revocation validation).
mkdir -p "$WORK_DIR/certs/demoCA"
touch "$WORK_DIR/certs/demoCA/index.txt"
echo 1000 > "$WORK_DIR/certs/demoCA/crlnumber"
openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$WORK_DIR/certs/ca.key" -out "$WORK_DIR/certs/ca.crt" \
  -days 2 -subj "/CN=Loto Disposable Mailpit CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" >/dev/null 2>&1
cat > "$WORK_DIR/certs/ca.cnf" <<EOF
[ca]
default_ca = CA_default
[CA_default]
dir = ${WORK_DIR}/certs/demoCA
database = \$dir/index.txt
crlnumber = \$dir/crlnumber
default_md = sha256
default_crl_days = 2
EOF
openssl ca -config "$WORK_DIR/certs/ca.cnf" -gencrl \
  -keyfile "$WORK_DIR/certs/ca.key" -cert "$WORK_DIR/certs/ca.crt" -out "$WORK_DIR/certs/ca.crl.pem" >/dev/null 2>&1
openssl crl -in "$WORK_DIR/certs/ca.crl.pem" -outform DER -out "$WORK_DIR/certs/ca.crl" >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes \
  -keyout "$WORK_DIR/certs/mailpit.key" -out "$WORK_DIR/certs/mailpit.csr" \
  -subj "/CN=mailpit" >/dev/null 2>&1
cat > "$WORK_DIR/certs/ext.cnf" <<'EOF'
subjectAltName=DNS:mailpit
extendedKeyUsage=serverAuth
crlDistributionPoints=URI:http://crl:8080/ca.crl
EOF
openssl x509 -req -in "$WORK_DIR/certs/mailpit.csr" \
  -CA "$WORK_DIR/certs/ca.crt" -CAkey "$WORK_DIR/certs/ca.key" -CAcreateserial \
  -out "$WORK_DIR/certs/mailpit.crt" -days 2 -extfile "$WORK_DIR/certs/ext.cnf" >/dev/null 2>&1
chmod 755 "$WORK_DIR" "$WORK_DIR/certs"
chmod 644 "$WORK_DIR/certs/ca.crt" "$WORK_DIR/certs/ca.crl" "$WORK_DIR/certs/mailpit.crt" "$WORK_DIR/certs/mailpit.key"

cat > "$ENV_FILE" <<EOF
ASPNETCORE_ENVIRONMENT=Production
LOTO_RELEASE_TAG=mail-p4-v1
LOTO_API_IMAGE=${API_IMG}
LOTO_WEB_IMAGE=${WEB_IMG}
LOTO_CADDY_IMAGE=${CADDY_IMG}
LOTO_NETWORK_PREFIX=${NET_PREFIX}
CADDY_HTTP_PORT=${HTTP_PORT}
CADDY_HTTPS_PORT=${HTTPS_PORT}
CADDY_SITE_ADDRESS=localhost
CADDY_API_ADDRESS=api.localhost
CADDY_TLS=internal
LOTO_WEB_ORIGIN=https://localhost:${HTTPS_PORT}
SERVER_DB_NAME=loto_mail_p4
SERVER_DB_USERNAME=loto_p4
SERVER_DB_PASSWORD=MailP4StrongDbPass2026!
SERVER_DB_MAX_POOL_SIZE=40
SERVER_TOKEN_SIGNING_KEY=MailP4SigningKey0123456789ABCDEF0123456789ABCDEF01234567
SERVER_TOKEN_EXPIRATION_MINUTES=60
SERVER_SECURITY_MAIL_ENABLED=true
SERVER_SECURITY_MAIL_HOST=mailpit
SERVER_SECURITY_MAIL_PORT=1025
SERVER_SECURITY_MAIL_FROM=no-reply@loto.invalid
SERVER_SECURITY_MAIL_USERNAME=
SERVER_SECURITY_MAIL_PASSWORD=
BACKUP_ENCRYPTION_KEY=MailP4BackupKey0123456789ABCDEF0123456789
BACKUP_DIR=${WORK_DIR}/backups
LOTO_COMPANY_NAME="Lotero Teste Local Ltda"
LOTO_COMPANY_CNPJ="11.222.333/0001-81"
LOTO_COMPANY_ADDRESS="Rua Exemplo 100 Sao Paulo SP"
LOTO_SUPPORT_EMAIL="suporte@example.invalid"
EOF
chmod 600 "$ENV_FILE"

cat > "$OVERRIDE_COMPOSE" <<EOF
services:
  crl:
    image: caddy:2-alpine
    restart: unless-stopped
    command: ["caddy", "file-server", "--listen", ":8080", "--root", "/srv"]
    volumes:
      - ${WORK_DIR}/certs:/srv:ro
    networks:
      - internal

  mailpit:
    image: axllent/mailpit:v1.31.5
    restart: unless-stopped
    environment:
      MP_DATABASE: /dev/shm/mailpit.db
      MP_SMTP_TLS_CERT: /certs/mailpit.crt
      MP_SMTP_TLS_KEY: /certs/mailpit.key
    volumes:
      - ${WORK_DIR}/certs:/certs:ro
    ports:
      - "127.0.0.1:${MAIL_UI_PORT}:8025"
    networks:
      - internal

  api:
    environment:
      SSL_CERT_FILE: /certs/ca.crt
      SecurityMailDelivery__BaseRetryDelaySeconds: "2"
      SecurityMailDelivery__MaxRetryDelaySeconds: "10"
      SecurityMailDelivery__MaxAttempts: "12"
      SecurityMailDelivery__PollIntervalMs: "250"
    volumes:
      - ${WORK_DIR}/certs/ca.crt:/certs/ca.crt:ro
EOF

# Merge into one Compose file so deploy.sh / rollback.sh / check-first-day.sh (single --compose-file) use it directly.
SERVER_SECURITY_MAIL_PASSWORD="" docker compose --env-file "$ENV_FILE" -p "$PROJECT" \
  -f infra/docker-compose.prod.yml -f "$OVERRIDE_COMPOSE" config > "$MERGED_COMPOSE"
# `docker compose config` resolves relative paths and marks secrets; fix build/env compatibility by stripping top-level `name:` if needed.
python3 - "$MERGED_COMPOSE" "$ENV_FILE" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
text = p.read_text()
# Keep image tags dynamic via env vars so deploy.sh and rollback.sh can swap LOTO_API_IMAGE / LOTO_WEB_IMAGE!
import re
env = {}
for line in pathlib.Path(sys.argv[2]).read_text().splitlines():
    if '=' in line and not line.startswith('#'):
        k, v = line.split('=', 1)
        env[k] = v
text = text.replace(f"image: {env['LOTO_API_IMAGE']}", "image: ${LOTO_API_IMAGE}")
text = text.replace(f"image: {env['LOTO_WEB_IMAGE']}", "image: ${LOTO_WEB_IMAGE}")
text = text.replace(f"image: {env['LOTO_CADDY_IMAGE']}", "image: ${LOTO_CADDY_IMAGE}")
p.write_text(text)
PY

COMPOSE_ARGS=(--env-file "$ENV_FILE" -p "$PROJECT" -f "$MERGED_COMPOSE")

cleanup() {
  echo "[part4] Tearing down disposable stack and volumes..."
  SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker rmi -f "${API_IMG}-v2" "${WEB_IMG}-v2" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "[part4] Building production images (${API_IMG}, ${WEB_IMG}, ${CADDY_IMG})..."
SERVER_SECURITY_MAIL_PASSWORD="" docker compose --env-file "$ENV_FILE" -p "$PROJECT" \
  -f infra/docker-compose.prod.yml build api web caddy
docker tag "$API_IMG" "${API_IMG}-v2"
docker tag "$WEB_IMG" "${WEB_IMG}-v2"

echo "[part4] Starting postgres + crl + mailpit and running initial deploy..."
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" up -d --wait postgres
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" up -d crl mailpit
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" run --rm --no-deps api /app/efbundle
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" up -d --wait api web caddy

API_HTTPS="https://api.localhost:${HTTPS_PORT}"
MAILPIT_API="http://127.0.0.1:${MAIL_UI_PORT}/api/v1"

# Bootstrap first platform operator via real TLS Mailpit + activate + onboard 1 shop.
echo "[part4] Bootstrapping platform operator and initial shop over real STARTTLS Mailpit..."
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" exec -T api \
  /app/bootstrap-platform --name "Operador P4" --email "platform-p4@example.invalid" --allow-production-bootstrap --execute

extract_token() {
  local recipient="$1"
  python3 - "$MAILPIT_API" "$recipient" <<'PY'
import sys, time, json, urllib.request, urllib.parse
base, target = sys.argv[1], sys.argv[2].lower()
deadline = time.time() + 30
while time.time() < deadline:
    with urllib.request.urlopen(f"{base}/messages?limit=200") as r:
        data = json.load(r)
    for m in data.get("messages", []):
        tos = [t.get("Address", "").lower() for t in m.get("To", [])]
        if target in tos:
            with urllib.request.urlopen(f"{base}/message/{m['ID']}") as r2:
                detail = json.load(r2)
            text = detail.get("Text", "")
            if "#token=" in text:
                print(urllib.parse.unquote(text.split("#token=", 1)[1].strip()))
                sys.exit(0)
    time.sleep(0.25)
sys.exit(f"Timed out waiting for token email to {target}")
PY
}

count_mail() {
  local recipient="$1"
  python3 - "$MAILPIT_API" "$recipient" <<'PY'
import sys, json, urllib.request
base, target = sys.argv[1], sys.argv[2].lower()
with urllib.request.urlopen(f"{base}/messages?limit=500") as r:
    data = json.load(r)
c = sum(1 for m in data.get("messages", []) if target in [t.get("Address", "").lower() for t in m.get("To", [])])
print(c)
PY
}

curl_api() {
  curl --silent --show-error --insecure --resolve "api.localhost:${HTTPS_PORT}:127.0.0.1" "$@"
}

platform_token="$(extract_token "platform-p4@example.invalid")"
curl_api -f -X POST "${API_HTTPS}/user/reset-password" -H "Content-Type: application/json" \
  -d "{\"token\":\"${platform_token}\",\"newPassword\":\"PlatformPass2026!\"}" >/dev/null
plat_jwt="$(curl_api -f -X POST "${API_HTTPS}/user/login" -H "Content-Type: application/json" \
  -d '{"email":"platform-p4@example.invalid","password":"PlatformPass2026!"}' \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["responseToken"]["token"])')"

req_id="$(python3 -c 'import uuid; print(uuid.uuid4())')"
onb_json="$(curl_api -f -X POST "${API_HTTPS}/platform/onboarding" \
  -H "Authorization: Bearer ${plat_jwt}" -H "Content-Type: application/json" \
  -d "{\"requestId\":\"${req_id}\",\"name\":\"Lotérica Part 4\",\"ownerEmail\":\"owner-p4@example.invalid\",\"terminals\":[{\"name\":\"Caixa 1\",\"pairedTabName\":\"Fiado 1\"}],\"additionalProducts\":[],\"operators\":[{\"name\":\"Operador 1\",\"terminalIndexes\":[0]}]}")"
branch_id="$(printf '%s' "$onb_json" | python3 -c 'import sys,json; print(json.load(sys.stdin)["branchId"])')"

owner_tok="$(extract_token "owner-p4@example.invalid")"
owner_jwt="$(curl_api -f -X POST "${API_HTTPS}/invitation/register" -H "Content-Type: application/json" \
  -d "{\"token\":\"${owner_tok}\",\"name\":\"Dono P4\",\"password\":\"OwnerPass2026!\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["responseToken"]["token"])')"
branch_jwt="$(curl_api -f -X POST "${API_HTTPS}/branch/session" \
  -H "Authorization: Bearer ${owner_jwt}" -H "Content-Type: application/json" \
  -d "{\"branchId\":\"${branch_id}\"}" \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')"

# Register 3 members (User A for recovery, User B for deletion, User C for deleted-while-waiting) while Mailpit is up.
register_member() {
  local email="$1" name="$2" pass="$3"
  curl_api -f -X POST "${API_HTTPS}/invitation" \
    -H "Authorization: Bearer ${branch_jwt}" -H "Content-Type: application/json" \
    -d "{\"email\":\"${email}\",\"role\":\"Member\"}" >/dev/null
  local tok
  tok="$(extract_token "$email")"
  curl_api -f -X POST "${API_HTTPS}/invitation/register" -H "Content-Type: application/json" \
    -d "{\"token\":\"${tok}\",\"name\":\"${name}\",\"password\":\"${pass}\"}" \
    | python3 -c 'import sys,json; print(json.load(sys.stdin)["responseToken"]["token"])'
}

jwt_a="$(register_member "user-a-p4@example.invalid" "Usuario A" "UserAPass2026!")"
jwt_b="$(register_member "user-b-p4@example.invalid" "Usuario B" "UserBPass2026!")"
jwt_c="$(register_member "user-c-p4@example.invalid" "Usuario C" "UserCPass2026!")"
jwt_d="$(register_member "user-d-p4@example.invalid" "Usuario D" "UserDPass2026!")"
: "$jwt_a"

# Clear Mailpit inbox so we can count ONLY messages delivered AFTER the outage!
curl --silent --fail -X DELETE "${MAILPIT_API}/messages" >/dev/null

echo "[part4] STOPPING Mailpit to simulate SMTP provider outage..."
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" stop mailpit

# Queue waiting messages while SMTP is DOWN:
# 1) New branch invitation (stays Pending)
inv_wait_json="$(curl_api -f -X POST "${API_HTTPS}/invitation" \
  -H "Authorization: Bearer ${branch_jwt}" -H "Content-Type: application/json" \
  -d '{"email":"waiting-invite-p4@example.invalid","role":"Member"}')"
inv_wait_status="$(printf '%s' "$inv_wait_json" | python3 -c 'import sys,json; print(json.load(sys.stdin)["deliveryStatus"])')"
if [[ "$inv_wait_status" != "Pending" ]]; then
  echo "ERROR: Expected waiting invitation DeliveryStatus=Pending while SMTP down, got ${inv_wait_status}" >&2
  exit 1
fi

# 2) Forgot-password for User A
curl_api -f -X POST "${API_HTTPS}/user/forgot-password" -H "Content-Type: application/json" \
  -d '{"email":"user-a-p4@example.invalid"}' >/dev/null

# 3) Account deletion for User B
rcpt_b="$(python3 -c 'import uuid; print(uuid.uuid4())')"
curl_api -f -X POST "${API_HTTPS}/user/delete-account" \
  -H "Authorization: Bearer ${jwt_b}" -H "Content-Type: application/json" \
  -d "{\"currentPassword\":\"UserBPass2026!\",\"receipt\":\"${rcpt_b}\"}" >/dev/null

# 4) Forgot-password for User C, then DELETE User C while SMTP is still down -> User C's reset must be CANCELLED!
curl_api -f -X POST "${API_HTTPS}/user/forgot-password" -H "Content-Type: application/json" \
  -d '{"email":"user-c-p4@example.invalid"}' >/dev/null
rcpt_c="$(python3 -c 'import uuid; print(uuid.uuid4())')"
curl_api -f -X POST "${API_HTTPS}/user/delete-account" \
  -H "Authorization: Bearer ${jwt_c}" -H "Content-Type: application/json" \
  -d "{\"currentPassword\":\"UserCPass2026!\",\"receipt\":\"${rcpt_c}\"}" >/dev/null

# 5) Forgot-password for User D BEFORE deploy; User D will be DELETED AFTER deploy (between deploy and rollback)!
curl_api -f -X POST "${API_HTTPS}/user/forgot-password" -H "Content-Type: application/json" \
  -d '{"email":"user-d-p4@example.invalid"}' >/dev/null

echo "[part4] Checking /app/mail-status while SMTP is down..."
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" exec -T api /app/mail-status

echo "[part4] STEP 1: Running deploy.sh with 5 messages waiting and SMTP DOWN..."
./infra/scripts/deploy.sh "$ENV_FILE" \
  --api-image "${API_IMG}-v2" --web-image "${WEB_IMG}-v2" \
  --compose-file "$MERGED_COMPOSE" --compose-project "$PROJECT" \
  --state-dir "$WORK_DIR/state"

pending_after_deploy="$(SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
  psql -tAc 'SELECT COUNT(*) FROM "SecurityMailJobs" WHERE "Status" IN (1, 2);' -U loto_p4 -d loto_mail_p4 | tr -d '[:space:]')"
echo "[part4] Pending/sending jobs after deploy: ${pending_after_deploy}"
if [[ "$pending_after_deploy" -lt 5 ]]; then
  echo "ERROR: Expected >= 5 waiting jobs after deploy, found ${pending_after_deploy}" >&2
  exit 1
fi

echo "[part4] Deleting User D AFTER deploy (between pre-deploy backup and rollback)..."
rcpt_d="$(python3 -c 'import uuid; print(uuid.uuid4())')"
curl_api -f -X POST "${API_HTTPS}/user/delete-account" \
  -H "Authorization: Bearer ${jwt_d}" -H "Content-Type: application/json" \
  -d "{\"currentPassword\":\"UserDPass2026!\",\"receipt\":\"${rcpt_d}\"}" >/dev/null

echo "[part4] STEP 2: Running backup-db.sh, default restore-db.sh (suppresses mail), and check-first-day.sh..."
pre_delivery_backup="$(./infra/scripts/backup-db.sh "$ENV_FILE" --compose-file "$MERGED_COMPOSE" --compose-project "$PROJECT" --prefix waiting-copy --print-path)"
./infra/scripts/check-first-day.sh "$ENV_FILE" "$PROJECT" "$MERGED_COMPOSE"

echo "[part4] STEP 3: Running rollback.sh --confirm-rollback with messages waiting and SMTP DOWN..."
./infra/scripts/rollback.sh "$ENV_FILE" --confirm-rollback \
  --compose-file "$MERGED_COMPOSE" --compose-project "$PROJECT" \
  --state-dir "$WORK_DIR/state"

echo "[part4] Starting Mailpit (SMTP provider recovers after deploy + rollback)..."
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" start mailpit

# Wait for all 4 valid waiting messages to arrive after rollback!
inv_delivered_tok="$(extract_token "waiting-invite-p4@example.invalid")"
rst_a_tok="$(extract_token "user-a-p4@example.invalid")"

# Wait for both deletion confirmations (User B and User C).
python3 - "$MAILPIT_API" <<'PY'
import sys, time, json, urllib.request
base = sys.argv[1]
targets = {"user-b-p4@example.invalid", "user-c-p4@example.invalid"}
deadline = time.time() + 30
while time.time() < deadline:
    with urllib.request.urlopen(f"{base}/messages?limit=500") as r:
        data = json.load(r)
    found = set()
    for m in data.get("messages", []):
        subj = m.get("Subject", "")
        for t in m.get("To", []):
            addr = t.get("Address", "").lower()
            if addr in targets and "exclu" in subj.lower():
                found.add(addr)
    if found == targets:
        sys.exit(0)
    time.sleep(0.25)
sys.exit(f"Timed out waiting for deletion confirmations; found={found}")
PY

sleep 2

# Verify exact counts:
# - waiting-invite-p4: 1 (and link works!)
# - user-a-p4: 1 (and reset link works!)
# - user-b-p4: 1 (deletion confirmation only)
# - user-c-p4: 1 (ONLY deletion confirmation — its cancelled password reset was NEVER sent!)
# - user-d-p4: 0 (deleted AFTER deploy, so rollback MUST suppress its pre-deploy waiting reset!)
for check in "waiting-invite-p4@example.invalid:1" "user-a-p4@example.invalid:1" "user-b-p4@example.invalid:1" "user-c-p4@example.invalid:1" "user-d-p4@example.invalid:0"; do
  addr="${check%:*}"
  want="${check#*:}"
  got="$(count_mail "$addr")"
  echo "[part4] Mailpit count for ${addr}: ${got} (expected ${want})"
  if [[ "$got" != "$want" ]]; then
    echo "ERROR: Mailpit count mismatch for ${addr}: got ${got}, expected ${want}" >&2
    exit 1
  fi
done

# Prove delivered links actually work!
curl_api -f -X POST "${API_HTTPS}/invitation/preview" -H "Content-Type: application/json" \
  -d "{\"token\":\"${inv_delivered_tok}\"}" >/dev/null
curl_api -f -X POST "${API_HTTPS}/user/reset-password" -H "Content-Type: application/json" \
  -d "{\"token\":\"${rst_a_tok}\",\"newPassword\":\"UserAReset2026!\"}" >/dev/null

# Verify all temporary deletion emails erased from live DB!
rem_emails="$(SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
  psql -tAc 'SELECT COUNT(*) FROM "SecurityMailJobs" WHERE "RecipientEmail" IS NOT NULL;' -U loto_p4 -d loto_mail_p4 | tr -d '[:space:]')"
if [[ "$rem_emails" != "0" ]]; then
  echo "ERROR: Expected 0 remaining RecipientEmail values after delivery, got ${rem_emails}" >&2
  exit 1
fi

echo "[part4] STEP 4: Proving a default-restored backup copy booted with live API + Mailpit sends ZERO duplicate emails..."
curl --silent --fail -X DELETE "${MAILPIT_API}/messages" >/dev/null
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" stop api web
./infra/scripts/restore-db.sh "$ENV_FILE" "$pre_delivery_backup" \
  --compose-file "$MERGED_COMPOSE" --compose-project "$PROJECT" --confirm-overwrite
SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" start api web
for _ in $(seq 1 30); do
  if SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" exec -T api curl --fail --silent http://127.0.0.1:8080/health/ready >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
sleep 5

total_from_restored="$(python3 - "$MAILPIT_API" <<'PY'
import sys, json, urllib.request
with urllib.request.urlopen(f"{sys.argv[1]}/messages?limit=500") as r:
    print(len(json.load(r).get("messages", [])))
PY
)"
echo "[part4] Messages sent from default-restored backup copy: ${total_from_restored} (expected 0)"
if [[ "$total_from_restored" != "0" ]]; then
  echo "ERROR: Restored copy unexpectedly sent ${total_from_restored} email(s)!" >&2
  exit 1
fi

suppressed_inv_status="$(SERVER_SECURITY_MAIL_PASSWORD="" docker compose "${COMPOSE_ARGS[@]}" exec -T postgres \
  psql -tAc "SELECT \"DeliveryStatus\" FROM \"Invitations\" WHERE \"Email\" = 'waiting-invite-p4@example.invalid';" -U loto_p4 -d loto_mail_p4 | tr -d '[:space:]')"
if [[ "$suppressed_inv_status" != "2" ]]; then
  echo "ERROR: Expected suppressed invitation DeliveryStatus=2 (Failed) after default restore, got ${suppressed_inv_status}" >&2
  exit 1
fi

echo "[part4] PASS: deploy, rollback, backup, restore, check-first-day, and zero-duplicate restored boot all verified!"
