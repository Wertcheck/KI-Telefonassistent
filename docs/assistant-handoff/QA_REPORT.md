# QA-Bericht

Zwei Teile: **A** = in diesem Auftrag am 2026-12-19 tatsächlich ausgeführt, **B** = frühere Läufe (nicht erneut ausgeführt, nur übernommen und als solche gekennzeichnet).
Stand der Prüfobjekte (A): Lauf am Commit `77990c8` mit damals uncommitteten Dokumentationsänderungen (kein Codeunterschied zu `b453708`, das diese Änderungen enthält; zwischen `e5c5ddf` und `b453708` wurde nur `docs/` geändert).

## A. Ausgeführt am 2026-12-19

| Prüfung | Art | Befehl / Verfahren | Ergebnis | Grenzen |
|---|---|---|---|---|
| Build | Build | `npm run build` | erfolgreich („Build fertig → dist“) | nur Build, kein Deploy |
| Modelltests | automatisiert (Unit) | `node scripts/test-model.mjs` | **8 bestanden**, 0 fehlgeschlagen | testet `TelvoModel` |
| Server-Tests | automatisiert (Unit/Integration, lokal, Fake/Mock) | `npm run test:server` (`node --test server/test/*.test.mjs`) | **28 Tests: 28 bestanden, 0 fehlgeschlagen, 0 übersprungen** | Mock-Provider und Fake-Fetch; **keine Prüfung gegen echten Anbieter** |
| Kontrast | statische Prüfung | `node scripts/contrast.mjs` | „alle Textknoten ≥ AA“ | nur die vom Skript erfassten Textknoten |
| Screenshots / visuelle Sichtprüfung | Browser/visuell | eigenes Playwright-Skript gegen `dist/` über `scripts/serve.mjs` (Port 4199), Chromium 158.0.8127.88, `/api/**` blockiert; 16 Screenshots in `screenshots/` | alle 16 erzeugt; drei (Rückruf-Validierungsfehler 390, Wizard-Branchenliste 390, Desktop-Hero 1440) visuell kontrolliert, übrige nur erzeugt | keine automatische Assertion, keine Prüfung aller Viewports; Details `screenshots/README.md` |
| Git-/Secret-Prüfung der Doku | manuell | Suche nach Schlüsselmustern in `docs/assistant-handoff/` | siehe Abschnitt C | – |

**Bewusst nicht ausgeführt:** `qa`, `qa-wizard`, `qa-motion`, `qa-hero`, `qa-ci`. Sie schreiben in versionierte Dateien unter `artifacts/qa/telvo/` und würden Produktdateien außerhalb des Übergabeordners verändern, was dieser Auftrag verbietet.
Keine Typechecks (kein TypeScript im Projekt), kein Linter konfiguriert.

## B. Frühere Läufe (nicht erneut ausgeführt, Quelle: Sitzungsverlauf/Commits/Docs)

| Prüfung | Letzter dokumentierter Stand | Beleg |
|---|---|---|
| `scripts/qa.mjs` (Gesamtseite, Desktop + Responsive) | ohne Probleme (Stand der 10K-Matrix) | `docs/qa-10k-matrix.md`, `artifacts/qa/telvo/*.png` |
| `scripts/qa-wizard.mjs` (6 Viewports 320–1440, je 0 Probleme) | grün | `docs/qa-10k-matrix.md`, `artifacts/qa/telvo/wizard/` |
| `scripts/qa-motion.mjs` | grün (Sitzung 2026-12-18, Commit `9535ff4`) | `docs/motion.md`, `artifacts/qa/telvo/motion/` |
| `scripts/qa-hero.mjs` (9 Viewports, Player, Dialog, Fehler/Erfolg/Nicht-verfügbar) | grün (Sitzung 2026-12-18, Commits `93f6aaf`–`e5c5ddf`) | `artifacts/qa/telvo/hero/` |
| `scripts/qa-ci.mjs` (Vorher/Nachher CI) | grün (Commit `17cc594`) | `artifacts/qa/telvo/ci/` |
| Unabhängiger Review | eingebauter Skill `code-review` (Stufe high) in früheren Phasen; Befunde wurden behoben | Sitzungsverlauf, `docs/qa-10k-matrix.md` |

Diese Ergebnisse sind **nicht neu verifiziert**. Für verbindliche Aussagen am aktuellen Stand sind die Skripte lokal (nicht in dieser Doku-Phase) zu wiederholen.

## C. Handoff-Prüfung (dieser Auftrag, 2026-12-19)
- Relative Bild- und Dateiverweise aller Markdown-Dateien im Übergabeordner per Skript gegen vorhandene Dateien geprüft: **0 fehlende Verweise**.
- Suche nach Schlüsselmustern (`sk-…`, `Bearer …`, `API_KEY=`, E-Mail-Adressen, deutsche Rufnummern) im Übergabeordner: **keine Treffer** (außer dem Prüftext selbst).
- Git-Status damals: geändert nur `docs/plattform-architektur.md` (aus dem Vorauftrag), neu nur `docs/assistant-handoff/`; beides wurde anschließend in `b453708` committet und gepusht.
- Bereinigungsauftrag (nach `b453708`): Bildverweise und Statusangaben erneut geprüft, siehe Abschnitt E.

## D. Nie ausgeführt (Lücken)
- Test gegen echten Telefonieanbieter oder OpenAI (Absicht: Freigabe fehlt).
- Screenreader-Test, axe, Lighthouse, echte Geräte, Cross-Browser (nur Chromium).
- Last-/Sicherheitstests, PostgreSQL-/RLS-Tests (nicht implementiert).

## E. Bereinigung der Handoff-Angaben (nach `b453708`)
- Geprüft: lokaler HEAD und `origin/claude/telvo-website-redesign-ws2pls` sind identisch (`b453708788577d6de6485c6138775bd57b616b5b`), Working Tree war vor der Bereinigung sauber.
- Geprüft: Zwischen `77990c8` und `b453708` wurden ausschließlich Dateien unter `docs/` geändert (`git diff --name-only`, keine Nicht-`docs/`-Datei). Daher gilt die Screenshot-Zuordnung zu `77990c8` weiter für den UI-Code von `b453708`.
- Keine Builds, Tests, Screenshots oder externen Aufrufe in diesem Auftrag. Frühere Ergebnisse (A, B) bleiben unverändert und mit ihrem ursprünglichen Stand gekennzeichnet.
- Abruf über GitHub (Stand 2026-12-19, nach Push von `b453708`): `mobile/start-390x844-hero.png` per `curl` von `raw.githubusercontent.com/Wertcheck/KI-Telefonassistent/<SHA>/docs/assistant-handoff/screenshots/mobile/start-390x844-hero.png` → HTTP 200, `image/png`, 204 940 Bytes (identisch zur lokalen Datei); die GitHub-Blob-Seite lieferte ebenfalls HTTP 200. Zusätzlich wurden **alle 26** Bilddateien (`baseline`, `before-after`, `current`, `desktop`, `mobile`, `interactions`) über `raw.githubusercontent.com` am Commit `b453708` abgerufen: jeweils HTTP 200 und Bytegröße identisch zur lokalen Datei (0 Abweichungen). Inhaltlich (Pixel) wurden die abgerufenen Dateien nicht verglichen.
- Technische Einschränkung: Das Repository wurde ohne Anmeldung abgerufen (kein Token übergeben). Ob externe Werkzeuge (z. B. textorientierte Web-Fetcher oder Assistenten ohne Bildzugriff) die binären PNG/JPEG-Dateien auswerten können, wurde **nicht geprüft**. Für Werkzeuge, die nur Text lesen, sind Datei- und Zustandsbeschreibungen in `screenshots/README.md` und `UI_UX_STATUS.md` die Ersatzquelle; sie ersetzen die Bilder nicht.
