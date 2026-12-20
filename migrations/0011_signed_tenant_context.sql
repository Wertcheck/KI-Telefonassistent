-- 0011: Mandanten- und Benutzerkontext kryptografisch binden (Befund M2 der unabhängigen Prüfung).
-- Bisher las app_tenant() die frei setzbare Sitzungsvariable app.tenant_id: bei einer SQL-Einschleusung in der Kunden-Verbindung genügte
-- set_config('app.tenant_id', <fremde ID>, true), um fremde Mandantendaten zu lesen. Jetzt gilt der Kontext nur mit gültigem MAC:
--   * Die Anwendung (Node-Prozess) kennt den Schlüssel TELVO_TENANT_CTX_KEY und setzt je Transaktion app.tenant_id, app.tenant_exp, app.tenant_sig
--     (MAC = HMAC-SHA256(Schlüssel, 'T:' || id || ':' || exp), exp = Ablauf in Unix-Sekunden, höchstens 15 Minuten).
--   * Die Datenbank hält den Schlüssel nur in secret_material (kein Recht für telvo_app/telvo_provisioner/telvo_operator) und prüft in einer
--     SECURITY-DEFINER-Funktion (tenant_ctx_valid). Ein Angreifer mit reinem SQL-Zugriff kennt nur das MAC seines EIGENEN Mandanten und kann kein anderes bilden.
--   * SECURITY-DEFINER-Funktionen, die den Mandanten selbst setzen, nutzen tenant_bind_internal() (nur Eigentümer ausführbar), das mit dem Datenbankschlüssel signiert.
--   * Gleiches Verfahren für den Benutzerkontext (app.user_id/app.user_sig, Präfix 'U:').
--   * Schlüsselwechsel mit Übergangsfenster: install_tenant_ctx_key() schiebt den bisherigen Schlüssel auf „prev“; retire_tenant_ctx_prev_key() entfernt ihn.
-- Ohne installierten Schlüssel liefern app_tenant()/app_user() NULL (fail-closed). Der Schlüssel wird von db/migrate.mjs nach den Migrationen installiert.

-- ── Schlüsselmaterial: HMAC-Pads (ipad||opad, 128 Byte) – der Klartextschlüssel wird nie gespeichert ─────────────────────
CREATE FUNCTION tenant_ctx_pads(k bytea) RETURNS bytea LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE kk bytea := k; ip bytea := ''::bytea; op bytea := ''::bytea; i int; b int;
BEGIN
  IF length(kk) > 64 THEN kk := sha256(kk); END IF;
  kk := kk || decode(repeat('00', 64 - length(kk)), 'hex');
  FOR i IN 0..63 LOOP
    b := get_byte(kk, i);
    ip := ip || set_byte('\x00'::bytea, 0, b # 54);
    op := op || set_byte('\x00'::bytea, 0, b # 92);
  END LOOP;
  RETURN ip || op;
END $$;
CREATE FUNCTION tenant_ctx_mac(pads bytea, m bytea) RETURNS bytea LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS
$$ SELECT sha256(substring(pads FROM 65 FOR 64) || sha256(substring(pads FROM 1 FOR 64) || m)) $$;
REVOKE ALL ON FUNCTION tenant_ctx_pads(bytea), tenant_ctx_mac(bytea, bytea) FROM PUBLIC;

-- Schlüssel installieren/wechseln (nur telvo_owner; wird von db/migrate.mjs bzw. scripts/tenant-ctx-key.mjs aufgerufen). Der Anwendungsschlüssel ist der Text aus TELVO_TENANT_CTX_KEY;
-- HMAC-Schlüssel = SHA-256 des UTF-8-Textes (Node: gleiche Ableitung).
CREATE FUNCTION install_tenant_ctx_key(p_key text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_new bytea; v_cur bytea;
BEGIN
  IF current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'nur Eigentümer' USING ERRCODE = '42501'; END IF;
  IF p_key IS NULL OR length(p_key) < 32 THEN RAISE EXCEPTION 'Schlüssel zu kurz (mindestens 32 Zeichen)'; END IF;
  v_new := tenant_ctx_pads(sha256(convert_to(p_key, 'UTF8')));
  SELECT value INTO v_cur FROM secret_material WHERE key = 'tenant_ctx_cur';
  IF v_cur = v_new THEN RETURN 'unveraendert'; END IF;
  IF v_cur IS NOT NULL THEN
    INSERT INTO secret_material (key, value) VALUES ('tenant_ctx_prev', v_cur) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, created_at = now();
  END IF;
  INSERT INTO secret_material (key, value) VALUES ('tenant_ctx_cur', v_new) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, created_at = now();
  RETURN CASE WHEN v_cur IS NULL THEN 'installiert' ELSE 'gewechselt' END;
END $$;
CREATE FUNCTION retire_tenant_ctx_prev_key() RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user <> 'telvo_owner' THEN RAISE EXCEPTION 'nur Eigentümer' USING ERRCODE = '42501'; END IF;
  DELETE FROM secret_material WHERE key = 'tenant_ctx_prev'; RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION install_tenant_ctx_key(text), retire_tenant_ctx_prev_key() FROM PUBLIC;

-- ── Prüfung (SECURITY DEFINER liest das Schlüsselmaterial; Ergebnis nur ja/nein) ────────────────────────────────────────
CREATE FUNCTION tenant_ctx_valid(p_kind text, p_id text, p_exp text, p_sig text) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_now bigint := extract(epoch from now())::bigint; v_msg bytea; v_pads bytea;
BEGIN
  IF p_id IS NULL OR p_id = '' OR p_sig IS NULL OR p_exp IS NULL OR p_exp !~ '^[0-9]{1,12}$' OR p_sig !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  IF p_exp::bigint < v_now OR p_exp::bigint > v_now + 3600 THEN RETURN false; END IF;     -- abgelaufen bzw. unplausibel weit in der Zukunft
  v_msg := convert_to(p_kind || ':' || p_id || ':' || p_exp, 'UTF8');
  FOR v_pads IN SELECT value FROM secret_material WHERE key IN ('tenant_ctx_cur', 'tenant_ctx_prev') LOOP
    IF encode(tenant_ctx_mac(v_pads, v_msg), 'hex') = p_sig THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END $$;

CREATE OR REPLACE FUNCTION app_tenant() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE t text := nullif(current_setting('app.tenant_id', true), '');
BEGIN
  IF t IS NULL OR NOT tenant_ctx_valid('T', t, current_setting('app.tenant_exp', true), current_setting('app.tenant_sig', true)) THEN RETURN NULL; END IF;
  RETURN t::uuid;
END $$;
CREATE OR REPLACE FUNCTION app_user() RETURNS uuid LANGUAGE plpgsql STABLE AS $$
DECLARE t text := nullif(current_setting('app.user_id', true), '');
BEGIN
  IF t IS NULL OR NOT tenant_ctx_valid('U', t, current_setting('app.user_exp', true), current_setting('app.user_sig', true)) THEN RETURN NULL; END IF;
  RETURN t::uuid;
END $$;
REVOKE ALL ON FUNCTION tenant_ctx_valid(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_ctx_valid(text, text, text, text) TO telvo_app, telvo_provisioner, telvo_operator, telvo_owner;
GRANT EXECUTE ON FUNCTION app_tenant(), app_user() TO telvo_app, telvo_provisioner, telvo_operator, telvo_owner;

-- ── Interne Bindung für SECURITY-DEFINER-Funktionen (nur Eigentümer; telvo_app/provisioner/operator können sie NICHT aufrufen) ──
CREATE FUNCTION tenant_bind_internal(p_tenant text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_exp text := (extract(epoch from now())::bigint + 900)::text; v_pads bytea;
BEGIN
  IF p_tenant IS NULL OR p_tenant = '' THEN
    PERFORM set_config('app.tenant_id', '', true), set_config('app.tenant_exp', '', true), set_config('app.tenant_sig', '', true); RETURN;
  END IF;
  SELECT value INTO v_pads FROM secret_material WHERE key = 'tenant_ctx_cur';
  PERFORM set_config('app.tenant_id', p_tenant, true), set_config('app.tenant_exp', v_exp, true),
          set_config('app.tenant_sig', coalesce(encode(tenant_ctx_mac(v_pads, convert_to('T:' || p_tenant || ':' || v_exp, 'UTF8')), 'hex'), ''), true);
END $$;
REVOKE ALL ON FUNCTION tenant_bind_internal(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_bind_internal(text) TO telvo_owner;   -- DEFINER-Funktionen laufen als telvo_owner

-- ── Alle bestehenden DEFINER-Funktionen, die app.tenant_id selbst setzen, auf tenant_bind_internal() umstellen ──────────────
-- (CREATE OR REPLACE bewahrt Eigentümer, Rechte und Suchpfad; die Ersetzung wird anschließend geprüft.)
DO $$
DECLARE f record; v_def text; v_new text; n int := 0;
BEGIN
  FOR f IN SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
           WHERE ns.nspname = 'public' AND p.prosrc ~ 'set_config\(''app\.tenant_id''' AND p.proname <> 'tenant_bind_internal' LOOP
    v_def := pg_get_functiondef(f.oid);
    v_new := regexp_replace(v_def, 'set_config\(''app\.tenant_id'',\s*([A-Za-z0-9_.:]+)\s*,\s*true\)', 'tenant_bind_internal(\1)', 'g');
    IF v_new = v_def OR v_new ~ 'set_config\(''app\.tenant_id''' THEN RAISE EXCEPTION 'Funktion % konnte nicht umgestellt werden', f.proname; END IF;
    EXECUTE v_new; n := n + 1;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace WHERE ns.nspname = 'public' AND p.prosrc ~ 'set_config\(''app\.tenant_id''' AND p.proname <> 'tenant_bind_internal') THEN
    RAISE EXCEPTION 'Es verbleiben Funktionen mit ungebundenem Mandantenkontext'; END IF;
  RAISE NOTICE '% Funktionen auf tenant_bind_internal umgestellt', n;
END $$;

-- ── Richtlinien: app_tenant()/app_user() einmal je Anweisung auswerten (InitPlan) statt je Zeile ────────────────────────────
DO $$
DECLARE p record; v_q text; v_c text; v_sql text;
BEGIN
  FOR p IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND (coalesce(qual, '') ~ 'app_(tenant|user)\(\)' OR coalesce(with_check, '') ~ 'app_(tenant|user)\(\)') LOOP
    v_q := regexp_replace(p.qual, 'app_(tenant|user)\(\)', '(SELECT app_\1())', 'g');
    v_c := regexp_replace(p.with_check, 'app_(tenant|user)\(\)', '(SELECT app_\1())', 'g');
    v_sql := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
    IF p.qual IS NOT NULL THEN v_sql := v_sql || ' USING (' || v_q || ')'; END IF;
    IF p.with_check IS NOT NULL THEN v_sql := v_sql || ' WITH CHECK (' || v_c || ')'; END IF;
    EXECUTE v_sql;
  END LOOP;
END $$;

-- ═══ Identitäts-/Mail-Tabellen: nur im signierten Systemkontext (Befund M2, Teil „Tabellen ohne RLS“) ════════════════════════
-- users, sessions, email_tokens, email_outbox, marketing_consents, email_suppressions und mail_events hatten keine Zeilensicherheit: jede Einschleusung in IRGENDEINER
-- Kunden-Transaktion konnte z. B. fremde Passwort-Hashes ändern oder fremde Mails lesen. Jetzt sind sie nur sichtbar, wenn der Node-Prozess die Transaktion als Systemkontext
-- signiert hat (db.system(); MAC über 'S:system', gleicher Schlüssel). Mandanten-/Benutzer-Transaktionen (withTenant/withUser) tragen dieses Siegel nie.
-- Der Eigentümer (SECURITY-DEFINER-Funktionen) umgeht die Zeilensicherheit als Tabelleneigentümer (kein FORCE).
CREATE FUNCTION app_system() RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN RETURN tenant_ctx_valid('S', 'system', current_setting('app.sys_exp', true), current_setting('app.sys_sig', true)); END $$;
GRANT EXECUTE ON FUNCTION app_system() TO telvo_app, telvo_provisioner, telvo_operator, telvo_owner;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'sessions', 'email_tokens', 'email_outbox', 'marketing_consents', 'email_suppressions', 'mail_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY system_scope ON %I USING ((SELECT app_system())) WITH CHECK ((SELECT app_system()))', t);
  END LOOP;
END $$;

-- Teamliste und Dublettenprüfung lasen users im Mandantenkontext → schmale DEFINER-Funktionen (nur Mitglieder des signierten Mandanten)
CREATE FUNCTION tenant_members() RETURNS TABLE (user_id uuid, role text, created_at timestamptz, email text, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT m.user_id, m.role, m.created_at, u.email, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = app_tenant() ORDER BY m.created_at $$;
CREATE FUNCTION tenant_has_member_email(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = app_tenant() AND u.email = p_email) $$;
REVOKE ALL ON FUNCTION tenant_members(), tenant_has_member_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_members(), tenant_has_member_email(text) TO telvo_app;
