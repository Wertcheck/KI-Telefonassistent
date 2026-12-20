-- 0013_platform_clients: Plattformfähigkeit für spätere native Clients (Android/iOS; die Apps selbst gibt es noch nicht).
--  1. Geräte-Sitzungen: sessions.kind = 'device' erhält Gerätedaten, kurzlebiges Zugriffs-Token (access_expires_at) und ein rotierendes Refresh-Token
--     (nur als SHA-256-Hash; bereits rotierte Hashes bleiben für die Wiederverwendungserkennung erhalten).
--  2. Idempotenzschlüssel (Idempotency-Key) für POST/PUT mit Nebenwirkung, 24 h.
--  3. Änderungsfeed: change_counters/change_log (je Mandant monoton, nur Typ/ID/Revision/Zeit – KEINE Inhalte), Trigger auf den fachlichen Tabellen.
--  4. Push-/Ereignisvorbereitung: device_push_tokens (Token verschlüsselt, KEIN Versand), notification_events (Ereignisfeed, Zustellstatus).
--  5. Aufbewahrung (Platzhalter in retention_policies) und platform_housekeeping().
-- Ausführung als telvo_owner. Mandantenbezogene Tabellen: RLS + FORCE (tenant_id = app_tenant()); Gerätetabelle wie sessions nur im Systemkontext.

-- ── 1. Geräte-Sitzungen ────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE sessions
  ADD COLUMN device_name text CHECK (device_name IS NULL OR length(device_name) <= 80),
  ADD COLUMN platform text CHECK (platform IS NULL OR platform IN ('ios', 'android', 'web', 'other')),
  ADD COLUMN app_version text CHECK (app_version IS NULL OR length(app_version) <= 32),
  ADD COLUMN device_hash text CHECK (device_hash IS NULL OR length(device_hash) <= 128),     -- optionale, vom Client gelieferte Gerätekennung (nur gehasht gespeichert)
  ADD COLUMN access_expires_at timestamptz,                                                     -- NULL = Web-Sitzung (Cookie); sonst Ablauf des kurzlebigen Zugriffs-Tokens
  ADD COLUMN refresh_hash text,                                                                 -- SHA-256 des aktuellen Refresh-Tokens
  ADD COLUMN refresh_used text[] NOT NULL DEFAULT '{}';                                         -- bereits rotierte Refresh-Hashes (letzte 20): erneutes Vorlegen = Wiederverwendung = Widerruf
ALTER TABLE sessions ADD CONSTRAINT sessions_device_shape CHECK (kind = 'web' OR (refresh_hash IS NOT NULL AND access_expires_at IS NOT NULL));
CREATE UNIQUE INDEX sessions_refresh_hash_idx ON sessions (refresh_hash) WHERE refresh_hash IS NOT NULL;
CREATE INDEX sessions_refresh_used_idx ON sessions USING gin (refresh_used);
GRANT UPDATE (device_name, platform, app_version, device_hash, access_expires_at, refresh_hash, refresh_used, token_hash) ON sessions TO telvo_app;
-- token_hash war unveränderlich (0003). Geräte-Sitzungen rotieren das Zugriffs-Token mit dem Refresh; Web-Sitzungen bleiben unveränderlich (Trigger).
CREATE FUNCTION sessions_token_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.token_hash IS DISTINCT FROM OLD.token_hash AND OLD.kind <> 'device' THEN RAISE EXCEPTION 'token_hash einer Web-Sitzung ist unveränderlich' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sessions_token_guard BEFORE UPDATE OF token_hash ON sessions FOR EACH ROW EXECUTE FUNCTION sessions_token_guard();

-- ── Push-Geräteregistrierung (nur Struktur; Versand-Treiber „none“) ────────────────────────────────────────────────────────
CREATE TABLE device_push_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,   -- ein Token je Geräte-Sitzung; Abmeldung/Löschung der Sitzung entfernt es
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('apns', 'fcm')),
  token_enc text NOT NULL,                                                      -- AES-256-GCM (TELVO_DATA_KEY): zum Senden im Klartext nötig, deshalb verschlüsselt statt gehasht
  token_hash text NOT NULL,                                                     -- SHA-256: Dublettenprüfung (ein Token gehört höchstens einer Sitzung)
  app_version text CHECK (app_version IS NULL OR length(app_version) <= 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX device_push_tokens_hash_idx ON device_push_tokens (platform, token_hash);
CREATE INDEX device_push_tokens_user_idx ON device_push_tokens (user_id);
ALTER TABLE device_push_tokens ENABLE ROW LEVEL SECURITY;
CREATE POLICY system_scope ON device_push_tokens USING ((SELECT app_system())) WITH CHECK ((SELECT app_system()));
GRANT SELECT, INSERT, UPDATE, DELETE ON device_push_tokens TO telvo_app;

-- ── 2. Idempotenzschlüssel ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE idempotency_keys (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{8,64}$'),
  scope text NOT NULL CHECK (length(scope) <= 120),         -- Methode + Routenmuster
  request_hash text NOT NULL,                               -- SHA-256 über Route + Nutzlast; anderer Inhalt zum selben Schlüssel → 422
  status int,                                               -- NULL = in Bearbeitung
  response jsonb,                                           -- gespeicherte Antwort (Statuscode, Body, ausgewählte Header)
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (tenant_id, user_id, key)
);
CREATE INDEX idempotency_keys_exp_idx ON idempotency_keys (expires_at);

-- ── 3. Änderungsfeed ──────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE change_counters (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  seq bigint NOT NULL DEFAULT 0,                            -- letzter vergebener Cursor des Mandanten
  pruned_seq bigint NOT NULL DEFAULT 0                      -- höchster bereits gelöschter Cursor (Aufbewahrung): ältere Cursor → Vollsync
);
CREATE TABLE change_log (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  type text NOT NULL CHECK (type IN ('assistant', 'assistant_draft', 'assistant_published', 'phone_route', 'subscription', 'provisioning_job', 'call', 'member')),
  entity_id uuid NOT NULL,
  rev bigint,
  op text NOT NULL CHECK (op IN ('create', 'update', 'delete')),
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, seq)
);
CREATE INDEX change_log_at_idx ON change_log (at);

-- ── 4. Ereignisfeed (Push-Vorbereitung) ────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE notification_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('verpasster_anruf', 'neue_zusammenfassung', 'systemmeldung', 'einrichtung_status', 'zahlung')),
  ref_type text NOT NULL CHECK (length(ref_type) <= 40),
  ref_id uuid,
  code text CHECK (code IS NULL OR length(code) <= 60),                                 -- Unterart, z. B. bereit_zur_pruefung; nie Inhalte/Rufnummern
  status text NOT NULL DEFAULT 'offen' CHECK (status IN ('offen', 'zugestellt', 'fehlgeschlagen', 'verworfen')),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX notification_events_tenant_idx ON notification_events (tenant_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['idempotency_keys', 'change_counters', 'change_log', 'notification_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY definer_all ON %I TO telvo_owner USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
CREATE POLICY tenant_isolation ON idempotency_keys USING (tenant_id = (SELECT app_tenant())) WITH CHECK (tenant_id = (SELECT app_tenant()));
CREATE POLICY tenant_isolation ON notification_events USING (tenant_id = (SELECT app_tenant())) WITH CHECK (tenant_id = (SELECT app_tenant()));
CREATE POLICY tenant_read ON change_counters FOR SELECT TO telvo_app USING (tenant_id = (SELECT app_tenant()));
CREATE POLICY tenant_read ON change_log FOR SELECT TO telvo_app USING (tenant_id = (SELECT app_tenant()));
GRANT SELECT, INSERT, UPDATE (status, response), DELETE ON idempotency_keys TO telvo_app;
GRANT SELECT, INSERT, UPDATE (status, delivered_at) ON notification_events TO telvo_app;
GRANT SELECT ON change_counters, change_log TO telvo_app;                 -- schreiben können nur die Trigger (SECURITY DEFINER)

-- Cursor vergeben: Die Zeile in change_counters wird bis zum Ende der Transaktion gesperrt → je Mandant entspricht die Cursor-Reihenfolge der Commit-Reihenfolge
-- (ein Leser, der Cursor N sieht, hat auch alle kleineren gesehen; keine „Lücken-Nachzügler“).
CREATE FUNCTION change_emit(p_tenant uuid, p_type text, p_id uuid, p_rev bigint, p_op text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_seq bigint;
BEGIN
  INSERT INTO change_counters (tenant_id, seq) VALUES (p_tenant, 1) ON CONFLICT (tenant_id) DO UPDATE SET seq = change_counters.seq + 1 RETURNING seq INTO v_seq;
  INSERT INTO change_log (tenant_id, seq, type, entity_id, rev, op) VALUES (p_tenant, v_seq, p_type, p_id, p_rev, p_op);
END $$;
REVOKE ALL ON FUNCTION change_emit(uuid, text, uuid, bigint, text) FROM PUBLIC;

CREATE FUNCTION change_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_op text; v_tenant uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; v_op := 'delete'; ELSE r := NEW; v_op := CASE WHEN TG_OP = 'INSERT' THEN 'create' ELSE 'update' END; END IF;
  v_tenant := r.tenant_id;
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = v_tenant) THEN RETURN NULL; END IF;     -- Kaskade bei Mandantenlöschung: nichts mehr protokollieren
  IF TG_TABLE_NAME = 'assistants' THEN PERFORM change_emit(v_tenant, 'assistant', r.id, NULL, v_op);
  ELSIF TG_TABLE_NAME = 'phone_routes' THEN PERFORM change_emit(v_tenant, 'phone_route', r.id, NULL, v_op);
  ELSIF TG_TABLE_NAME = 'subscriptions' THEN PERFORM change_emit(v_tenant, 'subscription', r.id, NULL, v_op);
  ELSIF TG_TABLE_NAME = 'provisioning_jobs' THEN PERFORM change_emit(v_tenant, 'provisioning_job', r.id, NULL, v_op);
  ELSIF TG_TABLE_NAME = 'calls' THEN PERFORM change_emit(v_tenant, 'call', r.id, NULL, v_op);
  ELSIF TG_TABLE_NAME = 'memberships' THEN PERFORM change_emit(v_tenant, 'member', r.user_id, NULL, v_op);
  ELSIF TG_TABLE_NAME = 'assistant_configs' THEN
    IF TG_OP = 'UPDATE' AND OLD.state = 'draft' AND NEW.state <> 'draft' THEN PERFORM change_emit(v_tenant, 'assistant_draft', NEW.assistant_id, OLD.rev, 'delete'); END IF;
    IF TG_OP = 'DELETE' THEN
      IF OLD.state = 'draft' THEN PERFORM change_emit(v_tenant, 'assistant_draft', OLD.assistant_id, OLD.rev, 'delete'); END IF;
    ELSIF NEW.state = 'draft' THEN PERFORM change_emit(v_tenant, 'assistant_draft', NEW.assistant_id, NEW.rev, v_op);
    ELSIF NEW.state = 'veroeffentlicht' THEN PERFORM change_emit(v_tenant, 'assistant_published', NEW.assistant_id, NEW.version, CASE WHEN TG_OP = 'UPDATE' AND OLD.state = 'draft' THEN 'create' ELSE v_op END);
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER change_capture_assistants AFTER INSERT OR UPDATE OR DELETE ON assistants FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_routes AFTER INSERT OR UPDATE OR DELETE ON phone_routes FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_subscriptions AFTER INSERT OR UPDATE OR DELETE ON subscriptions FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_jobs_ins AFTER INSERT OR DELETE ON provisioning_jobs FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_jobs_upd AFTER UPDATE ON provisioning_jobs FOR EACH ROW WHEN (OLD.stage IS DISTINCT FROM NEW.stage) EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_calls_ins AFTER INSERT ON calls FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_calls_upd AFTER UPDATE ON calls FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_members AFTER INSERT OR UPDATE OR DELETE ON memberships FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_configs_ins AFTER INSERT OR DELETE ON assistant_configs FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE TRIGGER change_capture_configs_upd AFTER UPDATE ON assistant_configs FOR EACH ROW WHEN (OLD.rev IS DISTINCT FROM NEW.rev OR OLD.state IS DISTINCT FROM NEW.state OR OLD.version IS DISTINCT FROM NEW.version) EXECUTE FUNCTION change_capture();

-- Ereignisse aus bestehenden Pfaden (ohne Verhaltensänderung): Einrichtungsstatus und Zahlungsproblem. Keine Inhalte, nur Typ/Unterart/Referenz.
CREATE FUNCTION notification_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = NEW.tenant_id) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'provisioning_jobs' THEN
    IF NEW.stage IN ('awaiting_approval', 'active', 'sandbox_complete', 'failed', 'blocked') THEN
      INSERT INTO notification_events (tenant_id, type, ref_type, ref_id, code) VALUES (NEW.tenant_id, 'einrichtung_status', 'provisioning_job', NEW.id,
        CASE NEW.stage WHEN 'awaiting_approval' THEN 'bereit_zur_pruefung' WHEN 'failed' THEN 'fehlgeschlagen' WHEN 'blocked' THEN 'blockiert' ELSE 'aktiviert' END);
    END IF;
  ELSIF TG_TABLE_NAME = 'subscriptions' THEN
    INSERT INTO notification_events (tenant_id, type, ref_type, ref_id, code) VALUES (NEW.tenant_id, 'zahlung', 'subscription', NEW.id, 'zahlungsproblem');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER notification_capture_jobs AFTER UPDATE ON provisioning_jobs FOR EACH ROW WHEN (OLD.stage IS DISTINCT FROM NEW.stage) EXECUTE FUNCTION notification_capture();
CREATE TRIGGER notification_capture_subs AFTER UPDATE ON subscriptions FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'zahlungsproblem') EXECUTE FUNCTION notification_capture();

-- ── 5. Aufbewahrung (PLATZHALTER, rechtlich/fachlich zu klären) ─────────────────────────────────────────────────────────────
INSERT INTO retention_policies (key, retain_days, basis, legal_note) VALUES
 ('change_log',          30, 'Alter des Eintrags (Änderungsfeed der Clients; ältere Cursor → Vollsync)', 'PLATZHALTER: enthält nur Typ/ID/Revision/Zeit, keine Inhalte; so kurz wie die Offline-Dauer der Clients es verlangt.'),
 ('idempotency_keys',    1,  'Ablauf des Schlüssels (24 Stunden)',                                       'PLATZHALTER: gespeicherte Antworten können Konfigurationsdaten enthalten; so kurz wie möglich.'),
 ('notification_events', 90, 'Alter des Ereignisses',                                                    'PLATZHALTER: Ereignisfeed für Push/Benachrichtigungen; keine Inhalte.');

CREATE FUNCTION platform_prune(p_tenant uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE d int; n_log int := 0; n_idem int := 0; n_ev int := 0;
BEGIN
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'change_log'; d := coalesce(d, 30);
  WITH del AS (DELETE FROM change_log WHERE at < now() - make_interval(days => d) AND (p_tenant IS NULL OR tenant_id = p_tenant) RETURNING tenant_id, seq),
       mx AS (SELECT tenant_id, max(seq) AS m FROM del GROUP BY tenant_id),
       upd AS (UPDATE change_counters c SET pruned_seq = greatest(c.pruned_seq, mx.m) FROM mx WHERE c.tenant_id = mx.tenant_id RETURNING 1)
  SELECT (SELECT count(*) FROM del) INTO n_log;
  DELETE FROM idempotency_keys WHERE expires_at < now() AND (p_tenant IS NULL OR tenant_id = p_tenant); GET DIAGNOSTICS n_idem = ROW_COUNT;
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'notification_events'; d := coalesce(d, 90);
  DELETE FROM notification_events WHERE created_at < now() - make_interval(days => d) AND (p_tenant IS NULL OR tenant_id = p_tenant); GET DIAGNOSTICS n_ev = ROW_COUNT;
  RETURN jsonb_build_object('change_log', n_log, 'idempotency_keys', n_idem, 'notification_events', n_ev);
END $$;
REVOKE ALL ON FUNCTION platform_prune(uuid) FROM PUBLIC;
-- Mandantenseitig (Feed-Abruf): nur der eigene Mandant; global (Worker/Betrieb): alle
CREATE FUNCTION platform_prune_own() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT platform_prune(app_tenant()) WHERE app_tenant() IS NOT NULL $$;
CREATE FUNCTION platform_housekeeping() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT platform_prune(NULL) $$;
REVOKE ALL ON FUNCTION platform_prune_own(), platform_housekeeping() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_prune_own() TO telvo_app;
GRANT EXECUTE ON FUNCTION platform_housekeeping() TO telvo_provisioner, telvo_operator, telvo_app;
