-- 0006: Sicherheits-/Datenschutz-/Betriebsrisiken aus dem Prüfbericht (N2, N6, N9, H2-Restrisiko) und Aufbewahrungskonzept.
--  1. Eigene Datenbankrolle telvo_provisioner für den Provisionierungs-Worker (minimale Rechte, KEIN BYPASSRLS, keine Freigabe/Aktivierung/Vertragsänderung).
--     claim_provisioning_job()/claim_pool_number() sind für telvo_app (Kunden-API) nicht mehr ausführbar.
--  2. Übergabe-Token (Website → Portal): Kontingent je Teilnetz in der Datenbank statt nur globaler Obergrenze; Notbremse mit Gegenmaßnahme und Betreiberhinweis.
--  3. Bot-Token-Nutzungszähler prozessübergreifend (bot_token_uses), ohne personenbezogene Daten.
--  4. Aufbewahrung: retention_policies (Standardwerte sind PLATZHALTER, rechtlich zu klären), operator_purge_expired(), Rechnungsarchiv statt Löschung mit dem Mandanten.
--  5. Audit-Protokoll unveränderlich (auch gegen künftige Fehl-Grants), Index für Seitenabruf, Spiegelung von Betreiberaktionen ins Mandanten-Audit.
--  6. Verwaiste Wissensbasis-Einträge (N6): Löschtrigger + Bereinigung.
-- Voraussetzung: Rolle telvo_provisioner (db/setup-roles.sql, als DB-Administrator VOR dieser Migration).

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'telvo_provisioner') THEN
    RAISE EXCEPTION 'Rolle telvo_provisioner fehlt: bitte zuerst db/setup-roles.sql als Datenbank-Administrator ausführen.';
  END IF;
END $$;

-- ── 1. Provisionierungs-Worker: eigene Rolle ───────────────────────────────────────────────────────────────────────────
GRANT USAGE ON SCHEMA public TO telvo_provisioner;
GRANT EXECUTE ON FUNCTION app_tenant() TO telvo_provisioner;

-- Die Policy „tenant_of_member“ liest memberships; sie gilt nur der Anwendungsrolle (der Worker erhält keinen Zugriff auf memberships/users).
ALTER POLICY tenant_of_member ON tenants TO telvo_app, telvo_owner;

-- Tabellenrechte: nur, was der Worker für die Schritte validieren → provisionieren → testen braucht. RLS (Mandantenkontext aus claim_provisioning_job) gilt unverändert.
GRANT SELECT ON provisioning_jobs, provisioning_events, provisioning_tests, assistant_configs, assistant_documents, knowledge_items TO telvo_provisioner;
GRANT SELECT (id, name) ON tenants TO telvo_provisioner;
GRANT SELECT (id, tenant_id, name) ON assistants TO telvo_provisioner;
GRANT INSERT ON provisioning_events, provisioning_tests TO telvo_provisioner;
GRANT UPDATE (stage, resume_stage, mode, attempts, next_run_at, locked_until, error_code, error_message, telephony, voice_snapshot_sha256, updated_at, finished_at) ON provisioning_jobs TO telvo_provisioner;   -- NICHT approved_*
GRANT UPDATE (status, text_chars, note) ON assistant_documents TO telvo_provisioner;
GRANT INSERT, DELETE ON knowledge_items TO telvo_provisioner;
GRANT USAGE ON SEQUENCE provisioning_events_id_seq TO telvo_provisioner;
-- Wissensbasis: der Worker darf ausschließlich Dokument-Abschnitte (kind 'dokument:<id>') lesen/schreiben/löschen – keine FAQ-Einträge des Kunden.
CREATE POLICY provisioner_scope ON knowledge_items AS RESTRICTIVE FOR ALL TO telvo_provisioner USING (kind LIKE 'dokument:%') WITH CHECK (kind LIKE 'dokument:%');

-- Definer-Policies (die Funktionen unten laufen als telvo_owner; FORCE RLS gilt auch für den Eigentümer)
CREATE POLICY definer_all ON knowledge_items TO telvo_owner USING (true) WITH CHECK (true);
CREATE POLICY definer_all ON audit_log TO telvo_owner USING (true) WITH CHECK (true);
CREATE POLICY definer_all ON invoices TO telvo_owner USING (true) WITH CHECK (true);

-- Claim-Funktionen: nur noch der Worker (und der Betreiber für claim_provisioning_job). Die Kunden-API kann fremde Aufträge/Pool-Nummern nicht mehr beanspruchen.
REVOKE EXECUTE ON FUNCTION claim_provisioning_job(), claim_pool_number() FROM telvo_app;
GRANT EXECUTE ON FUNCTION claim_provisioning_job(), claim_pool_number() TO telvo_provisioner;

-- Auftraggeber des Auftrags (für Prüfung und Benachrichtigung): nur im Mandantenkontext des Auftrags, ohne Zugriff auf die Tabelle users.
CREATE FUNCTION provisioner_requester(p_job uuid) RETURNS TABLE (user_id uuid, email text, email_verified boolean) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT u.id, u.email, u.email_verified_at IS NOT NULL FROM provisioning_jobs j JOIN users u ON u.id = j.requested_by WHERE j.id = p_job AND j.tenant_id = app_tenant() $$;
REVOKE ALL ON FUNCTION provisioner_requester(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provisioner_requester(uuid) TO telvo_provisioner, telvo_app;

-- Benachrichtigung des Auftraggebers: feste Vorlagen, Empfänger = Auftraggeber des Auftrags im eigenen Mandantenkontext (kein freier Mailversand durch den Worker).
CREATE FUNCTION provisioner_enqueue_mail(p_job uuid, p_template text, p_subject text, p_body text, p_driver text) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs; u users; v_id bigint;
BEGIN
  IF p_template NOT IN ('onboarding_ready', 'onboarding_failed', 'onboarding_sandbox_done', 'assistant_activated') THEN RAISE EXCEPTION 'Vorlage nicht erlaubt' USING ERRCODE = 'TV001'; END IF;
  IF length(coalesce(p_subject, '')) NOT BETWEEN 1 AND 300 OR length(coalesce(p_body, '')) NOT BETWEEN 1 AND 5000 THEN RAISE EXCEPTION 'Nachricht ungültig' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO j FROM provisioning_jobs WHERE id = p_job AND tenant_id = app_tenant();
  IF NOT FOUND THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  SELECT * INTO u FROM users WHERE id = j.requested_by;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO email_outbox (stream, template, to_email, subject, body_text, user_id, tenant_id, driver) VALUES ('transactional', p_template, u.email, p_subject, p_body, u.id, j.tenant_id, left(coalesce(p_driver, 'outbox'), 30)) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION provisioner_enqueue_mail(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provisioner_enqueue_mail(uuid, text, text, text, text) TO telvo_provisioner;

-- ── 2. Übergabe-Token: Kontingent je Teilnetz ───────────────────────────────────────────────────────────────────────
-- subnet_hash = HMAC des Teilnetzes (IPv4 /24, IPv6 /48) – keine IP-Adresse in der Datenbank.
ALTER TABLE onboarding_handovers ADD COLUMN subnet_hash text;
CREATE INDEX onboarding_handovers_subnet_idx ON onboarding_handovers (subnet_hash, created_at);
CREATE INDEX onboarding_handovers_expiry_idx ON onboarding_handovers (expires_at);

DROP FUNCTION create_handover(text, jsonb);
-- Ergebnis: 'ok' | 'subnet_limit' (Kontingent des Teilnetzes erschöpft, 20 offene) | 'full' (Notbremse: Gesamtobergrenze 5000 trotz Gegenmaßnahme erreicht)
CREATE FUNCTION create_handover(p_hash text, p_model jsonb, p_subnet text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_sub text := coalesce(nullif(left(p_subnet, 64), ''), 'unbekannt'); v_total int; v_n int; v_evicted int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('handover:' || v_sub));
  DELETE FROM onboarding_handovers WHERE token_hash IN (SELECT token_hash FROM onboarding_handovers WHERE expires_at < now() OR consumed_at IS NOT NULL LIMIT 500);   -- begrenzte Opportunistik; vollständige Bereinigung macht der Worker (housekeeping_expired)
  SELECT count(*) INTO v_n FROM onboarding_handovers WHERE subnet_hash = v_sub;
  IF v_n >= 20 THEN RETURN 'subnet_limit'; END IF;
  SELECT count(*) INTO v_total FROM onboarding_handovers;
  IF v_total >= 5000 THEN
    -- Notbremse. Gegenmaßnahme: zuerst alles Abgelaufene (oben), dann die ältesten Einträge der Teilnetze mit den meisten offenen Token – nicht neue Anfragen anderer ablehnen.
    DELETE FROM onboarding_handovers WHERE token_hash IN (
      SELECT token_hash FROM (SELECT token_hash, created_at, count(*) OVER (PARTITION BY subnet_hash) AS c FROM onboarding_handovers) x ORDER BY c DESC, created_at LIMIT 100);
    GET DIAGNOSTICS v_evicted = ROW_COUNT;
    IF NOT EXISTS (SELECT 1 FROM operator_log WHERE action = 'handover.notbremse' AND at > now() - interval '1 hour') THEN
      INSERT INTO operator_log (actor, action, detail) VALUES ('system:db', 'handover.notbremse', jsonb_build_object('gesamt', v_total, 'verdraengt', v_evicted, 'hinweis', 'Gesamtobergrenze erreicht: Missbrauch/Ansturm prüfen (WAF, Bot-Schutz turnstile).'));
    END IF;
    SELECT count(*) INTO v_total FROM onboarding_handovers;
    IF v_total >= 5000 THEN RETURN 'full'; END IF;
  END IF;
  INSERT INTO onboarding_handovers (token_hash, model, expires_at, subnet_hash) VALUES (p_hash, p_model, now() + interval '2 hours', v_sub);
  RETURN 'ok';
END $$;
REVOKE ALL ON FUNCTION create_handover(text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_handover(text, jsonb, text) TO telvo_app;

-- ── 3. Bot-Token-Nutzungszähler (prozessübergreifend) ───────────────────────────────────────────────────────────────
CREATE TABLE bot_token_uses (
  token_hash text PRIMARY KEY CHECK (length(token_hash) = 64),   -- SHA-256 des signierten Tokens; keine personenbezogenen Daten
  uses int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);
CREATE INDEX bot_token_uses_expiry_idx ON bot_token_uses (expires_at);
ALTER TABLE bot_token_uses ENABLE ROW LEVEL SECURITY; ALTER TABLE bot_token_uses FORCE ROW LEVEL SECURITY;   -- ohne Policy für die Laufzeitrollen: nur über die Funktion erreichbar
CREATE POLICY definer_all ON bot_token_uses TO telvo_owner USING (true) WITH CHECK (true);

-- true = Verwendung erlaubt (zählt hoch); false = Limit erreicht ODER Tabelle voll (fail closed).
CREATE FUNCTION bot_token_use(p_hash text, p_max int, p_ttl_sec int) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n int;
BEGIN
  IF p_hash IS NULL OR length(p_hash) <> 64 OR p_max < 1 THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM bot_token_uses WHERE token_hash = p_hash) THEN
    DELETE FROM bot_token_uses WHERE token_hash IN (SELECT token_hash FROM bot_token_uses WHERE expires_at < now() LIMIT 200);
    IF (SELECT count(*) FROM (SELECT 1 FROM bot_token_uses LIMIT 200000) s) >= 200000 THEN
      DELETE FROM bot_token_uses WHERE expires_at < now();
      IF (SELECT count(*) FROM (SELECT 1 FROM bot_token_uses LIMIT 200000) s) >= 200000 THEN RETURN false; END IF;
    END IF;
  END IF;
  INSERT INTO bot_token_uses (token_hash, uses, expires_at) VALUES (p_hash, 1, now() + make_interval(secs => greatest(60, least(p_ttl_sec, 86400))))
    ON CONFLICT (token_hash) DO UPDATE SET uses = bot_token_uses.uses + 1 RETURNING uses INTO n;
  RETURN n <= p_max;
END $$;
REVOKE ALL ON FUNCTION bot_token_use(text, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bot_token_use(text, int, int) TO telvo_app;

-- ── 6. Wissensbasis: keine verwaisten Dokument-Abschnitte (N6) ──────────────────────────────────────────────────────
CREATE FUNCTION assistant_documents_cleanup() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM knowledge_items WHERE tenant_id = OLD.tenant_id AND kind = 'dokument:' || OLD.id::text;
  RETURN OLD;
END $$;
CREATE TRIGGER assistant_documents_cleanup AFTER DELETE ON assistant_documents FOR EACH ROW EXECUTE FUNCTION assistant_documents_cleanup();

-- Allgemeine Bereinigung abgelaufener technischer Daten (läuft im Worker; enthält nichts Mandantenbezogenes außer verwaisten Abschnitten).
CREATE FUNCTION housekeeping_expired() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a int; b int; c int;
BEGIN
  DELETE FROM onboarding_handovers WHERE expires_at < now() OR consumed_at IS NOT NULL; GET DIAGNOSTICS a = ROW_COUNT;
  DELETE FROM bot_token_uses WHERE expires_at < now(); GET DIAGNOSTICS b = ROW_COUNT;
  DELETE FROM knowledge_items k WHERE k.kind LIKE 'dokument:%' AND NOT EXISTS (SELECT 1 FROM assistant_documents d WHERE d.tenant_id = k.tenant_id AND 'dokument:' || d.id::text = k.kind); GET DIAGNOSTICS c = ROW_COUNT;
  RETURN jsonb_build_object('handovers', a, 'bot_tokens', b, 'verwaiste_abschnitte', c);
END $$;
REVOKE ALL ON FUNCTION housekeeping_expired() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION housekeeping_expired() TO telvo_provisioner, telvo_operator, telvo_app;

-- ── 4. Aufbewahrung ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- ALLE Standardwerte sind PLATZHALTER (is_placeholder = true) und rechtlich NICHT geprüft. Sie werden erst „bestätigt“, wenn der Betreiber sie ausdrücklich bestätigt
-- (operator_retention_set mit p_confirmed = true). Bis dahin zeigt operator_purge_expired() im Betreiberprotokoll an, dass Platzhalter angewendet wurden.
CREATE TABLE retention_policies (
  key text PRIMARY KEY,
  retain_days int NOT NULL CHECK (retain_days BETWEEN 0 AND 36500),
  basis text NOT NULL,                              -- ab wann die Frist läuft
  legal_note text NOT NULL,
  is_placeholder boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'migration'
);
ALTER TABLE retention_policies ENABLE ROW LEVEL SECURITY; ALTER TABLE retention_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_all ON retention_policies TO telvo_owner USING (true) WITH CHECK (true);
INSERT INTO retention_policies (key, retain_days, basis, legal_note) VALUES
 ('audit_log',            365,  'Alter des Eintrags (Einträge bestehender Mandanten)',                          'PLATZHALTER: Sicherheits-/Nachweisprotokoll; Dauer rechtlich zu klären.'),
 ('audit_log_erased',     90,   'Alter des Eintrags (Einträge gelöschter Mandanten ohne Mandantenbezug)',       'PLATZHALTER: nach Mandantenlöschung nur noch kurz; rechtlich zu klären.'),
 ('email_outbox',         30,   'Erstellung der Nachricht',                                                      'PLATZHALTER: technische Aufbewahrung des Mail-Ausgangs (Fehlersuche).'),
 ('sessions',             30,   'Ablauf bzw. Widerruf der Sitzung',                                              'PLATZHALTER: enthält gehashte IP und User-Agent; so kurz wie möglich.'),
 ('email_tokens',         7,    'Ablauf bzw. Verwendung des Tokens',                                             'PLATZHALTER: technische Bereinigung.'),
 ('webhook_deliveries',   30,   'Eingang des Webhooks',                                                          'PLATZHALTER: Duplikaterkennung braucht nur die jüngste Zeit.'),
 ('consent_unconfirmed',  30,   'Anfrage ohne Bestätigung (Double-Opt-In nicht abgeschlossen)',                 'PLATZHALTER: unbestätigte Anfragen sind keine Einwilligung.'),
 ('consent_evidence',     1095, 'Widerruf der Einwilligung bzw. Löschung des zugehörigen Kontos',               'PLATZHALTER (3 Jahre, konservativ): Aufbewahrung des Einwilligungsnachweises rechtlich zu klären (z. B. Verjährung von Ansprüchen).'),
 ('invoice_archive',      3650, 'Löschung des Mandanten (pseudonymisierte Rechnungsdaten werden getrennt aufbewahrt; 0 = nicht archivieren)', 'PLATZHALTER (10 Jahre): gesetzliche Aufbewahrungspflichten für Rechnungen sind rechtlich zu klären; ob zusätzlich Name/Anschrift des Kunden aufzubewahren ist, entscheidet die Rechtsprüfung.');

CREATE TABLE invoice_archive (                      -- getrennt vom Mandanten: kein Fremdschlüssel, kein Name, keine Anschrift, keine Anbieter-URL
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_pseudonym text NOT NULL,
  provider_ref text NOT NULL,
  number text NOT NULL,
  amount_cents int NOT NULL,
  currency text NOT NULL,
  status text NOT NULL,
  issued_at timestamptz NOT NULL,
  operator_ref text,
  archived_at timestamptz NOT NULL DEFAULT now(),
  keep_until timestamptz NOT NULL
);
CREATE INDEX invoice_archive_keep_idx ON invoice_archive (keep_until);
ALTER TABLE invoice_archive ENABLE ROW LEVEL SECURITY; ALTER TABLE invoice_archive FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_all ON invoice_archive TO telvo_owner USING (true) WITH CHECK (true);

-- Bei der Mandantenlöschung (operator_erase_tenant setzt app.erasing): Rechnungen pseudonymisiert archivieren; Einwilligungen der mit gelöschten Konten widerrufen
-- (die Aufbewahrungsfrist des Nachweises läuft dann ab dem Widerruf). Als Trigger, damit es unabhängig von der Fassung der Lösch-Funktion greift.
CREATE FUNCTION tenants_erasure_archive() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_days int; v_pseudo text := encode(sha256(convert_to('telvo-erased:' || OLD.id::text, 'UTF8')), 'hex'); v_emails text[];
BEGIN
  IF coalesce(current_setting('app.erasing', true), '') <> '1' THEN RETURN OLD; END IF;
  SELECT retain_days INTO v_days FROM retention_policies WHERE key = 'invoice_archive'; v_days := coalesce(v_days, 3650);
  IF v_days > 0 THEN
    INSERT INTO invoice_archive (tenant_pseudonym, provider_ref, number, amount_cents, currency, status, issued_at, operator_ref, keep_until)
      SELECT v_pseudo, i.provider_ref, i.number, i.amount_cents, i.currency, i.status, i.issued_at, i.operator_ref, now() + make_interval(days => v_days) FROM invoices i WHERE i.tenant_id = OLD.id;
  END IF;
  SELECT coalesce(array_agg(u.email), '{}') INTO v_emails FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = OLD.id
     AND NOT EXISTS (SELECT 1 FROM memberships m2 WHERE m2.user_id = m.user_id AND m2.tenant_id <> OLD.id);
  UPDATE marketing_consents SET revoked_at = coalesce(revoked_at, now()), confirm_token_hash = NULL WHERE email = ANY (v_emails);
  RETURN OLD;
END $$;
CREATE TRIGGER tenants_erasure_archive BEFORE DELETE ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_erasure_archive();

CREATE FUNCTION operator_retention_list() RETURNS TABLE (key text, retain_days int, basis text, legal_note text, is_placeholder boolean, updated_at timestamptz, updated_by text) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT key, retain_days, basis, legal_note, is_placeholder, updated_at, updated_by FROM retention_policies ORDER BY key $$;

-- Frist ändern. p_confirmed = true bedeutet: rechtlich bestätigt (Platzhalter-Kennzeichnung entfällt); sonst bleibt sie bestehen.
CREATE FUNCTION operator_retention_set(p_key text, p_days int, p_confirmed boolean, p_actor text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_days IS NULL OR p_days < 0 OR p_days > 36500 THEN RAISE EXCEPTION 'Frist außerhalb 0–36500 Tage' USING ERRCODE = 'TV001'; END IF;
  UPDATE retention_policies SET retain_days = p_days, is_placeholder = NOT coalesce(p_confirmed, false), updated_at = now(), updated_by = left(p_actor, 120) WHERE key = p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unbekannte Aufbewahrungsregel' USING ERRCODE = 'TV002'; END IF;
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'aufbewahrung.geaendert', jsonb_build_object('regel', p_key, 'tage', p_days, 'bestaetigt', coalesce(p_confirmed, false)));
END $$;

-- Löscht alles Abgelaufene gemäß retention_policies. Der Löschnachweis steht im Betreiberprotokoll (nur Regelnamen und Anzahlen, keine personenbezogenen Daten).
CREATE FUNCTION operator_purge_expired(p_actor text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb := '{}'; n int; d int; v_ph text[];
BEGIN
  PERFORM set_config('app.retention_purge', '1', true);
  SELECT coalesce(array_agg(key ORDER BY key), '{}') INTO v_ph FROM retention_policies WHERE is_placeholder;
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'audit_log';
  DELETE FROM audit_log WHERE tenant_id IS NOT NULL AND at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('audit_log', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'audit_log_erased';
  DELETE FROM audit_log WHERE tenant_id IS NULL AND at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('audit_log_erased', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'email_outbox';
  DELETE FROM email_outbox WHERE created_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('email_outbox', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'sessions';
  DELETE FROM sessions WHERE expires_at < now() - make_interval(days => d) OR revoked_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('sessions', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'email_tokens';
  DELETE FROM email_tokens WHERE expires_at < now() - make_interval(days => d) OR used_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('email_tokens', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'webhook_deliveries';
  DELETE FROM webhook_deliveries WHERE received_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('webhook_deliveries', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'consent_unconfirmed';
  DELETE FROM marketing_consents WHERE confirmed_at IS NULL AND requested_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('consent_unconfirmed', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'consent_evidence';
  DELETE FROM marketing_consents WHERE revoked_at IS NOT NULL AND revoked_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('consent_evidence', n);
  DELETE FROM invoice_archive WHERE keep_until < now(); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('invoice_archive', n);
  r := r || jsonb_build_object('technisch', housekeeping_expired());
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'aufbewahrung.bereinigt', jsonb_build_object('geloescht', r, 'platzhalter_regeln', to_jsonb(v_ph)));
  RETURN r;
END $$;

-- Betreiberhinweise (Notbremsen/Warnungen aus Datenbankfunktionen)
CREATE FUNCTION operator_alerts(p_limit int DEFAULT 50) RETURNS TABLE (at timestamptz, actor text, action text, detail jsonb) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT at, actor, action, detail FROM operator_log WHERE action LIKE '%.notbremse' OR action LIKE '%.warnung' ORDER BY id DESC LIMIT least(greatest(p_limit, 1), 200) $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['operator_retention_list()', 'operator_retention_set(text,int,boolean,text)', 'operator_purge_expired(text)', 'operator_alerts(int)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO telvo_operator', f);
  END LOOP;
END $$;
-- Der Worker darf KEINE Betreiberfunktionen ausführen, die Betreiberrechte erfordern, außer der Bereinigung über die Betreiberverbindung (Worker nutzt dafür TELVO_OPERATOR_DATABASE_URL).

-- ── 5. Audit-Protokoll ──────────────────────────────────────────────────────────────────────────────────────────────────
-- Unveränderlich: UPDATE/DELETE nur durch den Eigentümer (SECURITY-DEFINER-Funktionen: Aufbewahrung, Fremdschlüssel-Aktionen bei Mandantenlöschung).
CREATE FUNCTION audit_log_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'telvo_owner' THEN RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END; END IF;
  RAISE EXCEPTION 'Das Audit-Protokoll ist unveränderlich' USING ERRCODE = 'TV001';
END $$;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
CREATE INDEX audit_log_tenant_id_idx ON audit_log (tenant_id, id DESC);

-- Betreiberaktionen, die einen Mandanten betreffen und bisher nur im Betreiberprotokoll standen, erscheinen auch im Audit-Protokoll des Mandanten (Transparenz).
CREATE FUNCTION operator_log_mirror() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t uuid;
BEGIN
  IF NEW.action IN ('auftrag.wiederholt') AND NEW.detail ? 'tenant' THEN
    t := (NEW.detail->>'tenant')::uuid;
    IF EXISTS (SELECT 1 FROM tenants WHERE id = t) THEN INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (t, NEW.actor, 'betreiber.' || NEW.action, NEW.detail - 'tenant'); END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER operator_log_mirror AFTER INSERT ON operator_log FOR EACH ROW EXECUTE FUNCTION operator_log_mirror();
