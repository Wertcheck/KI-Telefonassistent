# 10K-Abnahme-Matrix – Einrichtungsassistent

Maßstab: „The $10K Checklist“ (acht Kriterien). Stand: Lauf von `node scripts/qa-wizard.mjs` (6 Viewports), `scripts/qa.mjs`, `scripts/contrast.mjs`, `scripts/test-model.mjs`.
Status je Punkt: **bestanden** = automatisiert belegt, **teilweise** = nur zum Teil messbar/belegt, **offen** = nicht belegt.

| # | Kriterium | Umsetzung | Prüfmethode | Ergebnis | Nachweis | Offene Mängel |
|---|---|---|---|---|---|---|
| 01 | Point of View | Eine Telvo-Designsprache: kräftige Sans-Überschriften (Manrope 800) auf Cream, grüne Pfeil-Bullets, dunkelgrüne Primäraktionen, helle Karten, ein Foto-Porträt als Marker. Kein Template-Look, keine Standard-Selects (eigene Such-Auswahl, Akkordeons). | Sichtprüfung der Screenshots | **teilweise** (Geschmack ist nicht automatisierbar) | `artifacts/qa/telvo/wizard/*.jpg` | Kein externes Design-Review. |
| 02 | Typografie | Eine Familie: Manrope (Überschriften Gewicht 800, Text 400–700, OFL), selbst gehostet; Tokens `--fs-h1…--fs-label`, `--track-display`. Skala: Titel `clamp(1.8–2.6rem)`, Schritt-Titel `clamp(1.45–1.9rem)`, Labels 0,85rem/700, Eingaben 1rem. | Code-Review; automatisiert: Eingabeschrift ≥ 16 px auf 4 Mobil-Viewports | **bestanden** (Eingabegröße), Rest **teilweise** | `qa-wizard.mjs` (Prüfung „Eingabeschrift < 16px“), `src/styles/onboarding.css` | Zeilenhöhen und Skala nur visuell geprüft. |
| 03 | Farbsystem | Fünf Token-Farben: `--dark`, `--green`, `--cream`, `--beige`, `--white`. Ableitungen als Tokens: `--green-strong`, `--mint`, `--mint-2`, `--hair`, `--error`, `--error-tint`. Keine Farbwerte mehr hart im Wizard-CSS. | Code-Review der Farbwerte; Kontrastskript | **teilweise** | `src/styles/tokens.css`, `onboarding.css` | Mint-Töne (`#EAF5EF`, `#E3F2EA`) und Fehlerrot sind feste Werte außerhalb der Tokens; sollten Tokens werden. |
| 04 | Hierarchie | Ein H1, ein H2 je Schritt mit einer Hauptaufgabe, einzeilige Einleitung, Pflichtfelder sichtbar, Optionales eingeklappt. Genau eine Primäraktion („Weiter“). | Messung der Card-Höhe je Schritt (in Viewport-Höhen); Sichtprüfung | **bestanden** (Messung), Blickführung **teilweise** | `artifacts/qa/telvo/wizard/metrics.json` (`card_schritt1..6`) | Schritt 2 bleibt der längste (z. B. 1,56 Viewports bei 390×844). |
| 05 | Bildsprache | Das bestehende Telvo-Modelfoto: eigener Hochformat-Ausschnitt für Mobil (Hero), kleines rundes Porträt im Wizard. | Sichtprüfung; Prüfung, dass mobil die Mobil-Datei geladen wird | **teilweise** | `hero-*.png`, `public/images/hero-mobile*.webp` | Nur ein Motiv; kein neues, beauftragtes Bildmaterial. Das Foto der Vorlage war nicht als Datei verfügbar. |
| 06 | Bewegung | Schrittwechsel: 280 ms Einblenden, Fortschrittsbalken 350 ms, Chevron-Drehung 250 ms. Nichts Dauerhaftes im Wizard. | Automatisiert: `prefers-reduced-motion` setzt `animation-name: none` | **bestanden** (6/6 Viewports) | `qa-wizard.mjs`, Block „Reduced Motion“ | Hover-/Pressed-Zustände nur im Code, nicht per Test geprüft. |
| 07 | Mobile | Eigene Mobile-UX: „Schritt X von 6“ plus Balken statt sechs Schrittnamen, feste untere Navigation mit Safe-Area, Weg-Auswahl kompakt, einspaltige Felder, Zusammenfassung mit „Ändern“. | Automatisiert: Touch-Ziele ≥ 44 px, Eingabeschrift ≥ 16 px, kein horizontaler Überlauf, Konsole sauber, 320/360/390/412 px | **bestanden** (4 Mobil-Viewports) | `qa-wizard.mjs`, `metrics.json`, Screenshots `320x640-*`, `390x844-*` | Kein Test auf echten Geräten; Safe-Area nur per Code geprüft; Such-Liste kann am unteren Rand unter der Navigation liegen (Fokus bleibt durch `scroll-padding-bottom` sichtbar, nicht automatisch getestet). |
| 08 | Unsichtbare Qualität | Semantisches HTML (Fieldsets, Labels, Details/Summary, ARIA-Combobox, Progressbar), Tastaturbedienung, Meta-Tags, wenig JS. | Ladezeit lokal und gedrosselt (CDP, ≈ Slow 4G), Kontrast per Skript (320, 390, 1440 px), Tastaturflow Schritt 1, XSS-Test, Metadaten | **bestanden**: Ladezeit, Kontrast, XSS, Tastaturflow · **teilweise**: Screenreader, WCAG 2.4.11 | s. Zahlen unten | Kein Lighthouse und kein axe-Lauf (nicht installiert); kein Screenreader-Test; Tastaturtest nur Desktop, Schritt 1. |

## Messwerte

| Viewport | Load lokal | LCP lokal | Load gedrosselt | LCP gedrosselt | Card-Höhe Schritt 1 / 2 / 6 (Viewports) |
|---|---|---|---|---|---|
| 320×640 | 51 ms | 68 ms | 1266 ms | 1120 ms | 1,72 / 1,3 / 1,98 |
| 360×800 | 48 ms | 80 ms | 1266 ms | 1136 ms | 1,32 / 0,9 / 1,47 |
| 390×844 | 38 ms | 60 ms | 1265 ms | 1116 ms | 1,25 / 0,85 / 1,34 |
| 412×915 | 38 ms | 44 ms | 1271 ms | 1120 ms | 1,15 / 0,79 / 1,14 |
| 768×1024 | 38 ms | 60 ms | – | – | 0,71 / 0,67 / 0,96 |
| 1440×900 | 45 ms | 128 ms | – | – | 0,83 / 0,78 / 1,1 |

Gewicht der Wizard-Seite (komprimiert, aus `metrics.json`): JS 60 KB, CSS 53 KB, Bilder 25 KB, Schriften 48 KB, 9 Anfragen. Das Ziel „unter 2 s“ ist lokal und unter simuliertem Slow 4G erreicht. Echte Netzwerk- und CDN-Werte fehlen (GitHub Pages nicht gemessen).

## Funktionale Prüfung (automatisiert, 6 Viewports, je 0 Probleme)
Validierung je Schritt; Branchen-Suche (8 Einträge, Filter, Tastatur, Escape, Maus); „Weitere Angaben“ ein-/ausklappen; Leistungs- und FAQ-Vorschläge; Zeiten-Preset und „Individuell“; Akkordeon; Upload; bedingte Felder (Eskalation, Rufnummer); Mehrfach-Suchauswahl Anbindungen mit Chips; Zusammenfassung mit „Ändern“; Einwilligung; ZIP-Export (Inhalt geprüft); Entwurf wiederherstellen und Zurückgehen ohne Datenverlust; Weg „Mit Unterstützung“ (2 Schritte); verbotene Begriffe; XSS (`<img onerror>`, `<script>`, `<svg onload>`, `<b onmouseover>`).
Zusätzlich: `scripts/qa.mjs` (Gesamtseite) ohne Probleme, `scripts/test-model.mjs` 8/8.

## Trennung der Prüfstufen
- **Implementiert:** alle Punkte oben.
- **Automatisiert getestet:** siehe Spalte „Prüfmethode“.
- **Unabhängig geprüft:** ein Code-Review (Skill `code-review`, Stufe high) auf dem Diff. 3 wichtige Befunde (Preset „Individuell“, Safe-Area-Meta global, verdeckter Fokus durch feste Navigation) und 4 kleinere sind behoben; die Behebungen wurden nicht erneut unabhängig geprüft.
- **Offen:** Screenreader-Test, axe/Lighthouse, Tests auf echten Geräten, weitere Bildmotive.


## Visuelles Redesign „Quiet editorial“ (Stand dieser Fassung)
- Weiße Card mit Haarlinie auf warmer Cream-Fläche (CSS-Verlauf, kein neues Bild); Eingaben weiß mit 1-px-Haarlinie, 12 px Radius, 44 px Höhe; Auswahl als Segment bzw. dunkelgrün gefüllte Chips; Fortschritt als dünne Segmente (Desktop) bzw. „Schritt X von 6“ plus Linie (Mobil).
- Schritt 2: Öffnungszeiten, Häufige Fragen, Dokumente sind einklappbare Zeilen mit Live-Wert (Vorlage, Anzahl). Höhe bei 390×844: 1,56 → 0,85 Bildschirmhöhen, bei 320×640: 2,29 → 1,30, bei 1440×900: 1,35 → 0,78.
- Review (code-review, high) auf dem Redesign: 1 wichtiger Befund (FAQ-Zähler veraltet) und 4 Kleinigkeiten (Kurzwert bei „Individuell“, Fehlerhinweis in eingeklappten Bereichen, tote CSS-Regel/Placeholder-Kontrast, „!“ und Fokus-Ring); alle behoben, nicht erneut unabhängig geprüft.
- Nicht geprüft: Screenreader, axe/Lighthouse, echte Geräte.

## Bewegung der Website (Scroll-Fortschritt, Header, Scrollspy, Reveal, Parallax, Spotlight)
Details und Referenzvergleich: `docs/motion.md`. Prüfung: `node scripts/qa-motion.mjs` (6 Viewports).
- Kriterium 06 (Bewegung) – **bestanden, erweitert:** Fortschritt (0 / 50 / 100 % gemessen, auch nach dynamisch wachsendem Inhalt), Header (Ausblenden ≤ 900 px, nie bei offenem Menü oder Tastaturfokus), Scrollspy, Reveal (inkl. Anker-Sprung, ohne JavaScript, Reduced Motion), Parallax (Bild deckt Rahmen immer), Spotlight nur mit Maus, Nach-oben.
- Kriterium 07 (Mobile): eigene Bewegungsintensität (Foto-Drift 3 %/4 % statt Desktop-Karten-Parallax, Header-Tuck nur mobil).
- Kriterium 08 (Performance): CLS 0 beim Laden und Scrollen in allen Viewports, Frame-Zeit p95 ≈ 17 ms (60 Hz) bei Scroll-Durchlauf, Zusatzgewicht komprimiert: JS +3,2 KB, CSS +1,3 KB.
- Offen: kein Test auf echten Geräten, Safari und Firefox; Eindruck der Bewegung nur eingeschränkt per Screenshot belegbar.

## Hero-Produktdemo und Testanruf (lokal geprüft)
- Hero: Smartphone-Player (Skript-Modus ehrlich gekennzeichnet; Audio-Modus mit erzeugtem Test-WAV geprüft: Play/Pause/Seek/Lautstärke, Tastatur, kein Autoplay). Touch: Lautstärkeregler ausgeblendet. Alle drei CTAs mobil im ersten Bildschirm (320×640 bis 390×844), kein horizontaler Überlauf, Smartphone nie abgeschnitten.
- Dialog: Validierung (leer, falsches Land, Sonderrufnummer, Zeichen), Einwilligungspflicht, Fehler 429/502/503/Netz, Doppelklick = genau eine Anfrage, Simulationshinweis, Status nie „Verbunden“, deaktivierter Zustand ohne Endpunkt. Skript: \`scripts/qa-hero.mjs\`, Screenshots \`artifacts/qa/telvo/hero/\`.
- Backend: \`npm run test:server\` (28 Tests): Validierung, Idempotenz, Limits, Honeypot, Origin, Webhook-Signatur/Replay/Doppelzustellung, Statusautomat, Anbieterfehler, Log ohne Rufnummern, Produktions-Konfiguration.
- Offen: echte Aufnahme, Test mit echtem Anbieter, Safari/Firefox/Realgeräte, Screenreader-Test, Bot-Schutz, Rechtsprüfung.

## CI-Überarbeitung (Hero-Referenz) – lokal geprüft
- Designsystem: eine Schriftfamilie (Manrope), Tokens für Typo-Skala, Pfeil-Bullet (`--arrow`), `--green`/`--green-strong` (Text, AA)/`--green-bright` (nur Flächen), Pill-Buttons, `--sage`. DM Serif Display entfernt (Dateien gelöscht, Preload entfernt).
- Hero: Badge „KI-Telefonassistent“, Headline „In wenigen Minuten eingerichtet.“, Untertitel, Pfeil-Bullets, zwei CTAs (Primär ohne Icon; Sekundär mit Telefon-Icon; nebeneinander ab ausreichender Breite), Hinweis unter dem Smartphone. Kein Zusatzbutton „Beispielgespräch anhören“ mehr.
- QA: `scripts/qa-ci.mjs` (9 Viewports 320–1920, Überlauf, Konsole, Schrift, abgeschnittene Container, Screenshots `artifacts/qa/telvo/ci/vorher-*`/`nachher-*`), `scripts/qa-hero.mjs` (9 Viewports), Kontrast ≥ AA (320/390/768/1440, Start und Wizard).
- Gefundener und behobener Fehler: Beispiel-Tabs (5 Branchen) weiteten die Karte im Abschnitt „Live erleben“ auf Mobil, Sprechblasen wurden abgeschnitten.

## Redesign – unabhängige Bewertung
Prüfer ohne Beteiligung an der Implementierung; alle Zahlen selbst gemessen (lokal, Dev-API, Chrome/CDP). Belege und Logs: `artifacts/qa/telvo/redesign/qa/` (u. a. `suite-db.log`, `regression.log`, `own-layout.log`, `keys.log`, `perf-*.log`). Der Originaltext der „$10K Checklist“ liegt nicht im Repo; bewertet wird gegen die oben dokumentierten acht Kriterien. Vorher-Vergleich = Zeilen 01–08 der Tabelle oben.

### Messwerte
- Suite mit DB: 372 Tests, 372 pass, 0 fail, 0 skipped (395 s). Ohne DB: 372 Tests, 151 pass, 221 skipped, 0 fail.
- `qa-portal-regression`: 711 ok / 0 fail (ein durchgehender Lauf, 238 s). `qa-portal-onboarding` (live): 209/0. `qa-portal-runde4`: 78/0. `qa-assist-widget`: 137 ok / 0 fail / 2 skip (Kill-Switch, Vorschau ohne API: Umgebungsvariablen nicht gesetzt; Ziel war 140/1).
- `qa-wizard-cdp` mit API 152/0, ohne API 104/0. `qa-cdp dist`: keine Probleme. `qa-links`: 342 Links, 0 tot. `qa-design-tokens`: 50/50 Paare. `test-model` 13, `test-assist-widget` 23 bestanden.
- NICHT ausgeführt: `qa-hero.mjs` (Playwright nicht installiert), `qa-online-demo.mjs` (lokales Demo-Profil startet nicht mit Socket-DB: Bootstrap verlangt gültige TCP-Verbindungs-URLs).
- Performance (Median aus 3, ohne Kompression, da `serve.mjs` nicht komprimiert), Vorher → Nachher: Start CSS 66 → 105 KB, Portal-Login CSS 35 → 80 KB, JS unverändert. Slow 4G + CPU 4x, 390 px: Start LCP 1548 → 2212 ms, Einrichtung 1908 → 2428 ms, Portal-Login 4712 → 4904 ms (Load 4,4 → 4,3 s). Lokal: LCP 200–570 ms. CLS 0–0,003 (unverändert).
- Layout 320/360/390/768/1024/1440 px, 8 Portalansichten: horizontaler Überlauf 0; Kontrast (alle Textknoten, 390 und 1440): 0 Verstöße.
- Inhaltstreue: Website-Texte aller 8 Seiten vorher/nachher identisch (0 verloren, 1 neu: „Jetzt starten“); Preise und „vorläufig“-Kennzeichnung erhalten. Portal: 3 Beschreibungstexte und die Bezeichnung „Tarif & Abo“ umformuliert, sonst keine Verluste.

### Bewertung
| # | Kriterium | Website | Portal | Beleg | Offene Maßnahmen |
|---|---|---|---|---|---|
| 01 | Point of View | erfüllt | teilweise | Weiß dominant, Waldgrün, ein Icon-Satz; Dashboard/Tarif wirken modern, Editor bleibt formularlastig (ca. 12 Eingabefelder, Aktionsleiste) | Editor weiter entschlacken; Geschmack nicht automatisierbar |
| 02 | Typografie | erfüllt | erfüllt | Eine Familie, klare H1/H2-Stufen, Eingabeschrift ≥ 16 px (Audits ok) | Zeilenabstand Dashboard-Karte „Nächster Schritt“ prüfen |
| 03 | Farbsystem | erfüllt | teilweise | 50/50 Token-Paare, 0 Kontrastverstöße; aber 4 feste Hexwerte außerhalb Tokens (`#8F1D17`, `#7FD3A9`, `#FFA9A3`, `#fff` in `ui.css`, `#fff` in `motion.css`) | In Tokens überführen |
| 04 | Hierarchie | erfüllt | teilweise | Klare Abschnittsfolge; Dashboard: Text „Automatische Prüfung und Test“ läuft ohne Abstand in „Zum Schritt“ | Leerraum/Layout beheben |
| 05 | Bildsprache | teilweise | teilweise | Unverändert: ein Motiv, einheitliche Icons | Kein neues Bildmaterial |
| 06 | Bewegung | erfüllt | teilweise | CLS ≤ 0,003; Reduced-Motion nicht erneut gemessen | Hover/Pressed nicht getestet |
| 07 | Mobile | erfüllt | teilweise | 0 Überlauf bei 6 Breiten; Touch-Ziele: 3 Textlinks 19–22 px hoch (Portal) ; Editor mobil: feste Elemente (Topbar 56 + Aktionsleiste 156 + Tableiste 60 = 272 px bei 640 px Höhe); Assist-FAB überlagert Text | Aktionsleiste kompakter, Linkhöhen ≥ 44 px |
| 08 | Unsichtbare Qualität | teilweise | teilweise | Tastatur real (Tab): Website/Wizard/Login ohne Mängel, Skip-Link und Fokusring ok; Mehr-Sheet, Widget (Escape, Fokus zurück) ok; Editor: Fokus wird von der festen Aktionsleiste verdeckt (WCAG 2.4.11) desktop und mobil; LCP Portal-Login 4,9 s bei Slow 4G; CSS +39–45 KB | `scroll-padding-bottom` für Aktionsleiste/Tableiste; CSS-Umfang prüfen; kein axe/Lighthouse/Screenreader |

Vorher-Vergleich: Kriterien 01/03/04 verbessert (Cream entfernt, Tokens vollständig). Kriterium 08 Performance leicht verschlechtert (mehr CSS, LCP +0,4–0,7 s gedrosselt auf Website).


### Nachbesserung Runde 2 (Zahlen siehe `docs/portal-qa.md`, Abschnitt „Nachbesserung nach unabhängiger QA“)
Fokus verdeckt 13+ → 0 (861 Stops); Editor mobil 42 % → 22,7 % (320×640); Textlink-Ziele < 24 px 95 → 0; Hex außerhalb Tokens 5 → 0; Portal-Login LCP 4,7 → 2,4 s, Website-CSS auf Vorher-Niveau. Offen: kein axe/Lighthouse/Screenreader, Kill-Switch-Test braucht `QA_OPERATOR_CMD`, `qa-hero`/`qa-motion`/`qa-contrast` brauchen Playwright (nicht installiert). Screenshots NACHHER-2: `artifacts/qa/telvo/redesign/nachher2/`.
