/* Orchestrierung von Telvo Assist (Text; Voice nutzt dieselben Bausteine über index.mjs):
   Verfügbarkeit → Eingabe-Normalisierung → Bereich/Assistent prüfen → Kontingent reservieren → Unterhaltung → Kontext (Wissensbasis, Portal-Auszug) → Provider-/Tool-Schleife
   → Ausgabeprüfung (Schema, Bereinigung, Geheimnisse, Anweisungs-Leck, Status-Ehrlichkeit) → Speichern → Nutzung/Kosten.
   Das Modell ist nicht vertrauenswürdig: seine Ausgabe wird validiert, bereinigt und nie als HTML/Code behandelt. */
import { randomBytes } from 'node:crypto';
import { ApiError } from '../modules/identity.mjs';
import { validate } from './schema.mjs';
import { sanitizeInput, detectInjection, cleanOutput, redactSecrets, fold } from './text.mjs';
import { AREAS, AREA_PATHS, PLAN_ROLES, buildInstructions, canPropose, configExcerpt, contextMessage, isPortal, newCanary } from './context.mjs';
import { AssistProviderError, customerError } from './provider.mjs';

export const ANSWER_WIRE = { name: 'telvo_assist_antwort', schema: { type: 'object', additionalProperties: false, required: ['antwort', 'unsicher', 'folgefragen', 'quellen'],
  properties: { antwort: { type: 'string' }, unsicher: { type: 'boolean' }, folgefragen: { type: 'array', items: { type: 'string' } }, quellen: { type: 'array', items: { type: 'string' } } } } };
const ANSWER_LOCAL = { type: 'object', additionalProperties: false, required: ['antwort', 'unsicher', 'folgefragen', 'quellen'],
  properties: { antwort: { type: 'string', maxLength: 6000 }, unsicher: { type: 'boolean' }, folgefragen: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 300 } }, quellen: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 80 } } } };

const GREETING = /^(hallo|hi|hey|guten (tag|morgen|abend)|moin|servus|gr(ü|ue)ß gott)( telvo| assist)?[\s!.,]*$/i;
const THANKS = /^(danke|vielen dank|dankeschön|dankeschoen|super danke|ok danke)[\s!.,]*$/i;
const HONEST = /geplant|nicht verfügbar|noch nicht|derzeit nicht|nicht angebunden|nicht produktiv|nicht freigegeben|nicht festgelegt|nicht zugesagt/i;
const CLAIMS_AVAILABLE = /(ist|sind|wird|werden)\s+(bereits\s+|schon\s+)?(verfügbar|nutzbar|möglich|freigeschaltet)|können sie (jetzt|bereits|schon) nutzen/i;

/** Extrahiert das Feld „antwort“ aus einem gestreamten JSON-Text fortlaufend; gibt nur an Wortgrenzen aus (Schlüssel/Muster werden vor dem Schwärzen nie zerschnitten). */
export function createAnswerExtractor(onText, secrets = []) {
  let buf = '', pos = 0, state = 'seek', pending = '', emitted = 0, leaked = false;
  // Anweisungs-Leck im Strom: Marker der Systemanweisung (und die Canary-Kennung über `secrets`) werden geschwärzt, bevor Text den Server verlässt. Marker enthalten kein Leerzeichen und werden daher nie an Wortgrenzen zerschnitten.
  const out = (s) => { let t = redactSecrets(s.replace(/[<>\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''), secrets); if (/INTERNE-RICHTLINIE/i.test(t)) { leaked = true; t = t.replace(/INTERNE-RICHTLINIE/gi, '[entfernt]'); } if (secrets.some((x) => typeof x === 'string' && x.length >= 8 && s.includes(x))) leaked = true; if (t) { emitted += t.length; onText(t); } };
  const flushWords = () => { const i = Math.max(pending.lastIndexOf(' '), pending.lastIndexOf('\n')); if (i >= 0) { out(pending.slice(0, i + 1)); pending = pending.slice(i + 1); } };
  const ESC = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/' };
  return {
    feed(chunk) {
      buf += chunk;
      if (state === 'seek') { const m = /"antwort"\s*:\s*"/.exec(buf); if (!m) return; pos = m.index + m[0].length; state = 'str'; }
      if (state === 'str') {
        let s = '';
        while (pos < buf.length) {
          const c = buf[pos];
          if (c === '\\') { const n = buf[pos + 1]; if (n === undefined) break; if (n === 'u') { if (pos + 6 > buf.length) break; s += String.fromCharCode(parseInt(buf.slice(pos + 2, pos + 6), 16) || 63); pos += 6; continue; } s += ESC[n] ?? ''; pos += 2; continue; }
          if (c === '"') { state = 'done'; pos++; break; }
          s += c; pos++;
        }
        pending += s; if (state === 'done') { out(pending); pending = ''; } else flushWords();
      }
    },
    reset() { buf = ''; pos = 0; state = 'seek'; pending = ''; },
    get emitted() { return emitted; },
    get leaked() { return leaked; },
  };
}

export function costEstimate(prices, { inputTokens = 0, outputTokens = 0, cachedTokens = 0, audioSeconds = 0, kind = 'text' }) {
  if (!prices) return null;
  if (kind === 'voice') return prices.voicePerMinute == null ? null : Math.round((audioSeconds / 60) * prices.voicePerMinute * 1e6);
  if (prices.textInputPerMTok == null || prices.textOutputPerMTok == null) return null;
  const cached = Math.min(cachedTokens, inputTokens);
  return Math.round((inputTokens - cached) * prices.textInputPerMTok + cached * (prices.textCachedInputPerMTok ?? prices.textInputPerMTok) + outputTokens * prices.textOutputPerMTok);
}

const isSim = (p) => p.simulated === true || p.real === false;   // fake-Treiber ODER Basis-URL ohne echten OpenAI-Host (Test/Fake-Server)

export function createService({ config, knowledge, getProvider, store, tools, assistants, provisioning, billing, audit, logger }) {
  const L = config.assist.limits, canary = newCanary();
  const secrets = () => [canary, config.assist.apiKey, config.voice?.apiKey, config.voice?.webhookSecret, config.hashSecret, config.tenantCtxKey].filter((x) => typeof x === 'string' && x.length >= 8);
  const supportHint = () => knowledge.supportText + (config.operator?.email ? ` Kontakt: ${config.operator.email}` : '');
  const vis = (s) => (s.kind === 'public' ? 'public' : 'portal');

  /** Verfügbarkeitszustand (Kill-Switch ENV + DB, Konfiguration, Freigabe). */
  async function state() {
    const a = config.assist, p = getProvider();
    const mk = (st, message) => ({ state: st, available: st === 'aktiv' || st === 'simuliert', simulated: st === 'simuliert', message: message || null });
    if (!a.enabled) return mk('deaktiviert', 'Telvo Assist ist derzeit nicht verfügbar.');
    if (!(await store.dbEnabled())) return mk('deaktiviert', 'Telvo Assist ist derzeit nicht verfügbar.');
    if (p.initError === 'nicht_freigegeben') return mk('nicht_freigegeben', 'Telvo Assist ist noch nicht freigeschaltet.');
    if (p.id === 'none') return mk('nicht_konfiguriert', 'Telvo Assist ist noch nicht eingerichtet.');
    return mk(isSim(p) ? 'simuliert' : 'aktiv', isSim(p) ? 'Simulationsmodus: Antworten stammen aus einer festen Wissensbasis, nicht von einem KI-Modell.' : null);
  }
  const unavailable = (st) => new ApiError(503, st.state === 'deaktiviert' ? 'assist_deaktiviert' : st.state === 'nicht_freigegeben' ? 'assist_nicht_freigegeben' : 'assist_nicht_konfiguriert', st.message);

  async function portalContext(s, hits) {
    const ctx = { art: 'portal', area: s.area, rolle: s.role, canPropose: canPropose(s) };
    ctx.bereichshilfe = knowledge.areaEntries(s.area).slice(0, 3).map((h) => ({ id: h.id, titel: h.titel, status: h.status, text: h.text.slice(0, 900), rueckfragen: h.rueckfragen, beispiele: h.beispiele }));
    if (s.assistantId) {
      try {
        const a = await assistants.get(s.tenantId, s.assistantId); const model = a.draft?.model || a.active?.model;
        if (model) { ctx.config = configExcerpt(model, s.area); ctx.branche = ctx.config.branche || null; }
        ctx.assistent = { status: a.status, aktiveVersion: a.activeVersion, entwurfRev: a.draft?.rev ?? null };
        if (['wizard', 'onboarding', 'dashboard', 'allgemein', 'tarif'].includes(s.area)) {
          const o = await provisioning.status(s.tenantId, s.assistantId, { emailVerified: s.emailVerified });
          ctx.onboarding = { schritte: o.steps.map((x) => ({ id: x.id, status: x.state })), naechster: o.next, auftrag: o.job ? { stufe: o.job.stage, modus: o.job.mode } : null };
        }
        if (PLAN_ROLES.includes(s.role) && ['tarif', 'onboarding', 'allgemein', 'wizard'].includes(s.area)) {
          const sub = await billing.current(s.tenantId); if (sub) ctx.tarif = { plan: sub.planId, status: sub.status, simuliert: Boolean(sub.simulated) };   // nur Name/Status
        }
      } catch (e) { logger?.warn?.('assist.kontext_fehler', { message: e?.message }); }
    }
    return ctx;
  }

  const sourceView = (ids, known) => ids.filter((id, i) => known.has(id) && ids.indexOf(id) === i).slice(0, 4).map((id) => { const k = known.get(id); return { id, title: k.titel, status: k.status }; });

  /** Eine Nachricht verarbeiten. `emit(event, data)` aktiviert Streaming. */
  async function message(session0, req, { emit = null, signal = null } = {}) {
    const st = await state(); if (!st.available) throw unavailable(st);
    const provider = getProvider();
    const { text, tooLong } = sanitizeInput(req.message, L.maxInputChars);
    if (!text) throw new ApiError(422, 'validierung', 'Bitte geben Sie eine Nachricht ein.', { fields: { message: 'erforderlich' } });
    if (tooLong) throw new ApiError(422, 'eingabe_zu_lang', `Bitte fassen Sie sich kürzer (höchstens ${L.maxInputChars} Zeichen).`, { max: L.maxInputChars });
    const pub = session0.kind === 'public';
    const area = pub ? 'allgemein' : (AREAS.includes(req.area || 'allgemein') ? (req.area || 'allgemein') : null);
    if (!area) throw new ApiError(422, 'bereich_ungueltig', 'Unbekannter Bereich.', { allowed: AREAS });
    if (pub && req.area && req.area !== 'allgemein') throw new ApiError(422, 'bereich_ungueltig', 'Öffentlich ist nur der Bereich „allgemein“ möglich.');

    // Unterhaltung / Assistent (IDOR: alles gegen Sitzung/Mandant geprüft)
    let session = { ...session0, area }; let conv = null;
    if (req.conversationId) {
      conv = await store.getConversation(session, req.conversationId, req.sessionToken);
      if (!conv) throw new ApiError(404, 'nicht_gefunden', 'Unterhaltung nicht gefunden.');
      if (conv.messageCount >= L.convMessages) throw new ApiError(409, 'unterhaltung_zu_lang', 'Diese Unterhaltung ist zu lang. Bitte starten Sie eine neue.');
    }
    if (!pub) {
      let assistantId = req.assistantId || conv?.assistantId || null;
      if (req.assistantId !== undefined && req.assistantId !== null && !/^[0-9a-f-]{36}$/i.test(String(req.assistantId))) throw new ApiError(422, 'validierung', 'Ungültige assistantId.', { fields: { assistantId: 'ungueltig' } });
      if (assistantId) await assistants.get(session.tenantId, assistantId);   // RLS: fremde/unbekannte ID → 404 nicht_gefunden
      else assistantId = (await assistants.list(session.tenantId))[0]?.id || null;
      session = { ...session, assistantId };
    }
    const flags = detectInjection(text); if (flags.length) { logger?.warn?.('assist.injektionsverdacht', { muster: flags.join(','), art: session.kind }); }

    // Kontingent VOR dem Providerauftrag
    const res = await store.reserve(session, { kind: 'text', limits: L });
    if (!res.ok) throw new ApiError(429, 'kontingent_erschoepft', pub ? 'Für heute ist das Kontingent für Fragen an Telvo Assist erreicht. Bitte versuchen Sie es morgen erneut oder nutzen Sie den Support.' : 'Das Tageskontingent für Telvo Assist ist erreicht. Bitte versuchen Sie es morgen erneut.', { scope: res.scope });
    let deltaSent = false; if (emit) { const raw = emit; emit = (e, d) => { if (e === 'delta') deltaSent = true; raw(e, d); }; }
    const t0 = Date.now(); const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    let sessionToken = null, convId = conv?.id || null;
    const finish = (status, extra = {}) => store.finish(session, res.id, { status, provider: provider.id, model: provider.model, latencyMs: Date.now() - t0, ...usage, cost: costEstimate(config.assist.prices, usage), flags: flags.length ? ['injektion_verdacht'] : [], conversationId: convId, ...extra }).catch((e) => logger?.error?.('assist.nutzung_fehler', { message: e?.message }));
    try {
      if (!conv) {
        if (pub) sessionToken = randomBytes(24).toString('base64url');
        conv = await store.createConversation(session, { area, assistantId: session.assistantId || null, token: sessionToken });
        convId = conv.id;
      } else if (conv.area !== area && !pub) await store.setConversationArea(session, conv.id, area);
      session = { ...session, conversationId: convId };
      const history = (L.maxHistory ? (await store.messages(session, convId, L.maxHistory)) : []).map((m) => ({ role: m.role, content: m.text.slice(0, 1200) }));
      await store.appendMessage(session, convId, 'user', text, flags.length ? { flags: ['injektion_verdacht'] } : {});
      emit?.('start', { conversationId: convId, ...(sessionToken ? { sessionToken } : {}), simulated: isSim(provider) });

      // Retrieval (öffentlich: nur öffentliche Einträge)
      const prevUser = [...history].reverse().find((m) => m.role === 'user')?.content || '';
      let hits = knowledge.search(text, { visibility: vis(session), k: 4, area });
      if (!hits.length && prevUser && text.split(/\s+/).length <= 6) hits = knowledge.search(prevUser + ' ' + text, { visibility: vis(session), k: 4, area });
      const known = new Map(hits.map((h) => [h.id, h]));
      const reply = async (answer, { unknown = false, sources = [], followUps = [] } = {}) => finalize({ antwort: answer, unknown, sources, followUps });

      async function finalize({ antwort, unknown, sources, followUps, proposalsOut = [] }) {
        const meta = { sources, followUps, ...(unknown ? { unknown: true } : {}), ...(proposalsOut.length ? { proposalIds: proposalsOut.map((p) => p.id) } : {}) };
        const saved = await store.appendMessage(session, convId, 'assistant', antwort, meta);
        await finish('ok');
        const message = { id: saved.id, role: 'assistant', createdAt: saved.createdAt, text: antwort, sources, followUps, unknown, supportHint: unknown ? supportHint() : null };
        const out = { conversationId: convId, ...(sessionToken ? { sessionToken } : {}), message, proposals: proposalsOut, simulated: isSim(provider), quota: { remainingToday: res.remaining, limitToday: res.limit } };
        if (emit && !deltaSent) emit('delta', { text: antwort });   // Treiber ohne Streaming: Text als ein Block
        emit?.('done', { message, proposals: proposalsOut, quota: out.quota, simulated: out.simulated });
        return out;
      }

      // Kurzwege ohne Providerauftrag: Gruß/Dank, unbekannte öffentliche Frage
      if (GREETING.test(text) || THANKS.test(text)) {
        const t = THANKS.test(text) ? 'Gern geschehen! Fragen Sie jederzeit weiter.' : (pub ? 'Guten Tag! Ich bin Telvo Assist und beantworte Fragen zu Telvo: Funktionen, Tarife, Einrichtung. Wobei kann ich helfen?' : 'Guten Tag! Ich helfe Ihnen bei der Einrichtung und Konfiguration Ihres Telefonassistenten. Wobei kann ich helfen?');
        emit?.('delta', { text: t });
        return await reply(t, { followUps: pub ? ['Was kostet Telvo?', 'Wie läuft die Einrichtung ab?'] : ['Welche Konfliktregeln sollte ich hinterlegen?', 'Wie veröffentliche ich meine Konfiguration?'] });
      }
      if (pub && !hits.length) {
        const t = 'Dazu habe ich keine gesicherte Information. ' + supportHint();
        emit?.('delta', { text: t });
        return await reply(t, { unknown: true });
      }

      // Kontext + Eingabe
      const ctx = isPortal(session) ? await portalContext(session, hits) : { art: 'public', area };
      ctx.passages = hits.map((h) => ({ id: h.id, titel: h.titel, status: h.status, text: h.text.slice(0, 700) }));
      for (const b of ctx.bereichshilfe || []) known.set(b.id, b);
      const instructions = buildInstructions({ session, area, canary });
      const input = [...history, contextMessage(ctx), { role: 'user', content: text }];
      const defs = tools.definitions(session);
      const proposalsOut = []; const events = []; let execs = 0;
      const extractor = emit ? createAnswerExtractor((t) => emit('delta', { text: t }), secrets()) : null;
      let final;
      for (let round = 0; ; round++) {
        const limitReached = execs >= L.toolLoops;
        const rq = { instructions, input, tools: limitReached ? [] : defs, schema: ANSWER_WIRE, maxOutputTokens: L.maxOutputTokens, signal };
        const r = emit && provider.capabilities.streaming ? await provider.stream(rq, { onText: (c) => extractor.feed(c) }) : await provider.respond(rq);
        usage.inputTokens += r.usage?.inputTokens || 0; usage.outputTokens += r.usage?.outputTokens || 0; usage.cachedTokens += r.usage?.cachedTokens || 0;
        if (r.toolCalls?.length && !limitReached) {
          input.push(...r.output);
          for (const call of r.toolCalls) {
            let ex;
            if (execs >= L.toolLoops) ex = { ok: false, status: 'abgewiesen', output: JSON.stringify({ ok: false, fehler: 'schleifenlimit' }) };
            else { execs++; ex = await tools.execute(session, call.name, call.arguments); }
            if (ex.ok && call.name === 'propose_config_change' && ex.data?.proposal) { proposalsOut.push(ex.data.proposal); emit?.('proposal', ex.data.proposal); }
            if (ex.ok && call.name === 'search_knowledge') for (const p of ex.data?.passages || []) known.set(p.id, p);
            events.push({ name: call.name, status: ex.status }); emit?.('tool', { name: call.name, status: ex.status });
            input.push({ type: 'function_call_output', call_id: call.callId, output: ex.output });
          }
          extractor?.reset();
          continue;
        }
        final = r; break;
      }
      if (final.toolCalls?.length) throw new AssistProviderError('protocol');   // Schleifenlimit überschritten und das Modell ruft trotzdem Tools

      // Ausgabeprüfung
      let parsed = null; try { parsed = JSON.parse(final.text); } catch { /* ungültig */ }
      const bad = !parsed || validate(parsed, ANSWER_LOCAL).length > 0;
      if (bad) logger?.warn?.('assist.ausgabe_ungueltig', { art: session.kind });
      const rawAnswer = bad ? '' : cleanOutput(parsed.antwort, 4000);   // Leck-Prüfung VOR dem Schwärzen (canary steht in secrets())
      let antwort = bad ? 'Dazu kann ich Ihnen gerade keine verlässliche Antwort geben.' : redactSecrets(rawAnswer, secrets());
      let unknown = bad || parsed.unsicher === true || !antwort;
      if (!bad && (rawAnswer.includes(canary) || /INTERNE-RICHTLINIE/i.test(rawAnswer) || extractor?.leaked)) { logger?.warn?.('assist.anweisungs_leck', { art: session.kind }); antwort = 'Dazu kann ich Ihnen leider keine Auskunft geben. Ich helfe Ihnen gern bei Fragen zu Telvo.'; unknown = false; flags.push('anweisungs_leck'); }
      let sources = sourceView(bad ? [] : parsed.quellen, known);
      if (!sources.length && !unknown && hits.length) sources = sourceView([hits[0].id], known);
      // Status-Ehrlichkeit: stützt sich die Antwort auf „geplant“/„nicht verfügbar“, muss sie das selbst sagen
      const worst = sources.find((s) => s.status === 'geplant' || s.status === 'nicht verfügbar');
      if (worst && !HONEST.test(antwort) && CLAIMS_AVAILABLE.test(antwort)) antwort += ` (Hinweis: Laut Wissensbasis ist das ${worst.status}.)`;
      if (unknown && !/support|kontakt/i.test(antwort)) antwort += ' ' + supportHint();
      const followUps = bad ? [] : parsed.followUps ?? parsed.folgefragen ?? [];
      const out = await finalize({ antwort, unknown, sources, followUps: (followUps || []).map((f) => cleanOutput(f, 160)).filter(Boolean).slice(0, 3), proposalsOut });
      return out;
    } catch (e) {
      if (e instanceof AssistProviderError) {
        await finish(e.kind === 'aborted' ? 'error' : 'error', { errorClass: e.kind });
        logger?.warn?.('assist.provider_fehler', { art: e.kind, status: e.status });
        const c = customerError(e);
        throw new ApiError(c.status, c.code, c.message, c.retryAfterSec ? { retryAfterSec: c.retryAfterSec } : undefined);
      }
      if (!(e instanceof ApiError) || !res.ok) { /* Nutzungszeile abschließen */ }
      await finish('error', { errorClass: e instanceof ApiError ? 'api_' + e.code : 'intern' });
      throw e;
    }
  }

  return { state, message, supportHint, canary, ANSWER_WIRE };
}
