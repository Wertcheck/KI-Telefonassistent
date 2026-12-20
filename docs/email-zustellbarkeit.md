# E-Mail-System und Zustellbarkeit

Stand: Migration 0008. Dieses Dokument trennt strikt **was im Code umgesetzt und getestet ist** von **was erst mit einem echten Versanddienst und einer echten Domain möglich ist**. Es enthält keine Angaben zu einem konkreten Versanddienst; alle Beispielwerte sind Platzhalter (`<…>`, Domain `beispiel-domain.example`).

## 1. Betriebsarten (echt vs. Platzhalter)

| Betriebsart | Einstellung | Verhalten | Sichtbar als |
|---|---|---|---|
| **Platzhalter (Standard)** | `TELVO_MAIL_DRIVER=outbox` (oder nicht gesetzt) | Nachrichten werden in `email_outbox` gespeichert, Status `queued`. **Es wird nichts versendet.** | `GET /api/v1/system/status` → `mail.mode = "outbox"`, `mail.note = "PLATZHALTER: …"`; `node scripts/integrations.mjs` → `email: vorbereitet` |
| **SMTP** | `TELVO_MAIL_DRIVER=smtp` + `TELVO_SMTP_HOST` + `TELVO_MAIL_FROM_INFO` + `TELVO_MAIL_DOMAIN_VERIFIED=1` | Versand per SMTP (eigener Minimal-Client, STARTTLS, AUTH PLAIN). | `mail.mode = "smtp"`, `email: live` |

Der Start mit `smtp` ist nur möglich, wenn die Absenderdomain ausdrücklich als verifiziert bestätigt wurde (`TELVO_MAIL_DOMAIN_VERIFIED=1`, siehe Abschnitt 4). Der SMTP-Treiber ist **ausschließlich gegen einen lokalen Fake-SMTP-Server getestet**; es gab keinen Versand an einen echten Dienst.

## 2. Was umgesetzt und getestet ist (`server/test/mail.test.mjs`, `mail2.test.mjs`)

* **Outbox mit Zustandsmodell**: `queued → sent`; `failed` (= Dead-Letter nach 5 erfolglosen Versuchen), `suppressed` (nicht gesendet: Unterdrückungsliste, fehlende Werbeeinwilligung/Betreiberangaben, Abmeldung), `bounced` (Anbieter meldet harte Unzustellbarkeit).
* **Retry mit Backoff**: 2, 4, 8, 16 … Minuten (max. 60), 5 Versuche. Ein Anspruch auf die Zeile (Lease) verhindert Doppelversand bei parallelen Dispatchern. Fehlertexte enthalten nie Adresse oder Inhalt.
  * Hinweis: Auch SMTP-5xx-Antworten werden wiederholt (manche Dienste melden Richtlinienfragen so). Endgültig wird erst nach 5 Versuchen aufgegeben. Eine harte Unzustellbarkeit bekommt der Betrieb sicherer über den Rückläufer-Webhook (Abschnitt 3).
* **Dead-Letter-Sicht für den Betreiber** (ohne Inhalt und Adresse): `node scripts/operator.mjs mail-dead`, `mail-stats`; erneut einreihen: `mail-requeue <id>` (nur `failed`; nicht möglich, wenn der Link der Nachricht abgelaufen ist – er wird aus Sicherheitsgründen nach Versand/Ablauf gelöscht).
* **Unterdrückungsliste** (`email_suppressions`): harter Bounce, Beschwerde, manuell (`mail-suppress <adresse> "Grund"`, `mail-unsuppress`, `mail-suppressions`). Wartende Mails an die Adresse werden sofort gestoppt, später eingereihte nie gesendet.
* **Rate-Limit je Empfänger**: `TELVO_MAIL_RATE_PER_RECIPIENT_HOUR` (Standard 10). Überschreitung stellt die Nachricht zurück (10 Minuten, ohne Versuchsverbrauch) – schützt vor Mail-Flut an eine Adresse (z. B. Missbrauch von „Passwort vergessen“).
* **Versandfenster** nur für Werbung: `TELVO_MAIL_MARKETING_WINDOW` (Standard `8-20`, Stunden Europe/Berlin). Transaktionsmails sind nicht daran gebunden.
* **Idempotenz**: `notify.send({ idempotencyKey })` – dieselbe Ursache erzeugt höchstens eine Nachricht (z. B. „Einrichtung wartet“ je Auftrag und Ursache).
* **Rückläufer-Webhook** (generisch, signiert, Replay-Schutz) – Abschnitt 3.
* **Einheitliches Layout**: jede Nachricht als `multipart/alternative` (Klartext zuerst, einfaches HTML ohne Bilder/Skripte/Tracking). Fußzeile aus den Betreiberdaten (`TELVO_OPERATOR_NAME/_ADDRESS/_EMAIL`). **Sind diese nicht gesetzt, steht im Versand nur „Telvo“ – es wird nichts erfunden**; die Vorschau zeigt eine sichtbare Platzhalter-Markierung.
* **Sicherheit der Inhalte**: keine Passwörter, Tokens, Zahlungs- oder Gesprächsdaten im Text; Links mit Token liegen nur verschlüsselt in der Outbox (AES-256-GCM) und werden erst beim Versand eingesetzt und danach gelöscht; **Links werden nur akzeptiert, wenn sie mit der Portal-Basis-URL beginnen** (`TELVO_PORTAL_BASE`); Kopfzeilen-Injektion wird abgelehnt.
* **Vorlagen** (`node scripts/operator.mjs mail-preview --list`): Konto/Sicherheit (`verify_email`, `already_registered`, `password_reset`, `password_changed`, `mfa_enabled`, `mfa_disabled`, `login_locked`), Onboarding (`activation_requested` = „Einrichtung gestartet“, `onboarding_started`, `onboarding_blocked` = „Voraussetzung fehlt“, `onboarding_failed`, `onboarding_ready`, `onboarding_sandbox_done`, `assistant_activated`), Vertrag (`subscription_changed`, `payment_problem`, `subscription_canceled`), Löschung (`deletion_requested`, `deletion_executed`), Team (`invitation`, `team_member_added`, `team_role_changed`, `team_member_removed`), Werbung (`marketing_confirm`, `marketing_info`), Betrieb (`pool_low`, `operator_payment_notice`, `test_mail`).
* **Vorschau/Test für Betreiber**: `node scripts/operator.mjs mail-preview <vorlage> [--html]` rendert mit Beispieldaten, ohne Datenbank und ohne Versand.

### Welche Vorlage wird wann tatsächlich gesendet?

Verdrahtet: `verify_email`, `already_registered`, `password_*`, `mfa_*`, `login_locked`, `invitation`, `activation_requested`, `onboarding_ready`, `onboarding_failed`, `onboarding_blocked` (höchstens einmal je Auftrag und Ursache), `onboarding_sandbox_done`, `assistant_activated`, `subscription_changed` (Tarifwahl/Kündigung vorgemerkt), `deletion_requested` (nur beim ersten Antrag), `team_role_changed`, `team_member_removed`, `team_member_added` (an die Inhaber), `pool_low` (an `TELVO_OPERATOR_EMAIL`, höchstens alle 24 h).

**Noch nicht automatisch ausgelöst** (Vorlage vorhanden, Auslöser fehlt bewusst): `payment_problem` und `subscription_canceled` (Auslöser liegt im Zahlungsmodul; dort ist derzeit `subscription_changed` verdrahtet), `onboarding_started` (die Bestätigung beim Einreichen übernimmt `activation_requested`), `deletion_executed` (nach der endgültigen Löschung existiert die Adresse nicht mehr; ein Versand erforderte, die Adresse vorübergehend gesondert aufzubewahren – rechtliche Frage, siehe `docs/rechtliche-pruefpunkte.md`).

## 3. Rückläufer (Bounces) und Beschwerden

Endpunkt: `POST /api/v1/webhooks/mail` (aktiv nur mit `TELVO_MAIL_WEBHOOK_SECRET`, ≥ 32 Zeichen; sonst 404).

* Signatur: Header `X-Telvo-Signature: t=<unix>,v1=<hex>` mit `HMAC-SHA256(secret, "<t>.<rohkörper>")`, Zeitfenster 5 Minuten (wie die übrigen Webhooks).
* Körper: `{ "id": "<eindeutig>", "type": "bounce|complaint|delivered", "email": "…", "messageId": "<optional>", "permanent": true|false, "reason": "<optional>" }`.
* Wirkung: harter Bounce / Beschwerde → Adresse auf die Unterdrückungsliste; Nachricht (über `messageId`) → `bounced`; Beschwerde widerruft zusätzlich die Werbeeinwilligung; weicher Bounce wird nur vermerkt. Replay: gleiche `id` → `duplicate`.
* **Wichtig, ehrlich:** Dieses Format ist ein **Telvo-eigenes, generisches Format**. Kein Versanddienst sendet es von sich aus. Für einen echten Dienst ist entweder eine (kleine) Übersetzungsschicht nötig oder – ohne Webhook – die manuelle Pflege über `mail-suppress`. Getestet nur mit selbst erzeugten Ereignissen.
* Die Message-ID jeder gesendeten Nachricht wird gespeichert (`email_outbox.message_id`), damit Rückläufer zugeordnet werden können. Ob ein Dienst diese ID zurückmeldet, hängt vom Dienst ab.

## 4. DNS: SPF, DKIM, DMARC (Beispiele mit Platzhalterdomain)

Ohne diese Einträge landen Mails zuverlässig im Spam oder werden abgewiesen. **Die konkreten Werte nennt der gewählte Versanddienst** – hier stehen nur Form und Reihenfolge. Nichts davon ist in diesem Repository eingerichtet.

```
; SPF – erlaubt dem Versanddienst, für die Domain zu senden (Wert vom Dienst; nur EIN SPF-Eintrag je Domain)
beispiel-domain.example.            IN TXT   "v=spf1 include:<spf-domain-des-versanddienstes> -all"

; DKIM – öffentlicher Schlüssel; Selektor und Wert liefert der Dienst (oft CNAME-Einträge)
<selektor>._domainkey.beispiel-domain.example.   IN TXT   "v=DKIM1; k=rsa; p=<öffentlicher-schlüssel-vom-dienst>"

; DMARC – Richtlinie und Berichtsadresse. Zuerst nur beobachten, später verschärfen.
_dmarc.beispiel-domain.example.     IN TXT   "v=DMARC1; p=none; rua=mailto:dmarc-berichte@beispiel-domain.example; adkim=s; aspf=s"
; nach einigen Wochen ohne Fehlausrichtung: p=quarantine, danach p=reject
```

Hinweise: Der Absender (`TELVO_MAIL_FROM_INFO`) und die DKIM-Domain sollten zur selben (Unter-)Domain gehören (DMARC-Ausrichtung). Ein MX-Eintrag und ein Postfach für `dmarc-berichte@…`/`abuse@…`/`postmaster@…` sind einzurichten. Für Werbemails ist eine eigene Subdomain empfehlenswert, damit Werbereputation die Konto-/Sicherheitsmails nicht beeinträchtigt (Stream ist im Code bereits getrennt: `transactional` / `marketing`).

## 5. Abmeldung (List-Unsubscribe)

* Werbemails tragen `List-Unsubscribe: <portal-link>` und den Abmeldelink im Text; Double-Opt-In, Einwilligung wird beim Versand erneut geprüft; Abmeldung wirkt sofort (wartende Werbemails werden unterdrückt).
* **Nicht umgesetzt: „One-Click“ (RFC 8058, Header `List-Unsubscribe-Post`).** Dafür müsste die Abmelde-URL ein HTTPS-Endpunkt sein, der eine POST-Anfrage ohne Anmeldung annimmt; unser Abmeldelink zeigt auf eine Portal-Seite. Größere Postfachanbieter verlangen One-Click bei größeren Werbemengen (bitte aktuelle Anforderungen prüfen). Bei den derzeit geplanten Mengen (Werbung ohnehin nur mit Einwilligung) ist das ein offener, kleiner Folgeschritt.
* Transaktionsmails tragen `Auto-Submitted: auto-generated` und keine Werbung.

## 6. Übergang vom Platzhalter zu echtem Versand (Checkliste)

Nur der Betreiber kann diese Schritte ausführen (Zugangsdaten, Domain, Vertrag):

1. Versanddienst (SMTP oder API mit SMTP-Schnittstelle) auswählen; AV-Vertrag/Auftragsverarbeitung prüfen, Serverstandort EU klären (`docs/rechtliche-pruefpunkte.md`).
2. Absenderdomain festlegen (z. B. Subdomain nur für Versand) und beim Dienst anlegen.
3. DNS einrichten: SPF, DKIM, DMARC (Abschnitt 4), MX/Postfächer `abuse@`, `postmaster@`, `dmarc-berichte@`. Beim Dienst die Domain verifizieren lassen.
4. Betreiberdaten setzen: `TELVO_OPERATOR_NAME`, `_ADDRESS`, `_EMAIL`, `_FORM`, `_REF` (Fußzeile/Impressum; ohne sie keine Werbemails).
5. Umgebung setzen (nur im Secret-Store, nie im Repository): `TELVO_MAIL_DRIVER=smtp`, `TELVO_SMTP_HOST`, `_PORT`, `_USER`, `_PASS`, `TELVO_MAIL_FROM_INFO`, `TELVO_MAIL_FROM_SUPPORT`, `TELVO_MAIL_REPLY_TO`, **zuletzt** `TELVO_MAIL_DOMAIN_VERIFIED=1`.
6. Vorschau prüfen: `node scripts/operator.mjs mail-preview <vorlage>`; Testnachricht an eigene Adressen (`test_mail` einreihen) und Kopfzeilen/Spam-Bewertung kontrollieren (SPF/DKIM/DMARC „pass“).
7. Rückläufer: Webhook des Dienstes anbinden (Übersetzung auf das Format aus Abschnitt 3) und `TELVO_MAIL_WEBHOOK_SECRET` setzen – oder Rückläufer manuell pflegen.
8. Betrieb beobachten: `mail-stats`, `mail-dead` täglich in der Anfangszeit; DMARC-Berichte auswerten, danach `p=quarantine`/`reject`.
9. Aufbewahrung festlegen (Outbox ist technisch auf 30 Tage begrenzt – **Platzhalter**, siehe Aufbewahrungsrichtlinie; Unterdrückungsliste enthält Adressen ohne automatische Löschfrist – Dauer rechtlich klären).

## 7. Grenzen / Restrisiken

* Kein Echtversand getestet; Zustellbarkeit (Reputation, Spam-Filter) lässt sich ohne Domain und Dienst nicht beurteilen.
* SMTP-Client ist minimal (kein DKIM-Signieren im Client – DKIM übernimmt der Dienst; kein OAuth, nur AUTH PLAIN über STARTTLS/TLS).
* Rückläufer-Format generisch (siehe oben); One-Click-Abmeldung offen; keine Öffnungs-/Klickverfolgung (bewusst).
