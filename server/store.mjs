/* Speicher für Anfragen. Schnittstelle bewusst klein, damit eine Datenbank/Redis ersetzbar ist.
   Rufnummern werden NIE gespeichert, nur ein HMAC-Hash zur Begrenzung (Speicherbegrenzung nach Art. 5 DSGVO). */
import { createHmac, randomBytes, randomUUID, timingSafeEqual, createHash } from 'node:crypto';

export const hmac = (secret, value) => createHmac('sha256', secret).update(String(value)).digest('hex');
const sha = (v) => createHash('sha256').update(v).digest('hex');

export function createStore({ now = Date.now, retentionMs = 24 * 3600e3, secret = randomBytes(32).toString('hex') } = {}) {
  const byId = new Map(), byIdem = new Map(), byProviderCall = new Map(), seenEvents = new Map();
  return {
    create({ scenario, phoneHash, ipHash, idemKey, consent, mode }) {
      const id = 'cb_' + randomUUID().replace(/-/g, '').slice(0, 20);
      const t = now();
      const rec = { id, status: 'angefordert', createdAt: t, updatedAt: t, history: [{ s: 'angefordert', t }], scenario, phoneHash, ipHash,
        consent: { version: consent.version, at: t }, mode, providerCallId: null, summary: null };
      byId.set(id, rec);
      if (idemKey) byIdem.set(`${ipHash}:${idemKey}`, id);
      return { rec, statusToken: this.token(id) };
    },
    /** Statusschlüssel: ableitbar (HMAC), daher nicht im Klartext gespeichert und bei Wiederholung erneut lieferbar. */
    token: (id) => hmac(secret, 'tok:' + id),
    forgetIdem(rec) { for (const [k, v] of byIdem) if (v === rec.id) byIdem.delete(k); },
    all: () => [...byId.values()],
    get: (id) => byId.get(id) || null,
    byIdem: (ipHash, key) => byId.get(byIdem.get(`${ipHash}:${key}`)) || null,
    linkProvider(rec, providerCallId) { rec.providerCallId = providerCallId; byProviderCall.set(providerCallId, rec.id); },
    byProviderCall: (pid) => byId.get(byProviderCall.get(pid)) || null,
    checkToken(rec, token) {
      if (!rec || typeof token !== 'string') return false;
      const a = Buffer.from(sha(token), 'hex'), b = Buffer.from(sha(this.token(rec.id)), 'hex');
      return timingSafeEqual(a, b);
    },
    /** Webhook-Event-ID einmalig vormerken: true = neu, false = Wiederholung. */
    markEvent(eventId) { if (seenEvents.has(eventId)) return false; seenEvents.set(eventId, now()); return true; },
    active: (isFinal) => [...byId.values()].filter((r) => !isFinal(r.status)).length,
    sweep() {
      const t = now();
      for (const [id, r] of byId) if (t - r.createdAt > retentionMs) {
        byId.delete(id); if (r.providerCallId) byProviderCall.delete(r.providerCallId);
        for (const [k, v] of byIdem) if (v === id) byIdem.delete(k);
      }
      for (const [e, ts] of seenEvents) if (t - ts > retentionMs) seenEvents.delete(e);
    },
    size: () => byId.size,
  };
}
