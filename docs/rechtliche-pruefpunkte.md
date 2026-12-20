# Rechtliche und datenschutzrechtliche Prüfpunkte (Stand 2026-12-20)

**Status: rechtlich ungeprüft.** Diese Liste ist eine Arbeitsliste für die Fachprüfung (Rechtsanwalt/Datenschutzbeauftragter). Sie enthält keine Rechtsberatung und keine Freigabe. Weder die Website noch das Portal dürfen als rechtlich geprüft bezeichnet werden. Texte (Impressum, Datenschutz, AGB) sind Entwürfe mit Platzhaltern.

| Nr. | Thema | Anforderung / Prüffrage | Umsetzungsstand im Code | Verantwortlich |
|-----|-------|-------------------------|-------------------------|----------------|
| R1 | Impressum (§ 5 DDG) | Vollständige Anbieterangaben, Vertretungsberechtigte, Register, USt-IdNr., Kontakt | Seite vorhanden, `site.config.mjs company.*` leer; Release-Check scheitert absichtlich | Inhaber liefert Daten, Jurist prüft |
| R2 | Datenschutzerklärung (Art. 13/14 DSGVO) | Verantwortlicher, Zwecke, Rechtsgrundlagen, Empfänger, Drittlandtransfer, Speicherdauern, Betroffenenrechte; getrennt für Website, Portal, Telefonie | Entwurfsseite vorhanden; Portal-/Telefonie-Teil nicht vollständig | Jurist/DSB |
| R3 | AGB / Vertragsschluss | Vertragsinhalt, Widerrufsrecht (B2B/B2C?), Laufzeit, Kündigung, Haftung, Preisangaben (netto/brutto), Button-Lösung bei Zahlungspflicht | Entwurfsseite; Tarifwahl derzeit nur Vormerkung, kein Vertragsschluss im System | Jurist |
| R4 | Auftragsverarbeitung (Art. 28) | AVV mit Kunden (Telvo als Auftragsverarbeiter für Anrufe), Unterauftragsverarbeiter (Telefonie, KI-Modell, Hosting, E-Mail, Zahlung) | nicht vorhanden | Jurist |
| R5 | Verarbeitungsverzeichnis, DSFA | Art. 30; DSFA für KI-Sprachverarbeitung prüfen | nicht vorhanden | DSB |
| R6 | Aufzeichnung / Mithören von Telefonaten | Einwilligung/Hinweis, § 201 StGB, TKG; Konfig `verhalten.aufzeichnung` existiert, Aufzeichnung ist nicht implementiert | Standard `false` | Jurist |
| R7 | KI-Transparenz | Hinweis, dass Anrufende mit einer KI sprechen (EU-KI-Verordnung Art. 50, ab 2026 anwendbar prüfen), Begrüßungstext | Begrüßungsvorlagen sollten Hinweis enthalten – **prüfen** | Jurist |
| R8 | Sensible Branchen | Praxis (Gesundheitsdaten Art. 9), Kanzlei (Berufsgeheimnis § 203 StGB), Mandantenvertraulichkeit; ggf. Ausschluss/Auflagen | Keine technischen Sonderregeln; nur Hinweise | Jurist/DSB |
| R9 | Löschkonzept, Aufbewahrung | Fristen für Anrufdaten, Audit-Log, Konto nach Kündigung, E-Mail-Ausgang; Löschung auf Anfrage (Art. 17) | `deletion_requested_at` (Spalte), Rückruf-Daten 24 h; kein automatisches Löschen | Jurist/DSB + Entwicklung |
| R10 | Cookies/Tracking (TTDSG/TDDDG § 25) | Website: nur technisch notwendige Speicherung (Hero-Entwurf/Wizard-Entwurf im Browser), kein Tracking. Portal: Sitzungscookie (notwendig) | kein Tracking, keine Drittanbieter-Skripte | Jurist bestätigt |
| R11 | Marketing-E-Mail (§ 7 UWG, Art. 6/7 DSGVO) | Nur mit Einwilligung (Double-Opt-In), Abmeldelink, Nachweis | Double-Opt-In und Nachweis umgesetzt; keine Kampagnen | Jurist |
| R12 | Transaktionsmails | Abgrenzung zu Werbung, Pflichtangaben im E-Mail-Footer (Impressum) | Texte ohne Footer; Footer-Angaben fehlen bis Firmendaten vorliegen | Jurist |
| R13 | Zahlungsabwicklung | PSD2/Anbieterverträge, Rechnungsstellung (UStG), Preisangabenverordnung, keine Kartendaten im System | kein Anbieter; nur Vormerkung | Inhaber/Steuerberater |
| R14 | Beispielgespräche | Kennzeichnung als KI-generierte Beispiele, keine realen Personen/Firmen | Kennzeichnung auf der Website vorhanden; nicht rechtlich geprüft | Jurist |
| R15 | Drittlandtransfer | KI-Modell/Telefonie-Anbieter außerhalb EU? Standardvertragsklauseln, Transfer Impact Assessment | Provider noch nicht ausgewählt/angebunden | DSB |
| R16 | Barrierefreiheit | BFSG ab 28.06.2025 (E-Commerce/Dienstleistungen für Verbraucher) prüfen; Website folgt WCAG-orientierten Maßnahmen, nicht zertifiziert | teilweise (Kontrast, Fokus, Tastatur) | Inhaber/Jurist |
| R17 | Aufbewahrung Einwilligungsnachweise | Text-Version, Zeitpunkt, Quelle werden gespeichert | umgesetzt (`consents`, `marketing_consents`, `users.terms_*`) | – |
| R18 | Sicherheitskonzept (Art. 32) | TOM-Dokumentation, externe Sicherheitsprüfung/Penetrationstest | interne unabhängige Prüfung durchgeführt (siehe Abschlussbericht), kein externer Test | Inhaber beauftragt |
