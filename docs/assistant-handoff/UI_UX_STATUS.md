# UI/UX-Status

Stand 2026-12-19, Referenz-Commit `b453708` (UI-Code unverändert seit `e5c5ddf`; Screenshots am Stand `77990c8` aufgenommen und in `b453708` eingecheckt). Screenshots: [`screenshots/README.md`](screenshots/README.md). Der Ordner `artifacts/qa/telvo/` im Repository enthält weitere ältere QA-Bilder.

## Seiten und Navigation
| Route | Inhalt | Screenshot |
|---|---|---|
| `/` | Startseite: Hero mit Smartphone-Demo, Branchenleiste, „So richten Sie ein“, Nachbearbeitung, Funktionen, Branchen, Live-Demo, So funktioniert’s, Preise, Integrationen, FAQ, Final-CTA, Footer | `desktop/start-*`, `mobile/start-*` |
| `/einrichtung.html` | Einrichtungsassistent, 6 Schritte: Ihr Unternehmen, Ihr Wissen, Persönlichkeit, Aufgaben, Telefon und Systeme, Prüfen und abschließen | `desktop/wizard-*`, `mobile/wizard-*` |
| `/impressum.html`, `/datenschutz.html`, `/agb.html` | rechtliche Seiten (nicht rechtlich geprüft) | keine Screenshots |

Navigation Desktop: Logo, Produkt, Branchen, Preise, So funktioniert’s, Einrichten, FAQ, Button „Demo ausprobieren“. Mobil: Hamburger-Menü (`[data-menu-toggle]`) mit Panel, Header zieht sich beim Scrollen ein (Tuck), Scrollspy, Scroll-Fortschrittsbalken, Nach-oben-Button.

## Designsystem
- **Schrift:** nur Manrope (selbst gehostet), Überschriften Gewicht 800, Tokens `--font-display`, `--fs-h1 … --fs-label`, `--track-display`. DM Serif Display wurde entfernt.
- **Farben (`src/styles/tokens.css`):** `--dark #0B3025`, `--dark-2 #101A17`, `--green #1F8F5F`, `--green-bright #12A35F` (nur Flächen/Grafik, nie Text), `--green-strong` (Ableitung), `--sage #DDEBE2`, `--cream #F7F4EE`, `--beige #E9E2D7`, `--white`, `--mint`, `--mint-2`, `--error #A3201A`, `--error-tint`. Kontrast automatisiert: alle Textknoten ≥ AA (Lauf 2026-12-19).
- **Komponenten:** Pill-Buttons (primär dunkelgrün, sekundär Outline), Pfeil-Bullets (`--arrow`), Karten, Chips, Akkordeons (`details/summary`), Dialog (`<dialog>`).
- **Bewegung:** Reveal, Parallax, Spotlight, Scroll-Fortschritt; `prefers-reduced-motion` wird respektiert (Doku `docs/motion.md`).

## Responsive
Geprüft in früheren Läufen (Skripte, nicht in diesem Auftrag wiederholt): 320, 360, 375, 390, 412, 768, 1024, 1280, 1440, 1920 für den Hero; Wizard 320–1440. In diesem Auftrag neu aufgenommen: 320×640, 390×844, 768×1024, 1440×900, 1920×1080 (Hero) sowie Wizard 390×844 und 1440×900.

## Interaktionen und Zustände (vorhanden)
| Bereich | Zustände | Nachweis |
|---|---|---|
| Hero-Player | Bereit; Spielt (Wellenform, Zeit, Sprechblasen im Skript-Modus); Pause; Branchenwechsel (Handwerk, Praxis, Kanzlei, Immobilien, Onlineshop). Hinweis „Beispiel-Skript · keine Aufnahme, kein Ton“ | `interactions/*-hero-demo-spielt.png` |
| Rückruf-Dialog | Default, Validierungsfehler (Telefonnummer, Datenschutz-Checkbox), mobil tastaturfest; **Absenden-Button ist ohne konfigurierten Endpunkt deaktiviert** („Testanrufe … noch nicht freigeschaltet“). Erfolgs-, Fehler- und Nicht-verfügbar-Zustände existieren im Code und wurden früher mit `qa-hero.mjs` geprüft | `interactions/*-rueckruf-*.png` |
| Wizard | Schritt 1, Branchen-Suchauswahl (ARIA-Combobox, 8 Einträge, Tastatur), einklappbare Bereiche, Validierung je Schritt, feste untere Navigation mobil, „Schritt X von 6“ | `*/wizard-*.png`, `interactions/mobile-390x844-wizard-branchenliste.png` |
| Mobil-Menü | offen | `interactions/mobile-390x844-menue-offen.png` |

## Letzte UI-Änderungen (Commits)
- `17cc594` Designsystem vereinheitlicht, Hero redesigned; Vorher/Nachher in `screenshots/before-after/`.
- `e5c5ddf` Hinweistext unter den Hero-CTAs entfernt.
- Der letzte Auftrag (Architekturplan) änderte **keine** UI.

## Bekannte Probleme und Lücken
1. Keine Hover-/Focus-/Active-Screenshots erstellt; Focus-Verhalten nur indirekt durch frühere Skripte geprüft.
2. Loading- und Erfolgszustand des Rückruf-Dialogs: in diesem Auftrag **nicht** neu aufgenommen (Dialog ist ohne Endpunkt deaktiviert).
3. Wizard-Schritte 2–6 in diesem Auftrag **nicht** neu aufgenommen (siehe ältere Bilder in `artifacts/qa/telvo/wizard/`).
4. Tablet 1024×768, 1280×800, 360×800, 412×915 nicht neu aufgenommen.
5. Keine echte Audio-Wiedergabe (Platzhalter-Skript); Audio-Zustände Loading/Fehler nicht prüfbar.
6. Keine Screenreader-, axe-/Lighthouse-Prüfung, nur Chromium.
7. In der Wizard-Branchenliste (390×844) sind 5 von 8 Einträgen ohne Scrollen sichtbar (liegt am Platz bis zur festen Navigation; kein Fehler festgestellt, nur beobachtet).
