# Telefonie-Adapter, Rufnummern-Pool und Provider-Ereignisse

Stand: Migration 0008. **Echt vs. simuliert – ehrlich:** Kein Treiber wurde gegen einen echten Telefonieanbieter getestet. Es wurden keine Rufnummern bestellt, keine Anrufe ausgelöst, keine Anbieter-Konten benutzt. Alles unten Beschriebene ist gegen die Sandbox, einen Testtreiber und lokale Fake-Server (HTTP, SMTP, OpenAI-Live) geprüft (`server/test/telephony2.test.mjs`).

## 1. Treiber (`TELVO_TELEPHONY_DRIVER`)

| Treiber | Zweck | Schaltet etwas? | Kennzeichnung |
|---|---|---|---|
| `none` (Standard) | nicht konfiguriert | nein – Einrichtung stoppt mit „wartet auf eine Voraussetzung“ (`telefonie_nicht_konfiguriert`) | Status „vorbereitet“ |
| `sandbox` | Simulation für Vorführung/QA | **nein** – keine Nummer, Auftrag endet als „Testbetrieb abgeschlossen (nicht aktiv)“ | überall „SANDBOX“ |
| `test-live` | nur Automatiktests (in Produktion verboten) | nein – verhält sich wie „live“ mit Pool-Nummern, ohne Anbieterkontakt | `simulated` |
| `sipgate` | vorbereitete Live-Anbindung (Telvo-Nummern aus dem Pool) | Nummern kommen aus dem vom Betreiber gepflegten Pool; **keine automatische Bestellung/Rückgabe beim Anbieter**. Verlangt `TELVO_TELEPHONY_ROUTING_CONFIRMED=1` und in Produktion `TELVO_TELEPHONY_LIVE_APPROVED=1` | „vorbereitet – gegen die echte sipgate-API NICHT verifiziert“ |

## 2. Adapter-Interface (Vertrag; Konformitätstest für alle vier Treiber)

`server/providers/telephony.mjs` – jeder Treiber muss liefern: `capabilities()`, `prepare()`, `release()`, `statusCheck()`, `routingHealth()`, `verifyWebhook()`, `parseEvent()`, `forwardingInstructions()` (Details und Rückgabeformen im Kopfkommentar der Datei). Der Test „Konformität: jeder Treiber …“ prüft Signaturen und Rückgabeformen, die Fehlersemantik von `prepare` (`blocked` = Voraussetzung fehlt, Auftrag wartet und läuft nach Behebung weiter; anderer Fehler = Wiederholung mit Backoff, nach 5 Versuchen „fehlgeschlagen“), die Webhook-Signaturprüfung (richtig/falsch/fehlend/außerhalb des Zeitfensters), das Ereignisformat und die Anleitung. Ein neuer Treiber (anderer Anbieter) ist erst „fertig“, wenn er diesen Test besteht.

Die **Aktivierung** geschieht nie im Adapter, sondern nur über `operator_activate_job()` in der Datenbank (Kundenfreigabe + bestandener Test + reservierte Nummer + vom Betreiber bestätigter, nicht simulierter Vertrag).

## 3. Sandbox: steuerbare Fehlermodi und Anrufsimulation

* Modus: `TELVO_TELEPHONY_SANDBOX_MODE` (nicht in Produktion) bzw. lokal/Test `POST /api/v1/dev/telephony/sandbox-mode {mode}` (nur mit `TELVO_DEV_OPERATOR=1` und Treiber `sandbox`/`test-live`):
  * `ok` – normal;
  * `provider_timeout` – Anbieter antwortet nicht: **wiederholbarer** Fehler (Backoff, nach 5 Versuchen „fehlgeschlagen“);
  * `number_busy` – Nummer beim Anbieter belegt: Auftrag **blockiert** (`nummer_belegt`), läuft nach Behebung/Betreiber-Anstoß automatisch weiter;
  * `routing_unreachable` – Telefonie-Infrastruktur nicht erreichbar: **blockiert** (`routing_nicht_erreichbar`).
* Simulierte Zuteilung: `SANDBOX-0001` (keine echte Nummer); Freigabe wird simuliert (`release`).
* Anrufsimulation: `POST /api/v1/dev/telephony/simulate-call` → Ablauf `eingehender Anruf → Route (aktiv/pausiert/fehlend) → simulierte Voice-Sitzung → Ende`, Ergebnis `beendet | abgewiesen | besetzt` mit Spur. Schreibt **keine** Anrufdatensätze, ruft **nicht** OpenAI auf, erzeugt kein Audio.
* Portal: `GET /api/v1/telephony/status` (Seite „Telefonie und Aktivierung“) zeigt Testmodus-Hinweis, Nummer bzw. simulierte Nummer, Annahme von Anrufen, Erreichbarkeit und die Weiterleitungsanleitung.

## 4. Weiterleitungsanleitung (providerneutral)

Zwei Varianten: *bestehende Nummer weiterleiten* und *neue Nummer*. Der Text nennt **keine Anbieter, keine Menüpfade, keine Kurzwahlcodes** (Test prüft das). Er weist ausdrücklich darauf hin, dass Verfügbarkeit, Beauftragung und Kosten der Rufumleitung vom Anbieter des Kunden abhängen und Telvo sie nicht einrichten kann; ohne zugeteilte Nummer steht „die im Portal angezeigte Nummer“, in der Sandbox ein „SANDBOX“-Hinweis.

## 5. Rufnummern-Pool (Betreiber-CLI `scripts/operator.mjs`)

Zustände: `frei` → `reserviert` (laufender Auftrag) → `zugewiesen` (aktiviert) → bei Freigabe einer **genutzten** Nummer `quarantaene` → nach Ablauf `frei`; zusätzlich `gesperrt` (Betreiber). Die Quarantäne erzwingt ein **Datenbank-Trigger** – egal welche Funktion die Nummer freigibt (Mandantenlöschung, Vertragsende, Rückgabe). Nur reservierte, nie geschaltete Nummern werden sofort wieder frei.

| Befehl | Wirkung |
|---|---|
| `pool-add`, `pool` | Nummer aufnehmen / Liste |
| `pool-assignments` | Zuordnung: Nummer, Status, Mandant, Route, Ruhezeit-Ende |
| `pool-stats` | Bestand je Zustand, Warnschwelle, `low` |
| `pool-config quarantine=<Tage> low=<Anzahl>` | Quarantänefrist (Standard 30, **vorläufige Geschäftsvorgabe**) und Warnschwelle (Standard 3) |
| `pool-block <+49…> <Tage\|-> "Grund"` | sperren (nur nicht zugeordnete Nummern) |
| `pool-unblock <+49…>` | Quarantäne/Sperre vorzeitig beenden |
| `pool-return <+49…> [Tage] "Grund"` | zugeordnete Nummer zurücknehmen (Route weg, Assistent pausiert, Quarantäne) |
| `pool-sweep` | abgelaufene Ruhezeiten freigeben (läuft sonst minütlich im Dienst) |

Bestandswarnung: Unterschreitet die Zahl freier Nummern die Schwelle, geht höchstens alle 24 h eine Mail (`pool_low`) an `TELVO_OPERATOR_EMAIL`; ohne Adresse wird nur gewarnt (Log). Die Rückgabe der Nummer **beim Anbieter** bleibt eine manuelle Betreiberaufgabe.

## 6. Deprovisionierung (Datenbank-Trigger, getestet)

| Auslöser | Wirkung |
|---|---|
| Assistent pausiert | wie bisher: Mandant nicht „aktiv“ → Anrufe werden abgewiesen (Route und Nummer bleiben dem Kunden zugeordnet) |
| Löschung beantragt (`tenants.deletion_requested_at`) | Routen **angehalten** (603), Nummer bleibt zugeordnet; Widerruf stellt die Route wieder her |
| Vertrag **beendet** (`subscriptions.status = beendet`) | Routen gelöscht, Nummer → Quarantäne, Assistent pausiert; Portal zeigt „Keine Rufnummer“ |
| Mandant endgültig gelöscht (`erase`) | Nummer → Quarantäne (vorher: sofort frei) |
| Auftrag abgebrochen | reservierte Nummer sofort frei |

Kündigung („gekuendigt“, läuft bis Periodenende) gibt noch nichts frei; das geschieht erst bei „beendet“. Jede Freigabe schreibt einen Audit-Eintrag (`telefonie.freigegeben`/`telefonie.angehalten`).

## 7. Provider-Webhook `POST /api/v1/webhooks/telephony`

Generisch, signiert (`X-Telvo-Signature: t=<unix>,v1=<HMAC-SHA256>`, Geheimnis `TELVO_TELEPHONY_WEBHOOK_SECRET` ≥ 32 Zeichen, Zeitfenster 5 min), Replay-Schutz über die Ereignis-ID, Größenlimit 8 KB, ohne Treiber/Geheimnis 404. Typen: `call.incoming`, `call.ended`, `call.failed`, `routing.degraded|unreachable|restored`, `number.released`. **Wirkung:** Routing-Zustand (im Portal sichtbar, im Betreiber-CLI `tel-state`); Anrufereignisse werden **nur protokolliert** – Anrufe und Voice-Sitzungen entstehen ausschließlich über den signierten Voice-Webhook (`/voice/webhooks/openai`). Verarbeitungsfehler werden intern mit Backoff (1, 2, 4, 8 min) wiederholt, nach 5 Versuchen `dead` (Dead-Letter): `tel-events dead`, `tel-retry <id>`. Verarbeitete Ereignisse werden nach 30 Tagen gelöscht. **Nur gegen die Sandbox/selbst erzeugte Ereignisse getestet** – das Format ist Telvo-eigen; ein echter Anbieter braucht ggf. eine Übersetzungsschicht.

## 8. sipgate-Adapter – ehrlicher Stand

* `server/providers/sipgate.mjs` (ausgehende Rückrufe, AI-Flow) und der Telefonieadapter nutzen `server/providers/http.mjs`: Basis-URL/Token/Auth-Schema/Zeitlimit/Wiederholungen aus der Konfiguration (`SIPGATE_API_BASE`, `SIPGATE_TOKEN`, `SIPGATE_AUTH_SCHEME`, `SIPGATE_TIMEOUT_MS`, `SIPGATE_RETRIES`), Fehlerklassen (`anbieter_zeitueberschreitung`, `_nicht_erreichbar`, `_limit`, `_fehler`, `_auth`, `_abgelehnt`, `_antwort`), `Retry-After`, **POST (Anruf auslösen) wird nie automatisch wiederholt**, Zugangsdaten tauchen in keinem Fehler auf.
* **Gegen die echte sipgate-API NICHT verifiziert.** Pfade (`/v3/ai-flows/:id/call` …) stammen aus Sekundärquellen. Die Erreichbarkeitsprüfung läuft nur, wenn `SIPGATE_HEALTH_PATH` gesetzt ist – es gibt bewusst keinen erfundenen Standardpfad; ohne ihn lautet der Zustand „unbekannt“.
* Bestellung/Konfiguration von Nummern und die Weiche auf `voice.telvo.de` richtet der Betreiber beim Anbieter ein (siehe `docs/telefonie-architektur.md`).

## 9. Voice-Fehlerpfade (Fake-OpenAI)

Getestet: OpenAI-Limit (429) und Ausfall (503) beim Annehmen → Anruf „fehlgeschlagen“ **und** `reject` (486 bzw. 480) statt Anrufer im Klingeln zu lassen (Verbesserung in `server/voice/service.mjs`); Sideband nie verbunden → Auflegen, Status „fehlgeschlagen“; Verbindung bricht mitten im Gespräch dauerhaft ab → Anruf „beendet“, Nutzung unbestätigt; pausierte Route → `reject 603`. Außerdem (bestehende Tests): Signatur/Zeitfenster/Duplikate, Parallelitäts-/Rate-/Tagesbudget-Grenzen, Reconnect mit Backoff. Es gibt keine OpenAI-Live-Aufrufe und keine Audioerzeugung in den Tests.

## 10. Offen (nur der Betreiber kann es klären)

Anbieter und Konto, echte Rufnummern, Routing auf die Voice-Infrastruktur, Rückgabe-/Sperrfristen des Anbieters (Quarantänedauer ist ein Platzhalterwert), Format der Anbieter-Ereignisse, Kosten von Rufumleitungen beim Kunden-Provider, gesetzliche Aufbewahrung von Verbindungsdaten.
