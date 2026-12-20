-- NUR Entwicklung/Test (oder bewusste, dokumentierte Ausnahme TELVO_ALLOW_SHARED_WORKER_ROLE=1):
-- erlaubt der Kunden-API-Rolle telvo_app, Provisionierungsaufträge zu beanspruchen (Einzelprozess ohne eigene Worker-Rolle).
-- Produktion: NICHT ausführen; stattdessen TELVO_PROVISIONER_DATABASE_URL (Rolle telvo_provisioner). Ausführung als telvo_owner:
--   psql -d <db> -U telvo_owner -f db/allow-shared-worker.sql
-- Rückgängig: REVOKE EXECUTE ON FUNCTION claim_provisioning_job(), claim_pool_number() FROM telvo_app;
GRANT EXECUTE ON FUNCTION claim_provisioning_job(), claim_pool_number() TO telvo_app;
