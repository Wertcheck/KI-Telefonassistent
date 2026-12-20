/* Zahlungsanbieter-Adapter (VORBEREITET, nicht aktiviert). Treiber:
     none     – Tarifwahl wird nur vorgemerkt.
     mock     – Test: simuliert Erfolg (nie in Produktion).
     checkout – gehosteter Checkout eines Zahlungsanbieters (Kartendaten gelangen nie zu Telvo) + signierte Webhooks.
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

export function createPayment({ config, fetchImpl = fetch }) {
  const p = config.payment;
  return {
    driver: config.paymentDriver,
    /** Legt beim Anbieter eine Checkout-Sitzung an und gibt NUR die https-URL zurück (Weiterleitung des Kunden). */
    async createCheckout({ reference, plan, email, interval = 'monthly', amountCents = plan.monthly_cents }) {
      if (config.paymentDriver !== 'checkout') return null;
      const r = await fetchImpl(p.checkoutUrl, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${p.apiKey}` }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ reference, interval, amountCents, plan: { id: plan.id, name: plan.name, monthlyCents: plan.monthly_cents, setupCents: plan.setup_cents }, customerEmail: email, successUrl: p.returnBase + '#/plan?checkout=ok', cancelUrl: p.returnBase + '#/plan?checkout=abgebrochen' }) });
      if (!r.ok) throw new Error(`Checkout ${r.status}`);
      const j = await r.json(); if (typeof j?.url !== 'string' || !/^https:\/\//.test(j.url)) throw new Error('Checkout ohne https-URL');
      return { url: j.url };
    },
    verify: (header, raw) => Boolean(p.webhookSecret) && verifyWebhook(p.webhookSecret, header, raw),
  };
}
