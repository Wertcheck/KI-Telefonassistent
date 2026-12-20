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
| Anrufübersicht, Rechnungen, Dokumentenspeicher, Benutzereinladungen, Konto-Löschung, App | nicht umgesetzt / vorbereitet |
| Rechtstexte | rechtlich ungeprüft (`docs/rechtliche-pruefpunkte.md`) |

## Abschlussstand (2026-12-20)
- Website: überarbeitet, Browser-QA 41/145/194/160 Prüfpunkte ohne Fehler; Release-Check meldet **11 Blocker** (Firmendaten, siteUrl/portalUrl, Kontaktziel, Rechtsprüfung) – Veröffentlichung nicht freigegeben. Details: `docs/website-qa.md`.
- Portal (`portal/`, Build `scripts/build-portal.mjs` → `dist/portal`): 536 Browser-Prüfpunkte (4 Viewports) ohne Fehler gegen die lokale API; nicht durchgespielt: Aktivierung, Pause/Fortsetzen, Newsletter-Flow, Rollen editor/viewer/billing, echte Geräte, Safari/Firefox, Screenreader. Details: `docs/portal-qa.md`.
- Backend: 34 Konto-/DB-/Vertragstests grün (Testcluster); 76 weitere Node-Tests grün (39 ohne Datenbank übersprungen); Modell-Tests 8/8. Interne unabhängige Sicherheitsprüfung durchgeführt (8 mittlere, 12 niedrige Befunde; mittlere und die meisten niedrigen behoben).
- **Offen aus der Sicherheitsprüfung:** N1 (Zeitunterschied Reset/Bestätigung), N3 (scrypt-Parallelitätsgrenze), N11 (Abmeldelink im Newsletter, vor Marketingversand), N12 (Token-Links im Mail-Ausgang), H1 (Portal/API müssen dieselbe registrierbare Domain haben), H6 (Spaltenrechte/DELETE auf tenants), H7 (Abo-Zustandsautomat vor echter Zahlungsanbindung zentral erzwingen), H8 (Mandantenstatus/Beförderung).
- Pages-Workflow baut nur die Website; das Portal wird **nicht** ausgeliefert, solange der Workflow nicht erweitert wird (Deployment ist freigabepflichtig).
- Beispielanrufe: unverändert (MP3-SHA-256 identisch, Manifest/Skripte unberührt, keine API-Aufrufe).
