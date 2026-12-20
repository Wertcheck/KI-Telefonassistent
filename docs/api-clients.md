# API für native Clients (Android/iOS) – Leitfaden für App-Teams

Stand: Plattform-Vorbereitung (Migration 0013). **Die Apps selbst gibt es noch nicht**; dieses Dokument beschreibt, wie die bestehende API (`/api/v1`, Vertrag: [`openapi.json`](openapi.json)) von nativen Clients genutzt wird. Es gibt bewusst **keine separate „Mobile-API“**: Web-Portal und Apps verwenden dieselben Routen, dieselbe Autorisierung und dieselben Datenmodelle. Einordnung in die Gesamtarchitektur: [plattform-architektur.md](plattform-architektur.md), Abschnitt „Plattformfähigkeit Android/iOS“.

Die maschinenlesbare Endpunktübersicht (Pfade, Schemas, Rollen je Operation `x-roles`, Beispiele, Fehlerantworten) ist ausschließlich `docs/openapi.json` (auch live unter `GET /api/v1/openapi.json`). Hier stehen nur die Regeln, die der Vertrag nicht ausdrücken kann.

## 1. Authentifizierung

Zwei Sitzungsarten, **gleiche Konten, gleiche Rechte**:

| | Browser (Portal) | Gerät (App) |
|---|---|---|
| Anmeldung | `POST /auth/login` | `POST /auth/device/login` |
| Träger | HttpOnly-Cookie `telvo_session` | `Authorization: Bearer tvo_at_…` |
| Lebensdauer | 14 Tage absolut, 24 h Leerlauf | Zugriffs-Token **15 Minuten**; Refresh-Token **30 Tage** (gleitend, höchstens 180 Tage ab Login) |
| CSRF | Origin-Prüfung bei schreibenden Anfragen | nicht anfällig, **keine Origin nötig** |
| Widerruf | Logout, Liste, Passwortänderung | Geräte-Logout, Liste, Passwortänderung/Reset, Wiederverwendungserkennung |

Alle geschützten Routen akzeptieren beide Träger unverändert (Test: gleiche Route per Cookie und per Bearer → gleiche Rechte). Wird beides gesendet, gilt der Bearer.

### Geräte-Login

```
App                                          API
 | POST /auth/device/login                    |
 |  {email, password, totp?|recoveryCode?,    |
 |   device:{name, platform, appVersion,      |
 |           deviceId?}}  ------------------> |  Rate-Limit/Sperre wie /auth/login,
 |                                            |  MFA-Pflicht wie im Web, Audit
 | <-- 200 {accessToken tvo_at_…, expiresAt,  |
 |          refreshToken tvo_rt_…,            |
 |          refreshExpiresAt, deviceId,       |
 |          user, memberships, mfaRestricted} |
```

* `401 mfa_erforderlich` → Code der Authenticator-App (`totp`) oder Wiederherstellungscode nachreichen.
* `mfaRestricted: true`: Rolle mit MFA-Pflicht (Inhaber, Administrator, Abrechnung) ohne eingerichtete MFA. Die Sitzung erlaubt nur `/me`, `/me/mfa/*` und Logout, bis MFA eingerichtet ist (wie im Web).
* `device.platform`: `ios|android|web|other`; `deviceId` ist optional (stabile Installationskennung, wird **nur gehasht** gespeichert); `name` ist der Anzeigename in der Geräteliste.
* Token-Präfixe `tvo_at_` / `tvo_rt_` dienen dem Leak-Scanning (Secret-Scanner/Logfilter). Die Token sind undurchsichtig (nicht parsen); der Server speichert nur den SHA-256-Hash.

### Refresh und Rotation

```
App                                          API
 | POST /auth/token/refresh {refreshToken}    |
 |  ----------------------------------------> |  altes Refresh-Token wird einmalig eingelöst
 | <-- 200 neues Paar (access + refresh)      |  altes Zugriffs-Token sofort ungültig
 |                                            |
 | (Angreifer/Altbestand legt ein BEREITS     |
 |  rotiertes Refresh-Token erneut vor)       |
 |  ----------------------------------------> |  401 refresh_ungueltig, gesamte Geräte-Sitzung
 |                                            |  widerrufen + Audit + Sicherheits-Mail
```

Regeln für die App:

1. Das neue Refresh-Token **vor** der weiteren Nutzung dauerhaft speichern (atomar ersetzen). Geht die Antwort eines Refresh im Netz verloren, ist das alte Token verbraucht; ein zweiter Versuch gilt als Wiederverwendung und beendet die Sitzung → Nutzer muss sich neu anmelden. Deshalb Refresh **nie parallel** aus mehreren Threads auslösen (eine Single-Flight-Sperre im Client).
2. Bei `401 nicht_angemeldet` auf einer normalen Route: **einmal** refreshen und die Anfrage wiederholen; bei `401 refresh_ungueltig` → Anmeldebildschirm.
3. Das Zugriffs-Token läuft nach 15 Minuten ab; proaktiv kurz vor `expiresAt` refreshen ist erlaubt.

### Geräteverwaltung

* `GET /auth/devices`: eigene Web- und Geräte-Sitzungen (Name, Plattform, App-Version, zuletzt gesehen; **kein** IP-Hash, keine Tokens); die aktuelle ist `current: true`.
* `DELETE /auth/devices/{id}`: Gerät abmelden (nur eigene; fremde/unbekannte IDs → 404).
* `POST /auth/devices/revoke-others`: alle anderen Sitzungen beenden.
* `POST /auth/device/logout`: aktuelles Gerät abmelden (entfernt auch die Push-Registrierung).
* Passwortänderung beendet alle anderen Sitzungen, Passwort-Reset **alle**; beides gilt auch für Geräte.

### Sichere Speicherung (Empfehlung für die Apps)

* **iOS:** Refresh-Token in der **Keychain** (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, kein iCloud-Sync); Zugriffs-Token nur im Speicher.
* **Android:** Refresh-Token verschlüsselt mit einem Schlüssel im **Android Keystore** (z. B. EncryptedSharedPreferences/Tink), Backup ausschließen (`allowBackup=false`/Datenextraktionsregeln); Zugriffs-Token nur im Speicher.
* Tokens nie in Logs, Crash-Reports, URLs oder Analytics. Optional Biometrie vor der Nutzung des Refresh-Tokens.
* TLS-Pinning ist keine Pflicht dieser API; falls gewünscht, mit Pin-Rotation planen.

## 2. Versionierung und Deprecation

* Pfadpräfix `/api/v1`; jede Antwort trägt `X-Telvo-API-Version: 1`.
* **Additive Änderungen** (neue Felder, Routen, optionale Parameter, neue Enum-Werte bei Anzeigefeldern) sind innerhalb von v1 erlaubt: Clients **müssen unbekannte Felder ignorieren**.
* **Breaking Changes** erscheinen ausschließlich als `/api/v2` **parallel zu v1**; v1 bleibt danach **mindestens 6 Monate** in Betrieb.
* Ankündigung per Header `Deprecation: @<unix>` (RFC 9745), `Sunset: <HTTP-Datum>` und `Link: <…>; rel="deprecation"` an der betroffenen Route sowie in `GET /meta` (`deprecations`). Der Mechanismus ist vorhanden (`config.platform.deprecations`, `server/core/api-meta.mjs`); derzeit ist **keine** Route veraltet.
* `GET /meta` (ohne Anmeldung): `apiVersion`, `minClientVersion` je Plattform, `capabilities`, `features` (nur `{id, level}` mit `live|vorbereitet|simuliert|aus`), `serverTime` (Uhrenabgleich, z. B. für TOTP-Hinweise).
* **Mindest-App-Version:** `TELVO_MIN_CLIENT_VERSION_IOS` / `_ANDROID` (leer = keine). Die App sendet `X-Telvo-Client: ios/1.4.2` (bei Geräte-Login zusätzlich `device.appVersion`); darunter antwortet die API `426 client_veraltet` (`details.minVersion`). `/meta` bleibt immer erreichbar.
* `X-Request-Id`: optionale Korrelations-ID des Clients (8–64 Zeichen `A–Z a–z 0–9 . _ -`); sonst vom Server erzeugt. Sie steht in **jeder** Antwort (Header) und in jedem Fehlerkörper (`requestId`) und in den Server-Logs – bei Supportanfragen angeben.

## 3. Fehlerformat und HTTP-Semantik

Jeder Fehler hat die Form `{ "error": "<code>", "message": "<deutscher Text>", "fields"?: {…}, "details"?: {…}, "requestId": "…" }`. Auswertung **immer über `error`** (stabil), nie über `message`.

| Status | `error` (Auswahl) | Bedeutung / Client-Verhalten |
|---|---|---|
| 400 | `json`, `if_match`, `idempotency_key`, `token_ungueltig`, `botcheck` | Anfrage fehlerhaft – nicht wiederholen |
| 401 | `nicht_angemeldet`, `refresh_ungueltig`, `anmeldung_fehlgeschlagen`, `mfa_erforderlich` | Token abgelaufen → einmal refreshen; sonst Anmeldung |
| 403 | `rolle`, `kein_zugriff`, `origin`, `mfa_einrichtung_erforderlich`, `passwort`, `mfa_pflicht` | Berechtigung fehlt – nicht wiederholen |
| 404 | `nicht_gefunden`, `kein_entwurf` | auch für **fremde** Ressourcen (kein Rückschluss auf Existenz) |
| 409 | `konflikt`, `zustand`, `idempotency_laeuft`, `kein_geraet`, `bereits`, `limit`, `kein_mandant` | Zustandskonflikt; bei `idempotency_laeuft` kurz warten und mit demselben Schlüssel wiederholen |
| 410 | `cursor_zu_alt` | Änderungsfeed: Vollabgleich nötig (`details.fullSync`, `details.cursor`) |
| 412 | `konflikt` | `If-Match` veraltet; `details.current` = aktueller Stand, Header `ETag` = aktuelle Revision → zusammenführen, erneut senden |
| 413/415 | `zu_gross`, `content_type` | nicht wiederholen |
| 422 | `validierung`, `idempotency_key_konflikt` | `fields` nennt die Felder; Eingabe korrigieren |
| 426 | `client_veraltet` | App aktualisieren (`details.minVersion`) |
| 428 | `if_match_fehlt` | `If-Match` mitsenden |
| 429 | `zu_viele_anfragen` | **Retry-After** (Sekunden) abwarten, dann wiederholen |
| 500 | `intern` | mit `requestId` melden; nur idempotente Anfragen automatisch wiederholen |
| 503 | `ausgelastet` | **Retry-After** abwarten (Exponential Backoff mit Jitter) |

Wiederholungsregeln: GET/PUT/DELETE sind wiederholbar; `POST` mit Nebenwirkung **nur mit `Idempotency-Key`** (siehe 4.2). Niemals 4xx (außer 401/429/409-läuft) automatisch wiederholen.

### Rate-Limits

Je Nutzer 600 Anfragen/Minute; Anmeldung 20/15 min je IP und 10/15 min je Konto+IP (5 Fehlversuche → 15 Minuten Sperre, wie im Web); Refresh 120/15 min je IP und 30/15 min je Token; Änderungsfeed 120/Minute je Sitzung; Push-Registrierung 30/Stunde je Sitzung; weitere fachliche Limits stehen in der Operationsbeschreibung. Antwort `429` mit `Retry-After`. Hinweis: Die Zähler liegen im Prozessspeicher je Instanz (siehe Integrationsbericht, `rate_limits`).

## 4. Synchronisation und Konsistenz

Das Backend ist die Quelle der Wahrheit. Es gibt kein Echtzeit-Protokoll; Clients holen Änderungen per Feed ab (Polling beim Öffnen/Fokus, optional später per Push-Hinweis).

### 4.1 Revisionen: ETag / If-Match / If-None-Match

* `GET /assistants/{id}/draft` liefert den Entwurf mit `ETag: "<rev>"`; `If-None-Match` → `304` ohne Körper.
* `PUT /assistants/{id}/draft` verlangt `If-Match: "<rev>"` (der geladene Stand). Veraltet → **412 `konflikt`** mit `details.current` (aktueller Stand) und `ETag`; fehlt der Header → **428**. Der Client führt zusammen (Drei-Wege-Merge über den zuletzt geladenen und den aktuellen Stand) und sendet erneut. Gleichzeitige Änderungen führen so zu einem Konflikt statt zu einer verlorenen Änderung.
* `GET /assistants/{id}` und `GET /assistants` tragen einen **schwachen** ETag (`W/"…"`) für `If-None-Match` (nur Cache-Validierung, nicht für `If-Match`).

### 4.2 Idempotency-Key

Für `POST /assistants`, `PUT …/draft`, `POST …/publish`, `POST …/onboarding/submit`, `POST …/documents` (Upload) – (Anrufnotizen gibt es noch nicht):

* Header `Idempotency-Key: <8–64 Zeichen A–Z a–z 0–9 _ ->` (z. B. UUID ohne Bindestrich-Pflicht, **pro logischer Aktion neu**, bei Wiederholung **gleich**).
* Wiederholung mit gleichem Inhalt innerhalb von **24 h** → die gespeicherte Antwort (Statuscode, Körper, ETag) mit Header `Idempotent-Replay: true`; es wird nichts doppelt ausgeführt.
* Gleicher Schlüssel, anderer Inhalt/andere Route → `422 idempotency_key_konflikt`. Läuft die Erstanfrage noch → `409 idempotency_laeuft` (`Retry-After`).
* Fehlerantworten werden **nicht** gespeichert: nach Korrektur darf derselbe Schlüssel erneut verwendet werden. Der Schlüssel gilt je Nutzer und Mandant.

### 4.3 Änderungsfeed

`GET /sync/changes?since=<cursor>&limit=<1–500>` (alle Rollen; Mandant per Sitzung bzw. `X-Tenant-Id`):

```
{ "cursor": "128", "changes": [ {"type":"assistant_draft","id":"…","rev":7,"at":"…","op":"update"}, … ], "hasMore": false }
```

* **Nur** Typ, ID, Revision, Zeit, Operation – nie Inhalte oder Rufnummern. Zum Inhalt dann die normale GET-Route (z. B. Entwurf, Assistent, Abonnement) abrufen.
* Typen: `assistant`, `assistant_draft` (rev = Entwurfs-Revision), `assistant_published` (rev = Version), `phone_route`, `subscription` (nur owner/admin/billing), `provisioning_job`, `call` (neu/Statuswechsel), `member` (nur owner/admin). Der Feed ist **rollengefiltert** und mandantengetrennt.
* Der Cursor ist je Mandant monoton und entspricht der Commit-Reihenfolge; gespeichert wird der zuletzt erhaltene `cursor`. `hasMore: true` → sofort weiter mit dem neuen Cursor. Einträge können mehrfach vorkommen (mehrere Änderungen derselben Entität) – Clients verarbeiten idempotent.
* **Neustart/Erstsync:** `GET /sync/changes` ohne `since` liefert nur den aktuellen Cursor. Ablauf: Cursor holen → Vollabgleich über die GET-Routen → ab diesem Cursor Feed abfragen.
* **Aufbewahrung:** 30 Tage (`retention_policies.change_log`, Platzhalter). Ein älterer Cursor (`since` vor der Löschgrenze) → `410 cursor_zu_alt`: Vollabgleich wie beim Erstsync.
* Nach erneutem Login/Offline-Phase: letzten Cursor behalten (er ist nicht an die Sitzung gebunden, nur an den Mandanten).

## 5. Push und Ereignisse (nur Vorbereitung – es wird NICHTS versendet)

* `PUT /devices/push-token {platform: apns|fcm, token, appVersion?}` registriert das Push-Token der **Geräte-Sitzung** (Cookie-Sitzungen: `409 kein_geraet`); `DELETE /devices/push-token` entfernt es. Das Token wird mit `TELVO_DATA_KEY` verschlüsselt gespeichert (zum Senden im Klartext nötig) und zusätzlich gehasht (ein Token gehört höchstens einer Sitzung). Geräte-Logout, Widerruf, Passwortänderung und Wiederverwendungserkennung löschen es.
* `GET /notifications/events` ist der Ereignisfeed je Mandant (`status: offen` solange kein Versand-Treiber existiert). Ereigniskatalog:

| Typ | Auslöser | Befüllt seit 0013 |
|---|---|---|
| `einrichtung_status` | Einrichtungsauftrag: bereit zur Prüfung / aktiviert / fehlgeschlagen / blockiert (`code`) | ja (Datenbank-Trigger, keine Verhaltensänderung) |
| `zahlung` | Abonnement → Zahlungsproblem (nur owner/admin/billing sichtbar) | ja |
| `verpasster_anruf` | Anruf nicht angenommen | nein – Schnittstelle `platform.eventRecord()` vorhanden, Anbindung folgt mit der Anrufhistorie |
| `neue_zusammenfassung` | Gesprächszusammenfassung liegt vor | nein (Schnittstelle) |
| `systemmeldung` | Betriebsmeldung | nein (Schnittstelle) |

* Versand-Treiber: `TELVO_PUSH_DRIVER=none` (einziger Wert; in `GET /meta`/Integrationsbericht ehrlich „aus“). APNs-/FCM-Zugangsdaten und ein Sende-Worker sind **externe Voraussetzungen** und nicht implementiert. Ereignisse enthalten nie Inhalte oder Rufnummern – ein späterer Push trägt nur Typ/ID, der Inhalt wird nach dem Öffnen per API (mit Berechtigungsprüfung) geladen.

## 6. Rollen und Berechtigungen

Rollen je Mandant: `owner`, `admin`, `editor`, `viewer`, `billing`; die Berechtigungen stehen je Operation als `x-roles` im Vertrag und tabellarisch in [rollenmatrix.md](rollenmatrix.md). `x-roles: ["authenticated"]` = jede angemeldete Sitzung (Konto-Funktionen). Der Mandant kommt **nie** aus dem Body: er folgt der ersten Mitgliedschaft oder dem Header `X-Tenant-Id` (gegen die Mitgliedschaften geprüft: `403 kein_zugriff`). Die Apps zeigen Funktionen anhand von `memberships[].role` aus `/me` an; die **Durchsetzung** liegt ausschließlich im Server.

## 7. Checkliste für den ersten App-Build

1. `GET /meta` beim Start: `minClientVersion` prüfen, `serverTime` merken.
2. Geräte-Login (+MFA), Tokens in Keychain/Keystore, Single-Flight-Refresh.
3. `X-Tenant-Id` setzen, wenn der Nutzer mehrere Mandanten hat; `X-Request-Id` je Anfrage mitsenden/protokollieren.
4. Schreibende Anfragen mit `Idempotency-Key` (+ `If-Match` beim Entwurf).
5. Erstsync → Feed-Polling → bei 410 Vollabgleich.
6. Fehler nach `error` auswerten, `Retry-After` beachten.

## 8. Konfiguration (Umgebungsvariablen, nur Namen)

| Variable | Standard | Wirkung |
|---|---|---|
| `TELVO_MIN_CLIENT_VERSION_IOS` / `TELVO_MIN_CLIENT_VERSION_ANDROID` | leer (keine Mindestversion) | Mindest-App-Version; darunter `426 client_veraltet`; erscheint in `GET /meta` |
| `TELVO_PUSH_DRIVER` | `none` | einziger Wert; kein Push-Versand implementiert (Integrationsbericht: `push` = aus) |
| `TELVO_DATA_KEY` | (vorhanden) | verschlüsselt die gespeicherten Push-Tokens (Rotation wie bei MFA-Geheimnissen) |

Aufbewahrung (Platzhalter in `retention_policies`, Prüfung der Fristen offen): `change_log` 30 Tage, `idempotency_keys` 1 Tag, `notification_events` 90 Tage; die Bereinigung läuft im Worker (`platform_housekeeping()`) und beim Feed-Abruf je Mandant.

### Hinweise Runde 3 (Sicherheitsprüfung)
- **Refresh-Toleranzfenster:** Wird das gerade rotierte Refresh-Token innerhalb von 20 Sekunden erneut vorgelegt (Antwort verloren, Doppelanfrage), liefert die API ein **neues** Paar und widerruft nicht; die Regel „Refresh nie parallel“ bleibt trotzdem bestehen. Spätere Wiederverwendung eines rotierten Tokens widerruft weiter die Sitzung.
- `X-Telvo-Client` ist **nur beratend** (Mindestversion/Anzeige) und vom Client frei wählbar – kein Sicherheitsmerkmal; Berechtigungen hängen ausschließlich an Sitzung und Rolle.
- `POST /auth/login` mit `client: 'app'` ist **veraltet** (Antwort mit `Deprecation: true`); Apps verwenden `POST /auth/device/login`.
- Push-Token: ein Token, das bereits einem anderen Konto zugeordnet ist, wird nicht übernommen (`409 push_token_vergeben`); erst nach Abmeldung/Widerruf der alten Registrierung ist es frei.
- Kritische Assist-Vorschläge (Weiterleitung, Eskalationsziel, Rufnummer): Übernahme nur Inhaber/Administrator (`403 rolle_kritisch`).
