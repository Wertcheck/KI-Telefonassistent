# Rollen- und Berechtigungsmatrix (Stand 2026-12-20)

Quelle der Wahrheit: `ROLES` in `server/api.mjs`. Geprüft wird sie tabellengetrieben in `server/test/security-retention.test.mjs` („Rollenmatrix“: jede Route × jede Rolle, 5 Rollen × 45 Routen, auch verbotene Zellen müssen mit `403 rolle` scheitern). Zusätzlich gilt je Anfrage: Sitzung gültig → CSRF-Prüfung (Cookie-Sitzungen) → MFA-Pflicht für owner/admin/billing → Mandant ausschließlich aus den Mitgliedschaften der Sitzung (`X-Tenant-Id` nur, wenn Mitglied).

Gruppen: **read** = alle · **edit** = owner, admin, editor · **manage** = owner, admin · **billing** = owner, billing · **billingRead** = owner, admin, billing · **owner**.

| Bereich | Routen | Gruppe |
|---|---|---|
| Assistenten lesen | `GET /assistants`, `/assistants/{id}`, `/preview`, `/versions`, `/versions/{n}`, `/readiness`, `/onboarding`, `/documents`; `POST /config/validate` | read |
| Assistenten bearbeiten | `PATCH /assistants/{id}`, `PUT …/draft`, `POST …/onboarding/test` (simuliertes Testgespräch), `POST/DELETE …/documents` | edit |
| Assistenten verwalten | `POST /assistants`, `…/publish`, `…/rollback`, `…/pause`, `…/resume`, `…/activation`, `…/onboarding/submit|approve|retry|cancel` | manage |
| Tarif/Rechnungen lesen | `GET /billing/subscription`, `/billing/usage`, `/billing/invoices` | billingRead |
| Tarif ändern/kündigen | `POST /billing/subscription`, `/billing/subscription/cancel` | billing |
| Team | `GET /team/members`, `POST/DELETE /team/invitations…`, `PATCH/DELETE /team/members/{id}` (eigene Mitgliedschaft verlassen: jede Rolle) | manage |
| Konto löschen (Antrag, Widerruf, Status) | `GET/POST/DELETE /account/deletion` | owner |
| Anrufe lesen (Liste, Einzelansicht, Kennzahlen) | `GET /calls`, `/calls/summary`, `/calls/{id}` | read |
| Rückrufstatus eines Anrufs ändern | `PATCH /calls/{id}` (nur `callbackStatus`; Audit `anruf.rueckruf_status`) | edit |
| Transkript eines Anrufs (nur mit Freigabe; derzeit werden keine erzeugt) | `GET /calls/{id}/transcript` | manage |
| Audit-Protokoll (Ansicht, Export) | `GET /audit` (paginiert, `format=csv`) | manage |
| Eigenes Konto (Profil, Passwort, MFA, Sitzungen, Einladung annehmen) | `/me…` | jede angemeldete Rolle |
| Geräte-/Sitzungsverwaltung, Geräte-Logout, Push-Token (nur Geräte-Sitzung) | `/auth/devices…`, `/auth/device/logout`, `/devices/push-token` | jede angemeldete Rolle (nur eigene Sitzungen) |
| Entwurf einzeln lesen (ETag) | `GET /assistants/{id}/draft` | read |
| Änderungsfeed, Ereignisfeed | `GET /sync/changes`, `/notifications/events` | read; Feed rollengefiltert (Abonnement: billingRead, Mitglieder: manage; Zahlungsereignisse: billingRead) |
| Öffentlich (mit Rate-Limit/Bot-Schutz) | `/plans`, `/meta`, `/openapi.json`, `/botcheck`, `/auth/device/login`, `/auth/token/refresh`, `/onboarding/handover`, `/auth/*`, `/newsletter/*`; Webhook `/webhooks/payments` nur mit gültiger Signatur | – |

Betreiberfunktionen sind **keine** API-Routen: nur Datenbankrolle `telvo_operator` (`scripts/operator.mjs`, Betreiber-Worker). In `local/test` existieren die simulierten `/dev/operator/*`-Routen (Rolle manage, nur localhost, nie Produktion).
