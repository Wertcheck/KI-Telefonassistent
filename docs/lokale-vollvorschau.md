# Vollständige lokale Vorschau (Website + Portal + Backend)

Die öffentliche Vorschau (GitHub Pages) enthält **nur die statische Website**; Portal und API laufen dort nicht (der Assistent meldet ehrlich „nicht angeschlossen“). Den kompletten Ablauf – Wizard → Registrierung → Tarif (Zahlungs-Sandbox) → Dokumente → Einrichtung → Test → Freigabe → Aktivierung – sehen Sie lokal gegen das echte Backend:

Voraussetzungen: Node ≥ 22, PostgreSQL (Windows: WSL-Testcluster `scripts/test-pg.sh start`), keine Zugangsdaten nötig. Alle Anbieter sind Sandbox/Simulation, E-Mails landen in der lokalen Outbox.

1. `bash scripts/test-pg.sh start` (als root in WSL; Port 5499)
2. Website + Portal bauen: `TELVO_PORTAL_URL=http://localhost:4173/portal/ TELVO_API_URL=http://localhost:8787/api/v1 node scripts/build.mjs && node scripts/build-portal.mjs`
3. API starten (legt die Datenbank `telvo_dev` NEU an): `TELVO_TELEPHONY_DRIVER=test-live TELVO_PAYMENT_DRIVER=sandbox bash scripts/dev-api.sh`
   (`test-live` erlaubt die Aktivierung ausschließlich lokal; mit Standardtreiber `sandbox` endet der Ablauf als „Testbetrieb“.)
4. Statisch ausliefern: `node scripts/serve.mjs` → http://localhost:4173/ (Website) und http://localhost:4173/portal/
5. E-Mail-Links aus der Outbox: `GET http://localhost:8787/api/v1/dev/outbox?to=<adresse>`. Vertrag bestätigen (Betreiberschritt): `POST /api/v1/dev/operator/confirm-subscription` bzw. `node scripts/operator.mjs confirm-subscription …`. Rufnummer in den Pool: `POST /api/v1/dev/operator/pool-add {"did":"+4930123456","provider":"x"}`.
6. Automatische Prüfläufe: `scripts/qa-portal-regression.mjs`, `qa-portal-onboarding.mjs` (MODE=live|sandbox), `qa-portal-runde4.mjs` (mit `QA_PSQL`), `qa-wizard-cdp.mjs`, `qa-cdp.mjs`.

Nie produktiv verwenden: Dev-Endpunkte sind in Produktion abgeschaltet (Startabbruch).
