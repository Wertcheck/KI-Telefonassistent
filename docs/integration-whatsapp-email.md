# WhatsApp- und E-Mail-Integration – Evaluation

Status: **Konzept / backendabhängig**. Quellen: Suchtreffer auf offizielle Meta-Dokumentation (nicht vollständig gelesen). Preise, Länderregeln und aktuelle Limits vor Umsetzung in der offiziellen Doku prüfen.

## WhatsApp
- Nur die **offizielle WhatsApp Business Platform (Cloud API)**. Keine inoffiziellen Bibliotheken oder Web-Automation.
- **Opt-in** des Empfängers ist Voraussetzung. Er wird im Gespräch eingeholt und protokolliert (Zeitpunkt, Wortlaut, Nummer).
- **24-Stunden-Fenster:** Schreibt der Kunde zuerst oder ruft an und stimmt zu, gelten Servicenachrichten nur im offenen Fenster. Außerhalb sind nur **freigegebene Vorlagen** (Templates) erlaubt. Eine Anruf-Nachbereitung braucht daher meist eine Template-Nachricht mit Formularlink.
- **Formulare:** entweder WhatsApp Flows (nur im Servicefenster, laut Doku) oder ein **sicherer Link** auf einen eigenen Formularservice. Für sensible Daten ist der Link vorzuziehen.
- **Webhooks:** Statusrückmeldungen (gesendet, zugestellt, gelesen, fehlgeschlagen) und Template-Statusänderungen. Zustellung nie aus der Sende-Antwort ableiten.
- Mandantentrennung: eigene WhatsApp-Business-Konten bzw. Nummern pro Kunde, Zugangsdaten nur serverseitig, verschlüsselt.
- Anbieter: direkt Meta Cloud API oder ein offizieller Business Solution Provider (z. B. 360dialog, Twilio). Entscheidung nach Preis, Support, EU-Datenverarbeitung.

## E-Mail
- Transaktionsmail-Dienst mit EU-Region (z. B. Postmark, Mailjet, Amazon SES EU, Brevo), SPF/DKIM/DMARC pro Absenderdomain.
- Individuelle Vorlagen mit Platzhaltern, Text und HTML.
- Dokumente nie als Anhang mit sensiblen Daten, sondern **signierter Link mit Ablaufzeit** und Einmalnutzung.
- Versandstatus per Webhook (zugestellt, Bounce, Beschwerde), Wiederholversuche mit Backoff, Fehler im Audit-Log.

## Sicherheit und Datenschutz
- Keine API-Schlüssel im Frontend. Alle Aufrufe serverseitig.
- Formularlinks: zufälliges Token (mind. 128 Bit), Ablauf (z. B. 24–72 h), an Vorgang und Mandant gebunden, Rate-Limit, kein Indexieren.
- TLS überall, Daten at rest verschlüsselt, Löschfristen pro Feldtyp.
- AVV mit allen Anbietern, Verzeichnis der Verarbeitungstätigkeiten, Datenschutzfolgenabschätzung bei Gesundheits- und Rechtsdaten.
- Keine automatische Rechnungsstellung oder rechtlich relevante Dokumente ohne manuelle Freigabe.
- Sensible Angaben nicht in WhatsApp-Text oder Mailbetreff.

## Reihenfolge (Vorschlag)
1. Formularservice und signierte Links.
2. E-Mail-Versand mit Status.
3. WhatsApp-Templates und Opt-in.
4. Rückübermittlung an CRM/Branchensoftware.
