# Arbeitsplan und Statusbericht: 48-Stunden-Ziel (Start 2026-12-20, ca. 00:40 lokal)

Statusbegriffe (streng): **getestet** = implementiert und durch automatisierte oder dokumentierte Läufe geprüft; **implementiert** = vorhanden, nicht (vollständig) getestet; **vorbereitet** = Datenmodell/Schnittstelle da, Funktion fehlt; **simuliert** = Testtreiber, keine echte Wirkung; **blockiert** = braucht Freigabe/externe Leistung; **rechtlich ungeprüft** = Text/Prozess ohne Fachprüfung.

## Plan (Priorität)
| Prio | Paket | Inhalt | Wer |
|------|-------|--------|-----|
| P1 | Website | Auftritt, Mobil, Produkt, Tarife, Conversion, SEO, Release-Check | Website-Agent (`docs/website-qa.md`) |
| P2 | Kundenworkflow | Registrierung, Login, MFA, Portal, Konfiguration, Versionen, Aktivierungsanfrage | Backend (selbst), Portal-Agent (`docs/portal-qa.md`) |
| P3 | Geschäftsfähigkeit | Tarifwahl/Abo-Zustände, transaktionale Mails (Outbox), Double-Opt-In | Backend |
| P4 | Stabilität | Tests, unabhängige Sicherheitsprüfung, Browser-/Mobile-QA, Doku | alle |

## Statusübersicht
Wird beim Abschluss mit den tatsächlichen Läufen gefüllt (siehe Abschlussbericht im Gespräch). Zwischenstand Backend:

| Funktion | Status |
|----------|--------|
| Migration 0002 (Konten, Sitzungen, Mitgliedschaften, Assistenten, Versionen, Abo, Mail-Ausgang) mit RLS | getestet (Testcluster, 16 Konto-Tests + 15 DB-Tests) |
| Registrierung, E-Mail-Bestätigung, Login, Passwort-Reset/-Änderung | getestet |
| MFA (TOTP, Recovery-Codes), MFA-Pflicht für owner/admin/billing | getestet |
| Mandantentrennung (API und Datenbank) | getestet |
| Konfiguration: Entwurf, If-Match, serverseitige Validierung, Veröffentlichung, Rollback | getestet |
| Tarifwahl/Abo (`none`) und Testtreiber (`mock`) | getestet; **keine echte Zahlung** (blockiert: Anbieter) |
| E-Mail (Outbox, Double-Opt-In) | getestet; **kein Versand** (blockiert: Anbieter) |
| Aktivierungsanfrage + Prüfliste | getestet; Rufnummer/Telefonie manuell durch Telvo |
| OpenAPI-Vertrag | getestet (Vertrag ↔ Router) |
| Rechnungen, Dokumentenspeicher, Benutzereinladungen, Konto-Löschung, App | nicht umgesetzt / vorbereitet (Anrufübersicht: umgesetzt, Migration 0014) |
| Rechtstexte | rechtlich ungeprüft (`docs/rechtliche-pruefpunkte.md`) |

## Abschlussstand (2026-12-20)
- Website: überarbeitet, Browser-QA 41/145/194/160 Prüfpunkte ohne Fehler; Release-Check meldet **11 Blocker** (Firmendaten, siteUrl/portalUrl, Kontaktziel, Rechtsprüfung) – Veröffentlichung nicht freigegeben. Details: `docs/website-qa.md`.
- Portal (`portal/`, Build `scripts/build-portal.mjs` → `dist/portal`): 536 Browser-Prüfpunkte (4 Viewports) ohne Fehler gegen die lokale API; nicht durchgespielt: Aktivierung, Pause/Fortsetzen, Newsletter-Flow, Rollen editor/viewer/billing, echte Geräte, Safari/Firefox, Screenreader. Details: `docs/portal-qa.md`.
- Backend: 34 Konto-/DB-/Vertragstests grün (Testcluster); 76 weitere Node-Tests grün (39 ohne Datenbank übersprungen); Modell-Tests 8/8. Interne unabhängige Sicherheitsprüfung durchgeführt (8 mittlere, 12 niedrige Befunde; mittlere und die meisten niedrigen behoben).
- **Offen aus der Sicherheitsprüfung:** N1 (Zeitunterschied Reset/Bestätigung), N3 (scrypt-Parallelitätsgrenze), N11 (Abmeldelink im Newsletter, vor Marketingversand), N12 (Token-Links im Mail-Ausgang), H1 (Portal/API müssen dieselbe registrierbare Domain haben), H6 (Spaltenrechte/DELETE auf tenants), H7 (Abo-Zustandsautomat vor echter Zahlungsanbindung zentral erzwingen), H8 (Mandantenstatus/Beförderung).
- Pages-Workflow baut nur die Website; das Portal wird **nicht** ausgeliefert, solange der Workflow nicht erweitert wird (Deployment ist freigabepflichtig).
- Beispielanrufe: unverändert (MP3-SHA-256 identisch, Manifest/Skripte unberührt, keine API-Aufrufe).

## Runde 2 – Fertigstellung der technischen Punkte (2026-12-20)
Alle Sicherheitsbefunde, die im Projekt lösbar sind, sind umgesetzt (Migration `0003_hardening_billing_invites.sql`, Tests `server/test/hardening.test.mjs`, alle gegen PostgreSQL mit der Laufzeitrolle `telvo_app`). Danach unabhängige Prüfung (read-only Agent) und Nachbesserung.

| Befund | Umsetzung | Status |
|--------|-----------|--------|
| N1 Zeitunterschied | Registrierung, Passwort-Reset, Erneut-senden antworten mit Mindestdauer (600 ms, `TELVO_ACCOUNT_MIN_MS`, nur local/test änderbar) | implementiert + getestet; Grenze: Untergrenze, kein konstanter Aufwand – bei Überlast länger (siehe Restrisiken) |
| N3 scrypt-Parallelität | höchstens 4 gleichzeitig, Warteschlange 32, danach HTTP 503 + `Retry-After`; Überlast zählt nie als „falsches Passwort“ | implementiert + getestet |
| N11 Newsletter-Abmeldung | HMAC-signierter, stabiler Link (`newsletter/unsubscribe?token=`), idempotent, 400 bei Fälschung, Widerruf dauerhaft, wartende Werbe-Mails werden unterdrückt, `sendMarketing` nur mit bestätigter Einwilligung und immer mit Abmeldelink/List-Unsubscribe | implementiert + getestet; es existiert noch **keine Kampagne** und kein Versand |
| N12 Token im Klartext | Link nur AES-256-GCM-verschlüsselt (`secret_enc`) mit Ablauf (Reset 1 h, Bestätigung 24 h, Einladung/Opt-in 7 d); `body_text` enthält `{{LINK}}`; stündliche Bereinigung; Mails > 30 Tage werden gelöscht; Dev-Ausgang entschlüsselt nur lokal/Test | implementiert + getestet |
| H1 Portal/API Domain | Produktionsstart prüft `TELVO_API_PUBLIC_URL` gegen Portal-/Origin-Adressen (HTTPS + gleiche registrierbare Domain) | implementiert + getestet; Heuristik ohne Public-Suffix-Liste |
| H6 Spaltenrechte | kein DELETE auf tenants/subscriptions/activation_requests; UPDATE nur auf veränderliche Spalten; veröffentlichte Versionen unveränderlich (Trigger); Mandantenlöschung nur über `erase_tenant()` (auch mit veröffentlichten Versionen getestet) | implementiert + getestet; Grenze: Statusspalten bleiben für die Laufzeitrolle schreibbar (siehe Restrisiken) |
| H7 Zustandsautomaten | DB-Trigger für Abo- und Assistentenstatus, INSERT-Guard, Vertrags-/Simulationskonsistenz per CHECK, `billing_events` (je Mandant idempotent), `applyEvent` out-of-order-tolerant | implementiert + getestet; **kein HTTP-Webhook**, solange kein Zahlungsanbieter mit Signatur freigegeben ist |

Neu: Teamrollen und Einladungen (`/team/*`, `/me/invitations/accept`; Inhaber vergibt alle Rollen außer owner, Admin nur editor/viewer), Betreiberschritte (`scripts/operator.mjs`; lokal/Test zusätzlich `/dev/operator/*`), Pause/Fortsetzen wirkt auf `tenants.status` (Voice-Schicht), Tarifdaten nur für owner/admin/billing lesbar.

**Restrisiken/Entscheidungen (bewusst):**
- Die Betreiberschritte (Vertrag bestätigen, Assistent aktivieren) laufen mit derselben DB-Rolle; eine echte Trennung braucht eine separate Betreiberrolle bzw. ein Betreiber-Backoffice (Infrastrukturentscheidung).
- `erase_tenant()` hat keine Karenzfrist; Fristen/Löschkonzept sind rechtlich festzulegen (R-Punkte).
- Rotation von `TELVO_HASH_SECRET` entwertet bestehende Abmeldelinks.
- Der Abmeldetoken enthält die Adresse (Base64) – PII in der URL.
- Mindestantwortzeit gilt bei starker Last nicht garantiert (Warteschlange).
- Die Verfügbarkeit der Passwortprüfung ist global begrenzt (Flut kann Logins verdrängen); Bot-Schutz (`TELVO_BOTCHECK`) fehlt.

### Portal Runde 2 – Ergebnis (Browser-QA gegen die echte lokale API)
- Umgesetzt und im Browser durchgespielt: Registrierung → Bestätigung → MFA → Konfiguration → Tarifvormerkung → (Betreiberschritt simuliert) → Aktivierungsanfrage → Aktivierung → Pause → Fortsetzen; Team (Einladung je Rolle admin/editor/viewer/billing, Annahme, Rolle ändern, Entfernen, Austritt); Newsletter-Abschnitt und Bestätigungs-/Abmeldeseiten; Mandanten-Umschalter (`X-Tenant-Id`); Rollen-UI deckungsgleich mit der Server-Matrix; direkte API-Manipulation je Rolle liefert 403.
- QA-Zahlen: Chrome 360/390/768/1280 = 1247 Prüfpunkte bestanden (1 zu strenge Testschwelle korrigiert), Edge 390/1280 = 624 Prüfpunkte, 0 Fehler; Regression Runde 1 134/134. Details und Fehlerliste: `docs/portal-qa.md`.
- **Nicht geprüft:** Firefox (nicht installiert), Safari/WebKit (auf Windows nicht verfügbar), echte Mobilgeräte, Screenreader, Dunkelmodus. Edge ist Chromium und zählt nicht als unabhängige Engine.
- Bekannte Eigenheit: Jede Registrierung legt einen eigenen Mandanten mit Inhaber-Rolle an; deshalb muss auch ein eingeladener Leser/Bearbeiter vor der Annahme MFA einrichten. Vereinfachung (Einladung vor eigenem Mandanten) ist eine Produktentscheidung.
- Die in „Abschlussstand“ genannten Lücken (Aktivierung, Pause/Fortsetzen, Newsletter, Rollen) sind damit geschlossen; Kündigung eines aktiven Abos und Zahlungsprobleme sind nur über API-/DB-Tests (Treiber `none`/Ereignisse), nicht im Browser geprüft.
