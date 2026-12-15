#!/usr/bin/env bash
set -euo pipefail

# CostForge PostgreSQL backup script
# Usage: ./docker/backup.sh [output_dir]

BACKUP_DIR="${1:-./backups}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/costforge_${TIMESTAMP}.dump"

mkdir -p "${BACKUP_DIR}"

: "${POSTGRES_USER:=costforge}"
: "${POSTGRES_DB:=costforge}"
: "${POSTGRES_HOST:=localhost}"
: "${POSTGRES_PORT:=5432}"

pg_dump \
  --format=custom \
  --no-owner \
  --no-privileges \
  --host="${POSTGRES_HOST}" \
  --port="${POSTGRES_PORT}" \
  --username="${POSTGRES_USER}" \
  --dbname="${POSTGRES_DB}" \
  --file="${OUT_FILE}"

echo "Backup written to ${OUT_FILE}"
echo "Restore with: pg_restore --clean --if-exists --dbname=\$POSTGRES_DB ${OUT_FILE}"
