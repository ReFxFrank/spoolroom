#!/usr/bin/env bash
# SPOOLROOM deploy tool. Runs on the dev PC (Git Bash on Windows, or any bash with OpenSSH).
#
#   ops/deploy.sh <ssh-host> [command] [args]
#
# <ssh-host> is an alias from ~/.ssh/config (e.g. my-spoolroom) that logs in as the sudo user.
#
# Commands:
#   bootstrap                   harden a fresh Ubuntu 24.04/26.04 host (production runs 26.04)
#                               and install Docker (sudo, idempotent)
#   deploy (default)            ship the committed HEAD (or $DEPLOY_REF) and make it live
#   rollback [<release-id>]     switch back to the previous good (or given) release
#   status                      current release, containers, health, latest backup
#   releases                    list releases on the server
#   logs [app|caddy] [lines]    recent container logs
#   restart                     re-create containers (after editing /srv/spoolroom/shared/.env)
#   backup                      take a SQLite backup now
#   restore <backup-file>       restore a backup from /srv/spoolroom/backups (stops the app briefly)
#   init-env [domain]           create /srv/spoolroom/shared/.env with fresh secrets (once)
#   recover-owner [--cancel]    print a one-time owner recovery link (30 min), or revoke unused ones
#
# What deploy does: git archive <ref> -> scp to the server -> extract into
# /srv/spoolroom/releases/<UTCstamp>-<sha> -> release.sh deploy (build image, pre-deploy backup,
# switch the "current" symlink, docker compose up, wait for healthy, keep the last 5 releases).
# Only committed files are shipped; .env never leaves the server.
#
# Permissions: /srv/spoolroom and releases/ are 0750 spoolroom:spoolroom, shared/ and backups/
# are 0700, so the SSH user (ubuntu) cannot look inside any of them. Every step that touches
# /srv/spoolroom runs as the app user ("sudo -n -u spoolroom"); the SSH user only handles its
# own upload in /tmp.

set -Eeuo pipefail

APP_DIR=/srv/spoolroom
REMOTE_USER=spoolroom

die()  { printf '\033[1;31m[deploy] error:\033[0m %s\n' "$*" >&2; exit 1; }
log()  { printf '\033[1;34m[deploy]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[deploy] warning:\033[0m %s\n' "$*" >&2; }
usage() { sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

HOST="${1:-}"
[[ -n "$HOST" && "$HOST" != -* ]] || usage
shift
COMMAND="${1:-deploy}"
[[ $# -gt 0 ]] && shift

command -v ssh >/dev/null || die "ssh not found"
command -v scp >/dev/null || die "scp not found"

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKDIR=""
cleanup() { if [[ -n "$WORKDIR" ]]; then rm -rf "$WORKDIR"; fi; }
trap cleanup EXIT

# Files a commit must contain to be deployable (checked with git cat-file before anything ships).
REQUIRED_FILES=(docker-compose.yml Dockerfile ops/server/release.sh ops/caddy/Caddyfile drizzle/meta/_journal.json)

# quote_args a b -> " a b", each word quoted for the remote shell.
quote_args() {
  local out="" a
  for a in "$@"; do out+=" $(printf '%q' "$a")"; done
  printf '%s' "$out"
}

# remote_server_script <script> [args...]: run ops/server/<script> from the active release as
# the app user.
remote_server_script() {
  local script="$1"
  shift
  ssh "${SSH_OPTS[@]}" "$HOST" \
    "sudo -n -u $REMOTE_USER bash $APP_DIR/current/ops/server/$script$(quote_args "$@") </dev/null"
}

# pipe_local_script <local-script> [args...]: pipe a local script to bash on the server as the
# app user (for steps that must work before anything is deployed).
pipe_local_script() {
  local script="$1"
  shift
  ssh "${SSH_OPTS[@]}" "$HOST" "sudo -n -u $REMOTE_USER bash -s --$(quote_args "$@")" <"$script"
}

cmd_deploy() {
  local repo ref sha short id tarball f missing=()
  command -v git >/dev/null || die "git not found"
  repo="$(git rev-parse --show-toplevel 2>/dev/null)" || die "not inside the git repository"
  cd "$repo"
  ref="${DEPLOY_REF:-HEAD}"
  sha="$(git rev-parse --verify --quiet "$ref^{commit}")" || die "'$ref' is not a commit (nothing committed yet?)"
  short="$(git rev-parse --short "$sha")"

  # The archive comes from the commit, not the working tree: refuse a commit that lacks the files
  # the server needs (for example ops files or migrations that were never committed).
  for f in "${REQUIRED_FILES[@]}"; do
    git cat-file -e "$sha:$f" 2>/dev/null || missing+=("$f")
  done
  ((${#missing[@]} == 0)) || die "commit $short does not contain: ${missing[*]} (commit them first)"

  # Untracked files count too: a new file that was never added is the easiest thing to forget.
  if [[ -n "$(git status --porcelain)" ]]; then
    warn "uncommitted or untracked changes are NOT deployed; shipping $short only:"
    { git status --short || true; } | head -n 20 >&2 # || true: SIGPIPE under pipefail
  fi
  id="$(date -u +%Y%m%dT%H%M%SZ)-$(git rev-parse --short=10 "$sha")"
  log "release $id ($(git log -1 --format='%s' "$sha"))"

  WORKDIR="$(mktemp -d)"
  tarball="spoolroom-$id.tar.gz"
  git archive --format=tar.gz -o "$WORKDIR/$tarball" "$sha"
  log "archive $(du -h "$WORKDIR/$tarball" | cut -f1)"

  # cd into WORKDIR so the local argument is a bare file name: a Windows path like C:/... would be
  # read by scp as host "C". The remote target is an absolute path in /tmp, owned by the SSH user.
  (cd "$WORKDIR" && scp -q "${SSH_OPTS[@]}" "$tarball" "$HOST:/tmp/$tarball")
  log "uploaded; extracting and activating on $HOST"

  # Runs as the SSH user, which may only touch its upload in /tmp. Everything under $app_dir
  # (0750/0700, owner spoolroom) runs as the app user through as_app.
  ssh "${SSH_OPTS[@]}" "$HOST" bash -s -- "$id" "$APP_DIR" "$REMOTE_USER" <<'REMOTE'
set -euo pipefail
id="$1"; app_dir="$2"; app_user="$3"
tarball="/tmp/spoolroom-$id.tar.gz"
trap 'rm -f "$tarball"' EXIT
[[ "$id" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{7,40}$ ]] || { echo "bad release id" >&2; exit 1; }
sudo -n true 2>/dev/null || { echo "passwordless sudo is required for $(whoami)" >&2; exit 1; }
# </dev/null: this script itself arrives on stdin, so nothing it runs may read stdin.
as_app() { sudo -n -u "$app_user" -- "$@" </dev/null; }
as_app test -d "$app_dir/releases" || { echo "$app_dir/releases missing; run bootstrap.sh first" >&2; exit 1; }
as_app test -f "$app_dir/shared/.env" \
  || { echo "no $app_dir/shared/.env yet; run: ops/deploy.sh <host> init-env [domain]" >&2; exit 1; }
chmod 0644 "$tarball"
# A release that fails to extract is removed again, so it can never be picked for rollback.
as_app bash -c 'set -e; cd "$1"; mkdir "releases/$2"
  tar -xzf "$3" -C "releases/$2" || { rm -rf -- "releases/$2"; exit 1; }' _ "$app_dir" "$id" "$tarball"
# release.sh removes the release dir itself if the deploy fails before "current" is switched.
as_app bash "$app_dir/releases/$id/ops/server/release.sh" deploy "$id"
REMOTE
  log "done: release $id is live"
}

case "$COMMAND" in
  deploy)   cmd_deploy ;;
  rollback) remote_server_script release.sh rollback "$@" ;;
  status)   remote_server_script release.sh status ;;
  releases) remote_server_script release.sh releases ;;
  logs)     remote_server_script release.sh logs "$@" ;;
  restart)  remote_server_script release.sh restart ;;
  backup)   remote_server_script backup.sh manual ;;
  recover-owner) remote_server_script recover-owner.sh "$@" ;;
  restore)
    [[ $# -ge 1 ]] || die "usage: ops/deploy.sh <host> restore <backup-file-name>"
    remote_server_script restore.sh "$1" ;;
  init-env)
    pipe_local_script "$SCRIPT_DIR/server/init-env.sh" "$@" ;;
  bootstrap)
    (cd "$SCRIPT_DIR/server" && scp -q "${SSH_OPTS[@]}" bootstrap.sh "$HOST:/tmp/spoolroom-bootstrap.sh")
    ssh "${SSH_OPTS[@]}" "$HOST" \
      'sudo -n bash /tmp/spoolroom-bootstrap.sh </dev/null; rc=$?; rm -f /tmp/spoolroom-bootstrap.sh; exit $rc' ;;
  -h|--help|help) usage ;;
  *) die "unknown command '$COMMAND' (try: ops/deploy.sh <host> help)" ;;
esac
