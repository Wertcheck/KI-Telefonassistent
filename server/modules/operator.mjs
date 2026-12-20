/* Betreiberschritte (Telvo-intern). Läuft über eine EIGENE Datenbankverbindung mit der Rolle telvo_operator, die nur die operator_*-Funktionen ausführen darf
   (Migration 0004). Die Kunden-API (telvo_app) kann diese Schritte nicht ausführen – auch nicht bei einer Lücke im Anwendungscode, soweit es die Datenbank-Trigger abdecken (Assistent nur als Entwurf, Abo-Aktivierung nur mit Zahlungsweg, Provider „manuell", Löschzeitpunkt). Restrisiko: Provider „mock"/„checkout" lässt sich auf SQL-Ebene nicht von der Anwendung unterscheiden; „mock" ist deshalb in Produktion per Konfiguration verboten.
   Aufrufer: scripts/operator.mjs (Produktion) und – nur lokal/Test mit TELVO_DEV_OPERATOR=1 – die Dev-Endpunkte. */
import { ApiError } from './identity.mjs';
import { isUuid } from '../db/index.mjs';
import { validatePlanChanges, eventMac } from './pricing.mjs';

const map = (e) => {
  if (e.code === 'TV001') return new ApiError(409, 'zustand', e.message.replace(/^.*?: ?/, '') || 'Zustandswechsel nicht zulässig.');
  if (e.code === 'TV002') return new ApiError(404, 'nicht_gefunden', 'Nicht gefunden.');
  if (e.code === 'TV003') return new ApiError(409, 'vertrag', e.message);
  if (e.code === 'TV004') return new ApiError(422, 'validierung', e.message);
  return e;
};
export function createOperator({ db, eventKey = '' }) {
  const need = (...ids) => { for (const i of ids) if (!isUuid(i)) throw new ApiError(422, 'validierung', 'Ungültige ID.'); };
  const e164 = (d) => { if (!/^\+[1-9][0-9]{6,14}$/.test(String(d))) throw new ApiError(422, 'validierung', 'Rufnummer im E.164-Format erwartet.'); };
  const mail = (m) => { if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(String(m))) throw new ApiError(422, 'validierung', 'Ungültige E-Mail-Adresse.'); };
  const run = async (sql, params) => { try { return (await db.system((c) => c.query(sql, params))).rows; } catch (e) { throw map(e); } };
  return {
    async confirmSubscription(tenantId, actor) { need(tenantId); const r = (await run('SELECT * FROM operator_confirm_subscription($1,$2)', [tenantId, actor]))[0]; return { subscription: { planId: r.plan_id, status: r.status, provider: 'manuell', simulated: false } }; },
    /** Einzige Aktivierungsstelle: die Datenbank prüft Freigabe, Test, reservierte Rufnummer und aktiven, nicht simulierten Vertrag selbst. */
    async activateJob(jobId, actor) { need(jobId); return { status: (await run('SELECT operator_activate_job($1,$2) AS s', [jobId, actor]))[0].s }; },
    jobs: () => run('SELECT * FROM operator_jobs()'),
    jobEvents: (jobId) => { need(jobId); return run('SELECT * FROM operator_job_events($1)', [jobId]); },
    async retryJob(jobId, actor) { need(jobId); await run('SELECT operator_job_retry($1,$2)', [jobId, actor]); return { ok: true }; },
    async cancelJob(jobId, note, actor) { need(jobId); await run('SELECT operator_job_cancel($1,$2,$3)', [jobId, note || 'Vom Betreiber abgebrochen.', actor]); return { ok: true }; },
    async poolAdd(did, provider, actor) { if (!/^\+[1-9][0-9]{6,14}$/.test(String(did))) throw new ApiError(422, 'validierung', 'Rufnummer im E.164-Format erwartet.'); await run('SELECT operator_pool_add($1,$2,$3)', [did, String(provider || 'unbekannt').slice(0, 60), actor]); return { ok: true }; },
    poolList: () => run('SELECT * FROM operator_pool_list()'),
    // Rufnummern-Pool (Migration 0008)
    poolAssignments: () => run('SELECT * FROM operator_pool_assignments()'),
    async poolStats() { return (await run('SELECT * FROM operator_pool_stats()'))[0]; },
    async poolConfig({ quarantineDays = null, lowThreshold = null }, actor) {
      for (const [v, max] of [[quarantineDays, 365], [lowThreshold, 1000]]) if (v !== null && !(Number.isInteger(v) && v >= 0 && v <= max)) throw new ApiError(422, 'validierung', 'Ungültiger Wert.');
      return (await run('SELECT * FROM operator_pool_config($1,$2,$3)', [quarantineDays, lowThreshold, actor]))[0];
    },
    async poolBlock(did, days, reason, actor) { e164(did); return { status: (await run('SELECT operator_pool_block($1,$2,$3,$4) AS s', [did, days ?? null, reason || 'Vom Betreiber gesperrt.', actor]))[0].s }; },
    async poolUnblock(did, actor) { e164(did); return { status: (await run('SELECT operator_pool_unblock($1,$2) AS s', [did, actor]))[0].s }; },
    async poolReturn(did, days, reason, actor) { e164(did); return { status: (await run('SELECT operator_pool_return($1,$2,$3,$4) AS s', [did, days ?? null, reason || 'Vom Betreiber zurückgenommen.', actor]))[0].s }; },
    async poolSweep(actor) { return { released: (await run('SELECT operator_pool_sweep($1) AS n', [actor]))[0].n }; },
    telephonyEvents: (status = null, limit = 50) => run('SELECT * FROM operator_telephony_events($1,$2)', [status, limit]),
    async telephonyEventRetry(id, actor) { if (!/^\d{1,15}$/.test(String(id))) throw new ApiError(422, 'validierung', 'Ungültige ID.'); return { status: (await run('SELECT operator_telephony_event_retry($1,$2) AS s', [id, actor]))[0].s }; },
    async telephonyState() { return (await run('SELECT * FROM operator_telephony_state()'))[0]; },
    // E-Mail (Migration 0008)
    async mailStats() { return (await run('SELECT * FROM operator_mail_stats()'))[0]; },
    mailDead: (limit = 50) => run('SELECT * FROM operator_mail_dead($1)', [limit]),
    async mailRequeue(id, actor) { if (!/^\d{1,15}$/.test(String(id))) throw new ApiError(422, 'validierung', 'Ungültige ID.'); return { status: (await run('SELECT operator_mail_requeue($1,$2) AS s', [id, actor]))[0].s }; },
    async mailSuppress(email, reason, actor) { mail(email); await run('SELECT operator_mail_suppress($1,$2,$3)', [email, reason || 'Vom Betreiber unterdrückt.', actor]); return { ok: true }; },
    async mailUnsuppress(email, actor) { mail(email); return { removed: (await run('SELECT operator_mail_unsuppress($1,$2) AS r', [email, actor]))[0].r }; },
    mailSuppressions: () => run('SELECT * FROM operator_mail_suppressions()'),
    openRequests: () => run('SELECT * FROM operator_open_requests()'),
    dueErasures: () => run('SELECT * FROM operator_due_erasures()'),
    /** Tarifkonfiguration (Quelle der Wahrheit: Tabelle plans). Änderungen erzeugen eine neue Version; bestehende Abos behalten ihre Version bis zur Verlängerung. */
    plans: () => run('SELECT * FROM operator_plans()'),
    async setPlan(planId, changes, actor) {
      const v = validatePlanChanges(changes); if (!v.ok) throw new ApiError(422, 'validierung', 'Ungültige Tarifwerte.', { fields: v.errors });
      if (!/^[a-z][a-z0-9_]{1,30}$/.test(String(planId))) throw new ApiError(422, 'validierung', 'Ungültige Tarif-ID.');
      const r = (await run('SELECT operator_plan_set($1,$2::jsonb,$3) AS v', [planId, JSON.stringify(v.values), actor]))[0]; return { planId, version: r.v };
    },
    /** Betreibernachweis der Zahlung (nur echte, nicht simulierte Anbieterabos; die Datenbank gleicht Betrag/Währung/Plan/Intervall erneut ab). */
    async verifyPayment(tenantId, eventId, actor) {
      need(tenantId); if (!eventKey) throw new ApiError(409, 'konfiguration', 'TELVO_PAYMENT_EVENT_KEY fehlt: ohne den Schlüssel kann kein Zahlungsereignis geprüft werden.');
      const id = String(eventId || '').slice(0, 200);
      const ev = (await run('SELECT * FROM operator_payment_event($1,$2)', [tenantId, id]))[0];   // Ereigniskern aus der Datenbank; der HMAC wird HIER (mit dem Schlüssel, den die Datenbank nie kennt) neu berechnet
      const mac = ev?.sig_mac ? eventMac(eventKey, tenantId, ev) : '';   // ohne gespeicherten HMAC (nie über den Webhook geprüft) weist die Datenbank mit der passenden Meldung ab
      return { verified: (await run('SELECT operator_verify_payment($1,$2,$3,$4) AS v', [tenantId, id, actor, mac]))[0].v };
    },
    pendingPaymentVerifications: () => run('SELECT * FROM operator_pending_payment_verifications()'),
    async clearPaymentFlag(tenantId, note, actor) { need(tenantId); return { cleared: (await run('SELECT operator_payment_flag_clear($1,$2,$3) AS v', [tenantId, String(note || ''), actor]))[0].v }; },
    /** Automatischer Abgleich (TELVO_PAYMENT_AUTOVERIFY=1, Standard AUS): setzt den Nachweis nur, wenn die Datenbank die Prüfung besteht; Fehler eines Mandanten stoppen die übrigen nicht. */
    async autoVerifyPayments({ max = 20, logger } = {}) {
      const rows = await this.pendingPaymentVerifications(); let verified = 0, rejected = 0;
      for (const r of rows.slice(0, max)) { try { if ((await this.verifyPayment(r.tenant_id, r.event_id, 'worker:payment-autoverify')).verified) verified++; } catch (e) { rejected++; logger?.warn?.('payment.autoverify_abgelehnt', { message: e.message }); } }
      return { pending: rows.length, verified, rejected };
    },
    /** Aufbewahrung: Fristen anzeigen/ändern (confirmed = rechtlich bestätigt; sonst bleibt die Platzhalter-Kennzeichnung) und Abgelaufenes löschen (Nachweis im Betreiberprotokoll). */
    retentionList: () => run('SELECT * FROM operator_retention_list()'),
    async retentionSet(key, days, confirmed, actor) { const n = Number(days); if (!/^[a-z_]{1,40}$/.test(String(key)) || !Number.isInteger(n) || n < 0 || n > 36500) throw new ApiError(422, 'validierung', 'Regel oder Tage ungültig (0–36500).'); await run('SELECT operator_retention_set($1,$2,$3,$4)', [key, n, Boolean(confirmed), actor]); return { ok: true }; },
    async purgeExpired(actor) { return (await run('SELECT operator_purge_expired($1) AS r', [actor]))[0].r; },
    /** Telvo Assist (Migration 0012): DB-Schalter (Kill-Switch ohne Neustart) und Nutzungsauswertung (ohne Inhalte; Kosten nur Schätzungen/NULL). */
    async assistStatus() { return (await run('SELECT * FROM operator_assist_status()'))[0]; },
    async assistSet(enabled, actor) { await run('SELECT operator_assist_set($1,$2)', [Boolean(enabled), actor]); return { enabled: Boolean(enabled) }; },
    assistUsage: (days = 7) => run('SELECT * FROM operator_assist_usage($1)', [Math.min(400, Math.max(1, Number(days) || 7))]),
    alerts: (limit = 50) => run('SELECT * FROM operator_alerts($1)', [Math.min(200, Math.max(1, Number(limit) || 50))]),
    async erase(tenantId, actor) { need(tenantId); await run('SELECT operator_erase_tenant($1,$2)', [tenantId, actor]); return { ok: true }; },
  };
}
