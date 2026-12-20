-- 0002_identity_config_billing: Benutzer, Sitzungen, Mitgliedschaften, Assistenten mit Konfigurationsversionen, Tarife/Abonnements,
-- E-Mail-Ausgang (Transaktion) und Marketing-Einwilligungen. Ausführung als telvo_owner.
-- Mandantenbezogene Tabellen erhalten RLS + FORCE (tenant_id = app_tenant()). Globale Tabellen (users, sessions, …) gehören keinem Mandanten.

CREATE FUNCTION app_user() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ── Identität (global) ─────────────────────────────────────────────
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email)),
  display_name text NOT NULL DEFAULT '' CHECK (length(display_name) <= 200),
  pw_hash text NOT NULL,
  email_verified_at timestamptz,
  totp_secret_enc text,                        -- AES-256-GCM, Schlüssel aus dem Secret-Store (TELVO_DATA_KEY)
  totp_enabled_at timestamptz,
  totp_last_step bigint,                       -- verhindert Wiederverwendung desselben Codes
  recovery_hashes text[] NOT NULL DEFAULT '{}',
  failed_logins int NOT NULL DEFAULT 0,
  last_failed_at timestamptz,
  locked_until timestamptz,
  status text NOT NULL DEFAULT 'aktiv' CHECK (status IN ('aktiv', 'gesperrt', 'geloescht')),
  terms_version text,
  terms_accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE UNIQUE INDEX users_email_idx ON users (email);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,             -- SHA-256 des Tokens; der Token selbst wird nie gespeichert
  kind text NOT NULL DEFAULT 'web' CHECK (kind IN ('web', 'device')),   -- 'device' = spätere App-Sitzungen (Vorbereitung)
  mfa_ok boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  user_agent text,
  ip_hash text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

CREATE TABLE email_tokens (                    -- E-Mail-Bestätigung, Passwort-Reset: einmalig, kurzlebig, nur als Hash
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Mitgliedschaften (Benutzer ↔ Mandant) ──────────────────────────
CREATE TABLE memberships (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer', 'billing')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);

-- ── Assistenten und Konfigurationsversionen ────────────────────────
CREATE TABLE assistants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'Mein Telefonassistent' CHECK (length(name) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'entwurf' CHECK (status IN ('entwurf', 'bereit', 'aktivierung_angefragt', 'aktiv', 'pausiert')),
  active_version int,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistants_tenant_idx ON assistants (tenant_id);

CREATE TABLE assistant_configs (
  assistant_id uuid NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  version int NOT NULL CHECK (version > 0),
  state text NOT NULL CHECK (state IN ('draft', 'veroeffentlicht', 'abgeloest')),
  model jsonb NOT NULL,                        -- TelvoModel (Schema v3/v4); enthält keine Geheimnisse
  rev int NOT NULL DEFAULT 1,                  -- optimistisches Sperren des Entwurfs (If-Match)
  note text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (assistant_id, version)
);
-- höchstens ein Entwurf je Assistent
CREATE UNIQUE INDEX assistant_configs_one_draft ON assistant_configs (assistant_id) WHERE state = 'draft';

CREATE TABLE activation_requests (             -- Kunde beantragt Freischaltung; Telvo richtet Rufnummer/Telefonie ein (manueller Schritt)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  config_version int NOT NULL,
  status text NOT NULL DEFAULT 'angefragt' CHECK (status IN ('angefragt', 'in_bearbeitung', 'aktiviert', 'abgelehnt', 'zurueckgezogen')),
  note text,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ── Tarife und Abonnements (Telvo-Vertrag; NICHT die Buchungen des Assistenten) ──
CREATE TABLE plans (
  id text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9_]{1,30}$'),
  name text NOT NULL,
  monthly_cents int,                           -- NULL = nur auf Anfrage
  setup_cents int,
  setup_from boolean NOT NULL DEFAULT false,
  included_minutes int,                        -- NULL = individuell
  features jsonb NOT NULL DEFAULT '[]',
  selectable boolean NOT NULL DEFAULT true,    -- false = nur per Angebot
  sort int NOT NULL DEFAULT 0,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id text NOT NULL REFERENCES plans(id),
  plan_version int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'ausgewaehlt' CHECK (status IN ('ausgewaehlt', 'aktiv', 'zahlungsproblem', 'gekuendigt', 'beendet')),
  provider text NOT NULL DEFAULT 'none' CHECK (provider IN ('none', 'mock')),   -- echte Anbieter folgen nach Freigabe
  provider_ref text,
  simulated boolean NOT NULL DEFAULT false,
  period_start timestamptz,
  period_end timestamptz,
  cancel_requested_at timestamptz,
  pending_plan_id text REFERENCES plans(id),   -- Downgrade zum Periodenende
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ── Benachrichtigungen (Transaktion) und Marketing-Einwilligung (getrennt) ──
CREATE TABLE email_outbox (
  id bigserial PRIMARY KEY,
  stream text NOT NULL DEFAULT 'transactional' CHECK (stream IN ('transactional', 'marketing')),
  template text NOT NULL,
  to_email text NOT NULL,
  subject text NOT NULL,
  body_text text NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  tenant_id uuid REFERENCES tenants(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'suppressed')),
  driver text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX email_outbox_status_idx ON email_outbox (status, created_at);

CREATE TABLE marketing_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (email = lower(email)),
  purpose text NOT NULL DEFAULT 'produktinfo',
  text_version text NOT NULL,
  source text NOT NULL,                        -- z. B. registrierung, newsletter
  confirm_token_hash text UNIQUE,
  unsubscribe_token_hash text UNIQUE NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,                    -- Double-Opt-In
  revoked_at timestamptz,
  UNIQUE (email, purpose)
);

-- ── Row-Level-Security ─────────────────────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['assistants','assistant_configs','activation_requests','subscriptions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant())', t);
  END LOOP;
END $$;

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
-- Lesen: Zeilen des aktuellen Mandanten ODER die eigenen Mitgliedschaften (Mandantenliste nach dem Login). Schreiben nur im Mandantenkontext.
CREATE POLICY membership_read ON memberships FOR SELECT USING (tenant_id = app_tenant() OR user_id = app_user());
CREATE POLICY membership_write ON memberships FOR ALL USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());

-- Eigene Mandanten (Name/Status) sind für den angemeldeten Benutzer lesbar – nur lesend, nur über eigene Mitgliedschaft.
CREATE POLICY tenant_of_member ON tenants FOR SELECT USING (id IN (SELECT m.tenant_id FROM memberships m WHERE m.user_id = app_user()));

-- Mandant ↔ Löschung (Löschkonzept: Anforderung wird vermerkt, harte Löschung nach Frist durch Betrieb)
ALTER TABLE tenants ADD COLUMN deletion_requested_at timestamptz;

-- ── Rechte der Laufzeitrolle ───────────────────────────────────────
GRANT EXECUTE ON FUNCTION app_user() TO telvo_app;
GRANT SELECT, INSERT, UPDATE ON users TO telvo_app;                          -- kein DELETE: Löschung nur über Löschkonzept
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, email_tokens TO telvo_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON memberships, assistants, assistant_configs, activation_requests, subscriptions TO telvo_app;
GRANT SELECT ON plans TO telvo_app;                                          -- Tarife ändert nur der Betrieb per Migration
GRANT SELECT, INSERT, UPDATE ON email_outbox TO telvo_app;
GRANT SELECT, INSERT, UPDATE ON marketing_consents TO telvo_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO telvo_app;

-- ── Tarif-Stammdaten (Beträge aus site.config.mjs, Preisentscheidung des Inhabers; vor Abrechnung freigeben) ──
INSERT INTO plans (id, name, monthly_cents, setup_cents, setup_from, included_minutes, features, selectable, sort) VALUES
 ('starter',    'Starter',    9900,  49900, false, 500,  '["Grundlegende Gesprächsführung","Eine Standardintegration","Basis-Auswertungen (sofern verfügbar)","E-Mail-Support"]', true, 1),
 ('business',   'Business',   29900, 99900, false, 2500, '["Erweiterte Gesprächsabläufe","Terminprozesse","Bis zu zwei Standardintegrationen","Individuelle Wissensbasis","Erweiterte Auswertungen","Priorisierter Support"]', true, 2),
 ('enterprise', 'Enterprise', 59900, 250000, true,  NULL, '["Individuelle Gesprächsabläufe","Komplexere Systemintegrationen","Mehrere Abteilungen oder Standorte","Individuelle Konfiguration","Optionale Service-Level-Vereinbarungen"]', false, 3);

-- Funktion: Benutzer samt Mandant, Mitgliedschaft und Assistent atomar anlegen (läuft als telvo_owner, minimale Rückgabe)
CREATE POLICY definer_all ON assistants TO telvo_owner USING (true) WITH CHECK (true);
CREATE POLICY definer_all ON assistant_configs TO telvo_owner USING (true) WITH CHECK (true);
CREATE POLICY definer_all ON memberships TO telvo_owner USING (true) WITH CHECK (true);
CREATE FUNCTION register_account(p_user uuid, p_tenant_name text, p_model jsonb) RETURNS TABLE (tenant_id uuid, assistant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE v_t uuid; v_a uuid;
BEGIN
  IF p_user IS NULL OR app_user() IS DISTINCT FROM p_user THEN RAISE EXCEPTION 'Benutzerkontext fehlt oder passt nicht'; END IF;   -- nur für den im Kontext gesetzten Benutzer
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = p_user) THEN RAISE EXCEPTION 'unbekannter Benutzer'; END IF;
  INSERT INTO tenants (name) VALUES (left(p_tenant_name, 200)) RETURNING id INTO v_t;
  INSERT INTO memberships (tenant_id, user_id, role) VALUES (v_t, p_user, 'owner');
  INSERT INTO assistants (tenant_id) VALUES (v_t) RETURNING id INTO v_a;
  INSERT INTO assistant_configs (assistant_id, tenant_id, version, state, model, created_by) VALUES (v_a, v_t, 1, 'draft', p_model, p_user);
  RETURN QUERY SELECT v_t, v_a;
END $$;
REVOKE ALL ON FUNCTION register_account(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_account(uuid, text, jsonb) TO telvo_app;
