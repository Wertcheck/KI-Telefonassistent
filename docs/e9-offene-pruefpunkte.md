# E-9: rechtlich offene Prüfpunkte (Stand 2026-12-19)

**Dies ist eine Prüfliste, keine Rechtsbewertung und keine Freigabe.** Es liegt keine Rechtsberatung vor (siehe `docs/assistant-handoff/OPEN_QUESTIONS.md`, E-9; `docs/plattform-architektur.md`, Abschnitt 11). Eine rechtliche Freigabe der Beispiel-Telefonate oder ihrer Veröffentlichung wird hier nicht behauptet. Die Punkte sind von einer fachkundigen Person (Rechtsanwalt/Datenschutzbeauftragte) zu klären.

## A. Kennzeichnung KI / synthetische Stimmen (Art. 50 KI-VO u. a.)
1. Gilt Art. 50 KI-VO (Transparenz bei Interaktion mit KI-Systemen, Kennzeichnung synthetischer Audioinhalte) für die **Website-Beispielaufnahmen** (Marketing, kein echter Anruf)? Ab welchem Datum und mit welchen Pflichten?
2. Reicht die jetzige Kennzeichnung? Aktuell: Hinweis unter dem Player („Inszeniertes Beispielgespräch mit KI-Stimmen: gestellte Situation, keine echten Personen“), Begrüßung nennt „digitalen Assistenten … einer KI“, Manifest-Text zur Kennzeichnung. Offen: Ort/Sichtbarkeit (auch vor dem Abspielen), maschinenlesbare Kennzeichnung der Audiodateien, Wortlaut.
3. Anforderungen an den **späteren Echtbetrieb** (Anrufer muss zu Beginn erfahren, dass er mit einer KI spricht) – die Beispielskripte sind nur Vorlage, keine Zusage.
4. Gilt für die Anruferstimme (synthetisch, fiktive Person) eine eigene Kennzeichnungspflicht (Deepfake-Regel), obwohl keine reale Person nachgebildet wird?

## B. Fiktive Inhalte, Marken, Wettbewerb (UWG)
5. Irreführungsrisiko (§ 5 UWG): Wirkt „Beispielgespräch“ wie echte Kundenreferenz? Reicht der Hinweis „gestellte Situation“?
6. Firmen-/Namensbezug: Verwendete Namen (z. B. „Müller Haustechnik“, „Doktor Beispiel“, „Kanzlei Beispiel“, „Beispiel-Shop“) und Orte sind fiktiv; Kollision mit realen Marken/Personen prüfen (Namensrecht, Markenrecht).
7. Heilmittel-/Rechtsdienstleistungs-Kontext: Praxis- und Kanzlei-Beispiele (Heilmittelwerbegesetz, RDG) – Darstellung „Assistent gibt keine Beratung“ rechtlich ausreichend?
8. Werbeaussagen im Gespräch (z. B. „meldet sich innerhalb von 30 Minuten“, Öffnungszeiten, Rückrufzeiten): als Beispielwerte kenntlich? Erwartungshaltung/Zusicherung durch Marketing?

## C. Datenschutz (DSGVO)
9. Keine echten Kundendaten verwendet (Skripte frei erfunden, „Beispiel“-Namen, Platzhalter-Rufnummern). Prüfen, ob die Platzhalter-Rufnummern (0151 234 567, 0152 888 777, 0160 345 678, 0176 123 456 7) in Echtnetzen vergeben sein könnten.
10. Auftragsverarbeitung/Drittlandtransfer: Die Audios wurden über OpenAI (Live-Sprachmodell, TTS) erzeugt. Vertrag/AVV, Datenverarbeitung durch den Anbieter (z. B. Speicherung/Training), Einstellungen des Kontos dokumentieren. Es wurden nur fiktive Texte übertragen.
11. Hosting der Audiodateien und Player: Einwilligung/Cookies beim Abspielen? Der Player lädt Audio erst nach Klick; Tracking prüfen, falls später Analytics ergänzt wird.
12. Diagnosedaten: `audio/.cache/` enthält Rohdaten der Sitzungen (nicht versioniert, lokal). Aufbewahrungs- und Löschfrist festlegen; kein API-Schlüssel enthalten (nachprüfen vor Weitergabe).

## D. Nutzung der erzeugten Audios (Lizenz/Nutzungsbedingungen)
13. Nutzungsbedingungen von OpenAI für KI-generierte Sprachausgabe: kommerzielle Nutzung auf der Website, Hinweis-/Offenlegungspflichten (Hinweis auf KI-Stimme), Einschränkungen.
14. Urheber-/Leistungsschutz an synthetischen Stimmen und generiertem Text (Rechteinhaber, Weitergabe an Kunden).

## E. Telefonie / Echtbetrieb (nur Ausblick, nicht Teil der Beispiele)
15. TKG/UWG: Aufzeichnung, Einwilligung, Rufnummernübermittlung, Outbound-Anrufe (§ 7 UWG).
16. Notfall-/Haftungshinweise (z. B. Handwerk „Notfall“, Praxis): Haftungsausschluss, keine Notfallbewertung durch KI, Fallback auf Menschen.
17. Aufbewahrung von Gesprächsdaten, Betroffenenrechte, Löschkonzept.

## Vorschlag zum Vorgehen (nicht umgesetzt)
- Kurzgutachten zu A.1–A.4 und B.5–B.7 vor Veröffentlichung der Beispielgespräche; C.10 und D.13 vor jeder weiteren Produktion.
- Bis dahin: Manifest-Status bleibt `technisch-geprueft`; kein Wechsel auf `freigegeben` ohne dokumentierte Hörprüfung und rechtliche Rückmeldung.
