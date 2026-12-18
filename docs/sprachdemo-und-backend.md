# Sprachdemo, Telefonie und KI-Berater – Machbarkeit und Schnittstellen

Status: **geplant / backendabhängig**. Nichts hiervon ist im Frontend implementiert. Das Frontend zeigt Sprachdemo und KI-Berater als „Geplant“.

## 1. Bausteine strikt trennen

| Baustein | Aufgabe | Ort |
|---|---|---|
| Realtime-/Voice-API | Sprach-zu-Sprache-Modell | Anbieter |
| WebRTC | Audio-Transport Browser ↔ Anbieter | Browser |
| SIP/Telefonie-Provider | Rufnummern, Anrufe ins Telefonnetz | Provider |
| Backend | Sessions, Mandanten, Rechte, Limits, Geschäftslogik | eigener Server |
| Function Calling | Aktionen (Termin, Rückruf, Wissen abfragen) | Modell → Backend |
| MCP (optional) | Anbindung externer Werkzeuge; **kein Ersatz** für die Voice-API | Backend |

## 2. Anbieter-Bewertung (Stand der Recherche)

Offizielle OpenAI-Seiten waren in dieser Sitzung **nicht lesbar** (Host nicht freigegeben). Die Angaben stammen aus Suchtreffern und sind **unverifiziert**.

- **OpenAI Realtime API**: Browser per WebRTC mit kurzlebigem Client-Secret, das der Server erzeugt. Offen: SIP-Einrichtung, EU-Datenresidenz, aktuelle Preise (zuletzt genannt ca. 32/64 USD je 1 Mio. Audio-Token Ein-/Ausgabe).
- **Gemini Live API**: kurzlebige Tokens (Vorschau), Bedingungen prüfen.
- **ElevenLabs Agents**: EU-Residenz nur im Enterprise-Tarif; Telefonie über Twilio/SIP, Details offen.
- **LiveKit Agents + SIP**: Open Source, selbst hostbar; mehr Betriebsaufwand, dafür Datenkontrolle.

**Empfehlung:** keine Vorfestlegung. Erst Prototyp hinter einer Adapterschicht (`VoiceProvider`), dann messen: Latenz, Deutsch-Qualität, Kosten pro Minute, Datenresidenz/AVV, SIP-Reife. Vor der Entscheidung die offiziellen Dokus prüfen (dafür `developers.openai.com` o. Ä. in der Sitzung freigeben lassen).

## 3. Pflichtanforderungen vor jeder Sprachdemo/Telefonie

- API-Schlüssel nur serverseitig, niemals im Frontend oder Repository.
- Session-Erzeugung nur serverseitig: kurzlebiges Token, feste Maximaldauer, Modell/Prompt serverseitig fixiert.
- Kosten- und Ratenlimits: pro IP, pro Mandant, global pro Tag; Budget-Abschaltung.
- Missbrauchsschutz: Bot-Schutz (z. B. Captcha), Origin-Prüfung, Sitzungs-Timeout, keine freie Zielnummer.
- Datenschutz: sichtbarer Hinweis „KI-Gespräch“, Einwilligung vor Mikrofon, Aufzeichnung nur mit Opt-in, Löschfristen, AVV mit Anbieter.
- Mandantentrennung: Wissen und Konfiguration strikt pro Mandant.

## 4. Schnittstelle Wizard/KI-Berater ↔ Backend (Entwurf)

Gemeinsames Datenmodell: `src/js/telvo-model.js`, Schema **v2** (`schemaVersion`).

- `POST /api/v1/onboarding` – Einrichtungspaket (multipart: `paket` ZIP, `konfiguration` JSON). Entspricht dem vorhandenen `onboarding.transport: 'endpoint'`. Server muss Typ, Größe, Anzahl und Dateiinhalt prüfen und Dateien isoliert pro Mandant speichern.
- `POST /api/v1/advisor/sessions` – Beratungssitzung anlegen (Modell v2 als Ausgangsstand).
- `POST /api/v1/advisor/sessions/{id}/messages` – Nutzereingabe; Antwort: Rückfrage **und/oder** `patch`.
- `patch` = Liste von `{ path, wert, grund }`, nur Pfade aus `PATCH_PATHS`. Das Frontend zeigt sie mit `reviewPatch`, wendet sie erst nach Bestätigung mit `applyPatch` an. **Kritische Pfade** (Eskalation, Aufzeichnung, Rufnummer) brauchen eine einzelne ausdrückliche Bestätigung.
- Das Modell darf nie direkt schreiben; es liefert nur Vorschläge.

Nicht simuliert: Rufnummernvergabe, Aktivierung, Integrationen, Stimmen. Die Übergabe an Telvo bleibt ein Kontaktprozess (E-Mail/Download), bis ein Backend existiert.
