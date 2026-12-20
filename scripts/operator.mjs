#!/usr/bin/env node
/* Betreiber-Werkzeug (Telvo-intern, kein Kundenzugriff). Verbindet sich mit der EIGENEN Betreiberrolle telvo_operator (TELVO_OPERATOR_DATABASE_URL),
   die nur die operator_*-Funktionen ausführen darf (Migration 0004). Jeder Schritt wird im Audit-Log des Mandanten bzw. im Betreiberprotokoll festgehalten.
     node scripts/operator.mjs requests                                     offene Aktivierungsanfragen (mandantenübergreifend)
     node scripts/operator.mjs confirm-subscription <tenantId>             Tarifwahl als Vertrag bestätigen (Provider „manuell“, Rechnung)
     node scripts/operator.mjs jobs                                         offene Einrichtungsaufträge (Fehler/Wartend zuerst prüfen)
     node scripts/operator.mjs job <jobId>                                  Verlauf eines Auftrags
     node scripts/operator.mjs retry <jobId>                                fehlgeschlagenen/blockierten Auftrag erneut anstoßen
     node scripts/operator.mjs cancel <jobId> "Grund"                       Auftrag abbrechen (Assistent zurück auf „bereit“)
     node scripts/operator.mjs activate-job <jobId>                         freigegebenen Auftrag aktivieren (die Datenbank prüft alle Voraussetzungen)
     node scripts/operator.mjs pool-add <+49…> [anbieter]                  Telvo-Rufnummer in den Pool aufnehmen
     node scripts/operator.mjs pool                                         Rufnummern-Pool anzeigen
     node scripts/operator.mjs plans                                        Tarife mit Preisen (Cent), Kontingent, Jahresrabatt, Version, Bestätigungsstatus
     node scripts/operator.mjs plan-set <planId> feld=wert …               Tarif ändern (neue Version): monthly_cents, setup_cents, included_minutes (Zahl oder null),
                                                                            yearly_discount_pct (0–50), price_confirmed (true|false). Bestehende Abos behalten ihre Version bis zur Verlängerung.
     node scripts/operator.mjs verify-payment <tenantId> <eventId>          Betreibernachweis der Zahlung (nur echte Anbieterabos; Abgleich in der Datenbank)
     node scripts/operator.mjs payment-pending                              Abos mit geprüfter Zahlung, aber ohne Betreibernachweis
     node scripts/operator.mjs payment-clear <tenantId> "Vermerk"           Zahlungsabweichung nach Prüfung als geklärt markieren
     node scripts/operator.mjs pool-assignments                             Zuordnungsübersicht: Nummer, Status, Mandant, Route, Ruhezeit
     node scripts/operator.mjs pool-stats                                   Bestand (frei/reserviert/zugewiesen/Quarantäne/gesperrt) und Warnschwelle
     node scripts/operator.mjs pool-config [quarantine=<Tage>] [low=<Anzahl>]  Quarantänefrist nach Rückgabe/Löschung bzw. Warnschwelle (Mail an TELVO_OPERATOR_EMAIL)
     node scripts/operator.mjs pool-block <+49…> <Tage|-> "Grund"           Nummer sperren (nur freie/ruhende; „-“ = unbefristet)
     node scripts/operator.mjs pool-unblock <+49…>                          Quarantäne/Sperre vorzeitig beenden
     node scripts/operator.mjs pool-return <+49…> [Tage] "Grund"            zugeordnete Nummer zurücknehmen (Route weg, Quarantäne)
     node scripts/operator.mjs pool-sweep                                   abgelaufene Ruhezeiten/Sperren freigeben (läuft sonst automatisch im Dienst)
     node scripts/operator.mjs tel-state                                    Routing-Zustand und Anzahl offener/fehlgeschlagener Provider-Ereignisse
     node scripts/operator.mjs tel-events [received|failed|dead|processed]  Provider-Ereignisse (Dead-Letter: dead)
     node scripts/operator.mjs tel-retry <ereignisId>                       fehlgeschlagenes/totes Ereignis erneut verarbeiten
     node scripts/operator.mjs mail-stats                                   E-Mail-Ausgang: wartend, gesendet, fehlgeschlagen, zurückgewiesen
     node scripts/operator.mjs mail-dead                                    Dead-Letter: dauerhaft fehlgeschlagene/zurückgewiesene Mails (ohne Inhalt)
     node scripts/operator.mjs mail-requeue <id>                            fehlgeschlagene Mail erneut einreihen
     node scripts/operator.mjs mail-suppress <adresse> "Grund" | mail-unsuppress <adresse> | mail-suppressions   Unterdrückungsliste
     node scripts/operator.mjs mail-preview <vorlage> [--html] | --list     Vorlage mit Beispieldaten anzeigen (ohne Datenbank, ohne Versand)
     node scripts/operator.mjs due-erasures                                 Mandanten, deren Löschkarenz (14 Tage) abgelaufen ist
     node scripts/operator.mjs retention                                   Aufbewahrungsfristen anzeigen (PLATZHALTER sind gekennzeichnet)
     node scripts/operator.mjs retention-set <regel> <tage> [bestaetigt]   Frist ändern; „bestaetigt“ = rechtlich bestätigt (entfernt die Platzhalter-Kennzeichnung)
     node scripts/operator.mjs purge                                       Abgelaufene Daten gemäß Aufbewahrungsfristen löschen (Nachweis im Betreiberprotokoll)
     node scripts/operator.mjs assist-status | assist-off | assist-on     Telvo Assist: DB-Kill-Switch anzeigen/aus/an (wirkt sofort ohne Neustart; zusätzlich ENV TELVO_ASSIST_ENABLED)
     node scripts/operator.mjs assist-usage [--days N]                      Assist-Nutzung je Tag/Art (Text/Voice, öffentlich/Portal), Tokens, Latenz, Fehler, Rate-Limit-Treffer; Kosten nur Schätzung (NULL ohne Preistabelle)
     node scripts/operator.mjs alerts                                      Betreiberhinweise (Notbremsen, z. B. Übergabe-Obergrenze)
     node scripts/operator.mjs erase <tenantId>                             Mandanten endgültig löschen (nur nach Karenz; unwiderruflich) */
import { createDb } from '../server/db/index.mjs';
import { createOperator } from '../server/modules/operator.mjs';

const [cmd, tenantId, assistantId, note] = process.argv.slice(2); const [, arg1, arg2] = [cmd, tenantId, assistantId];
if (cmd === 'mail-preview') {   // ohne Datenbank
  const { previewMail, templateNames } = await import('../server/modules/mail-preview.mjs'); const { loadConfig } = await import('../server/config.mjs');
  if (!arg1 || arg1 === '--list') { console.log(templateNames().join('\n')); process.exit(0); }
  let cfg; try { cfg = loadConfig(process.env); } catch { cfg = loadConfig({ TELVO_ALLOWED_ORIGINS: 'http://localhost' }); }
  try { const p = previewMail(arg1, cfg); console.log(process.argv.includes('--html') ? p.html : `Betreff: ${p.subject}\n\n${p.text}`); process.exit(0); } catch (e) { console.error(e.message); process.exit(2); }
}
const url = process.env.TELVO_OPERATOR_DATABASE_URL;
if (!url) { console.error('TELVO_OPERATOR_DATABASE_URL fehlt (Verbindung mit der Rolle telvo_operator).'); process.exit(2); }
const { DEV_TENANT_CTX_KEY } = await import('../server/core/tenantctx.mjs');
// Die Betreiberrolle braucht den Mandantenkontext-Schlüssel nicht (nur operator_*-Funktionen, die intern selbst signieren); ohne Wert gilt ein wirkungsloser Entwicklungsschlüssel.
const db = createDb({ connectionString: url, max: 1, tenantCtxKey: process.env.TELVO_TENANT_CTX_KEY || DEV_TENANT_CTX_KEY });
const op = createOperator({ db, eventKey: process.env.TELVO_PAYMENT_EVENT_KEY || '' });
const who = `operator:${process.env.USERNAME || process.env.USER || 'unbekannt'}`;
try {
  let out;
  if (cmd === 'requests') out = await op.openRequests();
  else if (cmd === 'due-erasures') out = await op.dueErasures();
  else if (cmd === 'confirm-subscription' && tenantId) out = await op.confirmSubscription(tenantId, who);
  else if (cmd === 'plans') out = await op.plans();
  else if (cmd === 'plan-set' && arg1) {
    const changes = {}; for (const kv of process.argv.slice(4)) { const m = /^([a-z_]+)=(.*)$/.exec(kv); if (!m) { console.error(`Ungültig: ${kv} (erwartet feld=wert)`); process.exit(2); } const [, k, v] = m; changes[k] = v === 'null' ? null : v === 'true' ? true : v === 'false' ? false : /^-?\d+$/.test(v) ? Number(v) : v; }
    out = await op.setPlan(arg1, changes, who);
  }
  else if (cmd === 'verify-payment' && arg1 && arg2) out = await op.verifyPayment(arg1, arg2, who);
  else if (cmd === 'payment-pending') out = await op.pendingPaymentVerifications();
  else if (cmd === 'payment-clear' && arg1) out = await op.clearPaymentFlag(arg1, arg2, who);
  else if (cmd === 'jobs') out = await op.jobs();
  else if (cmd === 'job' && arg1) out = await op.jobEvents(arg1);
  else if (cmd === 'retry' && arg1) out = await op.retryJob(arg1, who);
  else if (cmd === 'cancel' && arg1) out = await op.cancelJob(arg1, arg2, who);
  else if (cmd === 'activate-job' && arg1) out = await op.activateJob(arg1, who);
  else if (cmd === 'pool-add' && arg1) out = await op.poolAdd(arg1, arg2, who);
  else if (cmd === 'pool') out = await op.poolList();
  else if (cmd === 'pool-assignments') out = await op.poolAssignments();
  else if (cmd === 'pool-stats') out = await op.poolStats();
  else if (cmd === 'pool-config') { const kv = Object.fromEntries(process.argv.slice(3).map((x) => x.split('='))); out = await op.poolConfig({ quarantineDays: kv.quarantine !== undefined ? Number(kv.quarantine) : null, lowThreshold: kv.low !== undefined ? Number(kv.low) : null }, who); }
  else if (cmd === 'pool-block' && arg1) out = await op.poolBlock(arg1, process.argv[4] && process.argv[4] !== '-' ? Number(process.argv[4]) : null, process.argv[5], who);
  else if (cmd === 'pool-unblock' && arg1) out = await op.poolUnblock(arg1, who);
  else if (cmd === 'pool-return' && arg1) { const d = /^\d+$/.test(process.argv[4] || '') ? Number(process.argv[4]) : null; out = await op.poolReturn(arg1, d, d === null ? process.argv[4] : process.argv[5], who); }
  else if (cmd === 'pool-sweep') out = await op.poolSweep(who);
  else if (cmd === 'tel-state') out = await op.telephonyState();
  else if (cmd === 'tel-events') out = await op.telephonyEvents(arg1 || null);
  else if (cmd === 'tel-retry' && arg1) out = await op.telephonyEventRetry(arg1, who);
  else if (cmd === 'mail-stats') out = await op.mailStats();
  else if (cmd === 'mail-dead') out = await op.mailDead();
  else if (cmd === 'mail-requeue' && arg1) out = await op.mailRequeue(arg1, who);
  else if (cmd === 'mail-suppress' && arg1) out = await op.mailSuppress(arg1, arg2, who);
  else if (cmd === 'mail-unsuppress' && arg1) out = await op.mailUnsuppress(arg1, who);
  else if (cmd === 'mail-suppressions') out = await op.mailSuppressions();
  else if (cmd === 'retention') out = await op.retentionList();
  else if (cmd === 'retention-set' && arg1 && arg2 !== undefined) out = await op.retentionSet(arg1, arg2, note === 'bestaetigt', who);
  else if (cmd === 'purge') out = await op.purgeExpired(who);
  else if (cmd === 'alerts') out = await op.alerts();
  else if (cmd === 'assist-status') out = await op.assistStatus();
  else if (cmd === 'assist-off') out = await op.assistSet(false, who);
  else if (cmd === 'assist-on') out = await op.assistSet(true, who);
  else if (cmd === 'assist-usage') { const i = process.argv.indexOf('--days'); out = await op.assistUsage(i > 0 ? Number(process.argv[i + 1]) : 7); }
  else if (cmd === 'erase' && tenantId) out = await op.erase(tenantId, who);
  else { console.error('Aufruf: siehe Kopfkommentar von scripts/operator.mjs'); process.exit(2); }
  console.log(JSON.stringify(out));
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { await db.close(); }
