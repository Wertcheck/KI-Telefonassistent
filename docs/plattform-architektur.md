# Telvo-Plattform – Bestandsaufnahme, Architektur und Umsetzungsplan (Phase 1)

Stand: Entwurf zur Prüfung. **Nichts davon ist implementiert, es wurden keine API-Aufrufe, Anrufe oder Anbieteraktionen ausgelöst.**

## 0. Quellenlage (wichtig)

Die offiziellen Hosts (`developers.openai.com`, `api.openai.com`, `platform.openai.com`, Twilio, Telnyx) sind aus dieser Sitzung per Netzwerkrichtlinie gesperrt (HTTP 403 am Proxy). Alle Aussagen zu GPT-Live, Twilio und Telnyx stammen aus Suchtreffern, teils von Drittanbietern. Status je Aussage: **[Treffer]** = Suchtreffer ohne Primärprüfung, **[offen]** = nirgends bestätigt. Vor der Implementierung muss jede Aussage gegen die offizielle Dokumentation geprüft werden.

## 1. Bestandsaufnahme

**Git:** Branch `claude/telvo-website-redesign-ws2pls`, HEAD `e5c5ddf`, synchron mit `origin`, Arbeitsverzeichnis sauber, keine fremden Änderungen. Remote nur `origin` (`Wertcheck/KI-Telefonassistent`). Referenz-Repositories (Lexono, Jimmobilien) wurden in dieser Phase **nicht** geöffnet.

**Umgebung:** Diese Sitzung läuft in einer Cloud-Umgebung. Der lokale Ordner `C:\Users\Toshiba\Desktop\Telvo` mit der `.env` ist hier **nicht erreichbar**. In der Umgebung sind keine OpenAI-, Twilio-, Telnyx- oder sipgate-Variablen gesetzt. Das ist gewollt: der Schlüssel gehört nicht in den Chat und nicht ins Repository.

| Bereich | Stand | Umfang |
|---|---|---|
| Website (statisch, Node-Build, keine Abhängigkeiten) | produktiv auf GitHub Pages | `src/`, `scripts/build.mjs`, `site.config.mjs` |
| Einrichtungsassistent | fertig, 6 Schritte, Export als ZIP, optionaler Endpunkt-Versand (`onboarding.transport: 'endpoint'`, bisher ohne Server) | `src/js/onboarding.js`, `src/components/onboarding.mjs` |
| Gemeinsames Modell `TelvoModel` | Schema v3, im Browser und in Node nutzbar: `create, normalize, migrate, validate, previewScript, wissensbasis, reviewPatch, applyPatch` | `src/js/telvo-model.js` (257 Zeilen) |
| Hero-Demo, Callback-Dialog | fertig; Player spielt Audio, wenn `demo.audioUrl` gesetzt ist, sonst gekennzeichnetes Skript | `hero-demo.js`, `callback.js` |
| Rückruf-Dienst `server/` | lauffähig, Node-Standardbibliothek, **28 Tests grün**; Speicher nur im RAM; Mock- und sipgate-Adapter (nicht gegen echten Anbieter getestet) | `server/*.mjs` |
| Beispielgespräche | 5 Branchen als **Kurzskripte** (je 5 Zeilen), **keine Audioaufnahmen** | `site.config.mjs`, `demo.examples` |
| Doku | Telefonie-Vergleich (sipgate/OpenAI Realtime/Twilio), Workflow-Engine-Konzept, WhatsApp/E-Mail-Konzept, QA-Matrix | `docs/` |
| Agenten/Skills/Commands im Repo | **keine**. Eingesetzt wird nur das eingebaute `code-review` | – |

**Fehlt vollständig:** Benutzer/Login, Mandanten, Datenbank und Migrationen, Wissensbasis-Speicher, Gesprächsablauf-Engine, Integrationen, Aufgaben/Folgeaktionen, Gesprächsprotokolle, Nutzungsmessung, Admin-Bereich, GPT-Live-Anbindung, Rufnummern-Routing, echte Audio-Beispiele.

**Technische Risiken im Bestand:**
1. Der Rückruf-Dienst hält alles im Arbeitsspeicher (eine Instanz, Neustart = Datenverlust).
2. Der Dienst nutzt `fetch` und `http` der Standardbibliothek. Für Telefonie-Medienströme wird ein WebSocket-**Server** benötigt, den Node nicht mitbringt (ein WebSocket-**Client** ist in Node 22 eingebaut).
3. Der sipgate-Adapter und alle Anbieter-Ereignisnamen sind ungeprüft.
4. `TelvoModel` hat noch keine Felder für Wissensbasis-Struktur, Ablaufschritte, Workflows, Integrationen und Telefonie-Routing.
5. Die Beispielgespräche sind kurz und alle mit „an“/„ki“-Rollen ohne Rückfragen-Varianten.

## 2. Was zu GPT-Live-1.1 bekannt ist

| Punkt | Aussage | Status |
|---|---|---|
| Modell | `gpt-live-1.1` ist aktiv, Vollduplex, mehrsprachig; Vorgänger `gpt-live-1` wird am 1.6.2027 abgeschaltet | [Treffer, offizielle Modellseite] |
| Endpunkt | `v1/live/sessions`, Function Calling unterstützt, **nicht** `v1/realtime` | [Treffer, offizielle Modellseite] |
| Preis | 0,05 $ je aktiver Minute, 0,02 $ je Standby-Minute; Backend-Modelle und Tools separat | [Treffer, offizielle Modellseite; Drittseiten uneinheitlich] |
| Verbindung | WebSocket `wss://api.openai.com/v1/live/sessions`, `Authorization: Bearer`, vor dem Audio auf `session.started` warten, Modellwechsel nur per neuer Sitzung | [Treffer, Drittanbieter] |
| Audio | `audio/pcm` 24 kHz oder 16 kHz (16 Bit, mono, little-endian, base64), außerdem `audio/pcmu`/`pcma` 8 kHz für Telefonie; ein Format je Sitzung für Ein- und Ausgabe | [Treffer, Drittanbieter + Microsoft-Referenz] |
| Browser-Zugang | WebRTC und kurzlebige Schlüssel für den Browser: **keine Bestätigung** für OpenAI direkt (Vercel-Gateway hat eigenes Token-Verfahren) | [offen] |
| Tools | Aufrufe laufen über eine „Delegation“ an ein Backend-Modell (Client- oder Server-Modus), Ereignisschema nicht belegt | [offen] |
| Unterbrechung/Turn-Taking | Barge-in wird erwähnt, Ereignisse nicht belegt | [offen] |
| SIP | Realtime-API hat natives SIP (Twilio, Telnyx, Bandwidth gelistet). Für GPT-Live nennt nur eine Vergleichstabelle `live.transport.incoming` → `/v1/live/sessions/{id}/accept`. **Ausgehende** SIP-Anrufe: nirgends belegt | [offen] |
| EU-Datenresidenz für Live | nicht belegt (für Realtime: `eu.api.openai.com`, `sip-eu.api.openai.com` genannt) | [offen] |

**Konsequenz:** Der Telefoniepfad (SIP-nativ oder Medien-Brücke) kann erst nach Primärprüfung festgelegt werden. Die Architektur unten kapselt das deshalb hinter einer Schnittstelle.

## 3. Zielarchitektur

```
                 GitHub Pages (statisch)                         Telvo-Backend (eigener Dienst, EU)
 Besucher ─▶ Website, Wizard, Hero-Demo ──HTTPS/JSON──▶ ┌───────────────────────────────────────────┐
                 (keine Schlüssel)                      │ API-Schicht (Auth, Validierung, Limits)   │
                                                        │  /onboarding  /auth  /tenants  /admin ... │
 Betreiber (Kunde) ─▶ Konsole (später) ────────────────▶ │                                           │
                                                        │ Domänenmodule (je mit tenantId)           │
                                                        │  tenants · users · company-config         │
                                                        │  numbers/routing · knowledge · flows      │
                                                        │  workflows · tasks · call-log · usage     │
                                                        │                                           │
                                                        │ Voice-Schicht                              │
                                                        │  LiveSessionManager ──WS──▶ GPT-Live-1.1  │
                                                        │  ToolRunner (Allowlist, Schema, Mandant)  │
                                                        │                                           │
                                                        │ Telefonie-Adapter (austauschbar)           │
 Telefonnetz ─▶ Kunden-Rufnummer ─Weiterleitung─▶ Telvo-Zielrufnummer (DID je Mandant)              │
                          Anbieter (Twilio/Telnyx/…) ◀────▶ createCall/webhooks/terminate           │
                                                        │ Speicher-Schnittstelle ─▶ SQLite (Dev) / PostgreSQL (Prod)
                                                        └───────────────────────────────────────────┘
```

### 3.1 Module und Verantwortung
- **Konfiguration:** Umgebungsvariablen mit Schema-Prüfung. Ohne `OPENAI_API_KEY` startet der Dienst im Modus „voice: nicht konfiguriert“, `GET /healthz` meldet das, Voice-Endpunkte antworten 503 mit verständlicher Meldung (keine Absturz, kein Schlüssel im Log).
- **Auth:** E-Mail und Passwort (scrypt aus `node:crypto`), Sitzungen als HttpOnly-Cookie mit serverseitigem Widerruf, Rollen `platform_admin`, `owner`, `admin`, `member`. CSRF-Schutz, Rate-Limits, Sperre nach Fehlversuchen. Keine Fremdbibliothek.
- **Mandanten:** `tenants` mit Status (`entwurf`, `aktiv`, `pausiert`). Jede Tabelle trägt `tenant_id`. Der Zugriff läuft **ausschließlich** über eine mandantengebundene Repository-Fabrik (`repo.forTenant(id)`), es gibt keine Abfrage ohne Mandant außer im Plattform-Admin-Pfad. In PostgreSQL zusätzlich Row-Level-Security als zweite Sperre.
- **Rufnummern-Routing:** Tabelle `phone_routes(did UNIQUE → tenant_id)`. Der Mandant ergibt sich **nur** aus der angerufenen Zielrufnummer eines **signierten** Anbieter-Ereignisses, nie aus Anruferangaben, Headern ohne Signatur oder Heuristiken. Unbekannte Zielrufnummer = Anruf abweisen und protokollieren.
- **Wissensbasis:** strukturiert (Leistungen, Öffnungszeiten, FAQ-Einträge, Regeln), je Mandant versioniert. Abruf zunächst über ein Tool `wissen_suchen` mit einfacher Volltextsuche im Prozess. Kein Vektorspeicher in v1.
- **Gesprächsablauf und Workflows:** deklarativ im Modell (siehe 3.3), eine Engine für alle Branchen. Branchen sind **Vorlagen** (Daten), keine Codepfade.
- **Voice-Schicht:** `LiveSessionManager` öffnet je Anruf eine WebSocket-Sitzung, setzt Anweisungen und Tools aus der Mandantenkonfiguration, überwacht Dauer, Leerlauf und Parallelität, schließt sauber bei Fehlern. Hinter einer Schnittstelle, damit Tests mit einem Fake-Server laufen.
- **ToolRunner:** nur Werkzeuge aus der Allowlist des Mandanten, Argumente per Schema geprüft, Mandant kommt aus der Sitzung (nie aus dem Modell). Ergebnisse sind klein und enthalten keine fremden Mandantendaten.
- **Aufgaben/Folgeaktionen:** Outbox-Tabelle `tasks` mit Status und Wiederholung. Adapter: E-Mail, Kalender (zunächst ICS), Webhook/CRM, WhatsApp-Formularlink. Nur was wirklich läuft, wird als produktiv ausgewiesen.
- **Gesprächsprotokoll:** speichert standardmäßig **nur Strukturdaten** (Zeitpunkt, Dauer, Ergebnis, erfasste Felder, Aufgaben-IDs), kein Transkript, keine Aufnahme. Transkript/Aufnahme nur als ausdrücklich aktivierbare Option mit Einwilligungstext und Aufbewahrungsfrist.
- **Nutzungsmessung:** `usage_events` (aktive Sekunden, Standby-Sekunden, Tool-Aufrufe) je Mandant als Grundlage für Abrechnung. Keine Zahlungsabwicklung.
- **Administration:** Plattform-Admin sieht Mandanten, Kontingente, Fehlerzähler, nie Gesprächsinhalte.

### 3.2 Datenmodell (Kern)
`tenants, users, memberships, tenant_config (TelvoModel, versioniert), knowledge_items, flows, workflows, integrations (Secrets verschlüsselt), phone_routes, calls, call_events, tasks, usage_events, audit_log, consents`.
Telefonnummern von Anrufern werden nur gehasht oder maskiert gespeichert, sofern fachlich nicht anders nötig.

### 3.3 Modellerweiterung (kein zweites Modell)
`TelvoModel` Schema **v4** erweitert v3 abwärtskompatibel (Migration `v3 → v4` vorhanden im selben Modul):
- `wissen` (strukturierte Einträge), `ablauf` (Begrüßung, Rückfragen, Eskalation), `workflows[]` (Schritte, Pflichtfelder, Ziel-Aktion), `integrationen[]`, `telefonie` (bestehende Nummer, Weiterleitungsart, zugewiesene Zielrufnummer, Erreichbarkeitszeiten).
- Der Wizard bleibt die einzige Eingabe. Die Serverseite ruft dieselbe `validate`/`migrate`-Funktion auf.

### 3.4 Technologieentscheidungen (Vorschlag)
| Frage | Empfehlung | Abhängigkeit |
|---|---|---|
| Laufzeit | Node ≥ 22, ES-Module, wie im Repo | keine |
| Datenbank Entwicklung | `node:sqlite` (in Node 22 enthalten), Migrationsdateien | keine |
| Datenbank Produktion | PostgreSQL, identische Schnittstelle, Treiber `pg` | **1 Paket, Freigabe nötig** |
| WebSocket-Client (GPT-Live) | eingebauter `WebSocket` in Node 22 | keine |
| WebSocket-Server (nur falls Medien-Brücke nötig) | Paket `ws` **oder** SIP-natives Routing ohne eigenen Medienweg | **ggf. 1 Paket** |
| Passwort/Sitzung/Verschlüsselung | `node:crypto` | keine |
| Tests | `node --test` | keine |

## 4. Telefonie und Mandantenzuordnung

**Ansatz:** Kunde behält seine Nummer und leitet sie an die Telvo-Zielrufnummer weiter. Ein Mandant hat **eine eigene Zielrufnummer**. Das ist der einzige sichere Schlüssel für die Zuordnung. Gemeinsame Nummern mit Nebenstelle oder Ansage-Auswahl sind ausgeschlossen.

| Kriterium | Twilio | Telnyx | Weitere (z. B. sipgate, Vonage) |
|---|---|---|---|
| Deutsche Rufnummern | ja, aber nur für Unternehmen, mit freigegebenem „Regulatory Bundle“ (Handelsregister/Gewerbenachweis mit deutscher Adresse) [Treffer, Twilio-Seiten] | nicht geprüft [offen] | sipgate: deutscher Anbieter, Nummernvergabe/Portierung einfacher, Voice-KI-Funktionen (AI Flow) [aus früherer Recherche, ungeprüft] |
| SIP/Trunk zu OpenAI | in OpenAI-Partnerliste, Tutorial vorhanden [Treffer] | in Partnerliste, günstiger je Minute [Treffer, vendor-nah] | sipgate Flow ist eigenes KI-System, kein SIP-Weg zu OpenAI [offen] |
| Ausgehend | ausgereift | ausgereift | variiert |
| Preis DE-Festnetz ausgehend | ca. 0,028 $/Min (Reseller-Seite, Nov. 2026) [Treffer] | nicht gefunden [offen] | nicht gefunden |
| Datenschutz | AVV/SCC prüfen, EU-Region wählbar [ungeprüft] | prüfen | deutscher Anbieter, AVV verfügbar [ungeprüft] |

**Offene Kernfrage:** Wie wird die ursprünglich gewählte Nummer bei einer Weiterleitung übermittelt? Bei fester Zielrufnummer je Mandant ist das unkritisch, weil die **Zielrufnummer** den Mandanten bestimmt. Die Anruferkennung (Original-Rufnummer) kann je nach Weiterleitungsart fehlen. Das Produkt darf daran nichts voraussetzen.

**Vorbereitung ohne Kosten:** Telefonie-Adapter-Schnittstelle (`createOutboundCall`, `getCallStatus`, `handleProviderWebhook`, `terminateCall`, neu: `resolveInboundCall`), Testbetrieb mit simulierten signierten Ereignissen. Kein Anbieterkonto, keine Nummer, kein Anruf.

## 5. Beispielgespräche und Audio

**Skripte:** fünf vollständige Gespräche (Arztpraxis, Kanzlei, Immobilien, Onlineshop, Handwerk) mit je 12–20 Zeilen, unterschiedlichen Verläufen (Terminwunsch, Rückfrage mit Korrektur, Weiterleitung an Mensch, Folgeaktion) und transparenter KI-Vorstellung. Fiktive Firmen und Personen, keine realen Daten, keine Fähigkeiten, die das Produkt nicht hat (kein Zugriff auf echte Patienten-/Bestelldaten).

**Technischer Weg zu echtem Audio** (Entscheidung offen):
| Weg | Beschreibung | Vor-/Nachteil |
|---|---|---|
| A. TTS mit zwei Stimmen, Skript → Audio | Assistent- und Anruferzeilen werden einzeln erzeugt und mit Pausen montiert | reproduzierbar, günstig, steuerbar; Assistent klingt wie die Produktionsstimme nur, wenn dieselbe Stimme verfügbar ist [offen]; Kennzeichnung „synthetisch“ nötig |
| B. GPT-Live-Testsitzung | Ein Test-Client spielt den Anrufer (vorab erzeugte Anruferstimme), die Live-Sitzung antwortet; Antwortaudio wird aufgezeichnet | authentische Reaktionszeiten und Stimme des Assistenten; Verlauf nicht deterministisch, aufwendiger, kostet aktive Minuten |
| C. Zwei Live-Agenten | Anrufer und Assistent als zwei Sitzungen | höchste Natürlichkeit, geringste Kontrolle |

**Empfehlung:** Weg B für die Assistentenseite (echtes Produktverhalten), Anruferseite per TTS, Mitschnitt als WAV → komprimiert zu MP3/Opus, Transkript aus dem tatsächlichen Verlauf, klare Kennzeichnung „Beispielgespräch mit KI-Stimmen, szenisch“. Grobe Kosten (Annahme 0,05 $/aktive Minute, 5 Gespräche à ca. 2 Minuten, 2–3 Takes je Gespräch): unter 2 $ zzgl. TTS. **Kein Aufruf ohne Ihre ausdrückliche Freigabe und bevor die Preise gegen die offizielle Seite geprüft sind.** Fehlt der Zugang, bleibt der Player beim gekennzeichneten Skript.

## 6. Sicherheit und Datenschutz (Prioritätenliste)
1. **Mandantentrennung:** Repository-Fabrik, RLS (PG), Tests mit zwei Mandanten über alle Module, Fuzz-Test auf fremde IDs.
2. **Secrets:** nur Umgebung, nie im Repo, Frontend, Logs oder Fehlermeldungen; Integrations-Zugangsdaten je Mandant verschlüsselt (AES-GCM, Schlüssel aus Umgebung).
3. **Auth/Autorisierung:** Rollen, serverseitige Prüfung bei jedem Zugriff.
4. **API-Sicherheit/Validierung:** Schema-Prüfung, Größenlimits, Origin/CORS, Idempotenz, Webhook-Signaturen mit Replay-Schutz.
5. **Rate Limiting und Budgets:** je IP, Konto, Mandant, Rufnummer; Tagesbudget und Maximaldauer je Anruf (Kostenschutz).
6. **Protokollierung:** strukturiert, ohne Rufnummern, IPs im Klartext, Gesprächsinhalte oder Token.
7. **Datenschutz:** Datenminimierung (kein Transkript als Standard), Zweckbindung, Lösch-/Aufbewahrungsjobs, AVV mit OpenAI und Telefonieanbieter, Drittlandübermittlung prüfen, DSFA-Bedarf prüfen.
8. **KI-Transparenz:** erste Gesprächsaussage nennt die KI (Art. 50 KI-VO).
9. **Aufzeichnung:** aus; nur mit Einwilligung, Hinweis zu Beginn und Rechtsgrundlage.
10. **Keine Heuristik bei Zuordnung** und **Prompt-Injection:** Modell erhält nie Befugnisse über Mandantenwahl oder Tool-Allowlist.

## 7. Umsetzungsplan (priorisiert)

| Nr. | Schritt | Inhalt | Prüfung | Braucht Freigabe |
|---|---|---|---|---|
| 0 | Primärquellen verifizieren | Doku-Hosts freischalten oder Seiten bereitstellen; offene Punkte in Abschnitt 2 klären | Quellenliste | Netzfreigabe |
| 1 | Backend-Grundlage | Modulstruktur, Konfig, Speicher-Schnittstelle, SQLite-Migrationen, Healthcheck, Fehlermeldung ohne Schlüssel | Unit-/API-Tests | – |
| 2 | Mandanten und Auth | Konten, Rollen, Sitzungen, `repo.forTenant`, Isolationstests mit 2 Mandanten | Isolations-Suite | – |
| 3 | Modell v4 und Onboarding-API | `migrate v3→v4`, Wizard-Übergabe `POST /onboarding/submissions`, serverseitige Validierung | Modell- und API-Tests, Wizard-QA | – |
| 4 | Wissensbasis, Ablauf, Workflows | deklarative Engine, fünf Branchenvorlagen als Daten, `wissen_suchen`, Aufgaben-Outbox | Engine-Tests je Vorlage | – |
| 5 | GPT-Live-Schicht | `LiveSessionManager`, ToolRunner, Fake-Server für Tests, Timeouts, Unterbrechungen, Parallelitätsgrenzen | Tests gegen Fake; **ein** Smoke-Test gegen echte API | Schlüssel in Umgebung, API-Freigabe, Kostenrahmen |
| 6 | Beispielgespräche | fünf Skripte, Audio-Pipeline reproduzierbar (Skript `scripts/`), Einbindung in Hero-Player mit Transkript | Audio-Dateiprüfung, Player-QA | Kostenfreigabe |
| 7 | Telefonie vorbereiten | Adapter-Schnittstelle, `phone_routes`, Mandantenzuordnung nur aus signierten Ereignissen, Tests mit simulierten Anrufen | Routing-/Isolationstests | – |
| 8 | Testbetrieb Telefonie | Anbieterkonto, Testnummer, ein freigegebener Testanruf | manuelle Abnahme | **Anbieter-Vertrag, Nummer, Anrufe** |
| 9 | QA und Review | Sicherheitstests, unabhängiger `code-review`, Last-/Kostenlimits, Responsive/A11y der neuen UI | Berichte | – |

Aufgabentrennung (da keine Agenten im Repo existieren): Implementierung und eigene Tests durch mich; unabhängige Prüfung ausschließlich über das eingebaute `code-review`, getrennt ausgewiesen.

## 8. Offene Entscheidungen
1. **Abhängigkeiten:** `pg` (PostgreSQL) und ggf. `ws` zulassen, oder Null-Abhängigkeiten behalten (dann SQLite/`node:sqlite` auch in Produktion und SIP-natives Routing)?
2. **Datenbank:** PostgreSQL in Produktion bestätigen?
3. **Hosting:** Zielplattform und Region des Backends (EU).
4. **Geheimnisse:** Wie gelangt der `OPENAI_API_KEY` in diese Umgebung (Umgebungs-Secret der Sitzung) oder bleibt die Live-Prüfung auf Ihrem Rechner?
5. **Netzfreigabe** für `developers.openai.com`, `api.openai.com` (nur für freigegebene Tests) und die Anbieter-Dokumentationen.
6. **Audio-Weg** (A, B oder C) und Kostenrahmen für Tests.
7. **Telefonieanbieter-Shortlist** (Twilio/Telnyx/sipgate) und Beschaffung der Unternehmensnachweise für deutsche Rufnummern.
8. **Aufzeichnung:** dauerhaft aus oder als Mandantenoption?
9. **Referenz-Repositories:** Soll ich Lexono und Jimmobilien lesend einsehen (nur Lesezugriff), um Standards zu übernehmen?

## 9. Risiken
- GPT-Live-Details (Tools, Unterbrechung, SIP, EU-Residenz) sind unbelegt. Der Plan ändert sich ggf. nach der Primärprüfung.
- Preisannahmen stammen aus Suchtreffern; aktive Minuten sind bei Leerlauf-Missbrauch ein Kostenrisiko (Limits ab Schritt 5 Pflicht).
- Deutsche Rufnummern erfordern Unternehmensnachweise, das verzögert den Telefonie-Test.
- Weiterleitungsarten der Kunden verhalten sich unterschiedlich (Rufnummernübermittlung, Verzögerung).
- Rechtsprüfung (DSGVO, UWG, KI-Verordnung, Telekommunikationsrecht) steht aus.
