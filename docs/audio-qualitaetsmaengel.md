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
