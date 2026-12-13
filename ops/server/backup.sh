#!/usr/bin/env bash
# SPOOLROOM server-side SQLite backup (safety net; the in-app copy-to-path feature is separate).
#
#   bash /srv/spoolroom/current/ops/server/backup.sh [label]
#
# Runs as the "spoolroom" user (docker group): from the spoolroom-backup.timer nightly, and from
# release.sh before every deploy (label "pre-deploy"). Uses SQLite's online backup API inside the
# running app container, verifies the copy with integrity_check, compresses it into
# /srv/spoolroom/backups and deletes backups older than RETENTION_DAYS.
#
# Pictures: the owner's own photos (/data/images/own, uploads and pasted links) are not in the
# database, so they are archived next to it as spoolroom-<stamp>-<label>-photos.tar.gz (same
# retention). Official store pictures (/data/images/official) are a cache and are fetched again.
# Restoring them: docs/self-hosting.md, "Restore photos".

set -Eeuo pipefail

APP_DIR="${APP_DIR:-/srv/spoolroom}"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
PROJECT=spoolroom
LABEL="${1:-manual}"

log() { printf '[backup] %s\n' "$*"; }
die() { printf '[backup] ERROR: %s\n' "$*" >&2; exit 1; }

[[ "$LABEL" =~ ^[a-z0-9-]{1,32}$ ]] || die "label must match [a-z0-9-]{1,32}"
command -v docker >/dev/null || die "docker not found"

# The app container of the running compose project (whichever release is active).
cid="$(docker ps --quiet \
  --filter "label=com.docker.compose.project=$PROJECT" \
  --filter "label=com.docker.compose.service=app" \
  --filter "status=running" | head -n1)"
[[ -n "$cid" ]] || die "app container is not running; nothing to back up"

umask 077
mkdir -p "$BACKUP_DIR"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="spoolroom-${stamp}-${LABEL}.db"
staging="/data/.backup-staging/$name"
dest="$BACKUP_DIR/$name.gz"
tmp="$BACKUP_DIR/.$name.partial"
photos_dest="$BACKUP_DIR/spoolroom-${stamp}-${LABEL}-photos.tar.gz"
photos_tmp="$BACKUP_DIR/.spoolroom-${stamp}-${LABEL}-photos.partial"

cleanup() {
  rm -f "$tmp" "$tmp.gz" "$photos_tmp"
  docker exec "$cid" rm -f "$staging" >/dev/null 2>&1 || true
}
trap cleanup EXIT

log "online backup inside container ${cid:0:12} -> $staging"
docker exec "$cid" node /app/ops/sqlite-backup.mjs "$staging"

docker cp --quiet "$cid:$staging" "$tmp"
gzip -9 "$tmp"
mv "$tmp.gz" "$dest"
chmod 0600 "$dest"
log "saved $dest ($(du -h "$dest" | cut -f1))"

# Own photos: docker cp streams the folder as a tar (no tar needed in the image). No folder yet
# (nobody added a photo) is not an error. pipefail: a failed docker cp fails the condition.
if docker cp "$cid:/data/images/own" - 2>/dev/null | gzip -9 > "$photos_tmp"; then
  mv "$photos_tmp" "$photos_dest"
  chmod 0600 "$photos_dest"
  log "saved $photos_dest ($(du -h "$photos_dest" | cut -f1))"
else
  rm -f "$photos_tmp"
  log "no own photos to archive yet"
fi

# Retention: only our own files, never anything else in the directory.
deleted="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'spoolroom-*.db.gz' -mtime "+$((RETENTION_DAYS - 1))" -print -delete | wc -l)"
log "retention ${RETENTION_DAYS}d: removed $deleted old backup(s); $(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'spoolroom-*.db.gz' | wc -l) kept"
photos_deleted="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'spoolroom-*-photos.tar.gz' -mtime "+$((RETENTION_DAYS - 1))" -print -delete | wc -l)"
log "retention ${RETENTION_DAYS}d: removed $photos_deleted old photo archive(s)"
