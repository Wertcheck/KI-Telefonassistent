/* Tarife und Abonnement (Telvo-Vertrag). Strikt getrennt von Buchungen/Terminen des Assistenten.
   Zahlungsanbieter: KEIN echter Anbieter angebunden (keine Freigabe/Verträge). Treiber:
     none – Tarifwahl wird nur vorgemerkt (Status „ausgewaehlt“); keine Zahlung, kein Vertragsschluss.
     mock – Testmodus: simuliert eine erfolgreiche Zahlung (simulated=true); nur außerhalb der Produktion, nie als echte Zahlung dargestellt.
   Kartendaten werden nie verarbeitet oder gespeichert. Eine echte Anbindung (z. B. Checkout-Seite eines Anbieters + signierte Webhooks) ersetzt nur den Adapter. */
import { ApiError } from './identity.mjs';

/** Erlaubte Statuswechsel – identisch zum Datenbank-Trigger subscriptions_guard (Migration 0003), der sie unabhängig vom Anwendungscode erzwingt. */
export const TRANSITIONS = { ausgewaehlt: ['aktiv', 'beendet'], aktiv: ['zahlungsproblem', 'gekuendigt', 'beendet'], zahlungsproblem: ['aktiv', 'gekuendigt', 'beendet'], gekuendigt: ['aktiv', 'beendet'], beendet: ['ausgewaehlt', 'aktiv'] };
export const EVENT_TYPES = ['payment_succeeded', 'payment_failed', 'period_renewed', 'period_ended', 'provider_canceled'];

export function createBilling({ db, config, notify, audit }) {
  const T = (tid, fn) => db.withTenant(tid, fn);
  const planView = (p) => ({ id: p.id, name: p.name, monthlyCents: p.monthly_cents, setupCents: p.setup_cents, setupFrom: p.setup_from, includedMinutes: p.included_minutes, features: p.features, selectable: p.selectable });
  const subView = (s) => s && ({ planId: s.plan_id, status: s.status, provider: s.provider, simulated: s.simulated, periodEnd: s.period_end, cancelRequestedAt: s.cancel_requested_at, pendingPlanId: s.pending_plan_id });
  const moveTo = (s, to) => { if (s.status !== to && !TRANSITIONS[s.status].includes(to)) throw new ApiError(409, 'zustand', `Der Wechsel von „${s.status}“ nach „${to}“ ist nicht möglich.`); };

  return {
    capabilities: () => ({ driver: config.paymentDriver, realPayments: false, note: config.paymentDriver === 'mock' ? 'Testmodus: Es erfolgt keine echte Zahlung.' : 'Zahlungsabwicklung ist noch nicht aktiviert. Eine Tarifwahl wird vorgemerkt; Telvo meldet sich zur Vertragsbestätigung.' }),
    async plans() { return db.system(async (c) => (await c.query('SELECT * FROM plans ORDER BY sort')).rows.map(planView)); },
    async current(tenantId) { return T(tenantId, async (c) => subView((await c.query('SELECT * FROM subscriptions')).rows[0]) || null); },

    /** Tarif wählen/wechseln. Upgrade gilt sofort, Downgrade zum Periodenende (nur bei aktivem Abo). */
    async select(tenantId, userId, planId, email) {
      const plan = await db.system(async (c) => (await c.query('SELECT * FROM plans WHERE id = $1', [String(planId)])).rows[0]);
      if (!plan) throw new ApiError(422, 'validierung', 'Unbekannter Tarif.', { fields: { planId: 'unbekannt' } });
      if (!plan.selectable) throw new ApiError(409, 'nur_auf_anfrage', 'Dieser Tarif wird individuell angeboten. Bitte nehmen Sie Kontakt auf.');
      const out = await T(tenantId, async (c) => {
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        const mock = config.paymentDriver === 'mock';
        if (!s) {
          const st = mock ? 'aktiv' : 'ausgewaehlt';
          const r = (await c.query(`INSERT INTO subscriptions (tenant_id, plan_id, plan_version, status, provider, simulated, period_start, period_end) VALUES (app_tenant(), $1, $2, $3, $4, $5, ${mock ? 'now()' : 'NULL'}, ${mock ? "now() + interval '1 month'" : 'NULL'}) RETURNING *`,
            [plan.id, plan.version, st, config.paymentDriver, mock])).rows[0];
          return { sub: r, change: 'neu' };
        }
        if (s.status === 'beendet') {
          const r = (await c.query(`UPDATE subscriptions SET plan_id=$1, plan_version=$2, status=$3, provider=$4, simulated=$5, cancel_requested_at=NULL, pending_plan_id=NULL, period_start=${mock ? 'now()' : 'NULL'}, period_end=${mock ? "now() + interval '1 month'" : 'NULL'} WHERE id=$6 RETURNING *`, [plan.id, plan.version, mock ? 'aktiv' : 'ausgewaehlt', config.paymentDriver, mock, s.id])).rows[0];
          return { sub: r, change: 'neu' };
        }
        if (s.plan_id === plan.id) { if (s.status === 'gekuendigt') { const r = (await c.query(`UPDATE subscriptions SET status='aktiv', cancel_requested_at=NULL, updated_at=now() WHERE id=$1 RETURNING *`, [s.id])).rows[0]; return { sub: r, change: 'fortgesetzt' }; } return { sub: s, change: 'unveraendert' }; }
        const cur = (await c.query('SELECT monthly_cents FROM plans WHERE id = $1', [s.plan_id])).rows[0];
        const down = s.status === 'aktiv' && plan.monthly_cents < cur.monthly_cents;
        if (down) { const r = (await c.query(`UPDATE subscriptions SET pending_plan_id=$1, updated_at=now() WHERE id=$2 RETURNING *`, [plan.id, s.id])).rows[0]; return { sub: r, change: 'downgrade_vorgemerkt' }; }
        const r = (await c.query(`UPDATE subscriptions SET plan_id=$1, plan_version=$2, pending_plan_id=NULL, updated_at=now() WHERE id=$3 RETURNING *`, [plan.id, plan.version, s.id])).rows[0];
        return { sub: r, change: 'gewechselt' };
      });
      if (out.change !== 'unveraendert') {
        await audit.log({ tenantId, actor: `user:${userId}`, action: `abo.${out.change}`, detail: { plan: plan.id, simulated: out.sub.simulated } });
        await notify.send({ template: 'subscription_changed', to: email, userId, tenantId, data: { simulated: out.sub.simulated, title: out.sub.status === 'aktiv' ? 'Ihr Tarif' : 'Ihre Tarifwahl', text: out.sub.status === 'aktiv' ? `Ihr Tarif „${plan.name}“ ist ${out.sub.simulated ? '(im Testmodus) ' : ''}aktiv.` : `Wir haben Ihre Tarifwahl „${plan.name}“ vorgemerkt. Es wurde keine Zahlung ausgelöst und noch kein Vertrag geschlossen; Telvo meldet sich zur Bestätigung.` } });
      }
      return { subscription: subView(out.sub), change: out.change, driver: config.paymentDriver };
    },


    /** Betreiberschritt (kein Kundenzugriff): Telvo bestätigt eine vorgemerkte Tarifwahl als Vertrag (Rechnung, Provider „manuell“, keine Online-Zahlung). */
    async operatorConfirm(tenantId, operator = 'operator') {
      const sub = await T(tenantId, async (c) => {
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        if (!s) throw new ApiError(404, 'kein_abo', 'Es besteht kein Abonnement.');
        if (s.status !== 'ausgewaehlt') throw new ApiError(409, 'zustand', `Nur eine vorgemerkte Tarifwahl kann bestätigt werden (Status „${s.status}“).`);
        return (await c.query(`UPDATE subscriptions SET status='aktiv', provider='manuell', simulated=false, period_start=now(), period_end=now() + interval '1 month' WHERE id=$1 RETURNING *`, [s.id])).rows[0];
      });
      await audit.log({ tenantId, actor: operator, action: 'abo.vertrag_bestaetigt', detail: { plan: sub.plan_id } });
      return { subscription: subView(sub) };
    },

    /** Zahlungs-/Vertragsereignis eines Anbieters (Adapter-Eingang; kein HTTP-Endpunkt, solange kein Anbieter mit signierten Webhooks angebunden ist).
        Idempotent über die Ereignis-ID; ungültige Übergänge werden ignoriert und protokolliert statt den Zustand zu verfälschen (Out-of-Order-Zustellung). */
    async applyEvent(tenantId, { id, type }) {
      if (typeof id !== 'string' || !id || id.length > 200) throw new ApiError(422, 'validierung', 'Ereignis-ID fehlt.');
      if (!EVENT_TYPES.includes(type)) throw new ApiError(422, 'validierung', 'Unbekannter Ereignistyp.');
      const out = await T(tenantId, async (c) => {
        const ins = await c.query('INSERT INTO billing_events (event_id, tenant_id, type, result) VALUES ($1, app_tenant(), $2, $3) ON CONFLICT (tenant_id, event_id) DO NOTHING', [id, type, 'angewendet']);
        if (ins.rowCount === 0) return { duplicate: true };
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        const set = (status, extra = '') => c.query(`UPDATE subscriptions SET status=$1${extra} WHERE id=$2`, [status, s.id]);
        const ignore = async () => { await c.query("UPDATE billing_events SET result='ignoriert' WHERE event_id=$1 AND tenant_id = app_tenant()", [id]); return { applied: false }; };
        if (!s) return ignore();
        switch (type) {
          case 'payment_succeeded':
            if (!['ausgewaehlt', 'zahlungsproblem', 'aktiv'].includes(s.status) || s.provider === 'none') return ignore();   // ohne Anbieter/Vertrag kein Zahlungsereignis
            await set('aktiv', ", period_start=now(), period_end=now() + interval '1 month'"); return { applied: true, status: 'aktiv' };
          case 'payment_failed':
            if (s.status !== 'aktiv') return ignore();
            await set('zahlungsproblem'); return { applied: true, status: 'zahlungsproblem' };
          case 'period_renewed':
            if (s.status !== 'aktiv') return ignore();
            if (s.pending_plan_id) { const p = (await c.query('SELECT version FROM plans WHERE id=$1', [s.pending_plan_id])).rows[0]; await c.query('UPDATE subscriptions SET plan_id=pending_plan_id, plan_version=$2, pending_plan_id=NULL WHERE id=$1', [s.id, p.version]); }
            await c.query("UPDATE subscriptions SET period_start=now(), period_end=now() + interval '1 month' WHERE id=$1", [s.id]); return { applied: true, status: 'aktiv' };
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
