-- 0004: Getrennte Betreiberrolle (telvo_operator) und Karenzfrist für die Mandantenlöschung.
-- Die Laufzeitrolle telvo_app (Kunden-API) darf Verträge nicht bestätigen, Assistenten nicht freischalten und keine Mandanten löschen.
-- Diese Schritte erledigen ausschließlich SECURITY-DEFINER-Funktionen, die nur telvo_operator ausführen darf (eigene Verbindung, eigenes Geheimnis).

-- Guards: Erkennung über current_user (innerhalb einer SECURITY-DEFINER-Funktion = Funktionseigentümer telvo_owner).
CREATE OR REPLACE FUNCTION subscriptions_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'ausgewaehlt' AND NOT (NEW.provider = 'mock' AND NEW.status = 'aktiv') THEN RAISE EXCEPTION 'Neues Abo muss als ausgewaehlt starten' USING ERRCODE = 'TV001'; END IF;
  IF NEW.provider = 'manuell' THEN RAISE EXCEPTION 'Provider manuell nur über Betreiberbestätigung' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION operator_only_subscriptions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.provider = 'manuell' AND OLD.provider IS DISTINCT FROM 'manuell' AND current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'Vertragsbestätigung nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION operator_only_assistants() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'aktivierung_angefragt' AND NEW.status IN ('aktiv', 'bereit') AND current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'Freischaltung/Ablehnung nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION operator_only_tenants() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'aktiv' AND OLD.status IS DISTINCT FROM 'aktiv' AND current_user <> 'telvo_owner'
     AND EXISTS (SELECT 1 FROM assistants a WHERE a.tenant_id = NEW.id)          -- Portal-Mandanten (Plattform-Altbestand ohne Assistenten ausgenommen)
     AND NOT EXISTS (SELECT 1 FROM assistants a WHERE a.tenant_id = NEW.id AND a.status = 'aktiv') THEN
    RAISE EXCEPTION 'Mandant ohne aktiven Assistenten kann nicht aktiv sein' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER operator_only BEFORE UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION operator_only_subscriptions();
CREATE TRIGGER operator_only BEFORE UPDATE ON assistants FOR EACH ROW EXECUTE FUNCTION operator_only_assistants();
CREATE TRIGGER operator_only BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION operator_only_tenants();

-- Löschung: Die Laufzeitrolle kann nicht mehr löschen; nur der Betreiber nach Ablauf der Karenzfrist (14 Tage nach Antrag des Inhabers).
REVOKE EXECUTE ON FUNCTION erase_tenant() FROM telvo_app;
DROP FUNCTION erase_tenant();

CREATE FUNCTION operator_erase_tenant(p_tenant uuid, p_actor text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_req timestamptz;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT deletion_requested_at INTO v_req FROM tenants WHERE id = p_tenant;
  IF v_req IS NULL THEN RAISE EXCEPTION 'Löschung wurde nicht beantragt' USING ERRCODE = 'TV001'; END IF;
  IF v_req > now() - interval '14 days' THEN RAISE EXCEPTION 'Karenzfrist (14 Tage) läuft noch bis %', v_req + interval '14 days' USING ERRCODE = 'TV001'; END IF;
  PERFORM set_config('app.erasing', '1', true);
  DELETE FROM tenants WHERE id = p_tenant;
  -- Der Löschnachweis steht nicht im mandantenbezogenen Audit (wird mit gelöscht), sondern im Betreiberprotokoll.
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'mandant.geloescht', jsonb_build_object('tenant', p_tenant, 'beantragt', v_req));
END $$;

CREATE TABLE operator_log (
  id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}'
);   -- nur Betreiber-Funktionen schreiben/lesen; keine Rechte für telvo_app

CREATE FUNCTION operator_due_erasures() RETURNS TABLE (tenant_id uuid, requested timestamptz) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id, deletion_requested_at FROM tenants WHERE deletion_requested_at IS NOT NULL AND deletion_requested_at <= now() - interval '14 days' $$;

CREATE FUNCTION operator_confirm_subscription(p_tenant uuid, p_actor text) RETURNS TABLE (plan_id text, status text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s subscriptions;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO s FROM subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Kein Abonnement' USING ERRCODE = 'TV002'; END IF;
  IF s.status <> 'ausgewaehlt' THEN RAISE EXCEPTION 'Nur eine vorgemerkte Tarifwahl kann bestätigt werden (Status %)', s.status USING ERRCODE = 'TV001'; END IF;
  UPDATE subscriptions SET status = 'aktiv', provider = 'manuell', simulated = false, period_start = now(), period_end = now() + interval '1 month' WHERE id = s.id;
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'abo.vertrag_bestaetigt', jsonb_build_object('plan', s.plan_id));
  RETURN QUERY SELECT s.plan_id, 'aktiv'::text;
END $$;

CREATE FUNCTION operator_activate_assistant(p_tenant uuid, p_assistant uuid, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a assistants; m jsonb;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO a FROM assistants WHERE id = p_assistant AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Assistent nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  IF a.status <> 'aktivierung_angefragt' THEN RAISE EXCEPTION 'Aktivierung nur nach Anfrage möglich (Status %)', a.status USING ERRCODE = 'TV001'; END IF;
  SELECT model INTO m FROM assistant_configs WHERE assistant_id = p_assistant AND version = a.active_version;
  IF m IS NULL THEN RAISE EXCEPTION 'Keine veröffentlichte Version' USING ERRCODE = 'TV001'; END IF;
  UPDATE assistants SET status = 'aktiv', updated_at = now() WHERE id = p_assistant;
  UPDATE activation_requests SET status = 'aktiviert' WHERE assistant_id = p_assistant AND status IN ('angefragt', 'in_bearbeitung');
  INSERT INTO tenant_config (tenant_id, version, model) SELECT p_tenant, coalesce(max(version), 0) + 1, m FROM tenant_config;
  UPDATE tenants SET status = 'aktiv' WHERE id = p_tenant;
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'assistent.aktiviert', jsonb_build_object('assistant', p_assistant, 'version', a.active_version));
  RETURN 'aktiv';
END $$;

CREATE FUNCTION operator_reject_activation(p_tenant uuid, p_assistant uuid, p_note text, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a assistants;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO a FROM assistants WHERE id = p_assistant AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Assistent nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  IF a.status <> 'aktivierung_angefragt' THEN RAISE EXCEPTION 'Keine offene Aktivierungsanfrage' USING ERRCODE = 'TV001'; END IF;
  UPDATE assistants SET status = 'bereit', updated_at = now() WHERE id = p_assistant;
  UPDATE activation_requests SET status = 'abgelehnt', note = left(coalesce(p_note, ''), 300) WHERE assistant_id = p_assistant AND status IN ('angefragt', 'in_bearbeitung');
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'aktivierung.abgelehnt', jsonb_build_object('assistant', p_assistant));
  RETURN 'bereit';
END $$;

-- Offene Aktivierungsanfragen mandantenübergreifend (nur Betreiber; ohne personenbezogene Daten außer Mandanten- und Assistentenname)
CREATE FUNCTION operator_open_requests() RETURNS TABLE (tenant_id uuid, tenant_name text, assistant_id uuid, assistant_name text, requested_at timestamptz, config_version int)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.tenant_id, t.name, r.assistant_id, a.name, r.created_at, r.config_version FROM activation_requests r JOIN tenants t ON t.id = r.tenant_id JOIN assistants a ON a.id = r.assistant_id
  WHERE r.status IN ('angefragt', 'in_bearbeitung') AND a.status = 'aktivierung_angefragt' ORDER BY r.created_at $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['operator_erase_tenant(uuid,text)', 'operator_due_erasures()', 'operator_confirm_subscription(uuid,text)', 'operator_activate_assistant(uuid,uuid,text)', 'operator_reject_activation(uuid,uuid,text,text)', 'operator_open_requests()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO telvo_operator', f);
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA public TO telvo_operator;

-- Mail-Versand: Wiederholungsversuche; Betreiberzuordnung (Einzelunternehmen → UG): Verträge/AGB-Zustimmungen merken den damaligen Vertragspartner.
ALTER TABLE email_outbox ADD COLUMN attempts int NOT NULL DEFAULT 0, ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
GRANT UPDATE (attempts, next_attempt_at) ON email_outbox TO telvo_app;
CREATE INDEX email_outbox_due_idx ON email_outbox (next_attempt_at) WHERE status = 'queued';
ALTER TABLE subscriptions ADD COLUMN operator_ref text;     -- z. B. 'einzelunternehmen-2026'; steht für den Vertragspartner zum Vertragsschluss
GRANT UPDATE (operator_ref) ON subscriptions TO telvo_app;
ALTER TABLE users ADD COLUMN terms_operator_ref text;       -- Betreiber, dessen AGB/Datenschutzhinweise akzeptiert wurden

-- Zahlungsanbieter (vorbereitet): gehosteter Checkout + signierte Webhooks; Rechnungsanzeige. Es werden nie Kartendaten verarbeitet.
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_provider_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_provider_check CHECK (provider IN ('none', 'mock', 'manuell', 'checkout'));
CREATE UNIQUE INDEX subscriptions_provider_ref_idx ON subscriptions (provider_ref) WHERE provider_ref IS NOT NULL;
CREATE POLICY definer_all ON subscriptions TO telvo_owner USING (true) WITH CHECK (true);
-- Webhooks kennen nur die Anbieter-Referenz; die Auflösung zum Mandanten läuft über diese Funktion (liefert ausschließlich die Mandanten-ID).
CREATE FUNCTION resolve_subscription_tenant(p_ref text) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT tenant_id FROM subscriptions WHERE provider_ref = p_ref $$;
REVOKE ALL ON FUNCTION resolve_subscription_tenant(text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION resolve_subscription_tenant(text) TO telvo_app;

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider_ref text NOT NULL,                    -- Rechnungs-ID des Anbieters (idempotent)
  number text NOT NULL CHECK (length(number) <= 60),
  amount_cents int NOT NULL CHECK (amount_cents >= 0),
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL CHECK (status IN ('offen', 'bezahlt', 'storniert')),
  issued_at timestamptz NOT NULL,
  url text CHECK (url IS NULL OR url ~ '^https://'),   -- gehostete Rechnungsseite des Anbieters
  operator_ref text,                               -- Rechnungssteller zum Zeitpunkt (Einzelunternehmen/UG)
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider_ref)
);
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY; ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invoices USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
GRANT SELECT, INSERT ON invoices TO telvo_app; GRANT UPDATE (status, url) ON invoices TO telvo_app;

-- Nachschärfung nach unabhängiger Prüfung: weitere Umgehungswege der Laufzeitrolle schließen.
-- (1) Assistenten entstehen nur als Entwurf; Aktivierung nur über operator_activate_assistant.
CREATE FUNCTION assistants_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'entwurf' AND current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'Neuer Assistent muss als Entwurf starten' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistants_insert_guard BEFORE INSERT ON assistants FOR EACH ROW EXECUTE FUNCTION assistants_insert_guard();
-- (2) Abo wird nie ohne Zahlungsweg aktiv: aus „ausgewaehlt“ nur mit Provider mock (Test) oder checkout (signierter Webhook) bzw. durch den Betreiber.
CREATE OR REPLACE FUNCTION operator_only_subscriptions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'telvo_owner' THEN
    IF NEW.provider = 'manuell' AND OLD.provider IS DISTINCT FROM 'manuell' THEN RAISE EXCEPTION 'Vertragsbestätigung nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
    IF NEW.status = 'aktiv' AND OLD.status IS DISTINCT FROM 'aktiv' AND OLD.status NOT IN ('zahlungsproblem', 'gekuendigt') AND NEW.provider NOT IN ('mock', 'checkout') THEN RAISE EXCEPTION 'Aktivierung ohne Zahlungsweg nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
  END IF;
  RETURN NEW;
END $$;
-- (3) Die Löschfrist ist nicht rückdatierbar: Laufzeitrolle darf nur NULL oder „jetzt“ setzen.
CREATE FUNCTION tenants_deletion_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deletion_requested_at IS DISTINCT FROM OLD.deletion_requested_at AND NEW.deletion_requested_at IS NOT NULL
     AND NEW.deletion_requested_at <> now() AND current_user <> 'telvo_owner' THEN
    RAISE EXCEPTION 'Löschzeitpunkt nicht änderbar' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deletion_guard BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_deletion_guard();
