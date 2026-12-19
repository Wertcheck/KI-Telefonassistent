# Beispiel-Telefonate: bekannte Qualitätsmängel (Stand 2026-12-19)

Die fünf Aufnahmen in `public/audio/` wurden technisch geprüft und vom Auftraggeber **trotz** der unten genannten Mängel akzeptiert. Die Aufnahmen werden nicht weiter verändert, es werden keine weiteren Takes erzeugt. Die Hörprüfung durch Menschen steht aus (Manifest-Status `technisch-geprueft`, nicht `freigegeben`).

| # | Branche | Mangel | Wirkung beim Hören | Einordnung |
|---|---|---|---|---|
| 1 | Kanzlei (Take 2, Score 77) | Doppelte Namensfrage: Der Assistent fragt „Wie ist Ihr Name?“, der Anrufer antwortet ausweichend („Ja, ja, klar, deshalb rufe ich ja an.“), der Assistent fragt (ca. 0:37) erneut nach dem Namen. | Wirkt wie eine kleine Redundanz, aber plausibel (Anrufer hat die Frage überhört). | akzeptiert |
| 2 | Kanzlei | Geplante Unterbrechung (Anrufer fällt dem Assistenten ins Wort) fehlt: Assistent war vor dem Schnittzeitpunkt fertig. | Gespräch ist durchgehend „höflich abwechselnd“; die Beispielwirkung „Ins-Wort-Fallen“ entfällt. | akzeptiert |
| 3 | Handwerk (Score 85) | Wie Mangel 2: keine Unterbrechung. | wie oben | akzeptiert |
| 4 | Online-Shop (Score 85) | Wie Mangel 2: keine Unterbrechung. | wie oben | akzeptiert |
| 5 | Handwerk | Unnatürlicher Übergang: Der Assistent bestätigt die Adresse mit „…richtig?“ (ca. 0:46), der Anrufer antwortet nicht darauf, sondern nennt unaufgefordert die Telefonnummer; die Frage nach der Nummer fehlt. | Kleine Gesprächslücke; die Rufnummer wird danach korrekt (Ziffer für Ziffer) wiederholt. | akzeptiert |

Mit Unterbrechung sind nur Praxis und Immobilien aufgenommen. Praxis (100), Immobilien (100) haben keine bekannten inhaltlichen Mängel.

## Weitere Einschränkungen (keine Mängel der Aufnahmen)
- Hörprüfung (Stimmunterscheidung, abgeschnittene Wörter, Natürlichkeit) durch Menschen offen.
- Mobilgeräte nur emuliert getestet (Chrome, 412 px).
- ffmpeg nur in WSL vorhanden; Neuproduktion läuft über WSL.
- Der „Dynamik“-Check im Audio-Prüfskript vergleicht mit der Praxis-Referenz (LRA 8,4) und zeigt für andere Branchen eine FAIL-Zeile, die keinen Mangel bedeutet.

## Behobener früherer Mangel (zur Dokumentation)
Ein früherer Handwerk-Take hängte bei der Rufnummern-Wiederholung „acht neun“ an; er wurde ersetzt. Seitdem prüft der Validator wiederholte Ziffernfolgen exakt.

## Bedienung: bekannte Einschränkungen des Players (Stand Integration)
- **Gesprächszeile anklicken springt zur Zeitmarke** – nur mit Maus/Touch. Per Tastatur dient der Positionsregler (Pfeiltasten ≈ 1 % der Dauer ≈ 1,3 s, Bild auf/ab größere Schritte); Screenreader lesen das vollständige Transkript als Liste.
- Mitlesen scrollt den Verlauf nur während der Wiedergabe, nicht bei Seek im Pausenzustand.
- Mobil nur emuliert getestet; Verhalten von „Seek vor dem Laden“ (preload=none) in Safari/iOS nicht verifiziert (Chrome verifiziert).

## Hero-Chat: Browser-Kompatibilität und ungeprüfte Punkte (Stand 2026-12-19)
Geprüft wurde **ausschließlich Chrome (Headless, Desktop 1280 und Mobil-Emulation 412 px)**. Für Safari, iOS, Firefox und echte Mobilgeräte wird **keine Kompatibilität behauptet**. Bekannte bzw. zu prüfende Punkte (aus Code-Analyse und Dokumentation, nicht auf einem Gerät verifiziert):
- **Seek vor dem Laden (`preload="none"`):** Hero und Demo-Sektion setzen `currentTime`, bevor Metadaten geladen sind. Safari/iOS kann einen so gesetzten Wert verwerfen; die Wiedergabe würde dann bei 0 beginnen und der Verlauf sich auf die tatsächliche Position kürzen. Auf einem iOS-Gerät zu testen.
- **Lautstärke:** iOS ignoriert `audio.volume` (der Lautstärkeregler im Hero wirkt dort voraussichtlich nicht).
- **Autoplay/Nutzergeste:** Die Wiedergabe startet nur per Klick/Tap; iOS-Besonderheiten bei `play()` nach asynchronen Schritten sind nicht getestet.
- **`scrollbar-gutter: stable`:** Safari unterstützt es erst ab Version 18.2; davor nur ein kosmetischer Layoutunterschied (Scrollbalken kann an der Blase anliegen). `scrollbar-width: thin` wird nicht in allen Browsern unterstützt.
- **Smooth Scrolling (`scrollTo({behavior:'smooth'})`):** Verhalten und Dauer variieren je Browser; bei `prefers-reduced-motion` wird sofort gesprungen.
- **Media Session API:** Eingebunden, aber nur in Chrome betrachtet; Anzeige auf Sperrbildschirmen ungeprüft.
- **Tab-Wechsel:** Die Wiedergabe pausiert, wenn die Seite in den Hintergrund geht (`visibilitychange`); mobil kann das überraschen.
- **Hero und Demo-Sektion** sind zwei getrennte Player; sie pausieren sich gegenseitig (`telvo:audio-start`). Auf Geräten mit nur einem Audiokanal-Fokus (iOS) nicht verifiziert.
