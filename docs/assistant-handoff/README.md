# Telvo – Assistant Handoff

Zentrale Übergabe zwischen Claude Code (Umsetzung) und ChatGPT (Architekturberatung, Weiterentwicklung, UI/UX und QA).
Alles hier beschreibt nur **tatsächlich Vorhandenes und Nachgewiesenes**. Geplantes und Offenes ist als solches gekennzeichnet.

| Feld | Wert |
|---|---|
| Dokumentierter Stand (Datum) | 2026-12-19 |
| Branch | `claude/telvo-website-redesign-ws2pls` (zugleich Pages-Deploy-Branch) |
| HEAD-Commit | `77990c8` – „Docs: Plattform-Architektur (Phase 1) …“ |
| Working Tree | **nicht sauber:** `docs/plattform-architektur.md` ist uncommittet geändert (Architekturplan Revision 2, Ergebnis des letzten Auftrags) und `docs/assistant-handoff/` ist neu und uncommittet |
| Website | https://wertcheck.github.io/KI-Telefonassistent/ (Einrichtung: `/einrichtung.html`) |
| Repository | `Wertcheck/KI-Telefonassistent` – einziges Arbeitsrepository. Lexono und Jimmobilien sind nur lesende Referenz |

Der HEAD-Commit enthält denselben Website- und Servercode wie der Stand der Screenshots (zwischen `e5c5ddf` und `77990c8` wurde nur Dokumentation geändert).

## Dateien

| Datei | Inhalt |
|---|---|
| [`CURRENT_STATUS.md`](CURRENT_STATUS.md) | Was es gibt, was teilweise, was nicht. Technischer Aufbau, Umgebung, Einschränkungen |
| [`ARCHITECTURE_DECISIONS.md`](ARCHITECTURE_DECISIONS.md) | Bestätigte, vorläufige und offene Entscheidungen mit Begründung |
| [`CHANGELOG.md`](CHANGELOG.md) | Chronologisch, inkl. letztem Auftrag (Architekturplan Revision 2) |
| [`QA_REPORT.md`](QA_REPORT.md) | Tatsächlich ausgeführte Prüfungen mit Befehl, Ergebnis und Grenzen |
| [`OPEN_QUESTIONS.md`](OPEN_QUESTIONS.md) | Offene Fragen, nach kritisch / wichtig / später |
| [`UI_UX_STATUS.md`](UI_UX_STATUS.md) | Aktueller Zustand der Oberfläche, Design-Tokens, bekannte Probleme, Screenshot-Verweise |
| [`screenshots/`](screenshots/README.md) | Echte Screenshots mit Metadaten (`baseline/`, `current/`, `before-after/`, `desktop/`, `mobile/`, `interactions/`) |

Weiterführende Fachdokumente im Repository: `docs/plattform-architektur.md` (Zielarchitektur, Quellen, Kosten, Phasen), `docs/telefonie-architektur.md`, `docs/workflow-engine.md`, `docs/integration-whatsapp-email.md`, `docs/sprachdemo-und-backend.md`, `docs/motion.md`, `docs/qa-10k-matrix.md`.

## Lesereihenfolge für ChatGPT

1. `CURRENT_STATUS.md` – Realität zuerst.
2. `ARCHITECTURE_DECISIONS.md` und `OPEN_QUESTIONS.md` – was entschieden, was offen ist.
3. `UI_UX_STATUS.md` plus `screenshots/README.md` – für jede UI-Aufgabe zuerst die aktuellen Screenshots ansehen.
4. `docs/plattform-architektur.md` – für Backend, GPT-Live, Telefonie, Kosten.

## Begriffe für den Reifegrad

| Begriff | Bedeutung |
|---|---|
| **umgesetzt** | Code im Repository vorhanden |
| **getestet** | automatisierte oder dokumentierte manuelle Prüfung wurde ausgeführt (siehe `QA_REPORT.md`) |
| **gegen echten Anbieter getestet** | Anruf/API-Aufruf gegen OpenAI oder einen Telefonieanbieter – **bisher nie erfolgt** |
| **teilweise** | Teil vorhanden, Rest geplant |
| **geplant** | nur im Konzept/Plan |
| **offen** | ungeklärt |

## Verbindliche Aktualisierungspflicht

Nach **jeder relevanten Implementierungsphase** müssen diese Dokumente aktualisiert werden. Die Aktualisierung bildet den **tatsächlich erreichten** Stand ab, nicht den ursprünglich geplanten Auftrag.

- `CURRENT_STATUS.md`
- `CHANGELOG.md`
- `QA_REPORT.md`
- `OPEN_QUESTIONS.md`
- `ARCHITECTURE_DECISIONS.md`, sofern Entscheidungen betroffen sind
- `UI_UX_STATUS.md` und `screenshots/`, sofern UI/UX betroffen ist

Zusätzlich: Commit-SHA und Datum im Kopf dieser Datei und von `CURRENT_STATUS.md` anpassen; Screenshots nie überschreiben (neue Datei mit neuem Stand anlegen oder die alte nach `baseline/` verschieben); keine Secrets, Zugangsdaten, Rufnummern oder Kundendaten aufnehmen; keine Tests als bestanden eintragen, die nicht gelaufen sind.

## Grenzen dieses Ordners

- Keine Secrets. `.env` und `OPENAI_API_KEY` liegen ausschließlich lokal beim Team (außerhalb des Repositories) und werden nie in die Cloud-Sitzung übertragen.
- Der Ordner ist ein Handoff, keine Rechtsberatung und keine Produkt-Werbung.
