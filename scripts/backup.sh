#!/usr/bin/env bash
# Backs up a Docker Compose install of SPOOLROOM into ./backups (or the folder you pass):
#
#   scripts/backup.sh [folder]
#
# - spoolroom-<stamp>.db.gz: a consistent copy of the SQLite database, taken with SQLite's online
#   backup inside the running app (safe while people use it), checked with integrity_check.
# - spoolroom-<stamp>-photos.tar.gz: your own photos (skipped while there are none). Official
#   product pictures are a cache and are fetched again.
#
# Run it from cron for nightly backups, e.g.:  15 3 * * *  cd /path/to/spoolroom && scripts/backup.sh
# Restore: docs/self-hosting.md ("Restore"). Servers set up with ops/deploy.sh back up on their own.

set -Eeuo pipefail
# Git Bash on Windows would rewrite container paths such as /app/... into Windows paths.
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL="*"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${1:-$ROOT/backups}"
KEEP_DAYS="${SPOOLROOM_BACKUP_KEEP_DAYS:-14}"

die() { printf 'backup: %s\n' "$*" >&2; exit 1; }
cd "$ROOT"
cid="$(docker compose ps -q app 2>/dev/null || true)"
[[ -n $cid ]] || die "the app container is not running (docker compose up -d)"

mkdir -p "$DEST"
chmod 700 "$DEST"
# Work inside the folder with relative names: also right for Windows' docker.exe under Git Bash.
cd "$DEST"
umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
staging="/data/.backup-staging/spoolroom-$stamp.db"
db="spoolroom-$stamp.db"
photos="spoolroom-$stamp-photos.tar.gz"
trap 'rm -f "$db" "$photos.partial"; docker exec "$cid" rm -f "$staging" >/dev/null 2>&1 || true' EXIT

docker exec "$cid" node /app/ops/sqlite-backup.mjs "$staging"
docker cp --quiet "$cid:$staging" "$db"
docker exec "$cid" rm -f "$staging"
gzip -9 "$db"
printf 'saved %s\n' "$DEST/$db.gz"

if docker cp "$cid:/data/images/own" - 2>/dev/null | gzip -9 >"$photos.partial"; then
  mv "$photos.partial" "$photos"
  printf 'saved %s\n' "$DEST/$photos"
fi
trap - EXIT
rm -f "$photos.partial"

find . -maxdepth 1 -type f -name 'spoolroom-*' -mtime +"$KEEP_DAYS" -delete
