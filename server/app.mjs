/* HTTP-Schicht des Rückruf-Dienstes (Node-Standardbibliothek, keine Abhängigkeiten).
   Läuft getrennt von GitHub Pages. Siehe docs/telefonie-architektur.md. */
import http from 'node:http';
import '../src/js/telvo-phone.js';
import { CONSENT_VERSION, SCENARIOS } from './config.mjs';
import { createLogger } from './logger.mjs';
import { API_VERSION, requestIdOf } from './core/api-meta.mjs';
import { apiSecurityHeaders } from './core/headers.mjs';
import { createLimiter } from './ratelimit.mjs';
import { createStore, hmac } from './store.mjs';
import { LABEL, isFinal, transition } from './state.mjs';
import { verify } from './webhook.mjs';
import { buildDemoAssistant } from './demo.mjs';

const Phone = globalThis.TelvoPhone;
const HOUR = 3600e3, DAY = 24 * HOUR;

export function createApp({ config, provider, logger = createLogger(), now = Date.now, store, limiter, voice = null, api = null }) {
  store ||= createStore({ now, retentionMs: config.retentionHours * HOUR, secret: config.hashSecret });
  limiter ||= createLimiter({ now });
  const L = config.limits;

  const clientIp = (req) => {
    const hops = config.trustProxyHops;
    if (hops > 0) {
      const xs = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (xs.length) return xs[Math.max(0, xs.length - hops)];
    }
    return req.socket.remoteAddress || 'unknown';
  };
  const corsHeaders = (req) => {
    const o = req.headers.origin;
    return o && config.origins.includes(o) ? { 'access-control-allow-origin': o, vary: 'Origin' } : { vary: 'Origin' };
  };
  const send = (req, res, code, body, extra = {}) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...apiSecurityHeaders(config.production),
      ...corsHeaders(req), ...extra });
    res.end(data);
  };
  /** Anfragen ohne Abschluss-Ereignis (verlorener Webhook, Simulation) laufen nach Gesprächsdauer + Reserve ab und geben ihren Platz frei. */
  const reap = () => {
    const ttl = (L.callMaxSeconds + 120) * 1000, t = now();
    for (const r of store.all()) if (!isFinal(r.status) && t - r.createdAt > ttl) { r.reason = 'zeitueberschreitung'; transition(r, 'fehlgeschlagen', t, r.reason); }
  };
  const err = (req, res, code, error, message, extra) => send(req, res, code, { error, message, requestId: requestIdOf(req) }, { 'x-request-id': requestIdOf(req), 'x-telvo-api-version': API_VERSION, ...extra });

  const readBody = (req, max) => new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { if (n - c.length <= max) reject(Object.assign(new Error('zu_gross'), { code: 413 })); req.resume(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

  const view = (rec) => ({ id: rec.id, status: rec.status, statusLabel: LABEL[rec.status], mode: config.mock ? 'simulation' : 'live',
    mock: config.mock, final: isFinal(rec.status), reason: rec.reason || undefined });

  async function create(req, res) {
    const origin = req.headers.origin;
    if (config.origins.length && origin && !config.origins.includes(origin)) return err(req, res, 403, 'origin', 'Anfrage von dieser Herkunft nicht erlaubt.');
    if (config.production && !origin) return err(req, res, 403, 'origin', 'Herkunft fehlt.');
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return err(req, res, 415, 'content_type', 'Nur JSON erlaubt.');
    let raw; try { raw = await readBody(req, L.bodyBytes); } catch (e) { return err(req, res, e.code === 413 ? 413 : 400, 'body', 'Anfrage zu groß.'); }
    let b; try { b = JSON.parse(raw); } catch { return err(req, res, 400, 'json', 'Ungültige Anfrage.'); }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return err(req, res, 400, 'json', 'Ungültige Anfrage.');

    const ipHash = hmac(config.hashSecret, 'ip:' + clientIp(req));
    // Honeypot: Bots füllen das versteckte Feld. Antwort sieht normal aus, es wird nichts ausgelöst.
    if (typeof b.hp === 'string' && b.hp.trim() !== '') {
      logger.warn('callback.honeypot', { ipHash: ipHash.slice(0, 8) });
      return send(req, res, 202, { id: 'cb_' + hmac(config.hashSecret, raw).slice(0, 20), status: 'angefordert', statusLabel: LABEL.angefordert, mode: 'simulation', mock: true, final: false, statusToken: 'x' });
    }
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(key)) return err(req, res, 400, 'idempotency_key', 'Idempotency-Key fehlt oder ist ungültig.');
    if (b.consent !== true || b.consentVersion !== CONSENT_VERSION) return err(req, res, 422, 'einwilligung', 'Bitte bestätigen Sie den Datenschutzhinweis.');
    const scenario = b.scenario === undefined || b.scenario === '' ? 'allgemein' : b.scenario;
    if (!SCENARIOS.includes(scenario)) return err(req, res, 422, 'szenario', 'Unbekanntes Demo-Szenario.');
    const ph = Phone.normalize(String(b.phone ?? '').slice(0, 40), { allowed: config.allowedCountries });
    if (!ph.ok) return err(req, res, 422, 'rufnummer', ph.message, { 'x-reason': ph.reason });

    // Wiederholung mit gleichem Schlüssel: gleiche Antwort, kein zweiter Anruf.
    const prior = store.byIdem(ipHash, key);
    if (prior) return send(req, res, 200, { ...view(prior), statusToken: store.token(prior.id), replay: true });

    reap();
    const phoneHash = hmac(config.hashSecret, 'tel:' + ph.e164);
    const cool = L.phoneCooldownMin * 60e3;
    // Erst alle Grenzen prüfen, ohne zu zählen – abgelehnte Anfragen verbrauchen keine Kontingente.
    if (!limiter.peek('ip:' + ipHash, L.ipPerHour, HOUR)) return err(req, res, 429, 'zu_viele_anfragen', 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.', { 'retry-after': '3600' });
    if (cool > 0 && !limiter.peek('cool:' + phoneHash, 1, cool)) return err(req, res, 429, 'rufnummer_kurz_zuvor', 'Für diese Nummer wurde gerade erst ein Testanruf angefordert.', { 'retry-after': String(L.phoneCooldownMin * 60) });
    if (!limiter.peek('tel:' + phoneHash, L.phonePerDay, DAY)) return err(req, res, 429, 'rufnummer_limit', 'Für diese Nummer sind heute keine weiteren Testanrufe möglich.', { 'retry-after': '3600' });
    if (!limiter.peek('budget', L.dailyBudget, DAY)) return err(req, res, 503, 'tagesbudget', 'Das Kontingent für Testanrufe ist heute ausgeschöpft.', { 'retry-after': '3600' });
    if (store.active(isFinal) >= L.maxConcurrent) return err(req, res, 503, 'ausgelastet', 'Gerade sind alle Testleitungen belegt. Bitte später erneut versuchen.', { 'retry-after': '120' });
    limiter.hit('ip:' + ipHash, L.ipPerHour, HOUR);
    limiter.hit('tel:' + phoneHash, L.phonePerDay, DAY);
    limiter.hit('budget', L.dailyBudget, DAY);
    if (cool > 0) limiter.hit('cool:' + phoneHash, 1, cool);

    const { rec, statusToken } = store.create({ scenario, phoneHash, ipHash, idemKey: key, consent: { version: CONSENT_VERSION }, mode: config.mock ? 'simulation' : 'live' });
    transition(rec, 'validiert', now());
    logger.info('callback.created', { id: rec.id, scenario, provider: provider.name, phone: ph.e164 });
    try {
      const demo = buildDemoAssistant(scenario);
      const out = await provider.createOutboundCall({ to: ph.e164, requestId: rec.id, scenario, maxSeconds: L.callMaxSeconds, assistant: demo });
      store.linkProvider(rec, out.providerCallId);
      transition(rec, 'wartend', now());
    } catch (e) {
      rec.reason = e.providerError || 'anbieter_fehler';
      store.forgetIdem(rec);                       // Wiederholung darf einen neuen Versuch auslösen
      limiter.undo('tel:' + phoneHash); limiter.undo('budget'); if (cool > 0) limiter.undo('cool:' + phoneHash);   // nie gestarteter Anruf zählt nicht
      transition(rec, 'fehlgeschlagen', now(), rec.reason);
      logger.error('callback.provider_error', { id: rec.id, reason: rec.reason });
      return err(req, res, 502, 'anbieter', 'Der Testanruf konnte gerade nicht gestartet werden. Bitte versuchen Sie es später erneut.');
    }
    return send(req, res, 202, { ...view(rec), statusToken });
  }

  const authRec = (req, res, id) => {
    const rec = store.get(id);
    const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-status-token'];
    if (!rec || !store.checkToken(rec, tok)) { err(req, res, 404, 'nicht_gefunden', 'Anfrage nicht gefunden.'); return null; }
    return rec;
  };

  async function webhook(req, res, name) {
    if (name !== provider.name) return err(req, res, 404, 'unbekannt', 'Unbekannter Anbieter.');
    let raw; try { raw = await readBody(req, L.webhookBodyBytes); } catch (e) { return err(req, res, e.code === 413 ? 413 : 400, 'body', 'Anfrage zu groß.'); }
    const v = verify({ secret: config.webhookSecret, header: req.headers['x-telvo-signature'], rawBody: raw, now: now() });
    if (!v.ok) { logger.warn('webhook.rejected', { reason: v.reason }); return err(req, res, 401, 'signatur', 'Signatur ungültig.'); }
    let payload; try { payload = JSON.parse(raw); } catch { return err(req, res, 400, 'json', 'Ungültige Nutzlast.'); }
    const ev = provider.handleProviderWebhook(payload);
    if (!ev) return send(req, res, 200, { ignored: true });     // unbekannte Ereignisse quittieren, damit der Anbieter nicht wiederholt
    const rec = store.byProviderCall(ev.providerCallId);
    // Unbekannter Anruf (z. B. Ereignis vor der Verknüpfung): nicht quittieren und nicht vormerken, damit der Anbieter es erneut zustellt.
    if (!rec) return err(req, res, 409, 'noch_unbekannt', 'Anruf noch nicht bekannt, bitte erneut zustellen.');
    if (!store.markEvent(`${name}:${ev.eventId}`)) return send(req, res, 200, { duplicate: true });
    const changed = transition(rec, ev.status, now(), ev.reason);
    if (changed && ev.reason) rec.reason = ev.reason;
    logger.info('webhook.applied', { id: rec.id, status: rec.status, changed });
    return send(req, res, 200, { ok: true, changed });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'); const p = url.pathname;
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...corsHeaders(req), 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type,idempotency-key,authorization,x-status-token,if-match,if-none-match,x-tenant-id,x-request-id,x-telvo-client,x-assist-session,x-assist-voice-token', 'access-control-max-age': '600' });
        return res.end();
      }
      if (p === '/healthz') return send(req, res, 200, { ok: true, mode: config.mock ? 'simulation' : 'live',
        voice: voice ? 'bereit' : (config.voice?.configured ? 'nicht gestartet' : 'nicht konfiguriert'), voiceMissing: voice || config.production ? undefined : config.voice?.missing });
      if (api && await api(req, res, url)) return;
      if (p === '/api/v1/voice/webhooks/openai' && req.method === 'POST') {
        if (!voice) return err(req, res, 503, 'voice_nicht_konfiguriert', 'Sprachdienst ist nicht konfiguriert.');
        let raw; try { raw = await readBody(req, config.voice.limits.bodyBytes); } catch (e) { return err(req, res, e.code === 413 ? 413 : 400, 'body', 'Anfrage zu groß.'); }
        const out = await voice.handleWebhook({ rawBody: raw, headers: req.headers });
        return send(req, res, out.status, out.body);
      }
      if (p === '/api/v1/callback-requests' && req.method === 'POST') return await create(req, res);
      let m = p.match(/^\/api\/v1\/callback-requests\/(cb_[a-f0-9]{20})$/);
      if (m && req.method === 'GET') { const r = authRec(req, res, m[1]); return r && send(req, res, 200, view(r)); }
      if (m && req.method === 'DELETE') {
        const r = authRec(req, res, m[1]); if (!r) return;
        if (r.providerCallId && !isFinal(r.status)) { try { await provider.terminateCall(r.providerCallId); } catch { /* Status trotzdem abschließen */ } }
        if (!isFinal(r.status)) transition(r, 'abgeschlossen', now(), 'abgebrochen');
        return send(req, res, 200, view(r));
      }
      m = p.match(/^\/api\/v1\/webhooks\/([a-z]+)$/);
      if (m && req.method === 'POST') return await webhook(req, res, m[1]);
      return err(req, res, 404, 'nicht_gefunden', 'Nicht gefunden.');
    } catch (e) {
      logger.error('http.unhandled', { message: e.message });
      if (!res.headersSent) err(req, res, 500, 'intern', 'Interner Fehler.');
    }
  });
  const timer = setInterval(() => { store.sweep(); limiter.sweep(); }, 10 * 60e3); timer.unref();
  return { server, store, limiter, close: () => { clearInterval(timer); server.close(); } };
}
