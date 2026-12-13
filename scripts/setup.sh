#!/usr/bin/env bash
# SPOOLROOM first-time setup for Docker Compose: writes ./.env with fresh random secrets.
#
#   scripts/setup.sh spoolroom.example.com    a server with a domain (HTTPS through Caddy)
#   scripts/setup.sh --local                  try it on this computer at http://localhost:3000
#   add --from-source to build the image yourself instead of using the prebuilt one
#
# Never overwrites an existing .env. Secrets are generated here with openssl and written only to
# .env (mode 600); nothing secret is printed. Needs bash and openssl (Linux, macOS, WSL, Git Bash).
# For a dedicated server managed from your PC, see docs/self-hosting.md ("Dedicated server").

set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env"

die() { printf 'setup: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 1; }

MODE=""; DOMAIN=""; FROM_SOURCE=0
for arg in "$@"; do
  case "$arg" in
    -h | --help) usage ;;
    --from-source) FROM_SOURCE=1 ;;
    --local) [[ -z $MODE ]] || usage; MODE=local; DOMAIN=localhost ;;
    -*) usage ;;
    *) [[ -z $MODE ]] || usage; MODE=server; DOMAIN="$(printf '%s' "$arg" | tr '[:upper:]' '[:lower:]')" ;;
  esac
done
[[ -n $MODE ]] || usage

if [[ $MODE == server ]]; then
  [[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
    die "'$DOMAIN' is not a domain name (example: spoolroom.example.com, no https://)"
fi
[[ -e "$ENV_FILE" ]] && die ".env already exists; edit it instead, or move it away to start over"
command -v openssl >/dev/null || die "openssl is not installed"

# Time zone for dates such as "received on" and "this month": SPOOLROOM_TZ, else this machine's.
tz="${SPOOLROOM_TZ:-}"
if [[ -z $tz ]] && command -v timedatectl >/dev/null; then tz="$(timedatectl show -p Timezone --value 2>/dev/null || true)"; fi
if [[ -z $tz && -f /etc/timezone ]]; then tz="$(head -n1 /etc/timezone)"; fi
if [[ -z $tz && -L /etc/localtime ]]; then tz="$(readlink /etc/localtime | sed -n 's|.*/zoneinfo/||p')"; fi
[[ $tz =~ ^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$ ]] || tz=UTC

# Prebuilt image: ghcr.io/<owner>/spoolroom, where <owner> is the GitHub account this checkout was
# cloned from. Left commented out (build from source) when it can't be worked out or with --from-source.
IMAGE=""
if [[ $FROM_SOURCE -eq 0 ]] && command -v git >/dev/null; then
  remote="$(git -C "$ROOT" remote get-url origin 2>/dev/null || true)"
  owner="$(printf '%s' "$remote" | sed -nE 's#^(https?://([^/@]+@)?|ssh://git@|git@)github\.com[:/]+([A-Za-z0-9][A-Za-z0-9-]*)/[^/]+$#\3#p' | tr '[:upper:]' '[:lower:]')"
  if [[ -n $owner ]]; then IMAGE="ghcr.io/$owner/spoolroom:latest"; fi
fi
if [[ -n $IMAGE ]]; then IMAGE_LINE="SPOOLROOM_IMAGE=$IMAGE"; else IMAGE_LINE="# SPOOLROOM_IMAGE=ghcr.io/<owner>/spoolroom:latest"; fi

rand() { openssl rand -hex 32; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
# Web push: a P-256 key pair as raw base64url (public: the 65-byte point, private: 32 bytes).
vapid_pem="$(openssl ecparam -name prime256v1 -genkey -noout)"
VAPID_PUBLIC="$(printf '%s\n' "$vapid_pem" | openssl ec -pubout -outform DER 2>/dev/null | tail -c 65 | b64url)"
VAPID_PRIVATE="$(printf '%s\n' "$vapid_pem" | openssl ec -outform DER 2>/dev/null | head -c 39 | tail -c 32 | b64url)"
unset vapid_pem
[[ ${#VAPID_PUBLIC} -eq 87 && ${#VAPID_PRIVATE} -eq 43 ]] || die "could not generate the web push keys"

if [[ $MODE == local ]]; then APP_URL="http://localhost:3000"; else APP_URL="https://$DOMAIN"; fi

umask 077
tmp="$(mktemp "$ROOT/.env.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
cat >"$tmp" <<EOF
# SPOOLROOM environment, written $(date -u +%Y-%m-%dT%H:%M:%SZ) by scripts/setup.sh.
# Keep it private: never commit it or paste it anywhere. All keys: docs/configuration.md.

# --- App ---
APP_URL=${APP_URL}
DATABASE_PATH=/data/spoolroom.db
SPOOLROOM_TZ=${tz}

# --- Docker image ---
# Set: use this prebuilt image (docker compose pull && docker compose up -d).
# Commented out: build it from this folder (docker compose up -d --build). Pin a version with :0.1.0.
${IMAGE_LINE}

# --- Sign-in ---
# One-time token for the first-run /setup page. Blank it after setup (then restart).
SETUP_TOKEN=$(rand)
WEBAUTHN_RP_ID=${DOMAIN}
WEBAUTHN_RP_NAME=SPOOLROOM

# --- Caddy (HTTPS) ---
SPOOLROOM_DOMAIN=${DOMAIN}
SPOOLROOM_CADDYFILE=./ops/caddy/Caddyfile

# --- Optional: label photos, order import and name translation (Claude) ---
# Paste an Anthropic API key here to turn them on. Spend is capped in Settings › Label photos.
ANTHROPIC_API_KEY=

# --- Bambu printer sync (read-only): key that encrypts the Bambu sign-in at rest ---
SPOOLROOM_SECRETS_KEY=$(rand)

# --- Phone notifications (web push) ---
SPOOLROOM_VAPID_PUBLIC_KEY=${VAPID_PUBLIC}
SPOOLROOM_VAPID_PRIVATE_KEY=${VAPID_PRIVATE}
SPOOLROOM_VAPID_SUBJECT=${APP_URL}
EOF
chmod 600 "$tmp"
mv "$tmp" "$ENV_FILE"
trap - EXIT

printf '\nWrote .env (time zone %s; secrets generated, not shown).\n\nNext:\n' "$tz"
if [[ -n $IMAGE ]]; then
  printf '  (prebuilt image %s; to build from source, comment out SPOOLROOM_IMAGE in .env)\n' "$IMAGE"
fi
if [[ $MODE == local ]]; then
  if [[ -n $IMAGE ]]; then
    printf '  docker compose -f docker-compose.yml -f docker-compose.local.yml pull app\n'
    printf '  docker compose -f docker-compose.yml -f docker-compose.local.yml up -d app\n'
  else
    printf '  docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build app\n'
  fi
else
  printf '  1. Point the DNS A/AAAA records for %s at this server (ports 80 and 443 open).\n' "$DOMAIN"
  if [[ -n $IMAGE ]]; then printf '  2. docker compose pull && docker compose up -d\n'; else printf '  2. docker compose up -d --build\n'; fi
fi
printf '  Then open %s/setup and enter the setup token. Show it with:\n' "$APP_URL"
printf '    grep ^SETUP_TOKEN= .env\n\n'
