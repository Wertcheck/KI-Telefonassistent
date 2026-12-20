/* Mein Telefonassistent: Name, Konfiguration (TelvoModel), Entwurf speichern (If-Match), Veröffentlichen, Versionen/Rollback, Textvorschau. */
import { h, clear, state, api, get, post, ApiError, can, banner, errorBox, textField, selectField, groupField, button, busy, toast, dialog, confirmDialog, loading, dt, nextId, wrapField, icon } from './core.js';

const TM = () => window.TelvoModel;
export const STATUS = {
  entwurf: ['Entwurf', 'Noch nichts veröffentlicht. Prüfen Sie Ihre Angaben und veröffentlichen Sie die Konfiguration.'],
  bereit: ['Konfiguration veröffentlicht', 'Die Konfiguration ist gespeichert. Der Assistent nimmt noch keine Anrufe an; die Aktivierung erfolgt durch Telvo nach Ihrer Anfrage.'],
  aktivierung_angefragt: ['Aktivierung angefragt', 'Telvo bearbeitet Ihre Anfrage und richtet Rufnummer und Weiterleitung ein. Der Assistent nimmt noch keine Anrufe an.'],
  aktiv: ['Aktiv', 'Der Assistent ist von Telvo aktiviert.'],
  pausiert: ['Pausiert', 'Der Assistent ist pausiert und nimmt derzeit keine Anrufe an.'],
};
export const statusLabel = (s) => (STATUS[s] || [s || 'Unbekannt', ''])[0];
const clone = (o) => JSON.parse(JSON.stringify(o));
const VSTATE = { veroeffentlicht: 'Aktiv', abgeloest: 'Früher aktiv' };

/** Lädt den ersten Assistenten samt Entwurf/aktiver Version. */
export async function loadAssistant() {
  const { assistants } = await get('/assistants'); state.assistants = assistants;
  if (!assistants.length) return null;
  return get(`/assistants/${assistants[0].id}`);
}

export function assistantPage() {
  const root = h('main', { class: 'page', id: 'main', tabindex: '-1' }, h('h1', { text: 'Mein Telefonassistent' }));
  const body = h('div', null, loading()); root.append(body);
  const start = async () => {
    clear(body).append(loading());
    let a; try { a = await loadAssistant(); } catch (e) { clear(body).append(errorBox(e, start)); return; }
    if (!a) {
      clear(body).append(banner('info', h('p', { text: 'Es ist noch kein Assistent angelegt.' })), can.manage ? button('Assistenten anlegen', { onclick: async () => { try { await post('/assistants', { name: 'Mein Telefonassistent' }); start(); } catch (e) { toast(e.message, 'err'); } } }) : h('p', { class: 'muted', text: 'Bitte wenden Sie sich an einen Administrator.' }));
      return;
    }
    clear(body); editor(body, a, start);
  };
  start(); return root;
}

function editor(host, a, reload) {
  const T = TM(); const id = a.id;
  const readOnly = !can.edit;
  let model = T.normalize(a.draft?.model || a.active?.model || T.create());
  let rev = a.draft ? a.draft.rev : null;
  let snapshot = JSON.stringify(model);
  const reg = {};            // errKey -> Feld
  let showErr = false, lastErrors = {};
  const status = h('p', { class: 'actionbar__st', 'aria-live': 'polite' });
  const summary = h('div', { class: 'formmsg', 'aria-live': 'assertive' });
  const upd = () => { state.dirty = JSON.stringify(model) !== snapshot; status.textContent = readOnly ? 'Nur Lesezugriff.' : state.dirty ? 'Ungespeicherte Änderungen.' : rev != null ? `Entwurf gespeichert (Revision ${rev}).` : 'Keine ungespeicherten Änderungen.'; status.classList.toggle('dirty', state.dirty); };
  const errs = () => T.validate(T.normalize(model), 'all');
  const applyErrors = (e, focus) => {
    lastErrors = e; const keys = Object.keys(reg);
    keys.forEach((k) => reg[k].setError(e[k] || ''));
    const other = Object.keys(e).filter((k) => !reg[k]);
    clear(summary);
    const n = Object.keys(e).length;
    if (n) { summary.append(banner('warn', h('p', { text: `${n} ${n === 1 ? 'Angabe fehlt oder ist fehlerhaft' : 'Angaben fehlen oder sind fehlerhaft'}. Ein Entwurf lässt sich trotzdem speichern; zum Veröffentlichen muss alles vollständig sein.` }), other.length && h('ul', null, other.map((k) => h('li', { text: e[k] }))))); }
    if (focus && n) { const f = host.querySelector('[aria-invalid="true"], .field--bad input, .field--bad textarea'); f?.scrollIntoView({ block: 'center' }); f?.focus(); }
  };
  const change = () => { upd(); if (showErr) applyErrors(errs(), false); updGreeting(); };
  const set = (path, v) => { let o = model; for (const k of path.slice(0, -1)) o = o[k]; o[path.at(-1)] = v; change(); };
  const val = (path) => path.reduce((o, k) => o[k], model);
  const field = (errKey, path, o) => { const f = textField({ ...o, value: val(path), disabled: readOnly, onInput: (v) => set(path, v) }); if (errKey) reg[errKey] = f; return f; };

  /* Abschnitte */
  const sections = [];
  const sect = (key, title, intro, ...kids) => { const s = h('section', { class: 'card sect', id: `sec-${key}`, 'aria-labelledby': `h-${key}` }, h('h2', { id: `h-${key}`, text: title }), intro && h('p', { class: 'muted', text: intro }), ...kids); sections.push([key, title, s]); return s; };

  // Name
  const nameF = textField({ label: 'Name des Assistenten', value: a.name, max: 120, disabled: !can.edit, hint: 'Nur für Sie sichtbar; wird nicht am Telefon genannt.' });
  const nameBtn = button('Namen speichern', { variant: 'secondary', sm: true, disabled: !can.edit });
  nameBtn.addEventListener('click', busy(nameBtn, async () => { try { await api('PATCH', `/assistants/${id}`, { body: { name: nameF.input.value } }); nameF.setError(''); toast('Name gespeichert.'); } catch (e) { nameF.setError(e.message); } }));
  sect('name', 'Name', null, nameF.el, nameBtn);

  // Unternehmen
  const branchen = Object.entries(T.BRANCHEN).map(([k, v]) => [k, v.label]);
  const br = selectField({ label: 'Branche', value: model.unternehmen.branche, options: [['', 'Bitte wählen'], ...branchen], disabled: readOnly, onInput: (v) => set(['unternehmen', 'branche'], v) }); reg.branche = br;
  sect('unternehmen', 'Unternehmen', 'Diese Angaben nutzt der Assistent, um Anrufern Auskunft zu geben.',
    field('firma', ['unternehmen', 'name'], { label: 'Firmenname', max: 160, autocomplete: 'organization' }).el, br.el,
    field('kontakt_name', ['unternehmen', 'ansprechpartner'], { label: 'Ansprechpartner', max: 160 }).el,
    field('kontakt_email', ['unternehmen', 'email'], { label: 'E-Mail für Rückfragen', type: 'email', max: 160 }).el,
    field(null, ['unternehmen', 'telefon'], { label: 'Telefon', type: 'tel', optional: true, max: 160 }).el,
    field('website', ['unternehmen', 'website'], { label: 'Website', type: 'url', optional: true, max: 160, placeholder: 'https://', hint: 'Mit https:// beginnen.' }).el,
    field(null, ['unternehmen', 'adresse'], { label: 'Adresse', area: 3, optional: true, max: 4000 }).el,
    field(null, ['unternehmen', 'einzugsgebiet'], { label: 'Einzugsgebiet', optional: true, max: 160, hint: 'z. B. „Raum Hannover“' }).el);

  // Leistungen + Zeiten + FAQ
  const hours = h('div', { class: 'hours' }, model.oeffnungszeiten.map((o, i) => {
    const cb = h('input', { type: 'checkbox', id: nextId('hd'), checked: o.geoeffnet, disabled: readOnly });
    const von = h('input', { type: 'time', value: o.von, 'aria-label': `${o.tag}: von`, disabled: readOnly, required: false });
    const bis = h('input', { type: 'time', value: o.bis, 'aria-label': `${o.tag}: bis`, disabled: readOnly });
    const err = h('p', { class: 'field__err', id: `h${i}-err`, 'aria-live': 'polite' });
    const row = h('div', { class: 'hours__row', role: 'group', 'aria-label': o.tag }, h('label', { class: 'choice hours__day', for: cb.id }, cb, h('span', { text: o.tag })), h('div', { class: 'hours__t' }, von, h('span', { 'aria-hidden': 'true', text: '–' }), bis), err);
    const sync = () => { von.disabled = bis.disabled = readOnly || !cb.checked; };
    cb.addEventListener('change', () => { model.oeffnungszeiten[i].geoeffnet = cb.checked; sync(); change(); });
    von.addEventListener('input', () => { if (von.value) { model.oeffnungszeiten[i].von = von.value; change(); } });
    bis.addEventListener('input', () => { if (bis.value) { model.oeffnungszeiten[i].bis = bis.value; change(); } });
    for (const x of [von, bis]) x.setAttribute('aria-describedby', `h${i}-err`);
    sync();
    reg[`h${i}_to`] = { setError(m) { err.textContent = m || ''; bis.toggleAttribute('aria-invalid', !!m); if (m) bis.setAttribute('aria-invalid', 'true'); else bis.removeAttribute('aria-invalid'); } };
    return row;
  }));
  const faqHost = h('div', { class: 'faqs' });
  const renderFaqs = () => {
    clear(faqHost);
    model.faqs.forEach((q, i) => {
      const fq = textField({ label: `Frage ${i + 1}`, value: q.frage, max: 160, disabled: readOnly, onInput: (v) => { q.frage = v; change(); } });
      const fa = textField({ label: `Antwort ${i + 1}`, value: q.antwort, area: 3, max: 4000, disabled: readOnly, onInput: (v) => { q.antwort = v; change(); } });
      faqHost.append(h('div', { class: 'faq' }, fq.el, fa.el, !readOnly && button('Entfernen', { variant: 'ghost', sm: true, onclick: () => { model.faqs.splice(i, 1); renderFaqs(); change(); } })));
    });
    if (!model.faqs.length) faqHost.append(h('p', { class: 'muted', text: 'Noch keine häufigen Fragen hinterlegt.' }));
    if (!readOnly && model.faqs.length < T.LIMITS.faqs) faqHost.append(button('Frage hinzufügen', { variant: 'secondary', sm: true, onclick: () => { model.faqs.push({ frage: '', antwort: '' }); renderFaqs(); change(); faqHost.querySelectorAll('.faq')[model.faqs.length - 1]?.querySelector('input')?.focus(); } }));
  };
  renderFaqs();
  sect('leistungen', 'Leistungen und Öffnungszeiten', 'Was bieten Sie an, und wann sind Sie erreichbar?',
    field('leistungen', ['leistungen'], { label: 'Ihre Leistungen', area: 5, max: 4000, hint: T.BRANCHEN[model.unternehmen.branche]?.leistungen || 'Beschreiben Sie kurz, was Sie anbieten (und was nicht).' }).el,
    h('fieldset', { class: 'field group' }, h('legend', { text: 'Öffnungszeiten' }), hours),
    h('h3', { text: 'Häufige Fragen (optional)' }), faqHost);

  // Verhalten
  const greet = field('begruessung', ['verhalten', 'begruessung'], { label: 'Begrüßung', area: 3, max: 400, hint: 'Der erste Satz, den Anrufer hören (höchstens 400 Zeichen).' });
  const sugg = button('Vorschlag einsetzen', { variant: 'secondary', sm: true, disabled: readOnly, onclick: () => { const t = T.defaultGreeting(model); greet.input.value = t; set(['verhalten', 'begruessung'], t); } });
  const gprev = h('p', { class: 'gprev', 'aria-live': 'polite' });
  const updGreeting = () => { gprev.textContent = ''; const g = model.verhalten.begruessung.trim() || T.defaultGreeting(model); gprev.append(h('span', { class: 'gprev__l', text: 'Vorschau Begrüßung (Text, keine Sprachausgabe): ' }), h('q', { text: g })); };
  updGreeting();
  const aufg = groupField({ legend: 'Aufgaben des Assistenten', type: 'checkbox', options: Object.entries(T.AUFGABEN), values: model.verhalten.aufgaben, disabled: readOnly, hint: 'Mindestens eine Aufgabe wählen.', onChange: (v) => set(['verhalten', 'aufgaben'], v) }); reg.aufgaben = aufg;
  const ton = groupField({ legend: 'Ton', type: 'radio', options: Object.entries(T.TON), values: [model.verhalten.ton], disabled: readOnly, onChange: ([v]) => set(['verhalten', 'ton'], v) });
  const anr = groupField({ legend: 'Anrede', type: 'radio', options: [['sie', 'Sie'], ['du', 'Du']], values: [model.verhalten.anrede], disabled: readOnly, onChange: ([v]) => set(['verhalten', 'anrede'], v) });
  const rec = h('input', { type: 'checkbox', id: nextId('rec'), checked: model.verhalten.aufzeichnung, disabled: readOnly }); rec.addEventListener('change', () => set(['verhalten', 'aufzeichnung'], rec.checked));
  sect('verhalten', 'Verhalten', 'So klingt Ihr Assistent und was er für Anrufer tut.', greet.el, h('div', { class: 'row' }, sugg), gprev, aufg.el, ton.el, anr.el,
    h('div', { class: 'field' }, h('label', { class: 'choice', for: rec.id }, rec, h('span', { text: 'Aufzeichnung wünschen' })), h('p', { class: 'field__hint', text: 'Dies ist ein Wunsch, der mit Ihrer Konfiguration gespeichert wird. Ob und wie Gespräche aufgezeichnet werden dürfen, klären wir vor der Aktivierung mit Ihnen (Hinweispflichten gegenüber Anrufern).' })));

  // Eskalation
  const esk = selectField({ label: 'Wenn der Assistent nicht weiterkommt', value: model.verhalten.eskalation.modus, options: Object.entries(T.ESKALATION), disabled: readOnly, onInput: (v) => { set(['verhalten', 'eskalation', 'modus'], v); syncEsk(); } });
  const eskZ = field('eskal_ziel', ['verhalten', 'eskalation', 'ziel'], { label: 'Ziel', max: 160 });
  const syncEsk = () => { const m = model.verhalten.eskalation.modus; eskZ.el.hidden = m === 'rueckruf'; eskZ.input.previousSibling.textContent = m === 'mail' ? 'E-Mail-Adresse für Weitergabe' : 'Telefonnummer für Weiterleitung'; };
  syncEsk();
  sect('eskalation', 'Weiterleitung und Eskalation', 'Wann und wohin sollen Anliegen übergeben werden?', esk.el, eskZ.el);

  // Rufnummer
  const numVar = groupField({ legend: 'Rufnummer', type: 'radio', options: Object.entries(T.NUMMER), values: [model.rufnummer.variante], disabled: readOnly, onChange: ([v]) => { set(['rufnummer', 'variante'], v); syncNum(); } });
  const numVal = field('nummer_wert', ['rufnummer', 'bestehendeNummer'], { label: 'Ihre bestehende Nummer', type: 'tel', max: 160, hint: 'Diese Nummer soll zum Assistenten weitergeleitet werden.' });
  const syncNum = () => { numVal.el.hidden = model.rufnummer.variante !== 'weiterleitung'; };
  syncNum();
  sect('rufnummer', 'Rufnummer', 'Telvo richtet die Rufnummer bzw. Weiterleitung nach Ihrer Aktivierungsanfrage ein. Hier geben Sie nur Ihren Wunsch an.', numVar.el, numVal.el);

  // Vorschau
  const pv = h('div', { class: 'preview', 'aria-live': 'polite' });
  const pvBtn = button('Textvorschau laden', { variant: 'secondary', sm: true });
  pvBtn.addEventListener('click', busy(pvBtn, async () => {
    if (state.dirty) { clear(pv).append(banner('warn', h('p', { text: 'Die Vorschau zeigt den gespeicherten Stand. Bitte speichern Sie Ihre Änderungen zuerst.' }))); return; }
    try { const r = await get(`/assistants/${id}/preview`); clear(pv).append(banner('info', h('p', { text: 'Simulation: Textbausteine aus Ihrer gespeicherten Konfiguration. Es ist keine KI und keine Sprachausgabe; ein echter Testanruf ist noch nicht verfügbar.' })), h('ol', { class: 'chat' }, r.script.map((t) => h('li', { class: `bub bub--${t.wer}` }, h('span', { class: 'bub__w', text: t.wer === 'assistent' ? 'Assistent' : 'Anrufer' }), h('span', { text: t.text }))))); }
    catch (e) { clear(pv).append(errorBox(e)); }
  }));
  sect('vorschau', 'Textvorschau', 'Beispielgespräch aus Ihrer gespeicherten Konfiguration.', pvBtn, pv);

  // Versionen
  const vers = h('div', { class: 'versions' }, loading());
  const loadVersions = async () => {
    try {
      const { versions } = await get(`/assistants/${id}/versions`); clear(vers);
      if (!versions.length) { vers.append(h('p', { class: 'muted', text: 'Noch keine veröffentlichte Version.' })); return; }
      vers.append(h('ul', { class: 'vlist' }, versions.map((v) => h('li', { class: v.active ? 'is-active' : '' },
        h('div', null, h('strong', { text: `Version ${v.version}` }), ' ', h('span', { class: `pill ${v.active ? 'pill--ok' : ''}`, text: v.active ? 'Aktiv' : VSTATE[v.state] || v.state }), h('p', { class: 'muted', text: `${dt(v.publishedAt || v.createdAt)}${v.note ? ` · ${v.note}` : ''}` })),
        can.manage && !v.active && h('button', { class: 'btn btn--secondary btn--sm', type: 'button', text: 'Wiederherstellen', 'aria-label': `Version ${v.version} wiederherstellen`, onclick: () => rollback(v.version) })))));
    } catch (e) { clear(vers).append(errorBox(e, loadVersions)); }
  };
  async function rollback(v) {
    if (state.dirty) { toast('Bitte speichern Sie Ihre Änderungen zuerst oder laden Sie die Seite neu.', 'err'); return; }
    if (!(await confirmDialog(`Version ${v} wiederherstellen?`, `Version ${v} wird als neue Version veröffentlicht und löst die aktive Version ab. Ein offener Entwurf bleibt erhalten.`, 'Wiederherstellen'))) return;
    try { const r = await post(`/assistants/${id}/rollback`, { version: v }); toast(`Version ${v} ist wiederhergestellt (neue Version ${r.version}).`); reload(); } catch (e) { toast(e.message, 'err'); }
  }
  sect('versionen', 'Versionen', 'Jede Veröffentlichung ist eine unveränderliche Version. Beim Wiederherstellen wird eine ältere Version als neue Version veröffentlicht.', vers);

  /* Aktionen */
  async function conflict(cur) {
    const r = await dialog({ title: 'Der Entwurf wurde zwischenzeitlich geändert', body: h('p', { text: 'Jemand hat den Entwurf in der Zwischenzeit gespeichert (z. B. in einem anderen Fenster). Sie können die neue Fassung laden (Ihre ungespeicherten Änderungen gehen verloren) oder Ihre Fassung behalten und beim nächsten Speichern die andere überschreiben.' }),
      actions: [{ label: 'Meine Änderungen behalten', value: 'keep' }, { label: 'Neu laden', value: 'reload', cls: 'btn--primary' }] });
    if (r === 'keep') { if (cur?.rev != null) rev = cur.rev; toast('Beim nächsten Speichern wird die andere Fassung überschrieben.', 'ok'); }
    else if (r === 'reload') { state.dirty = false; reload(); }
  }
  async function save() {
    try {
      const { data } = await api('PUT', `/assistants/${id}/draft`, { body: { model }, headers: rev != null ? { 'If-Match': String(rev) } : {} });
      rev = data.draft.rev; snapshot = JSON.stringify(model); showErr = true; upd(); applyErrors(Object.keys(data.validation || {}).length ? data.validation : errs(), false);
      toast('Entwurf gespeichert.'); return true;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 412 || e.status === 428)) { await conflict(e.details?.current); return false; }
      clear(summary).append(errorBox(e)); summary.scrollIntoView({ block: 'center' }); return false;
    }
  }
  async function publish() {
    showErr = true; const e0 = errs(); applyErrors(e0, true);
    if (Object.keys(e0).length) { toast('Bitte vervollständigen Sie die markierten Angaben.', 'err'); return; }
    const note = textField({ label: 'Notiz zur Version (optional)', area: 2, max: 300, hint: 'z. B. „Öffnungszeiten ergänzt“' });
    const body = h('div', { class: 'stack' }, h('p', { text: 'Die Konfiguration wird als neue Version veröffentlicht. Der Assistent nimmt erst Anrufe an, wenn Telvo ihn aktiviert hat (siehe „Telefonie“).' }), note.el);
    const r = await dialog({ title: 'Konfiguration veröffentlichen?', body, actions: [{ label: 'Abbrechen', value: false }, { label: 'Veröffentlichen', value: true, cls: 'btn--primary' }] });
    if (!r) return;
    if (state.dirty || rev == null) { if (!(await save())) return; }
    try { const out = await post(`/assistants/${id}/publish`, { note: note.input.value }); state.dirty = false; toast(`Version ${out.version} ist veröffentlicht.`); reload(); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'validierung' && e.details?.errors) { applyErrors(e.details.errors, true); toast('Die Konfiguration ist noch nicht vollständig.', 'err'); }
      else if (e instanceof ApiError && e.code === 'kein_entwurf') toast('Es gibt keine ungespeicherten Änderungen zum Veröffentlichen.', 'err');
      else { clear(summary).append(errorBox(e)); }
    }
  }
  const saveBtn = button('Entwurf speichern', { variant: 'secondary', disabled: readOnly });
  saveBtn.addEventListener('click', busy(saveBtn, async () => { const e = errs(); showErr = true; await save(); void e; }));
  const pubBtn = button('Veröffentlichen', { disabled: !can.manage });
  pubBtn.addEventListener('click', busy(pubBtn, publish));
  const bar = h('div', { class: 'actionbar' }, status, h('div', { class: 'actionbar__b' }, !readOnly && saveBtn, can.manage && pubBtn));

  const [stLabel, stText] = STATUS[a.status] || [a.status, ''];
  const nav = h('nav', { class: 'subnav', 'aria-label': 'Abschnitte' }, sections.map(([k, t, el]) => h('button', { type: 'button', class: 'chip', text: t, onclick: () => { el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); el.querySelector('h2').setAttribute('tabindex', '-1'); el.querySelector('h2').focus({ preventScroll: true }); } })));
  host.append(
    h('p', { class: 'lead' }, h('span', { class: 'pill', text: stLabel }), ' ', stText),
    readOnly && banner('info', h('p', { text: 'Mit Ihrer Rolle können Sie die Konfiguration nur ansehen.' })),
    can.edit && !can.manage && banner('info', h('p', { text: 'Sie können Entwürfe speichern. Veröffentlichen, Zurücksetzen auf frühere Versionen und Aktivierung sind Inhabern und Administratoren vorbehalten.' })),
    a.draft ? banner('info', h('p', { text: `Sie bearbeiten den gespeicherten Entwurf (Revision ${a.draft.rev}). Er ist noch nicht veröffentlicht.` })) : a.active ? banner('info', h('p', { text: `Sie sehen die aktive Version ${a.active.version}. Änderungen werden als neuer Entwurf gespeichert.` })) : null,
    nav, summary, h('form', { class: 'stack', novalidate: true, onsubmit: (e) => e.preventDefault() }, sections.map(([, , s]) => s)), bar);
  upd(); loadVersions();
  if (showErr) applyErrors(errs());
}
