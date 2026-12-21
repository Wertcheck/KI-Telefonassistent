'use strict';
/* Einrichtungsassistent: läuft komplett im Browser und nutzt das gemeinsame Datenmodell (telvo-model.js).
   Nutzereingaben werden nie als HTML eingefügt (nur textContent/DOM-Knoten). */
(() => {
  const root = document.querySelector('[data-wizard-root]');
  const M = globalThis.TelvoModel;
  if (!root || !M) return;
  const form = root.querySelector('[data-wizard]');
  const $ = (s, r = form) => r.querySelector(s);
  const $$ = (s, r = form) => [...r.querySelectorAll(s)];
  const cfg = { portalUrl: root.dataset.portalUrl || '', apiUrl: (root.dataset.apiUrl || '').replace(/\/+$/, ''), preview: root.dataset.preview === '1' };
  const KEY = 'telvo-einrichtung-v2';
  const LABELS = ['Unternehmen', 'Wissen', 'Persönlichkeit', 'Aufgaben', 'Telefon', 'Abschluss'];
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  const combos = {};   // id -> { get(), set(), recommend() }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fold = (t) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  /* ---------- Such-Auswahl (ARIA-Combobox, Einfach- und Mehrfachauswahl) ---------- */
  function initCombo(box) {
    const id = box.dataset.combo, multi = 'multi' in box.dataset;
    const input = $('.combo__in', box), list = $('.combo__list', box), none = $('.combo__none', box), chips = $('[data-chips]', box);
    const opts = $$('[role=option]', list);
    let sel = [], act = -1;
    input.name = id;
    const labelOf = (val) => { const o = opts.find((x) => x.dataset.value === val); return o ? $('.combo__t', o).textContent : ''; };
    const shown = () => opts.filter((o) => !o.hidden);
    const setAct = (i) => {
      const v = shown(); act = v.length ? (i + v.length) % v.length : -1;
      opts.forEach((o) => o.classList.toggle('is-active', v[act] === o));
      if (v[act]) { input.setAttribute('aria-activedescendant', v[act].id); v[act].scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
    };
    const filter = (q) => { const f = fold(q.trim()); opts.forEach((o) => { o.hidden = !!f && !fold($('.combo__t', o).textContent).includes(f); }); none.hidden = !f || shown().length > 0; };
    const open = () => { list.hidden = false; input.setAttribute('aria-expanded', 'true'); };
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); act = -1; none.hidden = true; opts.forEach((o) => { o.hidden = false; o.classList.remove('is-active'); }); if (!multi) input.value = sel[0] ? labelOf(sel[0]) : ''; else input.value = ''; };
    const render = () => {
      opts.forEach((o) => o.setAttribute('aria-selected', String(sel.includes(o.dataset.value))));
      if (chips) { chips.textContent = ''; sel.forEach((val) => { const li = el('li', 'wchip'); li.append(el('span', '', labelOf(val))); const b = el('button', '', '×'); b.type = 'button'; b.setAttribute('aria-label', `${labelOf(val)} entfernen`); b.addEventListener('click', () => { sel = sel.filter((x) => x !== val); render(); input.dispatchEvent(new Event('change', { bubbles: true })); }); li.append(b); chips.append(li); }); }
      if (!multi && document.activeElement !== input) input.value = sel[0] ? labelOf(sel[0]) : '';
    };
    const choose = (val) => {
      if (multi) sel = sel.includes(val) ? sel.filter((x) => x !== val) : [...sel, val];
      else { sel = [val]; close(); }
      render(); if (multi) close();
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    input.addEventListener('focus', () => { if (!multi) input.select(); });
    input.addEventListener('click', () => { if (list.hidden) { filter(''); open(); setAct(sel[0] && !multi ? shown().findIndex((o) => o.dataset.value === sel[0]) : 0); } });
    input.addEventListener('input', () => { if (list.hidden) open(); filter(input.value); setAct(0); if (!multi && !input.value) { sel = []; render(); } });
    input.addEventListener('keydown', (e) => {
      const k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); if (list.hidden) { filter(''); open(); setAct(0); } else setAct(act + (k === 'ArrowDown' ? 1 : -1)); }
      else if (k === 'Home' && !list.hidden) { e.preventDefault(); setAct(0); }
      else if (k === 'End' && !list.hidden) { e.preventDefault(); setAct(-1); }
      else if (k === 'Enter' && !list.hidden) { e.preventDefault(); e.stopPropagation(); const o = shown()[act] || (shown().length === 1 ? shown()[0] : null); if (o) choose(o.dataset.value); }
      else if (k === 'Escape' && !list.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
      else if (k === 'Backspace' && multi && !input.value && sel.length) { sel.pop(); render(); input.dispatchEvent(new Event('change', { bubbles: true })); }
    });
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => { const o = e.target.closest('[role=option]'); if (o) choose(o.dataset.value); });
    box.addEventListener('focusout', (e) => { if (!box.contains(e.relatedTarget)) close(); });
    $('.combo__chev', box).addEventListener('click', () => { input.focus(); if (list.hidden) { filter(''); open(); setAct(0); } else close(); });
    render();
    return { get: () => [...sel], set: (arr) => { sel = (arr || []).filter((x) => opts.some((o) => o.dataset.value === x)); render(); }, recommend: (arr) => opts.forEach((o) => { $('.combo__rec', o).hidden = !arr.includes(o.dataset.value); }) };
  }
  $$('[data-combo]').forEach((b) => { combos[b.dataset.combo] = initCombo(b); });

  /* ---------- Öffnungszeiten-Presets, bedingte Felder ---------- */
  const PRESETS = { 'mf-9-17': [5, '09:00', '17:00'], 'mf-8-16': [5, '08:00', '16:00'], 'mf-9-18': [5, '09:00', '18:00'], 'ms-9-17': [6, '09:00', '17:00'], 'alle-8-20': [7, '08:00', '20:00'] };
  const applyPreset = (key) => { const p = PRESETS[key]; if (!p) return; M.DAYS.forEach((_, i) => { form.elements[`h${i}_on`].checked = i < p[0]; form.elements[`h${i}_from`].value = p[1]; form.elements[`h${i}_to`].value = p[2]; }); };
  function syncPreset() {
    const cur = M.DAYS.map((_, i) => `${form.elements[`h${i}_on`].checked ? 1 : 0}${v(`h${i}_from`)}${v(`h${i}_to`)}`);
    const key = Object.keys(PRESETS).find((k) => { const p = PRESETS[k]; return M.DAYS.every((_, i) => (i < p[0] ? cur[i] === `1${p[1]}${p[2]}` : cur[i].startsWith('0'))); });
    form.elements.h_preset.value = key || 'custom';
    hoursSummary();
  }
  function hoursSummary() { const sel = form.elements.h_preset; const t = sel.value === 'custom' ? (M.hoursText(read()) || 'Keine Öffnungszeiten') : sel.options[sel.selectedIndex].text; const e = $('[data-hours-sum]'); e.textContent = t; e.title = M.hoursText(read()) || t; }
  /* Live-Werte in den Kopfzeilen der einklappbaren Bereiche (Anzahl Fragen/Dokumente) */
  function updateCounts() { const n = $$('.faq-row').length; $('[data-faq-count]').textContent = n ? String(n) : ''; }
  function syncConditional() {
    const esk = v('eskal'); $('[data-eskal-ziel]').hidden = esk === 'rueckruf';
    const lab = $('[data-eskal-ziel] label'); if (lab) lab.firstChild.textContent = esk === 'mail' ? 'E-Mail-Adresse ' : 'Telefonnummer ';
    $('[data-nummer-wert]').hidden = v('nummer') !== 'weiterleitung';
  }

  let pos = 0;                // Index in flow()
  let greetingTouched = false;
  let faqUid = 0;

  const flow = () => [1, 2, 3, 4, 5, 6];
  const step = () => flow()[pos];

  /* ---------- Formular <-> Modell ---------- */
  const v = (n) => (form.elements[n] ? form.elements[n].value : '');
  const checkedVals = (n) => $$(`input[name="${n}"]:checked`).map((e) => e.value);
  const radio = (n) => (($(`input[name="${n}"]:checked`) || {}).value || '');
  const branche = () => (combos.branche ? combos.branche.get()[0] || '' : '');
  const reveal = (n) => { for (let d = n && n.closest && n.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true; };

  const read = () => M.normalize({
    schemaVersion: M.SCHEMA_VERSION,
    erstelltAm: new Date().toISOString(),
    betreuung: 'selbst',
    unternehmen: { name: v('firma'), branche: branche(), ansprechpartner: v('kontakt_name'), email: v('kontakt_email'), telefon: v('kontakt_tel'), website: v('website'), adresse: v('adresse'), einzugsgebiet: v('einzugsgebiet') },
    leistungen: v('leistungen'),
    oeffnungszeiten: M.DAYS.map((tag, i) => ({ tag, geoeffnet: !!form.elements[`h${i}_on`].checked, von: v(`h${i}_from`), bis: v(`h${i}_to`) })),
    faqs: $$('.faq-row').map((r) => ({ frage: $('[data-q]', r).value.trim(), antwort: $('[data-a]', r).value.trim() })),
    verhalten: { begruessung: v('begruessung'), ton: radio('ton'), anrede: radio('anrede'), aufgaben: checkedVals('aufgaben'), eskalation: { modus: v('eskal'), ziel: v('eskal_ziel') }, aufzeichnung: !!form.elements.aufzeichnung.checked },
    rufnummer: { variante: v('nummer'), bestehendeNummer: v('nummer_wert') },
    integrationenWunsch: combos.integr ? combos.integr.get() : [],
    integrationenSonstige: v('integr_sonst'),
    uebergabe: { anliegen: '', wunschzeit: '' },
    dokumente: [],   // Dokumente werden nie im Wizard erfasst, sondern nach der Registrierung im Portal hochgeladen
  });

  const setRadio = (n, val) => $$(`input[name="${n}"]`).forEach((e) => (e.checked = e.value === val));
  const setChecks = (n, arr) => $$(`input[name="${n}"]`).forEach((e) => (e.checked = arr.includes(e.value)));
  const write = (m) => {
    const set = (n, val) => { if (form.elements[n]) form.elements[n].value = val; };
    set('firma', m.unternehmen.name); combos.branche.set(m.unternehmen.branche ? [m.unternehmen.branche] : []); set('einzugsgebiet', m.unternehmen.einzugsgebiet); set('kontakt_name', m.unternehmen.ansprechpartner); set('kontakt_email', m.unternehmen.email); set('kontakt_tel', m.unternehmen.telefon); set('website', m.unternehmen.website); set('adresse', m.unternehmen.adresse);
    set('leistungen', m.leistungen);
    m.oeffnungszeiten.forEach((o, i) => { form.elements[`h${i}_on`].checked = o.geoeffnet; set(`h${i}_from`, o.von); set(`h${i}_to`, o.bis); });
    faqList.textContent = ''; m.faqs.forEach((f) => addFaq(f.frage, f.antwort));
    set('begruessung', m.verhalten.begruessung); setRadio('ton', m.verhalten.ton); setRadio('anrede', m.verhalten.anrede); setChecks('aufgaben', m.verhalten.aufgaben);
    set('eskal', m.verhalten.eskalation.modus); set('eskal_ziel', m.verhalten.eskalation.ziel); form.elements.aufzeichnung.checked = m.verhalten.aufzeichnung;
    set('nummer', m.rufnummer.variante); set('nummer_wert', m.rufnummer.bestehendeNummer); combos.integr.set(m.integrationenWunsch); set('integr_sonst', m.integrationenSonstige);
    syncPreset(); syncConditional(); renderSugg();
  };

  const fmtSize = (b) => (b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB');

  /* ---------- Fehler ---------- */
  const err = (id, msg) => {
    const e = document.getElementById(id + '-e'); if (!e) return;
    e.textContent = msg || ''; e.hidden = !msg;
    const inp = document.getElementById(id === 'branche' || id === 'integr' ? id + '_q' : id);
    if (inp && inp.setAttribute && inp.tagName !== 'FIELDSET') { inp.setAttribute('aria-invalid', msg ? 'true' : 'false'); if (msg) { const d = new Set((inp.getAttribute('aria-describedby') || '').split(' ').filter(Boolean)); d.add(id + '-e'); inp.setAttribute('aria-describedby', [...d].join(' ')); } }
  };
  const focusField = (id) => { const t = document.getElementById(id === 'branche' || id === 'integr' ? id + '_q' : id); if (!t) return; reveal(t); (t.tagName === 'FIELDSET' ? $('input', t) : t).focus(); };

  /* ---------- FAQs, Vorschläge ---------- */
  const faqList = $('[data-faq-list]');
  function addFaq(q = '', a = '', open = false) {
    const id = ++faqUid;
    const row = el('details', 'faq-row'); row.open = open;
    const sum = el('summary'); const t = el('span', 'faq-row__q', q || 'Neue Frage'); sum.append(t, chevron());
    const body = el('div', 'faq-row__b');
    const f1 = el('div', 'f'); const l1 = el('label', '', 'Frage'); l1.htmlFor = 'fq' + id; const i1 = el('input'); i1.id = 'fq' + id; i1.maxLength = M.LIMITS.short; i1.dataset.q = ''; i1.value = q; f1.append(l1, i1);
    const f2 = el('div', 'f'); const l2 = el('label', '', 'Antwort'); l2.htmlFor = 'fa' + id; const i2 = el('textarea'); i2.id = 'fa' + id; i2.rows = 3; i2.maxLength = M.LIMITS.text; i2.dataset.a = ''; i2.value = a; f2.append(l2, i2);
    i1.addEventListener('input', () => { t.textContent = i1.value.trim() || 'Neue Frage'; });
    const rm = el('button', 'linklike faq-row__rm', 'Frage entfernen'); rm.type = 'button';
    rm.addEventListener('click', () => { row.remove(); renderSugg(); changed(); });
    body.append(f1, f2, rm); row.append(sum, body); faqList.append(row); return row;
  }
  const chevron = () => { const s2 = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s2.setAttribute('class', 'icon'); s2.setAttribute('viewBox', '0 0 24 24'); s2.setAttribute('fill', 'none'); s2.setAttribute('stroke', 'currentColor'); s2.setAttribute('stroke-width', '1.6'); s2.setAttribute('stroke-linecap', 'round'); s2.setAttribute('stroke-linejoin', 'round'); s2.setAttribute('aria-hidden', 'true'); const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p2.setAttribute('d', 'm6 9 6 6 6-6'); s2.append(p2); return s2; };
  $('[data-faq-add]').addEventListener('click', () => { if ($$('.faq-row').length >= M.LIMITS.faqs) return; addFaq('', '', true).querySelector('[data-q]').focus(); updateCounts(); });
  const renderSugg = () => {
    const b = M.BRANCHEN[branche()] || M.BRANCHEN.andere;
    const have = new Set($$('[data-q]').map((i) => i.value.trim()));
    const box = $('[data-sugg]'); box.textContent = '';
    b.faqs.filter((q) => !have.has(q)).forEach((q) => { const btn = el('button', 'chipbtn', '+ ' + q); btn.type = 'button'; btn.addEventListener('click', () => { const r = addFaq(q, '', true); $('[data-a]', r).focus(); renderSugg(); changed(); }); box.append(btn); });
    const lb = $('[data-leist-sugg]'); lb.textContent = '';
    const cur = form.elements.leistungen.value.toLowerCase();
    (b.vorschlaege || []).filter((x) => !cur.includes(x.toLowerCase())).forEach((x) => { const btn = el('button', 'chipbtn', '+ ' + x); btn.type = 'button'; btn.addEventListener('click', () => { const ta = form.elements.leistungen; ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + '- ' + x; changed(); renderSugg(); }); lb.append(btn); });
    form.elements.leistungen.placeholder = b.leistungen;
  };
  let tasksTouched = false;
  const applyBranche = () => {
    const b = M.BRANCHEN[branche()]; if (!b) return;
    if (!tasksTouched) setChecks('aufgaben', b.aufgaben);
    if (combos.integr) combos.integr.recommend(b.integr);
  };

  /* ---------- Vorschau & Zusammenfassung (nur DOM-Knoten) ---------- */
  const renderPreview = (host, short) => {
    const m = read(); host.textContent = '';
    host.append(el('h3', 'h4', 'Gesprächsvorschau'));
    const note = el('p', 'preview__note', 'Simulation aus Ihren Angaben. Keine echte KI-Antwort, keine Sprachausgabe.');
    const chat = el('ol', 'chat'); chat.setAttribute('aria-label', 'Beispielgespräch');
    const script = M.previewScript(m); (short ? script.slice(0, 1) : script).forEach((t) => { const li = el('li', 'chat__' + t.wer); li.append(el('span', 'chat__who', t.wer === 'assistent' ? 'Assistent' : 'Anrufer'), el('p', '', t.text)); chat.append(li); });
    host.append(note, chat);
  };
  const renderSummary = () => {
    const m = read(); const box = $('[data-summary]'); box.textContent = '';
    const open = M.hoursText(m) || 'keine';
    const bl = (M.BRANCHEN[m.unternehmen.branche] || {}).label || '';
    const rows = [['Unternehmen', `${m.unternehmen.name} · ${bl}`, 1], ['Ansprechpartner', `${m.unternehmen.ansprechpartner} · ${m.unternehmen.email}`, 1], ['Wissen', `${m.faqs.length} ${m.faqs.length === 1 ? 'Frage' : 'Fragen'} · Dokumente folgen im Portal`, 2], ['Öffnungszeiten', open, 2], ['Persönlichkeit', `${M.TON[m.verhalten.ton]} · ${m.verhalten.anrede === 'du' ? 'Du' : 'Sie'}`, 3], ['Aufgaben', m.verhalten.aufgaben.map((a) => M.AUFGABEN[a]).join(', ') || '–', 4], ['Rufnummer', M.NUMMER[m.rufnummer.variante], 5], ['Anbindungen (Wunsch)', [...m.integrationenWunsch.map((i) => M.INTEGR[i]), m.integrationenSonstige].filter(Boolean).join(', ') || 'keine', 5]];
    const dl = el('dl'); rows.forEach(([k, val, st]) => { const d = el('div'); const b = el('button', 'linklike', 'Ändern'); b.type = 'button'; b.setAttribute('aria-label', `${k} ändern`); b.addEventListener('click', () => { pos = flow().indexOf(st); show(); }); d.append(el('dt', '', k), el('dd', '', val), b); dl.append(d); }); box.append(dl);
  };
  /* ---------- Navigation ---------- */
  const renderStepper = () => {
    const ol = root.querySelector('[data-stepper]'); ol.textContent = '';
    const n = flow().length;
    flow().forEach((st, i) => {
      const li = el('li', i < pos ? 'is-done' : i === pos ? 'is-current' : ''); if (i === pos) li.setAttribute('aria-current', 'step');
      const num = el('span', 'stepper__n', i < pos ? '✓' : String(i + 1)); num.setAttribute('aria-hidden', 'true'); li.append(num, el('span', 'stepper__t', LABELS[st - 1])); ol.append(li);
    });
    $('[data-progress-t]').textContent = `Schritt ${pos + 1} von ${n} · ${LABELS[step() - 1]}`;
    const bar = $('[data-progress-bar]'); bar.setAttribute('aria-valuemax', String(n)); bar.setAttribute('aria-valuenow', String(pos + 1)); bar.setAttribute('aria-valuetext', `Schritt ${pos + 1} von ${n}: ${LABELS[step() - 1]}`); bar.firstElementChild.style.width = `${((pos + 1) / n) * 100}%`;
  };
  const show = (focus = true) => {
    const s = step();
    $$('.step').forEach((n) => (n.hidden = +n.dataset.step !== s));
    $('[data-back]').hidden = pos === 0; $('[data-next]').hidden = pos === flow().length - 1;
    renderStepper(); updateCounts();
    if (s === 2) renderSugg();
    if (s === 3) { if (!greetingTouched) form.elements.begruessung.value = M.defaultGreeting(read()); renderPreview($('[data-preview-host="short"]'), true); }
    if (s === 4 || s === 5) { applyBranche(); syncConditional(); }
    if (s === 6) { renderSummary(); renderPreview($('[data-preview-host="full"]'), false); }
    if (s === 2) syncPreset();
    if (focus) { const h = $(`#s${s}`); h.focus({ preventScroll: true }); form.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); }
  };

  /* Fehlermeldung unter dem Feld mit in den sichtbaren Bereich holen (nicht unter der festen Leiste) */
  const showErr = (id) => { const e = document.getElementById(id + '-e'); if (e && !e.hidden) e.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' }); };
  const validateStep = (s) => {
    const m = read(); const e = M.validate(m, s); const ids = Object.keys(e);
    ['firma', 'branche', 'kontakt_name', 'kontakt_email', 'website', 'leistungen', 'begruessung', 'aufgaben', 'eskal_ziel', 'nummer_wert', ...M.DAYS.map((_, i) => `h${i}_to`)].forEach((id) => { if (document.getElementById(id + '-e')) err(id, e[id] || ''); });
    if (s === 6) { const ok = form.elements.consent.checked; err('consent', ok ? '' : 'Bitte stimmen Sie der Verarbeitung zu.'); if (!ok) { form.elements.consent.focus(); showErr('consent'); return false; } }
    if (ids.length) { focusField(ids[0]); showErr(ids[0]); return false; }
    return true;
  };
  $('[data-next]').addEventListener('click', () => { if (validateStep(step())) { changed(); pos++; show(); } });
  $('[data-back]').addEventListener('click', () => { pos--; show(); });
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !['checkbox', 'radio'].includes(e.target.type) && pos < flow().length - 1) { e.preventDefault(); $('[data-next]').click(); } });
  form.elements.begruessung.addEventListener('input', () => { greetingTouched = true; });
  form.addEventListener('change', (e) => { if (e.target.name === 'h_preset') { if (e.target.value === 'custom') { $('#more-hours').open = true; hoursSummary(); } else { applyPreset(e.target.value); syncPreset(); } } else if (/^h\d_/.test(e.target.name || '')) syncPreset(); if (['eskal', 'nummer'].includes(e.target.name)) syncConditional(); if (e.target.name === 'leistungen') renderSugg(); if (e.target.name === 'branche') { renderSugg(); tasksTouched = false; applyBranche(); } if (e.target.name === 'aufgaben') tasksTouched = true; if (['anrede', 'firma'].includes(e.target.name) && !greetingTouched) form.elements.begruessung.value = M.defaultGreeting(read()); });
  form.elements.firma.addEventListener('input', () => { if (!greetingTouched) form.elements.begruessung.value = M.defaultGreeting(read()); });

  /* ---------- Entwurf (nur localStorage) ---------- */
  function changed() {
    updateCounts();
    try { localStorage.setItem(KEY, JSON.stringify({ modell: read(), greetingTouched, tasksTouched })); } catch (_) { /* Speicher nicht verfügbar */ }
  }
  const clearErr = (e) => { const cb = e.target.closest && e.target.closest('[data-combo]'); const k = cb ? cb.dataset.combo : (e.target.id || e.target.name); const grp = e.target.closest('fieldset[id]'); [k, grp && grp.id].forEach((id) => { const n = id && document.getElementById(id + '-e'); if (n && !n.hidden) err(id, ''); }); };
  const livePreview = (e) => { if (step() === 3 && ['begruessung', 'ton', 'anrede', 'firma'].includes(e.target.name)) renderPreview($('[data-preview-host="short"]'), true); };
  form.addEventListener('input', (e) => { clearErr(e); changed(); livePreview(e); }); form.addEventListener('change', (e) => { clearErr(e); changed(); livePreview(e); });
  const restore = () => {
    try {
      localStorage.removeItem('telvo-einrichtung-v1'); // altes Entwurfsformat (nicht migrierbar)
      const raw = localStorage.getItem(KEY); if (!raw) return; const d = JSON.parse(raw);
      greetingTouched = !!d.greetingTouched; tasksTouched = !!d.tasksTouched;
      write(M.migrate(d.modell));
      $('[data-draft-note]').textContent = 'Entwurf in diesem Browser wiederhergestellt.';
    } catch (_) { /* ungültiger Entwurf wird ignoriert */ }
  };
  $('[data-reset]').addEventListener('click', () => { try { localStorage.removeItem(KEY); } catch (_) {} form.reset(); Object.values(combos).forEach((c) => c.set([])); $$('details.more,details.sect').forEach((d) => (d.open = false)); faqList.textContent = ''; greetingTouched = false; tasksTouched = false; pos = 0; syncPreset(); syncConditional(); renderSugg(); show(); $('[data-draft-note]').textContent = 'Entwurf gelöscht.'; });

  /* ---------- Abschluss: Übergabe an das Backend, danach weiter im Portal ---------- */
  const result = $('[data-result]');
  const say = (text, kind = 'ok') => { result.hidden = false; result.className = 'result is-' + kind; result.textContent = ''; result.append(el('strong', '', text)); result.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' }); };
  const portalTarget = (token) => { const u = new URL(cfg.portalUrl, location.href); u.hash = '#/register?handover=' + encodeURIComponent(token); return u.href; };
  /* Bot-Schutz wie im Portal: botcheck vorab laden; bei aktivem Modus Token + leeres Honeypot-Feld senden und die Mindestwartezeit einhalten. */
  let bot = null;
  const warmBot = () => { if (!cfg.apiUrl) return null; if (!bot || Date.now() - bot.at > 3600e3) { const at = Date.now(); bot = { at, p: (async () => { for (let i = 0; i < 12; i++) { try { const r = await fetch(cfg.apiUrl + '/botcheck', { cache: 'no-store' }); if (r.ok) return await r.json(); if (![502, 503, 504].includes(r.status)) return null; } catch (_) { /* Kaltstart des Gratis-Hostings (Vorschau): wiederholen */ } if (cfg.preview && !bot.waiting) { bot.waiting = true; if (waitHint) waitHint(); } await new Promise((x) => setTimeout(x, 5000)); } return null; })() }; } return bot; };
  let waitHint = null;
  const botFields = async () => { const b = warmBot(); const j = b && await b.p; if (!j || !j.mode) return {}; const wait = b.at + (j.minDelayMs || 2000) + 150 - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); return { bt: j.token, website: '' }; };
  const HANDOVER_ERR = { 413: 'Ihre Angaben sind zu umfangreich. Bitte kürzen Sie lange Texte.', 429: 'Zu viele Anfragen. Bitte warten Sie einen Moment und versuchen Sie es erneut.', 503: 'Der Server ist gerade nicht verfügbar. Bitte versuchen Sie es später erneut.' };
  const handover = async () => {
    if (!validateStep(6)) return;
    const all = M.validate(read(), 'all');
    if (Object.keys(all).length) { say('Es fehlen noch Angaben. Bitte gehen Sie mit „Zurück“ zu den markierten Feldern.', 'error'); return; }
    if (!cfg.apiUrl || !cfg.portalUrl) { say(`${cfg.preview ? 'Portal und Server sind in dieser Vorschau nicht angeschlossen' : 'Portal und Server sind derzeit nicht angeschlossen'} – Ihre Angaben bleiben in diesem Browser gespeichert.`, 'info'); return; }
    const btn = $('[data-handover]'); btn.disabled = true; say('Ihre Angaben werden übergeben …', 'info');
    waitHint = () => say('Das Demo-Backend wird gestartet (Gratis-Hosting, bis zu einer Minute). Ihre Angaben werden danach automatisch übergeben …', 'info');
    if (bot && bot.waiting) waitHint();
    try {
      let r;
      try {
        const body = JSON.stringify({ model: read(), ...(await botFields()) });
        for (let i = 0; ; i++) {   // Vorschau: Kaltstart des Gratis-Hostings überbrücken (Netzfehler/502–504 wiederholen)
          try { r = await fetch(cfg.apiUrl + '/onboarding/handover', { method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json', accept: 'application/json' }, body }); if (![502, 503, 504].includes(r.status) || !cfg.preview || i >= 10) break; }
          catch (err) { if (!cfg.preview || i >= 10) throw err; }
          if (waitHint) waitHint(); await new Promise((x) => setTimeout(x, 5000));
        }
      }
      catch (_) { throw { msg: 'Der Server ist nicht erreichbar. Ihre Angaben bleiben in diesem Browser gespeichert. Bitte versuchen Sie es später erneut.' }; }
      let j = null; try { j = await r.json(); } catch (_) { /* kein JSON */ }
      if (r.status === 201 && j && j.token) { changed(); say('Übergabe erfolgreich. Sie werden zur Registrierung weitergeleitet …', 'ok'); location.assign(portalTarget(j.token)); return; }
      const detail = r.status === 422 ? 'Die Angaben wurden vom Server nicht akzeptiert' + (j && j.message ? ': ' + j.message : '.') + ' Bitte prüfen Sie die Schritte mit „Zurück“.' : HANDOVER_ERR[r.status] || `Die Übergabe hat nicht geklappt (Fehler ${r.status}). Ihre Angaben bleiben in diesem Browser gespeichert.`;
      throw { msg: detail };
    } catch (e) { say((e && e.msg) || 'Die Übergabe hat nicht geklappt. Ihre Angaben bleiben in diesem Browser gespeichert.', 'error'); btn.disabled = false; }
  };
  $('[data-handover]').addEventListener('click', handover);

  /* ---------- Bildschirmtastatur: Leiste nicht fixiert, solange sie den Sichtbereich verkleinert ---------- */
  const vv = window.visualViewport; let baseH = Math.max(innerHeight, vv ? vv.height : 0), baseW = innerWidth;
  const textFocus = () => { const a = document.activeElement; return !!a && form.contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes(a.type)) || a.tagName === 'SELECT'); };
  const syncKb = () => {
    const h = vv ? vv.height : innerHeight;
    if (innerWidth !== baseW) { baseW = innerWidth; baseH = Math.max(innerHeight, h); }   // Drehung: Basis neu
    else if (!textFocus()) baseH = Math.max(h, innerHeight);   // ohne Texteingabe kann keine Tastatur offen sein
    else if (h >= baseH * 0.9) baseH = Math.max(baseH, h);
    root.classList.toggle('wiz--kb', textFocus() && h < baseH * 0.75);
  };
  if (vv) vv.addEventListener('resize', syncKb); addEventListener('resize', syncKb);
  form.addEventListener('focusin', syncKb); form.addEventListener('focusout', () => setTimeout(syncKb, 50));

  /* ---------- Start ---------- */
  restore(); syncPreset(); syncConditional(); renderSugg();
  show(false); warmBot();
})();
