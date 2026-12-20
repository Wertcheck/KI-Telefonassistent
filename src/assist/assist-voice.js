'use strict';
/**
 * Telvo Assist – Sprachmodus (Client). Dünner Client: Die gesamte Fachlogik (Anweisungen, Tools, Berechtigungen, Kontingente, Abrechnung) liegt auf dem Server.
 * Klassisches IIFE, keine Abhängigkeiten, CSP-konform (kein Inline-Skript, kein innerHTML). Hängt sich per TelvoAssist.voice.register() in das Widget ein (assist-widget.js).
 *
 * Ablauf: Mikrofon anfragen → POST {apiBase}/assist/voice/public/session (Website) bzw. /assist/voice/session (Portal) → kurzlebiges Client-Secret →
 *         WebRTC zu OpenAI (SDP-Austausch + Datenkanal) → Transkript aus Datenkanal-Ereignissen → Tool-Aufrufe über POST …/session/{id}/tools an den SERVER → Ende: POST …/end.
 * Der API-Schlüssel erreicht den Browser nie; das Client-Secret wird nur für den SDP-Austausch verwendet und nicht gespeichert.
 *
 * *** UNVERIFIZIERT: Der OpenAI-Teil (SDP-Austausch, Datenkanal „oai-events“, Ereignisnamen) ist aus dem Realtime-Browser-Muster abgeleitet und NIE gegen die echte API gelaufen
 *     (server/voice/browser-contract.mjs). Ohne Freigabe/Schlüssel/Vertragsabgleich ist der Sprachmodus „nicht live verifiziert“. Der Treiber „fake“ simuliert nur den Ablauf (kein Audio). ***
 *
 * Testbar ohne Browser: createVoiceClient(deps) mit injizierbaren Adaptern (fetch, getUserMedia, createPeer, createAudio, timers). Tests: scripts/test-assist-voice.mjs.
 */
(function (root) {
  const TEXT = {
    micDenied: 'Der Zugriff auf das Mikrofon wurde verweigert. Bitte erlauben Sie das Mikrofon in den Browser-Einstellungen oder nutzen Sie den Textmodus.',
    noDevice: 'Es wurde kein Mikrofon gefunden. Bitte schließen Sie ein Mikrofon an oder nutzen Sie den Textmodus.',
    micFail: 'Das Mikrofon konnte nicht gestartet werden. Bitte nutzen Sie den Textmodus.',
    unsupported: 'Ihr Browser unterstützt den Sprachmodus nicht. Bitte nutzen Sie den Textmodus.',
    insecure: 'Der Sprachmodus funktioniert nur über eine sichere Verbindung (HTTPS).',
    network: 'Die Verbindung zum Server ist fehlgeschlagen. Bitte prüfen Sie Ihre Internetverbindung.',
    connect: 'Die Sprachverbindung konnte nicht aufgebaut werden. Bitte versuchen Sie es erneut.',
    lost: 'Die Sprachverbindung wurde unterbrochen.',
    generic: 'Der Sprachmodus ist gerade nicht verfügbar. Bitte versuchen Sie es später erneut oder nutzen Sie den Textmodus.',
    timeLimit: 'Die maximale Gesprächsdauer ist erreicht. Das Gespräch wurde beendet.',
    simulated: 'Simulation: Es wird kein Audio übertragen und es antwortet keine KI-Stimme.',
  };
  const joinUrl = (base, path) => String(base || '').replace(/\/+$/, '') + path;
  const parseJson = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
  const VErr = (message, code, extra) => Object.assign(new Error(message), { code, ...(extra || {}) });

  /** Fehlerabbildung Mikrofon (getUserMedia). */
  function micError(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return VErr(TEXT.micDenied, 'mikrofon_verweigert');
    if (n === 'NotFoundError' || n === 'DevicesNotFoundError' || n === 'OverconstrainedError') return VErr(TEXT.noDevice, 'kein_geraet');
    return VErr(TEXT.micFail, 'mikrofon_fehler');
  }

  /** Kernlogik. deps: { fetch, getUserMedia, createPeer(), createAudio(container), setTimeout, clearTimeout, now, secure } – alle optional (Browser-Standard). */
  function createVoiceClient(deps = {}) {
    const d = {
      fetch: deps.fetch || ((...a) => root.fetch(...a)),
      getUserMedia: deps.getUserMedia || (root.navigator && root.navigator.mediaDevices && root.navigator.mediaDevices.getUserMedia ? (c) => root.navigator.mediaDevices.getUserMedia(c) : null),
      createPeer: deps.createPeer || (root.RTCPeerConnection ? () => new root.RTCPeerConnection() : null),
      createAudio: deps.createAudio || ((container) => { const a = root.document.createElement('audio'); a.autoplay = true; a.setAttribute('playsinline', ''); if (container) container.appendChild(a); return a; }),
      setTimeout: deps.setTimeout || ((f, ms) => root.setTimeout(f, ms)), clearTimeout: deps.clearTimeout || ((t) => root.clearTimeout(t)),
      now: deps.now || (() => Date.now()),
      secure: deps.secure !== undefined ? deps.secure : (root.isSecureContext !== false),
      maxReconnects: deps.maxReconnects != null ? deps.maxReconnects : 2,
    };
    let cur = null;   // laufende Sitzung

    const supported = () => !!(d.getUserMedia && d.createPeer);

    async function api(host, method, path, { body, headers, signal } = {}) {
      const portal = host.mode === 'portal';
      let res;
      try { res = await d.fetch(joinUrl(host.apiBase, path), { method, signal, credentials: portal ? 'include' : 'omit', cache: 'no-store', headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(portal && host.tenantId ? { 'x-tenant-id': host.tenantId } : {}), ...(headers || {}) }, body: body !== undefined ? JSON.stringify(body) : undefined }); }
      catch (e) { if (e && e.name === 'AbortError') throw VErr('abort', 'abgebrochen'); throw VErr(TEXT.network, 'netzwerk'); }
      const data = parseJson(await res.text());
      if (!res.ok) {
        const code = (data && data.error) || 'fehler';
        throw VErr(res.status === 401 ? 'Bitte melden Sie sich erneut an.' : (data && typeof data.message === 'string' && data.message) || TEXT.generic, code, { status: res.status, retryAfterSec: (data && data.retryAfterSec) || Number(res.headers && res.headers.get && res.headers.get('retry-after')) || null });
      }
      return data;
    }
    async function botFields(host, signal) {   // Bot-Schutz nur auf der öffentlichen Website
      if (host.mode === 'portal') return {};
      const j = await api(host, 'GET', '/botcheck', { signal }).catch(() => null);
      if (!j || !j.mode) return {};
      const wait = (j.minDelayMs || 2000) + 150; await new Promise((r) => d.setTimeout(r, Math.min(wait, 5000)));
      return { bt: j.token, website: '' };
    }
    async function requestSession(host, signal) {
      const portal = host.mode === 'portal';
      const body = portal ? { area: host.area || 'allgemein', ...(host.assistantId ? { assistantId: host.assistantId } : {}) } : { ...(await botFields(host, signal)) };
      return api(host, 'POST', portal ? '/assist/voice/session' : '/assist/voice/public/session', { body, signal });
    }
    const sessionHeaders = (s) => (s.controlToken ? { 'x-assist-voice-token': s.controlToken } : {});

    async function start(host) {
      if (cur) throw VErr('Es läuft bereits ein Gespräch.', 'bereits_aktiv');
      if (!d.secure) throw VErr(TEXT.insecure, 'unsicher');
      if (!supported()) throw VErr(TEXT.unsupported, 'nicht_unterstuetzt');
      const st = (s, detail) => { try { host.onStatus && host.onStatus(s, detail); } catch { /* ignorieren */ } };
      const run = { host, stopped: false, stream: null, pc: null, dc: null, audio: null, session: null, timers: [], reconnects: 0, partial: new Map(), seq: 0 };
      cur = run;
      const fail = (e) => { st('error', { message: e.message, code: e.code }); try { host.onError && host.onError({ code: e.code, message: e.message }); } catch { /* ignorieren */ } };
      const onAbort = () => { stop('abort'); };
      if (host.signal) { if (host.signal.aborted) { cur = null; return; } host.signal.addEventListener('abort', onAbort, { once: true }); run.unAbort = () => host.signal.removeEventListener('abort', onAbort); }

      try {
        st('requesting-mic');
        try { run.stream = await d.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); } catch (e) { throw micError(e); }
        if (run.stopped) { releaseMedia(run); return; }
        await connect(run);
      } catch (e) {
        if (!run.stopped) { await teardown(run, 'fehler'); cur = null; fail(e.code ? e : VErr(TEXT.generic, 'fehler')); }
        return;
      }
    }

    /** Neue Serversitzung + WebRTC (auch für Reconnect). */
    async function connect(run) {
      const host = run.host, st = (s, detail) => { try { host.onStatus && host.onStatus(s, detail); } catch { /* ignorieren */ } };
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null; run.ac = ac;
      st('connecting');
      const session = await requestSession(host, ac && ac.signal);
      if (run.stopped) { endOnServer(run, session); return; }
      run.session = session;
      scheduleLimit(run, session);
      if (session.simulated && !session.connect) {   // Fake-Treiber: nur Ablauf, kein Audio
        releaseMedia(run); st('listening', { label: TEXT.simulated });
        try { host.onTranscript && host.onTranscript({ id: 'sim', role: 'assistant', text: TEXT.simulated, final: true }); } catch { /* ignorieren */ }
        return;
      }
      if (!session.connect || !session.clientSecret || !session.clientSecret.value) throw VErr(TEXT.connect, 'verbindung');
      const pc = d.createPeer(); run.pc = pc;
      run.audio = d.createAudio(host.container);
      pc.ontrack = (ev) => { try { run.audio.srcObject = (ev.streams && ev.streams[0]) || null; const p = run.audio.play && run.audio.play(); if (p && p.catch) p.catch(() => {}); } catch { /* ignorieren */ } };
      for (const tr of run.stream.getTracks()) pc.addTrack(tr, run.stream);
      const dc = pc.createDataChannel(session.connect.dataChannel || 'oai-events'); run.dc = dc;
      dc.onmessage = (m) => onEvent(run, m && m.data);
      dc.onopen = () => st('listening');
      pc.onconnectionstatechange = () => {
        const s = pc.connectionState;
        if (run.stopped || run.pc !== pc) return;
        if (s === 'connected') st(run.speaking ? 'speaking' : 'listening');
        else if (s === 'failed' || s === 'disconnected') reconnect(run);
      };
      const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
      let res;
      try { res = await d.fetch(session.connect.url, { method: 'POST', headers: { authorization: 'Bearer ' + session.clientSecret.value, 'content-type': 'application/sdp' }, body: offer.sdp, signal: ac && ac.signal, credentials: 'omit' }); }
      catch (e) { throw VErr(TEXT.connect, 'verbindung'); }
      if (!res.ok) throw VErr(TEXT.connect, 'verbindung');
      await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
      session.clientSecret = null;   // nicht aufbewahren
    }

    function scheduleLimit(run, session) {
      const ms = Math.max(1000, Math.min(Number(session.maxSeconds) || 300, 1800) * 1000);
      run.timers.push(d.setTimeout(() => { if (cur === run && !run.stopped) { const h = run.host; stop('limit').then(() => { try { h.onError && h.onError({ code: 'dauer', message: TEXT.timeLimit }); } catch { /* ignorieren */ } }); } }, ms));
    }

    async function reconnect(run) {
      if (run.stopped || run.reconnecting) return; run.reconnecting = true;
      const host = run.host, st = (s, detail) => { try { host.onStatus && host.onStatus(s, detail); } catch { /* ignorieren */ } };
      if (run.reconnects >= d.maxReconnects) { run.reconnecting = false; const e = VErr(TEXT.lost, 'verbindung_verloren'); await teardown(run, 'fehler'); cur = null; st('error', { message: e.message, code: e.code }); try { host.onError && host.onError({ code: e.code, message: e.message }); } catch { /* */ } return; }
      run.reconnects++; st('reconnecting');
      closePeer(run); run.timers.splice(0).forEach((t) => d.clearTimeout(t));
      const old = run.session; run.session = null; if (old) endOnServer(run, old);   // alte Sitzung abrechnen, neue anfordern (Kontingent/Grenzen gelten erneut)
      await new Promise((r) => d.setTimeout(r, 600 * run.reconnects));
      if (run.stopped) return;
      try { await connect(run); run.reconnecting = false; }
      catch (e) { run.reconnecting = false; if (!run.stopped) { if (e.code && e.code !== 'verbindung' && e.code !== 'netzwerk') { await teardown(run, 'fehler'); cur = null; st('error', { message: e.message, code: e.code }); try { host.onError && host.onError({ code: e.code, message: e.message }); } catch { /* */ } } else reconnect(run); } }
    }

    /** Datenkanal-Ereignisse (UNVERIFIZIERT; Namen aus dem Realtime-Muster, beta- und GA-Varianten werden toleriert). */
    function onEvent(run, raw) {
      let ev; try { ev = typeof raw === 'string' ? JSON.parse(raw) : null; } catch { ev = null; }
      if (!ev || typeof ev.type !== 'string') return;
      const host = run.host, st = (s) => { try { host.onStatus && host.onStatus(s); } catch { /* ignorieren */ } };
      const tr = (id, role, text, final) => { try { host.onTranscript && host.onTranscript({ id, role, text, final }); } catch { /* ignorieren */ } };
      switch (ev.type) {
        case 'input_audio_buffer.speech_started': run.speaking = false; st('listening'); break;
        case 'response.created': run.speaking = true; st('speaking'); break;
        case 'response.done': run.speaking = false; st('listening'); break;
        case 'conversation.item.input_audio_transcription.completed': if (typeof ev.transcript === 'string') tr('u:' + (ev.item_id || ++run.seq), 'user', ev.transcript.trim(), true); break;
        case 'response.output_audio_transcript.delta': case 'response.audio_transcript.delta': {
          const id = 'a:' + (ev.item_id || ev.response_id || 'x'); const t = (run.partial.get(id) || '') + (typeof ev.delta === 'string' ? ev.delta : ''); run.partial.set(id, t); tr(id, 'assistant', t, false); break;
        }
        case 'response.output_audio_transcript.done': case 'response.audio_transcript.done': {
          const id = 'a:' + (ev.item_id || ev.response_id || 'x'); if (typeof ev.transcript === 'string') tr(id, 'assistant', ev.transcript, true); run.partial.delete(id); break;
        }
        case 'response.function_call_arguments.done': toolCall(run, ev); break;
        case 'error': { const e = VErr(TEXT.generic, 'anbieter'); try { host.onError && host.onError({ code: e.code, message: e.message }); } catch { /* */ } break; }
        default: break;
      }
    }

    /** Tool-Aufruf: IMMER über den Server (Allowlist, Schema, Berechtigung). Das Ergebnis geht als nicht vertrauenswürdige Daten zurück an das Modell. */
    async function toolCall(run, ev) {
      const sess = run.session; if (!sess || !ev.call_id || typeof ev.name !== 'string') return;
      let output;
      try {
        const r = await api(run.host, 'POST', `/assist/voice/session/${encodeURIComponent(sess.sessionId)}/tools`, { body: { name: ev.name, arguments: typeof ev.arguments === 'string' ? ev.arguments : '{}', callId: ev.call_id }, headers: sessionHeaders(sess) });
        output = r.output;
        if (r.proposal && run.host.onProposal) { try { run.host.onProposal(r.proposal); } catch { /* ignorieren */ } }
      } catch (e) { output = JSON.stringify({ ok: false, fehler: e.code || 'fehler' }); }
      if (run.stopped || !run.dc) return;
      const send = (o) => { try { if (run.dc && run.dc.readyState === 'open') run.dc.send(JSON.stringify(o)); } catch { /* ignorieren */ } };
      send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: String(output || '{}').slice(0, 20000) } });
      send({ type: 'response.create' });
    }

    function releaseMedia(run) { try { run.stream && run.stream.getTracks().forEach((t) => t.stop()); } catch { /* ignorieren */ } run.stream = null; }
    function closePeer(run) {
      try { run.dc && run.dc.close(); } catch { /* ignorieren */ }
      try { run.pc && run.pc.close(); } catch { /* ignorieren */ }
      try { if (run.audio) { run.audio.srcObject = null; run.audio.remove && run.audio.remove(); } } catch { /* ignorieren */ }
      run.dc = null; run.pc = null; run.audio = null;
    }
    function endOnServer(run, session) {
      if (!session || !session.sessionId) return Promise.resolve();
      return api(run.host, 'POST', `/assist/voice/session/${encodeURIComponent(session.sessionId)}/end`, { body: {}, headers: sessionHeaders(session) }).catch(() => {});
    }
    async function teardown(run, why) {
      run.stopped = true; run.timers.splice(0).forEach((t) => d.clearTimeout(t));
      try { run.ac && run.ac.abort(); } catch { /* ignorieren */ }
      closePeer(run); releaseMedia(run); if (run.unAbort) run.unAbort();
      const s = run.session; run.session = null;
      if (s) await endOnServer(run, s);
    }
    /** Beenden (Nutzer, Abbruch, Zeitlimit). Idempotent. */
    async function stop(why) {
      const run = cur; if (!run) return; cur = null;
      await teardown(run, why || 'nutzer');
      try { run.host.onStatus && run.host.onStatus('ended'); } catch { /* ignorieren */ }
    }
    return { start, stop: () => stop('nutzer'), supported, get active() { return !!cur; }, TEXT };
  }

  const api = { createVoiceClient, TEXT, micError };
  const client = createVoiceClient();
  root.TelvoAssistVoice = api;
  if (root.TelvoAssist && root.TelvoAssist.voice && typeof root.TelvoAssist.voice.register === 'function') {
    root.TelvoAssist.voice.register({ start: (host) => client.start(host), stop: () => client.stop(), supported: () => client.supported() });
    if (root.addEventListener) root.addEventListener('pagehide', () => { client.stop(); });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
