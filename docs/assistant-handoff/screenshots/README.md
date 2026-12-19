# Screenshot-Index

Alle Bilder sind echte Aufnahmen der laufenden Anwendung (Build aus `dist/` über `scripts/serve.mjs`), erstellt mit Playwright/Chromium 158.0.8127.88 am **2026-12-19**, Stand **`77990c8`** (damals uncommittete Dokumentationsänderungen, UI identisch); die Bilder sind in Commit **`b453708`** eingecheckt, dessen UI-Code mit `77990c8` übereinstimmt. `/api/**` war blockiert (Rückruf-Dienst nicht erreichbar). QA-Status „Sicht“ = Bild vom Autor angesehen; „erzeugt“ = nur erzeugt, nicht einzeln geprüft. Keine Bilder wurden nachbearbeitet. Keine Secrets, Rufnummern oder personenbezogenen Daten (im Dialog wurde nur die Testeingabe `123` verwendet).

Skript und Verfahren: eigenes Wegwerf-Playwright-Skript (nicht im Repository), Viewport-Ausschnitte ohne Full-Page, `deviceScaleFactor` 1, mobile Viewports mit Touch-Emulation.

## Aktueller Stand (`current/`)
![Desktop 1440×900](current/telvo-desktop-1440x900-current.png)
- 1440 × 900 · Chromium · `77990c8` · Startseite Hero, Default · Sicht

![Mobil 390×844](current/telvo-mobile-390x844-current.png)
- 390 × 844 (Touch) · Chromium · `77990c8` · Startseite Hero, Default · erzeugt

![Wizard Desktop](current/telvo-wizard-1440x900-current.png)
- 1440 × 900 · `/einrichtung.html` Schritt 1, Default · erzeugt

(Diese drei Dateien sind Kopien von `desktop/start-1440x900-hero.png`, `mobile/start-390x844-hero.png`, `desktop/wizard-1440x900-schritt1.png`.)

## Desktop und Tablet (`desktop/`)
| Datei | Viewport | Route / Zustand | QA |
|---|---|---|---|
| `desktop/start-1440x900-hero.png` | 1440×900 | `/` Hero | Sicht |
| `desktop/start-1440x900-branchen.png` | 1440×900 | `/#branchen` | erzeugt |
| `desktop/start-1440x900-integrationen.png` | 1440×900 | `/#integrationen` | erzeugt |
| `desktop/start-1920x1080-hero.png` | 1920×1080 | `/` Hero | erzeugt |
| `desktop/start-768x1024-hero.png` | 768×1024 (Touch) | `/` Hero | erzeugt |
| `desktop/wizard-1440x900-schritt1.png` | 1440×900 | `/einrichtung.html` Schritt 1 | erzeugt |

![Branchen 1440](desktop/start-1440x900-branchen.png)
![Integrationen 1440](desktop/start-1440x900-integrationen.png)
![Hero 1920](desktop/start-1920x1080-hero.png)
![Hero 768](desktop/start-768x1024-hero.png)

## Mobil (`mobile/`)
| Datei | Viewport | Route / Zustand | QA |
|---|---|---|---|
| `mobile/start-320x640-hero.png` | 320×640 | `/` Hero | erzeugt |
| `mobile/start-390x844-hero.png` | 390×844 | `/` Hero | erzeugt |
| `mobile/wizard-390x844-schritt1.png` | 390×844 | `/einrichtung.html` Schritt 1 | erzeugt |

![Hero 320](mobile/start-320x640-hero.png)
![Wizard 390](mobile/wizard-390x844-schritt1.png)

## Interaktionen (`interactions/`)
| Datei | Viewport | Zustand | QA |
|---|---|---|---|
| `interactions/desktop-1440x900-hero-demo-spielt.png` | 1440×900 | Player spielt ca. 3,5 s (Skript-Modus) | erzeugt |
| `interactions/desktop-1440x900-rueckruf-dialog.png` | 1440×900 | Dialog „Jetzt Anruf erhalten“, Default (Absenden deaktiviert, kein Endpunkt) | erzeugt |
| `interactions/mobile-390x844-menue-offen.png` | 390×844 | Mobilmenü offen | erzeugt |
| `interactions/mobile-390x844-hero-demo-spielt.png` | 390×844 | Player spielt ca. 3,5 s | erzeugt |
| `interactions/mobile-390x844-rueckruf-dialog.png` | 390×844 | Dialog, Default | erzeugt |
| `interactions/mobile-390x844-rueckruf-validierungsfehler.png` | 390×844 | Dialog, Eingabe `123`, Fokus verlassen → Fehlermeldungen | Sicht |
| `interactions/mobile-390x844-wizard-branchenliste.png` | 390×844 | Wizard Schritt 1, Branchenliste offen | Sicht |

![Player Desktop](interactions/desktop-1440x900-hero-demo-spielt.png)
![Dialog Desktop](interactions/desktop-1440x900-rueckruf-dialog.png)
![Menü mobil](interactions/mobile-390x844-menue-offen.png)
![Player mobil](interactions/mobile-390x844-hero-demo-spielt.png)
![Dialog mobil](interactions/mobile-390x844-rueckruf-dialog.png)
![Dialog Validierung mobil](interactions/mobile-390x844-rueckruf-validierungsfehler.png)
![Wizard Branchenliste mobil](interactions/mobile-390x844-wizard-branchenliste.png)

## Baseline (`baseline/`) – ältere echte Aufnahmen
Kopien aus `artifacts/qa/telvo/ci/` (Original bleibt unverändert). Stand **vor** der CI-Überarbeitung `17cc594` (erzeugt am 2026-12-18 mit `scripts/qa-ci.mjs vorher`, JPEG; Browserversion nicht dokumentiert). **Nicht** der aktuelle Stand.

| Datei | Viewport | Zustand |
|---|---|---|
| `baseline/vorher-1440x900-hero.jpg` | 1440×900 | Hero vor CI |
| `baseline/vorher-390x844-hero.jpg` | 390×844 | Hero vor CI |
| `baseline/vorher-390x844-start-voll.jpg` | 390×844 | Startseite komplett vor CI |

## Vorher/Nachher (`before-after/`) – CI-Überarbeitung `17cc594`
Vorher (vor `17cc594`) und Nachher (Stand `e5c5ddf`, danach nur noch Hinweistext-Entfernung) aus `artifacts/qa/telvo/ci/`, identische Viewports, beide mit `scripts/qa-ci.mjs`, JPEG Qualität 60–80.

| Vorher | Nachher |
|---|---|
| ![](before-after/ci-vorher-1440x900-hero.jpg) | ![](before-after/ci-nachher-1440x900-hero.jpg) |
| 1440×900, vor `17cc594` | 1440×900, nach `17cc594`/`e5c5ddf` |
| ![](before-after/ci-vorher-390x844-hero.jpg) | ![](before-after/ci-nachher-390x844-hero.jpg) |
| 390×844, vor `17cc594` | 390×844, nach `17cc594`/`e5c5ddf` |

Unterschiede (aus Sicht des Commits `17cc594`): einheitliche Schrift (Manrope statt Serif-Display), Token-Farben, Pfeil-Bullets, überarbeiteter Hero mit Smartphone-Demo.

## Nicht vorhanden / fehlt noch
Hover-, Focus-, Active-Zustände; Loading/Erfolg/Fehler des Rückruf-Dialogs; Wizard-Schritte 2–6 (aktuell); 360×800, 412×915, 1024×768, 1280×800; Audio-Zustände; Preise-, FAQ- und Footer-Sektionen als eigene Aufnahme; Full-Page-Aufnahmen. Ältere Bilder dazu: `artifacts/qa/telvo/` im Repository.
