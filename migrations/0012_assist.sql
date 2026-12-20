-- 0012: Telvo Assist (Produkt- und Einrichtungsassistent, Text + Voice-Nutzung) – Kern.
--  1. assist_settings        zentraler DB-Schalter (Kill-Switch ohne Neustart); nur über Betreiberfunktion änderbar
--  2. assist_conversations / assist_messages   öffentliche (ohne Mandant, nur im signierten Systemkontext) und Portal-Unterhaltungen (RLS je Mandant)
--  3. assist_proposals       Änderungsvorschläge (nichts wird ohne ausdrückliche Bestätigung übernommen)
--  4. assist_usage           Nutzung/Kosten getrennt nach Text/Voice, Kontingentreservierung, Rate-Limit-Treffer
--  5. Betreiberfunktionen (Schalter, Auswertung), Betreiberwarnung bei Budgetüberschreitung, Aufbewahrung (PLATZHALTER)
-- Keine Gesprächsinhalte im Audit-Log; Nachrichten liegen nur in assist_messages (mandantengetrennt, mit dem Mandanten gelöscht).

-- ── 1. Schalter ───────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE assist_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),         -- genau eine Zeile
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'migration'
);
INSERT INTO assist_settings DEFAULT VALUES;
ALTER TABLE assist_settings ENABLE ROW LEVEL SECURITY; ALTER TABLE assist_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY read_all ON assist_settings FOR SELECT USING (true);
CREATE POLICY definer_all ON assist_settings TO telvo_owner USING (true) WITH CHECK (true);
GRANT SELECT ON assist_settings TO telvo_app;               -- Schreiben nur über operator_assist_set()

-- ── 2. Unterhaltungen ─────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE assist_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),            -- nicht erratbar (UUID v4)
  kind text NOT NULL CHECK (kind IN ('public', 'portal')),
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  assistant_id uuid REFERENCES assistants(id) ON DELETE CASCADE,
  owner_hash text,                                          -- öffentlich: SHA-256 des Sitzungstokens (Eigentum = Besitz des Tokens)
  area text NOT NULL DEFAULT 'allgemein',
  message_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK ((kind = 'public' AND tenant_id IS NULL AND user_id IS NULL AND owner_hash IS NOT NULL)
      OR (kind = 'portal' AND tenant_id IS NOT NULL AND user_id IS NOT NULL AND owner_hash IS NULL))
);
CREATE INDEX assist_conversations_user_idx ON assist_conversations (tenant_id, user_id, updated_at DESC);
CREATE INDEX assist_conversations_updated_idx ON assist_conversations (updated_at);

CREATE TABLE assist_messages (
  id bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES assist_conversations(id) ON DELETE CASCADE,
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,  -- für die Zeilensicherheit (NULL = öffentlich)
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL CHECK (length(content) <= 8000),
  meta jsonb NOT NULL DEFAULT '{}',                         -- Quellen-IDs, Folgefragen, Markierungen – keine Tool-Ergebnisse
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assist_messages_conv_idx ON assist_messages (conversation_id, id);

-- ── 3. Vorschläge ─────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE assist_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES assist_conversations(id) ON DELETE SET NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  area text NOT NULL,
  ops jsonb NOT NULL,                                       -- eingeschränkter Patch [{path, wert, grund}] auf das TelvoModel (nur Whitelist-Pfade)
  preview jsonb NOT NULL,                                   -- serverseitig berechnete Vorschau [{path, label, alt, wert, grund, critical}]
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'vorgeschlagen' CHECK (status IN ('vorgeschlagen', 'bestaetigt_uebernommen', 'verworfen', 'abgelaufen')),
  base_rev int NOT NULL,                                    -- Revision des Entwurfs, auf dem der Vorschlag beruht (0 = noch kein Entwurf)
  base_version int,                                         -- aktive Version zum Zeitpunkt des Vorschlags
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX assist_proposals_tenant_idx ON assist_proposals (tenant_id, assistant_id, status);

-- ── 4. Nutzung ────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE assist_usage (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK (kind IN ('text', 'voice')),
  scope text NOT NULL CHECK (scope IN ('public', 'portal')),
  tenant_id uuid REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  subnet_hash text,                                         -- öffentlich: HMAC des Teilnetzes (nie die IP-Adresse)
  conversation_id uuid,                                     -- bewusst ohne Fremdschlüssel: Nutzung überlebt das Löschen der Unterhaltung
  provider text,
  model text,
  input_tokens int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  cached_tokens int NOT NULL DEFAULT 0,
  audio_seconds numeric(10,2) NOT NULL DEFAULT 0,
  latency_ms int,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'ok', 'error', 'quota', 'rate_limited', 'refused')),
  error_class text,
  cost_estimate_micro_eur bigint,                           -- NULL = unbekannt (Preistabelle ist ein konfigurierbarer PLATZHALTER); nur eine Schätzung
  rate_limit_hit boolean NOT NULL DEFAULT false,
  flags text[] NOT NULL DEFAULT '{}'                        -- z. B. injektion_verdacht (Telemetrie, kein alleiniger Schutz)
);
CREATE INDEX assist_usage_tenant_idx ON assist_usage (tenant_id, at);
CREATE INDEX assist_usage_subnet_idx ON assist_usage (subnet_hash, at) WHERE scope = 'public';
CREATE INDEX assist_usage_at_idx ON assist_usage (at);

-- Zeilensicherheit: Mandantenzeilen nur im Mandantenkontext; mandantenlose (öffentliche) Zeilen nur im signierten Systemkontext (db.system()).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['assist_conversations', 'assist_messages', 'assist_proposals', 'assist_usage'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT app_tenant())) WITH CHECK (tenant_id = (SELECT app_tenant()))', t);
    EXECUTE format('CREATE POLICY definer_all ON %I TO telvo_owner USING (true) WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['assist_conversations', 'assist_messages', 'assist_usage'] LOOP
    EXECUTE format('CREATE POLICY public_scope ON %I USING (tenant_id IS NULL AND (SELECT app_system())) WITH CHECK (tenant_id IS NULL AND (SELECT app_system()))', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON assist_conversations TO telvo_app;
GRANT SELECT, INSERT, DELETE ON assist_messages TO telvo_app;
GRANT SELECT, INSERT, UPDATE ON assist_proposals, assist_usage TO telvo_app;
GRANT USAGE ON SEQUENCE assist_messages_id_seq, assist_usage_id_seq TO telvo_app;

-- ── 5. Betreiberfunktionen ────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION operator_assist_set(p_enabled boolean, p_actor text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE assist_settings SET enabled = coalesce(p_enabled, true), updated_at = now(), updated_by = left(coalesce(p_actor, 'unbekannt'), 120);
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'assist.schalter', jsonb_build_object('aktiv', coalesce(p_enabled, true)));
END $$;
CREATE FUNCTION operator_assist_status() RETURNS TABLE (enabled boolean, updated_at timestamptz, updated_by text) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT enabled, updated_at, updated_by FROM assist_settings $$;

-- Auswertung je Tag/Art/Sitzungsart (ohne Inhalte, ohne personenbezogene Daten). Kosten sind nur Schätzungen (NULL, solange keine Preistabelle konfiguriert ist).
CREATE FUNCTION operator_assist_usage(p_days int DEFAULT 7) RETURNS TABLE (day date, kind text, scope text, requests bigint, ok bigint, errors bigint, quota_denied bigint, rate_limit_hits bigint,
  input_tokens bigint, output_tokens bigint, cached_tokens bigint, audio_seconds numeric, avg_latency_ms int, cost_estimate_micro_eur bigint, injection_suspects bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (at AT TIME ZONE 'UTC')::date, u.kind, u.scope, count(*), count(*) FILTER (WHERE status = 'ok'), count(*) FILTER (WHERE status = 'error'), count(*) FILTER (WHERE status = 'quota'),
         count(*) FILTER (WHERE rate_limit_hit), coalesce(sum(input_tokens), 0)::bigint, coalesce(sum(output_tokens), 0)::bigint, coalesce(sum(cached_tokens), 0)::bigint, coalesce(sum(audio_seconds), 0),
         avg(latency_ms)::int, sum(cost_estimate_micro_eur)::bigint, count(*) FILTER (WHERE 'injektion_verdacht' = ANY (flags))
    FROM assist_usage u WHERE at >= now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 400))
   GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3 $$;

-- Betreiberwarnung bei Budgetüberschreitung (erscheint in operator_alerts(); höchstens eine je Stunde und Bereich). Feste Bereichsliste, nur Zahlen.
CREATE FUNCTION assist_budget_warning(p_scope text, p_used int, p_limit int) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_scope NOT IN ('global_tag', 'netz_tag', 'mandant_tag') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM operator_log WHERE action = 'assist.budget.warnung' AND detail->>'bereich' = p_scope AND at > now() - interval '1 hour') THEN RETURN; END IF;
  INSERT INTO operator_log (actor, action, detail) VALUES ('system:assist', 'assist.budget.warnung', jsonb_build_object('bereich', p_scope, 'verbraucht', p_used, 'limit', p_limit, 'hinweis', 'Tageskontingent von Telvo Assist erreicht: Missbrauch/Ansturm prüfen oder Limit bewusst anheben (TELVO_ASSIST_*).'));
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['operator_assist_set(boolean,text)', 'operator_assist_status()', 'operator_assist_usage(int)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO telvo_operator', f);
  END LOOP;
  REVOKE ALL ON FUNCTION assist_budget_warning(text, int, int) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION assist_budget_warning(text, int, int) TO telvo_app;
END $$;

-- ── Aufbewahrung (PLATZHALTER, rechtlich zu klären) ───────────────────────────────────────────────────────────────
INSERT INTO retention_policies (key, retain_days, basis, legal_note) VALUES
 ('assist_public_conversations', 3,   'letzte Nachricht einer öffentlichen (anonymen) Assist-Unterhaltung',  'PLATZHALTER: öffentliche Unterhaltungen sind anonym und kurzlebig (zusätzlich 24 h Zugriffsfrist); rechtlich zu klären.'),
 ('assist_portal_conversations', 90,  'letzte Nachricht einer Portal-Unterhaltung',                          'PLATZHALTER: Unterhaltungen mit dem Einrichtungsassistenten; Nutzer können sie jederzeit löschen; rechtlich zu klären.'),
 ('assist_proposals',            90,  'Erstellung des Vorschlags',                                           'PLATZHALTER: Nachweis, was Assist vorgeschlagen und der Kunde übernommen hat; rechtlich zu klären.'),
 ('assist_usage',                395, 'Zeitpunkt der Nutzung',                                               'PLATZHALTER: technische Nutzungs-/Kostendaten ohne Inhalte; rechtlich zu klären.');

-- housekeeping_expired() (läuft im Worker und innerhalb von operator_purge_expired) bereinigt zusätzlich die Assist-Daten.
CREATE OR REPLACE FUNCTION housekeeping_expired() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a int; b int; c int; d int; n int; r jsonb;
BEGIN
  DELETE FROM onboarding_handovers WHERE expires_at < now() OR consumed_at IS NOT NULL; GET DIAGNOSTICS a = ROW_COUNT;
  DELETE FROM bot_token_uses WHERE expires_at < now(); GET DIAGNOSTICS b = ROW_COUNT;
  DELETE FROM knowledge_items k WHERE k.kind LIKE 'dokument:%' AND NOT EXISTS (SELECT 1 FROM assistant_documents d WHERE d.tenant_id = k.tenant_id AND 'dokument:' || d.id::text = k.kind); GET DIAGNOSTICS c = ROW_COUNT;
  r := jsonb_build_object('handovers', a, 'bot_tokens', b, 'verwaiste_abschnitte', c);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'assist_public_conversations';
  DELETE FROM assist_conversations WHERE kind = 'public' AND updated_at < now() - make_interval(days => coalesce(d, 3)); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('assist_public_conversations', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'assist_portal_conversations';
  DELETE FROM assist_conversations WHERE kind = 'portal' AND updated_at < now() - make_interval(days => coalesce(d, 90)); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('assist_portal_conversations', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'assist_proposals';
  DELETE FROM assist_proposals WHERE created_at < now() - make_interval(days => coalesce(d, 90)); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('assist_proposals', n);
  SELECT retain_days INTO d FROM retention_policies WHERE key = 'assist_usage';
  DELETE FROM assist_usage WHERE at < now() - make_interval(days => coalesce(d, 395)); GET DIAGNOSTICS n = ROW_COUNT; r := r || jsonb_build_object('assist_usage', n);
  RETURN r;
END $$;
