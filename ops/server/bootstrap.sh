#!/usr/bin/env bash
# SPOOLROOM server bootstrap: hardens a fresh Ubuntu 24.04 or 26.04 host and installs Docker.
#
#   scp ops/server/bootstrap.sh my-spoolroom:/tmp/
#   ssh -t my-spoolroom 'sudo bash /tmp/bootstrap.sh'
#
# Idempotent: safe to re-run after edits; every step checks before it changes anything.
# Environment overrides (optional):
#   SSH_USER=ubuntu          login user that must keep key access (default: ubuntu)
#   APP_USER=spoolroom       system user that owns and runs the app (default: spoolroom)
#   APP_DIR=/srv/spoolroom   app root (default: /srv/spoolroom)
#   SWAP_SIZE=2G             swap file size if the host has no swap (default: 2G)
#   REBOOT_TIME=09:00        UTC time unattended-upgrades may reboot when required (default 09:00)
#   BACKUP_TIME=08:15        UTC time of the nightly SQLite backup (default 08:15)

set -Eeuo pipefail
shopt -s inherit_errexit

SSH_USER="${SSH_USER:-ubuntu}"
APP_USER="${APP_USER:-spoolroom}"
APP_DIR="${APP_DIR:-/srv/spoolroom}"
SWAP_SIZE="${SWAP_SIZE:-2G}"
REBOOT_TIME="${REBOOT_TIME:-09:00}"
BACKUP_TIME="${BACKUP_TIME:-08:15}"

export DEBIAN_FRONTEND=noninteractive
APT_OPTS=(-y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

log()  { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m[warn]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[fail]\033[0m %s\n' "$*" >&2; exit 1; }
trap 'die "line $LINENO: \"$BASH_COMMAND\" exited with $?"' ERR

# Writes stdin to $1 only when the content differs. Returns 0 if the file changed, 1 if not.
write_if_changed() {
  local dest="$1" mode="${2:-0644}" tmp
  tmp="$(mktemp)"
  cat >"$tmp"
  if [[ -f "$dest" ]] && cmp -s "$tmp" "$dest"; then
    rm -f "$tmp"
    return 1
  fi
  install -D -m "$mode" -o root -g root "$tmp" "$dest"
  rm -f "$tmp"
  info "wrote $dest"
  return 0
}

# --------------------------------------------------------------------------------------------
[[ $EUID -eq 0 ]] || die "run as root: sudo bash $0"
. /etc/os-release
[[ "${ID:-}" == "ubuntu" && ( "${VERSION_ID:-}" == "24.04" || "${VERSION_ID:-}" == "26.04" ) ]] \
  || warn "written for Ubuntu 24.04/26.04; this is ${PRETTY_NAME:-unknown}. Continuing."
id "$SSH_USER" >/dev/null 2>&1 || die "login user '$SSH_USER' does not exist"

# --------------------------------------------------------------------------------------------
log "Base system: timezone, packages, upgrades"
timedatectl set-timezone UTC
apt-get update -q
apt-get "${APT_OPTS[@]}" upgrade
apt-get "${APT_OPTS[@]}" install \
  ca-certificates curl gnupg ufw fail2ban python3-systemd unattended-upgrades \
  apt-listchanges jq sqlite3 util-linux

# --------------------------------------------------------------------------------------------
log "Unattended security upgrades (auto-reboot at ${REBOOT_TIME} UTC when required)"
write_if_changed /etc/apt/apt.conf.d/20auto-upgrades <<'EOF' || true
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Download-Upgradeable-Packages "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
write_if_changed /etc/apt/apt.conf.d/52spoolroom-unattended-upgrades <<EOF || true
// Managed by SPOOLROOM bootstrap.sh. Security pocket only (Ubuntu default origins).
Unattended-Upgrade::Allowed-Origins {
        "\${distro_id}:\${distro_codename}-security";
        "\${distro_id}ESMApps:\${distro_codename}-apps-security";
        "\${distro_id}ESM:\${distro_codename}-infra-security";
};
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
// Kernel/libc fixes need a reboot. Containers restart on their own (restart: unless-stopped).
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-WithUsers "true";
Unattended-Upgrade::Automatic-Reboot-Time "${REBOOT_TIME}";
EOF
systemctl enable --now unattended-upgrades.service >/dev/null

# --------------------------------------------------------------------------------------------
log "Journald size cap"
if write_if_changed /etc/systemd/journald.conf.d/90-spoolroom.conf <<'EOF'; then
[Journal]
SystemMaxUse=500M
SystemKeepFree=1G
MaxRetentionSec=1month
EOF
  systemctl restart systemd-journald
fi

# --------------------------------------------------------------------------------------------
log "Swap (${SWAP_SIZE}) if none"
if [[ -z "$(swapon --noheadings --show)" ]]; then
  if [[ ! -f /swapfile ]]; then
    fallocate -l "$SWAP_SIZE" /swapfile
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  swapon /swapfile
  grep -qE '^/swapfile\s' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  info "swap enabled"
else
  info "swap already present: $(swapon --noheadings --show=NAME,SIZE | tr '\n' ' ')"
fi

# --------------------------------------------------------------------------------------------
log "Kernel network hardening (sysctl)"
if write_if_changed /etc/sysctl.d/90-spoolroom.conf <<'EOF'; then
# Managed by SPOOLROOM bootstrap.sh. IP forwarding is left to Docker.
vm.swappiness = 10
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
net.ipv4.conf.all.log_martians = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
fs.protected_hardlinks = 1
fs.protected_symlinks = 1
EOF
  sysctl --quiet --system
fi

# --------------------------------------------------------------------------------------------
log "Firewall (ufw): deny incoming except SSH, HTTP, HTTPS, HTTP/3"
# Note: Docker inserts its own iptables rules for *published* container ports, which bypass
# ufw. Only the caddy service publishes ports (80, 443/tcp, 443/udp), and those are exactly
# what ufw allows anyway. The app container publishes nothing.
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow 22/tcp comment 'ssh (fail2ban guards it)' >/dev/null
ufw allow 80/tcp comment 'http (acme + redirect)' >/dev/null
ufw allow 443/tcp comment 'https' >/dev/null
ufw allow 443/udp comment 'http/3' >/dev/null
ufw --force enable >/dev/null
ufw status verbose | sed 's/^/    /'

# --------------------------------------------------------------------------------------------
log "fail2ban (sshd jail)"
if write_if_changed /etc/fail2ban/jail.d/spoolroom-sshd.local <<'EOF'; then
[DEFAULT]
backend = systemd
banaction = ufw
bantime = 1h
bantime.increment = true
bantime.maxtime = 1w
findtime = 10m
maxretry = 5

[sshd]
enabled = true
mode = aggressive
EOF
  systemctl restart fail2ban
fi
systemctl enable --now fail2ban >/dev/null

# --------------------------------------------------------------------------------------------
log "SSH hardening"
SSH_HOME="$(getent passwd "$SSH_USER" | cut -d: -f6)"
AUTH_KEYS="$SSH_HOME/.ssh/authorized_keys"
if [[ -s "$AUTH_KEYS" ]] \
  && grep -qE '(^|[[:space:]])(ssh-(ed25519|rsa)|ecdsa-sha2-[a-z0-9]+|sk-[a-z0-9@.-]+) AAAA' "$AUTH_KEYS"; then
  # 00- so it sorts before 50-cloud-init.conf: sshd keeps the first value it reads.
  SSHD_DROPIN=/etc/ssh/sshd_config.d/00-spoolroom-hardening.conf
  backup=""
  [[ -f "$SSHD_DROPIN" ]] && backup="$(mktemp)" && cp -p "$SSHD_DROPIN" "$backup"
  if write_if_changed "$SSHD_DROPIN" <<EOF; then
# Managed by SPOOLROOM bootstrap.sh
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AuthenticationMethods publickey
AllowUsers ${SSH_USER}
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
AllowAgentForwarding no
ClientAliveInterval 300
ClientAliveCountMax 2
EOF
    install -d -m 0755 /run/sshd  # sshd -t needs it when ssh is socket-activated
    if sshd -t; then
      systemctl reload-or-restart ssh.service
      info "sshd reloaded (existing sessions stay open)"
    else
      warn "sshd -t rejected the new config; restoring the previous one"
      if [[ -n "$backup" ]]; then cp -p "$backup" "$SSHD_DROPIN"; else rm -f "$SSHD_DROPIN"; fi
      sshd -t && systemctl reload-or-restart ssh.service
      die "SSH hardening failed validation; nothing was applied"
    fi
  fi
  [[ -n "$backup" ]] && rm -f "$backup"
  effective="$(sshd -T 2>/dev/null | grep -E '^(passwordauthentication|permitrootlogin|kbdinteractiveauthentication) ' | tr '\n' ' ' || true)"
  info "effective: $effective"
else
  warn "$AUTH_KEYS is empty or has no public key: NOT disabling password login."
  warn "Install your key first (see docs/self-hosting.md), then re-run this script."
fi

# --------------------------------------------------------------------------------------------
log "Docker Engine + Compose plugin (Docker's official apt repo)"
for pkg in docker.io docker-doc docker-compose docker-compose-v2 podman-docker containerd runc; do
  if dpkg -s "$pkg" >/dev/null 2>&1; then apt-get "${APT_OPTS[@]}" remove "$pkg"; fi
done
install -m 0755 -d /etc/apt/keyrings
if [[ ! -s /etc/apt/keyrings/docker.asc ]]; then
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
fi
if write_if_changed /etc/apt/sources.list.d/docker.sources <<EOF; then
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  apt-get update -q
fi
apt-get "${APT_OPTS[@]}" install \
  docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

docker_changed=0
if write_if_changed /etc/docker/daemon.json <<'EOF'; then
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "5" },
  "live-restore": true,
  "no-new-privileges": true
}
EOF
  docker_changed=1
fi
systemctl enable --now docker.service containerd.service >/dev/null
if [[ $docker_changed -eq 1 ]]; then systemctl restart docker; fi
info "$(docker --version); $(docker compose version)"

# --------------------------------------------------------------------------------------------
log "App user '$APP_USER' and $APP_DIR"
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$APP_DIR" --create-home \
    --shell /usr/sbin/nologin --comment "SPOOLROOM app" "$APP_USER"
fi
passwd --lock "$APP_USER" >/dev/null 2>&1 || true
# docker group = root-equivalent on this host. Accepted: the server runs only SPOOLROOM and
# the user has no password, no SSH access and no sudo. See docs/self-hosting.md.
usermod -aG docker "$APP_USER"
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$APP_DIR"
install -d -m 0750 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/releases"
install -d -m 0700 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/shared"
install -d -m 0700 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/backups"
if [[ -f "$APP_DIR/shared/.env" ]]; then
  chown "$APP_USER:$APP_USER" "$APP_DIR/shared/.env"
  chmod 0600 "$APP_DIR/shared/.env"
fi

# --------------------------------------------------------------------------------------------
log "Nightly SQLite backup (systemd timer, ${BACKUP_TIME} UTC, 14-day retention)"
units_changed=0
write_if_changed /etc/systemd/system/spoolroom-backup.service <<EOF && units_changed=1
[Unit]
Description=SPOOLROOM nightly SQLite backup
Wants=docker.service
After=docker.service
# Skips cleanly until the first deploy has created /srv/spoolroom/current.
ConditionPathExists=${APP_DIR}/current/ops/server/backup.sh

[Service]
Type=oneshot
User=${APP_USER}
Group=${APP_USER}
Environment=APP_DIR=${APP_DIR}
ExecStart=/bin/bash ${APP_DIR}/current/ops/server/backup.sh nightly
Nice=10
IOSchedulingClass=idle
EOF
write_if_changed /etc/systemd/system/spoolroom-backup.timer <<EOF && units_changed=1
[Unit]
Description=Run SPOOLROOM SQLite backup nightly

[Timer]
OnCalendar=*-*-* ${BACKUP_TIME}:00 UTC
RandomizedDelaySec=5m
Persistent=true

[Install]
WantedBy=timers.target
EOF
if [[ $units_changed -eq 1 ]]; then systemctl daemon-reload; fi
systemctl enable --now spoolroom-backup.timer >/dev/null

# --------------------------------------------------------------------------------------------
log "Done"
info "ufw:        $(ufw status | head -1)"
info "fail2ban:   $(systemctl is-active fail2ban)"
info "docker:     $(systemctl is-active docker)"
info "backup:     $(systemctl list-timers spoolroom-backup.timer --no-legend | awk '{print $1, $2, $3}')"
if [[ -f /var/run/reboot-required ]]; then
  warn "A reboot is required to finish upgrades: sudo reboot"
fi
info "Next: ops/deploy.sh <ssh-alias> init-env [domain]   (see docs/self-hosting.md)"
