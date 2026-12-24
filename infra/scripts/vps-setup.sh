#!/usr/bin/env bash
set -euo pipefail

# Fresh Ubuntu 24.04 LTS VPS bootstrap script (Hostinger KVM 2).
# DO NOT run on a developer laptop. Run once as root on a brand-new Ubuntu VPS:
#   sudo bash infra/scripts/vps-setup.sh [deploy-username]
#
# Configures:
# - Non-root deploy user with SSH key copied from /root/.ssh/authorized_keys
# - Passwordless sudo for deploy (validated before disabling root SSH)
# - Key-only SSH hardening (00-loto-hardening.conf, verified via sshd -T)
# - UFW firewall (22/tcp, 80/tcp, 443/tcp, 443/udp)
# - Automatic security updates (unattended-upgrades)
# - Official Docker Engine + Docker Compose plugin + AWS CLI v2 (for Cloudflare R2 backups)
# - Application/backup directories and systemd nightly backup timer (enabled after repo + .env setup)

DEPLOY_USER="${1:-deploy}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "This script must be run as root on the target Ubuntu VPS." >&2
  exit 1
fi

if [[ ! -f /etc/os-release ]] || ! grep -qi "ubuntu" /etc/os-release; then
  echo "Expected an Ubuntu host (/etc/os-release)." >&2
  exit 1
fi

if ! [[ "$DEPLOY_USER" =~ ^[a-z_][a-z0-9_-]*$ ]]; then
  echo "Invalid deploy username: $DEPLOY_USER" >&2
  exit 1
fi

if [[ ! -s /root/.ssh/authorized_keys ]]; then
  echo "Refusing to harden SSH: /root/.ssh/authorized_keys is missing or empty." >&2
  echo "Add your SSH public key to /root/.ssh/authorized_keys first to avoid lockout." >&2
  exit 1
fi

echo "[1/7] Updating base packages and installing prerequisites..."
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  git \
  gnupg \
  lsb-release \
  ufw \
  unattended-upgrades \
  apt-listchanges \
  openssl \
  openssh-server \
  postgresql-client \
  sudo \
  unzip

echo "[2/7] Creating non-root user '${DEPLOY_USER}', sudoers rule, and SSH keys..."
if ! id -u "$DEPLOY_USER" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "Lotero Deploy" "$DEPLOY_USER"
fi
usermod -aG sudo "$DEPLOY_USER"

# deploy has no password; grant validated passwordless sudo before disabling root SSH.
sudoers_file="/etc/sudoers.d/90-loto-${DEPLOY_USER}"
cat > "$sudoers_file" <<EOF
${DEPLOY_USER} ALL=(ALL) NOPASSWD:ALL
EOF
chmod 0440 "$sudoers_file"
visudo -cf "$sudoers_file"
sudo -u "$DEPLOY_USER" sudo -n true

deploy_home="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "${deploy_home}/.ssh"
install -m 600 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /root/.ssh/authorized_keys "${deploy_home}/.ssh/authorized_keys"

echo "[3/7] Hardening SSH (00-loto-hardening.conf, key-only, no root login)..."
# Prefix 00- ensures these directives are evaluated BEFORE cloud-init's 50-cloud-init.conf
# because OpenSSH applies first-match-wins semantics.
cat > /etc/ssh/sshd_config.d/00-loto-hardening.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
ChallengeResponseAuthentication no
PubkeyAuthentication yes
PermitEmptyPasswords no
X11Forwarding no
MaxAuthTries 3
ClientAliveInterval 300
ClientAliveCountMax 2
EOF

install -d -m 0755 /run/sshd
sshd -t
effective_sshd="$(sshd -T)"
for required_rule in \
  "passwordauthentication no" \
  "permitrootlogin no" \
  "pubkeyauthentication yes"; do
  if ! printf '%s\n' "$effective_sshd" | grep -qx "$required_rule"; then
    echo "SSH hardening verification failed: expected '${required_rule}' in sshd -T output." >&2
    exit 1
  fi
done
systemctl reload ssh || systemctl reload sshd

echo "[4/7] Configuring UFW firewall (22/tcp, 80/tcp, 443/tcp, 443/udp)..."
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable
ufw status verbose

echo "[5/7] Enabling automatic security updates (unattended-upgrades)..."
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
systemctl enable --now apt-daily.timer apt-daily-upgrade.timer

echo "[6/7] Installing Docker Engine, Docker Compose plugin, and AWS CLI v2..."
install -m 0755 -d /etc/apt/keyrings
if [[ ! -f /etc/apt/keyrings/docker.asc ]]; then
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
fi

# shellcheck disable=SC1091
source /etc/os-release
arch="$(dpkg --print-architecture)"
cat > /etc/apt/sources.list.d/docker.list <<EOF
deb [arch=${arch} signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable
EOF

apt-get update
apt-get install -y --no-install-recommends \
  docker-ce \
  docker-ce-cli \
  containerd.io \
  docker-buildx-plugin \
  docker-compose-plugin

systemctl enable --now docker
usermod -aG docker "$DEPLOY_USER"

if ! command -v aws >/dev/null 2>&1; then
  aws_arch="x86_64"
  if [[ "$arch" == "arm64" ]]; then
    aws_arch="aarch64"
  fi
  aws_tmp="$(mktemp -d)"
  curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-${aws_arch}.zip" -o "${aws_tmp}/awscliv2.zip"
  unzip -q "${aws_tmp}/awscliv2.zip" -d "$aws_tmp"
  "${aws_tmp}/aws/install"
  rm -rf "$aws_tmp"
fi

echo "[7/7] Creating application directories and systemd nightly backup units..."
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" \
  /opt/loto \
  /opt/loto/staging \
  /opt/loto/prod \
  /var/backups/loto \
  /var/backups/loto/staging \
  /var/backups/loto/prod

cat > /etc/systemd/system/loto-backup.service <<EOF
[Unit]
Description=Lotero nightly encrypted PostgreSQL backup
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
User=${DEPLOY_USER}
Group=${DEPLOY_USER}
WorkingDirectory=/opt/loto/repo
ExecStart=/opt/loto/repo/infra/scripts/backup-db.sh /opt/loto/prod/.env --compose-file /opt/loto/repo/infra/docker-compose.prod.yml --compose-project loto-prod
EOF

cat > /etc/systemd/system/loto-backup.timer <<'EOF'
[Unit]
Description=Run Lotero encrypted PostgreSQL backup nightly at 03:00 UTC

[Timer]
OnCalendar=*-*-* 03:00:00 UTC
Persistent=true
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload

echo "VPS bootstrap complete."
echo "Next:"
echo "  1. Test SSH and sudo in a NEW terminal: ssh ${DEPLOY_USER}@<vps-ip> 'sudo -v'"
echo "  2. Clone the repository into /opt/loto/repo and create /opt/loto/prod/.env (mode 0600)."
echo "  3. Enable nightly backups: sudo systemctl enable --now loto-backup.timer"
