#!/usr/bin/env bash
# Workspace backup: a PostgreSQL custom-format dump plus the object storage directory.
#
#   scripts/backup.sh [output-dir]            # Docker Compose stack (default)
#   BACKUP_MODE=local DATABASE_URL=postgres://... STORAGE_PATH=./.data/objects scripts/backup.sh backups/
#
# Writes <output-dir>/resume-studio-<UTC timestamp>/{database.dump,objects.tar,MANIFEST.txt}.
# NOT included on purpose: ENCRYPTION_KEY and .env. Store the key separately (docs/DEPLOYMENT.md): a backup without
# the key cannot decrypt provider and MCP credentials, and a backup next to the key defeats encryption at rest.
# The files hold candidate personal data: encrypt the output before it leaves this machine, e.g.
#   tar -C backups -c resume-studio-2026... | age -r <recipient> > backup.tar.age
set -euo pipefail

OUT_ROOT="${1:-backups}"
MODE="${BACKUP_MODE:-compose}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="${OUT_ROOT}/resume-studio-${STAMP}"
mkdir -p "${DEST}"
umask 077

if [ "${MODE}" = "compose" ]; then
  # pg_dump runs inside the postgres container; objects are read through a throwaway container mounting the volume.
  docker compose exec -T postgres pg_dump -U resume -d resume_studio --format=custom --no-owner >"${DEST}/database.dump"
  VOLUME="$(docker compose config --format json | node -e "
    let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s);console.log(c.name+'_objects')})")"
  docker run --rm -v "${VOLUME}:/data:ro" -v "$(cd "${DEST}" && pwd):/out" alpine:3.22 \
    tar -C /data -cf /out/objects.tar .
else
  : "${DATABASE_URL:?set DATABASE_URL}"
  pg_dump "${DATABASE_URL}" --format=custom --no-owner >"${DEST}/database.dump"
  tar -C "${STORAGE_PATH:-./.data/objects}" -cf "${DEST}/objects.tar" .
fi

{
  echo "Resume Studio backup"
  echo "created_utc: ${STAMP}"
  echo "mode: ${MODE}"
  (cd "${DEST}" && sha256sum database.dump objects.tar)
  echo "NOTE: ENCRYPTION_KEY is not part of this backup."
} >"${DEST}/MANIFEST.txt"
echo "Backup written to ${DEST}"
