/* Zahlungsanbieter-Adapter (VORBEREITET, nicht aktiviert). Treiber:
     none     – Tarifwahl wird nur vorgemerkt.
     mock     – Test: simuliert Erfolg (nie in Produktion).
     checkout – gehosteter Checkout eines Zahlungsanbieters (Kartendaten gelangen nie zu Telvo) + signierte Webhooks.
     sandbox  – realistische SIMULATION des Checkout (Szenarien über Dev-Endpunkte, signierte Webhooks über denselben Pfad wie „checkout“); nie in Produktion, Abos sind simulated=true.
   Adapter-Schnittstelle (PAYMENT_ADAPTER_CONTRACT unten; Konformitätstest: server/test/billing-config.test.mjs). Ein echter Anbieter ersetzt nur diesen Adapter:
     driver, real                      Name; real=true nur bei einem echten Anbieter
     createCheckout(req)               -> { url } (https, Weiterleitung des Kunden) | { sandbox: true }; req = { reference, plan, email, interval, amountCents, currency }
     verify(header, rawBody)           -> boolean (Signatur UND Zeitfenster, zeitkonstanter Vergleich, wirft nie)
     parseEvent(rawBody)               -> normalisiertes Ereignis | null; { id, type, reference, amountCents, currency, planId, interval, occurredAt?, invoice? }
   Die Fachlogik (Betrag/Währung/Plan/Intervall prüfen, Idempotenz, Zustandsautomat) liegt NICHT im Adapter, sondern in billing.applyEvent.
   Der Adapter ist generisch (JSON über HTTPS, Webhook-Signatur nach dem verbreiteten Schema „t=<unix>,v1=<HMAC-SHA256(t.body)>“) und muss nach der Anbieterwahl
   auf dessen konkrete API abgebildet werden. Ohne Zugangsdaten und ausdrückliche Freigabe läuft er nicht. */
import { createHmac, timingSafeEqual } from 'node:crypto';

export function signWebhook(secret, rawBody, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')}`;
}
/** Prüft Signatur und Zeitstempel (Replay-Schutz). Gibt true/false zurück, wirft nie. */
export function verifyWebhook(secret, header, rawBody, { now = Date.now(), toleranceSec = 300 } = {}) {
  try {
    const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.trim().split('=')));
    const t = Number(parts.t); if (!Number.isInteger(t) || Math.abs(now / 1000 - t) > toleranceSec || !/^[0-9a-f]{64}$/.test(parts.v1 || '')) return false;
    const exp = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
    return timingSafeEqual(exp, Buffer.from(parts.v1, 'hex'));
  } catch { return false; }
}


/** Pflichtschnittstelle eines Zahlungsadapters (wird vom Konformitätstest geprüft). */
export const PAYMENT_ADAPTER_CONTRACT = ['driver', 'real', 'createCheckout', 'verify', 'parseEvent'];
export const EVENT_FIELDS = ['id', 'type', 'reference', 'amountCents', 'currency', 'planId', 'interval'];

/** Normalisiert ein Ereignis im generischen Telvo-Format (JSON). Ein echter Anbieter bildet sein Format hier auf dasselbe Ergebnis ab. */
export function parseGenericEvent(raw) {
  let ev; try { ev = JSON.parse(raw); } catch { return null; }
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return null;
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const at = Number.isFinite(Date.parse(ev.occurredAt)) ? new Date(ev.occurredAt).toISOString() : null;
  return { id: str(ev.id, 200), type: str(ev.type, 60), reference: str(ev.reference, 100), amountCents: Number.isSafeInteger(ev.amountCents) ? ev.amountCents : null, currency: str(ev.currency, 3),
    planId: str(ev.planId, 40), interval: str(ev.interval, 10), occurredAt: at, invoice: ev.invoice && typeof ev.invoice === 'object' ? ev.invoice : undefined };
}

export function createPayment({ config, fetchImpl = fetch }) {
  const p = config.payment; const driver = config.paymentDriver;
  const tolerance = p.toleranceSec || 300;
  return {
    driver, real: driver === 'checkout',
    /** Legt beim Anbieter eine Checkout-Sitzung an und gibt NUR die https-URL zurück (Weiterleitung des Kunden). Sandbox: keine Weiterleitung, nur Kennzeichnung. */
    async createCheckout({ reference, plan, email, interval = 'monthly', amountCents = plan.monthly_cents, currency = 'EUR' }) {
      if (driver === 'sandbox') return { sandbox: true, reference };
      if (driver !== 'checkout') return null;
      const r = await fetchImpl(p.checkoutUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${p.apiKey}` }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ reference, interval, amountCents, currency, plan: { id: plan.id, name: plan.name, monthlyCents: plan.monthly_cents, setupCents: plan.setup_cents }, customerEmail: email, successUrl: p.returnBase + '#/plan?checkout=ok', cancelUrl: p.returnBase + '#/plan?checkout=abgebrochen' }) });
      if (!r.ok) throw new Error(`Checkout ${r.status}`);
      const j = await r.json(); if (typeof j?.url !== 'string' || !/^https:\/\//.test(j.url)) throw new Error('Checkout ohne https-URL');
      return { url: j.url };
    },
    verify: (header, raw) => ['checkout', 'sandbox'].includes(driver) && Boolean(p.webhookSecret) && verifyWebhook(p.webhookSecret, header, raw, { toleranceSec: tolerance }),
    parseEvent: parseGenericEvent,
    /** Nur Sandbox: signiert ein Ereignis mit dem Sandbox-Geheimnis (derselbe Prüfpfad wie beim echten Webhook). */
    sign: (raw, t) => (driver === 'sandbox' ? signWebhook(p.webhookSecret, raw, t) : null),
  };
}
