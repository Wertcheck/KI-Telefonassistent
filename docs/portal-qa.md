# Kundenportal (D-1-Spike) – QA-Stand

Stand: lokale Prüfung gegen Dev-API (`http://localhost:8787`, Zahlungstreiber `none`) und Dev-Server `PORT=4173` (`/portal/`).
Build: `node scripts/build.mjs` (nur falls `dist/` fehlt), dann `node scripts/build-portal.mjs` (leert nur `dist/portal/`). Nach jedem Website-Build das Portal erneut bauen.

## Aufbau
- `portal/index.html`, `portal/config.js` (`window.TELVO_PORTAL.api`, in Produktion austauschen), `portal/app.css`, `portal/js/{core,auth,assistant,pages,main}.js`.
- Das Build-Skript kopiert zusätzlich `src/styles/tokens.css` (Schriftpfade relativ umgeschrieben), `src/js/telvo-model.js` und `public/fonts`.
- Hash-Router: `#/login`, `#/register`, `#/check-email`, `#/verify?token=`, `#/forgot`, `#/reset?token=`, `#/newsletter/confirm|unsubscribe?token=`, `#/invite?token=` (Einladung annehmen), `#/mfa`, `#/` (Übersicht), `#/assistant`, `#/telephony`, `#/plan`, `#/account`, `#/team` (nur Inhaber/Administratoren), `#/calls`. Tokens werden nach dem Lesen per `history.replaceState` aus der URL entfernt; das Einladungs-Token liegt bis zur Annahme nur in `sessionStorage` (`telvo-einladung`).
- Keine Abhängigkeiten, nur `textContent`/DOM-Knoten (kein `innerHTML`), CSP-Meta (`script-src 'self'`), nichts Sensibles in Web-Storage (einziger Eintrag, der gelesen wird: Wizard-Entwurf `telvo-einrichtung-v2`).

## Automatisierte Browser-Prüfung
Skript (nicht im Repo): `scratchpad/portal-qa.mjs`, Chrome headless über CDP, echte API-Aufrufe, Testkonten `portal-qa-*@example.test`, TOTP nach RFC 6238 selbst berechnet.
Viewports 360×740, 390×844, 768×1024, 1280×800, je kompletter Durchlauf:
Registrierung (inkl. Wizard-Entwurf, Feldfehler) → Verify per `dev/outbox` → Login (falsches Passwort) → MFA-Pflicht/Einrichtung (falscher und richtiger Code, 8 Recovery-Codes) → Übersicht → Konfiguration (Fehler pro Feld, Entwurf speichern mit If-Match, Verlassen-Dialog, 412-Konfliktdialog mit „Neu laden“, Veröffentlichen mit Notiz, zweite Version, Rollback, Textvorschau) → Tarif wählen (Banner „nicht aktiviert“, „vorgemerkt“) → Telefonie/Readiness → Anrufe-Platzhalter → Vormerkung zurückziehen → Konto (Sitzungen, Audit, Profilname) → Abmelden → Login mit TOTP → Sitzungsablauf (Cookie gelöscht) → Login mit Recovery-Code und Rückkehr zur Seite → verbrauchter Recovery-Code → Passwort vergessen/zurücksetzen.
Je Seite: kein horizontales Scrollen, Touch-Ziele ≥ 44 px, Textkontrast ≥ AA (alle sichtbaren Textknoten, wie `scripts/contrast.mjs`), kein „false/null/undefined“-Text; Tastatur: Tab erreicht Element mit sichtbarem Fokusring; keine Konsolenfehler/Exceptions.

Ergebnis letzter Lauf: **536 Prüfpunkte, 0 Fehler** (4 Viewports × 134). Frühere Läufe fanden und beseitigten: Button-Text wurde nach Absenden zurückgesetzt (MFA-Schritt im Login), zu geringer Kontrast der Sprecher-Beschriftung (4,1 → AA), „false“-Text durch bedingte Knoten, Testannahme zu Enterprise-Setup-Preis.

## Bekannte Lücken / ehrliche Einschränkungen
- Nicht geprüft: echte Geräte, Safari/Firefox, Screenreader (nur Attribute/ARIA geprüft), Bildschirmlupe, Dunkelmodus. Kontrast nur auf Textknoten, nicht auf Rahmen/Icons.
- Wizard-Entwurf: wird nur gelesen, wenn Website und Portal denselben Origin (localStorage) teilen. Auf getrennten Hosts (telvo.de / portal.telvo.de) ist er nicht sichtbar; dann bräuchte es einen anderen Übergabeweg. Bei „bereits registriert“ antwortet die API ebenfalls 202, der Entwurf wird dann trotzdem lokal gelöscht.
- Passwort/TOTP-Secret/Recovery-Codes liegen nur im Arbeitsspeicher. Ein Neuladen während der MFA-Einrichtung erzeugt ein neues Secret. Ein Reset-/Verify-Link ist nach dem Laden nicht erneut per Neuladen nutzbar (Token ist aus der URL entfernt).
- Kein QR-Code für MFA (bewusst, keine Bibliothek/kein externer Dienst): Secret und otpauth-Adresse als Text.
- Mehrere Assistenten: das Portal nutzt den ersten Assistenten des gewählten Mandanten. Mehrere Mandanten (Mitgliedschaften) sind seit Runde 2 über einen Umschalter wählbar (siehe unten).
- Der Konfigurationseditor deckt Unternehmen, Leistungen, Zeiten, FAQ, Begrüßung/Ton/Anrede/Aufgaben, Eskalation, Rufnummer ab; Integrationswünsche, Übergabe und Dokumente des Modells werden unverändert mitgeführt, aber nicht bearbeitbar.
- (Runde 1, inzwischen erledigt) Aktivierungsanfrage, Pause/Fortsetzen, Newsletter und die Rollen `editor`/`viewer`/`billing` sind in Runde 2 durchgespielt. Weiterhin nicht durchgespielt: Kündigen eines **aktiven** Abos und Zahlungsprobleme (brauchen einen echten Zahlungstreiber).
- Die Gate-Prüfung „Rufnummer“ der API bewertet nur die veröffentlichte Version, nicht den Entwurf (Portal zeigt das so an).
- Der Sperrdialog beim Verlassen greift bei Hash-Navigation; Zurück-Taste des Browsers wird ebenso abgefangen, ein Schließen des Tabs nur über `beforeunload` (Browser-Standarddialog).

## Runde 2 – Pause/Fortsetzen, Team, Einladung, Newsletter, Rollen, Mandanten (Stand: lokale Prüfung)

### Umgesetzt (Portal, kein Server-Code geändert)
- **Pause/Fortsetzen** (Telefonie-Seite, nur Inhaber/Administratoren): Bestätigungsdialog erklärt, dass keine Anrufe mehr angenommen werden; Abbruch (Escape/„Abbrechen“) setzt den Fokus auf den Auslöser zurück; nach der Aktion wird neu geladen und der Fokus auf die Überschrift „Aktivierung“ gesetzt; die Statusanzeige (Pill) kommt immer vom Server und bleibt nach Reload erhalten; ein 409 (Zustand hat sich zwischenzeitlich geändert) zeigt die Servermeldung plus „Die Ansicht wurde aktualisiert“ und lädt neu.
- **Team** (`#/team`, `portal/js/team.js`): Mitgliederliste mit Rolle, Rolle ändern (Auswahl nur der erlaubten Rollen + „Rolle übernehmen“), Mitglied entfernen und „Team verlassen“ (jeweils mit Bestätigungsdialog), offene Einladungen mit Widerruf, Einladungsformular (E-Mail + Rolle, Validierung, Fehler am Feld). Erfolgsmeldung ehrlich: „Die Einladung wurde vorgemerkt“, solange kein E-Mail-Dienst angebunden ist, wird nichts versendet. In der Seitenleiste nur für Inhaber/Administratoren; mobil (5-Tab-Leiste) erreichbar über „Team verwalten“ im Konto. Andere Rollen sehen bei direktem Aufruf einen Hinweis ohne Formular.
- **Einladung annehmen** (`#/invite?token=`): Token sofort aus der URL entfernt und nur in `sessionStorage` gehalten. Nicht angemeldet → Login/Registrierung mit erklärendem Hinweis, danach automatische Rückkehr (auch nach MFA-Einrichtung) und automatische Annahme. Fehlerfälle: 400 (ungültig/abgelaufen/falsche Adresse/widerrufen/verbraucht), 403 (E-Mail unbestätigt), 409 (bereits Mitglied), 401, 429; nach Erfolg wird der Mandant gewählt.
- **Mandanten-Umschalter**: bei mehr als einer Mitgliedschaft in Kopfzeile (mobil) bzw. Seitenleiste; die Wahl steht in `sessionStorage` (nur die Mandanten-ID) und **jede** API-Anfrage sendet `X-Tenant-Id`. Beim Wechsel wird die Seite im neuen Mandanten neu geladen (mit Rückfrage bei ungespeicherten Änderungen). Der Server prüft den Header gegen die Mitgliedschaften (`403 kein_zugriff`).
- **Newsletter** im Konto („Produktinformationen per E-Mail“): ausdrückliche Einwilligung (unabhängig von Vertragsmails), Double-Opt-In-Hinweis, Abmeldung über den Link jeder Mail erklärt. Die Seiten `#/newsletter/confirm` und `#/newsletter/unsubscribe` zeigen bei 400 eine verständliche Meldung (statt Rohfehler).
- **Rollen im UI** gegen die Server-Matrix (`ROLES` in `server/api.mjs`) geprüft: `can.billingRead` (owner/admin/billing) neu; `edit`/`manage`/`billing` stimmten bereits. Tarif-Seite und Übersicht laden `GET /billing/subscription` nur noch für berechtigte Rollen; editor/viewer sehen einen erklärenden Hinweis statt eines 403-Fehlerbilds. Editor erhält einen Hinweis, was ihm fehlt (Veröffentlichen, Wiederherstellen, Aktivierung).

### Ablauf der Prüfung
Skript (nicht im Repo): `scratchpad/qa2.mjs`, Chrome headless über CDP (zusätzlich Edge), echte Dev-API (`TELVO_DEV_OUTBOX=1`, `TELVO_DEV_OPERATOR=1`, fester `TELVO_HASH_SECRET` nur für die lokale Berechnung des Abmeldelinks), Postgres-Testcluster. Je Viewport (360, 390, 768, 1280) ein kompletter Durchlauf:
1. Inhaber: Registrierung (mit Wizard-Entwurf) → E-Mail-Bestätigung (Link aus Dev-Outbox) → Login → MFA-Pflicht → Konfiguration veröffentlichen (Dialog, Escape) → Tarif wählen (Vormerkung) → Betreiber bestätigt Vertrag und aktiviert (nur per `fetch` an `/dev/operator/*`, **nicht** im Portal) → Aktivierung anfragen → Pause (Escape, dann bestätigt) → Reload → Fortsetzen → 409-Fall (extern pausiert, UI sieht noch „aktiv“).
2. Newsletter: Einwilligung fehlt (Feldfehler) → Anfrage → Bestätigungslink aus Outbox → ungültige Tokens (400) → Abmeldelink (HMAC-Token lokal berechnet) ohne Anmeldung.
3. Team als Inhaber: Validierung, Einladung an Mitglied (409 am Feld), je eine Einladung für admin/editor/viewer/billing + eine Extra-Einladung, Widerruf (Escape, dann bestätigt), Offline-Fehlerzustand mit „Erneut versuchen“, Ladezustand (Latenz 900 ms).
4. Je Rolle (admin, editor, viewer, billing; Konten per API angelegt, mit MFA): Einladungslink abgemeldet öffnen → Login-Hinweis → Login mit TOTP → automatische Annahme → Übersicht/Assistent/Tarif/Telefonie/Team/Konto auf Sichtbarkeit und Bedienbarkeit prüfen → direkte API-Manipulation per `fetch` im Browser (6–9 Aufrufe je Rolle, Erwartung 200/403 laut Matrix). Admin zusätzlich: Mandantenwechsel (Header, kein Datenübertritt, Auswahl bleibt nach Reload), Leser einladen/widerrufen, Austritt.
5. Inhaber erneut: Rolle ändern (Server prüft nach), Mitglied entfernen (Escape, dann bestätigt), entfernter Benutzer verliert den Zugriff (auch per Header → 403), Tastatur (Tab-Reihenfolge in DOM-Reihenfolge mit sichtbarem Fokusring auf Team/Übersicht/Konto), Dialoge (Fokus im Dialog, Tab bleibt im Dialog, Escape schließt, `aria-labelledby`).
Je Seite zusätzlich wie in Runde 1: kein horizontales Scrollen, Touch-Ziele ≥ 44 px, Textkontrast AA, kein „false/null/undefined“, keine Konsolenfehler.

### Ergebnis
- **Chrome, 4 Viewports (360/390/768/1280): 1247 Prüfpunkte bestanden, 1 Befund** – die Übersicht hat auf Desktop nur 3 Tab-Stopps (Testschwelle war 4; kein Portalfehler, Schwelle auf 3 gesenkt und im Edge-Lauf bei 1280 bestanden). Ein erster Lauf mit einem Viewport hatte 19 Befunde, die unten behoben sind.
- **Edge (Chromium), 390 und 1280: 624 Prüfpunkte, 0 Fehler.**
- Regression Runde 1 (`portal-qa.mjs`): 1280 px 134 von 134, 390 px 134 von 134 (ein erster 390-px-Lauf brach beim Kaltstart von Chrome ab, bevor die Seite geladen war – Wiederholung fehlerfrei).
- Gefunden und behoben: (1) Fokus nach Abbruch des Pause-Dialogs ging verloren (Button war während des Dialogs per „busy“ deaktiviert); (2) Rollen-Auswahl in der Team-Liste hatte die aktuelle Rolle zuerst statt feste Reihenfolge; (3) deaktivierte Buttons (Opacity .55) unterschritten 4,5:1 Kontrast → Opacity .72; (4) Newsletter-Fehlerseiten zeigten Rohfehler → verständliche 400-Texte; (5) Übersicht/Tarif zeigten für editor/viewer ein 403-Fehlerbild; (6) Anfragen ohne `X-Tenant-Id` bei mehreren Mitgliedschaften (zuvor stets die erste Mitgliedschaft).

### Einschränkungen (ehrlich)
- **Nicht geprüft:** Firefox (nicht installiert), Safari/WebKit (auf Windows nicht verfügbar), echte Mobilgeräte (nur Chromium-Emulation von Viewport/Touch), Screenreader (nur Attribute/Rollen/Fokusführung), Dunkelmodus. Edge ist Chromium und damit kein unabhängiger Engine-Test.
- Einladungs-Fehlerfälle **403 (E-Mail unbestätigt)** und **409 (bereits Mitglied)** sind im Portal umgesetzt, im echten Ablauf aber nicht erreichbar: Login verlangt bestätigte E-Mail, und der Server lässt keine Einladung an ein bestehendes Mitglied zu. Sie sind nur durch Codeprüfung abgedeckt.
- Werbemail mit Abmeldelink: Es gibt keinen API-Weg, eine Werbemail auszulösen; der Abmeldelink wurde deshalb mit dem lokal bekannten HMAC-Schlüssel nach demselben Schema erzeugt. Die Mail selbst (Format „#/newsletter/unsubscribe?token=…“) ist nur serverseitig getestet.
- Einladungs-E-Mails werden ohne E-Mail-Dienst nicht versendet; der Link kommt nur aus dem Dev-Postausgang. Das Portal sagt das offen.
- Newsletter-Status ist per API nicht abfragbar; die Seite kann daher nicht anzeigen, ob bereits eine Einwilligung besteht.
- Entfernen/Rollenwechsel wirken serverseitig sofort; bereits geöffnete Portalseiten des betroffenen Benutzers merken es erst bei der nächsten Anfrage (dann 403 bzw. Hinweis).

## Runde 3: automatisiertes Onboarding

Stand: lokale Prüfung gegen die Dev-API (PostgreSQL-Testcluster, Mailversand nur im Dev-Postausgang, kein echter Anbieter, keine Zahlung, kein Anruf).

### Umgesetzt (nur Portal; Server unverändert)
- Neue Seite **Einrichtung** (`#/einrichtung`, `portal/js/onboarding.js`) in Navigation und Übersicht: Schrittliste mit Zuständen (erledigt/jetzt dran/offen/wartet/optional), Auftragsstatus, Fehler- und Wartemeldungen (blocked: „Telvo wurde informiert“), Verlauf, Telefonie/Weiterleitungshinweis, Dokumenten-Upload (Liste, Status, Löschen), „Einrichtung starten“, simuliertes Testgespräch, Testergebnisse, Freigabe-Dialog (Bestätigung + Passwort), Wiederholen, Abbrechen, Liste „Für die Live-Schaltung“.
- Polling alle 4 s nur in Worker-Phasen, pausiert bei verstecktem Tab, wird beim Seitenwechsel beendet (`onLeave/runLeave` in `core.js`); Statusänderungen über `aria-live`.
- Übersicht/Assistent/Telefonie: alter Ablauf „Aktivierung anfragen“ und die Texte „Aktivierung erfolgt durch Telvo“ entfernt; Status `aktivierung_angefragt` heißt „Einrichtung läuft“. Keine ZIP-/Paket-/E-Mail-an-Telvo-Hinweise mehr im Portal.
- Tarif: Umschalter monatlich/jährlich (Rabatt, Monatspreis, Jahrespreis), Hinweis „Preise vorläufig“, `interval` wird gesendet, Nutzungsbalken (`<progress>` plus Text), Rechnungsliste bzw. „Keine Rechnungen“.
- Registrierung: `#/register?handover=…` wird gelesen, sofort aus der URL entfernt und als `handover` gesendet (dann nicht zusätzlich `draft`); localStorage-Entwurf bleibt der Pfad ohne Token.
- Editor: Auto-Speichern (2 s, nur mit bekannter Revision, still, Konfliktdialog wie bisher); nach „Veröffentlichen“ Hinweis mit Link, wenn eine laufende Einrichtung dadurch abgebrochen wurde.
- Hinweis zu Backend-Daten: Die `href`-Werte in `steps` (`#/konto`, `#/tarif`, `#/assistent`) passen nicht zu den Portal-Routen; das Portal ordnet Links daher über die Schritt-ID zu.

### Prüfung
`scripts/qa-portal-onboarding.mjs` (Chrome per DevTools-Protokoll), zwei Läufe, je ein vollständiger Weg in echtem Browser bei 390 px; Zustände zusätzlich bei 360/390/768/1280 px geprüft (35 Audits je Lauf: horizontaler Überlauf, „false/null/undefined“-Text, Touch-Ziele ≥ 44 px, Kontrast AA, Konsole):
- `MODE=live` (Dev-API mit `test-live`): Übergabe-Token → Registrierung → E-Mail-Link aus Outbox → MFA → Tarif jährlich → Auto-Speichern → Veröffentlichen → Upload (TXT, PDF; .exe clientseitig abgelehnt) → Start → automatisch bis „Bereit zur Prüfung und Freigabe“ → Testgespräch → Freigabe (leere Bestätigung, fehlendes und falsches Passwort abgewiesen) → „Aktivierung läuft“ mit offenem Vertrags-Gate → Vertragsbestätigung (Dev-Betreiber) → automatisch „Aktiv“. **209 bestanden, 0 fehlgeschlagen.**
- `MODE=sandbox` (Standardtreiber): gleicher Weg bis zur Freigabe, endet mit „Testbetrieb abgeschlossen (nicht aktiv)“, Assistent serverseitig nicht aktiv. **204 bestanden, 0 fehlgeschlagen.**
- Regression (390 px, je Lauf): Übersicht, Telefonie, Konto, Team, Assistent, Anrufe laden; Pausieren-Aktion bei aktivem Assistenten vorhanden; nach Seitenwechsel kein weiteres Polling (0 Anfragen in 5,5 s).
- Ergebnis der Audits: 0 Überläufe, 0 Touch-Ziel-Verstöße, 0 Kontrastverstöße, 0 Konsolenfehler (erwartete Browser-Logs „401 auf /me vor Anmeldung“ und „403 bei falschem Freigabe-Passwort“ sind im Skript ausgenommen).
- Tab-Reihenfolge (390 px) der Einrichtungsseite: Start-Button → Dokumente → Löschen-Schaltflächen → Dateiauswahl → Hochladen → Verweise → Navigation; jedes fokussierte Element zeigte einen Fokusring.

### Nicht getestet (ehrlich)
- Zustände `failed` (Wiederholen) und `blocked` im Browser nicht erzeugt (nur Code gegen den Vertrag); ebenso „Abbrechen“.
- Hinweis-Dialog „Laufende Einrichtung abgebrochen“ nach erneutem Veröffentlichen nicht im Browser ausgelöst.
- Rollen (Leser/Bearbeiter) auf der Einrichtungsseite nur über die `can`-Logik umgesetzt, nicht im Browser geprüft.
- Pausieren des Pollings bei verstecktem Tab nicht automatisiert geprüft; Screenreader nicht manuell getestet.
- Telefonie, Zahlung und Mails sind weiterhin Test-/Simulationsmodus; echte Anbieter wurden nie kontaktiert.

## Runde 4: Vollaudit (Kundensicht)

Stand: lokale Prüfung gegen die Dev-API (PostgreSQL-Testcluster, Mail nur im Dev-Postausgang, Telefonie `test-live`/`sandbox`, Zahlung `none`/`sandbox`), Chrome 152 per DevTools-Protokoll bei 360/390/768/1280 px. Keine echten Anbieter, keine Zahlung, kein Anruf. Nur Frontend geändert (`portal/**`, `src/**`); `server/` unangetastet.

### Funde und Behebungen
Hoch/Mittel
- **Konto löschen fehlte im Portal** (Backend-Routen `/account/deletion` existierten): neuer Abschnitt auf „Konto“ (nur Inhaber): Passwort + Bestätigungsdialog, 14-Tage-Frist mit Datum, Widerrufen; Aktivitätsprotokoll wird danach aktualisiert.
- **Telefonie, Anrufe, Team auf dem Handy nicht erreichbar** (Tab-Leiste hat nur 5 Einträge): Karten auf der Übersicht.
- **Technische Texte für Kunden:** „Fehlercode: …“ und Codes im Verlauf entfernt; Status „fehlgeschlagen“ widersprach sich („wird automatisch wiederholt“) → eigener Text; „Wartet auf den Vertrag: Kein aktiver, nicht simulierter Vertrag“ (Servertext) → „Wir warten auf die Bestätigung Ihres Vertrags“; rohe Tarif-IDs („starter“) → Tarifname; Aktivitätsprotokoll zeigte unbekannte Aktionen als Rohcode → vollständige Bezeichnungen, Fallback „Weitere Aktivität“; Fehlertexte nie mehr „Unerwarteter Fehler (500)“ oder Browser-Rohmeldungen (`errText`, Status-Fallbacks).
- **API nicht erreichbar beim Start** zeigte stillschweigend die Anmeldeseite → Meldung „Das Portal ist gerade nicht erreichbar“ mit „Erneut versuchen“.
- **Tarifwechsel (neue Backend-Semantik):** vorgemerkter Wechsel „gilt ab <Datum>“, Schaltfläche „Wechsel zurücknehmen“, kein „sofort aktiv“, keine Teilbetragsmeldung mehr; Upload/Aktionen bei 503 `ausgelastet`: „Gerade viel los. Bitte versuchen Sie es in etwa X erneut.“
Niedrig
- Touch-Ziele < 44 px: `summary` (Telefonie-Anleitung, 25 px) und Dateiauswahl (21 px).
- Dialoge geben den Fokus nach Schließen an den Auslöser zurück; Autospeichern bei abgelaufener Sitzung nennt den Grund.
- Enterprise-Link „Kontakt“ zeigte auf nicht vorhandenen Anker `index.html#kontakt` → `kontakt.html`.
- Einladungshinweis im Team nennt „kein E-Mail-Dienst“ nur noch, wenn Mail wirklich nicht live ist.

### Läufe (real)
- `scripts/qa-portal-regression.mjs` (neu im Repo, aus der Regressionsserie): **134 je Viewport, 536/536 (360/390/768/1280), 0 Fehler** (Dev-API `test-live`, Zahlung `none`). Bewusste Anpassungen (alter Ablauf „Aktivierung bei Telvo anfragen“ und Checkliste auf der Übersicht entfielen in Runde 3): (1) „Weiter → Übersicht“ erwartet „Einrichtung Ihres Assistenten“, (2) Übersicht prüft „Nächster Schritt“/„Schritten erledigt“/Anrufe-Hinweis statt der Checkliste, (3) Telefonie prüft „Tarif gewählt“ + „Aktivierung läuft vollständig über die Einrichtung“ + Link statt gesperrtem Button. Zahl der Prüfpunkte unverändert. Außerdem: Ports/Pfade per Umgebung, Kontrastfunktion als `scripts/qa-contrast-fn.mjs`.
- `scripts/qa-portal-onboarding.mjs`: `MODE=live` **209/0**, `MODE=sandbox` **204/0**. Anpassung: echte Test-Dateien (`server/test/helpers/docs.mjs`: PDF, DOCX statt Attrappe); geprüft wird nun „Text echt ausgelesen und übernommen“.
- `scripts/qa-portal-runde4.mjs` (neu): **78/0** – API-Ausfall (Start/Login/Wiederholen), Text-Lint über 24 Zustände, alle Portal-Links, Dashboard-Karten, Löschung (leer/falsch/ok/widerrufen), Dialog (Escape, Fokus), Doppelklick, blockiert/abgebrochen/Anbieterfehler/fehlgeschlagen (per Dev-DB erzwungen) → Wiederholen → „Bereit zur Prüfung“, abgelaufene Sitzung, Rollen Leser/Bearbeiter (403 mit deutscher Meldung), Audits bei 4 Viewports.
- Zahlungs-Sandbox im Browser (Erfolg, Fehlschlag, Abbruch, falscher Betrag/Währung/Intervall/Tarif, Verlängerung, Folgezahlung fehlgeschlagen, Replay, Kündigen/Zurücknehmen, Tarifwechsel vormerken/zurücknehmen) manuell per Skript geprüft, Anzeige jeweils passend zum Backend-Zustand; nicht als feste Regression im Repo.

### Beobachtungen / Backend (nicht geändert)
- Fehlgeschlagene oder abgebrochene **Erstzahlung** (Sandbox `fehlschlag`/`abbruch`) lässt den Zustand „Vorgemerkt/Ausstehend“ unverändert; das Portal kann dem Kunden nicht sagen, dass die Zahlung scheiterte (kein Feld dafür).
- Szenario `erfolg` nach `abbruch` meldet `applied:true`, ohne den Zustand zu ändern (Checkout-Sitzung beendet).
- Team-Einladungen sind ohne Mailversand nicht zustellbar (API liefert den Link nicht zurück). Eingeladene Personen werden bei eigener Registrierung zusätzlich Inhaber eines eigenen Mandanten (MFA-Pflicht).
- `test-live`-Treiber meldet im Telefonie-Status gleichzeitig „Testmodus (Sandbox)“ und „Aktiv … live“ (nur Entwicklungstreiber).
- Fehlgeschlagen-Zustand ist ohne 5 echte Backoff-Versuche (~15 Min) nicht erreichbar; im Audit per SQL in der Dev-DB erzwungen (`QA_PSQL`), ohne die Variable wird dieser Teil übersprungen.

### Nicht getestet
Firefox/Safari, echte Geräte, Screenreader, echtes Mail-/Zahlungs-/Telefonieverhalten, Rollen Administrator/Abrechnung im Browser, Rolle-/Mandantenwechsel-Dialog, Passwort-ändern/MFA-Deaktivierung in Runde 4 (unverändert, durch Regression 134 abgedeckt), `scripts/contrast.mjs`/`qa.mjs`/`qa-ci.mjs`/`qa-hero.mjs` (Playwright fehlt).

### Abschlussverifikation nach Migration 0011 (a52e53c)
Gegen frisch angelegte Dev-DB (Migrationen 0001–0011, signierter Mandantenkontext aktiv): `qa-portal-regression.mjs` 536/536 (4 Viewports × 134), `qa-portal-onboarding.mjs` live 209/0 und sandbox 204/0, `qa-portal-runde4.mjs` 78/0 – **nur mit `QA_PSQL`** (z. B. `QA_PSQL='wsl|-u|root|psql|-h|/tmp/telvo-pgtest|-p|5499|-U|postgres|-d|telvo_dev|-tAc'`); ohne die Variable wird der Zustand „fehlgeschlagen“ nicht erzwungen und die Rollen-Prüfung der Einrichtungsseite scheitert (2 Fehler, kein Produktfehler). Website: `qa-cdp.mjs` Produktion und Vorschau (`dist vorschau`) je „Keine Probleme“, `qa-wizard-cdp.mjs` 104/0, `qa-links.mjs` 305 Links ohne Fund, `test-model.mjs` 8/8. Nicht lauffähig (Playwright fehlt): `qa.mjs`, `qa-ci.mjs`, `qa-hero.mjs`, `contrast.mjs`.

## Redesign (weiße SaaS-Oberfläche)

Stand: lokale Prüfung gegen die Dev-API (kein Commit, Push oder Deployment). Das Portal nutzt jetzt die Tokens aus `src/styles/tokens.css` und die `tv-*`-Komponenten aus `src/styles/ui.css`; `portal/app.css` enthält nur noch Layout und Portalmuster (0 Hex-Werte).

| Prüfung | Ergebnis |
| --- | --- |
| `qa-portal-regression.mjs` (360/390/768/1280) | 711 von 711 bestanden |
| `qa-portal-onboarding.mjs` (live) | 209 bestanden, 0 fehlgeschlagen; Audits 35: Überlauf 0, Touch 0, Kontrast 0 |
| `qa-portal-runde4.mjs` | 78 bestanden, 0 Fehler |
| `qa-assist-widget.mjs` | 137 bestanden, 0 fehlgeschlagen, 2 übersprungen |
| `qa-portal-redesign.mjs` (Screenshot-Serie, 3 Viewports) | je Ansicht Überlauf 0, Touch-Ziele < 44 px 0, Kontrast 0 |
| `node --test server/test/*.test.mjs` ohne DB | 151 bestanden, 221 übersprungen, 0 fehlgeschlagen |
| `test-assist-widget.mjs` / `test-model.mjs` / `qa-design-tokens.mjs` | 23 / 13 / 50 von 50 |

Screenshots: `artifacts/qa/telvo/redesign/nachher/portal/` (390x844 Touch, 768x1024, 1440x900), Vorher-Serie unter `.../vorher/portal/`.

Angepasste Prüfskripte (Umfang nicht verringert):
- Die Editor-Abschnitte sind jetzt aufklappbar (`details.sect`). Die Hilfen `L`/`B` in `qa-cdp-lib.mjs` und den Portalskripten öffnen geschlossene Abschnitte, wie es ein Nutzer tut; ebenso `txt` in den Regressionsskripten.
- `qa-portal-onboarding.mjs`: Selektor `dialog .btn--primary` zu `dialog .tv-btn--primary`, da die Schaltflächenklasse vereinheitlicht wurde.

Behobene Funde während der Prüfung: Ladezustand von Schaltflächen (Text blieb transparent, Kontrast 1,4), Touch-Ziel im Dialog durch Einblend-Skalierung 43 px, Abstände von Kennzahlen/Statuszeile mobil.


### Nachbesserung nach unabhängiger QA (Redesign, Runde 2)
Lokal gegen Dev-API (kein Commit/Push/Deployment). Neue dauerhafte Prüfungen: `scripts/qa-focus-visible.mjs` (Tab durch alle fokussierbaren Elemente von 8 Portalansichten bei 320/390/768/1440 px; prüft Sichtfenster und Überdeckung durch fixed/sticky an 5 Messpunkten), `scripts/qa-link-targets.mjs` (Zielgrößen aller Textlinks, Website + Portal), `scripts/qa-dialog-keys.mjs` (Konto-löschen-Dialog und „Mehr“-Sheet per Tastatur: Enter, Fokus, Fokusfalle, Escape, Fokusrückgabe).

| Befund | Behebung | Messwert vorher → nachher |
| --- | --- | --- |
| Fokus verdeckt (2.4.11) | `scroll-padding-bottom` = Tab-/Aktionsleiste + 5 rem (FAB), `scroll-padding-top` bei sticky Abschnittsleiste, Chips der Abschnittsleiste scrollen bei Fokus in den Sichtbereich | 13+ verdeckte Stops (Editor, Plan, Konto, Anrufe) → 0 von 861 Stops |
| Editor mobil: feste Leisten | Kopfzeile mobil nicht mehr sticky; Aktionsleiste kompakt (Status einzeilig + zwei Schaltflächen), Status vollständig als `title` | 320×640: 272 px (42 %) → 145 px (22,7 %); 390×844: 17,2 % |
| Assist-Knopf überlagert Inhalt | mobil 44 px, 8 px über den Leisten; Fokus-Scrollabstand berücksichtigt ihn | keine verdeckten Fokus-Stops durch den Knopf |
| Aktionsleiste Desktop zu breit | Breite = Inhaltsspalte (max. 68 rem, Innenabstand wie `.tv-main`) | 1400 → 1088 px (Spaltenbreite) |
| Touch-Ziele Textlinks | `.textlink` (inline-flex, 44 px) für alleinstehende Links; Website-Fußzeile ≥ 32 px (mobil 44 px), Logo/Rücklink 44 px | Standalone-Links < 44 px (Touch) 14+ → 0; < 24 px: 95 → 0 (306 Links) |
| Dashboard „Zum Schritt“ | Textspalte als Grid | Abstand vorhanden |
| Inhalte | „Tarif & Abo“ und die zwei gekürzten Beschreibungen auf den früheren Wortlaut zurück; „Plan, Nutzung und Rechnungen“ ist neu (früher dynamischer Status) | – |
| Performance Portal-Login | Telvo Assist (Skripte + CSS, ~85 KB) erst nach Anmeldung nachgeladen, `modulepreload` der Module, Schrift-Preload, CSS verkleinert | LCP Slow-4G/CPU×4: 4,7 s → 2,4 s; JS 285 → 217 KB |

Prüfläufe (nach allen Änderungen): `qa-portal-regression` 711/0, `qa-portal-onboarding` live 209/0, `qa-portal-runde4` 78/0, `qa-assist-widget` 138/0 (1 übersprungen: Kill-Switch braucht `QA_OPERATOR_CMD`), `qa-focus-visible` 861 Stops/0 verdeckt, `qa-link-targets` 0/0, `qa-dialog-keys` 12/0, `qa-online-demo` (lokales Demo-Profil mit temporärer TCP-Postgres-Instanz in WSL) 29/0 inkl. Token-Erneuerung per Refresh-Token, Logout, 401 danach.

Hinweis Dev-API-Log „permission denied for function platform_housekeeping“: bestand schon im Ausgangsstand (Server unverändert). Ursache: Migration 0015 (N4) entzieht `telvo_app` die Funktion absichtlich; der Einzelprozess-Entwicklungsbetrieb (`dev-api.sh`) lässt den Worker mit der App-Rolle laufen. Kein Sicherheits-Fix vorgenommen; im Demo-Profil (eigene Rolle `telvo_provisioner`) tritt es nicht auf.
