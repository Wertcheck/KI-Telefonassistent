# Bewegung (Motion) – Telvo

Umsetzung: `src/js/motion.js` (ein IIFE, von allen Seiten geladen), `src/styles/motion.css`, Markup-Haken in `scripts/build.mjs` (`.scrollbar`, `.totop`). Prüfung: `node scripts/qa-motion.mjs` (6 Viewports, schreibt nach `artifacts/qa/telvo/motion/`).

## Untersuchte Referenztechniken (Jimmobilien, Branch `claude/peaceful-cannon-mtco6r`, nur gelesen)
| Technik in der Referenz | Übernommen? | Telvo-Umsetzung / Begründung |
|---|---|---|
| `scrollProgress` per `scaleX`, passiver Listener | ja, verbessert | Gemeinsamer rAF-Takt; Seitenhöhe wird gecacht und per `ResizeObserver`/`resize`/`load` neu gemessen (die Referenz liest `scrollHeight` bei jedem Scroll-Event) |
| `siteHeader` `is-scrolled` | ja (war schon vorhanden) | Hintergrund/Schatten waren bereits da. **Keine Höhenänderung**: ein sticky Header mit wechselnder Höhe verschiebt den Inhalt darunter (Layout-Shift) |
| Header ausblenden (mobil) | ja | ≤ 900 px, nicht bei offenem Menü, nicht bei Tastaturfokus (`:has(:focus-visible)`), nie unter 140 px Scrolltiefe |
| Scrollspy per `IntersectionObserver` | ja, erweitert | `aria-current="location"` statt nur Klasse; Klick sperrt Zwischenstationen 900 ms, danach einmalige Neuberechnung; externe Links werden nie markiert; auf `/einrichtung.html` trägt „Einrichten“ `aria-current="page"` |
| Scroll-Reveal (`data-reveal`, IO) | ja, anders | Versteckt wird erst nach dem ersten Layout und nur, was unter dem ersten Bildschirm liegt (kein Flackern, Hero/LCP nie animiert, ohne JavaScript alles sichtbar). Markierung wird nach der Animation entfernt, damit Hover-Übergänge unverändert bleiben. Oberhalb übersprungene Elemente werden ohne Animation freigegeben; Sicherheitsnetz nach 2,5 s |
| Hero-Parallax (`translateY(scrollY*0.12)`) | ja, anders | Das Foto driftet **im** Rahmen (Skalierung 1,1, ±4 %), nichts wandert über Inhalte; Desktop zusätzlich gegenläufige Bewegung der schwebenden Karten |
| Cursor-Spotlight (`mousemove` je Karte) | ja, reduziert | Ein delegierter `pointermove`-Listener, nur Maus + feiner Zeiger, nur auf umrandeten Karten (Preispläne, Wege). Auf den offenen Funktionsspalten sah der Verlauf abgeschnitten aus: verworfen |
| Mobile Scroll Motion (Kopf-Maske, Foto-Drift, Fokusring der Mittelkarte, Roadmap-Linie) | teilweise | Übernommen: Überschrift steigt aus einer Maske, Foto-Drift in Branchenkarten (4 %), Linie, die sich im Ablauf zieht. **Verworfen:** Fokusring der Mittelkarte (zusätzliche Scroll-Rechnung, wenig Nutzen) |
| Goldfarben, dunkle Immobilien-Optik, rotierendes Hero-Wort | nein | Fremde Markenidentität bzw. Dauerbewegung |

## Zusätzlich
- Nach-oben-Button: erscheint nur beim Hochscrollen unterhalb von 1,2 Bildschirmen (verdeckt unten keine Schaltflächen), nur auf der Startseite. Fokus geht danach in den Hauptinhalt.
- Dialoge: 280 ms Einblenden (Opacity + 12 px + Skalierung 0,98), nur ohne Reduced Motion.
- Schritt „Ablauf“: Linie zieht sich, danach folgt der Inhalt.

## Reduced Motion, Fallbacks
- `prefers-reduced-motion: reduce`: kein Reveal-Verstecken, kein Parallax, kein Header-Ausblenden, keine Dialog-Animation. Der Scroll-Fortschritt bleibt (er ist Information, keine Bewegung) und wird ohne Übergang gesetzt. Ein Wechsel der Einstellung zur Laufzeit wird übernommen.
- Ohne JavaScript: nichts wird versteckt (alle Verstecke setzt das Skript selbst). Browser ohne `IntersectionObserver`: kein Verstecken.
- Ausdruck: Reveal-Elemente sichtbar, Balken/Button ausgeblendet.
- Nur `transform`, `opacity`, `clip-path` (Überschrift-Maske) und die Eigenschaft `translate`. Letztere ist bewusst gewählt, damit vorhandene `transform`-Werte (z. B. der angehobene Preisplan) nicht überschrieben werden.

## CSS Scroll-driven Animations: geprüft, nicht eingesetzt
`animation-timeline: scroll()/view()` ist im geprüften Chromium 158 verfügbar, aber nicht in Firefox. Der Header, der Scrollspy und die Reveal-Logik brauchen ohnehin JavaScript; eine zweite CSS-Variante würde zwei Wege mit abweichendem Verhalten erzeugen. Für den Fortschrittsbalken wäre sie technisch möglich (mit `@supports` und JS-Fallback), bringt aber nur eingesparte Skriptzeit im Mikrosekundenbereich. Erneut prüfen, wenn Firefox sie ohne Flag ausliefert.

## Grenzen
- Messwerte stammen aus Headless-Chromium (Frame-Zeiten bei 60 Hz, kein echtes Gerät, kein Safari/Firefox).
- Bewegung selbst (Dauer, Easing, Eindruck) lässt sich mit Screenshots nur teilweise belegen.
