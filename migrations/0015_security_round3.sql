-- 0015_security_round3: Korrekturen aus der dritten Sicherheitsrunde (Prüfung von Telvo Assist und der Plattformbausteine). Ältere Migrationen bleiben unverändert.
--  1. Refresh-Toleranzfenster (sessions.refresh_prev / refresh_rotated_at): wiederholte Vorlage des GERADE rotierten Tokens (verlorene Antwort, parallele Anfrage) widerruft die Sitzung nicht mehr.
--  2. Änderungsfeed: Cursor werden erst beim COMMIT vergeben (DEFERRABLE INITIALLY DEFERRED Constraint-Trigger). Vorher hielt die Zeile in change_counters die Sperre von der ersten bis zur letzten
--     Anweisung der Transaktion (Sperrdauer = Transaktionsdauer, Deadlock-Risiko bei gleichzeitigen Anruf-/Entwurfs-Schreibvorgängen). Jetzt wird die Sperre erst ganz am Ende gehalten, nach allen anderen Sperren.
--  3. assist_usage.hits: Verweigerungszeilen (quota/rate_limited) werden je Stunde und Schlüssel aggregiert (eine Zeile mit Zähler statt einer Zeile je Anfrage); Auswertung und Budgetwarnung angepasst.
--  4. Rechte: spaltenweise UPDATE-Rechte für assist_usage/assist_proposals (+ idempotency_keys.created_at); platform_housekeeping() nur noch für Worker/Betrieb (nicht mehr für die Anwendungsrolle).

-- ── 1. Refresh-Toleranzfenster ─────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE sessions ADD COLUMN refresh_prev text, ADD COLUMN refresh_rotated_at timestamptz;     -- Hash des unmittelbar vorherigen Refresh-Tokens und Zeitpunkt der Rotation
CREATE INDEX sessions_refresh_prev_idx ON sessions (refresh_prev) WHERE refresh_prev IS NOT NULL;
GRANT UPDATE (refresh_prev, refresh_rotated_at) ON sessions TO telvo_app;

-- ── 2. Cursor erst beim Commit vergeben ────────────────────────────────────────────────────────────────────────────────────
DROP TRIGGER IF EXISTS change_capture_assistants ON assistants;
DROP TRIGGER IF EXISTS change_capture_routes ON phone_routes;
DROP TRIGGER IF EXISTS change_capture_subscriptions ON subscriptions;
DROP TRIGGER IF EXISTS change_capture_jobs_ins ON provisioning_jobs;
DROP TRIGGER IF EXISTS change_capture_jobs_upd ON provisioning_jobs;
DROP TRIGGER IF EXISTS change_capture_calls_ins ON calls;
DROP TRIGGER IF EXISTS change_capture_calls_upd ON calls;
DROP TRIGGER IF EXISTS change_capture_members ON memberships;
DROP TRIGGER IF EXISTS change_capture_configs_ins ON assistant_configs;
DROP TRIGGER IF EXISTS change_capture_configs_upd ON assistant_configs;

CREATE CONSTRAINT TRIGGER change_capture_assistants AFTER INSERT OR UPDATE OR DELETE ON assistants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_routes AFTER INSERT OR UPDATE OR DELETE ON phone_routes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_subscriptions AFTER INSERT OR UPDATE OR DELETE ON subscriptions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_jobs_ins AFTER INSERT OR DELETE ON provisioning_jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_jobs_upd AFTER UPDATE ON provisioning_jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.stage IS DISTINCT FROM NEW.stage) EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_calls_ins AFTER INSERT ON calls DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_calls_upd AFTER UPDATE ON calls DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_members AFTER INSERT OR UPDATE OR DELETE ON memberships DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_configs_ins AFTER INSERT OR DELETE ON assistant_configs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION change_capture();
CREATE CONSTRAINT TRIGGER change_capture_configs_upd AFTER UPDATE ON assistant_configs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.rev IS DISTINCT FROM NEW.rev OR OLD.state IS DISTINCT FROM NEW.state OR OLD.version IS DISTINCT FROM NEW.version) EXECUTE FUNCTION change_capture();

COMMENT ON FUNCTION change_emit(uuid, text, uuid, bigint, text) IS 'Wird nur aus den DEFERRED-Triggern aufgerufen (Commit-Zeitpunkt): die Zählersperre dauert nur bis zum Ende des Commits, nicht der ganzen Transaktion.';

-- ── 3. Aggregierte Verweigerungszeilen ─────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE assist_usage ADD COLUMN hits int NOT NULL DEFAULT 1 CHECK (hits >= 1);
CREATE INDEX assist_usage_denied_idx ON assist_usage (kind, status, error_class, at) WHERE status IN ('quota', 'rate_limited');

CREATE OR REPLACE FUNCTION operator_assist_usage(p_days int DEFAULT 7) RETURNS TABLE (day date, kind text, scope text, requests bigint, ok bigint, errors bigint, quota_denied bigint, rate_limit_hits bigint,
  input_tokens bigint, output_tokens bigint, cached_tokens bigint, audio_seconds numeric, avg_latency_ms int, cost_estimate_micro_eur bigint, injection_suspects bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT (at AT TIME ZONE 'UTC')::date, u.kind, u.scope, sum(hits)::bigint, coalesce(sum(hits) FILTER (WHERE status = 'ok'), 0)::bigint, coalesce(sum(hits) FILTER (WHERE status = 'error'), 0)::bigint,
         coalesce(sum(hits) FILTER (WHERE status = 'quota'), 0)::bigint, coalesce(sum(hits) FILTER (WHERE rate_limit_hit), 0)::bigint, coalesce(sum(input_tokens), 0)::bigint, coalesce(sum(output_tokens), 0)::bigint,
         coalesce(sum(cached_tokens), 0)::bigint, coalesce(sum(audio_seconds), 0), avg(latency_ms)::int, sum(cost_estimate_micro_eur)::bigint, count(*) FILTER (WHERE 'injektion_verdacht' = ANY (flags))
    FROM assist_usage u WHERE at >= now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 400))
   GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3 $$;

CREATE OR REPLACE FUNCTION assist_budget_warning(p_scope text, p_used int, p_limit int) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_scope NOT IN ('global_tag', 'netz_tag', 'mandant_tag', 'global_tokens', 'mandant_tokens') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM operator_log WHERE action = 'assist.budget.warnung' AND detail->>'bereich' = p_scope AND at > now() - interval '1 hour') THEN RETURN; END IF;
  INSERT INTO operator_log (actor, action, detail) VALUES ('system:assist', 'assist.budget.warnung', jsonb_build_object('bereich', p_scope, 'verbraucht', p_used, 'limit', p_limit, 'hinweis', 'Tageskontingent von Telvo Assist erreicht: Missbrauch/Ansturm prüfen oder Limit bewusst anheben (TELVO_ASSIST_*).'));
END $$;

-- ── 4. Rechte ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE UPDATE ON assist_usage FROM telvo_app;
GRANT UPDATE (status, provider, model, input_tokens, output_tokens, cached_tokens, audio_seconds, latency_ms, error_class, cost_estimate_micro_eur, flags, conversation_id, hits) ON assist_usage TO telvo_app;
REVOKE UPDATE ON assist_proposals FROM telvo_app;
GRANT UPDATE (status, decided_at, decided_by) ON assist_proposals TO telvo_app;
REVOKE EXECUTE ON FUNCTION platform_housekeeping() FROM telvo_app;       -- globale Bereinigung aller Mandanten: nur Worker (telvo_provisioner) und Betrieb (telvo_operator)
GRANT UPDATE (created_at) ON idempotency_keys TO telvo_app;               -- Übernahme eines abgebrochenen Schlüssels erneuert created_at (Idempotenz-Fenster beginnt neu)
