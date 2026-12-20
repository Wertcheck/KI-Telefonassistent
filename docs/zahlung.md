# Zahlungs- und Abonnementlogik (Migration 0007)

Stand: Umsetzung abgeschlossen und getestet (`server/test/billing-config.test.mjs`). **Es ist kein echter Zahlungsanbieter angebunden.** Alles, was „Zahlung“ heißt, ist entweder Vormerkung (`none`), Test (`mock`), Simulation (`sandbox`) oder ein vorbereiteter generischer Adapter (`checkout`), der ohne Anbieterzugang nicht läuft.

## 1. Echt vs. simuliert

| Treiber | Zweck | Echt? | Produktion |
|---|---|---|---|
| `none` (Standard) | Tarifwahl wird nur vorgemerkt (`ausgewaehlt`), Telvo bestätigt den Vertrag manuell (`operator_confirm_subscription`, Provider `manuell`) | Vertragsbestätigung ist echt, **keine Online-Zahlung** | erlaubt |
| `mock` | sofort „aktiv“ (alter Testtreiber) | simuliert | verboten |
| `sandbox` | realistische Checkout-Simulation: Checkout-Referenz, steuerbare Szenarien, **signierte Webhooks über denselben Pfad wie ein echter Anbieter** | simuliert (`simulated=true`, in API/UI/Mails als SANDBOX gekennzeichnet) | **verboten** (Start schlägt fehl) |
| `checkout` | generischer gehosteter Checkout (Platzhalter-URL, JSON/HMAC), **kein erfundener Anbieter** | vorbereitet; läuft nur mit `TELVO_PAYMENT_CHECKOUT_URL`, `_API_KEY`, `_WEBHOOK_SECRET`, `_RETURN_BASE`, in Produktion zusätzlich `TELVO_PAYMENT_LIVE_APPROVED=1` | nur mit Freigabe |

Simulierte Abos (`provider IN ('mock','sandbox')`, DB-Constraint `subscriptions_sim_consistent`) können **nie** live aktiviert werden: `operator_activate_job` verlangt `provider IN ('checkout','manuell')`, `simulated=false` und `operator_verified_at`; `operator_verify_payment` lehnt sie ausdrücklich ab. Kartendaten werden nie verarbeitet.

## 2. Tarife, Kontingente, Preise (zentral, versioniert)

* Quelle der Wahrheit: Tabelle `plans` (aktueller Stand) + `plan_versions` (unveränderliche Historie je Version). Die Kunden-API (`telvo_app`) kann beides nur **lesen**.
* Änderung ausschließlich über `operator_plan_set(plan, jsonb, akteur)` (Rolle `telvo_operator`, `SECURITY DEFINER`, Eintrag in `operator_log`, Aktion `tarif.geaendert` mit Vorher/Nachher). Jede tatsächliche Änderung erhöht `plans.version` und legt einen Snapshot an; unveränderte Wiederholung erzeugt keine Version.
* Felder: `monthly_cents`, `setup_cents`, `included_minutes` (Ganzzahl 0–10 000 000 oder `null` = „auf Anfrage“/individuell), `yearly_discount_pct` (0–50, Vorgabe 15), `price_confirmed`. Validierung doppelt (Node `pricing.validatePlanChanges` und SQL, `TV004`); DB-Constraint `plans_values_check`. Ein Preis „auf Anfrage“ kann nicht bestätigt sein.
* **Preise sind weiterhin vorläufig** (`price_confirmed=false`); die Oberfläche zeigt „Preis vorläufig, noch nicht bestätigt“. Nur der Betreiber setzt sie bewusst auf `true`. Die Beträge im Seed (99/299/599 €) sind Platzhalter aus der Website-Konfiguration, **keine Preisentscheidung**.
* **Upgrade mitten im Zeitraum:** wird nur vorgemerkt (`change: upgrade_vorgemerkt`); `billing.subscription` liefert `pendingPlanId`, `pendingPlan {id,name,effectiveFrom}` und `effectiveFrom` (= Periodenende); `upgrade.effectiveFrom`, `upgrade.charged=false`. Der neue Tarif gilt erst mit der nächsten Verlängerung (Zahlung); Zurücknahme durch erneute Wahl des aktuellen Tarifs (`wechsel_zurueckgenommen`).
* Bestehende Abos behalten `plan_version`, Preis (`priceCents`) und Kontingent, bis sie verlängert werden (`period_renewed` zieht die aktuelle Version nach) bzw. der Tarif gewechselt wird. Neue Checkouts nutzen sofort die aktuelle Version.
* CLI: `node scripts/operator.mjs plans` und `plan-set <planId> feld=wert …`, z. B. `plan-set starter monthly_cents=11900 price_confirmed=false`.

### Rechenregeln (`server/modules/pricing.mjs`, reine Funktionen)
* Monat: `monthly_cents`. Jahr: `round_half_up(monthly × 12 × (100 − Rabatt) / 100)` in Ganzzahlen (SQL rechnet identisch). „Preis je Monat“ im Jahrestarif ist nur Anzeige (Jahresbetrag / 12, kaufmännisch gerundet); abgerechnet wird der Jahresbetrag.
* Währung ausschließlich `EUR`.
* Upgrade mitten im Zeitraum: Teilbetrag = (neuer − alter Betrag) × verbleibender Anteil, kaufmännisch gerundet, nie negativ. **Er wird nur berechnet und angezeigt (`upgrade.charged=false`), nicht abgebucht.** Eine echte Nachberechnung beim Anbieter ist Aufgabe des Anbieteradapters.

## 3. Webhook-Absicherung (`billing.applyEvent`, Route `/webhooks/payments`)

1. Signatur `t=<unix>,v1=<HMAC-SHA256(t.body)>`, zeitkonstanter Vergleich, Zeitfenster `TELVO_PAYMENT_WEBHOOK_TOLERANCE_SEC` (Standard 300 s); Rohtext wird vor dem Parsen geprüft, Größenlimit 64 KiB, Rate-Limit.
2. Referenz → Mandant (`resolve_subscription_tenant`); unbekannte Referenz = `200 {ignored}` ohne Wirkung.
3. Idempotenz je Mandant über die Ereignis-ID (`billing_events`); parallele Doppelzustellung wird genau einmal angewendet.
4. **`payment_succeeded` wird geprüft** gegen Betrag, Währung (EUR), Plan und Intervall: beim ersten Checkout gegen den gespeicherten erwarteten Betrag der Checkout-Sitzung, später gegen die Preise der Abo-Version bzw. der aktuellen Version (Verlängerung/Planwechsel). Fehlende Angaben gelten als Abweichung.
5. **Abweichung** → Ereignis protokolliert (`billing_events.result='abweichend'`, Gründe in `detail`), das Abo wird **nicht** aktiviert/verlängert, Flag `payment_flag='abweichend'` (Kundenanzeige „Zahlung wird geprüft“, `paymentState='abweichend'`), Audit `abo.zahlung_abweichend`, Hinweismail an den Betreiber (`TELVO_OPERATOR_EMAIL`, Vorlage `operator_payment_notice`) und neutrale Mail an den Inhaber. Das Flag hebt **nur** der Betreiber auf (`operator_payment_flag_clear`; die Kunden-Rolle kann es nicht löschen, eine spätere passende Zahlung wird bis dahin als `zahlung_ungeklaert` ignoriert) – ursprünglich: nächste passende Zahlung oder `operator_payment_flag_clear` (CLI `payment-clear <tenant> "Vermerk"`). Solange es gesetzt ist, verweigert `operator_verify_payment`/`operator_confirm_subscription` den Betreibernachweis.
6. Reihenfolgetoleranz: Zustandsautomat (Datenbank-Trigger) + optionales `occurredAt`; ein Ereignis, das älter ist als das zuletzt angewendete (`subscriptions.last_event_at`), wird als „veraltet“ ignoriert.
7. Perioden: `period_end` = +1 Monat bzw. +1 Jahr nach `billing_interval`. Wiederherstellung aus `zahlungsproblem` verlängert den laufenden Zeitraum nicht doppelt.
8. Zahlungsfehler: `aktiv → zahlungsproblem` mit Karenzfrist (`grace_until`, `TELVO_PAYMENT_GRACE_DAYS`, Standard 7); erfolgreiche Zahlung führt automatisch zurück zu `aktiv`. **Es gibt keine automatische Sperre nach Ablauf der Karenzfrist** – das Ende kommt vom Anbieter (`provider_canceled`) oder durch den Betreiber. Kündigung gilt zum Periodenende (`gekuendigt` → `period_ended` → `beendet`); „Kündigung zurücknehmen“ = Tarif erneut wählen (`fortgesetzt`).
9. Rechnungen: Anbieterrechnungen kommen als `invoice_issued`. Eigene **fortlaufende** Belege je Mandant (`invoice_counters`, Format `TV-<Mandant8>-<000001>`, Sandbox `TEST-…` mit `simulated=true`) entstehen für Sandbox-Zahlungen und – nur mit `TELVO_PAYMENT_SELF_INVOICE=1` – für echte. Hinweis: Das ist ein technischer Beleg, **keine rechtlich geprüfte Rechnung** (Pflichtangaben, Nummernkreis, Aufbewahrung: offen, siehe `docs/rechtliche-pruefpunkte.md`).

## 4. Sandbox (nur `TELVO_PAYMENT_DRIVER=sandbox`, nie Produktion)

`POST /api/v1/dev/payments/scenario {scenario}` (Rolle owner/billing; `GET /dev/payments/scenarios` listet sie). Das Ereignis wird signiert und läuft durch denselben Code wie `/webhooks/payments`. Szenarien: `erfolg`, `fehlschlag`, `abbruch`, `betrag_abweichend`, `waehrung_abweichend`, `intervall_abweichend`, `plan_abweichend`, `verlaengerung`, `zahlung_fehlgeschlagen`, `periodenende`, `wiederholung` (Replay derselben Ereignis-ID). Das Portal zeigt dafür ein klar gekennzeichnetes Testfeld. Das Webhook-Geheimnis der Sandbox ist zufällig pro Prozess, sofern nicht gesetzt.

## 5. Anbieter-Adapter (was ein echter Anbieter implementieren muss)

Schnittstelle (`server/modules/payment.mjs`, `PAYMENT_ADAPTER_CONTRACT`; Konformitätstest `billing-config.test.mjs` „Adapter-Konformität“ gilt für `checkout` und `sandbox` und wird für jeden neuen Adapter wiederverwendet):

* `driver`, `real` (nur `true` bei echtem Anbieter).
* `createCheckout({reference, plan, email, interval, amountCents, currency})` → `{url}` (https, Weiterleitung) – der Anbieter muss genau diesen Betrag/Intervall/diese Währung berechnen und `reference` im späteren Webhook zurückgeben.
* `verify(header, rawBody)` → boolean (Signatur + Zeitfenster, zeitkonstant, wirft nie). Anbieterspezifische Header/Algorithmen werden hier gekapselt.
* `parseEvent(rawBody)` → `{id, type, reference, amountCents, currency, planId, interval, occurredAt?, invoice?}` oder `null`; Typen: `payment_succeeded`, `payment_failed`, `period_renewed`, `period_ended`, `provider_canceled`, `invoice_issued`, `checkout_canceled`. Der Adapter bildet Anbieterereignisse darauf ab; **keine Fachlogik im Adapter**.

Zusätzlich offen und anbieterabhängig: Abo-Anlage/Nachberechnung bei Planwechsel, Kündigung beim Anbieter, SEPA/Karten-Besonderheiten, Steuer (Umsatzsteuer, Rechnungsstellung).

## 6. Betreibernachweis (`operator_verified_at`)

* Manuell: `operator_confirm_subscription` (Provider `manuell`, Jahres-/Monatsvertrag) oder `verify-payment`.
* **Automatisch (Standard AUS):** `TELVO_PAYMENT_AUTOVERIFY=1` lässt den Betreiber-Worker (`scripts/provisioner.mjs` bzw. Dienst mit `TELVO_PROVISIONING_WORKER=1`, Rolle `telvo_operator`) `operator_verify_payment(tenant, event_id, actor)` aufrufen. Die Datenbankfunktion setzt den Nachweis nur, wenn: Abo `aktiv`, Provider `checkout`, **nicht simuliert**, keine Zahlungsabweichung, und das gespeicherte Ereignis `payment_succeeded` mit **geprüfter Signatur** (`sig_mac`: HMAC-SHA256 mit `TELVO_PAYMENT_EVENT_KEY`, setzt nur der Webhook-Pfad) Betrag/Währung/Plan/Intervall zur Preisliste der Abo-Version erfüllt. Audit `abo.zahlung_verifiziert` + `operator_log`. In Produktion ist der Schalter nur mit dem echten Treiber `checkout` zulässig. Restrisiko: Die Datenbank kann die Signatur nicht selbst prüfen; ein kompromittierter App-Prozess könnte `billing_events` fälschen – deshalb bleibt der Schalter standardmäßig aus und ersetzt keine Vertragsprüfung.

## 7. Offen / nur vom Betreiber

Anbieterwahl und Zugangsdaten, endgültige Preise/Kontingente (`price_confirmed`), Steuer-/Rechnungsrecht (USt, Pflichtangaben, Aufbewahrungsfristen), AGB/Widerruf, Mahnwesen nach Karenzfrist, echte Nachberechnung bei Upgrades, Test mit echtem Anbieter-Sandbox-Konto.

## 8. Ereignisschlüssel (Migration 0010)

`TELVO_PAYMENT_EVENT_KEY` (mind. 32 Zeichen, nur Server/Betreiber-Worker) bindet gespeicherte Zahlungsereignisse kryptografisch (`billing_events.sig_mac`). Ohne ihn kann `operator_verify_payment` nicht aufgerufen werden (API/CLI melden 409 „konfiguration“). In Produktion mit Treiber `checkout` oder `TELVO_PAYMENT_AUTOVERIFY=1` ist er Pflicht; sonst wird er aus dem Webhook-Geheimnis abgeleitet bzw. pro Prozess zufällig erzeugt (nur Sandbox/Entwicklung).
