'use strict';
/**
 * Telvo Assist – Widget (UI). Ein Quelltext für Website („public“) und Portal („portal“); benötigt assist-core.js.
 * Sicherheit: ausschließlich DOM-APIs mit textContent (nie innerHTML) – Antworten der KI sind nicht vertrauenswürdige Daten.
 * CSP-konform: keine Inline-Skripte/-Styles (Klassen + CSSOM).
 *
 * Einbindung
 *   Website: <div data-assist-root data-mode="public" data-api-url="…/api/v1" data-privacy-url="…" data-contact-url="…"></div>
 *            (wird beim Laden automatisch gemountet; ohne api-url zeigt das Widget ehrlich „nicht angeschlossen“).
 *   Portal:  TelvoAssist.mount({ mode: 'portal', apiBase, getContext: () => ({ area, assistantId? }), isDirty, openEditor, onUnauthorized })
 *
 * Sprachmodus (Hook): der Sprach-Client (assist-voice.js) registriert sich mit TelvoAssist.voice.register(impl):
 *   impl.start(host) → Promise; impl.stop() → Promise|void; optional impl.supported() → boolean
 *   host = { mode, apiBase, area, assistantId, container (DOM-Element für Zusatz-UI, z. B. <audio>), signal,
 *            onStatus(status, detail?), onTranscript({ id?, role: 'user'|'assistant', text, final? }), onProposal(proposal), onError({ code?, message }) }
 *   Status: idle | requesting-mic | connecting | listening | speaking | reconnecting | error | ended
 *   Der Schalter erscheint nur, wenn GET /assist/status voice.available === true meldet.
 */
(function (root) {
  const doc = root.document;
  const core = root.TelvoAssist && root.TelvoAssist.core;
  if (!doc || !core) return;
  const NS = 'http://www.w3.org/2000/svg';
  let uid = 0;

  /* ---------- Sprach-Registry (Hook) ---------- */
  const voiceReg = {
    impl: null, last: 'idle', fns: new Set(),
    register(impl) { this.impl = impl || null; this.emit(this.last); },
    get() { return this.impl; },
    onStatus(fn) { this.fns.add(fn); return () => this.fns.delete(fn); },
    emit(status, detail) { this.last = status; this.fns.forEach((fn) => { try { fn(status, detail); } catch { /* ignorieren */ } }); },
  };
  const VOICE_LABEL = { idle: 'Bereit', 'requesting-mic': 'Mikrofon-Freigabe wird angefragt …', connecting: 'Verbindung wird aufgebaut …', listening: 'Ich höre zu.', speaking: 'Assist spricht …', reconnecting: 'Verbindung wird neu aufgebaut …', error: 'Es ist ein Fehler aufgetreten.', ended: 'Gespräch beendet.' };

  /* ---------- DOM-Helfer ---------- */
  function h(tag, cls, text, attrs) {
    const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text;
    if (attrs) for (const k of Object.keys(attrs)) { const v = attrs[k]; if (v === false || v == null) continue; e.setAttribute(k, v === true ? '' : String(v)); }
    return e;
  }
  const icon = (d, cls) => {
    const s = doc.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('focusable', 'false'); s.setAttribute('class', cls || 'tva-ic');
    const p = doc.createElementNS(NS, 'path'); p.setAttribute('d', d); s.appendChild(p); return s;
  };
  const IC = { chat: 'M4 5h16v11H9l-5 4zM8 9.5h8M8 12.5h5', close: 'M6 6l12 12M18 6 6 18', send: 'M4 12 20 4l-5 16-3.5-6.5z', mic: 'M9 3h6v10a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3', stop: 'M7 7h10v10H7z', plus: 'M12 5v14M5 12h14' };
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); return n; };
  const fmtRev = (n) => (n == null ? '' : ` (Entwurf Nr. ${n})`);
  const mqMobile = () => !!(root.matchMedia && root.matchMedia('(max-width: 640px)').matches);

  function sessionStore() {
    try { const t = '__tva'; root.sessionStorage.setItem(t, '1'); root.sessionStorage.removeItem(t); return { get: (k) => root.sessionStorage.getItem(k), set: (k, v) => root.sessionStorage.setItem(k, v), del: (k) => root.sessionStorage.removeItem(k) }; }
    catch { return null; }
  }

  /** Bot-Schutz wie src/js/onboarding.js: Token vorab laden, Mindestwartezeit einhalten (nur öffentlicher Modus). */
  function botHelper(apiBase) {
    let bot = null;
    const warm = () => { if (!apiBase) return null; if (!bot || Date.now() - bot.at > 3600e3) { const at = Date.now(); bot = { at, p: (async () => { for (let i = 0; i < 12; i++) { try { const r = await root.fetch(apiBase + '/botcheck', { cache: 'no-store' }); if (r.ok) return await r.json(); if (![502, 503, 504].includes(r.status)) return null; } catch (_) { /* Kaltstart des Gratis-Hostings: wiederholen */ } await new Promise((x) => setTimeout(x, 5000)); } return null; })() }; } return bot; };
    return { warm, reset() { bot = null; }, async fields() { const b = warm(); const j = b && await b.p; if (!j || !j.mode) return {}; const wait = b.at + (j.minDelayMs || 2000) + 150 - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); return { bt: j.token, website: '' }; } };
  }

  /* ---------- Mount ---------- */
  function mount(options) {
    options = options || {};
    const mode = options.mode === 'portal' ? 'portal' : 'public';
    const portal = mode === 'portal';
    const apiBase = String(options.apiBase || '').replace(/\/+$/, '');
    const wired = !!apiBase;
    const id = ++uid, pid = 'tva-panel-' + id, tid = 'tva-title-' + id;
    const getContext = options.getContext || (() => ({ area: 'allgemein' }));
    const bot = portal ? null : botHelper(apiBase);
    const emitApplied = (detail) => {
      try { root.dispatchEvent(new root.CustomEvent('telvo:assist-applied', { detail })); } catch { /* ignorieren */ }
      if (options.onApplied) { try { options.onApplied(detail); } catch { /* ignorieren */ } }
    };
    const ctl = wired ? core.createController({ mode, apiBase, getContext, wakeTries: options.wakeTries ?? (options.preview ? 12 : 0), botFields: bot ? () => bot.fields() : null, onBotRefresh: bot ? () => bot.reset() : null, onUnauthorized: options.onUnauthorized, onApplied: emitApplied, storage: sessionStore() }) : null;

    /* --- Gerüst --- */
    const host = h('div', 'tva tva--' + mode + (options.lift ? ' tva--lift' : ''));
    const fab = h('button', 'tva-fab', null, { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': pid, 'aria-label': 'Telvo Assist öffnen' });
    fab.append(icon(IC.chat), h('span', 'tva-fab__t', 'Assist'));
    const panel = h('section', 'tva-panel', null, { id: pid, role: 'dialog', 'aria-labelledby': tid, 'aria-modal': 'false', hidden: true });
    const head = h('header', 'tva-head');
    const titleBox = h('div', 'tva-head__t'); const title = h('h2', 'tva-title', 'Telvo Assist', { id: tid, tabindex: '-1' });
    const ki = h('span', 'tva-tag tva-tag--ki', 'KI'); const sim = h('span', 'tva-tag tva-tag--sim', 'Simulation', { hidden: true });
    titleBox.append(title, ki, sim);
    const newBtn = h('button', 'tva-hbtn', 'Neues Gespräch', { type: 'button' });
    const closeBtn = h('button', 'tva-hbtn tva-hbtn--ic', null, { type: 'button', 'aria-label': 'Telvo Assist schließen' }); closeBtn.append(icon(IC.close));
    head.append(titleBox, newBtn, closeBtn);
    const modes = h('div', 'tva-modes', null, { role: 'group', 'aria-label': 'Eingabeart', hidden: true });
    const mText = h('button', 'tva-mode', 'Text', { type: 'button', 'aria-pressed': 'true' });
    const mVoice = h('button', 'tva-mode', 'Sprache', { type: 'button', 'aria-pressed': 'false' });
    modes.append(mText, mVoice);
    const body = h('div', 'tva-body');
    const notice = h('p', 'tva-notice');
    if (wired && (options.preview || options.demo)) notice.append(h('strong', null, 'Demo – simulierte Anbieter, keine echten Daten eingeben. '));
    notice.append('KI-Assistent: Antworten können Fehler enthalten. ' + (portal ? 'Änderungen an Ihrem Entwurf werden nur nach Ihrer ausdrücklichen Bestätigung übernommen. ' : 'Bitte geben Sie keine sensiblen Daten ein. '));
    if (options.privacyUrl) { const a = h('a', 'tva-link', 'Datenschutzhinweise', { href: options.privacyUrl }); notice.append(a, '.'); }
    const voiceNote = h('p', 'tva-voicenote', null, { hidden: true });
    const log = h('div', 'tva-log', null, { role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions', 'aria-label': 'Unterhaltung mit Telvo Assist' });
    const banner = h('div', 'tva-banner', null, { hidden: true });
    const quick = h('div', 'tva-quick', null, { role: 'group', 'aria-label': 'Schnellfragen' });
    body.append(notice, voiceNote, log, banner, quick);
    const form = h('form', 'tva-form', null, { novalidate: true });
    const ta = h('textarea', 'tva-input', null, { rows: '1', 'aria-label': 'Ihre Frage an Telvo Assist', placeholder: 'Frage stellen …', autocomplete: 'off', maxlength: '1000', enterkeyhint: 'send' });
    const count = h('span', 'tva-count', null, { 'aria-live': 'off', hidden: true });
    const sendBtn = h('button', 'tva-send', null, { type: 'submit', 'aria-label': 'Senden' }); sendBtn.append(icon(IC.send), h('span', 'tva-send__t', 'Senden'));
    const stopBtn = h('button', 'tva-send tva-send--stop', null, { type: 'button', hidden: true }); stopBtn.append(icon(IC.stop), h('span', 'tva-send__t', 'Abbrechen'));
    form.append(ta, count, sendBtn, stopBtn);
    const vbox = h('div', 'tva-voice', null, { hidden: true });
    const vnote = h('p', 'tva-meta', null, { hidden: true });
    const vstat = h('p', 'tva-voice__s', VOICE_LABEL.idle, { role: 'status' });
    const vbtn = h('button', 'tva-send tva-voice__b', null, { type: 'button' }); vbtn.append(icon(IC.mic), h('span', 'tva-send__t', 'Gespräch starten'));
    const vtx = h('div', 'tva-voice__t', null, { role: 'log', 'aria-live': 'polite', 'aria-label': 'Transkript' });
    const vext = h('div', 'tva-voice__x');
    const verr = h('p', 'tva-voice__e', null, { role: 'alert', hidden: true });
    const vcons = h('div', 'tva-consent', null, { role: 'group', 'aria-labelledby': 'tva-cons-t-' + id });
    const vconsT = h('p', 'tva-consent__t', 'Vor dem Sprachmodus', { id: 'tva-cons-t-' + id }); const vconsB = h('ul', 'tva-list tva-consent__l');
    const vcheck = h('label', 'tva-check'); const vcb = h('input', null, null, { type: 'checkbox' }); vcheck.append(vcb, h('span', null, 'Ich habe den Hinweis gelesen und möchte die Sprachfunktion nutzen (Mikrofon wird erst danach angefragt).'));
    vcons.append(vconsT, vconsB, vcheck);
    let voiceConsent = false;
    vcb.addEventListener('change', () => { voiceConsent = vcb.checked; vbtn.disabled = !voiceConsent; });
    vbox.append(vnote, vcons, vstat, vbtn, verr, vtx, vext);
    panel.append(head, modes, body, vbox, form);
    host.append(fab, panel);

    /* --- Zustand --- */
    let open = false, voiceOn = false, voiceActive = false, voiceAc = null, lastFocus = null, raf = 0, dirtyRender = false;
    const nodes = new Map();           // Nachricht (key) → { el, bodyEl, text, sig }
    const cards = new Map();           // Vorschlag (id) → { el, sig, after }
    const cardUi = new Map();          // Vorschlag (id) → { confirming, critical }
    const vNodes = new Map();

    /* --- Rendern: Nachrichten --- */
    function fillText(container, text) {
      clear(container);
      for (const b of core.blocks(text)) {
        if (b.type === 'p') container.append(h('p', 'tva-p', b.items.join('\n')));
        else { const l = h(b.type, 'tva-list'); b.items.forEach((t) => l.append(h('li', null, t))); container.append(l); }
      }
    }
    function srcLine(m) {
      const real = (m.sources || []).filter((x) => x && typeof x.title === 'string');
      if (!real.length) return null;
      const p = h('p', 'tva-src'); p.append('Quellen: ');
      real.slice(0, 4).forEach((x, i) => { if (i) p.append(', '); p.append(x.title); const st = x.status && x.status !== 'verfügbar' ? x.status : ''; if (st) p.append(h('span', 'tva-src__st', ` (${st})`)); });
      return p;
    }
    function renderMessage(m, isLastAssistant, s) {
      let n = nodes.get(m.key);
      if (!n) { const el = h('div', 'tva-msg tva-msg--' + m.role); const label = h('span', 'tva-sr', m.role === 'user' ? 'Sie: ' : 'Telvo Assist: '); const bodyEl = h('div', 'tva-msg__b'); const extra = h('div', 'tva-msg__x'); el.append(label, bodyEl, extra); n = { el, bodyEl, extra, text: null, sig: null }; nodes.set(m.key, n); }
      if (n.text !== m.text || n.st !== m.state) {
        n.text = m.text; n.st = m.state;
        if (m.role === 'assistant' && !m.text && m.state === 'waiting') { clear(n.bodyEl); n.bodyEl.append(h('p', 'tva-wait', s.tool ? 'Assist schlägt nach …' : 'Assist schreibt …')); n.wait = !!s.tool; }
        else fillText(n.bodyEl, m.text);
      } else if (m.state === 'waiting' && n.wait !== !!s.tool) { clear(n.bodyEl); n.bodyEl.append(h('p', 'tva-wait', s.tool ? 'Assist schlägt nach …' : 'Assist schreibt …')); n.wait = !!s.tool; }
      const sig = [m.state, m.unknown, m.supportHint, m.simulated, isLastAssistant && s.phase === 'ready' ? (m.followUps || []).join('|') : '', (m.sources || []).map((x) => x.title + x.status).join('|')].join('~');
      if (n.sig !== sig) {
        n.sig = sig; clear(n.extra);
        if (m.role === 'assistant') {
          if (m.state === 'aborted') n.extra.append(h('p', 'tva-meta', 'Abgebrochen.'));
          if (m.state === 'error') n.extra.append(h('p', 'tva-meta tva-meta--err', 'Antwort unvollständig.'));
          if (m.simulated && m.state === 'done') n.extra.append(h('p', 'tva-meta', 'Simulierte Antwort (nur Test, keine echte KI).'));
          if (m.unknown) { n.extra.append(h('p', 'tva-meta', 'Dazu habe ich keine gesicherte Information.')); if (m.supportHint) n.extra.append(h('p', 'tva-meta', m.supportHint)); }
          const sl = srcLine(m); if (sl) n.extra.append(sl);
          if (isLastAssistant && s.phase === 'ready' && m.state === 'done' && m.followUps && m.followUps.length) {
            const f = h('div', 'tva-follow', null, { role: 'group', 'aria-label': 'Folgefragen' });
            m.followUps.forEach((q) => { const b = h('button', 'tva-chip', String(q).slice(0, 120), { type: 'button' }); b.addEventListener('click', () => submit(String(q))); f.append(b); });
            n.extra.append(f);
          }
        }
      }
      return n.el;
    }

    /* --- Rendern: Vorschlagskarte (nur Portal) --- */
    const STEPS = ['Erklären', 'Vorschlagen', 'Übernehmen'];
    function stepper(cur) {
      const ol = h('ol', 'tva-steps', null, { 'aria-label': 'Stufen' });
      STEPS.forEach((t, i) => ol.append(h('li', 'tva-step' + (i < cur ? ' is-done' : '') + (i === cur ? ' is-cur' : ''), t, i === cur ? { 'aria-current': 'step' } : null)));
      return ol;
    }
    function opBlock(op) {
      const wrap = h('div', 'tva-op');
      const hd = h('p', 'tva-op__h', op.label || op.path || 'Feld'); if (op.critical) hd.append(' ', h('span', 'tva-tag tva-tag--warn', 'wichtig'));
      const grid = h('div', 'tva-op__g');
      const col = (lab, val, cls) => { const c = h('div', 'tva-op__c ' + cls); c.append(h('p', 'tva-op__l', lab)); c.append(h('pre', 'tva-op__v', core.valueLines(val).join('\n'))); return c; };
      grid.append(col('Vorher', op.alt, 'is-old'), col('Nachher', op.wert, 'is-new'));
      wrap.append(hd, grid); if (op.grund) wrap.append(h('p', 'tva-op__r', op.grund));
      if (op.critical) wrap.append(h('p', 'tva-op__crit', 'Neuer Zielwert, von der KI vorgeschlagen: ' + core.valueLines(op.wert).join(' ').slice(0, 300)));   // Klartext: der Nutzer prüft das Ziel selbst (z. B. Telefonnummer), bevor er bestätigt
      return wrap;
    }
    function renderCard(p) {
      const cur = cardUi.get(p.id) || { confirming: false, critical: false }; cardUi.set(p.id, cur);
      const el = h('section', 'tva-card', null, { 'aria-label': 'Vorschlag von Telvo Assist' });
      const done = p.ui === 'uebernommen';
      el.append(h('p', 'tva-card__h', done ? 'Vorschlag als Entwurf übernommen' : p.ui === 'verworfen' ? 'Vorschlag verworfen' : 'Vorschlag (noch nicht übernommen)'));
      el.append(stepper(done ? 2 : 1));
      if (p.ui === 'verworfen' || p.ui === 'ersetzt') { el.append(h('p', 'tva-meta', p.ui === 'ersetzt' ? 'Durch einen neuen Vorschlag ersetzt.' : 'Es wurde nichts geändert.')); return el; }
      if (p.reason) el.append(h('p', 'tva-card__r', p.reason));
      (p.ops || []).forEach((op) => { if (op && typeof op === 'object') el.append(opBlock(op)); });
      if (done) {
        el.append(h('p', 'tva-ok', 'Gespeichert als Entwurf' + fmtRev(p.result && p.result.rev) + '. Es wurde nichts veröffentlicht – prüfen und veröffentlichen Sie im Editor selbst.', { role: 'status' }));
        const b = h('button', 'tva-btn tva-btn--2', 'Im Editor ansehen', { type: 'button' }); b.addEventListener('click', () => openEditor(p.area)); el.append(b);
        return el;
      }
      if (p.error) el.append(h('p', 'tva-err', p.error, { role: 'alert' }));
      const act = h('div', 'tva-act');
      if (p.ui === 'veraltet' || p.ui === 'abgelaufen') {
        const b = h('button', 'tva-btn', 'Vorschlag neu anfordern', { type: 'button' }); b.addEventListener('click', () => ctl.reRequest(p.id)); act.append(b);
      } else if (p.ui === 'entschieden') { /* nur Hinweistext */ }
      else if (p.ui === 'wird_uebernommen') { const b = h('button', 'tva-btn', 'Wird übernommen …', { type: 'button', disabled: true }); act.append(b); }
      else if (!cur.confirming) {
        const ok = h('button', 'tva-btn', 'Übernehmen', { type: 'button' }); ok.addEventListener('click', () => { cur.confirming = true; cur.critical = false; refreshCard(p.id, true); });
        const no = h('button', 'tva-btn tva-btn--2', 'Verwerfen', { type: 'button' }); no.addEventListener('click', () => ctl.dismissProposal(p.id));
        act.append(ok, no);
      } else {
        const g = h('div', 'tva-confirm', null, { role: 'group', 'aria-label': 'Übernahme bestätigen' });
        g.append(h('p', 'tva-confirm__t', 'In Ihren Entwurf übernehmen? Es wird nichts veröffentlicht oder aktiviert.'));
        if (options.isDirty && options.isDirty()) g.append(h('p', 'tva-err', 'Im Editor haben Sie ungespeicherte Änderungen. Der Editor wird nach dem Übernehmen nicht automatisch neu geladen; speichern Sie zuerst oder laden Sie die Seite neu, sonst entsteht ein Konflikt.'));
        if (p.requiresCriticalConfirm) { const lst = (p.ops || []).filter((o) => o && o.critical); if (lst.length) { const ul = h('ul', 'tva-crit'); lst.forEach((o) => ul.append(h('li', null, (o.label || o.path) + ': ' + core.valueLines(o.wert).join(' ').slice(0, 200) + ' (von der KI vorgeschlagen)'))); g.append(ul); } }
        let cb = null;
        if (p.requiresCriticalConfirm) {
          const lab = h('label', 'tva-check'); cb = h('input', null, null, { type: 'checkbox' }); cb.checked = !!cur.critical;
          lab.append(cb, h('span', null, 'Ich habe den oben genannten Zielwert geprüft und bestätige die Änderung an Weiterleitung bzw. Eskalation ausdrücklich.')); g.append(lab);
        }
        const yes = h('button', 'tva-btn', 'Ja, in den Entwurf übernehmen', { type: 'button' }); if (cb && !cb.checked) yes.disabled = true;
        if (cb) cb.addEventListener('change', () => { cur.critical = cb.checked; yes.disabled = !cb.checked; });
        yes.addEventListener('click', () => { cur.confirming = false; ctl.applyProposal(p.id, { confirmCritical: !!(cb && cb.checked) }); });
        const back = h('button', 'tva-btn tva-btn--2', 'Zurück', { type: 'button' }); back.addEventListener('click', () => { cur.confirming = false; refreshCard(p.id, true); });
        act.append(yes, back); g.append(act); el.append(g); setTimeout(() => (cb || yes).focus({ preventScroll: false }), 0); return el;
      }
      el.append(act);
      return el;
    }
    function refreshCard(pid_, force) { const p = ctl.state.proposals.find((x) => x.id === pid_); if (!p) return; const c = cards.get(pid_); const cu = cardUi.get(pid_) || {}; const sig = [p.ui, p.error, cu.confirming].join('~'); if (c && c.sig === sig && !force) return; const el = renderCard(p); if (c) { c.el.replaceWith(el); c.el = el; c.sig = sig; } else { cards.set(pid_, { el, sig }); } if (c && cu.confirming === false && p.ui === 'offen') { const b = el.querySelector('.tva-btn'); if (b) b.focus(); } }

    /* --- Rendern: Gesamt --- */
    function render() {
      raf = 0; dirtyRender = false; if (!ctl) return;
      const s = ctl.state;
      sim.hidden = !s.simulated || s.phase === 'unavailable';
      const busy = s.phase === 'sending' || s.phase === 'streaming';
      log.setAttribute('aria-busy', busy ? 'true' : 'false');
      const blocked = s.phase === 'unavailable' || s.phase === 'offline' || (s.lastError && s.lastError.blocking) || (s.quota && s.quota.remainingToday === 0);
      /* Nachrichten und Vorschlagskarten synchronisieren (stabile Reihenfolge) */
      const keep = new Set(); const lastA = [...s.messages].reverse().find((m) => m.role === 'assistant');
      const order = [];
      for (const m of s.messages) { order.push(renderMessage(m, m === lastA, s)); keep.add(m.key); }
      for (const [k, n] of nodes) if (!keep.has(k)) { n.el.remove(); nodes.delete(k); }
      if (portal) {
        const ids = new Set(s.proposals.map((p) => p.id));
        for (const [k, c] of cards) if (!ids.has(k)) { c.el.remove(); cards.delete(k); cardUi.delete(k); }
        for (const p of s.proposals) {
          if (!cards.has(p.id)) cards.set(p.id, { el: renderCard(p), sig: [p.ui, p.error, (cardUi.get(p.id) || {}).confirming].join('~'), after: lastA ? lastA.key : null });
          else refreshCard(p.id);
        }
        for (const p of s.proposals) {
          const c = cards.get(p.id); const ai = order.findIndex((el) => el === (nodes.get(c.after) || {}).el);
          const at = ai < 0 ? order.length : ai + 1; let off = 0; for (const q of s.proposals) { if (q === p) break; const qc = cards.get(q.id); if (qc && qc.after === c.after) off++; }
          order.splice(at + off, 0, c.el);
        }
      }
      order.forEach((el, i) => { if (log.children[i] !== el) log.insertBefore(el, log.children[i] || null); });
      /* Banner */
      let btxt = '', bkind = 'info', bretry = false;
      if (s.phase === 'unavailable') { btxt = s.unavailable.text; bkind = 'warn'; }
      else if (s.phase === 'offline') { btxt = s.unavailable.text; bkind = 'warn'; bretry = true; }
      else if (s.lastError) { btxt = s.lastError.text; bkind = s.lastError.kind === 'offline' || s.lastError.kind === 'busy' || s.lastError.kind === 'rate' ? 'warn' : 'err'; bretry = !!s.lastError.retryable; }
      else if (s.quota && s.quota.remainingToday === 0) { btxt = 'Das Tageskontingent für Telvo Assist ist aufgebraucht. Bitte versuchen Sie es morgen erneut.'; bkind = 'warn'; }
      clear(banner); banner.hidden = !btxt;
      if (btxt) {
        banner.className = 'tva-banner tva-banner--' + bkind; banner.setAttribute('role', bkind === 'err' ? 'alert' : 'status'); banner.append(h('p', 'tva-banner__t', btxt));
        if (bretry) { const b = h('button', 'tva-btn tva-btn--2', s.phase === 'offline' ? 'Erneut verbinden' : 'Erneut versuchen', { type: 'button' }); b.addEventListener('click', () => { if (s.phase === 'offline') { ctl.refreshStatus(); } else ctl.retry(); }); banner.append(b); }
        if (s.lastError && (s.lastError.kind === 'toolong' || s.lastError.kind === 'notfound')) { const b = h('button', 'tva-btn tva-btn--2', 'Neues Gespräch', { type: 'button' }); b.addEventListener('click', () => ctl.newConversation()); banner.append(b); }
        if (s.phase === 'unavailable' && !portal && options.contactUrl) banner.append(h('a', 'tva-link', 'Kontakt aufnehmen', { href: options.contactUrl }));
      }
      /* Schnellfragen */
      clear(quick);
      const curArea = (getContext() || {}).area; const showQuick = s.phase === 'ready' && !blocked && (!s.messages.length || (portal && s.askedArea && s.askedArea !== curArea));
      quick.hidden = !showQuick;
      if (showQuick) core.quickQuestions(mode, curArea).forEach((q) => { const b = h('button', 'tva-chip', q, { type: 'button' }); b.addEventListener('click', () => submit(q)); quick.append(b); });
      /* Eingabe */
      const max = (s.status && s.status.limits && s.status.limits.maxInputChars) || 1000; ta.maxLength = max;
      ta.disabled = !!blocked || s.phase === 'init'; sendBtn.hidden = busy; stopBtn.hidden = !busy; sendBtn.disabled = ta.disabled;
      form.classList.toggle('is-off', ta.disabled);
      const left = max - ta.value.length; count.hidden = left > max * 0.2; count.textContent = `${ta.value.length}/${max}`;
      newBtn.hidden = !(s.messages.length || s.conversationId);
      /* Sprache */
      const va = !!s.voice.available;
      modes.hidden = !va; voiceNote.hidden = va || !open ? true : false;
      voiceNote.textContent = va ? '' : 'Sprachmodus: derzeit nicht verfügbar.';
      if (vconsB.dataset.sim !== String(!!s.voice.simulated)) {
        vconsB.dataset.sim = String(!!s.voice.simulated); clear(vconsB);
        const L = s.voice.simulated
          ? ['Simulation: Es wird kein Audio übertragen und es antwortet keine KI-Stimme.', 'Nur der Ablauf wird getestet; die Antworten sind nicht von einer KI erzeugt.']
          : ['Ihre Stimme wird live über Ihr Mikrofon aufgenommen und zur Beantwortung an OpenAI übertragen. Es antwortet eine KI-Stimme; Antworten können Fehler enthalten.', 'Das Transkript wird nur in Ihrem Browser angezeigt und nicht gespeichert.', 'Die Anbindung an die Live-Sprachschnittstelle ist noch nicht live verifiziert; es kann Störungen geben.'];
        L.forEach((x) => vconsB.append(h('li', null, x)));
      }
      vbtn.disabled = !voiceConsent && !voiceActive;
      vnote.hidden = !(va && s.voice.simulated && s.voice.message); vnote.textContent = vnote.hidden ? '' : s.voice.message;
      if (!va && voiceOn) setVoiceMode(false);
      if (open && log.dataset.stick !== '0') log.scrollTop = log.scrollHeight;
    }
    const schedule = () => { if (dirtyRender) return; dirtyRender = true; raf = (root.requestAnimationFrame || ((f) => setTimeout(f, 16)))(render); };
    if (ctl) ctl.subscribe(() => schedule());
    log.addEventListener('scroll', () => { log.dataset.stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 24 ? '1' : '0'; });

    /* --- Aktionen --- */
    function submit(text) { if (!ctl) return false; text = String(text == null ? ta.value : text); if (!text.trim() || ctl.state.phase !== 'ready') return false; ta.value = ''; autoGrow(); log.dataset.stick = '1'; ctl.send(text); return true; }
    function autoGrow() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; ta.style.overflowY = ta.scrollHeight > 140 ? 'auto' : 'hidden'; }
    function openEditor(area) {
      if (options.openEditor) { options.openEditor(area, core.AREA_SECTION[area]); }
      else if (portal) { const sec = core.AREA_SECTION[area]; root.location.hash = '#/assistant' + (sec ? '?abschnitt=' + sec : ''); }
      if (mqMobile()) closePanel(false);
    }
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    ta.addEventListener('input', () => { autoGrow(); schedule(); });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    stopBtn.addEventListener('click', () => ctl && ctl.abort());
    newBtn.addEventListener('click', () => { if (ctl) ctl.newConversation(); stopVoice(); clear(vtx); vNodes.clear(); ta.focus(); });

    /* --- Öffnen/Schließen, Fokus --- */
    function focusables() { return [...panel.querySelectorAll('button, a[href], textarea, input, [tabindex="0"]')].filter((e) => !e.disabled && !e.closest('[hidden]') && (e.offsetWidth || e.offsetHeight || e.getClientRects().length)); }
    function openPanel() {
      if (open) return; open = true; lastFocus = doc.activeElement;
      panel.hidden = false; fab.setAttribute('aria-expanded', 'true'); fab.setAttribute('aria-label', 'Telvo Assist schließen'); host.classList.add('is-open');
      panel.setAttribute('aria-modal', mqMobile() ? 'true' : 'false'); if (mqMobile()) doc.documentElement.classList.add('tva-lock');
      if (ctl) {
        ctl.refreshStatus().then(() => { ctl.restore(); render(); if (open && !voiceOn && !ta.disabled && (doc.activeElement === title || doc.activeElement === doc.body)) ta.focus({ preventScroll: true }); });
        if (bot) bot.warm();
      }
      render();
      (root.requestAnimationFrame || setTimeout)(() => { if (!ta.disabled && !voiceOn) ta.focus({ preventScroll: true }); else title.focus({ preventScroll: true }); log.scrollTop = log.scrollHeight; });
    }
    function closePanel(restore) {
      if (!open) return; open = false; stopVoice();
      panel.hidden = true; fab.setAttribute('aria-expanded', 'false'); fab.setAttribute('aria-label', 'Telvo Assist öffnen'); host.classList.remove('is-open'); doc.documentElement.classList.remove('tva-lock');
      if (restore !== false) (fab).focus({ preventScroll: true });
    }
    fab.addEventListener('click', () => (open ? closePanel() : openPanel()));
    closeBtn.addEventListener('click', () => closePanel());
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(); return; }
      if (e.key !== 'Tab') return;
      const f = focusables(); if (!f.length) return; const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && (doc.activeElement === first || doc.activeElement === panel || doc.activeElement === title)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open && !panel.contains(doc.activeElement) && !doc.querySelector('dialog[open]')) closePanel(); });
    root.addEventListener('online', () => { if (ctl && ctl.state.phase === 'offline') ctl.refreshStatus(); });

    /* --- Sprachmodus --- */
    function setVoiceError(msg) { verr.hidden = !msg; verr.textContent = msg || ''; }
    function setVoiceMode(on) {
      if (on === voiceOn) return; voiceOn = on;
      mText.setAttribute('aria-pressed', String(!on)); mVoice.setAttribute('aria-pressed', String(on));
      body.hidden = on; form.hidden = on; vbox.hidden = !on; host.classList.toggle('is-voice', on);
      if (!on) { stopVoice(); ta.focus({ preventScroll: true }); } else { setVoiceError(''); const v = voiceReg.get(); if (!v) setVoiceError('Das Sprachmodul ist nicht geladen. Bitte laden Sie die Seite neu.'); vbtn.focus({ preventScroll: true }); }
    }
    function setVbtn(active) { voiceActive = active; vcons.hidden = active; vbtn.disabled = !active && !voiceConsent; clear(vbtn); vbtn.append(icon(active ? IC.stop : IC.mic), h('span', 'tva-send__t', active ? 'Gespräch beenden' : 'Gespräch starten')); vbtn.classList.toggle('tva-send--stop', active); }
    const unVoice = voiceReg.onStatus((st, d) => {
      vstat.textContent = (d && d.label) || VOICE_LABEL[st] || st;
      if (st === 'ended' || st === 'idle' || st === 'error') setVbtn(false);
      if (st === 'error') setVoiceError((d && d.message) || VOICE_LABEL.error);
    });
    function addTranscript(t) {
      if (!t || typeof t.text !== 'string') return;
      let n = t.id != null ? vNodes.get(t.id) : null;
      if (!n) { n = h('p', 'tva-vt tva-vt--' + (t.role === 'user' ? 'user' : 'assistant')); n.append(h('span', 'tva-sr', t.role === 'user' ? 'Sie: ' : 'Telvo Assist: '), h('span', null, '')); vtx.append(n); if (t.id != null) vNodes.set(t.id, n); }
      n.lastChild.textContent = t.text; vtx.scrollTop = vtx.scrollHeight;
    }
    async function startVoice() {
      const v = voiceReg.get(); setVoiceError('');
      if (!v) { setVoiceError('Das Sprachmodul ist nicht geladen. Bitte laden Sie die Seite neu.'); return; }
      if (!voiceConsent) { setVoiceError('Bitte bestätigen Sie zuerst den Hinweis.'); return; }
      if (v.supported && !v.supported()) { setVoiceError('Ihr Browser unterstützt den Sprachmodus nicht.'); return; }
      voiceAc = typeof AbortController !== 'undefined' ? new AbortController() : null; setVbtn(true);
      const c = getContext() || {};
      try { await v.start({ mode, apiBase, area: c.area || 'allgemein', assistantId: c.assistantId, tenantId: portal ? c.tenantId : undefined, container: vext, signal: voiceAc && voiceAc.signal, onStatus: (st, d) => voiceReg.emit(st, d), onTranscript: addTranscript, onProposal: (p) => ctl && ctl.addProposal(p, '', c.area), onError: (e) => { setVoiceError((e && e.message) || VOICE_LABEL.error); setVbtn(false); } }); }
      catch (e) { setVoiceError((e && e.message) || VOICE_LABEL.error); setVbtn(false); voiceReg.emit('error', { message: (e && e.message) || undefined }); }
    }
    function stopVoice() { if (voiceAc) { try { voiceAc.abort(); } catch { /* egal */ } voiceAc = null; } const v = voiceReg.get(); if (voiceActive && v && v.stop) { try { Promise.resolve(v.stop()).catch(() => {}); } catch { /* egal */ } } if (voiceActive) { setVbtn(false); voiceReg.emit('ended'); } }
    vbtn.addEventListener('click', () => (voiceActive ? stopVoice() : startVoice()));
    mText.addEventListener('click', () => setVoiceMode(false));
    mVoice.addEventListener('click', () => setVoiceMode(true));

    /* --- Nicht angeschlossen --- */
    if (!ctl) {
      ta.disabled = true; sendBtn.disabled = true; form.classList.add('is-off'); newBtn.hidden = true;
      banner.hidden = false; banner.className = 'tva-banner tva-banner--warn'; banner.append(h('p', 'tva-banner__t', core.TEXT.notWired + (options.preview ? ' Das ist eine Vorschau ohne Server.' : '')));
      if (options.contactUrl) banner.append(h('a', 'tva-link', 'Zur Kontaktseite', { href: options.contactUrl }));
      notice.hidden = true;
    }

    (options.root || doc.body).append(host);
    const api = {
      open: openPanel, close: closePanel, isOpen: () => open, el: host, controller: ctl,
      destroy() { closePanel(false); unVoice(); host.remove(); if (portal) { try { root.sessionStorage.removeItem('telvo-assist-portal'); } catch { /* ignorieren */ } } },
      /** Kontext hat sich geändert (Route/Abschnitt): Schnellfragen neu zeichnen. */
      refresh: schedule,
    };
    return api;
  }

  /* ---------- Auto-Mount (Website) ---------- */
  function auto() {
    const r = doc.querySelector('[data-assist-root]'); if (!r || r.dataset.mounted) return;
    r.dataset.mounted = '1';
    const d = r.dataset;
    mount({ mode: 'public', apiBase: d.apiUrl || '', privacyUrl: d.privacyUrl || '', contactUrl: d.contactUrl || '', preview: d.preview === '1', lift: d.lift === '1', root: doc.body });
  }
  root.TelvoAssist.mount = mount;
  root.TelvoAssist.voice = voiceReg;
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', auto); else auto();
})(typeof globalThis !== 'undefined' ? globalThis : this);
