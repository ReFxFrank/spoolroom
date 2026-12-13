#!/usr/bin/env bash
# Creates /srv/spoolroom/shared/.env on the server with fresh random secrets.
# Runs ON THE SERVER as "spoolroom"; ops/deploy.sh pipes it over SSH:
#
#   ops/deploy.sh <host> init-env [domain]
#
# Never overwrites an existing .env. Secrets are generated on the server and never printed,
# so they do not pass through the terminal, chat logs or the dev PC.
# Keep the key list in sync with .env.example (release.sh warns about missing keys on deploy).

set -Eeuo pipefail

APP_DIR="${APP_DIR:-/srv/spoolroom}"
ENV_FILE="$APP_DIR/shared/.env"
DOMAIN="${1:-spoolroom.my.test}"

die() { printf '[init-env] ERROR: %s\n' "$*" >&2; exit 1; }

[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "invalid domain '$DOMAIN'"
[[ -d "$APP_DIR/shared" ]] || die "$APP_DIR/shared missing; run bootstrap.sh first"
if [[ -e "$ENV_FILE" ]]; then
  die "$ENV_FILE already exists; edit it instead (sudo -u spoolroom nano $ENV_FILE)"
fi
command -v openssl >/dev/null || die "openssl not found"

b64url() { base64 -w0 | tr "+/" "-_" | tr -d "="; }
# Web push (Phase 6): a P-256 key pair as raw base64url (public: 65-byte point, private: 32 bytes).
vapid_pem="$(openssl ecparam -name prime256v1 -genkey -noout)"
VAPID_PUBLIC="$(printf "%s\n" "$vapid_pem" | openssl ec -pubout -outform DER 2>/dev/null | tail -c 65 | b64url)"
VAPID_PRIVATE="$(printf "%s\n" "$vapid_pem" | openssl ec -outform DER 2>/dev/null | head -c 39 | tail -c 32 | b64url)"
unset vapid_pem
[[ ${#VAPID_PUBLIC} -eq 87 && ${#VAPID_PRIVATE} -eq 43 ]] || die "could not generate the VAPID keys"

umask 077
tmp="$(mktemp "$APP_DIR/shared/.env.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

cat >"$tmp" <<EOF
# SPOOLROOM production environment. Created $(date -u +%Y-%m-%dT%H:%M:%SZ) by init-env.sh.
# Owner spoolroom, mode 600. Never commit, never paste into chat.

# --- App ---
APP_URL=https://${DOMAIN}
# Fixed by docker-compose.yml to the volume path; kept here for reference.
DATABASE_PATH=/data/spoolroom.db

# --- Auth (single user, no signup) ---
# One-time token for the first-run /setup page. Blank it after setup to disable /setup.
SETUP_TOKEN=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
WEBAUTHN_RP_ID=${DOMAIN}
WEBAUTHN_RP_NAME=SPOOLROOM

# --- Caddy (Docker Compose) ---
SPOOLROOM_DOMAIN=${DOMAIN}

# --- Label photos (Phase 4): the owner pastes the Anthropic API key here themselves ---
ANTHROPIC_API_KEY=

# --- Printer sync (Phase 5) ---
# AES-256-GCM key for the Bambu Cloud token at rest (64 hex characters). Without it printer sync
# stays off with a message in Settings. Losing or changing it only means reconnecting the account.
SPOOLROOM_SECRETS_KEY=$(openssl rand -hex 32)

# --- Alerts (Phase 6): web push VAPID key pair (P-256, base64url) ---
# Without them push shows "Not configured" in Settings › Alerts; nothing crashes. Changing the pair
# means every device turns notifications on again. The Discord webhook is set in Settings, not here.
SPOOLROOM_VAPID_PUBLIC_KEY=${VAPID_PUBLIC}
SPOOLROOM_VAPID_PRIVATE_KEY=${VAPID_PRIVATE}
SPOOLROOM_VAPID_SUBJECT=https://${DOMAIN}
EOF

chmod 0600 "$tmp"
mv "$tmp" "$ENV_FILE"
trap - EXIT
printf '[init-env] wrote %s (secrets generated on the server, not shown)\n' "$ENV_FILE"
