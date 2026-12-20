-- Einmalige Rollen-Einrichtung (als Datenbank-Administrator, NICHT durch die Anwendung).
-- Aufruf z. B.: psql -v owner_pw="'…'" -v app_pw="'…'" -d <db> -f db/setup-roles.sql
-- Passwörter gehören in den Secret-Store, nie ins Repository. Ohne Variablen werden die Rollen ohne Passwort angelegt
-- (nur für lokale Entwicklung/Tests mit Socket-/trust-Authentifizierung).
\if :{?owner_pw} \else \set owner_pw NULL \endif
\if :{?app_pw} \else \set app_pw NULL \endif
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'telvo_owner') THEN CREATE ROLE telvo_owner LOGIN NOSUPERUSER NOBYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'telvo_app')   THEN CREATE ROLE telvo_app   LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT; END IF;
END $$;
ALTER ROLE telvo_owner PASSWORD :owner_pw;
ALTER ROLE telvo_app PASSWORD :app_pw;
-- Laufzeitrolle: nie Eigentümer, nie Superuser, nie BYPASSRLS (siehe docs/plattform-architektur.md, Abschnitt 3.1).
ALTER ROLE telvo_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- Betreiberrolle (Telvo-intern, getrennte Verbindung/Geheimnis): darf ausschließlich die operator_*-Funktionen ausführen (Migration 0004).
\if :{?operator_pw} \else \set operator_pw NULL \endif
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'telvo_operator') THEN CREATE ROLE telvo_operator LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT; END IF;
END $$;
ALTER ROLE telvo_operator PASSWORD :operator_pw NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- Provisionierungs-Worker (Migration 0006): eigene Rolle mit minimalen Rechten für die Kunden-Schritte (Prüfung, Provisionierung, Test).
-- Kein Zugriff auf users/memberships/subscriptions, keine Freigabe, keine Aktivierung, keine Vertragsänderung; kein BYPASSRLS.
\if :{?provisioner_pw} \else \set provisioner_pw NULL \endif
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'telvo_provisioner') THEN CREATE ROLE telvo_provisioner LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT; END IF;
END $$;
ALTER ROLE telvo_provisioner PASSWORD :provisioner_pw NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
