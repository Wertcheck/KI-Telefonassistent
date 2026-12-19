# Vorbereitung eines späteren Commits (nicht ausgeführt)

Stand 2026-12-19. **Es wurde nichts committet, gepusht oder an der Git-Identität geändert.** Dieses Dokument listet nur die Dateiauswahl. Commit erst nach Hörprüfung und ausdrücklicher Freigabe.

Branch: `claude/telvo-website-redesign-ws2pls`, HEAD `1f09100`. Vor dem Commit: Git-Identität muss gesetzt sein (aktuell fehlt sie) – das entscheidet der Auftraggeber.

## Gruppe 1: Beispiel-Telefonate (gehört zusammen in einen Commit)
Geänderte Dateien:
- `audio/scripts/{handwerk,immobilien,kanzlei,onlineshop,praxis}.json`
- `scripts/audio-build.mjs`
- `site.config.mjs`
- `src/components/sections.mjs`, `src/js/main.js`, `src/styles/sections.css`
- `package.json` (nur Skript `audio:fake`)
- `docs/entwicklungsstand.md`

Neue Dateien:
- `scripts/audio/{pcm,live,tts,mock,validate}.mjs`
- `server/test/audio-pipeline.test.mjs`
- `docs/audio-qualitaetsmaengel.md`, `docs/e9-offene-pruefpunkte.md`, `docs/commit-vorbereitung.md`
- `public/audio/{handwerk,immobilien,kanzlei,onlineshop,praxis}.mp3` und `public/audio/manifest.json` (ca. 7,9 MB, Binärdateien) – **nur nach Hörprüfung und Entscheidung, ob die Aufnahmen ins Repository gehören** (Alternative: Git LFS bzw. externes Hosting).

## Gruppe 2: Test-Harness (separat, nicht ungeprüft mitnehmen)
- `.gitattributes` (staged, neu)
- `.gitignore` (staged; schützt `.env`, Schlüssel; `audio/.cache/` ist bereits ignoriert)
- `scripts/test-pg.sh` (**staged ältere Version + weitere unstaged Änderungen** = Status `MM`)

`scripts/test-pg.sh` enthält die früheren Sicherheitsänderungen (LF, root/sudo-Prüfung, Pfad-/Symlink-Guards, sicheres `stop`) und gehört **nicht** in den Beispiel-Telefonate-Commit. Es wird erst nach eigener Durchsicht des Diffs (`git diff scripts/test-pg.sh` für unstaged, `git diff --cached scripts/test-pg.sh` für staged) und mit eigener Freigabe in einen separaten Commit (zusammen mit `.gitattributes` und `.gitignore`) aufgenommen. Der Selbsttest liegt im Scratchpad (`test-pg-selftest.sh`, zuletzt 100/100).

## Nicht committen
- `.env` (ignoriert), `audio/.cache/` (ignoriert, Rohdaten/Takes/Logs), `dist/` (ignoriert)
- Scratchpad-Dateien (außerhalb des Repos)

## Vorgeschlagene Reihenfolge (bei Freigabe, mit expliziten Pfaden, kein `git add .`)
1. Commit A (Harness): `.gitattributes`, `.gitignore`, `scripts/test-pg.sh` – nach Diff-Prüfung.
2. Commit B (Beispiel-Telefonate, Code + Doku): Gruppe 1 ohne `public/audio/`.
3. Commit C (Aufnahmen): `public/audio/*` – nach Hörprüfung.
Vor jedem Commit: `git status --short`, `git diff --cached --stat`, `node --test server/test/*.test.mjs`, kein Schlüssel im Diff (`git diff --cached | grep -E "sk-|OPENAI_API"` muss leer sein).

Fremde Änderungen anderer Personen oder Referenzprojekte (Lexono, Jimmobilien) wurden nicht angefasst und sind nicht Teil dieser Auswahl.
