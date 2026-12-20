# Automatisiertes Onboarding (Stand 2026-12-20)

Ziel: Der Kunde erledigt alles im Portal – **keine ZIP-Datei, keine E-Mail an einen Ansprechpartner**. Alle Schritte sind serverseitig gespeichert, wiederaufnehmbar und nachvollziehbar.

## Ablauf aus Kundensicht
1. **Erstaufnahme (Website, anonym, optional):** Der Einrichtungsassistent auf der Website sammelt Angaben im Browser (localStorage) und übergibt sie am Ende per `POST /onboarding/handover` (Token, 2 h gültig, einmalig einlösbar, nur der Hash wird gespeichert) an das Portal.
2. **Konto:** Registrierung (Bot-Schutz) → E-Mail-Bestätigung → Anmeldung → MFA für Inhaber/Admin/Abrechnung. Die Angaben aus der Übergabe landen als Entwurf im neuen Assistenten.
3. **Tarif:** Auswahl monatlich/jährlich (jährlich: **15 % Rabatt, vorläufige Geschäftsvorgabe** – `plans.yearly_discount_pct`; Preise `price_confirmed = false`, also nicht final). Zahlung erst für die Live-Schaltung nötig.
4. **Konfiguration:** Portal-Editor (Entwurf wird automatisch gespeichert, optimistisches Sperren, versionierte Veröffentlichung, Rollback).
5. **Dokumente:** Upload im Portal (pdf/txt/md/docx/csv, ≤ 5 MB, ≤ 10 Dateien, ≤ 25 MB gesamt, Inhaltsprüfung). **Textauszug beim Upload** (`server/core/extract.mjs`, eigener Leser ohne Abhängigkeiten, Worker-Thread mit 10 s / 256 MB Limit, höchstens 2 parallel, **kein OCR**): DOCX (nur `word/document.xml`, strikter Tokenizer, DTD/Entities abgelehnt, ZIP-Bomben-/Pfad-/Zip64-/Verschlüsselungsschutz), PDF (Textoperatoren, Flate, ToUnicode, WinAnsi; verschlüsselte PDFs abgelehnt), TXT/MD/CSV (UTF-8, eindeutiges Windows-1252 wird umgewandelt). Grenzen: 200 000 Zeichen, 100 Seiten. Der Text liegt in `assistant_documents.extracted_text` (Migration 0009, nie über die API ausgegeben). Status: `eingegangen` (Text gelesen) → `verarbeitet` (Provisionierung hat Abschnitte à 3 500 Zeichen in die Wissensbasis übernommen; höchstens 40 je Datei, 120 je Assistent, sonst Hinweis), `ohne_textauszug` (Scan/keine Textebene – Hinweis „als Text einreichen“), `extraktion_fehlgeschlagen` (z. B. verschlüsselt/beschädigt; Datei bleibt gültig und löschbar). Offensichtlich unpassende Inhalte (Typ-Spoofing, abgeschnittenes PDF) werden mit 422 abgewiesen. Grenzen: Schriften ohne ToUnicode-Zuordnung (Identity-H), exotische PDF-Filter und Text in Bildern werden nicht gelesen (Warnhinweis bzw. Scan-Status).
6. **Einrichtung starten** → Provisionierungsauftrag (siehe Zustandsautomat) → automatische Prüfung, Provisionierung, Selbsttest.
7. **Test & Freigabe:** simuliertes Testgespräch (Text, kein echter Anruf), Selbsttest-Ergebnis; **ausdrückliche Freigabe** (Bestätigung + Passwort).
8. **Aktivierung:** nur im Live-Modus durch den Betreiber-Worker; im Sandbox-/Testmodus endet der Auftrag als „Testbetrieb abgeschlossen (nicht aktiv)“.
9. **Betrieb:** Status, Pause/Fortsetzen, spätere Konfigurationsänderungen (bricht einen laufenden Auftrag ab, Neustart nötig), Verlauf, Rechnungen, Nutzung gegen Kontingent.

## Zustandsautomat (`provisioning_jobs.stage`, von DB-Triggern erzwungen)
`submitted → validating → provisioning → testing → awaiting_approval → activating → active`
Nebenzustände: `blocked` (externe Voraussetzung fehlt, z. B. kein Telefonieanbieter/keine freie Nummer; wird alle 5 Min. automatisch erneut geprüft), `failed` (nach 5 Versuchen mit Backoff 60 s…15 min oder dauerhaftem Fehler wie unvollständiger Konfiguration; Kunde oder Betreiber kann neu starten), `sandbox_complete`, `canceled`.
Das bestehende Assistenten-Statussystem bleibt (entwurf → bereit → aktivierung_angefragt → aktiv/pausiert); der Auftrag liegt als Detailstatus daneben, kein zweites Gesamtsystem.

Schutzmechanismen: ein offener Auftrag je Assistent (Unique-Index) → keine doppelte Provisionierung; Lease (`locked_until`) + `SKIP LOCKED` → parallele Worker, Absturz-Wiederaufnahme; jeder Schritt idempotent; Schritt-Zeitlimit 15 s; Ereignisverlauf (`provisioning_events`, append-only) = sichtbare Status-/Fehlerhistorie; Audit-Log je Kundenaktion.

## Rollen und Vertrauensgrenzen
| Instanz | DB-Rolle | darf |
|---|---|---|
| Kunden-API | `telvo_app` | Aufträge anlegen, Freigabe vermerken (`approve_provisioning`), abbrechen (Funktion) – **kein** `claim_*` mehr |
| Provisionierungs-Worker (Kundenteil) | `telvo_provisioner` (Migration 0006; Fallback `telvo_app` nur außerhalb Produktion) | Aufträge beanspruchen (`claim_provisioning_job`), Stufen validieren → provisionieren → testen, Pool-Nummer reservieren, Dokument-Abschnitte schreiben, Benachrichtigung über `provisioner_notify` (feste Vorlagen im SQL, kein freier Text; Migration 0010); **keine** Freigabe/Aktivierung/Vertragsänderung, kein Zugriff auf Konten |
| Betreiber-Worker / CLI | `telvo_operator` | **Aktivierung** (`operator_activate_job`), Pool pflegen, Aufträge wiederholen/abbrechen, Vertrag bestätigen, Löschung nach Karenz |
`operator_activate_job` prüft **in der Datenbank**: Auftrag `activating` + Live-Modus, Kundenfreigabe, bestandener Test, reservierte Pool-Nummer, aktiver nicht simulierter Vertrag (`checkout`/`manuell`), veröffentlichte Version = Auftragsversion. Dann: Route anlegen, Konfiguration an die Voice-Schicht (`tenant_config`), Assistent/Mandant aktiv. Es gibt nur diesen einen Aktivierungsweg.

## Telefonie (Treiber `TELVO_TELEPHONY_DRIVER`)
`none` (Standard: Auftrag wird `blocked`) · `sandbox` (Simulation, nie live) · `sipgate` (vorbereitet: Telvo-Rufnummern aus dem Pool; verlangt `TELVO_TELEPHONY_ROUTING_CONFIRMED=1`, in Produktion zusätzlich `TELVO_TELEPHONY_LIVE_APPROVED=1`) · `test-live` (nur Test). Es werden **keine** Rufnummern bestellt und **keine** kostenpflichtigen Anrufe ausgelöst. Der echte Testanruf ist nicht freigegeben (`capabilities.realTestCall = false`).

## Betrieb
- `node scripts/provisioner.mjs` (eigener Prozess; Kundenteil mit `telvo_provisioner` (`TELVO_PROVISIONER_DATABASE_URL`), Aktivierung/Aufbewahrung mit `telvo_operator`) oder `TELVO_PROVISIONING_WORKER=1` im Dienst (in Produktion Standard).
- `node scripts/operator.mjs jobs | job <id> | retry <id> | cancel <id> | activate-job <id> | pool-add <+49…> | pool | retention | retention-set <regel> <tage> [bestaetigt] | purge | alerts` – Ausnahmefälle; reguläre Einrichtung braucht keinen manuellen Eingriff.
- `node scripts/integrations.mjs` zeigt ehrlich, was live/vorbereitet/simuliert ist und was fehlt (auch im Start-Log).

## Entscheidungen (ohne Rückfrage getroffen)
- **E-1 Ein Onboarding, zwei Oberflächen:** Die Website sammelt anonym die Erstangaben; das Portal ist die einzige Stelle mit Konto, Dokumenten, Auftrag und Freigabe. Beide nutzen dasselbe Datenmodell (TelvoModel) und dieselbe Validierung; kein ZIP, kein zweiter Prozess.
- **E-2 Tarif wählen ≠ bezahlt:** Einreichen verlangt nur eine Tarifwahl; die **Live-Schaltung** verlangt einen aktiven, nicht simulierten Vertrag. So lässt sich alles bis zur Freigabe testen, ohne Zahlung zu simulieren.
- **E-3 Betreiberansicht = CLI:** Eine Web-Oberfläche für den Betreiber würde ein eigenes Anmeldekonzept brauchen (offen); die getrennte DB-Rolle + CLI ist sicherer und für Ausnahmefälle ausreichend.
- **E-4 Dokumente in der Datenbank (bytea):** ≤ 25 MB je Assistent, mandantengetrennt, mit dem Mandanten gelöscht; Objektspeicher ist später austauschbar.
- **E-5 Simulation sichtbar:** Sandbox-Aufträge tragen `mode='sandbox'`; UI, Mails und Status sagen „nicht aktiv“; die DB verweigert ihre Aktivierung.

## Aufbewahrung (Datenminimierung)
| Daten | Dauer |
|---|---|
| Übergabe-Token (Website → Portal) | 2 h, danach/nach Einlösung gelöscht |
| E-Mail-Links in der Outbox | Ablauf 1 h–7 Tage, danach gelöscht; Outbox-Zeilen 30 Tage |
| Dokumente, Wissensbasis, Aufträge, Verlauf, Tests | bis zur Mandantenlöschung (14 Tage Karenz, dann vollständig inkl. Konten und Mails) |
| Einwilligungsnachweise (`marketing_consents`) | bleiben bei Mandantenlöschung bestehen, werden mit dem Konto widerrufen; Löschung `retention_policies.consent_evidence` nach Widerruf (**PLATZHALTER 3 Jahre, rechtlich zu klären**); unbestätigte Anfragen 30 Tage |
| Rechnungen | nicht mit dem Mandanten gelöscht, sondern pseudonymisiert getrennt (`invoice_archive`, **PLATZHALTER 10 Jahre**, 0 = aus) – rechtlich zu klären |
| Audit-Log, Mail-Ausgang, Sitzungen, Tokens, Webhook-Dedup | `retention_policies` (PLATZHALTER 365/30/30/7/30 Tage); Löschung durch `operator_purge_expired()` (CLI `purge`, Worker ≤ 6 h), Nachweis im Betreiberprotokoll |
| Betreiberprotokoll (Löschnachweis) | dauerhaft, enthält nur IDs |

## Ergebnis der unabhängigen Prüfung (read-only QA-Agent) und Umgang
| Fund | Schwere | Behandlung |
|---|---|---|
| H1 Selbstaktivierung per SQL (Abo-Zeile, Freigabe und Modus waren für `telvo_app` beschreibbar) | hoch | **Behoben:** Freigabe nur über `approve_provisioning()` (prüft Mandant, Rolle Inhaber/Admin, Zustand, Version, Test); Trigger verbietet `telvo_app` die Stufen `activating`/`sandbox_complete`, Änderungen an `approved_*` und am Modus nach der Prüfung; `operator_activate_job` verlangt zusätzlich `subscriptions.operator_verified_at` – ein Nachweis, den **nur der Betreiber** setzen kann (nach Abgleich mit dem Zahlungsanbieter). Test „Angriff per SQL“. |
| H2 Fremde Aufträge ermitteln/abbrechen | hoch | **Behoben:** `cancel_provisioning` nur im eigenen Mandantenkontext, `claim_provisioning_job` liefert aus einem Kundenkontext nichts. |
| M1 Sandbox-Abschluss = Sackgasse | mittel | Behoben: Assistent wieder „bereit“, Anfrage abgelehnt, Neustart möglich. |
| M2 Testdetails „[object Object]“ | mittel | Behoben (lesbarer Text). |
| M3 Freigabe ohne Vertrag → Auftrag scheitert | mittel | Behoben: Auftrag **wartet** sichtbar („Wartet auf den Vertrag“), zählt nicht als Fehlversuch. |
| M4 Pool-Reservierung ohne Auftrag; Route-Squatting | mittel | Behoben: Reservierung nur mit laufendem Auftrag; Aktivierung bricht hart ab, wenn die Nummer anderweitig belegt ist. |
| M5 Rollback lässt Auftrag stehen | mittel | Behoben (Auftrag wird abgebrochen). |
| M6 Intervallwechsel nach Zahlung | mittel | Behoben: 409; Periodenende bei Jahrestarif = 1 Jahr. **Offen:** Webhook prüft Betrag/Intervall nicht (erst mit echtem Anbieter prüfbar). |
| M7 Dokument-Limits parallel umgehbar | mittel | Behoben (Zeilensperre, Test mit 24 parallelen Uploads → 10). |
| N1/N3/N10 | niedrig | Handover-Modell wird beim Einlösen gelöscht; Dateinamen ohne Bidi-/Trennzeichen; veraltete ZIP-Doku entfernt. |
| N2, N6, N8, N9 | niedrig | **Behoben in Migration 0006** (Teilnetz-Kontingent/Notbremse, Löschtrigger, Dev-Endpunkte nur localhost, Bot-Zähler in der Datenbank) – siehe `docs/sicherheit-pentest-und-oidc.md`. |
| N4, N5, N7 | niedrig | **Offen/begründet:** Inhaltsprüfung nur per Magic Bytes/Extraktion in begrenztem Worker (kein vollständiger Virenscan), `users` für die Kunden-Rolle lesbar (Login-Design), Test = Selbsttest/Simulation (echter Testanruf nicht freigegeben). |
**Vertrauensmodell:** Die automatische Aktivierung ist nur so vertrauenswürdig wie der Betreiber-Nachweis des Vertrags. Bis ein Zahlungsabgleich mit dem Anbieter besteht (benötigt Anbieterzugang), bestätigt der Betreiber den Vertrag je Kunde mit `scripts/operator.mjs confirm-subscription`.
