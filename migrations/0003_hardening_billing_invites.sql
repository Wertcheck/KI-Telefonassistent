-- 0003: Härtung (H6 Spaltenrechte/DELETE), Abo- und Assistenten-Zustandsautomaten (H7), Outbox ohne Klartext-Token (N12), Einladungen (Teamrollen).

-- ── N12: Token-Links nie im Klartext in der Outbox ──────────────────
-- body_text enthält nur den Platzhalter {{LINK}}; der Link liegt AES-256-GCM-verschlüsselt in secret_enc und verfällt (secret_expires_at).
ALTER TABLE email_outbox ADD COLUMN secret_enc text, ADD COLUMN secret_expires_at timestamptz, ADD COLUMN list_unsubscribe text;
GRANT DELETE ON email_outbox TO telvo_app;           -- nur für die Bereinigung (purgeOutbox)

-- ── H7: Abo-Zustandsautomat in der Datenbank erzwingen ──────────────
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_provider_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_provider_check CHECK (provider IN ('none', 'mock', 'manuell'));   -- manuell = vom Betreiber bestätigter Vertrag (Rechnung), keine Online-Zahlung
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_sim_consistent CHECK ((provider = 'mock') = simulated);
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_active_period CHECK (status NOT IN ('aktiv', 'zahlungsproblem', 'gekuendigt') OR period_end IS NOT NULL);

CREATE FUNCTION subscriptions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'ausgewaehlt'     AND NEW.status IN ('aktiv', 'beendet'))
    OR (OLD.status = 'aktiv'           AND NEW.status IN ('zahlungsproblem', 'gekuendigt', 'beendet'))
    OR (OLD.status = 'zahlungsproblem' AND NEW.status IN ('aktiv', 'gekuendigt', 'beendet'))
    OR (OLD.status = 'gekuendigt'      AND NEW.status IN ('aktiv', 'beendet'))
    OR (OLD.status = 'beendet'         AND NEW.status IN ('ausgewaehlt', 'aktiv'))) THEN
    RAISE EXCEPTION 'Ungültiger Abo-Statuswechsel % -> %', OLD.status, NEW.status USING ERRCODE = 'TV001';
  END IF;
  NEW.updated_at = now();
  RETURN NEW;
END $$;
-- Neue Abos starten immer als „ausgewaehlt“ (nie direkt aktiv/manuell); Freischaltung nur über den Statuswechsel.
CREATE FUNCTION subscriptions_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'ausgewaehlt' AND NOT (NEW.provider = 'mock' AND NEW.status = 'aktiv') THEN RAISE EXCEPTION 'Neues Abo muss als ausgewaehlt starten' USING ERRCODE = 'TV001'; END IF;
  IF NEW.provider = 'manuell' THEN RAISE EXCEPTION 'Provider manuell nur über Betreiberbestätigung' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER subscriptions_insert_guard BEFORE INSERT ON subscriptions FOR EACH ROW EXECUTE FUNCTION subscriptions_insert_guard();
CREATE TRIGGER subscriptions_guard BEFORE UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION subscriptions_guard();

-- Eingehende Zahlungs-/Vertragsereignisse eines (künftigen) Anbieters: jede Ereignis-ID wird höchstens einmal verarbeitet.
CREATE TABLE billing_events (
  event_id text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 200),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type text NOT NULL,
  result text NOT NULL CHECK (result IN ('angewendet', 'ignoriert')),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, event_id)
);
ALTER TABLE billing_events ENABLE ROW LEVEL SECURITY; ALTER TABLE billing_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON billing_events USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
GRANT SELECT, INSERT ON billing_events TO telvo_app;
GRANT UPDATE (result) ON billing_events TO telvo_app;

-- ── H7 (Assistent): erlaubte Statuswechsel ──────────────────────────
CREATE FUNCTION assistants_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'entwurf'               AND NEW.status = 'bereit')
    OR (OLD.status = 'bereit'                AND NEW.status = 'aktivierung_angefragt')
    OR (OLD.status = 'aktivierung_angefragt' AND NEW.status IN ('aktiv', 'bereit'))
    OR (OLD.status = 'aktiv'                 AND NEW.status = 'pausiert')
    OR (OLD.status = 'pausiert'              AND NEW.status = 'aktiv')) THEN
    RAISE EXCEPTION 'Ungültiger Assistenten-Statuswechsel % -> %', OLD.status, NEW.status USING ERRCODE = 'TV001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistants_guard BEFORE UPDATE ON assistants FOR EACH ROW EXECUTE FUNCTION assistants_guard();

-- ── H6: Veröffentlichte Konfigurationsversionen sind unveränderlich ─
CREATE FUNCTION assistant_configs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'draft' AND coalesce(current_setting('app.erasing', true), '') <> '1' THEN RAISE EXCEPTION 'Veröffentlichte Versionen können nicht gelöscht werden' USING ERRCODE = 'TV001'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.state IN ('veroeffentlicht', 'abgeloest') AND (NEW.model IS DISTINCT FROM OLD.model OR NEW.version IS DISTINCT FROM OLD.version OR NEW.state = 'draft'
       OR (OLD.state = 'abgeloest' AND NEW.state <> 'abgeloest') OR NEW.note IS DISTINCT FROM OLD.note) THEN
    RAISE EXCEPTION 'Veröffentlichte Versionen sind unveränderlich' USING ERRCODE = 'TV001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER assistant_configs_guard BEFORE UPDATE OR DELETE ON assistant_configs FOR EACH ROW EXECUTE FUNCTION assistant_configs_guard();

-- ── H6: Spaltenrechte statt Tabellenrechte für UPDATE; kein DELETE auf Vertrags-/Mandantentabellen ──
REVOKE DELETE ON tenants, subscriptions, activation_requests FROM telvo_app;
-- Mandant löschen nur über die Funktion (zweistufig: erst deletion_requested_at, dann Löschung) – Löschkonzept
CREATE FUNCTION erase_tenant() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_tenant() IS NULL THEN RAISE EXCEPTION 'Mandantenkontext fehlt'; END IF;
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = app_tenant() AND deletion_requested_at IS NOT NULL) THEN RAISE EXCEPTION 'Löschung wurde nicht beantragt' USING ERRCODE = 'TV001'; END IF;
  PERFORM set_config('app.erasing', '1', true);   -- erlaubt nur dieser Funktion die Kaskade über unveränderliche Versionen
  DELETE FROM tenants WHERE id = app_tenant();
END $$;
REVOKE ALL ON FUNCTION erase_tenant() FROM PUBLIC; GRANT EXECUTE ON FUNCTION erase_tenant() TO telvo_app;
CREATE POLICY definer_all ON tenants TO telvo_owner USING (true) WITH CHECK (true);

DO $$
DECLARE r record; cols text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('tenants',            ARRAY['id','created_at','region']),
    ('users',              ARRAY['id','email','created_at']),
    ('sessions',           ARRAY['id','user_id','token_hash','created_at']),
    ('memberships',        ARRAY['tenant_id','user_id','created_at']),
    ('assistants',         ARRAY['id','tenant_id','created_at']),
    ('assistant_configs',  ARRAY['assistant_id','tenant_id','created_by','created_at']),
    ('activation_requests',ARRAY['id','tenant_id','assistant_id','requested_by','created_at']),
    ('subscriptions',      ARRAY['id','tenant_id','created_at']),
    ('email_outbox',       ARRAY['id','stream','template','to_email','user_id','tenant_id','created_at']),
    ('marketing_consents', ARRAY['id','email','purpose','created_at'])) AS v(tbl, immut)
  LOOP
    SELECT string_agg(quote_ident(column_name), ', ') INTO cols FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = r.tbl AND NOT (column_name = ANY (r.immut));
    EXECUTE format('REVOKE UPDATE ON %I FROM telvo_app', r.tbl);
    EXECUTE format('GRANT UPDATE (%s) ON %I TO telvo_app', cols, r.tbl);
  END LOOP;
END $$;

-- ── Einladungen (Teamrollen) ────────────────────────────────────────
CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(email) AND length(email) <= 254),
  role text NOT NULL CHECK (role IN ('admin', 'editor', 'viewer', 'billing')),   -- Inhaber (owner) wird nie eingeladen
  token_hash text NOT NULL UNIQUE,
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invitations_tenant_idx ON invitations (tenant_id);
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY; ALTER TABLE invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invitations USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
CREATE POLICY definer_all ON invitations TO telvo_owner USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON invitations TO telvo_app;
GRANT UPDATE (revoked_at) ON invitations TO telvo_app;

-- Annahme: Der angemeldete Benutzer (app_user) mit bestätigter, zur Einladung passender Adresse wird Mitglied. Läuft als Besitzer, gibt nur Mandant und Rolle zurück.
CREATE FUNCTION accept_invitation(p_token_hash text) RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_inv invitations; v_email text; v_verified timestamptz;
BEGIN
  IF app_user() IS NULL THEN RAISE EXCEPTION 'Benutzerkontext fehlt'; END IF;
  SELECT email, email_verified_at INTO v_email, v_verified FROM users WHERE id = app_user() AND status = 'aktiv';
  IF v_email IS NULL OR v_verified IS NULL THEN RAISE EXCEPTION 'E-Mail nicht bestätigt' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO v_inv FROM invitations i WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() FOR UPDATE;
  IF NOT FOUND OR v_inv.email <> v_email THEN RAISE EXCEPTION 'Einladung ungültig' USING ERRCODE = 'TV002'; END IF;
  IF EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = v_inv.tenant_id AND m.user_id = app_user()) THEN RAISE EXCEPTION 'Bereits Mitglied' USING ERRCODE = 'TV003'; END IF;
  INSERT INTO memberships (tenant_id, user_id, role) VALUES (v_inv.tenant_id, app_user(), v_inv.role);
  UPDATE invitations SET accepted_at = now() WHERE id = v_inv.id;
  RETURN QUERY SELECT v_inv.tenant_id, v_inv.role;
END $$;
REVOKE ALL ON FUNCTION accept_invitation(text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION accept_invitation(text) TO telvo_app;
