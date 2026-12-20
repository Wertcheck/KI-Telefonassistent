# Aktueller Stand

Stand: 2026-12-19 · Branch `claude/telvo-website-redesign-ws2pls` · HEAD `b453708` (`b453708788577d6de6485c6138775bd57b616b5b`, gepusht, identisch mit `origin`) · Working Tree bei der Prüfung sauber; Änderungen aus der Handoff-Bereinigung sind lokal zu prüfen (siehe `README.md`).
Der Code (Website, `server/`) entspricht dem Stand von `e5c5ddf`; seitdem wurden nur Dateien unter `docs/` geändert (`77990c8`, `b453708`).

## 1. Projektziel und Umfang

Telvo ist ein KI-Telefonassistent für kleine und mittlere Unternehmen (Branchen: Handwerk, Praxen, Kanzleien, Immobilien, Onlineshops, Dienstleister). Ziel: Der Kunde richtet den Assistenten selbst in wenigen Minuten ein; Anrufe werden von einer KI entgegengenommen, strukturiert erfasst und in Folgeaktionen überführt.

**Realer Umfang heute:** Marketing-Website, Einrichtungsassistent (Wizard), interaktive Beispiel-Demo (Skript, keine Audioaufnahme), Testanruf-Dialog gegen einen lokalen Rückruf-Dienst im Simulationsmodus. **Es gibt keine Telefonie, keine GPT-Live-Anbindung, keine Datenbank, keine Konten.**

## 2. Technischer Aufbau (Ist)

| Bereich | Stand |
|---|---|
| Website | statisch, Node-Build (`scripts/build.mjs`) rendert `src/components/*.mjs` + `site.config.mjs` nach `dist/` (gitignored). Keine Laufzeit-Abhängigkeiten, kein Framework. Deployment über `.github/workflows/pages.yml` bei Push |
| Gemeinsames Modell | `src/js/telvo-model.js` `TelvoModel` Schema **v3**, im Browser und in Node nutzbar (`create, normalize, migrate, validate, previewScript, wissensbasis, reviewPatch, applyPatch`) |
| Telefon-Helfer | `src/js/telvo-phone.js` (Nummernprüfung, DE-Beschränkung), gemeinsam mit dem Server |
| Frontend-JS | `main.js`, `motion.js`, `onboarding.js`, `telvo-model.js`, `telvo-phone.js`, `callback.js`, `hero-demo.js` (einzeln kopiert) |
| CSS | Reihenfolge tokens, base, components, sections, hero, responsive, motion |
| Rückruf-Dienst | `server/` (Node 22, nur Standardbibliothek, **Speicher im RAM**) |

## 3. Funktionsstand

### Umgesetzt und getestet (lokal, ohne echten Anbieter)
- Website mit Sektionen (Hero mit Smartphone-Demo, Branchenleiste, So richten Sie ein, Nachbearbeitung, Funktionen, Branchen, Live-Demo, So funktioniert’s, Preise, Integrationen, FAQ, Final-CTA, Footer, Impressum/Datenschutz/AGB).
- Designsystem „Manrope + Grün/Creme“ mit Tokens, Pfeil-Bullets, Pill-Buttons, Bewegungsebene (`docs/motion.md`).
- Einrichtungsassistent in 6 Schritten, zwei Wege (selbst / mit Unterstützung), Branchen-Suchauswahl (8 Einträge), einklappbare Bereiche, Zeiten-Presets, FAQ-Akkordeon, Export als ZIP, optionaler Endpunkt-Versand (`onboarding.transport: 'endpoint'`, es existiert kein Server dafür).
- Hero-Demo: Player mit 5 Branchen-Szenarien; spielt **gekennzeichnetes Skript** („Beispiel-Skript · keine Aufnahme, kein Ton“). `demo.audioUrl` ist `null`; es gibt **keine** Audioaufnahmen.
- Dialog „Jetzt Anruf erhalten“: Validierung (nur Deutschland, Sonderrufnummern abgewiesen, Datenschutz-Checkbox), mobile Tastatur-Optimierung, Fehler-/Erfolgs-/Nicht-verfügbar-Zustände.
- Rückruf-Dienst `server/`: `POST/GET/DELETE /api/v1/callback-requests`, `POST /api/v1/webhooks/:provider`, `/healthz`; Zustandsmaschine (angefordert, validiert, wartend, wird_angerufen, verbunden, abgeschlossen, fehlgeschlagen); Rate-Limits (IP, Nummer, Tagesbudget, Parallelität), HMAC-Nummern-Hash, abgeleitetes Status-Token, Webhook-HMAC mit Replay-Schutz, Log ohne Rufnummern; Adapter `providers/mock` und `providers/sipgate` (letzterer **nur mit Fake-Fetch** getestet).

### Teilweise umgesetzt
- Rückruf-Dienst: Produktionsstart verlangt Konfiguration (Origins, Secrets), Persistenz fehlt.
- Wizard: Daten verlassen den Browser nicht automatisch (kein Empfangsserver).
- Branchenbeispiele: je 5 Zeilen Skript, keine vollständigen Gespräche.

### Nicht umgesetzt (nur Plan/Konzept)
- Datenbank (geplant: PostgreSQL), Mandanten, Benutzer/Login, Rollen, Row-Level-Security.
- GPT-Live-Anbindung, SIP/Telefonie, Rufnummern-Routing, Webhook-Empfang von OpenAI.
- Wissensbasis-Speicher, Gesprächsablauf-/Workflow-Engine, Tool-Ausführung, Aufgaben/Outbox, Integrationen (E-Mail, Kalender, CRM, WhatsApp) – nur Konzeptdokumente.
- Echte Audio-Beispiele, Admin-/Betreiber-Konsole, Nutzungsmessung, Abrechnung.
- Schema v4 von `TelvoModel` (Felder `wissen`, `ablauf`, `workflows[]`, `integrationen[]`, `telefonie`).

## 4. Telefonie und GPT-Live
- Kein Adapter, kein Aufruf, kein Test gegen OpenAI oder einen Telefonieanbieter. Kein Anbieterkonto, keine Rufnummer.
- Die Zielarchitektur (Direkt-SIP + Sideband-WebSocket, `gpt-live-1.1`, EU-Projekt) ist in `docs/plattform-architektur.md` (Revision 2, enthalten in `b453708`) auf Basis der offiziellen OpenAI-Dokumentation (Prüfdatum 2026-12-19) beschrieben. Das ist **Plan**, keine Implementierung.
- Hinweis: `docs/telefonie-architektur.md` und `docs/sprachdemo-und-backend.md` stammen aus einer früheren Phase, in der die offiziellen Doku-Hosts nicht abrufbar waren. Aussagen dort zu OpenAI/SIP sind durch `docs/plattform-architektur.md` Revision 2 überholt.

## 5. Datenhaltung und Mandanten
Nichts davon implementiert. Beschlossen (CTO): PostgreSQL lokal und produktiv, `pg` freigegeben; geplant: Row-Level-Security mit transaktionslokalem Mandantenkontext, eine Telvo-Zielrufnummer je Mandant. Details: `ARCHITECTURE_DECISIONS.md`.

## 6. Entwicklungs- und Testumgebung
- Node ≥ 22 (hier 22.23.5). `npm run build`, `npm run serve` (Port 4173, `PORT` überschreibbar), `npm run server`, `npm run test:server`, `npm run qa`.
- Playwright/Chromium-QA-Skripte unter `scripts/qa*.mjs`; Ergebnisbilder in `artifacts/qa/telvo/` (versioniert).
- Cloud-Sitzung (Claude): kein API-Schlüssel, nur Fake-Tests; Netzwerk eingeschränkt. Lokaler Rechner (Windows) hält die `.env` außerhalb des Repositories.
- Die Cloud-Umgebung wurde für Dokumentationsrecherche um Lese-Hosts erweitert (OpenAI-Doku, Twilio, Telnyx, sipgate); keine Auswirkung auf das Repository.

## 6a. Referenzen (nur lesend)
`Wertcheck/Lexono` (Python, SQLAlchemy/Alembic laut `ARCHITECTURE.md`, `CLAUDE.md`-Regeln) und Jimmobilien (statische Seite) dienten nur als Referenz; es wurde nichts verändert.

## 7. Bekannte Einschränkungen
1. Keine echte Demo-Audioaufnahme (Platzhalter-Skript).
2. Testanruf-Funktion läuft nur im Simulationsmodus; in der Vorschau erscheint der Hinweis „Testanrufe … noch nicht freigeschaltet“.
3. Rückruf-Dienst ohne Persistenz, Einzelinstanz.
4. Kein Screenreader-, axe- oder Lighthouse-Test, keine Tests auf echten Geräten.
5. Rechtsprüfung (DSGVO, UWG, TKG, KI-VO) steht aus.
6. Impressum, Datenschutz und AGB existieren als Seiten, sind aber nicht rechtlich geprüft.

## Nachtrag 2026-12-19: Beispiel-Telefonate
Skripte, Pipeline (`scripts/audio-build.mjs`) und Website-Player sind umgesetzt; die echten Audiodateien sind noch nicht produziert (kein lokaler Schlüssel in der Cloud-Sitzung). Details: `docs/entwicklungsstand.md`.

## Nachtrag 2026-12-20: Online-Vorschau mit Backend (Demo)
- Neu (nicht committet bis Freigabe): `render.yaml` (Blueprint Web-Service + Postgres, Frankfurt, Free), `scripts/render-bootstrap.mjs` (Rollen, Migrationen, Aufräumen, Start), Demo-Profil `TELVO_ENV=demo` (`server/config.mjs`: Sandbox/Fake erlaubt, Startschutz gegen echte Zugänge), Demo-Registrierung ohne Mailversand, Bearer-Geräte-Sitzung im Portal (cross-site Pages ↔ Render), Kaltstart-Wartehinweise (Portal, Widget, Wizard), `preview.yml` baut Website + Portal (`vars.PREVIEW_API_URL`).
- Anleitung/Entscheidungen/Grenzen: `docs/online-vorschau.md`. Tests: `server/test/demo.test.mjs`; Browser-QA: `scripts/qa-online-demo.mjs`, `scripts/qa-online-coldstart.mjs`.
- Offen: erster echter Render-Deploy (Rollenrechte des Render-DB-Benutzers, TLS intern, Client-IP hinter Proxy), Safari/Firefox ungeprüft; Free-Postgres läuft nach 30 Tagen ab.
