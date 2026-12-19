-- 0001_core: Kernschema mit Mandantentrennung (Row-Level-Security). Ausführung als telvo_owner.
-- Vorläufiger Entwurf nach docs/plattform-architektur.md, Abschnitt 3 (noch nicht als CTO-bestätigt behandeln).

CREATE FUNCTION app_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'entwurf' CHECK (status IN ('entwurf', 'aktiv', 'pausiert')),
  region text NOT NULL DEFAULT 'eu',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_config (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version int NOT NULL CHECK (version > 0),
  model jsonb NOT NULL,                    -- TelvoModel (Schema v3, später v4)
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, version)
);

CREATE TABLE knowledge_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'faq',
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  body text NOT NULL CHECK (length(body) <= 4000),
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX knowledge_items_tenant_idx ON knowledge_items (tenant_id);
CREATE INDEX knowledge_items_fts_idx ON knowledge_items USING gin (to_tsvector('german', title || ' ' || body));

CREATE TABLE phone_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  did_e164 text NOT NULL UNIQUE CHECK (did_e164 ~ '^\+[1-9][0-9]{6,14}$'),   -- eine Zielnummer gehört genau einem Mandanten
  provider text NOT NULL DEFAULT 'unbekannt',
  status text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv', 'pausiert')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX phone_routes_tenant_idx ON phone_routes (tenant_id);

CREATE TABLE calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  openai_session_id text UNIQUE,
  direction text NOT NULL CHECK (direction IN ('eingehend', 'ausgehend')),
  status text NOT NULL DEFAULT 'klingelt' CHECK (status IN ('klingelt', 'aktiv', 'beendet', 'fehlgeschlagen', 'abgewiesen')),
  caller_hash text,                        -- HMAC, nie Klartext
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  close_reason text,
  billed_seconds int,
  usage_confirmed boolean NOT NULL DEFAULT false,
  outcome text
);
CREATE INDEX calls_tenant_status_idx ON calls (tenant_id, status);

CREATE TABLE call_events (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  call_id uuid NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  event_id text,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',     -- ohne Gesprächsinhalt
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX call_events_dedup_idx ON call_events (call_id, event_id) WHERE event_id IS NOT NULL;

CREATE TABLE usage_events (
  id bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  call_id uuid REFERENCES calls(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('live_seconds', 'tool_call')),
  quantity int NOT NULL CHECK (quantity >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_events_tenant_idx ON usage_events (tenant_id, created_at);

CREATE TABLE consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind text NOT NULL,
  text_version text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE audit_log (                    -- append-only: Laufzeitrolle erhält nur INSERT und SELECT
  id bigserial PRIMARY KEY,
  tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  actor text NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_deliveries (           -- Dedup eingehender Webhooks; nur über Funktion erreichbar
  webhook_id text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- Row-Level-Security: fail-closed. Ohne gesetzten Kontext ist app_tenant() NULL und liefert keine Zeilen.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_config','knowledge_items','phone_routes','calls','call_events','usage_events','consents','audit_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants USING (id = app_tenant()) WITH CHECK (id = app_tenant());
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;      -- ohne Policy: Laufzeitrolle sieht nichts
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;

-- Die SECURITY-DEFINER-Funktionen laufen als telvo_owner. Wegen FORCE ROW LEVEL SECURITY brauchen sie eigene, eng begrenzte Policies
-- (nur für die Rolle telvo_owner, die zur Laufzeit nie verwendet wird).
CREATE POLICY definer_insert ON tenants FOR INSERT TO telvo_owner WITH CHECK (true);
CREATE POLICY definer_read ON tenants FOR SELECT TO telvo_owner USING (true);
CREATE POLICY definer_read ON phone_routes FOR SELECT TO telvo_owner USING (true);
CREATE POLICY definer_all ON webhook_deliveries TO telvo_owner USING (true) WITH CHECK (true);

-- Funktionen für Zugriffe, bei denen der Mandant noch nicht feststeht. SECURITY DEFINER, Suchpfad fixiert, minimale Rückgabe.
CREATE FUNCTION create_tenant(p_name text, p_region text DEFAULT 'eu') RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ INSERT INTO tenants (name, region) VALUES (p_name, p_region) RETURNING id $$;

CREATE FUNCTION resolve_route(p_did text) RETURNS TABLE (tenant_id uuid, route_status text, tenant_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT r.tenant_id, r.status, t.status FROM phone_routes r JOIN tenants t ON t.id = r.tenant_id WHERE r.did_e164 = p_did $$;

CREATE FUNCTION register_webhook_delivery(p_id text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ BEGIN
  INSERT INTO webhook_deliveries (webhook_id) VALUES (p_id) ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;

GRANT USAGE ON SCHEMA public TO telvo_app;
REVOKE ALL ON FUNCTION create_tenant(text, text), resolve_route(text), register_webhook_delivery(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_tenant(), create_tenant(text, text), resolve_route(text), register_webhook_delivery(text) TO telvo_app;

GRANT SELECT, UPDATE, DELETE ON tenants TO telvo_app;                       -- Anlegen nur über create_tenant
GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_config, knowledge_items, phone_routes, calls, call_events, usage_events, consents TO telvo_app;
GRANT SELECT, INSERT ON audit_log TO telvo_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO telvo_app;
