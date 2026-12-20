# Domains und Hosting (Zielbild – nichts davon ist eingerichtet)

| Name | Zweck | Status |
|---|---|---|
| `telvo.de` | Website (statisch) | nicht angeschlossen; Vorschau nur auf github.io |
| `portal.telvo.de` | Kundenportal (statisch, `portal/`) | gebaut, nicht gehostet |
| `api.telvo.de` | REST-API `/api/v1`, Webhooks | Server vorhanden, nicht gehostet |
| `voice.telvo.de` | Telefonie-/Voice-Webhooks | Dienst vorhanden (Fake-getestet), nicht gehostet |

Voraussetzungen vor Produktion: Hosting + PostgreSQL (Rollen `telvo_owner`, `telvo_app`, `telvo_operator` per `db/setup-roles.sql`), TLS, DNS (**durch den Betreiber**), Portal und API auf derselben registrierbaren Domain (Same-Site, in der Konfiguration erzwungen: `TELVO_API_PUBLIC_URL`, `TELVO_PORTAL_BASE_URL`, `TELVO_ALLOWED_ORIGINS`), Pflicht in Produktion: `TELVO_HASH_SECRET`, `TELVO_DATA_KEY`, `TELVO_TENANT_CTX_KEY` (signierter Mandantenkontext, Migration 0011; Wechsel: `scripts/tenant-ctx-key.mjs`), `TELVO_BOTCHECK`, `TELVO_DATABASE_URL`. E-Mail: SMTP-Anbieter + verifizierte Domain (SPF/DKIM/DMARC), Absender `TELVO_MAIL_FROM_INFO` (info@telvo.de) und `TELVO_MAIL_FROM_SUPPORT` (support@/kundenservice@). Zahlung: `TELVO_PAYMENT_DRIVER=checkout` nur mit Anbieter-Zugang und `TELVO_PAYMENT_LIVE_APPROVED=1`. Die Betreiber-DB-Rolle wird **nicht** vom Webserver verbunden, sondern nur über `scripts/operator.mjs` (`TELVO_OPERATOR_DATABASE_URL`).
