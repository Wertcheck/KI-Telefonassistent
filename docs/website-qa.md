# Website-QA (öffentliche Seite)

Stand: Priorität-1-Durchgang (verkaufsorientierte, ehrliche, mobile Website). Nur Website-Dateien geändert (`src/components`, `src/styles`, `site.config.mjs`, `scripts/build.mjs`, `scripts/release-check.mjs`). Backend, `public/audio/**`, Hero-Smartphone und Beispielgespräch-Player wurden funktional nicht angefasst.

## Was geändert wurde

**Hero** – neue Kernaussage „Ihr Telefon ist besetzt. Telvo geht ran.“, Erklärsatz (was ist Telvo, welches Problem), drei konkrete Nutzenpunkte, Primär-CTA, Preiszeile („Pakete ab 99 € / Monat (netto) zzgl. einmaliger Einrichtung“, Wert aus `config.pricing`, nie hartcodiert) und Startablauf in einem Satz. Zweiter CTA: „Jetzt Anruf erhalten“ nur, wenn `callback.endpoint` gesetzt ist; sonst „Beispielgespräch anhören“ (springt zu `#demo`) statt eines toten Buttons.

**Neue Sektion „Klare Regeln am Telefon“** (Vertrauen, ohne erfundene Belege): KI erkennbar (so in den Beispielgesprächen), keine Aufzeichnung als Standard, Rückruf statt Raten, Kontrolle beim Kunden. Keine Kundenzahlen, Logos, Bewertungen, Zertifikate.

**Branchen** – Kartentexte beschreiben Problem und Nutzen (inkl. „keine Rechtsberatung“/„keine medizinische Beratung“).

**„So starten Sie“** – (Stand Runde 3) fünf Schritte: Angaben im Assistenten, Konto im Portal und Tarif, Dokumente hochladen, automatische Einrichtung und Test, Ihre Freigabe und Aktivierung; Statusmarken „In Vorbereitung“, solange `portal.url` leer ist. Der frühere Schritt „Einrichtungspaket senden“ (ZIP) existiert nicht mehr.

**Tarife** – Preise unverändert aus der Konfiguration; neuer Block „Was Sie zahlen – und was nicht enthalten ist“ (Paketpreis, Einrichtung, Zusatzkosten, Steuern). Laufzeit/Kündigung erscheint **nur**, wenn `pricing.contractNote` gesetzt ist (aktuell `null`).

**FAQ** – neu: KI-Kennzeichnung, Aufzeichnung (standardmäßig aus), Rufnummern-Weiterleitung, „Wie starte ich?“, „Was kostet Telvo?“; Kündigungsfrage nur bei gesetztem `contractNote`.

**CTA-Logik** – neu in `site.config.mjs`: `portalUrl` (Standard `null`, lokal per `TELVO_PORTAL_URL` testbar), `signupPath` (`/registrieren`), `loginPath` (`/anmelden`). Mit `portalUrl`: Header/Hero/Final-CTA „Konto erstellen“, „Anmelden“ (Header, Mobilmenü, Footer), Paket-Buttons „<Paket> starten“ → `portalUrl + signupPath?plan=…` (Enterprise bleibt Anfrage). Ohne `portalUrl`: Einstieg ist der Wizard `einrichtung.html`; keine Konto-/Login-Links. Neu außerdem: `legal.reviewed` (false), `pricing.contractNote` (null), `siteUrl` per `TELVO_SITE_URL` testbar.

**SEO/Technik** (`scripts/build.mjs`) – neuer Title/Description (mit Preisangabe aus Config), Canonical, `og:url`, `og:image` (+Größe/Alt) und Twitter-Card-Felder **nur bei gesetzter `siteUrl`** (relative OG-Bild-URLs sind ungültig); JSON-LD: `FAQPage` immer (Inhalte sind sichtbar auf der Seite), `Organization` nur mit `siteUrl` + `company.legalName`, `Product`/`Offer` nur mit `siteUrl`; `sitemap.xml` nur mit `siteUrl`; `robots.txt` verweist dann darauf. Rechtsseiten bleiben `noindex`.

**Barrierefreiheit/Mobil** – Tap-Ziele ≥ 44 px (≤ 900 px: Logo, Footer-Links, Branchen-Tabs, Hero-Szenario-Chips, Branchenleiste); Kontrast der Ergebnis-Beschriftung (`.result__l dt`) von 4,1:1 auf AA angehoben. Bereits vorhanden und geprüft: Skip-Link, Landmarks (`header`/`nav`/`main`/`footer`), eine `h1`, Fokusindikatoren, `prefers-reduced-motion`, Bilder mit `width`/`height`/`loading=lazy`.

**Release-Check** – `node scripts/release-check.mjs` (nach Build). Listet Blocker/Warnungen, Exit-Code 1 bei offenen Blockern. Siehe unten.

## Messwerte

Seitengröße (Build ohne Audio): `index.html` 147,7 kB (gzip 26,4 kB; enthält die Hero-Transkripte als JSON), `styles.css` 52,9 kB (gzip 13,3 kB), JS gesamt Startseite ≈ 50 kB roh / ≈ 22 kB gzip (main, motion, telvo-phone, callback, hero-demo). Hero-Bild Mobil 46,5 kB (WebP, 480 w: 25,5 kB), Desktop 106,9 kB (800 w: 38,4 kB), Schrift Manrope 24,8 kB (+15,1 kB Latin-Ext nur bei Bedarf). Audio wird erst beim Abspielen geladen.

Viewport-Test (eigenes CDP-Skript, Chrome headless, Start- und Wizard-Seite): 360, 390, 412, 768, 1280 px — kein horizontales Scrollen (scrollWidth = Viewport-Breite bei allen 10 Läufen), genau eine `h1`, alle Bilder mit Alt-Text, keine Konsolenfehler. Kontrast (gleiche Logik wie `scripts/contrast.mjs`: alle sichtbaren Textknoten gegen nächsten deckenden Hintergrund): 0 Textknoten unter AA auf beiden Seiten bei allen fünf Breiten. Tap-Ziele < 44 px verbleibend: nur die Regler (Range-Inputs) im Hero-Smartphone sowie Textlinks mit < 44 px **Breite** bei 44 px Höhe in der Footer-Liste (WCAG 2.5.8 AA = 24 px erfüllt).

Hinweis: `scripts/contrast.mjs` benötigt das npm-Paket `playwright`, das im Projekt nicht installiert ist (keine neuen Abhängigkeiten erlaubt); die Messung lief deshalb über dieselbe Auswertungslogik per Chrome-DevTools-Protokoll.

## Release-Blocker (Stand dieses Durchgangs, `release-check` = Exit 1)

11 Blocker: `company.legalName`, `company.address`, `company.email` (null – bewusst nicht erfunden); `siteUrl` null; `portalUrl` null; Kontaktformular ohne Ziel (weder `formEndpoint` noch E-Mail); `legal.reviewed` false; Impressum, Datenschutz und AGB nur Platzhalterseiten; Impressum mit „[… fehlt]“. Warnungen u. a.: keine Telefonnummer, kein dediziertes Social-Bild (1200×630 JPG/PNG), fehlende Branchenbilder (5 von 6 Platzhalter), `onboarding.endpoint`/`callback.endpoint` nicht gesetzt, keine verifizierte Integration, `contractNote` leer, Beispielaufnahmen nur technisch geprüft (keine Hörprüfung durch Menschen).

## Offene Punkte / nicht geprüft

- Rechtstexte (Impressum, Datenschutz, AGB) sind Entwürfe bzw. Platzhalter und **nicht rechtlich geprüft**. Aussagen wie „keine Aufzeichnung standardmäßig“, KI-Kennzeichnung und Rufumleitung beschreiben die beabsichtigte Produktlogik und müssen vor Livegang gegen die tatsächliche Telefonie-/Backend-Implementierung und die Datenschutzerklärung abgeglichen werden.
- Das Kundenportal ist nicht angebunden; Konto-/Login-Pfade wurden nur durch Build mit `TELVO_PORTAL_URL` geprüft, nicht gegen ein echtes Portal.
- Nicht geprüft: echte Geräte (nur Chrome-Emulation), Safari/Firefox, Screenreader-Test, Lighthouse/Core-Web-Vitals im Feld, Rendern der Social-Vorschau in Netzwerken, strukturierte Daten im Google-Test (offline nicht möglich).
- Branchenbilder für 5 von 6 Branchen fehlen (Platzhalter); dediziertes Social-Vorschaubild fehlt.
- Der Hinweis „In Entwicklung“ (Nachbearbeitung per WhatsApp/E-Mail) und die Integrationsdarstellung („mögliche Ziele“, keine verifizierten Integrationen) bleiben bewusst ehrlich markiert.


---

# Runde 2 (Betreiber, Rechtsseiten, Vorschau-Modus, mobiler Hero)

**Umgesetzt:** zentraler Block `operator` (Einzelunternehmen oder UG, `company` abgeleitet; Wechsel siehe `docs/betreiberwechsel.md`). Rechtsseiten `impressum`, `datenschutz`, `agb`, `avv`, `ki-und-aufzeichnung`, `kontakt` als Gerüste mit „[PLATZHALTER: …]“ und sichtbarem Statusblock „Entwurf – rechtlich nicht geprüft – nicht freigegeben“ (bleibt auch bei gesetzter Freigabe sichtbar, solange Platzhalter offen sind). Vorschau-Build (`TELVO_PREVIEW=1`): Banner auf jeder Seite, `noindex,nofollow`, `robots.txt` `Disallow: /`, keine Sitemap, kein Canonical, Titelzusatz „(Vorschau)“, Hinweis „keine Daten verarbeitet“ in Kontakt-, Rückruf- und Wizard-Formular, solange kein Ziel konfiguriert ist. Der Build leert `dist/` ohne `dist/portal`. Hero neu (mobile first): Kennzeichnung, zweifarbige H1, drei Häkchen-Punkte, zwei CTAs, Smartphone-Ausschnitt mit kompaktem Player (Play zentral, Wellenform links/rechts, Branchen-Chips, Transkript einklappbar). `scripts/release-check.mjs` deckt operator, Preisbestätigung (`pricing.confirmed`, nicht öffentlich), alle Rechtsseiten (Platzhalter, Entwurfsblock), Footer-Links und Vorschau-Build ab.

**QA (neu: `scripts/qa-cdp.mjs`, ohne Playwright, Chrome 152 und Edge 146 per DevTools-Protokoll):** 5 Viewports (360, 390, 412, 768, 1280) x 8 Seiten = 40 Seitenläufe je Build. Ergebnis Produktion (Chrome), Vorschau (Chrome) und Vorschau (Edge): 0 Probleme. Geprüft: kein horizontaler Überlauf, genau eine h1, keine Konsolenfehler, 0 Textknoten unter WCAG AA, Banner/robots/Canonical/Titel je Modus (Banner nur im Vorschau-Build, Produktionsbuild ohne), 23 interne Links/Anker (8 Seiten) mit HTTP 200. Hero 360x640 / 390x844 / 1280x800: beide CTAs vor dem unteren Rand (mobil bei y=499/504 bzw. 541/547 mit Banner), Wiedergabe startet (Zeit läuft), aria-Label wechselt, Pause hält an, Branchenwechsel setzt zurück, Mitlesen klappt aus, Tab erreicht den Play-Button, Leertaste startet. Größen: `index.html` 147,0 kB (gzip 26,2 kB), `styles.css` 54,2 kB.

**Nicht geprüft:** Firefox, Safari, echte Geräte, Screenreader, Lighthouse (nicht installiert). Die Playwright-Skripte (`qa-hero.mjs`, `qa.mjs`, `qa-wizard.mjs`, `qa-ci.mjs`) konnten hier nicht ausgeführt werden (Paket fehlt); Erwartungstexte in `qa-hero.mjs` sind an den neuen Hero angepasst, aber ungetestet.


## Runde 3: Wizard ohne ZIP

**Änderung:** Der Einrichtungsassistent sammelt nur noch die Erstaufnahme (anonym, im Browser) und übergibt sie am Ende per `POST {portal.apiUrl}/onboarding/handover` an das Backend (Einwilligung nötig, Bot-Schutz wie im Portal, Token einmalig, 2 h). Danach Weiterleitung auf `{portal.url}#/register?handover=<Token>`. Entfernt: Auswahl „Weg“ (selbst/mit Unterstützung, `?weg=telvo`), ZIP-/CRC-Code, Download-, Mail- und Senden-Buttons, `onboarding.transport/endpoint`, Datei-Dropzone (Dokumente werden nach der Registrierung im Portal hochgeladen; im Wizard nur ein Hinweis). Der Startseiten-Abschnitt „So richten Sie ein“, „So starten Sie“, die FAQ „Wie starte ich?“ und der Datenschutz-Abschnitt 6 (Übergabe-Zwischenspeicherung als `[PLATZHALTER]`/Entwurf, rechtlich ungeprüft) beschreiben den neuen Ablauf. Alle Haupt-CTAs führen jetzt zum Assistenten („Jetzt einrichten“); Portal-Links gibt es nur für „Anmelden“.

**Konfiguration:** `portal: { url, apiUrl }` in `site.config.mjs` (leer = nicht konfiguriert, nichts erfunden). Env-Overrides für lokale Tests: `TELVO_PORTAL_URL`, `TELVO_API_URL`. Ohne beide Werte (Vorschau-Zustand) meldet der Abschluss „Portal und Server sind in dieser Vorschau nicht angeschlossen – Ihre Angaben bleiben in diesem Browser gespeichert“ und sendet nichts. `scripts/release-check.mjs`: neue Blocker für `portal.url`/`portal.apiUrl`, für Reste des alten Ablaufs (ZIP, Einrichtungspaket, `a[download]`, `mailto:`, „an Telvo senden“) im Build und für offene Platzhalter im Wizard-Einwilligungstext.

**QA (neu: `scripts/qa-wizard-cdp.mjs`, ersetzt das Playwright-Skript `qa-wizard.mjs`; Chrome 152 per DevTools-Protokoll, Viewports 360, 390, 768, 1280):**
- Ohne Anbindung (Vorschau-Build): 104 Prüfungen, 0 Probleme. Geprüft: Pflichtfeld-Validierung Schritt 1/2/5, ungültige E-Mail, kompletter Durchlauf, Fortsetzen nach Neuladen (Firma, Leistungen, E-Mail, Branche, Hinweistext), kein `a[download]`/`mailto:`/`input[type=file]`/Weg-Auswahl/ZIP-Text, kein Blob und kein Download-Klick, Einwilligung Pflicht, ehrliche Meldung ohne jede Netzanfrage, Entwurf bleibt, Zurücksetzen, kein horizontaler Überlauf am Abschluss, keine Konsolenfehler.
- Mit lokaler Dev-API (Port 8788, eigene DB `telvo_dev_site`, Build mit `TELVO_PORTAL_URL`/`TELVO_API_URL`): 152 Prüfungen, 0 Probleme. Zusätzlich: Fehlerpfade 422, 429, 503, 413 und Server nicht erreichbar (jeweils verständliche Meldung, Button wieder aktiv, Entwurf bleibt), echte Übergabe liefert Token, Weiterleitung auf `#/register?handover=…` (alle 4 Viewports), danach per API Registrierung mit `handover` → E-Mail-Bestätigung → Login → MFA-Einrichtung → `GET /assistants/:id`: `draft.model.unternehmen.name`, `leistungen` und `branche` stimmen; ein zweiter Einlöseversuch mit demselben Token liefert die Angaben nicht (einmalig).
- Regression: `node scripts/qa-cdp.mjs` (5 Viewports x 8 Seiten) Vorschau und Produktion je 0 Probleme (CTA-Erwartungstext an „Jetzt einrichten“ angepasst), `node scripts/test-model.mjs` 8 Tests bestanden, `node scripts/build.mjs` und `TELVO_PREVIEW=1 node scripts/build.mjs` fehlerfrei.

**Nicht geprüft / ehrlich offen:** Die Portal-Registrierungsseite selbst (baut ein anderer Agent; hier nur bis zur Weiterleitung und per direktem API-Aufruf geprüft); Bot-Schutz im aktiven Modus (lokal `mode` leer, nur der Code-Pfad nach dem Muster des Portals); echter Betrieb mit Produktions-Domains/CORS; Firefox, Safari, echte Geräte, Screenreader; die Playwright-Skripte `qa.mjs`, `qa-hero.mjs`, `qa-ci.mjs` (nur Erwartungstext angepasst, Paket fehlt, nicht ausgeführt). Der Entwurf bleibt nach erfolgreicher Übergabe im localStorage (für „Zurück“ aus dem Portal); „Entwurf löschen“ entfernt ihn.


## Runde 4: Kundensicht-Vollaudit (Website)

Stand: lokale Prüfung (Chrome 152 per DevTools-Protokoll, Dev-API für den Wizard-Live-Teil). Playwright ist nicht installiert; `qa.mjs`, `qa-ci.mjs`, `qa-hero.mjs` und `contrast.mjs` konnten deshalb **nicht** ausgeführt werden (Kontrast deckt `qa-cdp.mjs` mit derselben Logik ab).

**Funde und Behebungen**
- Kontaktformular: native Browser-Sprechblasen (Sprache = Browsersprache, nicht am Feld gestaltet) → deutsche Feldfehler direkt am Feld (`aria-invalid`, `aria-describedby`), Fokus auf das erste fehlerhafte Feld (`src/js/main.js`, `.form__err` in `components.css`).
- Tap-Ziele < 44 px auf dem Handy: „Gespräch mitlesen“ (36 px) und Dialog-Schließen (40 px) → 44 px (`hero.css`, `components.css`).
- Neu: `scripts/qa-links.mjs` (Link-Crawler über `dist/*.html`: Dateien, Anker, mailto/tel, tote `#`-Links): 8 Seiten, 305 Links (297 Dateien, 173 Anker), 0 Probleme; Produktions- und Vorschau-Build. mailto/tel: 0 vorhanden (Kontaktadresse ist ein offener Platzhalter, siehe `release-check`).

**Ergebnisse (real gemessen)**
- `node scripts/qa-cdp.mjs` (5 Viewports x 8 Seiten): Produktionsbuild 0 Probleme, Vorschau-Build 0 Probleme (Label muss klein geschrieben sein: `produktion`/`vorschau`).
- `node scripts/qa-wizard-cdp.mjs`: ohne Anbindung 104 Prüfungen, 0 Probleme; mit Dev-API (Build mit `TELVO_PORTAL_URL`/`TELVO_API_URL`, Origin `localhost:4177`) 152 Prüfungen, 0 Probleme.
- `node scripts/test-model.mjs`: 8 Tests bestanden. `node scripts/release-check.mjs`: weiterhin 21 Blocker, ausschließlich offene Angaben des Betreibers (Impressum, Rechtstexte, Preisbestätigung, siteUrl, Portal-/API-URL, Kontaktziel); keine technischen.

**Nicht getestet:** Firefox/Safari, echte Geräte, Screenreader, Hörprüfung der Aufnahmen, Rückruf-Dialog gegen einen echten Dienst (kein Endpunkt konfiguriert), Menü-/Dialogfokus nur per Chrome-Emulation.


---

# Redesign (Telvo-Designsprache, Website)

**Umfang:** gesamte öffentliche Website auf die gemeinsamen Tokens (`tokens.css`) und `tv-*`-Komponenten (`ui.css`) umgestellt. Keine Änderungen an Backend, Audio, `motion.css`, `docs/motion.md`, IDs/data-Attributen/JS-Hooks. Geändert: `src/components/{ui,sections,onboarding,legal}.mjs`, `src/styles/{components,sections,hero,responsive,onboarding}.css`, kleine Edits an `base.css`; neues Hilfsskript `scripts/qa-website-shots.mjs` (Screenshots + Überlauf/h1/Konsole).

**Designentscheidungen je Bereich**
- Navigation: weiß, Haarlinie erst beim Scrollen, Unterstreichung als Mikrointeraktion; Mobilmenü als Liste mit Haarlinien und 56-px-Zeilen.
- Hero: weiße Fläche, Smartphone-Player auf grüner Tönung (`--bg-tint`), Button-Look `tv-btn` (Pillen, Pfeil als Geste). Alle Hook-Klassen (`.hero__cta .btn`, `[data-phone]`) unverändert.
- Vertrauen, Funktionen, Ablauf-Konzept: Spalten mit Haarlinie oben statt Kartenraster; Icon-Kachel (`.tile`) statt Rundicon.
- Branchen: Listenzeilen (Vorschaubild/Icon, Titel, Text, Pfeil) statt Kartenraster.
- Beispielgespräche: dunkelgrüne Fläche (gezielt), weiße Gesprächskarte; Ergebnis als Haarlinie statt Kasten; Tabs als Pillen ohne Rahmen.
- So starten Sie: nummerierte Liste mit Statusmarken (getönt, ohne Rahmen), Foto als ruhiger Ausschnitt.
- Preise: drei Spalten mit Haarlinie, mittlerer Tarif dunkelgrün; „vorläufig/unbestätigt“-Kennzeichnung unverändert; Kostenerklärung als Definitionsliste; Monat/Jahr-Umschalter als Segment (nur bei konfigurierten Jahrespreisen).
- Integrationen: Zeilen (Kategorie links, Systeme als graue Pillen), kein Raster.
- FAQ: Akkordeon mit Haarlinien; Abschluss dunkelgrün ohne Dekor-SVG; Footer weiß.
- Rechtsseiten: Lesetext (≈ 46 rem, Abschnitte mit Haarlinie, größere Zwischenüberschriften), Platzhalter und Entwurfsblock getönt (Warnton), Kontaktseite als zweispaltige Zeilen.
- Wizard: kein Karten-Rahmen, schmale Spalte, Fortschritt oben (Segmente bzw. „Schritt X von 6“), untere Navigation sticky mit Safe-Area, Felder mit sichtbarem Rahmen (≥ 3:1) und 16-px-Schrift; Funktionen und Handover unverändert.
- Dialoge/Toast/Vorschau-Banner: nur Tokens, Hinweise getönt statt umrahmt.

**Prüfung:** siehe Abschlussbericht des Redesigns; Screenshots unter `artifacts/qa/telvo/redesign/nachher/website/`.


## Nachbesserung nach unabhängiger QA (Runde 2)
- CSS-Umfang: `ui.css` aufgeteilt in Kern (Buttons/Icons, ~2 KB; Website), `ui-app.css` (Portal) und `ui-kit.css` (nur Styleguide); der Build verkleinert CSS (`scripts/css-min.mjs`); tote Regeln entfernt. Website-CSS (Start) 66 KB → 66 KB (Vorher-Stand 66 KB), Einrichtung 83 → 82 KB; Slow-4G/CPU×4 LCP Start 1,57/1,63 s, Einrichtung 1,92 s (Ziele 1,8/2,1 s).
- Hexwerte außerhalb `tokens.css`: 0 (neue Tokens `--error-solid-hover`, `--success-on-inverse`, `--error-on-inverse`).
- Mobilmenü: Inhalt dahinter ist bei offenem Menü `inert` (kein Tab-Fokus auf verdeckte Elemente).
- Wizard: Schrittüberschriften (nur programmatisch fokussiert) ohne Fokusring; interaktive Elemente behalten ihn.
- Fußzeile: alle 15 Links gleiche Farbe (rgb 21,28,25, Kontrast > 16:1), Zielhöhe ≥ 32 px (mobil 44 px). Rechtsseiten: Rücklink 44 px.
- Prüfungen: `qa-wizard-cdp` 152/0 (mit API), 104/0 (ohne), `qa-cdp dist` keine Probleme, `qa-links` 308 Links 0 tot, `qa-design-tokens` 50/50, `qa-link-targets` 0 Verstöße.

## Wizard mobil (Einrichtung, einrichtung.html)
Ursache: Kopfzeile (68 px) und Vorschau-Banner (43 px) waren beide `position:sticky` (zusammen 111 px fest), darunter H1 (zweizeilig), Einleitungstext und Bild (169-226 px bis zum Fortschritt, Schrittüberschrift erst 227-285 px unter dem Header), unten die fixierte Leiste (72 px) und der Assistent-Button 8 rem über dem Rand (verdeckte Felder, „Ändern“-Links, Fehlermeldungen). Bei offener Tastatur blieb die Leiste fixiert und verdeckte das Feld.
Änderungen (nur `src/styles/onboarding.css`, `src/js/onboarding.js`):
- ≤ 640 px: H1 visuell versteckt (bleibt im DOM), Einleitungstext und Bild ausgeblendet, Fortschritt „Einrichtung · Schritt x von 6 · Name“. Messwert Einleitung (Header-Unterkante bis Fortschritt): 169-226 px → 8 px.
- ≤ 900 px: Kopfzeile und Vorschau-Banner scrollen mit (`position:relative`); Menü/Anmeldung am Seitenanfang erreichbar.
- Tastatur: `onboarding.js` setzt `.wiz--kb` (Texteingabe fokussiert und Sichtbereich < 75 % der Ausgangshöhe, per `visualViewport`, Fallback `resize`); CSS: Leiste nicht fixiert, Assistent-Button weg, kürzere Auswahllisten.
- `scroll-padding-bottom` 10 rem (+ Safe-Area) auf der Wizard-Seite, Assistent-Button direkt über der Leiste (5,25 rem, nur Wizard-CSS; `src/assist/*` unverändert). Fehlermeldungen werden nach dem Fokus ins Sichtfeld geholt (`showErr`).
Prüfung: `node scripts/qa-wizard-mobile.mjs [dist] [vorher|nachher]` (Chrome/CDP, Preview-Build mit Banner empfohlen: `TELVO_PREVIEW=1 node scripts/build.mjs`). 6 Schritte × 360×800, 390×844, 412×915, 768×1024, 1440×900, 320×568, 360×640: Überlauf, Einleitungshöhe ≤ 56 px, Erreichbarkeit jedes Bedienelements (elementFromPoint nach Fokus), Touch-Ziele ≥ 44 px, Fehlermeldung nach leerem Weiter, Fokus/Position nach Schrittwechsel, Tastatur-Simulation (Viewport auf 52 %). Screenshots: `artifacts/qa/telvo/wizard-mobil/{vorher,nachher}/`. Ergebnis: vorher 426/548 (122 Befunde), nachher 548/548.
