-- 0010: Behebung der Befunde der unabhängigen Sicherheitsprüfung (Stand 5e26dc8): H1, M1, M5, M6, N5, N7, N8, N4 (Teil Datenbank).
-- Ältere Migrationen bleiben unverändert; diese Datei ersetzt Funktionen/Trigger per CREATE OR REPLACE bzw. DROP + CREATE.

-- ═══ H1: Betreibernachweis darf nicht per INSERT eingeschleust werden ═══════════════════════════════════════════════════
-- Der INSERT-Guard prüfte bisher nur Status/Provider. Ein INSERT mit operator_verified_at (Status „ausgewaehlt“) und ein späteres UPDATE auf „aktiv“ umging den UPDATE-Guard.
-- Jetzt: (1) der INSERT-Guard verbietet alle Betreiber-/Zahlungsfelder für Nicht-Eigentümer; (2) telvo_app hat nur noch ein SPALTENRECHT für INSERT (die Felder, die der Kunden-Pfad braucht).
-- create_tenant() bleibt aufrufbar (Mandant ohne Mitglieder/Daten; kein Zugriff, kein Vertrag) – siehe docs/sicherheit-pentest-und-oidc.md.
CREATE OR REPLACE FUNCTION subscriptions_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'ausgewaehlt' AND NOT (NEW.provider = 'mock' AND NEW.status = 'aktiv') THEN RAISE EXCEPTION 'Neues Abo muss als ausgewaehlt starten' USING ERRCODE = 'TV001'; END IF;
  IF NEW.provider = 'manuell' THEN RAISE EXCEPTION 'Provider manuell nur über Betreiberbestätigung' USING ERRCODE = 'TV001'; END IF;
  IF current_user <> 'telvo_owner' AND (NEW.operator_verified_at IS NOT NULL OR NEW.payment_flag IS NOT NULL OR NEW.payment_flag_at IS NOT NULL OR NEW.grace_until IS NOT NULL
       OR NEW.expected_amount_cents IS NOT NULL OR NEW.last_event_at IS NOT NULL OR NEW.provider_ref IS NOT NULL OR NEW.cancel_requested_at IS NOT NULL OR NEW.pending_plan_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Betreiber- und Zahlungsfelder können nicht beim Anlegen gesetzt werden' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
REVOKE INSERT ON subscriptions FROM telvo_app;
GRANT INSERT (tenant_id, plan_id, plan_version, status, provider, simulated, billing_interval, period_start, period_end, operator_ref) ON subscriptions TO telvo_app;

-- UPDATE-Guard: Betreibernachweis bleibt Betreiber-/Eigentümerfunktionen vorbehalten (erneut geprüft), und eine Zahlungsabweichung (payment_flag) kann nur der Betreiber aufheben (N7);
-- Ausnahme: ein beendetes Abo (Neuwahl) bzw. das Beenden selbst setzt die Abweichung zurück.
CREATE OR REPLACE FUNCTION operator_only_subscriptions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'telvo_owner' THEN
    IF NEW.provider = 'manuell' AND OLD.provider IS DISTINCT FROM 'manuell' THEN RAISE EXCEPTION 'Vertragsbestätigung nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
    IF NEW.status = 'aktiv' AND OLD.status IS DISTINCT FROM 'aktiv' AND OLD.status NOT IN ('zahlungsproblem', 'gekuendigt') AND NEW.provider NOT IN ('mock', 'checkout', 'sandbox') THEN RAISE EXCEPTION 'Aktivierung ohne Zahlungsweg nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
    IF NEW.operator_verified_at IS DISTINCT FROM OLD.operator_verified_at THEN RAISE EXCEPTION 'Betreibernachweis nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
    IF OLD.payment_flag IS NOT NULL AND NEW.payment_flag IS NULL AND NEW.status <> 'beendet' AND OLD.status <> 'beendet' THEN RAISE EXCEPTION 'Eine Zahlungsabweichung kann nur der Betreiber klären' USING ERRCODE = 'TV001'; END IF;
  END IF;
  RETURN NEW;
END $$;

-- ═══ M1: Zahlungsereignisse kryptografisch binden ═══════════════════════════════════════════════════════════════════════
-- sig_verified war ein frei setzbares Feld. Jetzt: der Webhook-Pfad (Anwendung) speichert einen HMAC über den Ereigniskern (Schlüssel TELVO_PAYMENT_EVENT_KEY, nur Webhook-Verarbeitung
-- und Betreiber-Worker kennen ihn – nie die Datenbank). Der Betreiber-Worker liest das Ereignis (operator_payment_event), berechnet den HMAC neu und übergibt ihn an
-- operator_verify_payment; die Funktion akzeptiert nur ein Ereignis, dessen gespeicherter HMAC dem vom Betreiber berechneten entspricht. Ein per SQL gefälschtes Ereignis hat keinen gültigen HMAC.
-- Zusätzlich darf telvo_app sig_verified nicht mehr setzen (Spaltenrecht für INSERT).
ALTER TABLE billing_events ADD COLUMN sig_mac text CHECK (sig_mac IS NULL OR sig_mac ~ '^[0-9a-f]{64}$');
REVOKE INSERT ON billing_events FROM telvo_app;
GRANT INSERT (event_id, tenant_id, type, result, amount_cents, currency, plan_id, billing_interval, detail, sig_mac) ON billing_events TO telvo_app;

DROP FUNCTION operator_verify_payment(uuid, text, text);
CREATE FUNCTION operator_verify_payment(p_tenant uuid, p_event text, p_actor text, p_mac text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s subscriptions; e billing_events; v plan_versions; expected bigint;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO s FROM subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Kein Abonnement' USING ERRCODE = 'TV002'; END IF;
  IF s.simulated OR s.provider <> 'checkout' THEN RAISE EXCEPTION 'Automatischer Nachweis nur für echte Anbieterzahlungen' USING ERRCODE = 'TV003'; END IF;
  IF s.status <> 'aktiv' THEN RAISE EXCEPTION 'Abonnement nicht aktiv (Status %)', s.status USING ERRCODE = 'TV001'; END IF;
  IF s.payment_flag IS NOT NULL THEN RAISE EXCEPTION 'Zahlung weicht ab und ist manuell zu klären' USING ERRCODE = 'TV001'; END IF;
  IF s.operator_verified_at IS NOT NULL THEN RETURN false; END IF;
  SELECT * INTO e FROM billing_events WHERE tenant_id = p_tenant AND event_id = p_event;
  IF NOT FOUND OR e.type <> 'payment_succeeded' OR e.result <> 'angewendet' OR e.sig_mac IS NULL OR p_mac IS NULL OR e.sig_mac <> p_mac THEN RAISE EXCEPTION 'Kein geprüftes Zahlungsereignis' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO v FROM plan_versions WHERE plan_id = s.plan_id AND version = s.plan_version;
  IF NOT FOUND OR v.monthly_cents IS NULL THEN RAISE EXCEPTION 'Kein Preis für diese Tarifversion' USING ERRCODE = 'TV001'; END IF;
  expected := CASE s.billing_interval WHEN 'yearly' THEN (v.monthly_cents::bigint * 12 * (100 - v.yearly_discount_pct) + 50) / 100 ELSE v.monthly_cents END;
  IF e.amount_cents IS DISTINCT FROM expected OR e.currency IS DISTINCT FROM 'EUR' OR e.billing_interval IS DISTINCT FROM s.billing_interval OR e.plan_id IS DISTINCT FROM s.plan_id THEN
    RAISE EXCEPTION 'Zahlung passt nicht zu Tarif, Betrag oder Intervall' USING ERRCODE = 'TV001'; END IF;
  UPDATE subscriptions SET operator_verified_at = now() WHERE id = s.id;
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'abo.zahlung_verifiziert', jsonb_build_object('plan', s.plan_id, 'event', p_event, 'betrag_cent', e.amount_cents));
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'abo.zahlung_verifiziert', jsonb_build_object('tenant', p_tenant, 'event', p_event));
  RETURN true;
END $$;

-- Ereigniskern zum Neuberechnen des HMAC durch den Betreiber-Worker (nur Betreiberrolle)
CREATE FUNCTION operator_payment_event(p_tenant uuid, p_event text) RETURNS TABLE (event_id text, type text, amount_cents int, currency text, plan_id text, billing_interval text, sig_mac text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT e.event_id, e.type, e.amount_cents, e.currency, e.plan_id, e.billing_interval, e.sig_mac FROM billing_events e WHERE e.tenant_id = p_tenant AND e.event_id = p_event $$;

CREATE OR REPLACE FUNCTION operator_pending_payment_verifications() RETURNS TABLE (tenant_id uuid, event_id text) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.tenant_id, (SELECT e.event_id FROM billing_events e WHERE e.tenant_id = s.tenant_id AND e.type = 'payment_succeeded' AND e.result = 'angewendet' AND e.sig_mac IS NOT NULL ORDER BY e.received_at DESC LIMIT 1)
  FROM subscriptions s WHERE s.status = 'aktiv' AND s.provider = 'checkout' AND NOT s.simulated AND s.operator_verified_at IS NULL AND s.payment_flag IS NULL
    AND EXISTS (SELECT 1 FROM billing_events e WHERE e.tenant_id = s.tenant_id AND e.type = 'payment_succeeded' AND e.result = 'angewendet' AND e.sig_mac IS NOT NULL) $$;

REVOKE ALL ON FUNCTION operator_verify_payment(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operator_verify_payment(uuid, text, text, text) TO telvo_operator;
REVOKE ALL ON FUNCTION operator_payment_event(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operator_payment_event(uuid, text) TO telvo_operator;

-- ═══ M5: Schutz veröffentlichter Versionen nicht mehr über frei setzbare Sitzungsvariable ═══════════════════════════════
-- app.erasing konnte jede Verbindung setzen. Jetzt entscheidet die LOGIN-Rolle (session_user; auch FK-Kaskaden aus einem DELETE der Kunden-Rolle laufen als Tabelleneigentümer, behalten aber ihre Login-Rolle): nur Betreiber/Eigentümer-Login darf löschen.
CREATE OR REPLACE FUNCTION assistant_configs_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'draft' AND session_user NOT IN ('telvo_owner', 'telvo_operator') THEN RAISE EXCEPTION 'Veröffentlichte Versionen können nicht gelöscht werden' USING ERRCODE = 'TV001'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.state IN ('veroeffentlicht', 'abgeloest') AND (NEW.model IS DISTINCT FROM OLD.model OR NEW.version IS DISTINCT FROM OLD.version OR NEW.state = 'draft'
       OR (OLD.state = 'abgeloest' AND NEW.state <> 'abgeloest') OR NEW.note IS DISTINCT FROM OLD.note) THEN
    RAISE EXCEPTION 'Veröffentlichte Versionen sind unveränderlich' USING ERRCODE = 'TV001';
  END IF;
  RETURN NEW;
END $$;

-- ═══ N8: Pseudonym mit Geheimsalz (HMAC) statt SHA-256; Akteur-Pseudonymisierung im Audit; Aufbewahrung Telefonie-Ereignisse ═══
-- Das Salz liegt in einer Tabelle ohne jedes Recht für die Laufzeitrollen (nur telvo_owner/SECURITY-DEFINER-Funktionen).
CREATE TABLE secret_material (key text PRIMARY KEY, value bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE secret_material ENABLE ROW LEVEL SECURITY; ALTER TABLE secret_material FORCE ROW LEVEL SECURITY;
CREATE POLICY definer_all ON secret_material TO telvo_owner USING (true) WITH CHECK (true);
INSERT INTO secret_material (key, value) VALUES ('tenant_pseudonym_salt', sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')));

-- HMAC-SHA256 ohne Erweiterung (RFC 2104; Block 64 Byte)
CREATE FUNCTION hmac_sha256(k bytea, m bytea) RETURNS bytea LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE kk bytea := k; ip bytea := ''::bytea; op bytea := ''::bytea; i int; b int;
BEGIN
  IF length(kk) > 64 THEN kk := sha256(kk); END IF;
  kk := kk || decode(repeat('00', 64 - length(kk)), 'hex');
  FOR i IN 0..63 LOOP
    b := get_byte(kk, i);
    ip := ip || set_byte('\x00'::bytea, 0, b # 54);
    op := op || set_byte('\x00'::bytea, 0, b # 92);
  END LOOP;
  RETURN sha256(op || sha256(ip || m));
END $$;

CREATE OR REPLACE FUNCTION tenants_erasure_archive() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_days int; v_pseudo text; v_emails text[]; v_salt bytea;
BEGIN
  -- nur wenn die LOGIN-Rolle Betreiber/Eigentümer ist (die frei setzbare Sitzungsvariable allein genügt nicht)
  IF coalesce(current_setting('app.erasing', true), '') <> '1' OR session_user NOT IN ('telvo_operator', 'telvo_owner') THEN RETURN OLD; END IF;
  SELECT value INTO v_salt FROM secret_material WHERE key = 'tenant_pseudonym_salt';
  v_pseudo := encode(hmac_sha256(v_salt, convert_to('telvo-erased:' || OLD.id::text, 'UTF8')), 'hex');
  SELECT retain_days INTO v_days FROM retention_policies WHERE key = 'invoice_archive'; v_days := coalesce(v_days, 3650);
  IF v_days > 0 THEN
    INSERT INTO invoice_archive (tenant_pseudonym, provider_ref, number, amount_cents, currency, status, issued_at, operator_ref, keep_until)
      SELECT v_pseudo, i.provider_ref, i.number, i.amount_cents, i.currency, i.status, i.issued_at, i.operator_ref, now() + make_interval(days => v_days) FROM invoices i WHERE i.tenant_id = OLD.id;
  END IF;
  SELECT coalesce(array_agg(u.email), '{}') INTO v_emails FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = OLD.id
     AND NOT EXISTS (SELECT 1 FROM memberships m2 WHERE m2.user_id = m.user_id AND m2.tenant_id <> OLD.id);
  UPDATE marketing_consents SET revoked_at = coalesce(revoked_at, now()), confirm_token_hash = NULL WHERE email = ANY (v_emails);
  -- Audit-Zeilen des gelöschten Mandanten bleiben (kurz) bestehen, verlieren aber Personenbezug: Akteur-ID und Details werden entfernt (Aktion und Zeit bleiben).
  UPDATE audit_log SET actor = CASE WHEN actor LIKE 'user:%' THEN 'user:geloescht' ELSE actor END, detail = '{}'::jsonb WHERE tenant_id = OLD.id;
  RETURN OLD;
END $$;

INSERT INTO retention_policies (key, retain_days, basis, legal_note) VALUES
 ('telephony_events',            30, 'Eingang des Ereignisses (verarbeitet bzw. ignoriert)',                          'PLATZHALTER: technische Aufbewahrung der Anbieter-Ereignisse; rechtlich zu klären.'),
 ('telephony_events_unresolved', 90, 'Eingang des Ereignisses (offen, fehlgeschlagen oder Dead-Letter)',             'PLATZHALTER: offene/fehlgeschlagene Ereignisse werden nach dieser Frist gelöscht; rechtlich zu klären.');

CREATE OR REPLACE FUNCTION operator_purge_expired(p_actor text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb := '{}'; n int; d int; v_ph text[];
BEGIN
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
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'telephony_events';
  DELETE FROM telephony_events WHERE status IN ('processed', 'ignored') AND received_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('telephony_events', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'telephony_events_unresolved';
  DELETE FROM telephony_events WHERE status IN ('received', 'failed', 'dead') AND received_at < now() - make_interval(days => d); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('telephony_events_unresolved', n);
  r := r || jsonb_build_object('technisch', housekeeping_expired());
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'aufbewahrung.bereinigt', jsonb_build_object('geloescht', r, 'platzhalter_regeln', to_jsonb(v_ph)));
  RETURN r;
END $$;

-- ═══ M6: Mailversand des Workers nur über feste Vorlagen ═════════════════════════════════════════════════════════════════
-- Betreff und Text entstehen ausschließlich HIER aus festen Vorlagen (Texte identisch zu server/modules/mail-templates.mjs bzw. notify.mjs; ein Test vergleicht beide).
-- Einziger Freitext-Parameter ist der Assistentenname (vom KUNDEN gewählt, wird von URLs/Markup/Steuerzeichen bereinigt und auf 60 Zeichen gekürzt).
DROP FUNCTION provisioner_enqueue_mail(uuid, text, text, text, text);
CREATE FUNCTION mail_plain_text(p text, p_max int DEFAULT 60) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT left(btrim(regexp_replace(translate(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(p, ''),
      '[\x01-\x1f\x7f\u2028\u2029]+', ' ', 'g'),
      '(https?|ftp|file|javascript|data|mailto):\S*', '', 'gi'),
      'www\.\S*', '', 'gi'),
      '\S+@\S+', '', 'g'),
      '\S+\.[A-Za-z]{2,}\S*', '', 'g'),
    '<>"`[]{}|\„“”', ''), '\s+', ' ', 'g')), greatest(p_max, 1)) $$;

CREATE FUNCTION provisioner_notify(p_job uuid, p_template text, p_assistant text, p_simulated boolean, p_driver text) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE j provisioning_jobs; u users; v_id bigint; v_name text := coalesce(nullif(mail_plain_text(p_assistant, 60), ''), '(ohne Namen)'); v_subject text; v_body text; v_sign text := E'\n\nIhr Telvo-Team';
BEGIN
  IF p_template = 'onboarding_ready' THEN
    v_subject := 'Telvo: Ihr Assistent ist bereit zur Prüfung';
    v_body := E'Guten Tag,\n\nIhr Assistent „' || v_name || E'“ wurde eingerichtet und automatisch getestet. Bitte prüfen Sie das Testgespräch im Kundenportal und geben Sie ihn frei.\n'
      || CASE WHEN coalesce(p_simulated, false) THEN E'\nHINWEIS: Dieser Durchlauf ist eine Simulation (Testmodus). Es wird keine Rufnummer geschaltet und nichts aktiviert.\n' ELSE '' END || v_sign;
  ELSIF p_template = 'onboarding_failed' THEN
    v_subject := 'Telvo: Die Einrichtung konnte nicht abgeschlossen werden';
    v_body := E'Guten Tag,\n\ndie Einrichtung Ihres Assistenten konnte nicht abgeschlossen werden.\nNach mehreren Versuchen konnte ein technischer Schritt nicht abgeschlossen werden.\n\nSie können sie im Kundenportal erneut starten oder Ihre Angaben anpassen.' || v_sign;
  ELSIF p_template = 'onboarding_sandbox_done' THEN
    v_subject := 'Telvo: Testbetrieb abgeschlossen (nicht aktiv)';
    v_body := E'Guten Tag,\n\nSie haben „' || v_name || E'“ im Testmodus freigegeben. Der Assistent ist NICHT aktiv und nimmt keine Anrufe an. Für die Live-Schaltung ist ein eingerichteter Telefonieanbieter erforderlich.' || v_sign;
  ELSIF p_template = 'assistant_activated' THEN
    v_subject := 'Telvo: Ihr Assistent ist aktiv';
    v_body := E'Guten Tag,\n\nIhr Assistent „' || v_name || E'“ ist aktiviert und nimmt Anrufe an. Status und Einstellungen finden Sie im Kundenportal.' || v_sign;
  ELSE RAISE EXCEPTION 'Vorlage nicht erlaubt' USING ERRCODE = 'TV001'; END IF;
  SELECT * INTO j FROM provisioning_jobs WHERE id = p_job AND tenant_id = app_tenant();
  IF NOT FOUND THEN RAISE EXCEPTION 'Auftrag nicht gefunden' USING ERRCODE = 'TV002'; END IF;
  SELECT * INTO u FROM users WHERE id = j.requested_by;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO email_outbox (stream, template, to_email, subject, body_text, user_id, tenant_id, driver) VALUES ('transactional', p_template, u.email, v_subject, v_body, u.id, j.tenant_id, left(coalesce(p_driver, 'outbox'), 30)) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION provisioner_notify(uuid, text, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION provisioner_notify(uuid, text, text, boolean, text) TO telvo_provisioner;

-- Modus und Telefonie-Angaben eines Auftrags ändern sich nur im Schritt „provisioning → testing“ (Bereitstellung); beim Anlegen sind sie leer.
CREATE FUNCTION provisioning_jobs_mode_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'telvo_owner' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.mode IS NOT NULL OR NEW.telephony IS DISTINCT FROM '{}'::jsonb THEN RAISE EXCEPTION 'Modus/Telefonie nicht beim Anlegen setzbar' USING ERRCODE = 'TV001'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.mode IS DISTINCT FROM OLD.mode OR NEW.telephony IS DISTINCT FROM OLD.telephony) AND NOT (OLD.stage = 'provisioning' AND NEW.stage = 'testing') THEN
    RAISE EXCEPTION 'Modus/Telefonie nur im Bereitstellungsschritt änderbar' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER provisioning_jobs_mode_guard BEFORE INSERT OR UPDATE ON provisioning_jobs FOR EACH ROW EXECUTE FUNCTION provisioning_jobs_mode_guard();

-- ═══ N5: Audit-Akteur, Unterdrückungsliste, Ereigniseingang ═════════════════════════════════════════════════════════════
-- Die Kunden-API darf nur Einträge mit Akteur „user:<uuid>“, „system“ oder „anbieter“ schreiben (kein „operator:“/„worker:“-Akteur fälschbar) und nur mit kleinen Details.
CREATE FUNCTION audit_log_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'telvo_owner' THEN RETURN NEW; END IF;
  IF NEW.actor !~ '^(user:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|system|anbieter)$' THEN RAISE EXCEPTION 'Audit-Akteur nicht zulässig' USING ERRCODE = 'TV001'; END IF;
  IF octet_length(NEW.detail::text) > 8192 OR length(NEW.action) > 100 THEN RAISE EXCEPTION 'Audit-Eintrag zu groß' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER audit_log_insert_guard BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_insert_guard();

-- Manuelle Unterdrückungen setzt nur der Betreiber; die Anwendung (Webhook) darf bounce/complaint eintragen, aber nichts ändern.
REVOKE UPDATE ON email_suppressions FROM telvo_app;
CREATE FUNCTION email_suppressions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'telvo_owner' AND NEW.reason NOT IN ('bounce', 'complaint') THEN RAISE EXCEPTION 'Manuelle Unterdrückung nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER email_suppressions_guard BEFORE INSERT ON email_suppressions FOR EACH ROW EXECUTE FUNCTION email_suppressions_guard();

-- Ereigniseingang: Größe und offene Warteschlange begrenzt (fail closed, ERRCODE TV005 → 503), damit der Eingang nicht überflutet werden kann.
CREATE OR REPLACE FUNCTION telephony_event_register(p_event_id text, p_type text, p_did text, p_ref text, p_payload jsonb) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v bigint;
BEGIN
  IF octet_length(coalesce(p_payload, '{}')::text) > 8192 THEN RAISE EXCEPTION 'Ereignis zu groß' USING ERRCODE = 'TV004'; END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM telephony_events WHERE status IN ('received', 'failed', 'dead') LIMIT 20000) x) >= 20000 THEN RAISE EXCEPTION 'Ereigniswarteschlange voll' USING ERRCODE = 'TV005'; END IF;
  INSERT INTO telephony_events (event_id, type, did, call_ref, payload) VALUES (p_event_id, p_type, p_did, p_ref, coalesce(p_payload, '{}')) ON CONFLICT (event_id) DO NOTHING RETURNING id INTO v;
  RETURN v;   -- NULL = Duplikat (Replay)
END $$;

-- ═══ N4: Übergabe-Kontingent mit wählbarer Obergrenze je Teilnetz (für den gemeinsamen Eimer „unbekannt“) ════════════════════════
CREATE FUNCTION create_handover(p_hash text, p_model jsonb, p_subnet text, p_limit int) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_sub text := coalesce(nullif(left(p_subnet, 64), ''), 'unbekannt'); v_total int; v_n int; v_evicted int := 0; v_lim int := least(greatest(coalesce(p_limit, 20), 5), 500);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('handover:' || v_sub));
  DELETE FROM onboarding_handovers WHERE token_hash IN (SELECT token_hash FROM onboarding_handovers WHERE expires_at < now() OR consumed_at IS NOT NULL LIMIT 500);
  SELECT count(*) INTO v_n FROM onboarding_handovers WHERE subnet_hash = v_sub;
  IF v_n >= v_lim THEN RETURN 'subnet_limit'; END IF;
  SELECT count(*) INTO v_total FROM onboarding_handovers;
  IF v_total >= 5000 THEN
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
REVOKE ALL ON FUNCTION create_handover(text, jsonb, text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_handover(text, jsonb, text, int) TO telvo_app;
