# Telvo – interaktive Produktdemo, Testanruf und Telefonie-Architektur

Stand: Entwurf mit lokal getesteter Referenzimplementierung. **Es existiert keine Anbieter-Anbindung, die gegen einen echten Anbieter getestet wurde, und es wurde kein echter Anruf ausgelöst.**

## 1. Status auf einen Blick

| Baustein | Stand |
|---|---|
| Hero mit Smartphone, Player, Szenarien (5 Branchen) | implementiert, lokal getestet (`scripts/qa-hero.mjs`) |
| Echte Demo-Aufnahme | **offen** – es gibt keine. Platzhalter ist als „Beispiel-Skript · keine Aufnahme, kein Ton“ gekennzeichnet |
| Dialog „Jetzt Anruf erhalten“ | implementiert, lokal gegen Simulationsmodus getestet |
| Rückruf-Dienst (`server/`) | implementiert, 28 Unit-/Integrationstests lokal grün |
| Provider-Abstraktion (`createOutboundCall`, `getCallStatus`, `handleProviderWebhook`, `terminateCall`) | implementiert, Mock + sipgate-Adapter (Fake-Fetch-Tests) |
| sipgate-Adapter gegen echten Anbieter | **nicht getestet**, Endpunktform aus Sekundärquellen |
| OpenAI-Realtime/SIP | nur Bewertung, kein Adapter (siehe 3) |
| Folgeprozesse (E-Mail, WhatsApp, CRM, Termin) | nur Konzept, nicht produktiv (siehe `integration-whatsapp-email.md`, `workflow-engine.md`) |
| Rechtliche Prüfung | nur Hinweise, **keine Rechtsberatung** – durch Datenschutz-/Rechtsbeistand zu prüfen |

## 2. Wichtig: Nur GitHub Pages reicht nicht

Die Website ist statisch (GitHub Pages). Dort dürfen **keine** Zugangsdaten und keine sensiblen Endpunkte liegen. Der Rückruf-Dienst (`server/`, Node ≥ 22, keine Abhängigkeiten) wird **getrennt** betrieben (z. B. Container bei einem EU-Hoster). Die Seite kennt nur dessen öffentliche URL (`TELVO_CALLBACK_ENDPOINT` beim Build). Ist sie leer, bleibt der Dialog sichtbar, aber deaktiviert und sagt das offen.

## 3. Telefonie-Bewertung

**Quellenlage:** Die offiziellen Dokumentationen (developers.openai.com, flow.sipgate.io, www.sipgate.io) waren aus der Entwicklungsumgebung **nicht abrufbar**. Die Angaben unten stammen aus Suchtreffer-Auszügen und Allgemeinwissen und sind **ungeprüft**. Vor einer Entscheidung gegen die offiziellen Seiten verifizieren.

Drei Ebenen nicht vermischen:
1. **Telefonieplattform** (Rufaufbau, Nummer, Signalisierung): sipgate, Twilio, Telnyx …
2. **Sprach-KI** (Zuhören, Denken, Sprechen): OpenAI Realtime/Live, sipgate-eigene Kette, andere LLM/STT/TTS
3. **SIP-Trunk** (Anbindung an das Telefonnetz): meist Teil der Plattform, bei OpenAI per SIP von außen zugeführt

| Kriterium | A: OpenAI Realtime/Live über SIP | B: sipgate Flow (AI Flow) | C: Twilio (+ Media Streams/SIP) |
|---|---|---|---|
| Rolle | nur Sprach-KI; braucht einen SIP-Anbieter | Plattform + Sprach-KI-Orchestrierung | Plattform + Trunk; KI separat |
| Ausgehende Anrufe | laut Suchtreffern nur über Partner-/Providerseite (Outbound-Leg beim Provider), muss für Organisation freigeschaltet sein | `POST /v3/ai-flows/:id/call`, Freischaltung durch sipgate-Support | ausgereift (Calls-API, Status-Callbacks) |
| Webhooks/Status | `realtime.call.incoming` (eingehend); Status ausgehender Anrufe über den Provider | HTTP-Webhooks + WebSocket | Status-Callbacks mit Signatur |
| Datenresidenz EU | `eu.api.openai.com`, je Projekt aktivieren, nicht nachträglich änderbar (laut Treffern) | deutscher Anbieter; Standorte der Unterauftragnehmer **anfragen** | EU-Regionen vorhanden, Details prüfen |
| DSGVO/AVV | AVV mit OpenAI, Drittstaatenfragen prüfen | AVV verfügbar (laut Treffern); keine Trainingsnutzung zugesichert | AVV/SCC prüfen |
| Reifegrad Outbound+KI | jung, Community meldet Fehler mit Twilio-SIP (unbestätigt) | Preview-Charakter bei Voice-to-Voice (laut Changelog) | hoch für Telefonie, KI selbst zu bauen |
| Aufwand | hoch (Provider + Brücke) | niedrig | mittel–hoch |
| Kostenmodell | Token-basiert + Provider-Minuten (**nicht verifiziert**) | nicht gefunden | Minuten + Nummern |
| Abhängigkeit | zwei Anbieter | ein Anbieter | zwei Anbieter |

### Empfehlung (vorläufig, nicht verbindlich)
- **Zielarchitektur:** Rückruf-Dienst + austauschbarer Provider-Adapter. Für den Start **sipgate Flow** (ein Anbieter, deutsche Rechtsumgebung, geringster Aufwand), sobald Outbound freigeschaltet und die Doku verifiziert ist.
- **Option später:** Sprach-KI über OpenAI Realtime/Live hinter einem SIP-Anbieter, wenn mehr Kontrolle über Dialogqualität nötig ist. Der Adapter bleibt gleich; nur `createOutboundCall` ändert sich.
- **Keine Anbieterwahl ohne Freigabe.** Es wurde kein Vertrag geschlossen, keine Einrichtung vorgenommen.

## 4. Architektur

```
Browser (GitHub Pages)  ──HTTPS/JSON──▶  Rückruf-Dienst (server/)  ──Adapter──▶  Telefonie-/KI-Anbieter
  Hero, Dialog, Player                    Validierung, Limits, Status             createOutboundCall
  keine Zugangsdaten                      Idempotenz, Webhooks                    getCallStatus / terminateCall
                                          Geheimnisse nur per Umgebung            Webhook ──▶ /api/v1/webhooks/:provider
```

### Endpunkte
| Methode | Pfad | Zweck |
|---|---|---|
| POST | `/api/v1/callback-requests` | Anfrage (Header `Idempotency-Key`), Antwort 202 mit `id`, `statusToken`, `mode` |
| GET | `/api/v1/callback-requests/:id` | Status (Bearer-`statusToken`), enthält nie die Nummer |
| DELETE | `/api/v1/callback-requests/:id` | Abbrechen/Beenden |
| POST | `/api/v1/webhooks/:provider` | Anbieter-Ereignisse, Header `x-telvo-signature: t=…,v1=…` (HMAC-SHA256 über `t.rawBody`, ±300 s) |
| GET | `/healthz` | Lebenszeichen |

### Status
`angefordert → validiert → wartend → wird_angerufen → verbunden → abgeschlossen`, Abbruch jederzeit nach `fehlgeschlagen`. Rückwärtsschritte und Wiederholungen werden verworfen, Webhook-Ereignisse über ihre ID nur einmal angewendet. **Der Simulationsmodus meldet nie „verbunden“.**

### Schutzmechanismen
Origin-Allowlist/CORS · nur JSON, Body ≤ 4 KB · Honeypot · Idempotency-Key (Wiederholung ⇒ gleiche Antwort, kein zweiter Anruf) · Limits je IP/Stunde, je Rufnummer (Cooldown + Tageslimit), Tagesbudget, gleichzeitige Anrufe · Zielländer-Allowlist (Standard nur DE), Sonderrufnummern gesperrt · Rufnummer nur als HMAC gespeichert, Klartext nur während des Wählvorgangs · Logs ohne Rufnummer/IP/Token (Scrubbing zusätzlich für Fehlertexte) · Produktion verweigert Start ohne Geheimnisse und ohne Origin-Liste, Mock nur mit ausdrücklichem Opt-in.
Optional vorgesehen, **nicht umgesetzt**: Bot-Prüfung (Turnstile/hCaptcha) – Konfigurationsschalter existiert, Prüfung fehlt noch; für den öffentlichen Betrieb empfohlen.

### Konfigurationsschema (Umgebungsvariablen, nie im Repository)
| Variable | Pflicht | Bedeutung |
|---|---|---|
| `NODE_ENV` | – | `production` aktiviert strenge Prüfungen |
| `TELVO_PROVIDER` | Prod | `sipgate` (oder `mock` nur lokal) |
| `TELVO_ALLOWED_ORIGINS` | Prod | z. B. `https://wertcheck.github.io` |
| `TELVO_HASH_SECRET` | live | ≥ 32 Zeichen, Pseudonymisierung |
| `TELVO_WEBHOOK_SECRET` | live | ≥ 32 Zeichen, Webhook-Signatur |
| `SIPGATE_API_BASE`, `SIPGATE_FLOW_ID`, `SIPGATE_TOKEN` | sipgate | Zugang und Flow |
| `TELVO_ALLOWED_COUNTRIES` | – | Standard `DE` |
| `TELVO_LIMIT_IP_PER_HOUR`, `TELVO_LIMIT_PHONE_PER_DAY`, `TELVO_PHONE_COOLDOWN_MIN`, `TELVO_DAILY_CALL_BUDGET`, `TELVO_MAX_CONCURRENT_CALLS`, `TELVO_CALL_MAX_SECONDS` | – | Missbrauchs- und Kostenschutz |
| `TELVO_TRUST_PROXY_HOPS` | hinter Proxy | Anzahl vertrauenswürdiger Proxys für `X-Forwarded-For` |
| `TELVO_RETENTION_HOURS` | – | Aufbewahrung der Anfragedatensätze, Standard 24 h |
| Build: `TELVO_CALLBACK_ENDPOINT` | für Aktivierung | öffentliche URL des Dienstes |

Der Speicher ist derzeit **im Arbeitsspeicher** (Neustart = Verlust, nur eine Instanz). Für Mehrinstanzbetrieb Store/Limiter durch Datenbank/Redis ersetzen (Schnittstellen sind klein gehalten).

## 5. Demo-Assistent
`server/demo.mjs`, strikt getrennt von Kundenkonfigurationen: fiktiver Mandant („… (fiktiv)“), KI-Offenlegung gleich zu Beginn, keine Aufzeichnung, keine sensiblen Daten, höfliches Ende nach ca. 3 Minuten, Angebot eines menschlichen Kontakts. Branchen (Handwerk, Praxis, Kanzlei, Immobilien, Onlineshop, allgemein) laufen über `TelvoModel` (Aufgaben je Branche); nur der Beispielfall ist Text. Werkzeuge: `rueckruf_notieren`, `gespraech_zusammenfassen` – sie erfassen nur strukturiert, lösen nichts nach außen aus.

## 6. Datenschutz und Recht (Hinweise, keine Rechtsberatung)
- **DSGVO:** Zweck eng (ein Testanruf), Rechtsgrundlage Einwilligung (Art. 6 Abs. 1 a), Datenschutzhinweis vor Absenden, Einwilligungsversion wird mitgeführt und mit Zeitstempel am Datensatz gespeichert. Speicherung der Nummer nur als Hash; Datensatz nach `TELVO_RETENTION_HOURS` gelöscht. Auftragsverarbeitung mit dem Anbieter nötig; Datenschutzerklärung auf der Website muss um den Testanruf ergänzt werden (**offen**, Rechtstexte sind Platzhalter).
- **UWG § 7:** Anruf nur auf ausdrücklichen Wunsch der Person selbst, keine Werbung, keine Nutzung der Nummer für Marketing. Die Einwilligung gilt nur für die eingegebene Nummer; Missbrauch (fremde Nummern) wird durch Limits begrenzt, aber nicht ausgeschlossen – optional Bestätigung per SMS/Code erwägen.
- **EU-KI-Verordnung Art. 50:** Die Person muss erkennen, dass sie mit einer KI spricht – im Dialogtext und als erste Gesprächsaussage umgesetzt.
- **Aufzeichnung:** keine. Ohne Rechtsgrundlage und Information nicht einführen.
- **Aufbewahrung (Vorschlag):** Anfragedatensatz 24 h, Betriebslogs ohne personenbezogene Daten 30 Tage.

## 7. Fehlende Zugangsdaten und externe Schritte
1. Entscheidung für Anbieter; Vertrag/AVV (nicht ohne Freigabe).
2. sipgate: Outbound für AI Flow freischalten lassen; Flow anlegen (Offenlegungsgruß, Demo-Prompt aus `server/demo.mjs`); API-Token; Webhook-Ziel und Signaturverfahren klären (Adapter nutzt vorerst eigenes HMAC-Schema, ggf. anpassen); Ereignisnamen gegen Doku abgleichen.
3. Betrieb des Dienstes (EU-Hoster, TLS, Secrets-Verwaltung, Proxy-Hops, Monitoring, Kostenlimit beim Anbieter).
4. Testumgebung mit eigener Testnummer; erst danach ein Live-Test mit ausdrücklicher Freigabe.
5. Echte Beispielaufnahmen je Branche (mit Einwilligung der Sprecher bzw. synthetisch klar gekennzeichnet) in `site.config.mjs` (`demo.examples[].audioUrl`), Transkript dazu.
6. Datenschutzerklärung, Impressum, Rechtsprüfung; Bot-Schutz einbauen.
7. Beim Build `TELVO_CALLBACK_ENDPOINT` setzen (z. B. als Repository-Variable im Pages-Workflow).

## 8. Tests
`npm run test:server` (Node `--test`), `node scripts/qa-hero.mjs` (Browser, startet Dienst im Simulationsmodus; **keine echten Anrufe**), außerdem bestehende Suiten `qa`, `qa-wizard`, `qa-motion`, `contrast`, `test-model`.


Siehe auch: `docs/telefonie-adapter.md` (Adapter-Interface, Sandbox-Modi, Rufnummern-Pool, Deprovisionierung, Provider-Webhook – Stand Migration 0008) und `docs/email-zustellbarkeit.md`.
