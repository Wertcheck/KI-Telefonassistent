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
- `public/` – selbst gehostete Schriften (Manrope), Bilder, Favicon

## Einrichtungsassistent (`/einrichtung.html`)
Sechs-Schritte-Assistent für die Erstaufnahme (anonym, im Browser; Quellen: `src/components/onboarding.mjs`, `src/js/onboarding.js`, `src/styles/onboarding.css`). Entwürfe liegen nur in `localStorage`. Es gibt keinen ZIP-Download, keinen Dateiupload und keine E-Mail-Vorlage.
Am Ende übergibt der Assistent die Angaben per `POST {portal.apiUrl}/onboarding/handover` (mit Einwilligung, Bot-Schutz wie im Portal) und leitet auf `{portal.url}#/register?handover=<Token>` weiter; Konto, Tarif, Dokument-Upload, automatische Einrichtung, Test, Freigabe und Aktivierung laufen im Kundenportal.
Konfiguration: `portal: { url, apiUrl }` in `site.config.mjs` (leer = nicht angeschlossen; der Assistent meldet das ehrlich und übergibt nichts). Env-Overrides für lokale Tests: `TELVO_PORTAL_URL`, `TELVO_API_URL`.
Tests: `node scripts/qa-wizard-cdp.mjs` (Chrome per DevTools-Protokoll; mit `WIZ_API=<Dev-API>` zusätzlich Live-Übergabe), `node scripts/qa-cdp.mjs`, `node scripts/test-model.mjs`.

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

- Sechs Schritte, ein Weg (Assistent → Portal); der frühere „Weg mit Unterstützung“ und der ZIP-Export sind entfernt.
- Gemeinsames Datenmodell: `src/js/telvo-model.js` (Schema v3, Patch-Whitelist mit Bestätigung kritischer Felder).
- Modelltest ohne Build: `node scripts/test-model.mjs`.
- Demo: `demo.examples` in `site.config.mjs` sind Beispiel-Skripte, keine Aufnahmen.
- Sprachdemo/Backend: siehe `docs/sprachdemo-und-backend.md` (geplant, backendabhängig).


## Interaktive Hero-Demo und Testanruf
Hero mit Smartphone-Player (`src/js/hero-demo.js`), Dialog „Jetzt Anruf erhalten“ (`src/js/callback.js`) und getrennt zu betreibender Rückruf-Dienst (`server/`). Lokal: `npm run server` (Simulationsmodus, kein echter Anruf), `npm run test:server`, `node scripts/qa-hero.mjs`. Architektur, Konfiguration, Anbietervergleich und offene Punkte: [docs/telefonie-architektur.md](docs/telefonie-architektur.md).
