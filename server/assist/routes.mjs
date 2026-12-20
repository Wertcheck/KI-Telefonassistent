/* HTTP-Handler von Telvo Assist (/api/v1/assist/*). Wird aus server/api.mjs aufgerufen; Authentifizierung, CSRF, Mandantenermittlung und Fehlerformat bleiben dort.
   Vertrag: docs/telvo-assist.md und docs/openapi.json. Der Mandant kommt NIE aus dem Body: api.mjs liefert Mitgliedschaft (tenantOf) aus der Sitzung.
   Streaming: Server-Sent Events über fetch (POST); Ereignisse start, delta, tool, proposal, done, error. */
import { randomUUID } from 'node:crypto';
import { ApiError } from '../modules/identity.mjs';
import { apiSecurityHeaders } from '../core/headers.mjs';
import { subnetKey } from '../core/subnet.mjs';
import { AREAS, canPropose, portalSession, publicSession } from './context.mjs';

const ID = '([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})';
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const wantsStream = (req, b) => b.stream === true || /\btext\/event-stream\b/i.test(req.headers.accept || '');

export function createRoutes({ config, service, store, proposals, botcheck, limiter, voiceState = null }) {
  const L = config.assist.limits;
  const corsOf = (req) => (req.headers.origin && config.origins.includes(req.headers.origin) ? { 'access-control-allow-origin': req.headers.origin, 'access-control-allow-credentials': 'true' } : {});

  function sse(req, res) {
    const ac = new AbortController(); let started = false;
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    return {
      signal: ac.signal, get started() { return started; },
      emit(event, data) {
        if (!started) { started = true; res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive', ...apiSecurityHeaders(config.production), vary: 'Origin', ...corsOf(req) }); }
        if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      },
      end() { if (started && !res.writableEnded) res.end(); },
    };
  }
  const errData = (e) => (e instanceof ApiError ? { error: e.code, message: e.message, ...(e.extra?.retryAfterSec ? { retryAfterSec: e.extra.retryAfterSec } : {}) } : { error: 'intern', message: 'Interner Fehler.' });

  /** Gemeinsamer Nachrichten-Pfad (öffentlich und Portal). */
  async function post(req, res, kit, session, b) {
    if (wantsStream(req, b)) {
      const w = sse(req, res);
      try { await service.message(session, b, { emit: w.emit, signal: w.signal }); w.end(); }
      catch (e) { if (!w.started) throw e; w.emit('error', errData(e)); w.end(); }
      return;
    }
    const ac = new AbortController(); res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    kit.send(req, res, 200, await service.message(session, b, { signal: ac.signal }));
  }
  const limited = async (key, limit, windowMs, session, fn) => {
    try { fn(); } catch (e) { if (e instanceof ApiError && e.status === 429) await store.recordRateLimit(session); throw e; }
  };

  async function statusBody(session, member) {
    const st = await service.state();
    const body = { available: st.available, state: st.state, simulated: st.simulated, message: st.message, streaming: true, areas: AREAS,
      voice: { available: false, message: 'Der Sprachmodus für Telvo Assist ist noch nicht verfügbar.' },   // Sprach-Hooks existieren (assist.voice.*); Freischaltung erst mit der Voice-Umsetzung
      limits: { maxInputChars: L.maxInputChars, maxHistoryMessages: L.maxHistory, maxMessagesPerConversation: L.convMessages },
      public: { perMinute: L.publicPerMin, perDayPerNetwork: L.publicDayNet } };
    if (voiceState) { const v = await voiceState(); body.voice = { available: v.available, state: v.state, simulated: v.simulated, message: v.message }; }   // Sprachmodus (server/assist/voice.mjs)
    if (session && member) {
      const u = await store.usageToday(session);
      body.portal = { dayLimitTenant: L.tenantDay, dayLimitUser: L.userDay, remainingTenantToday: Math.max(0, L.tenantDay - u.tenant), remainingUserToday: Math.max(0, L.userDay - u.user), role: member.role, canPropose: canPropose({ kind: 'portal', role: member.role }) };
    }
    return body;
  }

  return {
    /** Öffentliche Routen (vor der Anmeldung). Gibt true zurück, wenn behandelt. */
    async pub(r, method, req, res, kit, ip, url) {
      if (r === '/assist/status' && method === 'GET') {
        kit.rate('as:st:' + ip, 60, 60e3);
        const s = await kit.optionalAuth(req); let session = null, member = null;
        if (s) { try { member = kit.tenantOf(req, s, kit.ROLES.read); session = portalSession({ tenantId: member.tenantId, userId: s.user.id, role: member.role, emailVerified: s.user.emailVerified }); } catch { /* ohne Mandant: nur öffentlicher Teil */ } }
        kit.send(req, res, 200, await statusBody(session, member)); return true;
      }
      if (r === '/assist/public/messages' && method === 'POST') {
        const origin = req.headers.origin; if (origin && !config.origins.includes(origin)) throw new ApiError(403, 'origin', 'Anfrage von dieser Herkunft nicht erlaubt.');
        const session = publicSession({ subnetHash: subnetKey(config.hashSecret, ip) });
        try { kit.rate('as:p:' + ip, L.publicPerMin, 60e3); } catch (e) { if (e.status === 429) await store.recordRateLimit(session); throw e; }
        const b = await kit.readJson(req, 16384);
        if (!b.conversationId) {   // neue Unterhaltung: Botcheck (Honeypot → stille Scheinantwort)
          const v = await botcheck.check({ hp: b.website, bt: b.bt, captcha: b.captcha, ip });
          if (v === 'invalid') throw new ApiError(400, 'botcheck', 'Bitte laden Sie die Seite neu und versuchen Sie es erneut.');
          if (v === 'honeypot') { kit.send(req, res, 200, { conversationId: randomUUID(), sessionToken: randomUUID(), message: { id: 0, role: 'assistant', text: 'Vielen Dank für Ihre Nachricht.', sources: [], followUps: [], unknown: false, supportHint: null, createdAt: new Date().toISOString() }, proposals: [], simulated: false, quota: { remainingToday: 0, limitToday: 0 } }); return true; }
        } else if (b.website) { kit.send(req, res, 404, { error: 'nicht_gefunden', message: 'Unterhaltung nicht gefunden.' }); return true; }
        await post(req, res, kit, session, { message: b.message, conversationId: b.conversationId ? str(b.conversationId, 40) : undefined, sessionToken: str(b.sessionToken, 80), area: b.area === undefined ? undefined : str(b.area, 30), stream: b.stream === true });
        return true;
      }
      // Öffentliche Unterhaltung lesen/löschen: Besitz des sessionToken (Header X-Assist-Session)
      const m = r.match(new RegExp(`^/assist/conversations/${ID}$`));
      if (m && req.headers['x-assist-session'] && ['GET', 'DELETE'].includes(method)) {
        const origin = req.headers.origin; if (origin && !config.origins.includes(origin)) throw new ApiError(403, 'origin', 'Anfrage von dieser Herkunft nicht erlaubt.');
        kit.rate('as:pc:' + ip, 60, 60e3);
        const session = publicSession({ subnetHash: subnetKey(config.hashSecret, ip) }); const token = str(req.headers['x-assist-session'], 80);
        const c = await store.getConversation(session, m[1], token); if (!c) throw new ApiError(404, 'nicht_gefunden', 'Unterhaltung nicht gefunden.');
        if (method === 'DELETE') { await store.deleteConversation(session, c.id); kit.send(req, res, 200, { ok: true }); return true; }
        kit.send(req, res, 200, { id: c.id, kind: c.kind, area: c.area, createdAt: c.createdAt, updatedAt: c.updatedAt, messages: await store.messages(session, c.id), proposals: [] }); return true;
      }
      return false;
    },

    /** Portal-Routen (angemeldet; api.mjs hat Sitzung, CSRF, MFA-Prüfung und Nutzer-Rate-Limit bereits erledigt). */
    async portal(r, method, req, res, kit, s) {
      const mk = (roles) => { const t = kit.tenantOf(req, s, roles); return { member: t, session: portalSession({ tenantId: t.tenantId, userId: s.user.id, role: t.role, emailVerified: s.user.emailVerified }) }; };
      if (r === '/assist/messages' && method === 'POST') {
        const { session } = mk(kit.ROLES.read);
        try { kit.rate('as:u:' + s.user.id, L.userPerMin, 60e3); } catch (e) { if (e.status === 429) await store.recordRateLimit(session); throw e; }
        const b = await kit.readJson(req, 16384);
        await post(req, res, kit, session, { message: b.message, conversationId: b.conversationId ? str(b.conversationId, 40) : undefined, area: b.area === undefined ? undefined : str(b.area, 30), assistantId: b.assistantId === undefined || b.assistantId === null ? undefined : str(b.assistantId, 40), stream: b.stream === true });
        return true;
      }
      if (r === '/assist/conversations' && method === 'GET') { const { session } = mk(kit.ROLES.read); kit.send(req, res, 200, { conversations: await store.listConversations(session) }); return true; }
      let m = r.match(new RegExp(`^/assist/conversations/${ID}$`));
      if (m && ['GET', 'DELETE'].includes(method)) {
        const { session } = mk(kit.ROLES.read); kit.rate('as:c:' + s.user.id, 120, 60e3);
        const c = await store.getConversation(session, m[1]); if (!c) throw new ApiError(404, 'nicht_gefunden', 'Unterhaltung nicht gefunden.');
        if (method === 'DELETE') { await store.deleteConversation(session, c.id); kit.send(req, res, 200, { ok: true }); return true; }
        kit.send(req, res, 200, { id: c.id, kind: c.kind, area: c.area, createdAt: c.createdAt, updatedAt: c.updatedAt, messages: await store.messages(session, c.id), proposals: await proposals.list(session, c.id) }); return true;
      }
      m = r.match(new RegExp(`^/assist/proposals/${ID}/(apply|dismiss)$`));
      if (m && method === 'POST') {
        const { session } = mk(kit.ROLES.edit); kit.rate('as:pr:' + s.user.id, 30, 60e3); const b = await kit.readJson(req, 4096);
        if (m[2] === 'dismiss') { kit.send(req, res, 200, await proposals.dismiss(session, m[1])); return true; }
        const out = await proposals.apply(session, m[1], { confirm: b.confirm, proposalId: b.proposalId, confirmCritical: b.confirmCritical === true });
        kit.send(req, res, 200, out, { etag: `"${out.draft.rev}"` }); return true;
      }
      if (r === '/assist/usage' && method === 'GET') {
        const { session } = mk(['owner']); const u = await store.usageToday(session);
        kit.send(req, res, 200, { day: new Date().toISOString().slice(0, 10), messagesToday: u.tenant, limitToday: L.tenantDay, remainingToday: Math.max(0, L.tenantDay - u.tenant), userLimitToday: L.userDay }); return true;
      }
      return false;
    },
  };
}
