# 10K-Abnahme-Matrix – Einrichtungsassistent

Maßstab: „The $10K Checklist“ (acht Kriterien). Stand: Lauf von `node scripts/qa-wizard.mjs` (6 Viewports), `scripts/qa.mjs`, `scripts/contrast.mjs`, `scripts/test-model.mjs`.
Status je Punkt: **bestanden** = automatisiert belegt, **teilweise** = nur zum Teil messbar/belegt, **offen** = nicht belegt.

| # | Kriterium | Umsetzung | Prüfmethode | Ergebnis | Nachweis | Offene Mängel |
|---|---|---|---|---|---|---|
| 01 | Point of View | Eine Telvo-Designsprache: Serifen-Überschriften auf Cream, dunkelgrüne Primäraktionen, helle Karten, ein Foto-Porträt als Marker. Kein Template-Look, keine Standard-Selects (eigene Such-Auswahl, Akkordeons). | Sichtprüfung der Screenshots | **teilweise** (Geschmack ist nicht automatisierbar) | `artifacts/qa/telvo/wizard/*.jpg` | Kein externes Design-Review. |
| 02 | Typografie | DM Serif Display (Überschriften) plus Manrope (Text), selbst gehostet. Skala: Titel `clamp(1.8–2.6rem)`, Schritt-Titel `clamp(1.45–1.9rem)`, Labels 0,85rem/700, Eingaben 1rem. | Code-Review; automatisiert: Eingabeschrift ≥ 16 px auf 4 Mobil-Viewports | **bestanden** (Eingabegröße), Rest **teilweise** | `qa-wizard.mjs` (Prüfung „Eingabeschrift < 16px“), `src/styles/onboarding.css` | Zeilenhöhen und Skala nur visuell geprüft. |
| 03 | Farbsystem | Fünf Token-Farben: `--dark`, `--green`, `--cream`, `--beige`, `--white`. Ableitungen: `--green-strong`, helle Mint-Fläche (`#EAF5EF`). Fehlerrot nur für Fehler. | Code-Review der Farbwerte; Kontrastskript | **teilweise** | `src/styles/tokens.css`, `onboarding.css` | Mint-Töne (`#EAF5EF`, `#E3F2EA`) und Fehlerrot sind feste Werte außerhalb der Tokens; sollten Tokens werden. |
| 04 | Hierarchie | Ein H1, ein H2 je Schritt mit einer Hauptaufgabe, einzeilige Einleitung, Pflichtfelder sichtbar, Optionales eingeklappt. Genau eine Primäraktion („Weiter“). | Messung der Card-Höhe je Schritt (in Viewport-Höhen); Sichtprüfung | **bestanden** (Messung), Blickführung **teilweise** | `artifacts/qa/telvo/wizard/metrics.json` (`card_schritt1..6`) | Schritt 2 bleibt der längste (z. B. 1,56 Viewports bei 390×844). |
| 05 | Bildsprache | Das bestehende Telvo-Modelfoto: eigener Hochformat-Ausschnitt für Mobil (Hero), kleines rundes Porträt im Wizard. | Sichtprüfung; Prüfung, dass mobil die Mobil-Datei geladen wird | **teilweise** | `hero-*.png`, `public/images/hero-mobile*.webp` | Nur ein Motiv; kein neues, beauftragtes Bildmaterial. Das Foto der Vorlage war nicht als Datei verfügbar. |
| 06 | Bewegung | Schrittwechsel: 280 ms Einblenden, Fortschrittsbalken 350 ms, Chevron-Drehung 250 ms. Nichts Dauerhaftes im Wizard. | Automatisiert: `prefers-reduced-motion` setzt `animation-name: none` | **bestanden** (6/6 Viewports) | `qa-wizard.mjs`, Block „Reduced Motion“ | Hover-/Pressed-Zustände nur im Code, nicht per Test geprüft. |
| 07 | Mobile | Eigene Mobile-UX: „Schritt X von 6“ plus Balken statt sechs Schrittnamen, feste untere Navigation mit Safe-Area, Weg-Auswahl kompakt, einspaltige Felder, Zusammenfassung mit „Ändern“. | Automatisiert: Touch-Ziele ≥ 44 px, Eingabeschrift ≥ 16 px, kein horizontaler Überlauf, Konsole sauber, 320/360/390/412 px | **bestanden** (4 Mobil-Viewports) | `qa-wizard.mjs`, `metrics.json`, Screenshots `320x640-*`, `390x844-*` | Kein Test auf echten Geräten; Safe-Area nur per Code geprüft; Such-Liste kann am unteren Rand unter der Navigation liegen (Fokus bleibt durch `scroll-padding-bottom` sichtbar, nicht automatisch getestet). |
| 08 | Unsichtbare Qualität | Semantisches HTML (Fieldsets, Labels, Details/Summary, ARIA-Combobox, Progressbar), Tastaturbedienung, Meta-Tags, wenig JS. | Ladezeit lokal und gedrosselt (CDP, ≈ Slow 4G), Kontrast per Skript (320, 390, 1440 px), Tastaturflow Schritt 1, XSS-Test, Metadaten | **bestanden**: Ladezeit, Kontrast, XSS, Tastaturflow · **teilweise**: Screenreader, WCAG 2.4.11 | s. Zahlen unten | Kein Lighthouse und kein axe-Lauf (nicht installiert); kein Screenreader-Test; Tastaturtest nur Desktop, Schritt 1. |

## Messwerte

| Viewport | Load lokal | LCP lokal | Load gedrosselt | LCP gedrosselt | Card-Höhe Schritt 1 / 2 / 6 (Viewports) |
|---|---|---|---|---|---|
| 320×640 | 33 ms | 52 ms | 1246 ms | 1108 ms | 1,72 / 2,29 / 2,00 |
| 360×800 | 41 ms | 44 ms | 1242 ms | 1104 ms | 1,32 / 1,68 / 1,48 |
| 390×844 | 36 ms | 60 ms | 1244 ms | 1108 ms | 1,25 / 1,56 / 1,35 |
| 412×915 | 36 ms | 52 ms | 1243 ms | 1112 ms | 1,16 / 1,44 / 1,15 |
| 768×1024 | 34 ms | 52 ms | – | – | 0,72 / 1,19 / 0,95 |
| 1440×900 | 44 ms | 68 ms | – | – | 0,84 / 1,35 / 1,11 |

Gewicht der Wizard-Seite (komprimiert, aus `metrics.json`): JS 59 KB, CSS 49 KB, Bilder 25 KB, Schriften 48 KB, 9 Anfragen. Das Ziel „unter 2 s“ ist lokal und unter simuliertem Slow 4G erreicht. Echte Netzwerk- und CDN-Werte fehlen (GitHub Pages nicht gemessen).

## Funktionale Prüfung (automatisiert, 6 Viewports, je 0 Probleme)
Validierung je Schritt; Branchen-Suche (8 Einträge, Filter, Tastatur, Escape, Maus); „Weitere Angaben“ ein-/ausklappen; Leistungs- und FAQ-Vorschläge; Zeiten-Preset und „Individuell“; Akkordeon; Upload; bedingte Felder (Eskalation, Rufnummer); Mehrfach-Suchauswahl Anbindungen mit Chips; Zusammenfassung mit „Ändern“; Einwilligung; ZIP-Export (Inhalt geprüft); Entwurf wiederherstellen und Zurückgehen ohne Datenverlust; Weg „Mit Unterstützung“ (2 Schritte); verbotene Begriffe; XSS (`<img onerror>`, `<script>`, `<svg onload>`, `<b onmouseover>`).
Zusätzlich: `scripts/qa.mjs` (Gesamtseite) ohne Probleme, `scripts/test-model.mjs` 8/8.

## Trennung der Prüfstufen
- **Implementiert:** alle Punkte oben.
- **Automatisiert getestet:** siehe Spalte „Prüfmethode“.
- **Unabhängig geprüft:** ein Code-Review (Skill `code-review`, Stufe high) auf dem Diff. 3 wichtige Befunde (Preset „Individuell“, Safe-Area-Meta global, verdeckter Fokus durch feste Navigation) und 4 kleinere sind behoben; die Behebungen wurden nicht erneut unabhängig geprüft.
- **Offen:** Screenreader-Test, axe/Lighthouse, Tests auf echten Geräten, Farb-Tokens für Mint/Fehlerrot, weitere Bildmotive.
