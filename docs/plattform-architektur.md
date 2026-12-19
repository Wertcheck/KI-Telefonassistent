# Telvo-Plattform – Architekturplan (Revision 2, nach CTO-Entscheidungen)

Prüfdatum aller Quellen: **2026-12-19**. Status: Entwurf zur Freigabe durch den CTO.
**Dieses Dokument ist die einzige Änderung dieser Phase.** Es wurden kein Anwendungscode geändert, keine Commits oder Pushes erzeugt, keine API-Aufrufe an OpenAI, Twilio, Telnyx oder sipgate ausgeführt, keine Telefonate geführt, nichts gebucht, installiert oder deployt. Lexono und Jimmobilien wurden nur lesend angesehen, nichts daran verändert.

Kennzeichnung im ganzen Dokument:

| Marke | Bedeutung |
|---|---|
| **[geprüft]** | Aussage steht in der offiziellen Dokumentation des Anbieters, am Prüfdatum gelesen |
| **[Hersteller-Doku]** | Aussage steht in der offiziellen Doku eines Telefonieanbieters (nicht OpenAI) |
| **[lokal geprüft]** | Aussage wurde auf diesem Rechner/Container ohne Netzaufruf bestätigt |
| **[Annahme]** | eigene Ableitung, Allgemeinwissen oder Schätzung, **nicht** gegen eine Quelle belegt |
| **[offen]** | nicht belegt, vor der Umsetzung zu klären |

---

## 1. Architekturdiagramm

```
 Öffentlich                         Telvo-Backend (EU-Region, eigener Dienst)                       OpenAI (EU-Projekt)
 ──────────                         ────────────────────────────────────────                        ───────────────────
 Website / Wizard                  ┌──────────────────────────────────────────────┐
 (GitHub Pages, statisch)  HTTPS ─▶│ HTTP-Schicht (Node, Standardbibliothek)      │
 keine Schlüssel                   │  /api/v1/onboarding  /auth  /tenants  /admin │
                                   │  /api/v1/callback-requests  /healthz         │
 Betreiber-Konsole (später) ─────▶ │  Auth · Validierung · Rate-Limits · Budgets  │
                                   │                                              │
                                   │ Domänenmodule (jede Abfrage mit tenant_id)   │
                                   │  tenants · users · tenant_config(TelvoModel) │
                                   │  knowledge · flows · workflows · tasks       │
                                   │  phone_routes · calls · usage · audit        │
                                   │                                              │        (1) Webhook live.transport.incoming
                                   │ Voice-Schicht                                │ ◀──────────────────────────────────────────┐
                                   │  WebhookReceiver (Signatur, Dedup)           │ ─── (2) POST /v1/live/sessions/{id}/accept ─┤
                                   │  LiveSessionManager (Sideband-Client)  ──────┼──── (3) wss …/live/sessions/{id}/attach ───▶│ GPT-Live
                                   │  ToolRunner (Allowlist, Schema, Mandant)     │          Ereignisse, Tools, hangup/refer    │
                                   │                                              │                                             │
                                   │ PostgreSQL-Zugriff (pg, Pool, RLS)           │                                             │
                                   └───────────────┬──────────────────────────────┘                                             │
                                                   │                                                                            │
                                         ┌─────────▼──────────┐                                                                 │
                                         │ PostgreSQL (EU)    │       Rufnummern-Weg (Audio läuft NICHT über Telvo):            │
                                         │ RLS, App-Rolle     │                                                                 │
                                         └────────────────────┘                                                                 │
 Anrufer ─▶ Kundennummer ─Weiterleitung─▶ Telvo-Zielnummer (DID je Mandant) ─▶ SIP-Anbieter ═══ SIP/TLS + SRTP ═════════════════▶ sip-eu.api.openai.com
                                                                              (Trunk zeigt auf sip:PROJECT_ID@sip-eu…;transport=tls)
```

Kernaussage: Bei direkter SIP-Anbindung wandert das Audio **vom Telefonieanbieter direkt zu OpenAI**; Telvo ist nur Steuerung (Webhook, Annahme, Sideband, Tools, Datenhaltung). Es gibt keinen eigenen Medienserver. Das ist durch die offizielle OpenAI-Doku und die Telnyx-Doku gedeckt (siehe Abschnitt 4 und 9).

**Zweiter Weg (nur für Rückruf-Dienst, ausgehend):** Telvo ruft `POST /v1/live/sessions` mit `transport.type: "sip"`, Ziel-Rufnummer und Trunk-Zugang des Anbieters auf; OpenAI wählt über den Trunk. Auch hier kein Audio über Telvo.

---

## 2. Verbindliche Technologieentscheidungen

### 2.1 Entscheidungen des CTO (übernommen, nicht mehr verhandelbar)

| Nr. | Entscheidung | Umsetzung im Plan |
|---|---|---|
| 1 | PostgreSQL produktiv **und** lokal | Abschnitt 3; SQLite/`node:sqlite` ist verworfen |
| 2 | Abhängigkeit `pg` freigegeben | einzige neue Laufzeitabhängigkeit (Abschnitt 2.2) |
| 3 | `ws` nur bei nachgewiesenem eigenem WebSocket-Server | **Nachweis fällt negativ aus – `ws` wird nicht benötigt** (Abschnitt 2.3) |
| 4 | Hosting mit EU-Standort, Anbieterwahl offen | nur Anforderungen, keine Wahl (Abschnitt 5.1) |
| 5 | `OPENAI_API_KEY` bleibt lokal/Secret-Store, nie in die Cloud-Sitzung | Abschnitt 5.2 |
| 6 | GPT-Live zunächst nur gegen Fake-Server; echter Smoke-Test separat freigeben | Abschnitt 6, Phase 5 |
| 7 | Audio-Beispiele: Variante B (echter GPT-Live-Assistent + synthetischer TTS-Anrufer) | Abschnitt 7 |
| 8 | Fünf branchenspezifische Beispielgespräche | Abschnitt 7 |
| 9 | Aufzeichnung standardmäßig aus | `store: false`, keine Audiospeicherung (Abschnitt 8) |
| 10 | Kundennummern werden auf individuelle Telvo-Zielrufnummern weitergeleitet | Abschnitt 3.4 |
| 11 | Lexono/Jimmobilien nur lesend als Referenz | Abschnitt 2.4 |
| 12 | Nur `Wertcheck/KI-Telefonassistent` ist Arbeitsrepository | – |

### 2.2 Abhängigkeiten

| Paket | Zweck | Status |
|---|---|---|
| `pg` | PostgreSQL-Treiber (Pool, parametrisierte Abfragen, Transaktionen) | freigegeben (CTO-Entscheidung 2); Version bei Einführung festlegen und per Lockfile pinnen |
| `ws` | WebSocket-Server | **nicht freigegeben und nicht erforderlich** |
| `openai` (SDK) | Ereignis-Typen, Webhook-Prüfung | **nicht freigegeben**; die Doku zeigt SDK-Beispiele, die Schnittstelle ist aber auch ohne SDK nutzbar [Annahme] |
| Migrations-Werkzeug | – | keines; nummerierte SQL-Dateien plus kleiner Runner im Repo |

### 2.3 WebSocket: Client ja, Server nein (Prüfung nach CTO-Vorgabe 3)

1. Node 22.23.5 hat einen eingebauten globalen `WebSocket`-Client **[lokal geprüft]**.
2. Der eingebaute Client akzeptiert als zweites Argument `{ headers }` und sendet den Header tatsächlich: Test gegen einen lokalen Dummy-HTTP-Server auf `127.0.0.1` zeigte `Authorization: Bearer TESTONLY` am Server **[lokal geprüft, kein externer Netzaufruf]**. Damit ist der nötige `Authorization`-Header für die OpenAI-Verbindung machbar. Dass genau diese undici-Erweiterung in künftigen Node-Versionen erhalten bleibt, ist nicht zugesichert; Node-Version wird gepinnt **[Annahme]**.
3. Die OpenAI-Doku verlangt für Telefonie ausschließlich einen **ausgehenden** WebSocket vom Backend („Sideband“, `wss://api.openai.com/v1/live/sessions/{session_id}/attach`) **[geprüft: voice-sip, voice-server-controls]**. Der Server verbindet sich als Client, er nimmt keine WebSocket-Verbindungen an.
4. Auch Telnyx beschreibt „Caller ↔ Telnyx ↔ GPT-Live. Your application does not relay audio.“ und nennt eigenes Media Streaming nur als Alternative, falls jeder Audio-Frame verarbeitet werden müsste **[Hersteller-Doku, Telnyx GPT-Live-Guide]**.
5. Einen WebSocket-**Server** bräuchte Telvo nur für eine eigene Medien-Brücke (z. B. Twilio Media Streams → Telvo → GPT-Live). Diesen Weg wählen wir nicht (Abschnitt 4.3).
6. Webhooks sind normales HTTP; ein eingebauter Node-HTTP-Server genügt.

**Ergebnis:** `ws` wird nicht beantragt. Fällt später eine Medien-Brücke an, ist das eine neue, getrennte Freigabe.

### 2.4 Referenz aus Lexono und Jimmobilien (nur lesend gesichtet)

| Repository | Beobachtung | Bedeutung für Telvo |
|---|---|---|
| Lexono (`5735e5b`) | Python, SQLAlchemy 2 und Alembic-Migrationen; SQLite im Prototyp, PostgreSQL als Produktionsoption; `CLAUDE.md` verlangt „Aktenkontext strikt isolieren“, Audit jeder KI-Aktion, keine Secrets in Code/Logs, Evidence-before-Done; Betrieb mit Caddy + systemd (`deploy/`) | Gleiche Grundsätze (Isolation, Audit, keine Fake-Vollständigkeit) übernehmen. Technik (Python/Alembic) wird **nicht** übernommen, Telvo bleibt Node |
| Jimmobilien (lokal `jimmobilen`) | statische Website (HTML/CSS/JS) | nur UI/Motion-Referenz, bereits eingeflossen; keine Backend-Vorgaben |

Beides **[geprüft im Repository, nur gelesen]**. Das Lexono-Repository liegt als Klon außerhalb des Arbeitsrepositories; es wurde nichts verändert.

---

## 3. Datenmodell und Mandantenkonzept (PostgreSQL)

Alle Aussagen dieses Abschnitts zu PostgreSQL-Verhalten sind **[Annahme]** aus Allgemeinwissen und müssen vor der Umsetzung gegen die PostgreSQL-Doku und mit Tests belegt werden (Testplan unten). Ein Netzaufruf zur PostgreSQL-Doku fand nicht statt.

### 3.1 Rollen und Verbindungen

| Rolle | Rechte | Verwendung |
|---|---|---|
| `telvo_owner` | Eigentümer der Tabellen, DDL | nur Migrationen (CI/Deployment), nie zur Laufzeit |
| `telvo_app` | `NOSUPERUSER NOBYPASSRLS`, nur DML auf Tabellen, **nicht** Eigentümer | alle Mandantenzugriffe der Anwendung |
| `telvo_platform` | getrennte, enge Rechte (z. B. Zähler, Mandantenliste), eigene Policies, **nie** Zugriff auf Gesprächs-/Wissensinhalt | Plattform-Admin-Pfad |

Regeln: Tabellen-Eigentümer und Superuser umgehen RLS; deshalb darf die Laufzeit-Rolle weder Eigentümer noch Superuser sein, und jede mandantenbezogene Tabelle erhält zusätzlich `ALTER TABLE … FORCE ROW LEVEL SECURITY`.

### 3.2 Kernschema (Skizze, nicht ausgeführt)

```sql
-- Konvention: jede mandantenbezogene Tabelle hat tenant_id NOT NULL REFERENCES tenants(id)
CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, status text NOT NULL CHECK (status IN ('entwurf','aktiv','pausiert')),
  region text NOT NULL DEFAULT 'eu', created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE users (id uuid PRIMARY KEY, email citext UNIQUE NOT NULL, pw_hash text NOT NULL, ...);
CREATE TABLE memberships (tenant_id uuid, user_id uuid, role text CHECK (role IN ('owner','admin','member')),
  PRIMARY KEY (tenant_id, user_id));

CREATE TABLE tenant_config (tenant_id uuid, version int, model jsonb NOT NULL, -- TelvoModel Schema v4
  published_at timestamptz, PRIMARY KEY (tenant_id, version));
CREATE TABLE knowledge_items (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, kind text, body jsonb, version int, ...);
CREATE TABLE flows / workflows / integrations (secrets AES-GCM verschlüsselt) / tasks (Outbox) ...;

CREATE TABLE phone_routes (id uuid PRIMARY KEY, tenant_id uuid NOT NULL,
  did_e164 text NOT NULL UNIQUE, provider text NOT NULL, status text NOT NULL, ...);   -- eine Zielnummer = ein Mandant
CREATE TABLE calls (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, openai_session_id text UNIQUE,
  direction text, started_at timestamptz, ended_at timestamptz, close_reason text,
  billed_seconds int, caller_hash bytea /* HMAC, nie Klartext */, outcome text, ...);
CREATE TABLE call_events (id bigserial PRIMARY KEY, tenant_id uuid NOT NULL, call_id uuid, event_id text,
  type text, payload jsonb /* ohne Gesprächsinhalt */, UNIQUE (call_id, event_id));
CREATE TABLE usage_events (id bigserial PRIMARY KEY, tenant_id uuid NOT NULL, call_id uuid, kind text, seconds int, ...);
CREATE TABLE webhook_deliveries (webhook_id text PRIMARY KEY, received_at timestamptz, handled_at timestamptz); -- Dedup, ohne tenant_id
CREATE TABLE consents (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, kind text, granted_at timestamptz, ...);
CREATE TABLE audit_log (id bigserial PRIMARY KEY, tenant_id uuid, actor text, action text, at timestamptz, ...);  -- append-only
```

Gesprächsinhalte (Transkript) sind **kein** Standardfeld (Abschnitt 8). Anrufernummern liegen nur als HMAC-Hash vor (bestehendes Muster im `server/store.mjs`).

### 3.3 Row-Level Security

```sql
ALTER TABLE knowledge_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_items FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON knowledge_items
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
```

- Fehlender Kontext liefert `NULL` → **null Zeilen**, kein Fehler und kein Datenleck (fail-closed) **[Annahme, per Test zu belegen]**.
- `WITH CHECK` verhindert, dass fremde `tenant_id`-Werte geschrieben werden.
- `phone_routes` braucht eine **Vorab-Auflösung** (Mandant ist noch unbekannt). Lösung: eine `SECURITY DEFINER`-Funktion `resolve_route(did text)`, die nur `tenant_id` und Status zurückgibt, ausführbar für `telvo_app`; kein breiter Lesezugriff auf `phone_routes` außerhalb des Mandanten.

### 3.4 Mandantentrennung bei Pooling und Transaktionen

| Regel | Begründung |
|---|---|
| Jeder Mandantenzugriff läuft in einer **eigenen Transaktion**: `BEGIN; SELECT set_config('app.tenant_id', $1, true); …; COMMIT;` | der dritte Parameter `true` macht die Einstellung transaktionslokal; sie verfällt bei `COMMIT`/`ROLLBACK` und kann nicht in die nächste Nutzung der Pool-Verbindung durchsickern **[Annahme]** |
| **Nie** `SET app.tenant_id` ohne `LOCAL` und nie auf einer Pool-Verbindung dauerhaft | sonst erbt der nächste Aufrufer den Kontext |
| Einzige Zugriffsfunktion: `withTenant(tenantId, async (client) => …)`; direkter `pool.query` ist für Mandantendaten verboten (Lint-/Test-Regel) | ein einziger Durchgang statt vieler Wege |
| Mandant stammt nie aus Anfrage-Body, Query oder Modellausgabe, sondern aus Sitzung/Auth oder aus `resolve_route(did)` eines verifizierten Webhooks | Prompt-Injection und Manipulationsschutz |
| Pool-Verbindungen werden mit Statement-/Idle-Timeouts betrieben (`statement_timeout`, `idle_in_transaction_session_timeout`) | lange Transaktionen halten keine Verbindung fest |
| Falls später ein Verbindungs-Pooler (z. B. PgBouncer, Transaction-Modus) eingesetzt wird: nur transaktionslokale Einstellungen verwenden | Session-Einstellungen sind dort nicht verlässlich **[Annahme]** |
| Gesprächsverlauf (WebSocket-Sitzung, Minuten lang) hält **keine** DB-Transaktion offen; jeder Tool-Aufruf öffnet eine kurze `withTenant`-Transaktion mit der in der Sitzung gespeicherten `tenant_id` | Mandant bleibt serverseitig an die Sitzung gebunden |

### 3.5 Migrationen

Nummerierte, vorwärtsgerichtete SQL-Dateien `migrations/0001_*.sql`, ausgeführt von `telvo_owner`; Tabelle `schema_migrations`; jede Migration in einer Transaktion; Rollback-Pfad als separate `down`-Datei nur bei risikoarmen Schritten; kein automatisches Migrieren beim Anwendungsstart in Produktion (eigener Deploy-Schritt).

### 3.6 Pflichttests für die Mandantentrennung (Phase 2)

Zwei Mandanten A und B mit Testdaten. Erwartung jeweils: A sieht nichts von B.
1. SELECT/UPDATE/DELETE mit Kontext A auf B-Zeilen → 0 Zeilen betroffen.
2. INSERT mit `tenant_id = B` unter Kontext A → Fehler (`WITH CHECK`).
3. Kein Kontext gesetzt → 0 Zeilen.
4. Pool mit genau einer Verbindung: Anfrage A, danach Anfrage B → B sieht keinen A-Kontext.
5. Fehlerfall: Transaktion bricht ab (`ROLLBACK`) → Kontext weg.
6. `telvo_app` ist weder Eigentümer noch Superuser noch `BYPASSRLS` (Abfrage in `pg_roles`); `FORCE ROW LEVEL SECURITY` aktiv auf allen Mandantentabellen.
7. Parallele Anfragen A/B (Promise.all) über denselben Pool.
8. Fuzz: zufällige fremde UUIDs in jedem API-Parameter → nie 200 mit fremden Daten.

### 3.7 Lokale und Cloud-Entwicklungsumgebung (getrennt)

| Umgebung | PostgreSQL | OpenAI/Telefonie | Schlüssel |
|---|---|---|---|
| **Lokal (Rechner des Teams, Windows)** | lokale Installation oder Container (z. B. Docker Desktop); reine Entwicklungsdaten | Fake-Server; echter Smoke-Test nur nach separater Freigabe | `.env` außerhalb des Repositories, `OPENAI_API_KEY` bleibt dort |
| **Cloud-Sitzung (Claude)** | nur kurzlebig für Tests, falls freigegeben; **eine Installation oder ein Container-Start dort braucht eigene Freigabe**; im Container sind `psql`, `pg_ctlcluster`, `docker` und `ffmpeg` bereits vorhanden **[lokal geprüft]**, nichts wurde gestartet oder installiert | ausschließlich Fake-Server, **kein** echter Schlüssel | keiner |
| **Staging/Produktion (EU)** | verwaltete oder selbst betriebene PostgreSQL-Instanz in EU | echte Anbieter, nur nach Freigabe | Server-Secret-Store, nie im Repository |

Die Anwendung erhält ein Profil `TELVO_ENV=local|test|staging|production`. Beim Start gelten harte Schutzregeln: in `test` und in der Cloud-Sitzung sind echte Anbieter-Hosts im Code gesperrt, `production` verlangt vollständige Konfiguration, und ohne `OPENAI_API_KEY` startet der Dienst im Zustand „voice nicht konfiguriert“ mit verständlicher Meldung statt Absturz (wie bereits im Bestand für den Rückruf-Dienst).

### 3.8 Rufnummern- und Mandantenzuordnung

Jeder Mandant erhält **eine eigene Telvo-Zielrufnummer** (CTO-Entscheidung 10). Die Zuordnung kommt aus dem **angerufenen** Anschluss, nicht aus dem Anrufer.

Wichtige Erkenntnis aus der OpenAI-Doku: Im Webhook sind `data.sip_headers` (inkl. `To`) ausdrücklich „**untrusted caller metadata, not authorization**“ **[geprüft: voice-sip]**. Der Webhook selbst ist von OpenAI signiert, die darin enthaltenen SIP-Header nicht. Folgerung und Gegenmaßnahmen:

1. `To` wird nur als **Schlüssel für die Suche** in `phone_routes` genutzt; unbekannte Nummer → `reject` (SIP-Status 3xx–6xx, z. B. 404/486) und Protokoll.
2. Die Projekt-ID (Teil der SIP-Adresse) ist nicht geheim; wer sie kennt, kann theoretisch einen INVITE mit gefälschtem `To` senden **[Annahme]**. Gegenmaßnahmen: Rate-Limit und Parallelitäts-Limit je Zielnummer und global, Tagesbudget je Mandant, Kostenalarm, getrenntes OpenAI-Projekt je Umgebung, regelmäßig prüfen, ob OpenAI eine Absender-Authentisierung (z. B. IP-Beschränkung) für eingehendes SIP anbietet **[offen]**.
3. Mandant wird in der Datenbank an `openai_session_id` gebunden; weitere Ereignisse und Tool-Aufrufe ziehen den Mandanten ausschließlich daraus.

---

## 4. GPT-Live- und SIP-Verbindungsablauf

### 4.1 Geprüfte GPT-Live-Fakten (offizielle OpenAI-Doku)

| Punkt | Aussage | Quelle (Abschnitt 9) |
|---|---|---|
| Modell | `gpt-live-1.1`: Vollduplex, Eingabe Audio/Text, Ausgabe Audio/Text; Endpunkt `v1/live/sessions`; **nicht** `v1/realtime`; Funktionen: Streaming, Function Calling | Q1 |
| **Neuere Version** | `gpt-live-1.2` existiert (zusätzlich Videoeingang, Preis 0,07 $/Min nur bei Video) und wird in aktuellen Doku-Beispielen verwendet. In der Datenresidenz-Tabelle stehen für `/v1/live/sessions` nur `gpt-live-1` und `gpt-live-1.1` | Q2, Q12 |
| Preis | aktiv 0,05 $/Min, Standby 0,02 $/Min, Abrechnung sekundengenau; Backend-Modell und Tools separat. Der niedrigere Standby-Satz gilt für **WebRTC** bei pausierter Inferenz | Q1, Q3 |
| WebSocket-Direktweg | `wss://api.openai.com/v1/live/sessions`, `Authorization: Bearer`, erstes Ereignis `session.start`, vor Audio auf `session.started` warten; Format z. B. `{type:"audio/pcm", rate:24000}` | Q4 |
| Sitzungsabschluss | `session.close` senden, auf `session.closed` warten (liefert endgültige `usage.seconds` und `reason`: `close_requested`, `expired`, `content`, `remote_hangup`, `connection_lost`); schließt der Socket vorher, ist die Abrechnung „unbestätigt“ | Q5 |
| Laufende Nutzung | `session.usage.updated` mit kumulierten Sekunden | Q5 |
| Instruktionen | bis 16.384 Token bei Start; später anhängen per `session.instructions.append` | Q5 |
| Delegation/Tools | Modus `client` (eigenes Backend führt aus; Standard bei fehlender Angabe) oder `responses` (OpenAI-Backend-Modell). Ereignis `session.delegation.created` enthält nur Metadaten, keinen Aufgabentext. „Your application owns permissions, confirmations“. Modus nur durch neue Sitzung wechselbar | Q6 |
| Zwischenzeit | Einen Befehl/Anweisung abbrechen bricht laufende Backend-Arbeit **nicht** ab; die Anwendung muss die Aktion selbst sperren | Q6 |
| Speicherung | `store` standardmäßig `false`; mit `true` 30 Tage Aufbewahrung, Download/Fork möglich; mit Zero Data Retention wird `store` zu `false`; **keine** öffentliche Löschfunktion für gespeicherte Sitzungen | Q5, Q7 |
| Datenresidenz | GPT-Live unterstützt Region USA und Europa (EWR+Schweiz); Region wird beim **Anlegen des Projekts** gewählt, API-Schlüssel dieses Projekts mit Host `eu.api.openai.com` | Q7 |
| Moderation | manche Moderationsereignisse beenden die Sitzung, andere schneiden nur die laufende Assistentenrede ab (Fehlerereignis) | Q5 |
| Lärm/Stille | Audioeingang muss nach `session.started` weiterlaufen (auch Stille) | Q5 |

**Modellnamen-Konflikt:** Der CTO-Beschluss und die geplante `.env` nutzen `gpt-live-1.1`. Offiziell ist `1.1` verfügbar und in der EU-Tabelle gelistet; `1.2` ist neuer, in dieser Tabelle aber nicht aufgeführt. **Empfehlung:** `gpt-live-1.1` bleibt Pflichtwert (konfigurierbar über `OPENAI_LIVE_MODEL`), `1.2` wird erst nach Prüfung der EU-Verfügbarkeit bewertet. **Entscheidung E-1 (Abschnitt 10).**

### 4.2 SIP-Direktanbindung: eingehender Anruf (Soll-Ablauf)

| Schritt | Aktion | Quelle |
|---|---|---|
| 0 | Einmalig: OpenAI-Projekt in EU-Region, Webhook-Endpunkt für `live.transport.incoming`, Projekt-ID, Trunk des Anbieters zeigt auf `sip:$PROJECT_ID@sip-eu.api.openai.com;transport=tls` | Q8 |
| 1 | Anrufer wählt Kundennummer → Weiterleitung → Telvo-Zielnummer beim Anbieter → SIP über TLS mit SRTP zu OpenAI | Q8, Q9 |
| 2 | OpenAI sendet Webhook `live.transport.incoming` mit `data.type:"sip"`, `data.session_id`, `data.sip_headers`; Header `webhook-id`, `webhook-timestamp`, `webhook-signature` | Q8 |
| 3 | Telvo: Signatur prüfen (5 Minuten Toleranz laut Beispielcode), per `webhook-id` deduplizieren, **innerhalb von Sekunden antworten**, Arbeit asynchron | Q8, Q10 |
| 4 | `To` → `resolve_route(did)` → Mandant, Status `aktiv`, Limits/Budget prüfen | Abschnitt 3.8 |
| 5 | `POST /v1/live/sessions/{session_id}/accept` mit `session: {type:"live", model:"gpt-live-1.1", instructions, audio.output.voice, delegation:{type:"client"}}`; Antwort `200` (leer) nach Initialisierung; **kein** `audio.format` (SIP handelt aus). Oder `reject` mit `status_code` 300–699. Die **erste** Entscheidung gewinnt (`decision_already_made`) | Q8 |
| 6 | **Sofort** Sideband öffnen: `wss://…/live/sessions/{id}/attach` mit demselben Schlüssel; **kein** `session.start`. Replay der letzten 3 Sekunden, nach Ereignis-ID deduplizieren; bei `503` kurz mit Backoff wiederholen | Q8, Q11 |
| 7 | Gespräch: Transkript-/Delegations-Ereignisse; Tools laufen im ToolRunner; Ergebnisse als `function_call_output`-Äquivalent bzw. `session.commentary.append` mit gleicher `delegation_id` | Q6 |
| 8 | Ende: `session.close` / `POST …/hangup`; auf `session.closed` warten; `usage.seconds` in `usage_events` buchen | Q5, Q8 |
| 9 | Weiterleitung an Mensch: `POST …/refer` mit `target_uri` (`tel:` oder `sip:`) | Q8 |

Grundregel „ein Handler je Aktion“: Webhook-Zustellungen können doppelt kommen und Ereignisse auf mehreren Verbindungen auftreten; deshalb gibt es je Seiteneffekt genau einen Eigentümer (Dedup-Tabelle `webhook_deliveries`, `call_events UNIQUE (call_id, event_id)`).

DTMF: Tastentöne kommen als `transport.dtmf.received`, senden mit `transport.dtmf.send` **[geprüft: voice-sip]**.

### 4.3 Direkt-SIP gegenüber Medien-Brücke

| Kriterium | Direkt-SIP + Sideband (Empfehlung) | Medien-Brücke (z. B. Twilio Media Streams → Telvo → WebSocket) |
|---|---|---|
| Audioweg | Anbieter ↔ OpenAI, Telvo nicht im Pfad | Telvo leitet jeden Audio-Frame weiter |
| Telvo-Betrieb | HTTP-Webhook + ausgehender WebSocket | zusätzlich WebSocket-**Server**, Codec-Wandlung, Pufferung, Jitter |
| Abhängigkeit `ws` | nein | ja (oder viel Eigenbau) |
| Latenz/Fehlerquellen | weniger Teile | mehr Teile |
| Audio-Manipulation (Aufnahme, Filter) | eingeschränkt: Sideband erhält Kopien (PCM16, 24 kHz) | voll |
| Anbieter | Twilio, Telnyx, Bandwidth in OpenAI-Doku genannt | Twilio dokumentiert Media Streams + Agent Connect |
| Reifegrad Doku | OpenAI-Guide ausführlich; Telnyx-Guide nur **eingehend**, Modellname im Beispiel noch `gpt-live-1` | Twilio-Beispiele bestehen, Inhalt der Seite nicht im Detail geprüft |

**Empfehlung:** Direkt-SIP. **Voraussetzung (offen):** Beim gewählten Anbieter muss SIP-Trunk mit TLS und **verpflichtendem SRTP** sowie Weiterleitung der Zielnummer in den `To`-Header funktionieren. Das ist erst im Testbetrieb belegbar.

### 4.4 Ausgehender Anruf (Rückruf-Dienst)

`POST /v1/live/sessions` mit `session` (Modell, Instruktionen, Stimme, Delegation) und `transport: {type:"sip", destination:"+49…" (E.164, keine SIP-URIs), trunk:{provider_url:"sips:host:5061", auth:{type:"digest",username,password}, caller_number}}`; Antwort `201` mit `session.id`; danach **sofort** Sideband anhängen und auf `transport.ringing` / `transport.answered` / `transport.failed` warten **[geprüft: voice-sip]**. Wichtig:

- „Retrying the request can place a second call.“ → **kein automatisches Wiederholen** bei Timeout/`504`; Status vorher über die eigene Zustandsmaschine/Anbieter prüfen, Wiederholung nur nach bewusstem Entscheid; eigene Idempotenz-ID je Rückrufanfrage.
- Klingeln max. 3 Minuten, verbundenes Gespräch max. 2 Stunden, nicht konfigurierbar. Telvo setzt kürzere eigene Grenzen (z. B. 10 Minuten).
- Der Trunk-Zugang (SIP-Benutzer/-Passwort) wird **bei jedem Aufruf im Request-Body** an OpenAI übergeben. Datenschutz-/Sicherheitsfolge: dedizierter Trunk mit minimalen Rechten (nur ausgehende Ziele, Kostenlimit beim Anbieter), Secret nur serverseitig, Rotation.
- Der Rückruf-Dienst im Bestand (`server/`) bleibt das Schutzgerüst (Rate-Limits, Zustandsmaschine, Webhook-HMAC). Der bisherige sipgate-Adapter bleibt ungeprüft.

### 4.5 Fehlerbehandlung, Timeouts, Reconnect, Parallelität, Rate-Limits

| Thema | Vorgabe |
|---|---|
| Webhook-Antwort | schnell antworten, Verarbeitung entkoppeln; bei Verarbeitungsfehler `reject` mit passendem SIP-Status statt Anruf hängen zu lassen **[Annahme]** |
| `accept`-Fehler | HTTP-Fehler = Anruf nicht angenommen; Anruf als `fehlgeschlagen` führen, kein „angenommen“ simulieren |
| Sideband-Verlust | sofort neu verbinden (Backoff mit Obergrenze); Replay der letzten 3 s deduplizieren; der Anruf selbst läuft über SIP weiter. Bei mehrfacher Unmöglichkeit: `hangup` und Sicherheitsansage nicht möglich → Anruf beenden und protokollieren |
| `session.closed` fehlt | Abrechnung als „unbestätigt“ markieren, Abgleich über OpenAI-Nutzung manuell |
| Tool-Timeout | je Tool kurzes Limit (z. B. 5 s); bei Zeitüberschreitung ehrliche Rückmeldung an das Modell („Auskunft gerade nicht möglich“), kein Erfinden |
| Verspätete Ergebnisse | Ergebnis nur anwenden, wenn `delegation_id` noch aktuell; sonst verwerfen |
| Anrufdauer | harte Obergrenze je Mandant (Konfiguration) und je Anruf; bei Erreichen höfliche Ansage → `hangup` |
| Leerlauf | Stille ist **bezahlte aktive Zeit** (kein Standby bei SIP/WebSocket, siehe Preis-Hinweis) → Leerlauf-Erkennung (Anrufer still > N Sekunden → Nachfrage → Auflegen) **[Annahme]** |
| Parallelität | globales und mandantenbezogenes Limit auf gleichzeitige Sitzungen; OpenAI-Seite: „GPT-Live-1.1 and GPT-Live-1 have separate concurrent-session limits … apply across inference regions“ **[geprüft: Q1]**; konkrete Zahl nur im Konto einsehbar **[offen]** |
| Eingehende Rate | Limit je Zielnummer und global; Überschreitung → `reject` (z. B. 486 besetzt) |
| Wiederholungen | `accept`/`reject`/`hangup` idempotent behandeln (zweiter Aufruf liefert definierten Fehler); `create session` (ausgehend) nie blind wiederholen |
| Moderationsende | `reason: content` protokollieren, kein Neustart des Anrufs |
| Prompt-Injection | Anrufertext ist untrusted; Tool-Allowlist und Mandant nie aus Modelltext |

---

## 5. Hosting- und Sicherheitskonzept

### 5.1 Hosting-Anforderungen (keine Anbieterwahl)

Die Auswahl bleibt offen (CTO-Entscheidung 4). Anforderungen an jeden Kandidaten:

1. Rechenzentrum in der EU/im EWR, Auftragsverarbeitungsvertrag (AVV) verfügbar.
2. Öffentliche **HTTPS**-Adresse mit gültigem Zertifikat (OpenAI-Webhooks verlangen ein erreichbares HTTPS-Ziel **[geprüft: Q10]**).
3. Verwaltete PostgreSQL-Instanz in derselben Region mit Punkt-in-Zeit-Wiederherstellung **[Annahme: Wunsch, nicht belegt]**.
4. Secret-Store oder verschlüsselte Umgebungsvariablen, getrennte Secrets je Umgebung.
5. Mindestens zwei Instanzen oder schneller Neustart; kein Zustand im Prozessspeicher (Warteschlangen/Limits in PostgreSQL oder gemeinsamem Speicher, nicht im RAM einer Instanz).
6. Ausgehender Zugriff auf `eu.api.openai.com` und Anbieter-Hosts; eingehend nur 443 und die Webhooks.
7. Logs in der EU, Aufbewahrung begrenzt.
8. SIP-Medien laufen **nicht** über den Telvo-Host, daher sind die UDP-Bereiche von OpenAI (SRTP) nur beim Telefonieanbieter relevant, nicht in der Telvo-Firewall **[Annahme aus dem Architekturbild]**.

Kosten und Anbietervergleich: Abschnitt 8/Phasenplan (Entscheidung H-1).

### 5.2 Geheimnisse

| Secret | Ort | Regel |
|---|---|---|
| `OPENAI_API_KEY` | lokal in `.env` außerhalb des Repositories; später Server-Secret-Store | **nie** in die Claude-Cloud-Sitzung, nie ins Repository, nie ins Frontend, nie in Logs/Fehlermeldungen |
| `OPENAI_WEBHOOK_SECRET` | wie oben | gleiche Regel |
| SIP-Zugang je Trunk | Server-Secret-Store, bei Rückruf pro Aufruf an OpenAI übergeben | dedizierter Trunk, Rotation |
| Datenbank-Passwörter je Rolle | Secret-Store | getrennt für `telvo_owner`/`telvo_app` |
| Integrations-Zugangsdaten je Mandant | in PostgreSQL AES-GCM-verschlüsselt, Schlüssel aus Secret-Store | Schlüsselrotation vorsehen |

Die Doku betont ebenfalls: Schlüssel gehören auf den Server, nicht in Browser/Frontend **[geprüft: voice-sip, voice-server-controls]**. Eine Schlüsselübergabe an die Cloud-Sitzung wird nicht angeboten und nicht angefordert.

### 5.3 Sicherheitsprioritäten

1. **Mandantentrennung** (Abschnitt 3): RLS + `FORCE` + App-Rolle ohne `BYPASSRLS` + transaktionslokaler Kontext + Isolationstests in CI.
2. **Webhook-Sicherheit:** Signatur prüfen, Zeitfenster, Dedup, kleine Body-Grenzen; kein Logging von Rohdaten oder Signaturgeheimnis (die OpenAI-Beispiele verlangen das ausdrücklich).
3. **Kostenschutz:** Anrufdauer, Parallelität, Tagesbudget je Mandant, Alarm bei Ausreißern, Sperrung auffälliger Nummern.
4. **Auth:** E-Mail/Passwort (`scrypt` aus `node:crypto`), HttpOnly-Sitzungscookie, serverseitiger Widerruf, CSRF-Schutz, Sperre nach Fehlversuchen, Rollen `platform_admin/owner/admin/member`.
5. **API-Härtung:** Schema-Validierung, Größenlimits, Origin-Prüfung, keine Stacktraces nach außen.
6. **Protokollierung:** strukturiert, ohne Rufnummern im Klartext, ohne Gesprächsinhalt, ohne Tokens; Anrufer nur als HMAC-Hash.
7. **Tool-Sicherheit:** nur Allowlist des Mandanten, Argumente schema-geprüft, Ergebnisse klein und ohne fremde Mandantendaten.
8. **KI-Transparenz:** erste Gesprächsaussage nennt die KI (rechtliche Prüfung nach Art. 50 KI-VO steht aus **[offen]**).

---

## 6. Teststrategie für GPT-Live (CTO-Entscheidung 6)

1. **Fake-Server-Tests** (kostenlos, deterministisch): ein lokaler HTTP+WebSocket-Fake, der die in Abschnitt 4 belegte Schnittstelle nachbildet (`accept`/`reject`/`hangup`/`refer`, Sideband mit Replay, `session.closed`, Fehlerereignisse, doppelte Webhooks, `503` beim Anhängen). Der Fake wird aus der geprüften Doku abgeleitet, nicht aus Raten.
2. **Vertragstests:** Ereignisnamen und Pflichtfelder als Konstanten an einer Stelle; ein Test schlägt fehl, wenn der Code ein nicht dokumentiertes Ereignis erwartet.
3. **Echter Smoke-Test** nur nach **separater Freigabe** mit: Konto/Projekt in EU-Region, begrenzte Dauer (z. B. ≤ 60 Sekunden), Kostendeckel (z. B. ≤ 5 $), Schlüssel nur lokal. Bis dahin nichts gegen `api.openai.com`.
4. Alle Tests laufen ohne `OPENAI_API_KEY` (Fake) – derselbe Fall deckt „App startet ohne Schlüssel mit verständlicher Fehlermeldung“ ab.

---

## 7. Audio-Pipeline (Beispielgespräche)

**Vorgabe:** Variante B – echter GPT-Live-Assistent plus synthetischer TTS-Anrufer; fünf Branchen (Arztpraxis, Kanzlei, Immobilien, Onlineshop, Handwerk); fiktive Firmen/Personen, keine Funktionen, die das Produkt nicht hat.

### 7.1 Ablauf je Gespräch

```
Skript (JSON, versioniert)  ──▶  TTS (Anruferzeilen, PCM 24 kHz)  ──▶  Zeitgesteuerter Sender ──▶ GPT-Live-Sitzung (WebSocket, audio/pcm 24 kHz)
 Anruferzeilen, Pausen,          pro Zeile eine Datei, gehasht            Echtzeit-Takt, Stille          Assistent antwortet in Echtzeit
 Soll-Verlauf, Persona                                                    zwischen den Zeilen            Ausgabe-Audio + Transkript
                                                                                                                    │
                          Review-Tor (Mensch hört ab, wählt Take) ◀── Stereo-WAV + Transkript + Manifest ◀──────────┘
                                   │
                                   ▼  ffmpeg: Normalisierung, Opus/MP3, Wellenform-JSON
                          dist/audio/<branche>.opus + <branche>.vtt  → Hero-Player (`demo.audioUrl`)
```

- Anruferseite: Text-to-Speech, **nicht** GPT-Live (kein Doppel-Live-Aufbau). Kosten laut Preisseite: `gpt-4o-mini-tts` Zeilen „Audio $12,00“ und „Text $0,60“ je 1 Mio. Token, `tts-1` 15 $ je 1 Mio. Zeichen **[geprüft: Q3]**; Umrechnung auf Minuten ist **[Annahme]**.
- Assistentenseite: echte Sitzung (`gpt-live-1.1`, Stimme z. B. `marin`, Instruktionen aus dem echten Branchen-Template). Eingabeformat PCM16 24 kHz mono; Audio muss durchgehend laufen (auch Stille) **[geprüft: Q5]**; Ausgabe ebenfalls 24 kHz. Takt: Anruferzeile erst senden, wenn der Assistent fertig gesprochen hat (Transkript-/Audio-Ende), plus definierte Pause.
- Der Assistent greift nur auf **Beispiel-Wissen** der Vorlage zu (kein Zugriff auf echte Daten); Tools sind Fakes mit festen Antworten.
- Ausgabe: Stereo-WAV (links Anrufer, rechts Assistent) – dieselbe Anordnung nutzt OpenAI bei Aufzeichnungen **[geprüft: Q5]**, die Kanalaufteilung hier ist unsere Entscheidung.
- `ffmpeg` ist im Container vorhanden **[lokal geprüft]**; in der CI/lokal ist die Verfügbarkeit **[offen]**.

### 7.2 Reproduzierbarkeit

Das Assistentenverhalten ist nicht deterministisch. Reproduzierbar ist deshalb **der Prozess**, nicht der Wortlaut:

| Artefakt | Inhalt |
|---|---|
| `audio/scripts/<branche>.json` | Persona, Anruferzeilen, Pausen, Soll-Inhalte, Kennzeichnung |
| `audio/manifest.json` | je Take: Skript-Hash, Modell-ID, Snapshot-Datum, Stimme, Instruktions-Hash, TTS-Modell/-Stimme, Datum, Dauer, Kosten laut `usage.seconds`, Review-Status, Datei-Hashes |
| `scripts/audio-build.mjs` | liest Skripte, erzeugt Takes in **Trockenlauf** (Fake-Server) oder echt (nur mit Freigabe und Schlüssel), baut Dateien |
| Review-Tor | ein Mensch hört jeden Take ab; nur freigegebene Takes werden veröffentlicht; Kontrolle auf erfundene Fähigkeiten |

### 7.3 Kennzeichnung

Auf Seite und im Player: „Beispielgespräch mit synthetischen KI-Stimmen, gestellte Situation, keine echten Personen“. Der Anrufer ist eine synthetische Stimme. Rechtliche Mindestanforderungen der KI-Verordnung an synthetische Audioinhalte **[offen, Rechtsprüfung]**.

### 7.4 Kosten der Beispielproduktion (Schätzung)

5 Gespräche × ca. 2,5 Min × 3 Takes ≈ 37,5 aktive Minuten × 0,05 $ ≈ **1,9 $** GPT-Live **[Annahme: Dauer/Takes; Preis geprüft]**, zuzüglich Backend (bei Client-Delegation kein OpenAI-Backend-Modell) und TTS für die Anruferzeilen (Größenordnung unter 1 $ **[Annahme]**). Obergrenze für die Freigabe: 10 $.

---

## 8. Datenschutz, Einwilligung, Aufbewahrung, Löschung

| Thema | Vorgabe | Beleg |
|---|---|---|
| Aufzeichnung | **aus**. `store` bleibt `false`; Telvo speichert kein Audio | CTO-Entscheidung 9; OpenAI-Default `false` [geprüft: Q5, Q7] |
| Aufbewahrung bei OpenAI | `/v1/live/sessions`: nicht für Training genutzt; Aufbewahrung zur Missbrauchsüberwachung 30 Tage; Anwendungszustand keiner, bei `store:true` 30 Tage; Zero Data Retention möglich („Yes, with limitations“) | [geprüft: Q7 `your-data`, Tabellenzeile `/v1/live/sessions`]; die „limitations“ und der Umfang der 30-Tage-Abuse-Logs bei Live bitte vertraglich/AVV-seitig bestätigen **[offen]** |
| Löschung bei OpenAI | gespeicherte Sitzungen: **kein** öffentlicher Löschendpunkt → `store:true` nur mit ausdrücklicher Mandantenoption und Einwilligung | [geprüft: Q7] |
| Datenresidenz | EU-Projekt; System-/Metadaten fallen nicht darunter („system data … may be stored and processed outside the selected region“) | [geprüft: Q7] |
| Delegierte Backend-Modelle | haben eigene Datenregeln; bei Client-Delegation läuft das Backend bei Telvo | [geprüft: Q6, Q7] |
| Transkripte | nicht Standard; wenn aktiviert: Zweck, Einwilligungstext, Frist, Löschjob | Telvo-Design |
| Anrufernummern | nur als HMAC-Hash; Klartext höchstens kurzlebig im Speicher/Anbieter | Bestand `server/store.mjs` |
| Einwilligung | Der Mandant (Verantwortlicher) holt Einwilligungen ein; OpenAI verweist selbst darauf: Einwilligung, Do-not-call, Zeitfenster, Opt-out, Pflichthinweise liegen in der Verantwortung des Nutzers | [geprüft: voice-sip, Kopftext] |
| Aufbewahrung Telvo | `calls`/`usage_events`: nach Vertrag, Standard z. B. 90 Tage Rohdaten, danach aggregiert **[Annahme, Vorschlag]**; Löschjob und Mandanten-Löschfunktion (alle `tenant_id`-Zeilen) | Vorschlag |
| Verträge | AVV mit OpenAI und Telefonieanbieter, Unterauftragnehmer prüfen, Drittlandfragen bei Telefonieanbieter, DSFA-Bedarf | **[offen, Rechtsprüfung]** |
| KI-Transparenz | KI-Hinweis zu Beginn jedes Gesprächs | Art. 50 KI-VO **[offen]** |

---

## 9. Geprüfte Quellen (Prüfdatum 2026-12-19)

Alle OpenAI-Seiten wurden als `.md`-Fassung der offiziellen Dokumentation gelesen. Es wurde **kein** API-Endpunkt aufgerufen, nur Dokumentationsseiten.

| Q | URL | Konkrete Aussage | Status |
|---|---|---|---|
| Q1 | https://developers.openai.com/api/docs/models/gpt-live-1.1 | Modell-ID `gpt-live-1.1`; Vollduplex; Endpunkt `v1/live/sessions`; alle anderen Endpunkte „Not supported“; Features streaming, function_calling; Preise 0,05 $ aktiv, 0,02 $ Standby; getrennte Parallel-Sitzungslimits je Modell, gelten regionsübergreifend | geprüft |
| Q2 | https://developers.openai.com/api/docs/models/gpt-live-1.2 | `gpt-live-1.2` mit Videoeingang; 0,05 $/Min Audio, 0,07 $/Min mit Video; Standby 0,02 $ | geprüft |
| Q3 | https://developers.openai.com/api/docs/pricing | Tabelle GPT-Live: `gpt-live-1.2`, `1.1`, `1` je 0,05 $ aktiv und 0,02 $ Standby; „bills sessions per second“; `gpt-4o-mini-tts` Audio 12,00 $, Text 0,60 $ je 1 Mio. Token; `tts-1` 15 $ je 1 Mio. Zeichen | geprüft (Zuordnung der TTS-Spalten aus Textauszug, im Browser gegenzuprüfen) |
| Q4 | https://developers.openai.com/api/docs/guides/voice-websockets | `wss://api.openai.com/v1/live/sessions` ohne Query; `Authorization: Bearer`; `session.start` als erste Nachricht; vor Audio auf `session.started` warten; Format `audio/pcm` 24 kHz; Beispiel nutzt `ws`-Paket, nicht zwingend | geprüft |
| Q5 | https://developers.openai.com/api/docs/guides/live-conversations | Konfigurationsfelder (Instruktionen ≤ 16.384 Token, Stimme, `speech_eagerness`, `delegation`, `store` Default `false`); `session.usage.updated`; Graceful Close mit `session.closed` und Gründen; Fehler-/Moderationsverhalten; Aufzeichnung 30 Tage, Download als Stereo-WAV; Kontext-Ersatz bei > 90 % Kontextnutzung | geprüft |
| Q6 | https://developers.openai.com/api/docs/guides/live-delegation | Modi `client`/`responses`; Anwendung besitzt Berechtigungen und Bestätigungen; `session.delegation.created` mit ID ohne Aufgabentext; Ergebnisse per Ausgabe-Elementen; Instruktionen brechen Backend-Arbeit nicht ab; Modus nicht wechselbar ohne neue Sitzung | geprüft (Details der Client-Ereignisse vor Umsetzung nochmals mit dem API-Referenz-Schema abgleichen) |
| Q7 | https://developers.openai.com/api/docs/guides/data-residency und https://developers.openai.com/api/docs/guides/your-data | `/v1/live/sessions`: Regionen USA und Europa (EWR+Schweiz), Modelle `gpt-live-1`, `gpt-live-1.1`; Region bei Projektanlage; `eu.api.openai.com`; ZDR möglich, `store` wird dann `false`; 30 Tage bei Speicherung; kein Löschendpunkt; Systemdaten außerhalb der Region möglich; Zeile `/v1/live/sessions` in der Aufbewahrungstabelle | geprüft |
| Q8 | https://developers.openai.com/api/docs/guides/voice-sip | Eingehend: Webhook `live.transport.incoming`, `accept`/`reject`; Ausgehend: `POST /v1/live/sessions` mit `transport.type:"sip"`, Digest-Auth, `sips:`-URL, E.164-Ziel, Wiederholung kann zweiten Anruf auslösen; Klingeln ≤ 3 Min, Gespräch ≤ 2 Std; Sideband `…/attach`, Replay 3 s; `refer`, `hangup`, DTMF; SIP über TLS, SRTP Pflicht; `sip.api.openai.com`, `sip-eu.api.openai.com`, `sip-in.api.openai.com`; Port 5061; SRTP-Bereiche; `sip_headers` sind untrusted | geprüft |
| Q9 | https://developers.openai.com/api/docs/guides/live-partner-integrations | Partnerliste: LiveKit, Twilio (Agent Connect), Telnyx (ausgehend per Voice API), Bandwidth, Daily/Pipecat; Hinweis: Realtime-Integration nicht automatisch GPT-Live-kompatibel; für Telefonie die SIP-Seite lesen | geprüft |
| Q10 | https://developers.openai.com/api/docs/guides/webhooks | Webhook-Geheimnis (`OPENAI_WEBHOOK_SECRET`), Signaturprüfung mit fünf Minuten Toleranz laut Beispiel, kein Logging von Geheimnis/Rohdaten, begrenzte Zeitlimits | geprüft (genaues Signaturverfahren HMAC/Basis64 wurde nicht im Klartext gelesen → vor Umsetzung gegen Testvektoren prüfen) |
| Q11 | https://developers.openai.com/api/docs/guides/voice-server-controls | Sideband-Anhängen, Replay der letzten 3 s, Deduplizierung nach `event_id`, `503` mit Backoff wiederholen, gespiegeltes Audio PCM16 24 kHz, „Handler je Aktion“ | geprüft |
| Q12 | https://developers.openai.com/api/docs/guides/live | Einstieg GPT-Live; Verbindungsarten WebRTC (empfohlen) und WebSocket | geprüft |
| Q13 | https://developers.telnyx.com/docs/voice/sip-trunking/gpt-live-configuration-guide | Telnyx → GPT-Live direkt per SIP; „Your application does not relay audio“; TLS + SRTP Pflicht (SRTP „Mandatory“); Ziel `sip.api.openai.com`; Beispiel **nur eingehend**; Beispielcode nennt `gpt-live-1` | Hersteller-Doku |
| Q14 | https://telnyx.com/pricing.md | SIP Trunking ab 0,005 $/Min ausgehend, 0,0032 $/Min eingehend (Einstiegssätze); Deutschland: lokale Nummer 1 $/Monat und 1 $ einmalig, National 1 $/Monat; Eingehend DE Local/National 0,006 $/Min, DE Mobil 0,01 $/Min; Telnyx-Voice-AI 0,05 $/Min (Gesamtpaket, nicht GPT-Live); ausgehende Sätze nach Ziel sind dort **nicht** aufgeführt | Hersteller-Doku |
| Q15 | https://www.twilio.com/en-us/guidelines/de/regulatory | Deutsche lokale und mobile Nummern: nicht für Privatpersonen; für Unternehmen Nachweise: Handelsregisterauszug, Gewerbeanmeldung oder Finanzamt-Bestätigung (freie Berufe); Adresse im Vorwahlgebiet bei lokalen Nummern, kein Postfach | Hersteller-Doku |
| Q16 | https://www.twilio.com/en-us/guidelines/de/voice | Ausgehende Anrufe von deutschen Twilio-Nummern sollen über das Twilio-Netz laufen; Caller-ID wird in beiden Richtungen durchgereicht; für deutsche National-Rufnummern gelten TKG-Pflichten (Entgelthinweis, höchstens 0,09 €/Min, keine Warteschleifen) | Hersteller-Doku |
| Q17 | https://www.twilio.com/en-us/blog/developers/twilio-openai-gpt-live-1-api-resources | Twilio bietet „Agent Connect“ mit nativem `GPTLiveProvider` und Beispiele mit Voice Media Streams (Node/Python); die Seite nennt `gpt-live-1`, nicht `1.1`; Preise stehen dort nicht | Hersteller-Doku (nur Übersicht gelesen) |
| Q18 | https://developers.telnyx.com/llms.txt, …/regulatory-documents-full.txt | Telnyx verlangt für manche Länder landesspezifische Regulierungsnachweise; Anforderungsmodell über „requirement groups“ je Land/Nummerntyp; **konkrete deutsche Anforderungen nicht gefunden** | Hersteller-Doku, **Lücke** |
| Q19 | Lexono-Repository (`ARCHITECTURE.md`, `CLAUDE.md`, `deploy/`) | siehe Abschnitt 2.4 | nur gelesen |
| Q20 | Lokale Prüfung (Node 22.23.5) | globaler `WebSocket`, `headers` im Konstruktor wird gesendet (Test gegen `127.0.0.1`) | lokal geprüft |

**Nicht geprüft / gesperrt:**
- sipgate: `developer.sipgate.io` leitet auf `en.sipgate.io` weiter, das die Netzwerkrichtlinie sperrt; `www.sipgate.de/ki-telefonassistent` lieferte HTTP 404. Alle sipgate-Angaben aus früheren Phasen (AI-Flow-Endpunkt, Outbound-Freischaltung, AVV, Privacy) sind weiterhin **[offen]**. sipgate unterstützt nach bisherigem Kenntnisstand kein SIP zu OpenAI GPT-Live **[offen]**.
- Twilio: Preis für SIP-Trunking nach Deutschland und Twilio-Agent-Connect-Details **[offen]**; die frühere Reseller-Angabe (ca. 0,028 $/Min zu einem deutschen Festnetz) stammt von einer Drittseite und bleibt **[Annahme]**.
- Telnyx: deutsche Nummernanforderungen und ausgehende Minutenpreise nach DE **[offen]**.
- EU-Variante der WebSocket-/REST-Hosts für Live (`wss://eu.api.openai.com/v1/live/sessions`?) wurde nicht ausdrücklich bestätigt; die Doku nennt nur `eu.api.openai.com` allgemein **[offen]**.
- Alle PostgreSQL-Aussagen: Allgemeinwissen, kein Doku-Abruf **[Annahme]**.

---

## 10. Phasenplan mit Abhängigkeiten

Legende: **F** = braucht ausdrückliche Freigabe vor Beginn. Abhängigkeiten in der Spalte „nach“.

| Nr. | Phase | Inhalt | nach | Prüfung | Freigabe |
|---|---|---|---|---|---|
| 0 | CTO-Freigabe dieses Plans | Entscheidungen E-1 bis E-9 (Abschnitt 11) | – | CTO-Entscheidung | **F** |
| 1 | Backend-Grundlage | Modulstruktur, Konfig mit Profilen, `pg` einführen, Migrationsrunner, Healthcheck, „voice nicht konfiguriert“-Pfad | 0 | Unit-/API-Tests, lokal gegen lokale PostgreSQL | `pg`-Installation (bereits entschieden), lokale PG-Instanz auf Entwicklerrechner |
| 2 | Mandanten, Rollen, RLS, Auth | Schema 0001, `withTenant`, Rollenkonzept, Isolationstests Abschnitt 3.6 | 1 | Isolations-Suite in CI | – |
| 3 | Modell v4 + Onboarding-API | `TelvoModel` Schema v4 mit `wissen`, `ablauf`, `workflows[]`, `integrationen[]`, `telefonie`; `POST /onboarding/submissions` | 2 | Modell- und API-Tests, Wizard-QA | – |
| 4 | Wissensbasis, Ablauf, Workflows, Aufgaben | deklarative Engine, fünf Branchenvorlagen als Daten, `wissen_suchen`, Outbox `tasks` | 3 | Engine-Tests je Vorlage | – |
| 5 | GPT-Live-Schicht gegen Fake | `WebhookReceiver`, `LiveSessionManager` (Sideband-Client), `ToolRunner`, Fake-Server, Timeouts, Reconnect, Limits | 2, 4 | Fake-Server-Tests, Vertragstests | – |
| 5b | **Echter Smoke-Test** | eine kurze Sitzung gegen echte API | 5 | Protokoll, Kosten laut `usage.seconds` | **F** (Schlüssel lokal, Kostendeckel, EU-Projekt) |
| 6 | Audio-Beispiele | `audio-build.mjs` im Trockenlauf; fünf Skripte; Player-Einbindung | 4, 5 | Dateiprüfung, Player-QA | Trockenlauf frei; echte Takes **F** nach 5b |
| 7 | Telefonie vorbereiten | `phone_routes`, `resolve_route`, Anbieter-Adapter-Schnittstelle, simulierte signierte Anrufe | 2, 5 | Routing-/Isolationstests | – |
| 8 | Hosting-Auswahl und Staging | Anbieterwahl (EU), PostgreSQL-Dienst, Secret-Store, Webhook-HTTPS-Ziel | 0 | Checkliste Abschnitt 5.1 | **F** (Vertrag/Kosten) |
| 9 | Telefonie-Testbetrieb | Anbieterkonto, Unternehmensnachweise, **eine** Testnummer, Trunk mit TLS+SRTP, **ein** freigegebener Testanruf | 5b, 7, 8 | manuelle Abnahme | **F** (Vertrag, Nummer, Anrufe, Kosten) |
| 10 | Rückruf-Dienst produktiv | Anbindung des bestehenden `server/` an PostgreSQL und echten Anbieter | 2, 9 | Tests, Abnahme | **F** |
| 11 | Härtung und Review | Sicherheitstests, `code-review`, Last-/Kostenlimits, Datenschutz-Review, Rechtsprüfung | alle | Berichte | – |

Phasen 3–4 und 6 (Trockenlauf) können parallel zu 8 laufen. Kritischer Pfad: 0 → 1 → 2 → 5 → 5b → 9.

Aufgabentrennung: Implementierung und Eigentests durch mich; unabhängige Prüfung ausschließlich über das eingebaute `code-review`, getrennt ausgewiesen. Keine eigenen Agenten oder Skills im Repository.

---

## 11. Kostenmodell und offene Kostenrisiken

### 11.1 Einheitskosten (geprüfte und angenommene Werte)

| Posten | Wert | Status |
|---|---|---|
| GPT-Live-1.1 aktiv | 0,05 $/Min | geprüft |
| GPT-Live-1.1 Standby | 0,02 $/Min, **nur** WebRTC bei pausierter Inferenz | geprüft; bei SIP/WebSocket ist aktiv anzunehmen **[Annahme]** |
| Backend-Modell | bei `client`-Delegation 0 $ bei OpenAI (eigenes Backend), bei `responses`-Delegation Tokenkosten je Modell | geprüft (Struktur), Preise der Backend-Modelle nicht erhoben **[offen]** |
| Telnyx eingehend DE (Local/National) | 0,006 $/Min | Hersteller-Doku |
| Telnyx DE Nummer | 1 $/Monat + 1 $ einmalig (Local und National) | Hersteller-Doku |
| Telnyx SIP-Trunk (Einstiegssatz) | ab 0,0032 $/Min ein, ab 0,005 $/Min aus | Hersteller-Doku (Einstiegssatz, nicht DE-spezifisch) |
| Twilio DE-Nummer, Minutenpreise | nicht erhoben | **[offen]** |
| Weiterleitungsstrecke des Kunden (Kundennummer → Telvo-Zielnummer) | kommt auf den Tarif des Kundenanbieters an | **[offen]** |
| TTS für Beispiel-Audio | siehe 7.4 | geprüft/Annahme |
| Hosting, PostgreSQL, Secret-Store, Monitoring | nicht erhoben | **[offen]** |

### 11.2 Beispielrechnungen (Annahmen kenntlich)

- **Einzelgespräch, 3 Minuten, eingehend DE:** 3 × 0,05 $ = 0,15 $ (GPT-Live) + 3 × 0,006 $ = 0,018 $ (Telnyx Eingang) ≈ **0,17 $** zzgl. Backend/Weiterleitung. **[Annahme: Dauer; Preise je Quelle]**
- **100 Gespräche/Monat je Mandant:** ≈ 17 $ variabel + 1 $ Nummer ≈ **18 $** plus anteilige Plattformkosten.
- **Schlecht gelaufener Fall:** Anrufer legt nicht auf, 2 Stunden (Maximalgrenze OpenAI) = 120 × 0,05 $ = **6 $ für ein einziges Gespräch**; deshalb Pflicht: eigene Dauergrenze (z. B. 10 Minuten) und Leerlauferkennung.
- **Angriffsfall (Anrufflut):** 20 parallele Leitungen × 10 Minuten × 0,05 $ = 10 $ je Welle; Schutz: Parallelitätslimit, Rate-Limit, Tagesbudget, Alarm.

### 11.3 Offene Kostenrisiken

1. Ungewollte Dauer und Leerlauf (siehe oben): Stille wird bezahlt.
2. Anrufflut oder gefälschte `To`-Header auf den öffentlichen SIP-Eingang (Abschnitt 3.8).
3. Doppelt ausgelöste Rückrufe (Wiederholung von `create session`).
4. `responses`-Delegation verursacht zusätzliche Tokenkosten, die in dieser Rechnung fehlen.
5. Parallel-Limits des OpenAI-Kontos können Skalierung blockieren; Zahl nur im Konto sichtbar.
6. Preise ändern sich; GPT-Live-1.2 hat bei Video einen Aufschlag (nicht relevant für Telefonie).
7. `gpt-live-1` wird am 2027-06-01 abgeschaltet (frühere Prüfung, Sekundärquelle) – Telnyx-Beispiel und manche Partner-Seiten nennen noch `gpt-live-1`; bei Übernahme der Beispiele darauf achten.
8. Anbieter-Mindestbeträge, Einrichtungsgebühren, Unternehmensnachweise (Zeit) sind nicht erhoben.
9. Hosting- und Datenbankkosten sind nicht geschätzt; Anbieterwahl offen.

---

## 12. Noch erforderliche Entscheidungen des CTO

| Nr. | Entscheidung | Empfehlung |
|---|---|---|
| E-1 | **Modell:** `gpt-live-1.1` festschreiben oder `gpt-live-1.2` prüfen? | `1.1` als Pflichtwert (EU-Tabelle), `1.2` später prüfen; Wert über `OPENAI_LIVE_MODEL` |
| E-2 | **Delegationsmodus:** `client` (eigenes Backend, volle Kontrolle, deterministische Workflow-Engine) oder `responses` (OpenAI-Backend-Modell, mehr Kosten und Datenpfad) | `client` |
| E-3 | **Telefonieweg:** Direkt-SIP (ohne Medienserver) bestätigen | Direkt-SIP, Medien-Brücke nur nach neuer Begründung |
| E-4 | **Anbieter-Shortlist** für Tests (nur Prüfung, kein Vertrag): Telnyx, Twilio, optional Bandwidth; sipgate bleibt ungeprüft | Telnyx und Twilio, jeweils nach Klärung der deutschen Nummernpflichten |
| E-5 | **Hosting-Auswahl** (EU) und Zeitpunkt | nach Phase 5, vor Phase 8 |
| E-6 | **Mandantenfrist/Datenhaltung:** Aufbewahrung Rohdaten (Vorschlag 90 Tage), Löschkonzept | 90 Tage, aggregierte Nutzungsdaten länger |
| E-7 | **Echter Smoke-Test:** Termin, EU-Projekt, Kostendeckel (Vorschlag ≤ 5 $, ≤ 60 s) | nach Phase 5 |
| E-8 | **Audio-Produktion:** Kostenrahmen (Vorschlag ≤ 10 $), Review-Verantwortlicher, Kennzeichnungstext (Abschnitt 7.3) | freigeben nach 5b |
| E-9 | **Rechtliche Prüfung:** Art. 50 KI-VO, UWG/TKG (Outbound), DSGVO/AVV, Aufzeichnung | extern beauftragen vor Phase 9 |
| E-10 | **SIP-Absicherung:** Einsatz von Absender-Beschränkungen oder weiterer Authentisierung, sofern OpenAI/Anbieter sie anbieten (derzeit **[offen]**) | in Phase 9 klären |
| E-11 | **Weiterleitungsverhalten:** Wie sollen Kunden ihre Nummer weiterleiten (Rufumleitung sofort/bei Nichtannahme/besetzt), Hinweistext für das Onboarding | Doku für Wizard, Test im Phase 9 |

---

## 13. Risiken (Kurzfassung)

- Die Telefonie-Details der Anbieter (insbesondere deutsche Nummernpflichten bei Telnyx, ausgehende Preise, SRTP-Verhalten im echten Betrieb) sind unbestätigt; Direkt-SIP ist erst im Testbetrieb belegt.
- `To`-Header als Mandantenschlüssel ist laut OpenAI „untrusted“; ohne Zusatzschutz sind Kosten- und Missbrauchsrisiken möglich (Abschnitt 3.8).
- Kein Löschendpunkt für gespeicherte Sitzungen: `store:true` nur mit Einwilligung.
- Stille und Dauer kosten Geld; ohne harte Grenzen ist ein einzelnes Gespräch bis zu 6 $ teuer.
- Der Rückruf-Dienst `server/` ist noch RAM-basiert und nicht gegen reale Anbieter getestet.
- Rechtsprüfung (DSGVO, UWG, KI-VO, TKG) steht aus.
- Umgebungshinweis: Für diese Prüfung wurden die Hosts `developers.openai.com`, `www.twilio.com`, `developers.telnyx.com`, `telnyx.com`, `www.sipgate.de` und `developer.sipgate.io` in der Netzwerkfreigabe der Cloud-Umgebung (nur lesend genutzt) ergänzt. Diese Freigabe besteht weiter und kann in den Umgebungseinstellungen entfernt werden.
