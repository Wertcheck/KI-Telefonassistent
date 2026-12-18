'use strict';
/* Einrichtungsassistent: läuft komplett im Browser. Dateien verlassen das Gerät erst durch aktives Senden/Herunterladen. */
(() => {
  const root = document.querySelector('[data-wizard-root]');
  if (!root) return;
  const form = root.querySelector('[data-wizard]');
  const $ = (s, r = form) => r.querySelector(s);
  const $$ = (s, r = form) => [...r.querySelectorAll(s)];
  const cfg = { transport: root.dataset.transport, endpoint: root.dataset.endpoint, email: root.dataset.email, maxMB: +root.dataset.maxMb, maxFiles: +root.dataset.maxFiles };
  const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
  const KEY = 'telvo-einrichtung-v1';
  const TOTAL = 5;
  let step = 1;
  let files = [];

  const SUGG = {
    Handwerk: ['Wie schnell können Sie einen Termin anbieten?', 'Erstellen Sie kostenlose Kostenvoranschläge?', 'In welchem Umkreis sind Sie tätig?', 'Bieten Sie einen Notdienst an?'],
    Arztpraxis: ['Wie vereinbare ich einen Termin?', 'Wie bestelle ich ein Rezept?', 'Welche Unterlagen soll ich mitbringen?', 'Behandeln Sie auch Privatpatienten?'],
    Kanzlei: ['Wie läuft eine Erstberatung ab?', 'Was kostet eine Erstberatung?', 'Auf welche Rechtsgebiete sind Sie spezialisiert?', 'Welche Unterlagen soll ich mitbringen?'],
    Immobilien: ['Wie vereinbare ich eine Besichtigung?', 'Welche Objekte haben Sie aktuell?', 'Was kostet Ihre Vermittlung?', 'Welche Unterlagen brauche ich als Interessent?'],
    Onlineshop: ['Wo ist meine Bestellung?', 'Wie läuft eine Rückgabe ab?', 'Welche Versandkosten fallen an?', 'Welche Zahlungsarten gibt es?'],
    Dienstleister: ['Welche Leistungen bieten Sie an?', 'Wie läuft die Zusammenarbeit ab?', 'Was kostet eine Beauftragung?', 'Wie schnell antworten Sie auf Anfragen?'],
    Standard: ['Wie sind Ihre Öffnungszeiten?', 'Wo finde ich Sie?', 'Wie erreiche ich einen Ansprechpartner?', 'Wie läuft eine Anfrage bei Ihnen ab?'],
  };

  /* ---------- Helfer ---------- */
  const val = (n) => (form.elements[n]?.value || '').trim();
  const checked = (n) => $$(`input[name="${n}"]:checked`).map((e) => e.value);
  const err = (id, msg) => {
    const e = document.getElementById(id + '-e'); const inp = document.getElementById(id) || form.elements[id];
    if (!e) return; e.textContent = msg || ''; e.hidden = !msg;
    if (inp?.setAttribute) { inp.setAttribute('aria-invalid', msg ? 'true' : 'false'); if (msg) inp.setAttribute('aria-describedby', [...new Set([...(inp.getAttribute('aria-describedby') || '').split(' ').filter(Boolean), id + '-e'])].join(' ')); }
  };
  const fmtSize = (b) => (b < 1024 * 1024 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1024 / 1024).toFixed(1) + ' MB');
  const slug = (s) => (s || 'unternehmen').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unternehmen';
  const safeName = (n) => n.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120);

  /* ---------- FAQ-Zeilen ---------- */
  const faqList = $('[data-faq-list]');
  let faqUid = 0;
  const addFaq = (q = '', a = '') => {
    const id = ++faqUid;
    const row = document.createElement('div'); row.className = 'faq-row';
    row.innerHTML = `<div class="f"><label for="fq${id}">Frage</label><input id="fq${id}" data-q></div><div class="f"><label for="fa${id}">Antwort</label><textarea id="fa${id}" rows="2" data-a></textarea></div><button type="button" class="faq-row__rm" aria-label="Frage entfernen">&times;</button>`;
    $('[data-q]', row).value = q; $('[data-a]', row).value = a;
    $('.faq-row__rm', row).addEventListener('click', () => { row.remove(); save(); });
    faqList.appendChild(row);
    return row;
  };
  $('[data-faq-add]').addEventListener('click', () => addFaq().querySelector('[data-q]').focus());
  const renderSugg = () => {
    const box = $('[data-sugg]'); const list = SUGG[val('branche')] || SUGG.Standard; box.innerHTML = '';
    list.forEach((q) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'chipbtn'; b.textContent = '+ ' + q;
      b.addEventListener('click', () => { const r = addFaq(q); $('[data-a]', r).focus(); save(); }); box.appendChild(b); });
  };

  /* ---------- Dokumente ---------- */
  const ALLOWED = ['pdf', 'txt', 'md', 'docx', 'csv'];
  const filesEl = $('[data-files]');
  const renderFiles = () => {
    filesEl.innerHTML = '';
    files.forEach((f, i) => { const li = document.createElement('li'); li.innerHTML = `<span>${f.name.replace(/</g, '&lt;')}</span><small>${fmtSize(f.size)}</small><button type="button" aria-label="${f.name.replace(/"/g, '')} entfernen">&times;</button>`;
      $('button', li).addEventListener('click', () => { files.splice(i, 1); renderFiles(); }); filesEl.appendChild(li); });
  };
  const addFiles = (list) => {
    const msgs = [];
    [...list].forEach((f) => {
      const ext = f.name.split('.').pop().toLowerCase();
      if (!ALLOWED.includes(ext)) return msgs.push(`${f.name}: Dateityp nicht unterstützt.`);
      if (f.size > cfg.maxMB * 1048576) return msgs.push(`${f.name}: größer als ${cfg.maxMB} MB.`);
      if (files.length >= cfg.maxFiles) return msgs.push(`Maximal ${cfg.maxFiles} Dateien.`);
      if (files.some((x) => x.name === f.name && x.size === f.size)) return;
      files.push(f);
    });
    renderFiles(); err('docs', msgs.join(' '));
  };
  const input = $('#docs'), drop = $('[data-drop]');
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
  drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

  /* ---------- Datenmodell ---------- */
  const model = () => ({
    schemaVersion: 1,
    erstelltAm: new Date().toISOString(),
    unternehmen: { name: val('firma'), branche: val('branche'), ansprechpartner: val('kontakt_name'), email: val('kontakt_email'), telefon: val('kontakt_tel'), website: val('website'), adresse: val('adresse') },
    leistungen: val('leistungen'),
    oeffnungszeiten: DAYS.map((d, i) => ({ tag: d, geoeffnet: !!form.elements[`h${i}_on`].checked, von: val(`h${i}_from`), bis: val(`h${i}_to`) })),
    faqs: $$('.faq-row').map((r) => ({ frage: $('[data-q]', r).value.trim(), antwort: $('[data-a]', r).value.trim() })).filter((f) => f.frage),
    verhalten: { begruessung: val('begruessung'), tonalitaet: val('ton'), aufgaben: checked('aufgaben'), eskalation: { modus: val('eskal'), ziel: val('eskal_ziel') }, aufzeichnung: !!form.elements.aufzeichnung.checked },
    rufnummer: { variante: ($('input[name="nummer"]:checked') || {}).value || '', bestehendeNummer: val('nummer_wert') },
    integrationenWunsch: [...checked('integr'), ...(val('integr_sonst') ? [val('integr_sonst')] : [])],
    dokumente: files.map((f) => ({ datei: 'dokumente/' + safeName(f.name), groesseBytes: f.size })),
  });

  const wissensbasis = (m) => {
    const L = [`# Wissensbasis ${m.unternehmen.name}`, '', `Branche: ${m.unternehmen.branche}`, ''];
    if (m.unternehmen.adresse) L.push('## Standort', m.unternehmen.adresse, '');
    L.push('## Leistungen und Produkte', m.leistungen, '', '## Öffnungszeiten');
    m.oeffnungszeiten.forEach((o) => L.push(`- ${o.tag}: ${o.geoeffnet ? `${o.von} – ${o.bis} Uhr` : 'geschlossen'}`));
    L.push('');
    if (m.faqs.length) { L.push('## Häufige Fragen', ''); m.faqs.forEach((f) => L.push(`**${f.frage}**`, f.antwort || '(Antwort fehlt noch)', '')); }
    if (m.unternehmen.website) L.push('## Website', m.unternehmen.website, '');
    if (m.dokumente.length) { L.push('## Hochgeladene Dokumente', ...m.dokumente.map((d) => `- ${d.datei}`), ''); }
    return L.join('\n');
  };

  /* ---------- ZIP (Store, ohne Abhängigkeiten) ---------- */
  const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const zip = (entries) => {
    const enc = new TextEncoder(); const parts = []; const central = []; let offset = 0;
    const d = new Date(); const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1); const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    entries.forEach((e) => {
      const name = enc.encode(e.name), data = e.data, crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true); h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(h.buffer, name, data);
      const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
      central.push(c.buffer, name);
      offset += 30 + name.length + data.length;
    });
    const cLen = central.reduce((s, p) => s + (p.byteLength ?? p.length), 0);
    const end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, cLen, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
  };

  const buildPackage = async () => {
    const m = model(); const enc = new TextEncoder();
    const entries = [
      { name: 'konfiguration.json', data: enc.encode(JSON.stringify(m, null, 2)) },
      { name: 'wissensbasis.md', data: enc.encode(wissensbasis(m)) },
      { name: 'begruessung.txt', data: enc.encode(m.verhalten.begruessung + '\n') },
      { name: 'LIESMICH.txt', data: enc.encode(`Telvo-Einrichtungspaket für ${m.unternehmen.name}\nErstellt am ${new Date().toLocaleString('de-DE')}\n\nInhalt:\n- konfiguration.json  Einstellungen des Assistenten\n- wissensbasis.md     Unternehmenswissen, Öffnungszeiten, FAQs\n- begruessung.txt     Begrüßung\n- dokumente/          Ihre hochgeladenen Dateien\n\nBitte senden Sie dieses Paket an Ihren Telvo-Ansprechpartner.\n`) },
    ];
    for (const f of files) entries.push({ name: 'dokumente/' + safeName(f.name), data: new Uint8Array(await f.arrayBuffer()) });
    return { blob: zip(entries), name: `telvo-einrichtung-${slug(m.unternehmen.name)}.zip`, model: m };
  };

  /* ---------- Validierung & Navigation ---------- */
  const mailOk = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
  const validate = (n) => {
    const bad = [];
    const need = (id, msg, ok = !!val(id)) => { err(id, ok ? '' : msg); if (!ok) bad.push(id); };
    if (n === 1) { need('firma', 'Bitte geben Sie Ihren Firmennamen an.'); need('branche', 'Bitte wählen Sie eine Branche.'); need('kontakt_name', 'Bitte nennen Sie einen Ansprechpartner.'); need('kontakt_email', 'Bitte geben Sie eine gültige E-Mail-Adresse an.', mailOk(val('kontakt_email'))); }
    if (n === 2) need('leistungen', 'Bitte beschreiben Sie kurz Ihre Leistungen.');
    if (n === 3) need('begruessung', 'Bitte legen Sie eine Begrüßung fest.');
    if (n === 5) { const ok = form.elements.consent.checked; err('consent', ok ? '' : 'Bitte stimmen Sie der Verarbeitung zu.'); if (!ok) bad.push('consent'); }
    if (bad.length) (document.getElementById(bad[0]) || form.elements[bad[0]]).focus();
    return !bad.length;
  };
  const defaultGreeting = () => `Guten Tag, hier ist der digitale Assistent von ${val('firma') || 'Ihrem Unternehmen'}. Wie kann ich Ihnen helfen?`;
  const summary = () => {
    const m = model(); const esc = (s) => String(s || '–').replace(/</g, '&lt;');
    const open = m.oeffnungszeiten.filter((o) => o.geoeffnet).map((o) => `${o.tag.slice(0, 2)} ${o.von}–${o.bis}`).join(', ') || 'keine';
    $('[data-summary]').innerHTML = `<dl>
      <div><dt>Unternehmen</dt><dd>${esc(m.unternehmen.name)} · ${esc(m.unternehmen.branche)}</dd></div>
      <div><dt>Ansprechpartner</dt><dd>${esc(m.unternehmen.ansprechpartner)} · ${esc(m.unternehmen.email)}</dd></div>
      <div><dt>Öffnungszeiten</dt><dd>${esc(open)}</dd></div>
      <div><dt>Fragen und Antworten</dt><dd>${m.faqs.length} · Dokumente: ${files.length}</dd></div>
      <div><dt>Begrüßung</dt><dd>„${esc(m.verhalten.begruessung)}“</dd></div>
      <div><dt>Aufgaben</dt><dd>${esc(m.verhalten.aufgaben.join(', '))}</dd></div>
      <div><dt>Rufnummer</dt><dd>${esc(m.rufnummer.variante)}</dd></div>
      <div><dt>Anbindungen (Wunsch)</dt><dd>${esc(m.integrationenWunsch.join(', ') || 'keine')}</dd></div></dl>`;
  };
  const show = (n, focus = true) => {
    step = n;
    $$('.step').forEach((s) => (s.hidden = +s.dataset.step !== n));
    $$('[data-stepper]').forEach((li) => { const i = +li.dataset.stepper; li.classList.toggle('is-done', i < n); li.classList.toggle('is-current', i === n); if (i === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
    $('[data-back]').hidden = n === 1; $('[data-next]').hidden = n === TOTAL;
    if (n === 3 && !val('begruessung')) form.elements.begruessung.value = defaultGreeting();
    if (n === 2) renderSugg();
    if (n === TOTAL) summary();
    if (focus) { const h = $(`#s${n}`); h.focus(); h.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  };
  $('[data-next]').addEventListener('click', () => { if (validate(step)) { save(); show(step + 1); } });
  $('[data-back]').addEventListener('click', () => show(step - 1));
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && step < TOTAL) { e.preventDefault(); $('[data-next]').click(); } });
  $('#branche').addEventListener('change', renderSugg);

  /* ---------- Entwurf (nur localStorage) ---------- */
  function save() {
    try {
      const data = {}; $$('input[name],select[name],textarea[name]').forEach((e) => { if (e.type === 'checkbox' || e.type === 'radio') data[e.name + '::' + e.value] = e.checked; else data[e.name] = e.value; });
      data.__faqs = $$('.faq-row').map((r) => [$('[data-q]', r).value, $('[data-a]', r).value]);
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (_) { /* Speicher nicht verfügbar */ }
  }
  const restore = () => {
    try {
      const raw = localStorage.getItem(KEY); if (!raw) return; const d = JSON.parse(raw);
      $$('input[name],select[name],textarea[name]').forEach((e) => { if (e.type === 'checkbox' || e.type === 'radio') { const k = e.name + '::' + e.value; if (k in d) e.checked = d[k]; } else if (e.name in d) e.value = d[e.name]; });
      (d.__faqs || []).forEach(([q, a]) => addFaq(q, a));
      $('[data-draft-note]').textContent = 'Ihr früherer Entwurf wurde wiederhergestellt (nur Texte, Dokumente bitte erneut hochladen).';
    } catch (_) { /* ignorieren */ }
  };
  const clearErr = (e) => { const k = e.target.id || e.target.name; const el = k && document.getElementById(k + '-e'); if (el && !el.hidden) err(k, ''); };
  form.addEventListener('input', (e) => { clearErr(e); save(); }); form.addEventListener('change', (e) => { clearErr(e); save(); });
  $('[data-reset]').addEventListener('click', () => { try { localStorage.removeItem(KEY); } catch (_) {} form.reset(); faqList.innerHTML = ''; files = []; renderFiles(); show(1); $('[data-draft-note]').textContent = 'Entwurf gelöscht.'; });

  /* ---------- Abschluss ---------- */
  const result = $('[data-result]');
  const say = (html, kind = 'ok') => { result.hidden = false; result.className = 'result is-' + kind; result.innerHTML = html; result.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); };
  const nextSteps = '<ol><li>Senden Sie das Paket an Ihren Telvo-Ansprechpartner.</li><li>Wir richten Ihren Assistenten ein und melden uns zum Testen.</li><li>Sie prüfen die Gespräche und geben den Assistenten frei.</li></ol>';
  const download = async () => {
    if (!validate(5)) return null;
    const { blob, name, model: m } = await buildPackage();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    return { blob, name, m };
  };
  $('[data-download]').addEventListener('click', async () => {
    const r = await download(); if (!r) return;
    say(`<strong>Ihr Einrichtungspaket wurde erstellt.</strong> Datei: <code>${r.name}</code> (${fmtSize(r.blob.size)})${nextSteps}`);
  });
  $('[data-mail]')?.addEventListener('click', async () => {
    const r = await download(); if (!r) return;
    const body = `Guten Tag,\n\nich habe den Einrichtungsassistenten ausgefüllt.\nFirma: ${r.m.unternehmen.name}\nBranche: ${r.m.unternehmen.branche}\nAnsprechpartner: ${r.m.unternehmen.ansprechpartner}\n\nDas Paket (${r.name}) hängt an dieser E-Mail.\n`;
    location.href = `mailto:${cfg.email}?subject=${encodeURIComponent('Telvo-Einrichtung: ' + r.m.unternehmen.name)}&body=${encodeURIComponent(body)}`;
    say(`<strong>Das Paket wurde heruntergeladen und Ihr E-Mail-Programm geöffnet.</strong> Bitte hängen Sie die Datei <code>${r.name}</code> an die E-Mail an und senden Sie sie ab. Eine E-Mail kann Anhänge nicht automatisch mitnehmen.${nextSteps}`);
  });
  $('[data-send]')?.addEventListener('click', async () => {
    if (!validate(5)) return;
    const btn = $('[data-send]'); btn.disabled = true;
    try {
      const { blob, name, model: m } = await buildPackage();
      const fd = new FormData(); fd.append('paket', blob, name); fd.append('konfiguration', JSON.stringify(m));
      const r = await fetch(cfg.endpoint, { method: 'POST', body: fd });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      say(`<strong>Vielen Dank, Ihr Paket ist bei uns eingegangen.</strong>${nextSteps}`);
    } catch (e) {
      say('Das Senden hat nicht geklappt. Bitte laden Sie das Paket stattdessen herunter und senden Sie es uns per E-Mail.', 'error');
    } finally { btn.disabled = false; }
  });

  restore(); show(1, false);
})();
