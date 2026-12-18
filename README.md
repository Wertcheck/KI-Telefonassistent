# Telvo – Website

Statische, abhängigkeitsfreie Website (Node ≥ 18, keine npm-Pakete).

```
npm run build   # erzeugt dist/ aus site.config.mjs + src/
npm run serve   # dist/ auf http://localhost:4173
npm run qa      # Playwright-QA → artifacts/qa/telvo/ (PLAYWRIGHT_PATH setzen, falls nötig)
```

- `site.config.mjs` – zentrale Konfiguration (Telefonnummer, E-Mail, Preise, Bilder, Demo-Audio, Rechtliches)
- `src/components/` – `ui.mjs` (Icons, Buttons, Bild/Platzhalter) und `sections.mjs` (12 Sektionen)
- `src/styles/` – `tokens.css` (alle Farben/Typo/Radien/Schatten), `base`, `components`, `sections`, `responsive`
- `public/` – selbst gehostete Schriften (DM Serif Display, Manrope), Bilder, Favicon

## Selbsteinrichtung (`/einrichtung.html`)
Fünf-Schritte-Assistent, der komplett im Browser läuft (Quellen: `src/components/onboarding.mjs`, `src/js/onboarding.js`, `src/styles/onboarding.css`).
Er erzeugt ein ZIP-Einrichtungspaket (`konfiguration.json`, `wissensbasis.md`, `begruessung.txt`, hochgeladene Dokumente). Entwürfe liegen nur in `localStorage`.
Übermittlung über `onboarding.transport` in `site.config.mjs`:
- `download` (Standard, Übergang): Download plus vorbereitete E-Mail, sobald `company.email` gesetzt ist. Anhänge kann `mailto:` nicht mitsenden, der Kunde hängt die Datei selbst an.
- `endpoint`: zusätzlich Direktversand per `multipart/form-data` (`paket` = ZIP, `konfiguration` = JSON) an `onboarding.endpoint`. Für den späteren eigenen Server vorgesehen, der Server muss CORS erlauben.
Nicht enthalten: Konten, Rufnummernvergabe, automatische Aktivierung des Assistenten. Das braucht ein Backend.
`npm run` Tests: `node scripts/qa-wizard.mjs` (End-to-End), `node scripts/contrast.mjs [/pfad]`.

## Noch zu konfigurieren (`site.config.mjs`)
| Schlüssel | Wirkung solange `null` |
|---|---|
| `company.phone` | „Jetzt Demo anrufen“ wird zu „Demo anfragen“ (Kontaktdialog); Footer ohne Nummer |
| `demo.audioUrl` (Datei in `public/audio/`) | Beispielgespräch-Buttons zeigen ehrlichen Hinweis; Wellenform animiert nur bei echter Wiedergabe |
| `company.email` / `contact.formEndpoint` | Kontaktformular meldet, dass kein Empfänger angebunden ist |
| `company.legalName/address/location/social` | Impressum-Platzhalter, Footer ohne Angaben |
| `legal.*Url` | sonst Platzhalterseiten (noindex) mit Hinweis |
| `loginUrl`, `links.about` | „Anmelden“ / „Über uns“ werden ausgeblendet |
| `pricing.annual` | kein Monatlich/Jährlich-Umschalter |
| `integrations.verified` | alle Anbieter gelten als „mögliche Integrationsziele“ |
| `images.industries.*`, `images.howto` | neutraler Platzhalter statt Foto |
| `siteUrl` | Canonical / absolute Open-Graph-Bild-URL |

## Deployment (GitHub Pages)
`.github/workflows/pages.yml` baut bei jedem Push auf `main` bzw. den Default-Branch und veröffentlicht `dist/`.
Einmalig nötig: *Settings → Pages → Source: GitHub Actions*. Der Basispfad (`/KI-Telefonassistent`) wird per `BASE_PATH` gesetzt; lokal bleibt er leer.
Bei eigener Domain: `siteUrl` in `site.config.mjs` setzen und `BASE_PATH` im Workflow leeren.


## Einrichtungsassistent v2 (Entwicklungsstand, ungetestet im Browser)

- Sechs Schritte, zwei Wege: Selbst einrichten und Einrichtung mit Unterstützung (`/einrichtung.html?weg=telvo`).
- Gemeinsames Datenmodell: `src/js/telvo-model.js` (Schema v3, Patch-Whitelist mit Bestätigung kritischer Felder).
- Modelltest ohne Build: `node scripts/test-model.mjs`.
- Demo: `demo.examples` in `site.config.mjs` sind Beispiel-Skripte, keine Aufnahmen.
- Sprachdemo/Backend: siehe `docs/sprachdemo-und-backend.md` (geplant, backendabhängig).


## Interaktive Hero-Demo und Testanruf
Hero mit Smartphone-Player (`src/js/hero-demo.js`), Dialog „Jetzt Anruf erhalten“ (`src/js/callback.js`) und getrennt zu betreibender Rückruf-Dienst (`server/`). Lokal: `npm run server` (Simulationsmodus, kein echter Anruf), `npm run test:server`, `node scripts/qa-hero.mjs`. Architektur, Konfiguration, Anbietervergleich und offene Punkte: [docs/telefonie-architektur.md](docs/telefonie-architektur.md).
