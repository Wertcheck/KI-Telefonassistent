-- 0008: Telefonie (Rufnummern-Pool mit Quarantäne/Sperre, Deprovisionierung, Provider-Ereignisse mit Retry/Dead-Letter, Routing-Zustand)
--       und E-Mail (Bounce/Beschwerde, Unterdrückungsliste, Idempotenz, Dead-Letter-Sicht für den Betreiber).
-- Prinzip wie 0004/0005: Die Kunden-API (telvo_app) hat auf die neuen Telefonie-Tabellen KEINEN Direktzugriff (RLS ohne App-Policy); sie nutzt nur enge
-- SECURITY-DEFINER-Funktionen. Betreiberfunktionen (operator_*) sind ausschließlich telvo_operator zugänglich.

-- ═══════════════════════ Rufnummern-Pool ═══════════════════════
-- Neue Zustände: quarantaene (genutzte Nummer ruht, bevor sie neu vergeben wird) und gesperrt (Betreiber hat die Nummer angehalten).
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'number_pool'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%frei%' LOOP
    EXECUTE format('ALTER TABLE number_pool DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE number_pool
  ADD COLUMN available_after timestamptz,
  ADD COLUMN note text CHECK (length(note) <= 300),
  ADD COLUMN status_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN released_count int NOT NULL DEFAULT 0;
ALTER TABLE number_pool ADD CONSTRAINT number_pool_status_check CHECK (status IN ('frei', 'reserviert', 'zugewiesen', 'quarantaene', 'gesperrt'));
ALTER TABLE number_pool ADD CONSTRAINT number_pool_tenant_check CHECK ((status IN ('reserviert', 'zugewiesen')) = (tenant_id IS NOT NULL));

-- Einstellungen und Routing-Zustand (genau eine Zeile; nur über Funktionen erreichbar)
CREATE TABLE telephony_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  quarantine_days int NOT NULL DEFAULT 30 CHECK (quarantine_days BETWEEN 0 AND 365),          -- Ruhezeit nach Mandantenlöschung/Kündigung (Geschäftsvorgabe, vorläufig)
  low_stock_threshold int NOT NULL DEFAULT 3 CHECK (low_stock_threshold BETWEEN 0 AND 1000),   -- Warnung bei weniger freien Nummern
  low_alert_sent_at timestamptz,
  routing_state text NOT NULL DEFAULT 'unknown' CHECK (routing_state IN ('ok', 'degraded', 'unreachable', 'unknown')),
  routing_detail text CHECK (length(routing_detail) <= 300),
  routing_checked_at timestamptz
);
INSERT INTO telephony_settings DEFAULT VALUES;

-- Provider-Ereignisse (generischer, signierter Webhook): Eingang, Wiederholung, Dead-Letter
CREATE TABLE telephony_events (
  id bigserial PRIMARY KEY,
  event_id text NOT NULL UNIQUE CHECK (length(event_id) BETWEEN 1 AND 100),        -- vom Anbieter vergeben: Replay-/Duplikatschutz
  type text NOT NULL CHECK (length(type) BETWEEN 1 AND 60),
  did text CHECK (did ~ '^\+[1-9][0-9]{6,14}$'),
  call_ref text CHECK (length(call_ref) <= 100),
  payload jsonb NOT NULL DEFAULT '{}',                                              -- nur normalisierte Felder, keine Anruferrufnummern
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed', 'dead')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  error text CHECK (length(error) <= 300),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX telephony_events_due_idx ON telephony_events (next_attempt_at) WHERE status IN ('received', 'failed');
CREATE INDEX telephony_events_status_idx ON telephony_events (status, received_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['telephony_settings', 'telephony_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY definer_all ON %I TO telvo_owner USING (true) WITH CHECK (true)', t);   -- keine Policy für telvo_app: nur über Funktionen
  END LOOP;
END $$;

-- Freigabe einer Nummer, die ein Kunde tatsächlich genutzt hat („zugewiesen“), führt IMMER in die Quarantäne – unabhängig davon, welche Funktion sie freigibt
-- (Mandantenlöschung, Kündigung, Betreiber). Eine nur reservierte, nie geschaltete Nummer wird sofort wieder frei.
CREATE FUNCTION number_pool_transition() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q int;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN NEW.status_changed_at := now(); END IF;
  IF OLD.status = 'zugewiesen' AND NEW.status = 'frei' THEN
    SELECT quarantine_days INTO q FROM telephony_settings;
    NEW.status := 'quarantaene'; NEW.available_after := now() + make_interval(days => coalesce(q, 30)); NEW.released_count := OLD.released_count + 1; NEW.tenant_id := NULL;
  ELSIF NEW.status = 'frei' THEN
    NEW.available_after := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER number_pool_transition BEFORE UPDATE ON number_pool FOR EACH ROW EXECUTE FUNCTION number_pool_transition();

-- Ruhezeit/Sperre abgelaufen → wieder frei (läuft periodisch im Dienst und über das Betreiber-Werkzeug)
CREATE FUNCTION pool_release_due() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  UPDATE number_pool SET status = 'frei', note = NULL WHERE status IN ('quarantaene', 'gesperrt') AND available_after IS NOT NULL AND available_after <= now();
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

-- Warnung bei niedrigem Bestand: liefert höchstens einmal je 24 h eine Zeile (und merkt sich das), sonst nichts
CREATE FUNCTION pool_alert_due() RETURNS TABLE (free_count int, threshold int) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s telephony_settings; f int;
BEGIN
  SELECT * INTO s FROM telephony_settings FOR UPDATE;
  SELECT count(*)::int INTO f FROM number_pool WHERE status = 'frei';
  IF f < s.low_stock_threshold AND (s.low_alert_sent_at IS NULL OR s.low_alert_sent_at < now() - interval '24 hours') THEN
    UPDATE telephony_settings SET low_alert_sent_at = now();
    free_count := f; threshold := s.low_stock_threshold; RETURN NEXT;
  END IF;
END $$;

CREATE FUNCTION telephony_routing_set(p_state text, p_detail text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ UPDATE telephony_settings SET routing_state = p_state, routing_detail = left(p_detail, 300), routing_checked_at = now() $$;
CREATE FUNCTION telephony_routing_get() RETURNS TABLE (state text, detail text, checked_at timestamptz) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT routing_state, routing_detail, routing_checked_at FROM telephony_settings $$;

-- ── Deprovisionierung ──
-- Gibt die Telefonie eines Mandanten frei: Routen stoppen (Anrufe werden abgewiesen); mit p_release zusätzlich Routen löschen und Pool-Nummer zurückgeben
-- (genutzte Nummern → Quarantäne, siehe Trigger). Idempotent. Aufrufer: Trigger unten und operator_pool_return(). Nicht für telvo_app ausführbar.
CREATE FUNCTION telephony_deprovision(p_tenant uuid, p_reason text, p_release boolean) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int := 0; r int;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  UPDATE phone_routes SET status = 'pausiert' WHERE tenant_id = p_tenant AND status <> 'pausiert';
  GET DIAGNOSTICS r = ROW_COUNT; n := n + r;
  IF p_release THEN
    DELETE FROM phone_routes WHERE tenant_id = p_tenant;
    UPDATE number_pool SET status = 'frei', tenant_id = NULL WHERE tenant_id = p_tenant;
    GET DIAGNOSTICS r = ROW_COUNT; n := n + r;
    UPDATE assistants SET status = 'pausiert', updated_at = now() WHERE tenant_id = p_tenant AND status = 'aktiv';
  END IF;
  IF n > 0 THEN
    INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, 'system', CASE WHEN p_release THEN 'telefonie.freigegeben' ELSE 'telefonie.angehalten' END, jsonb_build_object('grund', left(p_reason, 60)));
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION telephony_deprovision(uuid, text, boolean) FROM PUBLIC;

-- Vertrag beendet → Rufnummer zurück (Quarantäne), Routen weg, Assistent pausiert
CREATE FUNCTION subscriptions_deprovision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'beendet' AND OLD.status IS DISTINCT FROM 'beendet' THEN PERFORM telephony_deprovision(NEW.tenant_id, 'vertrag_beendet', true); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER subscriptions_deprovision AFTER UPDATE OF status ON subscriptions FOR EACH ROW EXECUTE FUNCTION subscriptions_deprovision();

-- Löschung beantragt → Routen anhalten (Nummer bleibt bis zur Löschung zugeordnet); Löschung zurückgenommen → Routen wieder aktiv, sofern die Nummer noch zugewiesen ist
CREATE FUNCTION tenants_deprovision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.deletion_requested_at IS NOT NULL AND OLD.deletion_requested_at IS NULL THEN
    PERFORM telephony_deprovision(NEW.id, 'loeschung_beantragt', false);
  ELSIF NEW.deletion_requested_at IS NULL AND OLD.deletion_requested_at IS NOT NULL THEN
    PERFORM set_config('app.tenant_id', NEW.id::text, true);
    UPDATE phone_routes r SET status = 'aktiv' WHERE r.tenant_id = NEW.id AND r.status = 'pausiert'
      AND EXISTS (SELECT 1 FROM number_pool p WHERE p.did_e164 = r.did_e164 AND p.tenant_id = NEW.id AND p.status = 'zugewiesen');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenants_deprovision AFTER UPDATE OF deletion_requested_at ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_deprovision();

-- ── Ereignis-Eingang (nur über Funktionen) ──
CREATE FUNCTION telephony_event_register(p_event_id text, p_type text, p_did text, p_ref text, p_payload jsonb) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO telephony_events (event_id, type, did, call_ref, payload) VALUES (p_event_id, p_type, p_did, p_ref, coalesce(p_payload, '{}')) ON CONFLICT (event_id) DO NOTHING RETURNING id INTO v;
  RETURN v;   -- NULL = Duplikat (Replay)
END $$;
CREATE FUNCTION telephony_event_claim(p_limit int DEFAULT 20) RETURNS TABLE (id bigint, event_id text, type text, did text, call_ref text, payload jsonb, attempts int) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY UPDATE telephony_events e SET next_attempt_at = now() + interval '2 minutes'
    WHERE e.id IN (SELECT x.id FROM telephony_events x WHERE x.status IN ('received', 'failed') AND x.next_attempt_at <= now() ORDER BY x.id LIMIT least(greatest(p_limit, 1), 100) FOR UPDATE SKIP LOCKED)
    RETURNING e.id, e.event_id, e.type, e.did, e.call_ref, e.payload, e.attempts;
END $$;
-- Ergebnis eintragen: processed/ignored endgültig; failed → Wiederholung mit Backoff (1, 2, 4, 8 Minuten), nach 5 Versuchen dead (Dead-Letter)
CREATE FUNCTION telephony_event_done(p_id bigint, p_status text, p_error text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e telephony_events; s text;
BEGIN
  SELECT * INTO e FROM telephony_events WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_status IN ('processed', 'ignored') THEN
    UPDATE telephony_events SET status = p_status, processed_at = now(), error = NULL WHERE id = p_id; RETURN p_status;
  END IF;
  s := CASE WHEN e.attempts + 1 >= 5 THEN 'dead' ELSE 'failed' END;
  UPDATE telephony_events SET status = s, attempts = attempts + 1, error = left(coalesce(p_error, 'Fehler'), 300), next_attempt_at = now() + (interval '1 minute' * power(2, least(attempts, 4))::int) WHERE id = p_id;
  RETURN s;
END $$;
CREATE FUNCTION telephony_event_purge() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  DELETE FROM telephony_events WHERE status IN ('processed', 'ignored') AND received_at < now() - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT; RETURN n;
END $$;

-- ═══════════════════════ Betreiberfunktionen Telefonie ═══════════════════════
CREATE FUNCTION operator_pool_assignments() RETURNS TABLE (did_e164 text, provider text, status text, tenant_id uuid, tenant_name text, tenant_status text, route_status text, available_after timestamptz, note text, released_count int)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT p.did_e164, p.provider, p.status, p.tenant_id, t.name, t.status, r.status, p.available_after, p.note, p.released_count
       FROM number_pool p LEFT JOIN tenants t ON t.id = p.tenant_id LEFT JOIN phone_routes r ON r.did_e164 = p.did_e164 ORDER BY p.created_at $$;

CREATE FUNCTION operator_pool_stats() RETURNS TABLE (frei int, reserviert int, zugewiesen int, quarantaene int, gesperrt int, low_stock_threshold int, quarantine_days int, low boolean)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT count(*) FILTER (WHERE status = 'frei')::int, count(*) FILTER (WHERE status = 'reserviert')::int, count(*) FILTER (WHERE status = 'zugewiesen')::int,
            count(*) FILTER (WHERE status = 'quarantaene')::int, count(*) FILTER (WHERE status = 'gesperrt')::int,
            (SELECT low_stock_threshold FROM telephony_settings), (SELECT quarantine_days FROM telephony_settings),
            count(*) FILTER (WHERE status = 'frei') < (SELECT low_stock_threshold FROM telephony_settings)
       FROM number_pool $$;

CREATE FUNCTION operator_pool_config(p_quarantine_days int, p_low_threshold int, p_actor text) RETURNS TABLE (quarantine_days int, low_stock_threshold int) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE telephony_settings SET quarantine_days = coalesce(p_quarantine_days, telephony_settings.quarantine_days), low_stock_threshold = coalesce(p_low_threshold, telephony_settings.low_stock_threshold),
    low_alert_sent_at = CASE WHEN p_low_threshold IS NOT NULL THEN NULL ELSE low_alert_sent_at END;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'pool.konfiguration', jsonb_build_object('quarantaene_tage', p_quarantine_days, 'warnschwelle', p_low_threshold));
  RETURN QUERY SELECT s.quarantine_days, s.low_stock_threshold FROM telephony_settings s;
END $$;

-- Nummer sperren (nur freie/ruhende Nummern; zugewiesene zuerst zurückgeben). p_days NULL = unbefristet bis zur Freigabe.
CREATE FUNCTION operator_pool_block(p_did text, p_days int, p_reason text, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n number_pool;
BEGIN
  SELECT * INTO n FROM number_pool WHERE did_e164 = p_did FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rufnummer nicht im Pool' USING ERRCODE = 'TV002'; END IF;
  IF n.status IN ('reserviert', 'zugewiesen') THEN RAISE EXCEPTION 'Rufnummer ist einem Mandanten zugeordnet: zuerst zurückgeben' USING ERRCODE = 'TV001'; END IF;
  UPDATE number_pool SET status = 'gesperrt', available_after = CASE WHEN p_days IS NULL THEN NULL ELSE now() + make_interval(days => least(greatest(p_days, 0), 3650)) END, note = left(p_reason, 300) WHERE did_e164 = p_did;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'pool.gesperrt', jsonb_build_object('did', p_did, 'tage', p_days));
  RETURN 'gesperrt';
END $$;

-- Nummer vorzeitig freigeben (Quarantäne/Sperre beenden) – bewusste Betreiberentscheidung, protokolliert
CREATE FUNCTION operator_pool_unblock(p_did text, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n number_pool;
BEGIN
  SELECT * INTO n FROM number_pool WHERE did_e164 = p_did FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rufnummer nicht im Pool' USING ERRCODE = 'TV002'; END IF;
  IF n.status NOT IN ('quarantaene', 'gesperrt') THEN RAISE EXCEPTION 'Rufnummer ist weder in Quarantäne noch gesperrt' USING ERRCODE = 'TV001'; END IF;
  UPDATE number_pool SET status = 'frei', note = NULL WHERE did_e164 = p_did;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'pool.freigegeben', jsonb_build_object('did', p_did, 'vorher', n.status));
  RETURN 'frei';
END $$;

-- Zugeordnete Nummer zurücknehmen (z. B. Kündigung, Fehlzuordnung): Routen weg, Nummer in Quarantäne (genutzt) bzw. frei (nur reserviert); p_days überschreibt die Ruhezeit
CREATE FUNCTION operator_pool_return(p_did text, p_days int, p_reason text, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n number_pool; res text;
BEGIN
  SELECT * INTO n FROM number_pool WHERE did_e164 = p_did FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rufnummer nicht im Pool' USING ERRCODE = 'TV002'; END IF;
  IF n.status NOT IN ('reserviert', 'zugewiesen') THEN RAISE EXCEPTION 'Rufnummer ist keinem Mandanten zugeordnet' USING ERRCODE = 'TV001'; END IF;
  PERFORM telephony_deprovision(n.tenant_id, coalesce(nullif(left(p_reason, 60), ''), 'betreiber_rueckgabe'), true);
  SELECT status INTO res FROM number_pool WHERE did_e164 = p_did;
  IF res = 'quarantaene' AND p_days IS NOT NULL THEN UPDATE number_pool SET available_after = now() + make_interval(days => least(greatest(p_days, 0), 3650)) WHERE did_e164 = p_did; END IF;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'pool.zurueckgegeben', jsonb_build_object('did', p_did, 'ergebnis', res));
  RETURN res;
END $$;

CREATE FUNCTION operator_pool_sweep(p_actor text) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  n := pool_release_due();
  IF n > 0 THEN INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'pool.ruhezeit_abgelaufen', jsonb_build_object('anzahl', n)); END IF;
  RETURN n;
END $$;

CREATE FUNCTION operator_telephony_events(p_status text DEFAULT NULL, p_limit int DEFAULT 50) RETURNS TABLE (id bigint, event_id text, type text, did text, status text, attempts int, error text, received_at timestamptz, next_attempt_at timestamptz)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT id, event_id, type, did, status, attempts, error, received_at, next_attempt_at FROM telephony_events WHERE p_status IS NULL OR status = p_status ORDER BY id DESC LIMIT least(greatest(p_limit, 1), 500) $$;
CREATE FUNCTION operator_telephony_event_retry(p_id bigint, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e telephony_events;
BEGIN
  SELECT * INTO e FROM telephony_events WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ereignis nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  IF e.status NOT IN ('dead', 'failed') THEN RAISE EXCEPTION 'Nur fehlgeschlagene Ereignisse können wiederholt werden' USING ERRCODE = 'TV001'; END IF;
  UPDATE telephony_events SET status = 'received', attempts = 0, next_attempt_at = now(), error = NULL WHERE id = p_id;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'telefonie.ereignis_wiederholt', jsonb_build_object('id', p_id, 'typ', e.type));
  RETURN 'received';
END $$;
CREATE FUNCTION operator_telephony_state() RETURNS TABLE (routing_state text, routing_detail text, routing_checked_at timestamptz, events_dead int, events_failed int, events_open int)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT s.routing_state, s.routing_detail, s.routing_checked_at, (SELECT count(*)::int FROM telephony_events WHERE status = 'dead'), (SELECT count(*)::int FROM telephony_events WHERE status = 'failed'),
            (SELECT count(*)::int FROM telephony_events WHERE status = 'received') FROM telephony_settings s $$;

-- ═══════════════════════ E-Mail ═══════════════════════
ALTER TABLE email_outbox DROP CONSTRAINT IF EXISTS email_outbox_status_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_status_check CHECK (status IN ('queued', 'sent', 'failed', 'suppressed', 'bounced'));
ALTER TABLE email_outbox
  ADD COLUMN idempotency_key text CHECK (length(idempotency_key) <= 200),   -- gleiche Ursache → höchstens eine Mail
  ADD COLUMN message_id text,                                               -- an den Versanddienst übergebene Message-ID (Zuordnung von Bounces)
  ADD COLUMN bounced_at timestamptz,
  ADD COLUMN bounce_reason text CHECK (length(bounce_reason) <= 200);
GRANT UPDATE (message_id, bounced_at, bounce_reason) ON email_outbox TO telvo_app;   -- UPDATE ist seit 0003 spaltenweise vergeben; idempotency_key bleibt unveränderlich
CREATE UNIQUE INDEX email_outbox_idempotency_idx ON email_outbox (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX email_outbox_message_idx ON email_outbox (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX email_outbox_recipient_idx ON email_outbox (lower(to_email), sent_at) WHERE status = 'sent';

-- Unterdrückungsliste: Adressen, an die nicht mehr gesendet wird (harter Bounce, Beschwerde, manuell)
CREATE TABLE email_suppressions (
  email text PRIMARY KEY CHECK (email = lower(email)),
  reason text NOT NULL CHECK (reason IN ('bounce', 'complaint', 'manual')),
  source text NOT NULL DEFAULT 'webhook' CHECK (length(source) <= 60),
  note text CHECK (length(note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Verarbeitete Anbieter-Ereignisse (Replay-/Duplikatschutz)
CREATE TABLE mail_events (
  event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (length(type) <= 40),
  received_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON email_suppressions TO telvo_app;
GRANT SELECT, INSERT, DELETE ON mail_events TO telvo_app;

-- ── Betreiberfunktionen E-Mail ──
CREATE FUNCTION operator_mail_stats() RETURNS TABLE (queued int, sent int, failed int, bounced int, suppressed int, oldest_queued timestamptz, suppressions int)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT count(*) FILTER (WHERE status = 'queued')::int, count(*) FILTER (WHERE status = 'sent')::int, count(*) FILTER (WHERE status = 'failed')::int,
            count(*) FILTER (WHERE status = 'bounced')::int, count(*) FILTER (WHERE status = 'suppressed')::int, min(created_at) FILTER (WHERE status = 'queued'),
            (SELECT count(*)::int FROM email_suppressions) FROM email_outbox $$;
-- Dead-Letter: dauerhaft fehlgeschlagen oder zurückgewiesen (ohne Inhalt und ohne Adresse – nur Vorlage, Fehler, Versuche)
CREATE FUNCTION operator_mail_dead(p_limit int DEFAULT 50) RETURNS TABLE (id bigint, template text, stream text, status text, attempts int, error text, bounce_reason text, created_at timestamptz)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT id, template, stream, status, attempts, error, bounce_reason, created_at FROM email_outbox WHERE status IN ('failed', 'bounced') ORDER BY id DESC LIMIT least(greatest(p_limit, 1), 500) $$;
CREATE FUNCTION operator_mail_requeue(p_id bigint, p_actor text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE m email_outbox;
BEGIN
  SELECT * INTO m FROM email_outbox WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nachricht nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  IF m.status <> 'failed' THEN RAISE EXCEPTION 'Nur dauerhaft fehlgeschlagene Nachrichten können erneut eingereiht werden' USING ERRCODE = 'TV001'; END IF;
  IF position('{{LINK}}' in m.body_text) > 0 AND m.secret_enc IS NULL THEN RAISE EXCEPTION 'Der Link dieser Nachricht ist abgelaufen; bitte vom Kunden neu anfordern lassen' USING ERRCODE = 'TV001'; END IF;
  IF EXISTS (SELECT 1 FROM email_suppressions WHERE email = lower(m.to_email)) THEN RAISE EXCEPTION 'Adresse steht auf der Unterdrückungsliste' USING ERRCODE = 'TV001'; END IF;
  UPDATE email_outbox SET status = 'queued', attempts = 0, next_attempt_at = now(), error = NULL WHERE id = p_id;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'mail.erneut_eingereiht', jsonb_build_object('id', p_id, 'vorlage', m.template));
  RETURN 'queued';
END $$;
CREATE FUNCTION operator_mail_suppress(p_email text, p_reason text, p_actor text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO email_suppressions (email, reason, source, note) VALUES (lower(p_email), 'manual', 'betreiber', left(p_reason, 200)) ON CONFLICT (email) DO NOTHING;
  UPDATE email_outbox SET status = 'suppressed', secret_enc = NULL, error = 'Unterdrückungsliste' WHERE status = 'queued' AND lower(to_email) = lower(p_email);
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'mail.unterdrueckt', jsonb_build_object('hinweis', 'Adresse nicht protokolliert'));
END $$;
CREATE FUNCTION operator_mail_unsuppress(p_email text, p_actor text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  DELETE FROM email_suppressions WHERE email = lower(p_email); GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'mail.unterdrueckung_aufgehoben', jsonb_build_object('gefunden', n > 0));
  RETURN n > 0;
END $$;
CREATE FUNCTION operator_mail_suppressions() RETURNS TABLE (email text, reason text, source text, note text, created_at timestamptz)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$ SELECT email, reason, source, note, created_at FROM email_suppressions ORDER BY created_at DESC LIMIT 500 $$;

-- ── Rechte ──
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['pool_release_due()', 'pool_alert_due()', 'telephony_routing_set(text,text)', 'telephony_routing_get()', 'telephony_event_register(text,text,text,text,jsonb)', 'telephony_event_claim(int)',
                           'telephony_event_done(bigint,text,text)', 'telephony_event_purge()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO telvo_app', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['operator_pool_assignments()', 'operator_pool_stats()', 'operator_pool_config(int,int,text)', 'operator_pool_block(text,int,text,text)', 'operator_pool_unblock(text,text)',
                           'operator_pool_return(text,int,text,text)', 'operator_pool_sweep(text)', 'operator_telephony_events(text,int)', 'operator_telephony_event_retry(bigint,text)', 'operator_telephony_state()',
                           'operator_mail_stats()', 'operator_mail_dead(int)', 'operator_mail_requeue(bigint,text)', 'operator_mail_suppress(text,text,text)', 'operator_mail_unsuppress(text,text)', 'operator_mail_suppressions()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO telvo_operator', f);
  END LOOP;
END $$;
