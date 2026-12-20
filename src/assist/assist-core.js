'use strict';
/**
 * Telvo Assist – Kern (Transport und Zustand), ohne DOM-Abhängigkeit.
 * Gemeinsam für Website (Modus „public“) und Kundenportal (Modus „portal“); im Browser als `TelvoAssist.core`,
 * in Node (Tests) per require/import nutzbar. Vertrag: docs/telvo-assist.md.
 * Sicherheit: Antworttexte sind reiner Text (nie HTML); dieser Kern gibt sie unverändert als Zeichenketten weiter.
 */
(function (root) {
  /* ---------- SSE-Parser (POST-Streams per fetch) ---------- */
  /** Zerlegt einen Textstrom in Ereignisse. Robust gegen Teilchunks, \r\n, Kommentarzeilen und mehrzeilige data-Felder. */
  function createSseParser(onEvent) {
    let buf = '', ev = 'message', data = [];
    const dispatch = () => { if (data.length) onEvent(ev, data.join('\n')); ev = 'message'; data = []; };
    const line = (l) => {
      if (l === '') { dispatch(); return; }
      if (l[0] === ':') return;
      const i = l.indexOf(':'); const f = i < 0 ? l : l.slice(0, i); let v = i < 0 ? '' : l.slice(i + 1); if (v[0] === ' ') v = v.slice(1);
      if (f === 'event') ev = v; else if (f === 'data') data.push(v);
    };
    return {
      push(chunk) {
        buf += chunk;
        let start = 0;
        for (let i = 0; i < buf.length; i++) {
          const ch = buf[i];
          if (ch === '\n') { line(buf.slice(start, i)); start = i + 1; }
          else if (ch === '\r') { if (i === buf.length - 1) break; line(buf.slice(start, i)); if (buf[i + 1] === '\n') i++; start = i + 1; }
        }
        buf = buf.slice(start);
      },
      /** Stromende: ein nicht mit Leerzeile abgeschlossenes Ereignis ist unvollständig und wird verworfen. */
      end() { buf = ''; data = []; ev = 'message'; },
    };
  }

  /* ---------- Texte ---------- */
  const T = {
    offline: 'Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut.',
    waking: 'Das Demo-Backend wird gestartet (Gratis-Hosting, das dauert bis zu einer Minute) – der Assistent meldet sich gleich automatisch.',
    unreachable: 'Telvo Assist ist gerade nicht erreichbar. Bitte versuchen Sie es später erneut.',
    notWired: 'Telvo Assist ist hier nicht angeschlossen.',
    disabled: 'Telvo Assist ist vorübergehend abgeschaltet. Bitte versuchen Sie es später erneut oder wenden Sie sich an den Support.',
    notConfigured: 'Telvo Assist ist noch nicht eingerichtet und steht deshalb noch nicht zur Verfügung.',
    notReleased: 'Telvo Assist ist in dieser Umgebung noch nicht freigegeben.',
    interrupted: 'Die Verbindung wurde unterbrochen. Die Antwort ist unvollständig.',
    generic: 'Das hat leider nicht geklappt. Bitte versuchen Sie es erneut.',
  };
  const SCOPE = { netz_tag: 'Das Tageskontingent für Anfragen aus Ihrem Netzwerk ist aufgebraucht.', global_tag: 'Das Tageskontingent von Telvo Assist ist heute aufgebraucht.', mandant_tag: 'Das Tageskontingent Ihres Kontos für Telvo Assist ist aufgebraucht.', nutzer_tag: 'Ihr persönliches Tageskontingent für Telvo Assist ist aufgebraucht.' };
  const waitText = (s) => { s = Math.max(1, Math.round(Number(s) || 0)); return s < 90 ? `${s} Sekunden` : `${Math.ceil(s / 60)} Minuten`; };

  /** Fehler → { kind, text, blocking, retryable, retryAfterSec }. Eigene deutsche Texte für bekannte Codes (nie Rohtexte/Statuscodes). */
  function classifyError(status, code, message, details, retryAfterSec) {
    const server = typeof message === 'string' && message.trim() ? message.trim() : '';
    const ra = Number(retryAfterSec ?? (details && details.retryAfterSec)) || 0;
    const mk = (kind, text, extra) => ({ kind, text, blocking: false, retryable: false, retryAfterSec: ra || undefined, status, code, ...extra });
    switch (code) {
      case 'netzwerk': return mk('offline', message || T.offline, { retryable: true });
      case 'assist_deaktiviert': return mk('unavailable', server || T.disabled, { blocking: true, state: 'deaktiviert' });
      case 'assist_nicht_konfiguriert': return mk('unavailable', server || T.notConfigured, { blocking: true, state: 'nicht_konfiguriert' });
      case 'assist_nicht_freigegeben': return mk('unavailable', server || T.notReleased, { blocking: true, state: 'nicht_freigegeben' });
      case 'kontingent_erschoepft': return mk('quota', (SCOPE[details && details.scope] || server || 'Das Tageskontingent ist aufgebraucht.') + ' Bitte versuchen Sie es morgen erneut.', { blocking: true });
      case 'zu_viele_anfragen': return mk('rate', `Sie senden gerade sehr schnell. Bitte warten Sie ${ra ? 'etwa ' + waitText(ra) : 'einen Moment'}.`, { retryable: true });
      case 'anbieter_ausgelastet': return mk('busy', `Der Assistent ist gerade ausgelastet. Bitte versuchen Sie es ${ra ? 'in etwa ' + waitText(ra) : 'gleich'} erneut.`, { retryable: true });
      case 'anbieter_zeitueberschreitung': return mk('busy', 'Der Assistent hat zu lange nicht geantwortet. Bitte versuchen Sie es erneut.', { retryable: true });
      case 'anbieter_fehler': return mk('busy', 'Der Assistent ist gerade nicht erreichbar. Bitte versuchen Sie es gleich erneut.', { retryable: true });
      case 'nicht_angemeldet': return mk('auth', 'Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an.', { blocking: true });
      case 'botcheck': return mk('botcheck', 'Die Sicherheitsprüfung ist abgelaufen. Bitte versuchen Sie es noch einmal.', { retryable: true });
      case 'origin': return mk('unavailable', 'Telvo Assist ist von dieser Adresse aus nicht erlaubt.', { blocking: true, state: 'origin' });
      case 'rolle': return mk('forbidden', 'Dafür fehlt Ihnen die Berechtigung.');
      case 'mfa_einrichtung_erforderlich': return mk('forbidden', 'Bitte richten Sie zuerst die Zwei-Faktor-Anmeldung ein.', { blocking: true });
      case 'unterhaltung_zu_lang': return mk('toolong', 'Diese Unterhaltung ist sehr lang geworden. Bitte starten Sie ein neues Gespräch.', { blocking: true });
      case 'eingabe_zu_lang': return mk('input', server || 'Ihre Nachricht ist zu lang. Bitte fassen Sie sich kürzer.');
      case 'bereich_ungueltig': return mk('input', 'Dieser Bereich wird von Telvo Assist nicht unterstützt.');
      case 'nicht_gefunden': return mk('notfound', 'Das wurde nicht gefunden. Bitte starten Sie ein neues Gespräch.');
      case 'veraltet': return mk('stale', 'Entwurf wurde zwischenzeitlich geändert. Bitte lassen Sie den Vorschlag neu erstellen.');
      case 'bereits_entschieden': return mk('decided', 'Dieser Vorschlag wurde bereits übernommen oder verworfen.');
      case 'abgelaufen': return mk('expired', 'Dieser Vorschlag ist abgelaufen. Bitte lassen Sie ihn neu erstellen.');
      case 'rolle_kritisch': return mk('forbidden', 'Sensible Felder (Weiterleitung, Eskalationsziel, Rufnummer) können nur Inhaber oder Administratoren übernehmen.');
      case 'bestaetigung_kritisch': return mk('critical', 'Dieser Vorschlag betrifft Weiterleitung oder Eskalation. Bitte bestätigen Sie das ausdrücklich.');
      case 'bestaetigung_fehlt': return mk('critical', 'Bitte bestätigen Sie die Übernahme ausdrücklich.');
      case 'validierung': return mk('invalid', 'Der Vorschlag ist nicht gültig und kann nicht übernommen werden.');
      case 'zu_gross': case 'content_type': case 'json': return mk('input', T.generic);
      default: break;
    }
    if (status === 429) return mk('rate', `Zu viele Anfragen. Bitte warten Sie ${ra ? 'etwa ' + waitText(ra) : 'einen Moment'}.`, { retryable: true });
    if (status === 409) return mk('stale', 'Der Stand hat sich geändert. Bitte versuchen Sie es erneut.');
    if (status >= 500) return mk('busy', 'Der Assistent ist gerade nicht erreichbar. Bitte versuchen Sie es gleich erneut.', { retryable: true });
    return mk('error', server || T.generic, { retryable: true });
  }

  /* ---------- Bereiche und Schnellfragen ---------- */
  const AREAS = ['wizard', 'unternehmen', 'leistungen', 'oeffnungszeiten', 'begruessung', 'gespraechsregeln', 'faqs', 'konfliktregeln', 'eskalation', 'rueckruf', 'weiterleitung', 'integrationen', 'dokumente', 'tarif', 'onboarding', 'dashboard', 'anrufe', 'team', 'allgemein'];
  /** Editor-Abschnitt (`sec-<key>`) → Assist-Bereich (Whitelist). Nie Inhalte oder IDs. */
  const SECTION_AREA = { name: 'allgemein', unternehmen: 'unternehmen', leistungen: 'leistungen', verhalten: 'begruessung', begruessung: 'begruessung', verabschiedung: 'begruessung', ton: 'gespraechsregeln', anrede: 'gespraechsregeln', aufgaben: 'gespraechsregeln', regeln: 'gespraechsregeln', faqs: 'faqs', konflikt: 'konfliktregeln', rueckruf: 'rueckruf', ablaeufe: 'allgemein', eskalation: 'eskalation', rufnummer: 'weiterleitung', vorschau: 'allgemein', versionen: 'allgemein' };
  const ROUTE_AREA = { dash: 'dashboard', einrichtung: 'onboarding', telephony: 'weiterleitung', plan: 'tarif', calls: 'anrufe', team: 'team', account: 'allgemein', assistant: 'allgemein' };
  /** Bereich → Editor-Abschnitt für „Im Editor öffnen“. */
  const AREA_SECTION = { unternehmen: 'unternehmen', leistungen: 'leistungen', oeffnungszeiten: 'leistungen', begruessung: 'begruessung', gespraechsregeln: 'regeln', faqs: 'faqs', konfliktregeln: 'konflikt', eskalation: 'eskalation', rueckruf: 'rueckruf', weiterleitung: 'rufnummer', integrationen: 'verhalten', wizard: 'unternehmen' };
  const areaFor = (route, section) => (route === 'assistant' && section && SECTION_AREA[section]) || ROUTE_AREA[route] || 'allgemein';

  const PUBLIC_QUESTIONS = ['Was kann Telvo?', 'Was kostet Telvo?', 'Wie läuft die Einrichtung ab?', 'Wie funktioniert die Rufumleitung?'];
  const PORTAL_QUESTIONS = {
    allgemein: ['Wie richte ich meinen Assistenten ein?', 'Was bedeuten die Status-Anzeigen?'],
    dashboard: ['Was bedeuten die Zahlen auf der Übersicht?', 'Was fehlt noch bis zur Aktivierung?'],
    onboarding: ['Was fehlt noch bis zur Aktivierung?', 'Wie läuft die Einrichtung ab?'],
    wizard: ['Was fehlt noch bis zur Aktivierung?', 'Wie läuft die Einrichtung ab?'],
    unternehmen: ['Welche Angaben zu meinem Unternehmen sind wichtig?', 'Was gehört in das Einzugsgebiet?'],
    leistungen: ['Wie beschreibe ich meine Leistungen am besten?', 'Wie trage ich Öffnungszeiten ein?'],
    oeffnungszeiten: ['Wie trage ich Öffnungszeiten ein?'],
    begruessung: ['Schlage mir eine passende Begrüßung vor.', 'Worauf sollte ich bei der Begrüßung achten?'],
    gespraechsregeln: ['Welche Gesprächsregeln sind sinnvoll?', 'Welchen Ton sollte ich wählen?'],
    faqs: ['Welche häufigen Fragen sollte ich hinterlegen?', 'Schlage mir passende FAQs vor.'],
    konfliktregeln: ['Welche Konfliktregeln sollte ich hinterlegen?', 'Was passiert bei verärgerten Anrufern?'],
    eskalation: ['Wann sollte der Assistent weiterleiten?', 'Was bedeutet Eskalation?'],
    rueckruf: ['Wann sollte der Assistent einen Rückruf anbieten?', 'Wie funktionieren Rückrufe?'],
    weiterleitung: ['Wie richte ich die Rufumleitung ein?', 'Was ändert sich für meine Anrufer?'],
    integrationen: ['Welche Integrationen gibt es wirklich?', 'Was ist noch in Planung?'],
    dokumente: ['Welche Dokumente brauche ich?', 'Warum wird ein Vertrag benötigt?'],
    tarif: ['Was ist im Tarif enthalten?', 'Wie kann ich den Tarif wechseln?'],
    anrufe: ['Was zeigt die Anrufliste?', 'Was bedeutet der Rückrufstatus?'],
    team: ['Welche Rollen gibt es im Team?', 'Wer darf was?'],
  };
  const quickQuestions = (mode, area) => (mode === 'portal' ? PORTAL_QUESTIONS[area] || PORTAL_QUESTIONS.allgemein : PUBLIC_QUESTIONS).slice();

  /* ---------- Transport ---------- */
  const joinUrl = (base, path) => String(base || '').replace(/\/+$/, '') + path;
  const parseJson = (txt) => { try { return txt ? JSON.parse(txt) : null; } catch { return null; } };
  const asInfo = (status, data, headers) => classifyError(status, data && data.error, data && data.message, data && data.details, headers && headers.get && headers.get('retry-after'));
  const netErr = (e) => (e && e.name === 'AbortError' ? Object.assign(new Error('abort'), { aborted: true }) : Object.assign(new Error('netzwerk'), { info: classifyError(0, 'netzwerk') }));

  /**
   * Client. Optionen: mode ('public'|'portal'), apiBase, fetch, getContext() → { area, assistantId?, tenantId? },
   * botFields() → Promise<{bt, website}> (nur public), onUnauthorized().
   */
  function createClient(opts) {
    const f = opts.fetch || ((...a) => root.fetch(...a));
    const portal = opts.mode === 'portal';
    const ctxOf = () => (opts.getContext && opts.getContext()) || {};
    const hdr = (extra) => ({ accept: 'application/json', ...(portal && ctxOf().tenantId ? { 'x-tenant-id': ctxOf().tenantId } : {}), ...extra });
    const base = { credentials: portal ? 'include' : 'omit', cache: 'no-store' };
    const fail = (res, data) => { const info = asInfo(res.status, data, res.headers); if (res.status === 401 && portal && opts.onUnauthorized) opts.onUnauthorized(); return Object.assign(new Error(info.code || 'fehler'), { info }); };
    async function json(method, path, { body, headers, signal } = {}) {
      let res;
      try { res = await f(joinUrl(opts.apiBase, path), { ...base, method, signal, headers: hdr({ ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }), body: body !== undefined ? JSON.stringify(body) : undefined }); }
      catch (e) { throw netErr(e); }
      const data = parseJson(await res.text());
      if (!res.ok) throw fail(res, data);
      return data;
    }
    return {
      async status() { return (await json('GET', '/assist/status')) || {}; },
      /** Nachricht senden (SSE, sonst JSON-Fallback). handlers: start, delta, tool, proposal, done, error. */
      async send({ message, conversationId, sessionToken, signal, handlers = {} }) {
        const ctx = ctxOf();
        const body = { message, stream: true, area: portal ? (ctx.area || 'allgemein') : 'allgemein' };
        if (conversationId) body.conversationId = conversationId;
        if (portal && ctx.assistantId) body.assistantId = ctx.assistantId;
        if (!portal) { if (conversationId) { if (sessionToken) body.sessionToken = sessionToken; } else if (opts.botFields) Object.assign(body, await opts.botFields()); }
        let res;
        try { res = await f(joinUrl(opts.apiBase, portal ? '/assist/messages' : '/assist/public/messages'), { ...base, method: 'POST', signal, headers: hdr({ 'content-type': 'application/json', accept: 'text/event-stream, application/json' }), body: JSON.stringify(body) }); }
        catch (e) { throw netErr(e); }
        if (!res.ok) throw fail(res, parseJson(await res.text().catch(() => '')));
        const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
        if (!/text\/event-stream/i.test(ct) || !res.body || !res.body.getReader) {
          const data = parseJson(await res.text().catch(() => ''));
          if (!data || !data.message) throw Object.assign(new Error('antwort'), { info: classifyError(0, 'antwort_ungueltig', T.generic) });
          if (handlers.start) handlers.start({ conversationId: data.conversationId, sessionToken: data.sessionToken, simulated: !!data.simulated });
          const done = { message: data.message, proposals: data.proposals || [], quota: data.quota, simulated: !!data.simulated, conversationId: data.conversationId, sessionToken: data.sessionToken };
          if (handlers.done) handlers.done(done); return done;
        }
        return readStream(res, handlers, signal);
      },
      async apply(id, { confirmCritical } = {}) { return json('POST', `/assist/proposals/${encodeURIComponent(id)}/apply`, { body: { confirm: true, proposalId: id, confirmCritical: confirmCritical === true } }); },
      async dismiss(id) { return json('POST', `/assist/proposals/${encodeURIComponent(id)}/dismiss`, { body: {} }); },
      async conversation(id, sessionToken) { return json('GET', `/assist/conversations/${encodeURIComponent(id)}`, { headers: !portal && sessionToken ? { 'x-assist-session': sessionToken } : {} }); },
      async remove(id, sessionToken) { return json('DELETE', `/assist/conversations/${encodeURIComponent(id)}`, { headers: !portal && sessionToken ? { 'x-assist-session': sessionToken } : {} }); },
    };
  }

  /** Liest einen SSE-Strom. Wirft bei Abbruch { aborted, partial }, bei Verbindungsverlust/error-Ereignis { info, partial }. */
  async function readStream(res, handlers, signal) {
    const reader = res.body.getReader(); const dec = new TextDecoder('utf-8'); let result = null, failure = null, partial = '';
    const parser = createSseParser((ev, raw) => {
      const d = parseJson(raw); if (d == null || typeof d !== 'object') return;
      if (ev === 'start') { if (handlers.start) handlers.start(d); }
      else if (ev === 'delta') { if (typeof d.text === 'string') { partial += d.text; if (handlers.delta) handlers.delta(d); } }
      else if (ev === 'tool') { if (handlers.tool) handlers.tool(d); }
      else if (ev === 'proposal') { if (handlers.proposal) handlers.proposal(d); }
      else if (ev === 'done') { result = { message: d.message || {}, proposals: d.proposals || [], quota: d.quota, simulated: !!d.simulated }; if (handlers.done) handlers.done(result); }
      else if (ev === 'error') { failure = classifyError(0, d.error, d.message, d.details, d.retryAfterSec); if (handlers.error) handlers.error(failure); }
    });
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parser.push(dec.decode(value, { stream: true }));
        if (result || failure) break;
      }
      parser.push(dec.decode());
    } catch (e) {
      if ((e && e.name === 'AbortError') || (signal && signal.aborted)) throw Object.assign(new Error('abort'), { aborted: true, partial });
      throw Object.assign(new Error('unterbrochen'), { info: { kind: 'offline', text: T.interrupted, retryable: true, blocking: false }, partial, interrupted: true });
    }
    parser.end();
    try { await reader.cancel(); } catch { /* egal */ }
    if (result) return result;
    if (failure) throw Object.assign(new Error(failure.code || 'fehler'), { info: failure, partial });
    if (signal && signal.aborted) throw Object.assign(new Error('abort'), { aborted: true, partial });
    throw Object.assign(new Error('unterbrochen'), { info: { kind: 'offline', text: T.interrupted, retryable: true, blocking: false }, partial, interrupted: true });
  }

  /* ---------- Zustandsmaschine / Controller ---------- */
  /** Phasen: init → ready | unavailable | offline;  ready → sending → streaming → ready;  Fehler → ready (lastError) oder unavailable (blockierend). */
  function createController(opts) {
    const client = opts.client || createClient(opts);
    const mode = opts.mode || 'public';
    const storage = opts.storage || null;   // { get(key), set(key, val), del(key) } – nur Unterhaltungs-ID (+Token öffentlich), nie Inhalte
    const skey = 'telvo-assist-' + mode;
    const ctxOf = () => (opts.getContext && opts.getContext()) || {};
    const s = { phase: 'init', mode, status: null, unavailable: null, messages: [], proposals: [], conversationId: null, sessionToken: null, quota: null, simulated: false, lastError: null, tool: null, seq: 0, voice: { available: false, message: null } };
    const subs = new Set(); let ac = null, busy = false;
    const emit = () => { subs.forEach((fn) => { try { fn(s); } catch { /* UI-Fehler dürfen den Kern nicht stoppen */ } }); };
    const persist = () => { if (!storage) return; try { if (s.conversationId) storage.set(skey, JSON.stringify({ c: s.conversationId, t: s.sessionToken || null })); else storage.del(skey); } catch { /* ignorieren */ } };
    const nextKey = () => 'm' + (++s.seq);
    const setUnavailable = (state, text) => { s.phase = 'unavailable'; s.unavailable = { state, text }; };
    const addProposal = (p, fromText, area) => {
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !Array.isArray(p.ops)) return;
      if (s.proposals.some((x) => x.id === p.id)) return;
      s.proposals.push({ ...p, fromText, ui: 'offen', error: null, areaAtAsk: area });
    };

    const api = {
      state: s, client,
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      async refreshStatus() {
        try {
          let st;
          /* Kaltstart des Gratis-Hostings (Demo/Vorschau): Netz-/Gateway-Fehler bis zu opts.wakeTries Mal im 6-s-Takt wiederholen und dabei verständlich anzeigen. */
          for (let i = 0; ; i++) {
            try { st = await client.status(); break; }
            catch (e) {
              const info = e && e.info; const cold = info && (info.kind === 'offline' || info.code === 'netzwerk') && !e.aborted;
              if (!cold || i >= (opts.wakeTries || 0)) throw e;
              s.phase = 'offline'; s.unavailable = { state: 'offline', text: T.waking }; emit();
              await new Promise((r) => setTimeout(r, opts.wakeDelayMs || 6000));
            }
          }
          s.status = st; s.status = st; s.simulated = !!st.simulated;
          s.voice = { available: !!(st.voice && st.voice.available === true), message: (st.voice && st.voice.message) || null, simulated: !!(st.voice && st.voice.simulated) };
          if (!st.available) {
            const txt = { deaktiviert: T.disabled, nicht_konfiguriert: T.notConfigured, nicht_freigegeben: T.notReleased }[st.state] || T.unreachable;
            setUnavailable(st.state || 'deaktiviert', st.message || txt);
          } else if (s.phase === 'init' || s.phase === 'unavailable' || s.phase === 'offline') { s.phase = 'ready'; s.unavailable = null; }
          const p = st.portal; if (p && p.remainingUserToday === 0) s.quota = { remainingToday: 0, limitToday: p.dayLimitUser };
        } catch (e) {
          const info = (e && e.info) || classifyError(0, 'netzwerk');
          if (info.kind === 'auth') setUnavailable('auth', info.text);
          else { s.phase = 'offline'; s.unavailable = { state: 'offline', text: info.kind === 'offline' ? T.unreachable : info.text }; }
        }
        emit(); return s;
      },
      /** Gespeicherte Unterhaltung wiederherstellen (Verlauf vom Server; Besitz = Sitzung bzw. sessionToken). */
      async restore() {
        if (!storage || s.conversationId || s.phase !== 'ready') return;
        let saved = null; try { saved = JSON.parse(storage.get(skey) || 'null'); } catch { saved = null; }
        if (!saved || !saved.c) return;
        try {
          const c = await client.conversation(saved.c, saved.t);
          if (s.conversationId || !c || !Array.isArray(c.messages)) return;
          s.conversationId = c.id; s.sessionToken = saved.t || null;
          s.messages = c.messages.map((m) => ({ key: nextKey(), id: m.id, role: m.role, text: String(m.text || ''), sources: m.sources || [], followUps: [], unknown: !!m.unknown, supportHint: null, simulated: false, state: 'done' }));
          s.proposals = (c.proposals || []).filter((p) => p && p.status === 'vorgeschlagen').map((p) => ({ ...p, ui: 'offen', error: null }));
        } catch { try { storage.del(skey); } catch { /* ignorieren */ } }
        emit();
      },
      async send(text) {
        text = String(text || '').trim();
        if (!text || busy || s.phase !== 'ready') return false;
        const max = s.status && s.status.limits && s.status.limits.maxInputChars;
        if (max && text.length > max) { s.lastError = classifyError(422, 'eingabe_zu_lang', `Ihre Nachricht ist zu lang (höchstens ${max} Zeichen).`); emit(); return false; }
        busy = true; s.lastError = null; s.tool = null;
        const um = { key: nextKey(), role: 'user', text, state: 'done' };
        const am = { key: nextKey(), role: 'assistant', text: '', sources: [], followUps: [], unknown: false, supportHint: null, simulated: s.simulated, state: 'waiting' };
        s.messages.push(um, am); s.phase = 'sending'; emit();
        ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const area = ctxOf().area || 'allgemein'; s.askedArea = area;
        try {
          const done = await client.send({ message: text, conversationId: s.conversationId, sessionToken: s.sessionToken, signal: ac && ac.signal, handlers: {
            start: (d) => { if (d.conversationId) s.conversationId = d.conversationId; if (d.sessionToken) s.sessionToken = d.sessionToken; if (typeof d.simulated === 'boolean') { s.simulated = d.simulated; am.simulated = d.simulated; } persist(); },
            delta: (d) => { am.text += d.text; am.state = 'streaming'; s.phase = 'streaming'; s.tool = null; emit(); },
            tool: (d) => { s.tool = d && d.status === 'ok' ? (d.name || 'nachschlagen') : null; emit(); },
            proposal: (p) => { addProposal(p, text, area); emit(); },
          } });
          if (done.conversationId) s.conversationId = done.conversationId;
          if (done.sessionToken) s.sessionToken = done.sessionToken;
          persist();
          const m = done.message || {};
          if (typeof m.text === 'string') am.text = m.text;   // done ersetzt die zusammengesetzten Deltas
          am.id = m.id; am.sources = Array.isArray(m.sources) ? m.sources : []; am.followUps = Array.isArray(m.followUps) ? m.followUps.slice(0, 4) : []; am.unknown = !!m.unknown; am.supportHint = m.supportHint || null; am.simulated = !!done.simulated; am.state = 'done';
          s.simulated = !!done.simulated; if (done.quota) s.quota = done.quota;
          for (const p of done.proposals || []) addProposal(p, text, area);
          s.phase = 'ready';
        } catch (e) {
          if (e && e.aborted) { am.state = 'aborted'; s.phase = 'ready'; if (!am.text) s.messages = s.messages.filter((x) => x !== am); }
          else {
            const info = (e && e.info) || classifyError(0, 'netzwerk');
            am.state = 'error'; s.lastError = info;
            if (info.kind === 'unavailable') setUnavailable(info.state || 'deaktiviert', info.text);
            else if (info.kind === 'auth') setUnavailable('auth', info.text);
            else s.phase = 'ready';
            if (info.kind === 'quota') s.quota = { remainingToday: 0 };
            if (!am.text) s.messages = s.messages.filter((x) => x !== am);   // leere Hülle entfernen, Fehlerbanner bleibt
            if (info.kind === 'botcheck' && opts.onBotRefresh) opts.onBotRefresh();
          }
        } finally { busy = false; ac = null; s.tool = null; }
        emit(); return true;
      },
      abort() { if (ac) ac.abort(); },
      /** Nach Fehler: letzte Nutzernachricht erneut senden. */
      retry() {
        if (s.phase !== 'ready') return false;
        const i = s.messages.map((m) => m.role).lastIndexOf('user'); if (i < 0) return false;
        const text = s.messages[i].text; s.messages = s.messages.slice(0, i); return api.send(text);
      },
      async newConversation() {
        if (ac) ac.abort();
        const id = s.conversationId, tok = s.sessionToken;
        s.messages = []; s.proposals = []; s.conversationId = null; s.sessionToken = null; s.lastError = null; persist();
        if (s.phase === 'sending' || s.phase === 'streaming') s.phase = 'ready';
        emit();
        if (id) { try { await client.remove(id, tok); } catch { /* serverseitig läuft die Aufbewahrung ohnehin ab */ } }
      },
      async applyProposal(id, { confirmCritical } = {}) {
        const p = s.proposals.find((x) => x.id === id); if (!p || p.ui === 'wird_uebernommen' || p.ui === 'uebernommen') return false;
        p.ui = 'wird_uebernommen'; p.error = null; emit();
        try {
          const out = await client.apply(id, { confirmCritical: p.requiresCriticalConfirm ? confirmCritical === true : false });
          p.ui = 'uebernommen'; p.result = { rev: out && out.draft && out.draft.rev, version: out && out.draft && out.draft.version };
          if (opts.onApplied) { try { opts.onApplied({ proposalId: id, assistantId: p.assistantId, area: p.area, rev: p.result.rev, version: p.result.version }); } catch { /* Host-Fehler ignorieren */ } }
        } catch (e) {
          const info = (e && e.info) || classifyError(0, 'netzwerk');
          p.error = info.text;
          p.ui = { stale: 'veraltet', expired: 'abgelaufen', decided: 'entschieden' }[info.kind] || (info.kind === 'critical' ? 'offen' : 'fehler');
        }
        emit(); return p.ui === 'uebernommen';
      },
      async dismissProposal(id) {
        const p = s.proposals.find((x) => x.id === id); if (!p) return false;
        try { await client.dismiss(id); p.ui = 'verworfen'; p.error = null; }
        catch (e) { const info = (e && e.info) || classifyError(0, 'netzwerk'); if (info.kind === 'decided' || info.kind === 'notfound') p.ui = 'verworfen'; else p.error = info.text; }
        emit(); return p.ui === 'verworfen';
      },
      /** Vorschlag von außen (Sprachmodus) hinzufügen – gleiche Validierung/Darstellung wie im Text. */
      addProposal(p, fromText, area) { addProposal(p, fromText || '', area || ctxOf().area || 'allgemein'); emit(); },
      /** Vorschlag neu anfordern (nach „veraltet“/„abgelaufen“): die ursprüngliche Frage erneut stellen. */
      reRequest(id) { const p = s.proposals.find((x) => x.id === id); if (!p || !p.fromText) return false; p.ui = 'ersetzt'; emit(); return api.send(p.fromText); },
    };
    return api;
  }

  /* ---------- Darstellung von Werten/Texten (nur Daten, nie HTML) ---------- */
  const LAB = { frage: 'Frage', antwort: 'Antwort', name: 'Name', text: 'Text', titel: 'Titel' };
  /** Vorschlagswert → lesbare Zeilen (Strings). */
  function valueLines(v, depth) {
    depth = depth || 0;
    if (v == null || v === '') return ['(leer)'];
    if (typeof v === 'string') return v.split('\n');
    if (typeof v === 'number' || typeof v === 'boolean') return [String(v)];
    if (Array.isArray(v)) {
      if (!v.length) return ['(leer)'];
      const out = [];
      v.forEach((x, i) => {
        if (x && typeof x === 'object' && !Array.isArray(x)) { const l = valueLines(x, depth + 1); out.push(`${i + 1}. ${l[0]}`); out.push(...l.slice(1).map((y) => '   ' + y)); }
        else out.push(`• ${valueLines(x, depth + 1).join(' ')}`);
      });
      return out;
    }
    if (typeof v === 'object') {
      if (depth > 3) return ['…'];
      const out = []; for (const [k, x] of Object.entries(v)) { const l = valueLines(x, depth + 1); out.push(`${LAB[k] || k}: ${l[0]}`); out.push(...l.slice(1).map((y) => '   ' + y)); }
      return out.length ? out : ['(leer)'];
    }
    return [String(v)];
  }
  /** Antworttext → Blöcke [{type:'p'|'ul'|'ol', items:[string]}]; ausschließlich Text. */
  function blocks(text) {
    const out = []; let cur = null;
    const flush = () => { if (cur) { out.push(cur); cur = null; } };
    for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
      const l = raw.trim();
      if (!l) { flush(); continue; }
      let m = /^[-•*]\s+(.*)$/.exec(l);
      if (m) { if (!cur || cur.type !== 'ul') { flush(); cur = { type: 'ul', items: [] }; } cur.items.push(m[1]); continue; }
      m = /^\d+[.)]\s+(.*)$/.exec(l);
      if (m) { if (!cur || cur.type !== 'ol') { flush(); cur = { type: 'ol', items: [] }; } cur.items.push(m[1]); continue; }
      if (!cur || cur.type !== 'p') { flush(); cur = { type: 'p', items: [] }; }
      cur.items.push(l);
    }
    flush(); return out;
  }

  const core = { createSseParser, classifyError, createClient, createController, readStream, quickQuestions, areaFor, valueLines, blocks, AREAS, AREA_SECTION, SECTION_AREA, ROUTE_AREA, TEXT: T };
  root.TelvoAssist = root.TelvoAssist || {};
  root.TelvoAssist.core = core;
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
})(typeof globalThis !== 'undefined' ? globalThis : this);
