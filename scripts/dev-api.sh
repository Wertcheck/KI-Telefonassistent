#!/usr/bin/env bash
# Lokale Entwicklungs-API (nur Test-/Entwicklungsdaten!). Voraussetzung: Testcluster läuft (scripts/test-pg.sh start).
# Legt die Datenbank ${DB} NEU an (alle lokalen Daten gehen verloren), migriert und startet die API auf Port 8787.
# Mailversand gibt es nicht: Nachrichten landen in email_outbox und sind lokal unter GET /api/v1/dev/outbox?to=… lesbar.
set -euo pipefail
cd "$(dirname "$0")/.."
H=${TELVO_TEST_PG_HOST:-/tmp/telvo-pgtest}; P=${TELVO_TEST_PG_PORT:-5499}; DB=${TELVO_DEV_DB:-telvo_dev}   # eigene Datenbank + PORT je Nutzer möglich (parallele Läufe)
# Schlüssel des signierten Mandantenkontexts (Migration 0011): nur lokaler Entwicklungswert; Produktion verlangt TELVO_TENANT_CTX_KEY aus dem Secret-Store
export TELVO_TENANT_CTX_KEY=${TELVO_TENANT_CTX_KEY:-telvo-dev-only-tenant-context-key-do-not-use-in-production-0001}
psql -h "$H" -p "$P" -U postgres -d postgres -q -v ON_ERROR_STOP=1 -f db/setup-roles.sql
psql -h "$H" -p "$P" -U postgres -d postgres -q -c "DROP DATABASE IF EXISTS ${DB} WITH (FORCE)" -c "CREATE DATABASE ${DB} OWNER telvo_owner"
node -e "import('./server/db/migrate.mjs').then(m=>m.migrate({host:'$H',port:$P,database:'${DB}',user:'telvo_owner'},{log:console.log}))"
# Einzelprozess-Entwicklung: Worker nutzt die App-Rolle (Produktion: eigene Rolle telvo_provisioner, siehe docs/sicherheit-pentest-und-oidc.md)
psql -h "$H" -p "$P" -U postgres -d "${DB}" -q -v ON_ERROR_STOP=1 -f db/allow-shared-worker.sql
export TELVO_PROVISIONING_WORKER=1 TELVO_TELEPHONY_DRIVER=${TELVO_TELEPHONY_DRIVER:-sandbox}   # Worker an; Telefonie standardmäßig SANDBOX (test-live nur für lokale Aktivierungstests)
export TELVO_ENV=local TELVO_DEV_OUTBOX=1 TELVO_DEV_OPERATOR=1 TELVO_ACCOUNT_LIMIT_SCALE=${TELVO_ACCOUNT_LIMIT_SCALE:-100}
export TELVO_ALLOWED_ORIGINS=${TELVO_ALLOWED_ORIGINS:-http://localhost:4173,http://127.0.0.1:4173}
export TELVO_PORTAL_BASE_URL=${TELVO_PORTAL_BASE_URL:-http://localhost:4173/portal/}
export TELVO_DATABASE_URL="postgres://telvo_app@/${DB}?host=$H&port=$P" TELVO_OPERATOR_DATABASE_URL="postgres://telvo_operator@/${DB}?host=$H&port=$P"
exec node server/index.mjs
