#!/usr/bin/env bash
# Restore the SQLite database from a backup into the spoolroom_data volume.
# Runs ON THE SERVER as the "spoolroom" user (via: ops/deploy.sh <host> restore <file>).
#
#   bash /srv/spoolroom/current/ops/server/restore.sh /srv/spoolroom/backups/spoolroom-<stamp>-<label>.db.gz
#
# Steps: take the release lock -> verify the backup (gzip + SQLite integrity_check) -> stop the app -> move the current
# database files aside into /data/pre-restore-<stamp>/ (inside the volume) -> copy the backup in
# with the app's ownership -> start the app -> wait for it to report healthy.

set -Eeuo pipefail

APP_DIR="${APP_DIR:-/srv/spoolroom}"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backups}"
PROJECT=spoolroom
VOLUME=spoolroom_data

log() { printf '[restore] %s\n' "$*"; }
die() { printf '[restore] ERROR: %s\n' "$*" >&2; exit 1; }

cd "$APP_DIR"
src="${1:-}"
[[ -n "$src" ]] || die "usage: restore.sh <backup.db.gz | backup.db>"
[[ "$src" == /* ]] || src="$BACKUP_DIR/$src"
[[ -f "$src" ]] || die "$src not found"

# Same lock as release.sh: no deploy, rollback or restart may recreate the app container while
# the volume is being swapped. Held until this script exits.
exec 9>"$APP_DIR/.release.lock"
flock -n 9 || die "a deploy, rollback or restart is running; try again when it has finished"

cid="$(docker ps --all --quiet \
  --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=app" | head -n1)"
[[ -n "$cid" ]] || die "no app container found; deploy first"
image="$(docker inspect --format '{{.Config.Image}}' "$cid")"

umask 077
work="$(mktemp -d "$BACKUP_DIR/.restore.XXXXXX")"
trap 'rm -rf "$work"' EXIT

log "checking $src"
case "$src" in
  *.gz) gzip -t "$src" && gzip -dc "$src" >"$work/spoolroom.db" ;;
  *)    cp "$src" "$work/spoolroom.db" ;;
esac
if command -v sqlite3 >/dev/null; then
  result="$(sqlite3 -readonly "$work/spoolroom.db" 'PRAGMA integrity_check;')"
  [[ "$result" == "ok" ]] || die "integrity_check failed on the backup: $result"
  log "integrity ok"
fi
# The container's root needs to read it; the directory itself is private to spoolroom.
chmod 0755 "$work"
chmod 0644 "$work/spoolroom.db"

log "stopping app container ${cid:0:12}"
docker stop --time 20 "$cid" >/dev/null

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
log "swapping database in volume $VOLUME (old files -> /data/pre-restore-$stamp/)"
docker run --rm --network none --user 0:0 --entrypoint sh \
  -v "$VOLUME:/data" -v "$work:/restore:ro" "$image" -c '
    set -eu
    owner="$(stat -c %u:%g /data)"
    mkdir -p "/data/pre-restore-$1"
    for f in spoolroom.db spoolroom.db-wal spoolroom.db-shm; do
      if [ -e "/data/$f" ]; then mv "/data/$f" "/data/pre-restore-$1/"; fi
    done
    cp /restore/spoolroom.db /data/spoolroom.db
    chown -R "$owner" /data/spoolroom.db "/data/pre-restore-$1"
    chmod 0640 /data/spoolroom.db
  ' sh "$stamp"

log "starting app"
docker start "$cid" >/dev/null
for _ in $(seq 1 60); do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid")"
  case "$status" in
    healthy) log "app healthy; restore complete. Previous files kept in /data/pre-restore-$stamp/"; exit 0 ;;
    unhealthy|exited|dead) break ;;
  esac
  sleep 2
done
docker logs --tail 80 "$cid" >&2 || true
die "app did not become healthy after restore (status: ${status:-unknown}). Previous files are in /data/pre-restore-$stamp/"
