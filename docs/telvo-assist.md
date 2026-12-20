# Telvo Assist – API-Vertrag und Architektur (Stand 2026-12-20)

Telvo Assist ist der Telvo-spezifische Produkt- und Einrichtungsassistent (kein allgemeiner Chatbot). Er läuft auf der öffentlichen Website **und** im angemeldeten Portal, per Text und (über die vorhandene OpenAI-Live-Infrastruktur) per Sprache. **Text und Sprache teilen eine fachliche Assistenzarchitektur** (`server/assist/*`): Wissensbasis, Kontext, Retrieval, Berechtigungsprüfung, Tool-Router, Schema-Validierung, Nutzungsmessung, Sicherheitsrichtlinien. Maschinenlesbarer Vertrag: `docs/openapi.json` (Pfade `/assist/*`). **Dieses Dokument ist die Quelle für Frontend- und Voice-Umsetzung; bei Abweichungen gilt der Code, bitte melden.**

> **Ehrlichkeit:** Ohne konfigurierten Provider ist Assist „nicht konfiguriert“. Der Treiber `fake` (nur Entwicklung/Test) antwortet regelbasiert aus der Wissensbasis und ist in allen Antworten als **simuliert** gekennzeichnet (`simulated: true`); in Produktion ist er verboten. Es gibt keinen echten OpenAI-Aufruf ohne ausdrückliche Freigabe (`TELVO_ALLOW_REAL_ASSIST=1`).

---

## 1. Grundregeln des Vertrags

- Basis: `/api/v1`. JSON (`content-type: application/json`), UTF-8. Fehlerformat wie überall: `{ "error": "<code>", "message": "<deutscher Text für Kunden>", "details"?: {…} }`.
- **Zwei strikt getrennte Sitzungsarten**
  - `public` – anonym (Website). Nur öffentliche Wissensbasis, **keine** Mandantendaten, **keine** Schreib-Tools. Eigentum an einer Unterhaltung = Besitz des `sessionToken` (wird nur beim Anlegen ausgegeben, serverseitig nur als Hash gespeichert).
  - `portal` – nur mit gültiger Telvo-Sitzung (Cookie `telvo_session` **oder** `Authorization: Bearer …`, z. B. native Apps). **Mandant, Rolle und Benutzer werden ausschließlich serverseitig aus der Sitzung abgeleitet** (optional `X-Tenant-Id`, geprüft gegen die Mitgliedschaften – wie im restlichen Portal). Der Client darf nur einen Bereichs-Hinweis `area` und eine `assistantId` senden; die `assistantId` wird serverseitig gegen den Mandanten geprüft (fremde ID → `404 nicht_gefunden`).
- CSRF: Cookie-Sitzungen brauchen bei `POST/DELETE` eine erlaubte `Origin` (wie bestehend). Bearer-Clients nicht. Die öffentlichen Routen sind Origin-geprüft, sobald ein `Origin`-Header gesendet wird, der nicht in `TELVO_ALLOWED_ORIGINS` steht (`403 origin`).
- **Antwort-Text ist reiner Text, nie HTML.** Das Frontend rendert ihn als Text (kein `innerHTML`); erlaubt ist höchstens eine eigene, sichere Auszeichnung (Absätze, Listen).
- Antworten mit `simulated: true` müssen im UI sichtbar als „Simulation“ gekennzeichnet werden.

## 2. Routen

| Methode, Pfad | Sitzung | Rolle | Zweck |
|---|---|---|---|
| `GET /assist/status` | beides (optionales Login) | – | Verfügbarkeit, Zustand, Limits, ggf. Kontingent |
| `POST /assist/public/messages` | anonym | – | Nachricht an den öffentlichen Assistenten (JSON oder SSE) |
| `POST /assist/messages` | Portal | read (alle Rollen) | Nachricht im Portal (JSON oder SSE) |
| `GET /assist/conversations` | Portal | read | eigene Unterhaltungen (neueste 20) |
| `GET /assist/conversations/{id}` | beides (Ersteller) | read | Verlauf lesen |
| `DELETE /assist/conversations/{id}` | beides (Ersteller) | read | Verlauf löschen |
| `POST /assist/proposals/{id}/apply` | Portal | edit (owner, admin, editor) | Vorschlag nach ausdrücklicher Bestätigung als **Entwurf** übernehmen |
| `POST /assist/proposals/{id}/dismiss` | Portal | edit | Vorschlag verwerfen |
| `GET /assist/usage` | Portal | owner | Nachrichtenzahl und Tageskontingent des eigenen Mandanten (keine Kosten) |

Alle Routen haben Rate-Limits (`429 zu_viele_anfragen`, `Retry-After`). Details je Route unten.

### 2.1 `GET /assist/status`

Ohne Anmeldung liefert die Route den öffentlichen Zustand; mit gültiger Sitzung zusätzlich `portal`.

```json
{
  "available": true,
  "state": "aktiv",
  "simulated": false,
  "message": null,
  "streaming": true,
  "voice": { "available": false, "message": "Der Sprachmodus für Telvo Assist ist noch nicht verfügbar." },
  "areas": ["wizard", "unternehmen", "leistungen", "oeffnungszeiten", "begruessung", "gespraechsregeln", "faqs", "konfliktregeln", "eskalation", "rueckruf", "weiterleitung", "integrationen", "dokumente", "tarif", "onboarding", "dashboard", "anrufe", "team", "allgemein"],
  "limits": { "maxInputChars": 1000, "maxHistoryMessages": 12, "maxMessagesPerConversation": 40 },
  "public": { "perMinute": 6, "perDayPerNetwork": 30 },
  "portal": { "dayLimitTenant": 200, "dayLimitUser": 100, "remainingTenantToday": 187, "remainingUserToday": 93, "role": "editor", "canPropose": true }
}
```

`voice.available` ist `true` erst, wenn der Sprachmodus freigeschaltet ist (derzeit `false`; Clients zeigen Sprache nur bei `true`; fehlt das Feld = nicht verfügbar).

`state` ∈ `aktiv` | `simuliert` | `deaktiviert` (Kill-Switch ENV oder DB) | `nicht_konfiguriert` (Modell/Schlüssel/Treiber fehlt) | `nicht_freigegeben` (echter Host ohne Freigabe). `available` ist `true` nur bei `aktiv` und `simuliert`. `message` ist ein Kundentext, wenn nicht verfügbar. `portal` fehlt ohne Sitzung. **Keine Schlüssel, Modellnamen oder Variablennamen.**

### 2.2 `POST /assist/public/messages` (anonym)

Request:

```json
{ "message": "Was kostet Telvo?", "conversationId": "<uuid, optional>", "sessionToken": "<optional>", "area": "allgemein", "stream": false, "bt": "<Botcheck-Token>", "website": "" }
```

- `message` Pflicht, 1…`maxInputChars` Zeichen (nach Normalisierung: Steuerzeichen/Nullbytes entfernt, Leerraum zusammengefasst).
- Neue Unterhaltung: ohne `conversationId`. Es ist ein Botcheck-Token (`GET /botcheck` → `token` als `bt`) nötig, sofern `TELVO_BOTCHECK` gesetzt ist; `website` ist das Honeypot-Feld und muss leer bleiben. Folgenachrichten: `conversationId` + `sessionToken` (ohne `bt`).
- `area` optional, nur `allgemein` (Standard) – öffentliche Sitzungen kennen keine Portalbereiche.
- `stream: true` **oder** Header `Accept: text/event-stream` → SSE (siehe 3).

Response `200` (nicht streamend):

```json
{
  "conversationId": "5b1f…",
  "sessionToken": "…",                       // NUR bei neuer Unterhaltung; clientseitig im Speicher/sessionStorage halten
  "message": {
    "id": 123, "role": "assistant", "createdAt": "2026-12-20T10:00:00.000Z",
    "text": "Die Preise sind vorläufig …",
    "sources": [{ "id": "tarife-ueberblick", "title": "Tarife (vorläufig)", "status": "vorläufig" }],
    "followUps": ["Wie läuft die Einrichtung ab?"],
    "unknown": false,
    "supportHint": null
  },
  "proposals": [],
  "simulated": false,
  "quota": { "remainingToday": 29, "limitToday": 30 }
}
```

`unknown: true` bedeutet „Dazu habe ich keine gesicherte Information“; dann steht in `supportHint` der Support-Verweis (Platzhalter-Kontakt, siehe Wissensbasis). `sources[].status` ∈ `verfügbar` | `vorläufig` | `nicht verfügbar` | `geplant`. **Geplantes darf das UI nie als verfügbar darstellen.**

### 2.3 `POST /assist/messages` (Portal)

```json
{ "message": "Welche Konfliktregeln sollte ich hinterlegen?", "conversationId": "<uuid, optional>", "area": "konfliktregeln", "assistantId": "<uuid, optional>", "stream": true }
```

- Nur gültige Sitzung (`401 nicht_angemeldet`), MFA-Pflicht wie im Portal.
- `area` aus der Whitelist (siehe 2.1); unbekannt → `422 bereich_ungueltig`. Eine laufende Unterhaltung behält ihre Sitzung (Mandant/Benutzer); `conversationId` fremder Benutzer/Mandanten → `404`.
- `assistantId`: Bezug für Konfigurationsauszug und Vorschläge. Fehlt sie, nimmt der Server den ersten Assistenten des Mandanten. Fremde ID → `404 nicht_gefunden`.
- Antwort wie 2.2 (ohne `sessionToken`; der Besitz folgt aus der Sitzung), zusätzlich `proposals: [Proposal]` (nur für Rollen owner/admin/editor und nur in Bereichen mit änderbaren Feldern, siehe 4).

### 2.4 Unterhaltungen

`GET /assist/conversations/{id}` → `{ id, kind, area, createdAt, updatedAt, messages: [{ id, role: "user"|"assistant", text, sources?, followUps?, unknown?, createdAt }], proposals: [Proposal] }`. Öffentlich: Header `X-Assist-Session: <sessionToken>`; Portal: nur der Ersteller (Benutzer **und** Mandant). Fremde/abgelaufene → `404`. `DELETE` löscht Unterhaltung samt Nachrichten (`{ ok: true }`); offene Vorschläge der Unterhaltung werden verworfen.

### 2.5 Vorschläge übernehmen oder verwerfen

`POST /assist/proposals/{id}/apply` – Request **muss** enthalten:

```json
{ "confirm": true, "proposalId": "<dieselbe id wie im Pfad>", "confirmCritical": false }
```

- `confirm:true` fehlt/ungleich → `422 bestaetigung_fehlt`. `proposalId` ≠ Pfad → `422`.
- Enthält der Vorschlag kritische Felder (`requiresCriticalConfirm: true`: Eskalationsziel, Weiterleitung/Rufnummer), muss zusätzlich `confirmCritical: true` gesendet werden, sonst `422 bestaetigung_kritisch`.
- Rolle owner/admin/editor, sonst `403 rolle`. Der Vorschlag muss zum Mandanten und zum Ersteller-Kontext gehören (fremd → `404`).
- **Frische:** Der Vorschlag trägt die Entwurfsrevision `baseRev` (0 = es gab noch keinen Entwurf) und die aktive Version `baseVersion`. Hat sich der Entwurf seither geändert → `409 veraltet` (`details: { currentRev }`), der Vorschlag wird auf Wunsch neu angefordert. Abgelaufene Vorschläge (Standard 24 h) → `410 abgelaufen`, bereits entschiedene → `409 bereits_entschieden`.
- Wirkung: Der Patch wird auf den Entwurf angewendet und über die **bestehende** Entwurfs-Speicherlogik (`assistants.saveDraft`, If-Match/Revision, Validierung) gespeichert. Ergebnis: `200 { proposal: {id, status:"bestaetigt_uebernommen"}, draft: { rev, version, … }, validation: {…} }` mit `ETag: "<rev>"`. Audit: `assist.vorschlag_uebernommen`.
- **Assist veröffentlicht, aktiviert, pausiert, ändert Tarife/Zahlung/Provider niemals** – dafür gibt es weder Tool noch Route. Der Kunde veröffentlicht weiterhin selbst im Portal.

`POST /assist/proposals/{id}/dismiss` → `{ proposal: { id, status: "verworfen" } }`.

### 2.6 `GET /assist/usage` (Inhaber)

`{ day: "2026-12-20", messagesToday: 13, limitToday: 200, remainingToday: 187, userLimitToday: 100, since: "…" }` – keine Kosten.

## 3. Streaming (Server-Sent Events über `fetch`)

`POST` mit `Accept: text/event-stream` oder `"stream": true`. Antwort `200`, `content-type: text/event-stream; charset=utf-8`, `cache-control: no-store`. Lesen mit `fetch` + `response.body.getReader()` (kein `EventSource`, da POST). Ereignisse (`event:` + `data:` JSON, getrennt durch Leerzeile); **gleiches Schema für Web und spätere Apps**:

| Ereignis | `data` | Bedeutung |
|---|---|---|
| `start` | `{ conversationId, sessionToken?, simulated }` | zuerst; `sessionToken` nur bei neuer öffentlicher Unterhaltung |
| `delta` | `{ text }` | nächstes Textstück der Antwort (anhängen) |
| `tool` | `{ name, status }` | Hinweis „Assist schlägt nach …“; `status` ∈ `ok` \| `abgewiesen` \| `fehler`; **keine** Inhalte |
| `proposal` | `Proposal` | strukturierter Vorschlag (noch nichts geändert) |
| `done` | wie `message`/`quota` aus 2.2: `{ message, proposals, quota, simulated }` | Abschluss; `message.text` ist der endgültige, validierte Text und **ersetzt** die zusammengesetzten Deltas |
| `error` | `{ error, message, retryAfterSec? }` | Abbruch (nach `start`), Fehlercodes wie 5 |

Fehler **vor** dem Start (Validierung, Kontingent, Verfügbarkeit, Botcheck) kommen als normale JSON-Fehler mit HTTP-Status. Trennt der Client die Verbindung, wird der Providerauftrag abgebrochen. Ohne Streaming-Unterstützung des Providers (Treiber `fake`) kommt der Text in einem `delta`.

## 4. Kontextbereiche, Vorschläge, Bestätigung

`area` (Whitelist): `wizard` (Ersteinrichtung), `unternehmen`, `leistungen`, `oeffnungszeiten`, `begruessung`, `gespraechsregeln`, `faqs`, `konfliktregeln`, `eskalation`, `rueckruf`, `weiterleitung`, `integrationen`, `dokumente`, `tarif`, `onboarding`, `dashboard`, `anrufe`, `team`, `allgemein`.

Interaktionsstufen: **Erklären** (keine Datenänderung) → **Vorschlagen** (`proposal`-Objekt, serverseitig gegen das `TelvoModel` validiert, noch nichts geändert) → **Übernehmen** (`apply`, nur nach ausdrücklicher Bestätigung). Das Modell kennt keine eigenen Felder „Konfliktregeln“/„Rückrufregeln“; sie werden über `verhalten.eskalation`, `verhalten.aufgaben` und `faqs` abgebildet (Wissensbasis erklärt das).

Änderbare Pfade je Bereich (Whitelist aus `TelvoModel.PATCH_PATHS`; `verhalten.aufzeichnung` ist für Assist bewusst **ausgeschlossen**; ✱ = kritisch → `confirmCritical`):

| area | Pfade |
|---|---|
| `unternehmen` | `unternehmen.adresse`, `unternehmen.einzugsgebiet` |
| `leistungen` | `leistungen` |
| `begruessung` | `verhalten.begruessung` |
| `gespraechsregeln` | `verhalten.ton`, `verhalten.anrede`, `verhalten.aufgaben` |
| `faqs` | `faqs` |
| `konfliktregeln` | `faqs`, `verhalten.eskalation.modus` ✱, `verhalten.eskalation.ziel` ✱ |
| `eskalation` | `verhalten.eskalation.modus` ✱, `verhalten.eskalation.ziel` ✱ |
| `rueckruf` | `verhalten.aufgaben`, `verhalten.eskalation.modus` ✱ |
| `weiterleitung` | `rufnummer.variante` ✱, `rufnummer.bestehendeNummer` ✱, `verhalten.eskalation.modus` ✱, `verhalten.eskalation.ziel` ✱ |
| `integrationen` | `integrationenWunsch` |
| `wizard` | Vereinigung aller obigen Pfade |
| übrige | keine Vorschläge (nur Erklären) |

`Proposal`:

```json
{
  "id": "uuid", "status": "vorgeschlagen", "area": "konfliktregeln", "assistantId": "uuid",
  "reason": "Kurze Begründung (Text)",
  "ops": [{ "path": "faqs", "label": "Häufige Fragen", "alt": [], "wert": [{"frage": "…", "antwort": "…"}], "grund": "…", "critical": false }],
  "requiresCriticalConfirm": false, "baseRev": 4, "baseVersion": 2,
  "createdAt": "…", "expiresAt": "…"
}
```

Status: `vorgeschlagen` → `bestaetigt_uebernommen` | `verworfen` | `abgelaufen`. `alt` = aktueller Wert des Entwurfs (bzw. der aktiven Version), `wert` = vorgeschlagener neuer Wert, beide bereits normalisiert (das UI zeigt eine Vorher/Nachher-Vorschau). Das Frontend darf **nur** die vom Server gelieferte Vorschau anzeigen und über `apply` bestätigen; es sendet nie selbst Werte.

## 5. Fehlercodes

| HTTP | `error` | Bedeutung |
|---|---|---|
| 400 | `botcheck` | Botcheck-Token fehlt/ungültig; `json` – ungültiges JSON |
| 401 | `nicht_angemeldet` | Portalroute ohne Sitzung |
| 403 | `rolle` / `origin` / `mfa_einrichtung_erforderlich` | Berechtigung / Herkunft / MFA-Pflicht |
| 404 | `nicht_gefunden` | Unterhaltung/Vorschlag/Assistent unbekannt **oder fremd** (kein Unterschied) |
| 409 | `veraltet` / `bereits_entschieden` / `unterhaltung_zu_lang` / `konflikt` | Frische/Status/Länge/Gleichzeitigkeit |
| 410 | `abgelaufen` | Vorschlag abgelaufen |
| 413 | `zu_gross` | Body zu groß |
| 415 | `content_type` | kein JSON |
| 422 | `validierung` (Felder in `details.fields`), `eingabe_zu_lang`, `bereich_ungueltig`, `bestaetigung_fehlt`, `bestaetigung_kritisch` | Eingabefehler |
| 429 | `zu_viele_anfragen` (`Retry-After`), `kontingent_erschoepft` (`details.scope`: `netz_tag` \| `global_tag` \| `mandant_tag` \| `nutzer_tag`) | Rate-Limit / Tageskontingent |
| 502 | `anbieter_fehler` | Provider-Fehler (kein Detail an Kunden) |
| 503 | `assist_deaktiviert`, `assist_nicht_konfiguriert`, `assist_nicht_freigegeben`, `anbieter_ausgelastet` (`Retry-After`) | Nicht verfügbar / Provider überlastet (429/5xx beim Provider) |
| 504 | `anbieter_zeitueberschreitung` | Provider-Timeout |

Kundentexte nennen nie interne Details, Modelle oder Schlüssel. Rate-Limit-Treffer und Kontingentüberschreitungen werden gezählt (Betreiber-Auswertung).

## 6. Quoten (Standardwerte, per ENV änderbar; siehe 8)

Öffentlich: 6 Nachrichten/Minute/IP (im Prozess), 30/Tag je IP-Teilnetz (IPv4 /24, IPv6 /48; nur HMAC gespeichert), 1000/Tag global (Betreiberwarnung `assist.budget.warnung` bei Überschreitung), höchstens 40 Nachrichten je Unterhaltung. Portal: 200/Tag je Mandant, 100/Tag je Benutzer, 30/Minute je Benutzer. Eingabe höchstens 1000 Zeichen, Verlauf an den Provider höchstens 12 Nachrichten, Ausgabe höchstens 700 Tokens, höchstens 4 Tool-Schleifen je Nachricht. Kontingent wird **vor** dem Providerauftrag reserviert (atomar in der Datenbank). Es gibt keine unbegrenzte kostenlose Nutzung.

## 7. Voice-Anbindung (Vorbereitung für die Sprachumsetzung)

Es gibt **keine zweite Voice-Architektur**. Aus `server/assist/index.mjs` (`createAssist(...)`) stehen bereit:

- `assist.voice.instructions({ session, area })` – System-Anweisungen (gleiche Richtlinie wie Text; `session` = `{ kind: 'public' }` oder `{ kind: 'portal', tenantId, userId, role, assistantId? }`, **immer serverseitig aus der Sitzung gebildet**).
- `assist.voice.tools(session)` – Tool-Definitionen im Realtime-kompatiblen Format `[{ type: 'function', name, description, parameters }]` (dieselbe Allowlist wie Text; öffentliche Sitzungen: nur lesende Wissens-Tools).
- `assist.voice.executeTool(session, name, args)` → `{ ok, output }` bzw. `{ ok:false, code }` – dieselbe Berechtigungsprüfung, Schema-Validierung, Schleifen-/Audit-Regeln wie Text. Tool-Ergebnisse sind nicht vertrauenswürdige Daten.
- `assist.voice.recordUsage({ session, conversationId?, model, audioSeconds, inputTokens?, outputTokens?, latencyMs?, status? })` – schreibt in `assist_usage` mit `kind = 'voice'` (getrennt von Text), inkl. Kontingentprüfung über `assist.voice.reserve(session)`.
- Das Voice-Backend nutzt dieselben Kill-Switches (`assist.enabled()`), dieselben Vorschlagsobjekte (`propose_config_change` erzeugt nur einen Vorschlag; Übernahme geschieht ausschließlich per `apply`-Route nach Bestätigung im UI, nie durch Sprache allein).
- Der Realtime-Schlüssel/Ephemeral-Token für Browser/App wird **nicht** vom Kern erzeugt (dafür fehlt ein verifizierter, freigegebener Pfad); der Voice-Agent ergänzt ihn serverseitig und gibt dem Client nie den Hauptschlüssel.

## 8. Konfiguration (ENV)

| Variable | Standard | Bedeutung |
|---|---|---|
| `TELVO_ASSIST_ENABLED` | `1` | zentraler Kill-Switch (`0` = aus). Zusätzlich DB-Schalter (`scripts/operator.mjs assist-off|assist-on|assist-status`, wirkt ohne Neustart) |
| `TELVO_ASSIST_PROVIDER` | `openai`, wenn `OPENAI_ASSIST_MODEL` gesetzt, sonst `none` | `openai` \| `fake` (nur Entwicklung/Test, nie Produktion) \| `none` |
| `OPENAI_ASSIST_MODEL` | – (**kein** Standardmodell) | Modell für den Text-Assistenten (Responses API); ohne Wert bleibt Assist „nicht konfiguriert“ |
| `OPENAI_API_KEY` | – | gemeinsamer Schlüssel (wie Voice); nie im Frontend/Log |
| `OPENAI_BASE_URL` | `https://api.openai.com` | Basis-URL-Override (gleiche Variable wie Voice; Tests: lokaler Fake-Server) |
| `TELVO_ALLOW_REAL_ASSIST` | `0` | Freigabe für den echten Host `api.openai.com` (Startschutz wie `TELVO_ALLOW_REAL_LIVE`); ohne Freigabe kein echter Aufruf |
| `TELVO_ASSIST_TIMEOUT_MS` / `_RETRIES` | 20000 / 1 | Provider-Zeitlimit / Wiederholungen (nur 429/5xx/Netz, nur vor Beginn der Ausgabe) |
| `TELVO_ASSIST_PUBLIC_PER_MIN` / `_PUBLIC_DAY_NET` / `_PUBLIC_DAY_GLOBAL` | 6 / 30 / 1000 | öffentliche Limits |
| `TELVO_ASSIST_TENANT_DAY` / `_USER_DAY` / `_USER_PER_MIN` | 200 / 100 / 30 | Portal-Limits |
| `TELVO_ASSIST_MAX_INPUT_CHARS` / `_MAX_HISTORY` / `_MAX_OUTPUT_TOKENS` / `_TOOL_LOOPS` / `_CONV_MESSAGES` | 1000 / 12 / 700 / 4 / 40 | Eingabe-/Verlaufs-/Ausgabe-/Schleifenlimits |
| `TELVO_ASSIST_PUBLIC_DAY_TOKENS` / `_TENANT_DAY_TOKENS` | 1500000 / 600000 | Token-Tagesobergrenze (weich) öffentlich gesamt / je Mandant |
| `TELVO_ASSIST_HOST_ALLOWLIST` | – | zusätzlich erlaubte Zielhosts (kommagetrennt, nur HTTPS), z. B. eigener Proxy |
| `TELVO_ASSIST_VOICE_MAX_OUTPUT_TOKENS` | 600 | Ausgabegrenze je Antwort im Client-Secret (Wirksamkeit unverifiziert) |
| `TELVO_ASSIST_PRICES` | – | optionale Preistabelle (JSON, **Platzhalter**, siehe Kosten) |

Produktionsstart: `provider=openai` verlangt `OPENAI_ASSIST_MODEL` und `OPENAI_API_KEY`; `provider=fake` ist verboten.

## 9. Architektur (Module)

```
server/assist/
  index.mjs       createAssist(): verdrahtet alles, exportiert handle (Routen), voice-Schnittstelle, enabled(), status
  routes.mjs      HTTP-Handler /assist/* (JSON + SSE), Rate-Limits, Fehlerabbildung
  service.mjs     Orchestrierung: Verfügbarkeit → Eingabe → Kontingent → Kontext → Provider/Tool-Schleife → Ausgabeprüfung → Speichern
  provider.mjs    Provider-Abstraktion: openai (Responses API), fake (simuliert), none
  knowledge.mjs   Wissensbasis laden, versionieren (Hash), BM25-Suche (lokal, deterministisch)
  knowledge/*.json  Inhalte (Quelle/Status je Eintrag)
  context.mjs     Sitzungsarten, Bereiche, Konfigurationsauszug, Onboarding-Status, Richtlinie/Anweisungen
  tools.mjs       Tool-Registry/Allowlist, Schema-Prüfung, Berechtigung, Ausführung, Audit
  proposals.mjs   Vorschläge erzeugen/übernehmen/verwerfen (über assistants.saveDraft)
  store.mjs       Datenbankzugriff (Unterhaltungen, Nachrichten, Nutzung, Schalter)
  schema.mjs      kleiner JSON-Schema-Prüfer · text.mjs  Normalisierung/Stemming/Injektionsmuster
migrations/0012_assist.sql   assist_settings, assist_conversations, assist_messages, assist_proposals, assist_usage, Betreiberfunktionen, Aufbewahrung
```

Die ausführlichen Abschnitte zu Provider, Wissensbasis-Pflege, Sicherheit, Kosten, Aufbewahrung und Grenzen folgen unten (Abschnitte 10 ff.).

---

## 10. Provider (Text) und Modelle

- Treiber (`TELVO_ASSIST_PROVIDER`): `openai` (Responses API, `POST {OPENAI_BASE_URL}/v1/responses`, `store:false`, strukturierte Ausgabe `{antwort, unsicher, folgefragen, quellen}`, Funktions-Tools, Streaming per SSE), `fake` (deterministisch, regelbasiert, nur Entwicklung/Test, in Produktion verboten, Antworten tragen „Simulierte Antwort“), `none` (Standard ohne Modell: Assist meldet `nicht_konfiguriert`).
- Modelle getrennt konfiguriert: **Text** `OPENAI_ASSIST_MODEL` (kein Standardwert, kein Rückgriff auf das Live-Modell); **Sprache** `OPENAI_LIVE_MODEL` (bestehende Voice-Infrastruktur). Gemeinsamer Schlüssel `OPENAI_API_KEY` (nur serverseitig; nie im Frontend, in Antworten, Logs oder Audit).
- Schutz vor versehentlichen Echtaufrufen: Ein echter OpenAI-Host wird nur mit `TELVO_ALLOW_REAL_ASSIST=1` angesprochen (sonst Zustand `nicht_freigegeben`, es wird nichts gesendet). Eine Basis-URL ohne echten OpenAI-Host (lokaler Test-/Fake-Server) gilt als `simuliert`. Nicht-lokale Basis-URLs müssen HTTPS sein.
- Wiederholung (`TELVO_ASSIST_RETRIES`, Standard 1) nur bei 429/5xx/Timeout/Netzwerk und nur **vor** der ersten ausgegebenen Textmenge sowie innerhalb des Zeitbudgets (`TELVO_ASSIST_TIMEOUT_MS`); 5xx/429 → `503 anbieter_ausgelastet`, Timeout → `504`, sonstige Fehler → `502 anbieter_fehler`. Kundentexte enthalten nie Anbieterdetails.
- **Nicht gegen die echte API verifiziert:** Die Anbindung ist ausschließlich gegen lokale Fake-Server getestet (Request-Form, Streaming-Ereignisse, Tool-Schleife, Fehlerpfade). Vor Freischaltung ist ein kontrollierter Smoke-Test mit echtem Schlüssel nötig (Abschnitt 14).

## 11. Wissensbasis pflegen

- Ort: `server/assist/knowledge/*.json` (`produkt` öffentlich, `konfiguration`/`bereiche`/`faq` Portal bzw. öffentlich je Eintrag, `meta.json` mit Version, Support-Platzhalter und Synonymen). Version = `meta.version` + Inhalts-Hash (wird beim Start berechnet und im Log/Status geführt).
- Jeder Eintrag: `id`, `titel`, `text`, `status` (`verfügbar` | `vorläufig` | `simuliert` | `geplant` | `nicht verfügbar`), `quelle`, `sichtbarkeit` (`public` | `portal`). Einträge mit Status `geplant`/`nicht verfügbar` müssen im Text selbst sagen, dass die Funktion nicht verfügbar ist (Ladeprüfung + Test). Preise stehen als **vorläufig** und werden gegen die Tarifdaten der Migration geprüft (Test).
- Abruf: lokale BM25-Suche (deutsche Normalisierung, Synonyme, Teilwortabgleich), deterministisch, ohne externe Dienste. Unbekannte Frage → „weiß ich nicht“ + Support-Hinweis (öffentlich ohne Modellaufruf).
- Änderungen: JSON anpassen, `meta.version` erhöhen, `node --test server/test/assist-knowledge.test.mjs` (≥ 25 Goldfragen, unbekannte Fragen, Statusehrlichkeit, Preis-/Modellkonsistenz) ausführen. Der Support-Kontakt ist ein **Platzhalter**, solange kein echter Kontakt festgelegt ist.

## 12. Sicherheit

- Mandant, Rolle, Nutzer und Assistent stammen **ausschließlich** aus der Sitzung bzw. werden gegen sie geprüft (`assistantId` → 404 bei fremder ID). Der Body liefert nur `message`, `conversationId`, `area` (Whitelist), `assistantId`. Öffentliche und Portal-Sitzungen sind getrennt (eigene Wissenssichtbarkeit, Tools, Tabellenbereiche mit Zeilensicherheit; öffentliche Zeilen nur im Systemkontext).
- Prompt-Injection: Systemregeln mit höchster Priorität, Nutzer-/Kontext-/Tool-Inhalte als Daten gekennzeichnet (`<<<DATEN … DATEN>>>`), Eingabe-Normalisierung und Längenlimit, Muster-Telemetrie (`injektion_verdacht` in `assist_usage.flags`, Logs ohne Eingabetext), Themenbegrenzung, Ausgabeprüfung (Schema, Bereinigung von HTML/Steuerzeichen, Schwärzung von Schlüsseln/Tokens, Kanarienstring gegen Prompt-Leck, Statusehrlichkeit „geplant“).
- Werkzeuge: feste Allowlist (`search_knowledge`, `get_area_help`, `get_config_excerpt`, `get_onboarding_status`, `propose_config_change`), strikte Schemas (zusätzliche Felder abgelehnt), Rechteprüfung vor jedem Aufruf, Schleifenlimit (`TELVO_ASSIST_TOOL_LOOPS`), Audit je Aufruf nur mit Metadaten (`assist.tool`), unbekannte Werkzeuge → abgewiesen + `assist.sicherheitsereignis`. Es gibt **keine** Werkzeuge/Routen für Veröffentlichen, Aktivieren, Pausieren, Tarif, Zahlung, Provider, Aufzeichnung.
- Änderungen nur über Vorschläge: Übernahme verlangt `confirm:true` + `proposalId`, Rolle owner/admin/editor und den Ersteller des Vorschlags, Frische (`baseRev` = aktuelle Entwurfsrevision, sonst 409), bei kritischen Feldern zusätzlich `confirmCritical`. Die Speicherung läuft über die bestehende Entwurfslogik (`assistants.saveDraft`, Revision +1); Audit `assist.vorschlag_uebernommen` ohne Inhalte.
- Kill-Switch: `TELVO_ASSIST_ENABLED=0` (ENV) und/oder `scripts/operator.mjs assist-off|assist-on` (DB, wirkt pro Anfrage ohne Neustart). Status: `assist-status`.

## 13. Kosten, Kontingente, Aufbewahrung

- Nutzung je Anfrage in `assist_usage` (Art `text`|`voice`, Bereich öffentlich/Portal, Tokens, Audiosekunden, Latenz, Status, Rate-Limit-Treffer, Verdachts-Flags) – **ohne Inhalte**. Auswertung: `node scripts/operator.mjs assist-usage [--days N]`. Kunden sehen über `GET /assist/usage` (nur Inhaber) ausschließlich Anzahl/Restkontingent, keine Kosten.
- Kosten sind **Schätzungen** und nur vorhanden, wenn `TELVO_ASSIST_PRICES` (JSON: `textInputPerMTok`, `textCachedInputPerMTok`, `textOutputPerMTok`, `voicePerMinute`; EUR; **Platzhalter, keine Preisangabe von OpenAI**) gesetzt ist; sonst `NULL`. Abrechnungsgrundlage bleibt die Anbieterrechnung.
- Kontingent wird atomar **vor** dem Anbieteraufruf reserviert; Überschreitungen und Rate-Limit-Treffer werden gezählt; bei Erschöpfung (Netz/Global/Mandant) erscheint eine Betreiberwarnung `assist.budget.warnung` in `operator alerts` (höchstens eine je Stunde und Bereich, ohne Personenbezug).
- Aufbewahrung (Platzhalter in `retention_policies`, rechtlich zu klären): öffentliche Unterhaltungen 3 Tage, Portal-Unterhaltungen 90 Tage, Vorschläge 90 Tage, Nutzung 395 Tage; Bereinigung über `operator_purge_expired`. Nutzer können Unterhaltungen jederzeit löschen (`DELETE /assist/conversations/{id}`); Mandantenlöschung entfernt alle Assist-Daten des Mandanten.

## 14. Bekannte Grenzen und offene Voraussetzungen

- Keine Verifikation gegen die echte Responses API (nur lokale Fake-Server); Modell, Schlüssel und Freigabe (`TELVO_ALLOW_REAL_ASSIST=1`) stehen aus.
- Support-Kontakt, Tarifpreise und Aufbewahrungsfristen sind Platzhalter bzw. vorläufig.
- Schon gestreamte Textteile können nicht zurückgenommen werden; maßgeblich ist `done.message.text` (nach Bereinigung).
- Der Sprachmodus ist vorbereitet (Abschnitt 7) und per `GET /assist/status` → `voice.available=false` als nicht verfügbar markiert.

## Sprachmodus (Voice) – Stand 2026-12-20, **nicht live verifiziert**

> **Ehrlichkeit:** Der Sprachmodus ist vollständig vorbereitet und gegen lokale Fake-Server und einen echten Chrome (Fake-Mikrofon) getestet, aber **nie gegen die echte OpenAI-API gelaufen**. Der Vertrag zu OpenAI (Client-Secret-Pfad, SDP-Austausch, Datenkanal-Ereignisse) steht an einer Stelle (`server/voice/browser-contract.mjs`, `VERIFIED = false`) und muss vor dem ersten echten Aufruf mit der API-Referenz abgeglichen werden. Antworten tragen `verified: false`; der Treiber `fake` ist zusätzlich `simulated: true` (kein Audio, keine KI-Stimme).

**Eine Architektur:** Anweisungen, Tool-Allowlist, Berechtigungen, Kill-Switch und Nutzungsmessung stammen aus `createAssist().voice` (wie Text); `server/assist/voice.mjs` ergänzt nur Sitzung, Client-Secret und Abrechnung. Keine zweite Voice-Architektur: Die vorhandene Telefonie-Voice (`server/voice/*`, SIP/Sideband) bleibt unberührt und hat eigene Kontingente.

### Ablauf
1. Client fordert `POST /assist/voice/public/session` (Website; Botcheck wie Text, **nie** Portalkontext, auch nicht mit Login-Cookie) oder `POST /assist/voice/session` (Portal; Cookie oder Bearer; Mandant/Rolle/Benutzer aus der Sitzung, `area`/`assistantId` nur als geprüfter Hinweis) an.
2. Server prüft: Verfügbarkeit (ENV-/DB-Kill-Switch, Treiber, Freigabe) → Parallelität → Tageskontingent (atomar, `assist_usage.kind = 'voice'`, getrennt von Text) → fordert bei OpenAI ein **kurzlebiges Client-Secret** an (Anweisungen und Tools werden serverseitig in die Sitzung geschrieben) → gibt **nur** `{ sessionId, clientSecret{value,expiresAt}, connect{url,dataChannel}, model, maxSeconds, endsAt, quota, controlToken (nur öffentlich) }` zurück. Das Echo der Anbieter-Sitzung (Anweisungen) wird verworfen; der API-Schlüssel verlässt den Server nie.
3. Browser: Mikrofon (nach Einwilligungs-/KI-Hinweis im Widget) → WebRTC (SDP an `connect.url` mit dem Secret als Bearer, Datenkanal `oai-events`) → Audio direkt Client ↔ OpenAI. Der Server sieht kein Audio und kein Transkript.
4. Tool-Aufrufe des Modells leitet der Client an `POST /assist/voice/session/{id}/tools` (`{ name, arguments, callId }`). Antwort `{ ok, output, untrusted: true, proposal? }`; `output` ist als nicht vertrauenswürdige Daten markiert. Vorschläge (`propose_config_change`) ändern nichts; Übernahme nur per `…/proposals/{id}/apply` nach Bestätigung im UI, nie per Sprache.
5. `POST /assist/voice/session/{id}/end` beendet die Sitzung. **Die Dauer misst der Server** (Erstellung bis Ende, begrenzt auf `maxSeconds + Kulanz`); Browserangaben werden ignoriert. Ende ist idempotent. Ohne `end` rechnet ein Aufräumlauf (alle 15 s) nach `maxSeconds + Kulanz` ab (`status=error`, `error_class=timeout`) und schließt die Sitzung. Die Abrechnung ist eine **Obergrenze** (Sitzungsdauer, nicht Gesprächsaktivität), weil der Server das Audio nicht sieht.
6. `GET /assist/voice/status` (ohne Login) und `voice.available` in `GET /assist/status` melden den Zustand (`aktiv | simuliert | deaktiviert | nicht_konfiguriert | nicht_freigegeben`).

### Entscheidungen
- **Tools über Server-Route statt Sideband:** Die Sideband-Anbindung hängt am unbelegten Live-Vertrag und braucht eine zweite Dauerverbindung. Die Route nutzt dieselbe Authentifizierung wie jede API (Cookie/Bearer, auch für Apps), ist ohne Netz testbar und läuft durch denselben Tool-Router (Allowlist, Schema, Rolle bei **jedem** Aufruf frisch geprüft, Audit). Pfad ist sitzungsgebunden (`/session/{id}/tools`) statt `/voice/tools`.
- **Sitzungsregister im Prozess** (wie der Rate-Limiter), keine eigene Migration. Nach einem Neustart bleiben laufende Sitzungen „reserviert“ (zählen 10 Minuten, dann verfallen sie) und können nicht mehr beendet werden; Mehrinstanzbetrieb bräuchte ein gemeinsames Register (offen).
- **Besitz:** öffentlich = Besitz des zufälligen `controlToken` (nur Hash im Speicher) **und** gleiches Teilnetz; Portal = gleicher Benutzer **und** Mandant. Fremde/andere Art → `404` (kein Unterschied zu „unbekannt“).
- **Keine Transkript-Persistenz** (Standard und einzige Variante): Weder Audio noch Transkript noch Tool-Argumente werden gespeichert; `assist_usage` enthält nur Zähler/Metadaten (Sekunden, Modell, Provider, Latenz, Status, Tool-Anzahl). Das Transkript lebt nur im Browser (Widget). Eine Speicherung bräuchte ausdrückliche Einwilligung, Aufbewahrungsfrist und Löschfunktion (nicht gebaut).
- Logs enthalten nur gekürzte Sitzungs-ID, Art, Status, Sekunden; nie Secret, Schlüssel, Anweisungen oder Inhalte.

### Grenzen (ENV, Standard)
| Variable | Standard | Bedeutung |
|---|---|---|
| `TELVO_ASSIST_VOICE_ENABLED` | `1` | Sprach-Kill-Switch (zusätzlich gelten `TELVO_ASSIST_ENABLED` und der DB-Schalter `assist-off`) |
| `TELVO_ASSIST_VOICE_PROVIDER` | `fake`, wenn der Textprovider `fake` ist; `openai`, wenn `OPENAI_API_KEY` und Modell vorhanden; sonst `none` | `openai` \| `fake` (nur Dev/Test, in Produktion verboten) \| `none` |
| `OPENAI_LIVE_MODEL` / `OPENAI_API_KEY` / `OPENAI_BASE_URL` | vorhanden / vorhanden / `https://api.openai.com` | Modell und Schlüssel wie bisher (gemeinsam mit der Telefonie); Tests nutzen eine lokale Basis-URL |
| `TELVO_ALLOW_REAL_ASSIST` | `0` | ohne `1` **kein** Aufruf gegen `api.openai.com` (Zustand `nicht_freigegeben`) |
| `TELVO_ASSIST_VOICE_MAX_SECONDS` / `_GRACE_SECONDS` | 300 / 20 | harte Sitzungsdauer / Kulanz bis zur Server-Schließung |
| `TELVO_ASSIST_VOICE_SECRET_TTL` | 60 | Gültigkeit des Client-Secrets (Sekunden) |
| `TELVO_ASSIST_VOICE_PUBLIC_DAY_NET` / `_PUBLIC_DAY_GLOBAL` / `_TENANT_DAY` / `_USER_DAY` | 3 / 100 / 20 / 10 | Sitzungen je Tag (öffentlich je Teilnetz und global; Portal je Mandant und Benutzer) |
| `TELVO_ASSIST_VOICE_CONCURRENT_NET` / `_TENANT` / `_GLOBAL` | 1 / 2 / 5 | gleichzeitige Sitzungen |
| `TELVO_ASSIST_VOICE_PUBLIC_PER_MIN` / `_USER_PER_MIN` / `_TOOL_MAX` | 3 / 5 / 30 | Sitzungsstarts je Minute; Tool-Aufrufe je Sitzung |
| `TELVO_ASSIST_PRICES` | – | optional `voicePerMinute` (Platzhalter); ohne Wert bleibt die Kostenschätzung `NULL` |

Fehler (zusätzlich zu Abschnitt 5): `429 sprachsitzung_aktiv` (Parallelitätsgrenze), `409 sitzung_beendet`, `429 kontingent_erschoepft` (`details.scope`), `502/503/504` Provider (`anbieter_fehler`, `anbieter_ausgelastet`, `anbieter_zeitueberschreitung`) – Kundentext ohne Details.

### Client `src/assist/assist-voice.js`
Klassisches IIFE ohne Abhängigkeiten, CSP-konform; registriert sich über `TelvoAssist.voice.register()` im Widget. Ablauf: Mikrofon (Fehler: verweigert / kein Gerät / sonstiges → deutsche Meldung) → Sitzung → WebRTC → Status `requesting-mic → connecting → listening ↔ speaking`, bei Verbindungsverlust `reconnecting` (neue Serversitzung, höchstens 2 Versuche, alte wird abgerechnet), Zeitlimit clientseitig gespiegelt, `AbortSignal`/`pagehide` beenden sauber. Transkript aus Datenkanal-Ereignissen (beta- und GA-Namen toleriert). Fachlogik ist ausschließlich serverseitig; der Client ist für Android/iOS-Clients nachbaubar (gleiche Routen, Bearer statt Cookie, `X-Assist-Voice-Token` nur öffentlich).

### Tests
`server/test/assist-voice.test.mjs` (Fake-Realtime-Server, echte DB): Status/Freigabe, Secret ohne Schlüssel/Echo, öffentliche Tool-Allowlist, serverseitige Dauer und Idempotenz, Abbruch-Aufräumen, Tool-Route (Injektion, Schreib-Tools, Grenze), Portal-Bindung/IDOR/Cross-Session/Rolle frisch, Kill-Switch (ENV+DB), Kontingent und Parallelität, Provider-Fehler/Timeout, Rate-Limits, Botcheck, keine Inhaltsspalten. `scripts/test-assist-voice.mjs` (Mock-Adapter): Start/Stop, Mikrofonfehler, Reconnect, Tool-Weiterleitung, Zeitlimit, Simulation. Browser-Check (Chrome headless mit `--use-fake-device-for-media-stream`): Berechtigungs-/Statusablauf gewährt und verweigert (nur UI-Ablauf, **kein** echtes OpenAI).

### Externe Voraussetzungen vor dem Echtbetrieb (nicht erfüllt)
1. Gültiger `OPENAI_API_KEY` mit Realtime-/Live-Freigabe und das passende `OPENAI_LIVE_MODEL`.
2. **Bestätigter Client-Secret-Vertrag** (Pfad, Body, Antwortfelder, SDP-URL, Datenkanal, Ereignisnamen, Zulässigkeit vorkonfigurierter Tools/Anweisungen) gegen die API-Referenz; danach `VERIFIED` setzen und Ereignisnamen im Client prüfen.
3. `TELVO_ALLOW_REAL_ASSIST=1` – nur nach ausdrücklicher Freigabe (kostenpflichtig).
4. Datenschutz: Auftragsverarbeitung/Datenschutzhinweis für Audio-Verarbeitung durch OpenAI, Einwilligungs-/KI-Hinweistext im Widget (Mikrofon), Datenresidenz prüfen.
5. HTTPS auf der Website und im Portal (Mikrofon nur in sicheren Kontexten); Seiten-CSP muss `connect-src` zu `https://api.openai.com` erlauben, falls eine einschränkende `connect-src`/`default-src` gesetzt wird; falls gesetzt, `Permissions-Policy: microphone=(self)`.
6. Realer Smoke-Test (Mikrofon, Antwort, Tool-Aufruf, Ende, Abrechnungszeile) und Kostenkontrolle (`TELVO_ASSIST_PRICES`, Kontingente) vor Freischaltung.

## Widget (Frontend) – Stand 2026-12-20

Ein gemeinsamer Quelltext in `src/assist/`: `assist-core.js` (Transport, SSE-Parser, Zustandsmaschine, Fehlerabbildung; ohne DOM, Node-testbar), `assist-widget.js` (UI), `assist-widget.css` (nur Design-Tokens), optional `assist-voice.js` (Sprach-Client). Klassische IIFE-Skripte, globales `TelvoAssist`, keine Abhängigkeiten, CSP-konform (kein Inline-Skript/-Style, ausschließlich `textContent`, nie `innerHTML`; Antworten, Quellen, Folgefragen, Vorschlagswerte und Transkripte sind Text).

- **Website** (`scripts/build.mjs`, Modus `public`): `<div data-assist-root data-api-url=… data-privacy-url=… data-contact-url=…>`; Auto-Mount. API-Basis = `site.config` `portal.apiUrl`. Auf Startseite, Einrichtung (Button höher gesetzt wegen der Wizard-Navigation) und Kontakt; **nicht** auf den (Entwurfs-)Rechtstexten (dort soll kein KI-Assistent Rechtsfragen beantworten). Ohne `portal.apiUrl` zeigt das Widget ehrlich „Telvo Assist ist hier nicht angeschlossen“ (Eingabe gesperrt). Öffentliche Anfragen: `credentials: 'omit'`, Botcheck (`/botcheck`, wie Wizard), nur Bereich `allgemein`, nie Mandantendaten.
- **Portal** (`scripts/build-portal.mjs`, Modus `portal`): `portal/js/main.js` mountet nach Login (nicht bei MFA-Einschränkung/Auth-Seiten) per `TelvoAssist.mount({mode:'portal', …})` und entfernt das Widget beim Abmelden. Kontext = Route + sichtbarer Editor-Abschnitt (`sec-<key>` → Whitelist-Bereich, `core.SECTION_AREA`); es werden nur `area` (und Mandanten-Kopfzeile wie im Portal-Client) gesendet. Cookie-Sitzung (`credentials: 'include'`).
- **Vorschläge**: Karte mit Stufen Erklären/Vorschlagen/Übernehmen, Vorher/Nachher je Feld, Begründung. „Übernehmen“ verlangt einen zweiten, ausdrücklichen Schritt (bei kritischen Feldern zusätzlich ein Häkchen → `confirmCritical`). Nach Erfolg: Browser-Ereignis `telvo:assist-applied` (`detail`: `proposalId, assistantId, area, rev, version` – keine Inhalte); `portal/js/main.js` lädt daraufhin den Editor neu (Entwurf/Revision konsistent, keine eigene Schreiblogik). 409 → „Entwurf wurde zwischenzeitlich geändert“ mit „Vorschlag neu anfordern“; 410/409 bereits entschieden/403 mit eigenen Texten. Es wird nie veröffentlicht oder aktiviert; der Hinweis „nur als Entwurf übernommen“ ist immer sichtbar.
- **Zustände**: nicht konfiguriert, deaktiviert (Kill-Switch), nicht freigegeben, Kontingent erschöpft, Rate-Limit, Provider-Ausfall (Teiltext bleibt, als unvollständig markiert), offline, Sitzung abgelaufen, Simulation (`simulated: true` → „Simulation“-Kennzeichnung).
- **Sprache**: Schalter nur, wenn `GET /assist/status` `voice.available === true` meldet, sonst „Sprachmodus: derzeit nicht verfügbar.“. Vor dem Mikrofonzugriff muss der Einwilligungs-/KI-Hinweis bestätigt werden (Audio über OpenAI, Transkript nur im Browser; bei `voice.simulated` der Simulationshinweis, sonst „noch nicht live verifiziert“). Hook: `TelvoAssist.voice.register(impl)` mit `impl.start(host)`/`stop()`/`supported()`, `host = {mode, apiBase, area, assistantId, container, signal, onStatus, onTranscript, onProposal, onError}`.
- **Tests**: `node scripts/test-assist-widget.mjs` (SSE-Parser mit allen Chunk-Teilungen, Stream/Abbruch/Fehler, Zustandsmaschine, Vorschläge, XSS-Textdarstellung); Browser-QA `scripts/qa-assist-widget.mjs` (Chrome/CDP; Aufruf siehe Dateikopf; Screenshots `artifacts/qa/telvo/assist/`). Dunkelschema: die Design-Tokens kennen keines, das Widget folgt ihnen (Hell, `forced-colors` unterstützt).

### Sicherheitsrunde 3 – Änderungen und Restrisiko (Voice)
- **Kontingent:** Fehlgeschlagene Aufträge zählen mit (Abbruch/Anbieterfehler verbrauchen Tokens/Audio); Ablehnungen vor dem Auftrag und Sprach-Mint-Fehler (`refused`) nicht. Zusätzlich Token-Tagesobergrenze: `TELVO_ASSIST_PUBLIC_DAY_TOKENS` (öffentlich gesamt, 1 500 000) und `TELVO_ASSIST_TENANT_DAY_TOKENS` (je Mandant, 600 000), weiche Grenze; Bereiche `global_tokens`/`mandant_tokens` (Betreiberwarnung).
- **Verweigerungszeilen** (`quota`, `rate_limited`) werden je Stunde aggregiert (`assist_usage.hits`).
- **Zielhost:** `TELVO_ASSIST_HOST_ALLOWLIST` (kommagetrennt, nur HTTPS) erlaubt zusätzlich einen eigenen Proxy; ohne Eintrag geht der Schlüssel nur an `api.openai.com` (mit `TELVO_ALLOW_REAL_ASSIST=1`) oder an Loopback (Tests). In Produktion ist `OPENAI_BASE_URL` auf `https://api.openai.com` festgelegt; Weiterleitungen werden nie verfolgt.
- **Voice – Restrisiko:** Mit dem Client-Secret verbindet sich der Client direkt mit OpenAI. Der Server kann die WebRTC-Verbindung weder trennen noch die Sitzungskonfiguration dort sperren; „Server schließt selbst“ meint nur die **Buchung** und die **Tool-Route** (nach Maximum + Kulanz sind Tool-Aufrufe gesperrt). Ein manipulierter Client kann die Realtime-Sitzung verlängern oder per `session.update` Anweisungen ändern (soweit der Anbieter das für Client-Secrets zulässt – unverifiziert). Abgemildert durch: kurze Secret-Lebensdauer (`TELVO_ASSIST_VOICE_SECRET_TTL`), `max_output_tokens` im Secret-Body (`TELVO_ASSIST_VOICE_MAX_OUTPUT_TOKENS`, Wirksamkeit unverifiziert), serverseitige Dauer/Kontingente, Tageslimits und Parallelitätsgrenzen, und: alle Aktionen laufen über die Tool-Route mit Berechtigungsprüfung. Vor dem Echtbetrieb gegen die API-Referenz prüfen.
- **Single-Instance (Betriebsvoraussetzung, M7):** Das Sprachsitzungsregister (`server/assist/voice.mjs`) und die Rate-Limiter liegen im Prozess. Die API muss daher als **genau eine Instanz** laufen (bzw. mit Sticky-Routing je Sitzung, was nicht vorgesehen ist). Bei mehreren Instanzen funktionieren `…/end` und `…/tools` nur auf der Instanz, die die Sitzung angelegt hat; Parallelitätsgrenzen gelten je Instanz. Vor horizontaler Skalierung muss das Register in die Datenbank (Folgeaufgabe).
- **Kritische Felder:** Weiterleitungs-/Eskalationsziel und Rufnummer (`critical` in der Vorschau) kann nur Inhaber/Administrator übernehmen (`403 rolle_kritisch`); das Widget zeigt den Zielwert im Klartext („von der KI vorgeschlagen“). Die Übernahme ist atomar (Vorschlag und Entwurf in einer Transaktion).
- Eigener Voice-Canary (getrennt vom Text-Canary); `X-Telvo-Client` ist nur beratend (Mindestversion), kein Sicherheitsmerkmal.
