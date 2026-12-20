# V2-Beispieldialoge: Übernahme, Feldzuordnung und Neuaufnahme-Plan

Stand: 2026-12-19. Status: **lokal übernommen, nicht aufgenommen, nicht veröffentlicht.** Die veröffentlichten MP3 und das Manifest enthalten weiterhin ausschließlich die V1-Gespräche.

## 1. Quelle und Ablage

| Pfad | Inhalt |
|---|---|
| `audio/scripts-v2/original/<id>.json` | Byte-genaue Originale aus `telvo_dialoge_v2.zip` (fünf JSON-Dateien, keine weiteren Dateien in der ZIP) |
| `audio/scripts-v2/<id>.json` | Arbeitsfassung für die Pipeline: Inhalt identisch zum Original, **einzige Änderung:** die Regex-Maskierung in `pruefung` (siehe 3.) |
| `audio/scripts-v2/SHA256SUMS.txt` | SHA-256 der ZIP und der fünf Originale (ein Test prüft sie) |
| `audio/scripts/` | V1, unverändert; entspricht den veröffentlichten Aufnahmen |

## 2. Datenmodell: V2 ↔ bestehendes Schema

V2 verwendet **dasselbe Schema** wie V1 – es war keine Konvertierung und keine Schemaerweiterung nötig. Ein Test vergleicht die Top-Level-Felder je Branche.

| V2-Feld | Projekt-Feld / Verwendung |
|---|---|
| `id`, `label`, `firma` | wie V1; Branchenreihenfolge/Beschriftung der Website unverändert |
| `caller.voice`, `caller.stil` | TTS-Stimme/Stil des Anrufers (in allen fünf Branchen identisch zu V1 → TTS-Cache nutzbar) |
| `assistant.begruessung` | Soll-Begrüßung = Live-Anweisung und erster Beitrag (`turns[0]`) |
| `assistant.wissen[]`, `ablauf[]`, `hinweise` | `buildInstructions()` → Live-Anweisung (Branchenwissen, Ablauf, Grenzen) |
| `ergebnis.titel/felder/naechster` | Ergebniskarte der Demo-Sektion |
| `pruefung.erforderlich/verboten` | `validateTake()` (Inhaltsabdeckung, verbotene Aussagen) |
| `turns[].who/text` | Sollskript; Anruferzeilen → TTS (wörtlich), Assistentenzeilen = **Referenz** (der Live-Assistent formuliert selbst, der tatsächlich gesprochene Text steht danach im Manifest) |
| `turns[].unterbricht.nachMs` | Anrufer fällt dem Assistenten nach X ms ins Wort (live.mjs) |

Neu gegenüber V1 ist nur der **Inhalt**: mehr Beiträge, Nachbereitung per E-Mail/WhatsApp, Feedback-Link, erweiterte `wissen`/`ablauf`/`hinweise`.

Zusätzlich neu im **Manifest** (ab der nächsten Produktion, optional und abwärtskompatibel): `gespraeche.<id>.skript = { quelle, version: 'v1'|'v2', sha256 }`. Bestehende Einträge haben das Feld nicht und gelten als V1.

## 3. Befund im V2-Material: doppelt maskierte Regex

In `pruefung` stehen Muster wie `null\\\\s+eins` (nach JSON-Dekodierung `null\\s+eins`, d. h. „Backslash, dann s“). Das Muster würde nie eine Rufnummer treffen (V1: `null\\s+eins` → `\s`). In der Arbeitsfassung wurde dies korrigiert (5 Muster in Handwerk, Immobilien, Kanzlei); das Original bleibt unverändert. Ein Test belegt, dass außerhalb `pruefung` nichts abweicht.

Weitere, **redaktionell zu entscheidende** Lücken der Prüfregeln (Regeln bewusst nicht eigenmächtig geändert; sie wirken nur als Warnung, die Abdeckung bleibt ≥ 75 %):
- Handwerk, Immobilien: `einverstanden|ja, gerne|ja bitte` wird auf den Assistententext angewandt, ist aber eine Anrufer-Äußerung.
- Kanzlei: `Feedback|bewerten|Verbesserungsvorschlag` – V2 sagt „Bewertung“ (trifft keines der Muster).
- Praxis: `Kontrolle` kommt im Assistententext nicht vor (nur der Anrufer sagt es).

## 4. Unterschiede V1 → V2 (fachlich)

Zahlen: Beiträge V1 → V2; wörtlich übereinstimmende Anruferzeilen; wörtlich übereinstimmende Assistentenzeilen (gegen die tatsächlich aufgenommenen V1-Texte).

| Branche | Beiträge | Anruferzeilen gleich | Assistentenzeilen gleich | Wesentliche fachliche Änderung |
|---|---|---|---|---|
| Praxis | 19 → 23 | 3 von 11 | 0 von 12 | Akut-Abfrage mit Hinweis 116 117/112 und Abgrenzung (keine medizinische Einschätzung); Öffnungszeiten-Rückfrage; **E-Mail** mit Anfrageübersicht und freiwilligem Feedback-Link, Adresse wird bestätigt; Praxisteam bestätigt Termin; **keine Unterbrechung mehr** |
| Kanzlei | 17 → 21 | 3 von 10 | 0 von 11 | Transparenz zu KI/Rechtsberatung, Einwilligung zur Aufnahme; „eilig“-Markierung; Kostenfrage an den Anwalt übergeben; **neutrale E-Mail** (Eingangsbestätigung, Unterlagenliste) + Feedback-Hinweis ohne Falldetails; **keine Unterbrechung mehr** |
| Immobilien | 17 → 19 | 3 von 9 | 1 von 10 | Inserat-Daten (74 m², 920 €, Südbalkon, frei ab 1. Februar); Hund → Vermieterabsprache, keine Zusage; **WhatsApp mit ausdrücklicher Einwilligung** (Formular, Besichtigungsübersicht), Feedback-Link; Einkommensnachweis zur Besichtigung; **keine Unterbrechung mehr** |
| Handwerk | 15 → 17 | 1 von 8 | 1 von 9 | Gefahrenlage zuerst (Haupthahn, Strom-/Schalter-Warnung); Kostenfrage an Techniker; Rückruf in 30 Minuten ohne feste Ankunftszeit; **WhatsApp mit Einwilligung** + Feedback-Link; Abschlusszusammenfassung; Unterbrechung bleibt (Anrufer, nach 5,6 s), Text neu |
| Online-Shop | 15 → 15 | 1 von 7 | 1 von 8 | Bestellnummer „B K 1234“ wiederholt; keine Behauptung, Bestelldaten geprüft zu haben; Rücksendung offen; E-Mail-Bestätigung + Feedback-Link; Kundenservice in zwei Werktagen; Unterbrechung bleibt (nach 8,4 s) |

Querschnitt V2: durchgehend **Nachbereitung per E-Mail/WhatsApp mit Einwilligung** und **freiwilliger Feedback-Link nur für den Telefonservice**; Aussagen zu Terminen/Preisen/Zusagen bleiben ausgeschlossen. **Rechtlicher Prüfbedarf (E-9 und neu: Einwilligung WhatsApp/E-Mail, Feedback-Link) besteht weiterhin und ist keine Freigabe** – siehe `docs/e9-offene-pruefpunkte.md`.

## 5. Notwendige Neuaufnahmen

**Alle fünf Gespräche müssen vollständig neu aufgenommen werden.** Kein einziger V2-Assistentenbeitrag ist durch eine V1-Aufnahme gedeckt (0–1 wörtlich gleiche Zeile je Branche); Zeitmarken, Wellenform, Dauer, Lautheit und `sha256` ändern sich zwangsläufig. Teil-Aufnahmen sind nicht sinnvoll (Live-Gespräch ist ein zusammenhängender Take, Zeitmarken entstehen erst bei der Aufnahme).

| Branche | Beiträge | Anrufer-TTS neu / aus Cache | Zeitmarken neu | Geschätzte Live-Zeit/Take |
|---|---|---|---|---|
| Praxis | 23 | 8 neu / 3 gecacht (344 Zeichen neu) | alle 23 | ≈ 193 s |
| Kanzlei | 21 | 7 / 3 (331) | alle 21 | ≈ 176 s |
| Immobilien | 19 | 6 / 3 (236) | alle 19 | ≈ 170 s |
| Handwerk | 17 | 7 / 1 (354) | alle 17 | ≈ 187 s |
| Online-Shop | 15 | 6 / 1 (349) | alle 15 | ≈ 140 s |

Kostenvorschau ohne Netz (`node scripts/audio-build.mjs --scripts v2`): ≈ 0,78 USD für einen Take je Branche (Obergrenze nach der bekannten Preisseite; Wiederholungen für verworfene Takes kämen hinzu). Nicht ausgeführt, Freigabe ausstehend.

## 6. Technische Vorbereitung (umgesetzt, nicht ausgeführt)

- `scripts/audio-build.mjs --scripts v2` lädt `audio/scripts-v2`. Ohne die Option bleibt alles wie bisher (V1).
- V2-Läufe verwenden einen **eigenen Cache** (`audio/.cache/prod-v2`, `fake-v2`) und eine **eigene Ausgabe** (`audio/.cache/v2-out`). Der Für V2 sind nur Cache-Ordner `prod-v2`, `fake-v2` oder `v2*` erlaubt (alle anderen, auch `prod*`/`real`, werden abgelehnt).
- Jeder Take speichert `skriptSha256`; wiederverwendete Takes (`--reuse`, `--from-cache`) mit abweichender oder fehlender Skriptfassung werden abgelehnt.
- Das Manifest-Feld `skript` hält Quelle, Version und SHA-256 fest.
- Schreiben nach `public/audio` ist für V2 gesperrt, solange `TELVO_PUBLISH_V2=1` fehlt; echte Erzeugung braucht weiterhin `TELVO_ALLOW_REAL_AUDIO=1`.
- `site.config.mjs`: V2-Skript (Ergebniskarte, Skript-Fallback) und Aufnahme werden **nur** verwendet, wenn der Manifest-Eintrag `skript.version: 'v2'` und den passenden SHA-256 der V2-Datei ausweist. Sonst gilt V1; passt ein V2-Eintrag nicht zur Datei, wird die Aufnahme nicht eingebunden.

### Ablauf der späteren Integration (nach gesonderter Freigabe)
1. Freigabe für die Produktion (Budget, Takes) durch den Auftraggeber.
2. `TELVO_ALLOW_REAL_AUDIO=1 node scripts/audio-build.mjs --scripts v2 --real …` → Ausgabe in `audio/.cache/v2-out` (Manifest mit `skript.version: 'v2'`, echten Zeitmarken, Peaks, Dauer).
3. Hörprüfung und Prüfbericht; erst dann MP3 + Manifest **gemeinsam** nach `public/audio` übernehmen (`TELVO_PUBLISH_V2=1` (kein anderer Weg; die Einbindung prüft den Skript-Hash)) – nie einzelne Gespräche gemischt aus V1/V2 ohne Eintrag `skript`.
4. Build: Hero-Chat, Demo-Sektion und Ergebniskarte lesen dieselben Manifestdaten; die Tests (`server/test/v2-dialoge.test.mjs`, Hero-/Demo-QA) laufen gegen die neue Datenbasis.

## 7. Offene Punkte
- Redaktionell: die vier Prüfregel-Lücken (3.).
- Rechtlich: E-Mail-/WhatsApp-Einwilligung, Feedback-Link, E-9 (keine Freigabe durch diese Arbeit).
- Nach der Aufnahme: Qualitätsprüfung (Übergänge, Unterbrechungen: Praxis/Kanzlei/Immobilien haben in V2 keine; Handwerk und Online-Shop je eine).

## 8. Prüfsummen
- `SHA256SUMS.txt` sichert die **Bytes** der Originale (`.gitattributes`: `audio/scripts-v2/** -text`, damit Git die Zeilenenden nicht verändert).
- `manifest.gespraeche.<id>.skript.sha256` und die Prüfung in `site.config.mjs`/`audio-build.mjs` verwenden den Hash des **kanonisierten JSON** (zeilenenden- und einrückungsunabhängig).
- Merge-Regel: Ein V2-Lauf übernimmt aus einem vorhandenen Ausgabe-Manifest nur V2-Einträge (und umgekehrt) – V1/V2 werden nie in einem Manifest gemischt.

## 9. Produktionsplan und Kostenschätzung (Stand 2026-12-19, nichts ausgeführt)

**Trockenlauf/Schätzung (ohne Netz):** `node scripts/audio-build.mjs --scripts v2 --takes 1 --max-takes N`

| Szenario | Live-Sitzungen | Geschätzte Kosten (Obergrenze nach Preisseite) |
|---|---|---|
| 1 Take je Branche, alle gültig | 5 | 0,78 USD |
| bis zu 2 Takes je Branche | 5–10 | 1,51 USD |
| bis zu 3 Takes je Branche | 5–15 | 2,23 USD |

Grundlage: GPT-Live 0,05 USD/Min. aktiv, Anruferzeilen per TTS (1.614 neue Zeichen, 45 Zeilen insgesamt, Rest aus dem Cache; TTS-Anteil unter 0,10 USD). Zum Vergleich: V1 kostete real ca. 1,9 USD inklusive eines Handwerk-Retakes und der Smoke-Tests. Verbindlich ist die OpenAI-Abrechnung. Das bestehende Limit von 5 USD bleibt als harte Grenze im Build (`--max-usd`).

**Pipeline-Probelauf ohne Kosten:** V2 mit Testadaptern (`--scripts v2 --fake`, in WSL wegen ffmpeg, ohne Schlüssel und Netz) lief für alle fünf Gespräche durch: Zeitmarken, Wellenform, Lautheit (≈ −16,4 LUFS) und Prüfung funktionieren, Manifest mit `skript.version: v2`; Ausgabe nur in `audio/.cache/v2-out` (nicht im Repo). Die Testtöne sind keine Aufnahme und dürfen nie ausgeliefert werden. Erwartete Dauer der echten Gespräche: etwa 2–3 Minuten je Branche.

**Vorschlag für die Produktion (nach Freigabe):**
1. `TELVO_ALLOW_REAL_AUDIO=1 node scripts/audio-build.mjs --scripts v2 --real --takes 1 --max-takes 2 --max-usd 2` (alle fünf, höchstens ein Zusatz-Take bei Prüfungsfehlern; Obergrenze 1,51 USD).
2. Ergebnis in `audio/.cache/v2-out` hören und prüfen; Takes verwerfen oder einzeln nachproduzieren (`--only`).
3. Erst nach Hörprüfung MP3 und Manifest gemeinsam nach `public/audio` übernehmen (`TELVO_PUBLISH_V2=1`), Tests und Browser-QA, danach Commit/Deployment mit eigener Freigabe.

**Zu entscheiden vor dem Start:** Budget (Empfehlung: 2 USD), Takes je Branche, ob die vier Prüfregel-Lücken (Abschnitt 3) vorher angepasst werden, ob die V1-Aufnahmen bis zur Freigabe online bleiben (Standard: ja).
