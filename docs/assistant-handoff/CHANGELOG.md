# Changelog

Chronologisch, älteste zuerst. Commit-Daten aus `git log`. Letzte Einträge: Architekturplan Revision 2 und Handoff-Ordner, beide in `b453708` committet und gepusht.

## 2026-10-30
- `cddd7fb` Vollständiger Redesign-Aufbau der Website (12 Sektionen, Designsystem, QA).
- `1b17000` GitHub-Pages-Deployment (Workflow, Basispfad im Build).
- `61de5dd`, `de74fd5`, `383c7b9`, `81525a6`, `d0e3d92` Mobiles Hero-Layout, Kontrastprüfung, Cache-Busting, Stichpunkte im Hero, kompaktere Funktionen/Integrationen/Branchen.

## 2026-12-18
- `b8af365` Einrichtungsassistent mit ZIP-Paket und Navigation.
- `47c7dae` Hero mobil mit eigenem Bildausschnitt, Drei-Wege-Sektion, Wizard v2 mit gemeinsamem Datenmodell, Beispielskripte, Architektur-Doku.
- `7b87cba` Hero neu (zwei CTAs), zwei Einrichtungswege, heller Demo-Chat, Nachbearbeitungs-Konzept, Workflow- und Integrationsdoku, Wizard-QA.
- `ac39c2d` Wizard kompakt/mobil: Branchen-Suchauswahl, einklappbare Bereiche, Zeiten-Presets, FAQ-Akkordeon, Schema v3, 6-Viewport-QA, 10K-Matrix.
- `3e43175` Wizard-Redesign („Quiet editorial“), Farb-Tokens, erweiterte QA.
- `9535ff4` Bewegungsebene: Scroll-Fortschritt, Header-Tuck, Scrollspy, Reveal, Parallax, Spotlight, Nach-oben, Motion-QA, `docs/motion.md`.
- `93f6aaf` Hero als interaktive Produktdemo, Testanruf-Dialog, Rückruf-Dienst `server/` (28 Tests), kompakte Integrationen mit Logos.
- `43c4ad0` Rückruf-Dialog mobil kompakt und tastaturfest (visualViewport).
- `17cc594` CI-Überarbeitung: einheitliches Designsystem (Manrope, Tokens, Pfeil-Bullets), Hero-Redesign, Tab-Überlauf behoben, `scripts/qa-ci.mjs`. Vorher/Nachher-Screenshots in `artifacts/qa/telvo/ci/`.
- `e5c5ddf` Hero: Hinweistext unter den CTAs entfernt.

## 2026-12-19
- `77990c8` Dokumentation: `docs/plattform-architektur.md` (Phase 1: Bestandsaufnahme, Quellenlage, Zielarchitektur, Umsetzungsplan; damals ohne Primärquellen).

- `b453708` Dokumentation: Architekturplan Revision 2 und `docs/assistant-handoff/` mit Screenshots (35 Dateien, +944/−159; nur unter `docs/`). Auf `origin/claude/telvo-website-redesign-ws2pls` gepusht.

### Inhalt von `b453708` (1/2): Architekturplan Revision 2
- **Betroffene Datei:** nur `docs/plattform-architektur.md` (+515/−159 Zeilen laut `git diff --stat`).
- **Kein Code, keine API-Aufrufe, keine Telefonate, keine Buchungen, keine Installationen, keine Commits.**
- Inhalt: CTO-Entscheidungen 1–12 übernommen; PostgreSQL-Datenmodell, RLS, Rollen, Pooling-Regeln und 8 Pflichttests; GPT-Live-/SIP-Ablauf (eingehend, ausgehend, Sideband, Fehler/Timeouts/Limits); Direkt-SIP gegenüber Medien-Brücke; Hosting-Anforderungen ohne Anbieterwahl; Geheimnisse; Fake-Server-Teststrategie; Audio-Pipeline (Variante B) mit Reproduzierbarkeit; Datenschutz; Quellentabelle (20 Quellen, Prüfdatum 2026-12-19); Phasenplan 0–11 mit Abhängigkeiten; Kostenmodell und -risiken; 11 offene CTO-Entscheidungen (E-1 … E-11).
- Wesentliche neue Erkenntnisse: `ws` nicht nötig (Direkt-SIP + ausgehender Sideband); `gpt-live-1.2` existiert, EU-Tabelle nennt nur `1`/`1.1`; SIP-`To`-Header ist „untrusted“; Wiederholung von „Session erstellen“ kann zweiten Anruf auslösen; Stille wird als aktive Minute berechnet (0,05 $/Min).
- Auswirkung auf Bestehendes: keine. `docs/telefonie-architektur.md` ist in OpenAI/SIP-Aussagen überholt (nicht verändert).
- Recherche-Nebenwirkung außerhalb des Repositories: Netzfreigabe der Cloud-Umgebung um Lese-Hosts erweitert.

### Inhalt von `b453708` (2/2): Assistant-Handoff
- Neu: `docs/assistant-handoff/` mit allen Dateien und 16 neuen sowie kopierten echten Screenshots. Keine Produktdateien verändert.

### Folgeauftrag: Bereinigung der Handoff-Statusangaben (lokal, nicht committet)
- Betroffen: nur `docs/assistant-handoff/`. HEAD-/SHA-/Working-Tree-Angaben auf `b453708` korrigiert; keine Screenshots verändert; keine Produktdateien, Builds, API-Aufrufe oder Commits.
