#!/usr/bin/env bash
set -euo pipefail

# CostForge v2 PostgreSQL Backup & Restore Helper
# Usage:
#   ./backup.sh backup [output_file.dump]
#   ./backup.sh restore <input_file.dump>

MODE="${1:-backup}"
DB_URL="${PLATFORM_DATABASE_URL:?Set PLATFORM_DATABASE_URL}"

if [ "$MODE" = "backup" ]; then
  mkdir -p backups
  OUT="${2:-backups/costforge_$(date +%Y%m%d_%H%M%S).dump}"
  pg_dump --format=custom --no-owner --file="$OUT" "$DB_URL"
  echo "Backup written to $OUT"
elif [ "$MODE" = "restore" ]; then
  IN="${2:?Provide dump file path}"
  pg_restore --clean --if-exists --no-owner --dbname="$DB_URL" "$IN"
  echo "Restore complete from $IN"
else
  echo "Unknown mode '$MODE'. Use 'backup' or 'restore'." >&2
  exit 1
fi
