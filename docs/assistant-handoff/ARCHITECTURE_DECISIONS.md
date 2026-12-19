# Architekturentscheidungen

Stand 2026-12-19. Status: **bestätigt** (CTO-Entscheidung oder im Code umgesetzt), **vorläufig** (Empfehlung im Plan, noch nicht freigegeben), **offen**.
Ausführliche Begründung, Quellen und Kosten: `docs/plattform-architektur.md` (Revision 2, enthalten in Commit `b453708`, Prüfdatum 2026-12-19).

## A. Bestätigt (CTO-Entscheidungen, aus dem letzten Auftrag)

| Nr. | Entscheidung | Begründung / Folge |
|---|---|---|
| 1 | PostgreSQL ist Produktions-DB und wird auch lokal verwendet | Gleiche Technik in allen Umgebungen; SQLite/`node:sqlite`-Plan verworfen |
| 2 | Abhängigkeit `pg` ist freigegeben | einzige neue Laufzeitabhängigkeit; Version bei Einführung pinnen |
| 3 | `ws` nur bei nachgewiesenem eigenem WebSocket-Server | Prüfung ergab: nicht nötig (siehe B3). `ws` ist **nicht** freigegeben |
| 4 | Hosting muss einen EU-Standort erlauben; Anbieterwahl und Beschaffung offen | nur Anforderungen dokumentiert |
| 5 | `OPENAI_API_KEY` bleibt lokal in `.env` bzw. später im Server-Secret-Store, nie in die Cloud-Sitzung | Secret-Disziplin |
| 6 | GPT-Live zunächst nur gegen Fake-Server; echter Smoke-Test braucht separate Freigabe | kein Kostenrisiko ohne Freigabe |
| 7 | Audio-Beispiele: Variante B (echter GPT-Live-Assistent + synthetischer TTS-Anrufer) | Authentisches Assistentenverhalten |
| 8 | Fünf branchenspezifische Beispielgespräche | Handwerk, Arztpraxis, Kanzlei, Immobilien, Onlineshop |
| 9 | Aufzeichnungen standardmäßig aus | `store: false` bei GPT-Live, kein Audio bei Telvo |
| 10 | Kundennummern werden auf individuelle Telvo-Zielrufnummern weitergeleitet | eine Zielnummer je Mandant ist der Zuordnungsschlüssel |
| 11 | Lexono und Jimmobilien nur lesend als Referenz | keine Änderungen dort |
| 12 | `Wertcheck/KI-Telefonassistent` ist das einzige Arbeitsrepository | – |

## B. Aus dem Plan abgeleitet (vorläufig, zur Freigabe)

| Nr. | Thema | Empfehlung | Status |
|---|---|---|---|
| B1 | Mandantenisolation | RLS (`ENABLE` + `FORCE`), App-Rolle ohne `BYPASSRLS` und nicht Tabelleneigentümer, Mandantenkontext per `set_config('app.tenant_id', …, true)` je Transaktion, nur über `withTenant()`; Pflichttests (8 Szenarien) | vorläufig; PostgreSQL-Aussagen nicht gegen die PG-Doku geprüft |
| B2 | Rufnummernzuordnung | `phone_routes(did_e164 UNIQUE → tenant_id)`; Auflösung per `SECURITY DEFINER`-Funktion `resolve_route`; unbekannte Nummer = `reject`. Achtung: SIP-Header (`To`) sind laut OpenAI „untrusted“ | vorläufig, Absicherung offen |
| B3 | Telefonieweg | Direkt-SIP (Anbieter ↔ OpenAI) + Sideband-WebSocket des Backends. Kein eigener Medienserver, kein `ws` | vorläufig (E-3) |
| B4 | GPT-Live-Modell | `gpt-live-1.1` (EU-Datenresidenz-Tabelle listet nur `gpt-live-1`/`1.1`; `gpt-live-1.2` existiert); Wert über `OPENAI_LIVE_MODEL` | vorläufig (E-1) |
| B5 | Delegation/Tools | `client`-Delegation: eigenes Backend führt Tools aus, Mandant aus der Sitzung, nie aus Modelltext | vorläufig (E-2) |
| B6 | WebSocket | eingebauter Node-22-Client (Header-Versand lokal verifiziert), Webhook per Standard-HTTP | vorläufig |
| B7 | Webhook-Sicherheit | Signaturprüfung, Zeitfenster, Dedup per `webhook-id`, ein Handler je Aktion | vorläufig; Signaturverfahren gegen Testvektoren prüfen |
| B8 | Ausgehende Rückrufe | `POST /v1/live/sessions` mit `transport.type:"sip"`; nie blind wiederholen (kann zweiten Anruf auslösen); eigene Dauergrenzen | vorläufig |
| B9 | Telefonieanbieter | Abstraktion über Adapter (`createOutboundCall`, `getCallStatus`, `handleProviderWebhook`, `terminateCall`, geplant `resolveInboundCall`); Shortlist Telnyx/Twilio; sipgate ungeprüft | vorläufig (E-4) |
| B10 | Migrationen | nummerierte SQL-Dateien, eigener Runner, kein automatisches Migrieren in Produktion | vorläufig |
| B11 | Konfiguration | Profile `TELVO_ENV=local|test|staging|production`; ohne `OPENAI_API_KEY` startet der Dienst mit „voice nicht konfiguriert“ | vorläufig |
| B12 | Datenschutz | kein Transkript als Standard, Anrufer nur als HMAC-Hash, Aufbewahrung Rohdaten Vorschlag 90 Tage, KI-Hinweis zu Beginn | vorläufig, Rechtsprüfung offen |
| B13 | Knowledge/Flow/Workflow | deklarative Engine, Branchen als Datenvorlagen, `TelvoModel` Schema v4, Aufgaben-Outbox | vorläufig (geplant Phase 3–4) |
| B14 | Audio-Pipeline | Skript-JSON → TTS-Anrufer → zeitgesteuerter Sender → GPT-Live → Stereo-WAV → ffmpeg → Review-Tor; Manifest mit Hashes | vorläufig; Kostenrahmen Vorschlag ≤ 10 $ |

## C. Im Code bereits umgesetzt (bestätigt durch Implementierung)

| Thema | Entscheidung |
|---|---|
| Website | statisch + Node-Build ohne Laufzeit-Abhängigkeiten; Deployment über GitHub Pages |
| Gemeinsames Modell | `TelvoModel` in einer Datei für Browser und Node; Server validiert mit derselben Funktion |
| Keine Schlüssel im Frontend | Zugangsdaten ausschließlich serverseitig |
| Keine Rufnummern in Logs | Rückruf-Dienst loggt keine Nummern; Nummern als HMAC-Hash |
| Ehrliche Kennzeichnung | Demo ohne Aufnahme ist als „Beispiel-Skript“ gekennzeichnet; keine simulierte Verbindung als echt dargestellt |
| Rückruf-Dienst | Zustandsmaschine, Rate-Limits, Webhook-HMAC mit Replay-Schutz, Mock-Provider in Produktion verboten (außer bewusst gesetzt) |
| Designsystem | Manrope (Display 800), Tokens, Pill-Buttons, Pfeil-Bullets |

## D. Offen
Siehe `OPEN_QUESTIONS.md` (u. a. Hosting-Anbieter, Telefonieanbieter, Modellwahl, Delegationsmodus, SIP-Absicherung, Rechtsprüfung).
