# Telvo Redesign – Vorher-Screenshots (Stand 4e9dc4d, Online-Demo)

Quelle: https://wertcheck.github.io/KI-Telefonassistent/ (Website + /portal/), API telvo-preview-api (Demo-Konto mit Testdaten).
Viewports: `-mobile` 390x844 (Touch), `-tablet` 768x1024, `-desktop` 1440x900. Seiten als Full-Page, Overlays/Dialoge als Viewport-Aufnahme.
Nur Beobachtungen, keine Bewertung/Empfehlung.

## website/ (47 Dateien)
- index-{vp}: Beige/Creme-Sektionshintergründe im Wechsel mit Weiß; viele umrahmte Karten (Regeln, Branchen, Pakete, Integrationen); FAQ als Linienliste.
- index-mobilmenue-{mobile,tablet}: geöffnetes Mobilmenü. index-assist-widget-{vp}, index-assist-widget-antwort-{vp}: Widget leer/mit Antwort; cremefarbene Hinweisfläche, runde Chips.
- einrichtung-schritt1..6-{vp}: Wizard; Schritte formularlastig, Eingabefelder und Auswahlkarten mit Rahmen, Creme-Panel um den Formularbereich.
- kontakt-, impressum-, datenschutz-, agb-, avv-, ki-und-aufzeichnung-{vp}: Textseiten auf Creme-Grund, kontakt mit Formularkarte.

## portal/ (58 Dateien)
- 01-login, 01b-passwort-vergessen, 02-registrierung, 03-2fa-einrichtung, 03b-recovery-codes: einzelne zentrierte Formularkarte auf Beige; Demo-Banner dunkel/gelb oben.
- 04-uebersicht: Beige Seitengrund, 2-spaltiges Raster aus 7 umrahmten Karten mit viel Leerraum in kurzen Karten; dunkelgrüne Sidebar.
- 05-einrichtung-cockpit: Karten je Schritt, Warn-Icons gelb, Fortschrittsbalken beige.
- 06-assistent-konfiguration: sehr lang (mobil ca. 7400 px), je Abschnitt eine Karte mit vielen Formularfeldern/Rahmen (Excel-/Formularanmutung).
- 07-tarif, 08-telefonie, 09-anrufe-leer, 10-team, 11-konto-sicherheit: Karte-in-Karte-Muster, Tabellen-/Listenzeilen mit Trennlinien, Aktivitätsprotokoll und Konto-löschen als weitere Karten.
- 12a/12b/12c-assist-*: Telvo Assist im Portal (offen, Vorschlag, Übernehmen-Bestätigung); Vorschlagskarte mit eingebetteten Vorher/Nachher-Boxen (beige/grün) in Panel mit Rahmen.
- 13-mehr-menue-mobile: Bottom-Sheet "Weitere Bereiche". 14-konto-loeschen-dialog-{vp}: Bestätigungsdialog. 16-assistent-veroeffentlichen-{vp}: Veröffentlichen-Dialog.
- 15-team-einladen-{vp}: Einladen ist ein Inline-Formular (kein Dialog), Aufnahme zeigt Team-Seite.
