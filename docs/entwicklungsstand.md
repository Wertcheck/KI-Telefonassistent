# Entwicklungsstand Plattformarchitektur (Umsetzung Phase 1)

Stand: 2026-12-19, Branch `claude/telvo-website-redesign-ws2pls`, nicht committet.
Grundlage: `docs/plattform-architektur.md` (Revision 2).

## Legende
**Umgesetzt** = Code vorhanden · **Getestet** = automatisierter Test grün · **Simuliert** = nur gegen Fake · **Offen**

## Umgesetzt und getestet (gegen echtes PostgreSQL 16 bzw. Fakes)
| Baustein | Dateien | Status |
|---|---|---|
| PostgreSQL-Schema, Migrationen mit Checksumme | `migrations/0001_core.sql`, `server/db/migrate.mjs`, `db/setup-roles.sql` | getestet (15 DB-Tests) |
| Mandantentrennung per RLS (ENABLE+FORCE), Rollen `telvo_owner`/`telvo_app` ohne BYPASSRLS, transaktionslokaler Mandantenkontext | `server/db/index.mjs`, `server/db/repos.mjs` | getestet |
| SECURITY-DEFINER-Funktionen `create_tenant`, `resolve_route`, `register_webhook_delivery` | Migration | getestet |
| Append-only Audit-Log, Webhook-Deduplizierung, Volltextsuche, Mandanten-Löschung | Migration/Repos | getestet |
| GPT-Live-REST-Client mit Sicherheitssperre (echte Hosts nur mit `TELVO_ALLOW_REAL_LIVE=1`) | `server/voice/openai-live.mjs` | getestet (Fake) |
| Webhook-Signatur (Standard-Webhooks-Stil) | `server/voice/signature.mjs` | getestet, **Schema ungeprüft gegen offiziellen Testvektor** |
| Sideband-Session: Dedupe, Reconnect/Backoff, Usage, Delegation, Max-Dauer | `server/voice/live-session.mjs` | getestet (Fake) |
| Tool-Runner mit Allowlist (`wissen_suchen`), neutrale Fallback-Antwort | `server/voice/tools.mjs` | getestet |
| Voice-Service: DID-Routing, Reject-Codes 404/603/486, Rate-Limit, Concurrency, Tagesbudget, Anruferhash | `server/voice/service.mjs` | getestet (Ende-zu-Ende mit Fake) |
| Endpunkt `POST /api/v1/voice/webhooks/openai`, `/healthz` mit Voice-Status | `server/app.mjs`, `server/index.mjs`, `server/config.mjs` | getestet |

Tests: 63 gesamt; mit PostgreSQL 63/63, ohne 40 grün + 23 übersprungen (`npm run test:db` startet ein temporäres Cluster).

## Erkenntnisse
- Node 22 `WebSocket`: bei fehlgeschlagenem Handshake nur `error`, kein `close` → als Verbindungsverlust behandelt.
- FORCE RLS gilt auch für den Owner → Definer-Funktionen brauchen Owner-Policies.
- Direkte SIP-Anbindung: Audio läuft nicht über Telvo, kein eigener WebSocket-Server nötig (`ws` entfällt).

## Simuliert / nicht integriert
- Kein echter GPT-Live-Aufruf, kein echter Anruf, kein Telefonieprovider.
- Annahme: `delegation.target` = Tool-Name, `delegation.arguments` = Argumente (vor Smoke-Test prüfen).

## Offen (nächste Pakete)
Mandanten-/Benutzer-Authentifizierung; TelvoModel Schema v4; Wissens-/Flow-/Workflow-Engine; Onboarding-API; Audio-Beispiel-Pipeline; Outbound-Rückruf über Live-Client; Aufbewahrung/Löschkonzept; CTO-Entscheidungen E-1…E-11 (u. a. Modell, Delegationsmodus, Provider, Hosting, Smoke-Test, Rechtsprüfung).
