# Kundenportal (D-1-Spike) – QA-Stand

Stand: lokale Prüfung gegen Dev-API (`http://localhost:8787`, Zahlungstreiber `none`) und Dev-Server `PORT=4173` (`/portal/`).
Build: `node scripts/build.mjs` (nur falls `dist/` fehlt), dann `node scripts/build-portal.mjs` (leert nur `dist/portal/`). Nach jedem Website-Build das Portal erneut bauen.

## Aufbau
- `portal/index.html`, `portal/config.js` (`window.TELVO_PORTAL.api`, in Produktion austauschen), `portal/app.css`, `portal/js/{core,auth,assistant,pages,main}.js`.
- Das Build-Skript kopiert zusätzlich `src/styles/tokens.css` (Schriftpfade relativ umgeschrieben), `src/js/telvo-model.js` und `public/fonts`.
- Hash-Router: `#/login`, `#/register`, `#/check-email`, `#/verify?token=`, `#/forgot`, `#/reset?token=`, `#/newsletter/confirm|unsubscribe?token=`, `#/mfa`, `#/` (Übersicht), `#/assistant`, `#/telephony`, `#/plan`, `#/account`, `#/calls`. Tokens werden nach dem Lesen per `history.replaceState` aus der URL entfernt.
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
- Mehrere Assistenten/Mandanten: das Portal nutzt den ersten Assistenten und die erste Mitgliedschaft (kein Mandantenwechsel, kein `X-Tenant-Id`).
- Der Konfigurationseditor deckt Unternehmen, Leistungen, Zeiten, FAQ, Begrüßung/Ton/Anrede/Aufgaben, Eskalation, Rufnummer ab; Integrationswünsche, Übergabe und Dokumente des Modells werden unverändert mitgeführt, aber nicht bearbeitbar.
- Aktivierungsanfrage, Pause/Fortsetzen, Aktivieren per Rolle „billing“, Kündigen eines aktiven Abos sowie Newsletter-Bestätigung/-Abmeldung sind implementiert, aber nicht im automatisierten Lauf durchgespielt (Aktivierung braucht ein aktives Abo, das bei Treiber `none` nicht entsteht). Rollen `editor`/`viewer`/`billing` nicht getestet.
- Die Gate-Prüfung „Rufnummer“ der API bewertet nur die veröffentlichte Version, nicht den Entwurf (Portal zeigt das so an).
- Der Sperrdialog beim Verlassen greift bei Hash-Navigation; Zurück-Taste des Browsers wird ebenso abgefangen, ein Schließen des Tabs nur über `beforeunload` (Browser-Standarddialog).
