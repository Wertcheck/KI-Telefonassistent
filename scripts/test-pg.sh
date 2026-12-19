#!/usr/bin/env bash
# Startet/stoppt einen KURZLEBIGEN lokalen PostgreSQL-Testcluster (nur Unix-Socket, kein TCP) für `npm run test:db`.
# Nutzt bereits installierte PostgreSQL-Binärdateien; installiert nichts. Aufruf: scripts/test-pg.sh start|stop|env
# Nur für Entwicklung/Tests, nie für Produktion. Läuft als Benutzer „postgres“ und braucht dafür root oder passwortloses sudo.
# WSL ohne sudo-Passwort:  wsl -u root -- bash scripts/test-pg.sh start   (Tests selbst laufen als normaler Benutzer)
#
# Sicherheitsmodell: Jede Dateisystemänderung (mkdir, initdb, rm) erfolgt erst NACH validate_dir/validate_port.
#  - Pfad: genau eine Ebene /tmp/telvo-<Name> mit Name aus [A-Za-z0-9_-] (keine „..“, Leerzeichen, Zeilenumbrüche, Unterpfade).
#  - Existierendes Verzeichnis: kein Symlink, realpath == Pfad, Eigentümer postgres/root, nicht gruppen-/welt-schreibbar,
#    keine Symlinks auf oberster Ebene (data, log, …). Fremde Verzeichnisse werden nie angefasst oder gelöscht.
#  - Gelöscht wird erst, wenn der Postmaster nachweislich beendet ist (pg_ctl status, PID, Socket, Prozessliste).
#  - Der Standardcluster (Port 5432) ist ausgeschlossen. Der Port muss 1024–65535 sein.
set -euo pipefail

D=${TELVO_PG_DIR:-/tmp/telvo-pgtest}
PORT=${TELVO_PG_PORT:-5499}
STOP_TIMEOUT=${TELVO_PG_STOP_TIMEOUT:-60}

die() { local rc=$1; shift; echo "test-pg: $*" >&2; exit "$rc"; }

validate_port() {
  [[ $PORT =~ ^[0-9]{4,5}$ ]] || die 2 "Ungültiger TELVO_PG_PORT: '$PORT'"
  (( 10#$PORT >= 1024 && 10#$PORT <= 65535 )) || die 2 "TELVO_PG_PORT außerhalb 1024–65535: $PORT"
  (( 10#$PORT != 5432 )) || die 2 "Port 5432 gehört dem Standardcluster und ist gesperrt."
  [[ $STOP_TIMEOUT =~ ^[0-9]{1,3}$ ]] || die 2 "Ungültiger TELVO_PG_STOP_TIMEOUT: '$STOP_TIMEOUT'"
}

# Rein lexikalische Prüfung (kein Dateisystemzugriff) – gilt für start, stop und env.
validate_path() {
  [[ $D =~ ^/tmp/telvo-[A-Za-z0-9_-]{1,40}$ ]] \
    || die 2 "TELVO_PG_DIR muss genau /tmp/telvo-<Name> sein (Name: A-Z a-z 0-9 _ -, max. 40 Zeichen; war: '$D')."
}

# Physische Prüfung eines BEREITS EXISTIERENDEN Verzeichnisses. Vor jedem Schreiben/Löschen aufrufen.
validate_existing_dir() {
  [ ! -L "$D" ] || die 2 "$D ist ein Symlink – Abbruch."
  [ -d "$D" ] || die 2 "$D existiert, ist aber kein Verzeichnis – Abbruch."
  [ "$(realpath -e -- "$D")" = "$D" ] || die 2 "$D löst auf einen anderen Pfad auf (Symlink im Pfad) – Abbruch."
  [ "$(realpath -e -- /tmp)" = "/tmp" ] || die 2 "/tmp ist ein Symlink – Abbruch."
  local owner mode
  owner=$(stat -c %U -- "$D"); mode=$(stat -c %a -- "$D")
  case "$owner" in postgres|root) ;; *) die 2 "$D gehört '$owner' (erwartet postgres oder root) – fremdes Verzeichnis, Abbruch." ;; esac
  (( (8#$mode & 8#022) == 0 )) || die 2 "$D ist gruppen- oder welt-schreibbar (Modus $mode) – Abbruch."
  if [ -n "$(find "$D" -maxdepth 1 -type l -print -quit)" ]; then
    die 2 "$D enthält Symlinks auf oberster Ebene – Abbruch."
  fi
}

validate_port; validate_path

case "${1:-}" in
  env) echo "TELVO_TEST_PG_HOST=$D TELVO_TEST_PG_PORT=$PORT"; exit 0 ;;
  start|stop) ;;
  *) die 2 "Aufruf: $0 start|stop|env" ;;
esac

B=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)
[ -n "$B" ] && [ -x "$B/pg_ctl" ] || die 1 "Keine PostgreSQL-Binärdateien unter /usr/lib/postgresql gefunden."
id -u postgres >/dev/null 2>&1 || die 1 "Systembenutzer 'postgres' fehlt."

as_pg() {
  if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"
  elif sudo -n true 2>/dev/null; then sudo -n -u postgres "$@"
  else die 3 "root oder passwortloses sudo nötig. WSL: wsl -u root -- bash $0 <start|stop>"; fi
}
as_pg true

# pg_ctl status: 0 = läuft, 3 = läuft nicht, 4 = kein gültiges Datenverzeichnis.
pg_status() { local rc=0; as_pg "$B/pg_ctl" -D "$D/data" status >/dev/null 2>&1 || rc=$?; return "$rc"; }

# Nachweis, dass kein Postmaster dieses Datenverzeichnisses mehr lebt (unabhängig von postmaster.pid).
assert_dead() {
  local rc=0
  pg_status || rc=$?
  [ "$rc" != 0 ] || return 1
  if pgrep -f -- "postgres -D $D/data( |\$)" >/dev/null 2>&1; then return 1; fi
  rc=0; "$B/pg_isready" -q -h "$D" -p "$PORT" >/dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ] || return 1                       # 2 = keine Antwort; 0/1 = lebt noch
  [ ! -S "$D/.s.PGSQL.$PORT" ] || return 1
}

case "$1" in
  start)
    if [ -e "$D" ] || [ -L "$D" ]; then
      validate_existing_dir
    else
      as_pg mkdir -m 755 -- "$D"                  # atomar; gehört direkt postgres, kein chown nötig
      validate_existing_dir
    fi
    if [ -e "$D/data" ] && pg_status; then        # läuft schon: idempotent
      echo "TELVO_TEST_PG_HOST=$D TELVO_TEST_PG_PORT=$PORT"; exit 0
    fi
    if [ ! -e "$D/data" ]; then
      as_pg "$B/initdb" -D "$D/data" -A trust --encoding=UTF8 >/dev/null \
        || die 1 "initdb fehlgeschlagen (Verzeichnis $D bleibt zur Analyse; bereinigen mit: $0 stop)."
    fi
    validate_existing_dir                          # erneut: initdb darf nichts Unsicheres hinterlassen haben
    as_pg "$B/pg_ctl" -D "$D/data" -o "-c listen_addresses='' -c unix_socket_directories=$D -c port=$PORT -c fsync=off" -l "$D/log" -w start >/dev/null \
      || { tail -n 15 "$D/log" >&2 2>/dev/null || true; die 1 "pg_ctl start fehlgeschlagen (Verzeichnis $D bleibt zur Analyse; bereinigen mit: $0 stop)."; }
    echo "TELVO_TEST_PG_HOST=$D TELVO_TEST_PG_PORT=$PORT" ;;

  stop)
    if [ ! -e "$D" ] && [ ! -L "$D" ]; then echo "test-pg: $D existiert nicht – nichts zu tun." >&2; exit 0; fi
    validate_existing_dir
    if [ -e "$D/data" ]; then
      rc=0; pg_status || rc=$?
      case "$rc" in
        0) as_pg "$B/pg_ctl" -D "$D/data" -m fast -w -t "$STOP_TIMEOUT" stop >/dev/null \
             || die 1 "pg_ctl stop fehlgeschlagen – $D wird NICHT gelöscht." ;;
        3|4) ;;                                    # läuft laut pg_ctl nicht; Beweis folgt in assert_dead
        *) die 1 "pg_ctl status lieferte unerwartet $rc – $D wird NICHT gelöscht." ;;
      esac
      assert_dead || die 1 "Postgres-Prozess für $D nicht nachweislich beendet – $D wird NICHT gelöscht."
    fi
    validate_existing_dir                          # direkt vor dem Löschen noch einmal
    rm -rf --one-file-system -- "$D"
    [ ! -e "$D" ] || die 1 "$D konnte nicht vollständig entfernt werden." ;;
esac
