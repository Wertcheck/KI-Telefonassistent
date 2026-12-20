/* Tarife und Abonnement (Telvo-Vertrag). Strikt getrennt von Buchungen/Terminen des Assistenten.
   Zahlungsanbieter: KEIN echter Anbieter angebunden (keine Freigabe/Verträge). Treiber:
     none – Tarifwahl wird nur vorgemerkt (Status „ausgewaehlt“); keine Zahlung, kein Vertragsschluss.
     mock – Testmodus: simuliert eine erfolgreiche Zahlung (simulated=true); nur außerhalb der Produktion, nie als echte Zahlung dargestellt.
   Kartendaten werden nie verarbeitet oder gespeichert. Eine echte Anbindung (z. B. Checkout-Seite eines Anbieters + signierte Webhooks) ersetzt nur den Adapter. */
import { ApiError } from './identity.mjs';

/** Erlaubte Statuswechsel – identisch zum Datenbank-Trigger subscriptions_guard (Migration 0003), der sie unabhängig vom Anwendungscode erzwingt. */
export const TRANSITIONS = { ausgewaehlt: ['aktiv', 'beendet'], aktiv: ['zahlungsproblem', 'gekuendigt', 'beendet'], zahlungsproblem: ['aktiv', 'gekuendigt', 'beendet'], gekuendigt: ['aktiv', 'beendet'], beendet: ['ausgewaehlt', 'aktiv'] };
export const EVENT_TYPES = ['payment_succeeded', 'payment_failed', 'period_renewed', 'period_ended', 'provider_canceled', 'invoice_issued'];

export function createBilling({ db, config, notify, audit, payment }) {
  const T = (tid, fn) => db.withTenant(tid, fn);
  const yearly = (p) => p.monthly_cents == null ? null : { discountPct: p.yearly_discount_pct, perMonthCents: Math.round(p.monthly_cents * (100 - p.yearly_discount_pct) / 100), totalCents: Math.round(p.monthly_cents * 12 * (100 - p.yearly_discount_pct) / 100) };
  const planView = (p) => ({ id: p.id, name: p.name, priceConfirmed: p.price_confirmed, yearly: yearly(p), monthlyCents: p.monthly_cents, setupCents: p.setup_cents, setupFrom: p.setup_from, includedMinutes: p.included_minutes, features: p.features, selectable: p.selectable });
  const subView = (s) => s && ({ planId: s.plan_id, status: s.status, billingInterval: s.billing_interval, provider: s.provider, simulated: s.simulated, periodEnd: s.period_end, cancelRequestedAt: s.cancel_requested_at, pendingPlanId: s.pending_plan_id });
  const moveTo = (s, to) => { if (s.status !== to && !TRANSITIONS[s.status].includes(to)) throw new ApiError(409, 'zustand', `Der Wechsel von „${s.status}“ nach „${to}“ ist nicht möglich.`); };

  return {
    capabilities: () => ({ driver: config.paymentDriver, realPayments: config.paymentDriver === 'checkout', note: config.paymentDriver === 'checkout' ? 'Die Zahlung erfolgt über die Checkout-Seite unseres Zahlungsanbieters.' : config.paymentDriver === 'mock' ? 'Testmodus: Es erfolgt keine echte Zahlung.' : 'Zahlungsabwicklung ist noch nicht aktiviert. Eine Tarifwahl wird vorgemerkt; Telvo meldet sich zur Vertragsbestätigung.' }),
    async plans() { return db.system(async (c) => (await c.query('SELECT * FROM plans ORDER BY sort')).rows.map(planView)); },
    async current(tenantId) { return T(tenantId, async (c) => subView((await c.query('SELECT * FROM subscriptions')).rows[0]) || null); },

    /** Tarif wählen/wechseln. Upgrade gilt sofort, Downgrade zum Periodenende (nur bei aktivem Abo). */
    async select(tenantId, userId, planId, email, interval = 'monthly') {
      if (!['monthly', 'yearly'].includes(interval)) throw new ApiError(422, 'validierung', 'Ungültiges Zahlungsintervall.', { fields: { interval: 'ungueltig' } });
      const plan = await db.system(async (c) => (await c.query('SELECT * FROM plans WHERE id = $1', [String(planId)])).rows[0]);
      if (!plan) throw new ApiError(422, 'validierung', 'Unbekannter Tarif.', { fields: { planId: 'unbekannt' } });
      if (!plan.selectable) throw new ApiError(409, 'nur_auf_anfrage', 'Dieser Tarif wird individuell angeboten. Bitte nehmen Sie Kontakt auf.');
      const out = await T(tenantId, async (c) => {
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        if (s && s.billing_interval !== interval && !['ausgewaehlt', 'zahlungsproblem', 'beendet'].includes(s.status)) throw new ApiError(409, 'intervall_fest', 'Das Zahlungsintervall eines bezahlten Tarifs kann erst zur Verlängerung geändert werden. Bitte wenden Sie sich an den Support.');
        const mock = config.paymentDriver === 'mock';
        if (!s) {
          const st = mock ? 'aktiv' : 'ausgewaehlt';
          const r = (await c.query(`INSERT INTO subscriptions (tenant_id, plan_id, plan_version, status, provider, simulated, period_start, period_end, operator_ref) VALUES (app_tenant(), $1, $2, $3, $4, $5, ${mock ? 'now()' : 'NULL'}, ${mock ? "now() + interval '1 month'" : 'NULL'}, $6) RETURNING *`,
            [plan.id, plan.version, st, config.paymentDriver, mock, config.operator.ref])).rows[0];
          return { sub: r, change: 'neu' };
        }
        if (s.status === 'beendet') {
          const r = (await c.query(`UPDATE subscriptions SET plan_id=$1, plan_version=$2, status=$3, provider=$4, simulated=$5, cancel_requested_at=NULL, pending_plan_id=NULL, period_start=${mock ? 'now()' : 'NULL'}, period_end=${mock ? "now() + interval '1 month'" : 'NULL'}, operator_ref=$7 WHERE id=$6 RETURNING *`, [plan.id, plan.version, mock ? 'aktiv' : 'ausgewaehlt', config.paymentDriver, mock, s.id, config.operator.ref])).rows[0];
          return { sub: r, change: 'neu' };
        }
        if (s.plan_id === plan.id) { if (s.status === 'gekuendigt') { const r = (await c.query(`UPDATE subscriptions SET status='aktiv', cancel_requested_at=NULL, updated_at=now() WHERE id=$1 RETURNING *`, [s.id])).rows[0]; return { sub: r, change: 'fortgesetzt' }; } return { sub: s, change: 'unveraendert' }; }
        const cur = (await c.query('SELECT monthly_cents FROM plans WHERE id = $1', [s.plan_id])).rows[0];
        const down = s.status === 'aktiv' && plan.monthly_cents < cur.monthly_cents;
        if (down) { const r = (await c.query(`UPDATE subscriptions SET pending_plan_id=$1, updated_at=now() WHERE id=$2 RETURNING *`, [plan.id, s.id])).rows[0]; return { sub: r, change: 'downgrade_vorgemerkt' }; }
        const r = (await c.query(`UPDATE subscriptions SET plan_id=$1, plan_version=$2, pending_plan_id=NULL, updated_at=now() WHERE id=$3 RETURNING *`, [plan.id, plan.version, s.id])).rows[0];
        return { sub: r, change: 'gewechselt' };
      });
      if (out.sub.billing_interval !== interval && ['ausgewaehlt', 'zahlungsproblem'].includes(out.sub.status) || (out.change === 'neu' && out.sub.billing_interval !== interval)) {
        out.sub = (await T(tenantId, (c) => c.query('UPDATE subscriptions SET billing_interval = $1 WHERE id = $2 RETURNING *', [interval, out.sub.id]))).rows[0];   // Intervallwechsel nur vor der Zahlung; bei aktivem Abo gilt das bestehende Intervall bis zur Verlängerung
      }
      if (out.change !== 'unveraendert') {
        await audit.log({ tenantId, actor: `user:${userId}`, action: `abo.${out.change}`, detail: { plan: plan.id, simulated: out.sub.simulated } });
        await notify.send({ template: 'subscription_changed', to: email, userId, tenantId, data: { simulated: out.sub.simulated, title: out.sub.status === 'aktiv' ? 'Ihr Tarif' : 'Ihre Tarifwahl', text: out.sub.status === 'aktiv' ? `Ihr Tarif „${plan.name}“ ist ${out.sub.simulated ? '(im Testmodus) ' : ''}aktiv.` : `Wir haben Ihre Tarifwahl „${plan.name}“ vorgemerkt. Es wurde keine Zahlung ausgelöst und noch kein Vertrag geschlossen; Telvo meldet sich zur Bestätigung.` } });
      }
      let checkoutUrl = null;
      if (config.paymentDriver === 'checkout' && out.sub.status === 'ausgewaehlt') {   // Zahlung beim Anbieter; der Abschluss kommt als signierter Webhook zurück
        const ref = `tv_${out.sub.id}`;   // Referenz zuerst speichern: ein früher Webhook wird sonst nicht zugeordnet
        await T(tenantId, (c) => c.query('UPDATE subscriptions SET provider_ref = $1 WHERE id = $2', [ref, out.sub.id]));
        const co = await payment.createCheckout({ reference: ref, plan, email, interval: out.sub.billing_interval, amountCents: out.sub.billing_interval === 'yearly' ? yearly(plan).totalCents : plan.monthly_cents });
        checkoutUrl = co.url;
      }
      return { subscription: subView(out.sub), change: out.change, driver: config.paymentDriver, ...(checkoutUrl ? { checkoutUrl } : {}) };
    },


    /** Zahlungs-/Vertragsereignis eines Anbieters (Adapter-Eingang; kein HTTP-Endpunkt, solange kein Anbieter mit signierten Webhooks angebunden ist).
        Idempotent über die Ereignis-ID; ungültige Übergänge werden ignoriert und protokolliert statt den Zustand zu verfälschen (Out-of-Order-Zustellung). */
    /** Webhook-Auflösung: Anbieter-Referenz → Mandant (nur die ID, über SECURITY-DEFINER-Funktion). */
    async tenantByRef(ref) { return db.system(async (c) => (await c.query('SELECT resolve_subscription_tenant($1) AS t', [ref])).rows[0].t); },
    /** Nutzung im aktuellen Abrechnungszeitraum (Gesprächsminuten gegen Kontingent). */
    async usage(tenantId) {
      return T(tenantId, async (c) => {
        const s = (await c.query('SELECT s.period_start, s.plan_id, p.included_minutes FROM subscriptions s JOIN plans p ON p.id = s.plan_id')).rows[0];
        const from = s?.period_start || (await c.query("SELECT date_trunc('month', now()) AS d")).rows[0].d;
        const secs = Number((await c.query("SELECT coalesce(sum(quantity), 0) AS q FROM usage_events WHERE kind = 'live_seconds' AND created_at >= $1", [from])).rows[0].q);
        const used = Math.ceil(secs / 60), inc = s?.included_minutes ?? null;
        return { periodStart: from, usedMinutes: used, includedMinutes: inc, remainingMinutes: inc == null ? null : Math.max(0, inc - used), overQuota: inc != null && used > inc, planId: s?.plan_id || null };
      });
    },
    async invoices(tenantId) { return T(tenantId, async (c) => (await c.query('SELECT number, amount_cents, currency, status, issued_at, url FROM invoices ORDER BY issued_at DESC LIMIT 100')).rows.map((r) => ({ number: r.number, amountCents: r.amount_cents, currency: r.currency, status: r.status, issuedAt: r.issued_at, url: r.url }))); },
    async applyEvent(tenantId, { id, type, invoice }) {
      if (typeof id !== 'string' || !id || id.length > 200) throw new ApiError(422, 'validierung', 'Ereignis-ID fehlt.');
      if (!EVENT_TYPES.includes(type)) throw new ApiError(422, 'validierung', 'Unbekannter Ereignistyp.');
      const out = await T(tenantId, async (c) => {
        const ins = await c.query('INSERT INTO billing_events (event_id, tenant_id, type, result) VALUES ($1, app_tenant(), $2, $3) ON CONFLICT (tenant_id, event_id) DO NOTHING', [id, type, 'angewendet']);
        if (ins.rowCount === 0) return { duplicate: true };
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        const set = (status, extra = '') => c.query(`UPDATE subscriptions SET status=$1${extra} WHERE id=$2`, [status, s.id]);
        if (type === 'invoice_issued') {
          const i = invoice || {};
          if (typeof i.id !== 'string' || typeof i.number !== 'string' || !Number.isInteger(i.amountCents) || i.amountCents < 0 || !['offen', 'bezahlt', 'storniert'].includes(i.status) || isNaN(Date.parse(i.issuedAt))) throw new ApiError(422, 'validierung', 'Rechnungsdaten unvollständig.');
          await c.query(`INSERT INTO invoices (tenant_id, provider_ref, number, amount_cents, currency, status, issued_at, url, operator_ref) VALUES (app_tenant(), $1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (tenant_id, provider_ref) DO UPDATE SET status = EXCLUDED.status, url = EXCLUDED.url`,
            [i.id.slice(0, 100), i.number.slice(0, 60), i.amountCents, /^[A-Z]{3}$/.test(i.currency) ? i.currency : 'EUR', i.status, i.issuedAt, /^https:\/\//.test(i.url || '') ? i.url : null, config.operator.ref]);
          return { applied: true, status: 'rechnung' };
        }
        const ignore = async () => { await c.query("UPDATE billing_events SET result='ignoriert' WHERE event_id=$1 AND tenant_id = app_tenant()", [id]); return { applied: false }; };
        if (!s) return ignore();
        switch (type) {
          case 'payment_succeeded':
            if (!['ausgewaehlt', 'zahlungsproblem', 'aktiv'].includes(s.status) || s.provider === 'none') return ignore();   // ohne Anbieter/Vertrag kein Zahlungsereignis
            await set('aktiv', ", period_start=now(), period_end=now() + CASE WHEN billing_interval = 'yearly' THEN interval '1 year' ELSE interval '1 month' END"); return { applied: true, status: 'aktiv' };
          case 'payment_failed':
            if (s.status !== 'aktiv') return ignore();
            await set('zahlungsproblem'); return { applied: true, status: 'zahlungsproblem' };
          case 'period_renewed':
            if (s.status !== 'aktiv') return ignore();
            if (s.pending_plan_id) { const p = (await c.query('SELECT version FROM plans WHERE id=$1', [s.pending_plan_id])).rows[0]; await c.query('UPDATE subscriptions SET plan_id=pending_plan_id, plan_version=$2, pending_plan_id=NULL WHERE id=$1', [s.id, p.version]); }
            await c.query("UPDATE subscriptions SET period_start=now(), period_end=now() + CASE WHEN billing_interval = 'yearly' THEN interval '1 year' ELSE interval '1 month' END WHERE id=$1", [s.id]); return { applied: true, status: 'aktiv' };
          case 'period_ended':
            if (s.status !== 'gekuendigt') return ignore();
            await set('beendet'); return { applied: true, status: 'beendet' };
          case 'provider_canceled':
            if (s.status === 'beendet') return ignore();
            await set('beendet'); return { applied: true, status: 'beendet' };
        }
      });
      if (out.applied) await audit.log({ tenantId, actor: 'anbieter', action: `abo.ereignis.${type}`, detail: { status: out.status } });
      return out;
    },

    async cancel(tenantId, userId, email) {
      const sub = await T(tenantId, async (c) => {
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        if (!s) throw new ApiError(404, 'kein_abo', 'Es besteht kein Abonnement.');
        if (s.status === 'ausgewaehlt') return (await c.query(`UPDATE subscriptions SET status='beendet', updated_at=now() WHERE id=$1 RETURNING *`, [s.id])).rows[0];
        moveTo(s, 'gekuendigt'); if (s.status === 'gekuendigt') return s;
        return (await c.query(`UPDATE subscriptions SET status='gekuendigt', cancel_requested_at=now(), pending_plan_id=NULL, updated_at=now() WHERE id=$1 RETURNING *`, [s.id])).rows[0];
      });
      await audit.log({ tenantId, actor: `user:${userId}`, action: 'abo.gekuendigt', detail: {} });
      await notify.send({ template: 'subscription_changed', to: email, userId, tenantId, data: { simulated: sub.simulated, title: 'Kündigung vorgemerkt', text: 'Wir haben Ihre Kündigung vorgemerkt. Der Tarif läuft bis zum Ende des aktuellen Abrechnungszeitraums.' } });
      return { subscription: subView(sub) };
    },
  };
}
