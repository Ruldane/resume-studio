#!/usr/bin/env bash
# Restores a backup made by scripts/backup.sh into an EMPTY database and an empty object directory.
#
#   scripts/restore.sh backups/resume-studio-20261130T120000Z            # Docker Compose stack
#   BACKUP_MODE=local DATABASE_URL=postgres://... STORAGE_PATH=./.data/objects scripts/restore.sh <backup-dir>
#
# Safety: this script never drops or overwrites existing data. It refuses to run when the target database already has
# tables or the object directory is not empty. To restore over an existing installation, restore into a NEW database
# or volume first (a "restore drill") and switch over only after the checks in docs/DEPLOYMENT.md pass.
# The ENCRYPTION_KEY that was active when the backup was taken must be configured, or stored provider/MCP credentials
# cannot be decrypted (they stay encrypted; re-enter them in Settings).
set -euo pipefail

SRC="${1:?usage: restore.sh <backup-dir>}"
MODE="${BACKUP_MODE:-compose}"
[ -f "${SRC}/database.dump" ] && [ -f "${SRC}/objects.tar" ] || { echo "Not a backup directory: ${SRC}" >&2; exit 2; }

if [ "${MODE}" = "compose" ]; then
  TABLES="$(docker compose exec -T postgres psql -U resume -d resume_studio -Atc \
    "select count(*) from information_schema.tables where table_schema in ('public','drizzle')")"
  [ "${TABLES}" = "0" ] || { echo "Target database is not empty (${TABLES} tables). Refusing to restore." >&2; exit 3; }
  docker compose exec -T postgres pg_restore -U resume -d resume_studio --no-owner --exit-on-error <"${SRC}/database.dump"
  VOLUME="$(docker compose config --format json | node -e "
    let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s);console.log(c.name+'_objects')})")"
  docker run --rm -v "${VOLUME}:/data" -v "$(cd "${SRC}" && pwd):/in:ro" alpine:3.22 sh -c \
    '[ -z "$(ls -A /data)" ] || { echo "Object volume is not empty. Refusing to restore." >&2; exit 3; }; tar -C /data -xf /in/objects.tar'
else
  : "${DATABASE_URL:?set DATABASE_URL}"
  TARGET="${STORAGE_PATH:-./.data/objects}"
  TABLES="$(psql "${DATABASE_URL}" -Atc "select count(*) from information_schema.tables where table_schema in ('public','drizzle')")"
  [ "${TABLES}" = "0" ] || { echo "Target database is not empty (${TABLES} tables). Refusing to restore." >&2; exit 3; }
  mkdir -p "${TARGET}"
  [ -z "$(ls -A "${TARGET}")" ] || { echo "Object directory is not empty. Refusing to restore." >&2; exit 3; }
  pg_restore --dbname="${DATABASE_URL}" --no-owner --exit-on-error "${SRC}/database.dump"
  tar -C "${TARGET}" -xf "${SRC}/objects.tar"
fi
echo "Restore finished. Run: pnpm db:migrate (applies any newer migrations) and check /api/v1/health."
