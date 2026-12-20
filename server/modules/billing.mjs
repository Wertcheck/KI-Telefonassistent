/* Tarife und Abonnement (Telvo-Vertrag). Strikt getrennt von Buchungen/Terminen des Assistenten.
   Zahlungsanbieter: KEIN echter Anbieter angebunden (keine Freigabe/Verträge). Treiber:
     none – Tarifwahl wird nur vorgemerkt (Status „ausgewaehlt“); keine Zahlung, kein Vertragsschluss.
     mock – Testmodus: simuliert eine erfolgreiche Zahlung (simulated=true); nur außerhalb der Produktion, nie als echte Zahlung dargestellt.
     sandbox – realistische Simulation des gehosteten Checkout (Szenarien, signierte Webhooks über denselben Pfad wie „checkout“); simulated=true, nur außerhalb der Produktion.
     checkout – vorbereiteter, generischer Anbieter-Adapter (kein echter Anbieter angebunden).
   Preise/Kontingente stammen ausschließlich aus `plans`/`plan_versions` (Betreiber ändert sie per operator_plan_set); die Rechenregeln stehen in pricing.mjs.
   Zahlungsereignisse werden gegen die Erwartung geprüft (Betrag, Währung, Plan, Intervall); bei Abweichung wird NICHT aktiviert (Flag „abweichend“).
   Kartendaten werden nie verarbeitet oder gespeichert. Eine echte Anbindung (z. B. Checkout-Seite eines Anbieters + signierte Webhooks) ersetzt nur den Adapter. */
import { ApiError } from './identity.mjs';
import { amountCents, yearlyView, prorationCents, acceptableAmounts, paymentMismatches, invoiceNumber, eventMac, CURRENCY } from './pricing.mjs';

/** Erlaubte Statuswechsel – identisch zum Datenbank-Trigger subscriptions_guard (Migration 0003), der sie unabhängig vom Anwendungscode erzwingt. */
export const TRANSITIONS = { ausgewaehlt: ['aktiv', 'beendet'], aktiv: ['zahlungsproblem', 'gekuendigt', 'beendet'], zahlungsproblem: ['aktiv', 'gekuendigt', 'beendet'], gekuendigt: ['aktiv', 'beendet'], beendet: ['ausgewaehlt', 'aktiv'] };
export const EVENT_TYPES = ['payment_succeeded', 'payment_failed', 'period_renewed', 'period_ended', 'provider_canceled', 'invoice_issued', 'checkout_canceled'];
const SIMULATED = ['mock', 'sandbox'];
const IV_SQL = "CASE WHEN billing_interval = 'yearly' THEN interval '1 year' ELSE interval '1 month' END";

export function createBilling({ db, config, notify, audit, payment }) {
  const T = (tid, fn) => db.withTenant(tid, fn);
  const driver = config.paymentDriver;
  const simDriver = SIMULATED.includes(driver);
  const pvPrice = (v, interval) => (v ? amountCents({ monthlyCents: v.monthly_cents, yearlyDiscountPct: v.yearly_discount_pct }, interval) : null);
  const yearly = (p) => { const y = p.monthly_cents == null ? null : yearlyView({ monthlyCents: p.monthly_cents, yearlyDiscountPct: p.yearly_discount_pct }); return y; };
  const planView = (p) => ({ id: p.id, name: p.name, version: p.version, priceConfirmed: p.price_confirmed, yearly: yearly(p), monthlyCents: p.monthly_cents, setupCents: p.setup_cents, setupFrom: p.setup_from, includedMinutes: p.included_minutes, features: p.features, selectable: p.selectable, currency: CURRENCY });
  /** Zahlungsstatus in Kundensprache (ohne Technikbegriffe): ausstehend | aktiv | problem | gekuendigt | abweichend | beendet */
  const paymentState = (s) => !s ? null : s.payment_flag ? 'abweichend' : { ausgewaehlt: 'ausstehend', aktiv: 'aktiv', zahlungsproblem: 'problem', gekuendigt: 'gekuendigt', beendet: 'beendet' }[s.status];
  const subView = (s, pv = null, pendingName = null) => s && ({ planId: s.plan_id, planVersion: s.plan_version, status: s.status, paymentState: paymentState(s), paymentMismatch: Boolean(s.payment_flag), billingInterval: s.billing_interval, provider: s.provider, simulated: s.simulated, sandbox: s.provider === 'sandbox', periodStart: s.period_start, periodEnd: s.period_end, graceUntil: s.grace_until, cancelRequestedAt: s.cancel_requested_at, pendingPlanId: s.pending_plan_id,
    pendingPlan: s.pending_plan_id ? { id: s.pending_plan_id, name: pendingName, effectiveFrom: s.period_end } : null, effectiveFrom: s.pending_plan_id ? s.period_end : null,   // „gilt ab …“: Planwechsel wirkt erst zur Verlängerung
    priceCents: pvPrice(pv, s.billing_interval), priceConfirmed: pv ? pv.price_confirmed : null, currency: CURRENCY });
  const moveTo = (s, to) => { if (s.status !== to && !TRANSITIONS[s.status].includes(to)) throw new ApiError(409, 'zustand', `Der Wechsel von „${s.status}“ nach „${to}“ ist nicht möglich.`); };
  const pvOf = async (c, s) => s ? (await c.query('SELECT * FROM plan_versions WHERE plan_id = $1 AND version = $2', [s.plan_id, s.plan_version])).rows[0] || null : null;
  const pendingNameOf = async (c, s) => (s?.pending_plan_id ? (await c.query('SELECT name FROM plans WHERE id = $1', [s.pending_plan_id])).rows[0]?.name ?? null : null);
  const safeInt4 = (n) => (Number.isSafeInteger(n) && n >= 0 && n <= 2147483647 ? n : null);
  /** E-Mail des Inhabers (Empfänger der Zahlungsmitteilungen); nie ein Fehler nach außen. */
  const ownerOf = async (tenantId) => {
    try {
      const uid = (await T(tenantId, (c) => c.query("SELECT user_id FROM memberships WHERE role = 'owner' ORDER BY created_at LIMIT 1"))).rows[0]?.user_id; if (!uid) return null;
      const email = (await db.system(async (c) => (await c.query('SELECT email FROM users WHERE id = $1', [uid])).rows[0]))?.email; return email ? { userId: uid, email } : null;
    } catch { return null; }
  };
  const tell = async (tenantId, data) => { try { const o = await ownerOf(tenantId); if (o) await notify.send({ template: 'subscription_changed', to: o.email, userId: o.userId, tenantId, data }); } catch { /* Benachrichtigung ist nie kritisch */ } };
  const tellOperator = async (tenantId, data) => { try { if (config.operator?.email) await notify.send({ template: 'operator_payment_notice', to: config.operator.email, tenantId, data }); } catch { /* s. o. */ } };

  return {
    capabilities: () => ({ driver, realPayments: driver === 'checkout', sandbox: driver === 'sandbox', graceDays: config.payment.graceDays,
      note: driver === 'checkout' ? 'Die Zahlung erfolgt über die Checkout-Seite unseres Zahlungsanbieters.' : driver === 'sandbox' ? 'SANDBOX: Dies ist eine Simulation. Es erfolgt keine echte Zahlung und es wird kein Vertrag geschlossen.' : driver === 'mock' ? 'Testmodus: Es erfolgt keine echte Zahlung.' : 'Zahlungsabwicklung ist noch nicht aktiviert. Eine Tarifwahl wird vorgemerkt; Telvo meldet sich zur Vertragsbestätigung.' }),
    async plans() { return db.system(async (c) => (await c.query('SELECT * FROM plans ORDER BY sort')).rows.map(planView)); },
    async current(tenantId) { return T(tenantId, async (c) => { const s = (await c.query('SELECT * FROM subscriptions')).rows[0]; return s ? subView(s, await pvOf(c, s), await pendingNameOf(c, s)) : null; }); },
    /** Nur Sandbox/Checkout-Test: Referenz und erwarteter Betrag der offenen Checkout-Sitzung. */
    async checkoutInfo(tenantId) { return T(tenantId, async (c) => { const s = (await c.query('SELECT * FROM subscriptions')).rows[0]; return s ? { reference: s.provider_ref, planId: s.plan_id, interval: s.billing_interval, expectedAmountCents: s.expected_amount_cents, priceCents: pvPrice(await pvOf(c, s), s.billing_interval), status: s.status, provider: s.provider, simulated: s.simulated } : null; }); },

    /** Tarif wählen/wechseln. Upgrade gilt sofort, Downgrade zum Periodenende (nur bei aktivem Abo). */
    async select(tenantId, userId, planId, email, interval = 'monthly') {
      if (!['monthly', 'yearly'].includes(interval)) throw new ApiError(422, 'validierung', 'Ungültiges Zahlungsintervall.', { fields: { interval: 'ungueltig' } });
      const plan = await db.system(async (c) => (await c.query('SELECT * FROM plans WHERE id = $1', [String(planId)])).rows[0]);
      if (!plan) throw new ApiError(422, 'validierung', 'Unbekannter Tarif.', { fields: { planId: 'unbekannt' } });
      if (!plan.selectable) throw new ApiError(409, 'nur_auf_anfrage', 'Dieser Tarif wird individuell angeboten. Bitte nehmen Sie Kontakt auf.');
      const mock = driver === 'mock';
      const ivSql = interval === 'yearly' ? "interval '1 year'" : "interval '1 month'";
      let upgrade = null;
      const out = await T(tenantId, async (c) => {
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        if (s && s.billing_interval !== interval && !['ausgewaehlt', 'zahlungsproblem', 'beendet'].includes(s.status)) throw new ApiError(409, 'intervall_fest', 'Das Zahlungsintervall eines bezahlten Tarifs kann erst zur Verlängerung geändert werden. Bitte wenden Sie sich an den Support.');
        if (!s) {
          const r = (await c.query(`INSERT INTO subscriptions (tenant_id, plan_id, plan_version, status, provider, simulated, billing_interval, period_start, period_end, operator_ref) VALUES (app_tenant(), $1, $2, $3, $4, $5, $6, ${mock ? 'now()' : 'NULL'}, ${mock ? `now() + ${ivSql}` : 'NULL'}, $7) RETURNING *`,
            [plan.id, plan.version, mock ? 'aktiv' : 'ausgewaehlt', driver, simDriver, interval, config.operator.ref])).rows[0];
          return { sub: r, change: 'neu' };
        }
        if (s.status === 'beendet') {
          const r = (await c.query(`UPDATE subscriptions SET plan_id=$1, plan_version=$2, status=$3, provider=$4, simulated=$5, billing_interval=$8, cancel_requested_at=NULL, pending_plan_id=NULL, payment_flag=NULL, payment_flag_at=NULL, grace_until=NULL, expected_amount_cents=NULL, provider_ref=NULL, last_event_at=NULL, period_start=${mock ? 'now()' : 'NULL'}, period_end=${mock ? `now() + ${ivSql}` : 'NULL'}, operator_ref=$7 WHERE id=$6 RETURNING *`, [plan.id, plan.version, mock ? 'aktiv' : 'ausgewaehlt', driver, simDriver, s.id, config.operator.ref, interval])).rows[0];
          return { sub: r, change: 'neu' };
        }
        const ivChange = s.billing_interval !== interval;   // hier nur in ausgewaehlt/zahlungsproblem möglich (siehe oben)
        const setIv = async (row) => (ivChange ? (await c.query('UPDATE subscriptions SET billing_interval = $1 WHERE id = $2 RETURNING *', [interval, row.id])).rows[0] : row);
        if (s.plan_id === plan.id) {
          if (s.status === 'gekuendigt') { const r = (await c.query(`UPDATE subscriptions SET status='aktiv', cancel_requested_at=NULL, updated_at=now() WHERE id=$1 RETURNING *`, [s.id])).rows[0]; return { sub: r, change: 'fortgesetzt' }; }
          if (s.status === 'ausgewaehlt') { const r = (await c.query('UPDATE subscriptions SET plan_version = $1 WHERE id = $2 RETURNING *', [plan.version, s.id])).rows[0]; return { sub: await setIv(r), change: ivChange ? 'intervall_geaendert' : 'unveraendert' }; }
          if (s.pending_plan_id) { const r = (await c.query('UPDATE subscriptions SET pending_plan_id = NULL, updated_at = now() WHERE id = $1 RETURNING *', [s.id])).rows[0]; return { sub: await setIv(r), change: 'wechsel_zurueckgenommen' }; }   // vorgemerkten Wechsel wieder verwerfen
          return { sub: await setIv(s), change: ivChange ? 'intervall_geaendert' : 'unveraendert' };
        }
        const cur = (await c.query('SELECT monthly_cents FROM plans WHERE id = $1', [s.plan_id])).rows[0];
        // M4: Bei bestehendem Vertrag (aktiv, Zahlungsproblem, gekündigt) wirkt JEDER Planwechsel erst zur Verlängerung (pending_plan_id): ein Upgrade gewährt nie höhere Leistung ohne Zahlung.
        // Der Wechsel wird mit der Verlängerungszahlung (Preis des neuen Tarifs, vom Webhook gegen die Erwartung geprüft) wirksam; bis dahin gelten Preis und Kontingent des bisherigen Tarifs.
        if (['aktiv', 'zahlungsproblem', 'gekuendigt'].includes(s.status)) {
          const up = plan.monthly_cents > cur.monthly_cents;
          const r = (await c.query(`UPDATE subscriptions SET pending_plan_id=$1, updated_at=now() WHERE id=$2 RETURNING *`, [plan.id, s.id])).rows[0];
          if (up && s.status === 'aktiv' && s.period_start && s.period_end) {   // Teilbetrag NUR berechnen/anzeigen (Information; es wird nichts abgebucht)
            const oldV = await pvOf(c, s); const from = pvPrice(oldV, s.billing_interval), to = amountCents({ monthlyCents: plan.monthly_cents, yearlyDiscountPct: plan.yearly_discount_pct }, s.billing_interval);
            if (from != null && to != null) upgrade = { ...prorationCents({ fromCents: from, toCents: to, periodStart: s.period_start, periodEnd: s.period_end }), currency: CURRENCY, charged: false, effectiveFrom: s.period_end,
              note: 'Hinweis: Der Wechsel gilt erst ab der nächsten Verlängerung. Bis dahin bleiben Preis und Leistungsumfang Ihres bisherigen Tarifs bestehen; es wird nichts abgebucht.' };
          }
          return { sub: await setIv(r), change: up ? 'upgrade_vorgemerkt' : 'downgrade_vorgemerkt' };
        }
        // Noch kein bezahlter Vertrag (ausgewaehlt): reine Tarifwahl ohne Anspruch, sofort änderbar
        const r = (await c.query(`UPDATE subscriptions SET plan_id=$1, plan_version=$2, pending_plan_id=NULL, updated_at=now() WHERE id=$3 RETURNING *`, [plan.id, plan.version, s.id])).rows[0];
        return { sub: await setIv(r), change: 'gewechselt' };
      });
      if (out.change !== 'unveraendert') {
        await audit.log({ tenantId, actor: `user:${userId}`, action: `abo.${out.change}`, detail: { plan: plan.id, simulated: out.sub.simulated } });
        await notify.send({ template: 'subscription_changed', to: email, userId, tenantId, data: { simulated: out.sub.simulated, title: out.sub.status === 'aktiv' ? 'Ihr Tarif' : 'Ihre Tarifwahl', text: out.sub.pending_plan_id && out.change.endsWith('_vorgemerkt') ? `Wir haben den Wechsel auf „${plan.name}“ vorgemerkt. Er gilt ab ${out.sub.period_end ? new Date(out.sub.period_end).toLocaleDateString('de-DE') : 'der nächsten Verlängerung'}; bis dahin bleibt Ihr bisheriger Tarif bestehen.` : out.sub.status === 'aktiv' ? `Ihr Tarif „${plan.name}“ ist ${out.sub.simulated ? '(im Testmodus) ' : ''}aktiv.` : `Wir haben Ihre Tarifwahl „${plan.name}“ vorgemerkt. Es wurde keine Zahlung ausgelöst und noch kein Vertrag geschlossen; Telvo meldet sich zur Bestätigung.` } });
      }
      let checkoutUrl = null, sandbox = null;
      if (['checkout', 'sandbox'].includes(driver) && out.sub.status === 'ausgewaehlt') {   // Zahlung beim Anbieter bzw. in der Sandbox; der Abschluss kommt als signierter Webhook zurück
        const ref = `tv_${out.sub.id}`;   // Referenz zuerst speichern: ein früher Webhook wird sonst nicht zugeordnet
        const planNow = await db.system(async (c) => (await c.query('SELECT * FROM plans WHERE id = $1', [plan.id])).rows[0]);
        const amount = amountCents({ monthlyCents: planNow.monthly_cents, yearlyDiscountPct: planNow.yearly_discount_pct }, out.sub.billing_interval);
        await T(tenantId, (c) => c.query('UPDATE subscriptions SET provider_ref = $1, expected_amount_cents = $2, plan_version = $3 WHERE id = $4', [ref, amount, planNow.version, out.sub.id]));
        const co = await payment.createCheckout({ reference: ref, plan: planNow, email, interval: out.sub.billing_interval, amountCents: amount, currency: CURRENCY });
        checkoutUrl = co?.url || null; if (co?.sandbox) sandbox = { reference: ref, amountCents: amount, currency: CURRENCY, interval: out.sub.billing_interval };
        out.sub = await T(tenantId, async (c) => (await c.query('SELECT * FROM subscriptions')).rows[0]);
      }
      const [pv, pendingName] = await T(tenantId, async (c) => [await pvOf(c, out.sub), await pendingNameOf(c, out.sub)]);
      return { subscription: subView(out.sub, pv, pendingName), change: out.change, driver, ...(checkoutUrl ? { checkoutUrl } : {}), ...(sandbox ? { sandbox } : {}), ...(upgrade ? { upgrade } : {}) };
    },

    /** Webhook-Auflösung: Anbieter-Referenz → Mandant (nur die ID, über SECURITY-DEFINER-Funktion). */
    async tenantByRef(ref) { return db.system(async (c) => (await c.query('SELECT resolve_subscription_tenant($1) AS t', [ref])).rows[0].t); },
    /** Nutzung im aktuellen Abrechnungszeitraum (Gesprächsminuten gegen das Kontingent der Abo-Version). */
    async usage(tenantId) {
      return T(tenantId, async (c) => {
        const s = (await c.query('SELECT s.period_start, s.plan_id, CASE WHEN pv.plan_id IS NOT NULL THEN pv.included_minutes ELSE p.included_minutes END AS included_minutes FROM subscriptions s JOIN plans p ON p.id = s.plan_id LEFT JOIN plan_versions pv ON pv.plan_id = s.plan_id AND pv.version = s.plan_version')).rows[0];
        const from = s?.period_start || (await c.query("SELECT date_trunc('month', now()) AS d")).rows[0].d;
        const secs = Number((await c.query("SELECT coalesce(sum(quantity), 0) AS q FROM usage_events WHERE kind = 'live_seconds' AND created_at >= $1", [from])).rows[0].q);
        const used = Math.ceil(secs / 60), inc = s?.included_minutes ?? null;
        return { periodStart: from, usedMinutes: used, includedMinutes: inc, remainingMinutes: inc == null ? null : Math.max(0, inc - used), overQuota: inc != null && used > inc, planId: s?.plan_id || null };
      });
    },
    async invoices(tenantId) { return T(tenantId, async (c) => (await c.query('SELECT number, amount_cents, currency, status, issued_at, url, simulated FROM invoices ORDER BY issued_at DESC, created_at DESC LIMIT 100')).rows.map((r) => ({ number: r.number, amountCents: r.amount_cents, currency: r.currency, status: r.status, issuedAt: r.issued_at, url: r.url, simulated: r.simulated }))); },

    /** Zahlungs-/Vertragsereignis eines Anbieters (Adapter-Eingang). Idempotent über die Ereignis-ID; ungültige Übergänge und veraltete Ereignisse werden ignoriert
        und protokolliert statt den Zustand zu verfälschen (Out-of-Order-Zustellung). `verified` = Signatur wurde im Webhook-Pfad geprüft (Voraussetzung für den automatischen Betreibernachweis).
        Zahlungen werden gegen Betrag, Währung, Plan und Intervall geprüft; bei Abweichung wird das Abo NICHT aktiviert/verlängert (Flag „abweichend“). */
    async applyEvent(tenantId, ev, { verified = false } = {}) {
      const { id, type, invoice } = ev || {};
      if (typeof id !== 'string' || !id || id.length > 200) throw new ApiError(422, 'validierung', 'Ereignis-ID fehlt.');
      if (!EVENT_TYPES.includes(type)) throw new ApiError(422, 'validierung', 'Unbekannter Ereignistyp.');
      const at = ev.occurredAt && Number.isFinite(Date.parse(ev.occurredAt)) ? new Date(ev.occurredAt) : null;
      const side = { mismatch: null, failed: false, recovered: false, sub: null };
      const out = await T(tenantId, async (c) => {
        // M1: Der Ereigniskern wird gespeichert; nur der Webhook-Pfad (verified) bindet ihn mit einem HMAC (Schlüssel kennt die Datenbank nicht). sig_verified setzt niemand mehr.
        const core = { event_id: id, type, amount_cents: safeInt4(ev.amountCents), currency: typeof ev.currency === 'string' ? ev.currency.slice(0, 3) : null, plan_id: typeof ev.planId === 'string' ? ev.planId.slice(0, 40) : null, billing_interval: typeof ev.interval === 'string' ? ev.interval.slice(0, 10) : null };
        const mac = verified && config.payment.eventKey ? eventMac(config.payment.eventKey, tenantId, core) : null;
        const ins = await c.query('INSERT INTO billing_events (event_id, tenant_id, type, result, amount_cents, currency, plan_id, billing_interval, sig_mac) VALUES ($1, app_tenant(), $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (tenant_id, event_id) DO NOTHING',
          [id, type, 'angewendet', core.amount_cents, core.currency, core.plan_id, core.billing_interval, mac]);
        if (ins.rowCount === 0) return { duplicate: true };
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        const mark = (result, detail) => c.query('UPDATE billing_events SET result=$1, detail=$2 WHERE event_id=$3 AND tenant_id = app_tenant()', [result, detail ? String(detail).slice(0, 300) : null, id]);
        const ignore = async (why) => { await mark('ignoriert', why); return { applied: false }; };
        const set = (status, extra = '') => c.query(`UPDATE subscriptions SET status=$1${extra} WHERE id=$2`, [status, s.id]);
        if (type === 'invoice_issued') {
          const i = invoice || {};
          if (typeof i.id !== 'string' || typeof i.number !== 'string' || !Number.isInteger(i.amountCents) || i.amountCents < 0 || i.amountCents > 2147483647 || !['offen', 'bezahlt', 'storniert'].includes(i.status) || isNaN(Date.parse(i.issuedAt))) throw new ApiError(422, 'validierung', 'Rechnungsdaten unvollständig.');
          await c.query(`INSERT INTO invoices (tenant_id, provider_ref, number, amount_cents, currency, status, issued_at, url, operator_ref, simulated) VALUES (app_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (tenant_id, provider_ref) DO UPDATE SET status = EXCLUDED.status, url = EXCLUDED.url`,
            [i.id.slice(0, 100), i.number.slice(0, 60), i.amountCents, /^[A-Z]{3}$/.test(i.currency) ? i.currency : 'EUR', i.status, i.issuedAt, /^https:\/\//.test(i.url || '') ? i.url : null, config.operator.ref, Boolean(s?.simulated)]);
          return { applied: true, status: 'rechnung' };
        }
        if (!s) return ignore('kein_abo');
        if (at && s.last_event_at && at < new Date(s.last_event_at)) return ignore('veraltet');   // älter als ein bereits angewendetes Ereignis (Zustellung außer der Reihe)
        side.sub = s;
        let res;
        switch (type) {
          case 'payment_succeeded': {
            if (!['ausgewaehlt', 'zahlungsproblem', 'aktiv'].includes(s.status) || s.provider === 'none') return ignore('status');   // ohne Anbieter/Vertrag kein Zahlungsereignis
            // Erwartung: beim Checkout der gespeicherte Betrag; später die Preise der Abo-Version (bzw. aktuelle Version bei Verlängerung/Planwechsel)
            let amounts = [], plans = [s.plan_id];
            if (s.status === 'ausgewaehlt') { if (s.expected_amount_cents != null) amounts = [s.expected_amount_cents]; }
            else {
              const ids = [s.plan_id, s.pending_plan_id].filter(Boolean); plans = ids;
              const vs = [await pvOf(c, s), ...(await c.query('SELECT * FROM plans WHERE id = ANY($1)', [ids])).rows];
              amounts = acceptableAmounts(vs, s.billing_interval);
            }
            const bad = paymentMismatches({ amountCents: ev.amountCents, currency: ev.currency, planId: ev.planId, interval: ev.interval }, { amounts, plans, interval: s.billing_interval });
            if (bad.length) {
              await c.query("UPDATE subscriptions SET payment_flag = 'abweichend', payment_flag_at = now() WHERE id = $1", [s.id]);
              await mark('abweichend', bad.join(','));
              side.mismatch = { reasons: bad, expected: amounts, got: ev.amountCents ?? null };
              return { applied: false, mismatch: true, reasons: bad };
            }
            if (s.payment_flag) return ignore('zahlung_ungeklaert');   // N7: eine Zahlungsabweichung hebt nur der Betreiber auf (operator_payment_flag_clear); auch eine passende Folgezahlung aktiviert/verlängert bis dahin nichts
            const fresh = s.status === 'ausgewaehlt';
            await c.query(`UPDATE subscriptions SET status='aktiv', payment_flag=NULL, payment_flag_at=NULL, grace_until=NULL, period_start = CASE WHEN $2 OR period_end IS NULL OR period_end <= now() THEN now() ELSE period_start END, period_end = CASE WHEN $2 OR period_end IS NULL OR period_end <= now() THEN now() + ${IV_SQL} ELSE period_end END WHERE id=$1`, [s.id, fresh]);
            if (!ev.invoice && (s.simulated || config.payment.selfInvoice)) {   // eigener fortlaufender Beleg (Sandbox immer; echter Anbieter nur mit TELVO_PAYMENT_SELF_INVOICE=1)
              const no = (await c.query('INSERT INTO invoice_counters (tenant_id, last_no) VALUES (app_tenant(), 1) ON CONFLICT (tenant_id) DO UPDATE SET last_no = invoice_counters.last_no + 1 RETURNING last_no')).rows[0].last_no;
              await c.query(`INSERT INTO invoices (tenant_id, provider_ref, number, amount_cents, currency, status, issued_at, operator_ref, simulated, seq_no) VALUES (app_tenant(), $1, $2, $3, 'EUR', 'bezahlt', now(), $4, $5, $6)`, [`telvo:${id}`.slice(0, 100), invoiceNumber({ tenantId, seq: no, simulated: s.simulated }), ev.amountCents, config.operator.ref, s.simulated, no]);
            }
            side.recovered = s.status === 'zahlungsproblem'; res = { applied: true, status: 'aktiv' }; break;
          }
          case 'payment_failed':
            if (s.status !== 'aktiv') return ignore(s.status === 'ausgewaehlt' ? 'checkout_fehlgeschlagen' : 'status');
            await set('zahlungsproblem', `, grace_until = now() + make_interval(days => ${Number(config.payment.graceDays) | 0})`); side.failed = true; res = { applied: true, status: 'zahlungsproblem' }; break;
          case 'checkout_canceled':
            if (s.status !== 'ausgewaehlt') return ignore('status');
            res = { applied: true, status: 'ausgewaehlt' }; break;
          case 'period_renewed': {
            if (s.status !== 'aktiv') return ignore('status');
            if (s.pending_plan_id) await c.query('UPDATE subscriptions SET plan_id=pending_plan_id, pending_plan_id=NULL WHERE id=$1', [s.id]);
            // Mit der Verlängerung gelten die dann aktuellen Preise/Kontingente (Version wird nachgezogen)
            await c.query(`UPDATE subscriptions SET plan_version = (SELECT version FROM plans WHERE plans.id = subscriptions.plan_id), period_start=now(), period_end=now() + ${IV_SQL} WHERE id=$1`, [s.id]);
            res = { applied: true, status: 'aktiv' }; break;
          }
          case 'period_ended':
            if (s.status !== 'gekuendigt') return ignore('status');
            await set('beendet'); res = { applied: true, status: 'beendet' }; break;
          case 'provider_canceled':
            if (s.status === 'beendet') return ignore('status');
            await set('beendet'); res = { applied: true, status: 'beendet' }; break;
        }
        if (res?.applied && at) await c.query("UPDATE subscriptions SET last_event_at = GREATEST(coalesce(last_event_at, '-infinity'::timestamptz), $2) WHERE id = $1", [s.id, at]);
        return res;
      });
      if (out.applied) await audit.log({ tenantId, actor: 'anbieter', action: `abo.ereignis.${type}`, detail: { status: out.status, simulated: Boolean(side.sub?.simulated) } });
      if (side.mismatch) {
        await audit.log({ tenantId, actor: 'anbieter', action: 'abo.zahlung_abweichend', detail: { gruende: side.mismatch.reasons, erwartet_cent: side.mismatch.expected, erhalten_cent: side.mismatch.got, ereignis: id, simulated: Boolean(side.sub?.simulated) } });
        await tell(tenantId, { simulated: side.sub?.simulated, title: 'Zahlung wird geprüft', text: 'Eine Zahlung für Ihren Tarif konnte noch nicht eindeutig zugeordnet werden. Ihr Tarif wird erst nach unserer Prüfung freigeschaltet. Bitte veranlassen Sie keine zweite Zahlung; wir melden uns.' });
        await tellOperator(tenantId, { title: 'Zahlungsabweichung', mandant: tenantId, ereignis: id, gruende: side.mismatch.reasons.join(', '), erwartet: side.mismatch.expected.join(', ') || '-', erhalten: side.mismatch.got ?? '-', simulated: Boolean(side.sub?.simulated) });
      }
      if (side.failed) await tell(tenantId, { simulated: side.sub?.simulated, title: 'Zahlung nicht erfolgreich', text: `Die letzte Zahlung für Ihren Tarif war nicht erfolgreich. Bitte prüfen Sie Ihre Zahlungsmethode. Ihr Tarif bleibt während einer Karenzfrist von ${config.payment.graceDays} Tagen nutzbar.` });
      if (side.recovered) await tell(tenantId, { simulated: side.sub?.simulated, title: 'Zahlung eingegangen', text: 'Ihre Zahlung ist eingegangen. Ihr Tarif ist wieder ohne Einschränkung aktiv.' });
      return out;
    },

    async cancel(tenantId, userId, email) {
      const sub = await T(tenantId, async (c) => {
        const s = (await c.query('SELECT * FROM subscriptions FOR UPDATE')).rows[0];
        if (!s) throw new ApiError(404, 'kein_abo', 'Es besteht kein Abonnement.');
        if (s.status === 'ausgewaehlt') return (await c.query(`UPDATE subscriptions SET status='beendet', payment_flag=NULL, payment_flag_at=NULL, updated_at=now() WHERE id=$1 RETURNING *`, [s.id])).rows[0];
        moveTo(s, 'gekuendigt'); if (s.status === 'gekuendigt') return s;
        return (await c.query(`UPDATE subscriptions SET status='gekuendigt', cancel_requested_at=now(), pending_plan_id=NULL, updated_at=now() WHERE id=$1 RETURNING *`, [s.id])).rows[0];
      });
      await audit.log({ tenantId, actor: `user:${userId}`, action: 'abo.gekuendigt', detail: {} });
      await notify.send({ template: 'subscription_changed', to: email, userId, tenantId, data: { simulated: sub.simulated, title: 'Kündigung vorgemerkt', text: 'Wir haben Ihre Kündigung vorgemerkt. Der Tarif läuft bis zum Ende des aktuellen Abrechnungszeitraums.' } });
      return { subscription: subView(sub, ...(await T(tenantId, async (c) => [await pvOf(c, sub), await pendingNameOf(c, sub)]))) };
    },
  };
}
