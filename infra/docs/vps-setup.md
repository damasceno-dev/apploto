# Fresh Ubuntu VPS Setup Guide (Hostinger KVM 2)

Target host: one Hostinger KVM 2 VPS running Ubuntu 24.04 LTS, hosting the API, Web app, PostgreSQL (until the managed DB transition), and Caddy in Docker Compose.

## Prerequisites (owner actions)

1. Provision an Ubuntu 24.04 LTS VPS with your SSH public key installed for `root`.
2. Register the domain at Registro.br and delegate DNS to Cloudflare.
3. Point `app.<domain>` (web app + `/health/*`) and `api.<domain>` (mobile API) — and `staging.<domain>` / `api-staging.<domain>` if sharing the host — to the VPS public IPv4 address (DNS-only / gray cloud while Caddy issues Let's Encrypt certificates, or Cloudflare Full Strict once certificates are active).

## Bootstrap steps

1. Connect via SSH as `root` and copy `infra/scripts/vps-setup.sh` to the server.
2. Run the bootstrap script once:

```bash
sudo bash vps-setup.sh deploy
```

The script:
- Creates the non-root `deploy` user, installs `/etc/sudoers.d/90-loto-deploy` (`NOPASSWD:ALL`, validated via `visudo -cf` and `sudo -u deploy sudo -n true`), and copies `/root/.ssh/authorized_keys`.
- Hardens SSH via `/etc/ssh/sshd_config.d/00-loto-hardening.conf` (evaluated before `50-cloud-init.conf` under OpenSSH first-match-wins semantics) and asserts `passwordauthentication no`, `permitrootlogin no`, and `pubkeyauthentication yes` in `sshd -T` before reloading.
- Enables UFW allowing only `22/tcp`, `80/tcp`, `443/tcp`, and `443/udp`.
- Enables `unattended-upgrades` for daily security patches.
- Installs Docker Engine, Docker Compose plugin, and AWS CLI v2 (for Cloudflare R2 encrypted backup uploads), and adds `deploy` to the `docker` group.
- Creates `/opt/loto/{staging,prod}`, `/var/backups/loto/{staging,prod}`, and systemd units `loto-backup.service` + `loto-backup.timer`.

3. **Verify SSH and sudo in a new terminal** before closing the initial session:

```bash
ssh deploy@<vps-ip> 'sudo -v && sshd -T 2>/dev/null | grep -E "^(passwordauthentication|permitrootlogin|pubkeyauthentication) "'
```

## First deploy

1. Clone the repository into `/opt/loto/repo` as user `deploy`:

```bash
git clone <repository-url> /opt/loto/repo
cd /opt/loto/repo
```

2. Copy [`infra/.env.production.example`](../.env.production.example) to `/opt/loto/prod/.env` (`chmod 600`) and populate the required values (see [`infra/docs/secrets.md`](secrets.md)).
3. Build (or pull) the release images and deploy:

```bash
docker build -f infra/Dockerfile.api -t loto-api:prod .
docker build -f infra/Dockerfile.web -t loto-web:prod .
docker build -f infra/Dockerfile.caddy -t loto-caddy:prod infra
./infra/scripts/deploy.sh /opt/loto/prod/.env --compose-project loto-prod
```

4. Enable nightly encrypted backups and configure failure alerting:
   - Set `BACKUP_HEALTHCHECK_URL` in `/opt/loto/prod/.env` to an UptimeRobot / Healthchecks heartbeat URL so any failed or missed nightly backup triggers an alert.
   - Enable the systemd timer:

```bash
sudo systemctl enable --now loto-backup.timer
sudo systemctl status loto-backup.timer
```

5. Configure UptimeRobot to monitor `https://app.<domain>/health/ready`.
