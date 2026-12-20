-- 0007: Zentrale, versionierte Tarifkonfiguration (nur Betreiber), Zahlungsprüfung (Betrag/Währung/Plan/Intervall), Sandbox-Zahlungstreiber,
-- Rechnungsnummern je Mandant, Betreibernachweis der Zahlung (operator_verify_payment).
-- Grundsatz: Preise und Kontingente stehen ausschließlich in `plans` (Quelle der Wahrheit). Die Kunden-API (telvo_app) kann sie nur LESEN;
-- Änderungen laufen über operator_plan_set() (Rolle telvo_operator, mit Betreiberprotokoll). Jede Änderung erzeugt eine neue Version;
-- bestehende Abos behalten ihre Version (plan_versions), bis sie verlängert werden. Preise bleiben `price_confirmed = false`, bis der Betreiber sie bestätigt.

-- ── Tarif-Werte absichern ───────────────────────────────────────────
ALTER TABLE plans ADD CONSTRAINT plans_values_check CHECK (
  (monthly_cents IS NULL OR monthly_cents BETWEEN 0 AND 10000000)
  AND (setup_cents IS NULL OR setup_cents BETWEEN 0 AND 10000000)
  AND (included_minutes IS NULL OR included_minutes BETWEEN 0 AND 10000000)
  AND yearly_discount_pct BETWEEN 0 AND 50
  AND (NOT price_confirmed OR monthly_cents IS NOT NULL));

-- ── Versionierte Tarif-Stände (unveränderlich) ──────────────────────
CREATE TABLE plan_versions (
  plan_id text NOT NULL REFERENCES plans(id),
  version int NOT NULL,
  name text NOT NULL,
  monthly_cents int,
  setup_cents int,
  included_minutes int,
  yearly_discount_pct int NOT NULL,
  price_confirmed boolean NOT NULL,
  valid_from timestamptz NOT NULL DEFAULT now(),
  changed_by text NOT NULL DEFAULT 'migration',
  PRIMARY KEY (plan_id, version)
);
INSERT INTO plan_versions (plan_id, version, name, monthly_cents, setup_cents, included_minutes, yearly_discount_pct, price_confirmed)
  SELECT id, version, name, monthly_cents, setup_cents, included_minutes, yearly_discount_pct, price_confirmed FROM plans;
GRANT SELECT ON plan_versions TO telvo_app;
CREATE FUNCTION plan_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Tarif-Versionen sind unveränderlich' USING ERRCODE = 'TV001'; END $$;
CREATE TRIGGER plan_versions_immutable BEFORE UPDATE OR DELETE ON plan_versions FOR EACH ROW EXECUTE FUNCTION plan_versions_immutable();

-- ── Abo: Sandbox-Treiber, erwarteter Betrag, Zahlungsabweichung, Karenzfrist ──
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_provider_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_provider_check CHECK (provider IN ('none', 'mock', 'manuell', 'checkout', 'sandbox'));
ALTER TABLE subscriptions DROP CONSTRAINT subscriptions_sim_consistent;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_sim_consistent CHECK ((provider IN ('mock', 'sandbox')) = simulated);   -- simuliert <=> mock/sandbox; nie mit Live-Aktivierung kombinierbar
ALTER TABLE subscriptions ADD COLUMN expected_amount_cents int CHECK (expected_amount_cents IS NULL OR expected_amount_cents >= 0),   -- beim Checkout erwarteter Betrag
                          ADD COLUMN payment_flag text CHECK (payment_flag IN ('abweichend')),                                    -- Zahlung passt nicht zur Erwartung: Abo wird NICHT aktiviert/verlängert
                          ADD COLUMN payment_flag_at timestamptz,
                          ADD COLUMN grace_until timestamptz,                                                                       -- Karenzfrist bei Zahlungsproblem
                          ADD COLUMN last_event_at timestamptz;                                                                     -- Zeitpunkt des zuletzt angewendeten Anbieter-Ereignisses (Reihenfolge)
GRANT UPDATE (expected_amount_cents, payment_flag, payment_flag_at, grace_until, last_event_at) ON subscriptions TO telvo_app;

CREATE OR REPLACE FUNCTION subscriptions_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'ausgewaehlt' AND NOT (NEW.provider = 'mock' AND NEW.status = 'aktiv') THEN RAISE EXCEPTION 'Neues Abo muss als ausgewaehlt starten' USING ERRCODE = 'TV001'; END IF;
  IF NEW.provider = 'manuell' THEN RAISE EXCEPTION 'Provider manuell nur über Betreiberbestätigung' USING ERRCODE = 'TV001'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION operator_only_subscriptions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user <> 'telvo_owner' THEN
    IF NEW.provider = 'manuell' AND OLD.provider IS DISTINCT FROM 'manuell' THEN RAISE EXCEPTION 'Vertragsbestätigung nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
    IF NEW.status = 'aktiv' AND OLD.status IS DISTINCT FROM 'aktiv' AND OLD.status NOT IN ('zahlungsproblem', 'gekuendigt') AND NEW.provider NOT IN ('mock', 'checkout', 'sandbox') THEN RAISE EXCEPTION 'Aktivierung ohne Zahlungsweg nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
    IF NEW.operator_verified_at IS DISTINCT FROM OLD.operator_verified_at THEN RAISE EXCEPTION 'Betreibernachweis nur durch den Betreiber' USING ERRCODE = 'TV001'; END IF;
  END IF;
  RETURN NEW;
END $$;

-- ── Eingehende Ereignisse: geprüfte Angaben festhalten ──────────────
ALTER TABLE billing_events DROP CONSTRAINT billing_events_result_check;
ALTER TABLE billing_events ADD CONSTRAINT billing_events_result_check CHECK (result IN ('angewendet', 'ignoriert', 'abweichend'));
ALTER TABLE billing_events ADD COLUMN amount_cents int, ADD COLUMN currency text, ADD COLUMN plan_id text, ADD COLUMN billing_interval text,
                           ADD COLUMN sig_verified boolean NOT NULL DEFAULT false,   -- Signatur wurde vor dem Anwenden geprüft (nur der Webhook-Pfad setzt true)
                           ADD COLUMN detail text CHECK (detail IS NULL OR length(detail) <= 300);
GRANT UPDATE (result, detail) ON billing_events TO telvo_app;
CREATE POLICY definer_all ON billing_events TO telvo_owner USING (true) WITH CHECK (true);

-- ── Rechnungen: fortlaufende Nummer je Mandant, Testrechnungen gekennzeichnet ──
CREATE TABLE invoice_counters (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  last_no int NOT NULL DEFAULT 0 CHECK (last_no >= 0)
);
ALTER TABLE invoice_counters ENABLE ROW LEVEL SECURITY; ALTER TABLE invoice_counters FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invoice_counters USING (tenant_id = app_tenant()) WITH CHECK (tenant_id = app_tenant());
GRANT SELECT, INSERT, UPDATE ON invoice_counters TO telvo_app;
ALTER TABLE invoices ADD COLUMN simulated boolean NOT NULL DEFAULT false, ADD COLUMN seq_no int;
CREATE UNIQUE INDEX invoices_seq_idx ON invoices (tenant_id, seq_no) WHERE seq_no IS NOT NULL;

-- ── Betreiberfunktionen ─────────────────────────────────────────────
CREATE FUNCTION operator_plans() RETURNS TABLE (id text, name text, monthly_cents int, setup_cents int, included_minutes int, yearly_discount_pct int, price_confirmed boolean, version int, selectable boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT id, name, monthly_cents, setup_cents, included_minutes, yearly_discount_pct, price_confirmed, version, selectable FROM plans ORDER BY sort $$;

-- Tarif ändern: p_changes ist ein JSON-Objekt mit den Schlüsseln monthly_cents, setup_cents, included_minutes (Ganzzahl oder null = „auf Anfrage“),
-- yearly_discount_pct (0–50) und price_confirmed (boolean). Gibt die (ggf. neue) Version zurück. Ohne tatsächliche Änderung keine neue Version.
CREATE FUNCTION operator_plan_set(p_plan text, p_changes jsonb, p_actor text) RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p plans; k text; v jsonb; n plans; changed boolean := false; nv int;
BEGIN
  IF p_actor IS NULL OR length(trim(p_actor)) = 0 THEN RAISE EXCEPTION 'Akteur fehlt' USING ERRCODE = 'TV004'; END IF;
  IF p_changes IS NULL OR jsonb_typeof(p_changes) <> 'object' THEN RAISE EXCEPTION 'Änderungen müssen ein Objekt sein' USING ERRCODE = 'TV004'; END IF;
  SELECT * INTO p FROM plans WHERE id = p_plan FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unbekannter Tarif' USING ERRCODE = 'TV002'; END IF;
  n := p;
  FOR k, v IN SELECT * FROM jsonb_each(p_changes) LOOP
    IF k IN ('monthly_cents', 'setup_cents', 'included_minutes') THEN
      IF jsonb_typeof(v) = 'null' THEN
        IF k = 'monthly_cents' THEN n.monthly_cents := NULL; ELSIF k = 'setup_cents' THEN n.setup_cents := NULL; ELSE n.included_minutes := NULL; END IF;
      ELSIF NOT (jsonb_typeof(v) = 'number' AND v::text ~ '^[0-9]{1,8}$') OR (CASE WHEN v::text ~ '^[0-9]{1,8}$' THEN v::text::bigint > 10000000 ELSE true END) THEN
        RAISE EXCEPTION '% muss eine ganze Zahl von 0 bis 10000000 sein (Cent bzw. Minuten)', k USING ERRCODE = 'TV004';
      ELSIF k = 'monthly_cents' THEN n.monthly_cents := v::text::int; ELSIF k = 'setup_cents' THEN n.setup_cents := v::text::int; ELSE n.included_minutes := v::text::int; END IF;
    ELSIF k = 'yearly_discount_pct' THEN
      IF NOT (jsonb_typeof(v) = 'number' AND v::text ~ '^[0-9]{1,2}$') OR (CASE WHEN v::text ~ '^[0-9]{1,2}$' THEN v::text::int > 50 ELSE true END) THEN RAISE EXCEPTION 'yearly_discount_pct muss eine ganze Zahl von 0 bis 50 sein' USING ERRCODE = 'TV004'; END IF;
      n.yearly_discount_pct := v::text::int;
    ELSIF k = 'price_confirmed' THEN
      IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION 'price_confirmed muss true oder false sein' USING ERRCODE = 'TV004'; END IF;
      n.price_confirmed := (v::text = 'true');
    ELSE RAISE EXCEPTION 'Unbekanntes Feld %', k USING ERRCODE = 'TV004'; END IF;
  END LOOP;
  IF n.price_confirmed AND n.monthly_cents IS NULL THEN RAISE EXCEPTION 'Ein Preis „auf Anfrage“ kann nicht als bestätigt gelten' USING ERRCODE = 'TV004'; END IF;
  changed := n.monthly_cents IS DISTINCT FROM p.monthly_cents OR n.setup_cents IS DISTINCT FROM p.setup_cents OR n.included_minutes IS DISTINCT FROM p.included_minutes
          OR n.yearly_discount_pct <> p.yearly_discount_pct OR n.price_confirmed <> p.price_confirmed;
  IF NOT changed THEN RETURN p.version; END IF;
  nv := p.version + 1;
  UPDATE plans SET monthly_cents = n.monthly_cents, setup_cents = n.setup_cents, included_minutes = n.included_minutes, yearly_discount_pct = n.yearly_discount_pct, price_confirmed = n.price_confirmed, version = nv WHERE id = p.id;
  INSERT INTO plan_versions (plan_id, version, name, monthly_cents, setup_cents, included_minutes, yearly_discount_pct, price_confirmed, changed_by)
    VALUES (p.id, nv, p.name, n.monthly_cents, n.setup_cents, n.included_minutes, n.yearly_discount_pct, n.price_confirmed, left(p_actor, 100));
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'tarif.geaendert', jsonb_build_object('plan', p.id, 'von_version', p.version, 'zu_version', nv,
    'vorher', jsonb_build_object('monthly_cents', p.monthly_cents, 'setup_cents', p.setup_cents, 'included_minutes', p.included_minutes, 'yearly_discount_pct', p.yearly_discount_pct, 'price_confirmed', p.price_confirmed),
    'nachher', jsonb_build_object('monthly_cents', n.monthly_cents, 'setup_cents', n.setup_cents, 'included_minutes', n.included_minutes, 'yearly_discount_pct', n.yearly_discount_pct, 'price_confirmed', n.price_confirmed)));
  RETURN nv;
END $$;

-- Betreibernachweis der Zahlung: nur für ECHTE (nicht simulierte) Anbieterabos mit geprüfter, zum Preis der Abo-Version passender Zahlung.
-- Die Funktion gleicht das gespeicherte Ereignis (Signatur geprüft, Betrag, Währung, Plan, Intervall) erneut gegen die Preisliste ab; sie ersetzt keine Vertragsprüfung durch den Betreiber.
CREATE FUNCTION operator_verify_payment(p_tenant uuid, p_event text, p_actor text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
  IF NOT FOUND OR e.type <> 'payment_succeeded' OR e.result <> 'angewendet' OR NOT e.sig_verified THEN RAISE EXCEPTION 'Kein geprüftes Zahlungsereignis' USING ERRCODE = 'TV001'; END IF;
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

-- Abonnements, bei denen eine geprüfte Anbieterzahlung vorliegt, der Betreibernachweis aber noch fehlt (Eingang für den Betreiber-Worker)
CREATE FUNCTION operator_pending_payment_verifications() RETURNS TABLE (tenant_id uuid, event_id text) LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.tenant_id, (SELECT e.event_id FROM billing_events e WHERE e.tenant_id = s.tenant_id AND e.type = 'payment_succeeded' AND e.result = 'angewendet' AND e.sig_verified ORDER BY e.received_at DESC LIMIT 1)
  FROM subscriptions s WHERE s.status = 'aktiv' AND s.provider = 'checkout' AND NOT s.simulated AND s.operator_verified_at IS NULL AND s.payment_flag IS NULL
    AND EXISTS (SELECT 1 FROM billing_events e WHERE e.tenant_id = s.tenant_id AND e.type = 'payment_succeeded' AND e.result = 'angewendet' AND e.sig_verified) $$;

-- Betreiber hat eine Zahlungsabweichung geprüft und gibt sie frei (Vermerk Pflicht); danach ist wieder eine Bestätigung möglich.
CREATE FUNCTION operator_payment_flag_clear(p_tenant uuid, p_note text, p_actor text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s subscriptions;
BEGIN
  IF p_note IS NULL OR length(trim(p_note)) < 5 THEN RAISE EXCEPTION 'Vermerk (mind. 5 Zeichen) erforderlich' USING ERRCODE = 'TV004'; END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO s FROM subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Kein Abonnement' USING ERRCODE = 'TV002'; END IF;
  IF s.payment_flag IS NULL THEN RETURN false; END IF;
  UPDATE subscriptions SET payment_flag = NULL, payment_flag_at = NULL WHERE id = s.id;
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'abo.zahlungsabweichung_geklaert', jsonb_build_object('vermerk', left(p_note, 300)));
  INSERT INTO operator_log (actor, action, detail) VALUES (p_actor, 'abo.zahlungsabweichung_geklaert', jsonb_build_object('tenant', p_tenant, 'vermerk', left(p_note, 300)));
  RETURN true;
END $$;

-- Vertragsbestätigung: eine ungeklärte Zahlungsabweichung blockiert den Betreibernachweis (nur die Klärung hebt sie auf).
CREATE OR REPLACE FUNCTION operator_confirm_subscription(p_tenant uuid, p_actor text) RETURNS TABLE (plan_id text, status text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s subscriptions;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT * INTO s FROM subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Kein Abonnement' USING ERRCODE = 'TV002'; END IF;
  IF s.status = 'ausgewaehlt' THEN
    UPDATE subscriptions SET status = 'aktiv', provider = 'manuell', simulated = false, period_start = now(), period_end = now() + CASE WHEN billing_interval = 'yearly' THEN interval '1 year' ELSE interval '1 month' END, operator_verified_at = now(), payment_flag = NULL, payment_flag_at = NULL WHERE id = s.id;
  ELSIF s.status = 'aktiv' AND NOT s.simulated AND s.provider IN ('checkout', 'manuell') AND s.operator_verified_at IS NULL THEN   -- Zahlung per Anbieter eingegangen: Betreiber bestätigt nach Abgleich
    IF s.payment_flag IS NOT NULL THEN RAISE EXCEPTION 'Zahlung weicht ab: erst klären (operator_payment_flag_clear)' USING ERRCODE = 'TV001'; END IF;
    UPDATE subscriptions SET operator_verified_at = now() WHERE id = s.id;
  ELSE RAISE EXCEPTION 'Abonnement kann nicht bestätigt werden (Status %)', s.status USING ERRCODE = 'TV001'; END IF;
  INSERT INTO audit_log (tenant_id, actor, action, detail) VALUES (p_tenant, p_actor, 'abo.vertrag_bestaetigt', jsonb_build_object('plan', s.plan_id));
  RETURN QUERY SELECT s.plan_id, 'aktiv'::text;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['operator_plans()', 'operator_plan_set(text,jsonb,text)', 'operator_verify_payment(uuid,text,text)', 'operator_pending_payment_verifications()', 'operator_payment_flag_clear(uuid,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO telvo_operator', f);
  END LOOP;
END $$;
