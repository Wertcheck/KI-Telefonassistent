#!/usr/bin/env bash
# Startet/stoppt einen KURZLEBIGEN lokalen PostgreSQL-Testcluster (nur Unix-Socket, kein TCP) für `npm run test:db`.
# Nutzt bereits installierte PostgreSQL-Binärdateien; installiert nichts. Aufruf: scripts/test-pg.sh start|stop|env
# Nur für Entwicklung/Tests, nie für Produktion. Läuft als Benutzer „postgres“ (setzt root oder sudo voraus).
set -euo pipefail
D=${TELVO_PG_DIR:-/tmp/telvo-pgtest}; PORT=${TELVO_PG_PORT:-5499}
B=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else sudo -u postgres "$@"; fi; }
case "${1:-}" in
  start)
    mkdir -p "$D"; chown postgres:postgres "$D" 2>/dev/null || true
    [ -d "$D/data" ] || as_pg "$B/initdb" -D "$D/data" -A trust --encoding=UTF8 >/dev/null
    as_pg "$B/pg_ctl" -D "$D/data" -o "-c listen_addresses='' -c unix_socket_directories=$D -c port=$PORT -c fsync=off" -l "$D/log" -w start >/dev/null
    echo "TELVO_TEST_PG_HOST=$D TELVO_TEST_PG_PORT=$PORT" ;;
  stop) as_pg "$B/pg_ctl" -D "$D/data" -m fast stop >/dev/null; rm -rf "$D" ;;
  env) echo "TELVO_TEST_PG_HOST=$D TELVO_TEST_PG_PORT=$PORT" ;;
  *) echo "Aufruf: $0 start|stop|env" >&2; exit 2 ;;
esac
