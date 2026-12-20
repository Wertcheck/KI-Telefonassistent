-- 0005: Automatisiertes Onboarding – Provisionierungsaufträge (Zustandsautomat), Ereignisverlauf, Tests, Dokumente,
-- Rufnummern-Pool, Übergabe-Token (Website → Portal) und Abrechnungsintervall.
-- Sicherheitsprinzip: Die Kunden-API (telvo_app) darf Aufträge anlegen und bis zur Kundenfreigabe voranbringen. Die ECHTE Aktivierung
-- (Assistent aktiv, Rufnummer-Route, Mandant aktiv) erledigt ausschließlich operator_activate_job() (nur telvo_operator) und prüft die Voraussetzungen
-- selbst in der Datenbank: Freigabe, bestandener Test, reservierte Pool-Nummer, aktiver nicht simulierter Vertrag.

-- ── Tarife: Intervall und Rabatt (vorläufige Geschäftsvorgabe, Preise noch nicht bestätigt) ──
ALTER TABLE plans ADD COLUMN yearly_discount_pct int NOT NULL DEFAULT 15 CHECK (yearly_discount_pct BETWEEN 0 AND 90),
                  ADD COLUMN price_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE subscriptions ADD COLUMN billing_interval text NOT NULL DEFAULT 'monthly' CHECK (billing_interval IN ('monthly', 'yearly'));
GRANT UPDATE (billing_interval) ON subscriptions TO telvo_app;
-- Vertragsnachweis, den NUR der Betreiber setzt (operator_confirm_subscription bzw. spätere Zahlungsabgleiche mit dem Anbieter). Die Anwendungsrolle kann ihn weder setzen noch ändern;
-- damit genügt eine per SQL gefälschte Abo-Zeile nicht für die Live-Schaltung.
ALTER TABLE subscriptions ADD COLUMN operator_verified_at timestamptz;

-- ── Rufnummern-Pool (vom Betreiber gepflegt; die Kunden-API hat keinen Direktzugriff) ──
CREATE TABLE number_pool (
  did_e164 text PRIMARY KEY CHECK (did_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  provider text NOT NULL CHECK (length(provider) BETWEEN 1 AND 60),
  status text NOT NULL DEFAULT 'frei' CHECK (status IN ('frei', 'reserviert', 'zugewiesen')),
  tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'frei') = (tenant_id IS NULL))
);

-- ── Provisionierungsaufträge ──
CREATE TABLE provisioning_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  config_version int NOT NULL,
  stage text NOT NULL DEFAULT 'submitted' CHECK (stage IN ('submitted', 'validating', 'provisioning', 'testing', 'awaiting_approval', 'activating', 'active', 'sandbox_complete', 'failed', 'blocked', 'canceled')),
  resume_stage text CHECK (resume_stage IN ('validating', 'provisioning', 'testing')),   -- wohin „blocked“ nach Behebung zurückkehrt
  mode text CHECK (mode IN ('sandbox', 'live')),
  attempts int NOT NULL DEFAULT 0,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  error_code text CHECK (length(error_code) <= 60),
  error_message text CHECK (length(error_message) <= 500),
  telephony jsonb NOT NULL DEFAULT '{}',            -- { provider, sandbox, variant, didE164?, forwardingTarget?, providerRef?, note }
  voice_snapshot_sha256 text,                       -- Prüfsumme der an die Voice-Schicht übergebenen Konfiguration
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
-- Pro Assistent höchstens ein offener Auftrag (verhindert doppelte Provisionierung)
CREATE UNIQUE INDEX provisioning_one_open ON provisioning_jobs (assistant_id) WHERE stage NOT IN ('active', 'sandbox_complete', 'canceled');
CREATE INDEX provisioning_due_idx ON provisioning_jobs (next_run_at) WHERE stage IN ('submitted', 'validating', 'provisioning', 'testing', 'blocked', 'activating');
CREATE INDEX provisioning_tenant_idx ON provisioning_jobs (tenant_id, created_at DESC);

CREATE TABLE provisioning_events (               -- sichtbare Status- und Fehlerhistorie (append-only)
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES provisioning_jobs(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  stage text NOT NULL,
  level text NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  code text CHECK (length(code) <= 60),
  message text NOT NULL CHECK (length(message) <= 500)
);
CREATE INDEX provisioning_events_job_idx ON provisioning_events (job_id, id);

CREATE TABLE provisioning_tests (                -- Testergebnisse; simulierte Tests sind als solche markiert und können nie „echt“ sein
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES provisioning_jobs(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('selbsttest', 'testgespraech_simuliert', 'testanruf_echt')),
  ok boolean NOT NULL,
  simulated boolean NOT NULL,
  summary jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'testanruf_echt' OR NOT simulated)
);
CREATE INDEX provisioning_tests_job_idx ON provisioning_tests (job_id, created_at);

-- ── Dokumente für die Wissensbasis ──
CREATE TABLE assistant_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  ext text NOT NULL CHECK (ext IN ('pdf', 'txt', 'md', 'docx', 'csv')),
  size_bytes int NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 text NOT NULL,
  content bytea NOT NULL,
  status text NOT NULL DEFAULT 'eingegangen' CHECK (status IN ('eingegangen', 'verarbeitet', 'ohne_textauszug', 'abgelehnt')),
  text_chars int,
  note text CHECK (length(note) <= 300),
  uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (assistant_id, sha256)
);

-- ── Übergabe aus dem Einrichtungsassistenten der Website (vor der Registrierung) ──
CREATE TABLE onboarding_handovers (
  token_hash text PRIMARY KEY,                    -- nur der Hash; das Token kennt allein der Browser des Kunden
  model jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

-- ── Row Level Security ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['provisioning_jobs', 'provisioning_events', 'provisioning_tests', 'assistant_documents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
    EXECUTE format('CREATE POLICY definer_all ON %I TO telvo_owner USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON provisioning_events, provisioning_tests TO telvo_app;
GRANT SELECT, INSERT, DELETE ON assistant_documents TO telvo_app;
GRANT UPDATE (status, text_chars, note) ON assistant_documents TO telvo_app;
GRANT SELECT, INSERT ON provisioning_jobs TO telvo_app;
GRANT UPDATE (stage, resume_stage, mode, attempts, next_run_at, locked_until, error_code, error_message, telephony, voice_snapshot_sha256, approved_by, approved_at, updated_at, finished_at) ON provisioning_jobs TO telvo_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO telvo_app;

-- ── Zustandsautomat (von der Datenbank erzwungen, unabhängig vom Anwendungscode) ──
CREATE FUNCTION provisioning_jobs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.stage <> 'submitted' AND current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'Auftrag muss als submitted starten' USING ERRCODE = 'TV001'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.stage IN ('active', 'sandbox_complete', 'canceled') AND NEW.stage <> OLD.stage THEN RAISE EXCEPTION 'Auftrag ist abgeschlossen' USING ERRCODE = 'TV001'; END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.assistant_id <> OLD.assistant_id OR NEW.config_version <> OLD.config_version THEN RAISE EXCEPTION 'Auftragsbezug ist unveränderlich' USING ERRCODE = 'TV001'; END IF;
  IF NEW.stage <> OLD.stage THEN
    ok := CASE OLD.stage
      WHEN 'submitted'         THEN NEW.stage IN ('validating', 'canceled')
      WHEN 'validating'        THEN NEW.stage IN ('provisioning', 'failed', 'blocked', 'canceled', 'submitted')
      WHEN 'provisioning'      THEN NEW.stage IN ('testing', 'failed', 'blocked', 'canceled')
      WHEN 'testing'           THEN NEW.stage IN ('awaiting_approval', 'failed', 'blocked', 'canceled', 'provisioning')
      WHEN 'awaiting_approval' THEN NEW.stage IN ('activating', 'sandbox_complete', 'canceled', 'testing')
      WHEN 'activating'        THEN NEW.stage IN ('active', 'failed', 'canceled')
      WHEN 'blocked'           THEN NEW.stage IN ('validating', 'provisioning', 'testing', 'canceled')
      WHEN 'failed'            THEN NEW.stage IN ('submitted', 'canceled')
      ELSE false END;
    IF NOT ok THEN RAISE EXCEPTION 'Ungültiger Auftragswechsel % -> %', OLD.stage, NEW.stage USING ERRCODE = 'TV001'; END IF;
    IF NEW.stage IN ('activating', 'sandbox_complete') AND current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'Freigabe nur über approve_provisioning()' USING ERRCODE = 'TV001'; END IF;
    IF NEW.stage = 'active' AND current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'Aktivierung nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
    IF NEW.stage IN ('activating', 'sandbox_complete') AND (NEW.approved_at IS NULL OR NEW.approved_by IS NULL) THEN RAISE EXCEPTION 'Ohne Kundenfreigabe nicht möglich' USING ERRCODE = 'TV001'; END IF;
    IF NEW.stage = 'activating' AND NEW.mode IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'Aktivierung nur im Live-Modus' USING ERRCODE = 'TV001'; END IF;
    IF NEW.stage = 'sandbox_complete' AND NEW.mode IS DISTINCT FROM 'sandbox' THEN RAISE EXCEPTION 'Sandbox-Abschluss nur im Sandbox-Modus' USING ERRCODE = 'TV001'; END IF;
    IF NEW.stage = 'awaiting_approval' THEN NEW.approved_at := NULL; NEW.approved_by := NULL; END IF;   -- jede erneute Prüfung verlangt eine neue Freigabe
    IF NEW.stage IN ('active', 'sandbox_complete', 'canceled') THEN NEW.finished_at := now(); END IF;
  END IF;
  IF current_user <> 'telvo_owner' AND (NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.approved_by IS DISTINCT FROM OLD.approved_by) AND NOT (NEW.approved_at IS NULL AND NEW.approved_by IS NULL) THEN RAISE EXCEPTION 'Freigabe nur über approve_provisioning()' USING ERRCODE = 'TV001'; END IF;
  IF current_user <> 'telvo_owner' AND NEW.mode IS DISTINCT FROM OLD.mode AND OLD.stage NOT IN ('submitted', 'validating', 'provisioning', 'testing', 'blocked') THEN RAISE EXCEPTION 'Modus ist nach der Prüfung unveränderlich' USING ERRCODE = 'TV001'; END IF;
  IF (NEW.approved_at IS DISTINCT FROM OLD.approved_at OR NEW.approved_by IS DISTINCT FROM OLD.approved_by) AND OLD.approved_at IS NOT NULL AND NEW.stage = OLD.stage THEN
    RAISE EXCEPTION 'Freigabe ist unveränderlich' USING ERRCODE = 'TV001'; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER provisioning_jobs_guard BEFORE INSERT OR UPDATE ON provisioning_jobs FOR EACH ROW EXECUTE FUNCTION provisioning_jobs_guard();

-- Ereignisse und Tests sind unveränderlich (kein UPDATE/DELETE-Recht für telvo_app; Löschung nur mit dem Mandanten per Cascade).

-- ── Hilfsfunktionen für die Kunden-API / den Worker (telvo_app) ──
-- Auftrag für den Worker beanspruchen (Lease, SKIP LOCKED); liefert nur IDs.
CREATE FUNCTION claim_provisioning_job() RETURNS TABLE (job_id uuid, tenant_id uuid, stage text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs;
BEGIN
  IF session_user = 'telvo_app' AND app_tenant() IS NOT NULL THEN RETURN; END IF;   -- nur der Worker (ohne Mandantenkontext); aus einem Kundenkontext werden keine fremden Aufträge sichtbar
  SELECT * INTO j FROM provisioning_jobs p WHERE p.stage IN ('submitted', 'validating', 'provisioning', 'testing', 'blocked')
     AND p.next_run_at <= now() AND (p.locked_until IS NULL OR p.locked_until < now()) ORDER BY p.next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE provisioning_jobs SET locked_until = now() + interval '5 minutes' WHERE id = j.id;
  job_id := j.id; tenant_id := j.tenant_id; stage := j.stage; RETURN NEXT;
END $$;

-- Pool-Nummer für den aktuellen Mandanten reservieren (idempotent: bestehende Reservierung wird wiederverwendet)
CREATE FUNCTION claim_pool_number() RETURNS TABLE (did_e164 text, provider text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r number_pool;
BEGIN
  IF app_tenant() IS NULL THEN RAISE EXCEPTION 'Kein Mandantenkontext' USING ERRCODE = 'TV001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM provisioning_jobs WHERE tenant_id = app_tenant() AND stage IN ('validating', 'provisioning', 'testing', 'blocked', 'awaiting_approval', 'activating')) THEN RETURN; END IF;   -- Reservierung nur für einen laufenden Auftrag
  SELECT * INTO r FROM number_pool WHERE tenant_id = app_tenant() ORDER BY created_at LIMIT 1;
  IF NOT FOUND THEN
    SELECT * INTO r FROM number_pool WHERE status = 'frei' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN RETURN; END IF;
    UPDATE number_pool SET status = 'reserviert', tenant_id = app_tenant() WHERE number_pool.did_e164 = r.did_e164;
  END IF;
  did_e164 := r.did_e164; provider := r.provider; RETURN NEXT;
END $$;

-- Auftrag abbrechen (Kunde oder Betreiber): Assistent zurück auf „bereit“, Reservierung freigeben
CREATE FUNCTION cancel_provisioning(p_tenant uuid, p_job uuid, p_actor text, p_note text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs;
BEGIN
  IF session_user = 'telvo_app' AND p_tenant IS DISTINCT FROM app_tenant() THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;   -- die Anwendungsrolle darf nur im eigenen Mandantenkontext abbrechen
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO j FROM provisioning_jobs WHERE id = p_job AND tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  IF j.stage IN ('active', 'sandbox_complete', 'canceled') THEN RAISE EXCEPTION 'Auftrag ist bereits abgeschlossen' USING ERRCODE = 'TV001'; END IF;
  UPDATE provisioning_jobs SET stage = 'canceled', error_code = NULL, error_message = NULL, locked_until = NULL WHERE id = p_job;
  UPDATE assistants SET status = 'bereit', updated_at = now() WHERE id = j.assistant_id AND status = 'aktivierung_angefragt';
  UPDATE activation_requests SET status = 'abgelehnt' WHERE assistant_id = j.assistant_id AND status IN ('angefragt', 'in_bearbeitung');
  UPDATE number_pool SET status = 'frei', tenant_id = NULL WHERE tenant_id = p_tenant AND status = 'reserviert';
  INSERT INTO provisioning_events (tenant_id, job_id, stage, level, code, message) VALUES (p_tenant, p_job, 'canceled', 'info', 'abgebrochen', coalesce(nullif(left(p_note, 300), ''), 'Einrichtung abgebrochen.'));
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'einrichtung.abgebrochen', jsonb_build_object('job', p_job));
  RETURN 'canceled';
END $$;
REVOKE ALL ON FUNCTION cancel_provisioning(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_provisioning_job(), claim_pool_number(), cancel_provisioning(uuid, uuid, text, text) TO telvo_app;
REVOKE ALL ON FUNCTION claim_provisioning_job(), claim_pool_number() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_provisioning_job() TO telvo_operator;

-- Übergabe-Token (Website → Portal): anonym anlegbar, einmalig einlösbar, 2 Stunden gültig, global begrenzt
CREATE FUNCTION create_handover(p_hash text, p_model jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM onboarding_handovers WHERE expires_at < now() OR consumed_at IS NOT NULL;
  IF (SELECT count(*) FROM onboarding_handovers) >= 5000 THEN RETURN false; END IF;
  INSERT INTO onboarding_handovers (token_hash, model, expires_at) VALUES (p_hash, p_model, now() + interval '2 hours');
  RETURN true;
END $$;
CREATE FUNCTION consume_handover(p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m jsonb;
BEGIN
  UPDATE onboarding_handovers h SET consumed_at = now(), model = '{}' FROM (SELECT token_hash, model FROM onboarding_handovers WHERE token_hash = p_hash AND consumed_at IS NULL AND expires_at > now() FOR UPDATE) o WHERE h.token_hash = o.token_hash RETURNING o.model INTO m;
  RETURN m;
END $$;
REVOKE ALL ON FUNCTION create_handover(text, jsonb), consume_handover(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_handover(text, jsonb), consume_handover(text) TO telvo_app;

-- ── Betreiberfunktionen (nur telvo_operator) ──
CREATE FUNCTION operator_pool_add(p_did text, p_provider text, p_actor text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO number_pool (did_e164, provider) VALUES (p_did, p_provider) ON CONFLICT DO NOTHING;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'pool.nummer_hinzugefuegt', jsonb_build_object('did', p_did, 'provider', p_provider));
END $$;
CREATE FUNCTION operator_pool_list() RETURNS TABLE (did_e164 text, provider text, status text, tenant_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT did_e164, provider, status, tenant_id FROM number_pool ORDER BY created_at $$;

CREATE FUNCTION operator_jobs() RETURNS TABLE (job_id uuid, tenant_id uuid, tenant_name text, assistant_id uuid, stage text, mode text, attempts int, error_code text, error_message text, updated_at timestamptz)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT j.id, j.tenant_id, t.name, j.assistant_id, j.stage, j.mode, j.attempts, j.error_code, j.error_message, j.updated_at FROM provisioning_jobs j JOIN tenants t ON t.id = j.tenant_id
     WHERE j.stage NOT IN ('active', 'sandbox_complete', 'canceled') ORDER BY j.updated_at DESC LIMIT 200 $$;

CREATE FUNCTION operator_job_events(p_job uuid) RETURNS TABLE (at timestamptz, stage text, level text, code text, message text) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT at, stage, level, code, message FROM provisioning_events WHERE job_id = p_job ORDER BY id DESC LIMIT 100 $$;

-- Fehlgeschlagenen/blockierten Auftrag erneut anstoßen
CREATE FUNCTION operator_job_retry(p_job uuid, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs;
BEGIN
  SELECT * INTO j FROM provisioning_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  PERFORM set_config('app.tenant_id', j.tenant_id::text, true);
  IF j.stage = 'failed' THEN UPDATE provisioning_jobs SET stage = 'submitted', attempts = 0, error_code = NULL, error_message = NULL, next_run_at = now(), locked_until = NULL WHERE id = p_job;
  ELSIF j.stage = 'blocked' THEN UPDATE provisioning_jobs SET stage = coalesce(resume_stage, 'validating'), next_run_at = now(), locked_until = NULL WHERE id = p_job;
  ELSE RAISE EXCEPTION 'Wiederholung nur bei failed/blocked (Status %)', j.stage USING ERRCODE = 'TV001'; END IF;
  INSERT INTO provisioning_events (tenant_id, job_id, stage, level, code, message) VALUES (j.tenant_id, p_job, 'submitted', 'info', 'betreiber_wiederholung', 'Der Betreiber hat die Einrichtung erneut angestoßen.');
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'auftrag.wiederholt', jsonb_build_object('job', p_job, 'tenant', j.tenant_id));
  RETURN 'ok';
END $$;
CREATE FUNCTION operator_job_cancel(p_job uuid, p_note text, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t uuid;
BEGIN
  SELECT tenant_id INTO t FROM provisioning_jobs WHERE id = p_job;
  IF t IS NULL THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'auftrag.abgebrochen', jsonb_build_object('job', p_job, 'tenant', t));
  RETURN cancel_provisioning(t, p_job, p_actor, p_note);
END $$;

-- Nächsten freigegebenen Live-Auftrag für die Aktivierung beanspruchen (Betreiber-Worker)
CREATE FUNCTION claim_activation_job() RETURNS TABLE (job_id uuid, tenant_id uuid, assistant_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs;
BEGIN
  SELECT * INTO j FROM provisioning_jobs p WHERE p.stage = 'activating' AND p.next_run_at <= now() AND (p.locked_until IS NULL OR p.locked_until < now()) ORDER BY p.next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE provisioning_jobs SET locked_until = now() + interval '5 minutes' WHERE id = j.id;
  job_id := j.id; tenant_id := j.tenant_id; assistant_id := j.assistant_id; RETURN NEXT;
END $$;

-- Aktivierung (einzige Stelle, die einen Assistenten über den Auftrag live schaltet). Alle Voraussetzungen werden HIER geprüft.
CREATE FUNCTION operator_activate_job(p_job uuid, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs; a assistants; m jsonb; s subscriptions; np number_pool;
BEGIN
  SELECT * INTO j FROM provisioning_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  PERFORM set_config('app.tenant_id', j.tenant_id::text, true);
  IF j.stage <> 'activating' OR j.mode IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'Auftrag nicht aktivierbar (Status %, Modus %)', j.stage, j.mode USING ERRCODE = 'TV001'; END IF;
  IF j.approved_at IS NULL OR j.approved_by IS NULL THEN RAISE EXCEPTION 'Kundenfreigabe fehlt' USING ERRCODE = 'TV001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM provisioning_tests WHERE job_id = p_job AND ok) THEN RAISE EXCEPTION 'Kein bestandener Test' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO s FROM subscriptions WHERE tenant_id = j.tenant_id;
  IF NOT FOUND OR s.status <> 'aktiv' OR s.simulated OR s.provider NOT IN ('checkout', 'manuell') THEN RAISE EXCEPTION 'Kein aktiver, nicht simulierter Vertrag' USING ERRCODE = 'TV003'; END IF;
  IF s.operator_verified_at IS NULL THEN RAISE EXCEPTION 'Vertrag vom Betreiber noch nicht bestätigt' USING ERRCODE = 'TV003'; END IF;
  SELECT * INTO np FROM number_pool WHERE tenant_id = j.tenant_id AND status IN ('reserviert', 'zugewiesen') ORDER BY created_at LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Keine reservierte Rufnummer' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO a FROM assistants WHERE id = j.assistant_id FOR UPDATE;
  IF a.status <> 'aktivierung_angefragt' THEN RAISE EXCEPTION 'Assistent nicht im Status Aktivierung angefragt (%)', a.status USING ERRCODE = 'TV001'; END IF;
  SELECT model INTO m FROM assistant_configs WHERE assistant_id = j.assistant_id AND version = j.config_version AND state IN ('veroeffentlicht', 'abgeloest');
  IF m IS NULL OR a.active_version IS DISTINCT FROM j.config_version THEN RAISE EXCEPTION 'Veröffentlichte Version stimmt nicht mit dem Auftrag überein' USING ERRCODE = 'TV001'; END IF;
  UPDATE number_pool SET status = 'zugewiesen' WHERE did_e164 = np.did_e164;
  INSERT INTO phone_routes (tenant_id, did_e164, provider, status) VALUES (j.tenant_id, np.did_e164, np.provider, 'aktiv') ON CONFLICT (did_e164) DO UPDATE SET status = 'aktiv' WHERE phone_routes.tenant_id = j.tenant_id;
  IF NOT EXISTS (SELECT 1 FROM phone_routes WHERE did_e164 = np.did_e164 AND tenant_id = j.tenant_id AND status = 'aktiv') THEN RAISE EXCEPTION 'Rufnummer ist bereits anderweitig belegt' USING ERRCODE = 'TV001'; END IF;
  INSERT INTO tenant_config (tenant_id, version, model) SELECT j.tenant_id, coalesce(max(version), 0) + 1, m FROM tenant_config;
  UPDATE assistants SET status = 'aktiv', updated_at = now() WHERE id = j.assistant_id;
  UPDATE activation_requests SET status = 'aktiviert' WHERE assistant_id = j.assistant_id AND status IN ('angefragt', 'in_bearbeitung');
  UPDATE tenants SET status = 'aktiv' WHERE id = j.tenant_id;
  UPDATE provisioning_jobs SET stage = 'active', error_code = NULL, error_message = NULL, locked_until = NULL WHERE id = p_job;
  INSERT INTO provisioning_events (tenant_id, job_id, stage, level, code, message) VALUES (j.tenant_id, p_job, 'active', 'info', 'aktiviert', 'Der Assistent ist aktiviert und nimmt Anrufe an.');
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (j.tenant_id, p_actor, 'assistent.aktiviert', jsonb_build_object('assistant', j.assistant_id, 'version', j.config_version, 'job', p_job));
  RETURN 'active';
END $$;

-- Fehlschlag der Aktivierung protokollieren (ohne Zustandswechsel außer failed)
CREATE FUNCTION operator_job_fail(p_job uuid, p_code text, p_message text, p_actor text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs;
BEGIN
  SELECT * INTO j FROM provisioning_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('app.tenant_id', j.tenant_id::text, true);
  IF p_code = 'wartet_auf_vertrag' THEN
    UPDATE provisioning_jobs SET error_code = 'wartet_auf_vertrag', error_message = left(p_message, 500), locked_until = NULL, next_run_at = now() + interval '1 minute' WHERE id = p_job;
    IF NOT EXISTS (SELECT 1 FROM provisioning_events WHERE job_id = p_job AND code = 'wartet_auf_vertrag' AND at > now() - interval '1 hour') THEN
      INSERT INTO provisioning_events (tenant_id, job_id, stage, level, code, message) VALUES (j.tenant_id, p_job, 'activating', 'info', 'wartet_auf_vertrag', left(p_message, 500));
    END IF;
    RETURN;
  END IF;
  UPDATE provisioning_jobs SET attempts = attempts + 1, error_code = left(p_code, 60), error_message = left(p_message, 500), locked_until = NULL,
    next_run_at = now() + (interval '1 minute' * power(2, least(attempts, 6))::int),
    stage = CASE WHEN attempts + 1 >= 5 AND stage = 'activating' THEN 'failed' ELSE stage END WHERE id = p_job;
  INSERT INTO provisioning_events (tenant_id, job_id, stage, level, code, message) VALUES (j.tenant_id, p_job, 'activating', 'error', left(p_code, 60), left(p_message, 500));
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['operator_pool_add(text,text,text)', 'operator_pool_list()', 'operator_jobs()', 'operator_job_events(uuid)', 'operator_job_retry(uuid,text)', 'operator_job_cancel(uuid,text,text)',
                           'claim_activation_job()', 'operator_activate_job(uuid,text)', 'operator_job_fail(uuid,text,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO telvo_operator', f);
  END LOOP;
END $$;

-- Es gibt genau EINEN Aktivierungsweg (operator_activate_job). Die bisherigen manuellen Einzelfunktionen entfallen.
DROP FUNCTION operator_activate_assistant(uuid, uuid, text);
DROP FUNCTION operator_reject_activation(uuid, uuid, text, text);

-- Vollständigere Mandantenlöschung (nach Karenz): auch Konten, die nur zu diesem Mandanten gehören (Sitzungen, Tokens, Einladungen per Cascade),
-- und die Mail-Outbox dieser Konten/des Mandanten. Bewusst BEHALTEN: marketing_consents (Einwilligungsnachweis; Aufbewahrungsdauer ist rechtlich zu klären)
-- und das Betreiberprotokoll (Löschnachweis).
CREATE OR REPLACE FUNCTION operator_erase_tenant(p_tenant uuid, p_actor text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_req timestamptz; v_users uuid[]; v_emails text[];
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT deletion_requested_at INTO v_req FROM tenants WHERE id = p_tenant;
  IF v_req IS NULL THEN RAISE EXCEPTION 'Löschung wurde nicht beantragt' USING ERRCODE = 'TV001'; END IF;
  IF v_req > now() - interval '14 days' THEN RAISE EXCEPTION 'Karenzfrist (14 Tage) läuft noch bis %', v_req + interval '14 days' USING ERRCODE = 'TV001'; END IF;
  SELECT coalesce(array_agg(m.user_id), '{}') INTO v_users FROM memberships m WHERE m.tenant_id = p_tenant
     AND NOT EXISTS (SELECT 1 FROM memberships m2 WHERE m2.user_id = m.user_id AND m2.tenant_id <> p_tenant);
  SELECT coalesce(array_agg(email), '{}') INTO v_emails FROM users WHERE id = ANY (v_users);
  PERFORM set_config('app.erasing', '1', true);
  DELETE FROM email_outbox WHERE tenant_id = p_tenant OR user_id = ANY (v_users) OR (stream = 'transactional' AND lower(to_email) = ANY (v_emails));
  UPDATE number_pool SET status = 'frei', tenant_id = NULL WHERE tenant_id = p_tenant;   -- Rufnummer zurück in den Pool (Sperrfrist beim Anbieter beachten)
  DELETE FROM tenants WHERE id = p_tenant;
  DELETE FROM users WHERE id = ANY (v_users);
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'mandant.geloescht', jsonb_build_object('tenant', p_tenant, 'beantragt', v_req, 'konten', coalesce(array_length(v_users, 1), 0)));
END $$;

-- Kundenfreigabe: einziger Weg zu „activating“/„sandbox_complete“ für die Anwendungsrolle (prüft Mandant, Rolle, Zustand, Version, Test).
CREATE FUNCTION approve_provisioning(p_job uuid, p_user uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs; a assistants; nxt text;
BEGIN
  IF app_tenant() IS NULL THEN RAISE EXCEPTION 'Kein Mandantenkontext' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO j FROM provisioning_jobs WHERE id = p_job AND tenant_id = app_tenant() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  IF j.stage <> 'awaiting_approval' THEN RAISE EXCEPTION 'Keine Einrichtung zur Freigabe' USING ERRCODE = 'TV001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM memberships WHERE tenant_id = j.tenant_id AND user_id = p_user AND role IN ('owner', 'admin')) THEN RAISE EXCEPTION 'Keine Berechtigung zur Freigabe' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO a FROM assistants WHERE id = j.assistant_id FOR UPDATE;
  IF a.active_version IS DISTINCT FROM j.config_version THEN RAISE EXCEPTION 'Konfiguration veraltet' USING ERRCODE = 'TV004'; END IF;
  IF NOT EXISTS (SELECT 1 FROM provisioning_tests WHERE job_id = p_job AND ok) THEN RAISE EXCEPTION 'Kein bestandener Test' USING ERRCODE = 'TV005'; END IF;
  nxt := CASE WHEN j.mode = 'live' THEN 'activating' ELSE 'sandbox_complete' END;
  UPDATE provisioning_jobs SET approved_at = now(), approved_by = p_user, stage = nxt, next_run_at = now(), locked_until = NULL WHERE id = p_job;
  IF nxt = 'sandbox_complete' THEN   -- Testbetrieb endet ehrlich: nichts wird aktiv, der Assistent ist wieder „bereit“
    UPDATE assistants SET status = 'bereit', updated_at = now() WHERE id = j.assistant_id AND status = 'aktivierung_angefragt';
    UPDATE activation_requests SET status = 'abgelehnt' WHERE assistant_id = j.assistant_id AND status IN ('angefragt', 'in_bearbeitung');
    UPDATE number_pool SET status = 'frei', tenant_id = NULL WHERE tenant_id = j.tenant_id AND status = 'reserviert';
  END IF;
  RETURN nxt;
END $$;
REVOKE ALL ON FUNCTION approve_provisioning(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION approve_provisioning(uuid, uuid) TO telvo_app;

CREATE OR REPLACE FUNCTION operator_confirm_subscription(p_tenant uuid, p_actor text) RETURNS TABLE (plan_id text, status text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s subscriptions;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO s FROM subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Kein Abonnement' USING ERRCODE = 'TV002'; END IF;
  IF s.status = 'ausgewaehlt' THEN
    UPDATE subscriptions SET status = 'aktiv', provider = 'manuell', simulated = false, period_start = now(), period_end = now() + interval '1 month', operator_verified_at = now() WHERE id = s.id;
  ELSIF s.status = 'aktiv' AND NOT s.simulated AND s.provider IN ('checkout', 'manuell') AND s.operator_verified_at IS NULL THEN   -- Zahlung per Anbieter eingegangen: Betreiber bestätigt nach Abgleich
    UPDATE subscriptions SET operator_verified_at = now() WHERE id = s.id;
  ELSE RAISE EXCEPTION 'Abonnement kann nicht bestätigt werden (Status %)', s.status USING ERRCODE = 'TV001'; END IF;
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'abo.vertrag_bestaetigt', jsonb_build_object('plan', s.plan_id));
  RETURN QUERY SELECT s.plan_id, 'aktiv'::text;
END $$;
