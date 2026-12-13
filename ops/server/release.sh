#!/usr/bin/env bash
# SPOOLROOM release manager. Runs ON THE SERVER as the "spoolroom" user; ops/deploy.sh calls it
# over SSH. Layout:
#
#   /srv/spoolroom/releases/<id>/   one extracted git archive per deploy (id = UTCstamp-sha)
#   /srv/spoolroom/releases/<id>/.deployed   marker: this release once started healthy
#   /srv/spoolroom/current          -> releases/<id> (symlink, switched atomically)
#   /srv/spoolroom/shared/.env      secrets, never in a release; each release links .env to it
#   /srv/spoolroom/shared/Caddyfile copy of the active release's ops/caddy/Caddyfile (caddy mounts it)
#   /srv/spoolroom/backups/         SQLite backups (backup.sh)
#
# Commands:
#   release.sh deploy <id>        build image spoolroom/app:<id>, back up, switch, start, wait healthy
#   release.sh rollback [<id>]    switch to <id> (default: the newest release older than current
#                                 that went live) and start it
#   release.sh status             current release, containers, health
#   release.sh releases           list releases (marks current) and whether their image exists
#   release.sh logs [svc] [n]     last n log lines (default: app, 200)
#   release.sh restart            re-create containers of the current release (picks up .env edits)
#   release.sh prune              keep the newest $KEEP_RELEASES live releases and their images

set -Eeuo pipefail

APP_DIR="${APP_DIR:-/srv/spoolroom}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
WAIT_TIMEOUT="${WAIT_TIMEOUT:-180}"
PROJECT=spoolroom
RELEASES="$APP_DIR/releases"
CADDYFILE="$APP_DIR/shared/Caddyfile"
ID_RE='^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{7,40}$'
MARKER=.deployed

log()  { printf '\033[1;34m[release]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[release] warning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[release] error:\033[0m %s\n' "$*" >&2; exit 1; }

cd "$APP_DIR" || die "$APP_DIR does not exist (run bootstrap.sh first)"

# Release id of a deploy that has not switched "current" yet; on a failed exit it is removed.
UNSWITCHED_RELEASE=""
on_exit() {
  local rc=$?
  if [[ $rc -ne 0 && -n "$UNSWITCHED_RELEASE" ]]; then
    warn "deploy failed before going live; removing release $UNSWITCHED_RELEASE"
    rm -rf -- "${RELEASES:?}/$UNSWITCHED_RELEASE"
    docker image rm "spoolroom/app:$UNSWITCHED_RELEASE" >/dev/null 2>&1 || true
  fi
}
trap on_exit EXIT

caddyfile_sha() {
  if [[ -f "$CADDYFILE" ]]; then sha256sum "$CADDYFILE" | cut -d' ' -f1; else echo missing; fi
}

# SPOOLROOM_CADDYFILE_SHA becomes a label on the caddy service: compose re-creates caddy only
# when the Caddyfile content changed (Caddy's admin API is off, so it cannot reload in place).
compose() {
  local dir="$1"; shift
  SPOOLROOM_RELEASE="$(basename "$dir")" \
  SPOOLROOM_CADDYFILE="$CADDYFILE" \
  SPOOLROOM_CADDYFILE_SHA="$(caddyfile_sha)" \
    docker compose --project-name "$PROJECT" --project-directory "$dir" --file "$dir/docker-compose.yml" "$@"
}

current_id() {
  if [[ -L "$APP_DIR/current" ]]; then basename "$(readlink -f "$APP_DIR/current")"; fi
}

valid_id() { [[ "$1" =~ $ID_RE ]]; }

# Release ids, oldest first (ids start with a UTC timestamp, so lexical order is time order).
list_releases() {
  find "$RELEASES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | { grep -E "$ID_RE" || true; } | sort
}

is_deployed() { [[ -f "$RELEASES/$1/$MARKER" ]]; }

# Releases that once started healthy, oldest first.
list_deployed() {
  local id
  while IFS= read -r id; do
    if is_deployed "$id"; then printf '%s\n' "$id"; fi
  done < <(list_releases)
}

mark_deployed() {
  date -u +%Y-%m-%dT%H:%M:%SZ >"$RELEASES/$1/$MARKER"
}

image_exists() { docker image inspect "spoolroom/app:$1" >/dev/null 2>&1; }

lock() {
  exec 9>"$APP_DIR/.release.lock"
  flock -n 9 || die "another deploy/rollback/restart/restore is running"
}

switch_current() {
  local id="$1"
  ln -sfn "releases/$id" "$APP_DIR/.current.tmp"
  mv -T "$APP_DIR/.current.tmp" "$APP_DIR/current"
  log "current -> releases/$id"
}

# Copies the release's Caddyfile to the fixed path caddy mounts. Untouched when the content is the
# same, so the checksum label (and therefore the caddy container) stays the same too. Written via
# rename so caddy never reads a half-written file; a changed checksum re-creates caddy, which then
# mounts the new file. Mode 0644: caddy runs as root with all capabilities dropped, so it reads the
# file as "other". (shared/ itself is 0700; a file bind mount does not traverse it in the container.)
sync_caddyfile() {
  local src="$1/ops/caddy/Caddyfile" tmp
  [[ -f "$src" ]] || die "$src missing"
  if [[ -f "$CADDYFILE" ]] && cmp -s "$src" "$CADDYFILE"; then
    return 0
  fi
  tmp="$(mktemp "$APP_DIR/shared/.Caddyfile.XXXXXX")"
  cp "$src" "$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$CADDYFILE"
  log "Caddyfile changed; caddy will be re-created"
}

app_running() {
  [[ -n "$(docker ps --quiet --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=app" --filter status=running)" ]]
}

start_and_wait() {
  local dir="$1"
  shift
  log "starting containers (waiting up to ${WAIT_TIMEOUT}s for health)"
  if ! compose "$dir" up --detach --no-build --remove-orphans --wait --wait-timeout "$WAIT_TIMEOUT" "$@"; then
    warn "containers did not become healthy"
    compose "$dir" ps || true
    compose "$dir" logs --no-color --tail 100 app || true
    return 1
  fi
  compose "$dir" ps
  mark_deployed "$(basename "$dir")"
}

check_env_keys() {
  local dir="$1" missing=()
  [[ -f "$dir/.env.example" ]] || return 0
  while IFS= read -r key; do
    grep -qE "^${key}=" "$APP_DIR/shared/.env" || missing+=("$key")
  done < <(sed -nE 's/^([A-Z][A-Z0-9_]*)=.*/\1/p' "$dir/.env.example")
  if ((${#missing[@]})); then
    warn "shared/.env is missing keys present in .env.example: ${missing[*]}"
  fi
}

cmd_deploy() {
  local id="${1:-}" dir prev good
  valid_id "$id" || die "invalid release id '$id'"
  dir="$RELEASES/$id"
  [[ -f "$dir/docker-compose.yml" ]] || die "$dir is not an extracted release"
  prev="$(current_id)"
  # A fresh, never-live release is ours to remove if anything below fails before the switch.
  if [[ "$id" != "$prev" ]] && ! is_deployed "$id"; then UNSWITCHED_RELEASE="$id"; fi
  [[ -f "$APP_DIR/shared/.env" ]] || die "no $APP_DIR/shared/.env yet. Create it first: ops/deploy.sh <host> init-env [domain]"
  lock

  ln -sfn ../../shared/.env "$dir/.env"
  printf '%s\n' "$id" >"$dir/REVISION"
  check_env_keys "$dir"

  log "building spoolroom/app:$id"
  compose "$dir" build --pull app
  compose "$dir" pull --quiet caddy

  if app_running; then
    log "pre-deploy backup"
    bash "$dir/ops/server/backup.sh" pre-deploy || die "pre-deploy backup failed; deploy aborted (nothing switched)"
  else
    log "app not running; skipping pre-deploy backup (first deploy?)"
  fi

  switch_current "$id"
  UNSWITCHED_RELEASE=""
  sync_caddyfile "$dir"
  if ! start_and_wait "$dir"; then
    printf '\n'
    warn "release $id is active but unhealthy. Migrations may already have run."
    good="$(list_deployed | awk -v cur="$id" '$0 < cur' | tail -n1)"
    if [[ -n "$good" ]]; then
      warn "roll back with:  ops/deploy.sh <host> rollback $good"
      warn "(if the new release changed the schema, restore the pre-deploy backup too; see docs/self-hosting.md)"
    fi
    exit 1
  fi
  log "release $id is live and healthy"
  cmd_prune
}

cmd_rollback() {
  local target="${1:-}" cur dir
  cur="$(current_id)"
  if [[ -z "$target" ]]; then
    # Newest release older than the current one that ever started healthy.
    target="$(list_deployed | awk -v cur="$cur" '$0 < cur' | tail -n1)"
    [[ -n "$target" ]] || die "no older release that went live to roll back to"
  fi
  valid_id "$target" || die "invalid release id '$target'"
  dir="$RELEASES/$target"
  [[ -f "$dir/docker-compose.yml" ]] || die "release $target not found"
  [[ "$target" != "$cur" ]] || die "$target is already current"
  is_deployed "$target" || warn "release $target never started healthy before"
  lock

  ln -sfn ../../shared/.env "$dir/.env"
  if ! image_exists "$target"; then
    log "image spoolroom/app:$target was pruned; rebuilding"
    compose "$dir" build app
  fi
  log "rolling back $cur -> $target"
  warn "database migrations are not reverted. If $cur changed the schema, restore a backup taken before it."
  switch_current "$target"
  sync_caddyfile "$dir"
  start_and_wait "$dir" || die "rollback target is unhealthy too; see logs above"
  log "rolled back to $target"
}

cmd_status() {
  local cur
  cur="$(current_id)"
  [[ -n "$cur" ]] || die "nothing deployed yet"
  log "current release: $cur$(is_deployed "$cur" || echo ' (never started healthy)')"
  compose "$RELEASES/$cur" ps
  local health
  health="$(docker ps --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=app" --format '{{.Status}}')"
  log "app: ${health:-not running}"
  log "disk: $(df -h "$APP_DIR" | awk 'NR==2 {print $4 " free of " $2}')"
  log "latest backup: $(find "$APP_DIR/backups" -maxdepth 1 -name 'spoolroom-*.db.gz' -printf '%f\n' 2>/dev/null | sort | tail -n1)"
}

cmd_releases() {
  local cur id
  cur="$(current_id)"
  while IFS= read -r id; do
    printf '%s %s %s %s\n' "$([[ "$id" == "$cur" ]] && echo '*' || echo ' ')" "$id" \
      "$(is_deployed "$id" && echo '[went live]' || echo '[never live]')" \
      "$(image_exists "$id" && echo '[image]' || echo '[no image: rollback rebuilds]')"
  done < <(list_releases)
}

cmd_logs() {
  local svc="${1:-app}" lines="${2:-200}" cur
  [[ "$svc" =~ ^(app|caddy)$ ]] || die "service must be app or caddy"
  [[ "$lines" =~ ^[0-9]+$ ]] || die "lines must be a number"
  cur="$(current_id)"
  [[ -n "$cur" ]] || die "nothing deployed yet"
  compose "$RELEASES/$cur" logs --no-color --timestamps --tail "$lines" "$svc"
}

cmd_restart() {
  local cur
  cur="$(current_id)"
  [[ -n "$cur" ]] || die "nothing deployed yet"
  lock
  sync_caddyfile "$RELEASES/$cur"
  start_and_wait "$RELEASES/$cur" --force-recreate || die "current release is unhealthy after restart"
}

# Keeps the current release, the newest $KEEP_RELEASES releases that went live, and never-live
# releases newer than current (a deploy still extracting, or the release just rolled back from).
# Never-live releases older than current are failed deploys and are removed.
cmd_prune() {
  local cur id keep_list
  cur="$(current_id)"
  keep_list="$(list_deployed | tail -n "$KEEP_RELEASES")"
  while IFS= read -r id; do
    [[ -z "$id" || "$id" == "$cur" ]] && continue
    if is_deployed "$id"; then
      grep -qxF "$id" <<<"$keep_list" && continue
      log "pruning release $id"
    elif [[ -n "$cur" && "$id" < "$cur" ]]; then
      # A concurrent deploy may still be extracting into a fresh, unmarked dir: leave young ones.
      if [[ -n "$(find "$RELEASES/$id" -maxdepth 0 -mmin -30 2>/dev/null)" ]]; then
        log "keeping release $id for now (unmarked but under 30 minutes old)"
        continue
      fi
      log "pruning release $id (never went live)"
    else
      continue
    fi
    rm -rf -- "${RELEASES:?}/$id"
  done < <(list_releases)
  # Images whose release directory is gone.
  while IFS= read -r tag; do
    [[ -z "$tag" ]] && continue
    if [[ ! -d "$RELEASES/$tag" ]]; then
      docker image rm "spoolroom/app:$tag" >/dev/null 2>&1 && log "removed image spoolroom/app:$tag" || true
    fi
  done < <(docker image ls spoolroom/app --format '{{.Tag}}')
  docker image prune --force >/dev/null || true
  docker builder prune --force --filter until=168h >/dev/null 2>&1 || true
}

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }

command="${1:-}"
[[ -n "$command" ]] || usage
shift
case "$command" in
  deploy)   cmd_deploy "$@" ;;
  rollback) cmd_rollback "$@" ;;
  status)   cmd_status ;;
  releases) cmd_releases ;;
  logs)     cmd_logs "$@" ;;
  restart)  cmd_restart ;;
  prune)    lock; cmd_prune ;;
  *)        usage ;;
esac
