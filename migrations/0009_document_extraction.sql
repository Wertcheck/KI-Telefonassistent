-- Dokumentenverarbeitung: ausgelesener Text je Dokument (nur die Anwendung liest ihn; nie über die API ausgegeben) und zusätzlicher Status.
-- RLS bleibt unverändert (Tabelle assistant_documents: tenant_isolation, FORCE).
ALTER TABLE assistant_documents ADD COLUMN extracted_text text CHECK (extracted_text IS NULL OR length(extracted_text) <= 200000);

DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'assistant_documents'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%eingegangen%' LOOP
    EXECUTE format('ALTER TABLE assistant_documents DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE assistant_documents ADD CONSTRAINT assistant_documents_status_check
  CHECK (status IN ('eingegangen', 'verarbeitet', 'ohne_textauszug', 'abgelehnt', 'extraktion_fehlgeschlagen'));

GRANT UPDATE (extracted_text) ON assistant_documents TO telvo_app;
