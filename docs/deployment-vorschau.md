# Vorschau-Deployment (nicht produktiv)

**URL:** https://wertcheck.github.io/KI-Telefonassistent/ (GitHub Pages des Repositories, **nicht** telvo.de)

- Auslösung ausschließlich manuell: `gh workflow run preview.yml --ref claude/telvo-website-redesign-ws2pls` (Workflow `.github/workflows/preview.yml`, nur `workflow_dispatch`).
- Der Produktions-Workflow `pages.yml` ist unverändert und triggert nur auf `main`; ein Push auf den Arbeitsbranch deployt nichts (am 2026-12-20 geprüft: Push → kein Lauf).
- **Mit Backend (neu):** Website + Kundenportal (`/portal/`) + Telvo Assist gegen ein Demo-Backend auf Render (Sandbox-/Fake-Anbieter) – Schritt-für-Schritt in [online-vorschau.md](online-vorschau.md) (`render.yaml`, Repository-Variable `PREVIEW_API_URL`).
- Inhalt: die Website im Vorschau-Modus (`TELVO_PREVIEW=1`): sticky Banner, `noindex,nofollow`, `robots.txt` Disallow, kein Canonical/Sitemap, Titelzusatz „(Vorschau)“. Rechtsseiten sind ungeprüfte Entwürfe mit `[PLATZHALTER: …]`.
- **Ohne Render-Backend** (altes Verhalten, falls die API nicht erreichbar ist): Portal/Widget zeigen „Backend wird gestartet …“ bzw. „nicht erreichbar“; es werden keine Daten verarbeitet.
- Der Workflow führt vor dem Build die Tests ohne Datenbank aus und prüft Banner/noindex/Canonical/robots.
- Letzter Lauf: erfolgreich; Seiten (Start, Impressum, Datenschutz, AGB, AVV, KI/Aufzeichnung, Kontakt, Einrichtung, robots, Audio-Manifest) liefern HTTP 200.
- Hinweis: GitHub Pages dieses Repositories wurde früher bereits von `pages.yml` bedient; die Vorschau ersetzt diesen Stand.
- Nicht geprüft: Firefox, Safari, echte Geräte.
