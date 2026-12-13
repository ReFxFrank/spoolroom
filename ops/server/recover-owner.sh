#!/usr/bin/env bash
# SPOOLROOM owner account recovery, run ON THE SERVER as the "spoolroom" user (docker group):
#
#   bash /srv/spoolroom/current/ops/server/recover-owner.sh            # print a one-time link
#   bash /srv/spoolroom/current/ops/server/recover-owner.sh --cancel   # revoke unused links
#
# From the dev PC: ops/deploy.sh <ssh-host> recover-owner [--cancel]
#
# Runs /app/ops/recover-owner.mjs inside the running app container (docker exec: its output goes
# to this terminal only, never to the container log). The link works once, for 30 minutes, and
# lets whoever opens it set a new owner password. See docs/self-hosting.md, Troubleshooting, "Locked out".

set -Eeuo pipefail

PROJECT=spoolroom

die() { printf '[recover-owner] ERROR: %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || die "docker not found"
for arg in "$@"; do
  [[ "$arg" == "--cancel" || "$arg" == "--help" ]] || die "unknown option '$arg' (only --cancel)"
done

# The app container of the running compose project (whichever release is active).
cid="$(docker ps --quiet \
  --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=app" \
  --filter "status=running" | head -n1)"
[[ -n "$cid" ]] || die "the app container is not running; start SPOOLROOM first (ops/deploy.sh <host> restart)"

docker exec "$cid" node /app/ops/recover-owner.mjs "$@"
