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

---

# Arbeitspaket: fünf Beispiel-Telefonate (Stand 2026-12-19)

**Kurzstatus: Vorbereitung und Website-Integration fertig und getestet. Die echten Audiodateien sind NICHT produziert** (Blockade, siehe unten).

## Blockade
In der Cloud-Sitzung gibt es keinen `OPENAI_API_KEY` (bewusst: Schlüssel bleiben lokal), `api.openai.com` ist im Netzwerk nicht freigegeben und es ist kein eigener Rechner angeschlossen. Lokale Sprachsynthese (z. B. espeak) wäre ein „synthetischer Platzhalter“ und ist ausdrücklich ausgeschlossen. Hochwertiges Deutsch ist ohne OpenAI-TTS hier nicht erreichbar.

## Umgesetzt und getestet
| Baustein | Datei | Status |
|---|---|---|
| Fünf vollständige Dialoge (15–18 Redebeiträge, 179–232 Wörter, ≈ 72–93 s Sprechzeit) | `audio/scripts/{handwerk,praxis,kanzlei,immobilien,onlineshop}.json` | geschrieben, fiktive Daten |
| Produktions-Pipeline: Kostenschätzung mit hartem Limit, TTS, Pausen, Filter, Lautheit -16 LUFS, MP3, `manifest.json` | `scripts/audio-build.mjs` | Trockenlauf und `--fake` getestet; `--real` **nicht** gelaufen |
| Website-Player in der bestehenden Demo-Sektion (5 Auswahl-Tabs, Play/Pause, Fortschritt/Spulen, Dauer, Mitlese-Transkript, kein Autoplay, Stopp beim Wechsel, Laden erst beim Abspielen) | `src/components/sections.mjs`, `src/js/main.js`, `src/styles/sections.css`, `site.config.mjs` | Playwright-Test mit Testtönen: Desktop 1280 px und Pixel 7: 5/5 Tabs, kein Request vor Klick, Pause/Spulen ok, kein horizontaler Überlauf, keine Konsolenfehler |
| Dev-Server mit Range-Anfragen (Spulen) | `scripts/serve.mjs` | getestet |

Ohne `public/audio/manifest.json` zeigt die Website ehrlich „wird noch bereitgestellt“ (getestet). Testtöne (`--fake`) werden nie eingebunden (Manifest-Kennung `FAKE`); die QA-Ausnahme `TELVO_QA_FAKE_AUDIO=1` dient nur dem lokalen Test. Tests: `server/test/*.test.mjs` 40 grün / 23 ohne DB übersprungen; `test-model` 8/8. Die `qa*`-Skripte wurden nicht gestartet (sie überschreiben versionierte `artifacts/`).

## Produktion (lokal, mit eigenem Schlüssel)
```
npm run audio:check                         # Trockenlauf, Kosten schätzen
OPENAI_API_KEY=… node scripts/audio-build.mjs --real
npm run build
```
- Technik: OpenAI `gpt-4o-mini-tts` (Modell per `TELVO_TTS_MODEL`); Assistent Stimme `marin`; Anrufer je Szenario `ash`, `coral`, `cedar`, `shimmer`, `verse` mit Rollenanweisung (Alltagssprache, Zögerer). Kein GPT-Live, kein Telefonanbieter.
- Kostenschätzung: 6 464 Zeichen; konservative Obergrenze 0,58 USD (30 $/1 Mio. Zeichen × Sicherheitsfaktor 3), Limit 10 USD, harter Abbruch im Skript. **Tatsächliche Kosten: 0 USD bisher** (nichts produziert); nach dem Lauf in der OpenAI-Abrechnung prüfen (die TTS-Antwort liefert keine Nutzungsdaten).
- Ausgabe: `public/audio/<id>.mp3` (mono, 80 kbit/s, ≈ 0,9–1,1 MB) und `manifest.json`.

## Offene Einschränkungen
- Hörprüfung (Stimmunterscheidung, abgeschnittene Wörter, Natürlichkeit) steht aus, bis echte Audios vorliegen; sie muss durch Menschen erfolgen. Rechtsprüfung der KI-Kennzeichnung offen (E-9).
- Onlineshop-Dialog setzt eine Bestell-/Versandstatus-Anbindung voraus, die Telvo heute nicht hat; Szenario daher als Beispiel ausweisen oder Dialog anpassen.
- Preis von `gpt-4o-mini-tts` pro Minute nicht verbindlich verifiziert (Annahme, daher Obergrenze über Zeichenpreis).
- Hero-Smartphone nutzt weiter die kurzen Skripte (`turns`), die Demo-Sektion die vollen Gespräche.
