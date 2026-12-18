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
  const cfg = { transport: root.dataset.transport, endpoint: root.dataset.endpoint, email: root.dataset.email, maxMB: +root.dataset.maxMb, maxFiles: +root.dataset.maxFiles, maxTotalMB: +root.dataset.maxTotalMb || 40 };
  const KEY = 'telvo-einrichtung-v2';
  const ALLOWED = ['pdf', 'txt', 'md', 'docx', 'csv'];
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
  function updateCounts() { const n = $$('.faq-row').length; $('[data-faq-count]').textContent = n ? String(n) : ''; $('[data-doc-count]').textContent = files.length ? String(files.length) : ''; }
  function syncConditional() {
    const esk = v('eskal'); $('[data-eskal-ziel]').hidden = esk === 'rueckruf';
    const lab = $('[data-eskal-ziel] label'); if (lab) lab.firstChild.textContent = esk === 'mail' ? 'E-Mail-Adresse ' : 'Telefonnummer ';
    $('[data-nummer-wert]').hidden = v('nummer') !== 'weiterleitung';
  }

  let mode = 'selbst';        // 'selbst' | 'telvo'
  let pos = 0;                // Index in flow()
  let files = [];
  let greetingTouched = false;
  let faqUid = 0;

  const flow = () => (mode === 'telvo' ? [1, 6] : [1, 2, 3, 4, 5, 6]);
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
    betreuung: mode,
    unternehmen: { name: v('firma'), branche: branche(), ansprechpartner: v('kontakt_name'), email: v('kontakt_email'), telefon: v('kontakt_tel'), website: v('website'), adresse: v('adresse'), einzugsgebiet: v('einzugsgebiet') },
    leistungen: v('leistungen'),
    oeffnungszeiten: M.DAYS.map((tag, i) => ({ tag, geoeffnet: !!form.elements[`h${i}_on`].checked, von: v(`h${i}_from`), bis: v(`h${i}_to`) })),
    faqs: $$('.faq-row').map((r) => ({ frage: $('[data-q]', r).value.trim(), antwort: $('[data-a]', r).value.trim() })),
    verhalten: { begruessung: v('begruessung'), ton: radio('ton'), anrede: radio('anrede'), aufgaben: checkedVals('aufgaben'), eskalation: { modus: v('eskal'), ziel: v('eskal_ziel') }, aufzeichnung: !!form.elements.aufzeichnung.checked },
    rufnummer: { variante: v('nummer'), bestehendeNummer: v('nummer_wert') },
    integrationenWunsch: combos.integr ? combos.integr.get() : [],
    integrationenSonstige: v('integr_sonst'),
    uebergabe: { anliegen: v('uebergabe_anliegen'), wunschzeit: v('uebergabe_zeit') },
    dokumente: mode === 'telvo' ? [] : files.map((f) => ({ datei: 'dokumente/' + safeName(f.name), groesseBytes: f.size })),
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
    set('uebergabe_anliegen', m.uebergabe.anliegen); set('uebergabe_zeit', m.uebergabe.wunschzeit);
    syncPreset(); syncConditional(); renderSugg();
  };

  function safeName(n) { return n.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120); }
  const slug = (s) => (s || 'unternehmen').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unternehmen';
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

  /* ---------- Dokumente ---------- */
  const filesEl = $('[data-files]');
  const renderFiles = () => {
    filesEl.textContent = '';
    files.forEach((f, i) => { const li = el('li'); li.append(el('span', '', f.name), el('small', '', fmtSize(f.size))); const b = el('button', '', '×'); b.type = 'button'; b.setAttribute('aria-label', `${f.name} entfernen`); b.addEventListener('click', () => { files.splice(i, 1); renderFiles(); changed(); }); li.append(b); filesEl.append(li); });
  };
  const addFiles = (list) => {
    const msgs = []; let total = files.reduce((s, f) => s + f.size, 0);
    [...list].forEach((f) => {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!ALLOWED.includes(ext)) return msgs.push(`${f.name}: Dateityp nicht unterstützt.`);
      if (f.size === 0) return msgs.push(`${f.name}: Datei ist leer.`);
      if (f.size > cfg.maxMB * 1048576) return msgs.push(`${f.name}: größer als ${cfg.maxMB} MB.`);
      if (files.length >= cfg.maxFiles) return msgs.push(`Maximal ${cfg.maxFiles} Dateien.`);
      if (total + f.size > cfg.maxTotalMB * 1048576) return msgs.push(`Gesamtgröße über ${cfg.maxTotalMB} MB.`);
      if (files.some((x) => x.name === f.name && x.size === f.size)) return;
      files.push(f); total += f.size;
    });
    renderFiles(); err('docs', msgs.join(' ')); changed();
  };
  const input = $('#docs'), drop = $('[data-drop]');
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
  drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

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
    const rows = mode === 'telvo'
      ? [['Unternehmen', `${m.unternehmen.name} · ${bl}`, 1], ['Ansprechpartner', `${m.unternehmen.ansprechpartner} · ${m.unternehmen.email}`, 1]]
      : [['Unternehmen', `${m.unternehmen.name} · ${bl}`, 1], ['Ansprechpartner', `${m.unternehmen.ansprechpartner} · ${m.unternehmen.email}`, 1], ['Wissen', `${m.faqs.length} ${m.faqs.length === 1 ? 'Frage' : 'Fragen'} · ${files.length} ${files.length === 1 ? 'Dokument' : 'Dokumente'}`, 2], ['Öffnungszeiten', open, 2], ['Persönlichkeit', `${M.TON[m.verhalten.ton]} · ${m.verhalten.anrede === 'du' ? 'Du' : 'Sie'}`, 3], ['Aufgaben', m.verhalten.aufgaben.map((a) => M.AUFGABEN[a]).join(', ') || '–', 4], ['Rufnummer', M.NUMMER[m.rufnummer.variante], 5], ['Anbindungen (Wunsch)', [...m.integrationenWunsch.map((i) => M.INTEGR[i]), m.integrationenSonstige].filter(Boolean).join(', ') || 'keine', 5]];
    const dl = el('dl'); rows.forEach(([k, val, st]) => { const d = el('div'); const b = el('button', 'linklike', 'Ändern'); b.type = 'button'; b.setAttribute('aria-label', `${k} ändern`); b.addEventListener('click', () => { pos = flow().indexOf(st); show(); }); d.append(el('dt', '', k), el('dd', '', val), b); dl.append(d); }); box.append(dl);
  };
  /* ---------- ZIP (Store, ohne Abhängigkeiten) ---------- */
  const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const zip = (entries) => {
    const enc = new TextEncoder(); const parts = []; const central = []; let offset = 0;
    const d = new Date(); const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1); const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    entries.forEach((e) => {
      const name = enc.encode(e.name), data = e.data, crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true);
      parts.push(h.buffer, name, data);
      const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
      central.push(c.buffer, name); offset += 30 + name.length + data.length;
    });
    const cLen = central.reduce((s, p) => s + (p.byteLength ?? p.length), 0);
    const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, cLen, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
  };
  const buildPackage = async () => {
    const m = read(); const enc = new TextEncoder();
    const entries = [{ name: 'konfiguration.json', data: enc.encode(JSON.stringify(m, null, 2)) }];
    if (mode === 'telvo') entries.push({ name: 'uebergabe.txt', data: enc.encode(`Übergabe an Telvo\nFirma: ${m.unternehmen.name}\nAnsprechpartner: ${m.unternehmen.ansprechpartner} (${m.unternehmen.email})\nAnliegen: ${m.uebergabe.anliegen}\nErreichbar: ${m.uebergabe.wunschzeit}\n`) });
    else {
      entries.push({ name: 'wissensbasis.md', data: enc.encode(M.wissensbasis(m)) }, { name: 'begruessung.txt', data: enc.encode(m.verhalten.begruessung + '\n') });
      for (const f of files) entries.push({ name: 'dokumente/' + safeName(f.name), data: new Uint8Array(await f.arrayBuffer()) });
    }
    entries.push({ name: 'LIESMICH.txt', data: enc.encode(`Telvo-Einrichtungspaket für ${m.unternehmen.name}\nSchema-Version ${m.schemaVersion}, erstellt am ${new Date().toLocaleString('de-DE')}\n\nBitte senden Sie dieses Paket an Ihren Telvo-Ansprechpartner.\n`) });
    return { blob: zip(entries), name: `telvo-einrichtung-${slug(m.unternehmen.name)}.zip`, model: m };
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
  const applyMode = () => {
    $$('[data-only]').forEach((n) => { if (n.classList.contains('step')) return; n.hidden = n.dataset.only !== mode; });
    $('[data-final-title]').textContent = mode === 'telvo' ? 'Übergabe an Telvo' : 'Vorschau und Abschluss';
    document.querySelectorAll('.way').forEach((w) => w.classList.toggle('way--on', !!w.querySelector(`input[value="${mode}"]`)));
    const r = document.querySelector(`input[data-way][value="${mode}"]`); if (r) r.checked = true;
  };
  const show = (focus = true) => {
    const s = step();
    $$('.step').forEach((n) => (n.hidden = +n.dataset.step !== s));
    $('[data-back]').hidden = pos === 0; $('[data-next]').hidden = pos === flow().length - 1;
    renderStepper(); updateCounts();
    if (s === 2) renderSugg();
    if (s === 3) { if (!greetingTouched) form.elements.begruessung.value = M.defaultGreeting(read()); renderPreview($('[data-preview-host="short"]'), true); }
    if (s === 4 || s === 5) { applyBranche(); syncConditional(); }
    if (s === 6) { renderSummary(); if (mode === 'selbst') renderPreview($('[data-preview-host="full"]'), false); }
    if (s === 2) syncPreset();
    if (focus) { const h = $(`#s${s}`); h.focus({ preventScroll: true }); form.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); }
  };

  const validateStep = (s) => {
    const m = read(); const e = M.validate(m, s); const ids = Object.keys(e);
    ['firma', 'branche', 'kontakt_name', 'kontakt_email', 'website', 'leistungen', 'begruessung', 'aufgaben', 'eskal_ziel', 'nummer_wert', ...M.DAYS.map((_, i) => `h${i}_to`)].forEach((id) => { if (document.getElementById(id + '-e')) err(id, e[id] || ''); });
    if (s === 6) { const ok = form.elements.consent.checked; err('consent', ok ? '' : 'Bitte stimmen Sie der Verarbeitung zu.'); if (!ok) { form.elements.consent.focus(); return false; } }
    if (ids.length) { focusField(ids[0]); return false; }
    return true;
  };
  $('[data-next]').addEventListener('click', () => { if (validateStep(step())) { changed(); pos++; show(); } });
  $('[data-back]').addEventListener('click', () => { pos--; show(); });
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !['checkbox', 'radio'].includes(e.target.type) && pos < flow().length - 1) { e.preventDefault(); $('[data-next]').click(); } });
  document.querySelectorAll('input[data-way]').forEach((r) => r.addEventListener('change', () => { mode = r.value; pos = 0; applyMode(); show(false); changed(); }));
  form.elements.begruessung.addEventListener('input', () => { greetingTouched = true; });
  form.addEventListener('change', (e) => { if (e.target.name === 'h_preset') { if (e.target.value === 'custom') { $('#more-hours').open = true; hoursSummary(); } else { applyPreset(e.target.value); syncPreset(); } } else if (/^h\d_/.test(e.target.name || '')) syncPreset(); if (['eskal', 'nummer'].includes(e.target.name)) syncConditional(); if (e.target.name === 'leistungen') renderSugg(); if (e.target.name === 'branche') { renderSugg(); tasksTouched = false; applyBranche(); } if (e.target.name === 'aufgaben') tasksTouched = true; if (['anrede', 'firma'].includes(e.target.name) && !greetingTouched) form.elements.begruessung.value = M.defaultGreeting(read()); });
  form.elements.firma.addEventListener('input', () => { if (!greetingTouched) form.elements.begruessung.value = M.defaultGreeting(read()); });

  /* ---------- Entwurf (nur localStorage) ---------- */
  function changed() {
    updateCounts();
    try { localStorage.setItem(KEY, JSON.stringify({ modell: read(), mode, greetingTouched, tasksTouched })); } catch (_) { /* Speicher nicht verfügbar */ }
  }
  const clearErr = (e) => { const cb = e.target.closest && e.target.closest('[data-combo]'); const k = cb ? cb.dataset.combo : (e.target.id || e.target.name); const grp = e.target.closest('fieldset[id]'); [k, grp && grp.id].forEach((id) => { const n = id && document.getElementById(id + '-e'); if (n && !n.hidden) err(id, ''); }); };
  const livePreview = (e) => { if (step() === 3 && ['begruessung', 'ton', 'anrede', 'firma'].includes(e.target.name)) renderPreview($('[data-preview-host="short"]'), true); };
  form.addEventListener('input', (e) => { clearErr(e); changed(); livePreview(e); }); form.addEventListener('change', (e) => { clearErr(e); changed(); livePreview(e); });
  const restore = () => {
    try {
      localStorage.removeItem('telvo-einrichtung-v1'); // altes Entwurfsformat (nicht migrierbar)
      const raw = localStorage.getItem(KEY); if (!raw) return; const d = JSON.parse(raw);
      mode = d.mode === 'telvo' ? 'telvo' : 'selbst'; greetingTouched = !!d.greetingTouched; tasksTouched = !!d.tasksTouched;
      write(M.migrate(d.modell));
      $('[data-draft-note]').textContent = 'Entwurf wiederhergestellt (Dokumente bitte erneut hochladen).';
    } catch (_) { /* ungültiger Entwurf wird ignoriert */ }
  };
  $('[data-reset]').addEventListener('click', () => { try { localStorage.removeItem(KEY); } catch (_) {} form.reset(); Object.values(combos).forEach((c) => c.set([])); $$('details.more,details.sect').forEach((d) => (d.open = false)); faqList.textContent = ''; files = []; renderFiles(); greetingTouched = false; tasksTouched = false; pos = 0; syncPreset(); syncConditional(); renderSugg(); applyMode(); show(); $('[data-draft-note]').textContent = 'Entwurf gelöscht.'; });

  /* ---------- Abschluss ---------- */
  const result = $('[data-result]');
  const say = (text, kind = 'ok', steps = true) => {
    result.hidden = false; result.className = 'result is-' + kind; result.textContent = '';
    result.append(el('strong', '', text));
    if (steps && kind === 'ok') { const ol = el('ol'); ['Senden Sie das Paket an Ihren Telvo-Ansprechpartner.', 'Wir richten Ihren Assistenten ein und melden uns zum Testen.', 'Sie prüfen die Gespräche und geben den Assistenten frei.'].forEach((t) => ol.append(el('li', '', t))); result.append(ol); }
    result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const download = async () => {
    if (!validateStep(6)) return null;
    const all = M.validate(read(), 'all'); const first = Object.keys(all)[0];
    if (first) { say('Es fehlen noch Angaben. Bitte gehen Sie mit „Zurück" zu den markierten Feldern.', 'error', false); return null; }
    const r = await buildPackage();
    const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = r.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return r;
  };
  $('[data-download]').addEventListener('click', async () => { const r = await download(); if (r) say(`Ihr Einrichtungspaket wurde erstellt: ${r.name} (${fmtSize(r.blob.size)}).`); });
  $('[data-mail]')?.addEventListener('click', async () => {
    const r = await download(); if (!r) return;
    const body = `Guten Tag,\n\nich habe die Einrichtung ausgefüllt.\nFirma: ${r.model.unternehmen.name}\nAnsprechpartner: ${r.model.unternehmen.ansprechpartner}\n\nDas Paket (${r.name}) hängt an dieser E-Mail.\n`;
    location.href = `mailto:${cfg.email}?subject=${encodeURIComponent('Telvo-Einrichtung: ' + r.model.unternehmen.name)}&body=${encodeURIComponent(body)}`;
    say(`Das Paket wurde heruntergeladen und Ihr E-Mail-Programm geöffnet. Bitte hängen Sie ${r.name} selbst an die E-Mail an, ein Anhang kann nicht automatisch mitgesendet werden.`);
  });
  $('[data-send]')?.addEventListener('click', async () => {
    if (!validateStep(6)) return;
    const btn = $('[data-send]'); btn.disabled = true;
    try {
      const { blob, name, model } = await buildPackage();
      const fd = new FormData(); fd.append('paket', blob, name); fd.append('konfiguration', JSON.stringify(model));
      const r = await fetch(cfg.endpoint, { method: 'POST', body: fd });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      say('Vielen Dank, Ihr Paket ist bei uns eingegangen.');
    } catch (e) { say('Das Senden hat nicht geklappt. Bitte laden Sie das Paket herunter und senden Sie es per E-Mail.', 'error', false); }
    finally { btn.disabled = false; }
  });

  /* ---------- Start ---------- */
  restore(); syncPreset(); syncConditional(); renderSugg();
  const q = new URLSearchParams(location.search).get('weg');
  if (q === 'telvo' || q === 'selbst') mode = q;
  applyMode(); show(false);
})();
