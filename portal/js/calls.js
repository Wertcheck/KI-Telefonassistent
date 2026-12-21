/* Anrufe: echte Liste (Karten mobil, Tabelle am Desktop), Filter, „Mehr laden“, Detail mit Rückrufstatus; Kennzahlen/„Letzte Anrufe“ für die Übersicht.
   Daten ausschließlich vom Server (/calls, /calls/summary); es werden keine Zahlen erfunden. Alle Texte per textContent. Die Rufnummer wird nie angezeigt, nur die maskierte Form. */
import { pageHead, pillCls, h, clear, api, get, can, banner, errorBox, selectField, button, busy, toast, dialog, loading, dt, durText, errText, ApiError, nextId } from './core.js';

export const STATUS = { klingelt: 'Klingelt', aktiv: 'Läuft', beendet: 'Beendet', fehlgeschlagen: 'Fehlgeschlagen', abgewiesen: 'Abgewiesen' };
export const CALLBACK = { none: 'Kein Rückruf nötig', offen: 'Rückruf offen', erledigt: 'Rückruf erledigt', nicht_erreichbar: 'Nicht erreichbar' };
const STATUS_PILL = { beendet: pillCls('ok'), aktiv: pillCls('current'), klingelt: pillCls('current'), fehlgeschlagen: pillCls('bad'), abgewiesen: pillCls('blocked') };
const CB_PILL = { offen: pillCls('blocked'), erledigt: pillCls('ok'), nicht_erreichbar: pillCls('bad'), none: pillCls() };
const callerText = (c) => (c.callerDisplay === 'unterdrückt' ? 'Nummer unterdrückt' : c.callerDisplay === 'unbekannt' ? 'Unbekannt' : `Rufnummer ${c.callerDisplay}`);
const q = (o) => Object.entries(o).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

export const EMPTY_TEXT = 'Noch keine Anrufe. Sobald Ihr Assistent Anrufe annimmt, erscheinen sie hier.';

/** Detailansicht im Dialog. onChange(call) wird nach geändertem Rückrufstatus aufgerufen. */
async function showDetail(c, onChange) {
  const sel = selectField({ label: 'Rückrufstatus', value: c.callbackStatus, options: Object.entries(CALLBACK), disabled: !can.edit, hint: can.edit ? 'Merken Sie sich hier, ob der Anrufer schon zurückgerufen wurde.' : 'Mit Ihrer Rolle können Sie den Rückrufstatus nur ansehen.' });
  const save = button('Rückrufstatus speichern', { variant: 'secondary', sm: true, disabled: !can.edit });
  const tr = h('div', { 'aria-live': 'polite' });
  let current = c;
  save.addEventListener('click', busy(save, async () => {
    try { const { data } = await api('PATCH', `/calls/${c.id}`, { body: { callbackStatus: sel.input.value } }); current = data; sel.setError(''); toast('Rückrufstatus gespeichert.'); onChange?.(data); }
    catch (e) { sel.setError(errText(e)); }
  }));
  const kv = h('dl', { class: 'kv' },
    h('dt', { text: 'Beginn' }), h('dd', { text: dt(c.startedAt) }), h('dt', { text: 'Ende' }), h('dd', { text: c.endedAt ? dt(c.endedAt) : 'noch nicht beendet' }),
    h('dt', { text: 'Dauer' }), h('dd', { text: durText(c.durationSeconds) }), h('dt', { text: 'Status' }), h('dd', null, h('span', { class: STATUS_PILL[c.status] || pillCls(), text: STATUS[c.status] || c.status })),
    h('dt', { text: 'Anrufer' }), h('dd', { text: callerText(c) }), h('dt', { text: 'Zusammenfassung' }), h('dd', { text: c.summary || 'Für diesen Anruf liegt keine Zusammenfassung vor.' }));
  const tbtn = c.transcriptAvailable && can.manage ? button('Transkript anzeigen', { variant: 'secondary', sm: true }) : null;
  if (tbtn) tbtn.addEventListener('click', busy(tbtn, async () => {
    try { const t = await get(`/calls/${c.id}/transcript`); clear(tr).append(h('p', { class: 'muted', text: 'Transkript:' }), h('p', { text: t.text })); }
    catch (e) { clear(tr).append(errorBox(e)); }
  }));
  const tinfo = c.transcriptAvailable ? (can.manage ? null : h('p', { class: 'muted', text: 'Ein Transkript ist vorhanden; ansehen können es Inhaber und Administratoren.' })) : h('p', { class: 'muted', text: 'Kein Transkript vorhanden. Gespräche werden derzeit nicht aufgezeichnet oder transkribiert.' });
  const body = h('div', { class: 'stack' }, kv, sel.el, save, h('h3', { text: 'Transkript' }), tinfo, tbtn, tr);
  await dialog({ title: 'Anruf im Detail', body, actions: [{ label: 'Schließen', value: true, cls: 'tv-btn--primary' }] });
  return current;
}

/** Zeile der Liste (role-Attribute erhalten die Tabellensemantik, auch wenn mobil als Karte dargestellt). */
function row(c, open) {
  const td = (label, ...kids) => h('td', { role: 'cell', 'data-label': label }, ...kids);
  return h('tr', { role: 'row', 'data-call': c.id },
    td('Zeitpunkt', h('span', { text: dt(c.startedAt) })), td('Anrufer', h('span', { text: callerText(c) })), td('Dauer', h('span', { text: durText(c.durationSeconds) })),
    td('Status', h('span', { class: STATUS_PILL[c.status] || pillCls(), text: STATUS[c.status] || c.status })),
    td('Rückruf', c.callbackStatus === 'none' ? h('span', { class: 'muted', text: 'Kein Rückruf nötig' }) : h('span', { class: CB_PILL[c.callbackStatus] || pillCls(), text: CALLBACK[c.callbackStatus] || c.callbackStatus })),
    h('td', { role: 'cell', class: 'calls__act' }, h('button', { type: 'button', class: 'tv-btn tv-btn--ghost tv-btn--sm', text: 'Details', 'aria-label': `Details zum Anruf vom ${dt(c.startedAt)}`, onclick: () => open(c) })));
}

export function callsPage() {
  const root = h('main', { class: 'page tv-main', id: 'main', tabindex: '-1' }, pageHead('Anrufe', 'Alle Anrufe Ihres Telefonassistenten. Rufnummern werden aus Datenschutzgründen nur verkürzt angezeigt.'));
  const status = selectField({ label: 'Status', value: '', options: [['', 'Alle'], ...Object.entries(STATUS)], onInput: () => reload() });
  const cb = selectField({ label: 'Rückruf', value: '', options: [['', 'Alle'], ['offen', CALLBACK.offen], ['erledigt', CALLBACK.erledigt], ['nicht_erreichbar', CALLBACK.nicht_erreichbar]], onInput: () => reload() });
  const stats = h('div', { 'aria-live': 'polite' });
  const list = h('div', null, loading());
  const more = h('div', { class: 'row' });
  const live = h('p', { class: 'sr', role: 'status' });
  root.append(h('section', { class: 'card', 'aria-labelledby': 'calls-k' }, h('h2', { id: 'calls-k', text: 'Kennzahlen der letzten 30 Tage' }), stats),
    h('section', { class: 'card', 'aria-labelledby': 'calls-l' }, h('h2', { id: 'calls-l', text: 'Anrufliste' }), h('div', { class: 'filters' }, status.el, cb.el), list, more, live));
  let rows = [], cursor = null, token = 0, tbody = null;
  const open = async (c) => { const upd = await showDetail(c, (n) => { const i = rows.findIndex((x) => x.id === n.id); if (i >= 0) rows[i] = n; render(); loadStats(); }); void upd; };
  function render() {
    clear(list); clear(more);
    if (!rows.length) { list.append(banner('info', h('p', { text: status.input.value || cb.input.value ? 'Keine Anrufe für diesen Filter.' : EMPTY_TEXT }), !(status.input.value || cb.input.value) && h('a', { class: 'textlink', href: '#/einrichtung', text: 'Zur Einrichtung' }))); return; }
    tbody = h('tbody', { role: 'rowgroup' }, rows.map((c) => row(c, open)));
    list.append(h('table', { class: 'calls', role: 'table', 'aria-label': 'Anrufe' }, h('caption', { class: 'sr', text: 'Anrufe, neueste zuerst' }),
      h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, ['Zeitpunkt', 'Anrufer', 'Dauer', 'Status', 'Rückruf', 'Aktion'].map((t) => h('th', { scope: 'col', role: 'columnheader', text: t })))), tbody));
    if (cursor) { const b = button('Mehr laden', { variant: 'secondary' }); b.addEventListener('click', busy(b, () => loadPage(true))); more.append(b); }
  }
  async function loadPage(append) {
    const my = token;
    try {
      const d = await get(`/calls?${q({ limit: 20, status: status.input.value, callback: cb.input.value, cursor: append ? cursor : '' })}`);
      if (my !== token) return;
      rows = append ? [...rows, ...d.calls] : d.calls; cursor = d.nextCursor; render();
      live.textContent = `${rows.length} ${rows.length === 1 ? 'Anruf' : 'Anrufe'} geladen.`;
    } catch (e) { if (my !== token) return; if (append) toast(errText(e), 'err'); else clear(list).append(errorBox(e, reload)); }
  }
  function reload() { token++; rows = []; cursor = null; clear(list).append(loading()); clear(more); return loadPage(false); }
  async function loadStats() {
    try { const s = await get('/calls/summary?days=30'); clear(stats).append(statBlock(s, '30 Tagen')); }
    catch (e) { clear(stats).append(errorBox(e, loadStats)); }
  }
  loadStats(); reload();
  return root;
}

/** Kennzahlen-Block: echte Zahlen oder ehrlicher Leerzustand. */
export function statBlock(s, zeitraum) {
  if (!s.total) return h('p', { class: 'muted', text: `In den letzten ${zeitraum} gab es keine Anrufe.${s.openCallbacks ? ` Offene Rückrufe: ${s.openCallbacks}.` : ''}` });
  return h('div', { class: 'stats tv-stats' },
    stat(String(s.total), s.total === 1 ? 'Anruf' : 'Anrufe'), stat(durText(s.totalDurationSeconds), 'Gesamtdauer'),
    stat(String(s.byStatus.beendet), 'beendet'), stat(String(s.byStatus.fehlgeschlagen + s.byStatus.abgewiesen), 'nicht angenommen'), stat(String(s.openCallbacks), 'offene Rückrufe'));
}
const stat = (value, label) => h('div', { class: 'stat tv-stat' }, h('b', { class: 'tv-stat__value', text: value }), h('span', { class: 'tv-stat__label', text: label }));

/** Karte „Anrufe“ der Übersicht: Kennzahlen 7/30 Tage + letzte Anrufe. Fehler bleiben in der Karte (die Übersicht lädt trotzdem). */
export async function dashboardCallsCard() {
  const card = h('section', { class: 'card', 'aria-labelledby': 'dash-calls' }, h('h2', { id: 'dash-calls', text: 'Anrufe' }));
  try {
    const [s7, s30, last] = await Promise.all([get('/calls/summary?days=7'), get('/calls/summary?days=30'), get('/calls?limit=5')]);
    card.append(h('h3', { text: 'Letzte 7 Tage' }), statBlock(s7, '7 Tagen'));
    if (s30.total !== s7.total || !s7.total) card.append(h('h3', { text: 'Letzte 30 Tage' }), statBlock(s30, '30 Tagen'));
    card.append(h('h3', { text: 'Letzte Anrufe' }));
    if (!last.calls.length) card.append(h('p', { class: 'muted', text: EMPTY_TEXT }));
    else card.append(h('ul', { class: 'vlist' }, last.calls.map((c) => h('li', null, h('div', null, h('strong', { text: dt(c.startedAt) }), ' ', h('span', { class: STATUS_PILL[c.status] || pillCls(), text: STATUS[c.status] || c.status }), h('p', { class: 'muted', text: `${callerText(c)} · ${durText(c.durationSeconds)}${c.callbackStatus === 'offen' ? ' · Rückruf offen' : ''}` }))))));
  } catch (e) { card.append(e instanceof ApiError ? errorBox(e) : h('p', { class: 'muted', text: 'Die Anrufdaten konnten nicht geladen werden.' })); }
  card.append(h('a', { class: 'textlink', href: '#/calls', text: 'Alle Anrufe ansehen' }));
  return card;
}
void nextId;
