-- 0014_calls_history: echte Anrufhistorie für das Kundenportal (und spätere native Clients).
--  1. calls (ADDITIV): summary_text, callback_status, caller_display (maskierte Anzeigeform), transcript_available.
--     DATENSCHUTZ-ENTSCHEIDUNG: Es wird KEINE Klartext-Rufnummer gespeichert. caller_hash (HMAC) bleibt für Wiedererkennung/Missbrauchsprüfung;
--     für die Anzeige gibt es nur caller_display = „…123“ (letzte drei Ziffern) oder „unterdrückt“. Eine CHECK-Bedingung erzwingt das auf Datenbankebene.
--  2. call_transcripts: mandantengetrennt (RLS + FORCE), Inhalt verschlüsselt (AES-256-GCM, TELVO_DATA_KEY; die Verschlüsselung erfolgt in der Anwendung).
--     AKTUELL SCHREIBT KEIN PFAD TRANSKRIPTE (die Live-Sitzung speichert keine Gesprächsinhalte). Tabelle und Lese-API sind nur vorbereitet.
--  3. Aufbewahrung: Platzhalter in retention_policies (rechtlich nicht geprüft, noch keine automatische Löschung dieser Daten).
--  4. Änderungsfeed: Änderungen an Rückrufstatus/Zusammenfassung/Transkriptverfügbarkeit erzeugen ein „call“-Ereignis (Trigger aus 0013, keine Inhalte).
-- Ausführung als telvo_owner.

ALTER TABLE calls
  ADD COLUMN summary_text text CHECK (summary_text IS NULL OR length(summary_text) <= 2000),
  ADD COLUMN callback_status text NOT NULL DEFAULT 'none' CHECK (callback_status IN ('none', 'offen', 'erledigt', 'nicht_erreichbar')),
  ADD COLUMN caller_display text CHECK (caller_display IS NULL OR caller_display ~ '^(…[0-9]{3}|unterdrückt)$'),
  ADD COLUMN transcript_available boolean NOT NULL DEFAULT false;

-- Keyset-Paginierung (neueste zuerst) und Rückruf-Filter je Mandant
CREATE INDEX calls_tenant_started_idx ON calls (tenant_id, started_at DESC, id DESC);
CREATE INDEX calls_tenant_callback_idx ON calls (tenant_id, callback_status) WHERE callback_status <> 'none';

CREATE TABLE call_transcripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  call_id uuid NOT NULL UNIQUE REFERENCES calls(id) ON DELETE CASCADE,
  content_enc text NOT NULL CHECK (length(content_enc) <= 400000),     -- verschlüsselt (v1.<iv>.<tag>.<ct>); nie Klartext
  basis text NOT NULL CHECK (basis IN ('mandant_freigabe')),            -- Rechtsgrundlage/Freigabe, unter der gespeichert wurde (derzeit nur ausdrückliche Mandantenfreigabe vorgesehen)
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE call_transcripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_transcripts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON call_transcripts USING (tenant_id = (SELECT app_tenant())) WITH CHECK (tenant_id = (SELECT app_tenant()));
GRANT SELECT, INSERT, DELETE ON call_transcripts TO telvo_app;           -- kein UPDATE: Transkripte sind unveränderlich

-- calls.transcript_available folgt der Tabelle (nie behaupten, was nicht vorhanden ist)
CREATE FUNCTION call_transcripts_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN UPDATE calls SET transcript_available = true WHERE id = NEW.call_id;
  ELSE UPDATE calls SET transcript_available = false WHERE id = OLD.call_id; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER call_transcripts_sync_ins AFTER INSERT ON call_transcripts FOR EACH ROW EXECUTE FUNCTION call_transcripts_sync();
CREATE TRIGGER call_transcripts_sync_del AFTER DELETE ON call_transcripts FOR EACH ROW EXECUTE FUNCTION call_transcripts_sync();

-- Aufbewahrungs-PLATZHALTER (is_placeholder bleibt true bis zur rechtlichen Bestätigung durch den Betreiber)
INSERT INTO retention_policies (key, retain_days, basis, legal_note) VALUES
 ('call_details',     180, 'Beginn des Anrufs',           'PLATZHALTER: Anrufdetails (maskierte Anzeige, Dauer, Status, Zusammenfassung). Dauer rechtlich zu klären; es gibt noch KEINE automatische Löschung.'),
 ('call_transcripts', 30,  'Ende des Anrufs',             'PLATZHALTER: Transkripte nur mit ausdrücklicher Freigabe; so kurz wie möglich. Es gibt noch KEINE automatische Löschung; derzeit werden keine Transkripte erzeugt.');

-- Änderungsfeed (0013): Rückrufstatus/Zusammenfassung/Transkriptverfügbarkeit ändern → Ereignis „call“ (nur Typ/ID, keine Inhalte)
DO $$
BEGIN
  IF to_regproc('change_capture') IS NOT NULL THEN
    EXECUTE 'CREATE TRIGGER change_capture_calls_detail AFTER UPDATE ON calls FOR EACH ROW WHEN (OLD.callback_status IS DISTINCT FROM NEW.callback_status OR OLD.summary_text IS DISTINCT FROM NEW.summary_text OR OLD.transcript_available IS DISTINCT FROM NEW.transcript_available) EXECUTE FUNCTION change_capture()';
  END IF;
END $$;
