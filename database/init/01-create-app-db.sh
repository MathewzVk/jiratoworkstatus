#!/bin/sh
# Runs once, on first initialisation of the postgres-data volume.
# Creates the application database (timesheet config/drafts/history/audit)
# separately from n8n's own database.
set -e

APP_DB="${APP_DB_NAME:-timesheet}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
    SELECT 'CREATE DATABASE ${APP_DB} OWNER ${POSTGRES_USER}'
    WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${APP_DB}')\gexec
SQL

echo "init: application database '${APP_DB}' ready"
